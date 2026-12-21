use super::*;

// A private Codex marketplace checkout is reproducible. Never follow links,
// remove third-party marketplaces, or touch installed plugins in CODEX_HOME/plugins.
fn curated(path: &Path) -> Result<bool> {
    for rel in ["", ".git", ".agents", ".agents/plugins", "plugins"] {
        if !fs::symlink_metadata(path.join(rel))?.is_dir() {
            return Ok(false);
        }
    }
    regular(&path.join(".git/HEAD"))?;
    let manifest = path.join(".agents/plugins/marketplace.json");
    ensure!(
        regular(&manifest)?.len() < 4 * 1024 * 1024,
        "Invalid marketplace"
    );
    let data: Value = serde_json::from_slice(&fs::read(manifest)?)?;
    if data["name"] != "openai-curated" || !data["plugins"].is_array() {
        return Ok(false);
    }
    for e in walkdir::WalkDir::new(path).follow_root_links(false) {
        let e = e?;
        let m = fs::symlink_metadata(e.path())?;
        if !m.is_file() && !m.is_dir() {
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

// Only trim diagnostics in recognized log stores. Leave conversation and
// credential databases untouched. SQLite owns checkpointing and sidecars.
fn trim_logs(kind: &Path) -> Result<()> {
    let path = kind.join("logs_2.sqlite");
    let mut bytes = regular(&path)?.len();
    for suffix in ["-wal", "-shm", "-journal"] {
        let p = kind.join(format!("logs_2.sqlite{suffix}"));
        match fs::symlink_metadata(&p) {
            Ok(m) => {
                ensure!(m.is_file(), "Invalid sidecar");
                bytes += m.len();
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    if bytes < 2 * 1024 * 1024 {
        return Ok(());
    }
    let db =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(std::time::Duration::ZERO)?;
    db.execute_batch("PRAGMA trusted_schema=OFF")?;
    let known:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='logs') AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger') AND (SELECT count(*) FROM pragma_table_info('logs') WHERE name IN ('id','ts','ts_nanos','target','estimated_bytes','feedback_log_body'))=6",[],|r|r.get(0))?;
    if !known {
        return Ok(());
    }
    let changed=db.execute("DELETE FROM logs WHERE ts < ?1 AND id < (SELECT id FROM logs ORDER BY id DESC LIMIT 1 OFFSET 999)",[crate::models::now()-7*86400])?;
    if changed > 0
        && db.query_row(
            "SELECT freelist_count*3>page_count FROM pragma_freelist_count,pragma_page_count",
            [],
            |r| r.get::<_, bool>(0),
        )?
    {
        db.execute_batch("VACUUM")?;
    }
    db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
    Ok(())
}

pub(super) fn clean(home: &Path, kind: &Path) -> Result<()> {
    let root = home.join(".aieyes");
    ensure!(
        fs::symlink_metadata(root.join("state"))?.is_dir(),
        "Invalid state"
    );
    let temp = kind.join(".tmp");
    let logs = kind.join("logs_2.sqlite");
    let known_temp = fs::symlink_metadata(&temp).is_ok_and(|m| m.is_dir());
    let pending = known_temp
        && fs::read_dir(&temp)?.flatten().any(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            name == "plugins"
                || name.starts_with("plugins-clone-")
                || name.starts_with("plugins-backup-")
        });
    if !pending
        && !regular(&logs).is_ok_and(|m| m.len() >= 1024 * 1024)
        && !regular(&kind.join("logs_2.sqlite-wal")).is_ok_and(|m| m.len() >= 1024 * 1024)
    {
        return Ok(());
    }
    let coordinator = root.join("state/coordinator.lock");
    regular(&coordinator)?;
    let _lease = lock(&coordinator)?;
    let _query = if kind.ends_with("query") {
        regular(&kind.join("query.lock"))?;
        Some(lock(&kind.join("query.lock"))?)
    } else {
        None
    };
    ensure!(
        crate::codex_auth::processes::list(kind)?.is_empty(),
        "Active runtime"
    );
    if logs.try_exists()? {
        trim_logs(kind)?;
    }
    if !pending || !fs::symlink_metadata(&temp).is_ok_and(|m| m.is_dir()) {
        return Ok(());
    }
    let sync = temp.join("plugins.sync.lock");
    let _sync = if sync.try_exists()? {
        regular(&sync)?;
        Some(lock(&sync)?)
    } else {
        None
    };
    let plugins = temp.join("plugins");
    let config = kind.join("config.toml");
    const MINIMAL: &str = "# Aieyes isolated account helper\n[features]\nplugins = false\n";
    if plugins.try_exists()? && !curated(&plugins)? {
        return Ok(());
    }
    if plugins.try_exists()?
        || fs::read_dir(&temp)?.flatten().any(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("plugins-clone-")
                && staging(&e.path()).unwrap_or(false)
        })
    {
        // Older installed clients still use the same private home. Never overwrite
        // a preexisting configuration or change the user's own CLI preferences.
        if !config.try_exists()? {
            use std::io::Write;
            let mut file = tempfile::NamedTempFile::new_in(kind)?;
            file.write_all(MINIMAL.as_bytes())?;
            file.as_file().sync_all()?;
            file.persist_noclobber(&config)?;
        }
    }
    if !regular(&config).is_ok_and(|m| m.len() == MINIMAL.len() as u64)
        || fs::read_to_string(&config)? != MINIMAL
    {
        return Ok(());
    }
    for e in fs::read_dir(&temp)? {
        let p = e?.path();
        if staging(&p).unwrap_or(false) {
            fs::remove_dir_all(p)?;
        }
    }
    if plugins.try_exists()? && curated(&plugins)? {
        fs::remove_dir_all(plugins)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_official_checkouts() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let p = tmp.path();
        fs::create_dir_all(p.join(".agents/plugins"))?;
        fs::create_dir(p.join("plugins"))?;
        fs::create_dir(p.join(".git"))?;
        fs::write(p.join(".git/HEAD"), "ref: refs/heads/main")?;
        let file = p.join(".agents/plugins/marketplace.json");
        fs::write(&file, r#"{"name":"personal","plugins":[]}"#)?;
        assert!(!curated(p)?);
        fs::write(&file, r#"{"name":"openai-curated","plugins":[]}"#)?;
        assert!(curated(p)?);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(p, p.join("link"))?;
            assert!(!curated(p)?);
        }
        Ok(())
    }
    #[test]
    fn retains_recent_logs_and_last_thousand() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let db = rusqlite::Connection::open(tmp.path().join("logs_2.sqlite"))?;
        db.execute_batch("CREATE TABLE logs(id INTEGER PRIMARY KEY,ts,ts_nanos,target,estimated_bytes,feedback_log_body);
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1100)
        INSERT INTO logs SELECT i,0,0,'',2048,zeroblob(2048) FROM n;
        UPDATE logs SET ts=unixepoch() WHERE id=1;")?;
        trim_logs(tmp.path())?;
        assert_eq!(
            db.query_row("SELECT count(*) FROM logs", [], |r| r.get::<_, i64>(0))?,
            1001
        );
        Ok(())
    }
}
