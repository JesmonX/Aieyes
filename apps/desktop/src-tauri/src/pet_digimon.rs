//! Shared Digimon evolution HUD layout & formatting for native desktop pet surfaces.
#![allow(dead_code)]
use serde_json::Value;

pub const AMBIENT_PAD_RIGHT: f64 = 14.0;
pub const HOVER_CARD_WIDTH: f64 = 176.0;
pub const HOVER_CARD_HEIGHT: f64 = 114.0;
pub const HOVER_CARD_GAP: f64 = 8.0;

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
    let stage_count = d["stages"].as_array().map_or(6, Vec::len).max(1);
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
    let remaining_text = if is_max_stage {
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
    } else if hud.always_show_progress {
        (0.0, AMBIENT_PAD_RIGHT)
    } else {
        (0.0, 0.0)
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
    fn enabled_digimon_parses_progress_skill_and_flip_padding() {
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
    }
}
