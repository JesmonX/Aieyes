//! GTK pet surface. Animation never resizes/repaints a WebKit window.
use aieyes_core::pets::{
    ORBIT_NODE_SIZE, ORBIT_OVERFLOW_PROVIDER, PetOrbitAgent, PetState, canvas_size, frame,
    next_frame_delay, normalized_scale, orbit_padding, orbit_slots,
};
use aieyes_core::quota_ring::Ring;
use gtk::{cairo, gdk, glib, prelude::*};
use serde_json::Value;
use std::{
    cell::RefCell,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

thread_local! {
    static SURFACE: RefCell<Option<Rc<RefCell<Surface>>>> = const { RefCell::new(None) };
}

pub struct NativePet {
    app: AppHandle,
    stopped: Arc<AtomicBool>,
}
struct EvolutionState {
    from_bgra: Vec<u8>,
    from_w: usize,
    from_h: usize,
    to_bgra: Vec<u8>,
    to_w: usize,
    to_h: usize,
    accent_rgb: [u8; 3],
    started: Instant,
}
struct Surface {
    window: gtk::ApplicationWindow,
    area: gtk::DrawingArea,
    info: Value,
    state: PetState,
    orbit_agents: Vec<PetOrbitAgent>,
    orbit_hover: Option<usize>,
    orbit_start: Instant,
    applied_pad: (f64, f64),
    hover: bool,
    digimon_flip_left: bool,
    vfx_flip_left: bool,
    evolution: Option<EvolutionState>,
    shape_flipped: bool,
    vfx_engine: crate::digimon_vfx::VfxEngine,
    vfx_atlas: Option<crate::digimon_vfx::VfxAtlas>,
    vfx_window: Option<gtk::ApplicationWindow>,
    vfx_area: Option<gtk::DrawingArea>,
    vfx_surface: Option<cairo::ImageSurface>,
    vfx_scale_factor: i32,
    vfx_timer: Option<glib::SourceId>,
    vfx_clock: Instant,
    frames: Vec<cairo::ImageSurface>,
    sprite_cell: (u32, u32),
    sprite_anchor: (u32, u32, u32, u32),
    asset: String,
    shapes: Vec<cairo::Region>,
    shape_scale: f64,
    shape_key: String,
    start: Instant,
    timer: Option<glib::SourceId>,
    visible: bool,
    press: Option<(f64, f64)>,
    dragged: bool,
    transition: crate::pet_frames::WorkTransition,
    drag_start: Instant,
    drag_clips: crate::pet_frames::DragClips,
    alternate_drag: bool,
}

/// A user explicitly opened this window. Coordinate GTK activation with X11's
/// keyboard focus, including WMs that decline activation of a skip-taskbar window.
pub fn focus_window(window: &gtk::ApplicationWindow) {
    let mut time = gtk::current_event_time();
    let Some(surface) = window.window() else {
        window.present_with_time(time);
        return;
    };
    let Ok(surface) = surface.downcast::<gdkx11::X11Window>() else {
        window.present_with_time(time);
        return;
    };
    if time == 0 {
        // DBusMenu actions have no GTK event timestamp. Reusing the last pet
        // click (or CurrentTime) lets GNOME reject focus after an outside click.
        time = gdkx11::functions::x11_get_server_time(&surface);
    }
    surface.set_user_time(time);
    window.present_with_time(time);
    surface.upcast_ref::<gdk::Window>().display().sync();
    use x11rb::{
        connection::Connection,
        protocol::xproto::{ClientMessageEvent, ConnectionExt as _, EventMask, InputFocus},
    };
    if let Ok((connection, screen)) = x11rb::connect(None) {
        let id = surface.xid() as u32;
        let root = connection.setup().roots[screen].root;
        if let Ok(cookie) = connection.intern_atom(false, b"_NET_ACTIVE_WINDOW")
            && let Ok(atom) = cookie.reply()
        {
            let event = ClientMessageEvent::new(32, id, atom.atom, [1, time, 0, 0, 0]);
            let _ = connection.send_event(
                false,
                root,
                EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
                event,
            );
        }
        let _ = connection.set_input_focus(InputFocus::PARENT, id, time);
        let _ = connection.flush();
    }
}

fn with_surface<T>(f: impl FnOnce(&Rc<RefCell<Surface>>) -> T) -> Option<T> {
    SURFACE.with(|slot| slot.borrow().as_ref().map(f))
}
fn dispatch(app: &AppHandle, action: &str) {
    if cfg!(debug_assertions) && std::env::var_os("AIEYES_LINUX_TRACE").is_some() {
        eprintln!("Linux pet action: {action}");
    }
    if let Err(error) = crate::desktop::action(app, action) {
        let _ = app.emit("desktop:error", error);
    }
}

impl NativePet {
    pub fn start(app: AppHandle, position: Option<(i32, i32)>) -> Result<Self, String> {
        let application = app
            .get_webview_window("main")
            .or_else(|| app.get_webview_window("floating"))
            .ok_or("主窗口不可用")?
            .gtk_window()
            .map_err(|e| e.to_string())?
            .application()
            .ok_or("GTK 应用不可用")?;
        let window = gtk::ApplicationWindow::new(&application);
        window.set_title(crate::localization::label("Aieyes 桌宠"));
        window.set_decorated(false);
        window.set_resizable(false);
        window.set_skip_taskbar_hint(true);
        window.set_skip_pager_hint(true);
        window.set_keep_above(true);
        window.set_accept_focus(false);
        window.set_focus_on_map(false);
        window.set_app_paintable(true);
        if let Some(screen) = gtk::prelude::WidgetExt::screen(&window)
            && let Some(visual) = screen.rgba_visual()
        {
            window.set_visual(Some(&visual));
        }
        let css = gtk::CssProvider::new();
        css.load_from_data(b"window { background-color: transparent; box-shadow: none; }")
            .map_err(|e| e.to_string())?;
        window
            .style_context()
            .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        let area = gtk::DrawingArea::new();
        area.set_size_request(144, 168);
        area.add_events(
            gdk::EventMask::BUTTON_PRESS_MASK
                | gdk::EventMask::BUTTON_RELEASE_MASK
                | gdk::EventMask::POINTER_MOTION_MASK
                | gdk::EventMask::LEAVE_NOTIFY_MASK,
        );
        window.add(&area);
        let surface = Rc::new(RefCell::new(Surface {
            window: window.clone(),
            area: area.clone(),
            info: Value::Null,
            state: aieyes_core::pets::project(&Default::default()),
            orbit_agents: Vec::new(),
            orbit_hover: None,
            orbit_start: Instant::now(),
            applied_pad: (0.0, 0.0),
            hover: false,
            digimon_flip_left: false,
            vfx_flip_left: false,
            evolution: None,
            shape_flipped: false,
            vfx_engine: crate::digimon_vfx::VfxEngine::default(),
            vfx_atlas: None,
            vfx_window: None,
            vfx_area: None,
            vfx_surface: None,
            vfx_scale_factor: 1,
            vfx_timer: None,
            vfx_clock: Instant::now(),
            frames: vec![],
            sprite_cell: (0, 0),
            sprite_anchor: (0, 0, 0, 0),
            asset: String::new(),
            shapes: vec![],
            shape_scale: 0.0,
            shape_key: String::new(),
            start: Instant::now(),
            timer: None,
            visible: false,
            press: None,
            dragged: false,
            transition: Default::default(),
            drag_start: Instant::now(),
            drag_clips: Default::default(),
            alternate_drag: false,
        }));
        SURFACE.with(|slot| *slot.borrow_mut() = Some(surface.clone()));
        let weak = Rc::downgrade(&surface);
        area.connect_draw(move |_, context| {
            if let Some(surface) = weak.upgrade() {
                update_shape(&mut surface.borrow_mut());
                let _ = paint(&surface.borrow(), context);
            }
            glib::Propagation::Stop
        });
        let handle = app.clone();
        area.connect_button_press_event(move |_, event| {
            if cfg!(debug_assertions) && std::env::var_os("AIEYES_LINUX_TRACE").is_some() {
                eprintln!("Linux pet press: {} {:?}", event.button(), event.root());
            }
            if event.button() == 3 {
                popup_menu(&handle, Some(event));
            } else if event.button() == 1 {
                with_surface(|s| {
                    let mut s = s.borrow_mut();
                    s.press = Some(event.root());
                    s.dragged = false;
                });
            }
            glib::Propagation::Stop
        });
        area.connect_motion_notify_event(move |_, event| {
            with_surface(|surface| {
                let mut s = surface.borrow_mut();
                let (lx, ly) = event.position();
                let scale = normalized_scale(s.info["petScale"].as_f64().unwrap_or(1.0));
                if !s.hover && !s.dragged {
                    s.hover = true;
                    if crate::pet_digimon::parse_hud(&s.info).is_some() {
                        s.digimon_flip_left = should_flip_digimon_left(&s, scale);
                        apply_surface_size(&mut s, false);
                    }
                }
                let extra_left = digimon_extra_padding(&s).0;
                let hovered =
                    crate::pet_orbit::hit_test(lx - extra_left * scale, ly, scale, &s.orbit_agents);
                if s.orbit_hover != hovered {
                    s.orbit_hover = hovered;
                    let tip = hovered
                        .and_then(|idx| s.orbit_agents.get(idx))
                        .map(crate::pet_orbit::node_tooltip)
                        .unwrap_or_else(|| {
                            crate::localization::text(&format!(
                                "Aieyes · {}\n单击打开面板 · 拖动移动 · 右键菜单",
                                crate::localization::text(&s.state.label)
                            ))
                        });
                    s.area.set_tooltip_text(Some(&tip));
                    s.area.queue_draw();
                }
                if let Some((x, y)) = s.press {
                    let (next_x, next_y) = event.root();
                    if !s.dragged && (next_x - x).hypot(next_y - y) >= 5.0 {
                        s.dragged = true;
                        let elapsed = s.start.elapsed().as_millis() as u64;
                        s.transition.cancel_pending(elapsed);
                        s.alternate_drag = crate::pet_frames::DragClips::choose_alternate();
                        s.drag_start = Instant::now();
                        s.area.queue_draw();
                        stop_vfx(&mut s);
                        if s.hover {
                            s.hover = false;
                            s.digimon_flip_left = false;
                            apply_surface_size(&mut s, false);
                        }
                        s.window
                            .begin_move_drag(1, next_x as i32, next_y as i32, event.time());
                        drop(s);
                        schedule(surface);
                        glib::timeout_add_local(Duration::from_millis(60), move || {
                            with_surface(|surface| {
                                let mut s = surface.borrow_mut();
                                if s.press.is_none() || !s.dragged {
                                    return glib::ControlFlow::Break;
                                }
                                let pressed = s
                                    .window
                                    .window()
                                    .and_then(|window| {
                                        window
                                            .display()
                                            .default_seat()
                                            .and_then(|seat| seat.pointer())
                                            .map(|pointer| {
                                                window
                                                    .device_position(&pointer)
                                                    .3
                                                    .contains(gdk::ModifierType::BUTTON1_MASK)
                                            })
                                    })
                                    .unwrap_or(false);
                                if pressed {
                                    glib::ControlFlow::Continue
                                } else {
                                    s.press = None;
                                    s.dragged = false;
                                    s.area.queue_draw();
                                    position_surface(&s, None, true);
                                    drop(s);
                                    schedule(surface);
                                    sync_vfx(surface);
                                    glib::ControlFlow::Break
                                }
                            })
                            .unwrap_or(glib::ControlFlow::Break)
                        });
                    }
                }
            });
            glib::Propagation::Stop
        });
        area.connect_leave_notify_event(move |_, _| {
            with_surface(|s| {
                let mut s = s.borrow_mut();
                let mut changed = false;
                if s.hover {
                    s.hover = false;
                    s.digimon_flip_left = false;
                    if crate::pet_digimon::parse_hud(&s.info).is_some() {
                        apply_surface_size(&mut s, false);
                        changed = true;
                    }
                }
                if s.orbit_hover.take().is_some() {
                    s.area
                        .set_tooltip_text(Some(&crate::localization::text(&format!(
                            "Aieyes · {}\n单击打开面板 · 拖动移动 · 右键菜单",
                            crate::localization::text(&s.state.label)
                        ))));
                    changed = true;
                }
                if changed {
                    s.area.queue_draw();
                }
            });
            glib::Propagation::Stop
        });
        let handle = app.clone();
        area.connect_button_release_event(move |_, event| {
            if cfg!(debug_assertions) && std::env::var_os("AIEYES_LINUX_TRACE").is_some() {
                eprintln!("Linux pet release: {} {:?}", event.button(), event.root());
            }
            if event.button() == 1 {
                let (lx, ly) = event.position();
                let outcome = with_surface(|s| {
                    let mut s = s.borrow_mut();
                    let pressed = s.press.take().is_some();
                    let scale = normalized_scale(s.info["petScale"].as_f64().unwrap_or(1.0));
                    let hud = crate::pet_digimon::parse_hud(&s.info);
                    let hovered = s.hover && !s.dragged;
                    let (orbit_x, pad_top) = orbit_padding(!s.orbit_agents.is_empty());
                    if s.evolution.is_none()
                        && crate::pet_digimon::hit_test_evolve(
                            hud.as_ref(),
                            hovered,
                            s.digimon_flip_left,
                            orbit_x,
                            pad_top,
                            lx,
                            ly,
                            scale,
                        )
                    {
                        return (pressed, s.dragged, Some("__evolve__".to_owned()));
                    }
                    let extra_left = digimon_extra_padding(&s).0;
                    let hit = crate::pet_orbit::hit_test(
                        lx - extra_left * scale,
                        ly,
                        scale,
                        &s.orbit_agents,
                    )
                    .and_then(|idx| s.orbit_agents.get(idx).map(|a| a.provider.clone()));
                    (pressed, s.dragged, hit)
                });
                if let Some((true, false, hit)) = outcome {
                    if hit.as_deref() == Some("__evolve__") {
                        dispatch(&handle, "digimon-evolve");
                    } else if let Some(provider) = hit {
                        dispatch(&handle, &format!("orbit-agent:{provider}"));
                    } else {
                        dispatch(&handle, "toggle-panel");
                    }
                } else if let Some((true, true, _)) = outcome {
                    with_surface(|s| {
                        {
                            let mut inner = s.borrow_mut();
                            inner.dragged = false;
                            inner.area.queue_draw();
                            position_surface(&inner, None, true);
                        }
                        schedule(s);
                        sync_vfx(s);
                    });
                }
            }
            glib::Propagation::Stop
        });
        let handle = app.clone();
        window.connect_configure_event(move |window, _| {
            let (x, y) = window.position();
            let scale = window.scale_factor();
            crate::desktop::pet_moved(&handle, x * scale, y * scale);
            false
        });
        window.connect_delete_event(|_, _| glib::Propagation::Stop);
        position_surface(&surface.borrow(), position, false);
        let stopped = Arc::new(AtomicBool::new(false));
        if gdk::Display::default().is_some_and(|d| d.type_().name().contains("X11")) {
            watch_outside(app.clone(), stopped.clone());
        }
        Ok(Self { app, stopped })
    }
    pub fn evolve(&self, payload: Value) {
        let _ = self.app.run_on_main_thread(move || {
            with_surface(|surface| {
                if reduced() {
                    return;
                }
                let flip = surface.borrow().vfx_flip_left;
                let Some(from_sprite) = crate::pet_frames::Sprite::load(&payload["fromPet"]) else {
                    return;
                };
                let Some(to_sprite) = crate::pet_frames::Sprite::load(&payload["toPet"]) else {
                    return;
                };
                let (Some((from_bgra, from_w, from_h)), Some((to_bgra, to_w, to_h))) = (
                    crate::pet_digimon::extract_body_frame0(&from_sprite, flip),
                    crate::pet_digimon::extract_body_frame0(&to_sprite, flip),
                ) else {
                    return;
                };
                let accent = crate::pet_digimon::parse_hex_rgb(
                    payload["digimon"]["accentHex"]
                        .as_str()
                        .unwrap_or("#f59e0b"),
                );
                {
                    let mut s = surface.borrow_mut();
                    s.evolution = Some(EvolutionState {
                        from_bgra,
                        from_w,
                        from_h,
                        to_bgra,
                        to_w,
                        to_h,
                        accent_rgb: accent,
                        started: Instant::now(),
                    });
                    stop_vfx(&mut s);
                    apply_surface_size(&mut s, false);
                    s.area.queue_draw();
                }
                schedule(surface);
            });
        });
    }
    pub fn status(&self, info: Value) {
        let _ = self.app.run_on_main_thread(move || {
            with_surface(|surface| {
                let mut s = surface.borrow_mut();
                if let Ok(next) = serde_json::from_value::<PetState>(info["pet"].clone()) {
                    if s.state.behavior != next.behavior
                        || !aieyes_core::pets::same_animation(&s.state, &next)
                    {
                        s.transition = if s.dragged || reduced() {
                            Default::default()
                        } else {
                            crate::pet_frames::WorkTransition::between(
                                &s.state,
                                &next,
                                &info["petAsset"],
                            )
                        };
                        s.start = Instant::now();
                    }
                    s.state = next;
                }
                let asset = info["petAsset"]["spritePath"].as_str().unwrap_or("");
                if asset != s.asset
                    && let Some(sprite) = crate::pet_frames::Sprite::load(&info["petAsset"])
                {
                    s.start = Instant::now();
                    s.transition = Default::default();
                    let width = sprite.cell_width as i32;
                    let height = sprite.cell_height as i32;
                    let decoded = sprite
                        .frames
                        .into_iter()
                        .map(|pixels| {
                            cairo::ImageSurface::create_for_data(
                                pixels,
                                cairo::Format::ARgb32,
                                width,
                                height,
                                width * 4,
                            )
                        })
                        .collect::<Result<Vec<_>, _>>();
                    let cell = (sprite.cell_width, sprite.cell_height);
                    let anchor = (
                        sprite.anchor_x,
                        sprite.anchor_y,
                        sprite.anchor_width,
                        sprite.anchor_height,
                    );
                    if let Ok(frames) = decoded {
                        s.drag_clips = sprite.drag_clips;
                        s.frames = frames;
                        s.sprite_cell = cell;
                        s.sprite_anchor = anchor;
                        s.asset = asset.into();
                        s.shapes.clear();
                        s.shape_key.clear();
                    }
                } else if asset == s.asset
                    && crate::pet_frames::DragClips::timing_changed(&s.info, &info)
                {
                    s.drag_clips = crate::pet_frames::DragClips::from_asset(&info["petAsset"]);
                }
                let next_orbit = crate::pet_orbit::parse_agents(&info);
                if s.orbit_agents.is_empty() && !next_orbit.is_empty() {
                    s.orbit_start = Instant::now();
                }
                if s.orbit_hover.is_some_and(|idx| idx >= next_orbit.len()) {
                    s.orbit_hover = None;
                }
                s.orbit_agents = next_orbit;
                s.info = info;
                apply_surface_size(&mut s, true);
                s.window
                    .set_title(crate::localization::label("Aieyes 桌宠"));
                s.area
                    .set_tooltip_text(Some(&crate::localization::text(&format!(
                        "Aieyes · {}\n单击打开面板 · 拖动移动 · 右键菜单",
                        crate::localization::text(&s.state.label)
                    ))));
                s.area.queue_draw();
                drop(s);
                schedule(surface);
                sync_vfx(surface);
            });
        });
    }
    pub fn visible(&self, visible: bool) {
        let _ = self.app.run_on_main_thread(move || {
            with_surface(|surface| {
                {
                    let mut s = surface.borrow_mut();
                    s.visible = visible;
                    if visible {
                        s.window.show_all();
                    } else {
                        stop_vfx(&mut s);
                        s.window.hide();
                    }
                }
                schedule(surface);
                sync_vfx(surface);
            });
        });
    }
    pub fn position(&self, position: Option<(i32, i32)>) {
        let _ = self.app.run_on_main_thread(move || {
            with_surface(|s| {
                position_surface(&s.borrow(), position, false);
                sync_vfx(s);
            });
        });
    }
    pub fn snap(&self) {
        let _ = self.app.run_on_main_thread(|| {
            with_surface(|s| {
                position_surface(&s.borrow(), None, true);
                sync_vfx(s);
            });
        });
    }
    pub fn geometry(&self) -> Result<(i32, i32, u32, u32, f64), String> {
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        self.app
            .run_on_main_thread(move || {
                let result = with_surface(|s| {
                    let s = s.borrow();
                    let (x, y) = s.window.position();
                    let (w, h) = s.window.size();
                    let scale = s.window.scale_factor();
                    (
                        x * scale,
                        y * scale,
                        (w * scale) as u32,
                        (h * scale) as u32,
                        f64::from(scale),
                    )
                })
                .ok_or_else(|| "桌宠不可用".to_string());
                let _ = send.send(result);
            })
            .map_err(|e| e.to_string())?;
        receive.recv().map_err(|e| e.to_string())?
    }
    pub fn watch_panel(&self, _handle: Option<usize>) {}
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
        let _ = self.app.run_on_main_thread(|| {
            SURFACE.with(|slot| {
                if let Some(s) = slot.borrow_mut().take() {
                    let mut s = s.borrow_mut();
                    if let Some(timer) = s.timer.take() {
                        timer.remove();
                    }
                    stop_vfx(&mut s);
                    if let Some(vfx_win) = s.vfx_window.take() {
                        vfx_win.close();
                    }
                    s.window.close();
                }
            });
        });
    }
}

