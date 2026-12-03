//! Vector UI overlays (frosted speech bubble and Pomodoro progress ring) via tiny-skia.

use std::f32::consts::PI;
use tiny_skia::{FillRule, LineCap, Paint, Path, PathBuilder, Pixmap, Stroke, Transform};

/// Bounding boxes for the rendered speech bubble (hit-test rect and inner text rect).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BubbleLayout {
    pub rect: (i32, i32, i32, i32),
    pub text_rect: (i32, i32, i32, i32),
}

/// Draws a frosted dark speech bubble pill at the top of the stage and returns its layout.
#[allow(dead_code)]
pub fn draw_speech_bubble_bg(
    bgra: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    scale: f64,
    actionable: bool,
    has_text: bool,
) -> Option<BubbleLayout> {
    if !has_text || dst_w == 0 || dst_h == 0 || !buffer_fits(bgra, dst_w, dst_h) {
        return None;
    }
    let unit = resolve_unit(dst_w, scale);
    let pad_x = (10.0 * unit).round();
    let pad_y = (6.0 * unit).round();
    let content_w = (dst_w as f32 - (8.0 * unit).round() * 2.0 - pad_x * 2.0).max(40.0);
    let content_h = ((dst_h as f32 * 0.23).clamp(42.0 * unit, 68.0 * unit) - pad_y * 2.0).max(16.0);
    Some(draw_speech_bubble_bg_sized(bgra, dst_w, dst_h, scale, actionable, (content_w, content_h)))
}

/// Draws an adaptive speech bubble sized to measured text `(width, height)`, horizontally centered
/// above the pet with a bottom-center pointer triangle.
pub fn draw_speech_bubble_bg_sized(
    bgra: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    scale: f64,
    actionable: bool,
    content_size: (f32, f32),
) -> BubbleLayout {
    if dst_w == 0 || dst_h == 0 || !buffer_fits(bgra, dst_w, dst_h) {
        return BubbleLayout { rect: (0, 0, 0, 0), text_rect: (0, 0, 0, 0) };
    }

    let unit = resolve_unit(dst_w, scale);
    let pad_x = (10.0 * unit).round();
    let pad_y = (6.0 * unit).round();
    let tail_h = (7.0 * unit).round();
    let max_w = (dst_w as f32 - 8.0).max(40.0);
    let min_w = (76.0 * unit).round().min(max_w);
    let pill_w = (content_size.0.max(0.0) + pad_x * 2.0).clamp(min_w, max_w).round();

    let min_h = (28.0 * unit).round();
    let max_h = (dst_h as f32 * 0.34).max(min_h).min((dst_h as f32 - tail_h - 10.0).max(min_h)).round();
    let pill_h = (content_size.1.max(0.0) + pad_y * 2.0).clamp(min_h, max_h).round();

    let x = (((dst_w as f32) - pill_w) * 0.5).max(4.0).round();
    let anchor_bottom = dst_h as f32 * 0.28;
    let top_y = (anchor_bottom - tail_h - pill_h).max((4.0 * unit).round()).round();
    let radius = (12.0 * unit).min(pill_h * 0.45);

    if let Some(mut pixmap) = Pixmap::new(dst_w, dst_h) {
        if let Some(path) = build_bubble_path(x, top_y, pill_w, pill_h, radius, tail_h) {
            paint_bubble_layers(&mut pixmap, &path, unit, actionable);
            composite_pixmap_over_bgra(bgra, pixmap.data());
        }
    }

    let (px, py) = (pad_x as i32, pad_y as i32);
    let rect = (x as i32, top_y as i32, pill_w as i32, (pill_h + tail_h) as i32);
    let text_rect = (
        rect.0 + px,
        rect.1 + py,
        (pill_w as i32 - px * 2).max(16),
        (pill_h as i32 - py * 2).max(14),
    );
    BubbleLayout { rect, text_rect }
}

fn paint_bubble_layers(pixmap: &mut Pixmap, path: &Path, unit: f32, actionable: bool) {
    let mut fill = Paint { anti_alias: true, ..Paint::default() };
    fill.set_color_rgba8(15, 23, 42, 224);
    pixmap.fill_path(path, &fill, FillRule::Winding, Transform::identity(), None);

    if actionable {
        let mut tint = Paint { anti_alias: true, ..Paint::default() };
        tint.set_color_rgba8(16, 185, 129, 34);
        pixmap.fill_path(path, &tint, FillRule::Winding, Transform::identity(), None);

        let mut glow = Paint { anti_alias: true, ..Paint::default() };
        glow.set_color_rgba8(16, 185, 129, 96);
        let glow_stroke = Stroke { width: 3.5 * unit, ..Stroke::default() };
        pixmap.stroke_path(path, &glow, &glow_stroke, Transform::identity(), None);
    }

    let mut border = Paint { anti_alias: true, ..Paint::default() };
    if actionable {
        border.set_color_rgba8(16, 185, 129, 240);
    } else {
        border.set_color_rgba8(148, 163, 184, 96);
    }
    let border_stroke = Stroke { width: (1.5 * unit).max(1.0), ..Stroke::default() };
    pixmap.stroke_path(path, &border, &border_stroke, Transform::identity(), None);
}

