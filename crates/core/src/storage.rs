//! Per-user hook runtime. Never overwrite a running executable in place.
use crate::file_lock::FileLock;
use anyhow::{Context, Result, ensure};
use rusqlite::OptionalExtension;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::SystemTime,
};

fn hash_file(p: &Path) -> Result<[u8; 32]> {
    let mut hash = Sha256::new();
    std::io::copy(&mut fs::File::open(p)?, &mut hash)?;
    Ok(hash.finalize().into())
}
fn lock(path: &Path) -> Result<FileLock> {
    Ok(FileLock::try_exclusive(
        fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)?,
    )?)
}
fn regular(p: &Path) -> Result<fs::Metadata> {
    let m = fs::symlink_metadata(p)?;
    ensure!(m.is_file(), "Expected regular file");
    Ok(m)
}
fn stamp(p: &Path) -> Result<(PathBuf, SystemTime, u64)> {
    let m = regular(p)?;
    Ok((p.into(), m.modified()?, m.len()))
}
pub(crate) fn deploy(root: &Path, src: &Path) -> Result<PathBuf> {
    let dir = root.join("runtime");
    fs::create_dir_all(&dir)?;
    ensure!(
        fs::symlink_metadata(&dir)?.is_dir(),
        "Invalid runtime directory"
    );
    let dir = dunce::canonicalize(dir)?;
    let file = |name: &str| dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    let current = file("aieyes-core");
    let previous = file("previous");
    type Stamp = (PathBuf, SystemTime, u64);
    static VERIFIED: OnceLock<Mutex<Option<(Stamp, Stamp)>>> = OnceLock::new();
    let mut verified = VERIFIED
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let source = stamp(src)?;
    if source
        .1
        .elapsed()
        .is_ok_and(|age| age > std::time::Duration::from_secs(2))
        && let Ok(dest) = stamp(&current)
        && verified.as_ref() == Some(&(source.clone(), dest))
    {
        return Ok(current);
    }
    let _guard = lock(&dir.join("deployment.lock"))?;
    let hash = hash_file(src)?;
    let exists = current.try_exists()?;
    if exists {
        regular(&current)?;
    }
    if !exists || hash_file(&current)? != hash {
        let tmp = tempfile::NamedTempFile::new_in(&dir)?;
        fs::copy(src, tmp.path())?;
        ensure!(
            hash_file(tmp.path())? == hash,
            "Helper changed during deployment"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o700))?;
        }
        tmp.as_file().sync_all()?;
        if exists {
            let old = tempfile::NamedTempFile::new_in(&dir)?;
            fs::copy(&current, old.path())?;
            old.as_file().sync_all()?;
            old.persist(previous)?;
        }
        tmp.persist(&current)?;
    }
    *verified = Some((source, stamp(&current)?));
    Ok(current)
}

use crate::{models::MachineBinding, store::Store};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

fn roots(store: &Store) -> Result<BTreeSet<PathBuf>> {
    let mut roots = BTreeSet::new();
    for s in store.settings()?.sources.iter().filter(|s| {
        s.host_id.is_none()
            && s.machine_binding != MachineBinding::Unbound
            && s.subscription.is_none()
    }) {
        if crate::session_hooks::supported(&s.provider) {
            roots.insert(crate::session_hooks::target(s).home);
        }
        if let Some(p) = crate::channels::claude::storage_home(s) {
            roots.insert(p);
        }
        if s.provider == "codex" {
            roots.insert(crate::store::expand(&s.path));
        }
    }
    Ok(roots
        .into_iter()
        .filter(|p| p.is_absolute() && fs::symlink_metadata(p).is_ok_and(|m| m.is_dir()))
        .filter_map(|p| dunce::canonicalize(p).ok())
        .collect())
}
fn legacy(name: &str, len: u64) -> Option<&'static str> {
    let name = name.strip_suffix(std::env::consts::EXE_SUFFIX)?;
    if let Some(d) = name.strip_prefix("aieyes-question-")
        && d.len() == 16
        && d.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Some("--aieyes-claude-question");
    }
    let mut parts = name.strip_prefix("aieyes-session-hook-")?.split('-');
    let v = parts.next()?.split('.').collect::<Vec<_>>();
    if v.len() == 3
        && v.iter().all(|n| n.parse::<u32>().is_ok())
        && parts.next()?.parse::<u64>().is_ok()
        && parts.next()?.parse::<u64>().ok() == Some(len)
        && parts.next().is_none()
    {
        Some("--aieyes-session-hook")
    } else {
        None
    }
}
fn helper_marker(_path: &Path, name: &str, len: u64) -> Option<&'static str> {
    if let Some(marker) = legacy(name, len) {
        return Some(marker);
    }
    #[cfg(target_os = "macos")]
    if name.starts_with("aieyes-session-hook-") {
        // macOS signing appends the signature after the build size in the name.
        let unsigned = name.rsplit('-').next()?.parse::<u64>().ok()?;
        let marker = legacy(name, unsigned)?;
        if unsigned >= len || len > u32::MAX as u64 {
            return None;
        }
        let mut bytes = [0u8; 16384];
        let n = fs::File::open(_path).ok()?.read(&mut bytes).ok()?;
        let word = |i: usize| Some(u32::from_le_bytes(bytes.get(i..i + 4)?.try_into().ok()?));
        if word(0)? != 0xfeedfacf {
            return None;
        }
        let mut i = 32;
        for _ in 0..word(16)? {
            if i + 16 > n {
                return None;
            }
            let size = word(i + 4)? as usize;
            if size < 8 {
                return None;
            }
            if word(i)? == 0x1d
                && size == 16
                && word(i + 8)? as u64 == unsigned
                && word(i + 12)? as u64 == len - unsigned
            {
                let details = std::process::Command::new("/usr/bin/codesign")
                    .arg("-d")
                    .arg("--verbose")
                    .arg(_path)
                    .output()
                    .ok()?;
                if !details.status.success()
                    || !String::from_utf8_lossy(&details.stderr)
                        .lines()
                        .any(|l| l.starts_with("Identifier=aieyes-core-"))
                {
                    return None;
                }
                let check = std::process::Command::new("/usr/bin/codesign")
                    .args(["--verify", "--strict"])
                    .arg(_path)
                    .output()
                    .ok()?;
                return check.status.success().then_some(marker);
            }
            i += size;
        }
    }
    None
}
mod backups;
mod hooks;
mod isolated;
use hooks::{References, references};
fn owned(path: &Path, name: &str, marker: &str) -> Result<bool> {
    let m = regular(path)?;
    #[cfg(not(unix))]
    let _ = m;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if m.nlink() != 1 || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o111 == 0 {
            return Ok(false);
        }
    }
    let mut file = fs::File::open(path)?;
    let mut head = [0u8; 4];
    file.read_exact(&mut head)?;
    if !matches!(
        head,
        [0x7f, 69, 76, 70]
            | [77, 90, _, _]
            | [0xcf, 0xfa, 0xed, 0xfe]
            | [0xca, 0xfe, 0xba, 0xbe]
            | [0xca, 0xfe, 0xba, 0xbf]
    ) {
        return Ok(false);
    }
    let mut buf = vec![0; 128 * 1024 + marker.len()];
    let mut carry = 0;
    loop {
        let n = file.read(&mut buf[carry..])?;
        if n == 0 {
            return Ok(false);
        }
        let chunk = &buf[..carry + n];

        if memchr::memmem::find(chunk, marker.as_bytes()).is_some() {
            break;
        }
        carry = chunk.len().min(marker.len());
        let end = chunk.len();
        buf.copy_within(end - carry..end, 0);
    }
    if let Some(s) = name.strip_prefix("aieyes-question-") {
        let digest = hash_file(path)?;
        let hex = digest[..8]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        return Ok(s.starts_with(&hex));
    }
    Ok(true)
}