fn position_surface(s: &Surface, saved: Option<(i32, i32)>, snap: bool) {
    let Some(display) = gdk::Display::default() else {
        return;
    };
    let (w, h) = s.area.size_request();
    let scale = s.window.scale_factor();
    let current = s.window.position();
    let monitor = saved
        .and_then(|(x, y)| display.monitor_at_point(x / scale, y / scale))
        .or_else(|| {
            s.window
                .window()
                .and_then(|w| display.monitor_at_window(&w))
        })
        .or_else(|| display.primary_monitor())
        .or_else(|| display.monitor(0));
    let Some(monitor) = monitor else { return };
    let a = monitor.workarea();
    let (mut x, mut y) = saved
        .map(|(x, y)| (x / scale, y / scale))
        .unwrap_or_else(|| {
            if snap {
                current
            } else {
                (a.x() + a.width() - w - 24, a.y() + (a.height() - h) / 2)
            }
        });
    let right = (a.x() + a.width() - w).max(a.x());
    let bottom = (a.y() + a.height() - h).max(a.y());
    x = x.clamp(a.x(), right);
    y = y.clamp(a.y(), bottom);
    if snap {
        if x - a.x() <= 48 {
            x = a.x();
        } else if right - x <= 48 {
            x = right;
        }
        if y - a.y() <= 48 {
            y = a.y();
        } else if bottom - y <= 48 {
            y = bottom;
        }
    }
    s.window.move_(x, y);
}
fn reduced() -> bool {
    gtk::Settings::default().is_some_and(|s| !s.is_gtk_enable_animations())
}
impl Surface {
    fn animation(&self) -> (&PetState, u64) {
        if self.dragged
            && let Some(drag) = self.drag_clips.selected(self.alternate_drag)
        {
            return (drag, self.drag_start.elapsed().as_millis() as u64);
        }
        self.transition
            .sample(&self.state, self.start.elapsed().as_millis() as u64)
    }

