//! Read only the statistical protobuf fields in Antigravity CLI conversation databases.
use crate::{
    models::*,
    store::{Store, expand},
    usage,
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Clone, Copy)]
enum Wire<'a> {
    Number(u64),
    Bytes(&'a [u8]),
}
fn varint(bytes: &[u8], offset: &mut usize) -> Result<u64> {
    let mut value = 0;
    for shift in (0..70).step_by(7) {
        let byte = *bytes.get(*offset).context("Antigravity 元数据不完整")?;
        *offset += 1;
        ensure!(shift < 63 || byte <= 1, "Antigravity 元数据整数溢出");
        value |= u64::from(byte & 127) << shift;
        if byte < 128 {
            return Ok(value);
        }
    }
    bail!("Antigravity 元数据整数无效")
}
fn fields(bytes: &[u8]) -> Result<Vec<(u64, Wire<'_>)>> {
    ensure!(
        bytes.len() <= 32 * 1024 * 1024,
        "Antigravity 单条元数据过大"
    );
    let mut offset = 0;
    let mut result = Vec::new();
    while offset < bytes.len() {
        let key = varint(bytes, &mut offset)?;
        ensure!(key >> 3 > 0, "Antigravity 元数据字段无效");
        let value = match key & 7 {
            0 => Wire::Number(varint(bytes, &mut offset)?),
            kind @ (1 | 2 | 5) => {
                let length = if kind == 2 {
                    usize::try_from(varint(bytes, &mut offset)?)?
                } else if kind == 1 {
                    8
                } else {
                    4
                };
                let end = offset
                    .checked_add(length)
                    .context("Antigravity 元数据长度溢出")?;
                let data = bytes.get(offset..end).context("Antigravity 元数据不完整")?;
                offset = end;
                Wire::Bytes(data)
            }
            _ => bail!("Antigravity 元数据格式暂不支持"),
        };
        result.push((key >> 3, value));
    }
    Ok(result)
}
fn data<'a>(fields: &[(u64, Wire<'a>)], key: u64) -> Option<&'a [u8]> {
    fields.iter().find_map(|(k, v)| match v {
        Wire::Bytes(b) if *k == key => Some(*b),
        _ => None,
    })
}
fn number(fields: &[(u64, Wire<'_>)], key: u64) -> u64 {
    fields
        .iter()
        .find_map(|(k, v)| match v {
            Wire::Number(n) if *k == key => Some(*n),
            _ => None,
        })
        .unwrap_or(0)
}
fn text(fields: &[(u64, Wire<'_>)], key: u64) -> Option<String> {
    data(fields, key)
        .and_then(|b| std::str::from_utf8(b).ok())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}
fn stamp(fields: &[(u64, Wire<'_>)], key: u64) -> Result<i64> {
    Ok(data(fields, key)
        .map(self::fields)
        .transpose()?
        .map(|f| number(&f, 1))
        .unwrap_or(0)
        .try_into()?)
}

fn stamp_ms(fields: &[(u64, Wire<'_>)], key: u64) -> Result<u64> {
    let Some(raw) = data(fields, key) else {
        return Ok(0);
    };
    let f = self::fields(raw)?;
    number(&f, 1)
        .checked_mul(1000)
        .and_then(|ms| ms.checked_add(number(&f, 2) / 1_000_000))
        .context("Antigravity 时间溢出")
}

/// Lifecycle timestamps only; never project tool arguments or conversation text.
pub(crate) fn step_activity_at(raw: &[u8]) -> Option<u64> {
    let fields = fields(raw).ok()?;
    [1, 6, 7, 8, 22, 32]
        .into_iter()
        .filter_map(|key| stamp(&fields, key).ok()?.try_into().ok())
        .filter(|at| *at > 0)
        .max()
}

/// The final error step embeds the provider's google.rpc.Status as JSON.
#[cfg(unix)]
pub(crate) fn step_quota_error(raw: &[u8]) -> Option<(String, i64)> {
    let step = fields(raw).ok()?;
    let error = fields(data(&step, 24)?).ok()?;
    let report = fields(data(&error, 3)?).ok()?;
    let raw: serde_json::Value = serde_json::from_slice(data(&report, 5)?).ok()?;
    let status = raw.get("error").unwrap_or(&raw);
    if status["code"] != 429 || status["status"] != "RESOURCE_EXHAUSTED" {
        return None;
    }
    status["details"].as_array()?.iter().find_map(|detail| {
        if detail["@type"] != "type.googleapis.com/google.rpc.ErrorInfo"
            || detail["reason"] != "QUOTA_EXHAUSTED"
            || detail["domain"] != "cloudcode-pa.googleapis.com"
        {
            return None;
        }
        let meta = &detail["metadata"];
        Some((
            meta["model"].as_str()?.to_owned(),
            crate::models::timestamp(&meta["quotaResetTimeStamp"])?,
        ))
    })
}

/// Fatal step_type=17 errors set ErrorMessage field 5 (=1); transient retry logs omit it.
#[cfg(unix)]
pub(crate) fn step_is_terminal_error(raw: &[u8]) -> bool {
    let Ok(step) = fields(raw) else {
        return false;
    };
    let Some(error) = data(&step, 24).and_then(|bytes| fields(bytes).ok()) else {
        return false;
    };
    number(&error, 5) == 1
}

/// Executor turn outcome enums only: `(termination_reason, last_step_idx)`.
/// Observed values: `1` = ERROR, `2` = USER_CANCELED, `4` = NO_TOOL_CALL, `12` = async yield.
pub(crate) fn executor_termination(raw: &[u8]) -> Option<(u64, i64)> {
    let envelope = fields(raw).ok()?;
    let reason = number(&envelope, 1);
    if reason == 0 {
        return None;
    }
    let last_step_idx = i64::try_from(number(&envelope, 3)).ok()?;
    Some((reason, last_step_idx))
}

/// Parent conversation ID from the main trajectory metadata for subagents and workflows.
pub(crate) fn parent_conversation_id(raw: &[u8]) -> Option<String> {
    let meta = fields(raw).ok()?;
    if let Some(parent) = text(&meta, 5) {
        return Some(parent);
    }
    // run_workflow stores its caller in SourceMetadata.tool (12 → 1).
    // Only inspect the tool name and caller ID, which may differ from the root.
    let source = fields(data(&meta, 12)?).ok()?;
    let caller = fields(data(&source, 1)?).ok()?;
    let call = fields(data(&caller, 3)?).ok()?;
    if data(&call, 2)? != b"run_workflow" {
        return None;
    }
    text(&caller, 1).filter(|id| crate::channels::codex::valid_id(id))
}

/// AGY's --effort values. Strip only the last component, never a model
/// variant such as -thinking, -trial or a truncated executor name.
pub(crate) const EFFORTS: &[&str] = &["none", "low", "medium", "high", "xhigh", "max"];

pub(crate) fn split_effort(model: &str) -> (&str, Option<&str>) {
    if let Some((base, effort)) = model.rsplit_once('-')
        && !base.ends_with('/')
        && !base.is_empty()
        && !unknown_model(model)
        && EFFORTS.contains(&effort)
    {
        (base, Some(effort))
    } else {
        (model, None)
    }
}

pub fn group_for_model(model: &str) -> Option<&'static str> {
    let name = model
        .rsplit('/')
        .next()
        .unwrap_or(model)
        .to_ascii_lowercase();
    if name == "gemini-4-argon" || name.starts_with("gemini-4-argon-") {
        Some("gemini-4-argon")
    } else if name.starts_with("gemini-") {
        Some("gemini")
    } else if name.starts_with("claude-")
        || name.starts_with("gpt-")
        || ["o1", "o3", "o4"]
            .iter()
            .any(|p| name == *p || name.starts_with(&format!("{p}-")))
    {
        Some("claude-gpt")
    } else {
        None
    }
}
pub(crate) fn mapped_group_for_model(
    model: &str,
    mappings: &BTreeMap<String, String>,
) -> Option<&'static str> {
    let mapped = mappings
        .get(model)
        .or_else(|| crate::pricing::effort_base(model, true).and_then(|base| mappings.get(base)));
    group_for_model(mapped.map_or(model, String::as_str))
}
pub fn group_kind(group: &str) -> Option<&'static str> {
    match group.to_ascii_lowercase().as_str() {
        "gemini" | "gemini models" => Some("gemini"),
        "gemini-4-argon" | "gemini 4 argon" => Some("gemini-4-argon"),
        "claude-gpt" | "claude and gpt models" => Some("claude-gpt"),
        _ => None,
    }
}
pub fn window_group(window: &QuotaWindow) -> &str {
    if window.group_id.is_empty() {
        &window.group_name
    } else {
        &window.group_id
    }
}
pub fn directory(root: &Path) -> Option<PathBuf> {
    let dir = if root.file_name().is_some_and(|s| s == "conversations") {
        root.to_path_buf()
    } else {
        root.join("conversations")
    };
    dir.is_dir().then_some(dir)
}
#[derive(Default)]
struct ExecutorModels {
    by_execution_id: BTreeMap<String, String>,
    by_index: BTreeMap<u64, String>,
    external_execution_ids: BTreeSet<String>,
    external_indices: BTreeSet<u64>,
}

#[derive(Default)]
struct GeneratorModels {
    // Match the generation by response ID, never by the surrounding tool step.
    clocks: BTreeMap<String, (Option<u64>, Option<u64>)>,
    by_step: BTreeMap<u64, String>,
    identities: BTreeMap<u64, BTreeSet<String>>,
    external_steps: BTreeSet<u64>,
    external_numeric: BTreeSet<u64>,
}

fn is_external_model(name: &str) -> bool {
    name.starts_with("agy-ext-")
}

fn preferred_model_name(alias: Option<String>, full: Option<&String>) -> Option<String> {
    match (alias, full) {
        (Some(alias), Some(full)) if full.starts_with(&alias) => Some(full.clone()),
        (Some(alias), _) => Some(alias),
        (None, Some(full)) => Some(full.clone()),
        (None, None) => None,
    }
}

/// Resolve a numeric model ID only when every observed name in this database
/// agrees on one concrete identity (either identical, or shorter prefixes of
/// one full executor model name). Conflicting names remain unresolved.
fn unique_identity(names: &std::collections::BTreeSet<String>) -> Option<String> {
    let longest = names.iter().max_by_key(|name| name.len())?;
    if names.iter().all(|name| longest.starts_with(name.as_str())) {
        return Some(longest.clone());
    }
    // A checkpoint may omit the effort when one numeric ID serves multiple
    // levels. Only infer a base if every complete identity agrees.
    let base = split_effort(longest).0;
    names
        .iter()
        .all(|name| split_effort(name).0 == base)
        .then(|| base.to_owned())
}

fn generators(db: &Connection, executors: &ExecutorModels) -> Result<GeneratorModels> {
    let mut result = GeneratorModels::default();
    let mut query = db.prepare("SELECT data FROM gen_metadata")?;
    for raw in query.query_map([], |r| r.get::<_, Vec<u8>>(0))? {
        let raw = raw?;
        let f = fields(&raw)?;
        let chat = data(&f, 1).map(fields).transpose()?.unwrap_or_default();
        if let Some(stats) = data(&chat, 4).and_then(|raw| fields(raw).ok())
            && let Some(id) = text(&stats, 7).or_else(|| text(&stats, 11))
        {
            let duration = |key| {
                let fields = fields(data(&chat, key)?).ok()?;
                let nanos = number(&fields, 2);
                if nanos >= 1_000_000_000 {
                    return None;
                }
                number(&fields, 1)
                    .checked_mul(1000)?
                    .checked_add(nanos / 1_000_000)
            };
            result.clocks.insert(id, (duration(11), duration(12)));
        }
        let config = data(&f, 3).map(fields).transpose()?.unwrap_or_default();
        let exec_id = text(&f, 4);
        let cfg_name = text(&config, 28);
        let is_external = cfg_name.as_deref().is_some_and(is_external_model)
            || exec_id
                .as_deref()
                .is_some_and(|id| executors.external_execution_ids.contains(id));
        let numeric = number(&chat, 3);
        if is_external {
            if numeric > 0 {
                result.external_numeric.insert(numeric);
            }
            for (key, value) in &f {
                if *key != 2 {
                    continue;
                }
                match value {
                    Wire::Number(index) => {
                        result.external_steps.insert(*index);
                    }
                    Wire::Bytes(indices) => {
                        let mut i = 0;
                        while i < indices.len() {
                            result.external_steps.insert(varint(indices, &mut i)?);
                        }
                    }
                }
            }
            continue;
        }
        let alias = text(&chat, 19).or(cfg_name);
        let full = exec_id
            .as_deref()
            .and_then(|id| executors.by_execution_id.get(id));
        let Some(model) = preferred_model_name(alias, full) else {
            continue;
        };
        if numeric > 0 {
            result
                .identities
                .entry(numeric)
                .or_default()
                .insert(model.clone());
        }
        for (key, value) in &f {
            if *key != 2 {
                continue;
            }
            match value {
                Wire::Number(index) => {
                    result.by_step.insert(*index, model.clone());
                }
                Wire::Bytes(indices) => {
                    let mut i = 0;
                    while i < indices.len() {
                        result
                            .by_step
                            .insert(varint(indices, &mut i)?, model.clone());
                    }
                }
            }
        }
    }
    if executors.by_execution_id.is_empty() && executors.external_execution_ids.is_empty() {
        for index in &executors.external_indices {
            result.external_steps.insert(*index);
        }
        for (index, full_name) in &executors.by_index {
            // Legacy fixtures without execution UUIDs key executor_metadata by step index.
            if result
                .by_step
                .get(index)
                .is_none_or(|alias| full_name.starts_with(alias))
            {
                result.by_step.insert(*index, full_name.clone());
            }
        }
    }
    Ok(result)
}

// Modern agy stores the full, non-truncated model name in the executor config.
// `executor_metadata.idx` is a 0-based turn counter, not a `steps.idx`; join
// rows by execution UUID (`field 9` == `gen_metadata` `field 4`) and never
// infer from a nearby step.
fn executor_models(db: &Connection) -> Result<ExecutorModels> {
    let has_table: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='executor_metadata')",
        [],
        |r| r.get(0),
    )?;
    let mut models = ExecutorModels::default();
    if !has_table {
        return Ok(models);
    }
    let mut query = db.prepare("SELECT idx,data FROM executor_metadata")?;
    for row in query.query_map([], |r| Ok((r.get::<_, u64>(0)?, r.get::<_, Vec<u8>>(1)?)))? {
        let (index, raw) = row?;
        // Executor metadata is optional; an incompatible version must not
        // discard otherwise valid usage statistics.
        let Some((execution_id, name)) = fields(&raw).ok().and_then(|envelope| {
            let config = fields(data(&envelope, 10)?).ok()?;
            let variant = fields(data(&config, 1)?).ok()?;
            let name = text(&variant, 28)?;
            Some((text(&envelope, 9), name))
        }) else {
            continue;
        };
        if is_external_model(&name) {
            if let Some(id) = execution_id {
                models.external_execution_ids.insert(id);
            } else {
                models.external_indices.insert(index);
            }
            continue;
        }
        if let Some(id) = execution_id {
            models.by_execution_id.insert(id, name);
        } else {
            models.by_index.insert(index, name);
        }
    }
    Ok(models)
}
#[derive(Default)]
pub struct DatabaseRead {
    pub events: Vec<Value>,
    pub issues: Vec<Value>,
}

pub fn unknown_model(model: &str) -> bool {
    model.starts_with("antigravity-unknown-")
}

fn open_ro_database(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .context("无法只读打开 Antigravity 会话数据库")?;
    db.busy_timeout(std::time::Duration::from_secs(2))?;
    if let Err(err) = db.execute_batch("BEGIN") {
        // A cleanly closed WAL-mode DB has no -wal/-shm files, so SQLite's
        // read-only open can fail with CANTOPEN when trying to create -shm.
        // Fall back to immutable=1 only when -wal is absent.
        let wal = PathBuf::from(format!("{}-wal", path.display()));
        if !wal.exists()
            && let Ok(url) = reqwest::Url::from_file_path(path)
        {
            let uri = format!("{url}?mode=ro&immutable=1");
            if let Ok(ro) = Connection::open_with_flags(
                uri,
                OpenFlags::SQLITE_OPEN_READ_ONLY
                    | OpenFlags::SQLITE_OPEN_NO_MUTEX
                    | OpenFlags::SQLITE_OPEN_URI,
            ) {
                ro.busy_timeout(std::time::Duration::from_secs(2))?;
                ro.execute_batch("BEGIN")?;
                return Ok(ro);
            }
        }
        return Err(err.into());
    }
    Ok(db)
}

pub fn read_database_detailed(path: &Path) -> Result<DatabaseRead> {
    let db = open_ro_database(path)?;
    let executors = executor_models(&db)?;
    let generated = generators(&db, &executors)?;
    let models = generated.by_step;
    let external_steps = generated.external_steps;
    let external_numeric = generated.external_numeric;
    let session: String =
        db.query_row("SELECT cascade_id FROM trajectory_meta LIMIT 1", [], |r| {
            r.get(0)
        })?;
    ensure!(!session.is_empty(), "Antigravity 会话标识缺失");
    let mut query =
        db.prepare("SELECT idx,status,metadata FROM steps WHERE length(metadata)>0 ORDER BY idx")?;
    let rows = query
        .query_map([], |r| {
            Ok((
                r.get::<_, u64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Vec<u8>>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // A numeric model ID is usable only when this database associates it with
    // one unambiguous actual generator model. Never infer from the previous step.
    let mut identities = generated.identities;
    for (index, _, raw) in &rows {
        if external_steps.contains(index) {
            continue;
        }
        if let Some(model) = models.get(index)
            && let Ok(f) = fields(raw)
            && let Some(stats) = data(&f, 9)
            && let Ok(stats) = fields(stats)
            && number(&stats, 1) > 0
        {
            identities
                .entry(number(&stats, 1))
                .or_default()
                .insert(model.clone());
        }
    }
    let mut result = DatabaseRead::default();
    for (index, status, raw) in rows {
        let event = (|| -> Result<Option<Value>> {
            if external_steps.contains(&index) {
                return Ok(None);
            }
            let f = fields(&raw)?;
            let Some(stats) = data(&f, 9) else {
                return Ok(None);
            };
            let stats = fields(stats)?;
            let numeric = number(&stats, 1);
            if !models.contains_key(&index) && external_numeric.contains(&numeric) {
                return Ok(None);
            }
            let end = stamp(&f, 8)?.max(stamp(&f, 7)?);
            if status != 3 && end == 0 {
                return Ok(None);
            }
            let tokens = Tokens {
                input: number(&stats, 2),
                output: number(&stats, 3),
                cache_read: number(&stats, 5),
                cache_write: number(&stats, 4),
                reasoning: number(&stats, 9),
            };
            if tokens.total() == 0 {
                return Ok(None);
            }
            ensure!(
                tokens.reasoning <= tokens.output,
                "Antigravity 推理 Token 口径无效"
            );
            let start = stamp(&f, 1)?;
            ensure!(start > 0 && end >= start, "Antigravity 调用时间范围缺失");
            let identity = identities.get(&numeric).and_then(unique_identity);
            let model = match (models.get(&index), identity) {
                (Some(alias), Some(full)) if full.starts_with(alias.as_str()) => full,
                (Some(model), _) => model.clone(),
                (None, Some(model)) => model,
                (None, None) => format!("antigravity-unknown-{numeric}"),
            };
            let request = text(&stats, 7).or_else(|| text(&stats, 11));
            let inheritance = request.as_ref().map(|id| UsageInheritance {
                origin: format!("request:{id}:{start}:{end}"),
                inherited: false,
            });
            let id = request.unwrap_or_else(|| format!("step:{index}"));
            let mut timing = crate::usage::request_timing(
                stamp_ms(&f, 1)?,
                stamp_ms(&f, 8)?.max(stamp_ms(&f, 7)?),
                "antigravity-request-v1",
                format!("{session}:{id}"),
            );
            if let Some(t) = &mut timing
                && let Some(&(wait, stream)) = generated.clocks.get(&id)
            {
                t.ttft_ms = wait;
                t.stream_ms = stream;
            }
            Ok(Some(
                json!({"id":id,"sessionId":session,"timestamp":end,"timestampMs":stamp_ms(&f, 8)?.max(stamp_ms(&f, 7)?),"intervalStart":start,
                "intervalEvidence":"antigravity-step-v1","requestTiming":timing,"model":model,"tokens":tokens,"inheritance":inheritance}),
            ))
        })();
        match event {
            Ok(Some(event)) => {
                if unknown_model(event["model"].as_str().unwrap_or("")) {
                    result.issues.push(json!({"step":index,"code":"unknownModel","message":"模型身份未知；已保留 Token，暂不计价"}));
                }
                result.events.push(event);
            }
            Ok(None) => {}
            Err(error) => result
                .issues
                .push(json!({"step":index,"code":"invalidRecord","message":error.to_string()})),
        }
    }
    Ok(result)
}
pub fn scan(store: &Store, settings: &Settings, source: &Source) -> Result<Value> {
    scan_mode(store, settings, source, false)
}

pub(crate) fn rescan(store: &Store, settings: &Settings, source: &Source) -> Result<Value> {
    scan_mode(store, settings, source, true)
}

fn collect_db_files(
    dir: &Path,
    account_id: Option<String>,
    out: &mut Vec<(PathBuf, Option<String>)>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.file_type().is_ok_and(|t| t.is_file())
                && e.path().extension().is_some_and(|s| s == "db")
        })
        .map(|e| e.path())
        .collect();
    paths.sort();
    for path in paths {
        out.push((path, account_id.clone()));
    }
}

fn account_for_agy_profile(
    settings: &Settings,
    source: &Source,
    agy_root: &Path,
    profile_id: &str,
) -> Option<String> {
    if let Some(home_id) = source.agy_home_id.as_deref() {
        let reference = format!("{home_id}:{profile_id}");
        if let Some(account) = settings
            .accounts
            .iter()
            .find(|a| a.provider == "antigravity" && a.has_profile(&reference))
        {
            return Some(account.id.clone());
        }
    }
    if let Ok(profile) = crate::agy_auth::files::profile(agy_root, profile_id)
        && let Some(account) = settings.accounts.iter().find(|a| {
            a.provider == "antigravity"
                && a.identity_key.as_deref() == Some(profile.identity.key.as_str())
        })
    {
        return Some(account.id.clone());
    }
    None
}

fn is_primary_local_agy_source(settings: &Settings, source: &Source, agy_root: &Path) -> bool {
    if source.host_id.is_some() {
        return false;
    }
    let default_cli = crate::store::home().join(".gemini/antigravity-cli");
    if agy_root == default_cli {
        return true;
    }
    let has_default_cli = settings.sources.iter().any(|s| {
        s.host_id.is_none()
            && crate::providers::antigravity(&s.provider)
            && settings.source_enabled(s)
            && expand(&crate::agy_auth::files::home_path(&s.path)) == default_cli
    });
    if has_default_cli {
        return false;
    }
    settings
        .sources
        .iter()
        .find(|s| {
            s.host_id.is_none()
                && crate::providers::antigravity(&s.provider)
                && settings.source_enabled(s)
        })
        .is_none_or(|first| first.id == source.id)
}

fn scan_mode(store: &Store, settings: &Settings, source: &Source, full: bool) -> Result<Value> {
    let root = expand(&source.path);
    let dir = directory(&root).context("Antigravity 会话目录不存在")?;
    let mut paths: Vec<(PathBuf, Option<String>)> = Vec::new();
    collect_db_files(&dir, None, &mut paths);
    if source.host_id.is_none() {
        let agy_root = if root.file_name().is_some_and(|s| s == "conversations") {
            root.parent().unwrap_or(&root).to_path_buf()
        } else {
            root.clone()
        };
        let runtime_dir = agy_root.join(".aieyes/runtime");
        if let Ok(profiles) = std::fs::read_dir(&runtime_dir) {
            let mut profile_dirs: Vec<PathBuf> = profiles
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.path())
                .collect();
            profile_dirs.sort();
            for profile_dir in profile_dirs {
                let profile_id = profile_dir
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                let account_id = account_for_agy_profile(settings, source, &agy_root, profile_id);
                for rel in [
                    "orchestrator/.gemini/antigravity-cli/conversations",
                    "orchestrator-desktop/.gemini/antigravity-aieyes/conversations",
                ] {
                    let sub = profile_dir.join(rel);
                    if sub.is_dir() {
                        collect_db_files(&sub, account_id.clone(), &mut paths);
                    }
                }
            }
        }
        if is_primary_local_agy_source(settings, source, &agy_root) {
            let desktop_dir = store.root.join("agy-orchestrator/desktop");
            if let Ok(entries) = std::fs::read_dir(&desktop_dir) {
                let mut homes: Vec<PathBuf> = entries
                    .filter_map(|e| e.ok())
                    .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                    .map(|e| e.path())
                    .collect();
                homes.sort();
                for entry in homes {
                    let conv = entry.join("home/.gemini/antigravity-aieyes/conversations");
                    if conv.is_dir() {
                        collect_db_files(&conv, None, &mut paths);
                    }
                }
            }
        }
    }
    let prices = store.prices()?;
    let mut count = 0;
    let mut read_bytes = 0;
    let mut issues = Vec::new();
    let mut failed_files = 0;
    for (path, profile_account) in &paths {
        let signature = format!(
            "antigravity-v7:{}:{}:{}:",
            settings.precise_counting,
            settings.counting_generation,
            profile_account.as_deref().unwrap_or("")
        ) + &[
            path.clone(),
            PathBuf::from(format!("{}-wal", path.display())),
        ]
        .iter()
        .map(|p| {
            std::fs::metadata(p)
                .ok()
                .map(|m| {
                    format!(
                        "{}:{}",
                        m.len(),
                        m.modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|t| t.as_nanos())
                            .unwrap_or(0)
                    )
                })
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(":");
        let key = path.to_string_lossy();
        if !full
            && store
                .cursor(&source.id, &key)?
                .is_some_and(|(s, _, _)| s == signature)
        {
            continue;
        }
        let read = match read_database_detailed(path) {
            Ok(read) => read,
            Err(error) => {
                failed_files += 1;
                issues.push(json!({"path":path.file_name().unwrap_or_default().to_string_lossy(),"code":"fileRead","message":error.to_string()}));
                continue;
            }
        };
        // Missing model identity is a pricing warning, not an unreadable record.
        // Committing its cursor prevents every incremental scan from replaying it.
        let clean = read
            .issues
            .iter()
            .all(|issue| issue["code"] == "unknownModel");
        for mut issue in read.issues {
            issue["path"] = json!(path.file_name().unwrap_or_default().to_string_lossy());
            issues.push(issue);
        }
        let tx = store.write_transaction()?;
        let current = crate::import::current_settings(store, settings, source)?;
        let settings = &current;
        let effective_source = if let Some(account_id) = profile_account {
            let mut s = source.clone();
            s.account_id = account_id.clone();
            s
        } else {
            source.clone()
        };
        for row in read.events {
            read_bytes += serde_json::to_vec(&row)?.len();
            if let Some(event) = usage::parse(&effective_source, &mut ParseState::default(), &row)
                && store.put_event(&event, &prices, settings)?
            {
                count += 1;
            }
        }
        if clean {
            store.set_cursor(&source.id, &key, &signature, 0, &ParseState::default())?;
        }
        tx.commit()?;
    }
    let mut status = json!({"updatedAt":now(),"newEvents":count,"files":paths.len(),"readBytes":read_bytes,
        "partial":issues.iter().any(|issue| issue["code"] != "unknownModel"),"issues":issues,"failedFiles":failed_files});
    if failed_files > 0 && failed_files == paths.len() {
        status.as_object_mut().unwrap().remove("updatedAt");
        status["error"] = json!(format!(
            "Antigravity 会话文件读取失败：{}",
            issues
                .iter()
                .take(3)
                .map(|issue| format!(
                    "{} · {}",
                    issue["path"].as_str().unwrap_or(""),
                    issue["message"].as_str().unwrap_or("")
                ))
                .collect::<Vec<_>>()
                .join("；")
        ));
        status["failedAt"] = json!(now());
    }
    let tx = store.write_transaction()?;
    crate::import::current_settings(store, settings, source)?;
    store.source_status(&source.id, &status)?;
    tx.commit()?;
    if source.host_id.is_none() {
        let agy_root = if root.file_name().is_some_and(|s| s == "conversations") {
            root.parent().unwrap_or(&root).to_path_buf()
        } else {
            root.clone()
        };
        if is_primary_local_agy_source(settings, source, &agy_root) {
            let _ = crate::agy_orchestrator::usage::scan(store, settings, full);
        }
    }
    store.repair_history_estimates()?;
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protobuf_rejects_truncation_and_overflow() {
        for bytes in [
            &[10, 8, 1][..],
            &[8, 255, 255, 255, 255, 255, 255, 255, 255, 255, 2],
            &[0],
            &[15],
        ] {
            assert!(fields(bytes).is_err());
        }
    }
    #[test]
    fn only_native_final_effort_suffixes_share_a_model() {
        for effort in EFFORTS {
            let name = format!("vendor/claude-opus-5-5-{effort}");
            assert_eq!(
                split_effort(&name),
                ("vendor/claude-opus-5-5", Some(*effort))
            );
            assert_eq!(
                crate::providers::model_key("agy", &name),
                "vendor/claude-opus-5-5"
            );
            assert_eq!(crate::providers::model_key("claude", &name), name);
        }
        for name in [
            "-low",
            "vendor/-high",
            "gemini-4-neon-n",
            "gemini-4-argon-trial",
            "claude-thinking",
            "m-high-preview",
            "m-ultra",
            "m-minimal",
            "m-default",
            "antigravity-unknown-123",
        ] {
            assert_eq!(split_effort(name), (name, None));
        }
        assert_eq!(split_effort("model-low-high"), ("model-low", Some("high")));
        assert_eq!(
            unique_identity(&["a-low".into(), "b-high".into()].into()),
            None
        );
    }
    #[test]
    fn groups_are_explicit() {
        assert_eq!(group_for_model("google/gemini-3.8-flash-n"), Some("gemini"));
        assert_eq!(
            group_for_model("anthropic/claude-sonnet-4"),
            Some("claude-gpt")
        );
        assert_eq!(group_for_model("gpt-5"), Some("claude-gpt"));
        assert_eq!(group_for_model("unknown"), None);
    }
}
