//! Shared Digimon evolution HUD layout, formatting, white-edge glow, and evolution animation
//! compositor for native desktop pet surfaces (Windows & Linux).
#![allow(dead_code)]
use serde_json::Value;

pub const AMBIENT_PAD_RIGHT: f64 = 14.0;
pub const HOVER_CARD_WIDTH: f64 = 176.0;
pub const HOVER_CARD_HEIGHT: f64 = 122.0;
pub const HOVER_CARD_GAP: f64 = 8.0;
pub const EVOLVE_BUBBLE_WIDTH: f64 = 124.0;
pub const EVOLVE_BUBBLE_HEIGHT: f64 = 78.0;
pub const EVOLVE_BUBBLE_GAP: f64 = 8.0;
pub const EVOLUTION_DURATION_MS: u64 = 2400;

#[derive(Debug, Clone, PartialEq)]
pub struct DigimonHudData {
    pub enabled: bool,
    pub always_show_progress: bool,
    pub stage_name: String,
    pub stage_level: String,
    pub accent_rgb: [u8; 3],
    pub progress: f64,
    pub is_max_stage: bool,
    pub active_stage_index: usize,
    pub stage_count: usize,
    pub pct_text: String,
    pub tokens_text: String,
    pub remaining_text: String,
    pub skill_text: Option<String>,
    pub can_evolve: bool,
    pub pending_evolutions: u8,
    pub dev_mode: bool,
    pub dev_evolve_prompt: bool,
    pub evolve_target_name: Option<String>,
    pub overflow_text: Option<String>,
}

pub fn parse_hex_rgb(hex: &str) -> [u8; 3] {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6
        && let Ok(v) = u32::from_str_radix(clean, 16)
    {
        return [
            ((v >> 16) & 0xff) as u8,
            ((v >> 8) & 0xff) as u8,
            (v & 0xff) as u8,
        ];
    }
    [0xf5, 0x8a, 0x2a]
}

pub fn compact_tokens(value: f64) -> String {
    let abs = value.max(0.0);
    if abs >= 1_000_000_000.0 {
        let scaled = abs / 1_000_000_000.0;
        if scaled >= 10.0 {
            format!("{scaled:.1}B")
        } else {
            format!("{scaled:.2}B")
        }
    } else if abs >= 1_000_000.0 {
        let scaled = abs / 1_000_000.0;
        if scaled >= 100.0 {
            format!("{scaled:.0}M")
        } else {
            format!("{scaled:.1}M")
        }
    } else if abs >= 1_000.0 {
        format!("{:.1}K", abs / 1_000.0)
    } else {
        format!("{:.0}", abs)
    }
}

