//! Experimental Digimon desktop pet with lifetime-token-driven evolution.
//! Bundled stage spritesheets extract lazily into the app data directory and reuse
//! the standard `ImportedPet` pipeline with flexible per-row frame counts and timings.
use crate::{pet_import::ImportedPet, sessions::Phase, store::Store};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::Path,
};

const CONFIG_KEY: &str = "pet.digimon.v1";
const BUNDLED_AGUMON: &[u8] = include_bytes!("../assets/digimon-agumon.zip");

pub const DEFAULT_LINE_ID: &str = "agumon";
pub const STAGE_COUNT: usize = 6;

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
}

impl Default for DigimonConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            line_id: DEFAULT_LINE_ID.into(),
            always_show_progress: true,
            preview_stage: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DigimonStageSkills {
    pub working: String,
    pub working_en: String,
    pub tool: String,
    pub tool_en: String,
    pub thinking: String,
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
pub struct DigimonStatus {
    pub enabled: bool,
    pub line_id: String,
    pub line_name: String,
    pub line_name_en: String,
    pub always_show_progress: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_stage: Option<u8>,
    pub lifetime_tokens: u64,
    pub natural_stage_index: u8,
    pub active_stage_index: u8,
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
    tool: &'static str,
    tool_en: &'static str,
    thinking: &'static str,
    thinking_en: &'static str,
}

/// Escalating easy-to-hard evolution curve culminating at 10B tokens for Mega (究极体):
///   0 -> 20M (+20M) -> 150M (+130M) -> 800M (+650M) -> 3B (+2.2B) -> 10B (+7.0B)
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
        tool: "酸性泡泡连吐",
        tool_en: "Bubble Barrage",
        thinking: "蓄泡思考",
        thinking_en: "Bubble Puff",
    },
    StageSpec {
        index: 1,
        dir: "1-koromon",
        stage_id: "koromon",
        name: "滚球兽",
        name_en: "Koromon",
        level: "幼年期Ⅱ",
        level_en: "Baby II",
        threshold: 20_000_000,
        accent_hex: "#F472B6",
        working: "泡泡",
        working_en: "Bubble Blow",
        tool: "滚球撞击",
        tool_en: "Koromon Tackle",
        thinking: "泡泡思索",
        thinking_en: "Bubble Focus",
    },
    StageSpec {
        index: 2,
        dir: "2-agumon",
        stage_id: "agumon",
        name: "亚古兽",
        name_en: "Agumon",
        level: "成长期",
        level_en: "Rookie",
        threshold: 150_000_000,
        accent_hex: "#F59E0B",
        working: "小型火焰",
        working_en: "Baby Flame",
        tool: "利爪斩击",
        tool_en: "Sharp Claw",
        thinking: "火息蓄力",
        thinking_en: "Flame Charge",
    },
    StageSpec {
        index: 3,
        dir: "3-greymon",
        stage_id: "greymon",
        name: "暴龙兽",
        name_en: "Greymon",
        level: "成熟期",
        level_en: "Champion",
        threshold: 800_000_000,
        accent_hex: "#EA580C",
        working: "超级火焰",
        working_en: "Mega Flame",
        tool: "巨角冲撞",
        tool_en: "Great Antler",
        thinking: "烈焰蓄能",
        thinking_en: "Flame Gathering",
    },
    StageSpec {
        index: 4,
        dir: "4-metalgreymon",
        stage_id: "metalgreymon",
        name: "机械暴龙兽",
        name_en: "MetalGreymon",
        level: "完全体",
        level_en: "Ultimate",
        threshold: 3_000_000_000,
        accent_hex: "#8B5CF6",
        working: "千兆破坏炮",
        working_en: "Giga Destroyer",
        tool: "三叉戟臂",
        tool_en: "Trident Arm",
        thinking: "千兆风暴",
        thinking_en: "Giga Storm",
    },
    StageSpec {
        index: 5,
        dir: "5-wargreymon",
        stage_id: "wargreymon",
        name: "战斗暴龙兽",
        name_en: "WarGreymon",
        level: "究极体",
        level_en: "Mega",
        threshold: 10_000_000_000,
        accent_hex: "#EAB308",
        working: "盖亚能量炮",
        working_en: "Gaia Force",
        tool: "战斗龙卷风",
        tool_en: "Brave Tornado",
        thinking: "勇气之盾",
        thinking_en: "Brave Shield",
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
    #[serde(default)]
    row_frames: Vec<u8>,
    #[serde(default)]
    row_durations_ms: Vec<Vec<u64>>,
}

