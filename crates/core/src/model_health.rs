//! Native output observations. Request/turn elapsed times never enter the speed series.
use crate::models::{ParseState, UsageEvent, now};
use anyhow::Result;
use chrono::{Duration, Local, TimeZone};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

fn start() -> i64 {
    crate::usage_cache::boundary(Local::now().date_naive() - Duration::days(29))
}

pub fn setup(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS model_samples(
        event_id TEXT REFERENCES events(id) ON DELETE CASCADE ON UPDATE CASCADE,
        slot INTEGER NOT NULL, stamp INTEGER NOT NULL, speed REAL, ttft REAL,
        PRIMARY KEY(event_id,slot));
        CREATE INDEX IF NOT EXISTS model_samples_stamp ON model_samples(stamp);
        CREATE INDEX IF NOT EXISTS model_request_clocks ON events(
            stamp,provider,account_id,model,coalesce(nullif(json_extract(payload,'$.agent'),''),provider),
            coalesce(nullif(json_extract(payload,'$.outputTiming.requestId'),''),id),
            json_extract(payload,'$.tokens.output'),json_extract(payload,'$.outputTiming.durationMs'),
            json_extract(payload,'$.outputTiming.streamMs'),json_extract(payload,'$.outputTiming.ttftMs'),
            json_extract(payload,'$.outputTiming.evidence'))
        WHERE json_extract(payload,'$.outputTiming.durationMs') IS NOT NULL;",
    )?;
    // A task_complete can arrive in a later scan, without another usage delta.
    for (action, row, condition) in [
        ("INSERT", "NEW", "1"),
        (
            "UPDATE",
            "NEW",
            "OLD.speed IS NOT NEW.speed OR OLD.ttft IS NOT NEW.ttft",
        ),
        ("DELETE", "OLD", "1"),
    ] {
        db.execute_batch(&format!(
            "CREATE TRIGGER IF NOT EXISTS model_samples_{action}
            AFTER {action} ON model_samples WHEN {condition} BEGIN
            INSERT INTO usage_day_revision VALUES({row}.stamp/86400,1)
            ON CONFLICT(bucket) DO UPDATE SET revision=revision+1; END;"
        ))?;
    }
    db.execute("DELETE FROM model_samples WHERE stamp < ?1", [start()])?;
    Ok(())
}

// Persist the join across incremental scans. A turn may contain many tool calls,
// but only one native first-token measurement, attached to the first usage event.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Turn {
    id: String,
    first: Option<String>,
    messages: Vec<(u64, u64, u64)>,
}

