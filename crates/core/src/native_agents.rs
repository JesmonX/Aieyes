//! Read-only statistics from native client logs. Never retain message content.
use crate::{models::*, usage};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

pub(crate) fn file_identity(file: &std::fs::File) -> std::io::Result<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok(format!("{}:{}", meta.dev(), meta.ino()))
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(format!(
            "{}:{}:{}",
            info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
        ))
    }
    #[cfg(not(any(unix, windows)))]
    {
        Ok(format!("{:?}", file.metadata()?.created()?))
    }
}

/// Distinguish a present but invalid measurement from a record which has not
/// settled yet. Zero counters are valid; they are not an unreadable request.
pub(crate) fn invalid_usage(provider: &str, row: &Value) -> bool {
    if matches!(provider, "codebuddy" | "workbuddy") {
        let p = &row["providerData"];
        let settled = row["status"].as_str().is_none_or(|s| s == "completed");
        return settled
            && (!p["rawUsage"].is_null() || !p["usage"].is_null())
            && ["function_call", "model-usage", "message"]
                .iter()
                .any(|t| row["type"] == *t)
            && codebuddy_tokens(&p["rawUsage"]).is_none()
            && codebuddy_tokens(&p["usage"]).is_none()
            && !(p["rawUsage"]["credit"].is_number()
                && p["rawUsage"].as_object().is_some_and(|u| u.len() == 1));
    }
    if provider == "grok"
        && row["method"] == "_x.ai/session/update"
        && row["params"]["update"]["sessionUpdate"] == "turn_completed"
    {
        let models = &row["params"]["update"]["usage"]["modelUsage"];
        return !models.is_null()
            && models
                .as_object()
                .is_none_or(|m| m.values().any(|u| grok_tokens(u).is_none()));
    }
    let (usage, fields): (&Value, &[&str]) = if provider == "kimi" && row["type"] == "usage.record"
    {
        (
            &row["usage"],
            &[
                "inputOther",
                "output",
                "inputCacheRead",
                "inputCacheCreation",
            ],
        )
    } else if matches!(provider, "pi" | "omp") {
        let data = if row["type"] == "message" {
            &row["message"]
        } else {
            row
        };
        if data["usage"].is_null() {
            return false;
        }
        let u = &data["usage"];
        let valid = || -> Option<()> {
            let count = |k: &str| u.get(k).map_or(Some(0), Value::as_u64);
            u["input"]
                .as_u64()?
                .checked_add(u["output"].as_u64()?)?
                .checked_add(count("cacheRead")?)?
                .checked_add(count("cacheWrite")?)?;
            (count("reasoning")? <= u["output"].as_u64()?).then_some(())
        };
        return valid().is_none();
    } else {
        return false;
    };
    fields
        .iter()
        .try_fold(0u64, |sum, k| sum.checked_add(usage[*k].as_u64()?))
        .is_none()
}

pub fn is_dsh_log(path: &Path) -> bool {
    matches!(
        path.file_name().and_then(|s| s.to_str()),
        Some("session.v4.jsonl" | "session.v4.jsonl.zstd" | "session.jsonl" | "session.jsonl.zstd")
    )
}

/// Zstd uses concatenated frames. Read complete lines with a bounded buffer;
/// a torn frame is an error and can be retried on the next scan.
pub fn read_dsh(path: &Path, mut consume: impl FnMut(Value) -> Result<()>) -> Result<()> {
    let file = std::fs::File::open(path)?;
    read_dsh_from(
        path,
        file,
        0,
        4,
        0,
        crate::jsonl::Mode::History,
        &mut consume,
    )
    .map(|_| ())
}

pub(crate) fn read_dsh_from(
    path: &Path,
    file: impl Read + 'static,
    offset: u64,
    mut version: u64,
    mut legacy_seed: u64,
    mode: crate::jsonl::Mode,
    mut consume: impl FnMut(Value) -> Result<()>,
) -> Result<(u64, u64, u64)> {
    let compressed = path.extension().is_some_and(|e| e == "zstd");
    let input: Box<dyn Read> = if path.extension().is_some_and(|e| e == "zstd") {
        Box::new(zstd::stream::read::Decoder::new(file)?)
    } else {
        Box::new(file)
    };
    let mut reader = BufReader::new(input);
    let mut first = offset == 0;
    let mut complete = 0;
    loop {
        crate::operations::check()?;
        let (n, mut row) =
            match crate::jsonl::read_line(&mut reader, mode, "deepseek-harness", None, None)? {
                crate::jsonl::LineRecord::Eof => break,
                crate::jsonl::LineRecord::Incomplete { .. } => {
                    // An actively appended plaintext tail is not a completed record.
                    ensure!(!compressed, "Harness 压缩流末尾记录尚未完成");
                    break;
                }
                crate::jsonl::LineRecord::Oversized => {
                    anyhow::bail!("Harness 单条记录过大");
                }
                crate::jsonl::LineRecord::Complete {
                    parsed: Err(crate::jsonl::LineError::MetadataTooLarge),
                    ..
                } => {
                    anyhow::bail!("Harness 单条记录过大");
                }
                crate::jsonl::LineRecord::Complete { bytes, parsed } => {
                    let row = parsed.map_err(|_| anyhow::anyhow!("Harness 记录格式无效"))?;
                    (bytes, row)
                }
            };
        complete += n;
        ensure!(row.is_object(), "Harness 记录应为对象");
        if first {
            version = row["version"].as_u64().context("Harness 会话版本无效")?;
            ensure!(
                row["type"] == "session" && matches!(version, 0 | 4),
                "不支持此 Harness 会话版本"
            );
            ensure!(
                row["id"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty() && id.len() <= 4096),
                "Harness 会话身份无效"
            );
            ensure!(
                crate::harness_history::generation(path) == Some(version),
                "Harness 文件名与会话版本不一致"
            );
            if version == 0 {
                legacy_seed = if row.get("seedLength").is_some() {
                    row["seedLength"].as_u64().context("Harness 继承边界无效")?
                } else {
                    0
                };
                row["isSeeded"] = json!(false);
            }
            first = false;
        } else {
            ensure!(row["type"] != "session", "Harness 流中出现重复会话头");
            if version == 0 && row["seq"].as_u64().is_some_and(|seq| seq < legacy_seed) {
                row["_aieyesInherited"] = json!(true);
            }
        }
        row["harnessVersion"] = json!(version);
        consume(row)?;
    }
    ensure!(!first, "Harness 会话尚未写入");
    Ok((version, legacy_seed, complete))
}

