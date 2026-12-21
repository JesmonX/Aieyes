use super::*;

const MIGRATIONS: [(&str, &str); 3] = [
    ("codex-v5-", "history-correction-backup-v5"),
    ("shared-counting-v1-", "history-correction-backup-shared-v1"),
    ("native-accounts-v1-", "native-invalid-accounts-v1"),
];

fn expired(name: &str, now: i64) -> Option<&'static str> {
    let base = name.strip_suffix(".sqlite.zst")?;
    let (prefix, key) = MIGRATIONS
        .into_iter()
        .find(|(prefix, _)| base.starts_with(prefix))?;
    let (timestamp, pid) = base.strip_prefix(prefix)?.split_once('-')?;
    let time = timestamp.parse::<i64>().ok()?;
    pid.parse::<u32>().ok()?;
    (time > 0 && time < now - 14 * 86400).then_some(key)
}

// Require evidence of the same completed migration in a newer, independently
// readable snapshot. The marker must survive expiration to avoid replaying it.
pub(super) fn retire(store: &Store) -> Result<u64> {
    let dir = store.root.join("history-backups");
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) || !crate::archive::active(&store.db)?
    {
        return Ok(0);
    }
    let now = crate::models::now();
    let mut candidates = vec![];
    let mut latest = None;
    for entry in fs::read_dir(&dir)? {
        let p = entry?.path();
        let name = p.file_name().unwrap().to_string_lossy();
        if let Some(key) = expired(&name, now) {
            if linked(&store.db, key, &p)? {
                candidates.push((key, stamp(&p)?));
            }
        } else if let Some(ts) = name
            .strip_prefix("storage-v1-")
            .and_then(|s| s.strip_suffix(".sqlite.zst"))
            .and_then(|s| s.parse::<i64>().ok())
            && ts <= now
            && latest.as_ref().is_none_or(|(t, _)| ts > *t)
        {
            latest = Some((ts, p.clone()));
        }
    }
    let Some((_, snapshot)) = latest else {
        return Ok(0);
    };
    if candidates.is_empty() || !has_space(store, 4)? {
        return Ok(0);
    }
    let before = stamp(&snapshot)?;
    let tmp = tempfile::NamedTempFile::new_in(&dir)?;
    // The main file can be just one page while the committed database lives in WAL.
    let logical: u64 = store.db.query_row(
        "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
        [],
        |r| r.get(0),
    )?;
    let limit = logical.saturating_mul(4).min(
        regular(&store.root.join("aieyes.sqlite"))?
            .len()
            .saturating_mul(4)
            .saturating_add(256 * 1024 * 1024),
    );
    let mut decoder = zstd::Decoder::new(fs::File::open(&snapshot)?)?.take(limit + 1);
    ensure!(
        std::io::copy(&mut decoder, &mut tmp.as_file())? <= limit,
        "Unexpected snapshot size"
    );
    let db = rusqlite::Connection::open_with_flags(
        tmp.path(),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    for conn in [&db, &store.db] {
        ensure!(
            conn.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? == "ok",
            "Database verification failed"
        );
    }
    let mut removed = 0;
    for (key, (p, time, size)) in candidates {
        if !linked(&db, key, &p)?
            || stamp(&snapshot)? != before
            || stamp(&p)? != (p.clone(), time, size)
        {
            continue;
        }
        let tx = store.db.unchecked_transaction()?;
        if tx.execute(
            "UPDATE kv SET value='retired' WHERE key=?1 AND value=?2",
            rusqlite::params![key, p.to_string_lossy()],
        )? == 1
        {
            fs::remove_file(&p)?;
            tx.commit()?;
            removed += size;
        }
    }
    Ok(removed)
}
fn linked(db: &rusqlite::Connection, key: &str, p: &Path) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM kv WHERE key=?1 AND value=?2)",
        rusqlite::params![key, p.to_string_lossy()],
        |r| r.get(0),
    )?)
}

#[test]
fn only_known_expired_migrations() {
    let now = 1800000000;
    assert!(expired("codex-v5-1790000000-123.sqlite.zst", now).is_some());
    for n in [
        "codex-v5-1799999999-123.sqlite.zst",
        "codex-v5-1790000000-extra.sqlite.zst",
        "storage-v1-1790000000.sqlite.zst",
        "manual.bak",
    ] {
        assert!(expired(n, now).is_none());
    }
}

#[test]
fn retirement_needs_a_verified_successor_and_preserves_marker() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let store = Store::open(temp.path())?;
    let dir = temp.path().join("history-backups");
    fs::create_dir(&dir)?;
    let old = dir.join("codex-v5-1600000000-123.sqlite.zst");
    let key = MIGRATIONS[0].1;
    fs::write(&old, b"old")?;
    store.db.execute(
        "INSERT OR REPLACE INTO kv VALUES(?1,?2)",
        rusqlite::params![key, old.to_string_lossy()],
    )?;
    store
        .db
        .execute_batch("CREATE TABLE history_pages(id INTEGER PRIMARY KEY)")?;
    assert_eq!(retire(&store)?, 0);
    snapshot(&store)?;
    if has_space(&store, 4)? {
        assert_eq!(retire(&store)?, 3);
        assert!(!old.exists());
        assert_eq!(
            store
                .db
                .query_row("SELECT value FROM kv WHERE key=?1", [key], |r| r
                    .get::<_, String>(0))?,
            "retired"
        );
        assert_eq!(retire(&store)?, 0);
    }
    Ok(())
}