fn stages_for_line(line_id: &str) -> Result<&'static [StageSpec]> {
    match line_id {
        "agumon" => Ok(AGUMON_STAGES),
        _ => bail!("不支持的数码兽进化系：{line_id}"),
    }
}

fn archive_for_line(line_id: &str) -> Result<&'static [u8]> {
    match line_id {
        "agumon" => Ok(BUNDLED_AGUMON),
        _ => bail!("不支持的数码兽进化系：{line_id}"),
    }
}

fn line_display(line_id: &str) -> (&'static str, &'static str) {
    match line_id {
        "agumon" => ("亚古兽进化系", "Agumon Line"),
        _ => ("亚古兽进化系", "Agumon Line"),
    }
}

pub fn stage_index_for_tokens(tokens: u64) -> u8 {
    let mut index = 0u8;
    for stage in AGUMON_STAGES {
        if tokens >= stage.threshold {
            index = stage.index;
        }
    }
    index
}

pub fn skill_for_phase(status: &DigimonStatus, phase: Option<Phase>) -> Option<String> {
    if !status.enabled {
        return None;
    }
    match phase {
        Some(Phase::Working) => Some(status.skills.working.clone()),
        Some(Phase::Tool) => Some(status.skills.tool.clone()),
        Some(Phase::Thinking) => Some(status.skills.thinking.clone()),
        _ => None,
    }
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
    if stages_for_line(&config.line_id).is_err() {
        config.line_id = DEFAULT_LINE_ID.into();
    }
    if let Some(stage) = config.preview_stage
        && usize::from(stage) >= STAGE_COUNT
    {
        config.preview_stage = None;
    }
    Ok(config)
}

pub fn save_config(store: &Store, config: &DigimonConfig) -> Result<()> {
    stages_for_line(&config.line_id)?;
    if let Some(stage) = config.preview_stage {
        ensure!(usize::from(stage) < STAGE_COUNT, "无效的进化阶段索引");
    }
    let tx = store.write_transaction()?;
    tx.execute(
        "INSERT INTO kv(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [CONFIG_KEY, &serde_json::to_string(config)?],
    )?;
    tx.commit()?;
    Ok(())
}

/// Lifetime total consumed tokens across all recorded usage events (cached per usage revision).
pub fn lifetime_tokens(store: &Store) -> Result<u64> {
    let committed = store.db.transaction_state(None::<&str>)? != rusqlite::TransactionState::Write;
    let rev = crate::runtime::revision(&store.db, "usage")?;
    if committed
        && let Some((cached_rev, cached_total)) = *store.lifetime_tokens_memory.borrow()
        && cached_rev == rev
    {
        return Ok(cached_total);
    }
    let total: i64 = store.db.query_row(
        "SELECT COALESCE(SUM(\
            COALESCE(json_extract(payload,'$.tokens.input'),0) + \
            COALESCE(json_extract(payload,'$.tokens.output'),0) + \
            COALESCE(json_extract(payload,'$.tokens.cacheRead'),0) + \
            COALESCE(json_extract(payload,'$.tokens.cacheWrite'),0)\
        ),0) FROM events",
        [],
        |r| r.get(0),
    )?;
    let total = u64::try_from(total.max(0)).unwrap_or(0);
    if committed {
        *store.lifetime_tokens_memory.borrow_mut() = Some((rev, total));
    }
    Ok(total)
}

