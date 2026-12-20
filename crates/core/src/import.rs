use crate::{
    models::*,
    store::{Store, expand},
    usage,
};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

/// Recheck after a source-lock wait and inside each committing transaction.
/// Pausing or rebinding a device must not let an old reader commit another batch.
pub(crate) fn current_settings(
    store: &Store,
    expected: &Settings,
    source: &Source,
) -> Result<Settings> {
    crate::operations::check()?;
    let settings = store.settings()?;
    let current = settings
        .sources
        .iter()
        .find(|s| s.id == source.id && settings.source_enabled(s))
        .context("来源已暂停、移除或机器未绑定，同步已停止")?;
    anyhow::ensure!(
        current.provider == source.provider
            && current.path == source.path
            && current.account_id == source.account_id
            && current.codex_home_id == source.codex_home_id
            && current.agy_home_id == source.agy_home_id
            && current.host_id == source.host_id
            && current.machine_binding == source.machine_binding,
        "来源配置已改变，同步已停止"
    );
    anyhow::ensure!(
        settings.precise_counting == expected.precise_counting
            && (expected.counting_generation == 0
                || settings.counting_generation == expected.counting_generation),
        "计数设置已改变，下次同步将按新设置重新计数"
    );
    if let Some(id) = &source.host_id {
        let old = expected
            .hosts
            .iter()
            .find(|h| &h.id == id)
            .context("原机器配置缺失")?;
        let new = settings
            .hosts
            .iter()
            .find(|h| &h.id == id)
            .context("机器已移除")?;
        anyhow::ensure!(
            (
                &old.target,
                old.port,
                &old.username,
                &old.shell,
                &old.pre_command,
                &old.identity_file
            ) == (
                &new.target,
                new.port,
                &new.username,
                &new.shell,
                &new.pre_command,
                &new.identity_file
            ),
            "机器配置已改变，同步已停止"
        );
    }
    Ok(settings)
}

pub fn paths(source: &Source) -> Result<Vec<PathBuf>> {
    let mut root = expand(&source.path);
    anyhow::ensure!(root.exists(), "数据目录不存在");
    if source.provider == "workbuddy" && root.file_name().is_some_and(|n| n == "workbuddy.db") {
        root = root
            .parent()
            .context("WorkBuddy 数据目录无效")?
            .to_path_buf();
    }
    if root.is_file() {
        if source.provider == "cursor" && cursor_private_history(&root) {
            return Ok(Vec::new());
        }
        return Ok(vec![root]);
    }
    let grok_native = source.provider == "grok" && root.join("sessions").is_dir();
    let cursor_native = source.provider == "cursor"
        && (root.file_name().is_some_and(|name| name == ".cursor")
            || cursor_private_history(&root));
    let roots = match source.provider.as_str() {
        "codex"
            if (source.codex_home_id.is_some()
                || root.file_name().is_some_and(|p| p == ".codex")
                || [
                    "sessions",
                    "archived_sessions",
                    "auth.json",
                    "config.toml",
                    ".aieyes",
                ]
                .iter()
                .any(|p| root.join(p).exists()))
                && !root
                    .file_name()
                    .is_some_and(|p| p == "sessions" || p == "archived_sessions") =>
        {
            ["sessions", "archived_sessions"]
                .iter()
                .map(|p| root.join(p))
                .filter(|p| p.exists())
                .collect()
        }
        "workbuddy" if root.join("workbuddy.db").exists() => vec![root.join("projects")]
            .into_iter()
            .filter(|p| p.is_dir())
            .collect(),
        "claude" | "codebuddy" | "workbuddy" | "qoder" | "qoder-cn"
            if root.join("projects").exists() =>
        {
            vec![root.join("projects")]
        }
        "kimi" | "grok" | "pi" | "omp" if root.join("sessions").exists() => {
            vec![root.join("sessions")]
        }
        "copilot" if root.join("session-state").exists() => {
            vec![root.join("session-state")]
        }
        _ => vec![root],
    };
    let mut files = Vec::new();
    for dir in roots {
        for entry in walkdir::WalkDir::new(dir)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                e.file_name() != ".aieyes"
                    && (!cursor_native
                        || e.depth() != 1
                        || !["chats", "acp-sessions", "projects"]
                            .iter()
                            .any(|name| e.file_name() == *name))
            })
        {
            let e = entry.context("读取数据目录失败")?;
            if e.file_type().is_file()
                && e.path().extension().is_some_and(|s| s == "jsonl")
                && (source.provider != "kimi" || e.file_name() == "wire.jsonl")
                && (source.provider != "copilot" || e.file_name() == "events.jsonl")
                && (!grok_native || e.file_name() == "updates.jsonl")
            {
                files.push(e.path().to_path_buf());
            }
        }
    }
    files.sort();
    Ok(files)
}