    fn frame_index(&self) -> usize {
        let (state, elapsed) = self.animation();
        frame(state, elapsed, reduced()) as usize
    }
}

fn schedule(surface: &Rc<RefCell<Surface>>) {
    let mut s = surface.borrow_mut();
    if let Some(timer) = s.timer.take() {
        timer.remove();
    }
    let delay = if s.visible {
        let is_reduced = reduced();
        let evolving = s.evolution.is_some();
        let can_evolve = s.info["digimon"]["canEvolve"] == true;
        let (state, elapsed) = s.animation();
        let frame_delay = next_frame_delay(state, elapsed, is_reduced);
        if !is_reduced && evolving {
            Some(16)
        } else if !is_reduced && (!s.orbit_agents.is_empty() || can_evolve) {
            Some(frame_delay.map_or(crate::pet_orbit::PULSE_FRAME_MS, |d| {
                d.min(crate::pet_orbit::PULSE_FRAME_MS)
            }))
        } else {
            frame_delay
        }
    } else {
        None
    };
    if let Some(delay) = delay {
        let weak = Rc::downgrade(surface);
        s.timer = Some(glib::timeout_add_local_once(
            Duration::from_millis(delay.max(1)),
            move || {
                if let Some(surface) = weak.upgrade() {
                    {
                        let mut s = surface.borrow_mut();
                        s.timer = None;
                        if let Some(evo) = &s.evolution
                            && evo.started.elapsed().as_millis() as u64
                                >= crate::pet_digimon::EVOLUTION_DURATION_MS
                        {
                            s.evolution = None;
                            apply_surface_size(&mut s, false);
                        }
                        s.area.queue_draw();
                    }
                    sync_vfx(&surface);
                    schedule(&surface);
                }
            },
        ));
    }
}
fn stop_vfx(s: &mut Surface) {
    s.vfx_engine.clear();
    if let Some(timer) = s.vfx_timer.take() {
        timer.remove();
    }
    s.vfx_surface = None;
    if let Some(win) = &s.vfx_window {
        win.hide();
    }
}

fn ensure_vfx_window(surface: &Rc<RefCell<Surface>>) -> bool {
    if surface.borrow().vfx_window.is_some() {
        return true;
    }
    let Some(application) = surface.borrow().window.application() else {
        return false;
    };
    let win = gtk::ApplicationWindow::new(&application);
    win.set_title("Aieyes VFX");
    win.set_decorated(false);
    win.set_resizable(false);
    win.set_skip_taskbar_hint(true);
    win.set_skip_pager_hint(true);
    win.set_keep_above(true);
    win.set_accept_focus(false);
    win.set_focus_on_map(false);
    win.set_app_paintable(true);
    if let Some(screen) = gtk::prelude::WidgetExt::screen(&win)
        && let Some(visual) = screen.rgba_visual()
    {
        win.set_visual(Some(&visual));
    }
    let css = gtk::CssProvider::new();
    if css
        .load_from_data(b"window { background-color: transparent; box-shadow: none; }")
        .is_ok()
    {
        win.style_context()
            .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    }
    let area = gtk::DrawingArea::new();
    win.add(&area);
    let weak = Rc::downgrade(surface);
    area.connect_draw(move |_, cr| {
        if let Some(surface) = weak.upgrade() {
            let s = surface.borrow();
            if let Some(gdk_win) = s.vfx_window.as_ref().and_then(|w| w.window()) {
                let empty = cairo::Region::create();
                gdk_win.input_shape_combine_region(&empty, 0, 0);
            }
            cr.set_operator(cairo::Operator::Source);
            cr.set_source_rgba(0.0, 0.0, 0.0, 0.0);
            let _ = cr.paint();
            if let Some(img) = &s.vfx_surface {
                let sf = f64::from(s.vfx_scale_factor.max(1));
                cr.set_operator(cairo::Operator::Over);
                let _ = cr.save();
                cr.scale(1.0 / sf, 1.0 / sf);
                if cr.set_source_surface(img, 0.0, 0.0).is_ok() {
                    let _ = cr.paint();
                }
                let _ = cr.restore();
            }
        }
        glib::Propagation::Stop
    });
    let mut s = surface.borrow_mut();
    s.vfx_window = Some(win);
    s.vfx_area = Some(area);
    true
}

fn work_rect_for(s: &Surface) -> crate::digimon_vfx::Rect {
    let Some(display) = gdk::Display::default() else {
        return crate::digimon_vfx::Rect::default();
    };
    let monitor = s
        .window
        .window()
        .and_then(|w| display.monitor_at_window(&w))
        .or_else(|| display.primary_monitor())
        .or_else(|| display.monitor(0));
    let Some(monitor) = monitor else {
        return crate::digimon_vfx::Rect::default();
    };
    let a = monitor.workarea();
    crate::digimon_vfx::Rect {
        x: f64::from(a.x()),
        y: f64::from(a.y()),
        w: f64::from(a.width()),
        h: f64::from(a.height()),
    }
}

fn sprite_is_wide(s: &Surface) -> bool {
    let (cw, ch) = s.sprite_cell;
    let (_, _, aw, ah) = s.sprite_anchor;
    cw > 0 && ch > 0 && aw > 0 && ah > 0 && (aw < cw || ah < ch)
}

fn sprite_wide_reach(s: &Surface) -> f64 {
    if !sprite_is_wide(s) {
        return 0.0;
    }
    let (cw, _) = s.sprite_cell;
    let (ax, _, aw, _) = s.sprite_anchor;
    let right = cw.saturating_sub(ax.saturating_add(aw));
    f64::from(right.max(ax)) * (132.0 / f64::from(aw.max(1)))
}

fn sprite_body_src(s: &Surface, flipped_left: bool) -> (f64, f64, f64, f64) {
    let (cw, ch) = s.sprite_cell;
    let (ax, ay, aw, ah) = s.sprite_anchor;
    let w = if aw > 0 && aw <= cw { aw } else { cw.max(1) };
    let h = if ah > 0 && ah <= ch { ah } else { ch.max(1) };
    let x = if flipped_left {
        cw.saturating_sub(ax.saturating_add(w))
    } else {
        ax.min(cw.saturating_sub(w))
    };
    let y = ay.min(ch.saturating_sub(h));
    (f64::from(x), f64::from(y), f64::from(w), f64::from(h))
}

