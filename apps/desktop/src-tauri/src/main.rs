#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(target_os = "windows")]
mod caption_hit;
mod context_menu;
mod desktop;
mod desktop_clock;
mod digimon_vfx;
#[cfg(target_os = "linux")]
mod linux_bridge;
#[cfg(target_os = "linux")]
mod linux_fonts;
#[cfg(target_os = "linux")]
mod linux_tray;
mod localization;
#[cfg(target_os = "windows")]
mod material;
#[cfg(target_os = "windows")]
mod native_pet;
#[cfg(target_os = "linux")]
#[path = "linux_pet.rs"]
mod native_pet;
mod notifications;
mod outbound;
#[cfg(target_os = "windows")]
mod passive_window;
mod pet_digimon;
#[cfg(any(target_os = "windows", target_os = "linux", test))]
mod pet_frames;
mod pet_icons;
mod pet_orbit;
mod phase_colors;
mod session_focus;
mod session_sounds;
mod system;
mod updates;
mod whats_new;

use aieyes_core::Engine;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
async fn select_local_path(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    directory: bool,
    initial: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "linux")]
        let _interaction = desktop::DialogInteraction::new(&app);
        let initial = aieyes_core::store::expand(&initial);
        let folder = if initial.is_dir() {
            initial.as_path()
        } else {
            initial.parent().unwrap_or(std::path::Path::new("."))
        };
        // Owned by the requesting window: stays above it and needs no taskbar button of its own.
        let dialog = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_directory(folder)
            .set_title(crate::localization::label(if directory {
                "选择数据目录"
            } else {
                "选择本机文件"
            }));
        let selected = if directory {
            dialog.blocking_pick_folder()
        } else {
            dialog.blocking_pick_file()
        };
        selected
            .map(|file| {
                file.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|error| error.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn check_local_path(path: String) -> bool {
    aieyes_core::store::expand(&path).exists()
}

struct Shared(
    Arc<Mutex<Engine>>,
    Arc<Mutex<Engine>>,
    Arc<Mutex<Engine>>,
    Arc<Mutex<Engine>>,
    Arc<Mutex<Engine>>,
    Arc<Mutex<Engine>>,
    std::path::PathBuf,
    Arc<Mutex<Engine>>,
);

impl Shared {
    fn engine_for(&self, method: &str) -> Option<Arc<Mutex<Engine>>> {
        use aieyes_core::contracts::{Lane, method as metadata};
        if method == "codexAuth.reconcile" {
            return None;
        }
        Some(match metadata(method).map_or(Lane::Main, |m| m.lane) {
            // A fresh connection per request lets task status/deployment calls
            // progress independently. Core task locks still serialize one task.
            Lane::Wakeups => return None,
            Lane::Quotas => self.7.clone(),
            Lane::Dashboard => self.5.clone(),
            Lane::Configuration => self.3.clone(),
            Lane::Accounts => self.4.clone(),
            Lane::Network => self.2.clone(),
            Lane::Hosts => self.1.clone(),
            Lane::Main => self.0.clone(),
        })
    }
}

fn update_events(method: &str, result: &Result<Value, String>) -> Vec<(&'static str, Value)> {
    if method == "hosts.sample" {
        return vec![match result {
            Ok(rows) => ("desktop:hosts", rows.get("rows").unwrap_or(rows).clone()),
            Err(error) => ("desktop:hosts-error", Value::String(error.clone())),
        }];
    }
    if method == "accounts.delete" {
        let mut events = vec![(
            "desktop:data-changed",
            Value::String("wakeups.remove".into()),
        )];
        if result.as_ref().is_ok_and(|v| v["deleted"] == true) {
            events.push(("desktop:settings", Value::Null));
            events.push(("desktop:data-changed", Value::String(method.into())));
        }
        return events;
    }
    if method == "accounts.deployments.sync" {
        return vec![(
            "desktop:data-changed",
            Value::String("wakeups.deploy".into()),
        )];
    }
    let Some(metadata) = aieyes_core::contracts::method(method) else {
        return vec![];
    };
    if result.is_err() && !metadata.invalidate_on_failure {
        return vec![];
    }
    if method == "codexAuth.login.status"
        && !result.as_ref().is_ok_and(|v| v["accountId"].is_string())
    {
        return vec![];
    }
    metadata
        .invalidates
        .iter()
        .map(|event| match *event {
            "settings" => ("desktop:settings", Value::Null),
            _ => ("desktop:data-changed", Value::String(method.into())),
        })
        .collect()
}

fn refresh_key(method: &str) -> Option<&'static str> {
    aieyes_core::contracts::method(method).and_then(|m| m.refresh_key)
}

fn refresh_feedback(
    method: &str,
    result: &Result<Value, String>,
    item_id: Option<&str>,
) -> Option<Value> {
    let key = refresh_key(method)?;
    if key == "quotas"
        && result
            .as_ref()
            .ok()
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty)
    {
        return Some(serde_json::json!({"key":key,"busy":false,"noAttempt":true}));
    }
    let failures: Vec<Value> = match result {
        Ok(rows) => rows.get("rows").unwrap_or(rows).as_array().into_iter().flatten().map(|row| aieyes_core::codex_history::sync_status(row.clone(), false)).filter(|row| row["error"].is_string() || row["partial"] == true).map(|row| {
            let error = row["error"].as_str().map(str::to_owned).unwrap_or_else(|| row["issues"].as_array().into_iter().flatten().filter(|issue| issue["code"] != "unknownModel").filter_map(|issue| {
                let message = issue["message"].as_str()?;
                let location = issue["path"].as_str().unwrap_or_default();
                let step = issue["step"].as_u64().map(|n| format!("步骤 {n} · ")).unwrap_or_default();
                Some(format!("{}{}{}", if location.is_empty() { String::new() } else { format!("{location} · ") }, step, message))
            }).collect::<Vec<_>>().join("；"));
            serde_json::json!({"id":row["id"], "accountId":row["accountId"], "name":row["name"], "error":error})
        }).collect(),
        Err(error) => vec![serde_json::json!({"id":item_id,"accountId":if key == "quotas" { item_id } else { None },"name":"刷新失败","error":error})],
    };
    let success = failures.is_empty().then(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    });
    Some(
        serde_json::json!({"key":key,"busy":false,"itemId":item_id,"success":success,"failures":failures}),
    )
}