pub fn scan(store: &Store, settings: &Settings, source: &Source) -> Result<Value> {
    scan_mode(store, settings, source, false)
}

/// Explicitly replay available history without deleting stored usage or prices.
pub fn rescan(store: &Store, settings: &Settings, source: &Source) -> Result<Value> {
    scan_mode(store, settings, source, true)
}

fn scan_mode(store: &Store, settings: &Settings, source: &Source, full: bool) -> Result<Value> {
    let root = Path::new(store.db.path().context("数据目录不可用")?)
        .parent()
        .context("数据目录不可用")?;
    let _lock = crate::file_lock::history(root, &source.id)?;
    scan_locked(store, settings, source, full, None)
}

/// Prompt incremental import for a live session: never waits for another import of the same
/// source. `only` limits a JSONL source to the session's transcripts; cursors, de-duplication
/// and revisions are the regular ones. A partial file scan does not replace the source status.
pub(crate) fn scan_when_idle(
    store: &Store,
    settings: &Settings,
    source: &Source,
    only: Option<&[PathBuf]>,
) -> Result<Option<Value>> {
    let root = Path::new(store.db.path().context("数据目录不可用")?)
        .parent()
        .context("数据目录不可用")?;
    let Some(_lock) = crate::file_lock::try_history(root, &source.id)? else {
        return Ok(None);
    };
    scan_locked(store, settings, source, false, only).map(Some)
}

