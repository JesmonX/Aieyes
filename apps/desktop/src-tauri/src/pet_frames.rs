//! Shared atlas decoding: isolated frames with premultiplied BGRA pixels.
use aieyes_core::pets::PetState;
use serde_json::Value;
use std::cell::{Cell, OnceCell};
use std::hash::{BuildHasher, RandomState};

/// The timer and the renderer sample the same draw, even when a skill repeats.
#[derive(Default)]
struct WorkSkills {
    clips: OnceCell<Vec<(PetState, u64)>>,
    current: Cell<Option<(usize, u64)>>,
}
impl WorkSkills {
    fn sample<'a>(
        &'a self,
        state: &'a PetState,
        elapsed: u64,
        choose: impl FnOnce(usize) -> usize,
    ) -> (&'a PetState, u64) {
        if state.behavior != "running" || (state.extra_rows.is_empty() && state.alt_row.is_none()) {
            return (state, elapsed);
        }
        let clips = self.clips.get_or_init(|| {
            let mut primary = state.clone();
            primary.extra_rows.clear();
            primary.alt_row = None;
            primary.alt_frames = None;
            primary.alt_frame_durations_ms.clear();
            let mut rows = vec![primary.clone()];
            for (row, timing) in aieyes_core::pets::resolved_extra_rows(state) {
                rows.push(PetState {
                    row,
                    frames: timing.len() as u8,
                    frame_durations_ms: timing,
                    ..primary.clone()
                });
            }
            rows.into_iter()
                .map(|clip| {
                    let duration = if clip.frame_durations_ms.len() == usize::from(clip.frames) {
                        clip.frame_durations_ms.iter().sum::<u64>()
                    } else {
                        u64::from(clip.frames) * clip.frame_ms
                    };
                    (clip, duration.max(1))
                })
                .collect()
        });
        let (index, start) = match self.current.get() {
            Some((index, start)) if elapsed.saturating_sub(start) < clips[index].1 => {
                (index, start)
            }
            _ => {
                let selection = (choose(clips.len()), elapsed);
                self.current.set(Some(selection));
                selection
            }
        };
        (&clips[index].0, elapsed.saturating_sub(start))
    }
}

/// A single strip before the normal timeline. Keep it out of the repeating
/// sequence, including when the work state contains several skills.
#[derive(Default)]
pub(crate) struct WorkTransition {
    skills: WorkSkills,
    clip: Option<PetState>,
    duration: u64,
}
impl WorkTransition {
    pub(crate) fn between(previous: &PetState, next: &PetState, asset: &Value) -> Self {
        let key = match (previous.behavior.as_str(), next.behavior.as_str()) {
            ("idle", "running") => "workEntryAnimation",
            ("running", "idle") => "workExitAnimation",
            _ => return Self::default(),
        };
        let Ok(clip) = serde_json::from_value::<PetState>(asset[key].clone()) else {
            return Self::default();
        };
        let duration = clip.frame_durations_ms.iter().sum();
        Self {
            skills: Default::default(),
            clip: Some(clip),
            duration,
        }
    }

    pub(crate) fn cancel_pending(&mut self, elapsed: u64) {
        self.duration = self.duration.min(elapsed);
    }

    pub(crate) fn sample<'a>(&'a self, state: &'a PetState, elapsed: u64) -> (&'a PetState, u64) {
        if elapsed < self.duration
            && let Some(clip) = &self.clip
        {
            (clip, elapsed)
        } else {
            self.skills
                .sample(state, elapsed.saturating_sub(self.duration), |count| {
                    RandomState::new().hash_one(0u8) as usize % count
                })
        }
    }
}
#[derive(Default)]
pub(crate) struct DragClips {
    primary: Option<aieyes_core::pets::PetState>,
    alternate: Option<aieyes_core::pets::PetState>,
}

impl DragClips {
    pub(crate) fn from_asset(asset: &Value) -> Self {
        Self {
            primary: serde_json::from_value(asset["dragAnimation"].clone()).ok(),
            alternate: serde_json::from_value(asset["alternateDragAnimation"].clone()).ok(),
        }
    }

