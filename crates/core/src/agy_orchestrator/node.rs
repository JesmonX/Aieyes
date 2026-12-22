//! Version-aware Node.js 22+ discovery for AGY Orchestrator helpers and bridge.
//! GUI launches on macOS/Linux/Windows often omit shell-managed PATH entries
//! (nvm, fnm, volta, mise, asdf, nodenv, Homebrew kegs), so we probe `PATH`
//! first and then fall back to common installation locations.
use anyhow::{Result, bail};
use std::{
    collections::HashSet,
    ffi::{OsStr, OsString},
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

const MIN_NODE_MAJOR: u32 = 22;

#[cfg(windows)]
const NODE_BIN: &str = "node.exe";
#[cfg(not(windows))]
const NODE_BIN: &str = "node";

pub(super) fn resolve() -> Result<PathBuf> {
    let path_env = std::env::var_os("PATH");
    let home = crate::store::home();
    resolve_with(
        path_env.as_deref(),
        &home,
        |key| std::env::var_os(key),
        true,
    )
}

fn resolve_with<F>(
    path_env: Option<&OsStr>,
    home: &Path,
    env_get: F,
    include_system: bool,
) -> Result<PathBuf>
where
    F: Fn(&str) -> Option<OsString>,
{
    let mut seen = HashSet::new();
    let mut best_older: Option<((u32, u32, u32), String)> = None;

    // Stage 1: honor PATH first so explicit terminal / user-configured runtimes win.
    if let Some(paths) = path_env {
        for dir in std::env::split_paths(paths) {
            if dir.as_os_str().is_empty() {
                continue;
            }
            if let Some(found) = try_candidate(&dir.join(NODE_BIN), &mut seen, &mut best_older) {
                return Ok(found);
            }
        }
    }

    // Stage 2: search common version managers and system install directories.
    for group in fallback_candidate_groups(home, &env_get, include_system) {
        let mut saw_older_from_versioned_dir = false;
        for (candidate, dir_major) in group {
            if saw_older_from_versioned_dir && dir_major.is_some_and(|m| m < MIN_NODE_MAJOR) {
                continue;
            }
            if let Some(found) = try_candidate(&candidate, &mut seen, &mut best_older) {
                return Ok(found);
            }
            if dir_major.is_some_and(|m| m < MIN_NODE_MAJOR) && best_older.is_some() {
                saw_older_from_versioned_dir = true;
            }
        }
    }

    if let Some((_, raw)) = best_older {
        bail!("Node.js 22+ required (found {raw})");
    }
    bail!("Node.js 22+ required (node not found)");
}

fn try_candidate(
    candidate: &Path,
    seen: &mut HashSet<PathBuf>,
    best_older: &mut Option<((u32, u32, u32), String)>,
) -> Option<PathBuf> {
    if !is_executable_file(candidate) {
        return None;
    }
    let key = fs::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf());
    if !seen.insert(key) {
        return None;
    }
    let (ver, raw) = probe_version(candidate)?;
    if ver.0 >= MIN_NODE_MAJOR {
        return Some(candidate.to_path_buf());
    }
    if best_older.as_ref().is_none_or(|(prev, _)| ver > *prev) {
        *best_older = Some((ver, raw));
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn probe_version(binary: &Path) -> Option<((u32, u32, u32), String)> {
    let mut cmd = Command::new(binary);
    cmd.arg("-v")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("NODE_DEBUG")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_USE_ENV_PROXY");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let parsed = parse_semver(&raw)?;
    Some((parsed, raw))
}

fn parse_semver(raw: &str) -> Option<(u32, u32, u32)> {
    let trimmed = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let mut parts = trimmed.split('.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = parts
        .next()
        .and_then(|s| s.split(['-', '+']).next())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let patch: u32 = parts
        .next()
        .and_then(|s| s.split(['-', '+']).next())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    Some((major, minor, patch))
}

/// Collect versioned subdirectories under `root`, sorted by descending semver,
/// and map each entry to its node binary path via `suffix`.
fn versioned_binaries(root: &Path, suffix: &[&str]) -> Vec<(PathBuf, Option<u32>)> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut items: Vec<((u32, u32, u32), PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        let Some(ver) = parse_semver(name_str) else {
            continue;
        };
        let mut path = entry.path();
        for segment in suffix {
            path.push(segment);
        }
        items.push((ver, path));
    }
    items.sort_by_key(|a| std::cmp::Reverse(a.0));
    items
        .into_iter()
        .map(|(ver, path)| (path, Some(ver.0)))
        .collect()
}

fn env_path<F>(env_get: &F, key: &str) -> Option<PathBuf>
where
    F: Fn(&str) -> Option<OsString>,
{
    env_get(key).filter(|v| !v.is_empty()).map(PathBuf::from)
}

#[cfg(not(windows))]
fn fallback_candidate_groups<F>(
    home: &Path,
    env_get: &F,
    include_system: bool,
) -> Vec<Vec<(PathBuf, Option<u32>)>>
where
    F: Fn(&str) -> Option<OsString>,
{
    let mut groups: Vec<Vec<(PathBuf, Option<u32>)>> = Vec::new();

    // Active NVM bin if set.
    if let Some(nvm_bin) = env_path(env_get, "NVM_BIN") {
        groups.push(vec![(nvm_bin.join(NODE_BIN), None)]);
    }

    // NVM versions (~/.nvm/versions/node/v*/bin/node or $NVM_DIR).
    let nvm_dir = env_path(env_get, "NVM_DIR").unwrap_or_else(|| home.join(".nvm"));
    groups.push(versioned_binaries(
        &nvm_dir.join("versions/node"),
        &["bin", NODE_BIN],
    ));

    // fnm (multishell, custom FNM_DIR, XDG, macOS Application Support, ~/.fnm).
    if let Some(fnm_ms) = env_path(env_get, "FNM_MULTISHELL_PATH") {
        groups.push(vec![(fnm_ms.join("bin").join(NODE_BIN), None)]);
    }
    let mut fnm_roots = Vec::new();
    if let Some(dir) = env_path(env_get, "FNM_DIR") {
        fnm_roots.push(dir);
    }
    if let Some(xdg) = env_path(env_get, "XDG_DATA_HOME") {
        fnm_roots.push(xdg.join("fnm"));
    }
    fnm_roots.push(home.join(".local/share/fnm"));
    fnm_roots.push(home.join("Library/Application Support/fnm"));
    fnm_roots.push(home.join(".fnm"));
    for root in fnm_roots {
        groups.push(versioned_binaries(
            &root.join("node-versions"),
            &["installation", "bin", NODE_BIN],
        ));
        groups.push(vec![(
            root.join("aliases/default/bin").join(NODE_BIN),
            None,
        )]);
    }

    // Volta (direct tool images first, then shim).
    let volta_home = env_path(env_get, "VOLTA_HOME").unwrap_or_else(|| home.join(".volta"));
    groups.push(versioned_binaries(
        &volta_home.join("tools/image/node"),
        &["bin", NODE_BIN],
    ));
    groups.push(vec![(volta_home.join("bin").join(NODE_BIN), None)]);

    // mise / rtx.
    let mut mise_roots = Vec::new();
    if let Some(dir) = env_path(env_get, "MISE_DATA_DIR") {
        mise_roots.push(dir);
    }
    if let Some(xdg) = env_path(env_get, "XDG_DATA_HOME") {
        mise_roots.push(xdg.join("mise"));
    }
    mise_roots.push(home.join(".local/share/mise"));
    for root in mise_roots {
        groups.push(versioned_binaries(
            &root.join("installs/node"),
            &["bin", NODE_BIN],
        ));
        groups.push(vec![(root.join("shims").join(NODE_BIN), None)]);
    }

    // asdf.
    let asdf_dir = env_path(env_get, "ASDF_DATA_DIR").unwrap_or_else(|| home.join(".asdf"));
    groups.push(versioned_binaries(
        &asdf_dir.join("installs/nodejs"),
        &["bin", NODE_BIN],
    ));
    groups.push(vec![(asdf_dir.join("shims").join(NODE_BIN), None)]);

    // nodenv.
    let nodenv_root = env_path(env_get, "NODENV_ROOT").unwrap_or_else(|| home.join(".nodenv"));
    groups.push(versioned_binaries(
        &nodenv_root.join("versions"),
        &["bin", NODE_BIN],
    ));
    groups.push(vec![(nodenv_root.join("shims").join(NODE_BIN), None)]);

    // `n` version manager.
    if let Some(n_prefix) = env_path(env_get, "N_PREFIX") {
        groups.push(versioned_binaries(
            &n_prefix.join("n/versions/node"),
            &["bin", NODE_BIN],
        ));
        groups.push(vec![(n_prefix.join("bin").join(NODE_BIN), None)]);
    } else if include_system {
        groups.push(versioned_binaries(
            Path::new("/usr/local/n/versions/node"),
            &["bin", NODE_BIN],
        ));
    }

    // Homebrew (including keg-only node@24, node@22, ...), MacPorts, and standard system dirs.
    let mut standard = vec![(home.join(".local/bin").join(NODE_BIN), None)];
    if include_system {
        standard.push((PathBuf::from("/opt/homebrew/bin").join(NODE_BIN), None));
        standard.push((PathBuf::from("/usr/local/bin").join(NODE_BIN), None));
        standard.push((PathBuf::from("/opt/local/bin").join(NODE_BIN), None));
        for opt_root in [Path::new("/opt/homebrew/opt"), Path::new("/usr/local/opt")] {
            let mut kegs: Vec<(u32, PathBuf)> = Vec::new();
            if let Ok(entries) = fs::read_dir(opt_root) {
                for entry in entries.flatten() {
                    let name = entry.file_name();
                    let Some(s) = name.to_str() else { continue };
                    if let Some(rest) = s.strip_prefix("node@")
                        && let Ok(major) = rest.parse::<u32>()
                    {
                        kegs.push((major, entry.path().join("bin").join(NODE_BIN)));
                    }
                }
            }
            kegs.sort_by_key(|a| std::cmp::Reverse(a.0));
            for (major, bin) in kegs {
                standard.push((bin, Some(major)));
            }
        }
        standard.push((PathBuf::from("/usr/bin").join(NODE_BIN), None));
        standard.push((PathBuf::from("/snap/bin").join(NODE_BIN), None));
    }
    groups.push(standard);

    groups
}

#[cfg(windows)]
fn fallback_candidate_groups<F>(
    home: &Path,
    env_get: &F,
    include_system: bool,
) -> Vec<Vec<(PathBuf, Option<u32>)>>
where
    F: Fn(&str) -> Option<OsString>,
{
    let mut groups: Vec<Vec<(PathBuf, Option<u32>)>> = Vec::new();

    if let Some(symlink) = env_path(env_get, "NVM_SYMLINK") {
        groups.push(vec![(symlink.join(NODE_BIN), None)]);
    }
    if let Some(nvm_home) = env_path(env_get, "NVM_HOME") {
        groups.push(versioned_binaries(&nvm_home, &[NODE_BIN]));
    }
    if let Some(appdata) = env_path(env_get, "APPDATA") {
        groups.push(versioned_binaries(&appdata.join("nvm"), &[NODE_BIN]));
    }

    if let Some(fnm_ms) = env_path(env_get, "FNM_MULTISHELL_PATH") {
        groups.push(vec![(fnm_ms.join(NODE_BIN), None)]);
    }
    let mut fnm_roots = Vec::new();
    if let Some(dir) = env_path(env_get, "FNM_DIR") {
        fnm_roots.push(dir);
    }
    if let Some(appdata) = env_path(env_get, "APPDATA") {
        fnm_roots.push(appdata.join("fnm"));
    }
    if let Some(local) = env_path(env_get, "LOCALAPPDATA") {
        fnm_roots.push(local.join("fnm"));
    }
    for root in fnm_roots {
        groups.push(versioned_binaries(
            &root.join("node-versions"),
            &["installation", NODE_BIN],
        ));
        groups.push(vec![(root.join("aliases/default").join(NODE_BIN), None)]);
    }

    let mut volta_roots = Vec::new();
    if let Some(dir) = env_path(env_get, "VOLTA_HOME") {
        volta_roots.push(dir);
    }
    if let Some(local) = env_path(env_get, "LOCALAPPDATA") {
        volta_roots.push(local.join("Volta"));
    }
    for root in volta_roots {
        groups.push(versioned_binaries(
            &root.join("tools/image/node"),
            &[NODE_BIN],
        ));
        groups.push(vec![(root.join("bin").join(NODE_BIN), None)]);
    }

    let mut mise_roots = Vec::new();
    if let Some(dir) = env_path(env_get, "MISE_DATA_DIR") {
        mise_roots.push(dir);
    }
    if let Some(local) = env_path(env_get, "LOCALAPPDATA") {
        mise_roots.push(local.join("mise"));
    }
    for root in mise_roots {
        groups.push(versioned_binaries(&root.join("installs/node"), &[NODE_BIN]));
        groups.push(vec![(root.join("shims").join(NODE_BIN), None)]);
    }

    let mut standard = vec![
        (home.join("scoop/apps/nodejs/current").join(NODE_BIN), None),
        (
            home.join("scoop/apps/nodejs-lts/current").join(NODE_BIN),
            None,
        ),
        (home.join("scoop/shims").join(NODE_BIN), None),
    ];
    if include_system {
        if let Some(pf) = env_path(env_get, "ProgramFiles") {
            standard.push((pf.join("nodejs").join(NODE_BIN), None));
        }
        if let Some(pf86) = env_path(env_get, "ProgramFiles(x86)") {
            standard.push((pf86.join("nodejs").join(NODE_BIN), None));
        }
        if let Some(local) = env_path(env_get, "LOCALAPPDATA") {
            standard.push((local.join("Programs/nodejs").join(NODE_BIN), None));
        }
    }
    groups.push(standard);

    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_semver_handles_standard_and_prerelease_versions() {
        assert_eq!(parse_semver("v24.21.0\n"), Some((24, 21, 0)));
        assert_eq!(parse_semver("22.14.1-rc.1"), Some((22, 14, 1)));
        assert_eq!(parse_semver("v20.11.0"), Some((20, 11, 0)));
        assert_eq!(parse_semver(".DS_Store"), None);
        assert_eq!(parse_semver(""), None);
    }

    #[cfg(unix)]
    fn write_fake_node(path: &Path, version: &str) {
        use std::os::unix::fs::PermissionsExt;
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, format!("#!/bin/sh\necho '{version}'\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn resolves_nvm_node_when_gui_path_omits_it() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let empty_path = home.join("empty-bin");
        fs::create_dir_all(&empty_path).unwrap();
        // Also place a stray .DS_Store inside nvm versions directory to ensure it is ignored.
        let nvm_versions = home.join(".nvm/versions/node");
        fs::create_dir_all(&nvm_versions).unwrap();
        fs::write(nvm_versions.join(".DS_Store"), b"junk").unwrap();
        write_fake_node(&nvm_versions.join("v20.18.0/bin/node"), "v20.18.0");
        let v24 = nvm_versions.join("v24.21.0/bin/node");
        write_fake_node(&v24, "v24.21.0");

        let resolved = resolve_with(Some(empty_path.as_os_str()), home, |_| None, false).unwrap();
        assert_eq!(resolved, v24);
    }

    #[cfg(unix)]
    #[test]
    fn skips_older_node_in_path_and_picks_version_manager_node_22_plus() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let path_bin = tmp.path().join("sysbin");
        write_fake_node(&path_bin.join("node"), "v18.20.4");

        let fnm_v22 = home.join(".local/share/fnm/node-versions/v22.14.0/installation/bin/node");
        write_fake_node(&fnm_v22, "v22.14.0");

        let resolved = resolve_with(Some(path_bin.as_os_str()), home, |_| None, false).unwrap();
        assert_eq!(resolved, fnm_v22);
    }

    #[cfg(unix)]
    #[test]
    fn prefers_valid_node_in_path_over_fallback() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let path_bin = tmp.path().join("custom-bin");
        let path_node = path_bin.join("node");
        write_fake_node(&path_node, "v22.5.0");

        let nvm_v24 = home.join(".nvm/versions/node/v24.21.0/bin/node");
        write_fake_node(&nvm_v24, "v24.21.0");

        let resolved = resolve_with(Some(path_bin.as_os_str()), home, |_| None, false).unwrap();
        assert_eq!(resolved, path_node);
    }

    #[cfg(unix)]
    #[test]
    fn reports_clear_error_for_older_node_or_missing_node() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let empty_path = home.join("empty-bin");
        fs::create_dir_all(&empty_path).unwrap();

        let missing = resolve_with(Some(empty_path.as_os_str()), home, |_| None, false)
            .unwrap_err()
            .to_string();
        assert_eq!(missing, "Node.js 22+ required (node not found)");

        let old_bin = home.join("old-bin");
        write_fake_node(&old_bin.join("node"), "v20.11.1");
        let older = resolve_with(Some(old_bin.as_os_str()), home, |_| None, false)
            .unwrap_err()
            .to_string();
        assert_eq!(older, "Node.js 22+ required (found v20.11.1)");
    }
}
