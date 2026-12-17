use super::*;
use std::io::Write;

// Only discover legacy helpers here. Do not expand the scope of cache maintenance.
pub(super) fn discover(roots: &mut BTreeSet<PathBuf>, home: &Path) {
    for relative in [
        ".claude",
        ".cursor",
        ".codebuddy",
        ".gemini/config",
        ".gemini/antigravity-cli",
        ".kiro",
        ".qoder",
        ".qoder-cn",
        ".zcode/cli",
    ] {
        let mut site = home.to_owned();
        if relative.split('/').all(|part| {
            site.push(part);
            fs::symlink_metadata(&site).is_ok_and(|m| m.is_dir())
        }) && fs::symlink_metadata(site.join(".aieyes")).is_ok_and(|m| m.is_dir())
            && let Ok(path) = dunce::canonicalize(site)
        {
            roots.insert(path);
        }
    }
}

#[derive(Default)]
pub(super) struct References {
    pub active: String,
    pub blocked: String,
    pub adapted: String,
    copies: Vec<(PathBuf, Vec<u8>)>,
}

// Only replace the executable argument of commands emitted by our hook writers.
// Keep the shell quoting, event, provider, arguments and user hooks intact.
fn adapt(value: &mut Value, dir: &Path, shared: &Path, changed: &mut String) {
    match value {
        Value::Array(rows) => {
            for row in rows {
                adapt(row, dir, shared, changed);
            }
        }
        Value::Object(map) => {
            let shell = if map.get("type").and_then(Value::as_str) == Some("process") {
                match map.get("command").and_then(Value::as_str) {
                    Some("/bin/sh") => Some(&["-c"][..]),
                    Some("cmd.exe") => Some(&["/d", "/s", "/c"][..]),
                    _ => None,
                }
            } else {
                None
            };
            for (key, item) in map {
                let item = if key == "command" {
                    item
                } else if key == "args"
                    && let Some(prefix) = shell
                    && let Some(args) = item.as_array_mut()
                    && args.len() == prefix.len() + 1
                    && args.iter().zip(prefix).all(|(a, b)| a.as_str() == Some(*b))
                {
                    &mut args[prefix.len()]
                } else {
                    adapt(item, dir, shared, changed);
                    continue;
                };
                let Some(cmd) = item.as_str() else { continue };
                for quote in ['\'', '"'] {
                    let wrap = |p: &str| {
                        if quote == '\'' {
                            crate::process::quote(p)
                        } else {
                            format!("\"{p}\"")
                        }
                    };
                    let Some(prefix) = dir.to_str() else { continue };
                    let Some(dest) = shared.to_str() else {
                        continue;
                    };
                    if quote == '"' && (!cfg!(windows) || dest.contains(['"', '%', '\n', '\r'])) {
                        continue;
                    }
                    let mut start = wrap(prefix);
                    start.pop();
                    start.push(std::path::MAIN_SEPARATOR);
                    let Some((name, rest)) =
                        cmd.strip_prefix(&start).and_then(|s| s.split_once(quote))
                    else {
                        continue;
                    };
                    let len = name
                        .trim_end_matches(std::env::consts::EXE_SUFFIX)
                        .rsplit('-')
                        .next()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0);
                    let Some(marker) = legacy(name, len) else {
                        continue;
                    };
                    if !rest.starts_with(&format!(" {} ", wrap(marker)))
                        && !rest.starts_with(&format!(" {marker} "))
                    {
                        continue;
                    }
                    changed.push_str(name);
                    changed.push('\n');
                    *item = Value::String(format!("{}{rest}", wrap(dest)));
                    break;
                }
            }
        }
        _ => {}
    }
}

