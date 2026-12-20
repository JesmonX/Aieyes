use crate::contracts::{FIVE_HOUR_MINUTES, WEEK_MINUTES};
use crate::models::*;
use serde_json::Value;

pub const PARSER_VERSION: u32 = 7;
pub fn parser_version(provider: &str) -> u32 {
    if matches!(provider, "custom" | "zcode") {
        return 8;
    }
    if provider == "codex" {
        return 13;
    }
    if provider == "codebuddy" {
        return 12;
    }
    if provider == "copilot" {
        return 10; // Replay native TTFT, duration and inter-token latency.
    }
    if provider == "kimi" {
        return 10;
    }
    if crate::opencode::family(provider) {
        return 10;
    }
    if crate::qoder_family::is_qoder(provider) {
        return 15;
    }
    if provider == "deepseek-harness" {
        return 12;
    }
    if matches!(provider, "pi" | "omp") {
        return 9;
    }
    if provider == "claude" {
        return 9;
    }
    if provider == "antigravity" {
        return 11;
    }
    if provider == "workbuddy" {
        return 9;
    }
    if provider == "grok" {
        10
    } else {
        PARSER_VERSION
    }
}

fn count(v: &Value, name: &str) -> u64 {
    v.get(name).and_then(Value::as_u64).unwrap_or(0)
}

pub fn codex_tokens(v: &Value) -> Option<Tokens> {
    let all_input = v.get("input_tokens")?.as_u64()?;
    let cache_read = count(v, "cached_input_tokens");
    let cache_write = count(v, "cache_write_input_tokens");
    Some(Tokens {
        input: all_input
            .checked_sub(cache_read)?
            .checked_sub(cache_write)?,
        output: count(v, "output_tokens"),
        cache_read,
        cache_write,
        reasoning: count(v, "reasoning_output_tokens"),
    })
}

/// ChatGPT Work shares Codex metering; only the displayed agent differs.
fn codex_agent(state: &ParseState) -> String {
    match state.originator.as_str() {
        crate::session_events::CODEX_WORK_ORIGINATOR => "chatgpt-work".into(),
        "" => String::new(),
        _ => "codex".into(),
    }
}

fn event(
    source: &Source,
    state: &ParseState,
    stamp: i64,
    model: String,
    tokens: Tokens,
    identity: String,
    attribution: &str,
) -> UsageEvent {
    UsageEvent {
        usage_version: 0,
        turn_id: state.turn_id.clone(),
        id: event_id(&source.provider, &source.id, &source.account_id, &identity),
        import_identity: Some(identity),
        source_id: source.id.clone(),
        account_id: source.account_id.clone(),
        provider: crate::providers::canonical(&source.provider).into(),
        session_id: state.session_id.clone(),
        timestamp: stamp,
        timestamp_ms: None,
        model,
        tokens,
        attribution: attribution.into(),
        billing: BillingEvidence {
            category: "unknown".into(),
            evidence: state.model_provider.clone(),
        },
        native_credits: None,
        raw_tokens: None,
        inheritance: None,
        interval_start: None,
        interval_evidence: String::new(),
        agent: codex_agent(state),
        output_timing: None,
    }
}

pub fn event_id(provider: &str, source_id: &str, account_id: &str, identity: &str) -> String {
    let provider = crate::providers::canonical(provider);
    let namespace = if account_id.is_empty() {
        format!("source:{source_id}")
    } else {
        account_id.to_string()
    };
    hash(&format!("{provider}:{namespace}:{identity}"))
}

pub fn parse(source: &Source, state: &mut ParseState, v: &Value) -> Option<UsageEvent> {
    state.parser_version = parser_version(&source.provider);
    state.counter_correction = None;
    let mut parsed = match source.provider.as_str() {
        "codex" => parse_codex(source, state, v),
        "qoder" | "qoder-cn" | "pi" | "omp" if v["tokens"].is_object() => {
            parse_normalized(source, state, v)
        }
        "claude" | "qoder" | "qoder-cn" => parse_claude(source, state, v),
        "pi" | "omp" => crate::pi_history::parse(source, state, v),
        "kimi" | "codebuddy" | "workbuddy" | "copilot" => {
            crate::native_agents::parse(source, state, v)
        }
        "deepseek-harness" if v["type"].is_string() => {
            crate::native_agents::parse_dsh(source, state, v)
        }
        _ => parse_normalized(source, state, v),
    }?;
    parsed.timestamp_ms = precise_millis(&v["timestamp"])
        .or_else(|| precise_millis(&v["time"]))
        .filter(|ms| i64::try_from(ms / 1000).ok() == Some(parsed.timestamp))
        .or(parsed.timestamp_ms);
    Some(parsed)
}

/// Do not turn a seconds-only counter into a supposedly precise timestamp.
pub(crate) fn precise_millis(value: &Value) -> Option<u64> {
    if let Some(n) = value.as_u64() {
        return (n > 10_000_000_000).then_some(n);
    }
    if let Some(n) = value.as_f64() {
        if !n.is_finite() || n <= 0.0 {
            return None;
        }
        let ms = if n > 10_000_000_000.0 {
            n
        } else if n.fract() != 0.0 {
            n * 1000.0
        } else {
            return None;
        };
        return (ms < u64::MAX as f64).then_some(ms.round() as u64);
    }
    millis(value)
}

