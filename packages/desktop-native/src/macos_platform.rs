//! macOS platform integration: single-instance flock, host app activation, and window bounds.

use core_foundation::array::{CFArrayGetCount, CFArrayGetValueAtIndex};
use core_foundation::base::TCFType;
use core_foundation::dictionary::{CFDictionary, CFDictionaryGetValue, CFDictionaryRef};
use core_foundation::number::{kCFNumberSInt64Type, CFNumberGetValue, CFNumberRef};
use core_foundation::string::CFStringRef;
use core_graphics::geometry::CGRect;
use core_graphics::window::{
    copy_window_info, kCGNullWindowID, kCGWindowBounds, kCGWindowLayer,
    kCGWindowListExcludeDesktopElements, kCGWindowListOptionOnScreenOnly, kCGWindowOwnerPID,
};
use std::ffi::c_void;
use std::fs::{File, OpenOptions, TryLockError};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;

const LOCK_FILE_NAME: &str = "agy-pet-desktop.lock";
const HOST_APP_NAME: &str = "Antigravity";
const MIN_WINDOW_W: f64 = 160.0;
const MIN_WINDOW_H: f64 = 100.0;
const NORMAL_WINDOW_LAYER: i64 = 0;

/// Held for the whole process lifetime; the OS releases the flock on exit or crash.
static INSTANCE_LOCK: OnceLock<File> = OnceLock::new();

fn lock_file_path() -> PathBuf {
    std::env::temp_dir().join(LOCK_FILE_NAME)
}

fn open_lock_file() -> std::io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_file_path())
}

fn write_pid(file: &mut File) -> std::io::Result<()> {
    file.set_len(0)?;
    file.seek(SeekFrom::Start(0))?;
    write!(file, "{}", std::process::id())?;
    file.flush()
}

/// Acquires an exclusive advisory lock in the temp directory to enforce single-instance execution.
pub fn acquire_single_instance() -> bool {
    let mut file = match open_lock_file() {
        Ok(file) => file,
        Err(err) => {
            eprintln!("[macos_platform] cannot open instance lock {:?}: {err}", lock_file_path());
            return true;
        }
    };
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return false,
        Err(TryLockError::Error(err)) => {
            eprintln!("[macos_platform] instance lock failed, continuing unlocked: {err}");
            return true;
        }
    }
    if let Err(err) = write_pid(&mut file) {
        eprintln!("[macos_platform] failed to record instance PID: {err}");
    }
    let _ = INSTANCE_LOCK.set(file);
    true
}

fn read_locked_owner_pid() -> Option<u32> {
    let mut file = open_lock_file().ok()?;
    if file.try_lock().is_ok() {
        if let Err(err) = file.unlock() {
            eprintln!("[macos_platform] failed to release probe lock: {err}");
        }
        return None;
    }
    let mut content = String::new();
    file.read_to_string(&mut content).ok()?;
    content.trim().parse::<u32>().ok()
}

/// Sends SIGTERM to an existing running instance holding the lock file.
pub fn request_close_existing() {
    let Some(pid) = read_locked_owner_pid() else {
        return;
    };
    if pid == std::process::id() {
        return;
    }
    let status = Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if let Err(err) = status {
        eprintln!("[macos_platform] failed to signal existing instance {pid}: {err}");
    }
}

/// Brings the Antigravity host application to the foreground via `open -a Antigravity`.
pub fn activate_host_app() -> bool {
    let spawned = Command::new("open")
        .args(["-a", HOST_APP_NAME])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    match spawned {
        Ok(mut child) => {
            std::thread::spawn(move || {
                if let Err(err) = child.wait() {
                    eprintln!("[macos_platform] waiting for `open -a {HOST_APP_NAME}` failed: {err}");
                }
            });
            true
        }
        Err(err) => {
            eprintln!("[macos_platform] failed to activate {HOST_APP_NAME}: {err}");
            false
        }
    }
}

fn dict_i64(dict: CFDictionaryRef, key: CFStringRef) -> Option<i64> {
    let value = unsafe { CFDictionaryGetValue(dict, key as *const c_void) };
    if value.is_null() {
        return None;
    }
    let mut out: i64 = 0;
    let ok = unsafe {
        CFNumberGetValue(value as CFNumberRef, kCFNumberSInt64Type, (&mut out as *mut i64) as *mut c_void)
    };
    ok.then_some(out)
}

fn dict_bounds(dict: CFDictionaryRef) -> Option<CGRect> {
    let value = unsafe { CFDictionaryGetValue(dict, kCGWindowBounds as *const c_void) };
    if value.is_null() {
        return None;
    }
    let bounds: CFDictionary = unsafe { TCFType::wrap_under_get_rule(value as CFDictionaryRef) };
    CGRect::from_dict_representation(&bounds)
}

/// Returns `(x, y, width, height)` of the front-most normal window excluding this process.
pub fn front_app_window_bounds() -> Option<(f64, f64, f64, f64)> {
    let list = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    )?;
    let array_ref = list.as_concrete_TypeRef();
    let own_pid = i64::from(std::process::id());
    let count = unsafe { CFArrayGetCount(array_ref) };

    for idx in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(array_ref, idx) } as CFDictionaryRef;
        if dict.is_null()
            || dict_i64(dict, unsafe { kCGWindowLayer }) != Some(NORMAL_WINDOW_LAYER)
            || dict_i64(dict, unsafe { kCGWindowOwnerPID }) == Some(own_pid)
        {
            continue;
        }
        let Some(rect) = dict_bounds(dict) else {
            continue;
        };
        if rect.size.width >= MIN_WINDOW_W && rect.size.height >= MIN_WINDOW_H {
            return Some((rect.origin.x, rect.origin.y, rect.size.width, rect.size.height));
        }
    }
    None
}