fn automatic(store: &Store) -> Result<bool> {
    Ok(store.db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM kv WHERE key='storage.auto' AND value='off')",
        [],
        |r| r.get(0),
    )?)
}
fn running_helpers() -> BTreeSet<PathBuf> {
    let mut system = sysinfo::System::new();
    system.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::All,
        true,
        sysinfo::ProcessRefreshKind::nothing().with_exe(sysinfo::UpdateKind::Always),
    );
    system
        .processes()
        .values()
        .filter_map(|v| v.exe().map(Path::to_owned))
        .collect()
}
fn scan(store: &Store, apply: Option<&str>) -> Result<Value> {
    let _guard = lock(&store.root.join("storage-maintenance.lock"))?;
    let cancel = store.root.join("storage.cancel");
    if cancel.try_exists()? {
        fs::remove_file(&cancel)?;
    }
    let mut groups = BTreeMap::<String, u64>::new();
    let mut allocated = 0u64;
    let mut sites = Vec::new();
    let mut candidates = vec![];
    let mut token = Sha256::new();
    let mut skipped = 0;
    let mut entries = 0usize;
    let mut seen = BTreeSet::new();
    let mut homes = roots(store)?;
    if store.root == crate::store::default_root() {
        hooks::discover(&mut homes, &crate::store::home());
    }
    let mut reasons = BTreeMap::<&str, (usize, u64)>::new();
    let mut record = |reason: &'static str, bytes: u64| {
        let row = reasons.entry(reason).or_default();
        row.0 += 1;
        row.1 += bytes;
    };
    let running = running_helpers();
    for home in homes.into_iter().map(Some).chain([None]) {
        let dir = home
            .as_ref()
            .map_or_else(|| store.root.clone(), |h| h.join(".aieyes"));
        if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
            continue;
        }
        let mut site_bytes = 0u64;
        let refs = home
            .as_deref()
            .and_then(|h| references(h, &store.root).ok());
        for e in walkdir::WalkDir::new(&dir)
            .follow_links(false)
            .follow_root_links(false)
        {
            let Ok(e) = e else {
                skipped += 1;
                continue;
            };
            entries += 1;
            if entries.is_multiple_of(100) && cancel.try_exists()? {
                anyhow::bail!("已取消")
            }
            if !e.file_type().is_file() {
                continue;
            }
            let p = e.path();
            let Ok(m) = regular(p) else {
                skipped += 1;
                continue;
            };
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if !seen.insert((m.dev(), m.ino())) {
                    continue;
                }
            }
            #[cfg(not(unix))]
            if !seen.insert(p.to_owned()) {
                continue;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                allocated += m.blocks() * 512;
            }
            #[cfg(not(unix))]
            {
                allocated += m.len();
            }
            site_bytes += m.len();
            let name = e.file_name().to_string_lossy();
            let top = p
                .strip_prefix(&dir)?
                .iter()
                .next()
                .unwrap()
                .to_string_lossy();
            let relative = p.strip_prefix(&dir)?;
            let category = match top.as_ref() {
                "codex"
                    if relative.iter().nth(3).is_some_and(|c| c == ".tmp")
                        && relative
                            .iter()
                            .nth(4)
                            .is_some_and(|c| c.to_string_lossy().starts_with("plugins")) =>
                {
                    "plugins"
                }
                "codex"
                    if relative.components().count() == 4 && name.starts_with("logs_2.sqlite") =>
                {
                    "logs"
                }
                "runtime" => "runtime",
                "wakeups" => "wakeups",
                "pets" => "pets",
                "history-backups" => "backups",
                "codex" | "api" => "accounts",
                s if s.contains(".bak") => "backups",
                s if s.starts_with("aieyes.sqlite") => "database",
                s if s.starts_with("aieyes-session-hook-") || s.starts_with("aieyes-question-") => {
                    "hooks"
                }
                _ => "other",
            };
            *groups.entry(category.into()).or_default() += m.len();
            if !matches!(category, "runtime" | "hooks") || m.len() == 0 {
                continue;
            }
            if home.is_none() || e.depth() != 1 {
                record(
                    if top == "runtime" && name.starts_with("previous") {
                        "rollback"
                    } else if top == "runtime" && name.starts_with("aieyes-core") {
                        "current"
                    } else {
                        "unknown"
                    },
                    m.len(),
                );
                continue;
            }
            let Some(marker) = helper_marker(p, &name, m.len()) else {
                record("unknown", m.len());
                continue;
            };
            let Some(refs) = &refs else {
                record("config", m.len());
                continue;
            };
            if let Some(reason) = refs.protect(&name) {
                record(reason, m.len());
                continue;
            }
            if running.is_empty() || running.contains(p) {
                record("running", m.len());
                continue;
            }
            if !old(&m) && !identical_to_shared(&store.root, p, &m) {
                record("recent", m.len());
                if apply == Some("automatic") {
                    continue;
                }
            }
            if refs.adapted.lines().any(|n| n == name) {
                record("adapted", m.len());
            }
            candidates.push((p.to_owned(), stamp(p)?, marker, m.len()));
        }
        if let Some(home) = home
            && site_bytes > 0
        {
            sites.push(json!({"name":home.file_name().unwrap_or_default().to_string_lossy(),"bytes":site_bytes}));
        }
    }
    candidates.sort();
    for row in &candidates {
        token.update(format!("{row:?}"))
    }
    let digest = format!("{:x}", token.finalize());
    let mut removed = 0;
    if let Some(expected) = apply {
        ensure!(
            expected == digest || expected == "automatic",
            "存储内容已变化，请重新分析"
        );
        let mut running = running_helpers();
        let mut held = None;
        for (index, (p, id, marker, size)) in candidates.iter().enumerate() {
            if cancel.try_exists()? {
                break;
            }
            if index % 100 == 0 {
                held = None;
                running = running_helpers();
                if expected == "automatic" && !automatic(store)? {
                    break;
                }
                std::thread::yield_now();
            }
            crate::operations::check()?;
            let result = (|| -> Result<()> {
                let dir = p.parent().context("path")?;
                let home = dir.parent().context("home")?;
                if held
                    .as_ref()
                    .is_none_or(|(d, _, _): &(PathBuf, FileLock, References)| d != dir)
                {
                    held = Some((
                        dir.to_owned(),
                        lock(&dir.join("session-hooks.lock"))?,
                        references(home, &store.root)?,
                    ));
                }
                let name = p.file_name().context("file")?.to_string_lossy();
                let (_, _, refs) = held.as_ref().unwrap();
                ensure!(
                    refs.protect(&name).is_none() && !running.is_empty() && !running.contains(p),
                    "Active"
                );
                if refs.adapted.lines().any(|n| n == name) {
                    refs.prepare(&store.root, |_, names| names.lines().any(|n| n == name))?;
                }
                ensure!(
                    fs::symlink_metadata(dir)?.is_dir()
                        && &stamp(p)? == id
                        && owned(p, &name, marker)?
                        && &stamp(p)? == id,
                    "Unverified"
                );
                fs::remove_file(p)?;
                removed += size;
                Ok(())
            })();
            if result.is_err() {
                record("failed", *size);
                skipped += 1;
            }
        }
    }
    let last: Option<i64> = store
        .db
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM kv WHERE key='storage.local.last'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let report = json!({"lastMaintenance":last,"reasons":reasons,"sites":sites,"allocated":allocated,"archived":crate::archive::active(&store.db)?,"authorized":remotes(store,false)?,"groups":groups,"automatic":automatic(store)?,"token":digest,"candidates":candidates.len(),"bytes":candidates.iter().map(|r|r.3).sum::<u64>(),"removed":removed,"skipped":skipped});
    store.db.execute(
        "INSERT OR REPLACE INTO kv VALUES('storage.summary',?1)",
        [report.to_string()],
    )?;
    Ok(report)
}
const VACUUM_MIN_BYTES: i64 = 64 * 1024 * 1024;
const VACUUM_FRAGMENTATION_COOLDOWN: i64 = 7 * 86400;