fn sync_vfx(surface: &Rc<RefCell<Surface>>) {
    let next_delay: Option<u64> = {
        let mut s = surface.borrow_mut();
        if let Some(timer) = s.vfx_timer.take() {
            timer.remove();
        }
        let digimon_enabled = s.info["digimon"]["enabled"] == true;
        let user_scale = normalized_scale(s.info["petScale"].as_f64().unwrap_or(1.0));
        let (wx, wy) = s.window.position();
        let (ww, _) = s.area.size_request();
        let work_rect = work_rect_for(&s);
        let max_reach =
            crate::digimon_vfx::max_reach_for_state(&s.state).max(sprite_wide_reach(&s));
        let flip_left = crate::digimon_vfx::should_flip_left(
            digimon_enabled,
            f64::from(wx),
            f64::from(wx + ww),
            work_rect.x,
            work_rect.x + work_rect.w,
            max_reach,
            user_scale,
        );
        if s.vfx_flip_left != flip_left {
            s.vfx_flip_left = flip_left;
            s.shape_key.clear();
            s.area.queue_draw();
        }
        if sprite_is_wide(&s) {
            s.vfx_engine.clear();
            if !s.visible || s.dragged {
                s.vfx_surface = None;
                if let Some(win) = &s.vfx_window {
                    win.hide();
                }
                None
            } else {
                let has_orbit = !s.orbit_agents.is_empty();
                let (orbit_x, pad_top) = orbit_padding(has_orbit);
                let (extra_left, _) = digimon_extra_padding(&s);
                let pad_x = orbit_x + extra_left;
                let body_x = f64::from(wx) + (pad_x + 6.0) * user_scale;
                let body_y = f64::from(wy) + pad_top * user_scale;
                let (cw, ch) = s.sprite_cell;
                let (src_x, src_y, aw, ah) = sprite_body_src(&s, flip_left);
                let sx = 132.0 * user_scale / aw;
                let sy = 143.0 * user_scale / ah;
                let log_w = (f64::from(cw) * sx).round() as i32;
                let log_h = (f64::from(ch) * sy).round() as i32;
                let win_x = (body_x - src_x * sx).round() as i32;
                let win_y = (body_y - src_y * sy).round() as i32;
                let sf = s.window.scale_factor().max(1);
                let phys_w = log_w * sf;
                let phys_h = log_h * sf;
                let index = s.frame_index();
                let rendered = if phys_w > 8
                    && phys_h > 8
                    && let Some(src_img) = s.frames.get(index)
                    && let Ok(out) =
                        cairo::ImageSurface::create(cairo::Format::ARgb32, phys_w, phys_h)
                {
                    if let Ok(cr) = cairo::Context::new(&out) {
                        let _ = cr.save();
                        cr.scale(f64::from(sf), f64::from(sf));
                        if flip_left {
                            cr.translate(f64::from(log_w), 0.0);
                            cr.scale(-sx, sy);
                        } else {
                            cr.scale(sx, sy);
                        }
                        if cr.set_source_surface(src_img, 0.0, 0.0).is_ok() {
                            cr.source().set_filter(cairo::Filter::Best);
                            let _ = cr.paint();
                        }
                        let _ = cr.restore();
                        // Clear body box rendered on main window to prevent double-alpha edges.
                        cr.set_operator(cairo::Operator::Clear);
                        cr.rectangle(
                            (body_x - f64::from(win_x)) * f64::from(sf),
                            (body_y - f64::from(win_y)) * f64::from(sf),
                            132.0 * user_scale * f64::from(sf),
                            143.0 * user_scale * f64::from(sf),
                        );
                        let _ = cr.fill();
                    }
                    Some(out)
                } else {
                    None
                };
                drop(s);
                if let Some(img) = rendered
                    && ensure_vfx_window(surface)
                {
                    let mut s = surface.borrow_mut();
                    s.vfx_surface = Some(img);
                    s.vfx_scale_factor = sf;
                    if let (Some(win), Some(area)) = (&s.vfx_window, &s.vfx_area) {
                        if area.size_request() != (log_w, log_h) {
                            area.set_size_request(log_w, log_h);
                            win.resize(log_w, log_h);
                        }
                        win.move_(win_x, win_y);
                        if !win.is_visible() {
                            win.show_all();
                        }
                        if let Some(gdk_win) = win.window() {
                            let empty = cairo::Region::create();
                            gdk_win.input_shape_combine_region(&empty, 0, 0);
                        }
                        area.queue_draw();
                    }
                }
                None
            }
        } else if !digimon_enabled || !s.visible || s.dragged || reduced() {
            stop_vfx(&mut s);
            None
        } else {
            let vfx_path = s.info["digimon"]["vfxSpritePath"]
                .as_str()
                .unwrap_or("")
                .to_owned();
            if !vfx_path.is_empty() && s.vfx_atlas.as_ref().is_none_or(|a| a.path != vfx_path) {
                s.vfx_atlas = crate::digimon_vfx::VfxAtlas::load(&vfx_path);
            }
            if s.vfx_atlas.is_none() {
                stop_vfx(&mut s);
                None
            } else {
                let has_orbit = !s.orbit_agents.is_empty();
                let (orbit_x, pad_top) = orbit_padding(has_orbit);
                let (extra_left, _) = digimon_extra_padding(&s);
                let pad_x = orbit_x + extra_left;
                let sprite_rect = crate::digimon_vfx::Rect {
                    x: f64::from(wx) + (pad_x + 6.0) * user_scale,
                    y: f64::from(wy) + pad_top * user_scale,
                    w: 132.0 * user_scale,
                    h: 143.0 * user_scale,
                };
                let now_ms = s.vfx_clock.elapsed().as_millis() as u64;
                let anim_elapsed_ms = s.start.elapsed().as_millis() as u64;
                let state_clone = s.state.clone();
                let active = s.vfx_engine.step(
                    now_ms,
                    true,
                    false,
                    &state_clone,
                    anim_elapsed_ms,
                    sprite_rect,
                    user_scale,
                    flip_left,
                );
                if !active {
                    s.vfx_surface = None;
                    if let Some(win) = &s.vfx_window {
                        win.hide();
                    }
                    crate::digimon_vfx::VfxEngine::has_vfx_spec(&state_clone)
                        .then_some(crate::digimon_vfx::VFX_POLL_MS)
                } else {
                    let overlay = s.vfx_engine.corridor_rect(
                        &state_clone,
                        sprite_rect,
                        work_rect,
                        user_scale,
                        flip_left,
                    );
                    let cmds = s.vfx_engine.render_commands(now_ms, sprite_rect, overlay);
                    let sf = s.window.scale_factor().max(1);
                    let log_w = overlay.w.round() as i32;
                    let log_h = overlay.h.round() as i32;
                    let phys_w = log_w * sf;
                    let phys_h = log_h * sf;
                    let rendered = if phys_w > 8
                        && phys_h > 8
                        && let Some(atlas) = s.vfx_atlas.as_ref()
                    {
                        let mut buf = vec![0u8; (phys_w * phys_h * 4) as usize];
                        crate::digimon_vfx::rasterize(
                            &cmds,
                            atlas,
                            &mut buf,
                            phys_w as usize,
                            phys_h as usize,
                            f64::from(sf),
                        );
                        cairo::ImageSurface::create_for_data(
                            buf,
                            cairo::Format::ARgb32,
                            phys_w,
                            phys_h,
                            phys_w * 4,
                        )
                        .ok()
                    } else {
                        None
                    };
                    drop(s);
                    if let Some(img) = rendered
                        && ensure_vfx_window(surface)
                    {
                        let mut s = surface.borrow_mut();
                        s.vfx_surface = Some(img);
                        s.vfx_scale_factor = sf;
                        if let (Some(win), Some(area)) = (&s.vfx_window, &s.vfx_area) {
                            if area.size_request() != (log_w, log_h) {
                                area.set_size_request(log_w, log_h);
                                win.resize(log_w, log_h);
                            }
                            win.move_(overlay.x.round() as i32, overlay.y.round() as i32);
                            if !win.is_visible() {
                                win.show_all();
                            }
                            if let Some(gdk_win) = win.window() {
                                let empty = cairo::Region::create();
                                gdk_win.input_shape_combine_region(&empty, 0, 0);
                            }
                            area.queue_draw();
                        }
                    }
                    Some(crate::digimon_vfx::VFX_FRAME_MS)
                }
            }
        }
    };
    if let Some(delay) = next_delay {
        let weak = Rc::downgrade(surface);
        surface.borrow_mut().vfx_timer = Some(glib::timeout_add_local_once(
            Duration::from_millis(delay.max(1)),
            move || {
                if let Some(surface) = weak.upgrade() {
                    surface.borrow_mut().vfx_timer = None;
                    sync_vfx(&surface);
                }
            },
        ));
    }
}

fn rounded(cr: &cairo::Context, x: f64, y: f64, w: f64, h: f64, r: f64) {
    use std::f64::consts::{FRAC_PI_2, PI};
    cr.new_sub_path();
    cr.arc(x + w - r, y + r, r, -FRAC_PI_2, 0.0);
    cr.arc(x + w - r, y + h - r, r, 0.0, FRAC_PI_2);
    cr.arc(x + r, y + h - r, r, FRAC_PI_2, PI);
    cr.arc(x + r, y + r, r, PI, PI + FRAC_PI_2);
    cr.close_path();
}
fn digimon_extra_padding(s: &Surface) -> (f64, f64) {
    if s.evolution.is_some() {
        return (0.0, 0.0);
    }
    let hud = crate::pet_digimon::parse_hud(&s.info);
    crate::pet_digimon::extra_padding(hud.as_ref(), s.hover && !s.dragged, s.digimon_flip_left)
}

fn should_flip_digimon_left(s: &Surface, scale: f64) -> bool {
    let Some(display) = gdk::Display::default() else {
        return false;
    };
    let monitor = s
        .window
        .window()
        .and_then(|w| display.monitor_at_window(&w))
        .or_else(|| display.primary_monitor())
        .or_else(|| display.monitor(0));
    let Some(monitor) = monitor else {
        return false;
    };
    let work = monitor.workarea();
    let (wx, _) = s.window.position();
    let (ww, _) = s.area.size_request();
    let need = ((crate::pet_digimon::HOVER_CARD_WIDTH + crate::pet_digimon::HOVER_CARD_GAP) * scale)
        .ceil() as i32;
    wx + ww + need > work.x() + work.width()
}