pub fn scan_dsh(
    store: &crate::store::Store,
    settings: &Settings,
    source: &Source,
    full: bool,
) -> Result<Value> {
    let root = crate::store::expand(&source.path);
    ensure!(root.exists(), "数据目录不存在");
    let (files, mut issues) = crate::harness_history::discover(&root)?;
    let prices = store.prices()?;
    let mut inserted = 0;
    let mut read_bytes = 0;
    for path in &files {
        match scan_dsh_file(store, settings, source, path, &prices, full) {
            Ok((events, bytes)) => {
                inserted += events;
                read_bytes += bytes;
            }
            Err(error) if error.downcast_ref::<rusqlite::Error>().is_none() => {
                crate::import::current_settings(store, settings, source)?;
                issues.push(json!({"path":path.file_name().unwrap_or_default().to_string_lossy(),"code":"fileRead","message":error.to_string()}));
            }
            Err(error) => return Err(error),
        }
    }
    let result = json!({"updatedAt":now(),"newEvents":inserted,"files":files.len(),"readBytes":read_bytes,"format":"harness-native","partial":!issues.is_empty(),"failedFiles":issues.len(),"issues":issues});
    let tx = store.write_transaction()?;
    crate::import::current_settings(store, settings, source)?;
    store.source_status(&source.id, &result)?;
    tx.commit()?;
    store.repair_history_estimates()?;
    Ok(result)
}

// Compressed stream chunks carry absolute time0 and inter-chunk deltas.
// Do not persist the text arrays or treat block-start headers as output.
fn harness_stream(data: &Value) -> Option<(u64, u64)> {
    let mut first = None;
    let mut last = 0;
    for part in data["stream"].as_array()? {
        if !matches!(
            part["type"].as_str(),
            Some("text-chunks" | "tool-call-chunks" | "reasoning-chunks")
        ) {
            continue;
        }
        let begin = part["time0"].as_u64()?;
        if begin < last {
            return None;
        }
        first.get_or_insert(begin);
        last = part["dt"]
            .as_array()?
            .iter()
            .try_fold(begin, |time, dt| time.checked_add(dt.as_u64()?))?;
    }
    Some((first?, last))
}