    // The sprite path stays the same when only the frame durations change.
    pub(crate) fn timing_changed(previous: &Value, next: &Value) -> bool {
        previous["petPlaybackSpeed"] != next["petPlaybackSpeed"]
            || previous["petUniformTiming"] != next["petUniformTiming"]
    }

    pub(crate) fn choose_alternate() -> bool {
        RandomState::new().hash_one(0u8) & 1 != 0
    }

    pub(crate) fn selected(&self, alternate: bool) -> Option<&aieyes_core::pets::PetState> {
        if alternate {
            self.alternate.as_ref().or(self.primary.as_ref())
        } else {
            self.primary.as_ref()
        }
    }
}

pub(crate) struct Sprite {
    pub(crate) drag_clips: DragClips,
    pub(crate) frames: Vec<Vec<u8>>,
    pub(crate) cell_width: u32,
    pub(crate) cell_height: u32,
    #[allow(dead_code)]
    pub(crate) anchor_x: u32,
    #[allow(dead_code)]
    pub(crate) anchor_y: u32,
    #[allow(dead_code)]
    pub(crate) anchor_width: u32,
    #[allow(dead_code)]
    pub(crate) anchor_height: u32,
    #[allow(dead_code)]
    pub(crate) columns: u32,
}
impl Sprite {
    #[cfg(any(target_os = "windows", test))]
    pub fn empty() -> Self {
        Self {
            drag_clips: DragClips::default(),
            frames: Vec::new(),
            cell_width: 0,
            cell_height: 0,
            anchor_x: 0,
            anchor_y: 0,
            anchor_width: 0,
            anchor_height: 0,
            columns: 8,
        }
    }
    #[allow(dead_code)]
    pub fn is_wide(&self) -> bool {
        self.cell_width > 0
            && self.cell_height > 0
            && (self.anchor_width < self.cell_width || self.anchor_height < self.cell_height)
    }
    #[allow(dead_code)]
    pub fn wide_reach(&self) -> f64 {
        if !self.is_wide() || self.anchor_width == 0 {
            return 0.0;
        }
        let right = self
            .cell_width
            .saturating_sub(self.anchor_x.saturating_add(self.anchor_width));
        let left = self.anchor_x;
        f64::from(right.max(left)) * (132.0 / f64::from(self.anchor_width))
    }
    /// Source crop rectangle `(x, y, w, h)` of the standard body box inside a frame.
    #[allow(dead_code)]
    pub fn body_src_rect(&self, flipped_left: bool) -> (u32, u32, u32, u32) {
        let w = self.anchor_width.clamp(1, self.cell_width.max(1));
        let h = self.anchor_height.clamp(1, self.cell_height.max(1));
        let ax = self.anchor_x.min(self.cell_width.saturating_sub(w));
        let ay = self.anchor_y.min(self.cell_height.saturating_sub(h));
        let x = if flipped_left {
            self.cell_width.saturating_sub(ax.saturating_add(w))
        } else {
            ax
        };
        (x, ay, w, h)
    }
    /// Logical destination rect `(x, y, w, h)` for the full wide frame aligned to the body box
    /// `(body_x, body_y, 132*scale, 143*scale)` in top-down screen coordinates.
    #[allow(dead_code)]
    pub fn wide_logical_rect(
        &self,
        body_x: f64,
        body_y: f64,
        scale: f64,
        flipped_left: bool,
    ) -> (f64, f64, f64, f64) {
        let aw = f64::from(self.anchor_width.max(1));
        let ah = f64::from(self.anchor_height.max(1));
        let sx = 132.0 * scale / aw;
        let sy = 143.0 * scale / ah;
        let full_w = f64::from(self.cell_width) * sx;
        let full_h = f64::from(self.cell_height) * sy;
        let (src_x, src_y, _, _) = self.body_src_rect(flipped_left);
        (
            body_x - f64::from(src_x) * sx,
            body_y - f64::from(src_y) * sy,
            full_w,
            full_h,
        )
    }
    #[allow(dead_code)]
    pub fn flipped_frame(&self, index: usize) -> Option<Vec<u8>> {
        let src = self.frames.get(index)?;
        let w = self.cell_width as usize;
        let h = self.cell_height as usize;
        let mut out = vec![0u8; src.len()];
        for y in 0..h {
            let row = y * w * 4;
            for x in 0..w {
                let s = row + (w - 1 - x) * 4;
                let d = row + x * 4;
                out[d..d + 4].copy_from_slice(&src[s..s + 4]);
            }
        }
        Some(out)
    }
    pub fn load(asset: &Value) -> Option<Self> {
        let file = std::fs::File::open(asset["spritePath"].as_str()?).ok()?;
        let mut decoder = png::Decoder::new(std::io::BufReader::new(file));
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().ok()?;
        let (width, height) = (reader.info().width, reader.info().height);
        let (cell_width, cell_height) = (
            asset["cellWidth"].as_u64()? as u32,
            asset["cellHeight"].as_u64()? as u32,
        );
        let columns = asset["columns"]
            .as_u64()
            .and_then(|c| u32::try_from(c).ok())
            .filter(|&c| c > 0)
            .unwrap_or(8);
        let rows = asset["rows"].as_u64()? as u32;
        if cell_width == 0
            || cell_height == 0
            || rows == 0
            || u64::from(width) * u64::from(height) > 64_000_000
            || width != cell_width.checked_mul(columns)?
            || height != cell_height.checked_mul(rows)?
        {
            return None;
        }
        let anchor_width = asset["anchorWidth"]
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .filter(|&v| v > 0 && v <= cell_width)
            .unwrap_or(cell_width);
        let anchor_height = asset["anchorHeight"]
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .filter(|&v| v > 0 && v <= cell_height)
            .unwrap_or(cell_height);
        let anchor_x = asset["anchorX"]
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .unwrap_or(0)
            .min(cell_width.saturating_sub(anchor_width));
        let anchor_y = asset["anchorY"]
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .unwrap_or(0)
            .min(cell_height.saturating_sub(anchor_height));
        let mut pixels = vec![0; reader.output_buffer_size()?];
        let info = reader.next_frame(&mut pixels).ok()?;
        if info.color_type != png::ColorType::Rgba {
            return None;
        }
        pixels.truncate(info.buffer_size());
        for pixel in pixels.as_chunks_mut::<4>().0 {
            pixel.swap(0, 2);
            // Cairo ARGB32 (little endian) and Windows both receive premultiplied BGRA.
            // Invisible white/black RGB must not tint interpolated outline pixels.
            let alpha = u16::from(pixel[3]);
            for channel in &mut pixel[..3] {
                *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
            }
        }
        // Isolate cells before resampling; the next animation frame is not an edge pixel.
        let frames = (0..columns * rows)
            .map(|index| {
                let mut frame = vec![0; (cell_width * cell_height * 4) as usize];
                for y in 0..cell_height {
                    let src = ((index / columns * cell_height + y) * width
                        + index % columns * cell_width) as usize
                        * 4;
                    let dst = (y * cell_width * 4) as usize;
                    frame[dst..dst + (cell_width * 4) as usize]
                        .copy_from_slice(&pixels[src..src + (cell_width * 4) as usize]);
                }
                frame
            })
            .collect();
        Some(Self {
            drag_clips: DragClips::from_asset(asset),
            frames,
            cell_width,
            cell_height,
            anchor_x,
            anchor_y,
            anchor_width,
            anchor_height,
            columns,
        })
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn independent_work_draws_include_repeats() {
        let mut work = aieyes_core::pets::project(&Default::default());
        work.behavior = "running".into();
        work.row = 1;
        work.extra_rows.push(aieyes_core::pets::PetAnimationRow {
            row: 2,
            frames: 2,
            frame_durations_ms: vec![35, 55],
        });
        let skills = WorkSkills::default();
        assert_eq!(skills.sample(&work, 0, |_| 1).0.row, 2);
        assert_eq!(skills.sample(&work, 89, |_| panic!()).1, 89);
        assert_eq!(skills.sample(&work, 90, |_| 1).0.row, 2);
        assert_eq!(skills.sample(&work, 90, |_| panic!()).1, 0);
        assert_eq!(skills.sample(&work, 180, |_| 0).0.row, 1);
    }

    #[test]
    fn work_boundaries_do_not_repeat() {
        let idle = aieyes_core::pets::project(&Default::default());
        let mut work = idle.clone();
        work.behavior = "running".into();
        work.row = 1;
        let mut clip = work.clone();
        clip.row = 12;
        clip.frames = 2;
        clip.frame_durations_ms = vec![55, 95];
        let asset = serde_json::json!({"workEntryAnimation":clip,"workExitAnimation":clip});
        let entry = super::WorkTransition::between(&idle, &work, &asset);
        assert_eq!(entry.sample(&work, 149).0.row, 12);
        assert_eq!(entry.sample(&work, 150), (&work, 0));
        assert_eq!(entry.sample(&work, 5000), (&work, 4850));
        let mut interrupted = entry;
        interrupted.cancel_pending(50);
        assert_eq!(interrupted.sample(&work, 80), (&work, 30));
        let exit = super::WorkTransition::between(&work, &idle, &asset);
        assert_eq!(exit.sample(&idle, 150), (&idle, 0));
        assert_eq!(
            super::WorkTransition::between(&work, &work, &asset).sample(&work, 0),
            (&work, 0)
        );
    }

    use super::*;
    #[test]
    fn frames_are_isolated_and_transparent_rgb_is_premultiplied() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        let mut encoder = png::Encoder::new(&mut file, 8, 9);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let pixels = (0..72u8)
            .flat_map(|index| [index, 128, 255, if index == 0 { 0 } else { 128 }])
            .collect::<Vec<_>>();
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&pixels)
            .unwrap();
        let mut asset =
            serde_json::json!({"spritePath":file.path(),"cellWidth":1,"cellHeight":1,"rows":9});
        let sprite = Sprite::load(&asset).unwrap();
        assert_eq!((sprite.cell_width, sprite.cell_height), (1, 1));
        assert_eq!(sprite.frames.len(), 72);
        assert_eq!(sprite.frames[0], [0, 0, 0, 0]);
        assert_eq!(sprite.frames[17], [128, 64, 9, 128]);
        assert!(Sprite::empty().frames.is_empty());
        asset["cellWidth"] = 0.into();
        assert!(Sprite::load(&asset).is_none());

