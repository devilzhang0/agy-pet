//! Codex Petdex spritesheet decoder, premultiplied-BGRA renderer, and shadow-clone compositor.

use crate::protocol::ActiveCloneInfo;

pub const CODEX_CELL_WIDTH: u32 = 192;
pub const CODEX_CELL_HEIGHT: u32 = 208;

const CODEX_COLUMNS: u32 = 8;
const MAX_CODEX_ROWS: u32 = 11;
const ALPHA_THRESHOLD: u8 = 8;
const FALLBACK_COLUMNS: &[u32] = &[0];

/// Decoded spritesheet stored in premultiplied BGRA8 layout for Win32 layered windows.
pub struct SpriteSheet {
    width: u32,
    cols: u32,
    rows: u32,
    sprite_version: u8,
    premul_bgra: Vec<u8>,
    valid_cols_by_row: Vec<Vec<u32>>,
}

impl SpriteSheet {
    /// Decodes a WebP or PNG spritesheet from raw bytes and pre-scans non-empty frames.
    pub fn from_bytes(bytes: &[u8], sprite_version: u8) -> Result<Self, String> {
        if bytes.is_empty() {
            return Err("spritesheet buffer is empty".to_string());
        }
        let rgba = image::load_from_memory(bytes)
            .map_err(|err| format!("failed to decode spritesheet: {err}"))?
            .to_rgba8();
        let (width, height) = rgba.dimensions();
        let cols = (width / CODEX_CELL_WIDTH).min(CODEX_COLUMNS);
        let rows = (height / CODEX_CELL_HEIGHT).min(MAX_CODEX_ROWS);
        if cols == 0 || rows == 0 {
            return Err(format!(
                "spritesheet dimensions {width}x{height} smaller than cell {}x{}",
                CODEX_CELL_WIDTH, CODEX_CELL_HEIGHT
            ));
        }
        let premul_bgra = rgba_to_premultiplied_bgra(rgba.as_raw());
        let valid_cols_by_row = scan_non_empty_columns(&premul_bgra, width, rows, cols);
        Ok(Self { width, cols, rows, sprite_version, premul_bgra, valid_cols_by_row })
    }

    /// Returns the declared Codex spritesheet format version (1 or 2).
    pub fn sprite_version(&self) -> u8 {
        self.sprite_version
    }

    /// Returns the non-empty column indices for a given animation row.
    pub fn valid_columns_for_row(&self, row: u32) -> &[u32] {
        match self.valid_cols_by_row.get(row as usize) {
            Some(cols) if !cols.is_empty() => cols.as_slice(),
            _ => FALLBACK_COLUMNS,
        }
    }

    /// Renders a single spritesheet cell into a transparent premultiplied-BGRA buffer.
    pub fn render_frame_premultiplied_bgra(
        &self,
        row: u32,
        col: u32,
        flip_x: bool,
        dst_w: u32,
        dst_h: u32,
        pet_box: (u32, u32, u32, u32),
    ) -> Vec<u8> {
        let total = (dst_w as usize).saturating_mul(dst_h as usize).saturating_mul(4);
        let mut out = vec![0u8; total];
        let (bx, by, bw, bh) = pet_box;
        if dst_w == 0 || dst_h == 0 || bw == 0 || bh == 0 || row >= self.rows || col >= self.cols || bx >= dst_w || by >= dst_h {
            return out;
        }
        let (ox, oy) = (col * CODEX_CELL_WIDTH, row * CODEX_CELL_HEIGHT);
        let (max_dx, max_dy) = (bw.min(dst_w - bx), bh.min(dst_h - by));
        for dy in 0..max_dy {
            let v = map_coord(dy, bh, CODEX_CELL_HEIGHT, false);
            let row_off = ((by + dy) as usize) * (dst_w as usize);
            for dx in 0..max_dx {
                let u = map_coord(dx, bw, CODEX_CELL_WIDTH, flip_x);
                let px = sample_bilinear_bgra(&self.premul_bgra, self.width, ox, oy, u, v);
                let idx = (row_off + (bx + dx) as usize) * 4;
                out[idx..idx + 4].copy_from_slice(&px);
            }
        }
        out
    }

