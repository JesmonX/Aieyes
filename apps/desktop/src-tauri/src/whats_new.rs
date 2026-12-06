//! 本次更新: the bundled release notes of the running version and whether this launch follows
//! an update (`app.launch`, read once at startup).
use serde_json::{Value, json};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// docs/release-notes/v<version>.md, staged by build.rs; empty when this version has none.
const NOTES: &str = include_str!(concat!(env!("OUT_DIR"), "/release-notes.md"));

pub struct WhatsNew(Mutex<Value>);

fn notes() -> Option<&'static str> {
    Some(NOTES).filter(|text| !text.trim().is_empty())
}

/// The compare link that closes the notes: a line `[text](https://…)`.
fn changelog(text: &str) -> Option<&str> {
    text.lines().map(str::trim).find_map(|line| {
        let url = line
            .strip_prefix('[')?
            .strip_suffix(')')?
            .rsplit_once("](")?
            .1;
        (url.starts_with("https://") && !url.contains(char::is_whitespace)).then_some(url)
    })
}

/// Records this launch once; a failed read shows no banner.
pub fn setup(app: &AppHandle, launch: Result<Value, String>) {
    let launch = launch.unwrap_or_else(|_| json!({"updated": false}));
    app.manage(WhatsNew(Mutex::new(launch)));
}

#[tauri::command]
pub fn whats_new_info(app: AppHandle) -> Value {
    let launch = app
        .try_state::<WhatsNew>()
        .and_then(|state| state.0.lock().ok().map(|v| v.clone()))
        .unwrap_or_else(|| json!({"updated": false}));
    json!({
        "version": app.package_info().version.to_string(),
        "previousVersion": launch["previousVersion"],
        "updated": launch["updated"] == true,
        "showDigimonIntro": launch["showDigimonIntro"] == true,
        "notes": notes(),
        "changelog": notes().and_then(changelog),
    })
}

/// Opens the bundled changelog link in the default browser; no URL is accepted from the page.
#[tauri::command]
pub fn whats_new_open_changelog() -> Result<(), String> {
    let url = notes()
        .and_then(changelog)
        .ok_or("此版本没有变更记录链接")?;
    open_web_link(url)
}

fn web_link(value: &str) -> Option<tauri::Url> {
    if value.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    tauri::Url::parse(value).ok().filter(|url| {
        matches!(url.scheme(), "https" | "http")
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

pub(crate) fn open_web_link(value: &str) -> Result<(), String> {
    let url = web_link(value).ok_or("更新说明链接无效")?;
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(url.as_str())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法打开浏览器：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_note_links_only_open_web_pages() {
        for value in [
            "https://github.com/JesmonX/Aieyes/releases",
            "http://example.com/notes?q=a%20b#changes",
        ] {
            assert!(web_link(value).is_some());
        }
        for value in [
            "javascript:alert(1)",
            "data:text/html,test",
            "file:///etc/passwd",
            "aieyes://settings",
            "//example.com",
            "https://user:password@example.com",
            "https://example.com\n",
            "--help",
        ] {
            assert!(web_link(value).is_none(), "{value:?}");
        }
    }

    #[test]
    fn the_changelog_link_is_the_closing_https_link() {
        let text = "# Title\n\n- item\n\n[Full changelog / 完整代码变更：v0.2.4 → v0.2.5](https://github.com/JesmonX/Aieyes/compare/v0.2.4...v0.2.5)\n";
        assert_eq!(
            changelog(text),
            Some("https://github.com/JesmonX/Aieyes/compare/v0.2.4...v0.2.5")
        );
        assert_eq!(changelog("[x](javascript:alert(1))"), None);
        assert_eq!(changelog("[x](file:///etc/passwd)"), None);
        assert_eq!(changelog("- [x](https://a.example) item"), None);
    }

    #[test]
    fn this_version_bundles_its_notes() {
        let path = format!(
            "{}/../../../docs/release-notes/v{}.md",
            env!("CARGO_MANIFEST_DIR"),
            env!("CARGO_PKG_VERSION")
        );
        assert_eq!(
            notes().is_some(),
            std::path::Path::new(&path).exists(),
            "build.rs stages the running version's notes"
        );
    }
}
