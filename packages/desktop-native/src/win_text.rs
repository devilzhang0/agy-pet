use std::cell::RefCell;
use std::ffi::c_void;
use std::mem::ManuallyDrop;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::RECT;
use windows_sys::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};

const DXGI_FORMAT_B8G8R8A8_UNORM: u32 = 87;
const D2D1_ALPHA_MODE_PREMULTIPLIED: u32 = 1;
const D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE: u32 = 2;
const D2D1_DRAW_TEXT_OPTIONS_CLIP_AND_COLOR: u32 = 0x2 | 0x4;
const DWRITE_FONT_WEIGHT_SEMI_BOLD: u32 = 600;
const DWRITE_TEXT_ALIGNMENT_LEADING: u32 = 0;
const DWRITE_TEXT_ALIGNMENT_CENTER: u32 = 2;
const DWRITE_PARAGRAPH_ALIGNMENT_CENTER: u32 = 2;
const DWRITE_WORD_WRAPPING_WRAP: u32 = 0;

#[repr(C)]
struct Guid { d1: u32, d2: u16, d3: u16, d4: [u8; 8] }

const IID_ID2D1_FACTORY: Guid = Guid {
    d1: 0x06152247, d2: 0x6f50, d3: 0x465a, d4: [0x92, 0x45, 0x11, 0x8b, 0xfd, 0x3b, 0x60, 0x07],
};
const IID_IDWRITE_FACTORY: Guid = Guid {
    d1: 0xb859ee5a, d2: 0xd838, d3: 0x4b5b, d4: [0xa2, 0xe8, 0x1a, 0xdc, 0x7d, 0x93, 0xdb, 0x48],
};

#[repr(C)]
struct D2D1PixelFormat { format: u32, alpha_mode: u32 }

#[repr(C)]
struct D2D1RenderTargetProps {
    rt_type: u32,
    pixel_format: D2D1PixelFormat,
    dpi_x: f32,
    dpi_y: f32,
    usage: u32,
    min_level: u32,
}

#[repr(C)]
struct D2D1ColorF { r: f32, g: f32, b: f32, a: f32 }

#[repr(C)]
struct D2D1RectF { left: f32, top: f32, right: f32, bottom: f32 }

#[repr(C)]
#[derive(Default)]
struct DWriteTextMetrics {
    left: f32,
    top: f32,
    width: f32,
    width_including_trailing_whitespace: f32,
    height: f32,
    layout_width: f32,
    layout_height: f32,
    max_bidi_reordering_depth: u32,
    line_count: u32,
}

#[link(name = "d2d1", kind = "raw-dylib")]
extern "system" {
    fn D2D1CreateFactory(
        factory_type: u32, riid: *const Guid, options: *const c_void, factory: *mut *mut c_void,
    ) -> i32;
}

#[link(name = "dwrite", kind = "raw-dylib")]
extern "system" {
    fn DWriteCreateFactory(factory_type: u32, iid: *const Guid, factory: *mut *mut c_void) -> i32;
}

struct ComPtr(*mut c_void);

impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let release: extern "system" fn(*mut c_void) -> u32 = vtbl_fn(self.0, 2);
                release(self.0);
            }
        }
    }
}

struct D2DContext {
    dc_rt: ComPtr,
    dwrite_factory: ComPtr,
    _d2d_factory: ComPtr,
}

thread_local! {
    // Intentionally wrapped in ManuallyDrop to avoid releasing D2D/DWrite COM objects
    // during Windows TLS teardown (DLL_PROCESS_DETACH), which triggers 0xC0000005.
    static D2D_CTX: RefCell<ManuallyDrop<Option<D2DContext>>> =
        const { RefCell::new(ManuallyDrop::new(None)) };
}

unsafe fn vtbl_fn<T: Copy>(obj: *mut c_void, index: usize) -> T {
    let vtbl = *(obj as *const *const usize);
    std::mem::transmute_copy(&*vtbl.add(index))
}

