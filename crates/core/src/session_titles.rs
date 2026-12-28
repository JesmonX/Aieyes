//! Bounded, read-only session title extraction for live sessions.
//!
//! Only explicit session title fields (such as user-renamed titles, AI-generated
//! titles, or native database title columns) are read. Raw message bodies,
//! tool outputs, and credentials are never inspected here.
use crate::{
    models::Source,
    session_events,
    sessions::{LiveSession, Snapshot, database_fingerprint},
    store::expand,
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const MAX_TITLE_CHARS: usize = 160;
const MAX_INDEX_BYTES: u64 = 16 * 1024 * 1024;
const MAX_JSON_BYTES: u64 = 1024 * 1024;
const MAX_HEAD_SCAN_BYTES: u64 = 256 * 1024;
const MAX_HEAD_SCAN_LINES: usize = 64;
const MAX_CACHE_ENTRIES: usize = 512;

/// Normalize a raw title into a single bounded display line.
/// Returns `None` when the text is empty or contains only whitespace/control characters.
pub(crate) fn normalize(raw: &str) -> Option<String> {
    let mut cleaned = String::with_capacity(raw.len().min(MAX_TITLE_CHARS * 4));
    let mut prev_space = true;
    for ch in raw.chars() {
        if matches!(ch, '\r' | '\n' | '\t') || ch.is_whitespace() {
            if !prev_space {
                cleaned.push(' ');
                prev_space = true;
            }
        } else if !ch.is_control() {
            cleaned.push(ch);
            prev_space = false;
        }
    }
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut chars = trimmed.chars();
    let count = chars.by_ref().take(MAX_TITLE_CHARS + 1).count();
    if count <= MAX_TITLE_CHARS {
        return Some(trimmed.to_owned());
    }
    let prefix: String = trimmed.chars().take(MAX_TITLE_CHARS - 1).collect();
    let prefix = prefix.trim_end();
    if prefix.is_empty() {
        None
    } else {
        Some(format!("{prefix}…"))
    }
}

fn file_fingerprint(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    #[cfg(unix)]
    let id = {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", meta.dev(), meta.ino())
    };
    #[cfg(not(unix))]
    let id = String::new();
    Some(format!("{id}:{}:{modified}", meta.len()))
}

fn table_columns(db: &Connection, table: &str) -> HashSet<String> {
    let Ok(mut stmt) = db.prepare(&format!("PRAGMA table_info({table})")) else {
        return HashSet::new();
    };
    stmt.query_map([], |r| r.get::<_, String>(1))
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .collect()
}

fn read_json_bounded(path: &Path, limit: u64) -> Option<Value> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > limit {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > limit {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

/// Find the highest-numbered `state_<N>.sqlite` in a Codex home directory.
fn codex_state_db(root: &Path) -> Option<PathBuf> {
    let mut best: Option<(u64, PathBuf)> = None;
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Some(rest) = name
                .strip_prefix("state_")
                .and_then(|s| s.strip_suffix(".sqlite"))
            else {
                continue;
            };
            if let Ok(version) = rest.parse::<u64>()
                && path.is_file()
                && best.as_ref().is_none_or(|(v, _)| version > *v)
            {
                best = Some((version, path));
            }
        }
    }
    best.map(|(_, path)| path)
        .or_else(|| Some(root.join("state_5.sqlite")).filter(|p| p.is_file()))
}

fn codex_root(source: &Source) -> PathBuf {
    let root = expand(&crate::codex_auth::home_path(&source.path));
    if root.is_file() {
        root.parent().unwrap_or(&root).to_owned()
    } else {
        root
    }
}

fn agy_summary_db(source: &Source) -> Option<PathBuf> {
    let raw = expand(&source.path);
    let root = if raw.is_file() || raw.file_name().is_some_and(|n| n == "conversations") {
        raw.parent()?.to_owned()
    } else {
        raw
    };
    let db = root.join("conversation_summaries.db");
    db.is_file().then_some(db)
}

type SqliteTitleMap = HashMap<String, (Option<String>, Option<String>)>;

#[derive(Default)]
pub(crate) struct SessionTitleReader {
    /// Fingerprint + per-session lookup cache for SQLite databases.
    /// Stores `(primary_name, fallback_title)` where `primary_name` is an explicit
    /// or AI-generated name (e.g. Codex `threads.name`) and `fallback_title` is a
    /// secondary title column (e.g. Codex `threads.title`).
    sqlite_cache: HashMap<PathBuf, (String, SqliteTitleMap)>,
    /// Fingerprint + map of `id -> thread_name` for Codex `session_index.jsonl`.
    codex_index: HashMap<PathBuf, (String, HashMap<String, String>)>,
    /// Fingerprint + map of `sessionId -> title` for Claude `sessions-index.json`.
    claude_index: HashMap<PathBuf, (String, HashMap<String, String>)>,
    /// Fingerprint + single-file title cache (Kiro JSON, Kimi state.json, JSONL head scan, etc.).
    file_cache: HashMap<PathBuf, (String, Option<String>)>,
}

impl SessionTitleReader {
    pub(crate) fn enrich(&mut self, snapshot: &mut Snapshot, sources: &[Source]) {
        let local_sources: HashMap<&str, &Source> = sources
            .iter()
            .filter(|s| s.host_id.is_none())
            .map(|s| (s.id.as_str(), s))
            .collect();
        if local_sources.is_empty() {
            return;
        }
        for session in snapshot
            .sessions
            .iter_mut()
            .chain(snapshot.settled_sessions.iter_mut())
        {
            if session.machine_id != "local" || session.native_session.is_empty() {
                continue;
            }
            let Some(source) = local_sources.get(session.source_id.as_str()).copied() else {
                continue;
            };
            if let Some(title) = self.resolve(source, session) {
                session.title = Some(title);
            }
        }
        self.prune();
    }

    fn prune(&mut self) {
        if self.sqlite_cache.len() > MAX_CACHE_ENTRIES {
            self.sqlite_cache.clear();
        }
        if self.codex_index.len() > MAX_CACHE_ENTRIES {
            self.codex_index.clear();
        }
        if self.claude_index.len() > MAX_CACHE_ENTRIES {
            self.claude_index.clear();
        }
        if self.file_cache.len() > MAX_CACHE_ENTRIES {
            self.file_cache.clear();
        }
    }

    fn resolve(&mut self, source: &Source, session: &LiveSession) -> Option<String> {
        let native = session.native_session.as_str();
        match source.provider.as_str() {
            "codex" | "chatgpt-work" => self.codex_title(source, native),
            "antigravity" => self.agy_title(source, native),
            "opencode" | "kilo" => {
                if let Some(db) = crate::opencode::database(&source.path) {
                    self.opencode_title(&db, native)
                } else {
                    self.task_manifest_title(&source.provider, &source.path, native)
                }
            }
            "zcode" => {
                let db = crate::zcode::database(&source.path)?;
                self.zcode_title(&db, native)
            }
            "workbuddy" => {
                let db = crate::sessions::workbuddy_database(&source.path)?;
                self.workbuddy_title(&db, native)
            }
            "qoder" | "qoder-cn" => {
                if let Some(db) = crate::qoder_desktop::database(&source.path) {
                    return self.qoder_desktop_title(&db, native);
                }
                if session.title.is_some() {
                    return None;
                }
                self.jsonl_head_fallback(&source.provider, session)
            }
            "claude" => {
                if session.title.is_some() {
                    return None;
                }
                self.claude_index_title(session)
                    .or_else(|| self.jsonl_head_fallback("claude", session))
            }
            "pi" | "omp" => {
                if session.title.is_some() {
                    return None;
                }
                self.jsonl_head_fallback(&source.provider, session)
            }
            "kiro" => self.kiro_title(source, native),
            "kimi" => {
                if session.title.is_some() {
                    return None;
                }
                self.kimi_title(session)
            }
            "cline" => {
                if let Some(db) = crate::sessions::cline_database(&source.path) {
                    return self.cline_db_title(&db, native);
                }
                self.task_manifest_title("cline", &source.path, native)
            }
            "roo" => self.task_manifest_title("roo", &source.path, native),
            "codebuddy" => {
                if let Some(root) = crate::codebuddy_ide::directory(&source.path) {
                    return self.codebuddy_ide_title(&root, native);
                }
                if session.title.is_some() {
                    return None;
                }
                self.jsonl_head_fallback("codebuddy", session)
            }
            "trae" | "trae-cn" => self.trae_title(source, native),
            _ => None,
        }
    }

    fn sqlite_lookup<F>(
        &mut self,
        db_path: &Path,
        session_id: &str,
        query: F,
    ) -> (Option<String>, Option<String>)
    where
        F: FnOnce(&Connection, &str) -> (Option<String>, Option<String>),
    {
        let fp = database_fingerprint(db_path);
        let entry = self
            .sqlite_cache
            .entry(db_path.to_path_buf())
            .or_insert_with(|| (fp.clone(), HashMap::new()));
        if entry.0 != fp {
            entry.0 = fp;
            entry.1.clear();
        }
        if let Some(cached) = entry.1.get(session_id) {
            return cached.clone();
        }
        let value = crate::sqlite_ro::open_ro(db_path)
            .ok()
            .map(|db| query(&db, session_id))
            .unwrap_or((None, None));
        if entry.1.len() < 1024 {
            entry.1.insert(session_id.to_owned(), value.clone());
        }
        value
    }

    fn codex_title(&mut self, source: &Source, thread_id: &str) -> Option<String> {
        let root = codex_root(source);
        let (db_name, db_title) = codex_state_db(&root)
            .map(|db_path| {
                self.sqlite_lookup(&db_path, thread_id, |db, id| {
                    let cols = table_columns(db, "threads");
                    if !cols.contains("id") {
                        return (None, None);
                    }
                    let name_expr = if cols.contains("name") {
                        "name"
                    } else {
                        "NULL"
                    };
                    let title_expr = if cols.contains("title") {
                        "title"
                    } else {
                        "NULL"
                    };
                    if name_expr == "NULL" && title_expr == "NULL" {
                        return (None, None);
                    }
                    db.query_row(
                        &format!("SELECT {name_expr},{title_expr} FROM threads WHERE id=?1"),
                        [id],
                        |r| {
                            Ok((
                                r.get::<_, Option<String>>(0)?
                                    .as_deref()
                                    .and_then(normalize),
                                r.get::<_, Option<String>>(1)?
                                    .as_deref()
                                    .and_then(normalize),
                            ))
                        },
                    )
                    .optional()
                    .ok()
                    .flatten()
                    .unwrap_or((None, None))
                })
            })
            .unwrap_or((None, None));
        let index_name = self.codex_index_title(&root.join("session_index.jsonl"), thread_id);
        db_name.or(index_name).or(db_title)
    }

    fn codex_index_title(&mut self, index_path: &Path, thread_id: &str) -> Option<String> {
        let fp = file_fingerprint(index_path)?;
        let entry = self
            .codex_index
            .entry(index_path.to_path_buf())
            .or_insert_with(|| (String::new(), HashMap::new()));
        if entry.0 != fp {
            entry.0 = fp;
            entry.1.clear();
            if let Ok(meta) = fs::metadata(index_path)
                && meta.len() <= MAX_INDEX_BYTES
                && let Ok(file) = File::open(index_path)
            {
                let mut reader = BufReader::new(file);
                let mut line = String::new();
                loop {
                    line.clear();
                    let Ok(n) = reader.by_ref().take(65536).read_line(&mut line) else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    if let Ok(v) = serde_json::from_str::<Value>(&line)
                        && let Some(id) = v["id"].as_str().filter(|s| !s.is_empty())
                        && let Some(name) = v["thread_name"].as_str().and_then(normalize)
                    {
                        entry.1.insert(id.to_owned(), name);
                    }
                }
            }
        }
        entry.1.get(thread_id).cloned()
    }

    fn agy_title(&mut self, source: &Source, conversation_id: &str) -> Option<String> {
        let db_path = agy_summary_db(source)?;
        self.sqlite_lookup(&db_path, conversation_id, |db, id| {
            let cols = table_columns(db, "conversation_summaries");
            if !cols.contains("conversation_id") || !cols.contains("title") {
                return (None, None);
            }
            let title = db
                .query_row(
                    "SELECT title FROM conversation_summaries WHERE conversation_id=?1",
                    [id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()
                .ok()
                .flatten()
                .flatten()
                .as_deref()
                .and_then(normalize);
            (title, None)
        })
        .0
    }

    fn opencode_title(&mut self, db_path: &Path, session_id: &str) -> Option<String> {
        self.sqlite_lookup(db_path, session_id, |db, id| {
            for table in ["session_v2", "session"] {
                let cols = table_columns(db, table);
                if !cols.contains("id") || !cols.contains("title") {
                    continue;
                }
                if let Ok(Some(Some(raw))) = db
                    .query_row(
                        &format!("SELECT title FROM {table} WHERE id=?1"),
                        [id],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()
                    && let Some(title) = normalize(&raw)
                {
                    return (Some(title), None);
                }
            }
            (None, None)
        })
        .0
    }

    fn zcode_title(&mut self, db_path: &Path, session_id: &str) -> Option<String> {
        self.sqlite_lookup(db_path, session_id, |db, id| {
            let cols = table_columns(db, "session");
            if !cols.contains("id") || !cols.contains("title") {
                return (None, None);
            }
            let title = db
                .query_row("SELECT title FROM session WHERE id=?1", [id], |r| {
                    r.get::<_, Option<String>>(0)
                })
                .optional()
                .ok()
                .flatten()
                .flatten()
                .as_deref()
                .and_then(normalize);
            (title, None)
        })
        .0
    }

    fn workbuddy_title(&mut self, db_path: &Path, session_id: &str) -> Option<String> {
        self.sqlite_lookup(db_path, session_id, |db, id| {
            let cols = table_columns(db, "sessions");
            if !cols.contains("id") {
                return (None, None);
            }
            let custom = if cols.contains("custom_title") {
                "custom_title"
            } else {
                "NULL"
            };
            let title = if cols.contains("title") {
                "title"
            } else {
                "NULL"
            };
            if custom == "NULL" && title == "NULL" {
                return (None, None);
            }
            let row = db
                .query_row(
                    &format!("SELECT {custom},{title} FROM sessions WHERE id=?1"),
                    [id],
                    |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?
                                .as_deref()
                                .and_then(normalize),
                            r.get::<_, Option<String>>(1)?
                                .as_deref()
                                .and_then(normalize),
                        ))
                    },
                )
                .optional()
                .ok()
                .flatten()
                .unwrap_or((None, None));
            (row.0.or(row.1), None)
        })
        .0
    }

    fn qoder_desktop_title(&mut self, db_path: &Path, session_id: &str) -> Option<String> {
        self.sqlite_lookup(db_path, session_id, |db, id| {
            let cols = table_columns(db, "chat_sessions");
            if !cols.contains("session_id") || !cols.contains("title") {
                return (None, None);
            }
            let filter = if cols.contains("deleted_at") {
                " AND deleted_at IS NULL"
            } else {
                ""
            };
            let title = db
                .query_row(
                    &format!("SELECT title FROM chat_sessions WHERE session_id=?1{filter}"),
                    [id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()
                .ok()
                .flatten()
                .flatten()
                .as_deref()
                .and_then(normalize);
            (title, None)
        })
        .0
    }

    fn cline_db_title(&mut self, db_path: &Path, session_id: &str) -> Option<String> {
        self.sqlite_lookup(db_path, session_id, |db, id| {
            let cols = table_columns(db, "sessions");
            if !cols.contains("session_id") || !cols.contains("title") {
                return (None, None);
            }
            let title = db
                .query_row(
                    "SELECT title FROM sessions WHERE session_id=?1",
                    [id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()
                .ok()
                .flatten()
                .flatten()
                .as_deref()
                .and_then(normalize);
            (title, None)
        })
        .0
    }

    fn cached_file_title<F>(&mut self, path: &Path, read: F) -> Option<String>
    where
        F: FnOnce(&Path) -> Option<String>,
    {
        let fp = file_fingerprint(path)?;
        if let Some((saved_fp, title)) = self.file_cache.get(path)
            && *saved_fp == fp
        {
            return title.clone();
        }
        let title = read(path);
        self.file_cache
            .insert(path.to_path_buf(), (fp, title.clone()));
        title
    }

    fn kiro_title(&mut self, source: &Source, session_id: &str) -> Option<String> {
        if session_id.contains('/') || session_id.contains('\\') || session_id.contains("..") {
            return None;
        }
        let root = crate::native_sessions::kiro::directory(&source.path)?;
        let v2 = root.join("cli").join(format!("{session_id}.json"));
        if v2.is_file() {
            return self.cached_file_title(&v2, |p| {
                read_json_bounded(p, MAX_JSON_BYTES)?["title"]
                    .as_str()
                    .and_then(normalize)
            });
        }
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten().take(256) {
                if entry.file_name() == "cli" || !entry.file_type().is_ok_and(|t| t.is_dir()) {
                    continue;
                }
                let candidate = entry.path().join(session_id).join("session.json");
                if candidate.is_file() {
                    return self.cached_file_title(&candidate, |p| {
                        read_json_bounded(p, MAX_JSON_BYTES)?["title"]
                            .as_str()
                            .and_then(normalize)
                    });
                }
            }
        }
        None
    }

    fn kimi_title(&mut self, session: &LiveSession) -> Option<String> {
        let log = session
            .log_paths
            .first()
            .map(Path::new)
            .filter(|p| !p.as_os_str().is_empty())
            .or_else(|| (!session.path.is_empty()).then(|| Path::new(&session.path)))?;
        let dir = log.ancestors().find(|p| {
            p.file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("session_"))
        })?;
        for name in ["state.json", "metadata.json"] {
            let candidate = dir.join(name);
            if candidate.is_file()
                && let Some(title) = self.cached_file_title(&candidate, |p| {
                    let v = read_json_bounded(p, MAX_JSON_BYTES)?;
                    ["title", "name"]
                        .iter()
                        .find_map(|k| v[*k].as_str().and_then(normalize))
                })
            {
                return Some(title);
            }
        }
        None
    }

    fn codebuddy_ide_title(&mut self, root: &Path, native_session: &str) -> Option<String> {
        let id = native_session
            .strip_prefix("ide:")
            .unwrap_or(native_session);
        if id.is_empty() || id.contains('/') || id.contains('\\') || id.contains("..") {
            return None;
        }
        let files = crate::codebuddy_ide::files(root).ok()?;
        let path = files.into_iter().find(|p| {
            p.parent()
                .and_then(Path::file_name)
                .and_then(|s| s.to_str())
                == Some(id)
        })?;
        self.cached_file_title(&path, |p| {
            let v = read_json_bounded(p, MAX_JSON_BYTES)?;
            ["title", "name"]
                .iter()
                .find_map(|k| v[*k].as_str().and_then(normalize))
        })
    }

    fn task_manifest_title(
        &mut self,
        provider: &str,
        source_path: &str,
        session_id: &str,
    ) -> Option<String> {
        if session_id.is_empty()
            || session_id.contains('/')
            || session_id.contains('\\')
            || session_id.contains("..")
        {
            return None;
        }
        let root = expand(source_path);
        let candidates = if provider == "cline" {
            vec![
                root.join("sessions").join(format!("{session_id}.json")),
                root.join("tasks")
                    .join(session_id)
                    .join("history_item.json"),
            ]
        } else {
            vec![
                root.join("tasks")
                    .join(session_id)
                    .join("history_item.json"),
            ]
        };
        for path in candidates {
            if path.is_file()
                && let Some(title) = self.cached_file_title(&path, |p| {
                    let v = read_json_bounded(p, MAX_JSON_BYTES)?;
                    ["title", "name"]
                        .iter()
                        .find_map(|k| v[*k].as_str().and_then(normalize))
                })
            {
                return Some(title);
            }
        }
        None
    }

    fn trae_title(&mut self, source: &Source, session_id: &str) -> Option<String> {
        if session_id.is_empty()
            || session_id.contains('/')
            || session_id.contains('\\')
            || session_id.contains("..")
        {
            return None;
        }
        let dir = crate::native_sessions::trae_directory(&source.path)?;
        let candidate = dir.join(format!("{session_id}.json"));
        if !candidate.is_file() {
            return None;
        }
        self.cached_file_title(&candidate, |p| {
            let v = read_json_bounded(p, MAX_JSON_BYTES)?;
            ["title", "name"]
                .iter()
                .find_map(|k| v[*k].as_str().and_then(normalize))
        })
    }

    fn claude_index_title(&mut self, session: &LiveSession) -> Option<String> {
        let transcript = session
            .log_paths
            .first()
            .map(Path::new)
            .or_else(|| (!session.path.is_empty()).then(|| Path::new(&session.path)))?;
        let index_path = transcript.parent()?.join("sessions-index.json");
        let fp = file_fingerprint(&index_path)?;
        let entry = self
            .claude_index
            .entry(index_path.clone())
            .or_insert_with(|| (String::new(), HashMap::new()));
        if entry.0 != fp {
            entry.0 = fp;
            entry.1.clear();
            if let Some(v) = read_json_bounded(&index_path, MAX_INDEX_BYTES)
                && let Some(items) = v["entries"].as_array()
            {
                for item in items {
                    let Some(id) = item["sessionId"].as_str().filter(|s| !s.is_empty()) else {
                        continue;
                    };
                    let title = ["customTitle", "aiTitle", "title", "summary"]
                        .iter()
                        .find_map(|k| item[*k].as_str().and_then(normalize));
                    if let Some(title) = title {
                        entry.1.insert(id.to_owned(), title);
                    }
                }
            }
        }
        entry.1.get(&session.native_session).cloned()
    }

    /// Cold-tail reads start at `len - 256 KiB` for large JSONL transcripts,
    /// which can miss an `ai-title` or `session_info` written near the start.
    /// Bounded head scan recovers it once per file revision.
    fn jsonl_head_fallback(&mut self, provider: &str, session: &LiveSession) -> Option<String> {
        let path = session
            .log_paths
            .first()
            .map(Path::new)
            .filter(|p| p.is_file())
            .or_else(|| {
                (!session.path.is_empty())
                    .then(|| Path::new(&session.path))
                    .filter(|p| p.is_file())
            })?;
        // Small transcripts were already read from byte 0 by `read_file`.
        if fs::metadata(path).ok()?.len() <= 262_144 {
            return None;
        }
        let provider = provider.to_owned();
        self.cached_file_title(path, move |p| {
            let file = File::open(p).ok()?;
            let mut reader = BufReader::new(file);
            let mut consumed = 0u64;
            let mut best: Option<(u8, String)> = None;
            for _ in 0..MAX_HEAD_SCAN_LINES {
                if consumed >= MAX_HEAD_SCAN_BYTES {
                    break;
                }
                let remaining = MAX_HEAD_SCAN_BYTES - consumed;
                let value = match crate::jsonl::read_line(
                    &mut reader,
                    crate::jsonl::Mode::Session,
                    &provider,
                    Some(remaining),
                    None,
                ) {
                    Ok(crate::jsonl::LineRecord::Complete {
                        bytes,
                        parsed: Ok(v),
                    }) => {
                        consumed += bytes;
                        v
                    }
                    Ok(crate::jsonl::LineRecord::Complete { bytes, .. }) => {
                        consumed += bytes;
                        continue;
                    }
                    _ => break,
                };
                let events: Vec<_> = match provider.as_str() {
                    "pi" | "omp" => session_events::pi(&value),
                    "codebuddy" => session_events::native("codebuddy", &value)
                        .into_iter()
                        .collect(),
                    "qoder" | "qoder-cn" => session_events::qoder(&value),
                    _ => session_events::claude(&value),
                };
                for event in events {
                    if !event.title.is_empty()
                        && best
                            .as_ref()
                            .is_none_or(|(prio, _)| event.title_priority >= *prio)
                        && let Some(clean) = normalize(&event.title)
                    {
                        best = Some((event.title_priority, clean));
                    }
                }
            }
            best.map(|(_, t)| t)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Phase;
    use serde_json::json;

    #[test]
    fn normalize_collapses_whitespace_strips_controls_and_truncates() {
        assert_eq!(normalize("   \n\t  "), None);
        assert_eq!(
            normalize("  Fix \x07session\n  title\tdisplay  "),
            Some("Fix session title display".into())
        );
        let long = "a".repeat(200);
        let out = normalize(&long).unwrap();
        assert_eq!(out.chars().count(), MAX_TITLE_CHARS);
        assert!(out.ends_with('…'));
    }

    #[test]
    fn codex_prefers_name_then_session_index_then_title() {
        let tmp = tempfile::tempdir().unwrap();
        let db = Connection::open(tmp.path().join("state_5.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE threads(id TEXT, name TEXT, title TEXT);
             INSERT INTO threads VALUES('t1','Explicit Name','Long First Prompt');
             INSERT INTO threads VALUES('t2',NULL,'Fallback Title');
             INSERT INTO threads VALUES('t3',NULL,'');",
        )
        .unwrap();
        fs::write(
            tmp.path().join("session_index.jsonl"),
            format!(
                "{}\n{}\n",
                json!({"id":"t2","thread_name":"Old Name"}),
                json!({"id":"t2","thread_name":"Renamed In Index"}),
            ),
        )
        .unwrap();
        let source = Source {
            id: "s1".into(),
            provider: "codex".into(),
            path: tmp.path().to_string_lossy().into_owned(),
            ..Default::default()
        };
        let mut reader = SessionTitleReader::default();
        assert_eq!(
            reader.codex_title(&source, "t1").as_deref(),
            Some("Explicit Name")
        );
        assert_eq!(
            reader.codex_title(&source, "t2").as_deref(),
            Some("Renamed In Index")
        );
        assert_eq!(reader.codex_title(&source, "t3"), None);
        // Falls back to threads.title when neither name nor session_index has an entry.
        db.execute(
            "INSERT INTO threads VALUES('t4',NULL,'Thread Title Only')",
            [],
        )
        .unwrap();
        let mut fresh = SessionTitleReader::default();
        assert_eq!(
            fresh.codex_title(&source, "t4").as_deref(),
            Some("Thread Title Only")
        );
    }

    #[test]
    fn antigravity_opencode_zcode_workbuddy_qoder_and_kiro_titles_resolve() {
        let tmp = tempfile::tempdir().unwrap();

        // Antigravity
        let agy_dir = tmp.path().join("agy");
        fs::create_dir_all(&agy_dir).unwrap();
        let db = Connection::open(agy_dir.join("conversation_summaries.db")).unwrap();
        db.execute_batch(
            "CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT);
             INSERT INTO conversation_summaries VALUES('c1','AGY Session Title');",
        )
        .unwrap();

        // OpenCode
        let oc_dir = tmp.path().join("opencode");
        fs::create_dir_all(&oc_dir).unwrap();
        let db = Connection::open(oc_dir.join("opencode.db")).unwrap();
        db.execute_batch(
            "CREATE TABLE session_v2(id TEXT, title TEXT);
             INSERT INTO session_v2 VALUES('oc1','OpenCode Task');",
        )
        .unwrap();

        // ZCode
        let zc_dir = tmp.path().join("zcode/cli/db");
        fs::create_dir_all(&zc_dir).unwrap();
        let db = Connection::open(zc_dir.join("db.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE session(id TEXT, title TEXT);
             INSERT INTO session VALUES('zc1','ZCode Session');",
        )
        .unwrap();

        // WorkBuddy
        let wb_dir = tmp.path().join("workbuddy");
        fs::create_dir_all(&wb_dir).unwrap();
        let db = Connection::open(wb_dir.join("workbuddy.db")).unwrap();
        db.execute_batch(
            "CREATE TABLE sessions(id TEXT, title TEXT, custom_title TEXT);
             INSERT INTO sessions VALUES('wb1','Default Title','Custom WB Title');
             INSERT INTO sessions VALUES('wb2','Auto WB Title',NULL);",
        )
        .unwrap();

        // Qoder Desktop
        let qd_dir = tmp.path().join("qoder-desktop");
        fs::create_dir_all(&qd_dir).unwrap();
        let db = Connection::open(qd_dir.join("main.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE chat_sessions(session_id TEXT, title TEXT, deleted_at INTEGER);
             INSERT INTO chat_sessions VALUES('qd1','Qoder Desktop Chat',NULL);",
        )
        .unwrap();

        // Kiro V2 & V3
        let kiro_dir = tmp.path().join("kiro/sessions");
        fs::create_dir_all(kiro_dir.join("cli")).unwrap();
        fs::create_dir_all(kiro_dir.join("ws1/sess_v3")).unwrap();
        fs::write(
            kiro_dir.join("cli/v2id.json"),
            json!({"session_id":"v2id","title":"Kiro V2 Title"}).to_string(),
        )
        .unwrap();
        fs::write(
            kiro_dir.join("ws1/sess_v3/session.json"),
            json!({"id":"sess_v3","title":"Kiro V3 Title"}).to_string(),
        )
        .unwrap();

        let sources = vec![
            Source {
                id: "agy".into(),
                provider: "antigravity".into(),
                path: agy_dir.to_string_lossy().into(),
                ..Default::default()
            },
            Source {
                id: "oc".into(),
                provider: "opencode".into(),
                path: oc_dir.to_string_lossy().into(),
                ..Default::default()
            },
            Source {
                id: "zc".into(),
                provider: "zcode".into(),
                path: tmp.path().join("zcode").to_string_lossy().into(),
                ..Default::default()
            },
            Source {
                id: "wb".into(),
                provider: "workbuddy".into(),
                path: wb_dir.to_string_lossy().into(),
                ..Default::default()
            },
            Source {
                id: "qd".into(),
                provider: "qoder".into(),
                path: qd_dir.to_string_lossy().into(),
                ..Default::default()
            },
            Source {
                id: "kr".into(),
                provider: "kiro".into(),
                path: tmp.path().join("kiro").to_string_lossy().into(),
                ..Default::default()
            },
        ];
        let mut snapshot = Snapshot {
            sessions: vec![
                LiveSession {
                    id: "1".into(),
                    source_id: "agy".into(),
                    provider: "antigravity".into(),
                    machine_id: "local".into(),
                    native_session: "c1".into(),
                    phase: Phase::Working,
                    ..Default::default()
                },
                LiveSession {
                    id: "2".into(),
                    source_id: "oc".into(),
                    provider: "opencode".into(),
                    machine_id: "local".into(),
                    native_session: "oc1".into(),
                    phase: Phase::Working,
                    ..Default::default()
                },
                LiveSession {
                    id: "3".into(),
                    source_id: "zc".into(),
                    provider: "zcode".into(),
                    machine_id: "local".into(),
                    native_session: "zc1".into(),
                    phase: Phase::Working,
                    ..Default::default()
                },
                LiveSession {
                    id: "4".into(),
                    source_id: "wb".into(),
                    provider: "workbuddy".into(),
                    machine_id: "local".into(),
                    native_session: "wb1".into(),
                    phase: Phase::Working,
                    ..Default::default()
                },
                LiveSession {
                    id: "5".into(),
                    source_id: "wb".into(),
                    provider: "workbuddy".into(),
                    machine_id: "local".into(),
                    native_session: "wb2".into(),
                    phase: Phase::Working,
                    ..Default::default()
                },
                LiveSession {
                    id: "6".into(),
                    source_id: "qd".into(),
                    provider: "qoder".into(),
                    machine_id: "local".into(),
                    native_session: "qd1".into(),
                    phase: Phase::Working,
                    ..Default::default()
                },
                LiveSession {
                    id: "7".into(),
                    source_id: "kr".into(),
                    provider: "kiro".into(),
                    machine_id: "local".into(),
                    native_session: "v2id".into(),
                    phase: Phase::Working,
                    ..Default::default()
                },
                LiveSession {
                    id: "8".into(),
                    source_id: "kr".into(),
                    provider: "kiro".into(),
                    machine_id: "local".into(),
                    native_session: "sess_v3".into(),
                    phase: Phase::Working,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let mut reader = SessionTitleReader::default();
        reader.enrich(&mut snapshot, &sources);
        let titles: Vec<_> = snapshot
            .sessions
            .iter()
            .map(|s| s.title.as_deref())
            .collect();
        assert_eq!(
            titles,
            vec![
                Some("AGY Session Title"),
                Some("OpenCode Task"),
                Some("ZCode Session"),
                Some("Custom WB Title"),
                Some("Auto WB Title"),
                Some("Qoder Desktop Chat"),
                Some("Kiro V2 Title"),
                Some("Kiro V3 Title"),
            ]
        );
    }

    #[test]
    fn in_stream_titles_follow_priority_and_survive_hook_merge_and_cold_tail() {
        let tmp = tempfile::tempdir().unwrap();
        let claude_root = tmp.path().join("claude");
        let proj = claude_root.join("projects/demo");
        fs::create_dir_all(&proj).unwrap();
        let transcript = proj.join("sess-1.jsonl");
        let now = chrono::Utc::now().to_rfc3339();
        // Make the file exceed 256 KiB so read_file takes the cold-tail path while ai-title sits at the top.
        let mut lines = vec![
            json!({"type":"user","sessionId":"sess-1","uuid":"u1","timestamp":now,"cwd":"/work/demo","message":{"role":"user","content":"hi"}}).to_string(),
            json!({"type":"ai-title","sessionId":"sess-1","aiTitle":"Early AI Title","timestamp":now}).to_string(),
        ];
        let padding = "x".repeat(4096);
        for i in 0..80 {
            lines.push(
                json!({"type":"assistant","sessionId":"sess-1","uuid":format!("a{i}"),"timestamp":now,"message":{"role":"assistant","content":[{"type":"text","text":padding}]}})
                    .to_string(),
            );
        }
        lines.push(
            json!({"type":"user","sessionId":"sess-1","uuid":"u2","timestamp":now,"cwd":"/work/demo","message":{"role":"user","content":"next"}})
                .to_string(),
        );
        fs::write(&transcript, lines.join("\n") + "\n").unwrap();

        let source = Source {
            id: "claude-src".into(),
            provider: "claude".into(),
            path: claude_root.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let settings = crate::models::Settings {
            sources: vec![source.clone()],
            ..Default::default()
        };
        let mut monitor = crate::sessions::SessionMonitor::default();
        let snap = monitor.read(&settings, std::time::SystemTime::now());
        assert_eq!(snap.sessions.len(), 1);
        assert_eq!(snap.sessions[0].title.as_deref(), Some("Early AI Title"));

        // An explicit custom-title appended later overrides the earlier ai-title, and a lower-priority summary does not clobber it.
        let extra = format!(
            "{}\n{}\n",
            json!({"type":"custom-title","sessionId":"sess-1","customTitle":"User Renamed Title","timestamp":now}),
            json!({"type":"summary","sessionId":"sess-1","summary":"Lower Priority Summary","timestamp":now}),
        );
        use std::io::Write;
        fs::OpenOptions::new()
            .append(true)
            .open(&transcript)
            .unwrap()
            .write_all(extra.as_bytes())
            .unwrap();
        let snap = monitor.read(&settings, std::time::SystemTime::now());
        assert_eq!(snap.sessions.len(), 1);
        assert_eq!(
            snap.sessions[0].title.as_deref(),
            Some("User Renamed Title")
        );

        // Webhook & channel title formatting surface the session title alongside workspace context.
        let (_, text, data) = crate::webhooks::session_message(
            "zh-CN",
            crate::webhooks::Kind::SessionComplete,
            &snap.sessions[0],
        );
        assert!(text.contains("User Renamed Title"), "webhook text: {text}");
        assert_eq!(data["title"], "User Renamed Title");
    }
}