fn save(db: &Connection, id: &str, slot: i64, speed: Option<f64>, ttft: Option<f64>) -> Result<()> {
    let speed = speed.filter(|v| v.is_finite() && *v > 0.);
    let ttft = ttft.filter(|v| v.is_finite() && *v >= 0.);
    if speed.is_some() || ttft.is_some() {
        db.prepare_cached("INSERT INTO model_samples
            SELECT id,?2,stamp,?3,?4 FROM events WHERE id=?1 AND stamp>=?5
            ON CONFLICT(event_id,slot) DO UPDATE SET speed=coalesce(excluded.speed,speed),ttft=coalesce(excluded.ttft,ttft)")?
            .execute(params![id,slot,speed,ttft,start()])?;
    }
    Ok(())
}

pub fn observe(db: &Connection, state: &mut ParseState, row: &Value) -> Result<()> {
    if row["type"] != "event_msg" {
        return Ok(());
    }
    let p = &row["payload"];
    let id = p["turn_id"].as_str().unwrap_or("");
    if p["type"] == "task_started" {
        state.health_turn = (!id.is_empty()).then(|| Turn {
            id: id.into(),
            ..Default::default()
        });
        return Ok(());
    }
    let Some(turn) = state.health_turn.as_mut().filter(|turn| turn.id == id) else {
        return Ok(());
    };
    match p["type"].as_str() {
        Some("item_completed") if p["item"]["type"] == "AgentMessage" => {
            if let (Some(tokens), Some(begin), Some(end)) = (
                p["content_token_count"].as_u64(),
                p["started_at_ms"].as_u64(),
                p["completed_at_ms"].as_u64(),
            ) && tokens > 0
                && end > begin
                && turn.messages.len() < 128
                && !turn.messages.contains(&(tokens, begin, end))
            {
                turn.messages.push((tokens, begin, end));
            }
        }
        Some("task_complete" | "turn_aborted") => {
            if p["type"] == "task_complete"
                && let Some(event) = &turn.first
            {
                save(db, event, 0, None, p["time_to_first_token_ms"].as_f64())?;
            }
            state.health_turn = None;
        }
        _ => {}
    }
    Ok(())
}

pub fn record(
    db: &Connection,
    state: &mut ParseState,
    row: &Value,
    e: &UsageEvent,
    id: &str,
) -> Result<()> {
    if e.provider == "copilot" && row["type"] == "session.usage_record" {
        let u = &row["data"]["usage"];
        let speed = u["interTokenLatencyMs"]
            .as_f64()
            .filter(|v| *v > 0. && e.tokens.output > 1)
            .map(|ms| 1000. / ms);
        return save(db, id, 0, speed, u["timeToFirstTokenMs"].as_f64());
    }
    if let Some(turn) = state.health_turn.as_mut() {
        let messages = std::mem::take(&mut turn.messages);
        if turn.id == e.turn_id && e.tokens.output > 0 {
            turn.first.get_or_insert_with(|| id.into());
            for (i, (tokens, begin, end)) in messages.into_iter().enumerate() {
                if end > begin {
                    save(
                        db,
                        id,
                        i as i64 + 1,
                        Some(tokens as f64 * 1000. / (end - begin) as f64),
                        None,
                    )?;
                }
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Report {
    #[serde(default, rename = "defaultModels")]
    default_models: BTreeMap<String, String>,
    days: Vec<String>,
    rows: Vec<Row>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Row {
    agent: String,
    model: String,
    day: String,
    speed: Option<Stats>,
    ttft: Option<Stats>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    throughput: Option<Stats>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Stats {
    n: usize,
    mean: f64,
    min: f64,
    p10: f64,
    p25: f64,
    p50: f64,
    p75: f64,
    p90: f64,
    p95: f64,
    p99: f64,
    max: f64,
}

fn stats(mut values: Vec<f64>) -> Option<Stats> {
    let n = values.len();
    if n == 0 {
        return None;
    }
    values.sort_unstable_by(f64::total_cmp);
    let q = |p: f64| {
        let i = (n - 1) as f64 * p;
        let a = values[i.floor() as usize];
        a + (values[i.ceil() as usize] - a) * i.fract()
    };
    Some(Stats {
        n,
        mean: values.iter().sum::<f64>() / n as f64,
        min: values[0],
        p10: q(0.1),
        p25: q(0.25),
        p50: q(0.5),
        p75: q(0.75),
        p90: q(0.9),
        p95: q(0.95),
        p99: q(0.99),
        max: values[n - 1],
    })
}

pub fn report(db: &Connection) -> Result<Report> {
    let today = Local::now().date_naive();
    let days = (0..30)
        .rev()
        .map(|i| (today - Duration::days(i)).to_string())
        .collect();
    // Keep end-to-end throughput separate. Group repeated fragments of one
    // request before pooling, matching the session speed denominator.
    let mut query=db.prepare("SELECT s.stamp,coalesce(nullif(json_extract(e.payload,'$.agent'),''),e.provider),e.model,s.speed,s.ttft,NULL
        FROM model_samples s JOIN events e ON e.id=s.event_id
        WHERE s.stamp BETWEEN ?1 AND ?2 AND json_extract(e.payload,'$.tokens.output')>0
        UNION ALL
        SELECT min(stamp),agent,model,
            CASE WHEN max(stream)>=100 AND (max(elapsed)=0 OR max(stream)<=max(elapsed)) THEN total(output)*1000.0/max(stream) END,
            CASE WHEN max(wait)>=0 AND (max(elapsed)=0 OR max(wait)<=max(elapsed)) THEN max(wait) END,
            total(output)*1000.0/nullif(max(elapsed),0)
        FROM (
            SELECT stamp,provider,account_id,coalesce(nullif(json_extract(payload,'$.agent'),''),provider) agent,model,
                coalesce(nullif(json_extract(payload,'$.outputTiming.requestId'),''),id) request,
                json_extract(payload,'$.tokens.output') output,
                json_extract(payload,'$.outputTiming.durationMs') elapsed,
                json_extract(payload,'$.outputTiming.streamMs') stream,
                json_extract(payload,'$.outputTiming.ttftMs') wait
            FROM events WHERE stamp BETWEEN ?1 AND ?2 AND output>0 AND json_extract(payload,'$.outputTiming.durationMs') IS NOT NULL
            AND (json_extract(payload,'$.outputTiming.evidence')='native-stream-v1'
              OR json_extract(payload,'$.outputTiming.evidence')=provider||'-request-v1'
              OR (provider IN ('qoder','qoder-cn') AND json_extract(payload,'$.outputTiming.evidence')='qoder-input-response-v1'))
        ) GROUP BY provider,account_id,agent,model,request
          HAVING max(elapsed)>0 OR max(wait)>=0 OR max(stream)>=100")?;
    let mut rows = query.query(params![start(), now()])?;
    let mut groups = BTreeMap::new();
    while let Some(r) = rows.next()? {
        let Some(date) = Local.timestamp_opt(r.get(0)?, 0).single() else {
            continue;
        };
        let agent: String = r.get(1)?;
        let model: String = r.get(2)?;
        let model = crate::providers::model_key(&agent, &model);
        // Pool raw observations, never averages or percentiles of other groups.
        for key in ["", &agent] {
            let (rates, waits, throughputs) = groups
                .entry((
                    key.to_owned(),
                    model.to_owned(),
                    date.date_naive().to_string(),
                ))
                .or_insert_with(|| (Vec::new(), Vec::new(), Vec::new()));
            throughputs.extend(r.get::<_, Option<f64>>(5)?);
            rates.extend(r.get::<_, Option<f64>>(3)?);
            waits.extend(r.get::<_, Option<f64>>(4)?);
        }
    }
    let rows: Vec<_> = groups
        .into_iter()
        .map(|((agent, model, day), (rates, waits, throughputs))| Row {
            throughput: stats(throughputs),
            agent,
            model,
            day,
            speed: stats(rates),
            ttft: stats(waits),
        })
        .collect();
    let since = crate::usage_cache::boundary(today - Duration::days(6));
    let default_models = default_models(db, &rows, since, now())?;
    Ok(Report {
        days,
        rows,
        default_models,
    })
}

// Rank usage requests, not token volume or the number of available metrics.
// Only offer models that have something to plot in the current 30-day report.
fn default_models(
    db: &Connection,
    rows: &[Row],
    since: i64,
    until: i64,
) -> Result<BTreeMap<String, String>> {
    let mut ranks = BTreeMap::new();
    for row in rows {
        if row.model.eq_ignore_ascii_case("codex-auto-review") || row.model.is_empty() {
            continue;
        }
        let rank = ranks
            .entry(row.agent.as_str())
            .or_insert_with(BTreeMap::new)
            .entry(row.model.as_str())
            .or_insert((0i64, 0i64, ""));
        rank.2 = rank.2.max(row.day.as_str());
    }
    if ranks.is_empty() {
        return Ok(BTreeMap::new());
    }
    // Count even untimed calls. Collapse fragments with the same native request ID.
    let mut query = db.prepare("SELECT agent, name, count(*), max(last_at) FROM (
        SELECT coalesce(nullif(json_extract(payload,'$.agent'),''),provider) AS agent,
               usage_model(provider,model) AS name, max(stamp) AS last_at
        FROM events WHERE stamp BETWEEN ?1 AND ?2
        GROUP BY provider,account_id,agent,name,coalesce(nullif(json_extract(payload,'$.outputTiming.requestId'),''),id)
    ) GROUP BY agent,name")?;
    let mut usage = query.query(params![since, until])?;
    while let Some(row) = usage.next()? {
        let agent: String = row.get(0)?;
        let model: String = row.get(1)?;
        for key in ["", agent.as_str()] {
            if let Some(rank) = ranks
                .get_mut(key)
                .and_then(|models| models.get_mut(model.as_str()))
            {
                rank.0 += row.get::<_, i64>(2)?;
                rank.1 = rank.1.max(row.get(3)?);
            }
        }
    }
    // Break ties by most recent call. Without recent usage prefer the latest sample.
    Ok(ranks
        .into_iter()
        .filter_map(|(agent, models)| {
            let (model, _) = models.into_iter().max_by_key(|(_, rank)| *rank)?;
            Some((agent.to_owned(), model.to_owned()))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{import, models::*, store::Store};
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn native_output_is_independent_of_request_duration_and_survives_replay() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(&root.path().join("db")).unwrap();
        let path = root.path().join("rollout-test.jsonl");
        let source = Source {
            id: "s".into(),
            provider: "codex".into(),
            path: path.to_string_lossy().into(),
            ..Default::default()
        };
        let settings = Settings {
            sources: vec![source.clone()],
            ..Default::default()
        };
        store.save_settings(&settings).unwrap();
        let mut file = std::fs::File::create(&path).unwrap();
        let stamp = now() - 10;
        let row = |payload: Value| json!({"type":"event_msg","timestamp":stamp,"payload":payload});
        for v in [
            json!({"type":"session_meta","payload":{"id":"session"}}),
            row(json!({"type":"task_started","turn_id":"t"})),
            json!({"type":"turn_context","payload":{"model":"fixture","turn_id":"t"}}),
            row(
                json!({"type":"item_completed","turn_id":"t","item":{"type":"AgentMessage"},"content_token_count":20,"started_at_ms":1000,"completed_at_ms":1500}),
            ),
            row(
                json!({"type":"item_completed","turn_id":"t","item":{"type":"AgentMessage"},"content_token_count":50,"started_at_ms":1700,"completed_at_ms":1700}),
            ),
            row(
                json!({"type":"token_count","info":{"total_token_usage":{"input_tokens":20,"output_tokens":100},"last_token_usage":{"input_tokens":20,"output_tokens":100}}}),
            ),
        ] {
            writeln!(file, "{v}").unwrap();
        }
        import::scan(&store, &settings, &source).unwrap();
        writeln!(file,"{}",row(json!({"type":"task_complete","turn_id":"t","time_to_first_token_ms":3500,"duration_ms":90000}))).unwrap();
        let before = crate::runtime::revision(&store.db, "usage").unwrap();
        for replay in [false, true] {
            if replay {
                import::rescan(&store, &settings, &source).unwrap();
            } else {
                import::scan(&store, &settings, &source).unwrap();
            }
            assert!(crate::runtime::revision(&store.db, "usage").unwrap() > before);
            let data = report(&store.db).unwrap();
            assert_eq!(data.days.len(), 30);
            assert_eq!(data.rows.len(), 2);
            let group = &data.rows[1];
            assert_eq!(group.agent, "codex");
            assert_eq!(group.speed.as_ref().unwrap().n, 1);
            assert_eq!(group.speed.as_ref().unwrap().mean, 40.);
            assert_eq!(group.ttft.as_ref().unwrap().mean, 3500.);
        }
        // Multiplex readers must rank models on their own SQLite connection.
        let lane = Store::open_lane(&root.path().join("db"), 1024).unwrap();
        let ranked = report(&lane.db).unwrap();
        assert_eq!(ranked.default_models["codex"], "fixture");
        store
            .db
            .execute("UPDATE model_samples SET stamp=?1", [start() - 1])
            .unwrap();
        assert!(
            report(&store.db)
                .unwrap()
                .rows
                .iter()
                .all(|r| r.ttft.is_none() && r.speed.is_none())
        );
    }

    #[test]
    fn copilot_uses_native_inter_token_latency_and_never_request_duration() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(&root.path().join("db")).unwrap();
        let path = root.path().join("events.jsonl");
        let source = Source {
            id: "s".into(),
            provider: "copilot".into(),
            path: path.to_string_lossy().into(),
            ..Default::default()
        };
        let settings = Settings {
            sources: vec![source.clone()],
            ..Default::default()
        };
        store.save_settings(&settings).unwrap();
        let mut file = std::fs::File::create(&path).unwrap();
        for (i, latency) in [Some(20), None, Some(0)].into_iter().enumerate() {
            let v = json!({"type":"session.usage_record","id":format!("call-{i}"),"timestamp":chrono::Utc::now().to_rfc3339(),"data":{"usage":{"inputTokens":1000,"outputTokens":80,"model":"fixture","duration":12000,"timeToFirstTokenMs":500,"interTokenLatencyMs":latency}}});
            writeln!(file, "{v}").unwrap();
        }
        import::scan(&store, &settings, &source).unwrap();
        let dashboard = store
            .dashboard(&Filter::default())
            .unwrap()
            .wire_value()
            .unwrap();
        let row = &dashboard["modelHealth"]["rows"][0];
        assert_eq!(row["throughput"]["n"], 3);
        assert_eq!(row["speed"]["mean"], 50.);
        assert_eq!(row["speed"]["n"], 1);
        assert_eq!(row["ttft"]["n"], 3);
        assert_eq!(row["ttft"]["mean"], 500.);
    }

    #[test]
    fn request_metrics_keep_wait_stream_and_throughput_separate() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let now_ms = (now() - 10) as u64 * 1000;
        let stamp = |offset: u64| {
            chrono::DateTime::from_timestamp_millis((now_ms + offset) as i64)
                .unwrap()
                .to_rfc3339()
        };
        for provider in [
            "opencode",
            "kilo",
            "antigravity",
            "custom",
            "claude",
            "qoder-cn",
            "qoder",
        ] {
            let source = Source {
                provider: provider.into(),
                id: provider.into(),
                ..Default::default()
            };
            let mut state = ParseState::default();
            let mut parse = |v: Value| crate::usage::parse(&source, &mut state, &v);
            let event = match provider {
                "opencode"|"kilo"=>crate::opencode::event(&source,"r","s",&json!({"role":"assistant","created":now_ms,"firstOutput":now_ms+500,"streamed":now_ms+2000,"completed":now_ms+6000,"model":"m","tokens":{"input":5,"output":50,"reasoning":10,"cache":{"read":0,"write":0}}})).unwrap(),
                "qoder"|"qoder-cn"=>{
                    parse(json!({"type":"user","sessionId":"s","uuid":"u","timestamp":stamp(0)}));
                    parse(json!({"type":"assistant","sessionId":"s","parentUuid":"u","uuid":"a","timestamp":stamp(1999),"message":{"model":"m","id":"r"}}));
                    parse(json!({"type":"assistant","sessionId":"s","parentUuid":"a","uuid":"b","timestamp":stamp(2000),"message":{"model":"m","id":"r","usage":{"output_tokens":60}}})).unwrap()
                }
                "claude"=>{
                    parse(json!({"type":"api-request","id":"r","timestamp":stamp(0)}));
                    parse(json!({"type":"assistant","sessionId":"s","requestRef":"r","timestamp":stamp(2000),"message":{"model":"m","id":"m","usage":{"output_tokens":60}}})).unwrap()
                }
                _=>parse(json!({"id":"r","sessionId":"s","timestamp":stamp(2000),"model":"m","tokens":{"output":60},"intervalEvidence":"antigravity-step-v1","requestTiming":{"durationMs":2000,"ttftMs":500,"streamMs":if provider=="custom"{2}else{1500},"requestId":"s:r","evidence":if provider=="custom"{"native-stream-v1"}else{"antigravity-request-v1"}}})).unwrap()
            };
            for _ in 0..2 {
                store.put_event(&event, &[], &Settings::default()).unwrap();
            }
        }
        let report = report(&store.db).unwrap();
        let all = report.rows.iter().find(|r| r.agent.is_empty()).unwrap();
        let speed = all.speed.as_ref().unwrap();
        let wait = all.ttft.as_ref().unwrap();
        let throughput = all.throughput.as_ref().unwrap();
        assert_eq!((speed.n, speed.mean), (3, 40.));
        assert_eq!((wait.n, wait.mean), (4, 500.));
        assert_eq!((throughput.n, throughput.mean), (7, 30.));
    }

    #[test]
    fn opencode_tool_completion_is_not_a_stream_boundary() {
        let source = Source {
            provider: "opencode".into(),
            ..Default::default()
        };
        let data = json!({"role":"assistant","model":"test","created":1700000000000u64,
            "firstOutput":1700000000500u64,"completed":1700000020000u64,"finish":"tool-calls",
            "tokens":{"input":1,"output":2,"reasoning":3,"cache":{"read":0,"write":0}}});
        let t = crate::opencode::event(&source, "r", "s", &data)
            .unwrap()
            .output_timing
            .unwrap();
        assert_eq!(
            (t.ttft_ms, t.stream_ms, t.duration_ms),
            (Some(500), None, 0)
        );
    }

    #[test]
    fn zcode_and_grok_use_per_request_statistics() {
        let mut data: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/native-agents/zcode-usage.json"
        ))
        .unwrap();
        data["started"] = json!(1792297738117u64);
        data["first"] = json!(1792297739589u64);
        let source = Source {
            provider: "zcode".into(),
            ..Default::default()
        };
        let t = crate::zcode::event(&source, &data)
            .unwrap()
            .output_timing
            .unwrap();
        assert_eq!(
            (t.duration_ms, t.ttft_ms, t.stream_ms),
            (1775, Some(1472), Some(303))
        );
        let mut row: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/native-agents/grok-updates.jsonl"
        ))
        .unwrap();
        let source = Source {
            provider: "grok".into(),
            ..Default::default()
        };
        let timing = |v: &Value| {
            crate::native_agents::grok_events(&source, v)
                .remove(0)
                .output_timing
        };
        assert_eq!(timing(&row).unwrap().duration_ms, 1232);
        row["params"]["update"]["usage"]["modelUsage"]["Qwen3.8-27B"]["modelCalls"] = json!(2);
        assert!(timing(&row).is_none());
    }

    #[test]
    fn percentiles_interpolate() {
        let s = stats(vec![50., 10., 10., 30.]).unwrap();
        assert_eq!((s.mean, s.p50, s.p25, s.p75), (25., 20., 10., 35.));
        assert!(stats(vec![]).is_none());
    }
}