fn scan_dsh_file(
    store: &crate::store::Store,
    settings: &Settings,
    source: &Source,
    path: &Path,
    prices: &[ModelPrice],
    full: bool,
) -> Result<(u64, u64)> {
    let key = path.to_string_lossy();
    let before = crate::sessions::database_fingerprint(path);
    let prior = if full {
        None
    } else {
        store.cursor(&source.id, &key)?
    };
    if prior.as_ref().is_some_and(|(_, _, state)| {
        state.parser_version == usage::parser_version(&source.provider)
            && state.precise_counting == Some(settings.precise_counting)
            && state.counting_generation == settings.counting_generation
            && state
                .harness_checkpoint
                .as_ref()
                .is_some_and(|c| c.fingerprint == before)
    }) {
        return Ok((0, 0));
    }
    let mut file = std::fs::File::open(path)?;
    let meta = file.metadata()?;
    let size = meta.len();
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", meta.dev(), meta.ino())
    };
    #[cfg(not(unix))]
    let identity = format!("{:?}", meta.created());
    let signature = region_digest(&mut file, 0, size.min(128))?;
    let (offset, mut state) = match prior {
        Some((prefix, offset, state))
            if prefix == signature
                && offset <= size
                && state.parser_version == usage::parser_version(&source.provider)
                && state.precise_counting == Some(settings.precise_counting)
                && state.counting_generation == settings.counting_generation
                && state.harness_checkpoint.as_ref().is_some_and(|c| {
                    c.identity == identity
                        && size > c.size
                        && region_digest(&mut file, offset.saturating_sub(128), offset.min(128))
                            .is_ok_and(|anchor| anchor == c.anchor)
                }) =>
        {
            (offset, state)
        }
        _ => (
            0,
            ParseState {
                parser_version: usage::parser_version(&source.provider),
                precise_counting: Some(settings.precise_counting),
                counting_generation: settings.counting_generation,
                ..Default::default()
            },
        ),
    };
    let checkpoint = state.harness_checkpoint.clone().unwrap_or_default();
    let anchor = region_digest(&mut file, size.saturating_sub(128), size.min(128))?;
    file.seek(SeekFrom::Start(offset))?;
    // Decode and validate outside SQLite's writer lock. Only narrow metering
    // metadata is spooled; memory stays bounded even on the first large import.
    let mut spool = tempfile::spooled_tempfile(512 * 1024);
    let (version, seed, plain_bytes) = read_dsh_from(
        path,
        file.take(size - offset),
        offset,
        checkpoint.version,
        checkpoint.seed,
        crate::jsonl::Mode::History,
        |row| {
            let projection = match row["type"].as_str() {
                Some("session") => {
                    json!({"type":"session","id":row["id"],"harnessVersion":row["harnessVersion"],"isSeeded":row["isSeeded"]})
                }
                Some("session/end-seed") => json!({"type":"session/end-seed"}),
                Some("step/start") => {
                    json!({"type":"step/start","time":row["time"],"_aieyesInherited":row["_aieyesInherited"],"data":{"turn":row["data"]["turn"],"step":row["data"]["step"]}})
                }
                Some("assistant/message") => {
                    json!({"type":"assistant/message","_aieyesInherited":row["_aieyesInherited"],"harnessVersion":row["harnessVersion"],"seq":row["seq"],"time":row["time"],"data":{"streamBounds":harness_stream(&row["data"]),"turn":row["data"]["turn"],"step":row["data"]["step"],"message":{"source":{"model":row["data"]["message"]["source"]["model"]}},"usage":{"inputTokens":row["data"]["usage"]["inputTokens"],"outputTokens":row["data"]["usage"]["outputTokens"],"cacheReadTokens":row["data"]["usage"]["cacheReadTokens"],"cacheWriteTokens":row["data"]["usage"]["cacheWriteTokens"],"reasoningTokens":row["data"]["usage"]["reasoningTokens"]}}})
                }
                _ => return Ok(()),
            };
            let encoded = serde_json::to_vec(&projection)?;
            ensure!(encoded.len() <= 65536, "Harness 统计元数据过大");
            spool.write_all(&encoded)?;
            spool.write_all(b"\n")?;
            Ok(())
        },
    )?;
    ensure!(
        before == crate::sessions::database_fingerprint(path),
        "Harness 记录读取期间发生变化，将重试"
    );
    let end = if path.extension().is_some_and(|e| e == "zstd") {
        size
    } else {
        offset + plain_bytes
    };
    state.harness_checkpoint = Some(HarnessCheckpoint {
        fingerprint: before,
        identity,
        anchor: if end == size {
            anchor
        } else {
            let mut file = std::fs::File::open(path)?;
            region_digest(&mut file, end.saturating_sub(128), end.min(128))?
        },
        size,
        version,
        seed,
    });
    spool.seek(SeekFrom::Start(0))?;
    let mut rows = BufReader::new(spool).lines();
    let mut inserted = 0;
    loop {
        let batch = rows
            .by_ref()
            .take(256)
            .map(|line| Ok(serde_json::from_str::<Value>(&line?)?))
            .collect::<Result<Vec<_>>>()?;
        if batch.is_empty() {
            break;
        }
        let tx = store.write_transaction()?;
        crate::import::current_settings(store, settings, source)?;
        for row in batch {
            crate::harness_history::prepare(store, source, &row)?;
            if let Some(event) = parse_dsh(source, &mut state, &row)
                && crate::harness_history::put(store, &event, &row, prices, settings)?
            {
                inserted += 1;
            }
        }
        tx.commit()?;
    }
    let tx = store.write_transaction()?;
    crate::import::current_settings(store, settings, source)?;
    store.set_cursor(&source.id, &key, &signature, end, &state)?;
    tx.commit()?;
    Ok((inserted, size - offset))
}