fn apply_surface_size(s: &mut Surface, clamp_on_pad_change: bool) {
    let scale = normalized_scale(s.info["petScale"].as_f64().unwrap_or(1.0));
    let has_orbit = !s.orbit_agents.is_empty();
    let (base_w, logical_h) = canvas_size(&s.state, has_orbit);
    let (orbit_x, orbit_top) = orbit_padding(has_orbit);
    let (extra_left, extra_right) = digimon_extra_padding(s);
    let logical_w = base_w + extra_left + extra_right;
    let next_pad = (orbit_x + extra_left, orbit_top);
    let old_pad = s.applied_pad;
    s.applied_pad = next_pad;
    let size = (
        (logical_w * scale).round() as i32,
        (logical_h * scale).round() as i32,
    );
    if s.area.size_request() != size {
        s.area.set_size_request(size.0, size.1);
        s.window.resize(size.0, size.1);
        if old_pad != next_pad {
            let (wx, wy) = s.window.position();
            let dx = ((next_pad.0 - old_pad.0) * scale).round() as i32;
            let dy = ((next_pad.1 - old_pad.1) * scale).round() as i32;
            s.window.move_(wx - dx, wy - dy);
            if clamp_on_pad_change {
                position_surface(s, None, false);
            }
        }
    }
    s.shape_key.clear();
    s.area.queue_draw();
}

fn paint(s: &Surface, cr: &cairo::Context) -> Result<(), cairo::Error> {
    cr.set_operator(cairo::Operator::Source);
    cr.set_source_rgba(0.0, 0.0, 0.0, 0.0);
    cr.paint()?;
    cr.set_operator(cairo::Operator::Over);
    let scale = normalized_scale(s.info["petScale"].as_f64().unwrap_or(1.0));
    cr.scale(scale, scale);
    let has_orbit = !s.orbit_agents.is_empty();
    let (orbit_x, pad_top) = orbit_padding(has_orbit);
    let (extra_left, _) = digimon_extra_padding(s);
    let pad_x = orbit_x + extra_left;
    let index = s.frame_index();
    let hud_opt = if s.evolution.is_some() {
        None
    } else {
        crate::pet_digimon::parse_hud(&s.info)
    };
    if let Some(evo) = &s.evolution {
        let ew = 196usize;
        let eh = 196usize;
        let mut buf = vec![0u8; ew * eh * 4];
        let t = (evo.started.elapsed().as_millis() as f32
            / crate::pet_digimon::EVOLUTION_DURATION_MS as f32)
            .clamp(0.0, 1.0);
        crate::pet_digimon::compose_evolution_frame(
            &mut buf,
            ew,
            eh,
            ew as f32 / 2.0,
            eh as f32 / 2.0,
            132.0,
            143.0,
            &evo.from_bgra,
            evo.from_w,
            evo.from_h,
            &evo.to_bgra,
            evo.to_w,
            evo.to_h,
            t,
            evo.accent_rgb,
        );
        if let Ok(surf) = cairo::ImageSurface::create_for_data(
            buf,
            cairo::Format::ARgb32,
            ew as i32,
            eh as i32,
            (ew * 4) as i32,
        ) {
            cr.save()?;
            cr.set_source_surface(
                &surf,
                pad_x + 72.0 - ew as f64 / 2.0,
                pad_top + 71.5 - eh as f64 / 2.0,
            )?;
            cr.paint()?;
            cr.restore()?;
        }
    } else if let Some(image) = s.frames.get(index) {
        let can_evolve = hud_opt.as_ref().is_some_and(|h| h.can_evolve);
        if can_evolve {
            let gw = 160i32;
            let gh = 171i32;
            if let Ok(mut tmp) = cairo::ImageSurface::create(cairo::Format::ARgb32, gw, gh) {
                if let Ok(tcr) = cairo::Context::new(&tmp) {
                    let (ax, ay, aw, ah) = if sprite_is_wide(s) {
                        let (ax, ay, aw, ah) = s.sprite_anchor;
                        (f64::from(ax), f64::from(ay), f64::from(aw), f64::from(ah))
                    } else {
                        (
                            0.0,
                            0.0,
                            f64::from(image.width()),
                            f64::from(image.height()),
                        )
                    };
                    let _ = tcr.save();
                    tcr.rectangle(14.0, 14.0, 132.0, 143.0);
                    tcr.clip();
                    if s.vfx_flip_left {
                        tcr.translate(14.0 + 132.0, 14.0);
                        tcr.scale(-132.0 / aw, 143.0 / ah);
                        tcr.translate(-ax, -ay);
                    } else {
                        tcr.translate(14.0, 14.0);
                        tcr.scale(132.0 / aw, 143.0 / ah);
                        tcr.translate(-ax, -ay);
                    }
                    let _ = tcr.set_source_surface(image, 0.0, 0.0);
                    tcr.source().set_filter(cairo::Filter::Best);
                    let _ = tcr.paint();
                    let _ = tcr.restore();
                }
                tmp.flush();
                if let Ok(mut data) = tmp.data() {
                    let pulse = crate::pet_digimon::evolve_glow_pulse(
                        s.orbit_start.elapsed().as_millis() as u64,
                        reduced(),
                    );
                    crate::pet_digimon::apply_white_edge_glow(
                        &mut data,
                        gw as usize,
                        gh as usize,
                        pulse,
                    );
                }
                tmp.mark_dirty();
                cr.save()?;
                cr.set_source_surface(&tmp, pad_x + 6.0 - 14.0, pad_top - 14.0)?;
                cr.paint()?;
                cr.restore()?;
            }
        } else {
            cr.save()?;
            cr.rectangle(pad_x + 6.0, pad_top, 132.0, 143.0);
            cr.clip();
            let (ax, ay, aw, ah) = if sprite_is_wide(s) {
                let (ax, ay, aw, ah) = s.sprite_anchor;
                (f64::from(ax), f64::from(ay), f64::from(aw), f64::from(ah))
            } else {
                (
                    0.0,
                    0.0,
                    f64::from(image.width()),
                    f64::from(image.height()),
                )
            };
            if s.vfx_flip_left {
                cr.translate(pad_x + 6.0 + 132.0, pad_top);
                cr.scale(-132.0 / aw, 143.0 / ah);
                cr.translate(-ax, -ay);
            } else {
                cr.translate(pad_x + 6.0, pad_top);
                cr.scale(132.0 / aw, 143.0 / ah);
                cr.translate(-ax, -ay);
            }
            cr.set_source_surface(image, 0.0, 0.0)?;
            cr.source().set_filter(cairo::Filter::Best);
            cr.paint()?;
            cr.restore()?;
        }
    }
    if s.info["showCount"] == true
        && let Some(count) = s.info["activeCount"].as_u64().filter(|n| *n > 0)
    {
        let text = if count > 99 {
            "99+".into()
        } else {
            count.to_string()
        };
        let layout = s.area.create_pango_layout(Some(&text));
        layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
            "HarmonyOS Sans SC 9",
        )));
        let (width, height) = layout.pixel_size();
        let width = f64::from(width + 10);
        rounded(cr, pad_x + 144.0 - width, pad_top + 18.0, width, 20.0, 10.0);
        cr.set_source_rgb(0.30, 0.35, 0.85);
        cr.fill()?;
        cr.set_source_rgb(1.0, 1.0, 1.0);
        cr.move_to(
            pad_x + 149.0 - width,
            pad_top + 18.0 + (20.0 - f64::from(height)) / 2.0,
        );
        pangocairo::functions::show_layout(cr, &layout);
    }
    let dark = gtk::Settings::default().is_some_and(|s| s.is_gtk_application_prefer_dark_theme());
    if has_orbit {
        cr.save()?;
        cr.translate(extra_left, 0.0);
        paint_orbit_nodes(s, cr, dark)?;
        cr.restore()?;
    }
    if let Some(hud) = &hud_opt {
        paint_digimon_hud(s, cr, hud, pad_x, pad_top, dark)?;
    }
    let label = crate::localization::text(&s.state.label);
    let layout = s.area.create_pango_layout(Some(&label));
    layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
        "HarmonyOS Sans SC 9",
    )));
    layout.set_alignment(gtk::pango::Alignment::Center);
    let (width, height) = layout.pixel_size();
    let w = f64::from(width + 24).min(140.0);
    let h = f64::from(height + 6);
    let x = pad_x + (144.0 - w) / 2.0;
    let y = pad_top + aieyes_core::pets::height(&s.state) - h - 4.0;
    rounded(cr, x, y, w, h, 10.0);
    if dark {
        cr.set_source_rgb(0.125, 0.153, 0.208);
    } else {
        cr.set_source_rgb(0.965, 0.973, 0.988);
    }
    cr.fill()?;
    let rgb = crate::phase_colors::rgb(s.info["phase"].as_str().unwrap_or("idle"), dark);
    cr.set_source_rgb(
        f64::from(rgb[0]) / 255.0,
        f64::from(rgb[1]) / 255.0,
        f64::from(rgb[2]) / 255.0,
    );
    cr.arc(x + 8.0, y + h / 2.0, 2.5, 0.0, std::f64::consts::TAU);
    cr.fill()?;
    if dark {
        cr.set_source_rgb(0.93, 0.95, 0.99);
    } else {
        cr.set_source_rgb(0.14, 0.19, 0.29);
    }
    cr.move_to(x + 16.0, y + 3.0);
    pangocairo::functions::show_layout(cr, &layout);
    Ok(())
}