pub fn build_status(config: &DigimonConfig, tokens: u64) -> Result<DigimonStatus> {
    let stages = stages_for_line(&config.line_id)?;
    let natural_index = stage_index_for_tokens(tokens);
    let preview_stage = config
        .preview_stage
        .filter(|s| *s <= natural_index && usize::from(*s) < stages.len());
    let active_index = preview_stage.unwrap_or(natural_index);
    let active = &stages[usize::from(active_index)];
    let next = stages.get(usize::from(natural_index) + 1);
    let natural_current = &stages[usize::from(natural_index)];
    let (
        current_threshold,
        next_threshold,
        tokens_in_stage,
        tokens_to_next,
        progress,
        is_max_stage,
    ) = match next {
        Some(next_stage) => {
            let span = next_stage
                .threshold
                .saturating_sub(natural_current.threshold)
                .max(1);
            let in_stage = tokens.saturating_sub(natural_current.threshold);
            let remaining = next_stage.threshold.saturating_sub(tokens);
            let ratio = (in_stage as f64 / span as f64).clamp(0.0, 1.0);
            (
                natural_current.threshold,
                Some(next_stage.threshold),
                in_stage,
                remaining,
                ratio,
                false,
            )
        }
        None => (
            natural_current.threshold,
            None,
            tokens.saturating_sub(natural_current.threshold),
            0,
            1.0,
            true,
        ),
    };
    let (line_name, line_name_en) = line_display(&config.line_id);
    let skills = DigimonStageSkills {
        working: active.working.into(),
        working_en: active.working_en.into(),
        tool: active.tool.into(),
        tool_en: active.tool_en.into(),
        thinking: active.thinking.into(),
        thinking_en: active.thinking_en.into(),
    };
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
            unlocked: tokens >= s.threshold,
            active: s.index == active_index,
            skills: DigimonStageSkills {
                working: s.working.into(),
                working_en: s.working_en.into(),
                tool: s.tool.into(),
                tool_en: s.tool_en.into(),
                thinking: s.thinking.into(),
                thinking_en: s.thinking_en.into(),
            },
        })
        .collect();
    Ok(DigimonStatus {
        enabled: config.enabled,
        line_id: config.line_id.clone(),
        line_name: line_name.into(),
        line_name_en: line_name_en.into(),
        always_show_progress: config.always_show_progress,
        preview_stage,
        lifetime_tokens: tokens,
        natural_stage_index: natural_index,
        active_stage_index: active_index,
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

pub fn status(store: &Store) -> Result<DigimonStatus> {
    let config = load_config(store)?;
    let tokens = lifetime_tokens(store)?;
    build_status(&config, tokens)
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
        manifest.columns >= 1 && manifest.columns <= 16 && manifest.rows == 9,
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

fn decode_to_rgba_png(manifest: &StageManifest, raw: &[u8]) -> Result<Vec<u8>> {
    let format = image::guess_format(raw).context("数码兽图集不是有效图片")?;
    ensure!(
        matches!(format, ImageFormat::Png | ImageFormat::WebP),
        "数码兽图集仅支持 PNG / WebP"
    );
    let (width, height) = ImageReader::with_format(Cursor::new(raw), format).into_dimensions()?;
    ensure!(
        width == manifest.cell_width * manifest.columns
            && height == manifest.cell_height * manifest.rows,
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
            "实验性数码兽桌宠（{}）：进行中 {} / 执行工具 {} / 思考中 {}",
            stage.name_en, stage.working, stage.tool, stage.thinking
        ),
        content_hash: expected_content,
        sprite_hash,
        sprite_path: sprite_path.to_string_lossy().into_owned(),
        sprite_version_number: 1,
        columns: manifest.columns,
        rows: manifest.rows,
        cell_width: manifest.cell_width,
        cell_height: manifest.cell_height,
        row_frames: manifest.row_frames,
        row_durations_ms: manifest.row_durations_ms,
        source: Some("Aieyes Experimental Digimon".into()),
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
    }
    Ok(Some(result))
}

pub fn stage_asset(store: &Store, line_id: Option<&str>, stage_id: &str) -> Result<Value> {
    let line = line_id.unwrap_or(DEFAULT_LINE_ID);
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
    let mut config = load_config(store)?;
    if let Some(enabled) = params.get("enabled").and_then(Value::as_bool) {
        config.enabled = enabled;
    }
    if let Some(line_id) = params.get("lineId").and_then(Value::as_str) {
        stages_for_line(line_id)?;
        config.line_id = line_id.to_owned();
    }
    if let Some(always) = params.get("alwaysShowProgress").and_then(Value::as_bool) {
        config.always_show_progress = always;
    }
    if let Some(preview) = params.get("previewStage") {
        if preview.is_null() {
            config.preview_stage = None;
        } else if let Some(idx) = preview.as_u64() {
            let idx = u8::try_from(idx).context("无效的进化阶段索引")?;
            ensure!(usize::from(idx) < STAGE_COUNT, "无效的进化阶段索引");
            let max_unlocked = stage_index_for_tokens(lifetime_tokens(store)?);
            ensure!(idx <= max_unlocked, "该进化阶段尚未解锁");
            config.preview_stage = if idx == max_unlocked { None } else { Some(idx) };
        } else {
            bail!("previewStage 必须是阶段编号或 null");
        }
    }
    save_config(store, &config)?;
    let st = status(store)?;
    let selection = crate::pet_import::current(store, false)?;
    Ok(json!({
        "digimon": st,
        "selection": selection,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ParseState, Settings, Source};
    use crate::usage;

    #[test]
    fn evolution_curve_scales_from_easy_to_hard_up_to_10b_mega() {
        assert_eq!(stage_index_for_tokens(0), 0);
        assert_eq!(stage_index_for_tokens(19_999_999), 0);
        assert_eq!(stage_index_for_tokens(20_000_000), 1);
        assert_eq!(stage_index_for_tokens(149_999_999), 1);
        assert_eq!(stage_index_for_tokens(150_000_000), 2);
        assert_eq!(stage_index_for_tokens(799_999_999), 2);
        assert_eq!(stage_index_for_tokens(800_000_000), 3);
        assert_eq!(stage_index_for_tokens(2_999_999_999), 3);
        assert_eq!(stage_index_for_tokens(3_000_000_000), 4);
        assert_eq!(stage_index_for_tokens(9_999_999_999), 4);
        assert_eq!(stage_index_for_tokens(10_000_000_000), 5);
        assert_eq!(stage_index_for_tokens(25_000_000_000), 5);

        // Strictly increasing deltas between consecutive stages (easy -> hard).
        let deltas: Vec<u64> = AGUMON_STAGES
            .windows(2)
            .map(|pair| pair[1].threshold - pair[0].threshold)
            .collect();
        assert_eq!(
            deltas,
            vec![
                20_000_000,
                130_000_000,
                650_000_000,
                2_200_000_000,
                7_000_000_000
            ]
        );
        assert!(deltas.windows(2).all(|w| w[1] > w[0]));

        let cfg = DigimonConfig {
            enabled: true,
            ..Default::default()
        };
        let mid_greymon = build_status(&cfg, 1_900_000_000).unwrap();
        assert_eq!(mid_greymon.stage_id, "greymon");
        assert!((mid_greymon.progress - 0.5).abs() < 1e-6);
        assert_eq!(mid_greymon.next_stage_name.as_deref(), Some("机械暴龙兽"));
        assert_eq!(mid_greymon.tokens_to_next, 1_100_000_000);

        let mega = build_status(&cfg, 12_500_000_000).unwrap();
        assert_eq!(mega.stage_id, "wargreymon");
        assert!(mega.is_max_stage);
        assert_eq!(mega.progress, 1.0);
        assert!(mega.next_threshold.is_none());
    }

    #[test]
    fn digimon_configuration_tokens_and_asset_extraction_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        assert!(!status(&store).unwrap().enabled);

        // Insert 200M tokens -> naturally unlocks Stage 2 (Agumon).
        let source = Source {
            id: "src".into(),
            provider: "custom".into(),
            account_id: "acct".into(),
            ..Default::default()
        };
        let row = json!({
            "id": "ev-1",
            "sessionId": "s1",
            "timestamp": crate::models::now(),
            "model": "gpt-5",
            "tokens": { "input": 100_000_000, "output": 50_000_000, "cacheRead": 50_000_000, "cacheWrite": 0 }
        });
        let event = usage::parse(&source, &mut ParseState::default(), &row).unwrap();
        store.put_event(&event, &[], &Settings::default()).unwrap();
        assert_eq!(lifetime_tokens(&store).unwrap(), 200_000_000);

        let before_rev = crate::runtime::revision(&store.db, "pets").unwrap();
        let configured = configure(
            &store,
            &json!({"enabled": true, "alwaysShowProgress": true}),
        )
        .unwrap();
        let after_rev = crate::runtime::revision(&store.db, "pets").unwrap();
        assert!(after_rev > before_rev);
        assert_eq!(configured["digimon"]["stageId"], "agumon");
        assert_eq!(configured["digimon"]["naturalStageIndex"], 2);
        assert_eq!(
            configured["selection"]["pet"]["id"],
            "digimon-agumon-agumon"
        );
        assert!(
            Path::new(
                configured["selection"]["pet"]["spritePath"]
                    .as_str()
                    .unwrap()
            )
            .exists()
        );

        // Locked stage selection is rejected; switching among unlocked stages works without
        // mutating natural evolution progress.
        assert!(configure(&store, &json!({"previewStage": 5})).is_err());
        let preview = configure(&store, &json!({"previewStage": 1})).unwrap();
        assert_eq!(preview["digimon"]["stageId"], "koromon");
        assert_eq!(preview["digimon"]["naturalStageIndex"], 2);
        assert_eq!(preview["digimon"]["activeStageIndex"], 1);
        assert_eq!(preview["digimon"]["previewStage"], 1);

        // Selecting the current natural stage clears the manual override back to auto-evolution.
        let natural = configure(&store, &json!({"previewStage": 2})).unwrap();
        assert_eq!(natural["digimon"]["stageId"], "agumon");
        assert_eq!(natural["digimon"]["previewStage"], Value::Null);

        // Turning off restores regular pet selection cleanly.
        let disabled = configure(&store, &json!({"enabled": false, "previewStage": null})).unwrap();
        assert_eq!(disabled["digimon"]["enabled"], false);
        assert_eq!(disabled["selection"]["pet"]["id"], "yuexinmiao1");
    }

    #[test]
    fn all_six_stages_extract_and_project_official_skills_for_active_phases() {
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
            assert_eq!(manifest.rows, 9);
            assert!(manifest.columns >= 6 && manifest.cell_width > 0 && manifest.cell_height > 0);
            let format = image::guess_format(&raw).unwrap();
            let (width, height) = ImageReader::with_format(Cursor::new(&raw), format)
                .into_dimensions()
                .unwrap();
            assert_eq!(width, manifest.cell_width * manifest.columns);
            assert_eq!(height, manifest.cell_height * manifest.rows);

            let pet = if stage.index == 0 {
                // Full WebP -> RGBA PNG extraction & data-URL encoding check (agumon & wargreymon
                // are also extracted end-to-end in the configuration roundtrip test).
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
                    row_frames: manifest.row_frames.clone(),
                    row_durations_ms: manifest.row_durations_ms.clone(),
                    source: Some("Aieyes Experimental Digimon".into()),
                    creator: Some("Aieyes".into()),
                    recovered: false,
                }
            };

            let cfg = DigimonConfig {
                enabled: true,
                preview_stage: Some(stage.index),
                ..Default::default()
            };
            let st = build_status(&cfg, stage.threshold).unwrap();

            let working =
                crate::pets::project_for_pet(&make_snapshot(Phase::Working), Some(&pet), Some(&st));
            assert_eq!(working.row, 1);
            assert_eq!(working.skill_name.as_deref(), Some(stage.working));

            let tool =
                crate::pets::project_for_pet(&make_snapshot(Phase::Tool), Some(&pet), Some(&st));
            assert_eq!(tool.row, 7);
            assert_eq!(tool.skill_name.as_deref(), Some(stage.tool));

            let thinking = crate::pets::project_for_pet(
                &make_snapshot(Phase::Thinking),
                Some(&pet),
                Some(&st),
            );
            assert_eq!(thinking.row, 8);
            assert_eq!(thinking.skill_name.as_deref(), Some(stage.thinking));

            let idle = crate::pets::project_for_pet(&Snapshot::default(), Some(&pet), Some(&st));
            assert_eq!(idle.row, 0);
            assert!(idle.skill_name.is_none());
        }
    }
}