pub(crate) fn region_digest(file: &mut std::fs::File, start: u64, len: u64) -> Result<String> {
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = vec![0; len as usize];
    file.read_exact(&mut bytes)?;
    use sha2::{Digest, Sha256};
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub fn parse_dsh(source: &Source, state: &mut ParseState, row: &Value) -> Option<UsageEvent> {
    match row["type"].as_str()? {
        "session" => {
            state.session_id = row["id"].as_str()?.into();
            state.first_inherited_count = row["isSeeded"] == true;
            None
        }
        "session/end-seed" => {
            state.first_inherited_count = false;
            state.request_starts.clear();
            None
        }
        "step/start" => {
            if state.first_inherited_count || row["_aieyesInherited"] == true {
                return None;
            }
            if let (Some(turn), Some(step), Some(start)) = (
                row["data"]["turn"].as_u64(),
                row["data"]["step"].as_u64(),
                row["time"].as_u64(),
            ) {
                crate::usage::remember_request(state, format!("dsh:{turn}:{step}"), start);
            }
            None
        }
        "assistant/message" => {
            state.inherited_usage = state.first_inherited_count || row["_aieyesInherited"] == true;
            let seq = row["seq"].as_u64()?;
            let data = &row["data"];
            let route = &data["message"]["source"];
            let u = &data["usage"];
            // Harness input excludes cache, output already includes reasoning.
            let tokens = Tokens {
                input: u["inputTokens"].as_u64()?,
                output: u["outputTokens"].as_u64()?,
                cache_read: optional_counter(u, "cacheReadTokens")?,
                cache_write: optional_counter(u, "cacheWriteTokens")?,
                reasoning: optional_counter(u, "reasoningTokens")?,
            };
            state.turn_id = data["turn"].to_string();
            let identity = if let (Some(time), Some(turn), Some(step)) = (
                row["time"].as_u64(),
                data["turn"].as_u64(),
                data["step"].as_u64(),
            ) {
                format!("request:{time}:{turn}:{step}:{}", route["model"].as_str()?)
            } else {
                format!("seq:{seq}")
            };
            // Seed coordinates can repeat in a live turn. Preserve each
            // observation without letting an inherited row suppress new work.
            let identity = if state.inherited_usage {
                format!("inherited:{identity}")
            } else {
                identity
            };
            let mut event = normalized(
                source,
                state,
                identity,
                millis(&row["time"])?,
                route["model"].as_str()?,
                tokens,
            )?;
            event.timestamp_ms = usage::precise_millis(&row["time"]);
            if !state.inherited_usage
                && let (Some(turn), Some(step), Some(end)) = (
                    data["turn"].as_u64(),
                    data["step"].as_u64(),
                    row["time"].as_u64(),
                )
                && let Some(start) = state.request_starts.get(&format!("dsh:{turn}:{step}"))
            {
                event.output_timing = crate::usage::request_timing(
                    *start,
                    end,
                    "deepseek-harness-request-v1",
                    format!("{}:{turn}:{step}", state.session_id),
                );
                if let Some(t) = event.output_timing.as_mut()
                    && let Some((first, last)) = harness_stream(data)
                        .or_else(|| serde_json::from_value(data["streamBounds"].clone()).ok())
                    && *start <= first
                    && first <= last
                    && last <= end
                {
                    t.ttft_ms = Some(first - *start);
                    t.stream_ms = Some(last - first);
                }
            }
            Some(event)
        }
        _ => None,
    }
}

fn optional_counter(value: &Value, key: &str) -> Option<u64> {
    match value.get(key) {
        None | Some(Value::Null) => Some(0),
        Some(number) => number.as_u64(),
    }
}

/// Kimi agents all use `wire.jsonl`; include both session and agent identity.
pub fn session_id(path: &Path) -> String {
    let parent = path.parent().unwrap_or(path);
    if parent
        .parent()
        .and_then(Path::file_name)
        .is_some_and(|p| p == "agents")
    {
        let session = parent.parent().and_then(Path::parent).unwrap_or(parent);
        format!(
            "{}:{}",
            session.file_name().unwrap_or_default().to_string_lossy(),
            parent.file_name().unwrap_or_default().to_string_lossy()
        )
    } else {
        parent
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    }
}

/// Kimi's state.json explicitly names each subagent's parent. A forked
/// transcript alone is not enough evidence to merge two independent sessions.
pub(crate) fn kimi_parent(path: &Path) -> Option<String> {
    let agent_dir = path.parent()?;
    let agents = agent_dir.parent()?;
    if agents.file_name()? != "agents" {
        return None;
    }
    let root = agents.parent()?;
    let file = std::fs::File::open(root.join("state.json")).ok()?;
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > 1024 * 1024 {
        return None;
    }
    let metadata: Value = serde_json::from_slice(&bytes).ok()?;
    let session = root.file_name()?.to_str()?;
    if metadata["id"].as_str()? != session {
        return None;
    }
    let agent = agent_dir.file_name()?.to_str()?;
    let parent = metadata["agents"][agent]["parentAgentId"].as_str()?;
    if parent.is_empty() || parent == agent || !metadata["agents"][parent].is_object() {
        return None;
    }
    Some(format!("{session}:{parent}"))
}

/// Forks copy the parent's wire prefix and append a `forked` boundary. Those
/// requests were already billed in the parent; start importing after the last cut.
pub fn kimi_fork_offset(path: &Path) -> Result<u64> {
    let mut reader = BufReader::new(std::fs::File::open(path)?);
    let mut offset = 0;
    let mut cut = 0;
    loop {
        crate::operations::check()?;
        match crate::jsonl::read_line(&mut reader, crate::jsonl::Mode::History, "kimi", None, None)?
        {
            crate::jsonl::LineRecord::Eof | crate::jsonl::LineRecord::Incomplete { .. } => break,
            crate::jsonl::LineRecord::Oversized => {
                return Err(std::io::Error::other("Kimi 单条记录过大").into());
            }
            crate::jsonl::LineRecord::Complete {
                parsed: Err(crate::jsonl::LineError::MetadataTooLarge),
                ..
            } => {
                return Err(std::io::Error::other("Kimi 单条记录过大").into());
            }
            crate::jsonl::LineRecord::Complete { bytes, parsed } => {
                offset += bytes;
                if parsed.is_ok_and(|v| v["type"] == "forked") {
                    cut = offset;
                }
            }
        }
    }
    Ok(cut)
}

fn millis(value: &Value) -> Option<i64> {
    value.as_i64().filter(|v| *v > 0).map(|v| v / 1000)
}

fn normalized(
    source: &Source,
    state: &ParseState,
    id: String,
    stamp: i64,
    model: &str,
    tokens: Tokens,
) -> Option<UsageEvent> {
    tokens
        .input
        .checked_add(tokens.output)?
        .checked_add(tokens.cache_read)?
        .checked_add(tokens.cache_write)?;
    if tokens.total() == 0 || tokens.reasoning > tokens.output {
        return None;
    }
    let row = json!({"id":id,"sessionId":state.session_id,"timestamp":stamp,"model":model,"tokens":tokens});
    let mut event = usage::parse_normalized(source, &mut state.clone(), &row)?;
    event.usage_version = usage::parser_version(&source.provider);
    event.attribution = format!("{}-local", source.provider);
    event.turn_id = state.turn_id.clone();
    if state.inherited_usage {
        event.inheritance = Some(UsageInheritance {
            origin: event.import_identity.clone().unwrap_or_default(),
            inherited: true,
        });
    }
    Some(event)
}

fn copilot_tokens(u: &Value) -> Option<Tokens> {
    let cache_read = u["cacheReadTokens"].as_u64().unwrap_or(0);
    let cache_write = u["cacheWriteTokens"].as_u64().unwrap_or(0);
    let tokens = Tokens {
        input: u["inputTokens"]
            .as_u64()?
            .saturating_sub(cache_read.saturating_add(cache_write)),
        output: u["outputTokens"].as_u64()?,
        cache_read,
        cache_write,
        reasoning: u["reasoningTokens"].as_u64().unwrap_or(0),
    };
    Some(tokens)
}

/// A legacy shutdown reports one aggregate per model for this run, not one per
/// tool or per message. Prefer measured calls for the same model and run.
pub(crate) fn batch_events(
    source: &Source,
    state: &mut ParseState,
    row: &Value,
) -> Option<Vec<UsageEvent>> {
    if source.provider == "grok" && row.get("method").is_some() {
        return Some(grok_events(source, row));
    }
    if source.provider != "copilot" || row["type"] != "session.shutdown" {
        return None;
    }
    state.parser_version = usage::parser_version("copilot");
    let calls = std::mem::take(&mut state.copilot_call_models);
    let mut events = Vec::new();
    if let (Some(id), Some(stamp), Some(metrics)) = (
        row["id"].as_str().filter(|s| !s.is_empty()),
        row["timestamp"]
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()),
        row["data"]["modelMetrics"].as_object(),
    ) {
        for (model, metric) in metrics {
            if model.trim().is_empty() || calls.contains(model) {
                continue;
            }
            let Some(tokens) = copilot_tokens(&metric["usage"]) else {
                continue;
            };
            if let Some(mut event) = normalized(
                source,
                state,
                format!("shutdown:{id}:{model}"),
                stamp.timestamp(),
                model,
                tokens,
            ) {
                event.attribution = "copilot-shutdown".into();
                event.timestamp_ms = usage::precise_millis(&row["timestamp"]);
                events.push(event);
            }
        }
    }
    Some(events)
}