fn paint_digimon_hud(
    s: &Surface,
    cr: &cairo::Context,
    hud: &crate::pet_digimon::DigimonHudData,
    origin_x: f64,
    pad_top: f64,
    dark: bool,
) -> Result<(), cairo::Error> {
    let [ar, ag, ab] = hud.accent_rgb;
    let (r, g, b) = (
        f64::from(ar) / 255.0,
        f64::from(ag) / 255.0,
        f64::from(ab) / 255.0,
    );
    let hovered = s.hover && !s.dragged;
    if !hovered {
        if hud.can_evolve {
            let bw = crate::pet_digimon::EVOLVE_BUBBLE_WIDTH;
            let bh = crate::pet_digimon::EVOLVE_BUBBLE_HEIGHT;
            let bx = if s.digimon_flip_left {
                0.0
            } else {
                origin_x + 144.0 + crate::pet_digimon::EVOLVE_BUBBLE_GAP
            };
            let by = pad_top + 28.0;
            rounded(cr, bx, by, bw, bh, 11.0);
            if dark {
                cr.set_source_rgba(0.11, 0.14, 0.19, 0.95);
            } else {
                cr.set_source_rgba(0.97, 0.98, 0.99, 0.96);
            }
            cr.fill_preserve()?;
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.82);
            cr.set_line_width(1.2);
            cr.stroke()?;

            let title = if hud.pending_evolutions > 1 {
                format!(
                    "✦ {} ×{}",
                    crate::localization::label("可进化"),
                    hud.pending_evolutions
                )
            } else {
                format!("✦ {}", crate::localization::label("可进化"))
            };
            let title_layout = s.area.create_pango_layout(Some(&title));
            title_layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
                "HarmonyOS Sans SC Bold 8.5",
            )));
            if dark {
                cr.set_source_rgb(0.96, 0.97, 0.99);
            } else {
                cr.set_source_rgb(0.12, 0.16, 0.23);
            }
            cr.move_to(bx + 9.0, by + 8.0);
            pangocairo::functions::show_layout(cr, &title_layout);

            if let Some(target) = &hud.evolve_target_name {
                let sub = format!("→ {target}");
                let sub_layout = s.area.create_pango_layout(Some(&sub));
                sub_layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
                    "HarmonyOS Sans SC 7.8",
                )));
                if dark {
                    cr.set_source_rgb(0.62, 0.69, 0.79);
                } else {
                    cr.set_source_rgb(0.39, 0.45, 0.55);
                }
                cr.move_to(bx + 9.0, by + 25.0);
                pangocairo::functions::show_layout(cr, &sub_layout);
            }

            rounded(cr, bx + 9.0, by + 46.0, bw - 18.0, 23.0, 7.0);
            cr.set_source_rgb(r, g, b);
            cr.fill_preserve()?;
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.65);
            cr.set_line_width(0.9);
            cr.stroke()?;
            let btn_layout = s
                .area
                .create_pango_layout(Some(crate::localization::label("进化")));
            btn_layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
                "HarmonyOS Sans SC Bold 8.2",
            )));
            let (tw, th) = btn_layout.pixel_size();
            cr.set_source_rgb(1.0, 1.0, 1.0);
            cr.move_to(
                bx + 9.0 + (bw - 18.0 - f64::from(tw)) / 2.0,
                by + 46.0 + (23.0 - f64::from(th)) / 2.0,
            );
            pangocairo::functions::show_layout(cr, &btn_layout);
            return Ok(());
        }
        if !hud.always_show_progress {
            return Ok(());
        }
        let bar_w = 3.5;
        let bar_h = 76.0;
        let x = origin_x + 144.0 + 4.5;
        let y = pad_top + 32.0;
        rounded(cr, x, y, bar_w, bar_h, bar_w / 2.0);
        if dark {
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.15);
        } else {
            cr.set_source_rgba(0.10, 0.14, 0.22, 0.12);
        }
        cr.fill()?;
        let fill_h = (bar_h * hud.progress).max(bar_w);
        rounded(cr, x, y + bar_h - fill_h, bar_w, fill_h, bar_w / 2.0);
        cr.set_source_rgba(r, g, b, if hud.is_max_stage { 0.58 } else { 0.45 });
        cr.fill()?;
        if hud.progress > 0.04 && !hud.is_max_stage {
            cr.set_source_rgba(r, g, b, 0.78);
            cr.arc(
                x + bar_w / 2.0,
                y + bar_h - fill_h + bar_w / 2.0,
                bar_w / 2.0,
                0.0,
                std::f64::consts::TAU,
            );
            cr.fill()?;
        }
        return Ok(());
    }

    let card_w = crate::pet_digimon::HOVER_CARD_WIDTH;
    let card_h = crate::pet_digimon::HOVER_CARD_HEIGHT;
    let card_x = if s.digimon_flip_left {
        0.0
    } else {
        origin_x + 144.0 + crate::pet_digimon::HOVER_CARD_GAP
    };
    let card_y = pad_top + 16.0;
    rounded(cr, card_x, card_y, card_w, card_h, 11.0);
    if dark {
        cr.set_source_rgba(0.11, 0.14, 0.19, 0.95);
    } else {
        cr.set_source_rgba(0.97, 0.98, 0.99, 0.96);
    }
    cr.fill_preserve()?;
    if dark {
        cr.set_source_rgba(0.60, 0.69, 0.82, 0.26);
    } else {
        cr.set_source_rgba(0.39, 0.45, 0.55, 0.22);
    }
    cr.set_line_width(1.0);
    cr.stroke()?;

    let inner_x = card_x + 10.0;
    let inner_w = card_w - 20.0;

    // Header: stage level + name & %/MAX
    let title = format!("{} · {}", hud.stage_level, hud.stage_name);
    let title_layout = s.area.create_pango_layout(Some(&title));
    title_layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
        "HarmonyOS Sans SC Bold 8.5",
    )));
    if dark {
        cr.set_source_rgb(0.95, 0.96, 0.99);
    } else {
        cr.set_source_rgb(0.12, 0.16, 0.23);
    }
    cr.move_to(inner_x, card_y + 10.0);
    pangocairo::functions::show_layout(cr, &title_layout);

    let pct_layout = s.area.create_pango_layout(Some(&hud.pct_text));
    pct_layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
        "HarmonyOS Sans SC Bold 8.5",
    )));
    let (pw, _) = pct_layout.pixel_size();
    cr.set_source_rgb(r, g, b);
    cr.move_to(inner_x + inner_w - f64::from(pw), card_y + 10.0);
    pangocairo::functions::show_layout(cr, &pct_layout);

    // Progress bar
    let bar_y = card_y + 32.0;
    let bar_h = 6.0;
    rounded(cr, inner_x, bar_y, inner_w, bar_h, bar_h / 2.0);
    if dark {
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.18);
    } else {
        cr.set_source_rgba(0.12, 0.16, 0.23, 0.13);
    }
    cr.fill()?;
    let fill_w = (inner_w * hud.progress).max(if hud.progress > 0.0 { bar_h } else { 0.0 });
    if fill_w > 0.0 {
        rounded(cr, inner_x, bar_y, fill_w, bar_h, bar_h / 2.0);
        cr.set_source_rgb(r, g, b);
        cr.fill()?;
    }

    // 6-stage evolution pips
    let pip_y = card_y + 47.0;
    let count = hud.stage_count.max(1);
    let step = if count > 1 {
        (inner_w - 6.0) / (count - 1) as f64
    } else {
        0.0
    };
    for idx in 0..count {
        let cx = inner_x + 3.0 + idx as f64 * step;
        let radius = if idx == hud.active_stage_index {
            3.2
        } else {
            2.2
        };
        if idx <= hud.active_stage_index {
            cr.set_source_rgb(r, g, b);
        } else if dark {
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.22);
        } else {
            cr.set_source_rgba(0.12, 0.16, 0.23, 0.18);
        }
        cr.arc(cx, pip_y, radius, 0.0, std::f64::consts::TAU);
        cr.fill()?;
    }

    // Token readout
    let token_line = format!("{} · {}", hud.tokens_text, hud.remaining_text);
    let token_layout = s.area.create_pango_layout(Some(&token_line));
    token_layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
        "HarmonyOS Sans SC 7.8",
    )));
    if dark {
        cr.set_source_rgb(0.62, 0.69, 0.79);
    } else {
        cr.set_source_rgb(0.39, 0.45, 0.55);
    }
    cr.move_to(inner_x, card_y + 58.0);
    pangocairo::functions::show_layout(cr, &token_layout);

    // Evolve CTA when ready, otherwise active skill chip
    if hud.can_evolve {
        rounded(cr, inner_x, card_y + 92.0, inner_w, 22.0, 6.0);
        cr.set_source_rgb(r, g, b);
        cr.fill_preserve()?;
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.65);
        cr.set_line_width(0.8);
        cr.stroke()?;
        let btn_layout = s
            .area
            .create_pango_layout(Some(crate::localization::label("立即进化")));
        btn_layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
            "HarmonyOS Sans SC Bold 8",
        )));
        let (tw, th) = btn_layout.pixel_size();
        cr.set_source_rgb(1.0, 1.0, 1.0);
        cr.move_to(
            inner_x + (inner_w - f64::from(tw)) / 2.0,
            card_y + 92.0 + (22.0 - f64::from(th)) / 2.0,
        );
        pangocairo::functions::show_layout(cr, &btn_layout);
    } else if let Some(skill) = &hud.skill_text {
        rounded(cr, inner_x, card_y + 82.0, inner_w, 22.0, 6.0);
        cr.set_source_rgba(r, g, b, if dark { 0.18 } else { 0.12 });
        cr.fill()?;
        let skill_layout = s.area.create_pango_layout(Some(skill));
        skill_layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
            "HarmonyOS Sans SC Bold 8",
        )));
        cr.set_source_rgb(r, g, b);
        cr.move_to(inner_x + 7.0, card_y + 86.0);
        pangocairo::functions::show_layout(cr, &skill_layout);
    }
    Ok(())
}

