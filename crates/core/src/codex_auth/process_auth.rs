//! Infer authentication without launching a CLI, contacting a provider, or retaining secrets.
use std::{path::Path, time::SystemTime};

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Usage {
    #[default]
    Account,
    IndependentApi,
    UnknownProfile,
    DefaultApi,
}

pub(super) fn uses_default(args: &[String]) -> bool {
    let mut index = 1;
    while let Some(arg) = args.get(index) {
        if arg == "--" {
            break;
        }
        if arg == "--profile" || arg.starts_with("--profile=") || arg.starts_with("-p") {
            return false;
        }
        let raw = if arg == "--config" || arg == "-c" {
            index += 1;
            args.get(index).map(String::as_str)
        } else {
            arg.strip_prefix("--config=").or_else(|| {
                arg.strip_prefix("-c")
                    .filter(|s| !s.is_empty())
                    .map(|s| s.strip_prefix('=').unwrap_or(s))
            })
        };
        if raw
            .and_then(|s| s.split_once('='))
            .is_some_and(|(key, _)| key.trim().trim_matches(['\'', '"']) == "model_provider")
        {
            return false;
        }
        index += 1;
    }
    true
}

pub(super) fn environment<'a>(env: &'a [u8], key: &str) -> Option<&'a str> {
    env.split(|b| *b == 0).find_map(|entry| {
        let (name, value) = std::str::from_utf8(entry).ok()?.split_once('=')?;
        ((name == key || (cfg!(windows) && name.eq_ignore_ascii_case(key)))
            && !value.trim().is_empty())
        .then_some(value)
    })
}

fn merge(base: &mut toml::Value, layer: toml::Value) {
    if let (Some(base), Some(layer)) = (base.as_table_mut(), layer.as_table()) {
        for (key, value) in layer {
            if let Some(old) = base.get_mut(key) {
                merge(old, value.clone());
            } else {
                base.insert(key.clone(), value.clone());
            }
        }
    } else {
        *base = layer;
    }
}

fn read_config(path: &Path, started: Option<SystemTime>) -> Option<Option<toml::Value>> {
    use std::io::Read;
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Some(None),
        Err(_) => return None,
    };
    let metadata = file.metadata().ok()?;
    // Profiles are launch selections; don't infer from a changed profile file.
    // Base settings are also rewritten by Codex itself, so callers may read their
    // current values without treating unrelated edits as an unknown profile.
    if metadata.len() > 1024 * 1024
        || started.is_some_and(|time| {
            metadata
                .modified()
                .ok()
                .is_none_or(|modified| modified > time + std::time::Duration::from_secs(1))
        })
    {
        return None;
    }
    let mut text = String::new();
    file.by_ref()
        .take(1024 * 1024 + 1)
        .read_to_string(&mut text)
        .ok()?;
    if text.len() > 1024 * 1024 {
        return None;
    }
    toml::from_str(&text).ok().map(Some)
}

fn override_value(config: &mut toml::Value, raw: &str) -> Option<()> {
    let (key, value) = raw.split_once('=')?;
    // Parse dotted/quoted TOML keys independently, then replace the exact target.
    let path: toml::Value = toml::from_str(&format!("{} = 0", key.trim())).ok()?;
    let mut keys = Vec::new();
    let mut cursor = &path;
    while let Some(table) = cursor.as_table() {
        if table.len() != 1 {
            return None;
        }
        let (key, value) = table.iter().next()?;
        keys.push(key.clone());
        cursor = value;
    }
    let value = toml::from_str::<toml::Value>(&format!("value = {}", value.trim()))
        .ok()
        .and_then(|mut v| v.as_table_mut()?.remove("value"))
        .unwrap_or_else(|| toml::Value::String(value.trim().into()));
    let (last, parents) = keys.split_last()?;
    let mut cursor = config;
    for key in parents {
        if !cursor.is_table() {
            *cursor = toml::Value::Table(Default::default());
        }
        cursor = cursor
            .as_table_mut()?
            .entry(key.clone())
            .or_insert_with(|| toml::Value::Table(Default::default()));
    }
    if !cursor.is_table() {
        *cursor = toml::Value::Table(Default::default());
    }
    cursor.as_table_mut()?.insert(last.clone(), value);
    Some(())
}