pub(super) fn references(home: &Path, root: &Path) -> Result<References> {
    let dir = home.join(".aieyes");
    ensure!(
        fs::symlink_metadata(&dir)?.is_dir(),
        "Invalid helper directory"
    );
    let shared = root
        .join("runtime")
        .join(format!("aieyes-core{}", std::env::consts::EXE_SUFFIX));
    let mut refs = References::default();
    let read = |p: &Path| -> Result<(String, Value)> {
        ensure!(regular(p)?.len() < 8 * 1024 * 1024, "Large configuration");
        let raw = fs::read_to_string(p)?;
        let parsed: Value = serde_json::from_str(&raw)?;
        ensure!(parsed.is_object(), "Invalid configuration");
        Ok((raw, parsed))
    };
    for name in [
        "settings.json",
        "config.json",
        "hooks.json",
        "hooks/aieyes-desktop-approval.json",
        ".aieyes/channel-settings.pending",
    ] {
        let p = home.join(name);
        match fs::symlink_metadata(&p) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            other => {
                other?;
            }
        }
        refs.active.push_str(&read(&p)?.1.to_string());
    }
    for e in fs::read_dir(&dir)? {
        let e = e?;
        let name = e.file_name();
        if !name
            .to_string_lossy()
            .starts_with("channel-settings-before-")
        {
            continue;
        }
        let (raw, mut parsed) = read(&e.path())?;
        if name.to_string_lossy()
            == format!(
                "channel-settings-before-{}.json",
                &crate::models::hash(&raw)[..16]
            )
        {
            let before = refs.adapted.len();
            adapt(&mut parsed, &dir, &shared, &mut refs.adapted);
            if refs.adapted.len() != before {
                refs.copies.push((
                    dir.join("restore-ready").join(name),
                    serde_json::to_vec_pretty(&parsed)?,
                ));
            }
        }
        refs.blocked.push_str(&parsed.to_string());
    }
    ensure!(
        refs.active.contains("--aieyes-") || refs.blocked.contains("--aieyes-"),
        "Unrecognized site"
    );
    Ok(refs)
}

impl References {
    pub fn protect(&self, name: &str) -> Option<&'static str> {
        if self.active.contains(name) {
            Some("configured")
        } else if self.blocked.contains(name) {
            Some("backup")
        } else {
            None
        }
    }
    pub fn prepare(&self, root: &Path) -> Result<()> {
        if self.copies.is_empty() {
            return Ok(());
        }
        let helper = deploy(root, &crate::credentials::helper()?)?;
        ensure!(
            helper
                == root
                    .join("runtime")
                    .join(helper.file_name().context("helper")?),
            "Unexpected runtime path"
        );
        for (path, bytes) in &self.copies {
            let dir = path.parent().context("backup")?;
            if !dir.try_exists()? {
                fs::create_dir(dir)?;
            }
            ensure!(
                fs::symlink_metadata(dir)?.is_dir(),
                "Invalid restore directory"
            );
            if path.try_exists()? {
                ensure!(
                    regular(path)?.len() == bytes.len() as u64 && fs::read(path)? == *bytes,
                    "Modified restore copy"
                );
                continue;
            }
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            tmp.write_all(bytes)?;
            tmp.as_file().sync_all()?;
            tmp.persist_noclobber(path)?;
        }
        Ok(())
    }
}

#[test]
fn adapts_early_question_and_zcode_shell_commands_only() {
    let dir = Path::new("client").join(".aieyes");
    let quote = |name: &str| {
        crate::process::quote(
            &dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
                .to_string_lossy(),
        )
    };
    let early = format!(
        "{} --aieyes-claude-question 'root' 'id'",
        quote("aieyes-question-0123456789abcdef")
    );
    let zcode = format!(
        "{} '--aieyes-session-hook' 'zcode' 'Stop'",
        quote("aieyes-session-hook-0.2.14-123-456")
    );
    let mut backup = json!([{"command":early},{"type":"process","command":"/bin/sh","args":["-c",zcode]},{"type":"process","command":"other","args":["-c",zcode]}]);
    adapt(
        &mut backup,
        &dir,
        Path::new("shared helper"),
        &mut String::new(),
    );
    assert_eq!(
        backup[0]["command"],
        "'shared helper' --aieyes-claude-question 'root' 'id'"
    );
    assert_eq!(
        backup[1]["args"][1],
        "'shared helper' '--aieyes-session-hook' 'zcode' 'Stop'"
    );
    assert_eq!(backup[2]["args"][1], zcode);
}