fn paint_orbit_nodes(s: &Surface, cr: &cairo::Context, dark: bool) -> Result<(), cairo::Error> {
    let slots = orbit_slots(s.orbit_agents.len());
    let elapsed_ms = s.orbit_start.elapsed().as_millis() as u64;
    let is_reduced = reduced();
    let selected = s.info["orbitAgent"].as_str();

    for (index, (agent, slot)) in s.orbit_agents.iter().zip(slots.iter()).enumerate() {
        let is_selected = selected == Some(agent.provider.as_str());
        let is_hovered = s.orbit_hover == Some(index);
        let boost = if is_hovered || is_selected { 1.08 } else { 1.0 };
        let radius = (ORBIT_NODE_SIZE / 2.0) * boost;
        let (cx, cy) = (slot.cx, slot.cy);

        // 1. Breathing halo
        let (halo_alpha, halo_scale) =
            crate::pet_orbit::pulse_metrics(elapsed_ms, index, agent.phase, is_reduced);
        let [pr, pg, pb] = crate::pet_orbit::pulse_rgb(agent, dark);
        cr.save()?;
        cr.set_source_rgba(
            f64::from(pr) / 255.0,
            f64::from(pg) / 255.0,
            f64::from(pb) / 255.0,
            halo_alpha,
        );
        cr.set_line_width(2.4);
        cr.arc(
            cx,
            cy,
            radius * halo_scale + 1.5,
            0.0,
            std::f64::consts::TAU,
        );
        cr.stroke()?;
        cr.restore()?;

        // 2. Disc backdrop + border
        cr.save()?;
        cr.arc(cx, cy, radius, 0.0, std::f64::consts::TAU);
        if dark {
            cr.set_source_rgba(0.137, 0.161, 0.212, 0.92);
        } else {
            cr.set_source_rgba(0.973, 0.980, 0.988, 0.94);
        }
        cr.fill_preserve()?;
        if is_selected {
            if dark {
                cr.set_source_rgba(0.639, 0.702, 1.0, 1.0);
            } else {
                cr.set_source_rgba(0.333, 0.400, 0.851, 1.0);
            }
            cr.set_line_width(1.6);
        } else {
            if dark {
                cr.set_source_rgba(0.529, 0.580, 0.678, 0.40);
            } else {
                cr.set_source_rgba(0.482, 0.529, 0.616, 0.34);
            }
            cr.set_line_width(0.9);
        }
        cr.stroke()?;
        cr.restore()?;

        // 3. Quota ring
        let is_overflow = agent.provider == ORBIT_OVERFLOW_PROVIDER;
        let ring_r = radius - 2.2;
        let ring_width = 2.4;
        if !is_overflow {
            let ring = agent
                .quota
                .as_ref()
                .map(|q| &q.ring)
                .unwrap_or(&Ring::Empty);
            cr.save()?;
            cr.set_line_cap(cairo::LineCap::Round);
            cr.set_line_width(ring_width);
            let set_track = |cr: &cairo::Context| {
                if dark {
                    cr.set_source_rgba(1.0, 1.0, 1.0, 0.24);
                } else {
                    cr.set_source_rgba(0.145, 0.145, 0.157, 0.17);
                }
            };
            match ring {
                Ring::Duo { top, bottom } => {
                    let half = (ring_width / 2.0 + 0.8) / ring_r;
                    let span = std::f64::consts::PI - 2.0 * half;
                    set_track(cr);
                    cr.arc(
                        cx,
                        cy,
                        ring_r,
                        std::f64::consts::PI + half,
                        std::f64::consts::TAU - half,
                    );
                    cr.stroke()?;
                    cr.arc_negative(cx, cy, ring_r, std::f64::consts::PI - half, half);
                    cr.stroke()?;
                    let top_rem = top.remaining.clamp(0.0, 100.0);
                    if top_rem > 0.0 {
                        let [r, g, b] = crate::pet_orbit::quota_arc_rgb(
                            &agent.display_provider,
                            top.remaining,
                            dark,
                        );
                        cr.set_source_rgb(
                            f64::from(r) / 255.0,
                            f64::from(g) / 255.0,
                            f64::from(b) / 255.0,
                        );
                        cr.arc(
                            cx,
                            cy,
                            ring_r,
                            std::f64::consts::PI + half,
                            std::f64::consts::PI + half + (span * top_rem / 100.0).max(0.02),
                        );
                        cr.stroke()?;
                    }
                    let bot_rem = bottom.remaining.clamp(0.0, 100.0);
                    if bot_rem > 0.0 {
                        let [r, g, b] = crate::pet_orbit::quota_arc_rgb(
                            &agent.display_provider,
                            bottom.remaining,
                            dark,
                        );
                        cr.set_source_rgb(
                            f64::from(r) / 255.0,
                            f64::from(g) / 255.0,
                            f64::from(b) / 255.0,
                        );
                        cr.arc_negative(
                            cx,
                            cy,
                            ring_r,
                            std::f64::consts::PI - half,
                            std::f64::consts::PI - half - (span * bot_rem / 100.0).max(0.02),
                        );
                        cr.stroke()?;
                    }
                }
                Ring::Single { top } => {
                    set_track(cr);
                    cr.arc(cx, cy, ring_r, 0.0, std::f64::consts::TAU);
                    cr.stroke()?;
                    let rem = top.remaining.clamp(0.0, 100.0);
                    if rem > 0.0 {
                        let [r, g, b] = crate::pet_orbit::quota_arc_rgb(
                            &agent.display_provider,
                            top.remaining,
                            dark,
                        );
                        cr.set_source_rgb(
                            f64::from(r) / 255.0,
                            f64::from(g) / 255.0,
                            f64::from(b) / 255.0,
                        );
                        let start = -std::f64::consts::FRAC_PI_2;
                        cr.arc(
                            cx,
                            cy,
                            ring_r,
                            start,
                            start + (std::f64::consts::TAU * rem / 100.0).max(0.02),
                        );
                        cr.stroke()?;
                    }
                }
                Ring::Coin { low, .. } => {
                    let [r, g, b] = if *low {
                        if dark {
                            [0xff, 0x92, 0x9c]
                        } else {
                            [0xb8, 0x32, 0x45]
                        }
                    } else {
                        crate::pet_orbit::provider_rgb(&agent.display_provider, dark)
                    };
                    cr.set_line_width(1.8);
                    cr.set_source_rgba(
                        f64::from(r) / 255.0,
                        f64::from(g) / 255.0,
                        f64::from(b) / 255.0,
                        0.65,
                    );
                    cr.arc(cx, cy, ring_r, 0.0, std::f64::consts::TAU);
                    cr.stroke()?;
                }
                Ring::Empty => {
                    set_track(cr);
                    cr.set_line_width(1.6);
                    cr.set_dash(&[1.5, 3.0], 0.0);
                    cr.arc(cx, cy, ring_r, 0.0, std::f64::consts::TAU);
                    cr.stroke()?;
                }
            }
            cr.restore()?;
        }

        // 4. Center provider icon or +N overflow label
        if is_overflow {
            let text = format!("+{}", agent.overflow_providers.len());
            let layout = s.area.create_pango_layout(Some(&text));
            layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
                "HarmonyOS Sans SC Bold 8",
            )));
            let (tw, th) = layout.pixel_size();
            if dark {
                cr.set_source_rgb(0.93, 0.95, 0.99);
            } else {
                cr.set_source_rgb(0.14, 0.19, 0.29);
            }
            cr.move_to(cx - f64::from(tw) / 2.0, cy - f64::from(th) / 2.0);
            pangocairo::functions::show_layout(cr, &layout);
        } else if let Some(icon) = crate::pet_icons::load(&agent.display_provider, dark)
            && let Ok(surface) = cairo::ImageSurface::create_for_data(
                icon.pixels,
                cairo::Format::ARgb32,
                icon.width as i32,
                icon.height as i32,
                (icon.width * 4) as i32,
            )
        {
            let icon_size = 16.0 * boost;
            cr.save()?;
            cr.translate(cx - icon_size / 2.0, cy - icon_size / 2.0);
            cr.scale(
                icon_size / f64::from(icon.width),
                icon_size / f64::from(icon.height),
            );
            cr.set_source_surface(&surface, 0.0, 0.0)?;
            cr.source().set_filter(cairo::Filter::Best);
            cr.paint()?;
            cr.restore()?;
        }

        // 5. Multi-session count badge
        if !is_overflow && agent.active_count > 1 {
            let count_text = if agent.active_count > 9 {
                "9+".to_owned()
            } else {
                agent.active_count.to_string()
            };
            let layout = s.area.create_pango_layout(Some(&count_text));
            layout.set_font_description(Some(&gtk::pango::FontDescription::from_string(
                "HarmonyOS Sans SC Bold 7",
            )));
            let (tw, th) = layout.pixel_size();
            let pw = f64::from(tw + 6).max(13.0);
            let ph = 13.0;
            let px = cx + radius - pw + 3.0;
            let py = cy + radius - ph + 3.0;
            rounded(cr, px, py, pw, ph, ph / 2.0);
            if agent.phase == aieyes_core::sessions::Phase::NeedsInput {
                cr.set_source_rgb(0.54, 0.34, 0.07);
            } else {
                cr.set_source_rgb(0.30, 0.35, 0.85);
            }
            cr.fill()?;
            cr.set_source_rgb(1.0, 1.0, 1.0);
            cr.move_to(
                px + (pw - f64::from(tw)) / 2.0,
                py + (ph - f64::from(th)) / 2.0,
            );
            pangocairo::functions::show_layout(cr, &layout);
        }
    }
    Ok(())
}