pub(crate) fn millis(value: &Value) -> Option<u64> {
    if let Some(n) = value.as_u64() {
        return if n > 10_000_000_000 {
            Some(n)
        } else {
            n.checked_mul(1000)
        };
    }
    chrono::DateTime::parse_from_rfc3339(value.as_str()?)
        .ok()
        .and_then(|t| u64::try_from(t.timestamp_millis()).ok())
}
pub(crate) fn remember_request(state: &mut ParseState, key: String, start: u64) {
    state.request_starts.entry(key).or_insert(start);
    while state.request_starts.len() > 256 {
        let oldest = state
            .request_starts
            .iter()
            .min_by_key(|(_, time)| *time)
            .map(|(k, _)| k.clone());
        if let Some(key) = oldest {
            state.request_starts.remove(&key);
        }
    }
}
pub(crate) fn request_timing(
    start: u64,
    end: u64,
    evidence: &str,
    request_id: String,
) -> Option<OutputTiming> {
    let duration_ms = end.checked_sub(start).filter(|n| *n > 0)?;
    Some(OutputTiming {
        duration_ms,
        evidence: evidence.into(),
        request_id,
        ..Default::default()
    })
}

fn parse_codex(source: &Source, state: &mut ParseState, v: &Value) -> Option<UsageEvent> {
    let payload = &v["payload"];
    match v["type"].as_str()? {
        "event_msg" if payload["type"] == "task_started" => {
            state.task_started_at = timestamp(&v["timestamp"]);
            state.turn_id = payload["turn_id"].as_str().unwrap_or("").into();
            state.request_start_ms = millis(&v["timestamp"]);
            state.request_end_ms = None;
            None
        }
        "event_msg" if payload["type"] == "item_completed" => {
            // Late completions keep their original turn; never feed the current request clock.
            if payload["turn_id"].as_str() != Some(state.turn_id.as_str())
                || state.turn_id.is_empty()
            {
                return None;
            }
            if matches!(
                payload["item"]["type"].as_str(),
                Some("Reasoning" | "AgentMessage")
            ) && let Some(end) = payload["completed_at_ms"].as_u64()
            {
                state.request_end_ms = Some(state.request_end_ms.unwrap_or(0).max(end));
            }
            None
        }
        "response_item" => {
            let kind = payload["type"].as_str().unwrap_or("");
            if kind.ends_with("_output") {
                // A tool result is the next request's input, after tool/approval waits have ended.
                if state.request_end_ms.is_none() {
                    state.request_start_ms = millis(&v["timestamp"]);
                }
            } else if (kind == "reasoning"
                || kind.ends_with("_call")
                || (kind == "message" && payload["role"] == "assistant"))
                && let Some(end) = millis(&v["timestamp"])
            {
                state.request_end_ms = Some(state.request_end_ms.unwrap_or(0).max(end));
            }
            None
        }
        "event_msg" if payload["type"] == "task_complete" || payload["type"] == "turn_aborted" => {
            state.task_started_at = None;
            state.request_start_ms = None;
            state.request_end_ms = None;
            None
        }
        "session_meta" => {
            if let Some(id) = payload["id"].as_str().or(payload["session_id"].as_str())
                && id != state.session_id
            {
                *state = ParseState {
                    session_id: id.into(),
                    parser_version: parser_version(&source.provider),
                    precise_counting: state.precise_counting,
                    counting_generation: state.counting_generation,
                    ..Default::default()
                };
            }
            state.session_started_at =
                timestamp(&payload["timestamp"]).or_else(|| timestamp(&v["timestamp"]));
            state.model_provider = payload["model_provider"].as_str().unwrap_or("").into();
            if let Some(originator) = payload["originator"].as_str().filter(|s| !s.is_empty()) {
                state.originator = originator.into();
            }
            if let Some(id) = payload["id"].as_str().or(payload["session_id"].as_str()) {
                state.session_id = id.into();
            }
            if payload["history_base"].is_object() && state.last_cumulative.is_none() {
                state.inherited_history = Some(crate::codex_history::InheritedHistory {
                    parent_thread: payload["history_base"]["thread_id"]
                        .as_str()
                        .unwrap_or("")
                        .into(),
                    end_byte_offset: payload["history_base"]["end_byte_offset"]
                        .as_u64()
                        .unwrap_or(0),
                    issue: if state.precise_counting.unwrap_or(true) {
                        "继承历史尚未解析".into()
                    } else {
                        String::new()
                    },
                    ..Default::default()
                });
                state.first_inherited_count = true;
            }
            None
        }
        "turn_context" => {
            state.turn_id = payload["turn_id"].as_str().unwrap_or("").into();
            if let Some(model) = payload["model"].as_str() {
                state.model = model.into();
            }
            None
        }
        "event_msg" if payload["type"] == "token_count" => {
            let stamp = timestamp(&v["timestamp"])?;
            let cumulative = codex_tokens(&payload["info"]["total_token_usage"])?;
            let inherited = state
                .first_inherited_count
                .then(|| state.inherited_history.clone())
                .flatten();
            if state.last_cumulative.as_ref() == Some(&cumulative) && inherited.is_none() {
                return None;
            }
            let mut interval_start = (state.last_timestamp > 0)
                .then_some(state.last_timestamp)
                .or(state.session_started_at);
            let precise = state.precise_counting.unwrap_or(true);
            let (tokens, attribution) = if inherited.is_some() && !precise {
                (cumulative.clone(), "session-summary")
            } else if inherited.as_ref().is_some_and(|h| h.tokens.is_none()) {
                // Keep a recoverable, zero-valued tombstone instead of charging an
                // inherited counter whose parent has not arrived yet.
                (Tokens::default(), "unresolved-inheritance")
            } else {
                match &state.last_cumulative {
                    None => (cumulative.clone(), "session-summary"),
                    Some(prev) => {
                        if let Some(delta) = cumulative.checked_delta(prev) {
                            (delta, "event")
                        } else {
                            if inherited.is_none() {
                                state.cumulative_segment += 1;
                            }
                            (
                                codex_tokens(&payload["info"]["last_token_usage"])?,
                                "counter-reset",
                            )
                        }
                    }
                }
            };
            // A task boundary is only stronger evidence when this whole delta is
            // exactly the last request. Never relocate an accumulated summary.
            let task_boundary = state.task_started_at.filter(|start| {
                *start <= stamp
                    && interval_start.is_none_or(|old| *start > old)
                    && codex_tokens(&payload["info"]["last_token_usage"]).as_ref() == Some(&tokens)
            });
            if let Some(start) = task_boundary {
                interval_start = Some(start);
            }
            state.last_cumulative = Some(cumulative.clone());
            state.last_timestamp = stamp;
            state.first_inherited_count = false;
            if tokens.total() == 0 && inherited.is_none() {
                return None;
            }
            let identity = format!(
                "{}:{}:{}:{}",
                state.session_id,
                state.cumulative_segment,
                stamp,
                serde_json::to_string(&cumulative).ok()?
            );
            let mut parsed = event(
                source,
                state,
                stamp,
                if state.model.is_empty() {
                    "unknown".into()
                } else {
                    state.model.clone()
                },
                tokens,
                identity,
                attribution,
            );
            let limits = &payload["rate_limits"];
            // A cumulative catch-up can cross providers or turns. Only the last
            // request's complete delta may inherit its response's quota evidence.
            let request_complete =
                codex_tokens(&payload["info"]["last_token_usage"]).as_ref() == Some(&parsed.tokens);
            if request_complete {
                parsed.billing.evidence = "codex-request-v4".into();
            } else {
                // A catch-up counter can include older turns. Keep the session total, but
                // do not label the entire delta as usage of the turn that happened to log it.
                parsed.turn_id.clear();
            }
            // Request/response bounds include first-token wait. Catch-up deltas and clocks
            // without an explicit current-turn/tool-result start remain unknown.
            let start = state.request_start_ms.take();
            let end = state.request_end_ms.take();
            if request_complete {
                parsed.output_timing = start.zip(end).and_then(|(start, end)| {
                    request_timing(
                        start,
                        end,
                        "codex-request-v1",
                        format!("{}:{}:{start}", state.session_id, state.turn_id),
                    )
                });
            }
            if request_complete
                && limits["plan_type"]
                    .as_str()
                    .is_some_and(|p| !["api", "free", ""].contains(&p))
                && (limits["primary"].is_object() || limits["secondary"].is_object())
            {
                parsed.billing = BillingEvidence {
                    category: "subscription".into(),
                    evidence: "codex-response-rate-limits".into(),
                };
            }
            parsed.interval_start = interval_start;
            if task_boundary.is_some() {
                parsed.interval_evidence = "task-request-v2".into();
            }
            if let Some(history) = inherited {
                if precise && history.tokens.is_some() {
                    parsed.attribution = "inherited-counter".into();
                }
                state.counter_correction = Some(crate::codex_history::CounterCorrection {
                    event: parsed.clone(),
                    history,
                });
            }
            (parsed.tokens.total() > 0).then_some(parsed)
        }
        _ => None,
    }
}

