//! Digimon desktop pet with lifetime-token-driven evolution.
//! Bundled stage spritesheets extract lazily into the app data directory and reuse
//! the standard `ImportedPet` pipeline with flexible per-row frame counts and timings.
use crate::{pet_import::ImportedPet, sessions::Phase, store::Store};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read, Write},
    path::Path,
};

const CONFIG_KEY: &str = "pet.digimon.v1";
const INTRO_SEEN_KEY: &str = "pet.digimon.intro_seen.v1";
const BUNDLED_OMEGAMON: &[u8] = include_bytes!("../assets/digimon-omegamon.zip");
const BUNDLED_AGUMON: &[u8] = include_bytes!("../assets/digimon-agumon.zip");
const BUNDLED_TAILMON: &[u8] = include_bytes!("../assets/digimon-tailmon.zip");
const BUNDLED_GABUMON: &[u8] = include_bytes!("../assets/digimon-gabumon.zip");

pub const DEFAULT_LINE_ID: &str = "agumon";
pub const STAGE_COUNT: usize = 7;
const MEGA_STAGE: u8 = 5;
const FINAL_STAGE: u8 = (STAGE_COUNT - 1) as u8;

/// Right-side ambient evolution gauge reserve (logical px) when always-visible progress is enabled.
pub const AMBIENT_PROGRESS_PAD_RIGHT: f64 = 14.0;
/// Width of the expanded right/left hover evolution HUD card (logical px).
pub const HOVER_CARD_WIDTH: f64 = 172.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DigimonConfig {
    pub enabled: bool,
    pub line_id: String,
    pub always_show_progress: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_stage: Option<u8>,
    /// Epoch seconds when Digimon token accumulation started; only events at or
    /// after this timestamp contribute to evolution progress.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    /// Highest stage the user has confirmed evolving to (0..STAGE_COUNT).
    /// Tokens consumed before clicking Evolve continue to accumulate toward subsequent stages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evolved_stage: Option<u8>,
    /// Progress for started lines other than the one currently displayed.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    other_lines: BTreeMap<String, DigimonLineProgress>,
    #[serde(skip_serializing_if = "Option::is_none")]
    training: Option<Training>,
    /// Development-only flag simulating a pending evolution prompt (ignored in release builds).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dev_evolve_prompt: bool,
}

impl Default for DigimonConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            line_id: DEFAULT_LINE_ID.into(),
            always_show_progress: true,
            preview_stage: None,
            started_at: None,
            evolved_stage: None,
            other_lines: BTreeMap::new(),
            training: None,
            dev_evolve_prompt: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct DigimonLineProgress {
    started_at: i64,
    evolved_stage: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_stage: Option<u8>,
}

/// Snapshot all existing lines once, then credit only usage since the last
/// target change. A token baseline distinguishes switches within one second.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Training {
    line_id: String,
    since: i64,
    baseline: u64,
    balances: BTreeMap<String, u64>,
}

impl Training {
    fn total(&self, store: &Store) -> Result<u64> {
        let usage = tokens_since(store, Some(self.since))?;
        Ok(self
            .balances
            .get(&self.line_id)
            .copied()
            .unwrap_or_default()
            .saturating_add(usage.saturating_sub(self.baseline)))
    }
}

impl DigimonConfig {
    fn init_training(&mut self, store: &Store) -> Result<()> {
        let since = self.started_at.context("请先启用数码兽桌宠")?;
        let baseline = tokens_since(store, Some(since))?;
        let mut balances = BTreeMap::from([(self.line_id.clone(), baseline)]);
        let mut target = self.line_id.clone();
        for (id, progress) in &self.other_lines {
            balances.insert(id.clone(), tokens_since(store, Some(progress.started_at))?);
            if self.evolved_stage == Some(final_stage(&self.line_id))
                && progress.evolved_stage < final_stage(id)
                && stages_for_line(id).is_ok()
            {
                target.clone_from(id);
            }
        }
        self.training = Some(Training {
            line_id: target,
            since,
            baseline,
            balances,
        });
        Ok(())
    }

    fn train(&mut self, store: &Store, id: &str) -> Result<()> {
        if self.training.is_none() {
            self.init_training(store)?;
        }
        let training = self.training.as_mut().context("请先启用数码兽桌宠")?;
        if training.line_id != id {
            let total = training.total(store)?;
            training.balances.insert(training.line_id.clone(), total);
            training.baseline = tokens_since(store, Some(training.since))?;
            training.line_id = id.into();
        }
        Ok(())
    }

    fn displayed_tokens(&self, store: &Store) -> Result<u64> {
        match &self.training {
            Some(t) if t.line_id == self.line_id => t.total(store),
            Some(t) => Ok(t.balances.get(&self.line_id).copied().unwrap_or_default()),
            None => tokens_since(store, self.started_at),
        }
    }

    fn active_line_progress(&self) -> Option<DigimonLineProgress> {
        Some(DigimonLineProgress {
            started_at: self.started_at?,
            evolved_stage: self.evolved_stage.unwrap_or(0),
            preview_stage: self.preview_stage,
        })
    }

    fn confirmed_stage(&self, line_id: &str) -> Option<u8> {
        if line_id == self.line_id {
            self.active_line_progress().map(|p| p.evolved_stage)
        } else {
            self.other_lines.get(line_id).map(|p| p.evolved_stage)
        }
    }

    fn reached_mega(&self, line_id: &str) -> bool {
        self.confirmed_stage(line_id)
            .is_some_and(|stage| stage >= mega_stage(line_id))
    }

    fn line_state(&self, line_id: &str, dev_mode: bool) -> DigimonLineState {
        match self.confirmed_stage(line_id) {
            Some(stage) if stage >= final_stage(line_id) => DigimonLineState::Completed,
            Some(_) => DigimonLineState::InProgress,
            // Keep the selected line visible before initial progress is initialized.
            None if line_id == self.line_id => DigimonLineState::InProgress,
            // Only unstarted lines may bypass the challenge gate in a debug build.
            None if dev_mode => DigimonLineState::Available,
            None if line_id == "omegamon" => {
                if self.reached_mega("agumon") && self.reached_mega("gabumon") {
                    DigimonLineState::Available
                } else {
                    DigimonLineState::Locked
                }
            }
            None if self.reached_mega(&self.line_id)
                && self
                    .other_lines
                    .keys()
                    .filter(|id| stages_for_line(id).is_ok())
                    .all(|id| self.reached_mega(id)) =>
            {
                DigimonLineState::Available
            }
            None => DigimonLineState::Locked,
        }
    }