#[tauri::command]
async fn engine_call(
    method: String,
    operation_id: Option<String>,
    params: Value,
    state: tauri::State<'_, Shared>,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    if app
        .state::<updates::Updates>()
        .installing
        .load(std::sync::atomic::Ordering::SeqCst)
    {
        return Err("正在安装更新，请稍候".into());
    }
    match method.as_str() {
        "operations.prepareUpdate" => return Ok(aieyes_core::operations::prepare()),
        "operations.resume" => return Ok(aieyes_core::operations::resume()),
        "operations.status" => return Ok(aieyes_core::operations::status()),
        _ => {}
    }
    let changed = method.clone();
    let network_broadcast =
        method == "network.test" && params.get("proxy").is_none() && params.get("urls").is_none();
    let operation_id = operation_id
        .map(Value::String)
        .unwrap_or_else(|| params["operationId"].clone());
    let sampling = matches!(
        method.as_str(),
        "quotaEstimates.start"
            | "quotaEstimates.stop"
            | "quotaEstimates.restart"
            | "creditEstimates.start"
            | "creditEstimates.stop"
            | "creditEstimates.restart"
            | "creditEstimates.repair"
            | "quotaEstimates.repair"
    );
    if sampling {
        let _ = app.emit(
            "operations:busy",
            serde_json::json!({"operationId":operation_id,"busy":true}),
        );
        let _ = app.emit(
            "operations:progress",
            serde_json::json!({"operationId":operation_id,"stage":"等待当前刷新"}),
        );
    }
    let finished_operation_id = operation_id.clone();
    let invalidation_id = operation_id.clone();
    let host_ids = (method == "hosts.sample")
        .then(|| params.get("hostIds").cloned())
        .flatten();
    let refresh_item = ["sourceId", "accountId", "hostId"]
        .iter()
        .find_map(|key| params[*key].as_str())
        .map(str::to_owned);
    if let Some(key) = refresh_key(&method) {
        let _ = app.emit(
            "desktop:refresh-status",
            serde_json::json!({"key":key,"busy":true}),
        );
    }
    if method == "dashboard.cancel" {
        return Ok(aieyes_core::operations::cancel_query(
            params["operationId"].as_str().unwrap_or(""),
        ));
    }
    let engine = state.engine_for(&method);
    let root = state.6.clone();
    let guarded_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _operation = aieyes_core::operations::enter(&method).map_err(|e| e.to_string())?;
        aieyes_core::operations::identify_query(params["operationId"].as_str().unwrap_or(""));
        if guarded_app
            .state::<updates::Updates>()
            .installing
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err("正在安装更新，请稍候".into());
        }
        let engine = match engine {
            Some(engine) => engine,
            None => Arc::new(Mutex::new(Engine::open(&root).map_err(|e| e.to_string())?)),
        };
        let mut engine = engine.lock().map_err(|_| "核心连接已断开".to_string())?;
        if method.starts_with("hosts.monitor.") {
            let host_app = guarded_app.clone();
            engine.set_host_event_sink(move |snapshot| {
                let _ = host_app.emit("hosts:changed", snapshot);
            });
        }
        let progress_app = guarded_app.clone();
        let invalidation_id_for_core = operation_id.clone();
        let result = engine
            .call_with_progress(
                &method,
                params,
                Box::new(move |mut progress| {
                    if progress["kind"] == "runtime.changed" {
                        progress["operationId"] = operation_id.clone();
                        let _ = progress_app.emit("runtime:changed", progress);
                        return;
                    }
                    if progress["kind"] == "quotas.refresh" {
                        let _ = progress_app.emit(
                            "desktop:quotas",
                            serde_json::json!([progress["row"].clone()]),
                        );
                        return;
                    }
                    if progress["kind"] == "hosts.sample" {
                        let _ = progress_app.emit(
                            "desktop:hosts",
                            serde_json::json!([progress["row"].clone()]),
                        );
                        return;
                    }
                    progress["operationId"] = operation_id.clone();
                    let _ = progress_app.emit("operations:progress", progress);
                }),
            )
            .map_err(|e| e.to_string());
        if let Some(mut change) = engine.take_runtime_change() {
            change["operationId"] = invalidation_id_for_core;
            let _ = guarded_app.emit("runtime:changed", change);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|result| result);
    if sampling {
        let _ = app.emit(
            "operations:busy",
            serde_json::json!({"operationId":finished_operation_id,"busy":false}),
        );
    }
    if let Some(mut feedback) = refresh_feedback(&changed, &result, refresh_item.as_deref()) {
        if let Some(ids) = &host_ids {
            feedback["itemIds"] = ids.clone();
            if let (Err(error), Some(ids)) = (&result, ids.as_array()) {
                feedback["failures"] = Value::Array(
                    ids.iter()
                        .map(|id| serde_json::json!({"id":id,"name":"刷新失败","error":error}))
                        .collect(),
                );
            }
        }
        let _ = app.emit("desktop:refresh-status", feedback);
    }
    // Keep both webviews current without starting a second poller or broadcasting
    // settings that may contain credentials, proxy URLs, or shell commands.
    let invalidations = update_events(&changed, &result);
    if invalidations
        .iter()
        .any(|(event, _)| matches!(*event, "desktop:settings" | "desktop:data-changed"))
    {
        let _ = app.emit(
            "desktop:invalidate",
            serde_json::json!({"method":changed,"operationId":invalidation_id}),
        );
    }
    for (event, mut payload) in invalidations {
        if event == "desktop:hosts-error"
            && let Some(ids) = &host_ids
        {
            payload = serde_json::json!({"error":payload,"hostIds":ids});
        }
        let _ = app.emit(event, payload);
    }
    if network_broadcast && let Ok(snapshot) = &result {
        let _ = app.emit("desktop:network", snapshot);
    }
    if let Ok(payload) = &result {
        if changed == "pets.digimon.evolve" {
            desktop::trigger_digimon_evolution(&app, payload);
        } else if matches!(
            changed.as_str(),
            "pets.digimon.configure" | "pets.select" | "pets.import"
        ) {
            desktop::refresh_digimon(&app);
        }
    }
    result
}

