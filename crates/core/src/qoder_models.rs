//! Resolve rolling Qoder model keys from that session's native startup metadata.
//! A current client catalogue cannot identify the model used by an older request.
use crate::{jsonl, models::*, store::expand};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::BufReader,
    path::Path,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Context {
    pub files: BTreeMap<String, Segment>,
    /// Only IDs actually present in the configured model/price catalogue.
    pub catalog: BTreeSet<String>,
    /// Explicit user mappings take precedence over automatic identification.
    pub overrides: BTreeSet<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Segment {
    pub signature: String,
    pub observations: Vec<Observation>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Observation {
    pub timestamp: u64,
    pub session_id: String,
    pub model: String,
}

impl Context {
    fn bound(&mut self) {
        while self.files.len() > 128
            || self
                .files
                .values()
                .map(|s| s.observations.len())
                .sum::<usize>()
                > 512
        {
            self.files.pop_first();
        }
    }

    pub fn fingerprint(&self) -> String {
        let observations: BTreeSet<_> = self.files.values().flat_map(|s| &s.observations).collect();
        hash(&serde_json::to_string(&(observations, &self.overrides, &self.catalog)).unwrap())
    }

    pub fn set_catalog(&mut self, prices: &[ModelPrice]) {
        self.catalog = self
            .files
            .values()
            .flat_map(|s| &s.observations)
            .filter_map(|o| official_id(&o.model))
            .filter(|id| prices.iter().any(|p| p.id == *id))
            .collect();
    }

    pub fn set_overrides(&mut self, settings: &Settings) {
        self.overrides = settings
            .model_mappings
            .keys()
            .filter(|m| alias_owner(m).is_some())
            .cloned()
            .collect();
    }

    pub fn resolve(&self, session: &str, alias: &str, timestamp: u64) -> Option<String> {
        let owner = alias_owner(alias)?;
        if self.overrides.contains(alias) {
            return None;
        }
        // Pair a runtime-config with its SessionStart, not arbitrary later
        // requests. Conflicting labels within this window are left unresolved.
        let labels: BTreeSet<_> = self
            .files
            .values()
            .flat_map(|s| &s.observations)
            .filter(|o| o.session_id == session && o.timestamp.abs_diff(timestamp) <= 10_000)
            .map(|o| o.model.as_str())
            .collect();
        if labels.len() != 1 {
            return None;
        }
        let id = official_id(labels.first()?)?;
        (id.starts_with(&format!("{owner}/")) && self.catalog.contains(&id)).then_some(id)
    }
}

/// Only fully versioned native labels; never infer a version from an internal
/// key (gm51model, for example, has actually been used for GLM-5.2).
pub(crate) fn official_id(label: &str) -> Option<String> {
    let name = label.to_ascii_lowercase();
    if !name
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.'))
    {
        return None;
    }
    for (prefix, owner) in [
        ("minimax-m", "minimax"),
        ("qwen", "qwen"),
        ("glm-", "z-ai"),
        ("kimi-k", "moonshotai"),
        ("deepseek-v", "deepseek"),
    ] {
        if name
            .strip_prefix(prefix)
            .is_some_and(|tail| tail.as_bytes().first().is_some_and(u8::is_ascii_digit))
        {
            return Some(format!("{owner}/{name}"));
        }
    }
    None
}

fn alias_owner(alias: &str) -> Option<&'static str> {
    match alias {
        "mmodel" | "mmodel_latest" => Some("minimax"),
        "qmodel"
        | "qmodel_latest"
        | "qmodel_latest_preview"
        | "qmodel_preview"
        | "qmodel_38max"
        | "qfmodel"
        | "q37fmodel" => Some("qwen"),
        "gmodel" | "gmodel_latest" | "gm51model" | "gfmodel" => Some("z-ai"),
        "kmodel" | "kmodel_latest" => Some("moonshotai"),
        "dmodel" | "dfmodel" => Some("deepseek"),
        _ => None,
    }
}

pub(crate) fn same_alias_family(alias: &str, id: &str) -> bool {
    alias_owner(alias)
        .is_some_and(|owner| id.strip_prefix(owner).is_some_and(|s| s.starts_with('/')))
}

fn observation(v: &serde_json::Value, session: &str) -> Option<Observation> {
    let data = &v["data"];
    let input = &data["hook_input"];
    if v["type"] != "hook.started"
        || data["hook_event_name"] != "SessionStart"
        || input["hook_event_name"] != "SessionStart"
        || input["session_id"] != session
    {
        return None;
    }
    let model = input["model"].as_str()?;
    if model.is_empty() || model.len() > 128 {
        return None;
    }
    Some(Observation {
        timestamp: crate::usage::millis(&v["ts"])?,
        session_id: session.into(),
        model: model.into(),
    })
}

/// Read only the matching transcript's session segments. Cache their metadata
/// independently, so a late SessionStart can repair an unchanged transcript.
pub(crate) fn load(
    source: &Source,
    path: &Path,
    saved: &Context,
    settings: &Settings,
    prices: &[ModelPrice],
) -> Context {
    let mut context = load_segments(source, path, saved, settings);
    context.set_catalog(prices);
    context
}

fn load_segments(source: &Source, path: &Path, saved: &Context, settings: &Settings) -> Context {
    let mut context = saved.clone();
    context.set_overrides(settings);
    if !crate::qoder_family::is_qoder(&source.provider) {
        return Context::default();
    }
    let Some(project) = path.parent() else {
        return context;
    };
    let Some(projects) = project
        .parent()
        .filter(|p| p.file_name().is_some_and(|n| n == "projects"))
    else {
        return context;
    };
    let Some(root) = projects.parent() else {
        return context;
    };
    let configured = expand(&source.path);
    if !path.starts_with(&configured) && path != configured {
        return context;
    }
    let Some(session) = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
    else {
        return context;
    };
    let logs = root
        .join("logs/sessions")
        .join(project.file_name().unwrap())
        .join(session)
        .join("segments");
    let Ok(entries) = std::fs::read_dir(logs) else {
        return context;
    };
    let mut entries: Vec<_> = entries
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().is_some_and(|e| e == "jsonl"))
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries.into_iter().rev().take(128) {
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(file) = File::open(entry.path()) else {
            continue;
        };
        let Ok(meta) = file.metadata() else {
            continue;
        };
        let signature = format!(
            "{}:{:?}:{}",
            meta.len(),
            meta.modified().ok(),
            crate::native_agents::file_identity(&file).unwrap_or_default()
        );
        if context
            .files
            .get(&name)
            .is_some_and(|s| s.signature == signature)
        {
            continue;
        }
        let mut reader = BufReader::new(file);
        let mut remaining = meta.len().min(16 * 1024 * 1024);
        let mut observations = Vec::new();
        while remaining > 0 && observations.len() < 128 {
            match jsonl::read_line(
                &mut reader,
                jsonl::Mode::History,
                "qoder-model",
                Some(remaining),
                None,
            ) {
                Ok(jsonl::LineRecord::Complete { bytes, parsed }) => {
                    remaining -= bytes;
                    if let Ok(v) = parsed
                        && let Some(o) = observation(&v, session)
                    {
                        observations.push(o);
                    }
                }
                _ => break,
            }
        }
        observations.sort();
        observations.dedup();
        context.files.insert(
            name,
            Segment {
                signature,
                observations,
            },
        );
    }
    // Retain already observed evidence when native logs rotate away.
    context.bound();
    context
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rolling_keys_require_matching_session_start_and_unambiguous_version() {
        let mut c = Context::default();
        c.files.insert(
            "run".into(),
            Segment {
                observations: vec![Observation {
                    timestamp: 100_000,
                    session_id: "one".into(),
                    model: "MiniMax-M4".into(),
                }],
                ..Default::default()
            },
        );
        assert!(c.resolve("one", "mmodel_latest", 99_997).is_none());
        c.set_catalog(&[ModelPrice {
            id: "minimax/minimax-m4".into(),
            ..Default::default()
        }]);
        assert_eq!(
            c.resolve("one", "mmodel_latest", 99_997).as_deref(),
            Some("minimax/minimax-m4")
        );
        assert!(c.resolve("other", "mmodel_latest", 100_000).is_none());
        assert!(c.resolve("one", "mmodel_latest", 111_000).is_none());
        assert!(c.resolve("one", "qmodel_latest", 100_000).is_none());
        assert!(c.resolve("one", "auto", 100_000).is_none());
        c.overrides.insert("mmodel_latest".into());
        assert!(c.resolve("one", "mmodel_latest", 100_000).is_none());
        c.overrides.clear();
        c.files
            .get_mut("run")
            .unwrap()
            .observations
            .push(Observation {
                timestamp: 100_001,
                session_id: "one".into(),
                model: "MiniMax-M3".into(),
            });
        assert!(c.resolve("one", "mmodel_latest", 100_000).is_none());
        assert!(official_id("DeepSeek-Flash").is_none());
        assert!(official_id("HungerG").is_none());
        assert_eq!(official_id("GLM-5.2").as_deref(), Some("z-ai/glm-5.2"));
    }
}