fn scan_locked(
    store: &Store,
    settings: &Settings,
    source: &Source,
    full: bool,
    only: Option<&[PathBuf]>,
) -> Result<Value> {
    let current = current_settings(store, settings, source)?;
    let settings = &current;
    crate::history_counting::prepare_source(store, settings, source)?;
    store.ensure_codex_evidence_scope(settings, source)?;
    if crate::providers::antigravity(&source.provider)
        && crate::antigravity::directory(&expand(&source.path)).is_some()
    {
        return if full {
            crate::antigravity::rescan(store, settings, source)
        } else {
            crate::antigravity::scan(store, settings, source)
        };
    }
    if source.provider == "zcode"
        && let Some(path) = crate::zcode::database(&source.path)
    {
        return if full {
            crate::zcode::rescan(store, settings, source, &path)
        } else {
            crate::zcode::scan(store, settings, source, &path)
        };
    }
    if crate::opencode::family(&source.provider)
        && let Some(path) = crate::opencode::database(&source.path)
    {
        return if full {
            crate::opencode::rescan(store, settings, source, &path)
        } else {
            crate::opencode::scan(store, settings, source, &path)
        };
    }
    // WorkBuddy's database has Credits and context occupancy. Request Tokens
    // live in projects/**/*.jsonl and must go through the same bounded importer.
    let workbuddy = if source.provider == "workbuddy" {
        Some(crate::workbuddy::scan(store, settings, source, full)?)
    } else {
        None
    };
    if source.provider == "codebuddy" && crate::codebuddy_ide::directory(&source.path).is_some() {
        return crate::codebuddy_ide::scan(store, settings, source, full);
    }
    if crate::task_history::applies(source) {
        return if full {
            crate::task_history::rescan(store, settings, source)
        } else {
            crate::task_history::scan(store, settings, source)
        };
    }
    if source.provider == "deepseek-harness" {
        return crate::native_agents::scan_dsh(store, settings, source, full);
    }
    if crate::qoder_family::is_qoder(&source.provider)
        && let Some(path) = crate::qoder_desktop::database(&source.path)
    {
        return crate::qoder_desktop::scan(store, settings, source, &path, full);
    }
    let prices = store.prices()?;
    let files = paths(source)?;
    if source.provider == "codex" {
        store.prepare_history_corrections()?;
    }
    let mut history = if source.provider == "codex" {
        Some(crate::codex_history::Resolver::new(source, &files))
    } else {
        None
    };
    let mut count = 0;
    let mut malformed = 0;
    let mut read_bytes = 0;
    let mut missing_history = 0;
    let mut history_issues = Vec::new();
    let mut file_issues = Vec::new();
    // Live transcript keys may be canonicalized; compare the same file identity.
    let only: Option<Vec<PathBuf>> = only.map(|paths| {
        paths
            .iter()
            .map(|p| dunce::canonicalize(p).unwrap_or_else(|_| p.clone()))
            .collect()
    });
    for path in files.iter().filter(|path| {
        only.as_ref().is_none_or(|only| {
            let path = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
            only.contains(&path)
        })
    }) {
        let scanned = scan_file(
            store,
            settings,
            source,
            path,
            &prices,
            full,
            history.as_mut(),
        );
        let (n, b, m, missing, error) = match scanned {
            Ok(report) => report,
            Err(error) if error.downcast_ref::<std::io::Error>().is_some() => {
                current_settings(store, settings, source)?;
                (0, 0, 0, 0, Some(error.to_string()))
            }
            Err(error) => return Err(error),
        };
        if let Some(error) = error {
            file_issues.push(json!({"code":"fileRead","path":path.file_name().unwrap_or_default().to_string_lossy(),"message":error}));
        }
        count += n;
        read_bytes += b;
        missing_history += missing;
        if missing > 0
            && history_issues.len() < 128
            && let Some((_, _, state)) = store.cursor(&source.id, &path.to_string_lossy())?
            && let Some(h) = state.inherited_history
        {
            history_issues.push(json!({"code":"missingHistoryBase","path":path.file_name().unwrap_or_default().to_string_lossy(),"message":h.issue,"reason":h.issue_code,"parentRolloutId":h.parent_thread,"endByteOffset":h.end_byte_offset}));
        }
        malformed += m;
    }
    let mut qoder_issues = Vec::new();
    if crate::qoder_family::is_qoder(&source.provider) {
        let report = crate::qoder_state::sync_local(store, settings, source, &prices)?;
        qoder_issues = report.issues;
    }
    let mut result = json!({"updatedAt":now(),"newEvents":count,"files":files.len(),"readBytes":read_bytes,"malformedLines":malformed});
    if let Some(native) = workbuddy {
        for field in ["newEvents", "files", "readBytes", "scannedRecords"] {
            result[field] =
                json!(result[field].as_u64().unwrap_or(0) + native[field].as_u64().unwrap_or(0));
        }
        result["format"] = json!("workbuddy-native");
    }
    if malformed > 0 {
        file_issues.push(json!({"code":"invalidRecord","message":format!("{malformed} 行记录或用量格式无效，已保留其他历史并保留失败位置供重试。") }));
    }
    if !file_issues.is_empty() {
        result["partial"] = json!(true);
        result["issues"] = json!(file_issues);
    }
    if missing_history > 0 {
        result["missingHistoryBases"] = json!(missing_history);
        result["forkHistoryIssues"] = json!(history_issues);
    }
    if source.provider == "cursor" && cursor_private_history(&expand(&source.path)) {
        result["partial"] = json!(true);
        let issues = result
            .as_object_mut()
            .unwrap()
            .entry("issues")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .unwrap();
        issues.push(json!({"code":"unsupportedNativeHistory","message":"Cursor 私有会话库的请求 Token 暂未接入；仅导入标准 JSONL，上下文占用不计入累计用量。"}));
    }
    if !qoder_issues.is_empty() {
        result["partial"] = json!(true);
        result
            .as_object_mut()
            .unwrap()
            .entry("issues")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .unwrap()
            .extend(qoder_issues);
    }
    if only.is_some() {
        if count > 0 {
            store.repair_history_estimates()?;
        }
        return Ok(result);
    }
    let tx = store.write_transaction()?;
    current_settings(store, settings, source)?;
    store.source_status(&source.id, &result)?;
    tx.commit()?;
    store.repair_history_estimates()?;
    Ok(result)
}

