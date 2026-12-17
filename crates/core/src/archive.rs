//! Lossless history pages. Keep the original ids/timestamps indexed so nearest
//! observation lookups do not have to inflate a day of unrelated observations.
use crate::store::Store;
use anyhow::{Result, ensure};
use flate2::{Compression, read::ZlibDecoder, write::ZlibEncoder};
use rusqlite::{Connection, OptionalExtension, functions::FunctionFlags, params};
use std::io::{Read, Write};
const LIMIT: usize = 16 * 1024 * 1024;
const QUOTA:&str="CREATE TABLE IF NOT EXISTS quota_history(id INTEGER PRIMARY KEY,account_key TEXT NOT NULL,stamp INTEGER NOT NULL,payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS quota_history_account ON quota_history(account_key,stamp);
CREATE INDEX IF NOT EXISTS quota_history_account_id ON quota_history(account_key,id);
CREATE INDEX IF NOT EXISTS quota_history_stamp ON quota_history(stamp);";
const TIMELINE:&str="CREATE TABLE IF NOT EXISTS codex_account_timeline(id INTEGER PRIMARY KEY,source_id TEXT NOT NULL,stamp INTEGER NOT NULL,identity_key TEXT NOT NULL,kind TEXT NOT NULL,uncertain_from INTEGER);
CREATE INDEX IF NOT EXISTS codex_account_time ON codex_account_timeline(source_id,stamp,id);";

struct History {
    name: &'static str,
    key: &'static str,
    value: &'static str,
    limit: usize,
}
const TABLES: [History; 2] = [
    History {
        name: "quota_history",
        key: "account_key",
        value: "payload",
        limit: 256,
    },
    History {
        name: "codex_account_timeline",
        key: "source_id",
        value: "identity_key",
        limit: 512,
    },
];
fn inflate(data: &[u8]) -> Result<Vec<String>> {
    let mut raw = Vec::new();
    ZlibDecoder::new(data)
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut raw)?;
    ensure!(raw.len() <= LIMIT, "Oversized history page");
    Ok(serde_json::from_slice(&raw)?)
}
pub(crate) fn active(db: &Connection) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='history_pages')",
        [],
        |r| r.get(0),
    )?)
}
pub fn setup(db: &Connection) -> Result<()> {
    // One last-page cache per connection. Include compressed bytes in the key
    // because page IDs can be reused after a rollback or pruning.
    let cache = std::sync::Mutex::new((Vec::<u8>::new(), Vec::<String>::new()));
    db.create_scalar_function(
        "history_item",
        2,
        FunctionFlags::SQLITE_UTF8
            | FunctionFlags::SQLITE_DETERMINISTIC
            | FunctionFlags::SQLITE_INNOCUOUS,
        move |ctx| {
            let bytes = ctx.get_raw(0).as_blob()?;
            let mut cache = cache.lock().map_err(|_| rusqlite::Error::InvalidQuery)?;
            if cache.0 != bytes {
                *cache = (
                    bytes.to_vec(),
                    inflate(bytes).map_err(|e| rusqlite::Error::UserFunctionError(e.into()))?,
                );
            }
            cache
                .1
                .get(ctx.get::<usize>(1)?)
                .cloned()
                .ok_or(rusqlite::Error::InvalidQuery)
        },
    )?;
    if !active(db)? {
        db.execute_batch(QUOTA)?;
        db.execute_batch(TIMELINE)?;
    } else {
        let has_account_id_index: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name='archive_quota_account_id')",
            [],
            |r| r.get(0),
        )?;
        if !has_account_id_index {
            db.execute_batch(
                "CREATE INDEX IF NOT EXISTS archive_quota_account_id ON quota_history_rows(account_key,id);",
            )?;
        }
    }
    Ok(())
}

/// Approximate reclaimable interior B-tree slack (in bytes) produced by packing payloads/identities
/// into `history_pages` via in-place `UPDATE ... SET value=''`, which does not add pages to SQLite's freelist.
pub(crate) fn packed_slack_estimate(db: &Connection) -> Result<i64> {
    if !active(db)? {
        return Ok(0);
    }
    let quota_packed: i64 = db.query_row(
        "SELECT COUNT(*) FROM quota_history_rows WHERE page IS NOT NULL",
        [],
        |r| r.get(0),
    )?;
    let timeline_packed: i64 = db.query_row(
        "SELECT COUNT(*) FROM codex_account_timeline_rows WHERE page IS NOT NULL",
        [],
        |r| r.get(0),
    )?;
    Ok(quota_packed
        .saturating_mul(1500)
        .saturating_add(timeline_packed.saturating_mul(64)))
}