    fn show_line(&mut self, line_id: &str, progress: DigimonLineProgress) -> Result<()> {
        let previous = self.active_line_progress().context("请先启用数码兽桌宠")?;
        self.other_lines.remove(line_id);
        self.other_lines.insert(
            std::mem::replace(&mut self.line_id, line_id.into()),
            previous,
        );
        self.started_at = Some(progress.started_at);
        self.evolved_stage = Some(progress.evolved_stage);
        self.preview_stage = progress.preview_stage;
        self.dev_evolve_prompt = false;
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DigimonStageSkills {
    pub working: String,
    pub working_en: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_alt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_alt_en: Option<String>,
    /// Full ordered list of Working skills (supports 2, 3, or arbitrarily many skills).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub working_all: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub working_all_en: Vec<String>,
    pub tool: String,
    pub tool_en: String,
    #[serde(default)]
    pub thinking: String,
    #[serde(default)]
    pub thinking_en: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DigimonStageSummary {
    pub index: u8,
    pub stage_id: String,
    pub name: String,
    pub name_en: String,
    pub level: String,
    pub level_en: String,
    pub threshold: u64,
    pub accent_hex: String,
    pub unlocked: bool,
    pub active: bool,
    pub skills: DigimonStageSkills,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DigimonVfxSpec {
    /// Effect archetype rendered by the click-through overlay:
    /// `bubbles`, `fireball`, `flame_stream`, `missile_salvo`, `tether_claw`, `solar_orb`.
    pub kind: String,
    /// 0-based frame index within the active row when the effect launches.
    pub trigger_frame: u8,
    /// Normalized launch anchor X inside the 132x143 sprite box (facing right).
    pub origin_x: f64,
    /// Normalized launch anchor Y inside the 132x143 sprite box.
    pub origin_y: f64,
    /// Horizontal extension reach in logical pixels at scale 1.0.
    pub reach: f64,
    /// Total lifetime of the spawned VFX sequence in milliseconds.
    pub duration_ms: u64,
    /// Visual scale multiplier for the VFX sprites.
    pub scale: f64,
    /// Primary accent color hex for sparks, glow, or tether accents.
    pub accent_hex: String,
}

/// Development builds allow previewing every evolution stage (including locked ones)
/// and cycling through all animations for visual debugging. Release builds and
/// production unit tests strictly enforce unlocked-only stage selection.
pub const fn dev_preview_enabled() -> bool {
    cfg!(all(debug_assertions, not(test)))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DigimonLineSummary {
    pub id: String,
    pub name: String,
    pub name_en: String,
    pub description: String,
    pub description_en: String,
    pub state: DigimonLineState,
    #[serde(default)]
    pub reached_mega: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evolved_stage: Option<u8>,
    #[serde(default)]
    pub mega_stage: u8,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DigimonLineState {
    InProgress,
    Completed,
    Available,
    Locked,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DigimonStatus {
    pub enabled: bool,
    pub line_id: String,
    #[serde(default)]
    pub training_line_id: String,
    #[serde(default)]
    pub training_tokens: u64,
    #[serde(default)]
    pub training_can_evolve: bool,
    #[serde(default)]
    pub training_tokens_to_next: Option<u64>,
    pub line_name: String,
    pub line_name_en: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_lines: Vec<DigimonLineSummary>,
    pub always_show_progress: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_stage: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vfx_sprite_path: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dev_mode: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dev_animations: Vec<crate::pets::PetState>,
    pub lifetime_tokens: u64,
    pub natural_stage_index: u8,
    pub evolved_stage_index: u8,
    pub reachable_stage_index: u8,
    pub active_stage_index: u8,
    pub can_evolve: bool,
    pub pending_evolutions: u8,
    pub overflow_tokens: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dev_evolve_prompt: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evolve_target_stage_index: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evolve_target_stage_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evolve_target_stage_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evolve_target_stage_name_en: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evolve_target_stage_level: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evolve_target_stage_level_en: Option<String>,
    pub stage_id: String,
    pub stage_name: String,
    pub stage_name_en: String,
    pub stage_level: String,
    pub stage_level_en: String,
    pub accent_hex: String,
    pub current_threshold: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_threshold: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_stage_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_stage_name_en: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_stage_level: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_stage_level_en: Option<String>,
    pub tokens_in_stage: u64,
    pub tokens_to_next: u64,
    pub progress: f64,
    pub is_max_stage: bool,
    pub skills: DigimonStageSkills,
    pub stages: Vec<DigimonStageSummary>,
}

struct StageSpec {
    index: u8,
    dir: &'static str,
    stage_id: &'static str,
    name: &'static str,
    name_en: &'static str,
    level: &'static str,
    level_en: &'static str,
    threshold: u64,
    accent_hex: &'static str,
    working: &'static str,
    working_en: &'static str,
    /// Additional Working skills beyond Row 1, mapped to Row 2, Row 9, Row 10, ... (no upper limit).
    working_extras: &'static [(&'static str, &'static str)],
    tool: &'static str,
    tool_en: &'static str,
}

impl StageSpec {
    fn working_skills_zh(&self) -> Vec<String> {
        let mut list = Vec::with_capacity(1 + self.working_extras.len());
        list.push(self.working.to_owned());
        for &(zh, _) in self.working_extras {
            if !zh.is_empty() {
                list.push(zh.to_owned());
            }
        }
        list
    }

    fn working_skills_en(&self) -> Vec<String> {
        let mut list = Vec::with_capacity(1 + self.working_extras.len());
        list.push(self.working_en.to_owned());
        for &(_, en) in self.working_extras {
            if !en.is_empty() {
                list.push(en.to_owned());
            }
        }
        list
    }

    fn to_skills(&self) -> DigimonStageSkills {
        let working_all = if self.working_extras.is_empty() {
            Vec::new()
        } else {
            self.working_skills_zh()
        };
        let working_all_en = if self.working_extras.is_empty() {
            Vec::new()
        } else {
            self.working_skills_en()
        };
        DigimonStageSkills {
            working: self.working.into(),
            working_en: self.working_en.into(),
            working_alt: self.working_extras.first().map(|(zh, _)| (*zh).to_owned()),
            working_alt_en: self.working_extras.first().map(|(_, en)| (*en).to_owned()),
            working_all,
            working_all_en,
            tool: self.tool.into(),
            tool_en: self.tool_en.into(),
            thinking: String::new(),
            thinking_en: String::new(),
        }
    }
}

/// Omnimon accumulates tokens independently after both prerequisite Megas.
const OMEGAMON_STAGES: &[StageSpec] = &[
    StageSpec {
        index: 0,
        dir: "0-omegamon",
        stage_id: "omegamon",
        name: "奥米加兽",
        name_en: "Omnimon",
        level: "究极体",
        level_en: "Mega",
        threshold: 0,
        accent_hex: "#E5A421",
        working: "暴龙剑",
        working_en: "Grey Sword",
        working_extras: &[
            ("加鲁鲁炮", "Garuru Cannon"),
            ("勇气之盾突击", "Brave Shield Rush"),
            ("狼臂导弹齐射", "Wolf Arm Salvo"),
        ],
        tool: "勇气之盾格挡",
        tool_en: "Brave Shield Guard",
    },
    StageSpec {
        index: 1,
        dir: "1-omegamon-alter-s",
        stage_id: "omegamon-alter-s",
        name: "奥米加兽 AS",
        name_en: "Omnimon Alter-S",
        level: "究极体",
        level_en: "Mega",
        threshold: 600_000_000,
        accent_hex: "#DE3347",
        working: "加鲁鲁剑",
        working_en: "Garuru Sword",
        working_extras: &[
            ("暴龙炮", "Grey Cannon"),
            ("加鲁鲁剑·升龙斩", "Garuru Sword · Rising Slash"),
            ("暴龙炮·俯冲", "Grey Cannon · Dive"),
        ],
        tool: "剑炮连击",
        tool_en: "Cannon and Blade",
    },
    StageSpec {
        index: 2,
        dir: "2-omegamon-merciful",
        stage_id: "omegamon-merciful",
        name: "奥米加兽：慈悲形态",
        name_en: "Omnimon Merciful Mode",
        level: "究极体",
        level_en: "Mega",
        threshold: 1_200_000_000,
        accent_hex: "#38BDF8",
        working: "虞玲刀",
        working_en: "Grey Tou",
        working_extras: &[
            ("雅琉琉炮", "Garuru Hou"),
            ("光子扩散", "Photon Spread"),
            ("虞玲刀·惜别一刀", "Grey Tou · Parting Stroke"),
        ],
        tool: "雅琉琉炮·三重齐射",
        tool_en: "Garuru Hou · Triple Volley",
    },
];

// Fusion starts at Mega; regular lines reach it before their X Antibody stage.
fn mega_stage(id: &str) -> u8 {
    if id == "omegamon" { 0 } else { MEGA_STAGE }
}

fn final_stage(id: &str) -> u8 {
    stages_for_line(id).map_or(FINAL_STAGE, |stages| (stages.len() - 1) as u8)
}

const AGUMON_STAGES: &[StageSpec] = &[
    StageSpec {
        index: 0,
        dir: "0-botamon",
        stage_id: "botamon",
        name: "黑球兽",
        name_en: "Botamon",
        level: "幼年期Ⅰ",
        level_en: "Baby I",
        threshold: 0,
        accent_hex: "#F5B82E",
        working: "酸性泡泡",
        working_en: "Acid Bubbles",
        working_extras: &[],
        tool: "酸性泡泡连吐",
        tool_en: "Bubble Barrage",
    },
    StageSpec {
        index: 1,
        dir: "1-koromon",
        stage_id: "koromon",
        name: "滚球兽",
        name_en: "Koromon",
        level: "幼年期Ⅱ",
        level_en: "Baby II",
        threshold: 90_000_000,
        accent_hex: "#F472B6",
        working: "泡泡",
        working_en: "Bubble Blow",
        working_extras: &[],
        tool: "滚球撞击",
        tool_en: "Koromon Tackle",
    },
    StageSpec {
        index: 2,
        dir: "2-agumon",
        stage_id: "agumon",
        name: "亚古兽",
        name_en: "Agumon",
        level: "成长期",
        level_en: "Rookie",
        threshold: 300_000_000,
        accent_hex: "#F59E0B",
        working: "小型火焰",
        working_en: "Baby Flame",
        working_extras: &[],
        tool: "利爪斩击",
        tool_en: "Sharp Claw",
    },
    StageSpec {
        index: 3,
        dir: "3-greymon",
        stage_id: "greymon",
        name: "暴龙兽",
        name_en: "Greymon",
        level: "成熟期",
        level_en: "Champion",
        threshold: 750_000_000,
        accent_hex: "#EA580C",
        working: "超级火焰",
        working_en: "Mega Flame",
        working_extras: &[],
        tool: "巨角冲撞",
        tool_en: "Great Antler",
    },
    StageSpec {
        index: 4,
        dir: "4-metalgreymon",
        stage_id: "metalgreymon",
        name: "机械暴龙兽",
        name_en: "MetalGreymon",
        level: "完全体",
        level_en: "Ultimate",
        threshold: 1_650_000_000,
        accent_hex: "#8B5CF6",
        working: "千兆破坏炮",
        working_en: "Giga Destroyer",
        working_extras: &[("千兆风暴", "Giga Storm")],
        tool: "三叉戟臂",
        tool_en: "Trident Arm",
    },
    StageSpec {
        index: 5,
        dir: "5-wargreymon",
        stage_id: "wargreymon",
        name: "战斗暴龙兽",
        name_en: "WarGreymon",
        level: "究极体",
        level_en: "Mega",
        threshold: 3_000_000_000,
        accent_hex: "#EAB308",
        working: "盖亚能量炮",
        working_en: "Gaia Force",
        #[cfg(debug_assertions)]
        working_extras: &[
            ("恐龙克星（原地）", "Dramon Killer (Slash)"),
            ("恐龙克星（突刺）", "Dramon Killer (Dash Thrust)"),
        ],
        #[cfg(not(debug_assertions))]
        working_extras: &[("恐龙克星", "Dramon Killer")],
        tool: "战斗龙卷风",
        tool_en: "Brave Tornado",
    },
    StageSpec {
        index: 6,
        dir: "6-wargreymon-x",
        stage_id: "wargreymon-x",
        name: "战斗暴龙兽X",
        name_en: "WarGreymon X",
        level: "究极体",
        level_en: "Mega",
        threshold: 4_500_000_000,
        accent_hex: "#0EA5E9",
        working: "盖亚能量炮 ZERO",
        working_en: "Gaia Force ZERO",
        working_extras: &[("波塞冬能量炮", "Poseidon Force"), ("后爆发", "Afterburst")],
        tool: "战斗龙卷风",
        tool_en: "Brave Tornado",
    },
];

// Each line uses the same evolution milestones with its own token progress.
const TAILMON_STAGES: &[StageSpec] = &[
    StageSpec {
        index: 0,
        dir: "0-yukimibotamon",
        stage_id: "yukimibotamon",
        name: "雪球兽",
        name_en: "YukimiBotamon",
        level: "幼年期Ⅰ",
        level_en: "Baby I",
        threshold: AGUMON_STAGES[0].threshold,
        accent_hex: "#79B8DF",
        working: "钻石星辰",
        working_en: "Diamond Dust",
        working_extras: &[("钻石星辰（连发）", "Diamond Dust (Burst)")],
        tool: "冰雪扑跃",
        tool_en: "Frost Hop",
    },
    StageSpec {
        index: 1,
        dir: "1-nyaromon",
        stage_id: "nyaromon",
        name: "喵喵兽",
        name_en: "Nyaromon",
        level: "幼年期Ⅱ",
        level_en: "Baby II",
        threshold: AGUMON_STAGES[1].threshold,
        accent_hex: "#D5A434",
        working: "狐尾",
        working_en: "Fox Tail",
        working_extras: &[("泡泡", "Bubbles")],
        tool: "弹跳撞击",
        tool_en: "Bouncing Tackle",
    },
    StageSpec {
        index: 2,
        dir: "2-plotmon",
        stage_id: "plotmon",
        name: "小狗兽",
        name_en: "Salamon",
        level: "成长期",
        level_en: "Rookie",
        threshold: AGUMON_STAGES[2].threshold,
        accent_hex: "#D0A64E",
        working: "小狗咆哮",
        working_en: "Puppy Howling",
        working_extras: &[("神圣射击", "Holy Shoot"), ("小狗冲撞", "Sledge Dash")],
        tool: "小小拳",
        tool_en: "Petit Punch",
    },
    StageSpec {
        index: 3,
        dir: "3-tailmon",
        stage_id: "tailmon",
        name: "迪路兽",
        name_en: "Gatomon",
        level: "成熟期",
        level_en: "Champion",
        threshold: AGUMON_STAGES[3].threshold,
        accent_hex: "#9774D2",
        working: "猫眼",
        working_en: "Cat’s Eye",
        working_extras: &[("猫猫拳", "Lightning Paw"), ("猫尾", "Cat Tail")],
        tool: "猫猫拳",
        tool_en: "Lightning Paw",
    },
    StageSpec {
        index: 4,
        dir: "4-angewomon",
        stage_id: "angewomon",
        name: "天女兽",
        name_en: "Angewomon",
        level: "完全体",
        level_en: "Ultimate",
        threshold: AGUMON_STAGES[4].threshold,
        accent_hex: "#D575AB",
        working: "神圣之箭",
        working_en: "Celestial Arrow",
        working_extras: &[("天堂魔力", "Heaven’s Charm"), ("神圣光环", "Saint Air")],
        tool: "光环脉冲",
        tool_en: "Halo Pulse",
    },
    StageSpec {
        index: 5,
        dir: "5-holydramon",
        stage_id: "holydramon",
        name: "圣龙兽",
        name_en: "Magnadramon",
        level: "究极体",
        level_en: "Mega",
        threshold: AGUMON_STAGES[5].threshold,
        accent_hex: "#E58FAF",
        working: "神圣烈焰",
        working_en: "Fire Tornado",
        working_extras: &[("天启", "Apocalypse"), ("隐者迷雾", "Hermit Fog")],
        tool: "振翼突进",
        tool_en: "Winged Charge",
    },
    StageSpec {
        index: 6,
        dir: "6-holydramon-x",
        stage_id: "holydramon-x",
        name: "圣龙兽（X抗体）",
        name_en: "Magnadramon (X Antibody)",
        level: "究极体",
        level_en: "Mega",
        threshold: AGUMON_STAGES[6].threshold,
        accent_hex: "#A565CB",
        working: "神圣光辉",
        working_en: "Holy Blaze",
        working_extras: &[("神圣烈焰", "Fire Tornado"), ("天启", "Apocalypse")],
        tool: "龙爪猛袭",
        tool_en: "Dragon Claw",
    },
];

const GABUMON_STAGES: &[StageSpec] = &[
    StageSpec {
        index: 0,
        dir: "0-punimon",
        stage_id: "punimon",
        name: "布尼兽",
        name_en: "Punimon",
        level: "幼年期Ⅰ",
        level_en: "Baby I",
        threshold: AGUMON_STAGES[0].threshold,
        accent_hex: "#D74662",
        working: "酸性泡泡",
        working_en: "Acid Bubbles",
        working_extras: &[("酸性泡泡（连发）", "Acid Bubbles (Burst)")],
        tool: "弹性跳跃",
        tool_en: "Jelly Hop",
    },
    StageSpec {
        index: 1,
        dir: "1-tunomon",
        stage_id: "tunomon",
        name: "犄角兽",
        name_en: "Tsunomon",
        level: "幼年期Ⅱ",
        level_en: "Baby II",
        threshold: AGUMON_STAGES[1].threshold,
        accent_hex: "#C7854E",
        working: "酸性泡泡",
        working_en: "Acid Bubbles",
        working_extras: &[("酸性泡泡（连发）", "Acid Bubbles (Burst)")],
        tool: "犄角突进",
        tool_en: "Horn Dash",
    },
    StageSpec {
        index: 2,
        dir: "2-gabumon",
        stage_id: "gabumon",
        name: "加布兽",
        name_en: "Gabumon",
        level: "成长期",
        level_en: "Rookie",
        threshold: AGUMON_STAGES[2].threshold,
        accent_hex: "#647FD0",
        working: "爆炎火焰弹",
        working_en: "Petit Fire",
        working_extras: &[("碎裂爪", "Crush Nail"), ("犄角冲刺", "Horn Rush")],
        tool: "毛皮掩护",
        tool_en: "Pelt Cover",
    },
    StageSpec {
        index: 3,
        dir: "3-garurumon",
        stage_id: "garurumon",
        name: "加鲁鲁兽",
        name_en: "Garurumon",
        level: "成熟期",
        level_en: "Champion",
        threshold: AGUMON_STAGES[3].threshold,
        accent_hex: "#7D95DB",
        working: "妖狐火焰",
        working_en: "Fox Fire",
        working_extras: &[("肩刃冲撞", "Shoulder Charge"), ("扑咬", "Pounce")],
        tool: "侧步闪避",
        tool_en: "Sidestep",
    },
    StageSpec {
        index: 4,
        dir: "4-weregarurumon",
        stage_id: "weregarurumon",
        name: "狼人加鲁鲁兽",
        name_en: "WereGarurumon",
        level: "完全体",
        level_en: "Ultimate",
        threshold: AGUMON_STAGES[4].threshold,
        accent_hex: "#5D82BE",
        working: "恺撒锐爪",
        working_en: "Kaiser Nail",
        working_extras: &[("圆月踢", "Half Moon Kick"), ("加鲁鲁踢", "Garuru Kick")],
        tool: "突进肘击",
        tool_en: "Elbow Strike",
    },
    StageSpec {
        index: 5,
        dir: "5-metalgarurumon",
        stage_id: "metalgarurumon",
        name: "钢铁加鲁鲁兽",
        name_en: "MetalGarurumon",
        level: "究极体",
        level_en: "Mega",
        threshold: AGUMON_STAGES[5].threshold,
        accent_hex: "#6579C6",
        working: "冰狱冷冻气",
        working_en: "Cocytus Breath",
        working_extras: &[
            ("加鲁鲁战斧", "Garuru Tomahawk"),
            ("慈悲交错冷库", "Grace Cross Freezer"),
        ],
        tool: "光翼突进",
        tool_en: "Wing Boost",
    },
    StageSpec {
        index: 6,
        dir: "6-metalgarurumon-x",
        stage_id: "metalgarurumon-x",
        name: "钢铁加鲁鲁兽（X抗体）",
        name_en: "MetalGarurumon (X Antibody)",
        level: "究极体",
        level_en: "Mega",
        threshold: AGUMON_STAGES[6].threshold,
        accent_hex: "#3779D9",
        working: "金属风暴",
        working_en: "Metal Storm",
        working_extras: &[
            ("冰狱冷冻气", "Cocytus Breath"),
            ("加鲁鲁爆裂", "Garuru Burst"),
        ],
        tool: "战术滑步",
        tool_en: "Tactical Slide",
    },
];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StageManifest {
    stage_id: String,
    columns: u32,
    rows: u32,
    cell_width: u32,
    cell_height: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    anchor_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    anchor_height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    anchor_x: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    anchor_y: Option<u32>,
    #[serde(default)]
    row_frames: Vec<u8>,
    #[serde(default)]
    row_durations_ms: Vec<Vec<u64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    drag_row: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alternate_drag_row: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    work_entry_row: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    work_exit_row: Option<u8>,
}

impl StageManifest {
    fn drag_animation(&self) -> Option<crate::pets::PetState> {
        self.clip(self.drag_row?, "dragging", "拖拽 · 开心", "drag")
    }

    fn alternate_drag_animation(&self) -> Option<crate::pets::PetState> {
        let row = self.alternate_drag_row?;
        if row == self.drag_animation()?.row {
            return None;
        }
        let mut state = self.clip(row, "dragging", "拖拽 · 闹脾气", "drag")?;
        state.key.push_str(":alternate");
        Some(state)
    }

    fn work_transition(&self, entering: bool) -> Option<crate::pets::PetState> {
        let entry = self.work_entry_row?;
        let exit = self.work_exit_row?;
        if entry == exit
            || [entry, exit]
                .iter()
                .any(|&r| r <= self.alternate_drag_row.unwrap_or(8))
        {
            return None;
        }
        if entering {
            self.clip(entry, "workEntry", "工作入场", "workEntry")
        } else {
            self.clip(exit, "workExit", "工作退场", "workExit")
        }
    }

    fn clip(
        &self,
        row: u8,
        behavior: &str,
        label: &str,
        key: &str,
    ) -> Option<crate::pets::PetState> {
        let frames = *self.row_frames.get(usize::from(row))?;
        let durations = self.row_durations_ms.get(usize::from(row))?;
        if u32::from(row) >= self.rows
            || frames == 0
            || u32::from(frames) > self.columns
            || durations.len() != usize::from(frames)
            || durations.contains(&0)
        {
            return None;
        }
        Some(crate::pets::PetState {
            behavior: behavior.into(),
            label: label.into(),
            key: format!("{key}:{}", self.stage_id),
            row,
            frames,
            columns: self.columns.try_into().ok(),
            frame_durations_ms: durations.clone(),
            ..crate::pets::project(&Default::default())
        })
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VfxManifest {
    columns: u32,
    rows: u32,
    cell_width: u32,
    cell_height: u32,
}

fn normalize_line_id(line_id: &str) -> &str {
    // Migrate temporary A/B comparison id ("agumon-b") cleanly to the canonical release "agumon" line.
    if line_id == "agumon-b" {
        DEFAULT_LINE_ID
    } else {
        line_id
    }
}

fn stages_for_line(line_id: &str) -> Result<&'static [StageSpec]> {
    match normalize_line_id(line_id) {
        "omegamon" => Ok(OMEGAMON_STAGES),
        "agumon" => Ok(AGUMON_STAGES),
        "tailmon" => Ok(TAILMON_STAGES),
        "gabumon" => Ok(GABUMON_STAGES),
        _ => bail!("不支持的数码兽进化系：{line_id}"),
    }
}

fn archive_for_line(line_id: &str) -> Result<&'static [u8]> {
    match normalize_line_id(line_id) {
        "omegamon" => Ok(BUNDLED_OMEGAMON),
        "agumon" => Ok(BUNDLED_AGUMON),
        "tailmon" => Ok(BUNDLED_TAILMON),
        "gabumon" => Ok(BUNDLED_GABUMON),
        _ => bail!("不支持的数码兽进化系：{line_id}"),
    }
}

fn line_display(line_id: &str) -> (&'static str, &'static str) {
    match normalize_line_id(line_id) {
        "omegamon" => ("奥米加兽进化系", "Omnimon Line"),
        "tailmon" => ("迪路兽进化系", "Gatomon Line"),
        "gabumon" => ("加布兽进化系", "Gabumon Line"),
        _ => ("亚古兽进化系", "Agumon Line"),
    }
}

fn available_lines(config: &DigimonConfig, dev_mode: bool) -> Vec<DigimonLineSummary> {
    let summary = |id: &str, name: &str, name_en: &str, description: &str, description_en: &str| {
        DigimonLineSummary {
            id: id.into(),
            name: name.into(),
            name_en: name_en.into(),
            description: description.into(),
            description_en: description_en.into(),
            state: config.line_state(id, dev_mode),
            reached_mega: config.reached_mega(id),
            evolved_stage: config.confirmed_stage(id),
            mega_stage: mega_stage(id),
        }
    };
    vec![
        summary(
            DEFAULT_LINE_ID,
            "亚古兽",
            "Agumon",
            "黑球兽 → 亚古兽 → 战斗暴龙兽X",
            "Botamon → Agumon → WarGreymon X",
        ),
        summary(
            "tailmon",
            "迪路兽",
            "Gatomon",
            "雪球兽 → 迪路兽 → 圣龙兽（X抗体）",
            "YukimiBotamon → Gatomon → Magnadramon (X Antibody)",
        ),
        summary(
            "gabumon",
            "加布兽",
            "Gabumon",
            "布尼兽 → 加布兽 → 钢铁加鲁鲁兽（X抗体）",
            "Punimon → Gabumon → MetalGarurumon (X Antibody)",
        ),
        summary(
            "omegamon",
            "奥米加兽",
            "Omnimon",
            "亚古兽、加布兽均达到究极体后可开启奥米加兽，无需 X 抗体。单独培养至 600M 解锁 AS，1.2B 解锁慈悲形态。",
            "Reach Mega with both Agumon and Gabumon. No X Antibody required. Train Omnimon to 600M for Alter-S and 1.2B for Merciful Mode.",
        ),
    ]
}

pub fn stage_index_for_tokens(tokens: u64) -> u8 {
    reachable_stage(AGUMON_STAGES, tokens)
}

fn reachable_stage(stages: &[StageSpec], tokens: u64) -> u8 {
    let mut index = 0u8;
    for stage in stages {
        if tokens >= stage.threshold {
            index = stage.index;
        }
    }
    index
}

pub fn working_skill_list(skills: &DigimonStageSkills) -> Vec<String> {
    if !skills.working_all.is_empty() {
        return skills
            .working_all
            .iter()
            .filter(|s| !s.is_empty())
            .cloned()
            .collect();
    }
    let mut list = Vec::new();
    if !skills.working.is_empty() {
        list.push(skills.working.clone());
    }
    if let Some(alt) = skills.working_alt.as_deref().filter(|s| !s.is_empty()) {
        list.push(alt.to_owned());
    }
    list
}

/// Maps 0-based extra Working skill index (beyond primary Row 1) to its atlas row:
///   extra 0 -> Row 2 (2nd working skill)
///   extra 1 -> Row 9 (3rd working skill)
///   extra 2 -> Row 10 (4th working skill), and so on with no upper cap.
pub fn working_extra_row_index(extra_idx: usize) -> Option<u8> {
    if extra_idx == 0 {
        Some(2)
    } else {
        u8::try_from(8 + extra_idx).ok()
    }
}

pub fn skill_for_phase(status: &DigimonStatus, phase: Option<Phase>) -> Option<String> {
    if !status.enabled {
        return None;
    }
    match phase {
        Some(Phase::Working) => {
            let list = working_skill_list(&status.skills);
            (!list.is_empty()).then(|| list.join(" / "))
        }
        Some(Phase::Tool) => Some(status.skills.tool.clone()),
        Some(Phase::Thinking) => {
            (!status.skills.thinking.is_empty()).then(|| status.skills.thinking.clone())
        }
        _ => None,
    }
}

/// Stages with multiple signature combat skills cycle seamlessly through Row 1, Row 2, Row 9,
/// Row 10, ... during the Working phase with no upper cap on skill count.
pub fn working_extra_rows(status: &DigimonStatus) -> Vec<u8> {
    if !status.enabled {
        return Vec::new();
    }
    let count = working_skill_list(&status.skills).len().saturating_sub(1);
    (0..count).filter_map(working_extra_row_index).collect()
}

/// Backward-compatible accessor returning the first extra Working row (`Row 2`), if any.
pub fn working_alt_row(status: &DigimonStatus) -> Option<u8> {
    working_extra_rows(status).first().copied()
}

/// Extended click-through VFX specification `(primary_row_vfx, alt_row_vfx)` for ranged/sustained
/// Digimon signature skills. The release Agumon line uses direct wide-canvas sprites without runtime
/// VFX stitching, so this returns `(None, None)`.
pub fn vfx_for_phase(
    _status: &DigimonStatus,
    _phase: Option<Phase>,
) -> (Option<DigimonVfxSpec>, Option<DigimonVfxSpec>) {
    (None, None)
}

/// Initialize new-user default pet (Digimon enabled at stage 0) on a completely fresh database,
/// while preserving existing users' pet selection untouched until they opt in.
pub(crate) fn setup(store: &Store) -> Result<()> {
    let existing_cfg: Option<String> = store
        .db
        .query_row("SELECT value FROM kv WHERE key=?1", [CONFIG_KEY], |r| {
            r.get(0)
        })
        .optional()?;
    if existing_cfg.is_some() {
        return Ok(());
    }
    let has_prior_state: bool = store.db.query_row(
        "SELECT EXISTS(\
            SELECT 1 FROM kv WHERE key IN ('pet.current.v1','pet.library.v1','last-run-version','settings')\
        ) OR EXISTS(SELECT 1 FROM events LIMIT 1)",
        [],
        |r| r.get::<_, i64>(0).map(|v| v != 0),
    )?;
    if has_prior_state {
        let cfg = DigimonConfig::default();
        store.db.execute(
            "INSERT OR IGNORE INTO kv(key,value) VALUES(?1,?2)",
            [CONFIG_KEY, &serde_json::to_string(&cfg)?],
        )?;
    } else {
        let cfg = DigimonConfig {
            enabled: true,
            started_at: Some(crate::models::now()),
            evolved_stage: Some(0),
            ..Default::default()
        };
        store.db.execute(
            "INSERT OR IGNORE INTO kv(key,value) VALUES(?1,?2)",
            [CONFIG_KEY, &serde_json::to_string(&cfg)?],
        )?;
        // Brand-new users start directly with Digimon enabled and do not need the post-update intro popup.
        store.db.execute(
            "INSERT OR IGNORE INTO kv(key,value) VALUES(?1,'1')",
            [INTRO_SEEN_KEY],
        )?;
    }
    Ok(())
}

pub fn intro_seen(store: &Store) -> Result<bool> {
    let raw: Option<String> = store
        .db
        .query_row("SELECT value FROM kv WHERE key=?1", [INTRO_SEEN_KEY], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(raw.as_deref() == Some("1"))
}

fn mark_intro_seen(conn: &Connection) -> Result<()> {
    conn.execute(
        "INSERT INTO kv(key,value) VALUES(?1,'1') ON CONFLICT(key) DO UPDATE SET value='1'",
        [INTRO_SEEN_KEY],
    )?;
    Ok(())
}

/// Disable Digimon mode inside an active SQLite write transaction (e.g. when the user explicitly
/// imports or selects a regular pet from the library), preserving all evolution progress.
pub(crate) fn disable_in_tx(conn: &rusqlite::Connection) -> Result<()> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM kv WHERE key=?1", [CONFIG_KEY], |r| {
            r.get(0)
        })
        .optional()?;
    let Some(text) = raw else {
        return Ok(());
    };
    let Ok(mut cfg) = serde_json::from_str::<DigimonConfig>(&text) else {
        return Ok(());
    };
    if !cfg.enabled {
        return Ok(());
    }
    cfg.enabled = false;
    cfg.dev_evolve_prompt = false;
    conn.execute(
        "INSERT INTO kv(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [CONFIG_KEY, &serde_json::to_string(&cfg)?],
    )?;
    Ok(())
}

pub fn load_config(store: &Store) -> Result<DigimonConfig> {
    let raw: Option<String> = store
        .db
        .query_row("SELECT value FROM kv WHERE key=?1", [CONFIG_KEY], |r| {
            r.get(0)
        })
        .optional()?;
    let mut config = match raw {
        Some(text) => serde_json::from_str::<DigimonConfig>(&text).unwrap_or_default(),
        None => DigimonConfig::default(),
    };
    config.line_id = normalize_line_id(&config.line_id).to_owned();
    if stages_for_line(&config.line_id).is_err() {
        if let Some(previous) = config.active_line_progress() {
            // Keep the disabled line for later. Older single-line saves shared progress.
            let fallback = config
                .other_lines
                .get(DEFAULT_LINE_ID)
                .cloned()
                .unwrap_or(previous);
            config.show_line(DEFAULT_LINE_ID, fallback)?;
        } else {
            config.line_id = DEFAULT_LINE_ID.into();
        }
    }
    if let Some(stage) = config.preview_stage
        && stage > final_stage(&config.line_id)
    {
        config.preview_stage = None;
    }
    if let Some(stage) = config.evolved_stage
        && stage > final_stage(&config.line_id)
    {
        config.evolved_stage = Some(final_stage(&config.line_id));
    }
    Ok(config)
}

fn save_config(conn: &Connection, config: &DigimonConfig) -> Result<()> {
    stages_for_line(&config.line_id)?;
    if let Some(stage) = config.preview_stage {
        ensure!(stage <= final_stage(&config.line_id), "无效的进化阶段索引");
    }
    if let Some(stage) = config.evolved_stage {
        ensure!(stage <= final_stage(&config.line_id), "无效的进化阶段索引");
    }
    conn.execute(
        "INSERT INTO kv(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [CONFIG_KEY, &serde_json::to_string(config)?],
    )?;
    Ok(())
}

/// Choose the starting cutoff timestamp so already-recorded historical events do
/// not immediately inflate evolution progress when Digimon tracking starts.
fn initial_started_at(store: &Store) -> Result<i64> {
    let now = crate::models::now();
    let latest_existing: Option<i64> = store.db.query_row(
        "SELECT MAX(stamp) FROM events WHERE stamp <= ?1",
        [now],
        |r| r.get(0),
    )?;
    Ok(match latest_existing {
        Some(stamp) if stamp >= now => now.saturating_add(1),
        _ => now,
    })
}

fn initialize_progress(store: &Store, config: &mut DigimonConfig) -> Result<bool> {
    if config.enabled && config.started_at.is_none() {
        config.started_at = Some(initial_started_at(store)?);
        config.preview_stage = None;
        config.evolved_stage = Some(0);
        return Ok(true);
    } else if config.enabled && config.evolved_stage.is_none() {
        // Legacy v0.2.24 Digimon users who already accumulated tokens keep their reached stage.
        let tokens = tokens_since(store, config.started_at)?;
        config.evolved_stage = Some(reachable_stage(stages_for_line(&config.line_id)?, tokens));
        return Ok(true);
    }
    if config.enabled && config.training.is_none() && !config.other_lines.is_empty() {
        config.init_training(store)?;
        return Ok(true);
    }
    Ok(false)
}

/// Total consumed tokens recorded since Digimon evolution tracking started
/// (`events.stamp >= started_at`), cached per `(usage revision, started_at)`.
/// Returns 0 before Digimon tracking has started.
pub fn tokens_since(store: &Store, started_at: Option<i64>) -> Result<u64> {
    let Some(since) = started_at else {
        return Ok(0);
    };
    let committed = store.db.transaction_state(None::<&str>)? != rusqlite::TransactionState::Write;
    let rev = crate::runtime::revision(&store.db, "usage")?;
    if committed
        && let Some((cached_rev, cached_since, cached_total)) =
            *store.lifetime_tokens_memory.borrow()
        && cached_rev == rev
        && cached_since == since
    {
        return Ok(cached_total);
    }
    let total: i64 = store.db.query_row(
        "SELECT COALESCE(SUM(\
            COALESCE(json_extract(payload,'$.tokens.input'),0) + \
            COALESCE(json_extract(payload,'$.tokens.output'),0) + \
            COALESCE(json_extract(payload,'$.tokens.cacheRead'),0) + \
            COALESCE(json_extract(payload,'$.tokens.cacheWrite'),0)\
        ),0) FROM events WHERE stamp >= ?1",
        [since],
        |r| r.get(0),
    )?;
    let total = u64::try_from(total.max(0)).unwrap_or(0);
    if committed {
        *store.lifetime_tokens_memory.borrow_mut() = Some((rev, since, total));
    }
    Ok(total)
}

pub fn build_status(config: &DigimonConfig, tokens: u64) -> Result<DigimonStatus> {
    build_status_with_dev(config, tokens, dev_preview_enabled())
}

fn build_status_with_dev(
    config: &DigimonConfig,
    tokens: u64,
    dev_mode: bool,
) -> Result<DigimonStatus> {
    let stages = stages_for_line(&config.line_id)?;
    let max_idx = (stages.len() - 1) as u8;
    let reachable_index = reachable_stage(stages, tokens);
    let evolved_index = config.evolved_stage.unwrap_or(0).min(max_idx);
    let natural_index = evolved_index;
    let preview_stage = config
        .preview_stage
        .filter(|s| (dev_mode || *s <= evolved_index) && usize::from(*s) < stages.len());
    let active_index = preview_stage.unwrap_or(evolved_index);
    let active = &stages[usize::from(active_index)];
    let evolved_current = &stages[usize::from(evolved_index)];
    let next = stages.get(usize::from(evolved_index) + 1);
    let dev_evolve_prompt = dev_mode && config.dev_evolve_prompt;
    let pending_evolutions = reachable_index.saturating_sub(evolved_index);
    let evolve_target = if evolved_index < reachable_index {
        stages.get(usize::from(evolved_index) + 1)
    } else if dev_evolve_prompt {
        stages.get((usize::from(active_index) + 1) % stages.len())
    } else {
        None
    };
    let can_evolve = evolve_target.is_some();
    let (
        current_threshold,
        next_threshold,
        tokens_in_stage,
        tokens_to_next,
        overflow_tokens,
        progress,
        is_max_stage,
    ) = match next {
        Some(next_stage) => {
            let span = next_stage
                .threshold
                .saturating_sub(evolved_current.threshold)
                .max(1);
            let in_stage = tokens.saturating_sub(evolved_current.threshold);
            let remaining = next_stage.threshold.saturating_sub(tokens);
            let overflow = tokens.saturating_sub(next_stage.threshold);
            let ratio = (in_stage as f64 / span as f64).clamp(0.0, 1.0);
            (
                evolved_current.threshold,
                Some(next_stage.threshold),
                in_stage,
                remaining,
                overflow,
                ratio,
                false,
            )
        }
        None => (
            evolved_current.threshold,
            None,
            tokens.saturating_sub(evolved_current.threshold),
            0,
            0,
            1.0,
            true,
        ),
    };
    let (line_name, line_name_en) = line_display(&config.line_id);
    let skills = active.to_skills();
    let summaries = stages
        .iter()
        .map(|s| DigimonStageSummary {
            index: s.index,
            stage_id: s.stage_id.into(),
            name: s.name.into(),
            name_en: s.name_en.into(),
            level: s.level.into(),
            level_en: s.level_en.into(),
            threshold: s.threshold,
            accent_hex: s.accent_hex.into(),
            unlocked: s.index <= evolved_index,
            active: s.index == active_index,
            skills: s.to_skills(),
        })
        .collect();
    Ok(DigimonStatus {
        enabled: config.enabled,
        line_id: config.line_id.clone(),
        training_line_id: config
            .training
            .as_ref()
            .map_or_else(|| config.line_id.clone(), |t| t.line_id.clone()),
        training_tokens: tokens,
        training_can_evolve: evolved_index < reachable_index,
        training_tokens_to_next: next.map(|s| s.threshold.saturating_sub(tokens)),
        line_name: line_name.into(),
        line_name_en: line_name_en.into(),
        available_lines: available_lines(config, dev_mode),
        always_show_progress: config.always_show_progress,
        preview_stage,
        started_at: config.started_at,
        vfx_sprite_path: None,
        dev_mode,
        dev_animations: Vec::new(),
        lifetime_tokens: tokens,
        natural_stage_index: natural_index,
        evolved_stage_index: evolved_index,
        reachable_stage_index: reachable_index,
        active_stage_index: active_index,
        can_evolve,
        pending_evolutions,
        overflow_tokens,
        dev_evolve_prompt,
        evolve_target_stage_index: evolve_target.map(|s| s.index),
        evolve_target_stage_id: evolve_target.map(|s| s.stage_id.into()),
        evolve_target_stage_name: evolve_target.map(|s| s.name.into()),
        evolve_target_stage_name_en: evolve_target.map(|s| s.name_en.into()),
        evolve_target_stage_level: evolve_target.map(|s| s.level.into()),
        evolve_target_stage_level_en: evolve_target.map(|s| s.level_en.into()),
        stage_id: active.stage_id.into(),
        stage_name: active.name.into(),
        stage_name_en: active.name_en.into(),
        stage_level: active.level.into(),
        stage_level_en: active.level_en.into(),
        accent_hex: active.accent_hex.into(),
        current_threshold,
        next_threshold,
        next_stage_name: next.map(|s| s.name.into()),
        next_stage_name_en: next.map(|s| s.name_en.into()),
        next_stage_level: next.map(|s| s.level.into()),
        next_stage_level_en: next.map(|s| s.level_en.into()),
        tokens_in_stage,
        tokens_to_next,
        progress,
        is_max_stage,
        skills,
        stages: summaries,
    })
}

fn build_dev_animations(
    status: &DigimonStatus,
    pet: Option<&ImportedPet>,
) -> Vec<crate::pets::PetState> {
    let make_slot = |behavior: &str,
                     label: &str,
                     row: u8,
                     default_frames: u8,
                     skill_name: Option<String>,
                     vfx: Option<DigimonVfxSpec>| {
        let row_idx = usize::from(row);
        let frames = pet
            .and_then(|p| p.row_frames.get(row_idx).copied())
            .filter(|&n| n > 0)
            .unwrap_or(default_frames);
        let frame_durations_ms = pet
            .and_then(|p| p.row_durations_ms.get(row_idx))
            .filter(|d| d.len() == usize::from(frames) && d.iter().all(|&ms| ms > 0))
            .cloned()
            .unwrap_or_else(|| {
                let base = crate::contracts::PET_FRAME_DURATIONS
                    .get(row_idx)
                    .copied()
                    .unwrap_or(&[]);
                if base.len() == usize::from(frames) {
                    base.to_vec()
                } else {
                    vec![100; usize::from(frames)]
                }
            });
        let columns = pet
            .map(|p| p.columns)
            .filter(|&c| c > 0 && c != 8)
            .and_then(|c| u8::try_from(c).ok());
        crate::pets::PetState {
            behavior: behavior.into(),
            label: label.into(),
            row,
            frames,
            frame_ms: 100,
            frame_durations_ms,
            key: format!("dev:{}:{}:{row}", status.line_id, status.stage_id),
            active_count: 1,
            phase_counts: std::collections::BTreeMap::new(),
            columns,
            alt_row: None,
            alt_frames: None,
            alt_frame_durations_ms: Vec::new(),
            extra_rows: Vec::new(),
            skill_name,
            vfx,
            alt_vfx: None,
        }
    };

    let (work_vfx, alt_vfx) = vfx_for_phase(status, Some(Phase::Working));
    let (tool_vfx, _) = vfx_for_phase(status, Some(Phase::Tool));
    let work_skills = working_skill_list(&status.skills);
    let mut list = Vec::with_capacity(7 + work_skills.len());
    list.push(make_slot(
        "running",
        &status.skills.working,
        1,
        8,
        Some(status.skills.working.clone()),
        work_vfx,
    ));
    for (extra_idx, skill) in work_skills.iter().skip(1).enumerate() {
        if let Some(row) = working_extra_row_index(extra_idx) {
            list.push(make_slot(
                "running",
                skill,
                row,
                8,
                Some(skill.clone()),
                if extra_idx == 0 {
                    alt_vfx.clone()
                } else {
                    None
                },
            ));
        }
    }
    list.push(make_slot(
        "working",
        &status.skills.tool,
        7,
        6,
        Some(status.skills.tool.clone()),
        tool_vfx,
    ));
    list.push(make_slot("thinking", "思考中", 8, 6, None, None));
    list.push(make_slot("attention", "等待输入", 3, 4, None, None));
    list.push(make_slot("success", "已完成", 4, 5, None, None));
    list.push(make_slot("blocked", "执行失败", 5, 8, None, None));
    list.push(make_slot("unknown", "状态待确认", 6, 6, None, None));
    list.push(make_slot("idle", "空闲", 0, 6, None, None));
    if let Some(drag) = pet.and_then(|p| p.drag_animation.as_ref()) {
        list.push(drag.clone());
    }
    if let Some(drag) = pet.and_then(|p| p.alternate_drag_animation.as_ref()) {
        list.push(drag.clone());
    }
    list
}

fn status_with_dev(store: &Store, dev_mode: bool) -> Result<DigimonStatus> {
    let mut config = load_config(store)?;
    if config.enabled
        && (config.started_at.is_none()
            || config.evolved_stage.is_none()
            || (config.training.is_none() && !config.other_lines.is_empty()))
    {
        if store.db.is_autocommit() {
            let tx = store.write_transaction()?;
            config = load_config(store)?;
            if initialize_progress(store, &mut config)? {
                save_config(&tx, &config)?;
            }
            tx.commit()?;
        } else {
            initialize_progress(store, &mut config)?;
        }
    }
    let tokens = config.displayed_tokens(store)?;
    status_with_assets(store, &config, tokens, dev_mode)
}

fn status_with_assets(
    store: &Store,
    config: &DigimonConfig,
    tokens: u64,
    dev_mode: bool,
) -> Result<DigimonStatus> {
    let mut st = build_status_with_dev(config, tokens, dev_mode)?;
    if let Some(training) = &config.training
        && training.line_id != config.line_id
        && let Some(progress) = config.other_lines.get(&training.line_id)
    {
        st.training_tokens = training.total(store)?;
        st.training_tokens_to_next = stages_for_line(&training.line_id)?
            .get(usize::from(progress.evolved_stage) + 1)
            .map(|s| s.threshold.saturating_sub(st.training_tokens));
        st.training_can_evolve =
            reachable_stage(stages_for_line(&training.line_id)?, st.training_tokens)
                > progress.evolved_stage;
    }
    if st.enabled {
        if st.line_id == DEFAULT_LINE_ID
            && let Ok(Some((vfx_path, _))) = ensure_vfx_asset(store, &st.line_id)
        {
            st.vfx_sprite_path = Some(vfx_path);
        }
        if dev_mode {
            let pet = ensure_stage_pet(store, &st.line_id, st.active_stage_index)
                .ok()
                .map(|(p, _)| p);
            st.dev_animations = build_dev_animations(&st, pet.as_ref());
        }
    }
    Ok(st)
}

pub fn status(store: &Store) -> Result<DigimonStatus> {
    status_with_dev(store, dev_preview_enabled())
}

fn read_stage_from_archive(line_id: &str, stage: &StageSpec) -> Result<(StageManifest, Vec<u8>)> {
    let bytes = archive_for_line(line_id)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).context("无法读取数码兽素材包")?;
    let manifest_name = format!("{}/stage.json", stage.dir);
    let mut manifest_bytes = Vec::new();
    zip.by_name(&manifest_name)
        .with_context(|| format!("数码兽素材包缺少 {manifest_name}"))?
        .read_to_end(&mut manifest_bytes)?;
    let manifest: StageManifest =
        serde_json::from_slice(&manifest_bytes).context("数码兽阶段配置无效")?;
    ensure!(
        manifest.columns >= 1 && manifest.columns <= 16 && manifest.rows >= 9,
        "数码兽图集行列配置无效"
    );
    ensure!(
        manifest.cell_width > 0 && manifest.cell_height > 0,
        "数码兽图集单格尺寸无效"
    );
    let sheet_name = ["spritesheet.webp", "spritesheet.png"]
        .into_iter()
        .map(|f| format!("{}/{f}", stage.dir))
        .find(|name| zip.by_name(name).is_ok())
        .context("数码兽素材包缺少图集文件")?;
    let mut sheet_bytes = Vec::new();
    zip.by_name(&sheet_name)?.read_to_end(&mut sheet_bytes)?;
    Ok((manifest, sheet_bytes))
}

fn decode_grid_to_rgba_png(
    expected_width: u32,
    expected_height: u32,
    raw: &[u8],
) -> Result<Vec<u8>> {
    let format = image::guess_format(raw).context("数码兽图集不是有效图片")?;
    ensure!(
        matches!(format, ImageFormat::Png | ImageFormat::WebP),
        "数码兽图集仅支持 PNG / WebP"
    );
    let (width, height) = ImageReader::with_format(Cursor::new(raw), format).into_dimensions()?;
    ensure!(
        width == expected_width && height == expected_height,
        "数码兽图集尺寸与配置不匹配"
    );
    let rgba = ImageReader::with_format(Cursor::new(raw), format)
        .decode()
        .context("数码兽图集解码失败")?
        .to_rgba8();
    let mut png = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new_with_quality(
        &mut png,
        image::codecs::png::CompressionType::Fast,
        image::codecs::png::FilterType::Sub,
    );
    image::ImageEncoder::write_image(
        encoder,
        rgba.as_raw(),
        rgba.width(),
        rgba.height(),
        image::ExtendedColorType::Rgba8,
    )?;
    Ok(png)
}

fn decode_to_rgba_png(manifest: &StageManifest, raw: &[u8]) -> Result<Vec<u8>> {
    decode_grid_to_rgba_png(
        manifest.cell_width * manifest.columns,
        manifest.cell_height * manifest.rows,
        raw,
    )
}

fn read_vfx_from_archive(line_id: &str) -> Result<Option<(VfxManifest, Vec<u8>)>> {
    let bytes = archive_for_line(line_id)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).context("无法读取数码兽素材包")?;
    let mut manifest_bytes = Vec::new();
    match zip.by_name("vfx/vfx.json") {
        Ok(mut entry) => {
            entry.read_to_end(&mut manifest_bytes)?;
        }
        Err(_) => return Ok(None),
    }
    let manifest: VfxManifest =
        serde_json::from_slice(&manifest_bytes).context("数码兽阶段配置无效")?;
    ensure!(
        manifest.columns >= 1 && manifest.columns <= 8 && manifest.rows >= 1 && manifest.rows <= 8,
        "数码兽图集行列配置无效"
    );
    ensure!(
        manifest.cell_width > 0 && manifest.cell_height > 0,
        "数码兽图集单格尺寸无效"
    );
    let Some(sheet_name) = ["vfx/spritesheet.webp", "vfx/spritesheet.png"]
        .into_iter()
        .find(|name| zip.by_name(name).is_ok())
    else {
        return Ok(None);
    };
    let mut sheet_bytes = Vec::new();
    zip.by_name(sheet_name)?.read_to_end(&mut sheet_bytes)?;
    Ok(Some((manifest, sheet_bytes)))
}

/// Extract & cache the bundled 4x4 cel-shaded VFX spritesheet as RGBA PNG for native & Web overlays.
pub fn ensure_vfx_asset(store: &Store, line_id: &str) -> Result<Option<(String, Option<Vec<u8>>)>> {
    let Some((manifest, raw)) = read_vfx_from_archive(line_id)? else {
        return Ok(None);
    };
    let raw_hash = format!("{:x}", Sha256::digest(&raw));
    let cache_dir = store
        .root
        .join("pets")
        .join("digimon")
        .join(line_id)
        .join(format!("vfx-{}", &raw_hash[..16]));
    let sprite_path = cache_dir.join("spritesheet.png");
    let meta_path = cache_dir.join("vfx.json");
    if sprite_path.is_file() && meta_path.is_file() {
        return Ok(Some((sprite_path.to_string_lossy().into_owned(), None)));
    }
    let png = decode_grid_to_rgba_png(
        manifest.cell_width * manifest.columns,
        manifest.cell_height * manifest.rows,
        &raw,
    )?;
    let parent = cache_dir.parent().context("数码兽缓存路径无效")?;
    fs::create_dir_all(parent)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let staging = parent.join(format!(".digimon-vfx-{stamp}"));
    fs::create_dir_all(&staging)?;
    let result = (|| -> Result<()> {
        let mut f = fs::File::create(staging.join("spritesheet.png"))?;
        f.write_all(&png)?;
        f.sync_all()?;
        drop(f);
        let mut mf = fs::File::create(staging.join("vfx.json"))?;
        mf.write_all(&serde_json::to_vec(&manifest)?)?;
        mf.sync_all()?;
        drop(mf);
        if cache_dir.exists() {
            let _ = fs::remove_dir_all(&cache_dir);
        }
        match fs::rename(&staging, &cache_dir) {
            Ok(()) => Ok(()),
            Err(_) if sprite_path.is_file() && meta_path.is_file() => {
                let _ = fs::remove_dir_all(&staging);
                Ok(())
            }
            Err(err) => Err(err.into()),
        }
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result?;
    Ok(Some((
        sprite_path.to_string_lossy().into_owned(),
        Some(png),
    )))
}

/// Extract & cache the stage's RGBA PNG on disk so native & Web renderers load it cleanly.
pub fn ensure_stage_pet(
    store: &Store,
    line_id: &str,
    stage_index: u8,
) -> Result<(ImportedPet, Option<Vec<u8>>)> {
    let stages = stages_for_line(line_id)?;
    let stage = stages
        .get(usize::from(stage_index))
        .context("无效的数码兽进化阶段")?;
    let (manifest, raw) = read_stage_from_archive(line_id, stage)?;
    let raw_hash = format!("{:x}", Sha256::digest(&raw));
    let manifest_hash = crate::models::hash(&serde_json::to_string(&manifest)?);
    let cache_dir = store
        .root
        .join("pets")
        .join("digimon")
        .join(line_id)
        .join(format!("{}-{}", stage.stage_id, &raw_hash[..16]));
    let sprite_path = cache_dir.join("spritesheet.png");
    let meta_path = cache_dir.join("metadata.json");
    let expected_content = crate::models::hash(
        &json!([
            "digimon-v1",
            line_id,
            stage.stage_id,
            raw_hash,
            manifest_hash
        ])
        .to_string(),
    );

    if sprite_path.is_file()
        && meta_path.is_file()
        && let Ok(meta_bytes) = fs::read(&meta_path)
        && let Ok(cached) = serde_json::from_slice::<ImportedPet>(&meta_bytes)
        && cached.content_hash == expected_content
        && Path::new(&cached.sprite_path) == sprite_path
    {
        return Ok((cached, None));
    }

    let png = decode_to_rgba_png(&manifest, &raw)?;
    let sprite_hash = format!("{:x}", Sha256::digest(&png));
    let parent = cache_dir.parent().context("数码兽缓存路径无效")?;
    fs::create_dir_all(parent)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let staging = parent.join(format!(".digimon-{}-{stamp}", stage.stage_id));
    fs::create_dir_all(&staging)?;
    let pet = ImportedPet {
        library_id: format!("digimon:{line_id}:{}", stage.stage_id),
        imported_at: String::new(),
        id: format!("digimon-{line_id}-{}", stage.stage_id),
        display_name: format!("{} · {}", stage.name, stage.level),
        description: format!(
            "数码兽桌宠（{}）：进行中 {} · 执行工具 {}",
            stage.name_en,
            stage.working_skills_zh().join(" / "),
            stage.tool
        ),
        content_hash: expected_content,
        sprite_hash,
        sprite_path: sprite_path.to_string_lossy().into_owned(),
        sprite_version_number: 1,
        columns: manifest.columns,
        rows: manifest.rows,
        cell_width: manifest.cell_width,
        cell_height: manifest.cell_height,
        anchor_width: manifest.anchor_width,
        anchor_height: manifest.anchor_height,
        anchor_x: manifest.anchor_x,
        anchor_y: manifest.anchor_y,
        drag_animation: manifest.drag_animation(),
        alternate_drag_animation: manifest.alternate_drag_animation(),
        work_entry_animation: manifest.work_transition(true),
        work_exit_animation: manifest.work_transition(false),
        row_frames: manifest.row_frames,
        row_durations_ms: manifest.row_durations_ms,
        source: Some("Aieyes Digimon".into()),
        creator: Some("Aieyes".into()),
        recovered: false,
    };
    let result = (|| -> Result<()> {
        let mut f = fs::File::create(staging.join("spritesheet.png"))?;
        f.write_all(&png)?;
        f.sync_all()?;
        drop(f);
        let mut mf = fs::File::create(staging.join("metadata.json"))?;
        mf.write_all(&serde_json::to_vec(&pet)?)?;
        mf.sync_all()?;
        drop(mf);
        if cache_dir.exists() {
            let _ = fs::remove_dir_all(&cache_dir);
        }
        match fs::rename(&staging, &cache_dir) {
            Ok(()) => Ok(()),
            Err(_) if sprite_path.is_file() && meta_path.is_file() => {
                let _ = fs::remove_dir_all(&staging);
                Ok(())
            }
            Err(err) => Err(err.into()),
        }
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result?;
    Ok((pet, Some(png)))
}

pub fn active_pet(store: &Store) -> Result<Option<(ImportedPet, DigimonStatus)>> {
    let st = status(store)?;
    if !st.enabled {
        return Ok(None);
    }
    let (pet, _) = ensure_stage_pet(store, &st.line_id, st.active_stage_index)?;
    Ok(Some((pet, st)))
}

pub fn current_selection(store: &Store, include_image: bool) -> Result<Option<Value>> {
    let st = status(store)?;
    if !st.enabled {
        return Ok(None);
    }
    let (pet, fresh_png) = ensure_stage_pet(store, &st.line_id, st.active_stage_index)?;
    let mut result = json!({
        "pet": pet,
        "error": null,
        "digimon": st,
    });
    if include_image {
        let png = match fresh_png {
            Some(bytes) => bytes,
            None => fs::read(&pet.sprite_path).context("数码兽缓存读取失败")?,
        };
        result["imageDataUrl"] = json!(format!("data:image/png;base64,{}", STANDARD.encode(png)));
        if let Some(vfx_path) = st.vfx_sprite_path.as_deref()
            && let Ok(vfx_png) = fs::read(vfx_path)
        {
            result["vfxImageDataUrl"] = json!(format!(
                "data:image/png;base64,{}",
                STANDARD.encode(vfx_png)
            ));
        }
    }
    Ok(Some(result))
}

pub fn stage_asset(store: &Store, line_id: Option<&str>, stage_id: &str) -> Result<Value> {
    let line = normalize_line_id(line_id.unwrap_or(DEFAULT_LINE_ID));
    let stages = stages_for_line(line)?;
    let stage = stages
        .iter()
        .find(|s| s.stage_id == stage_id)
        .context("找不到对应的数码兽进化阶段")?;
    let (pet, fresh_png) = ensure_stage_pet(store, line, stage.index)?;
    let png = match fresh_png {
        Some(bytes) => bytes,
        None => fs::read(&pet.sprite_path).context("数码兽缓存读取失败")?,
    };
    Ok(json!({
        "pet": pet,
        "imageDataUrl": format!("data:image/png;base64,{}", STANDARD.encode(png)),
        "error": null
    }))
}

pub fn configure(store: &Store, params: &Value) -> Result<Value> {
    configure_with_dev(store, params, dev_preview_enabled())
}

fn configure_with_dev(store: &Store, params: &Value, dev_mode: bool) -> Result<Value> {
    let tx = store.write_transaction()?;
    let mut config = load_config(store)?;
    if let Some(enabled) = params.get("enabled").and_then(Value::as_bool) {
        config.enabled = enabled;
        if !enabled {
            config.dev_evolve_prompt = false;
        }
    }
    initialize_progress(store, &mut config)?;
    let start_line = params.get("startLineId").and_then(Value::as_str);
    let show_line = params.get("lineId").and_then(Value::as_str);
    ensure!(
        start_line.is_none() || show_line.is_none(),
        "每次只能选择一条数码兽进化线"
    );
    let training_line = params.get("trainingLineId").and_then(Value::as_str);
    ensure!(
        start_line.is_none() || training_line.is_none(),
        "每次只能选择一条数码兽进化线"
    );
    if let Some(line_id) = start_line.or(training_line) {
        ensure!(config.enabled, "请先启用数码兽桌宠");
        let normalized = normalize_line_id(line_id);
        stages_for_line(normalized)?;
        let state = config.line_state(normalized, dev_mode);
        if state == DigimonLineState::Available {
            config.train(store, normalized)?;
            config.other_lines.insert(
                normalized.into(),
                DigimonLineProgress {
                    started_at: initial_started_at(store)?,
                    evolved_stage: 0,
                    preview_stage: None,
                },
            );
        } else {
            ensure!(
                start_line.is_none() && state == DigimonLineState::InProgress,
                "进化到究极体后才能开启下一条进化线"
            );
            config.train(store, normalized)?;
        }
    }
    let show_line = start_line.or(show_line);
    if let Some(line_id) = show_line {
        let normalized = normalize_line_id(line_id);
        stages_for_line(normalized)?;
        if normalized != config.line_id {
            let progress = config
                .other_lines
                .get(normalized)
                .cloned()
                .context("这条数码兽进化线尚未开启")?;
            config.show_line(normalized, progress)?;
        }
    }
    if let Some(always) = params.get("alwaysShowProgress").and_then(Value::as_bool) {
        config.always_show_progress = always;
    }
    if let Some(prompt) = params.get("devEvolvePrompt").and_then(Value::as_bool) {
        if prompt {
            ensure!(dev_mode, "仅开发版支持模拟可进化提示");
        }
        config.dev_evolve_prompt = dev_mode && prompt;
    }
    if let Some(preview) = params.get("previewStage") {
        if preview.is_null() {
            config.preview_stage = None;
        } else if let Some(idx) = preview.as_u64() {
            let idx = u8::try_from(idx).context("无效的进化阶段索引")?;
            ensure!(idx <= final_stage(&config.line_id), "无效的进化阶段索引");
            let max_unlocked = config.evolved_stage.unwrap_or(0);
            if !dev_mode {
                ensure!(idx <= max_unlocked, "该进化阶段尚未解锁");
            }
            config.preview_stage = if idx == max_unlocked { None } else { Some(idx) };
        } else {
            bail!("previewStage 必须是阶段编号或 null");
        }
    }
    if params.get("introSeen").and_then(Value::as_bool) == Some(true) || config.enabled {
        mark_intro_seen(&tx)?;
    }
    save_config(&tx, &config)?;
    tx.commit()?;
    let tokens = config.displayed_tokens(store)?;
    let st = status_with_assets(store, &config, tokens, dev_mode)?;
    let selection = if st.enabled {
        let (pet, _) = ensure_stage_pet(store, &st.line_id, st.active_stage_index)?;
        json!({
            "pet": pet,
            "error": null,
            "digimon": st,
        })
    } else {
        crate::pet_import::current(store, false)?
    };
    Ok(json!({
        "digimon": st,
        "selection": selection,
    }))
}

pub fn evolve(store: &Store, params: &Value) -> Result<Value> {
    evolve_with_dev(store, params, dev_preview_enabled())
}

fn evolve_with_dev(store: &Store, params: &Value, dev_mode: bool) -> Result<Value> {
    let tx = store.write_transaction()?;
    let mut config = load_config(store)?;
    ensure!(config.enabled, "请先启用数码兽桌宠");
    initialize_progress(store, &mut config)?;
    let tokens = config.displayed_tokens(store)?;
    let stages = stages_for_line(&config.line_id)?;
    let max_idx = (stages.len() - 1) as u8;
    let reachable = reachable_stage(stages, tokens);
    let evolved = config.evolved_stage.unwrap_or(0).min(max_idx);
    let active_before = config
        .preview_stage
        .filter(|s| (dev_mode || *s <= evolved) && usize::from(*s) < stages.len())
        .unwrap_or(evolved);
    let dev_simulate = params
        .get("devSimulate")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if dev_simulate {
        ensure!(dev_mode, "仅开发版支持调试进化");
    }

    let (from_stage, to_stage, simulated) = if !dev_simulate && evolved < reachable {
        let next = (evolved + 1).min(reachable);
        config.evolved_stage = Some(next);
        config.preview_stage = None;
        config.dev_evolve_prompt = false;
        (active_before, next, false)
    } else if dev_mode && (dev_simulate || config.dev_evolve_prompt) {
        let next = ((usize::from(active_before) + 1) % stages.len()) as u8;
        config.preview_stage = if next == evolved { None } else { Some(next) };
        config.dev_evolve_prompt = false;
        (active_before, next, true)
    } else {
        bail!("当前尚未达到进化所需 Token");
    };

    save_config(&tx, &config)?;
    tx.commit()?;
    let (from_pet, _) = ensure_stage_pet(store, &config.line_id, from_stage)?;
    let (to_pet, _) = ensure_stage_pet(store, &config.line_id, to_stage)?;
    let st = status_with_assets(store, &config, tokens, dev_mode)?;
    Ok(json!({
        "digimon": st,
        "selection": {
            "pet": to_pet,
            "error": null,
            "digimon": st,
        },
        "evolvedFromStageIndex": from_stage,
        "evolvedToStageIndex": to_stage,
        "fromPet": from_pet,
        "toPet": to_pet,
        "simulated": simulated,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ParseState, Settings, Source};
    use crate::usage;

    #[test]
    fn evolution_curve_scales_from_easy_to_hard_up_to_4_5b() {
        assert_eq!(stage_index_for_tokens(0), 0);
        assert_eq!(stage_index_for_tokens(89_999_999), 0);
        assert_eq!(stage_index_for_tokens(90_000_000), 1);
        assert_eq!(stage_index_for_tokens(299_999_999), 1);
        assert_eq!(stage_index_for_tokens(300_000_000), 2);
        assert_eq!(stage_index_for_tokens(749_999_999), 2);
        assert_eq!(stage_index_for_tokens(750_000_000), 3);
        assert_eq!(stage_index_for_tokens(1_649_999_999), 3);
        assert_eq!(stage_index_for_tokens(1_650_000_000), 4);
        assert_eq!(stage_index_for_tokens(2_999_999_999), 4);
        assert_eq!(stage_index_for_tokens(3_000_000_000), 5);
        assert_eq!(stage_index_for_tokens(4_499_999_999), 5);
        assert_eq!(stage_index_for_tokens(4_500_000_000), 6);
        assert_eq!(stage_index_for_tokens(7_500_000_000), 6);

        // Strictly increasing deltas between consecutive stages (easy -> hard).
        let deltas: Vec<u64> = AGUMON_STAGES
            .windows(2)
            .map(|pair| pair[1].threshold - pair[0].threshold)
            .collect();
        assert_eq!(
            deltas,
            vec![
                90_000_000,
                210_000_000,
                450_000_000,
                900_000_000,
                1_350_000_000,
                1_500_000_000
            ]
        );
        assert!(deltas.windows(2).all(|w| w[1] > w[0]));

        let cfg_greymon = DigimonConfig {
            enabled: true,
            evolved_stage: Some(3),
            ..Default::default()
        };
        let mid_greymon = build_status(&cfg_greymon, 1_200_000_000).unwrap();
        assert_eq!(mid_greymon.stage_id, "greymon");
        assert!((mid_greymon.progress - 0.5).abs() < 1e-6);
        assert_eq!(mid_greymon.next_stage_name.as_deref(), Some("机械暴龙兽"));
        assert_eq!(mid_greymon.tokens_to_next, 450_000_000);
        assert!(!mid_greymon.can_evolve);

        let cfg_mega = DigimonConfig {
            enabled: true,
            evolved_stage: Some(5),
            ..Default::default()
        };
        let mid_mega = build_status(&cfg_mega, 3_750_000_000).unwrap();
        assert_eq!(mid_mega.stage_id, "wargreymon");
        assert!(!mid_mega.is_max_stage);
        assert!((mid_mega.progress - 0.5).abs() < 1e-6);
        assert_eq!(mid_mega.next_threshold, Some(4_500_000_000));
        assert_eq!(mid_mega.next_stage_name.as_deref(), Some("战斗暴龙兽X"));
        assert!(!mid_mega.can_evolve);

        let ready_mega_x = build_status(&cfg_mega, 4_500_000_000).unwrap();
        assert!(ready_mega_x.can_evolve);
        assert_eq!(ready_mega_x.evolve_target_stage_index, Some(6));
        assert_eq!(
            ready_mega_x.evolve_target_stage_id.as_deref(),
            Some("wargreymon-x")
        );

        let cfg_mega_x = DigimonConfig {
            enabled: true,
            evolved_stage: Some(6),
            ..Default::default()
        };
        let mega_x = build_status(&cfg_mega_x, 5_550_000_000).unwrap();
        assert_eq!(mega_x.stage_id, "wargreymon-x");
        assert!(mega_x.is_max_stage);
        assert_eq!(mega_x.progress, 1.0);
        assert!(mega_x.next_threshold.is_none());
        assert!(!mega_x.can_evolve);
    }

    #[test]
    fn alternate_drag_uses_its_own_timing_and_rejects_invalid_rows() {
        let mut manifest: StageManifest = serde_json::from_value(json!({
            "stageId":"fixture","columns":2,"rows":2,"cellWidth":16,"cellHeight":16,
            "rowFrames":[2,1],"rowDurationsMs":[[150,200],[300]],"dragRow":0,"alternateDragRow":1
        }))
        .unwrap();
        let primary = manifest.drag_animation().unwrap();
        let alt = manifest.alternate_drag_animation().unwrap();
        assert_ne!(primary.key, alt.key);
        assert_eq!(alt.frame_durations_ms, [300]);
        assert_eq!(crate::pets::frame(&alt, 400, false), 2);
        for row in [0, 2] {
            manifest.alternate_drag_row = Some(row);
            assert!(manifest.alternate_drag_animation().is_none());
        }
        manifest.alternate_drag_row = Some(1);
        manifest.row_durations_ms[1] = vec![0];
        assert!(manifest.alternate_drag_animation().is_none());
    }

    #[test]
    fn alternate_lines_use_the_same_milestones_and_have_all_working_frames() {
        for (line_id, stages) in [("tailmon", TAILMON_STAGES), ("gabumon", GABUMON_STAGES)] {
            for (stage, agumon) in stages.iter().zip(AGUMON_STAGES) {
                assert_eq!(stage.threshold, agumon.threshold);
                let (manifest, image) = read_stage_from_archive(line_id, stage).unwrap();
                assert_eq!(manifest.stage_id, stage.stage_id);
                {
                    let idle = &manifest.row_durations_ms[0];
                    if stage.stage_id == "angewomon" {
                        assert_eq!(idle, &[1000]);
                    } else {
                        assert!(idle[0] >= 3000);
                        assert_eq!(idle[1], 110);
                    }
                    assert_eq!(usize::from(manifest.row_frames[0]), idle.len());
                    let drag = manifest.drag_animation().unwrap();
                    let alternate = manifest.alternate_drag_animation().unwrap();
                    assert_eq!(alternate.row, drag.row + 1);
                    assert_eq!(manifest.rows, u32::from(alternate.row) + 3);
                    assert_eq!(
                        manifest.work_transition(true).unwrap().row,
                        alternate.row + 1
                    );
                    assert_eq!(
                        manifest.work_transition(false).unwrap().row,
                        alternate.row + 2
                    );
                    assert_eq!((drag.frames, alternate.frames), (4, 4));
                }
                let durations = &manifest.row_durations_ms;
                let frames = &manifest.row_frames;
                assert!(
                    frames[1]
                        >= if matches!(stage.stage_id, "nyaromon" | "yukimibotamon") {
                            3
                        } else {
                            4
                        }
                );
                assert_eq!(frames[1] as usize, durations[1].len());
                for (extra, _) in stage.working_extras.iter().enumerate() {
                    let row = usize::from(working_extra_row_index(extra).unwrap());
                    assert!(
                        frames[row]
                            >= if matches!(
                                stage.stage_id,
                                "nyaromon" | "yukimibotamon" | "angewomon"
                            ) {
                                3
                            } else {
                                4
                            }
                    );
                    assert_eq!(frames[row] as usize, durations[row].len());
                }
                let size = image::ImageReader::with_format(Cursor::new(image), ImageFormat::WebP)
                    .into_dimensions()
                    .unwrap();
                assert_eq!(size, (manifest.columns * 528, manifest.rows * 256));
            }
        }
    }

    #[test]
    fn omegamon_bundles_complete_animation_rows_for_each_form() {
        for stage in OMEGAMON_STAGES {
            let (manifest, image) = read_stage_from_archive("omegamon", stage).unwrap();
            assert_eq!(manifest.stage_id, stage.stage_id);
            assert_eq!((manifest.columns, manifest.rows), (8, 15));
            let idle = &manifest.row_durations_ms[0];
            assert_eq!(idle[4], 110);
            assert!((3500..=4130).contains(&(idle.iter().sum::<u64>() - idle[4])));
            for row in [0, 1, 2, 7, 9, 10] {
                assert_eq!(manifest.row_frames[row], 8);
                assert_eq!(manifest.row_durations_ms[row].len(), 8);
            }
            assert_eq!(stage.working_extras.len(), 3);
            assert!(
                stage
                    .working_extras
                    .iter()
                    .all(|(label, _)| *label != stage.tool)
            );
            for row in [11, 12] {
                assert_eq!(manifest.row_frames[row], 4);
                assert_eq!(manifest.row_durations_ms[row].iter().sum::<u64>(), 1020);
            }
            assert_eq!(manifest.drag_animation().unwrap().row, 11);
            assert_eq!(manifest.alternate_drag_animation().unwrap().row, 12);
            assert_eq!(manifest.work_transition(true).unwrap().row, 13);
            assert_eq!(manifest.work_transition(false).unwrap().row, 14);
            let dimensions = image::ImageReader::with_format(Cursor::new(image), ImageFormat::WebP)
                .into_dimensions()
                .unwrap();
            assert_eq!(dimensions, (8 * 528, 15 * 256));
        }
    }

    #[test]
    fn line_summaries_ignore_preview_and_unconfirmed_tokens() {
        let config = DigimonConfig {
            enabled: true,
            started_at: Some(1),
            evolved_stage: Some(4),
            preview_stage: Some(6),
            ..Default::default()
        };
        let status = build_status_with_dev(&config, 5_000_000_000, true).unwrap();
        assert_eq!(status.active_stage_index, 6);
        assert_eq!(status.reachable_stage_index, 6);
        let line = &status.available_lines[0];
        assert_eq!(line.evolved_stage, Some(4));
        assert!(!line.reached_mega);
        assert_eq!(
            config.line_state("gabumon", false),
            DigimonLineState::Locked
        );
    }

    #[test]
    fn regular_lines_reach_mega_before_x() {
        for id in ["agumon", "gabumon", "tailmon"] {
            let config = DigimonConfig {
                line_id: id.into(),
                started_at: Some(1),
                evolved_stage: Some(5),
                preview_stage: Some(0),
                ..Default::default()
            };
            let line = available_lines(&config, false)
                .into_iter()
                .find(|line| line.id == id)
                .unwrap();
            assert_eq!(line.state, DigimonLineState::InProgress);
            let wire = json!(line);
            assert_eq!(wire["megaStage"], 5);
            assert_eq!(wire["evolvedStage"], 5);
            assert_eq!(wire["reachedMega"], true);
        }
    }

    #[test]
    fn both_confirmed_megas_unlock_fusion_and_the_next_regular_line() {
        use DigimonLineState::{Available, InProgress, Locked};
        let mut config = DigimonConfig {
            started_at: Some(1),
            evolved_stage: Some(5),
            ..Default::default()
        };
        let progress = |stage| DigimonLineProgress {
            started_at: 1,
            evolved_stage: stage,
            preview_stage: None,
        };
        let mut gabumon = progress(4);
        gabumon.preview_stage = Some(6);
        config.other_lines.insert("gabumon".into(), gabumon);
        let lines = available_lines(&config, false);
        assert!(!lines[2].reached_mega);
        assert_eq!(lines[1].state, Locked);
        assert_eq!(lines[3].state, Locked);

        config.other_lines.insert("gabumon".into(), progress(5));
        let lines = available_lines(&config, false);
        assert_eq!(lines[1].state, Available);
        assert_eq!(lines[3].state, Available);
        assert_eq!(lines[3].mega_stage, 0);
        assert_eq!(lines[3].evolved_stage, None);
        assert!(!lines[3].reached_mega);

        config.show_line("omegamon", progress(0)).unwrap();
        let lines = available_lines(&config, false);
        assert_eq!(lines[3].state, InProgress);
        assert_eq!(lines[3].evolved_stage, Some(0));
        assert!(lines[3].reached_mega);
        assert_eq!(lines[1].state, Available);
    }

    #[test]
    fn omegamon_requires_both_confirmed_megas_and_trains_separately() {
        use DigimonLineState::{Available, Completed, Locked};
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let since = crate::models::now() - 900;
        let mut config = DigimonConfig {
            enabled: true,
            started_at: Some(since),
            evolved_stage: Some(5),
            ..Default::default()
        };
        let progress = |stage| DigimonLineProgress {
            started_at: since,
            evolved_stage: stage,
            preview_stage: Some(6),
        };
        let configure = |params| configure_with_dev(&store, &params, false);
        assert_eq!(config.line_state("omegamon", false), Locked);
        config.other_lines.insert("gabumon".into(), progress(4));
        save_config(&store.db, &config).unwrap();
        assert!(configure(json!({"trainingLineId":"omegamon"})).is_err());
        assert!(configure(json!({"startLineId":"omegamon"})).is_err());
        config.other_lines.insert("gabumon".into(), progress(5));
        config.evolved_stage = Some(4);
        assert_eq!(config.line_state("omegamon", false), Locked);
        config.evolved_stage = Some(5);
        assert_eq!(config.line_state("omegamon", false), Available);
        config.show_line("tailmon", progress(1)).unwrap();
        assert_eq!(config.line_state("omegamon", false), Available);
        save_config(&store.db, &config).unwrap();
        let usage = |id: &str, input: u64| {
            let event = usage::parse(
                &Source {
                    id: "src".into(),
                    provider: "custom".into(),
                    account_id: "acct".into(),
                    ..Default::default()
                },
                &mut ParseState::default(),
                &json!({"id": id, "sessionId":"s1","timestamp":since+1,"model":"gpt-5",
                    "tokens":{"input":input,"output":0,"cacheRead":0,"cacheWrite":0}}),
            )
            .unwrap();
            store.put_event(&event, &[], &Settings::default()).unwrap();
        };
        usage("old", 10_000_000_000);
        let start = configure(json!({"trainingLineId":"omegamon"})).unwrap();
        assert_eq!(start["digimon"]["trainingTokens"], 0);
        usage("almost", 599_999_999);
        assert!(!status(&store).unwrap().training_can_evolve);
        usage("first", 1);
        assert!(status(&store).unwrap().training_can_evolve);
        let shown = configure(json!({"lineId":"omegamon"})).unwrap();
        assert_eq!(shown["digimon"]["stageId"], "omegamon");
        assert_eq!(shown["digimon"]["pendingEvolutions"], 1);
        assert!(configure_with_dev(&store, &json!({"previewStage":3}), true).is_err());
        let evolve = || evolve_with_dev(&store, &json!({}), false);
        assert_eq!(evolve().unwrap()["digimon"]["stageId"], "omegamon-alter-s");
        usage("second-almost", 599_999_999);
        assert!(evolve().is_err());
        usage("second", 1);
        assert_eq!(evolve().unwrap()["digimon"]["stageId"], "omegamon-merciful");
        assert!(evolve().is_err());
        let mut saved = load_config(&store).unwrap();
        assert_eq!(saved.line_state("omegamon", false), Completed);
        assert_eq!(saved.other_lines["gabumon"].evolved_stage, 5);
        assert_eq!(saved.other_lines["agumon"].evolved_stage, 5);
        saved.other_lines.remove("tailmon");
        saved.evolved_stage = Some(0);
        assert_eq!(saved.line_state("tailmon", false), Available);
    }

    #[test]
    fn digimon_challenges_unlock_one_chosen_line_at_a_time() {
        use DigimonLineState::{Available, Completed, InProgress, Locked};
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let now = crate::models::now();
        // A legacy progress record has no per-line history.
        store.db.execute(
            "UPDATE kv SET value=?1 WHERE key=?2",
            [&json!({"enabled": true, "lineId": "agumon", "startedAt": now - 900, "evolvedStage": 4}).to_string(), CONFIG_KEY],
        ).unwrap();
        let source = Source {
            id: "src".into(),
            provider: "custom".into(),
            account_id: "acct".into(),
            ..Default::default()
        };
        let add_usage = |id: &str, stamp: i64, input: u64| {
            let event = usage::parse(
                &source,
                &mut ParseState::default(),
                &json!({
                    "id": id, "sessionId": "s1", "timestamp": stamp, "model": "gpt-5",
                    "tokens": {"input": input, "output": 0, "cacheRead": 0, "cacheWrite": 0},
                }),
            )
            .unwrap();
            store.put_event(&event, &[], &Settings::default()).unwrap();
        };
        let configure = |params| configure_with_dev(&store, &params, false);
        let states = |st: DigimonStatus| -> Vec<_> {
            st.available_lines
                .into_iter()
                .map(|line| line.state)
                .collect()
        };

        add_usage("agumon", now - 1, 16_000_000_000);
        let ready = status(&store).unwrap();
        assert!(ready.can_evolve);
        assert_eq!(states(ready), [InProgress, Locked, Locked, Locked]);
        assert!(configure(json!({"startLineId": "gabumon"})).is_err());
        assert!(configure(json!({"lineId": "tailmon"})).is_err());
        let simulated = evolve_with_dev(&store, &json!({"devSimulate": true}), true).unwrap();
        assert_eq!(simulated["digimon"]["stageId"], "wargreymon");
        assert_eq!(
            states(status(&store).unwrap()),
            [InProgress, Locked, Locked, Locked]
        );

        assert!(configure(json!({"trainingLineId":"tailmon"})).is_err());
        evolve(&store, &json!({})).unwrap();
        assert_eq!(
            states(status(&store).unwrap()),
            [InProgress, Available, Available, Locked]
        );
        let trained = configure(json!({"trainingLineId":"tailmon"})).unwrap();
        assert_eq!(trained["digimon"]["stageId"], "wargreymon");
        assert_eq!(trained["digimon"]["trainingTokens"], 0);
        assert!(configure(json!({"trainingLineId":"gabumon"})).is_err());
        add_usage("first", now, 150_000_000);
        let paused = configure(json!({"trainingLineId":"agumon"})).unwrap();
        assert_eq!(paused["digimon"]["lifetimeTokens"], 16_000_000_000u64);
        add_usage("second", now, 10);
        let back = configure(json!({"trainingLineId":"tailmon"})).unwrap();
        assert_eq!(back["digimon"]["lifetimeTokens"], 16_000_000_010u64);
        assert_eq!(back["digimon"]["trainingTokens"], 150_000_000);
        assert_eq!(back["digimon"]["trainingCanEvolve"], true);
        evolve(&store, &json!({})).unwrap();
        assert_eq!(
            states(status(&store).unwrap()),
            [Completed, InProgress, Locked, Locked]
        );
        assert!(configure(json!({"lineId": "gabumon"})).is_err());
        let started = configure(json!({"lineId": "tailmon"})).unwrap();
        assert_eq!(
            started["selection"]["pet"]["id"],
            "digimon-tailmon-yukimibotamon"
        );
        assert_eq!(started["digimon"]["lifetimeTokens"], 150_000_000);
        assert_eq!(
            states(status(&store).unwrap()),
            [Completed, InProgress, Locked, Locked]
        );
        assert!(configure(json!({"startLineId": "gabumon"})).is_err());
        let tailmon_started_at = started["digimon"]["startedAt"].as_i64().unwrap();

        let agumon = configure(json!({"lineId": "agumon", "previewStage": 2})).unwrap();
        assert_eq!(agumon["digimon"]["stageId"], "agumon");
        assert_eq!(agumon["digimon"]["evolvedStageIndex"], FINAL_STAGE);
        assert!(configure(json!({"startLineId": "tailmon"})).is_err());
        let reopened = Store::open(dir.path()).unwrap();
        assert_eq!(
            states(status(&reopened).unwrap()),
            [Completed, InProgress, Locked, Locked]
        );
        add_usage("tailmon", tailmon_started_at, 7_350_000_000);
        let resumed = configure(json!({"lineId": "tailmon"})).unwrap();
        assert_eq!(resumed["digimon"]["evolvedStageIndex"], 0);
        assert_eq!(resumed["digimon"]["lifetimeTokens"], 7_500_000_000u64);
        assert!(configure(json!({"startLineId": "tailmon"})).is_err());

        for _ in 0..FINAL_STAGE {
            evolve(&store, &json!({})).unwrap();
        }
        assert_eq!(
            states(status(&store).unwrap()),
            [Completed, Completed, Available, Locked]
        );
        let third = configure(json!({"startLineId":"gabumon"})).unwrap();
        assert_eq!(third["digimon"]["stageId"], "punimon");
        let restored = configure(json!({"lineId": "agumon"})).unwrap();
        assert_eq!(restored["digimon"]["stageId"], "agumon");
        assert_eq!(restored["digimon"]["evolvedStageIndex"], FINAL_STAGE);
    }

    #[test]
    fn new_user_defaults_to_digimon_while_existing_user_keeps_classic_pet_and_gets_intro() {
        // Brand-new store -> Digimon enabled by default, intro already marked seen.
        let fresh_dir = tempfile::tempdir().unwrap();
        let fresh_store = Store::open(fresh_dir.path()).unwrap();
        let fresh_st = status(&fresh_store).unwrap();
        assert!(fresh_st.enabled);
        assert_eq!(fresh_st.stage_id, "botamon");
        assert_eq!(fresh_st.evolved_stage_index, 0);
        assert!(intro_seen(&fresh_store).unwrap());

        // Existing user database (had last-run-version before upgrading, no pet.digimon.v1) ->
        // Digimon stays off and intro is not yet seen so post-update popup triggers once.
        let existing_dir = tempfile::tempdir().unwrap();
        {
            let conn =
                rusqlite::Connection::open(existing_dir.path().join("aieyes.sqlite")).unwrap();
            conn.execute_batch(
                "CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT NOT NULL);
                 INSERT INTO kv(key,value) VALUES('last-run-version','0.2.23');",
            )
            .unwrap();
        }
        let existing_store = Store::open(existing_dir.path()).unwrap();
        let existing_st = status(&existing_store).unwrap();
        assert!(!existing_st.enabled);
        assert!(!intro_seen(&existing_store).unwrap());

        let mut engine = crate::Engine::open(existing_dir.path()).unwrap();
        let launch = engine.call("app.launch", json!({})).unwrap();
        assert_eq!(launch["updated"], true);
        assert_eq!(launch["showDigimonIntro"], true);

        // Dismissing intro marks it seen permanently.
        configure(&existing_store, &json!({"introSeen": true})).unwrap();
        assert!(intro_seen(&existing_store).unwrap());
    }

    #[test]
    fn digimon_manual_evolution_preserves_overflow_tokens_and_evolves_step_by_step() {
        let dir = tempfile::tempdir().unwrap();
        // Simulate an existing user who enables Digimon after historical events already exist.
        {
            let conn = rusqlite::Connection::open(dir.path().join("aieyes.sqlite")).unwrap();
            conn.execute_batch(
                "CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT NOT NULL);
                 INSERT INTO kv(key,value) VALUES('last-run-version','0.2.24');",
            )
            .unwrap();
        }
        let store = Store::open(dir.path()).unwrap();
        assert!(!status(&store).unwrap().enabled);

        let source = Source {
            id: "src".into(),
            provider: "custom".into(),
            account_id: "acct".into(),
            ..Default::default()
        };
        let insert = |id: &str, timestamp: i64, input: u64, output: u64, cache_read: u64| {
            let row = json!({
                "id": id,
                "sessionId": "s1",
                "timestamp": timestamp,
                "model": "gpt-5",
                "tokens": { "input": input, "output": output, "cacheRead": cache_read, "cacheWrite": 0 }
            });
            let event = usage::parse(&source, &mut ParseState::default(), &row).unwrap();
            store.put_event(&event, &[], &Settings::default()).unwrap();
        };

        // Pre-existing historical usage (500M tokens) MUST NOT count toward Digimon evolution.
        let now = crate::models::now();
        insert(
            "ev-old-1",
            now - 3600,
            300_000_000,
            100_000_000,
            100_000_000,
        );
        insert("ev-old-now", now, 50_000_000, 0, 0);
        assert_eq!(status(&store).unwrap().lifetime_tokens, 0);

        let before_rev = crate::runtime::revision(&store.db, "pets").unwrap();
        let configured = configure(
            &store,
            &json!({"enabled": true, "alwaysShowProgress": true}),
        )
        .unwrap();
        let after_rev = crate::runtime::revision(&store.db, "pets").unwrap();
        assert!(after_rev > before_rev);
        let started_at = configured["digimon"]["startedAt"].as_i64().unwrap();
        assert_eq!(configured["digimon"]["lifetimeTokens"], 0);
        assert_eq!(configured["digimon"]["stageId"], "botamon");
        assert_eq!(configured["digimon"]["naturalStageIndex"], 0);
        assert_eq!(configured["digimon"]["evolvedStageIndex"], 0);
        assert_eq!(configured["digimon"]["canEvolve"], false);
        assert_eq!(
            configured["selection"]["pet"]["id"],
            "digimon-agumon-botamon"
        );
        assert!(
            Path::new(
                configured["selection"]["pet"]["spritePath"]
                    .as_str()
                    .unwrap()
            )
            .exists()
        );
        assert!(configured["digimon"]["vfxSpritePath"].is_null());
        let pet = &configured["selection"]["pet"];
        assert_eq!(pet["cellWidth"], 528);
        assert_eq!(pet["cellHeight"], 256);
        assert_eq!(pet["anchorWidth"], 192);
        assert_eq!(pet["anchorHeight"], 208);
        assert_eq!(pet["anchorX"], 0);
        assert_eq!(pet["anchorY"], 48);
        let current_with_img = current_selection(&store, true).unwrap().unwrap();
        assert!(
            current_with_img["imageDataUrl"]
                .as_str()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        assert!(current_with_img.get("vfxImageDataUrl").is_none());
        // Locked stages and premature evolve are rejected.
        assert!(configure(&store, &json!({"previewStage": 1})).is_err());
        assert!(evolve_with_dev(&store, &json!({}), false).is_err());

        // Backfilling older logs after enabling must also be ignored.
        insert("ev-backfill", started_at - 10, 400_000_000, 0, 0);
        assert_eq!(status(&store).unwrap().lifetime_tokens, 0);

        // Consume 720M tokens (crossing both Koromon at 90M and Agumon at 300M) without clicking Evolve yet.
        insert(
            "ev-new-1",
            started_at,
            360_000_000,
            180_000_000,
            180_000_000,
        );
        let ready = status(&store).unwrap();
        assert_eq!(ready.lifetime_tokens, 720_000_000);
        // Pet stays at Botamon until user clicks Evolve, with can_evolve = true & overflow tracked!
        assert_eq!(ready.stage_id, "botamon");
        assert_eq!(ready.evolved_stage_index, 0);
        assert_eq!(ready.reachable_stage_index, 2);
        assert!(ready.can_evolve);
        assert_eq!(ready.pending_evolutions, 2);
        assert_eq!(ready.evolve_target_stage_index, Some(1));
        assert_eq!(ready.evolve_target_stage_id.as_deref(), Some("koromon"));
        assert_eq!(ready.overflow_tokens, 630_000_000);
        assert_eq!(ready.progress, 1.0);

        // First evolve: Botamon (0) -> Koromon (1), step-by-step; overflow tokens carry over so Agumon (2) is immediately ready too.
        let step1 = evolve_with_dev(&store, &json!({}), false).unwrap();
        assert_eq!(step1["evolvedFromStageIndex"], 0);
        assert_eq!(step1["evolvedToStageIndex"], 1);
        assert_eq!(step1["fromPet"]["id"], "digimon-agumon-botamon");
        assert_eq!(step1["toPet"]["id"], "digimon-agumon-koromon");
        assert_eq!(step1["simulated"], false);
        assert_eq!(step1["digimon"]["stageId"], "koromon");
        assert_eq!(step1["digimon"]["evolvedStageIndex"], 1);
        assert_eq!(step1["digimon"]["canEvolve"], true);
        assert_eq!(step1["digimon"]["pendingEvolutions"], 1);
        assert_eq!(step1["digimon"]["evolveTargetStageIndex"], 2);
        assert_eq!(step1["digimon"]["overflowTokens"], 420_000_000);

        // Second evolve: Koromon (1) -> Agumon (2); the 420M overflow tokens count directly toward Greymon (750M)!
        let step2 = evolve_with_dev(&store, &json!({}), false).unwrap();
        assert_eq!(step2["evolvedFromStageIndex"], 1);
        assert_eq!(step2["evolvedToStageIndex"], 2);
        assert_eq!(step2["digimon"]["stageId"], "agumon");
        assert_eq!(step2["digimon"]["evolvedStageIndex"], 2);
        assert_eq!(step2["digimon"]["canEvolve"], false);
        assert_eq!(step2["digimon"]["pendingEvolutions"], 0);
        assert_eq!(step2["digimon"]["tokensInStage"], 420_000_000);
        assert_eq!(step2["digimon"]["tokensToNext"], 30_000_000);

        // Locked stage selection is rejected; switching among evolved stages works without
        // mutating evolution progress.
        assert!(configure(&store, &json!({"previewStage": 5})).is_err());
        let preview = configure(&store, &json!({"previewStage": 1})).unwrap();
        assert_eq!(preview["digimon"]["stageId"], "koromon");
        assert_eq!(preview["digimon"]["naturalStageIndex"], 2);
        assert_eq!(preview["digimon"]["activeStageIndex"], 1);
        assert_eq!(preview["digimon"]["previewStage"], 1);

        // Selecting the current evolved stage clears the manual override back to normal.
        let natural = configure(&store, &json!({"previewStage": 2})).unwrap();
        assert_eq!(natural["digimon"]["stageId"], "agumon");
        assert_eq!(natural["digimon"]["previewStage"], Value::Null);

        // Turning off restores regular pet selection while preserving started_at, evolved_stage & progress on re-enable.
        let disabled = configure(&store, &json!({"enabled": false, "previewStage": null})).unwrap();
        assert_eq!(disabled["digimon"]["enabled"], false);
        assert_eq!(disabled["selection"]["pet"]["id"], "yuexinmiao1");
        let reenabled = configure(&store, &json!({"enabled": true})).unwrap();
        assert_eq!(reenabled["digimon"]["startedAt"], started_at);
        assert_eq!(reenabled["digimon"]["lifetimeTokens"], 720_000_000);
        assert_eq!(reenabled["digimon"]["stageId"], "agumon");
        assert_eq!(reenabled["digimon"]["evolvedStageIndex"], 2);
    }

    #[test]
    fn legacy_enabled_config_without_started_at_begins_counting_from_now() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let source = Source {
            id: "src".into(),
            provider: "custom".into(),
            account_id: "acct".into(),
            ..Default::default()
        };
        let row = json!({
            "id": "ev-legacy",
            "sessionId": "s1",
            "timestamp": crate::models::now() - 120,
            "model": "gpt-5",
            "tokens": { "input": 500_000_000, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
        });
        let event = usage::parse(&source, &mut ParseState::default(), &row).unwrap();
        store.put_event(&event, &[], &Settings::default()).unwrap();

        // Simulate v0.2.23 saved config without startedAt and with an old stage override.
        let tx = store.write_transaction().unwrap();
        tx.execute(
            "INSERT OR REPLACE INTO kv(key,value) VALUES(?1,?2)",
            [
                CONFIG_KEY,
                r#"{"enabled":true,"lineId":"agumon","alwaysShowProgress":true,"previewStage":2}"#,
            ],
        )
        .unwrap();
        tx.commit().unwrap();

        let migrated = status(&store).unwrap();
        assert!(migrated.enabled);
        assert!(migrated.started_at.is_some());
        assert_eq!(migrated.lifetime_tokens, 0);
        assert_eq!(migrated.stage_id, "botamon");
        assert_eq!(migrated.evolved_stage_index, 0);
        assert_eq!(migrated.preview_stage, None);
        assert_eq!(load_config(&store).unwrap().started_at, migrated.started_at);

        // Simulate v0.2.24 saved config with startedAt and 500M tokens but no evolvedStage yet:
        // the saved total now lands exactly on Agumon.
        let started_before = crate::models::now() - 300;
        let tx = store.write_transaction().unwrap();
        tx.execute(
            "INSERT OR REPLACE INTO kv(key,value) VALUES(?1,?2)",
            [
                CONFIG_KEY,
                &format!(
                    r#"{{"enabled":true,"lineId":"agumon","alwaysShowProgress":true,"startedAt":{started_before}}}"#
                ),
            ],
        )
        .unwrap();
        tx.commit().unwrap();
        let v24 = status(&store).unwrap();
        assert_eq!(v24.lifetime_tokens, 500_000_000);
        assert_eq!(v24.evolved_stage_index, 2);
        assert_eq!(v24.stage_id, "agumon");
        assert!(!v24.can_evolve);
    }

    #[test]
    fn all_seven_stages_extract_and_project_official_skills_for_active_phases() {
        use crate::sessions::{LiveSession, Phase, Snapshot};

        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();

        let make_snapshot = |phase: Phase| Snapshot {
            sessions: vec![LiveSession {
                id: "s1".into(),
                provider: "codex".into(),
                phase,
                ..LiveSession::default()
            }],
            ..Snapshot::default()
        };

        for stage in AGUMON_STAGES {
            let (manifest, raw) = read_stage_from_archive(DEFAULT_LINE_ID, stage).unwrap();
            assert_eq!(manifest.stage_id, stage.stage_id);
            let expected_min_rows = 9 + stage.working_extras.len().saturating_sub(1) as u32;
            let drag = manifest.drag_animation().unwrap();
            assert_eq!(u32::from(drag.row), expected_min_rows);
            assert_eq!(manifest.rows, expected_min_rows + 4);
            assert_eq!(manifest.work_transition(true).unwrap().row, drag.row + 2);
            assert_eq!(manifest.work_transition(false).unwrap().row, drag.row + 3);
            let alternate = manifest.alternate_drag_animation().unwrap();
            assert_eq!(alternate.row, drag.row + 1);
            assert_eq!(alternate.frames, 4);
            assert_eq!(alternate.frame_durations_ms.iter().sum::<u64>(), 1020);
            assert_eq!(drag.frames, 4);
            let first = expected_min_rows * manifest.columns;
            let mut elapsed = 0;
            for (index, duration) in drag.frame_durations_ms.iter().enumerate() {
                let frame = first + index as u32;
                assert_eq!(crate::pets::frame(&drag, elapsed, false), frame);
                elapsed += duration;
                assert_eq!(crate::pets::frame(&drag, elapsed - 1, false), frame);
            }
            assert_eq!(elapsed, 1_020);
            assert_eq!(crate::pets::frame(&drag, elapsed, false), first);
            assert_eq!(crate::pets::frame(&drag, elapsed - 1, true), first);
            assert!(manifest.columns >= 6 && manifest.cell_width > 0 && manifest.cell_height > 0);
            assert_eq!((manifest.cell_width, manifest.cell_height), (528, 256));
            assert_eq!(manifest.anchor_width, Some(192));
            assert_eq!(manifest.anchor_height, Some(208));
            assert_eq!(manifest.anchor_x, Some(0));
            assert_eq!(manifest.anchor_y, Some(48));

            let format = image::guess_format(&raw).unwrap();
            let (width, height) = ImageReader::with_format(Cursor::new(&raw), format)
                .into_dimensions()
                .unwrap();
            assert_eq!(width, manifest.cell_width * manifest.columns);
            assert_eq!(height, manifest.cell_height * manifest.rows);

            let pet = if stage.index == 0 || stage.index == 6 {
                // Full WebP -> RGBA PNG extraction & data-URL encoding check (including 14-row WarGreymon X).
                let asset = stage_asset(&store, Some(DEFAULT_LINE_ID), stage.stage_id).unwrap();
                let extracted: ImportedPet = serde_json::from_value(asset["pet"].clone()).unwrap();
                assert!(
                    asset["imageDataUrl"]
                        .as_str()
                        .unwrap()
                        .starts_with("data:image/png;base64,")
                );
                assert!(Path::new(&extracted.sprite_path).exists());
                extracted
            } else {
                ImportedPet {
                    library_id: format!("digimon:{}:{}", DEFAULT_LINE_ID, stage.stage_id),
                    imported_at: String::new(),
                    id: format!("digimon-{}-{}", DEFAULT_LINE_ID, stage.stage_id),
                    display_name: format!("{} · {}", stage.name, stage.level),
                    description: String::new(),
                    content_hash: String::new(),
                    sprite_hash: String::new(),
                    sprite_path: String::new(),
                    sprite_version_number: 1,
                    columns: manifest.columns,
                    rows: manifest.rows,
                    cell_width: manifest.cell_width,
                    cell_height: manifest.cell_height,
                    anchor_width: manifest.anchor_width,
                    anchor_height: manifest.anchor_height,
                    anchor_x: manifest.anchor_x,
                    anchor_y: manifest.anchor_y,
                    drag_animation: manifest.drag_animation(),
                    alternate_drag_animation: manifest.alternate_drag_animation(),
                    work_entry_animation: manifest.work_transition(true),
                    work_exit_animation: manifest.work_transition(false),
                    row_frames: manifest.row_frames.clone(),
                    row_durations_ms: manifest.row_durations_ms.clone(),
                    source: Some("Aieyes Digimon".into()),
                    creator: Some("Aieyes".into()),
                    recovered: false,
                }
            };

            let cfg = DigimonConfig {
                enabled: true,
                evolved_stage: Some(stage.index),
                preview_stage: Some(stage.index),
                ..Default::default()
            };
            let st = build_status(&cfg, stage.threshold).unwrap();
            if matches!(stage.stage_id, "wargreymon" | "wargreymon-x") {
                assert_eq!(st.stage_level, "究极体");
                assert_eq!(st.stage_level_en, "Mega");
            }

            let working =
                crate::pets::project_for_pet(&make_snapshot(Phase::Working), Some(&pet), Some(&st));
            assert_eq!(working.row, 1);
            assert_eq!(
                working.skill_name.as_deref(),
                Some(stage.working_skills_zh().join(" / ").as_str())
            );
            let expected_extra_rows: Vec<u8> = (0..stage.working_extras.len())
                .filter_map(working_extra_row_index)
                .collect();
            let actual_extra_rows: Vec<u8> = working.extra_rows.iter().map(|r| r.row).collect();
            assert_eq!(actual_extra_rows, expected_extra_rows);
            assert_eq!(working.alt_row, expected_extra_rows.first().copied());
            for extra in &working.extra_rows {
                assert!(extra.frames > 0);
                assert_eq!(extra.frame_durations_ms.len(), usize::from(extra.frames));
            }

            let tool =
                crate::pets::project_for_pet(&make_snapshot(Phase::Tool), Some(&pet), Some(&st));
            assert_eq!(tool.row, 7);
            assert_eq!(tool.alt_row, None);
            assert_eq!(tool.skill_name.as_deref(), Some(stage.tool));

            let thinking = crate::pets::project_for_pet(
                &make_snapshot(Phase::Thinking),
                Some(&pet),
                Some(&st),
            );
            assert_eq!(thinking.row, 8);
            assert_eq!(thinking.alt_row, None);
            assert!(thinking.skill_name.is_none());

            let idle = crate::pets::project_for_pet(&Snapshot::default(), Some(&pet), Some(&st));
            assert_eq!(idle.row, 0);
            assert!(idle.skill_name.is_none());
            assert!(idle.vfx.is_none());
            assert!(idle.alt_vfx.is_none());
            assert!(thinking.vfx.is_none());
            assert!(thinking.alt_vfx.is_none());
            assert!(working.vfx.is_none());
            assert!(working.alt_vfx.is_none());
            assert!(tool.vfx.is_none());
            assert!(tool.alt_vfx.is_none());
        }

        // Disabled Digimon never attaches extended VFX.
        let disabled = build_status(&DigimonConfig::default(), 10_000_000_000).unwrap();
        let projected =
            crate::pets::project_for_pet(&make_snapshot(Phase::Working), None, Some(&disabled));
        assert!(projected.vfx.is_none());
        assert!(projected.alt_vfx.is_none());
    }

    #[test]
    fn dev_can_switch_unfinished_lines_without_resetting_progress() {
        use DigimonLineState::{Available, Locked};
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let legacy = json!({"enabled": true, "lineId": "gabumon", "previewStage": 0,
            "startedAt": 123, "evolvedStage": 2});
        store
            .db
            .execute(
                "UPDATE kv SET value=?1 WHERE key=?2",
                [legacy.to_string(), CONFIG_KEY.into()],
            )
            .unwrap();
        let config = load_config(&store).unwrap();
        assert_eq!(config.line_id, "gabumon");
        assert_eq!(config.line_state("tailmon", false), Locked);
        assert_eq!(config.line_state("tailmon", true), Available);
        let mut completed = config.clone();
        completed.evolved_stage = Some(FINAL_STAGE);
        assert_eq!(completed.line_state("tailmon", false), Available);
        let dev = |params| configure_with_dev(&store, &params, true);
        assert!(dev(json!({"startLineId":"gabumon"})).is_err());
        assert_eq!(config.evolved_stage, Some(2));
        let started = dev(json!({"startLineId":"tailmon", "previewStage":4})).unwrap();
        assert_eq!(started["digimon"]["lineId"], "tailmon");
        assert_eq!(started["digimon"]["evolvedStageIndex"], 0);
        let back = dev(json!({"lineId":"gabumon"})).unwrap();
        assert_eq!(back["digimon"]["evolvedStageIndex"], 2);
        assert_eq!(back["digimon"]["previewStage"], 0);
        assert!(dev(json!({"startLineId":"tailmon"})).is_err());
        let resumed = dev(json!({"lineId":"tailmon"})).unwrap();
        assert_eq!(
            resumed["digimon"]["startedAt"],
            started["digimon"]["startedAt"]
        );
        assert_eq!(resumed["digimon"]["previewStage"], 4);
        let saved = load_config(&store).unwrap();
        assert_eq!(saved.other_lines["gabumon"].evolved_stage, 2);
        assert_eq!(saved.other_lines["gabumon"].started_at, 123);
    }

    #[test]
    fn dev_mode_allows_previewing_all_stages_and_builds_complete_animation_list() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        configure_with_dev(&store, &json!({"enabled": true}), true).unwrap();

        // At 0 tokens in dev mode, selecting locked Ultimate & Mega stages succeeds without mutating tokens.
        let mg = configure_with_dev(&store, &json!({"previewStage": 4}), true).unwrap();
        assert_eq!(mg["digimon"]["devMode"], true);
        assert_eq!(mg["digimon"]["naturalStageIndex"], 0);
        assert_eq!(mg["digimon"]["activeStageIndex"], 4);
        assert_eq!(mg["digimon"]["stageId"], "metalgreymon");
        assert_eq!(mg["selection"]["pet"]["id"], "digimon-agumon-metalgreymon");
        assert_eq!(mg["selection"]["pet"]["cellWidth"], 528);
        assert_eq!(mg["selection"]["pet"]["cellHeight"], 256);
        let mg_anims = mg["digimon"]["devAnimations"].as_array().unwrap();
        assert_eq!(mg_anims.len(), 11);
        assert_eq!(mg_anims[0]["row"], 1);
        assert_eq!(mg_anims[1]["row"], 2);
        assert_eq!(mg_anims[2]["row"], 7);
        assert!(mg_anims.iter().all(|a| a.get("vfx").is_none()));

        let wgx = configure_with_dev(&store, &json!({"previewStage": 6}), true).unwrap();
        assert_eq!(wgx["digimon"]["stageId"], "wargreymon-x");
        assert_eq!(wgx["selection"]["pet"]["id"], "digimon-agumon-wargreymon-x");
        assert_eq!(wgx["selection"]["pet"]["rows"], 14);
        assert_eq!(wgx["selection"]["pet"]["workEntryAnimation"]["row"], 12);
        assert_eq!(wgx["selection"]["pet"]["workExitAnimation"]["row"], 13);
        let wgx_anims = wgx["digimon"]["devAnimations"].as_array().unwrap();
        assert_eq!(wgx_anims.len(), 12);
        assert_eq!(wgx_anims[0]["row"], 1);
        assert_eq!(wgx_anims[1]["row"], 2);
        assert_eq!(wgx_anims[2]["row"], 9);
        assert_eq!(wgx_anims[3]["row"], 7);

        let agu = configure_with_dev(&store, &json!({"previewStage": 2}), true).unwrap();
        assert_eq!(agu["digimon"]["stageId"], "agumon");
        assert_eq!(
            agu["digimon"]["devAnimations"].as_array().unwrap().len(),
            10
        );

        // Production mode still blocks locked stages, dev prompt, dev simulate, and omits devAnimations.
        assert!(configure_with_dev(&store, &json!({"previewStage": 6}), false).is_err());
        assert!(configure_with_dev(&store, &json!({"devEvolvePrompt": true}), false).is_err());
        assert!(evolve_with_dev(&store, &json!({"devSimulate": true}), false).is_err());
        let prod = status_with_dev(&store, false).unwrap();
        assert!(!prod.dev_mode);
        assert!(prod.dev_animations.is_empty());

        // Dev mode can toggle simulated evolution prompt and step through stages including wrap-around.
        let prompted = configure_with_dev(&store, &json!({"devEvolvePrompt": true}), true).unwrap();
        assert_eq!(prompted["digimon"]["canEvolve"], true);
        assert_eq!(prompted["digimon"]["devEvolvePrompt"], true);
        assert_eq!(prompted["digimon"]["evolveTargetStageIndex"], 3);
        let sim = evolve_with_dev(&store, &json!({}), true).unwrap();
        assert_eq!(sim["simulated"], true);
        assert_eq!(sim["evolvedFromStageIndex"], 2);
        assert_eq!(sim["evolvedToStageIndex"], 3);
        assert_eq!(sim["digimon"]["stageId"], "greymon");
        assert!(sim["digimon"]["devEvolvePrompt"].is_null());
        assert_eq!(sim["digimon"]["canEvolve"], false);

        // Wrap-around from WarGreymon X (6) -> Botamon (0) in dev mode.
        configure_with_dev(&store, &json!({"previewStage": 6}), true).unwrap();
        let wrap = evolve_with_dev(&store, &json!({"devSimulate": true}), true).unwrap();
        assert_eq!(wrap["evolvedFromStageIndex"], 6);
        assert_eq!(wrap["evolvedToStageIndex"], 0);
        assert_eq!(wrap["digimon"]["stageId"], "botamon");
    }

    #[test]
    fn legacy_agumon_b_config_migrates_seamlessly_to_canonical_wide_agumon() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let started_at = crate::models::now() - 600;
        let tx = store.write_transaction().unwrap();
        tx.execute(
            "INSERT OR REPLACE INTO kv(key,value) VALUES(?1,?2)",
            [
                CONFIG_KEY,
                &format!(
                    r#"{{"enabled":true,"lineId":"agumon-b","alwaysShowProgress":true,"startedAt":{started_at}}}"#
                ),
            ],
        )
        .unwrap();
        tx.commit().unwrap();

        let st = status_with_dev(&store, false).unwrap();
        assert_eq!(st.line_id, DEFAULT_LINE_ID);
        assert_eq!(st.line_name, "亚古兽进化系");
        assert_eq!(st.available_lines.len(), 4);
        assert_eq!(st.available_lines[0].id, DEFAULT_LINE_ID);
        assert_eq!(st.started_at, Some(started_at));
        assert!(st.vfx_sprite_path.is_none());

        // Legacy configure request targeting agumon-b also normalizes to canonical agumon.
        let updated = configure_with_dev(
            &store,
            &json!({"lineId": "agumon-b", "previewStage": 4}),
            true,
        )
        .unwrap();
        assert_eq!(updated["digimon"]["lineId"], DEFAULT_LINE_ID);
        assert_eq!(
            updated["selection"]["pet"]["id"],
            "digimon-agumon-metalgreymon"
        );
        assert_eq!(updated["selection"]["pet"]["cellWidth"], 528);
        assert_eq!(updated["selection"]["pet"]["cellHeight"], 256);
    }
}