        let mut custom = tempfile::NamedTempFile::new().unwrap();
        let mut encoder = png::Encoder::new(&mut custom, 6, 9);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let pixels = vec![255u8; 6 * 9 * 4];
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&pixels)
            .unwrap();
        let sprite = Sprite::load(&serde_json::json!({
            "spritePath": custom.path(),
            "cellWidth": 1,
            "cellHeight": 1,
            "columns": 6,
            "rows": 9
        }))
        .unwrap();
        assert_eq!(sprite.columns, 6);
        assert_eq!(sprite.frames.len(), 54);
        assert!(!sprite.is_wide());
        assert_eq!(sprite.wide_reach(), 0.0);

        // Wide direct-generated sprite with explicit 192x208 body anchor inside 528x256 (2/3 reach) cell.
        let mut wide_file = tempfile::NamedTempFile::new().unwrap();
        let mut encoder = png::Encoder::new(&mut wide_file, 528, 256);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&vec![0u8; 528 * 256 * 4])
            .unwrap();
        let wide = Sprite::load(&serde_json::json!({
            "spritePath": wide_file.path(),
            "cellWidth": 528,
            "cellHeight": 256,
            "anchorWidth": 192,
            "anchorHeight": 208,
            "anchorX": 0,
            "anchorY": 48,
            "columns": 1,
            "rows": 1
        }))
        .unwrap();
        assert!(wide.is_wide());
        assert!((wide.wide_reach() - 231.0).abs() < 0.01);
        assert_eq!(wide.body_src_rect(false), (0, 48, 192, 208));
        assert_eq!(wide.body_src_rect(true), (336, 48, 192, 208));
        let (rx, ry, rw, rh) = wide.wide_logical_rect(500.0, 200.0, 1.0, false);
        assert!((rx - 500.0).abs() < 0.01);
        assert!((ry - 167.0).abs() < 0.01);
        assert!((rw - 363.0).abs() < 0.01);
        assert!((rh - 176.0).abs() < 0.01);
        let (lx, ly, lw, lh) = wide.wide_logical_rect(500.0, 200.0, 1.0, true);
        assert!((lx - 269.0).abs() < 0.01);
        assert!((ly - 167.0).abs() < 0.01);
        assert!((lw - 363.0).abs() < 0.01);
        assert!((lh - 176.0).abs() < 0.01);
    }
}
