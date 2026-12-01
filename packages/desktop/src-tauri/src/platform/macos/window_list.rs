//! Front-to-back on-screen window enumeration via `CGWindowListCopyWindowInfo`.
//!
//! Reading window owner PID, layer and bounds requires neither Accessibility nor
//! Screen Recording permission (only window titles are gated).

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

/// Ignore tiny utility windows (tooltips, status popovers) when picking a perch target.
const MIN_WINDOW_W: f64 = 160.0;
const MIN_WINDOW_H: f64 = 100.0;
/// Normal application windows live on layer 0; menu bar, Dock and overlays use higher layers.
const NORMAL_WINDOW_LAYER: i64 = 0;

/// Window bounds in CoreGraphics global points (top-left origin).
#[derive(Clone, Copy, Debug)]
pub struct PointRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

fn dict_i64(dict: CFDictionaryRef, key: CFStringRef) -> Option<i64> {
    let value = unsafe { CFDictionaryGetValue(dict, key as *const c_void) };
    if value.is_null() {
        return None;
    }
    let mut out: i64 = 0;
    let ok = unsafe {
        CFNumberGetValue(
            value as CFNumberRef,
            kCFNumberSInt64Type,
            (&mut out as *mut i64) as *mut c_void,
        )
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

/// Bounds of the front-most normal window that does not belong to this process.
pub fn front_app_window_bounds() -> Option<PointRect> {
    let list = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    )?;
    let array_ref = list.as_concrete_TypeRef();
    let own_pid = i64::from(std::process::id());
    let count = unsafe { CFArrayGetCount(array_ref) };

    for idx in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(array_ref, idx) } as CFDictionaryRef;
        if dict.is_null() {
            continue;
        }
        if dict_i64(dict, unsafe { kCGWindowLayer }) != Some(NORMAL_WINDOW_LAYER) {
            continue;
        }
        if dict_i64(dict, unsafe { kCGWindowOwnerPID }) == Some(own_pid) {
            continue;
        }
        let Some(rect) = dict_bounds(dict) else {
            continue;
        };
        if rect.size.width < MIN_WINDOW_W || rect.size.height < MIN_WINDOW_H {
            continue;
        }
        return Some(PointRect {
            x: rect.origin.x,
            y: rect.origin.y,
            w: rect.size.width,
            h: rect.size.height,
        });
    }
    None
}