/// Copilot CLI `session.usage_record`: one model call each. BYOK calls are local
/// tokens too; `inputTokens` is taken to include cache reads and writes.
pub fn copilot(source: &Source, state: &mut ParseState, row: &Value) -> Option<UsageEvent> {
    if row["type"] != "session.usage_record" {
        return None;
    }
    let u = &row["data"]["usage"];
    let tokens = copilot_tokens(u)?;
    let id = u["accounting"]["usageId"]
        .as_str()
        .or(u["apiCallId"].as_str())
        .or(row["id"].as_str())
        .filter(|s| !s.is_empty())?;
    let stamp = row["timestamp"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())?
        .timestamp();
    let model = u["model"].as_str().filter(|m| !m.is_empty())?;
    let mut event = normalized(source, state, format!("call:{id}"), stamp, model, tokens)?;
    if let Some(ms) = u["duration"].as_u64() {
        event.output_timing = usage::request_timing(0, ms, "copilot-request-v1", event.id.clone());
    }
    state.copilot_call_models.insert(model.to_owned());
    Some(event)
}

pub fn parse(source: &Source, state: &mut ParseState, row: &Value) -> Option<UsageEvent> {
    if source.provider == "codebuddy" && row["type"] == "ide-request-usage" {
        return crate::codebuddy_ide::parse(source, state, row);
    }
    if row["tokens"].is_object() {
        return usage::parse_normalized(source, state, row);
    }
    if source.provider == "copilot" {
        return copilot(source, state, row);
    }
    if matches!(source.provider.as_str(), "codebuddy" | "workbuddy") {
        return codebuddy(source, state, row);
    }
    // Kimi 2.x: each durable usage.record is one request delta, not a total.
    match row["type"].as_str() {
        Some("llm.request") => {
            state.model = row["model"].as_str().unwrap_or("unknown").into();
            state.model_provider = row["provider"].as_str().unwrap_or("").into();
            if !state.inherited_usage
                && let (Some(agent), Some(model), Some(start)) = (
                    row["agentId"].as_str(),
                    row["modelAlias"].as_str().or(row["model"].as_str()),
                    usage::precise_millis(&row["time"]),
                )
            {
                let key = format!("kimi:{}:{model}", hash(agent));
                state.request_starts.remove(&key);
                usage::remember_request(state, key, start);
            }
            None
        }
        Some("turn.prompt") => {
            state.turn_id = row["turnId"].to_string();
            if let Some(agent) = row["agentId"].as_str() {
                let prefix = format!("kimi:{}:", hash(agent));
                state
                    .request_starts
                    .retain(|key, _| !key.starts_with(&prefix));
            }
            None
        }
        Some("usage.record") => {
            let identity = if state.inherited_usage {
                state.inherited_segment += 1;
                format!("inherited-request:{}", state.inherited_segment)
            } else {
                state.cumulative_segment += 1;
                format!("request:{}", state.cumulative_segment)
            };
            let u = &row["usage"];
            let tokens = Tokens {
                input: u["inputOther"].as_u64()?,
                output: u["output"].as_u64()?,
                cache_read: u["inputCacheRead"].as_u64()?,
                cache_write: u["inputCacheCreation"].as_u64()?,
                reasoning: 0,
            };
            let model = row["model"]
                .as_str()
                .filter(|m| !m.is_empty())
                .or_else(|| (!state.model.is_empty()).then_some(state.model.as_str()))?;
            let mut event = normalized(
                source,
                state,
                identity,
                millis(&row["time"])?,
                model,
                tokens,
            )?;
            event.timestamp_ms = usage::precise_millis(&row["time"]);
            if !state.inherited_usage
                && let (Some(agent), Some(end)) = (row["agentId"].as_str(), event.timestamp_ms)
                && let Some(start) = state
                    .request_starts
                    .remove(&format!("kimi:{}:{model}", hash(agent)))
            {
                event.output_timing = usage::request_timing(
                    start,
                    end,
                    "kimi-request-v1",
                    format!("{}:{agent}:{start}", state.session_id),
                );
            }
            Some(event)
        }
        _ => {
            // Legacy Python CLI wire logs (KIMI_SHARE_DIR / ~/.kimi).
            let message = &row["message"];
            if message["type"] != "StatusUpdate" {
                return None;
            }
            let payload = &message["payload"];
            let u = &payload["token_usage"];
            let tokens = Tokens {
                input: u["input_other"].as_u64()?,
                output: u["output"].as_u64()?,
                cache_read: u["input_cache_read"].as_u64()?,
                cache_write: u["input_cache_creation"].as_u64()?,
                reasoning: 0,
            };
            let stamp = row["timestamp"]
                .as_f64()
                .filter(|n| n.is_finite() && *n > 0.)? as i64;
            normalized(
                source,
                state,
                payload["message_id"].as_str()?.into(),
                stamp,
                "unknown",
                tokens,
            )
        }
    }
}