/// Draws a circular dark Pomodoro badge with progress arc near the bottom-right corner.
/// Returns the inner `(x, y, w, h)` text rectangle for `MM:SS`.
pub fn draw_pomodoro_ring(
    bgra: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    scale: f64,
    progress: f32,
) -> (i32, i32, i32, i32) {
    if dst_w == 0 || dst_h == 0 || !buffer_fits(bgra, dst_w, dst_h) {
        return (0, 0, 0, 0);
    }

    let unit = resolve_unit(dst_w, scale);
    let diameter = (54.0 * unit).round().min((dst_w.min(dst_h) as f32) * 0.45).max(28.0);
    let radius = diameter * 0.5;
    let pad = (8.0 * unit).round();
    let cx = (dst_w as f32 - pad - radius).max(radius);
    let cy = (dst_h as f32 - pad - radius).max(radius);
    let stroke_w = (3.5 * unit).max(2.0);
    let ring_r = (radius - stroke_w * 0.75).max(4.0);

    if let Some(mut pixmap) = Pixmap::new(dst_w, dst_h) {
        if let Some(bg_circle) = PathBuilder::from_circle(cx, cy, radius) {
            let mut bg = Paint { anti_alias: true, ..Paint::default() };
            bg.set_color_rgba8(15, 23, 42, 228);
            pixmap.fill_path(&bg_circle, &bg, FillRule::Winding, Transform::identity(), None);
        }

        if let Some(track) = PathBuilder::from_circle(cx, cy, ring_r) {
            let mut paint = Paint { anti_alias: true, ..Paint::default() };
            paint.set_color_rgba8(148, 163, 184, 72);
            let stroke = Stroke { width: stroke_w, ..Stroke::default() };
            pixmap.stroke_path(&track, &paint, &stroke, Transform::identity(), None);
        }

        let clamped = progress.clamp(0.0, 1.0);
        if clamped > 0.005 {
            if let Some(arc) = build_arc_path(cx, cy, ring_r, clamped) {
                let mut paint = Paint { anti_alias: true, ..Paint::default() };
                if clamped >= 0.30 {
                    paint.set_color_rgba8(16, 185, 129, 250);
                } else {
                    paint.set_color_rgba8(139, 92, 246, 250);
                }
                let stroke = Stroke { width: stroke_w, line_cap: LineCap::Round, ..Stroke::default() };
                pixmap.stroke_path(&arc, &paint, &stroke, Transform::identity(), None);
            }
        }
        composite_pixmap_over_bgra(bgra, pixmap.data());
    }

    let inner_w = (diameter * 0.80).round() as i32;
    let inner_h = (diameter * 0.44).round() as i32;
    ((cx.round() as i32) - inner_w / 2, (cy.round() as i32) - inner_h / 2, inner_w, inner_h)
}

fn resolve_unit(dst_w: u32, scale: f64) -> f32 {
    let from_w = (dst_w as f32) / 240.0;
    let min_unit = (scale.clamp(0.5, 2.5) as f32) * 0.5;
    from_w.max(min_unit).max(0.5)
}

fn buffer_fits(bgra: &[u8], dst_w: u32, dst_h: u32) -> bool {
    bgra.len() >= (dst_w as usize).saturating_mul(dst_h as usize).saturating_mul(4)
}

fn build_bubble_path(x: f32, y: f32, w: f32, h: f32, r: f32, tail_h: f32) -> Option<Path> {
    let mut pb = PathBuilder::new();
    let (x2, y2) = (x + w, y + h);
    let mid_x = x + w * 0.5;
    let tail_half_w = (tail_h * 0.85).min(w * 0.15);

    pb.move_to(x + r, y);
    pb.line_to(x2 - r, y);
    pb.quad_to(x2, y, x2, y + r);
    pb.line_to(x2, y2 - r);
    pb.quad_to(x2, y2, x2 - r, y2);
    pb.line_to(mid_x + tail_half_w, y2);
    pb.line_to(mid_x, y2 + tail_h);
    pb.line_to(mid_x - tail_half_w, y2);
    pb.line_to(x + r, y2);
    pb.quad_to(x, y2, x, y2 - r);
    pb.line_to(x, y + r);
    pb.quad_to(x, y, x + r, y);
    pb.close();
    pb.finish()
}

fn build_arc_path(cx: f32, cy: f32, radius: f32, progress: f32) -> Option<Path> {
    let steps = ((progress * 48.0).ceil() as u32).max(2);
    let start_angle = -PI * 0.5;
    let sweep = progress * PI * 2.0;
    let mut pb = PathBuilder::new();

    for i in 0..=steps {
        let angle = start_angle + sweep * (i as f32 / steps as f32);
        let px = cx + radius * angle.cos();
        let py = cy + radius * angle.sin();
        if i == 0 {
            pb.move_to(px, py);
        } else {
            pb.line_to(px, py);
        }
    }
    pb.finish()
}