fn classify(config: &toml::Value, env: &[u8]) -> Usage {
    let provider = config
        .get("model_provider")
        .and_then(toml::Value::as_str)
        .unwrap_or("openai");
    // A URL override, an unrelated env key, or provider definitions that aren't
    // selected do not establish independence from the signed-in account.
    if provider == "openai" {
        return Usage::Account;
    }
    let Some(provider) = config
        .get("model_providers")
        .and_then(|v| v.get(provider))
        .and_then(toml::Value::as_table)
    else {
        return Usage::UnknownProfile;
    };
    if provider
        .get("requires_openai_auth")
        .and_then(toml::Value::as_bool)
        == Some(true)
    {
        return Usage::Account;
    }
    if provider
        .get("requires_openai_auth")
        .is_some_and(|v| !v.is_bool())
    {
        return Usage::UnknownProfile;
    }
    let endpoint = provider
        .get("base_url")
        .and_then(toml::Value::as_str)
        .and_then(|s| reqwest::Url::parse(s).ok())
        .is_some_and(|url| matches!(url.scheme(), "http" | "https") && url.host_str().is_some());
    let token = provider
        .get("experimental_bearer_token")
        .and_then(toml::Value::as_str)
        .is_some_and(|v| !v.trim().is_empty());
    let key = provider
        .get("env_key")
        .and_then(toml::Value::as_str)
        .and_then(|key| environment(env, key))
        .is_some();
    let helper = provider
        .get("auth")
        .and_then(|v| v.get("command"))
        .and_then(toml::Value::as_str)
        .is_some_and(|v| Path::new(v).is_absolute());
    if endpoint && (token || key || helper) {
        Usage::IndependentApi
    } else {
        Usage::UnknownProfile
    }
}

fn apply_snapshot(base: &toml::Value, before: &serde_json::Value) -> Option<toml::Value> {
    let before = before.as_object()?;
    let mut next = base.clone();
    let table = next.as_table_mut()?;
    for key in ["model_provider", "model_providers"] {
        match before.get(key) {
            None | Some(serde_json::Value::Null) => {
                table.remove(key);
            }
            Some(value) => {
                table.insert(key.into(), serde_json::from_value(value.clone()).ok()?);
            }
        }
    }
    Some(next)
}

pub(super) fn inspect(args: &[String], env: &[u8], started: Option<SystemTime>) -> Usage {
    #[cfg(unix)]
    let system = std::path::PathBuf::from("/etc/codex/config.toml");
    #[cfg(windows)]
    let system = std::path::PathBuf::from(
        std::env::var_os("ProgramData").unwrap_or_else(|| "C:\\ProgramData".into()),
    )
    .join("OpenAI/Codex/config.toml");
    inspect_with_system(args, env, started, &system)
}