/// Grok's durable turn completion contains per-model deltas. The session-wide
/// usage.json summary and streamed chunk counters describe the same requests.
pub fn grok_events(source: &Source, row: &Value) -> Vec<UsageEvent> {
    let p = &row["params"];
    let update = &p["update"];
    if row["method"] != "_x.ai/session/update" || update["sessionUpdate"] != "turn_completed" {
        return vec![];
    }
    let Some(models) = update["usage"]["modelUsage"].as_object() else {
        return vec![];
    };
    let Some(session) = p["sessionId"].as_str() else {
        return vec![];
    };
    let Some(id) = p["_meta"]["eventId"].as_str() else {
        return vec![];
    };
    let Some(stamp) = millis(&p["_meta"]["agentTimestampMs"]) else {
        return vec![];
    };
    let state = ParseState {
        session_id: session.into(),
        turn_id: update["prompt_id"].as_str().unwrap_or("").into(),
        ..Default::default()
    };
    models
        .iter()
        .filter_map(|(model, u)| {
            let tokens = grok_tokens(u)?;
            let mut event = normalized(
                source,
                &state,
                format!("{id}:{model}"),
                stamp,
                model,
                tokens,
            )?;
            // Grok records per-model totals. Only a single call has a
            // denominator comparable to an individual model request.
            if u["modelCalls"] == 1
                && let Some(ms) = u["apiDurationMs"].as_u64()
            {
                event.output_timing =
                    usage::request_timing(0, ms, "grok-request-v1", event.id.clone());
            }
            event.inheritance = Some(UsageInheritance {
                origin: format!("event:{id}:{model}:{}", p["_meta"]["agentTimestampMs"]),
                inherited: false,
            });
            Some(event)
        })
        .collect()
}

fn grok_tokens(u: &Value) -> Option<Tokens> {
    let tokens = Tokens {
        input: u["inputTokens"].as_u64()?,
        output: u["outputTokens"].as_u64()?,
        cache_read: u["cachedReadTokens"].as_u64()?,
        cache_write: u["cacheCreationTokens"].as_u64()?,
        reasoning: optional_counter(u, "reasoningTokens")?,
    };
    // Grok's input and cache categories are mutually exclusive.
    let total = tokens
        .input
        .checked_add(tokens.output)?
        .checked_add(tokens.cache_read)?
        .checked_add(tokens.cache_write)?;
    if tokens.reasoning > tokens.output
        || u.get("totalTokens")
            .is_some_and(|n| !n.is_null() && n.as_u64() != Some(total))
    {
        return None;
    }
    Some(tokens)
}