fn cursor_private_history(root: &Path) -> bool {
    if root.is_file() {
        return root
            .extension()
            .is_some_and(|ext| ext == "db" || ext == "vscdb");
    }
    let cli = [root.join("chats"), root.join("acp-sessions")]
        .into_iter()
        .any(|dir| {
            walkdir::WalkDir::new(dir)
                .follow_links(false)
                .max_depth(3)
                .into_iter()
                .filter_map(|e| e.ok())
                .any(|e| e.file_type().is_file() && e.file_name() == "store.db")
        });
    cli || walkdir::WalkDir::new(root.join("projects"))
        .follow_links(false)
        .max_depth(3)
        .into_iter()
        .filter_map(|e| e.ok())
        .any(|e| e.file_type().is_dir() && e.file_name() == "agent-transcripts")
}

fn content_digest(reader: &mut (impl Read + Seek), len: u64, provider: &str) -> Result<String> {
    use sha2::{Digest, Sha256};
    reader.seek(SeekFrom::Start(0))?;
    let mut start = 0;
    if provider == "omp" && len >= 256 {
        let mut slot = [0; 256];
        reader.read_exact(&mut slot)?;
        if slot.last() == Some(&b'\n')
            && serde_json::from_slice::<Value>(&slot).is_ok_and(|v| v["type"] == "title")
        {
            start = 256;
        }
    }
    reader.seek(SeekFrom::Start(start))?;
    let mut input = reader.take(len - start);
    let mut digest = Sha256::new();
    let mut chunk = [0; 65536];
    loop {
        let n = input.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        digest.update(&chunk[..n]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn anchor(reader: &mut (impl Read + Seek), offset: u64) -> Result<String> {
    reader.seek(SeekFrom::Start(offset.saturating_sub(128)))?;
    let mut bytes = vec![0; offset.min(128) as usize];
    reader.read_exact(&mut bytes)?;
    use sha2::{Digest, Sha256};
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn scan_file(
    store: &Store,
    settings: &Settings,
    source: &Source,
    path: &Path,
    prices: &[ModelPrice],
    full: bool,
    mut history: Option<&mut crate::codex_history::Resolver>,
) -> Result<(u64, u64, u64, u64, Option<String>)> {
    let file = File::open(path).context("打开记录失败")?;
    let meta = file.metadata()?;
    let len = meta.len();
    let identity = crate::native_agents::file_identity(&file)?;
    let modified = format!("{:?}", meta.modified()?);
    let mut reader = BufReader::new(file);
    // A fixed prefix is stable as a file grows. Tiny files are rescanned on the next pass.
    let signature = if source.provider == "omp" {
        crate::pi_history::signature(&mut reader, len)?
    } else {
        let mut prefix = vec![0u8; len.min(128) as usize];
        reader.read_exact(&mut prefix)?;
        hash(&String::from_utf8_lossy(&prefix))
    };
    let key = path.to_string_lossy();
    let saved_cursor = store.cursor(&source.id, &key)?;
    let saved_models = saved_cursor
        .as_ref()
        .and_then(|(_, _, p)| p.qoder_model_context.as_ref())
        .cloned()
        .unwrap_or_default();
    let mut cursor = if full { None } else { saved_cursor };
    let valid_file = if let Some((_, offset, state)) = &cursor {
        if let Some(saved) = &state.file_checkpoint {
            saved.identity == identity
                && *offset <= len
                && saved.anchor == anchor(&mut reader, *offset)?
                && (saved.size != len
                    || saved.modified == modified
                    || (!saved.content.is_empty()
                        && saved.content == content_digest(&mut reader, len, &source.provider)?))
        } else {
            false
        }
    } else {
        false
    };
    if !valid_file {
        cursor = None;
    }
    let qoder_context = crate::qoder_family::is_qoder(&source.provider)
        .then(|| crate::qoder_models::load(source, path, &saved_models, settings, prices));
    let model_metadata_changed = qoder_context.as_ref().is_some_and(|next| {
        cursor
            .as_ref()
            .and_then(|(_, _, p)| p.qoder_model_context.as_ref())
            .map(|c| c.fingerprint())
            != Some(next.fingerprint())
    });
    let parent_changed = cursor
        .as_ref()
        .and_then(|(_, _, state)| state.inherited_history.as_ref())
        .is_some_and(|old| {
            history.as_deref_mut().is_some_and(|r| {
                let fresh = r.refresh(old);
                fresh.proof != old.proof
                    || fresh.tokens != old.tokens
                    || fresh.issue != old.issue
                    || fresh.issue_code != old.issue_code
                    || fresh.originator != old.originator
            })
        });
    let (offset, mut state) = match cursor {
        Some((s, o, p))
            if s == signature
                && o <= len
                && p.parser_version == usage::parser_version(&source.provider)
                && p.precise_counting == Some(settings.precise_counting)
                && p.counting_generation == settings.counting_generation
                && !model_metadata_changed
                && !parent_changed =>
        {
            (o, p)
        }
        _ => (
            0,
            ParseState {
                session_id: if matches!(source.provider.as_str(), "kimi" | "copilot") {
                    crate::native_agents::session_id(path)
                } else {
                    format!("{}:{}", source.id, hash(&key))
                },
                parser_version: usage::parser_version(&source.provider),
                precise_counting: Some(settings.precise_counting),
                counting_generation: settings.counting_generation,
                inherited_prefix_end: if source.provider == "kimi" {
                    crate::native_agents::kimi_fork_offset(path)?
                } else {
                    0
                },
                ..Default::default()
            },
        ),
    };
    let metadata_updated = state.qoder_model_context != qoder_context;
    state.qoder_model_context = qoder_context;
    if offset == len {
        if let Some(saved) = &mut state.file_checkpoint
            && (saved.modified != modified || metadata_updated)
        {
            saved.modified = modified;
            let tx = store.write_transaction()?;
            current_settings(store, settings, source)?;
            store.set_cursor(&source.id, &key, &signature, offset, &state)?;
            tx.commit()?;
        }
        return Ok((
            0,
            0,
            0,
            u64::from(
                settings.precise_counting
                    && state
                        .inherited_history
                        .as_ref()
                        .is_some_and(|h| h.tokens.is_none()),
            ),
            None,
        ));
    }
    reader.seek(SeekFrom::Start(offset))?;
    let mut pos = offset;
    let mut inserted = 0;
    let mut malformed = 0;
    let mut eof = false;
    let mut read_error = None;
    let mut retry: Option<(u64, ParseState)> = None;
    while !eof {
        crate::operations::check()?;
        // Read and parse a bounded batch before taking SQLite's writer lock.
        let mut rows: Vec<(u64, std::result::Result<Value, ()>)> = Vec::new();
        let mut bytes = 0u64;
        while rows.len() < 256 && bytes < 1024 * 1024 {
            match crate::jsonl::read_line(
                &mut reader,
                crate::jsonl::Mode::History,
                &source.provider,
                None,
                None,
            ) {
                Ok(crate::jsonl::LineRecord::Eof | crate::jsonl::LineRecord::Incomplete { .. }) => {
                    eof = true;
                    break;
                }
                Ok(crate::jsonl::LineRecord::Oversized) => {
                    read_error = Some("记录行超过 16 MiB，已保留失败位置供重试".into());
                    eof = true;
                    break;
                }
                Ok(crate::jsonl::LineRecord::Complete {
                    bytes: n,
                    parsed: Err(crate::jsonl::LineError::MetadataTooLarge),
                }) => {
                    let _ = n;
                    read_error = Some("记录行超过 16 MiB，已保留失败位置供重试".into());
                    eof = true;
                    break;
                }
                Ok(crate::jsonl::LineRecord::Complete { bytes: n, parsed }) => {
                    bytes += n;
                    rows.push((n, parsed.map_err(|_| ())));
                }
                Err(error) => {
                    read_error = Some(error.to_string());
                    eof = true;
                    break;
                }
            }
        }
        if rows.is_empty() {
            break;
        }
        let content = if source.provider == "omp" && pos + bytes == len {
            let digest = content_digest(&mut reader, len, &source.provider)?;
            reader.seek(SeekFrom::Start(pos + bytes))?;
            digest
        } else {
            String::new()
        };
        let tx = store.write_transaction()?;
        let current = current_settings(store, settings, source)?;
        let settings = &current;
        let mut row_offset = pos;
        for (line_len, parsed_row) in rows {
            let start = row_offset;
            row_offset += line_len;
            let before = state.clone();
            match parsed_row {
                Ok(v) => {
                    if source.provider == "kimi" {
                        state.inherited_usage = row_offset <= state.inherited_prefix_end;
                    }
                    if crate::native_agents::invalid_usage(&source.provider, &v) {
                        malformed += 1;
                        retry.get_or_insert((start, before));
                    }
                    if let Some(events) = crate::native_agents::batch_events(source, &mut state, &v)
                    {
                        for event in events {
                            if store.put_event(&event, prices, settings)? {
                                inserted += 1;
                            }
                        }
                        continue;
                    }
                    let baseline = history.as_deref_mut().and_then(|r| r.metadata(&v));
                    let parsed = usage::parse(source, &mut state, &v);
                    if source.provider == "codex" {
                        crate::model_health::observe(&store.db, &mut state, &v)?;
                    }
                    store.record_codex_history(source, &state, &v, parsed.as_ref())?;
                    if state.first_inherited_count
                        && let Some(baseline) = baseline
                    {
                        crate::codex_history::seed(&mut state, baseline);
                    }
                    let changed = if let Some(correction) = state.counter_correction.take() {
                        store.put_counter_correction(&correction, prices, settings)?
                            && correction.event.tokens.total() > 0
                    } else if let Some(e) = parsed {
                        if matches!(source.provider.as_str(), "pi" | "omp") {
                            crate::pi_history::put(store, &e, &state, prices, settings)?
                        } else if matches!(source.provider.as_str(), "codex" | "copilot") {
                            store.put_event_inner(
                                &e,
                                prices,
                                settings,
                                None,
                                Some((&mut state, &v)),
                            )?
                        } else {
                            store.put_event(&e, prices, settings)?
                        }
                    } else {
                        false
                    };
                    if changed {
                        inserted += 1;
                    }
                    if source.provider == "codex"
                        && settings.quota_enabled(source)
                        && v["payload"]["type"] == "token_count"
                        && v["payload"]["rate_limits"].is_object()
                        && let Some(stamp) = timestamp(&v["timestamp"])
                    {
                        store.quota(&usage::codex_quota(
                            source,
                            &v["payload"]["rate_limits"],
                            stamp,
                            "log",
                        ))?;
                    }
                }
                Err(_) => {
                    malformed += 1;
                    retry.get_or_insert((start, before));
                }
            }
        }
        pos += bytes;
        let (saved_pos, mut saved_state) = retry.clone().unwrap_or((pos, state.clone()));
        saved_state.file_checkpoint = Some(FileCheckpoint {
            identity: identity.clone(),
            anchor: anchor(&mut reader, saved_pos)?,
            size: len,
            modified: modified.clone(),
            content,
        });
        reader.seek(SeekFrom::Start(pos))?;
        store.set_cursor(&source.id, &key, &signature, saved_pos, &saved_state)?;
        tx.commit()?;
    }
    Ok((
        inserted,
        pos - offset,
        malformed,
        u64::from(
            settings.precise_counting
                && state
                    .inherited_history
                    .as_ref()
                    .is_some_and(|h| h.tokens.is_none()),
        ),
        read_error,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn failed_later_batch_keeps_committed_cursor_and_full_replay_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(&root.path().join("db")).unwrap();
        let path = root.path().join("history.jsonl");
        let source = Source {
            id: "s".into(),
            account_id: "a".into(),
            provider: "custom".into(),
            path: path.to_string_lossy().into(),
            ..Default::default()
        };
        let settings = Settings {
            sources: vec![source.clone()],
            ..Default::default()
        };
        store.save_settings(&settings).unwrap();
        let lines: Vec<_> = (0..600).map(|i| format!("{}\n", json!({"id":format!("event-{i}"),"sessionId":"session","timestamp":now(),"model":"fixture","tokens":{"input":10}}))).collect();
        std::fs::write(&path, lines.concat()).unwrap();
        store.db.execute_batch("CREATE TRIGGER fail_later BEFORE UPDATE ON files BEGIN SELECT RAISE(ABORT,'fixture batch failure'); END;").unwrap();
        assert!(rescan(&store, &settings, &source).is_err());
        assert_eq!(
            store.dashboard(&Filter::default()).unwrap().summary.total,
            2560
        );
        let cursor = store
            .cursor(&source.id, &path.to_string_lossy())
            .unwrap()
            .unwrap();
        assert_eq!(
            cursor.1,
            lines[..256].iter().map(|s| s.len() as u64).sum::<u64>()
        );
        store.db.execute_batch("DROP TRIGGER fail_later").unwrap();
        for _ in 0..2 {
            rescan(&store, &settings, &source).unwrap();
        }
        assert_eq!(
            store.dashboard(&Filter::default()).unwrap().summary.total,
            6000
        );
        assert_eq!(
            store
                .cursor(&source.id, &path.to_string_lossy())
                .unwrap()
                .unwrap()
                .1,
            lines.concat().len() as u64
        );
    }
    #[test]
    fn incomplete_lines_and_reimports() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(&temp.path().join("db")).unwrap();
        let path = temp.path().join("a.jsonl");
        let source = Source {
            id: "s".into(),
            account_id: "a".into(),
            provider: "custom".into(),
            path: path.to_string_lossy().into(),
            ..Default::default()
        };
        let settings = Settings {
            sources: vec![source.clone()],
            ..Default::default()
        };
        store.save_settings(&settings).unwrap();
        let record=json!({"id":"event-1","sessionId":"session","model":"test","timestamp":now(),"tokens":{"input":100,"output":25}}).to_string();
        std::fs::write(&path, &record).unwrap();
        scan(&store, &settings, &source).unwrap();
        assert_eq!(
            store.dashboard(&Filter::default()).unwrap().summary.total,
            0
        );
        writeln!(
            std::fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .unwrap()
        )
        .unwrap();
        scan(&store, &settings, &source).unwrap();
        assert_eq!(
            store.dashboard(&Filter::default()).unwrap().summary.total,
            125
        );
        scan(&store, &settings, &source).unwrap();
        assert_eq!(
            store.dashboard(&Filter::default()).unwrap().summary.total,
            125
        );
    }
}