/// Returns `(should_vacuum, packed_estimate)` combining freelist space with interior B-tree page
/// slack (e.g. left behind when `archive::pack` shrinks historical payloads in-place).
pub(crate) fn should_vacuum_database(
    db: &rusqlite::Connection,
    pages: i64,
    free: i64,
    size: i64,
    now: i64,
) -> Result<(bool, i64)> {
    let total_bytes = pages.saturating_mul(size);
    let free_bytes = free.saturating_mul(size);
    let packed_estimate = crate::archive::packed_slack_estimate(db)?;
    if free * 100 >= pages * 15 && free_bytes >= VACUUM_MIN_BYTES {
        return Ok((true, packed_estimate));
    }
    let last_vacuum: i64 = db
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM kv WHERE key='storage.vacuum.last'",
            [],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if now - last_vacuum < VACUUM_FRAGMENTATION_COOLDOWN {
        return Ok((false, packed_estimate));
    }
    // Prefer exact interior slack from SQLite's dbstat virtual table when compiled in;
    // otherwise fall back to the delta of newly archived history bytes since the last VACUUM.
    let slack_bytes = match db.query_row("SELECT COALESCE(SUM(unused), 0) FROM dbstat", [], |r| {
        r.get::<_, i64>(0)
    }) {
        Ok(unused) => free_bytes.saturating_add(unused),
        Err(_) => {
            let last_packed: i64 = db
                .query_row(
                    "SELECT CAST(value AS INTEGER) FROM kv WHERE key='storage.archive_vacuumed_bytes'",
                    [],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            free_bytes.saturating_add(packed_estimate.saturating_sub(last_packed))
        }
    };
    let fragmented = slack_bytes >= VACUUM_MIN_BYTES
        && total_bytes > 0
        && slack_bytes.saturating_mul(100) >= total_bytes.saturating_mul(15);
    Ok((fragmented, packed_estimate))
}

fn identical_to_shared(root: &Path, p: &Path, m: &fs::Metadata) -> bool {
    let current = root
        .join("runtime")
        .join(format!("aieyes-core{}", std::env::consts::EXE_SUFFIX));
    regular(&current).is_ok_and(|c| c.len() == m.len())
        && hash_file(&current).is_ok_and(|digest| hash_file(p).is_ok_and(|d| d == digest))
}

fn migrate_hooks(store: &Store) -> Result<usize> {
    let _guard = lock(&store.root.join("storage-maintenance.lock"))?;
    let mut homes = roots(store)?;
    if store.root == crate::store::default_root() {
        hooks::discover(&mut homes, &crate::store::home());
    }
    let mut skipped = 0;
    for home in homes {
        let dir = home.join(".aieyes");
        if fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir())
            && fs::read_dir(&dir)?.flatten().any(|e| {
                let n = e.file_name();
                let n = n.to_string_lossy();
                n.starts_with("aieyes-session-hook-") || n.starts_with("aieyes-question-")
            })
            && hooks::migrate(&home, &store.root).is_err()
        {
            skipped += 1;
        }
    }
    Ok(skipped)
}