/// Native CodeBuddy and WorkBuddy emit OpenAI, Anthropic and normalized SDK usage. Their
/// input fields have different cache semantics; never infer one from another.
pub(crate) fn codebuddy_tokens(raw: &Value) -> Option<Tokens> {
    let count = |key: &str| optional_counter(raw, key);
    let detail = |name: &str, key: &str| -> Option<u64> {
        match raw.get(name) {
            None | Some(Value::Null) => Some(0),
            Some(Value::Object(_)) => optional_counter(&raw[name], key),
            Some(Value::Array(parts)) => parts.iter().try_fold(0u64, |sum, part| {
                part.as_object()?;
                sum.checked_add(optional_counter(part, key)?)
            }),
            _ => None,
        }
    };
    let tokens = if raw.get("prompt_tokens").is_some() {
        let read = detail("prompt_tokens_details", "cached_tokens")?;
        Tokens {
            input: raw["prompt_tokens"].as_u64()?.checked_sub(read)?,
            output: raw["completion_tokens"].as_u64()?,
            cache_read: read,
            reasoning: detail("completion_tokens_details", "reasoning_tokens")?,
            ..Default::default()
        }
    } else if raw.get("input_tokens").is_some() {
        let anthropic = raw.get("cache_read_input_tokens").is_some()
            || raw.get("cache_creation_input_tokens").is_some();
        let read = if anthropic {
            count("cache_read_input_tokens")?
        } else {
            detail("input_tokens_details", "cached_tokens")?
        };
        Tokens {
            input: if anthropic {
                raw["input_tokens"].as_u64()?
            } else {
                raw["input_tokens"].as_u64()?.checked_sub(read)?
            },
            output: raw["output_tokens"].as_u64()?,
            cache_read: read,
            cache_write: if anthropic {
                count("cache_creation_input_tokens")?
            } else {
                0
            },
            reasoning: detail("output_tokens_details", "reasoning_tokens")?,
        }
    } else if raw.get("inputTokens").is_some() {
        let read = detail("inputTokensDetails", "cached_tokens")?;
        Tokens {
            input: raw["inputTokens"].as_u64()?.checked_sub(read)?,
            output: raw["outputTokens"].as_u64()?,
            cache_read: read,
            reasoning: detail("outputTokensDetails", "reasoning_tokens")?,
            ..Default::default()
        }
    } else {
        return None;
    };
    let total = tokens
        .input
        .checked_add(tokens.output)?
        .checked_add(tokens.cache_read)?
        .checked_add(tokens.cache_write)?;
    if tokens.reasoning > tokens.output
        || raw
            .get("total_tokens")
            .or(raw.get("totalTokens"))
            .is_some_and(|n| n.as_u64() != Some(total))
    {
        return None;
    }
    Some(tokens)
}

