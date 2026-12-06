//! Shared 60fps click-through VFX choreography engine & 4x4 premultiplied BGRA atlas loader
//! for experimental Digimon ranged & sustained signature skills on Windows and Linux.
#![allow(dead_code)]
use aieyes_core::{digimon::DigimonVfxSpec, pets::PetState};
use std::f64::consts::PI;

pub const VFX_FRAME_MS: u64 = 16;
pub const VFX_POLL_MS: u64 = 42;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn intersect(self, other: Rect) -> Rect {
        let x0 = self.x.max(other.x);
        let y0 = self.y.max(other.y);
        let x1 = (self.x + self.w).min(other.x + other.w);
        let y1 = (self.y + self.h).min(other.y + other.h);
        if x1 <= x0 || y1 <= y0 {
            Rect::default()
        } else {
            Rect {
                x: x0,
                y: y0,
                w: x1 - x0,
                h: y1 - y0,
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum VfxDrawCmd {
    Glow {
        x: f64,
        y: f64,
        radius: f64,
        rgb: [u8; 3],
        alpha: f64,
    },
    Tether {
        x0: f64,
        y0: f64,
        x1: f64,
        y1: f64,
        thickness: f64,
        alpha: f64,
    },
    Sprite {
        cell: usize,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        alpha: f64,
        rotation: f64,
        flip_x: bool,
    },
}

pub struct VfxAtlas {
    pub path: String,
    pub cell_width: u32,
    pub cell_height: u32,
    pub cells: Vec<Vec<u8>>,
}

impl VfxAtlas {
    pub fn load(path: &str) -> Option<Self> {
        if path.is_empty() {
            return None;
        }
        let file = std::fs::File::open(path).ok()?;
        let mut decoder = png::Decoder::new(std::io::BufReader::new(file));
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().ok()?;
        let (width, height) = (reader.info().width, reader.info().height);
        let (cols, rows) = (4u32, 4u32);
        if width < 64
            || height < 64
            || !width.is_multiple_of(cols)
            || !height.is_multiple_of(rows)
            || u64::from(width) * u64::from(height) > 16_000_000
        {
            return None;
        }
        let mut pixels = vec![0; reader.output_buffer_size()?];
        let info = reader.next_frame(&mut pixels).ok()?;
        if info.color_type != png::ColorType::Rgba {
            return None;
        }
        pixels.truncate(info.buffer_size());
        for pixel in pixels.as_chunks_mut::<4>().0 {
            pixel.swap(0, 2);
            let alpha = u16::from(pixel[3]);
            for channel in &mut pixel[..3] {
                *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
            }
        }
        let cell_width = width / cols;
        let cell_height = height / rows;
        let cells = (0..cols * rows)
            .map(|index| {
                let mut cell = vec![0u8; (cell_width * cell_height * 4) as usize];
                for y in 0..cell_height {
                    let src = ((index / cols * cell_height + y) * width
                        + (index % cols) * cell_width) as usize
                        * 4;
                    let dst = (y * cell_width * 4) as usize;
                    cell[dst..dst + (cell_width * 4) as usize]
                        .copy_from_slice(&pixels[src..src + (cell_width * 4) as usize]);
                }
                cell
            })
            .collect();
        Some(Self {
            path: path.to_owned(),
            cell_width,
            cell_height,
            cells,
        })
    }
}

/// Automatically flips Digimon to face left when docked near the right monitor edge
/// so long-range missiles, flames, and solar orbs travel across open desktop space.
pub fn should_flip_left(
    digimon_enabled: bool,
    pet_left: f64,
    pet_right: f64,
    work_left: f64,
    work_right: f64,
    max_reach: f64,
    scale: f64,
) -> bool {
    if !digimon_enabled {
        return false;
    }
    let space_right = (work_right - pet_right).max(0.0);
    let space_left = (pet_left - work_left).max(0.0);
    let needed = (max_reach.max(220.0) * scale)
        .min(260.0 * scale)
        .max(180.0 * scale);
    space_right < needed && space_left > space_right + 32.0 * scale
}

pub fn max_reach_for_state(state: &PetState) -> f64 {
    let a = state.vfx.as_ref().map_or(0.0, |v| v.reach);
    let b = state.alt_vfx.as_ref().map_or(0.0, |v| v.reach);
    a.max(b)
}

#[derive(Debug, Clone)]
struct VfxBurst {
    spec: DigimonVfxSpec,
    started_ms: u64,
    spawn_anchor_x: f64,
    spawn_anchor_y: f64,
    dir: f64,
    scale: f64,
    seed: u64,
}

#[derive(Debug, Default)]
pub struct VfxEngine {
    bursts: Vec<VfxBurst>,
    last_anim_sig: String,
    last_fired_key: String,
    seed: u64,
}

impl VfxEngine {
    pub fn clear(&mut self) {
        self.bursts.clear();
        self.last_fired_key.clear();
    }

    pub fn has_active_bursts(&self) -> bool {
        !self.bursts.is_empty()
    }

    pub fn has_vfx_spec(state: &PetState) -> bool {
        state.vfx.is_some() || state.alt_vfx.is_some()
    }

    fn anchor_in_rect(spec: &DigimonVfxSpec, sprite_rect: Rect, flip_left: bool) -> (f64, f64) {
        let ox = if flip_left {
            1.0 - spec.origin_x
        } else {
            spec.origin_x
        };
        (
            sprite_rect.x + sprite_rect.w * ox,
            sprite_rect.y + sprite_rect.h * spec.origin_y,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn step(
        &mut self,
        now_ms: u64,
        enabled: bool,
        reduced: bool,
        state: &PetState,
        anim_elapsed_ms: u64,
        sprite_rect: Rect,
        scale: f64,
        flip_left: bool,
    ) -> bool {
        if !enabled || reduced {
            self.clear();
            return false;
        }
        let extra_sig = state
            .extra_rows
            .iter()
            .map(|r| format!("{}:{}", r.row, r.frames))
            .collect::<Vec<_>>()
            .join(",");
        let anim_sig = format!(
            "{}:{}:{}:{}:{}|{}|{}",
            state.row,
            state.frames,
            state.alt_row.unwrap_or(255),
            state.alt_frames.unwrap_or(0),
            extra_sig,
            state.vfx.as_ref().map_or("", |v| v.kind.as_str()),
            state.alt_vfx.as_ref().map_or("", |v| v.kind.as_str()),
        );
        if anim_sig != self.last_anim_sig {
            self.last_anim_sig = anim_sig;
            self.last_fired_key.clear();
        }

        if Self::has_vfx_spec(state) {
            let (cycle, is_alt, frame_in_row) =
                aieyes_core::pets::animation_cursor(state, anim_elapsed_ms);
            let active_spec = if is_alt {
                state.alt_vfx.as_ref()
            } else {
                state.vfx.as_ref()
            };
            if let Some(spec) = active_spec
                && frame_in_row >= spec.trigger_frame
            {
                let fire_key = format!("{}#{}#{}", self.last_anim_sig, cycle, u8::from(is_alt));
                if fire_key != self.last_fired_key {
                    self.last_fired_key = fire_key;
                    self.seed = self.seed.wrapping_add(1);
                    let (ax, ay) = Self::anchor_in_rect(spec, sprite_rect, flip_left);
                    self.bursts.push(VfxBurst {
                        spec: spec.clone(),
                        started_ms: now_ms,
                        spawn_anchor_x: ax,
                        spawn_anchor_y: ay,
                        dir: if flip_left { -1.0 } else { 1.0 },
                        scale,
                        seed: self.seed,
                    });
                    if self.bursts.len() > 4 {
                        let excess = self.bursts.len() - 4;
                        self.bursts.drain(0..excess);
                    }
                }
            }
        }

        self.bursts
            .retain(|b| now_ms.saturating_sub(b.started_ms) < b.spec.duration_ms.max(200));
        !self.bursts.is_empty()
    }

    pub fn corridor_rect(
        &self,
        state: &PetState,
        sprite_rect: Rect,
        work_rect: Rect,
        scale: f64,
        flip_left: bool,
    ) -> Rect {
        let max_burst_reach = self
            .bursts
            .iter()
            .map(|b| b.spec.reach * b.scale)
            .fold(0.0_f64, f64::max);
        let reach_pad = max_burst_reach.max(max_reach_for_state(state) * scale) + 150.0 * scale;
        let back_pad = 85.0 * scale;
        let vert_top = 140.0 * scale;
        let vert_bottom = 135.0 * scale;
        let raw = if flip_left {
            Rect {
                x: sprite_rect.x - reach_pad,
                y: sprite_rect.y - vert_top,
                w: sprite_rect.w + reach_pad + back_pad,
                h: sprite_rect.h + vert_top + vert_bottom,
            }
        } else {
            Rect {
                x: sprite_rect.x - back_pad,
                y: sprite_rect.y - vert_top,
                w: sprite_rect.w + reach_pad + back_pad,
                h: sprite_rect.h + vert_top + vert_bottom,
            }
        };
        if work_rect.w > 0.0 && work_rect.h > 0.0 {
            raw.intersect(work_rect)
        } else {
            raw
        }
    }

    pub fn render_commands(
        &self,
        now_ms: u64,
        sprite_rect: Rect,
        overlay_rect: Rect,
    ) -> Vec<VfxDrawCmd> {
        let mut out = Vec::with_capacity(48);
        for burst in &self.bursts {
            let (ax, ay) = if matches!(burst.spec.kind.as_str(), "tether_claw" | "flame_stream") {
                Self::anchor_in_rect(&burst.spec, sprite_rect, burst.dir < 0.0)
            } else {
                (burst.spawn_anchor_x, burst.spawn_anchor_y)
            };
            append_burst_commands(
                burst,
                now_ms,
                ax - overlay_rect.x,
                ay - overlay_rect.y,
                &mut out,
            );
        }
        out
    }
}

#[inline]
fn blend_premul_bgra(dst: &mut [u8], sb: u8, sg: u8, sr: u8, sa: u8) {
    if sa == 0 {
        return;
    }
    if sa == 255 {
        dst[0] = sb;
        dst[1] = sg;
        dst[2] = sr;
        dst[3] = 255;
        return;
    }
    let inv = 255 - u16::from(sa);
    dst[0] = (u16::from(sb) + (u16::from(dst[0]) * inv + 127) / 255).min(255) as u8;
    dst[1] = (u16::from(sg) + (u16::from(dst[1]) * inv + 127) / 255).min(255) as u8;
    dst[2] = (u16::from(sr) + (u16::from(dst[2]) * inv + 127) / 255).min(255) as u8;
    dst[3] = (u16::from(sa) + (u16::from(dst[3]) * inv + 127) / 255).min(255) as u8;
}

/// Rasterize VFX draw commands into a premultiplied BGRA pixel buffer (shared by Windows
/// `UpdateLayeredWindow` and Linux Cairo `Format::ARgb32`).
pub fn rasterize(
    cmds: &[VfxDrawCmd],
    atlas: &VfxAtlas,
    buf: &mut [u8],
    width: usize,
    height: usize,
    dpi_scale: f64,
) {
    buf.fill(0);
    if width == 0 || height == 0 || cmds.is_empty() || dpi_scale <= 0.0 {
        return;
    }
    let cw = atlas.cell_width as usize;
    let ch = atlas.cell_height as usize;

    for cmd in cmds {
        match *cmd {
            VfxDrawCmd::Glow {
                x,
                y,
                radius,
                rgb,
                alpha,
            } => {
                let cx = x * dpi_scale;
                let cy = y * dpi_scale;
                let r = radius * dpi_scale;
                if r < 1.0 || alpha <= 0.01 {
                    continue;
                }
                let x0 = (cx - r).floor().max(0.0) as usize;
                let y0 = (cy - r).floor().max(0.0) as usize;
                let x1 = ((cx + r).ceil().max(0.0) as usize).min(width);
                let y1 = ((cy + r).ceil().max(0.0) as usize).min(height);
                let inv_r = 1.0 / r;
                for py in y0..y1 {
                    let dy = py as f64 + 0.5 - cy;
                    let row_off = py * width * 4;
                    for px in x0..x1 {
                        let dx = px as f64 + 0.5 - cx;
                        let dist_norm = (dx * dx + dy * dy).sqrt() * inv_r;
                        if dist_norm >= 1.0 {
                            continue;
                        }
                        let t = 1.0 - dist_norm;
                        let a = (t * t * alpha).clamp(0.0, 1.0);
                        let sa = (a * 255.0).round() as u8;
                        if sa == 0 {
                            continue;
                        }
                        let sb = ((u16::from(rgb[2]) * u16::from(sa) + 127) / 255) as u8;
                        let sg = ((u16::from(rgb[1]) * u16::from(sa) + 127) / 255) as u8;
                        let sr = ((u16::from(rgb[0]) * u16::from(sa) + 127) / 255) as u8;
                        let off = row_off + px * 4;
                        blend_premul_bgra(&mut buf[off..off + 4], sb, sg, sr, sa);
                    }
                }
            }
            VfxDrawCmd::Tether {
                x0,
                y0,
                x1,
                y1,
                thickness,
                alpha,
            } => {
                let ax = x0 * dpi_scale;
                let ay = y0 * dpi_scale;
                let bx = x1 * dpi_scale;
                let by = y1 * dpi_scale;
                let dx = bx - ax;
                let dy = by - ay;
                let len_sq = dx * dx + dy * dy;
                if len_sq < 4.0 || alpha <= 0.01 {
                    continue;
                }
                let len = len_sq.sqrt();
                let outer_r = (thickness * 0.95 * dpi_scale).max(1.8);
                let inner_r = (thickness * 0.48 * dpi_scale).max(0.9);
                let pad = outer_r + 2.0;
                let min_x = (ax.min(bx) - pad).floor().max(0.0) as usize;
                let min_y = (ay.min(by) - pad).floor().max(0.0) as usize;
                let max_x = ((ax.max(bx) + pad).ceil().max(0.0) as usize).min(width);
                let max_y = ((ay.max(by) + pad).ceil().max(0.0) as usize).min(height);
                let seg_pitch = (thickness * 2.4 * dpi_scale).max(5.0);
                for py in min_y..max_y {
                    let fy = py as f64 + 0.5;
                    let row_off = py * width * 4;
                    for px in min_x..max_x {
                        let fx = px as f64 + 0.5;
                        let t = (((fx - ax) * dx + (fy - ay) * dy) / len_sq).clamp(0.0, 1.0);
                        let cx = ax + dx * t;
                        let cy = ay + dy * t;
                        let d = ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
                        if d >= outer_r + 1.0 {
                            continue;
                        }
                        let cov = (outer_r + 0.5 - d).clamp(0.0, 1.0) * alpha;
                        let sa = (cov * 255.0).round() as u8;
                        if sa == 0 {
                            continue;
                        }
                        let inner_blend = (inner_r + 0.5 - d).clamp(0.0, 1.0);
                        let ridge = ((t * len) % seg_pitch) < (seg_pitch * 0.42);
                        let (ir, ig, ib) = if ridge {
                            (96.0, 110.0, 128.0)
                        } else {
                            (204.0, 214.0, 228.0)
                        };
                        let r = 28.0 * (1.0 - inner_blend) + ir * inner_blend;
                        let g = 25.0 * (1.0 - inner_blend) + ig * inner_blend;
                        let b = 23.0 * (1.0 - inner_blend) + ib * inner_blend;
                        let sb = (b * cov).round().clamp(0.0, f64::from(sa)) as u8;
                        let sg = (g * cov).round().clamp(0.0, f64::from(sa)) as u8;
                        let sr = (r * cov).round().clamp(0.0, f64::from(sa)) as u8;
                        let off = row_off + px * 4;
                        blend_premul_bgra(&mut buf[off..off + 4], sb, sg, sr, sa);
                    }
                }
            }
            VfxDrawCmd::Sprite {
                cell,
                x,
                y,
                w,
                h,
                alpha,
                rotation,
                flip_x,
            } => {
                let Some(src) = atlas.cells.get(cell) else {
                    continue;
                };
                let dw = w * dpi_scale;
                let dh = h * dpi_scale;
                let cx = x * dpi_scale;
                let cy = y * dpi_scale;
                let alpha = alpha.clamp(0.0, 1.0);
                if dw < 1.0 || dh < 1.0 || alpha <= 0.01 || cw == 0 || ch == 0 {
                    continue;
                }
                let cos_r = (-rotation).cos();
                let sin_r = (-rotation).sin();
                let half_w = dw * 0.5;
                let half_h = dh * 0.5;
                let bound_x = half_w * cos_r.abs() + half_h * sin_r.abs();
                let bound_y = half_w * sin_r.abs() + half_h * cos_r.abs();
                let min_x = (cx - bound_x).floor().max(0.0) as usize;
                let min_y = (cy - bound_y).floor().max(0.0) as usize;
                let max_x = ((cx + bound_x).ceil().max(0.0) as usize).min(width);
                let max_y = ((cy + bound_y).ceil().max(0.0) as usize).min(height);
                let inv_dw = 1.0 / dw;
                let inv_dh = 1.0 / dh;
                let cwf = cw as f64;
                let chf = ch as f64;
                for py in min_y..max_y {
                    let dy = py as f64 + 0.5 - cy;
                    let row_off = py * width * 4;
                    for px in min_x..max_x {
                        let dx = px as f64 + 0.5 - cx;
                        let lx = dx * cos_r - dy * sin_r;
                        let ly = dx * sin_r + dy * cos_r;
                        let mut u = lx * inv_dw + 0.5;
                        let v = ly * inv_dh + 0.5;
                        if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
                            continue;
                        }
                        if flip_x {
                            u = 1.0 - u;
                        }
                        let sx = (u * cwf - 0.5).clamp(0.0, cwf - 1.001);
                        let sy = (v * chf - 0.5).clamp(0.0, chf - 1.001);
                        let x0 = sx as usize;
                        let y0 = sy as usize;
                        let x1 = (x0 + 1).min(cw - 1);
                        let y1 = (y0 + 1).min(ch - 1);
                        let fx = sx - x0 as f64;
                        let fy = sy - y0 as f64;
                        let w00 = (1.0 - fx) * (1.0 - fy);
                        let w10 = fx * (1.0 - fy);
                        let w01 = (1.0 - fx) * fy;
                        let w11 = fx * fy;
                        let i00 = (y0 * cw + x0) * 4;
                        let i10 = (y0 * cw + x1) * 4;
                        let i01 = (y1 * cw + x0) * 4;
                        let i11 = (y1 * cw + x1) * 4;
                        let a_raw = f64::from(src[i00 + 3]) * w00
                            + f64::from(src[i10 + 3]) * w10
                            + f64::from(src[i01 + 3]) * w01
                            + f64::from(src[i11 + 3]) * w11;
                        let sa = (a_raw * alpha).round().clamp(0.0, 255.0) as u8;
                        if sa == 0 {
                            continue;
                        }
                        let sample = |ch_idx: usize| -> u8 {
                            let val = f64::from(src[i00 + ch_idx]) * w00
                                + f64::from(src[i10 + ch_idx]) * w10
                                + f64::from(src[i01 + ch_idx]) * w01
                                + f64::from(src[i11 + ch_idx]) * w11;
                            (val * alpha).round().clamp(0.0, f64::from(sa)) as u8
                        };
                        let off = row_off + px * 4;
                        blend_premul_bgra(
                            &mut buf[off..off + 4],
                            sample(0),
                            sample(1),
                            sample(2),
                            sa,
                        );
                    }
                }
            }
        }
    }
}

fn append_burst_commands(
    burst: &VfxBurst,
    now_ms: u64,
    ox: f64,
    oy: f64,
    out: &mut Vec<VfxDrawCmd>,
) {
    let dur_ms = burst.spec.duration_ms.max(200) as f64;
    let elapsed_ms = now_ms.saturating_sub(burst.started_ms) as f64;
    let elapsed_sec = elapsed_ms / 1000.0;
    let p = (elapsed_ms / dur_ms).clamp(0.0, 1.0);
    let s = burst.scale;
    let sc = s * burst.spec.scale;
    let reach = burst.spec.reach * s;
    let dir = burst.dir;
    let flip = dir < 0.0;

    match burst.spec.kind.as_str() {
        "missile_salvo" => {
            let launches = [
                (0.00_f64, -10.0 * s, -18.0 * s, 1.00_f64),
                (0.11, 12.0 * s, 15.0 * s, 0.90),
            ];
            for (idx, (delay, dy, arc, reach_mul)) in launches.into_iter().enumerate() {
                let local_t = (p - delay) / (1.0 - delay);
                if local_t <= 0.0 {
                    continue;
                }
                let m_reach = reach * reach_mul;
                let flight_end = 0.62;
                if local_t < 0.14 {
                    let f = 1.0 - local_t / 0.14;
                    out.push(VfxDrawCmd::Sprite {
                        cell: 8,
                        x: ox + dir * 10.0 * s,
                        y: oy + dy,
                        w: 46.0 * sc * (0.7 + 0.5 * f),
                        h: 46.0 * sc * (0.7 + 0.5 * f),
                        alpha: f * 0.9,
                        rotation: 0.0,
                        flip_x: flip,
                    });
                }
                if local_t < flight_end {
                    let u = local_t / flight_end;
                    let accel = 0.18 * u + 0.82 * u * u;
                    let mx = ox + dir * m_reach * accel;
                    let my = oy + dy + arc * (u * PI).sin();
                    let slope_y = arc * PI * (u * PI).cos();
                    let slope_x = (m_reach * (0.18 + 1.64 * u)).max(1.0);
                    let pitch = slope_y.atan2(slope_x) * dir;
                    for k in 1..=4 {
                        let kf = k as f64;
                        let tu = u - kf * 0.095;
                        if tu <= 0.0 {
                            continue;
                        }
                        let t_accel = 0.18 * tu + 0.82 * tu * tu;
                        let sx = ox + dir * (m_reach * t_accel - 20.0 * sc);
                        let sy = oy + dy + arc * (tu * PI).sin() - kf * 1.8 * s;
                        let puff_size = (18.0 + kf * 6.0) * sc;
                        let puff_alpha = ((1.0 - kf * 0.2) * (1.0 - u * 0.15) * 0.74).max(0.0);
                        out.push(VfxDrawCmd::Sprite {
                            cell: 12,
                            x: sx,
                            y: sy,
                            w: puff_size,
                            h: puff_size,
                            alpha: puff_alpha,
                            rotation: kf * 0.4,
                            flip_x: false,
                        });
                    }
                    out.push(VfxDrawCmd::Sprite {
                        cell: 14,
                        x: mx - dir * 28.0 * sc,
                        y: my,
                        w: 30.0 * sc,
                        h: 26.0 * sc,
                        alpha: 0.88,
                        rotation: 0.0,
                        flip_x: flip,
                    });
                    out.push(VfxDrawCmd::Sprite {
                        cell: 0,
                        x: mx,
                        y: my,
                        w: 82.0 * sc,
                        h: 82.0 * sc,
                        alpha: 1.0,
                        rotation: pitch,
                        flip_x: flip,
                    });
                } else {
                    let e = (local_t - flight_end) / (1.0 - flight_end);
                    let ex = ox + dir * m_reach;
                    let ey = oy + dy;
                    let ring_size = (36.0 + 76.0 * e) * sc;
                    out.push(VfxDrawCmd::Glow {
                        x: ex,
                        y: ey,
                        radius: (42.0 + 28.0 * e) * sc,
                        rgb: [255, 115, 25],
                        alpha: (1.0 - e) * 0.38,
                    });
                    if e < 0.70 {
                        out.push(VfxDrawCmd::Sprite {
                            cell: 15,
                            x: ex,
                            y: ey,
                            w: ring_size,
                            h: ring_size,
                            alpha: (1.0 - e / 0.70) * 0.88,
                            rotation: idx as f64 * 0.7,
                            flip_x: false,
                        });
                    }
                    let exp_cell = if e < 0.18 {
                        8
                    } else if e < 0.44 {
                        9
                    } else if e < 0.74 {
                        10
                    } else {
                        11
                    };
                    let exp_size = (82.0 + 28.0 * ((e * 1.2).min(1.0) * PI * 0.5).sin()) * sc;
                    let exp_alpha = if e < 0.78 {
                        1.0
                    } else {
                        1.0 - (e - 0.78) / 0.22
                    };
                    out.push(VfxDrawCmd::Sprite {
                        cell: exp_cell,
                        x: ex,
                        y: ey,
                        w: exp_size,
                        h: exp_size,
                        alpha: exp_alpha,
                        rotation: 0.0,
                        flip_x: false,
                    });
                    if e > 0.35 {
                        let se = (e - 0.35) / 0.65;
                        out.push(VfxDrawCmd::Sprite {
                            cell: 12,
                            x: ex - dir * 16.0 * sc * se,
                            y: ey - 20.0 * sc * se,
                            w: 42.0 * sc * (0.8 + 0.4 * se),
                            h: 42.0 * sc * (0.8 + 0.4 * se),
                            alpha: (1.0 - se) * 0.65,
                            rotation: se,
                            flip_x: false,
                        });
                    }
                }
            }
        }
        "flame_stream" => {
            let extend = (p / 0.16).min(1.0);
            let tail_cut = if p > 0.76 { (p - 0.76) / 0.24 } else { 0.0 };
            let fade = if p > 0.80 {
                1.0 - (p - 0.80) / 0.20
            } else {
                1.0
            };
            let active_len = reach * extend;
            if tail_cut < 0.7 {
                out.push(VfxDrawCmd::Glow {
                    x: ox + dir * 22.0 * sc,
                    y: oy,
                    radius: 52.0 * sc,
                    rgb: [255, 132, 24],
                    alpha: (1.0 - tail_cut) * 0.48,
                });
                let muzzle = 54.0 * sc * (0.85 + 0.2 * (elapsed_sec * 28.0).sin());
                out.push(VfxDrawCmd::Sprite {
                    cell: 8,
                    x: ox + dir * 16.0 * sc,
                    y: oy,
                    w: muzzle,
                    h: muzzle,
                    alpha: (1.0 - tail_cut) * 0.9,
                    rotation: elapsed_sec * 4.0,
                    flip_x: flip,
                });
            }
            let seg_count = 6usize;
            for i in 0..seg_count {
                let phase = (elapsed_sec * 3.4 + i as f64 / seg_count as f64).fract();
                if phase > extend || phase < tail_cut * 0.85 {
                    continue;
                }
                let dist = active_len * (0.10 + 0.90 * phase);
                let fx = ox + dir * dist;
                let wobble = (elapsed_sec * 18.0 + i as f64 * 1.7).sin() * (4.0 + 8.0 * phase) * s;
                let fy = oy + wobble - phase * 6.0 * s;
                let w = (100.0 + 66.0 * phase) * sc;
                let h = (84.0 + 60.0 * phase) * sc;
                let cell = if ((elapsed_sec * 14.0) as usize + i).is_multiple_of(2) {
                    4
                } else {
                    5
                };
                let seg_alpha = (phase / 0.15).min(1.0)
                    * (1.0 - ((phase - 0.75) / 0.25).max(0.0) * 0.45)
                    * fade;
                out.push(VfxDrawCmd::Sprite {
                    cell,
                    x: fx,
                    y: fy,
                    w,
                    h,
                    alpha: seg_alpha,
                    rotation: 0.0,
                    flip_x: flip,
                });
            }
            let tip_x = ox + dir * (active_len * 0.95);
            if extend > 0.35 && fade > 0.05 {
                let tip_pulse = 0.88 + 0.16 * (elapsed_sec * 20.0).sin();
                out.push(VfxDrawCmd::Glow {
                    x: tip_x,
                    y: oy - 4.0 * s,
                    radius: 64.0 * sc * tip_pulse,
                    rgb: [255, 108, 20],
                    alpha: fade * 0.38,
                });
                out.push(VfxDrawCmd::Sprite {
                    cell: 9,
                    x: tip_x,
                    y: oy - 4.0 * s,
                    w: 74.0 * sc * tip_pulse,
                    h: 74.0 * sc * tip_pulse,
                    alpha: fade * 0.78,
                    rotation: elapsed_sec * 1.5,
                    flip_x: flip,
                });
            }
            for e_idx in 0..4usize {
                let ep = (elapsed_sec * 2.1 + e_idx as f64 * 0.25).fract();
                let ex = ox + dir * active_len * (0.2 + 0.85 * ep);
                let ey = oy + (e_idx as f64 * 2.3 + ep * 8.0).sin() * 26.0 * s - ep * 18.0 * s;
                out.push(VfxDrawCmd::Sprite {
                    cell: 14,
                    x: ex,
                    y: ey,
                    w: 36.0 * sc,
                    h: 32.0 * sc,
                    alpha: (1.0 - ep) * fade * 0.92,
                    rotation: ep * 2.0,
                    flip_x: flip,
                });
            }
            if p > 0.45 {
                let sp = (p - 0.45) / 0.55;
                out.push(VfxDrawCmd::Sprite {
                    cell: 12,
                    x: tip_x + dir * 18.0 * s * sp,
                    y: oy - 24.0 * s - 28.0 * s * sp,
                    w: 58.0 * sc * (0.7 + 0.6 * sp),
                    h: 58.0 * sc * (0.7 + 0.6 * sp),
                    alpha: (1.0 - sp) * 0.62,
                    rotation: 0.0,
                    flip_x: false,
                });
            }
        }
        "fireball" => {
            let flight_end = 0.64;
            if p < 0.15 {
                let f = 1.0 - p / 0.15;
                out.push(VfxDrawCmd::Sprite {
                    cell: 8,
                    x: ox + dir * 8.0 * s,
                    y: oy,
                    w: 38.0 * sc,
                    h: 38.0 * sc,
                    alpha: f * 0.9,
                    rotation: 0.0,
                    flip_x: flip,
                });
            }
            if p < flight_end {
                let u = p / flight_end;
                let dist = reach * (1.0 - (1.0 - u).powf(1.75));
                let fx = ox + dir * dist;
                let fy = oy - 14.0 * s * (u * PI).sin();
                for k in 1..=3 {
                    let kf = k as f64;
                    let tu = u - kf * 0.11;
                    if tu <= 0.0 {
                        continue;
                    }
                    let td = reach * (1.0 - (1.0 - tu).powf(1.75));
                    out.push(VfxDrawCmd::Sprite {
                        cell: 12,
                        x: ox + dir * (td - 18.0 * sc),
                        y: oy - 14.0 * s * (tu * PI).sin() - kf * 3.0 * s,
                        w: (20.0 + kf * 7.0) * sc,
                        h: (20.0 + kf * 7.0) * sc,
                        alpha: (1.0 - kf * 0.25) * 0.68,
                        rotation: 0.0,
                        flip_x: false,
                    });
                }
                out.push(VfxDrawCmd::Glow {
                    x: fx,
                    y: fy,
                    radius: 40.0 * sc,
                    rgb: [255, 132, 24],
                    alpha: 0.36,
                });
                out.push(VfxDrawCmd::Sprite {
                    cell: 14,
                    x: fx - dir * 24.0 * sc,
                    y: fy,
                    w: 32.0 * sc,
                    h: 28.0 * sc,
                    alpha: 0.88,
                    rotation: 0.0,
                    flip_x: flip,
                });
                let pulse = 0.94 + 0.10 * (elapsed_sec * 30.0).sin();
                out.push(VfxDrawCmd::Sprite {
                    cell: 2,
                    x: fx,
                    y: fy,
                    w: 78.0 * sc * pulse,
                    h: 78.0 * sc * pulse,
                    alpha: 1.0,
                    rotation: 0.0,
                    flip_x: flip,
                });
            } else {
                let e = (p - flight_end) / (1.0 - flight_end);
                let ex = ox + dir * reach;
                if burst.spec.scale >= 1.25 {
                    out.push(VfxDrawCmd::Glow {
                        x: ex,
                        y: oy,
                        radius: (64.0 + 42.0 * e) * sc,
                        rgb: [255, 112, 20],
                        alpha: (1.0 - e) * 0.45,
                    });
                    if e < 0.72 {
                        let ring = (52.0 + 122.0 * e) * sc;
                        out.push(VfxDrawCmd::Sprite {
                            cell: 15,
                            x: ex,
                            y: oy,
                            w: ring,
                            h: ring,
                            alpha: (1.0 - e / 0.72) * 0.92,
                            rotation: 0.3,
                            flip_x: false,
                        });
                    }
                }
                let exp_cell = if e < 0.20 {
                    8
                } else if e < 0.48 {
                    9
                } else if e < 0.76 {
                    10
                } else {
                    11
                };
                let exp_alpha = if e < 0.76 {
                    1.0
                } else {
                    1.0 - (e - 0.76) / 0.24
                };
                out.push(VfxDrawCmd::Sprite {
                    cell: exp_cell,
                    x: ex,
                    y: oy,
                    w: 92.0 * sc * (0.85 + 0.35 * e),
                    h: 92.0 * sc * (0.85 + 0.35 * e),
                    alpha: exp_alpha,
                    rotation: 0.0,
                    flip_x: false,
                });
            }
        }
        "tether_claw" => {
            let ext = if p < 0.25 {
                let u = p / 0.25;
                1.0 - (1.0 - u).powi(3)
            } else if p < 0.65 {
                1.0
            } else {
                let u = (p - 0.65) / 0.35;
                let smooth = if u < 0.5 {
                    2.0 * u * u
                } else {
                    1.0 - (-2.0 * u + 2.0).powi(2) / 2.0
                };
                1.0 - smooth
            };
            let vibrating = (0.25..0.65).contains(&p);
            let jitter_y = if vibrating {
                (elapsed_sec * 64.0).sin() * 2.2 * s
            } else {
                0.0
            };
            let claw_dist = (reach * ext).max(14.0 * s);
            let down_slope = 0.45_f64;
            let angle = down_slope.atan();
            let claw_x = ox + dir * claw_dist;
            let claw_y = oy + claw_dist * down_slope + jitter_y;
            let cable_end_x = claw_x - dir * 22.0 * sc * angle.cos();
            let cable_end_y = claw_y - 22.0 * sc * angle.sin();
            let whip = (18.0 + 6.0 * (elapsed_sec * 18.0).sin()) * s * ext;
            let ctrl_x = (ox + cable_end_x) * 0.5 - dir * 6.0 * s * ext;
            let ctrl_y = (oy + cable_end_y) * 0.5 + whip;
            let tether_alpha = (ext * 4.5).min(1.0);
            let segs = 8usize;
            for i in 0..segs {
                let t0 = i as f64 / segs as f64;
                let t1 = (i + 1) as f64 / segs as f64;
                let pt = |t: f64| -> (f64, f64) {
                    let inv = 1.0 - t;
                    (
                        inv * inv * ox + 2.0 * inv * t * ctrl_x + t * t * cable_end_x,
                        inv * inv * oy + 2.0 * inv * t * ctrl_y + t * t * cable_end_y,
                    )
                };
                let (x0, y0) = pt(t0);
                let (x1, y1) = pt(t1);
                out.push(VfxDrawCmd::Tether {
                    x0,
                    y0,
                    x1,
                    y1,
                    thickness: 3.0 * s,
                    alpha: tether_alpha,
                });
            }
            if p < 0.18 {
                let f = 1.0 - p / 0.18;
                out.push(VfxDrawCmd::Sprite {
                    cell: 8,
                    x: ox + dir * 6.0 * s,
                    y: oy + 3.0 * s,
                    w: 32.0 * sc * (0.7 + 0.4 * f),
                    h: 32.0 * sc * (0.7 + 0.4 * f),
                    alpha: f * 0.85,
                    rotation: 0.0,
                    flip_x: flip,
                });
            }
            out.push(VfxDrawCmd::Sprite {
                cell: 1,
                x: claw_x,
                y: claw_y,
                w: 86.0 * sc,
                h: 86.0 * sc,
                alpha: (ext * 5.0).min(1.0),
                rotation: dir * angle,
                flip_x: flip,
            });
            if (0.23..0.68).contains(&p) {
                let sp = (p - 0.23) / 0.45;
                let spark_alpha = (sp * PI).sin();
                let rot = ((elapsed_sec * 16.0) as u64) as f64 * 0.55;
                let tip_x = claw_x + dir * 22.0 * sc * angle.cos();
                let tip_y = claw_y + 22.0 * sc * angle.sin();
                out.push(VfxDrawCmd::Glow {
                    x: tip_x,
                    y: tip_y,
                    radius: 44.0 * sc,
                    rgb: [56, 199, 255],
                    alpha: spark_alpha * 0.40,
                });
                out.push(VfxDrawCmd::Sprite {
                    cell: 13,
                    x: tip_x,
                    y: tip_y,
                    w: 66.0 * sc,
                    h: 66.0 * sc,
                    alpha: (spark_alpha * 1.2).min(1.0),
                    rotation: rot,
                    flip_x: false,
                });
                out.push(VfxDrawCmd::Sprite {
                    cell: 13,
                    x: ctrl_x,
                    y: ctrl_y - 2.0 * s,
                    w: 34.0 * sc,
                    h: 34.0 * sc,
                    alpha: spark_alpha * 0.65,
                    rotation: -rot,
                    flip_x: false,
                });
            }
        }
        "solar_orb" => {
            let charge_end = 0.39;
            let sweep_end = 0.47;
            let flight_end = 0.78;
            let throw_off_x = dir * 44.0 * s;
            let throw_off_y = 82.0 * s;
            if p < charge_end {
                let u = p / charge_end;
                let size = (38.0 + 90.0 * u.powf(0.85)) * sc;
                out.push(VfxDrawCmd::Glow {
                    x: ox,
                    y: oy,
                    radius: size * 0.74,
                    rgb: [255, 184, 30],
                    alpha: 0.22 + 0.34 * u,
                });
                let ring_s = size * (1.55 - 0.45 * u);
                out.push(VfxDrawCmd::Sprite {
                    cell: 15,
                    x: ox,
                    y: oy,
                    w: ring_s,
                    h: ring_s,
                    alpha: 0.58 * (u * PI).sin(),
                    rotation: -elapsed_sec * 3.0,
                    flip_x: false,
                });
                out.push(VfxDrawCmd::Sprite {
                    cell: 14,
                    x: ox + (elapsed_sec * 7.0).cos() * 32.0 * sc * (1.0 - u * 0.5),
                    y: oy + (elapsed_sec * 7.0).sin() * 28.0 * sc * (1.0 - u * 0.5),
                    w: 42.0 * sc,
                    h: 38.0 * sc,
                    alpha: 0.85,
                    rotation: elapsed_sec * 4.0,
                    flip_x: false,
                });
                out.push(VfxDrawCmd::Sprite {
                    cell: 3,
                    x: ox,
                    y: oy,
                    w: size,
                    h: size,
                    alpha: (u * 3.4).min(1.0),
                    rotation: elapsed_sec * 2.4,
                    flip_x: false,
                });
            } else if p < sweep_end {
                let u = (p - charge_end) / (sweep_end - charge_end);
                let ease = u * u * (3.0 - 2.0 * u);
                let sx = ox + throw_off_x * ease;
                let sy = oy + throw_off_y * ease - 12.0 * s * (u * PI).sin();
                let orb_size = 128.0 * sc;
                out.push(VfxDrawCmd::Glow {
                    x: sx,
                    y: sy,
                    radius: orb_size * 0.74,
                    rgb: [255, 174, 30],
                    alpha: 0.52,
                });
                out.push(VfxDrawCmd::Sprite {
                    cell: 3,
                    x: sx,
                    y: sy,
                    w: orb_size,
                    h: orb_size,
                    alpha: 1.0,
                    rotation: elapsed_sec * 4.2 * dir,
                    flip_x: false,
                });
            } else if p < flight_end {
                let u = (p - sweep_end) / (flight_end - sweep_end);
                let travel = (reach - 42.0 * s).max(40.0 * s);
                let dist = travel * (0.28 * u + 0.72 * u * u);
                let sx = ox + throw_off_x + dir * dist;
                let sy = oy + throw_off_y - 10.0 * s * (u * PI).sin();
                let orb_size = 132.0 * sc * (1.0 + 0.06 * (elapsed_sec * 24.0).sin());
                out.push(VfxDrawCmd::Glow {
                    x: sx,
                    y: sy,
                    radius: orb_size * 0.74,
                    rgb: [255, 166, 25],
                    alpha: 0.48,
                });
                if u > 0.10 {
                    let pu = u - 0.10;
                    let prev_d = travel * (0.28 * pu + 0.72 * pu * pu);
                    out.push(VfxDrawCmd::Sprite {
                        cell: 15,
                        x: ox + throw_off_x + dir * prev_d,
                        y: oy + throw_off_y,
                        w: 86.0 * sc,
                        h: 86.0 * sc,
                        alpha: 0.55,
                        rotation: elapsed_sec * 3.0,
                        flip_x: false,
                    });
                    out.push(VfxDrawCmd::Sprite {
                        cell: 14,
                        x: ox + throw_off_x + dir * prev_d,
                        y: oy + throw_off_y,
                        w: 54.0 * sc,
                        h: 48.0 * sc,
                        alpha: 0.85,
                        rotation: 0.0,
                        flip_x: flip,
                    });
                }
                out.push(VfxDrawCmd::Sprite {
                    cell: 3,
                    x: sx,
                    y: sy,
                    w: orb_size,
                    h: orb_size,
                    alpha: 1.0,
                    rotation: elapsed_sec * 5.6 * dir,
                    flip_x: false,
                });
            } else {
                let e = (p - flight_end) / (1.0 - flight_end);
                let ex = ox + dir * reach;
                let ey = oy + throw_off_y;
                let ring_size = (96.0 + 150.0 * e) * sc;
                out.push(VfxDrawCmd::Glow {
                    x: ex,
                    y: ey,
                    radius: (100.0 + 60.0 * e) * sc,
                    rgb: [255, 174, 30],
                    alpha: (1.0 - e) * 0.58,
                });
                out.push(VfxDrawCmd::Sprite {
                    cell: 15,
                    x: ex,
                    y: ey,
                    w: ring_size,
                    h: ring_size,
                    alpha: (1.0 - e) * 0.96,
                    rotation: e * 1.4,
                    flip_x: false,
                });
                let exp_cell = if e < 0.20 {
                    8
                } else if e < 0.46 {
                    9
                } else if e < 0.74 {
                    10
                } else {
                    11
                };
                let exp_size = (146.0 + 48.0 * e) * sc;
                let exp_alpha = if e < 0.76 {
                    1.0
                } else {
                    1.0 - (e - 0.76) / 0.24
                };
                out.push(VfxDrawCmd::Sprite {
                    cell: exp_cell,
                    x: ex,
                    y: ey,
                    w: exp_size,
                    h: exp_size,
                    alpha: exp_alpha,
                    rotation: 0.0,
                    flip_x: false,
                });
            }
        }
        "bubbles" => {
            let count = if burst.spec.reach >= 200.0 { 7usize } else { 5 };
            for i in 0..count {
                let fi = i as f64;
                let delay = fi * 0.085;
                let local_t = (p - delay) / (1.0 - delay);
                if local_t <= 0.0 || local_t >= 1.0 {
                    continue;
                }
                let h = ((burst.seed.wrapping_add((i * 37) as u64)) % 100) as f64 / 100.0;
                let b_reach = reach * (0.58 + 0.44 * h);
                let dist = b_reach * (1.0 - (1.0 - local_t).powf(1.5));
                let bx = ox + dir * dist;
                let by = oy - (16.0 + 24.0 * h) * s * local_t
                    + (local_t * 7.0 + fi * 1.4).sin() * 10.0 * s;
                let size = (20.0 + 16.0 * h) * sc;
                if local_t < 0.78 {
                    let appear = (local_t / 0.12).min(1.0);
                    out.push(VfxDrawCmd::Sprite {
                        cell: 6,
                        x: bx,
                        y: by,
                        w: size * appear,
                        h: size * appear,
                        alpha: 0.95,
                        rotation: 0.0,
                        flip_x: false,
                    });
                } else {
                    let pe = (local_t - 0.78) / 0.22;
                    let pop_size = size * (1.1 + 0.45 * pe);
                    out.push(VfxDrawCmd::Sprite {
                        cell: 7,
                        x: bx,
                        y: by,
                        w: pop_size,
                        h: pop_size,
                        alpha: 1.0 - pe,
                        rotation: fi * 0.5,
                        flip_x: false,
                    });
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn synthetic_vfx_state(row: u8, kind: &str, trigger_frame: u8, reach: f64) -> PetState {
        PetState {
            behavior: "running".into(),
            label: "进行中".into(),
            row,
            frames: 8,
            frame_ms: 150,
            frame_durations_ms: vec![150; 8],
            key: format!("vfx-test:{kind}"),
            active_count: 1,
            phase_counts: BTreeMap::new(),
            columns: None,
            alt_row: None,
            alt_frames: None,
            alt_frame_durations_ms: Vec::new(),
            extra_rows: Vec::new(),
            skill_name: None,
            vfx: Some(DigimonVfxSpec {
                kind: kind.into(),
                trigger_frame,
                origin_x: 0.72,
                origin_y: 0.60,
                reach,
                duration_ms: 1800,
                scale: 0.85,
                accent_hex: "#38BDF8".into(),
            }),
            alt_vfx: None,
        }
    }

    #[test]
    fn should_flip_left_triggers_near_right_edge_and_never_when_disabled() {
        assert!(!should_flip_left(
            false, 1280.0, 1424.0, 0.0, 1440.0, 360.0, 1.0
        ));
        assert!(should_flip_left(
            true, 1280.0, 1424.0, 0.0, 1440.0, 360.0, 1.0
        ));
        assert!(!should_flip_left(
            true, 40.0, 184.0, 0.0, 1440.0, 360.0, 1.0
        ));
    }

    #[test]
    fn engine_spawns_missiles_tether_and_respects_reduced_motion() {
        let sprite = Rect {
            x: 100.0,
            y: 200.0,
            w: 132.0,
            h: 143.0,
        };
        let work = Rect {
            x: 0.0,
            y: 0.0,
            w: 1440.0,
            h: 900.0,
        };
        let mut engine = VfxEngine::default();
        let mg_working = synthetic_vfx_state(1, "missile_salvo", 3, 240.0);
        assert!(VfxEngine::has_vfx_spec(&mg_working));
        // Before trigger_frame (frame 0) -> no burst yet
        assert!(!engine.step(0, true, false, &mg_working, 0, sprite, 1.0, false));
        // At trigger_frame -> spawns Giga Destroyer missile salvo
        assert!(engine.step(500, true, false, &mg_working, 450, sprite, 1.0, false));
        let overlay = engine.corridor_rect(&mg_working, sprite, work, 1.0, false);
        let cmds = engine.render_commands(900, sprite, overlay);
        assert!(
            cmds.iter()
                .any(|c| matches!(c, VfxDrawCmd::Sprite { cell: 0, .. }))
        );
        // After full duration -> cleared cleanly
        assert!(!engine.step(4000, true, false, &mg_working, 0, sprite, 1.0, false));

        // MetalGreymon Trident Arm emits steel tether + detached claw + cyan sparks
        let mg_tool = synthetic_vfx_state(7, "tether_claw", 2, 180.0);
        assert!(engine.step(10_000, true, false, &mg_tool, 350, sprite, 1.0, false));
        let peak_cmds = engine.render_commands(10_800, sprite, overlay);
        assert!(
            peak_cmds
                .iter()
                .any(|c| matches!(c, VfxDrawCmd::Tether { .. }))
        );
        assert!(
            peak_cmds
                .iter()
                .any(|c| matches!(c, VfxDrawCmd::Sprite { cell: 1, .. }))
        );
        assert!(
            peak_cmds
                .iter()
                .any(|c| matches!(c, VfxDrawCmd::Sprite { cell: 13, .. }))
        );

        // Reduced motion immediately clears bursts
        assert!(!engine.step(10_900, true, true, &mg_tool, 350, sprite, 1.0, false));
        assert!(!engine.has_active_bursts());
    }

    #[test]
    fn vfx_atlas_loads_spritesheet_into_16_premultiplied_cells() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vfx-atlas.png");
        let mut rgba = vec![0u8; 128 * 128 * 4];
        for y in 0..128usize {
            for x in 0..128usize {
                let cell_x = (x / 32) as u8;
                let cell_y = (y / 32) as u8;
                let alpha = if (x % 32) >= 4 && (x % 32) < 28 && (y % 32) >= 4 && (y % 32) < 28 {
                    230
                } else {
                    0
                };
                let idx = (y * 128 + x) * 4;
                rgba[idx] = 80 + cell_x * 40;
                rgba[idx + 1] = 120 + cell_y * 30;
                rgba[idx + 2] = 220;
                rgba[idx + 3] = alpha;
            }
        }
        let file = std::fs::File::create(&path).unwrap();
        let mut encoder = png::Encoder::new(std::io::BufWriter::new(file), 128, 128);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&rgba).unwrap();
        drop(writer);
        let atlas =
            VfxAtlas::load(path.to_str().unwrap()).expect("VFX atlas PNG should decode cleanly");
        assert_eq!(atlas.cells.len(), 16);
        assert_eq!((atlas.cell_width, atlas.cell_height), (32, 32));
        for cell in &atlas.cells {
            assert!(
                cell.as_chunks::<4>().0.iter().any(|p| p[3] > 200),
                "every VFX cell must contain opaque cel-shaded pixels"
            );
            assert!(
                cell.as_chunks::<4>()
                    .0
                    .iter()
                    .all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3]),
                "VFX cells must remain premultiplied BGRA"
            );
        }

        // Rasterize a realistic Trident Arm + missile scene into premultiplied BGRA
        let cmds = vec![
            VfxDrawCmd::Glow {
                x: 180.0,
                y: 80.0,
                radius: 40.0,
                rgb: [56, 199, 255],
                alpha: 0.45,
            },
            VfxDrawCmd::Tether {
                x0: 40.0,
                y0: 80.0,
                x1: 160.0,
                y1: 80.0,
                thickness: 3.4,
                alpha: 1.0,
            },
            VfxDrawCmd::Sprite {
                cell: 1,
                x: 180.0,
                y: 80.0,
                w: 84.0,
                h: 56.0,
                alpha: 1.0,
                rotation: 0.0,
                flip_x: true,
            },
        ];
        let (w, h) = (260, 160);
        let mut buf = vec![0u8; w * h * 4];
        rasterize(&cmds, &atlas, &mut buf, w, h, 1.0);
        assert_eq!(buf[3], 0, "corners remain transparent");
        assert!(
            buf.as_chunks::<4>().0.iter().any(|p| p[3] > 200),
            "rasterized VFX pixels are visible"
        );
        assert!(
            buf.as_chunks::<4>()
                .0
                .iter()
                .all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3]),
            "rasterized buffer stays strictly premultiplied BGRA"
        );
    }
}