fn inspect_with_system(
    args: &[String],
    env: &[u8],
    started: Option<SystemTime>,
    system: &Path,
) -> Usage {
    let mut profile = None;
    let mut overrides = Vec::new();
    let mut index = 1;
    while let Some(arg) = args.get(index) {
        if arg == "--" {
            break;
        }
        if arg == "--profile" || arg == "-p" {
            index += 1;
            let Some(value) = args.get(index) else {
                return Usage::UnknownProfile;
            };
            profile = Some(value.as_str());
        } else if let Some(value) = arg
            .strip_prefix("--profile=")
            .or_else(|| arg.strip_prefix("-p").filter(|s| !s.is_empty()))
        {
            profile = Some(value.strip_prefix('=').unwrap_or(value));
        } else if arg == "--config" || arg == "-c" {
            index += 1;
            let Some(value) = args.get(index) else {
                return Usage::UnknownProfile;
            };
            overrides.push(value.as_str());
        } else if let Some(value) = arg
            .strip_prefix("--config=")
            .or_else(|| arg.strip_prefix("-c").filter(|s| !s.is_empty()))
        {
            overrides.push(value.strip_prefix('=').unwrap_or(value));
        }
        index += 1;
    }
    let fallback = if profile.is_some() {
        Usage::UnknownProfile
    } else {
        Usage::Account
    };
    let Some(home) = environment(env, "CODEX_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            environment(env, if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .map(|s| Path::new(s).join(".codex"))
        })
    else {
        return fallback;
    };
    if !home.is_absolute() {
        return fallback;
    }
    let mut config = toml::Value::Table(Default::default());
    let mut incomplete_base = false;
    for path in [system.to_path_buf(), home.join("config.toml")] {
        let Some(layer) = read_config(&path, None) else {
            // A stable profile may prove auth even when a base file is unreadable,
            // but only if it explicitly overrides every authentication choice.
            incomplete_base = true;
            config = toml::Value::Table(Default::default());
            continue;
        };
        if let Some(layer) = layer {
            merge(&mut config, layer);
        }
    }
    let mut base_configs = vec![config.clone()];
    let mut history_ambiguous = false;
    if let Some(started) = started {
        let history = home.join(".aieyes/api/default-history.json");
        if history.exists() {
            let candidates = (|| -> Option<Vec<toml::Value>> {
                let bytes = std::fs::read(history).ok()?;
                if bytes.len() > 4 * 1024 * 1024 {
                    return None;
                }
                let entries: Vec<serde_json::Value> = serde_json::from_slice(&bytes).ok()?;
                let started = started
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .ok()?
                    .as_secs_f64();
                let mut candidates = Vec::new();
                let mut matched = false;
                for entry in entries {
                    let entry_start = entry["startedAt"].as_f64()?;
                    if started + 1.0 < entry_start {
                        candidates.push(apply_snapshot(&config, &entry["before"])?);
                        matched = true;
                        break;
                    }
                    let entry_end = entry["completedAt"].as_f64()?;
                    if started <= entry_end + 1.0 {
                        candidates.push(apply_snapshot(&config, &entry["before"])?);
                    }
                }
                if !matched {
                    candidates.push(config.clone());
                }
                Some(candidates)
            })();
            match candidates {
                Some(candidates) => {
                    history_ambiguous = candidates.len() > 1;
                    base_configs = candidates;
                }
                None => {
                    incomplete_base = true;
                    history_ambiguous = true;
                    base_configs = vec![toml::Value::Table(Default::default())];
                }
            }
        }
    }
    let unconfirmed = if history_ambiguous {
        Usage::UnknownProfile
    } else {
        fallback
    };
    let mut alternatives = Vec::new();
    if let Some(profile) = profile {
        if profile.is_empty()
            || !profile
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        {
            return Usage::UnknownProfile;
        }
        let Some(file) = read_config(&home.join(format!("{profile}.config.toml")), started) else {
            return Usage::UnknownProfile;
        };
        for base in &base_configs {
            let legacy = base.get("profiles").and_then(|v| v.get(profile)).cloned();
            if file.is_none() && legacy.is_none() {
                return Usage::UnknownProfile;
            }
            // If both generations of profile format exist, only exclude when both
            // prove independent auth. Don't guess the running CLI's version.
            for layer in [file.as_ref(), legacy.as_ref()].into_iter().flatten() {
                let mut alternative = base.clone();
                merge(&mut alternative, layer.clone());
                alternatives.push(alternative);
            }
        }
    } else {
        alternatives = base_configs;
    }
    let mut answer = None;
    for mut config in alternatives {
        for raw in &overrides {
            if override_value(&mut config, raw).is_none() {
                return unconfirmed;
            }
        }
        let usage = classify(&config, env);
        // App-server hosts can inject credentials at runtime. Without an explicit
        // profile, lack of an independent credential is not a reason to exempt or
        // block a normal app process from the existing close-and-switch flow.
        if usage == Usage::UnknownProfile && profile.is_none() {
            return unconfirmed;
        }
        if incomplete_base {
            let selected = config.get("model_provider").and_then(toml::Value::as_str);
            let explicit_independent = selected
                .and_then(|id| {
                    config
                        .get("model_providers")?
                        .get(id)?
                        .get("requires_openai_auth")
                })
                .and_then(toml::Value::as_bool)
                == Some(false);
            if !(usage == Usage::IndependentApi && explicit_independent
                || selected == Some("openai"))
            {
                return unconfirmed;
            }
        }
        if answer.is_some_and(|old| old != usage) {
            return Usage::UnknownProfile;
        }
        answer = Some(usage);
    }
    answer.unwrap_or(unconfirmed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn default_selection_distinguishes_explicit_provider_and_profile_overrides() {
        for args in [
            vec!["codex"],
            vec!["codex", "--model", "example"],
            vec!["codex", "-c", "model_reasoning_effort='high'"],
        ] {
            assert!(uses_default(
                &args.into_iter().map(str::to_owned).collect::<Vec<_>>()
            ));
        }
        for args in [
            vec!["codex", "--profile", "api"],
            vec!["codex", "--profile=api"],
            vec!["codex", "-c", "model_provider='api'"],
            vec!["codex", "--config=model_provider='api'"],
        ] {
            assert!(!uses_default(
                &args.into_iter().map(str::to_owned).collect::<Vec<_>>()
            ));
        }
    }

    #[test]
    fn shared_profile_and_override_cases() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../scripts/fixtures/codex-process-auth.json"
        ))
        .unwrap();
        for case in cases {
            let dir = tempfile::tempdir().unwrap();
            let home = dir.path().canonicalize().unwrap();
            std::fs::write(home.join("config.toml"), case["config"].as_str().unwrap()).unwrap();
            if case["changedBase"] == true {
                std::fs::File::options()
                    .write(true)
                    .open(home.join("config.toml"))
                    .unwrap()
                    .set_times(
                        std::fs::FileTimes::new()
                            .set_modified(SystemTime::now() + std::time::Duration::from_secs(5)),
                    )
                    .unwrap();
            }
            for (name, text) in case["profiles"].as_object().unwrap() {
                std::fs::write(
                    home.join(format!("{name}.config.toml")),
                    text.as_str().unwrap(),
                )
                .unwrap();
            }
            let mut env = format!("CODEX_HOME={}\0", home.display());
            for (key, value) in case["env"].as_object().unwrap() {
                env.push_str(&format!("{key}={}\0", value.as_str().unwrap()));
            }
            let args: Vec<String> = serde_json::from_value(case["args"].clone()).unwrap();
            let result = inspect_with_system(
                &args,
                env.as_bytes(),
                Some(SystemTime::now()),
                &home.join("system.toml"),
            );
            let actual = match result {
                Usage::Account => "account",
                Usage::IndependentApi => "independentApi",
                Usage::UnknownProfile => "unknownProfile",
                Usage::DefaultApi => "defaultApi",
            };
            assert_eq!(
                actual,
                case["expected"].as_str().unwrap(),
                "case {}",
                case["name"]
            );
        }
    }

    #[test]
    fn changed_profile_cannot_prove_running_authentication() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        std::fs::write(home.join("api.config.toml"), "model_provider='gateway'\n[model_providers.gateway]\nbase_url='https://fixture.invalid/v1'\nexperimental_bearer_token='FIXTURE_SECRET'\nrequires_openai_auth=false").unwrap();
        let args = vec!["codex".into(), "--profile".into(), "api".into()];
        let env = format!("CODEX_HOME={}\0", home.display());
        assert!(
            inspect_with_system(
                &args,
                env.as_bytes(),
                Some(SystemTime::UNIX_EPOCH),
                &home.join("system.toml")
            ) == Usage::UnknownProfile
        );
    }

    #[test]
    fn default_history_overlap_allows_consistent_states_and_cli_overrides() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let api_dir = home.join(".aieyes/api");
        std::fs::create_dir_all(&api_dir).unwrap();
        let history = api_dir.join("default-history.json");
        let system = home.join("system.toml");
        let env = format!("CODEX_HOME={}\0", home.display());
        let launched = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_795_695_274);
        let plain = vec!["codex".into()];
        let forced_openai = vec![
            "codex".into(),
            "app-server".into(),
            "-c".into(),
            "model_provider=\"openai\"".into(),
        ];
        let forced_api = vec![
            "codex".into(),
            "-c".into(),
            "model_provider=\"gateway\"".into(),
            "-c".into(),
            "model_providers.gateway.base_url=\"https://fixture.invalid/v1\"".into(),
            "-c".into(),
            "model_providers.gateway.experimental_bearer_token=\"FIXTURE_SECRET\"".into(),
            "-c".into(),
            "model_providers.gateway.requires_openai_auth=false".into(),
        ];

        // Overlapping account -> account transition agrees on Usage::Account.
        std::fs::write(home.join("config.toml"), "model_provider = \"openai\"\n").unwrap();
        std::fs::write(
            &history,
            r#"[{"startedAt":1795695274.003,"completedAt":1795695274.019,"before":{"model_provider":"openai","model_providers":{}}}]"#,
        )
        .unwrap();
        assert!(
            inspect_with_system(&plain, env.as_bytes(), Some(launched), &system) == Usage::Account
        );
        assert!(
            inspect_with_system(&forced_openai, env.as_bytes(), Some(launched), &system)
                == Usage::Account
        );

        // Overlapping API -> account transition blocks plain launches, but explicit -c overrides still prove auth.
        std::fs::write(
            &history,
            r#"[{"startedAt":1795695274.003,"completedAt":1795695274.019,"before":{"model_provider":"gateway","model_providers":{"gateway":{"base_url":"https://gateway.invalid","experimental_bearer_token":"present","requires_openai_auth":false}}}}]"#,
        )
        .unwrap();
        assert!(
            inspect_with_system(&plain, env.as_bytes(), Some(launched), &system)
                == Usage::UnknownProfile
        );
        assert!(
            inspect_with_system(&forced_openai, env.as_bytes(), Some(launched), &system)
                == Usage::Account
        );

        // Incomplete history (missing completedAt) blocks plain launches, while complete -c overrides succeed.
        std::fs::write(
            &history,
            r#"[{"startedAt":1795695274.003,"before":{"model_provider":"openai","model_providers":{}}}]"#,
        )
        .unwrap();
        assert!(
            inspect_with_system(&plain, env.as_bytes(), Some(launched), &system)
                == Usage::UnknownProfile
        );
        assert!(
            inspect_with_system(&forced_openai, env.as_bytes(), Some(launched), &system)
                == Usage::Account
        );
        assert!(
            inspect_with_system(&forced_api, env.as_bytes(), Some(launched), &system)
                == Usage::IndependentApi
        );
    }
}