/// Explicit local maintenance never dispatches remote work or changes policy.
pub fn optimize_local_storage(store: &Store) -> Result<Value> {
    let _daily = lock(&store.root.join("storage-daily.lock"))?;
    let skipped = migrate_hooks(store)?;
    let preview = scan(store, None)?;
    let mut result = call(store, "storage.cleanup", &preview)?;
    let _guard = lock(&store.root.join("storage-maintenance.lock"))?;
    result["migrationSkipped"] = json!(skipped);
    clean_caches(store)?;
    result["retiredBytes"] = json!(backups::retire(store)?);
    Ok(result)
}

pub(crate) fn maintain(store: &Store) -> Result<()> {
    let _daily = lock(&store.root.join("storage-daily.lock"))?;
    let now = crate::models::now();
    let due:bool=store.db.query_row("SELECT NOT EXISTS(SELECT 1 FROM kv WHERE key='storage.last' AND CAST(value AS INTEGER)>?1)",[now-86400],|r|r.get(0))?;
    if due {
        if automatic(store)? {
            migrate_hooks(store)?;
            scan(store, Some("automatic"))?;
        }
        remotes(store, true)?;
        if automatic(store)? && has_space(store, 2)? {
            let _guard = lock(&store.root.join("storage-maintenance.lock"))?;
            let _ = crate::wakeups::retire_unused(&store.root.join("wakeups"));
            let _ = deduplicate_sprites(&store.root);
            clean_caches(store)?;
            compress_backups(store)?;
            let _ = backups::retire(store);
            crate::archive::pack(store)?;
            store.db.execute(
                "INSERT OR REPLACE INTO kv VALUES('storage.local.last',?1)",
                [now.to_string()],
            )?;
            let (pages,free,size):(i64,i64,i64)=store.db.query_row("SELECT page_count,freelist_count,page_size FROM pragma_page_count,pragma_freelist_count,pragma_page_size",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            let (should_vacuum, packed_estimate) =
                should_vacuum_database(&store.db, pages, free, size, now)?;
            if should_vacuum && has_space(store, 2)? {
                store.db.execute_batch("VACUUM")?;
                store.db.execute(
                    "INSERT OR REPLACE INTO kv VALUES('storage.vacuum.last',?1)",
                    [now.to_string()],
                )?;
                store.db.execute(
                    "INSERT OR REPLACE INTO kv VALUES('storage.archive_vacuumed_bytes',?1)",
                    [packed_estimate.to_string()],
                )?;
            }
        }
        store.db.execute(
            "INSERT OR REPLACE INTO kv VALUES('storage.last',?1)",
            [now.to_string()],
        )?;
    }
    Ok(())
}
pub(crate) fn call(store: &Store, method: &str, p: &Value) -> Result<Value> {
    match method {
        "storage.cancel" => {
            let _ = fs::File::options()
                .write(true)
                .create_new(true)
                .open(store.root.join("storage.cancel"))?;
            Ok(json!({}))
        }
        "storage.status" | "storage.summary" => {
            let raw: String = store.db.query_row(
                "SELECT COALESCE((SELECT value FROM kv WHERE key='storage.summary'),'{}')",
                [],
                |r| r.get(0),
            )?;
            let mut result: Value = serde_json::from_str(&raw)?;
            result["busy"] = json!(lock(&store.root.join("storage-maintenance.lock")).is_err());
            Ok(result)
        }
        "storage.restore" => {
            let _guard = lock(&store.root.join("storage-maintenance.lock"))?;
            ensure!(has_space(store, 8)?, "磁盘空间不足");
            crate::archive::restore(store)?;
            Ok(json!({}))
        }
        "storage.remotePolicy" => remote_policy(
            store,
            p["hostId"].as_str().context("host")?,
            p["enabled"].as_bool().context("enabled")?,
        ),
        "storage.policy" => {
            let on = p["enabled"].as_bool().context("enabled")?;
            store.db.execute(
                "INSERT OR REPLACE INTO kv VALUES('storage.auto',?1)",
                [if on { "on" } else { "off" }],
            )?;
            Ok(json!({"automatic":on}))
        }
        "storage.cleanup" => {
            let id = p["token"]
                .as_str()
                .filter(|v| v.len() == 64)
                .context("preview")?;
            scan(store, Some(id))
        }
        _ => scan(store, None),
    }
}

fn remote_scope(store: &Store, id: &str) -> Result<(crate::models::Host, Vec<String>, String)> {
    let settings = store.settings()?;
    let host = settings
        .hosts
        .into_iter()
        .find(|h| h.id == id && h.enabled)
        .context("SSH host unavailable")?;
    let mut paths: Vec<_> = settings
        .sources
        .into_iter()
        .filter(|s| {
            s.provider == "codex"
                && s.host_id.as_deref() == Some(id)
                && s.machine_binding != MachineBinding::Unbound
                && !s.path.is_empty()
        })
        .map(|s| s.path)
        .collect();
    paths.sort();
    paths.dedup();
    let key = crate::models::hash(&json!([host, paths]).to_string());
    Ok((host, paths, key))
}
fn remote_policy(store: &Store, id: &str, on: bool) -> Result<Value> {
    let key = format!("storage.remote.{id}");
    if !on {
        store.db.execute("DELETE FROM kv WHERE key=?1", [key])?;
        return Ok(json!({}));
    }
    let (host, paths, scope) = remote_scope(store, id)?;
    let result = crate::ssh::python(
        &host,
        include_str!("../../../scripts/remote_storage.py"),
        &[json!({"roots":paths}).to_string()],
    )?;
    let identity = result["identity"]
        .as_str()
        .filter(|v| v.len() == 64)
        .context("Remote identity unavailable")?;
    store.db.execute(
        "INSERT OR REPLACE INTO kv VALUES(?1,?2)",
        [
            key,
            json!({"scope":scope,"identity":identity,"curated":true}).to_string(),
        ],
    )?;
    Ok(json!({}))
}
fn remotes(store: &Store, apply: bool) -> Result<Vec<String>> {
    let mut ids = vec![];
    for h in store.settings()?.hosts {
        let key = format!("storage.remote.{}", h.id);
        let Ok(raw) = store
            .db
            .query_row("SELECT value FROM kv WHERE key=?1", [&key], |r| {
                r.get::<_, String>(0)
            })
        else {
            continue;
        };
        let grant: Value = serde_json::from_str(&raw)?;
        let Ok((host, paths, scope)) = remote_scope(store, &h.id) else {
            continue;
        };
        if grant["scope"] != scope {
            if apply {
                store
                    .db
                    .execute("DELETE FROM kv WHERE key=?1 AND value=?2", [&key, &raw])?;
            }
            continue;
        }
        if apply {
            let authorized: bool = store.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM kv WHERE key=?1 AND value=?2)",
                [&key, &raw],
                |r| r.get(0),
            )?;
            if !authorized {
                continue;
            }
            let Ok(result) = crate::ssh::python(
                &host,
                include_str!("../../../scripts/remote_storage.py"),
                &[
                    json!({"roots":paths,"identity":grant["identity"],"curated":grant["curated"]})
                        .to_string(),
                ],
            ) else {
                continue;
            };
            if result["identity"] != grant["identity"] {
                store
                    .db
                    .execute("DELETE FROM kv WHERE key=?1 AND value=?2", [&key, &raw])?;
                continue;
            }
        }
        ids.push(h.id);
    }
    Ok(ids)
}