fn update_qoder_session(source: &Source, state: &mut ParseState, v: &Value) {
    if let Some(id) = v["sessionId"].as_str().filter(|id| !id.is_empty()) {
        let placeholder = state.session_id.is_empty()
            || state
                .session_id
                .strip_prefix(&source.id)
                .is_some_and(|rest| rest.starts_with(':'));
        if !placeholder && state.session_id != id {
            state.qoder_main_model.clear();
            state.qoder_selected_model.clear();
            state.qoder_resolved_model.clear();
        }
        state.session_id = id.into();
    }
}

fn update_qoder_selected_model(state: &mut ParseState, selected: &str) {
    let selected = selected.trim();
    if selected.starts_with('<') {
        return;
    }
    if selected != state.qoder_selected_model {
        state.qoder_resolved_model.clear();
    }
    if selected.is_empty() || selected.eq_ignore_ascii_case("auto") {
        state.qoder_selected_model.clear();
    } else {
        state.qoder_selected_model = selected.into();
    }
}

fn parse_claude(source: &Source, state: &mut ParseState, v: &Value) -> Option<UsageEvent> {
    if source.provider == "claude" && v["type"] == "api-request" {
        if let (Some(id), Some(start)) = (v["id"].as_str(), millis(&v["timestamp"])) {
            remember_request(state, format!("claude:{id}"), start);
        }
        return None;
    }
    if crate::qoder_family::is_qoder(&source.provider) {
        // Qoder writes several assistant blocks per response, with usage only
        // on the last. Follow the explicit parent chain within one message ID.
        if let (Some(session), Some(uuid)) = (
            v["sessionId"].as_str().filter(|s| !s.is_empty()),
            v["uuid"].as_str().filter(|s| !s.is_empty()),
        ) {
            if v["type"] == "user"
                && let Some(ms) = precise_millis(&v["timestamp"])
            {
                remember_request(state, format!("input:{session}:{uuid}"), ms);
            } else if v["type"] == "assistant"
                && v["isApiErrorMessage"] != true
                && let (Some(parent), Some(msg)) =
                    (v["parentUuid"].as_str(), v["message"]["id"].as_str())
                && let Some(&ms) = state
                    .request_starts
                    .get(&format!("input:{session}:{parent}"))
                    .or_else(|| {
                        state
                            .request_starts
                            .get(&format!("block:{session}:{msg}:{parent}"))
                    })
            {
                remember_request(state, format!("block:{session}:{msg}:{uuid}"), ms);
            }
        }
        // Qoder CLI 1.1.83–1.1.90 echoes the gateway's `"auto"` in assistant
        // `message.model` even for explicitly selected models. Track the
        // concrete model key written on `runtime-config` and `user` turns;
        // genuine `"auto"` selections clear it so they remain `"auto"`.
        match v["type"].as_str() {
            Some("runtime-config") => {
                update_qoder_session(source, state, v);
                if let Some(selected) = v["model"].as_str() {
                    update_qoder_selected_model(state, selected);
                    state.qoder_resolved_model = millis(&v["timestamp"])
                        .and_then(|stamp| {
                            state.qoder_model_context.as_ref()?.resolve(
                                &state.session_id,
                                selected,
                                stamp,
                            )
                        })
                        .unwrap_or_default();
                }
                return None;
            }
            Some("user") => {
                update_qoder_session(source, state, v);
                if let Some(selected) = v["businessModelKey"]
                    .as_str()
                    .or_else(|| v["businessIdentity"]["model_key"].as_str())
                {
                    update_qoder_selected_model(state, selected);
                }
                return None;
            }
            _ => {}
        }
    }
    if v["type"] != "assistant" || v["isApiErrorMessage"] == true {
        return None;
    }
    let msg = &v["message"];
    let raw_model = msg["model"].as_str()?;
    if raw_model.starts_with('<') {
        return None;
    }
    let model: String = if crate::qoder_family::is_qoder(&source.provider) {
        update_qoder_session(source, state, v);
        let resolved = if v["modelSource"].as_str() != Some("custom") {
            if !state.qoder_selected_model.is_empty()
                && (raw_model.eq_ignore_ascii_case("auto")
                    || raw_model == state.qoder_selected_model)
            {
                if state.qoder_resolved_model.is_empty() {
                    state.qoder_selected_model.clone()
                } else {
                    state.qoder_resolved_model.clone()
                }
            } else {
                raw_model.to_owned()
            }
        } else {
            raw_model.to_owned()
        };
        if v["isSidechain"] != true
            && (state.qoder_main_model.is_empty()
                || (state.qoder_main_model.eq_ignore_ascii_case("auto")
                    && !resolved.eq_ignore_ascii_case("auto")))
        {
            state.qoder_main_model = resolved.clone();
        }
        resolved
    } else {
        raw_model.to_owned()
    };
    let u = &msg["usage"];
    if !u.is_object() {
        return None;
    }
    let stamp = timestamp(&v["timestamp"])?;
    if !crate::qoder_family::is_qoder(&source.provider)
        && let Some(id) = v["sessionId"].as_str()
    {
        state.session_id = id.into();
    }
    let raw_tokens = Tokens {
        input: count(u, "input_tokens"),
        output: count(u, "output_tokens"),
        cache_read: count(u, "cache_read_input_tokens"),
        cache_write: count(u, "cache_creation_input_tokens"),
        reasoning: 0,
    };
    // Qoder's first-party counters use an inclusive prompt count. Custom
    // Anthropic-compatible providers keep their original usage semantics.
    let mut tokens = raw_tokens.clone();
    if crate::qoder_family::is_qoder(&source.provider)
        && v["modelSource"].as_str() != Some("custom")
    {
        tokens.input = tokens
            .input
            .checked_sub(tokens.cache_read)?
            .checked_sub(tokens.cache_write)?;
    }
    let native_credits = if crate::qoder_family::is_qoder(&source.provider) {
        u["credits"].as_f64().and_then(|credits| {
            let value = NativeCredits {
                credits,
                original_credits: u["original_credits"].as_f64(),
                billable: u["billable"].as_bool(),
                ..Default::default()
            };
            value.valid().then_some(value)
        })
    } else {
        None
    };
    if tokens.total() == 0 && native_credits.is_none() {
        return None;
    }
    let id = msg["id"].as_str().or(v["uuid"].as_str())?;
    let identity = format!(
        "{}:{}:{}",
        state.session_id,
        v["requestId"].as_str().unwrap_or(""),
        id
    );
    let mut parsed = event(
        source,
        state,
        stamp,
        if crate::qoder_family::is_qoder(&source.provider)
            && v["isSidechain"] == true
            && !state.qoder_main_model.is_empty()
        {
            state.qoder_main_model.clone()
        } else {
            model
        },
        tokens,
        identity,
        "event",
    );
    if source.provider == "claude"
        && let (Some(id), Some(end)) = (v["requestRef"].as_str(), millis(&v["timestamp"]))
        && let Some(start) = state.request_starts.get(&format!("claude:{id}"))
    {
        parsed.output_timing = request_timing(
            *start,
            end,
            "claude-request-v1",
            format!("{}:{id}", state.session_id),
        );
    }
    parsed.native_credits = native_credits;
    // Native response IDs survive history copies; the original timestamp disambiguates
    // clients that reuse short response IDs across independent requests.
    parsed.inheritance = Some(UsageInheritance {
        origin: format!(
            "response:{}:{}:{}",
            v["requestId"].as_str().unwrap_or(""),
            id,
            v["timestamp"]
        ),
        inherited: false,
    });
    if crate::qoder_family::is_qoder(&source.provider) {
        parsed.raw_tokens = Some(raw_tokens);
        if let (Some(uuid), Some(end)) = (v["uuid"].as_str(), precise_millis(&v["timestamp"]))
            && let Some(&start) = state
                .request_starts
                .get(&format!("block:{}:{id}:{uuid}", state.session_id))
        {
            parsed.output_timing = request_timing(
                start,
                end,
                "qoder-input-response-v1",
                format!("{}:{id}", state.session_id),
            );
        }
    }
    Some(parsed)
}