    /// Composites up to 3 active subagent shadow clones beside the main pet at 0.58x scale.
    pub fn composite_clones_premultiplied_bgra(
        &self,
        bgra: &mut [u8],
        dst_w: u32,
        dst_h: u32,
        pet_box: (u32, u32, u32, u32),
        clones: &[ActiveCloneInfo],
        frame_tick: u32,
    ) {
        let expected = (dst_w as usize).saturating_mul(dst_h as usize).saturating_mul(4);
        let (_, _, pet_w, pet_h) = pet_box;
        if clones.is_empty() || bgra.len() < expected || dst_w == 0 || dst_h == 0 || pet_w == 0 || pet_h == 0 {
            return;
        }
        let cw = ((pet_w as f32) * 0.58).round().max(16.0) as u32;
        let ch = ((pet_h as f32) * 0.58).round().max(16.0) as u32;

        for (idx, clone) in clones.iter().take(3).enumerate() {
            let slot = (clone.slot_index as usize).min(2);
            let row = clone.state_row.min(self.rows.saturating_sub(1));
            let valid = self.valid_columns_for_row(row);
            let col = valid[(frame_tick as usize + idx * 2) % valid.len()];
            let phase = (frame_tick as f32) * 0.55 + (slot as f32) * 2.1;
            let bob = ((phase.sin() + 1.0) * 0.5 * (ch as f32 * 0.06)).round() as u32;
            let base_y = dst_h.saturating_sub(ch).saturating_sub(bob);
            let (bx, by, flip_x) = match slot {
                0 => (0, base_y, false),
                1 => (dst_w.saturating_sub(cw), base_y, true),
                _ => (dst_w / 10, base_y.saturating_sub(ch / 5), false),
            };
            let alpha_scale = if clone.merging { 0.45 } else { 0.72 };
            self.composite_clone_cell(bgra, dst_w, dst_h, (bx, by, cw, ch), row, col, flip_x, alpha_scale);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn composite_clone_cell(
        &self,
        bgra: &mut [u8],
        dst_w: u32,
        dst_h: u32,
        rect: (u32, u32, u32, u32),
        row: u32,
        col: u32,
        flip_x: bool,
        alpha_scale: f32,
    ) {
        let (bx, by, bw, bh) = rect;
        if row >= self.rows || col >= self.cols || bx >= dst_w || by >= dst_h {
            return;
        }
        let (ox, oy) = (col * CODEX_CELL_WIDTH, row * CODEX_CELL_HEIGHT);
        let (max_dx, max_dy) = (bw.min(dst_w - bx), bh.min(dst_h - by));
        for dy in 0..max_dy {
            let v = map_coord(dy, bh, CODEX_CELL_HEIGHT, false);
            let row_off = ((by + dy) as usize) * (dst_w as usize);
            for dx in 0..max_dx {
                let u = map_coord(dx, bw, CODEX_CELL_WIDTH, flip_x);
                let src = tint_clone_pixel(sample_bilinear_bgra(&self.premul_bgra, self.width, ox, oy, u, v), alpha_scale);
                if src[3] != 0 {
                    let idx = (row_off + (bx + dx) as usize) * 4;
                    blend_dest_over(&mut bgra[idx..idx + 4], src);
                }
            }
        }
    }
}

/// Maps a 16-way clockwise cursor gaze sector (0..15) to v2 rows 9..10 and columns 0..7.
pub fn resolve_v2_gaze_cell(sector: u8) -> (u32, u32) {
    let clamped = u32::from(sector % 16);
    (9 + (clamped / CODEX_COLUMNS), clamped % CODEX_COLUMNS)
}

fn tint_clone_pixel(px: [u8; 4], alpha_scale: f32) -> [u8; 4] {
    if px[3] == 0 {
        return [0, 0, 0, 0];
    }
    let (b, g, r, a) = (px[0] as f32, px[1] as f32, px[2] as f32, px[3] as f32);
    let a_out = (a * alpha_scale).round().clamp(0.0, 255.0);
    let b_out = ((b * 0.80 + a * 0.28) * alpha_scale).round().clamp(0.0, a_out);
    let g_out = ((g * 0.85 + a * 0.20) * alpha_scale).round().clamp(0.0, a_out);
    let r_out = ((r * 0.65 + a * 0.04) * alpha_scale).round().clamp(0.0, a_out);
    [b_out as u8, g_out as u8, r_out as u8, a_out as u8]
}

fn blend_dest_over(dst: &mut [u8], src: [u8; 4]) {
    let inv_dst_a = 255 - u16::from(dst[3]);
    let out_a = (u16::from(dst[3]) + (u16::from(src[3]) * inv_dst_a + 127) / 255).min(255);
    dst[0] = (u16::from(dst[0]) + (u16::from(src[0]) * inv_dst_a + 127) / 255).min(out_a) as u8;
    dst[1] = (u16::from(dst[1]) + (u16::from(src[1]) * inv_dst_a + 127) / 255).min(out_a) as u8;
    dst[2] = (u16::from(dst[2]) + (u16::from(src[2]) * inv_dst_a + 127) / 255).min(out_a) as u8;
    dst[3] = out_a as u8;
}

fn rgba_to_premultiplied_bgra(rgba: &[u8]) -> Vec<u8> {
    let mut bgra = Vec::with_capacity(rgba.len());
    for px in rgba.chunks_exact(4) {
        let (r, g, b, a) = (u16::from(px[0]), u16::from(px[1]), u16::from(px[2]), u16::from(px[3]));
        bgra.push(((b * a + 127) / 255) as u8);
        bgra.push(((g * a + 127) / 255) as u8);
        bgra.push(((r * a + 127) / 255) as u8);
        bgra.push(px[3]);
    }
    bgra
}

fn scan_non_empty_columns(bgra: &[u8], stride_w: u32, rows: u32, cols: u32) -> Vec<Vec<u32>> {
    (0..rows)
        .map(|row| (0..cols).filter(|&col| cell_has_visible_pixel(bgra, stride_w, row, col)).collect())
        .collect()
}

fn cell_has_visible_pixel(bgra: &[u8], stride_w: u32, row: u32, col: u32) -> bool {
    let (sx, sy) = ((col * CODEX_CELL_WIDTH) as usize, (row * CODEX_CELL_HEIGHT) as usize);
    let stride = stride_w as usize;
    for y in sy..(sy + CODEX_CELL_HEIGHT as usize) {
        let base = y * stride;
        for x in sx..(sx + CODEX_CELL_WIDTH as usize) {
            if bgra[(base + x) * 4 + 3] > ALPHA_THRESHOLD {
                return true;
            }
        }
    }
    false
}

fn map_coord(dst_pos: u32, dst_len: u32, src_len: u32, flip: bool) -> f32 {
    let mut pos = ((dst_pos as f32 + 0.5) * (src_len as f32) / (dst_len as f32)) - 0.5;
    let max_coord = (src_len - 1) as f32;
    if flip {
        pos = max_coord - pos;
    }
    pos.clamp(0.0, max_coord)
}

fn sample_bilinear_bgra(bgra: &[u8], stride_w: u32, ox: u32, oy: u32, u: f32, v: f32) -> [u8; 4] {
    let (x0, y0) = (u.floor() as u32, v.floor() as u32);
    let (x1, y1) = ((x0 + 1).min(CODEX_CELL_WIDTH - 1), (y0 + 1).min(CODEX_CELL_HEIGHT - 1));
    let (fx, fy) = (u - x0 as f32, v - y0 as f32);
    let s = stride_w as usize;
    let i00 = ((oy + y0) as usize * s + (ox + x0) as usize) * 4;
    let i10 = ((oy + y0) as usize * s + (ox + x1) as usize) * 4;
    let i01 = ((oy + y1) as usize * s + (ox + x0) as usize) * 4;
    let i11 = ((oy + y1) as usize * s + (ox + x1) as usize) * 4;
    let w = [(1.0 - fx) * (1.0 - fy), fx * (1.0 - fy), (1.0 - fx) * fy, fx * fy];
    let a = blend4([bgra[i00 + 3], bgra[i10 + 3], bgra[i01 + 3], bgra[i11 + 3]], w);
    let b = blend4([bgra[i00], bgra[i10], bgra[i01], bgra[i11]], w).min(a);
    let g = blend4([bgra[i00 + 1], bgra[i10 + 1], bgra[i01 + 1], bgra[i11 + 1]], w).min(a);
    let r = blend4([bgra[i00 + 2], bgra[i10 + 2], bgra[i01 + 2], bgra[i11 + 2]], w).min(a);
    [b, g, r, a]
}

fn blend4(c: [u8; 4], w: [f32; 4]) -> u8 {
    let v = c[0] as f32 * w[0] + c[1] as f32 * w[1] + c[2] as f32 * w[2] + c[3] as f32 * w[3];
    v.round().clamp(0.0, 255.0) as u8
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::io::Cursor;

    #[test]
    fn resolves_v2_gaze_sectors() {
        assert_eq!(resolve_v2_gaze_cell(0), (9, 0));
        assert_eq!(resolve_v2_gaze_cell(7), (9, 7));
        assert_eq!(resolve_v2_gaze_cell(8), (10, 0));
        assert_eq!(resolve_v2_gaze_cell(15), (10, 7));
        assert_eq!(resolve_v2_gaze_cell(16), (9, 0));
    }

    #[test]
    fn scans_non_empty_columns_renders_and_composites_clones() {
        let mut img = RgbaImage::new(CODEX_CELL_WIDTH * 2, CODEX_CELL_HEIGHT);
        img.put_pixel(CODEX_CELL_WIDTH, 0, Rgba([200, 100, 50, 128]));
        let mut png = Vec::new();
        img.write_to(&mut Cursor::new(&mut png), ImageFormat::Png).expect("encode png");
        let sheet = SpriteSheet::from_bytes(&png, 2).expect("decode sheet");
        assert_eq!(sheet.sprite_version(), 2);
        assert_eq!(sheet.valid_columns_for_row(0), &[1]);
        let mut buf = sheet.render_frame_premultiplied_bgra(
            0, 1, true, CODEX_CELL_WIDTH, CODEX_CELL_HEIGHT, (0, 0, CODEX_CELL_WIDTH, CODEX_CELL_HEIGHT),
        );
        let flipped_idx = ((CODEX_CELL_WIDTH - 1) * 4) as usize;
        assert_eq!(&buf[flipped_idx..flipped_idx + 4], &[25, 50, 100, 128]);
        let clone = ActiveCloneInfo { slot_index: 0, state_row: 0, ..Default::default() };
        sheet.composite_clones_premultiplied_bgra(&mut buf, CODEX_CELL_WIDTH, CODEX_CELL_HEIGHT, (0, 0, CODEX_CELL_WIDTH, CODEX_CELL_HEIGHT), &[clone], 1);
        assert!(buf.chunks_exact(4).filter(|p| p[3] > 0).count() >= 1);
    }
}