pub(crate) fn has_space(store: &Store, factor: u64) -> Result<bool> {
    let root = dunce::canonicalize(&store.root)?;
    let bytes = regular(&root.join("aieyes.sqlite"))?.len();
    let disks = sysinfo::Disks::new_with_refreshed_list();
    Ok(disks
        .iter()
        .filter(|d| root.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .is_some_and(|d| {
            d.available_space()
                > bytes
                    .saturating_mul(factor)
                    .saturating_add(512 * 1024 * 1024)
        }))
}
pub(crate) fn snapshot(store: &Store) -> Result<()> {
    let dir = store.root.join("history-backups");
    fs::create_dir_all(&dir)?;
    let tmp = tempfile::NamedTempFile::new_in(&dir)?;
    store
        .db
        .execute("VACUUM INTO ?1", [tmp.path().to_string_lossy()])?;
    let check = rusqlite::Connection::open_with_flags(
        tmp.path(),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    ensure!(
        check.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? == "ok",
        "Snapshot verification failed"
    );
    drop(check);
    compress(
        tmp.path(),
        &dir.join(format!("storage-v1-{}.sqlite.zst", crate::models::now())),
    )
}
fn compress(input: &Path, output: &Path) -> Result<()> {
    let mut out = tempfile::NamedTempFile::new_in(output.parent().context("backup")?)?;
    zstd::stream::copy_encode(fs::File::open(input)?, &mut out, 3)?;
    out.as_file().sync_all()?;
    let mut digest = Sha256::new();
    zstd::stream::copy_decode(fs::File::open(out.path())?, &mut digest)?;
    ensure!(
        hash_file(input)? == <[u8; 32]>::from(digest.finalize()),
        "Backup verification failed"
    );
    out.persist_noclobber(output)?;
    Ok(())
}

fn old(m: &fs::Metadata) -> bool {
    m.modified()
        .and_then(|t| t.elapsed().map_err(std::io::Error::other))
        .is_ok_and(|d| d.as_secs() >= 604800)
}
fn staging(path: &Path) -> Result<bool> {
    let name = path.file_name().context("temp")?.to_string_lossy();
    let git = name.starts_with("git-");
    let suffix = ["plugins-backup-", "plugins-clone-", "git-"]
        .iter()
        .find_map(|prefix| name.strip_prefix(prefix));
    if !suffix.is_some_and(|s| {
        (4..=64).contains(&s.len())
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    }) {
        return Ok(false);
    }
    if !fs::symlink_metadata(path)?.is_dir() {
        return Ok(false);
    }
    let incomplete = name.starts_with("plugins-clone-")
        && fs::read_dir(path)?.count() == 1
        && fs::symlink_metadata(path.join(".git")).is_ok_and(|m| m.is_dir())
        && regular(&path.join(".git/HEAD")).is_ok_and(|m| m.len() <= 128);
    if git {
        // Only empty scratch repositories left behind by marketplace probes.
        // Never remove a clone with any objects or refs.
        if fs::read_dir(path)?.count() != 3
            || !regular(&path.join("HEAD")).is_ok_and(|m| m.len() <= 128)
        {
            return Ok(false);
        }
        for child in ["objects", "refs"] {
            let p = path.join(child);
            if !fs::symlink_metadata(&p)?.is_dir() || fs::read_dir(p)?.next().is_some() {
                return Ok(false);
            }
        }
    }
    for entry in walkdir::WalkDir::new(path).follow_root_links(false) {
        let e = entry?;
        let m = fs::symlink_metadata(e.path())?;
        if (!m.is_file() && !m.is_dir())
            || !m
                .modified()?
                .elapsed()
                .is_ok_and(|age| age.as_secs() >= if incomplete { 3600 } else { 604800 })
        {
            return Ok(false);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if m.uid() != unsafe { libc::geteuid() } {
                return Ok(false);
            }
        }
    }
    Ok(true)
}
fn clean_caches(store: &Store) -> Result<()> {
    let settings = store.settings()?;
    let codex: BTreeSet<_> = settings
        .sources
        .iter()
        .filter(|s| {
            s.provider == "codex"
                && s.host_id.is_none()
                && s.machine_binding != MachineBinding::Unbound
                && s.subscription.is_none()
        })
        .filter_map(|s| dunce::canonicalize(crate::store::expand(&s.path)).ok())
        .collect();
    for home in roots(store)?.intersection(&codex) {
        let root = home.join(".aieyes/codex");
        if !fs::symlink_metadata(home.join(".aieyes")).is_ok_and(|m| m.is_dir())
            || !fs::symlink_metadata(&root).is_ok_and(|m| m.is_dir())
        {
            continue;
        }
        let Ok(profiles) = fs::read_dir(root) else {
            continue;
        };
        for profile in profiles.flatten() {
            let id = profile.file_name();
            let id = id.to_string_lossy();
            if id.len() != 32
                || !id.bytes().all(|b| b.is_ascii_hexdigit())
                || !profile.file_type().is_ok_and(|t| t.is_dir())
            {
                continue;
            }
            for name in ["query", "switch-query", "wake", "managed"] {
                let kind = profile.path().join(name);
                if fs::symlink_metadata(&kind).is_ok_and(|m| m.is_dir()) {
                    let _ = isolated::clean(home, &kind);
                }
            }
        }
    }
    Ok(())
}

fn compress_backups(store: &Store) -> Result<()> {
    let dir = store.root.join("history-backups");
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        return Ok(());
    }
    for e in fs::read_dir(&dir)? {
        let p = e?.path();
        let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !["native-accounts-v1-", "shared-counting-v1-", "codex-v5-"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
            || !name.ends_with(".sqlite")
        {
            continue;
        }
        if !regular(&p).is_ok_and(|m| old(&m))
            || ["-wal", "-shm", "-journal"]
                .iter()
                .any(|s| dir.join(format!("{name}{s}")).exists())
        {
            continue;
        }
        let path = p.to_string_lossy();
        let target = dir.join(format!("{name}.zst"));
        let referenced: bool = store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM kv WHERE value=?1)",
            [&path],
            |r| r.get(0),
        )?;
        if !referenced || target.exists() {
            continue;
        }
        let before = stamp(&p)?;
        compress(&p, &target)?;
        if before != stamp(&p)? {
            continue;
        }
        if store.db.execute(
            "UPDATE kv SET value=?1 WHERE value=?2",
            rusqlite::params![target.to_string_lossy(), path],
        )? > 0
        {
            fs::remove_file(&p)?;
        }
    }
    Ok(())
}