pub(crate) fn parse_normalized(
    source: &Source,
    state: &mut ParseState,
    v: &Value,
) -> Option<UsageEvent> {
    let tokens: Tokens = serde_json::from_value(v.get("tokens")?.clone()).ok()?;
    let stamp = timestamp(&v["timestamp"])?;
    let id = v["id"].as_str()?;
    let session = v["sessionId"].as_str().unwrap_or("import");
    if crate::qoder_family::is_qoder(&source.provider)
        && !state.session_id.is_empty()
        && state.session_id != session
    {
        state.qoder_main_model.clear();
        state.qoder_selected_model.clear();
        state.qoder_resolved_model.clear();
    }
    state.session_id = session.into();
    let model = v["model"].as_str()?.to_string();
    if crate::qoder_family::is_qoder(&source.provider) && state.qoder_main_model.is_empty() {
        state.qoder_main_model = model.clone();
    }
    let mut parsed = event(
        source,
        state,
        stamp,
        model,
        tokens,
        format!("{}:{id}", state.session_id),
        "import",
    );
    parsed.timestamp_ms = precise_millis(&v["timestamp"]).or_else(|| {
        v["timestampMs"]
            .as_u64()
            .filter(|ms| i64::try_from(ms / 1000).ok() == Some(stamp))
    });
    // This marker belongs only to a Cline legacy task's canonical cumulative
    // row. Version 3 removes an ambiguous child aggregate when independent,
    // explicitly related child records appear after an earlier import.
    if source.provider == "cline"
        && id == format!("task:{session}")
        && let Some(version @ (2 | 3)) = v["clineTaskUsageVersion"].as_u64()
    {
        parsed.usage_version = version as u32;
    }
    if source.provider == "antigravity" && v["intervalEvidence"] == "antigravity-step-v1" {
        parsed.output_timing = serde_json::from_value::<OutputTiming>(v["requestTiming"].clone())
            .ok()
            .filter(|t| t.duration_ms > 0 && t.evidence == "antigravity-request-v1");
    }
    // Explicit per-request measurements in standard JSONL exports. Bind
    // identity to this row rather than trusting an arbitrary request label.
    if v["requestTiming"]["evidence"] == "native-stream-v1" {
        let t = &v["requestTiming"];
        let elapsed = t["durationMs"].as_u64().unwrap_or(0);
        let valid = |n: &u64| elapsed == 0 || *n <= elapsed;
        let wait = t["ttftMs"].as_u64().filter(valid);
        let stream = t["streamMs"].as_u64().filter(valid).filter(|n| *n > 0);
        if wait.is_some() || stream.is_some() || elapsed > 0 {
            parsed.output_timing = Some(OutputTiming {
                duration_ms: elapsed,
                request_id: parsed.id.clone(),
                evidence: "native-stream-v1".into(),
                ttft_ms: wait,
                stream_ms: stream,
            });
        }
    }
    parsed.interval_start = timestamp(&v["intervalStart"]);
    parsed.interval_evidence = v["intervalEvidence"].as_str().unwrap_or("").into();
    // Standard exports may explicitly name the original request. Absent that
    // evidence, session relationships or matching counters prove nothing.
    parsed.inheritance = serde_json::from_value::<UsageInheritance>(v["inheritance"].clone())
        .ok()
        .filter(|proof| !proof.origin.trim().is_empty() && proof.origin.len() <= 4096);
    if matches!(
        source.provider.as_str(),
        "qoder" | "qoder-cn" | "codebuddy" | "workbuddy"
    ) {
        parsed.native_credits = serde_json::from_value::<NativeCredits>(v["nativeCredits"].clone())
            .ok()
            .filter(NativeCredits::valid);
        if let Some(c) = &mut parsed.native_credits {
            c.aliases.clear();
            c.mirror_of = None;
            c.mirrored_by = None;
        }
        if source.provider == "workbuddy" && parsed.native_credits.is_some() {
            parsed.usage_version = parser_version(&source.provider);
            parsed.attribution = "workbuddy-credit".into();
        }
    }
    if let Some(category @ ("api" | "subscription")) = v["billing"]["category"].as_str() {
        parsed.billing = BillingEvidence {
            category: category.into(),
            evidence: "normalized-record".into(),
        };
    }
    Some(parsed)
}