impl History {
    fn install(&self, db: &Connection) -> Result<()> {
        let Self {
            name: n,
            key: k,
            value: v,
            ..
        } = self;
        let (extra, insert, update) = if *n == "quota_history" {
            ("", "", "")
        } else {
            (
                ",kind,uncertain_from",
                ",NEW.kind,NEW.uncertain_from",
                ",kind=NEW.kind,uncertain_from=NEW.uncertain_from",
            )
        };
        // Old builds must fail opening their legacy indexes rather than read
        // compressed strings as raw JSON.
        db.execute_batch(&format!("ALTER TABLE {n} RENAME TO {n}_rows;
            ALTER TABLE {n}_rows ADD COLUMN page INTEGER;
            ALTER TABLE {n}_rows ADD COLUMN slot INTEGER;
            CREATE INDEX {n}_page ON {n}_rows(page) WHERE page IS NOT NULL;
            CREATE INDEX {n}_pending ON {n}_rows(stamp) WHERE page IS NULL;
            CREATE VIEW {n} AS SELECT id,{k},stamp,CASE WHEN page IS NULL THEN {v}
            ELSE history_item((SELECT bytes FROM history_pages WHERE id=page),slot) END AS {v}{extra} FROM {n}_rows;
            CREATE TRIGGER {n}_insert INSTEAD OF INSERT ON {n} BEGIN
            INSERT INTO {n}_rows(id,{k},stamp,{v}{extra}) VALUES(NEW.id,NEW.{k},NEW.stamp,NEW.{v}{insert}); END;
            CREATE TRIGGER {n}_delete INSTEAD OF DELETE ON {n} BEGIN DELETE FROM {n}_rows WHERE id=OLD.id; END;
            CREATE TRIGGER {n}_update INSTEAD OF UPDATE ON {n} BEGIN
            UPDATE {n}_rows SET {k}=NEW.{k},stamp=NEW.stamp,{v}=NEW.{v},page=NULL,slot=NULL{update} WHERE id=OLD.id; END;"))?;
        Ok(())
    }
    fn pack(&self, db: &Connection, before: i64) -> Result<bool> {
        let Self {
            name: n,
            key: k,
            value: v,
            limit,
        } = self;
        let first:Option<(String,i64)>=db.query_row(&format!("SELECT {k},stamp FROM {n}_rows WHERE page IS NULL AND stamp<?1 ORDER BY stamp LIMIT 1"),[before],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
        let Some((key, start)) = first else {
            return Ok(false);
        };
        let end = before.min((start.div_euclid(86400) + 1) * 86400);
        let rows=db.prepare_cached(&format!("SELECT id,{v} FROM {n}_rows WHERE {k}=?1 AND page IS NULL AND stamp>=?2 AND stamp<?3 ORDER BY stamp,id LIMIT ?4"))?
            .query_map(params![key,start,end,limit],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut values = rows.iter().map(|(_, s)| s.as_str()).collect::<Vec<_>>();
        let mut raw = serde_json::to_vec(&values)?;
        while raw.len() > LIMIT && values.len() > 1 {
            values.truncate(values.len() / 2);
            raw = serde_json::to_vec(&values)?
        }
        ensure!(
            !values.is_empty() && raw.len() <= LIMIT,
            "Invalid history page"
        );
        let mut writer = ZlibEncoder::new(Vec::new(), Compression::fast());
        writer.write_all(&raw)?;
        let packed = writer.finish()?;
        ensure!(inflate(&packed)? == values, "History verification failed");
        let tx = db.unchecked_transaction()?;
        tx.execute("INSERT INTO history_pages(bytes) VALUES(?1)", [packed])?;
        let page = tx.last_insert_rowid();
        {
            let mut update=tx.prepare_cached(&format!("UPDATE {n}_rows SET {v}='',page=?1,slot=?2 WHERE id=?3 AND page IS NULL AND {v}=?4 AND {k}=?5 AND stamp>=?6 AND stamp<?7"))?;
            for (slot, (id, s)) in rows.iter().take(values.len()).enumerate() {
                ensure!(
                    update.execute(params![page, slot, id, s, key, start, end])? == 1,
                    "Concurrent history change"
                );
            }
        }
        tx.commit()?;
        Ok(true)
    }
}
fn install(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    tx.execute_batch("CREATE TABLE history_pages(id INTEGER PRIMARY KEY,bytes BLOB NOT NULL);
    DROP INDEX IF EXISTS quota_history_account; DROP INDEX IF EXISTS quota_history_account_id; DROP INDEX IF EXISTS quota_history_stamp; DROP INDEX IF EXISTS codex_account_time;")?;
    for t in TABLES {
        t.install(&tx)?
    }
    tx.execute_batch(
        "CREATE INDEX archive_quota_account ON quota_history_rows(account_key,stamp);
    CREATE INDEX archive_quota_account_id ON quota_history_rows(account_key,id);
    CREATE INDEX archive_quota_stamp ON quota_history_rows(stamp);
    CREATE INDEX archive_codex_time ON codex_account_timeline_rows(source_id,stamp,id);",
    )?;
    tx.commit()?;
    Ok(())
}

pub fn restore(store: &Store) -> Result<()> {
    let db = &store.db;
    let tx = db.unchecked_transaction()?;
    if active(&tx)? {
        for t in TABLES {
            let History {
                name: n, value: v, ..
            } = t;
            tx.execute_batch(&format!("UPDATE {n}_rows SET {v}=history_item((SELECT bytes FROM history_pages WHERE id=page),slot) WHERE page IS NOT NULL;
            DROP VIEW {n};DROP INDEX {n}_page;DROP INDEX {n}_pending;
            ALTER TABLE {n}_rows DROP COLUMN page;ALTER TABLE {n}_rows DROP COLUMN slot;
            ALTER TABLE {n}_rows RENAME TO {n};"))?;
        }
        tx.execute_batch("DROP INDEX IF EXISTS archive_quota_account;DROP INDEX IF EXISTS archive_quota_account_id;DROP INDEX IF EXISTS archive_quota_stamp;DROP INDEX IF EXISTS archive_codex_time;DROP TABLE history_pages;")?;
        tx.execute_batch(QUOTA)?;
        tx.execute_batch(TIMELINE)?;
    }
    tx.execute(
        "INSERT OR REPLACE INTO kv VALUES('storage.archive','off')",
        [],
    )?;
    tx.commit()?;
    Ok(())
}
pub fn pack(store: &Store) -> Result<()> {
    let db = &store.db;
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM kv WHERE key='storage.archive' AND value='off')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(());
    }
    let before = crate::models::now() - 172800;
    if !active(db)? {
        if !db.query_row("SELECT EXISTS(SELECT 1 FROM quota_history WHERE stamp<?1 LIMIT 1 OFFSET 4095) OR EXISTS(SELECT 1 FROM codex_account_timeline WHERE stamp<?1 LIMIT 1 OFFSET 8191)",[before],|r|r.get::<_,bool>(0))?{return Ok(())}
        crate::storage::snapshot(store)?;
        install(db)?;
    }
    for t in TABLES {
        while t.pack(db, before)? {
            crate::operations::check()?;
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
    }
    db.execute("DELETE FROM history_pages WHERE NOT EXISTS(SELECT 1 FROM quota_history_rows WHERE page=history_pages.id) AND NOT EXISTS(SELECT 1 FROM codex_account_timeline_rows WHERE page=history_pages.id)",[])?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn production_migration_keeps_hot_and_cold_rows() -> Result<()> {
        let d = tempfile::tempdir()?;
        let store = Store::open(d.path())?;
        let db = &store.db;
        let now = crate::models::now();
        db.execute(
            "WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5000)
            INSERT INTO quota_history SELECT i,'key'||(i%3),?1+i/2,'payload-'||i FROM n",
            [now - 300000],
        )?;
        db.execute(
            "INSERT INTO quota_history VALUES(5001,'key',?1,'recent')",
            [now],
        )?;
        pack(&store)?;
        assert!(active(db)?);
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM quota_history_rows WHERE page IS NULL",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            1
        );
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM quota_history WHERE payload='payload-'||id",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            5000
        );
        db.execute("DELETE FROM quota_history WHERE id<=25", [])?;
        db.execute("UPDATE quota_history SET payload='edited' WHERE id=30", [])?;
        restore(&store)?;
        assert_eq!(
            db.query_row("SELECT count(*) FROM quota_history", [], |r| r
                .get::<_, i64>(0))?,
            4976
        );
        assert_eq!(
            db.query_row("SELECT payload FROM quota_history WHERE id=30", [], |r| {
                r.get::<_, String>(0)
            })?,
            "edited"
        );
        Ok(())
    }
    #[test]
    fn migration_roundtrip() -> Result<()> {
        let d = tempfile::tempdir()?;
        let store = Store::open(d.path())?;
        let db = &store.db;
        db.execute_batch(
            "INSERT INTO quota_history VALUES(4,'a',100,'原始数据');
          INSERT INTO codex_account_timeline VALUES(7,'s',200,'user','switch',50);",
        )?;
        install(db)?;
        for t in TABLES {
            assert!(t.pack(db, 500)?)
        }
        let reader = Store::open(d.path())?;
        for pass in 0..2 {
            assert_eq!(
                reader
                    .db
                    .query_row("SELECT payload FROM quota_history WHERE id=4", [], |r| {
                        r.get::<_, String>(0)
                    })?,
                "原始数据"
            );
            assert_eq!(
                db.query_row(
                    "SELECT identity_key FROM codex_account_timeline WHERE uncertain_from=50",
                    [],
                    |r| r.get::<_, String>(0)
                )?,
                "user"
            );
            if pass == 0 {
                db.execute(
                    "INSERT INTO quota_history(account_key,stamp,payload) VALUES('a',100,'late')",
                    [],
                )?;
                assert_eq!(
                    db.query_row("SELECT MAX(id) FROM quota_history", [], |r| r
                        .get::<_, i64>(0))?,
                    5
                );
                restore(&store)?;
            }
        }
        Ok(())
    }
    #[test]
    fn quota_history_replay_uses_account_id_index_before_and_after_archive() -> Result<()> {
        let d = tempfile::tempdir()?;
        let store = Store::open(d.path())?;
        let db = &store.db;
        let query = "EXPLAIN QUERY PLAN SELECT id,payload FROM quota_history WHERE account_key=?1 AND stamp>=?2 AND id>?3 AND id<=?4 AND stamp<=?5 ORDER BY id LIMIT 512";
        let plan_text = |conn: &Connection| -> Result<String> {
            let mut stmt = conn.prepare(query)?;
            let lines: Vec<String> = stmt
                .query_map(params!["a", 0i64, 0i64, 100i64, 1000i64], |r| {
                    r.get::<_, String>(3)
                })?
                .collect::<rusqlite::Result<_>>()?;
            Ok(lines.join("\n"))
        };
        let before = plan_text(db)?;
        assert!(
            before.contains("quota_history_account_id"),
            "expected quota_history_account_id index before archive, got: {before}"
        );
        assert!(
            !before.contains("USE TEMP B-TREE FOR ORDER BY"),
            "unexpected temp sort before archive: {before}"
        );
        install(db)?;
        let archived = plan_text(db)?;
        assert!(
            archived.contains("archive_quota_account_id"),
            "expected archive_quota_account_id index when archived, got: {archived}"
        );
        assert!(
            !archived.contains("USE TEMP B-TREE FOR ORDER BY"),
            "unexpected temp sort when archived: {archived}"
        );
        // Simulate an already-archived database upgraded before archive_quota_account_id existed.
        db.execute("DROP INDEX archive_quota_account_id", [])?;
        let reopened = Store::open(d.path())?;
        let upgraded = plan_text(&reopened.db)?;
        assert!(
            upgraded.contains("archive_quota_account_id"),
            "expected setup() to backfill archive_quota_account_id on upgraded archived DB, got: {upgraded}"
        );
        restore(&reopened)?;
        let restored = plan_text(&reopened.db)?;
        assert!(
            restored.contains("quota_history_account_id"),
            "expected quota_history_account_id after restore, got: {restored}"
        );
        Ok(())
    }
}