fn codebuddy(source: &Source, state: &mut ParseState, row: &Value) -> Option<UsageEvent> {
    if let Some(session) = row["sessionId"].as_str() {
        state.session_id = session.into();
    }
    let kind = row["type"].as_str()?;
    let p = &row["providerData"];
    state.turn_id = p["conversationRequestId"]
        .as_str()
        .or(p["requestId"].as_str())
        .unwrap_or("")
        .into();
    if state.session_id.is_empty() {
        return None;
    }
    if kind == "credit-usage" && source.provider == "codebuddy" {
        let amount = p["credit"].as_f64().filter(|n| n.is_finite() && *n > 0.0)?;
        let stage = p["stageId"].as_str().filter(|id| !id.is_empty())?;
        let mirror = match p["source"].as_str()? {
            "generation_tool" => None,
            "team_member" => Some(stage.strip_prefix("team:")?.to_string()),
            _ => return None,
        };
        let id = format!("credit-stage:{}:{stage}", state.turn_id);
        let data = json!({"id":id,"sessionId":state.session_id,"timestamp":millis(&row["timestamp"])? ,"model":"unknown","tokens":{}});
        let mut event = usage::parse_normalized(source, &mut state.clone(), &data)?;
        event.turn_id = state.turn_id.clone();
        event.attribution = "codebuddy-credit-stage".into();
        event.native_credits = Some(NativeCredits {
            credits: amount,
            mirror_of: mirror,
            ..Default::default()
        });
        return Some(event);
    }
    if !matches!(kind, "function_call" | "model-usage")
        && !(kind == "message" && row["role"] == "assistant" && row["status"] == "completed")
    {
        return None;
    }
    if row["status"]
        .as_str()
        .is_some_and(|status| status != "completed")
    {
        return None;
    }
    let raw = &p["rawUsage"];
    // WorkBuddy persists turn-level Credits separately in session_usage. Its
    // stage counters supply Tokens only, otherwise Credits would be doubled.
    let credits = (source.provider == "codebuddy")
        .then(|| raw["credit"].as_f64().filter(|n| n.is_finite() && *n > 0.0))
        .flatten();
    let tokens = codebuddy_tokens(raw)
        .or_else(|| codebuddy_tokens(&p["usage"]))
        .or_else(|| credits.map(|_| Tokens::default()))?;
    tokens
        .input
        .checked_add(tokens.output)?
        .checked_add(tokens.cache_read)?;
    if (tokens.total() == 0 && credits.is_none()) || tokens.reasoning > tokens.output {
        return None;
    }
    let id = p["messageId"].as_str().or(row["id"].as_str())?;
    let data = json!({"id":id,"sessionId":state.session_id,"timestamp":millis(&row["timestamp"])? ,"model":p["model"].as_str().or(p["requestModelId"].as_str()).unwrap_or("unknown"),"tokens":tokens});
    let mut event = usage::parse_normalized(source, &mut state.clone(), &data)?;
    if tokens.total() > 0 {
        event.usage_version = usage::parser_version(&source.provider);
    }
    event.turn_id = state.turn_id.clone();
    event.attribution = format!("{}-local", source.provider);
    if p["messageId"].as_str().is_some_and(|id| !id.is_empty()) {
        event.inheritance = Some(UsageInheritance {
            origin: format!("response:{id}:{}", row["timestamp"]),
            inherited: false,
        });
    }
    if let Some(credits) = credits {
        event.native_credits = Some(NativeCredits {
            credits,
            aliases: row["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .map(|id| vec![id.into()])
                .unwrap_or_default(),
            ..Default::default()
        });
    }
    Some(event)
}

#[cfg(test)]
mod request_timing_tests {
    use super::*;
    #[test]
    fn kimi_request_clocks_are_consumed_and_isolated_by_agent_and_model() {
        let source = Source {
            provider: "kimi".into(),
            ..Default::default()
        };
        let mut state = ParseState {
            session_id: "session".into(),
            ..Default::default()
        };
        for (agent, at) in [
            ("main", 1_700_000_000_000u64),
            ("worker", 1_700_000_001_000),
        ] {
            usage::parse(
                &source,
                &mut state,
                &json!({"type":"llm.request","agentId":agent,"model":"native-model","modelAlias":"alias","time":at}),
            );
        }
        let row = |agent: &str, model: &str| json!({"type":"usage.record","agentId":agent,"model":model,"time":1_700_000_003_250u64,"usage":{"inputOther":10,"output":45,"inputCacheRead":2,"inputCacheCreation":3}});
        let main = usage::parse(&source, &mut state, &row("main", "alias")).unwrap();
        assert_eq!(main.output_timing.unwrap().duration_ms, 3250);
        assert_eq!(main.timestamp_ms, Some(1_700_000_003_250));
        assert!(
            usage::parse(&source, &mut state, &row("main", "alias"))
                .unwrap()
                .output_timing
                .is_none()
        );
        assert!(
            usage::parse(&source, &mut state, &row("worker", "other-model"))
                .unwrap()
                .output_timing
                .is_none()
        );
        assert_eq!(
            usage::parse(&source, &mut state, &row("worker", "alias"))
                .unwrap()
                .output_timing
                .unwrap()
                .duration_ms,
            2250
        );
        usage::parse(
            &source,
            &mut state,
            &json!({"type":"llm.request","agentId":"main","model":"alias","time":1_700_000_004_000u64}),
        );
        usage::parse(
            &source,
            &mut state,
            &json!({"type":"turn.prompt","agentId":"main","turnId":2}),
        );
        assert!(
            usage::parse(&source, &mut state, &row("main", "alias"))
                .unwrap()
                .output_timing
                .is_none()
        );
    }
    #[test]
    fn pi_and_omp_native_timestamps_measure_model_time_before_tools() {
        for (provider, log, duration) in [
            (
                "pi",
                include_str!("../tests/fixtures/native-agents/pi.jsonl"),
                471,
            ),
            (
                "omp",
                include_str!("../tests/fixtures/native-agents/omp.jsonl"),
                412,
            ),
        ] {
            let source = Source {
                provider: provider.into(),
                ..Default::default()
            };
            let mut state = ParseState::default();
            let mut events = vec![];
            for line in log.lines() {
                if let Some(event) =
                    usage::parse(&source, &mut state, &serde_json::from_str(line).unwrap())
                {
                    events.push(event);
                }
            }
            assert_eq!(events.len(), 1);
            assert_eq!(
                events[0].output_timing.as_ref().unwrap().duration_ms,
                duration
            );
            assert_eq!(
                events[0].output_timing.as_ref().unwrap().evidence,
                format!("{provider}-request-v1")
            );
            assert!(!serde_json::to_string(&events).unwrap().contains("PRIVATE"));
            let invalid = json!({"type":"message","id":"backwards","timestamp":"2026-10-18T21:26:28.000Z","message":{"role":"assistant","model":"fixture","stopReason":"stop","timestamp":1792358788554u64,"usage":{"input":1,"output":2}}});
            assert!(
                usage::parse(&source, &mut state, &invalid)
                    .unwrap()
                    .output_timing
                    .is_none()
            );
        }
    }
    #[test]
    fn harness_request_clock_matches_both_turn_and_step() {
        let source = Source {
            provider: "deepseek-harness".into(),
            ..Default::default()
        };
        let mut state = ParseState {
            session_id: "s".into(),
            ..Default::default()
        };
        for (step, time) in [(1, 1_700_000_000_000u64), (2, 1_700_000_001_000)] {
            parse_dsh(
                &source,
                &mut state,
                &json!({"type":"step/start","time":time,"data":{"turn":1,"step":step}}),
            );
        }
        let mut row = json!({"type":"assistant/message","seq":3,"time":1700000002000u64,"data":{"turn":1,"step":1,"message":{"source":{"model":"deepseek-test"}},"usage":{"inputTokens":10,"outputTokens":40}}});
        assert_eq!(
            parse_dsh(&source, &mut state, &row)
                .unwrap()
                .output_timing
                .unwrap()
                .duration_ms,
            2000
        );
        row["data"]["stream"] = json!([{"type":"chunk","time":1700000000010u64},{"type":"reasoning-chunks","time0":1700000000300u64,"dt":[20,40]},{"type":"text-chunks","time0":1700000001000u64,"dt":[10,90]}]);
        let t = parse_dsh(&source, &mut state, &row)
            .unwrap()
            .output_timing
            .unwrap();
        assert_eq!((t.ttft_ms, t.stream_ms), (Some(300), Some(800)));
        row["data"]["turn"] = json!(2);
        assert!(
            parse_dsh(&source, &mut state, &row)
                .unwrap()
                .output_timing
                .is_none()
        );
    }
}