pub fn codex_quota(source: &Source, value: &Value, stamp: i64, origin: &str) -> QuotaSnapshot {
    let mut q = QuotaSnapshot {
        source_id: source.id.clone(),
        account_id: source.account_id.clone(),
        provider: crate::providers::canonical(&source.provider).into(),
        name: source.name.clone(),
        updated_at: stamp,
        origin: origin.into(),
        ..Default::default()
    };
    q.subscription_expires_at = value["subscriptionExpiresAt"].as_i64();
    let maps = value.get("rateLimitsByLimitId").and_then(Value::as_object);
    let fallback = value.get("rateLimits").unwrap_or(value);
    let buckets: Vec<(&str, &Value)> = if let Some(m) = maps.filter(|m| !m.is_empty()) {
        m.iter().map(|(k, v)| (k.as_str(), v)).collect()
    } else {
        vec![("codex", fallback)]
    };
    for (name, bucket) in buckets {
        q.plan = q.plan.or_else(|| {
            bucket["planType"]
                .as_str()
                .or(bucket["plan_type"].as_str())
                .map(str::to_string)
        });
        for key in ["primary", "secondary"] {
            let w = &bucket[key];
            if let Some(used) = w["usedPercent"].as_f64().or(w["used_percent"].as_f64()) {
                let duration = w["windowDurationMins"]
                    .as_i64()
                    .or(w["window_minutes"].as_i64());
                let label = match duration {
                    Some(FIVE_HOUR_MINUTES) => "5h".into(),
                    Some(WEEK_MINUTES) => "7d".into(),
                    Some(n) if n % 60 == 0 => format!("{}h", n / 60),
                    Some(n) => format!("{n}m"),
                    None => key.into(),
                };
                q.windows.push(QuotaWindow {
                    id: format!("{name}:{key}"),
                    group_id: name.into(),
                    group_name: name.into(),
                    name: if name == "codex" {
                        label
                    } else {
                        format!("{name} · {label}")
                    },
                    used_percent: used,
                    window_minutes: duration,
                    resets_at: w["resetsAt"].as_i64().or(w["resets_at"].as_i64()),
                });
            }
        }
    }
    // Credits are shared balances, never a sum of model-specific buckets.
    let primary = value.get("rateLimits").unwrap_or(value);
    let credit = primary
        .get("credits")
        .filter(|v| v.is_object())
        .or_else(|| {
            maps.and_then(|m| m.get("codex"))
                .and_then(|v| v.get("credits"))
                .filter(|v| v.is_object())
        });
    q.credits = credit.and_then(|v| serde_json::from_value(v.clone()).ok());
    q.credits_updated_at = q.credits.as_ref().map(|_| stamp);
    q.credits_origin = q.credits.as_ref().map(|_| origin.into());
    q.bank_reset = value
        .get("rateLimitResetCredits")
        .filter(|v| v.is_object())
        .cloned();
    q.bank_updated_at = q.bank_reset.as_ref().map(|_| stamp);
    q
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn source() -> Source {
        Source {
            id: "s1".into(),
            account_id: "a1".into(),
            ..Default::default()
        }
    }
    fn line(input: u64, cache: u64, output: u64) -> Value {
        json!({"type":"event_msg","timestamp":"2026-10-03T01:00:00Z","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":input,"cached_input_tokens":cache,"output_tokens":output},"last_token_usage":{"input_tokens":input,"cached_input_tokens":cache,"output_tokens":output}}}})
    }
    fn request_stamp(ms: i64) -> String {
        chrono::DateTime::from_timestamp_millis(1_700_000_000_000 + ms)
            .unwrap()
            .to_rfc3339()
    }
    #[test]
    fn precise_timestamps_keep_units_and_cannot_replace_a_different_event_time() {
        assert_eq!(precise_millis(&json!(1_700_000_000)), None);
        assert_eq!(precise_millis(&json!(1_700_000_000.0)), None);
        assert_eq!(
            precise_millis(&json!(1_700_000_000.125)),
            Some(1_700_000_000_125)
        );
        assert_eq!(
            precise_millis(&json!(1_700_000_000_125.0)),
            Some(1_700_000_000_125)
        );
        assert_eq!(
            precise_millis(&json!(1_700_000_000_125.25)),
            Some(1_700_000_000_125)
        );
        assert_eq!(precise_millis(&json!(-1)), None);
        assert_eq!(precise_millis(&json!(1e30)), None);
        let agent = Source {
            provider: "antigravity".into(),
            ..source()
        };
        let mut row = json!({"id":"request","sessionId":"s","timestamp":1700000002,"timestampMs":1700000002125u64,"time":1700000099125u64,"model":"test","tokens":{"input":10,"output":40}});
        assert_eq!(
            parse(&agent, &mut ParseState::default(), &row)
                .unwrap()
                .timestamp_ms,
            Some(1_700_000_002_125)
        );
        row["timestampMs"] = json!(1_700_000_003_000u64);
        assert_eq!(
            parse(&agent, &mut ParseState::default(), &row)
                .unwrap()
                .timestamp_ms,
            None
        );
    }
    #[test]
    fn codex_request_clocks_ignore_old_turns_and_exclude_tool_waits() {
        let mut state = ParseState {
            session_id: "s".into(),
            model: "gpt-test".into(),
            ..Default::default()
        };
        let start = |turn: &str, ms| json!({"type":"event_msg","timestamp":request_stamp(ms),"payload":{"type":"task_started","turn_id":turn}});
        let item = |turn: &str, end| json!({"type":"event_msg","timestamp":request_stamp(end),"payload":{"type":"item_completed","turn_id":turn,"item":{"id":"i","type":"AgentMessage"},"completed_at_ms":1_700_000_000_000i64+end}});
        let count = |total, ms| json!({"type":"event_msg","timestamp":request_stamp(ms),"payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":total,"output_tokens":total},"last_token_usage":{"input_tokens":50,"output_tokens":50}}}});
        parse(&source(), &mut state, &start("old", 0));
        parse(&source(), &mut state, &start("new", 30_000));
        parse(&source(), &mut state, &item("old", 29_000));
        parse(&source(), &mut state, &item("new", 34_000));
        // Even an old-turn completion arriving after the new response cannot inflate its clock.
        parse(&source(), &mut state, &item("old", 39_000));
        let event = parse(&source(), &mut state, &count(50, 40_000)).unwrap();
        assert_eq!(event.output_timing.unwrap().duration_ms, 4_000);
        // The last result of the tool is the next request boundary, not the previous token count.
        parse(
            &source(),
            &mut state,
            &json!({"type":"response_item","timestamp":request_stamp(50_000),"payload":{"type":"function_call_output"}}),
        );
        parse(
            &source(),
            &mut state,
            &json!({"type":"response_item","timestamp":request_stamp(55_000),"payload":{"type":"function_call","arguments":"PRIVATE"}}),
        );
        let event = parse(&source(), &mut state, &count(100, 60_000)).unwrap();
        assert_eq!(event.output_timing.unwrap().duration_ms, 5_000);
        // Unbounded/catch-up counters cannot be presented as a measured request.
        assert!(
            parse(&source(), &mut state, &count(200, 70_000))
                .unwrap()
                .output_timing
                .is_none()
        );
    }
    #[test]
    fn claude_requests_match_native_references_not_nearby_records() {
        let source = Source {
            provider: "claude".into(),
            ..source()
        };
        let mut state = ParseState::default();
        parse(
            &source,
            &mut state,
            &json!({"type":"api-request","id":"request-a","timestamp":request_stamp(0),"params":{"messages":"PRIVATE"}}),
        );
        parse(
            &source,
            &mut state,
            &json!({"type":"api-request","id":"other-request","timestamp":request_stamp(1_000)}),
        );
        let mut response = json!({"type":"assistant","timestamp":request_stamp(2_000),"sessionId":"s","requestRef":"request-a","message":{"id":"answer","model":"claude-test","usage":{"input_tokens":10,"output_tokens":40}}});
        let event = parse(&source, &mut state, &response).unwrap();
        assert_eq!(event.output_timing.as_ref().unwrap().duration_ms, 2_000);
        assert!(!serde_json::to_string(&state).unwrap().contains("PRIVATE"));
        response["requestRef"] = json!("missing");
        assert!(
            parse(&source, &mut state, &response)
                .unwrap()
                .output_timing
                .is_none()
        );
    }
    #[test]
    fn antigravity_normalized_requests_keep_native_step_timing_only_for_that_provider() {
        let row = json!({"id":"request","sessionId":"s","timestamp":1700000002,"model":"gemini-test","tokens":{"input":10,"output":40},"intervalEvidence":"antigravity-step-v1","requestTiming":{"durationMs":2000,"evidence":"antigravity-request-v1","requestId":"s:request"}});
        let agent = Source {
            provider: "antigravity".into(),
            ..source()
        };
        assert_eq!(
            parse(&agent, &mut ParseState::default(), &row)
                .unwrap()
                .output_timing
                .unwrap()
                .duration_ms,
            2000
        );
        let other = Source {
            provider: "opencode".into(),
            ..source()
        };
        assert!(
            parse(&other, &mut ParseState::default(), &row)
                .unwrap()
                .output_timing
                .is_none()
        );
    }
    #[test]
    fn cumulative_usage_and_duplicates() {
        let mut s = ParseState {
            session_id: "thread".into(),
            model: "model".into(),
            ..Default::default()
        };
        let a = parse(&source(), &mut s, &line(100, 60, 20)).unwrap();
        assert_eq!(a.tokens.total(), 120);
        assert_eq!(a.tokens.input, 40);
        assert!(parse(&source(), &mut s, &line(100, 60, 20)).is_none());
        let b = parse(&source(), &mut s, &line(250, 160, 50)).unwrap();
        assert_eq!(b.tokens.total(), 180);
        assert_eq!(b.tokens.cache_read, 100);
    }
    #[test]
    fn claude_cache_is_additive() {
        let s = Source {
            provider: "claude".into(),
            ..source()
        };
        let v = json!({"type":"assistant","timestamp":"2026-10-03T01:00:00Z","sessionId":"c","message":{"id":"m","model":"claude-x","usage":{"input_tokens":20,"output_tokens":10,"cache_read_input_tokens":100,"cache_creation_input_tokens":30}}});
        let e = parse(&s, &mut ParseState::default(), &v).unwrap();
        assert_eq!(e.tokens.total(), 160);
        assert_eq!(e.tokens.all_input(), 150);
    }
    #[test]
    fn qoder_first_party_cache_is_split_but_custom_usage_is_unchanged() {
        let qoder = Source {
            provider: "qoder".into(),
            ..source()
        };
        let mut v = json!({"type":"assistant","timestamp":"2026-10-03T01:00:00Z","sessionId":"c","message":{"id":"m","model":"dfmodel","usage":{"input_tokens":120,"output_tokens":10,"cache_read_input_tokens":80,"cache_creation_input_tokens":20}}});
        let e = parse(&qoder, &mut ParseState::default(), &v).unwrap();
        assert_eq!(
            e.tokens,
            Tokens {
                input: 20,
                output: 10,
                cache_read: 80,
                cache_write: 20,
                reasoning: 0,
            }
        );
        assert_eq!(e.raw_tokens.unwrap().input, 120);
        v["modelSource"] = json!("custom");
        let e = parse(&qoder, &mut ParseState::default(), &v).unwrap();
        assert_eq!((e.tokens.input, e.tokens.total()), (120, 230));
        assert_eq!(e.raw_tokens.unwrap().input, 120);
    }

    #[test]
    fn qoder_auto_attributes_selected_models_and_keeps_genuine_auto() {
        let qoder = Source {
            id: "qoder-src".into(),
            provider: "qoder-cn".into(),
            ..source()
        };
        let mut state = ParseState {
            session_id: "qoder-src:placeholder".into(),
            ..Default::default()
        };
        // Initial default switched before first turn: qoder_main_model must not lock early.
        assert!(
            parse(
                &qoder,
                &mut state,
                &json!({"type":"runtime-config","sessionId":"s1","model":"qfmodel"})
            )
            .is_none()
        );
        assert!(
            parse(
                &qoder,
                &mut state,
                &json!({"type":"runtime-config","sessionId":"s1","model":"kmodel_latest"})
            )
            .is_none()
        );
        assert!(
            parse(
                &qoder,
                &mut state,
                &json!({"type":"user","sessionId":"s1","businessModelKey":"kmodel_latest"})
            )
            .is_none()
        );
        // Tool-result user rows omit businessModelKey and must preserve the selected model.
        assert!(parse(&qoder, &mut state, &json!({"type":"user","sessionId":"s1"})).is_none());

        let first = parse(
            &qoder,
            &mut state,
            &json!({"type":"assistant","timestamp":"2026-11-30T12:10:00Z","sessionId":"s1","message":{"id":"m1","model":"auto","usage":{"input_tokens":100,"output_tokens":10,"cache_read_input_tokens":20,"cache_creation_input_tokens":0}}}),
        )
        .unwrap();
        assert_eq!(first.model, "kmodel_latest");
        assert_eq!(state.qoder_main_model, "kmodel_latest");

        // Mid-session switch to another concrete model updates subsequent auto rows.
        assert!(
            parse(
                &qoder,
                &mut state,
                &json!({"type":"user","sessionId":"s1","businessIdentity":{"model_key":"dfmodel"}})
            )
            .is_none()
        );
        let second = parse(
            &qoder,
            &mut state,
            &json!({"type":"assistant","timestamp":"2026-11-30T12:11:00Z","sessionId":"s1","message":{"id":"m2","model":"auto","usage":{"input_tokens":80,"output_tokens":5,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}),
        )
        .unwrap();
        assert_eq!(second.model, "dfmodel");

        // Explicit concrete model on assistant (e.g. CLI >= 1.1.92) is preserved as-is.
        let concrete = parse(
            &qoder,
            &mut state,
            &json!({"type":"assistant","timestamp":"2026-11-30T12:12:00Z","sessionId":"s1","message":{"id":"m3","model":"mmodel_latest","usage":{"input_tokens":50,"output_tokens":5,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}),
        )
        .unwrap();
        assert_eq!(concrete.model, "mmodel_latest");

        // Custom-provider rows must not inherit first-party selection.
        let custom = parse(
            &qoder,
            &mut state,
            &json!({"type":"assistant","timestamp":"2026-11-30T12:13:00Z","sessionId":"s1","modelSource":"custom","message":{"id":"m4","model":"auto","usage":{"input_tokens":50,"output_tokens":5}}}),
        )
        .unwrap();
        assert_eq!(custom.model, "auto");

        // Switching to genuine auto clears the tracked concrete selection.
        assert!(
            parse(
                &qoder,
                &mut state,
                &json!({"type":"runtime-config","sessionId":"s1","model":"auto"})
            )
            .is_none()
        );
        let genuine_auto = parse(
            &qoder,
            &mut state,
            &json!({"type":"assistant","timestamp":"2026-11-30T12:14:00Z","sessionId":"s1","message":{"id":"m5","model":"auto","usage":{"input_tokens":60,"output_tokens":6,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}),
        )
        .unwrap();
        assert_eq!(genuine_auto.model, "auto");

        // Subagent transcripts have no runtime-config and mark rows isSidechain=true.
        let mut sub_state = ParseState::default();
        assert!(parse(&qoder, &mut sub_state, &json!({"type":"user","sessionId":"s1","isSidechain":true,"businessModelKey":"qmodel_latest"})).is_none());
        let sub = parse(
            &qoder,
            &mut sub_state,
            &json!({"type":"assistant","timestamp":"2026-11-30T12:15:00Z","sessionId":"s1","isSidechain":true,"message":{"id":"m6","model":"auto","usage":{"input_tokens":40,"output_tokens":4,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}),
        )
        .unwrap();
        assert_eq!(sub.model, "qmodel_latest");
    }

    #[test]
    fn bank_count_is_not_detail_count() {
        let q = codex_quota(
            &source(),
            &json!({"rateLimits":{"primary":{"usedPercent":12,"windowDurationMins":300,"resetsAt":123}},"rateLimitResetCredits":{"availableCount":5,"credits":[]}}),
            1,
            "live",
        );
        assert_eq!(q.windows[0].name, "5h");
        assert_eq!(q.bank_reset.unwrap()["availableCount"], 5);
    }
}
