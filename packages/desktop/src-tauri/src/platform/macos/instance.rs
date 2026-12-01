//! Single-instance advisory file lock and SIGTERM-based graceful shutdown (macOS).

use std::fs::{File, OpenOptions, TryLockError};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;

const LOCK_FILE_NAME: &str = "agy-pet-desktop.lock";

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

pub fn acquire_single_instance() -> bool {
    let mut file = match open_lock_file() {
        Ok(file) => file,
        Err(err) => {
            eprintln!("[platform] cannot open instance lock {:?}: {err}", lock_file_path());
            return true;
        }
    };
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return false,
        Err(TryLockError::Error(err)) => {
            eprintln!("[platform] instance lock failed, continuing unlocked: {err}");
            return true;
        }
    }
    if let Err(err) = write_pid(&mut file) {
        eprintln!("[platform] failed to record instance PID: {err}");
    }
    let _ = INSTANCE_LOCK.set(file);
    true
}

fn read_locked_owner_pid() -> Option<u32> {
    let mut file = open_lock_file().ok()?;
    // Only trust the recorded PID while its owner still holds the lock (guards PID reuse).
    if file.try_lock().is_ok() {
        if let Err(err) = file.unlock() {
            eprintln!("[platform] failed to release probe lock: {err}");
        }
        return None;
    }
    let mut content = String::new();
    file.read_to_string(&mut content).ok()?;
    content.trim().parse::<u32>().ok()
}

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
        eprintln!("[platform] failed to signal existing instance {pid}: {err}");
    }
}