// Bundled sprite directories are immutable and replaced as a unit by digimon.rs.
// Never link imported or user-selected files to these cache entries.
fn deduplicate_sprites(root: &Path) -> Result<()> {
    let pets = root.join("pets");
    let bundled = pets.join("digimon");
    if !fs::symlink_metadata(&pets).is_ok_and(|m| m.is_dir())
        || !fs::symlink_metadata(&bundled).is_ok_and(|m| m.is_dir())
    {
        return Ok(());
    }
    let mut known = BTreeMap::<[u8; 32], PathBuf>::new();
    for e in walkdir::WalkDir::new(&bundled)
        .follow_root_links(false)
        .min_depth(3)
        .max_depth(3)
    {
        let e = e?;
        if !e.file_type().is_file() || e.file_name() != "spritesheet.png" {
            continue;
        }
        let p = e.path();
        let dir = p.parent().context("sprite directory")?;
        let Some((_, suffix)) = dir
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|n| n.rsplit_once('-'))
        else {
            continue;
        };
        if suffix.len() != 16
            || !suffix.bytes().all(|b| b.is_ascii_hexdigit())
            || !["metadata.json", "vfx.json"]
                .iter()
                .any(|n| regular(&dir.join(n)).is_ok())
        {
            continue;
        }
        let before = stamp(p)?;
        let hash = hash_file(p)?;
        let Some(original) = known.get(&hash) else {
            known.insert(hash, p.to_owned());
            continue;
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let m = regular(original)?;
            let n = regular(p)?;
            if m.dev() != n.dev()
                || m.ino() == n.ino()
                || m.mode() != n.mode()
                || m.uid() != n.uid()
            {
                continue;
            }
        }
        let scratch = tempfile::tempdir_in(&bundled)?;
        let alias = scratch.path().join("sprite");
        if fs::hard_link(original, &alias).is_ok()
            && before == stamp(p)?
            && hash_file(&alias)? == hash
        {
            fs::rename(alias, p)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn historical_discovery_ignores_symlinks_and_unrelated_folders() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let cursor = tmp.path().join(".cursor");
        fs::create_dir_all(cursor.join(".aieyes"))?;
        fs::create_dir_all(tmp.path().join(".unrelated/.aieyes"))?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&cursor, tmp.path().join(".codebuddy"))?;
        let mut sites = BTreeSet::new();
        hooks::discover(&mut sites, tmp.path());
        assert_eq!(sites, BTreeSet::from([dunce::canonicalize(cursor)?]));
        Ok(())
    }
    #[test]
    fn manual_cleanup_migrates_only_verified_backup_commands() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let d = dunce::canonicalize(tmp.path())?;
        let store = Store::open(&d.join("store with spaces"))?;
        let home = d.join("client's home");
        let dir = home.join(".aieyes");
        fs::create_dir_all(&dir)?;
        let mut settings = store.settings()?;
        settings.sources = vec![crate::models::Source {
            id: "hooks-test".into(),
            provider: "claude".into(),
            path: home.to_string_lossy().into_owned(),
            ..Default::default()
        }];
        store.save_settings(&settings)?;
        let data = b"\x7fELF--aieyes-session-hook";
        let name = format!(
            "aieyes-session-hook-0.2.20-123-{}{}",
            data.len(),
            std::env::consts::EXE_SUFFIX
        );
        let old = dir.join(&name);
        fs::write(&old, data)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&old, fs::Permissions::from_mode(0o700))?;
        }
        let command = format!(
            "{} '--aieyes-session-hook' 'claude' 'Stop'",
            crate::process::quote(&old.to_string_lossy())
        );
        let raw = json!({"hooks":[{"command":command},{"command":"echo untouched"}]}).to_string();
        let backup = format!(
            "channel-settings-before-{}.json",
            &crate::models::hash(&raw)[..16]
        );
        fs::write(dir.join(&backup), &raw)?;
        fs::write(home.join("settings.json"), &raw)?;
        assert_eq!(scan(&store, None)?["reasons"]["configured"][0], 1);
        fs::write(home.join("settings.json"), "{}")?;
        assert_eq!(scan(&store, Some("automatic"))?["candidates"], 0);
        let preview = scan(&store, None)?;
        assert_eq!(preview["candidates"], 1);
        assert_eq!(preview["reasons"]["adapted"][0], 1);
        assert_eq!(preview["reasons"]["recent"][0], 1);
        assert!(!dir.join("restore-ready").exists());
        fs::create_dir(dir.join("restore-ready"))?;
        let copy = dir.join("restore-ready").join(&backup);
        let unrelated = raw.replace(&name, &name.replace("-123-", "-987-"));
        let other = format!(
            "channel-settings-before-{}.json",
            &crate::models::hash(&unrelated)[..16]
        );
        fs::write(dir.join(&other), unrelated)?;
        fs::write(dir.join("restore-ready").join(&other), "unrelated conflict")?;
        fs::write(&copy, "conflict")?;
        assert_eq!(call(&store, "storage.cleanup", &preview)?["removed"], 0);
        assert!(old.exists());
        assert_eq!(fs::read_to_string(&copy)?, "conflict");
        fs::remove_file(&copy)?;
        assert_eq!(
            call(&store, "storage.cleanup", &preview)?["removed"],
            data.len()
        );
        assert!(!old.exists());
        assert_eq!(fs::read_to_string(dir.join(backup))?, raw);
        let restored: Value = serde_json::from_slice(&fs::read(copy)?)?;
        let current = store
            .root
            .join("runtime")
            .join(format!("aieyes-core{}", std::env::consts::EXE_SUFFIX));
        assert!(current.exists());
        assert_eq!(
            restored["hooks"][0]["command"],
            format!(
                "{} '--aieyes-session-hook' 'claude' 'Stop'",
                crate::process::quote(&current.to_string_lossy())
            )
        );
        assert_eq!(restored["hooks"][1]["command"], "echo untouched");
        Ok(())
    }
    #[test]
    fn deploy_bounded_and_preserves_previous() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("source");
        for n in 0u8..100 {
            fs::write(&src, [n]).unwrap();
            let p = deploy(tmp.path(), &src).unwrap();
            assert_eq!(fs::read(&p).unwrap(), [n]);
            assert_eq!(deploy(tmp.path(), &src).unwrap(), p);
        }
        let d = tmp.path().join("runtime");
        assert_eq!(
            fs::read(d.join(format!("previous{}", std::env::consts::EXE_SUFFIX))).unwrap(),
            [98]
        );
        assert_eq!(fs::read_dir(d).unwrap().count(), 3);
    }
    #[test]
    fn backup_detects_changes_and_roundtrips() -> Result<()> {
        let d = tempfile::tempdir()?;
        let input = d.path().join("original");
        let target = d.path().join("original.zst");
        fs::write(&input, b"test snapshot")?;
        compress(&input, &target)?;
        assert_eq!(
            zstd::decode_all(fs::File::open(&target)?)?,
            b"test snapshot"
        );
        assert!(compress(&input, &target).is_err());
        Ok(())
    }
    #[test]
    fn preview_protects_configs_and_rechecks_before_cleanup() -> Result<()> {
        let d = tempfile::tempdir()?;
        let store = Store::open(&d.path().join("store"))?;
        let home = d.path().join("agent");
        let folder = home.join(".aieyes");
        fs::create_dir_all(&folder)?;
        let mut settings = store.settings()?;
        settings.sources = vec![crate::models::Source {
            id: "storage-test".into(),
            provider: "claude".into(),
            path: home.to_string_lossy().into_owned(),
            ..Default::default()
        }];
        store.save_settings(&settings)?;
        let name = format!(
            "aieyes-session-hook-0.2.20-100-5{}",
            std::env::consts::EXE_SUFFIX
        );
        let file = folder.join(&name);
        fs::write(&file, b"dummy")?;
        fs::File::options()
            .write(true)
            .open(&file)?
            .set_modified(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1000000000))?;
        fs::write(
            home.join("settings.json"),
            json!({"command":"new --aieyes-session-hook"}).to_string(),
        )?;
        let preview = scan(&store, None)?;
        assert_eq!(preview["candidates"], 1);
        fs::write(
            folder.join("channel-settings-before-a.json"),
            json!({"command":name}).to_string(),
        )?;
        assert!(call(&store, "storage.cleanup", &preview).is_err());
        assert_eq!(scan(&store, None)?["candidates"], 0);
        assert!(file.is_file());
        Ok(())
    }
    #[cfg(unix)]
    #[test]
    fn only_bundled_exact_copies_share_disk() -> Result<()> {
        use std::os::unix::fs::MetadataExt;
        let d = tempfile::tempdir()?;
        let mut files = Vec::new();
        for n in [
            "digimon/a/stage-123456789abcdef0",
            "digimon/b/stage-123456789abcdef0",
            "imported",
        ] {
            let dir = d.path().join("pets").join(n);
            fs::create_dir_all(&dir)?;
            fs::write(dir.join("metadata.json"), "{}")?;
            let file = dir.join("spritesheet.png");
            fs::write(&file, b"sprite")?;
            files.push(file);
        }
        deduplicate_sprites(d.path())?;
        assert_eq!(regular(&files[0])?.ino(), regular(&files[1])?.ino());
        assert_ne!(regular(&files[0])?.ino(), regular(&files[2])?.ino());
        Ok(())
    }
    #[test]
    fn names_are_strict() {
        for (s, ok) in [
            ("aieyes-session-hook-0.2.29-123-77", true),
            ("aieyes-question-0123456789abcdef", true),
            ("aieyes-session-hook-0.1.3-123-99", false),
            ("aieyes-question-deadbeef", false),
            ("other", false),
        ] {
            assert_eq!(
                legacy(&format!("{s}{}", std::env::consts::EXE_SUFFIX), 77).is_some(),
                ok
            );
        }
    }
    #[test]
    fn vacuum_detects_interior_fragmentation_and_respects_cooldown() -> Result<()> {
        let d = tempfile::tempdir()?;
        let store = Store::open(&d.path().join("store"))?;
        let now = 1_700_000_000i64;
        // 1. Classic freelist >= 15% and >= 64 MB still triggers VACUUM.
        let (should_free, _) = should_vacuum_database(&store.db, 100_000, 20_000, 4096, now)?;
        assert!(should_free);
        // 2. Small DB with zero freelist does not trigger VACUUM.
        let (should_small, _) = should_vacuum_database(&store.db, 1_000, 0, 4096, now)?;
        assert!(!should_small);
        // 3. After recording a recent vacuum timestamp, interior fragmentation cooldown prevents thrashing
        //    while freelist threshold still triggers immediately if needed.
        store.db.execute(
            "INSERT OR REPLACE INTO kv VALUES('storage.vacuum.last',?1)",
            [now.to_string()],
        )?;
        let (during_cooldown, _) = should_vacuum_database(&store.db, 100_000, 0, 4096, now + 3600)?;
        assert!(!during_cooldown);
        let (freelist_during_cooldown, _) =
            should_vacuum_database(&store.db, 100_000, 20_000, 4096, now + 3600)?;
        assert!(freelist_during_cooldown);
        Ok(())
    }
}
