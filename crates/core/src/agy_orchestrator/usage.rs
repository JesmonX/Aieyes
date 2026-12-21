//! Import external model usage recorded by the local AGY Orchestrator bridge.
use super::subscriptions;
use crate::{models::*, store::Store};
use anyhow::Result;
use serde_json::Value;
use std::{
    fs::File,
    io::{BufRead, BufReader, Seek, SeekFrom},
    path::Path,
};

pub const CODEX_SOURCE_ID: &str = "agy-orchestrator-codex";
pub const API_SOURCE_ID: &str = "agy-orchestrator-api";
const CURSOR_SOURCE_ID: &str = "agy-orchestrator-usage";

fn resolve_codex_account(settings: &Settings, row: &Value) -> String {
    if let Some(id) = row["codexAccountId"].as_str().filter(|s| !s.is_empty())
        && settings
            .accounts
            .iter()
            .any(|a| a.provider == "codex" && a.id == id)
    {
        return id.to_owned();
    }
    if let Some(sub_id) = row["subscriptionId"].as_str().filter(|s| !s.is_empty())
        && let Some((account_id, _, _)) = subscriptions::resolve_codex_binding(settings, sub_id)
    {
        return account_id;
    }
    if let Some(identity) = row["codexIdentityKey"].as_str().filter(|s| !s.is_empty())
        && let Some(account) = settings
            .accounts
            .iter()
            .find(|a| a.provider == "codex" && a.identity_key.as_deref() == Some(identity))
    {
        return account.id.clone();
    }
    row["codexAccountId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("")
        .to_owned()
}

fn resolve_api_source(settings: &Settings) -> String {
    let default_cli = crate::store::home().join(".gemini/antigravity-cli");
    if let Some(source) = settings.sources.iter().find(|s| {
        s.host_id.is_none()
            && crate::providers::antigravity(&s.provider)
            && settings.source_enabled(s)
            && crate::store::expand(&crate::agy_auth::files::home_path(&s.path)) == default_cli
    }) {
        return source.id.clone();
    }
    if let Some(source) = settings.sources.iter().find(|s| {
        s.host_id.is_none()
            && crate::providers::antigravity(&s.provider)
            && settings.source_enabled(s)
    }) {
        return source.id.clone();
    }
    API_SOURCE_ID.to_owned()
}

fn parse_record(settings: &Settings, row: &Value) -> Option<UsageEvent> {
    let id = row["id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128 && !s.contains(char::is_control))?;
    let model = row["model"].as_str().map(str::trim).filter(|s| {
        !s.is_empty()
            && s.len() <= 180
            && !s.contains(char::is_control)
            && !s.starts_with("agy-ext-")
    })?;
    let kind = row["kind"].as_str()?;
    if !matches!(kind, "codex-siwc" | "api") {
        return None;
    }
    let stamp = row["timestamp"].as_i64().filter(|t| *t > 0)?;
    let t = &row["tokens"];
    let output = t["output"].as_u64().unwrap_or(0);
    let tokens = Tokens {
        input: t["input"].as_u64().unwrap_or(0),
        output,
        cache_read: t["cacheRead"].as_u64().unwrap_or(0),
        cache_write: t["cacheWrite"].as_u64().unwrap_or(0),
        reasoning: t["reasoning"].as_u64().unwrap_or(0).min(output),
    };
    if tokens.total() == 0 {
        return None;
    }
    let session_id = row["sessionId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 256 && !s.contains(char::is_control))
        .unwrap_or("agy-orchestrator")
        .to_owned();
    let interval_start = row["intervalStart"]
        .as_i64()
        .filter(|s| *s > 0 && *s <= stamp);
    let timestamp_ms = row["timestampMs"]
        .as_u64()
        .filter(|ms| i64::try_from(ms / 1000).ok() == Some(stamp));
    let duration_ms = row["durationMs"].as_u64().unwrap_or(0);
    let output_timing = if duration_ms > 0 {
        let valid = |v: &u64| *v <= duration_ms;
        Some(OutputTiming {
            duration_ms,
            request_id: format!("agy-orch:{id}"),
            evidence: "native-stream-v1".into(),
            ttft_ms: row["ttftMs"].as_u64().filter(valid),
            stream_ms: row["streamMs"].as_u64().filter(valid).filter(|v| *v > 0),
        })
    } else {
        None
    };

    let identity = format!("agy-orch:{id}");
    let (provider, source_id, account_id, billing, attribution, interval_evidence) =
        if kind == "codex-siwc" {
            let account_id = resolve_codex_account(settings, row);
            (
                "codex".to_owned(),
                CODEX_SOURCE_ID.to_owned(),
                account_id,
                BillingEvidence {
                    category: "subscription".into(),
                    evidence: "agy-orchestrator-siwc".into(),
                },
                "agy-orchestrator-siwc".to_owned(),
                "agy-orchestrator-siwc-v1".to_owned(),
            )
        } else {
            let source_id = resolve_api_source(settings);
            (
                "antigravity".to_owned(),
                source_id,
                String::new(),
                BillingEvidence {
                    category: "api".into(),
                    evidence: "agy-orchestrator-api".into(),
                },
                "agy-orchestrator-api".to_owned(),
                "agy-orchestrator-api-v1".to_owned(),
            )
        };
    let event_id = crate::usage::event_id(&provider, &source_id, &account_id, &identity);
    Some(UsageEvent {
        usage_version: 0,
        turn_id: String::new(),
        id: event_id,
        import_identity: Some(identity),
        source_id,
        account_id,
        provider,
        session_id,
        timestamp: stamp,
        timestamp_ms,
        model: model.to_owned(),
        tokens,
        attribution,
        billing,
        native_credits: None,
        raw_tokens: None,
        inheritance: None,
        interval_start,
        interval_evidence,
        agent: String::new(),
        output_timing,
    })
}

pub(crate) fn scan(store: &Store, settings: &Settings, full: bool) -> Result<usize> {
    let path = store.root.join("agy-orchestrator/usage.jsonl");
    if !path.is_file() {
        return Ok(0);
    }
    let Some(_lock) = crate::file_lock::try_history(&store.root, CURSOR_SOURCE_ID)? else {
        return Ok(0);
    };
    scan_file(store, settings, &path, full)
}

fn scan_file(store: &Store, settings: &Settings, path: &Path, full: bool) -> Result<usize> {
    let meta = std::fs::metadata(path)?;
    let len = meta.len();
    let key = path.to_string_lossy();
    let signature = format!(
        "agy-orchestrator-usage-v1:{}:{}",
        settings.precise_counting, settings.counting_generation
    );
    let mut offset = if full {
        0
    } else if let Some((saved_sig, saved_offset, _)) = store.cursor(CURSOR_SOURCE_ID, &key)? {
        if saved_sig == signature && saved_offset <= len {
            saved_offset
        } else {
            0
        }
    } else {
        0
    };
    if offset == len && !full {
        return Ok(0);
    }
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(offset))?;
    let mut reader = BufReader::new(file);
    let mut events = Vec::new();
    let mut line = String::new();
    loop {
        line.clear();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            break;
        }
        // Only advance past newline-terminated lines so concurrent appends are never split.
        if !line.ends_with('\n') {
            break;
        }
        offset += read as u64;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(row) = serde_json::from_str::<Value>(trimmed)
            && let Some(event) = parse_record(settings, &row)
        {
            events.push(event);
        }
    }
    let prices = store.prices()?;
    let mut inserted = 0;
    let tx = store.write_transaction()?;
    let current = store.settings()?;
    for event in &events {
        if store.put_event(event, &prices, &current)? {
            inserted += 1;
        }
    }
    store.set_cursor(
        CURSOR_SOURCE_ID,
        &key,
        &signature,
        offset,
        &ParseState::default(),
    )?;
    tx.commit()?;
    Ok(inserted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::estimates::EstimateCommon;
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn imports_siwc_and_api_records_with_correct_attribution_and_estimates() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let store = Store::open(dir.path())?;
        let settings = Settings {
            sources: vec![
                Source {
                    id: "local-agy".into(),
                    provider: "antigravity".into(),
                    path: dir.path().join("agy").to_string_lossy().into(),
                    agy_home_id: Some("agyhome1".into()),
                    ..Default::default()
                },
                Source {
                    id: "local-codex".into(),
                    provider: "codex".into(),
                    path: dir.path().join("codex").to_string_lossy().into(),
                    codex_home_id: Some("codexhome1".into()),
                    ..Default::default()
                },
            ],
            accounts: vec![
                Account {
                    id: "agy-acc-1".into(),
                    name: "Google 1".into(),
                    provider: "antigravity".into(),
                    identity_key: Some("google:1".into()),
                    connections: vec![AccountConnection {
                        source_id: "local-agy".into(),
                        profile_id: Some("agyhome1:prof1".into()),
                    }],
                    ..Default::default()
                },
                Account {
                    id: "codex-acc-1".into(),
                    name: "Codex 1".into(),
                    provider: "codex".into(),
                    identity_key: Some("openai:1".into()),
                    connections: vec![AccountConnection {
                        source_id: "local-codex".into(),
                        profile_id: Some("codexhome1:cprof1".into()),
                    }],
                    ..Default::default()
                },
                Account {
                    id: "codex-acc-2".into(),
                    name: "Codex 2".into(),
                    provider: "codex".into(),
                    identity_key: Some("openai:2".into()),
                    connections: vec![AccountConnection {
                        source_id: "local-codex".into(),
                        profile_id: Some("codexhome1:cprof2".into()),
                    }],
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        store.save_settings(&settings)?;
        let prices = vec![
            ModelPrice {
                id: "openai/gpt-6.3-astra".into(),
                input: Some(2.0),
                output: Some(8.0),
                cache_read: Some(0.5),
                cache_write: Some(2.5),
                ..Default::default()
            },
            ModelPrice {
                id: "anthropic/claude-sonnet-4-6".into(),
                input: Some(3.0),
                output: Some(15.0),
                cache_read: Some(0.3),
                cache_write: Some(3.75),
                ..Default::default()
            },
            ModelPrice {
                id: "google/gemini-4-neon".into(),
                input: Some(1.0),
                output: Some(4.0),
                cache_read: Some(0.25),
                cache_write: None,
                ..Default::default()
            },
        ];
        store.save_prices(&prices)?;

        let log_dir = dir.path().join("agy-orchestrator");
        std::fs::create_dir_all(&log_dir)?;
        let log_path = log_dir.join("usage.jsonl");
        let base = now() - 60;
        let rows = [
            json!({
                "id": "req-siwc-1",
                "sessionId": "conv-1",
                "timestamp": base + 20,
                "timestampMs": (base + 20) * 1000,
                "intervalStart": base + 10,
                "durationMs": 10000,
                "ttftMs": 1200,
                "streamMs": 8800,
                "kind": "codex-siwc",
                "model": "gpt-6.3-astra",
                "wireApi": "responses",
                "codexAccountId": "codex-acc-1",
                "codexIdentityKey": "openai:1",
                "tokens": {"input": 400, "output": 250, "cacheRead": 600, "cacheWrite": 0, "reasoning": 100}
            }),
            json!({
                "id": "req-siwc-2",
                "sessionId": "conv-2",
                "timestamp": base + 25,
                "intervalStart": base + 15,
                "kind": "codex-siwc",
                "model": "gpt-6.3-astra",
                "wireApi": "responses",
                "codexAccountId": "codex-acc-2",
                "codexIdentityKey": "openai:2",
                "tokens": {"input": 500, "output": 100, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0}
            }),
            json!({
                "id": "req-api-anth",
                "sessionId": "conv-3",
                "timestamp": base + 30,
                "intervalStart": base + 20,
                "kind": "api",
                "model": "claude-sonnet-4-6",
                "wireApi": "anthropic",
                "tokens": {"input": 200, "output": 120, "cacheRead": 500, "cacheWrite": 300, "reasoning": 0}
            }),
            json!({
                "id": "req-api-deepseek",
                "sessionId": "conv-4",
                "timestamp": base + 35,
                "intervalStart": base + 25,
                "kind": "api",
                "model": "deepseek-v4",
                "wireApi": "chat",
                "tokens": {"input": 1000, "output": 200, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0}
            }),
        ];
        {
            let mut f = File::create(&log_path)?;
            for r in &rows {
                writeln!(f, "{}", r)?;
            }
            // Partial trailing line without newline must be ignored until completed.
            write!(f, "{{\"id\":\"partial\"")?;
        }
        assert_eq!(scan(&store, &settings, false)?, 4);
        assert_eq!(scan(&store, &settings, false)?, 0);

        // Verify Codex account 1 sees only req-siwc-1 (1250 tokens).
        let codex_summary = store
            .dashboard(&Filter {
                provider: Some("codex".into()),
                account_id: Some("codex-acc-1".into()),
                ..Default::default()
            })?
            .summary;
        assert_eq!(codex_summary.tokens.input, 400);
        assert_eq!(codex_summary.tokens.output, 250);
        assert_eq!(codex_summary.tokens.cache_read, 600);
        assert_eq!(codex_summary.tokens.reasoning, 100);

        // Verify Anthropic API event preserved cache_write=300 under antigravity.
        let agy_summary = store
            .dashboard(&Filter {
                provider: Some("antigravity".into()),
                model: Some("claude-sonnet-4-6".into()),
                ..Default::default()
            })?
            .summary;
        assert_eq!(agy_summary.tokens.input, 200);
        assert_eq!(agy_summary.tokens.cache_read, 500);
        assert_eq!(agy_summary.tokens.cache_write, 300);
        assert_eq!(agy_summary.tokens.output, 120);

        // Verify Antigravity quota estimate excludes third-party API (no unmappedGroup!) & codex-siwc.
        let native_row = json!({
            "id": "native-1",
            "sessionId": "conv-native",
            "timestamp": base + 40,
            "intervalStart": base + 35,
            "intervalEvidence": "antigravity-step-v1",
            "model": "gemini-4-neon-high",
            "tokens": {"input": 1000, "output": 200, "cacheRead": 0, "cacheWrite": 0, "reasoning": 50}
        });
        let native_event = crate::usage::parse(
            &settings.sources[0],
            &mut ParseState::default(),
            &native_row,
        )
        .unwrap();
        store.put_event(&native_event, &prices, &settings)?;
        let mut agy_est = EstimateCommon {
            sampling_mode: "automatic".into(),
            account_key: "antigravity:agy-acc-1".into(),
            source_ids: vec!["local-agy".into()],
            shared_source_ids: vec!["local-agy".into()],
            started_at: base,
            checkpoint_at: base + 50,
            ..Default::default()
        };
        store.calculate_usage(&mut agy_est, Some("gemini"))?;
        assert_eq!(agy_est.calculation_status, "ready");
        assert_eq!(agy_est.total_tokens, 1200);
        // Excluded API tokens: 1120 (Anthropic) + 1200 (DeepSeek) = 2320
        assert_eq!(agy_est.excluded_api_tokens, 2320);

        // Verify Codex account 1 automatic estimate includes req-siwc-1 (1250) and excludes req-siwc-2.
        let mut codex_est = EstimateCommon {
            sampling_mode: "automatic".into(),
            account_key: "codex:codex-acc-1".into(),
            source_ids: vec!["local-codex".into()],
            shared_source_ids: vec!["local-codex".into()],
            started_at: base,
            checkpoint_at: base + 50,
            ..Default::default()
        };
        store.calculate_usage(&mut codex_est, None)?;
        assert_eq!(codex_est.calculation_status, "ready");
        assert_eq!(codex_est.total_tokens, 1250);
        Ok(())
    }
}