fn default_data_dir(app: &tauri::AppHandle) -> tauri::Result<std::path::PathBuf> {
    // Both macOS frontends must observe the same accounts/history for a useful
    // comparison. WebView preferences remain isolated by the bundle identifier.
    #[cfg(target_os = "macos")]
    return Ok(app.path().data_dir()?.join("Aieyes"));
    #[cfg(not(target_os = "macos"))]
    app.path().app_data_dir()
}

#[cfg(target_os = "linux")]
mod linux_theme;

fn main() {
    if aieyes_core::session_hooks::run_if_requested() {
        return;
    }
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    if linux_bridge::child() {
        context.config_mut().app.windows.clear();
    }
    #[cfg(target_os = "windows")]
    notifications::declare_app_id(&context.config().identifier);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "linux")]
    let builder = if linux_bridge::child() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
            system::second_instance(app, args);
        }))
    };
    #[cfg(not(target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
        system::second_instance(app, args);
    }));
    let handler: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![
        engine_call,
        notifications::notifications_info,
        session_sounds::session_sounds_preview,
        session_focus::focus_session,
        notifications::notifications_test,
        select_local_path,
        check_local_path,
        updates::updates_info,
        updates::updates_open_link,
        updates::updates_check,
        updates::updates_panel_check,
        updates::updates_install,
        updates::updates_download,
        updates::updates_preferences,
        updates::updates_later,
        desktop::desktop_info,
        desktop::desktop_appearance,
        desktop::desktop_mode,
        desktop::desktop_materials,
        desktop::desktop_pet_scale,
        desktop::desktop_panel_width,
        system::system_info,
        system::system_autostart,
        whats_new::whats_new_info,
        whats_new::whats_new_open_changelog,
        desktop::desktop_pet_playback_speed,
        desktop::desktop_pet_uniform_timing,
        desktop::desktop_pet_hide_in_fullscreen,
        desktop::desktop_panel,
        desktop::desktop_panel_pin,
        desktop::desktop_panel_page,
        desktop::desktop_action,
        desktop::desktop_panel_ready,
        desktop::desktop_orbit_popover,
        desktop::desktop_main_ready,
        desktop::desktop_detail
    ];
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            #[cfg(target_os = "linux")]
            if let Err(error) = linux_fonts::setup(app.handle()) {
                eprintln!("Could not load bundled HarmonyOS fonts: {error}");
            }
            #[cfg(target_os = "linux")]
            linux_theme::setup(app.handle());
            let root = std::env::var_os("AIEYES_DATA_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(default_data_dir(app.handle())?);
            #[cfg(target_os = "linux")]
            if linux_bridge::child() {
                linux_bridge::connect(app.handle())?;
                desktop::setup(app, &root)?;
                return Ok(());
            }
            let runner = app
                .path()
                .resource_dir()?
                .join("binaries")
                .join(if cfg!(windows) {
                    "aieyes-core.exe"
                } else {
                    "aieyes-core"
                });
            aieyes_core::credentials::set_helper(runner.clone());
            aieyes_core::wakeups::set_runner_path(runner);
            app.manage(Shared(
                Arc::new(Mutex::new(Engine::open(&root)?)),
                Arc::new(Mutex::new(Engine::open(&root)?)),
                Arc::new(Mutex::new(Engine::open(&root)?)),
                Arc::new(Mutex::new(Engine::open(&root)?)),
                Arc::new(Mutex::new(Engine::open(&root)?)),
                Arc::new(Mutex::new(Engine::open(&root)?)),
                root.clone(),
                Arc::new(Mutex::new(Engine::open(&root)?)),
            ));
            // Zero-config native account detection; settings revisions refresh the UI.
            Engine::spawn_auto_scan(&root);
            // Only after the engines above have created the schema: on a fresh data directory a
            // concurrent first open fails with "database is locked" and aborts startup.
            Engine::spawn_store_maintenance(&root);
            aieyes_core::pricing::spawn_openrouter_sync(&root);
            aieyes_core::quota_resume::start(&root);
            updates::setup(app.handle(), &root);
            app.manage(session_sounds::Sounds::default());
            notifications::start(app.handle(), &root);
            desktop::setup(app, &root)?;
            system::setup(app.handle());
            // Once per launch: whether this run follows an update (shows 本次更新).
            let launch = app
                .state::<Shared>()
                .0
                .lock()
                .map_err(|_| "核心连接已断开".to_string())
                .and_then(|mut engine| {
                    engine
                        .call("app.launch", serde_json::json!({}))
                        .map_err(|e| e.to_string())
                });
            let show_digimon_intro = launch
                .as_ref()
                .is_ok_and(|value| value["showDigimonIntro"] == true);
            whats_new::setup(app.handle(), launch);
            if show_digimon_intro {
                let _ = desktop::open_digimon_intro(app.handle(), false);
            }
            outbound::start(app.handle(), &root);
            if let Some(channels) = aieyes_core::channels::Service::start(&root)? {
                app.manage(channels);
            }
            let automatic_app = app.handle().clone();
            app.manage(aieyes_core::automatic::Background::start(
                &root,
                move || {
                    let _ = automatic_app.emit("desktop:data-changed", "autoEstimates.tick");
                },
            ));
            Ok(())
        })
        .on_window_event(desktop::on_window_event)
        .invoke_handler(move |invoke| {
            #[cfg(target_os = "linux")]
            let invoke = match linux_bridge::forward(invoke) {
                None => return true,
                Some(invoke) => invoke,
            };
            handler(invoke)
        })
        .build(context)
        .expect("Aieyes startup failed");
    app.run(|app, event| {
        // Recreating the helper's only WebView must not end its GTK pet process.
        #[cfg(target_os = "linux")]
        if linux_bridge::child()
            && let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = &event
        {
            api.prevent_exit();
        }
        if matches!(event, tauri::RunEvent::Exit) {
            #[cfg(target_os = "linux")]
            linux_bridge::stop(app);
            if let Some(state) = app.try_state::<notifications::Notifications>() {
                state.stop();
            }
            if let Some(state) = app.try_state::<outbound::Outbound>() {
                state.stop();
            }
            if let Some(state) = app.try_state::<aieyes_core::channels::Service>() {
                state.stop();
            }
            aieyes_core::process::terminate_query_children();
            desktop::save(app);
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            if let Some(pet_window) = app.try_state::<native_pet::NativePet>() {
                pet_window.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn local_path_checks_follow_the_core_home_on_each_platform() {
        if std::env::var_os("AIEYES_PATH_CHECK_FIXTURE").is_some() {
            let expected = if cfg!(windows) { "profile" } else { "home" };
            let other = if cfg!(windows) { "home" } else { "profile" };
            assert!(check_local_path(format!("~/{expected}.txt")));
            assert!(!check_local_path(format!("~/{other}.txt")));
            #[cfg(windows)]
            assert!(check_local_path("~\\profile.txt".into()));
            return;
        }
        let root = tempfile::tempdir().unwrap();
        for name in ["home", "profile"] {
            let directory = root.path().join(name);
            std::fs::create_dir(&directory).unwrap();
            std::fs::write(directory.join(format!("{name}.txt")), "fixture").unwrap();
        }
        // Isolate environment overrides from the other tests and the real home.
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "tests::local_path_checks_follow_the_core_home_on_each_platform",
                "--nocapture",
            ])
            .env("AIEYES_PATH_CHECK_FIXTURE", "1")
            .env("HOME", root.path().join("home"))
            .env("USERPROFILE", root.path().join("profile"))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn configuration_lane_is_independent_of_long_remote_work() {
        let root = tempfile::tempdir().unwrap();
        let main = Engine::open(root.path()).unwrap();
        main.store
            .save_settings(&aieyes_core::models::Settings::default())
            .unwrap();
        let shared = Shared(
            Arc::new(Mutex::new(main)),
            Arc::new(Mutex::new(Engine::open(root.path()).unwrap())),
            Arc::new(Mutex::new(Engine::open(root.path()).unwrap())),
            Arc::new(Mutex::new(Engine::open(root.path()).unwrap())),
            Arc::new(Mutex::new(Engine::open(root.path()).unwrap())),
            Arc::new(Mutex::new(Engine::open(root.path()).unwrap())),
            root.path().to_owned(),
            Arc::new(Mutex::new(Engine::open(root.path()).unwrap())),
        );
        let _blocked = shared.0.lock().unwrap();
        let lane = shared.engine_for("agents.set").unwrap();
        let start = std::time::Instant::now();
        let mut fast = lane
            .try_lock()
            .expect("configuration queued behind remote work");
        fast.call(
            "agents.set",
            json!({"provider":"claude","enabled":true,"machineIds":["local"]}),
        )
        .unwrap();
        assert!(start.elapsed() < std::time::Duration::from_millis(500));
        assert!(Arc::ptr_eq(
            &shared.engine_for("accounts.create").unwrap(),
            &shared.3
        ));
        assert!(Arc::ptr_eq(
            &shared.engine_for("accounts.delete").unwrap(),
            &shared.4
        ));
        assert!(shared.engine_for("wakeups.status").is_none());
        assert!(shared.engine_for("wakeups.save").is_none());
        assert!(Arc::ptr_eq(
            &shared.engine_for("pets.import").unwrap(),
            &shared.2
        ));
    }

    #[test]
    fn refresh_feedback_is_shared_without_leaking_settings_or_losing_failures() {
        let rows = json!([{"id":"first","error":"unavailable","private":"hidden"},{"id":"second","result":{}}]);
        let feedback = refresh_feedback("sources.scan", &Ok(rows), Some("first")).unwrap();
        assert_eq!(feedback["busy"], false);
        assert_eq!(feedback["itemId"], "first");
        assert!(feedback["success"].is_null());
        assert_eq!(feedback["failures"].as_array().unwrap().len(), 1);
        assert!(feedback.to_string().find("hidden").is_none());
        // Unpriced models are diagnostic warnings, not failed scans.
        let warning = refresh_feedback("sources.scan", &Ok(json!([{"id":"agy","partial":false,"issues":[{"path":"session.db","step":2,"code":"unknownModel","message":"模型身份未知"}]}])), None).unwrap();
        assert!(warning["failures"].as_array().unwrap().is_empty());
        assert!(warning["success"].is_number());
        let fork = refresh_feedback("sources.scan", &Ok(json!([{"id":"codex","partial":true,"issues":[{"code":"missingHistoryBase","message":"父历史缺失"}]}])), None).unwrap();
        assert!(fork["failures"].as_array().unwrap().is_empty());
        assert!(fork["success"].is_number());
        let partial = refresh_feedback("sources.scan", &Ok(json!([{"id":"agy","partial":true,"issues":[{"path":"session.db","step":3,"code":"invalidRecord","message":"记录损坏"}]}])), None).unwrap();
        assert_eq!(
            partial["failures"][0]["error"],
            "session.db · 步骤 3 · 记录损坏"
        );
        assert!(partial["success"].is_null());
        let mixed = refresh_feedback("sources.rescan", &Ok(json!([{"id":"agy","partial":true,"issues":[{"path":"session.db","step":2,"code":"unknownModel","message":"模型身份未知"},{"path":"session.db","step":3,"code":"invalidRecord","message":"记录损坏"}]}])), None).unwrap();
        assert_eq!(
            mixed["failures"][0]["error"],
            "session.db · 步骤 3 · 记录损坏"
        );
        assert!(mixed["success"].is_null());
        assert!(
            refresh_feedback("prices.sync", &Ok(json!({})), None).unwrap()["success"].is_number()
        );
        assert!(refresh_feedback("settings.get", &Ok(json!({"private":"hidden"})), None).is_none());
        assert_eq!(
            refresh_feedback("hosts.sample", &Err("disconnected".into()), None).unwrap()["failures"]
                [0]["error"],
            "disconnected"
        );
    }
    #[test]
    fn sampling_failure_invalidates_pending_state_without_claiming_success() {
        let events = update_events("quotaEstimates.stop", &Err("sync failed".into()));
        assert_eq!(
            events,
            vec![(
                "desktop:data-changed",
                Value::String("quotaEstimates.stop".into())
            )]
        );
        assert_eq!(update_events("quotas.order.set", &Ok(Value::Null)).len(), 1);
    }
    #[test]
    fn failed_host_sampling_notifies_the_panel_without_replacing_its_snapshot() {
        assert_eq!(
            update_events("hosts.sample", &Err("核心连接已断开".into())),
            vec![("desktop:hosts-error", json!("核心连接已断开"))]
        );
        let rows = json!([{ "id": "host1", "sample": { "timestamp": 100 } }]);
        assert_eq!(
            update_events("hosts.sample", &Ok(rows.clone())),
            vec![("desktop:hosts", rows)]
        );
    }

    #[test]
    fn failed_mutations_do_not_publish_success_or_configuration_updates() {
        for method in [
            "settings.save",
            "sources.scan",
            "quotas.refresh",
            "prices.save",
        ] {
            assert!(update_events(method, &Err("失败".into())).is_empty());
        }
        assert!(update_events("settings.get", &Ok(json!({ "secret": "private" }))).is_empty());
    }

    #[test]
    fn successful_settings_updates_only_invalidate_configuration() {
        assert_eq!(
            update_events("settings.save", &Ok(json!({ "secret": "private" }))),
            vec![
                ("desktop:settings", Value::Null),
                ("desktop:data-changed", json!("settings.save"))
            ]
        );
    }
}