pub fn parse_hud(info: &Value) -> Option<DigimonHudData> {
    let d = &info["digimon"];
    if d["enabled"] != true {
        return None;
    }
    let en = crate::localization::language() == "en";
    let stage_name = if en {
        d["stageNameEn"]
            .as_str()
            .or_else(|| d["stageName"].as_str())
    } else {
        d["stageName"].as_str()
    }
    .unwrap_or("")
    .to_owned();
    let stage_level = if en {
        d["stageLevelEn"]
            .as_str()
            .or_else(|| d["stageLevel"].as_str())
    } else {
        d["stageLevel"].as_str()
    }
    .unwrap_or("")
    .to_owned();
    let accent_rgb = parse_hex_rgb(d["accentHex"].as_str().unwrap_or("#f58a2a"));
    let progress = d["progress"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0);
    let is_max_stage = d["isMaxStage"] == true;
    let active_stage_index = d["activeStageIndex"].as_u64().unwrap_or(0) as usize;
    let stage_count = d["stages"].as_array().map_or(7, Vec::len).max(1);
    let can_evolve = d["canEvolve"] == true;
    let pending_evolutions = d["pendingEvolutions"].as_u64().unwrap_or(0).min(99) as u8;
    let dev_mode = d["devMode"] == true;
    let dev_evolve_prompt = d["devEvolvePrompt"] == true;
    let evolve_target_name = if en {
        d["evolveTargetStageNameEn"]
            .as_str()
            .or_else(|| d["evolveTargetStageName"].as_str())
    } else {
        d["evolveTargetStageName"]
            .as_str()
            .or_else(|| d["evolveTargetStageNameEn"].as_str())
    }
    .filter(|s| !s.is_empty())
    .map(str::to_owned);
    let overflow_tokens = d["overflowTokens"].as_f64().unwrap_or(0.0);
    let overflow_text = (can_evolve && overflow_tokens > 0.0).then(|| {
        let compact = compact_tokens(overflow_tokens);
        if en {
            format!("+{compact} toward next")
        } else {
            format!("超出 {compact} 已计入下阶段")
        }
    });
    let pct_text = if is_max_stage {
        "MAX".to_owned()
    } else {
        format!("{}%", (progress * 100.0).round() as u32)
    };
    let lifetime = d["lifetimeTokens"].as_f64().unwrap_or(0.0);
    let tokens_text = compact_tokens(lifetime);
    let next_name = if en {
        d["nextStageNameEn"]
            .as_str()
            .or_else(|| d["nextStageName"].as_str())
    } else {
        d["nextStageName"].as_str()
    };
    let remaining_text = if can_evolve {
        if let Some(target) = &evolve_target_name {
            if en {
                format!("Ready → {target}")
            } else {
                format!("可进化 → {target}")
            }
        } else {
            crate::localization::label("可进化").to_owned()
        }
    } else if is_max_stage {
        crate::localization::label("已达究极形态").to_owned()
    } else if let Some(next) = next_name {
        let rem = compact_tokens(d["tokensToNext"].as_f64().unwrap_or(0.0));
        if en {
            format!("{rem} to {next}")
        } else {
            format!("距 {next} 还差 {rem}")
        }
    } else {
        String::new()
    };
    let behavior = info["pet"]["behavior"].as_str().unwrap_or("");
    let skill_owned: Option<String> = match behavior {
        "running" => {
            let all_key = if en { "workingAllEn" } else { "workingAll" };
            let fallback_all_key = if en { "workingAll" } else { "workingAllEn" };
            let all_list: Vec<&str> = d["skills"][all_key]
                .as_array()
                .or_else(|| d["skills"][fallback_all_key].as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            if !all_list.is_empty() {
                Some(all_list.join(" / "))
            } else {
                let primary = if en {
                    d["skills"]["workingEn"]
                        .as_str()
                        .or_else(|| d["skills"]["working"].as_str())
                } else {
                    d["skills"]["working"].as_str()
                };
                let alt = if en {
                    d["skills"]["workingAltEn"]
                        .as_str()
                        .or_else(|| d["skills"]["workingAlt"].as_str())
                } else {
                    d["skills"]["workingAlt"].as_str()
                }
                .filter(|s| !s.is_empty());
                primary.filter(|s| !s.is_empty()).map(|p| match alt {
                    Some(a) => format!("{p} / {a}"),
                    None => p.to_owned(),
                })
            }
        }
        "working" => {
            let tool = if en {
                d["skills"]["toolEn"]
                    .as_str()
                    .or_else(|| d["skills"]["tool"].as_str())
            } else {
                d["skills"]["tool"].as_str()
            };
            tool.filter(|s| !s.is_empty()).map(str::to_owned)
        }
        "thinking" => {
            let thinking = if en {
                d["skills"]["thinkingEn"]
                    .as_str()
                    .or_else(|| d["skills"]["thinking"].as_str())
            } else {
                d["skills"]["thinking"].as_str()
            };
            thinking.filter(|s| !s.is_empty()).map(str::to_owned)
        }
        _ => None,
    };
    let skill_text =
        skill_owned.map(|name| format!("{} · {name}", crate::localization::label("技能")));
    Some(DigimonHudData {
        enabled: true,
        always_show_progress: d["alwaysShowProgress"].as_bool().unwrap_or(true),
        stage_name,
        stage_level,
        accent_rgb,
        progress,
        is_max_stage,
        active_stage_index,
        stage_count,
        pct_text,
        tokens_text,
        remaining_text,
        skill_text,
        can_evolve,
        pending_evolutions,
        dev_mode,
        dev_evolve_prompt,
        evolve_target_name,
        overflow_text,
    })
}

/// Extra logical horizontal padding `(left, right)` added around the pet canvas.
/// Returns `(0.0, 0.0)` when Digimon mode is disabled so regular pets keep exact bounds.
pub fn extra_padding(hud: Option<&DigimonHudData>, hovered: bool, flip_left: bool) -> (f64, f64) {
    let Some(hud) = hud.filter(|h| h.enabled) else {
        return (0.0, 0.0);
    };
    if hovered {
        let card = HOVER_CARD_WIDTH + HOVER_CARD_GAP;
        if flip_left { (card, 0.0) } else { (0.0, card) }
    } else if hud.can_evolve {
        let bubble = EVOLVE_BUBBLE_WIDTH + EVOLVE_BUBBLE_GAP;
        if flip_left {
            (bubble, 0.0)
        } else {
            (0.0, bubble)
        }
    } else if hud.always_show_progress {
        (0.0, AMBIENT_PAD_RIGHT)
    } else {
        (0.0, 0.0)
    }
}

/// Logical rectangle `(x, y, w, h)` of the clickable "Evolve" button / prompt bubble in canvas
/// coordinates (including `extra_left` and `pad_x`/`pad_top`). Returns `None` when not evolve-ready.
pub fn evolve_button_rect(
    hud: &DigimonHudData,
    hovered: bool,
    flip_left: bool,
    pad_x: f64,
    pad_top: f64,
) -> Option<(f64, f64, f64, f64)> {
    if !hud.enabled || !hud.can_evolve {
        return None;
    }
    let (extra_left, _) = extra_padding(Some(hud), hovered, flip_left);
    let origin_x = pad_x + extra_left;
    if hovered {
        let card_x = if flip_left {
            0.0
        } else {
            origin_x + 144.0 + HOVER_CARD_GAP
        };
        let card_y = pad_top + 14.0;
        Some((card_x + 10.0, card_y + 92.0, HOVER_CARD_WIDTH - 20.0, 22.0))
    } else {
        let bubble_x = if flip_left {
            0.0
        } else {
            origin_x + 144.0 + EVOLVE_BUBBLE_GAP
        };
        let bubble_y = pad_top + 28.0;
        Some((
            bubble_x,
            bubble_y,
            EVOLVE_BUBBLE_WIDTH,
            EVOLVE_BUBBLE_HEIGHT,
        ))
    }
}

#[allow(clippy::too_many_arguments)]
pub fn hit_test_evolve(
    hud: Option<&DigimonHudData>,
    hovered: bool,
    flip_left: bool,
    pad_x: f64,
    pad_top: f64,
    local_x: f64,
    local_y: f64,
    scale: f64,
) -> bool {
    let Some(hud) = hud else { return false };
    let Some((rx, ry, rw, rh)) = evolve_button_rect(hud, hovered, flip_left, pad_x, pad_top) else {
        return false;
    };
    let lx = local_x / scale.max(0.01);
    let ly = local_y / scale.max(0.01);
    lx >= rx && lx <= rx + rw && ly >= ry && ly <= ry + rh
}

/// Breathing white pulse intensity in `[0.22, 1.0]` for the evolution-ready rim glow.
pub fn evolve_glow_pulse(elapsed_ms: u64, reduced: bool) -> f32 {
    if reduced {
        return 0.85;
    }
    let phase = ((elapsed_ms % 2300) as f32 / 2300.0) * std::f32::consts::TAU;
    0.61 + 0.39 * phase.sin()
}

/// Applies a pure-white silhouette rim glow around opaque pixels of a premultiplied-BGRA buffer.
/// Glow is composited strictly underneath existing sprite pixels so foreground colors stay crisp.
pub fn apply_white_edge_glow(bgra: &mut [u8], width: usize, height: usize, intensity: f32) {
    if width == 0 || height == 0 || intensity <= 0.01 || bgra.len() < width * height * 4 {
        return;
    }
    let intensity = intensity.clamp(0.0, 1.0);
    let n = width * height;
    let mut alpha = vec![0u8; n];
    for i in 0..n {
        alpha[i] = bgra[i * 4 + 3];
    }
    // Fast separable 2-pass box blur of the alpha channel (radius ~ 4px, scaled gently).
    let radius = ((width.min(height) as f32 / 48.0).round() as usize).clamp(3, 8);
    let mut horiz = vec![0u16; n];
    let mut blur = vec![0u8; n];
    let window = (radius * 2 + 1) as u32;
    for y in 0..height {
        let row = y * width;
        let mut acc: u32 = 0;
        for dx in 0..=radius {
            acc += u32::from(alpha[row + dx.min(width - 1)]);
        }
        acc += u32::from(alpha[row]) * radius as u32;
        for x in 0..width {
            horiz[row + x] = (acc / window) as u16;
            let remove_x = x.saturating_sub(radius);
            let add_x = (x + radius + 1).min(width - 1);
            acc = acc + u32::from(alpha[row + add_x]) - u32::from(alpha[row + remove_x]);
        }
    }
    for x in 0..width {
        let mut acc: u32 = 0;
        for dy in 0..=radius {
            acc += u32::from(horiz[dy.min(height - 1) * width + x]);
        }
        acc += u32::from(horiz[x]) * radius as u32;
        for y in 0..height {
            let v = (acc / window).min(255) as u8;
            blur[y * width + x] = v;
            let remove_y = y.saturating_sub(radius);
            let add_y = (y + radius + 1).min(height - 1);
            acc =
                acc + u32::from(horiz[add_y * width + x]) - u32::from(horiz[remove_y * width + x]);
        }
    }
    // Composite pure-white glow UNDER the original premultiplied sprite pixel (dst-over):
    // out = src + glow * (1 - src_a)
    for i in 0..n {
        let b = blur[i];
        if b == 0 {
            continue;
        }
        let src_a = bgra[i * 4 + 3];
        if src_a == 255 {
            continue;
        }
        // Boost mid-edge alpha so the white halo reads crisply even on bright wallpapers.
        let boosted = ((f32::from(b) / 255.0).powf(0.65) * 255.0 * intensity).min(255.0) as u32;
        let inv_src = 255 - u32::from(src_a);
        let add = (boosted * inv_src + 127) / 255;
        let idx = i * 4;
        bgra[idx] = (u32::from(bgra[idx]) + add).min(255) as u8;
        bgra[idx + 1] = (u32::from(bgra[idx + 1]) + add).min(255) as u8;
        bgra[idx + 2] = (u32::from(bgra[idx + 2]) + add).min(255) as u8;
        bgra[idx + 3] = (u32::from(src_a) + add).min(255) as u8;
    }
}

fn ease_in_out(x: f32) -> f32 {
    let t = x.clamp(0.0, 1.0);
    if t < 0.5 {
        2.0 * t * t
    } else {
        1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
    }
}

fn ease_out(x: f32) -> f32 {
    let t = x.clamp(0.0, 1.0);
    1.0 - (1.0 - t).powi(3)
}

/// Extracts the cropped `anchor_width x anchor_height` idle frame 0 from a loaded `Sprite`
/// as premultiplied BGRA (optionally horizontally flipped).
#[cfg(any(target_os = "windows", target_os = "linux", test))]
pub fn extract_body_frame0(
    sprite: &crate::pet_frames::Sprite,
    flipped_left: bool,
) -> Option<(Vec<u8>, usize, usize)> {
    let raw = if flipped_left {
        sprite.flipped_frame(0)?
    } else {
        sprite.frames.first()?.clone()
    };
    let (ax, ay, aw, ah) = sprite.body_src_rect(flipped_left);
    let src_w = sprite.cell_width as usize;
    let (ax, ay, aw, ah) = (ax as usize, ay as usize, aw as usize, ah as usize);
    let mut out = vec![0u8; aw * ah * 4];
    for y in 0..ah {
        let src_row = ((ay + y) * src_w + ax) * 4;
        let dst_row = y * aw * 4;
        out[dst_row..dst_row + aw * 4].copy_from_slice(&raw[src_row..src_row + aw * 4]);
    }
    Some((out, aw, ah))
}

#[allow(clippy::too_many_arguments)]
fn blit_scaled_bgra(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    src: &[u8],
    src_w: usize,
    src_h: usize,
    center_x: f32,
    anchor_y: f32,
    draw_w: f32,
    draw_h: f32,
    opacity: f32,
    white_mix: f32,
) {
    if opacity <= 0.004 || draw_w <= 1.0 || draw_h <= 1.0 || src_w == 0 || src_h == 0 {
        return;
    }
    let left = center_x - draw_w * 0.5;
    let top = anchor_y - draw_h * 0.88;
    let x0 = (left.floor() as isize).max(0) as usize;
    let y0 = (top.floor() as isize).max(0) as usize;
    let x1 = ((left + draw_w).ceil() as isize).min(dst_w as isize).max(0) as usize;
    let y1 = ((top + draw_h).ceil() as isize).min(dst_h as isize).max(0) as usize;
    let wm = white_mix.clamp(0.0, 1.0);
    let op = opacity.clamp(0.0, 1.0);
    for dy in y0..y1 {
        let v = ((dy as f32 + 0.5 - top) / draw_h).clamp(0.0, 0.9999);
        let sy = (v * src_h as f32) as usize;
        for dx in x0..x1 {
            let u = ((dx as f32 + 0.5 - left) / draw_w).clamp(0.0, 0.9999);
            let sx = (u * src_w as f32) as usize;
            let si = (sy * src_w + sx) * 4;
            let sa = src[si + 3] as f32 / 255.0;
            if sa <= 0.002 {
                continue;
            }
            // Source is premultiplied BGRA; mix toward pure white premultiplied (sa, sa, sa).
            let sb = src[si] as f32 / 255.0 * (1.0 - wm) + sa * wm;
            let sg = src[si + 1] as f32 / 255.0 * (1.0 - wm) + sa * wm;
            let sr = src[si + 2] as f32 / 255.0 * (1.0 - wm) + sa * wm;
            let ea = sa * op;
            let inv = 1.0 - ea;
            let di = (dy * dst_w + dx) * 4;
            let db = dst[di] as f32 / 255.0;
            let dg = dst[di + 1] as f32 / 255.0;
            let dr = dst[di + 2] as f32 / 255.0;
            let da = dst[di + 3] as f32 / 255.0;
            dst[di] = ((sb * op + db * inv).clamp(0.0, 1.0) * 255.0) as u8;
            dst[di + 1] = ((sg * op + dg * inv).clamp(0.0, 1.0) * 255.0) as u8;
            dst[di + 2] = ((sr * op + dr * inv).clamp(0.0, 1.0) * 255.0) as u8;
            dst[di + 3] = ((ea + da * inv).clamp(0.0, 1.0) * 255.0) as u8;
        }
    }
}

/// Renders one frame of the 3-phase Digimon evolution animation (`t` in `0.0..=1.0`) directly into
/// a premultiplied-BGRA canvas of size `dst_w x dst_h`, centered on `(center_x, center_y)` with
/// base body size `(body_w, body_h)`.
#[allow(clippy::too_many_arguments)]
pub fn compose_evolution_frame(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    center_x: f32,
    center_y: f32,
    body_w: f32,
    body_h: f32,
    from_bgra: &[u8],
    from_w: usize,
    from_h: usize,
    to_bgra: &[u8],
    to_w: usize,
    to_h: usize,
    t: f32,
    accent_rgb: [u8; 3],
) {
    let t = t.clamp(0.0, 1.0);
    let anchor_y = center_y - body_h * 0.5 + body_h * 0.88;

    // 1. Luminous white radial aura behind the Digimon.
    let (aura_alpha, aura_scale) = if t < 0.35 {
        let p = ease_in_out(t / 0.35);
        (0.55 * p, 0.72 + 0.32 * p)
    } else if t < 0.72 {
        let p = (t - 0.35) / 0.37;
        let pulse = (p * std::f32::consts::PI).sin();
        (0.55 + 0.36 * pulse, 1.04 + 0.24 * pulse)
    } else {
        let p = ease_out((t - 0.72) / 0.28);
        (0.55 * (1.0 - p), 1.04 + 0.20 * p)
    };
    if aura_alpha > 0.01 {
        let radius = body_w.max(body_h) * 0.62 * aura_scale;
        let x0 = ((center_x - radius).floor() as isize).max(0) as usize;
        let y0 = ((center_y - radius).floor() as isize).max(0) as usize;
        let x1 = ((center_x + radius).ceil() as isize)
            .min(dst_w as isize)
            .max(0) as usize;
        let y1 = ((center_y + radius).ceil() as isize)
            .min(dst_h as isize)
            .max(0) as usize;
        let ab = accent_rgb[2] as f32 / 255.0;
        let ag = accent_rgb[1] as f32 / 255.0;
        let ar = accent_rgb[0] as f32 / 255.0;
        for y in y0..y1 {
            let dy = y as f32 - center_y;
            for x in x0..x1 {
                let dx = x as f32 - center_x;
                let norm = (dx * dx + dy * dy).sqrt() / radius.max(1.0);
                if norm >= 1.0 {
                    continue;
                }
                let falloff = (1.0 - norm).powi(2);
                let a = aura_alpha * falloff;
                let tint = (norm * 0.45).min(0.45);
                let sb = (1.0 - tint + ab * tint) * a;
                let sg = (1.0 - tint + ag * tint) * a;
                let sr = (1.0 - tint + ar * tint) * a;
                let di = (y * dst_w + x) * 4;
                let inv = 1.0 - a;
                dst[di] = ((sb + dst[di] as f32 / 255.0 * inv).clamp(0.0, 1.0) * 255.0) as u8;
                dst[di + 1] =
                    ((sg + dst[di + 1] as f32 / 255.0 * inv).clamp(0.0, 1.0) * 255.0) as u8;
                dst[di + 2] =
                    ((sr + dst[di + 2] as f32 / 255.0 * inv).clamp(0.0, 1.0) * 255.0) as u8;
                dst[di + 3] =
                    ((a + dst[di + 3] as f32 / 255.0 * inv).clamp(0.0, 1.0) * 255.0) as u8;
            }
        }
    }

    // 2. Three-phase sprite white-out -> white silhouette morph/reshape -> reveal.
    if t < 0.35 {
        let p = ease_in_out(t / 0.35);
        let s = 1.0 + 0.05 * p;
        blit_scaled_bgra(
            dst,
            dst_w,
            dst_h,
            from_bgra,
            from_w,
            from_h,
            center_x,
            anchor_y,
            body_w * s,
            body_h * s,
            1.0,
            p,
        );
    } else if t < 0.72 {
        let p = (t - 0.35) / 0.37;
        let old_fade = (1.0 - ease_in_out((p / 0.62).min(1.0))).max(0.0);
        let new_reveal = ease_in_out(((p - 0.28) / 0.72).max(0.0));
        let old_sx = 1.05 - 0.30 * (p / 0.62).min(1.0);
        let old_sy = 1.05 + 0.14 * ((p / 0.62).min(1.0) * std::f32::consts::PI).sin();
        let new_p = ((p - 0.28) / 0.72).max(0.0);
        let new_sx =
            0.74 + 0.26 * ease_out(new_p) + 0.06 * (new_reveal * std::f32::consts::PI).sin();
        let new_sy = 1.15 - 0.15 * ease_out(new_p);
        blit_scaled_bgra(
            dst,
            dst_w,
            dst_h,
            from_bgra,
            from_w,
            from_h,
            center_x,
            anchor_y,
            body_w * old_sx,
            body_h * old_sy,
            old_fade,
            1.0,
        );
        blit_scaled_bgra(
            dst,
            dst_w,
            dst_h,
            to_bgra,
            to_w,
            to_h,
            center_x,
            anchor_y,
            body_w * new_sx,
            body_h * new_sy,
            new_reveal,
            1.0,
        );
    } else {
        let p = ease_out((t - 0.72) / 0.28);
        let settle = 1.0 + 0.03 * (p * std::f32::consts::PI).sin();
        blit_scaled_bgra(
            dst,
            dst_w,
            dst_h,
            to_bgra,
            to_w,
            to_h,
            center_x,
            anchor_y,
            body_w * settle,
            body_h * settle,
            1.0,
            1.0 - p,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn disabled_digimon_adds_zero_padding() {
        let info = json!({"digimon": {"enabled": false}});
        let hud = parse_hud(&info);
        assert!(hud.is_none());
        assert_eq!(extra_padding(hud.as_ref(), false, false), (0.0, 0.0));
        assert_eq!(extra_padding(hud.as_ref(), true, false), (0.0, 0.0));
    }

    #[test]
    fn enabled_digimon_parses_progress_skill_evolve_ready_and_flip_padding() {
        let info = json!({
            "pet": {"behavior": "running"},
            "digimon": {
                "enabled": true,
                "alwaysShowProgress": true,
                "stageName": "亚古兽",
                "stageNameEn": "Agumon",
                "stageLevel": "成长期",
                "stageLevelEn": "Rookie",
                "accentHex": "#f58a2a",
                "lifetimeTokens": 475_000_000.0,
                "tokensToNext": 325_000_000.0,
                "nextStageName": "暴龙兽",
                "nextStageNameEn": "Greymon",
                "progress": 0.5,
                "isMaxStage": false,
                "activeStageIndex": 2,
                "canEvolve": false,
                "stages": [0, 1, 2, 3, 4, 5],
                "skills": {
                    "working": "小型火焰",
                    "workingEn": "Baby Flame",
                    "tool": "利爪斩击",
                    "toolEn": "Sharp Claw",
                    "thinking": "火息蓄力",
                    "thinkingEn": "Flame Charge"
                }
            }
        });
        let hud = parse_hud(&info).expect("enabled digimon should parse");
        assert_eq!(hud.pct_text, "50%");
        assert_eq!(hud.tokens_text, "475M");
        assert_eq!(hud.accent_rgb, [0xf5, 0x8a, 0x2a]);
        assert!(!hud.can_evolve);
        assert!(evolve_button_rect(&hud, false, false, 0.0, 0.0).is_none());
        assert!(
            hud.skill_text.as_deref().unwrap().contains("小型火焰")
                || hud.skill_text.as_deref().unwrap().contains("Baby Flame")
        );
        assert_eq!(
            extra_padding(Some(&hud), false, false),
            (0.0, AMBIENT_PAD_RIGHT)
        );
        assert_eq!(
            extra_padding(Some(&hud), true, false),
            (0.0, HOVER_CARD_WIDTH + HOVER_CARD_GAP)
        );
        assert_eq!(
            extra_padding(Some(&hud), true, true),
            (HOVER_CARD_WIDTH + HOVER_CARD_GAP, 0.0)
        );
        assert_eq!(compact_tokens(10_000_000_000.0), "10.0B");
        assert_eq!(compact_tokens(3_000_000_000.0), "3.00B");
        assert_eq!(compact_tokens(20_000_000.0), "20.0M");

        // When evolve-ready, non-hovered padding reserves the persistent narration bubble and exposes a hit rect.
        let mut ready = info.clone();
        ready["digimon"]["canEvolve"] = json!(true);
        ready["digimon"]["evolveTargetStageName"] = json!("暴龙兽");
        ready["digimon"]["evolveTargetStageNameEn"] = json!("Greymon");
        ready["digimon"]["overflowTokens"] = json!(150_000_000.0);
        let ready_hud = parse_hud(&ready).unwrap();
        assert!(ready_hud.can_evolve);
        assert!(ready_hud.overflow_text.is_some());
        assert_eq!(
            extra_padding(Some(&ready_hud), false, false),
            (0.0, EVOLVE_BUBBLE_WIDTH + EVOLVE_BUBBLE_GAP)
        );
        let rect = evolve_button_rect(&ready_hud, false, false, 0.0, 0.0).unwrap();
        assert!(hit_test_evolve(
            Some(&ready_hud),
            false,
            false,
            0.0,
            0.0,
            rect.0 + 10.0,
            rect.1 + 10.0,
            1.0
        ));
    }

    #[test]
    fn white_edge_glow_and_evolution_compositor_produce_valid_premultiplied_bgra() {
        let (w, h) = (32, 32);
        let mut sprite = vec![0u8; w * h * 4];
        for y in 10..22 {
            for x in 10..22 {
                let i = (y * w + x) * 4;
                sprite[i] = 20;
                sprite[i + 1] = 140;
                sprite[i + 2] = 240;
                sprite[i + 3] = 255;
            }
        }
        let mut glowed = sprite.clone();
        apply_white_edge_glow(&mut glowed, w, h, 1.0);
        // Border pixel outside the solid box now has pure-white glow alpha > 0.
        let edge_idx = (9 * w + 15) * 4;
        assert!(glowed[edge_idx + 3] > 0);
        assert_eq!(glowed[edge_idx], glowed[edge_idx + 3]);
        assert_eq!(glowed[edge_idx + 1], glowed[edge_idx + 3]);
        assert_eq!(glowed[edge_idx + 2], glowed[edge_idx + 3]);
        // Interior opaque pixel stays untouched.
        let center_idx = (15 * w + 15) * 4;
        assert_eq!(&glowed[center_idx..center_idx + 4], &[20, 140, 240, 255]);

        // Evolution frame at peak morph (t = 0.5) renders bright white silhouette & valid premultiplied alpha.
        let mut canvas = vec![0u8; 64 * 64 * 4];
        compose_evolution_frame(
            &mut canvas,
            64,
            64,
            32.0,
            32.0,
            32.0,
            32.0,
            &sprite,
            w,
            h,
            &sprite,
            w,
            h,
            0.5,
            [245, 158, 11],
        );
        let mid = (32 * 64 + 32) * 4;
        assert!(canvas[mid + 3] > 200);
        assert!(canvas[mid] >= 200 && canvas[mid + 1] >= 200 && canvas[mid + 2] >= 200);
        assert!(
            canvas
                .as_chunks::<4>()
                .0
                .iter()
                .all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3])
        );
    }
}