fn init_d2d_context() -> Option<D2DContext> {
    unsafe {
        let mut d2d_raw = null_mut();
        if D2D1CreateFactory(0, &IID_ID2D1_FACTORY, null(), &mut d2d_raw) < 0 || d2d_raw.is_null() {
            return None;
        }
        let d2d_factory = ComPtr(d2d_raw);
        let mut dw_raw = null_mut();
        if DWriteCreateFactory(0, &IID_IDWRITE_FACTORY, &mut dw_raw) < 0 || dw_raw.is_null() {
            return None;
        }
        let dwrite_factory = ComPtr(dw_raw);
        let props = D2D1RenderTargetProps {
            rt_type: 0,
            pixel_format: D2D1PixelFormat {
                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                alpha_mode: D2D1_ALPHA_MODE_PREMULTIPLIED,
            },
            dpi_x: 96.0,
            dpi_y: 96.0,
            usage: 0,
            min_level: 0,
        };
        let create_dc_rt: extern "system" fn(
            *mut c_void, *const D2D1RenderTargetProps, *mut *mut c_void,
        ) -> i32 = vtbl_fn(d2d_factory.0, 16);
        let mut rt_raw = null_mut();
        if create_dc_rt(d2d_factory.0, &props, &mut rt_raw) < 0 || rt_raw.is_null() {
            return None;
        }
        let set_aa: extern "system" fn(*mut c_void, u32) = vtbl_fn(rt_raw, 34);
        set_aa(rt_raw, D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
        Some(D2DContext { dc_rt: ComPtr(rt_raw), dwrite_factory, _d2d_factory: d2d_factory })
    }
}

/// Measures UTF-8 text bounds `(width, height)` in pixels using DirectWrite word wrapping.
pub fn measure_text_size(text: &str, font_size_px: f32, max_width_px: f32) -> (f32, f32) {
    if text.is_empty() || max_width_px <= 0.0 {
        return (0.0, 0.0);
    }
    D2D_CTX.with(|cell| {
        let mut guard = cell.borrow_mut();
        if guard.is_none() {
            **guard = init_d2d_context();
        }
        guard
            .as_ref()
            .and_then(|ctx| unsafe {
                measure_with_dwrite(ctx.dwrite_factory.0, text, font_size_px, max_width_px)
            })
            .unwrap_or((0.0, 0.0))
    })
}

unsafe fn measure_with_dwrite(
    dwrite: *mut c_void,
    text: &str,
    font_size_px: f32,
    max_width_px: f32,
) -> Option<(f32, f32)> {
    let fmt = create_text_format(dwrite, font_size_px, false)?;
    let wide: Vec<u16> = text.encode_utf16().collect();
    // IDWriteFactory::CreateTextLayout (vtable index 18)
    let create_layout: extern "system" fn(
        *mut c_void, *const u16, u32, *mut c_void, f32, f32, *mut *mut c_void,
    ) -> i32 = vtbl_fn(dwrite, 18);
    let mut layout_raw = null_mut();
    let hr = create_layout(
        dwrite,
        wide.as_ptr(),
        wide.len() as u32,
        fmt.0,
        max_width_px.max(1.0),
        10_000.0,
        &mut layout_raw,
    );
    if hr < 0 || layout_raw.is_null() {
        return None;
    }
    let layout = ComPtr(layout_raw);
    // IDWriteTextLayout::GetMetrics (vtable index 60)
    let get_metrics: extern "system" fn(*mut c_void, *mut DWriteTextMetrics) -> i32 =
        vtbl_fn(layout.0, 60);
    let mut metrics = DWriteTextMetrics::default();
    if get_metrics(layout.0, &mut metrics) < 0 {
        return None;
    }
    let width = metrics.width_including_trailing_whitespace.max(metrics.width).ceil();
    let height = metrics.height.ceil();
    Some((width, height))
}

/// Renders UTF-8 text with full-color Windows Emoji onto a premultiplied BGRA canvas.
pub fn draw_color_emoji_text(
    bgra: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    rect: (i32, i32, i32, i32),
    text: &str,
    font_size_px: f32,
    rgb: (u8, u8, u8),
    centered: bool,
) {
    let (_, _, rw, rh) = rect;
    if text.is_empty() || rw <= 0 || rh <= 0 || bgra.len() < (dst_w * dst_h * 4) as usize {
        return;
    }
    D2D_CTX.with(|cell| {
        let mut guard = cell.borrow_mut();
        if guard.is_none() {
            **guard = init_d2d_context();
        }
        if let Some(ctx) = guard.as_ref() {
            render_text_to_dib(ctx, bgra, dst_w, dst_h, rect, text, font_size_px, rgb, centered);
        }
    });
}

#[allow(clippy::too_many_arguments)]
fn render_text_to_dib(
    ctx: &D2DContext,
    bgra: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    rect: (i32, i32, i32, i32),
    text: &str,
    font_size_px: f32,
    rgb: (u8, u8, u8),
    centered: bool,
) {
    let (rx, ry, rw, rh) = rect;
    unsafe {
        let hdc = CreateCompatibleDC(null_mut());
        if hdc.is_null() {
            return;
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: rw,
                biHeight: -rh,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..std::mem::zeroed()
            },
            bmiColors: [std::mem::zeroed()],
        };
        let mut bits: *mut c_void = null_mut();
        let hbm = CreateDIBSection(hdc, &bmi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if hbm.is_null() || bits.is_null() {
            DeleteDC(hdc);
            return;
        }
        let old = SelectObject(hdc, hbm);
        let byte_len = (rw as usize) * (rh as usize) * 4;
        std::ptr::write_bytes(bits as *mut u8, 0, byte_len);

        if draw_with_d2d(ctx, hdc, rw, rh, text, font_size_px, rgb, centered) {
            let src = std::slice::from_raw_parts(bits as *const u8, byte_len);
            composite_premultiplied(bgra, dst_w, dst_h, src, rx, ry, rw as u32, rh as u32);
        }
        SelectObject(hdc, old);
        DeleteObject(hbm);
        DeleteDC(hdc);
    }
}

#[allow(clippy::too_many_arguments)]
unsafe fn draw_with_d2d(
    ctx: &D2DContext,
    hdc: *mut c_void,
    rw: i32,
    rh: i32,
    text: &str,
    font_size_px: f32,
    rgb: (u8, u8, u8),
    centered: bool,
) -> bool {
    let Some(fmt) = create_text_format(ctx.dwrite_factory.0, font_size_px, centered) else {
        return false;
    };
    let bind_dc: extern "system" fn(*mut c_void, *mut c_void, *const RECT) -> i32 = vtbl_fn(ctx.dc_rt.0, 57);
    let sub = RECT { left: 0, top: 0, right: rw, bottom: rh };
    if bind_dc(ctx.dc_rt.0, hdc, &sub) < 0 {
        return false;
    }
    let color = D2D1ColorF { r: rgb.0 as f32 / 255.0, g: rgb.1 as f32 / 255.0, b: rgb.2 as f32 / 255.0, a: 1.0 };
    let create_brush: extern "system" fn(*mut c_void, *const D2D1ColorF, *const c_void, *mut *mut c_void) -> i32 =
        vtbl_fn(ctx.dc_rt.0, 8);
    let mut brush_raw = null_mut();
    if create_brush(ctx.dc_rt.0, &color, null(), &mut brush_raw) < 0 || brush_raw.is_null() {
        return false;
    }
    let brush = ComPtr(brush_raw);
    let begin_draw: extern "system" fn(*mut c_void) = vtbl_fn(ctx.dc_rt.0, 48);
    let clear: extern "system" fn(*mut c_void, *const D2D1ColorF) = vtbl_fn(ctx.dc_rt.0, 47);
    let draw_text: extern "system" fn(
        *mut c_void, *const u16, u32, *mut c_void, *const D2D1RectF, *mut c_void, u32, u32,
    ) = vtbl_fn(ctx.dc_rt.0, 27);
    let end_draw: extern "system" fn(*mut c_void, *mut u64, *mut u64) -> i32 = vtbl_fn(ctx.dc_rt.0, 49);

    let wide: Vec<u16> = text.encode_utf16().collect();
    let layout = D2D1RectF { left: 0.0, top: 0.0, right: rw as f32, bottom: rh as f32 };
    let transparent = D2D1ColorF { r: 0.0, g: 0.0, b: 0.0, a: 0.0 };

    begin_draw(ctx.dc_rt.0);
    clear(ctx.dc_rt.0, &transparent);
    draw_text(ctx.dc_rt.0, wide.as_ptr(), wide.len() as u32, fmt.0, &layout, brush.0, D2D1_DRAW_TEXT_OPTIONS_CLIP_AND_COLOR, 0);
    end_draw(ctx.dc_rt.0, null_mut(), null_mut()) >= 0
}

unsafe fn create_text_format(dwrite: *mut c_void, size_px: f32, centered: bool) -> Option<ComPtr> {
    let family: Vec<u16> = "Microsoft YaHei UI\0".encode_utf16().collect();
    let locale: Vec<u16> = "zh-CN\0".encode_utf16().collect();
    let create_fmt: extern "system" fn(
        *mut c_void, *const u16, *mut c_void, u32, u32, u32, f32, *const u16, *mut *mut c_void,
    ) -> i32 = vtbl_fn(dwrite, 15);
    let mut fmt_raw = null_mut();
    let hr = create_fmt(
        dwrite, family.as_ptr(), null_mut(), DWRITE_FONT_WEIGHT_SEMI_BOLD, 0, 5,
        size_px.max(8.0), locale.as_ptr(), &mut fmt_raw,
    );
    if hr < 0 || fmt_raw.is_null() {
        return None;
    }
    let set_align: extern "system" fn(*mut c_void, u32) -> i32 = vtbl_fn(fmt_raw, 3);
    let set_para: extern "system" fn(*mut c_void, u32) -> i32 = vtbl_fn(fmt_raw, 4);
    let set_wrap: extern "system" fn(*mut c_void, u32) -> i32 = vtbl_fn(fmt_raw, 5);
    set_align(fmt_raw, if centered { DWRITE_TEXT_ALIGNMENT_CENTER } else { DWRITE_TEXT_ALIGNMENT_LEADING });
    set_para(fmt_raw, DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
    set_wrap(fmt_raw, DWRITE_WORD_WRAPPING_WRAP);
    Some(ComPtr(fmt_raw))
}

#[allow(clippy::too_many_arguments)]
fn composite_premultiplied(
    dst: &mut [u8], dst_w: u32, dst_h: u32, src: &[u8], rx: i32, ry: i32, sw: u32, sh: u32,
) {
    for sy in 0..sh {
        let dy = ry + sy as i32;
        if dy < 0 || dy >= dst_h as i32 {
            continue;
        }
        for sx in 0..sw {
            let dx = rx + sx as i32;
            if dx < 0 || dx >= dst_w as i32 {
                continue;
            }
            let si = ((sy * sw + sx) * 4) as usize;
            let sa = src[si + 3] as u32;
            if sa == 0 {
                continue;
            }
            let di = ((dy as u32 * dst_w + dx as u32) * 4) as usize;
            let inv = 255 - sa;
            for c in 0..4 {
                dst[di + c] = (src[si + c] as u32 + (dst[di + c] as u32 * inv + 127) / 255).min(255) as u8;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{draw_color_emoji_text, measure_text_size};

    #[test]
    fn renders_color_emoji_and_cjk_pixels() {
        let mut buf = vec![0u8; 180 * 44 * 4];
        draw_color_emoji_text(&mut buf, 180, 44, (4, 4, 172, 36), "🎉 切回 ↗", 14.0, (240, 244, 248), true);
        let non_zero_alpha = buf.chunks_exact(4).filter(|px| px[3] > 0).count();
        assert!(non_zero_alpha > 20, "expected rendered glyph pixels, got {non_zero_alpha}");
    }

    #[test]
    fn measures_short_vs_wrapped_long_text() {
        let (short_w, short_h) = measure_text_size("✨ 待命", 12.0, 200.0);
        let (long_w, long_h) = measure_text_size(
            "🔨 正在跑 cargo build --release --manifest-path packages/desktop-native/Cargo.toml ...",
            12.0,
            200.0,
        );
        assert!(short_w > 0.0 && short_h > 0.0, "expected non-zero short metrics: ({short_w}, {short_h})");
        assert!(short_w < long_w, "expected short_w ({short_w}) < long_w ({long_w})");
        assert!(long_h > short_h, "expected long_h ({long_h}) > short_h ({short_h})");
    }
}