pub fn popup_menu(app: &AppHandle, event: Option<&gdk::EventButton>) {
    let info = crate::desktop::desktop_info(app.clone()).unwrap_or_default();
    let dev_mode = info["digimon"]["devMode"] == true;
    let dev_prompt = info["digimon"]["devEvolvePrompt"] == true;
    let menu = gtk::Menu::new();
    for row in crate::context_menu::entries(
        true,
        info["petEnabled"] == true && info["hidden"] != true,
        info["trayAvailable"] == true,
        false,
    ) {
        if row.action == "quit" && dev_mode {
            let prompt_label = if dev_prompt {
                crate::localization::label("取消可进化提示")
            } else {
                crate::localization::label("模拟可进化提示")
            };
            for (label, act) in [
                (prompt_label, "digimon-dev-prompt"),
                (
                    crate::localization::label("测试进化动画"),
                    "digimon-dev-evolve",
                ),
                (
                    crate::localization::label("预览更新介绍弹窗"),
                    "digimon-intro-preview",
                ),
            ] {
                let item = gtk::MenuItem::with_label(label);
                let handle = app.clone();
                let action = act.to_string();
                item.connect_activate(move |_| {
                    if let Err(error) = crate::desktop::action(&handle, &action) {
                        let _ = handle.emit("desktop:error", error);
                    }
                });
                menu.append(&item);
            }
            menu.append(&gtk::SeparatorMenuItem::new());
        }
        if row.action == "separator" {
            menu.append(&gtk::SeparatorMenuItem::new());
            continue;
        }
        let item = gtk::MenuItem::with_label(row.label);
        item.set_sensitive(row.enabled);
        let handle = app.clone();
        let action = row.action.to_string();
        item.connect_activate(move |_| {
            if let Err(error) = crate::desktop::action(&handle, &action) {
                let _ = handle.emit("desktop:error", error);
            }
        });
        menu.append(&item);
    }
    crate::desktop::native_interaction(app, true);
    let handle = app.clone();
    menu.connect_selection_done(move |_| crate::desktop::native_interaction(&handle, false));
    menu.show_all();
    if let Some(event) = event {
        menu.popup_at_pointer(Some(event));
    } else {
        menu.popup_at_pointer(None::<&gdk::Event>);
    }
}

fn watch_outside(app: AppHandle, stopped: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        use x11rb::{
            connection::Connection,
            protocol::{
                Event,
                xinput::{self, ConnectionExt as _},
                xproto::ConnectionExt as _,
            },
        };
        let Ok((connection, screen)) = x11rb::connect(None) else {
            return;
        };
        let root = connection.setup().roots[screen].root;
        let Ok(version) = connection.xinput_xi_query_version(2, 0) else {
            return;
        };
        if version.reply().is_err() {
            return;
        }
        let mask = xinput::EventMask {
            deviceid: xinput::Device::ALL_MASTER.into(),
            mask: vec![xinput::XIEventMask::RAW_BUTTON_PRESS],
        };
        let Ok(selected) = connection.xinput_xi_select_events(root, &[mask]) else {
            return;
        };
        if selected.check().is_err() {
            return;
        }
        let _ = connection.flush();
        while !stopped.load(Ordering::Relaxed) {
            match connection.wait_for_event() {
                Ok(Event::XinputRawButtonPress(_)) => {
                    if let Ok(cookie) = connection.query_pointer(root)
                        && let Ok(pointer) = cookie.reply()
                    {
                        let app = app.clone();
                        let owner = app.clone();
                        let generation = crate::desktop::panel_generation(&app);
                        let _ = owner.run_on_main_thread(move || {
                            crate::desktop::outside_click(
                                &app,
                                i32::from(pointer.root_x),
                                i32::from(pointer.root_y),
                                generation,
                            )
                        });
                    }
                }
                Ok(_) => continue,
                Err(_) => break,
            }
        }
    });
}

// Cache alpha regions per sprite/scale. Only frame selection and small label unions
// run during animation; transparent pixels never intercept clicks on the desktop.
fn update_shape(s: &mut Surface) {
    let Some(window) = s.window.window() else {
        return;
    };
    let scale = normalized_scale(s.info["petScale"].as_f64().unwrap_or(1.0));
    if s.shapes.len() != s.frames.len()
        || s.shape_scale != scale
        || s.shape_flipped != s.vfx_flip_left
    {
        s.shape_scale = scale;
        s.shape_flipped = s.vfx_flip_left;
        s.shape_key.clear();
        let flipped = s.vfx_flip_left;
        let wide = sprite_is_wide(s);
        let (ax, ay, aw, ah) = s.sprite_anchor;
        s.shapes = s
            .frames
            .iter()
            .map(|image| {
                let mut rectangles = Vec::new();
                let width = (132.0 * scale).round() as i32;
                let height = (143.0 * scale).round() as i32;
                let src_w = if wide { aw as i32 } else { image.width() };
                let src_h = if wide { ah as i32 } else { image.height() };
                let src_x = if wide { ax as i32 } else { 0 };
                let src_y = if wide { ay as i32 } else { 0 };
                let _ = image.with_data(|bytes| {
                    for y in 0..height {
                        let mut start = None;
                        for x in 0..=width {
                            let opaque = x < width && {
                                let rel_x = x * src_w / width;
                                let sx = if flipped {
                                    (src_x + src_w - 1 - rel_x).clamp(0, image.width() - 1)
                                } else {
                                    (src_x + rel_x).clamp(0, image.width() - 1)
                                };
                                let sy = (src_y + y * src_h / height).clamp(0, image.height() - 1);
                                let offset = (sy * image.stride() + sx * 4) as usize;
                                bytes
                                    .get(
                                        offset + if cfg!(target_endian = "little") { 3 } else { 0 },
                                    )
                                    .is_some_and(|alpha| *alpha >= 20)
                            };
                            if opaque && start.is_none() {
                                start = Some(x)
                            }
                            if !opaque && let Some(left) = start.take() {
                                rectangles.push(cairo::RectangleInt::new(
                                    left + (6.0 * scale).round() as i32,
                                    y,
                                    x - left,
                                    1,
                                ));
                            }
                        }
                    }
                });
                cairo::Region::create_rectangles(&rectangles)
            })
            .collect();
    }
    let frame = s.frame_index();
    let composited =
        gtk::prelude::WidgetExt::screen(&s.window).is_some_and(|screen| screen.is_composited());
    let has_orbit = !s.orbit_agents.is_empty();
    let (orbit_x, pad_top) = orbit_padding(has_orbit);
    let (extra_left, extra_right) = digimon_extra_padding(s);
    let pad_x = orbit_x + extra_left;
    let hud_now = crate::pet_digimon::parse_hud(&s.info);
    let digimon_hovered = s.hover && !s.dragged && hud_now.is_some();
    let digimon_evolve_bubble =
        !digimon_hovered && s.evolution.is_none() && hud_now.as_ref().is_some_and(|h| h.can_evolve);
    let key = format!(
        "{frame}:{composited}:{}:{}:{}:{}:{}:{}:{}:{}",
        s.state.label,
        s.info["showCount"],
        s.info["activeCount"],
        s.orbit_agents.len(),
        digimon_hovered,
        digimon_evolve_bubble,
        s.digimon_flip_left,
        extra_right > 0.0
    );
    if key == s.shape_key {
        return;
    }
    s.shape_key = key;
    let region = s
        .shapes
        .get(frame)
        .map(cairo::Region::copy)
        .unwrap_or_else(cairo::Region::create);
    if pad_x > 0.0 || pad_top > 0.0 {
        region.translate(
            (pad_x * scale).round() as i32,
            (pad_top * scale).round() as i32,
        );
    }
    let label = s
        .area
        .create_pango_layout(Some(&crate::localization::text(&s.state.label)));
    label.set_font_description(Some(&gtk::pango::FontDescription::from_string(
        "HarmonyOS Sans SC 9",
    )));
    let (w, h) = label.pixel_size();
    let w = f64::from(w + 24).min(140.0);
    let h = f64::from(h + 6);
    let _ = region.union_rectangle(&cairo::RectangleInt::new(
        ((pad_x + (144.0 - w) / 2.0) * scale) as i32,
        ((pad_top + aieyes_core::pets::height(&s.state) - h - 4.0) * scale) as i32,
        (w * scale).ceil() as i32,
        (h * scale).ceil() as i32,
    ));
    if s.info["showCount"] == true && s.info["activeCount"].as_u64().is_some_and(|n| n > 0) {
        let _ = region.union_rectangle(&cairo::RectangleInt::new(
            ((pad_x + 108.0) * scale) as i32,
            ((pad_top + 18.0) * scale) as i32,
            (36.0 * scale) as i32,
            (20.0 * scale) as i32,
        ));
    }
    for slot in orbit_slots(s.orbit_agents.len()) {
        let r = crate::pet_orbit::HIT_RADIUS;
        let _ = region.union_rectangle(&cairo::RectangleInt::new(
            ((extra_left + slot.cx - r) * scale).floor() as i32,
            ((slot.cy - r) * scale).floor() as i32,
            (r * 2.0 * scale).ceil() as i32,
            (r * 2.0 * scale).ceil() as i32,
        ));
    }
    if digimon_hovered {
        let card_x = if s.digimon_flip_left {
            0.0
        } else {
            pad_x + 144.0
        };
        let card_w = crate::pet_digimon::HOVER_CARD_WIDTH + crate::pet_digimon::HOVER_CARD_GAP;
        let _ = region.union_rectangle(&cairo::RectangleInt::new(
            (card_x * scale).floor() as i32,
            ((pad_top + 12.0) * scale).floor() as i32,
            (card_w * scale).ceil() as i32,
            ((crate::pet_digimon::HOVER_CARD_HEIGHT + 8.0) * scale).ceil() as i32,
        ));
    } else if digimon_evolve_bubble {
        let bx = if s.digimon_flip_left {
            0.0
        } else {
            pad_x + 144.0
        };
        let bw = crate::pet_digimon::EVOLVE_BUBBLE_WIDTH + crate::pet_digimon::EVOLVE_BUBBLE_GAP;
        let _ = region.union_rectangle(&cairo::RectangleInt::new(
            (bx * scale).floor() as i32,
            ((pad_top + 24.0) * scale).floor() as i32,
            (bw * scale).ceil() as i32,
            ((crate::pet_digimon::EVOLVE_BUBBLE_HEIGHT + 8.0) * scale).ceil() as i32,
        ));
    } else if extra_right > 0.0 && !composited {
        let _ = region.union_rectangle(&cairo::RectangleInt::new(
            ((pad_x + 144.0) * scale).floor() as i32,
            ((pad_top + 30.0) * scale).floor() as i32,
            (extra_right * scale).ceil() as i32,
            (82.0 * scale).ceil() as i32,
        ));
    }
    window.input_shape_combine_region(&region, 0, 0);
    window.shape_combine_region(if composited { None } else { Some(&region) }, 0, 0);
}