/// Composites premultiplied BGRA8 source pixels over a premultiplied BGRA8 destination buffer.
pub fn blend_premultiplied_bgra(dst: &mut [u8], src: &[u8]) {
    for (d, s) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
        let sa = s[3];
        if sa == 0 {
            continue;
        }
        if sa == 255 {
            d.copy_from_slice(s);
            continue;
        }
        let inv_sa = 255 - u16::from(sa);
        let out_a = (u16::from(sa) + (u16::from(d[3]) * inv_sa + 127) / 255).min(255);
        d[0] = (u16::from(s[0]) + (u16::from(d[0]) * inv_sa + 127) / 255).min(out_a) as u8;
        d[1] = (u16::from(s[1]) + (u16::from(d[1]) * inv_sa + 127) / 255).min(out_a) as u8;
        d[2] = (u16::from(s[2]) + (u16::from(d[2]) * inv_sa + 127) / 255).min(out_a) as u8;
        d[3] = out_a as u8;
    }
}

/// Composites tiny-skia premultiplied RGBA8 pixels over a Win32 premultiplied BGRA8 buffer.
fn composite_pixmap_over_bgra(dst_bgra: &mut [u8], src_rgba: &[u8]) {
    for (dst, src) in dst_bgra.chunks_exact_mut(4).zip(src_rgba.chunks_exact(4)) {
        let sa = u16::from(src[3]);
        if sa == 0 {
            continue;
        }
        let inv_sa = 255 - sa;
        let out_a = (sa + (u16::from(dst[3]) * inv_sa + 127) / 255).min(255);
        // Swap R (src[0]) <-> B (src[2]) while blending premultiplied channels.
        dst[0] = (u16::from(src[2]) + (u16::from(dst[0]) * inv_sa + 127) / 255).min(out_a) as u8;
        dst[1] = (u16::from(src[1]) + (u16::from(dst[1]) * inv_sa + 127) / 255).min(out_a) as u8;
        dst[2] = (u16::from(src[0]) + (u16::from(dst[2]) * inv_sa + 127) / 255).min(out_a) as u8;
        dst[3] = out_a as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bubble_returns_none_without_text_and_draws_pixels_with_text() {
        let mut buf = vec![0u8; 240 * 290 * 4];
        assert!(draw_speech_bubble_bg(&mut buf, 240, 290, 1.0, false, false).is_none());

        let layout = draw_speech_bubble_bg(&mut buf, 240, 290, 1.0, true, true)
            .expect("bubble layout");
        assert!(layout.rect.2 > 100 && layout.text_rect.2 > 80);
        assert!(buf.chunks_exact(4).any(|px| px[3] > 200));
    }

    #[test]
    fn sized_bubble_adapts_between_compact_and_tall_layouts() {
        let mut compact_buf = vec![0u8; 240 * 290 * 4];
        let compact = draw_speech_bubble_bg_sized(&mut compact_buf, 240, 290, 1.0, false, (44.0, 16.0));
        let mut tall_buf = vec![0u8; 240 * 290 * 4];
        let tall = draw_speech_bubble_bg_sized(&mut tall_buf, 240, 290, 1.0, true, (210.0, 68.0));

        assert!(compact.rect.2 < tall.rect.2, "compact width {} should be < tall {}", compact.rect.2, tall.rect.2);
        assert!(compact.rect.3 < tall.rect.3, "compact height {} should be < tall {}", compact.rect.3, tall.rect.3);
        assert!(compact.rect.0 > tall.rect.0, "compact bubble should be horizontally centered");
        assert!(compact_buf.chunks_exact(4).any(|px| px[3] > 200));
        assert!(tall_buf.chunks_exact(4).any(|px| px[3] > 200));
    }

    #[test]
    fn pomodoro_ring_draws_and_returns_inner_box() {
        let mut buf = vec![0u8; 240 * 290 * 4];
        let text_box = draw_pomodoro_ring(&mut buf, 240, 290, 1.0, 0.75);
        assert!(text_box.2 > 20 && text_box.3 > 10);
        assert!(buf.chunks_exact(4).any(|px| px[3] > 200));
    }

    #[test]
    fn blend_premultiplied_bgra_handles_transparent_opaque_and_semi() {
        // 3 pixels: [transparent src, opaque src, 50% semi-transparent src]
        let mut dst = vec![
            10, 20, 30, 255, // untouched
            10, 20, 30, 255, // overwritten
            200, 100, 0, 255, // blended with 50% red (0, 0, 128, 128)
        ];
        let src = vec![
            99, 99, 99, 0,
            1, 2, 3, 255,
            0, 0, 128, 128,
        ];
        blend_premultiplied_bgra(&mut dst, &src);
        assert_eq!(&dst[0..4], &[10, 20, 30, 255]);
        assert_eq!(&dst[4..8], &[1, 2, 3, 255]);
        // inv_sa = 127: B = (200*127+127)/255 = 100, G = (100*127+127)/255 = 50, R = 128, A = 255
        assert_eq!(&dst[8..12], &[100, 50, 128, 255]);
    }
}
