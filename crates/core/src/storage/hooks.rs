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
    copies: Vec<(PathBuf, Vec<u8>, String)>,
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
                    refs.adapted[before..].to_owned(),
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

// A previous installation may have generated the same recovery copy for
// another runtime. Accept only an exact byte match after substituting that
// single executable path, never edits to any other part of the backup.
fn other_runtime(existing: &[u8], expected: &[u8], helper: &Path) -> Result<bool> {
    let text = std::str::from_utf8(existing)?;
    let want = std::str::from_utf8(expected)?;
    let quoted = serde_json::to_string(helper)?;
    let current = &quoted[1..quoted.len() - 1];
    let Some((before, _)) = want.split_once(current) else {
        return Ok(false);
    };
    let Some(rest) = text.strip_prefix(before) else {
        return Ok(false);
    };
    let Some(quote) = before.chars().last() else {
        return Ok(false);
    };
    let terminator = if quote == '"' { r#"\""# } else { "'" };
    let Some((old, _)) = rest.split_once(terminator) else {
        return Ok(false);
    };
    let old_path: PathBuf = serde_json::from_str(&format!("\"{old}\""))?;
    Ok(old_path.is_absolute()
        && old_path.ends_with(Path::new("runtime").join(helper.file_name().context("helper")?))
        && want.replace(current, old) == text)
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
    // An unrelated backup conflict must not block a different helper.
    pub fn prepare(&self, root: &Path, needed: impl Fn(&Path, &str) -> bool) -> Result<()> {
        let mut copies = self
            .copies
            .iter()
            .filter(|(path, _, names)| needed(path, names))
            .peekable();
        ensure!(copies.peek().is_some(), "Missing recovery copy");
        let helper = deploy(root, &crate::credentials::helper()?)?;
        ensure!(
            helper
                == root
                    .join("runtime")
                    .join(helper.file_name().context("helper")?),
            "Unexpected runtime path"
        );
        for (path, bytes, _) in copies {
            let dir = path.parent().context("backup")?;
            if !dir.try_exists()? {
                fs::create_dir(dir)?;
            }
            ensure!(
                fs::symlink_metadata(dir)?.is_dir(),
                "Invalid restore directory"
            );
            let mut path = path.clone();
            if path.try_exists()? {
                ensure!(
                    regular(&path)?.len() < 16 * 1024 * 1024,
                    "Large restore copy"
                );
                let existing = fs::read(&path)?;
                if existing == *bytes {
                    continue;
                }
                ensure!(
                    other_runtime(&existing, bytes, &helper)?,
                    "Modified restore copy"
                );
                let scope = &crate::models::hash(&helper.to_string_lossy())[..16];
                path = dir.join(format!(
                    "{scope}-{}",
                    path.file_name().context("backup")?.to_string_lossy()
                ));
                if path.try_exists()? {
                    ensure!(
                        regular(&path)?.len() == bytes.len() as u64 && fs::read(&path)? == *bytes,
                        "Modified scoped copy"
                    );
                    continue;
                }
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

// Reconcile old clients even when they no longer participate in normal settings sync.
// Only accept a lossless edit: a textual replacement must produce exactly the same
// JSON as adapting recognized hook commands. This also preserves unrelated formatting.
fn rewrite(raw: &str, dir: &Path, shared: &Path) -> Result<Option<String>> {
    let mut parsed: Value = serde_json::from_str(raw)?;
    ensure!(parsed.is_object(), "Invalid configuration");
    let mut changed = String::new();
    adapt(&mut parsed, dir, shared, &mut changed);
    if changed.is_empty() {
        return Ok(None);
    }
    let escape = |p: &Path| -> Result<String> {
        let quoted = serde_json::to_string(p.to_str().context("Invalid path")?)?;
        Ok(quoted[1..quoted.len() - 1].to_owned())
    };
    let mut next = raw.to_owned();
    for name in changed.lines().collect::<BTreeSet<_>>() {
        let path = dir.join(name);
        let marker =
            helper_marker(&path, name, regular(&path)?.len()).context("Unknown executable")?;
        ensure!(owned(&path, name, marker)?, "Unverified helper");
        next = next.replace(&escape(&path)?, &escape(shared)?);
    }
    ensure!(
        serde_json::from_str::<Value>(&next)? == parsed,
        "Ambiguous command"
    );
    Ok(Some(next))
}

pub(super) fn migrate(home: &Path, root: &Path) -> Result<()> {
    let dir = home.join(".aieyes");
    ensure!(fs::symlink_metadata(&dir)?.is_dir(), "Invalid client");
    let _guard = lock(&dir.join("session-hooks.lock"))?;
    ensure!(
        !dir.join("channel-settings.pending").try_exists()?,
        "Pending configuration"
    );
    let shared = root
        .join("runtime")
        .join(format!("aieyes-core{}", std::env::consts::EXE_SUFFIX));
    for name in [
        "settings.json",
        "config.json",
        "hooks.json",
        "hooks/aieyes-desktop-approval.json",
    ] {
        let path = home.join(name);
        if !path.try_exists()? {
            continue;
        }
        ensure!(
            fs::symlink_metadata(path.parent().context("parent")?)?.is_dir(),
            "Invalid directory"
        );
        let meta = regular(&path)?;
        ensure!(
            meta.len() < 8 * 1024 * 1024 && !meta.permissions().readonly(),
            "Invalid settings"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(
                meta.nlink() == 1 && meta.uid() == unsafe { libc::geteuid() },
                "Unknown owner"
            );
        }
        let raw = fs::read_to_string(&path)?;
        let Some(next) = rewrite(&raw, &dir, &shared)? else {
            continue;
        };
        ensure!(
            deploy(root, &crate::credentials::helper()?)? == shared,
            "Unexpected runtime"
        );
        let backup = dir.join(format!(
            "channel-settings-before-{}.json",
            &crate::models::hash(&raw)[..16]
        ));
        if !backup.try_exists()? {
            let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
            tmp.write_all(raw.as_bytes())?;
            tmp.as_file().sync_all()?;
            tmp.persist_noclobber(&backup)?;
        }
        regular(&backup)?;
        ensure!(fs::read_to_string(&backup)? == raw, "Backup conflict");
        references(home, root)?.prepare(root, |path, _| path.file_name() == backup.file_name())?;
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        tmp.write_all(next.as_bytes())?;
        tmp.as_file().set_permissions(meta.permissions())?;
        tmp.as_file().sync_all()?;
        regular(&path)?;
        ensure!(fs::read_to_string(&path)? == raw, "Settings changed");
        tmp.persist(&path)?;
        ensure!(
            fs::read_to_string(&path)? == next,
            "Settings changed after migration"
        );
    }
    Ok(())
}

#[test]
fn migration_preserves_format_and_fails_closed() -> Result<()> {
    let d = tempfile::tempdir()?;
    let dir = d.path().join(".aieyes");
    fs::create_dir(&dir)?;
    let bytes = b"\x7fELF--aieyes-session-hook";
    let name = format!(
        "aieyes-session-hook-0.2.25-123-{}{}",
        bytes.len(),
        std::env::consts::EXE_SUFFIX
    );
    let old = dir.join(name);
    fs::write(&old, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&old, fs::Permissions::from_mode(0o700))?;
    }
    let cmd = format!(
        "{} '--aieyes-session-hook' 'cursor' 'stop'",
        crate::process::quote(&old.to_string_lossy())
    );
    let raw = format!(
        "  {}\n",
        json!({"hooks":[{"command":cmd}],"extra":"untouched"})
    );
    let shared = d.path().join("shared helper");
    let next = rewrite(&raw, &dir, &shared)?.unwrap();
    assert!(next.starts_with("  ") && next.ends_with('\n') && next.contains("untouched"));
    assert!(rewrite(&next, &dir, &shared)?.is_none());
    let ambiguous = json!({"command":cmd,"note":old}).to_string();
    assert!(rewrite(&ambiguous, &dir, &shared).is_err());
    Ok(())
}

#[test]
fn recovery_conflicts_only_allow_alternate_runtime_paths() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let runtime = |s: &str| temp.path().join(s).join("runtime/aieyes-core");
    let encode = |p: &Path| {
        serde_json::to_vec(&json!({"command":format!("'{}' --aieyes-session-hook",p.display())}))
            .unwrap()
    };
    let prod = runtime("prod");
    let dev = encode(&runtime("dev"));
    let expected = encode(&prod);
    assert!(other_runtime(&dev, &expected, &prod)?);
    assert!(!other_runtime(
        &encode(&temp.path().join("unrelated")),
        &expected,
        &prod
    )?);
    assert!(!other_runtime(b"conflict", &expected, &prod)?);
    Ok(())
}
