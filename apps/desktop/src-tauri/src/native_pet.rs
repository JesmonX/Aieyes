//! Windows' entry point deliberately has no WebView. Its message pump and menu
//! remain available even when the panel's renderer stops responding.
#![allow(unsafe_op_in_unsafe_fn)]
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::{ptr::null_mut, sync::mpsc, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::{Gdi::*, GdiPlus::*},
        System::{
            LibraryLoader::GetModuleHandleW,
            Threading::{GetCurrentProcessId, GetCurrentThreadId},
        },
        UI::{
            Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
            Controls::*,
            HiDpi::GetDpiForWindow,
            Input::KeyboardAndMouse::*,
            WindowsAndMessaging::*,
        },
    },
    core::{PCWSTR, PWSTR, w},
};

use std::result::Result::Ok;
use windows::Win32::Graphics::GdiPlus::Ok as GDI_OK;
#[path = "pet_sprite.rs"]
mod pet;
const PET_TIMER: usize = 42;
/// Polls whether a fullscreen game, video or presentation wants the desktop to itself.
const QUIET_TIMER: usize = 43;
/// Click-through 60fps Digimon VFX overlay tick (only active while VFX specs or bursts run).
const VFX_TIMER: usize = 44;
const WAKE: u32 = WM_APP + 41;
pub const WIDTH: f64 = 144.0;
pub const HEIGHT: f64 = 168.0;
enum Command {
    Status(Value),
    Evolve(Value),
    Visible(bool),
    Position(Option<(i32, i32)>),
    WatchPanel(Option<usize>),
    Stop,
}
struct EvolutionState {
    from_bgra: Vec<u8>,
    from_w: usize,
    from_h: usize,
    to_bgra: Vec<u8>,
    to_w: usize,
    to_h: usize,
    accent_rgb: [u8; 3],
    started: std::time::Instant,
}
pub struct NativePet {
    hwnd: usize,
    tx: mpsc::Sender<Command>,
}
struct PetFont {
    collection: *mut GpFontCollection,
    family: *mut GpFontFamily,
    font: *mut GpFont,
}
impl PetFont {
    unsafe fn new() -> Self {
        let mut result = Self {
            collection: null_mut(),
            family: null_mut(),
            font: null_mut(),
        };
        let bytes = include_bytes!("../../web/fonts/HarmonyOS_Sans_SC_Regular.ttf");
        if GdipNewPrivateFontCollection(&mut result.collection) == GDI_OK
            && GdipPrivateAddMemoryFont(
                result.collection,
                bytes.as_ptr().cast(),
                bytes.len() as i32,
            ) == GDI_OK
        {
            GdipCreateFontFamilyFromName(
                w!("HarmonyOS Sans SC"),
                result.collection,
                &mut result.family,
            );
        }
        if result.family.is_null() {
            GdipCreateFontFamilyFromName(w!("Microsoft YaHei UI"), null_mut(), &mut result.family);
        }
        if result.family.is_null() {
            GdipGetGenericFontFamilySansSerif(&mut result.family);
        }
        if !result.family.is_null() {
            GdipCreateFont(
                result.family,
                13.0,
                FontStyleRegular.0,
                UnitPixel,
                &mut result.font,
            );
        }
        result
    }
}
impl Drop for PetFont {
    fn drop(&mut self) {
        unsafe {
            if !self.font.is_null() {
                GdipDeleteFont(self.font);
            }
            if !self.family.is_null() {
                GdipDeleteFontFamily(self.family);
            }
            if !self.collection.is_null() {
                GdipDeletePrivateFontCollection(&mut self.collection);
            }
        }
    }
}
struct Surface {
    app: AppHandle,
    rx: mpsc::Receiver<Command>,
    info: RefCell<Value>,
    press: Cell<Option<(POINT, RECT)>>,
    dragged: Cell<bool>,
    alternate_drag: Cell<bool>,
    drag_start: Cell<std::time::Instant>,
    hover: Cell<bool>,
    digimon_flip_left: Cell<bool>,
    vfx_flip_left: Cell<bool>,
    evolution: RefCell<Option<EvolutionState>>,
    vfx_engine: RefCell<crate::digimon_vfx::VfxEngine>,
    vfx_atlas: RefCell<Option<crate::digimon_vfx::VfxAtlas>>,
    vfx_hwnd: Cell<Option<HWND>>,
    vfx_renderer: RefCell<pet::VfxRenderer>,
    vfx_clock: std::time::Instant,
    vfx_timer_ms: Cell<Option<u32>>,
    dark: Cell<bool>,
    /// Requested by the app (pet mode, not hidden); `quiet` overrides it while set.
    wanted: Cell<bool>,
    quiet: Cell<bool>,
    hide_in_fullscreen: Cell<bool>,
    actions: mpsc::Sender<String>,
    tooltip: Cell<Option<HWND>>,
    outside: Arc<OutsideClick>,
    hook_thread: Cell<Option<u32>>,
    tooltip_text: RefCell<Vec<u16>>,
    font: PetFont,
    pet_sprite: RefCell<pet::Sprite>,
    transition: RefCell<crate::pet_frames::WorkTransition>,
    pet_start: Cell<std::time::Instant>,
    pet_state: RefCell<aieyes_core::pets::PetState>,
    orbit_agents: RefCell<Vec<aieyes_core::pets::PetOrbitAgent>>,
    orbit_hover: Cell<Option<usize>>,
    orbit_start: Cell<std::time::Instant>,
    applied_pad: Cell<(f64, f64)>,
    timer_deadline: Cell<Option<std::time::Instant>>,
    painted_frame: Cell<Option<u32>>,
    renderer: RefCell<pet::Renderer>,
}
impl NativePet {
    pub fn start(app: AppHandle, position: Option<(i32, i32)>) -> Result<Self, String> {
        let (tx, rx) = mpsc::channel();
        let (ready, wait) = mpsc::sync_channel(1);
        let (actions, commands) = mpsc::channel::<String>();
        let worker = app.clone();
        std::thread::Builder::new().name("aieyes-pet-actions".into()).spawn(move || {
            for action in commands {
                if let Err(error)=crate::desktop::action(&worker,&action) {
                    let _=worker.emit("desktop:error",&error);
                    if let Some(pet)=worker.try_state::<NativePet>() {
                        pet.status(serde_json::json!({"summary":error,"phase":"interrupted","recovery":"failed"}));
                    }
                }
            }
        }).map_err(|e|e.to_string())?;
        std::thread::Builder::new()
            .name("aieyes-pet".into())
            .spawn(move || unsafe {
                let mut token = 0;
                if GdiplusStartup(
                    &mut token,
                    &GdiplusStartupInput {
                        GdiplusVersion: 1,
                        ..Default::default()
                    },
                    null_mut(),
                ) != GDI_OK
                {
                    let _ = ready.send(Err("无法初始化悬浮入口绘图".to_string()));
                    return;
                }
                let instance = GetModuleHandleW(None).unwrap_or_default();
                let class = WNDCLASSW {
                    lpfnWndProc: Some(window_proc),
                    hInstance: instance.into(),
                    lpszClassName: w!("AieyesNativePet"),
                    hCursor: LoadCursorW(None, IDC_HAND).unwrap_or_default(),
                    ..Default::default()
                };
                RegisterClassW(&class);
                let vfx_class = WNDCLASSW {
                    lpfnWndProc: Some(vfx_window_proc),
                    hInstance: instance.into(),
                    lpszClassName: w!("AieyesDigimonVfx"),
                    ..Default::default()
                };
                RegisterClassW(&vfx_class);
                let mut surface = Box::new(Surface {
                    app,
                    rx,
                    info: RefCell::new(Value::Null),
                    press: Cell::new(None),
                    dragged: Cell::new(false),
                    alternate_drag: Cell::new(false),
                    drag_start: Cell::new(std::time::Instant::now()),
                    hover: Cell::new(false),
                    digimon_flip_left: Cell::new(false),
                    vfx_flip_left: Cell::new(false),
                    evolution: RefCell::new(None),
                    vfx_engine: RefCell::new(crate::digimon_vfx::VfxEngine::default()),
                    vfx_atlas: RefCell::new(None),
                    vfx_hwnd: Cell::new(None),
                    vfx_renderer: RefCell::new(pet::VfxRenderer::default()),
                    vfx_clock: std::time::Instant::now(),
                    vfx_timer_ms: Cell::new(None),
                    dark: Cell::new(false),
                    wanted: Cell::new(false),
                    quiet: Cell::new(false),
                    hide_in_fullscreen: Cell::new(true),
                    actions,
                    tooltip: Cell::new(None),
                    outside: Arc::default(),
                    hook_thread: Cell::new(None),
                    tooltip_text: RefCell::new(Vec::new()),
                    font: PetFont::new(),
                    pet_sprite: RefCell::new(pet::Sprite::empty()),
                    transition: Default::default(),
                    pet_start: Cell::new(std::time::Instant::now()),
                    pet_state: RefCell::new(aieyes_core::pets::project(&Default::default())),
                    orbit_agents: RefCell::new(Vec::new()),
                    orbit_hover: Cell::new(None),
                    orbit_start: Cell::new(std::time::Instant::now()),
                    applied_pad: Cell::new((0.0, 0.0)),
                    timer_deadline: Cell::new(None),
                    painted_frame: Cell::new(None),
                    renderer: RefCell::new(pet::Renderer::default()),
                });
                let result = CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
                    class.lpszClassName,
                    w!("Aieyes · 单击打开面板，右键菜单"),
                    WS_POPUP,
                    0,
                    0,
                    144,
                    168,
                    None,
                    None,
                    Some(instance.into()),
                    Some((&mut *surface as *mut Surface).cast()),
                );
                match result {
                    Result::Ok(hwnd) => {
                        place(hwnd, position, false);
                        reshape(hwnd);
                        let _ = InitCommonControlsEx(&INITCOMMONCONTROLSEX {
                            dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32,
                            dwICC: ICC_WIN95_CLASSES,
                        });
                        surface.tooltip.set(
                            CreateWindowExW(
                                WS_EX_TOPMOST,
                                TOOLTIPS_CLASSW,
                                None,
                                WS_POPUP | WINDOW_STYLE(TTS_ALWAYSTIP | TTS_NOPREFIX),
                                0,
                                0,
                                0,
                                0,
                                Some(hwnd),
                                None,
                                Some(instance.into()),
                                None,
                            )
                            .ok(),
                        );
                        tooltip(
                            hwnd,
                            &surface,
                            crate::localization::label("Aieyes · 单击打开面板，右键菜单"),
                            true,
                        );
                        let _ = SetTimer(Some(hwnd), QUIET_TIMER, 2000, None);
                        surface
                            .outside
                            .pet
                            .store(hwnd.0 as usize, Ordering::Relaxed);
                        surface.hook_thread.set(start_outside_click(
                            surface.outside.clone(),
                            surface.actions.clone(),
                            surface.app.clone(),
                        ));
                        let _ = ready.send(Result::Ok(hwnd.0 as usize));
                        let mut message = MSG::default();
                        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                            let _ = TranslateMessage(&message);
                            DispatchMessageW(&message);
                        }
                    }
                    Err(error) => {
                        let _ = ready.send(Err(error.to_string()));
                    }
                }
                if let Some(thread) = surface.hook_thread.get() {
                    let _ = PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0));
                }
                // Surface and all GDI+ resources belong to this thread.
                drop(surface);
                GdiplusShutdown(token);
            })
            .map_err(|e| e.to_string())?;
        let hwnd = wait
            .recv_timeout(Duration::from_secs(5))
            .map_err(|e| e.to_string())??;
        Ok(Self { hwnd, tx })
    }
    fn send(&self, command: Command) {
        if self.tx.send(command).is_ok() {
            unsafe {
                let _ = PostMessageW(Some(HWND(self.hwnd as _)), WAKE, WPARAM(0), LPARAM(0));
            }
        }
    }
    pub fn status(&self, info: Value) {
        self.send(Command::Status(info));
    }
    pub fn evolve(&self, payload: Value) {
        self.send(Command::Evolve(payload));
    }
    pub fn visible(&self, visible: bool) {
        self.send(Command::Visible(visible));
    }
    pub fn position(&self, position: Option<(i32, i32)>) {
        self.send(Command::Position(position));
    }
    pub fn watch_panel(&self, hwnd: Option<usize>) {
        self.send(Command::WatchPanel(hwnd));
    }
    pub fn stop(&self) {
        self.send(Command::Stop);
    }
    pub fn geometry(&self) -> Result<(i32, i32, u32, u32, f64), String> {
        unsafe {
            let hwnd = HWND(self.hwnd as _);
            let mut rect = RECT::default();
            GetWindowRect(hwnd, &mut rect).map_err(|e| e.to_string())?;
            Ok((
                rect.left,
                rect.top,
                (rect.right - rect.left) as u32,
                (rect.bottom - rect.top) as u32,
                GetDpiForWindow(hwnd).max(96) as f64 / 96.0,
            ))
        }
    }
}
/// What the outside-click hook needs from the pet thread. The hook runs on its own thread: Windows
/// silently removes a low-level hook whose thread misses the hook timeout, and the pet thread also
/// decodes and paints sprites.
#[derive(Default)]
struct OutsideClick {
    /// The watched panel's HWND, 0 while no panel is open.
    panel: AtomicUsize,
    pet: AtomicUsize,
    /// The pet's own menu is open; clicks on it are not outside clicks.
    menu: AtomicBool,
}
/// Posted to the hook thread: WPARAM 1 installs the hook, 0 removes it.
const HOOK_WATCH: u32 = WM_APP + 21;
thread_local! {
    static HOOK_TARGET: RefCell<Option<(Arc<OutsideClick>, mpsc::Sender<String>)>> = const { RefCell::new(None) };
}

/// Starts the hook thread and returns its id. The hook is installed only while a panel is watched.
fn start_outside_click(
    state: Arc<OutsideClick>,
    actions: mpsc::Sender<String>,
    app: AppHandle,
) -> Option<u32> {
    let (ready, wait) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("aieyes-pet-hook".into())
        .spawn(move || unsafe {
            HOOK_TARGET.with(|slot| *slot.borrow_mut() = Some((state, actions)));
            let mut message = MSG::default();
            // Create the message queue before reporting the id, so posted messages are not lost.
            let _ = PeekMessageW(&mut message, None, WM_USER, WM_USER, PM_NOREMOVE);
            let _ = ready.send(GetCurrentThreadId());
            let mut hook = None;
            while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                if message.message != HOOK_WATCH {
                    continue;
                }
                if message.wParam.0 == 0 {
                    if let Some(installed) = hook.take() {
                        let _ = UnhookWindowsHookEx(installed);
                    }
                } else if hook.is_none() {
                    match SetWindowsHookExW(
                        WH_MOUSE_LL,
                        Some(outside_click),
                        GetModuleHandleW(None).ok().map(Into::into),
                        0,
                    ) {
                        Result::Ok(installed) => hook = Some(installed),
                        Err(error) => {
                            let _ = app.emit("desktop:error", &error.to_string());
                        }
                    }
                }
            }
            if let Some(installed) = hook {
                let _ = UnhookWindowsHookEx(installed);
            }
        })
        .ok()?;
    wait.recv().ok()
}

// Runs on the hook thread. Never block or consume input here: the original
// click must still reach the other application.
unsafe extern "system" fn outside_click(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0
        && matches!(
            wparam.0 as u32,
            WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN
        )
    {
        HOOK_TARGET.with(|slot| {
            if let Some((state, actions)) = slot.borrow().as_ref() {
                let panel = state.panel.load(Ordering::Relaxed);
                if panel == 0 || state.menu.load(Ordering::Relaxed) {
                    return;
                }
                let point = (*(lparam.0 as *const MSLLHOOKSTRUCT)).pt;
                let target = WindowFromPoint(point);
                let root = GetAncestor(target, GA_ROOT);
                let owner = GetAncestor(target, GA_ROOTOWNER);
                let pet = state.pet.load(Ordering::Relaxed);
                if ![root.0 as usize, owner.0 as usize]
                    .iter()
                    .any(|h| *h == panel || *h == pet)
                {
                    let _ = actions.send("dismiss-panel".to_owned());
                }
            }
        });
    }
    CallNextHookEx(None, code, wparam, lparam)
}

fn dispatch(surface: &Surface, action: &str) {
    let _ = surface.actions.send(action.to_owned());
}
unsafe fn tooltip(hwnd: HWND, surface: &Surface, text: &str, add: bool) {
    let Some(tip) = surface.tooltip.get() else {
        return;
    };
    // The tooltip retains this buffer's address until the next update.
    let mut next: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
    let text_pointer = next.as_mut_ptr();
    let previous = surface.tooltip_text.replace(next);
    let tool = TTTOOLINFOW {
        cbSize: std::mem::size_of::<TTTOOLINFOW>() as u32,
        uFlags: TTF_IDISHWND | TTF_SUBCLASS,
        hwnd,
        uId: hwnd.0 as usize,
        lpszText: PWSTR(text_pointer),
        ..Default::default()
    };
    SendMessageW(
        tip,
        if add {
            TTM_ADDTOOLW
        } else {
            TTM_UPDATETIPTEXTW
        },
        None,
        Some(LPARAM((&tool as *const TTTOOLINFOW) as isize)),
    );
    SendMessageW(tip, TTM_SETMAXTIPWIDTH, None, Some(LPARAM(360)));
    drop(previous);
}
unsafe fn area(hwnd: HWND) -> RECT {
    let mut monitor = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let _ = GetMonitorInfoW(
        MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST),
        &mut monitor,
    );
    monitor.rcWork
}
impl Surface {
    fn with_animation<T>(&self, render: impl FnOnce(&aieyes_core::pets::PetState, u64) -> T) -> T {
        if self.dragged.get()
            && let Some(drag) = self
                .pet_sprite
                .borrow()
                .drag_clips
                .selected(self.alternate_drag.get())
        {
            return render(drag, self.drag_start.get().elapsed().as_millis() as u64);
        }
        let transition = self.transition.borrow();
        let state = self.pet_state.borrow();
        let (clip, elapsed) =
            transition.sample(&state, self.pet_start.get().elapsed().as_millis() as u64);
        render(clip, elapsed)
    }

    fn frame_index(&self, reduced: bool) -> u32 {
        self.with_animation(|state, elapsed| aieyes_core::pets::frame(state, elapsed, reduced))
    }
}

unsafe fn animate(hwnd: HWND) {
    let pointer = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Surface;
    if pointer.is_null() {
        return;
    }
    let surface = &*pointer;
    let now = std::time::Instant::now();
    let visible = IsWindowVisible(hwnd).as_bool();
    let reduced = pet::reduced_motion();
    let frame_delay = surface.with_animation(|state, elapsed| {
        aieyes_core::pets::next_frame_delay(state, elapsed, !visible || reduced)
    });
    let has_orbit = !surface.orbit_agents.borrow().is_empty();
    let evolving = surface.evolution.borrow().is_some();
    let can_evolve = surface.info.borrow()["digimon"]["canEvolve"] == true;
    let delay = if visible && !reduced && evolving {
        Some(16)
    } else if visible && !reduced && (has_orbit || can_evolve) {
        Some(frame_delay.map_or(crate::pet_orbit::PULSE_FRAME_MS, |d| {
            d.min(crate::pet_orbit::PULSE_FRAME_MS)
        }))
    } else {
        frame_delay
    };
    if let Some(delay) = delay {
        let delay = delay.clamp(1, u32::MAX as u64) as u32;
        let due = now + std::time::Duration::from_millis(u64::from(delay));
        if surface.timer_deadline.get().is_some_and(|old| {
            old.saturating_duration_since(due)
                .max(due.saturating_duration_since(old))
                < std::time::Duration::from_millis(2)
        }) {
            return;
        }
        surface
            .timer_deadline
            .set((SetTimer(Some(hwnd), PET_TIMER, delay, None) != 0).then_some(due));
    } else if surface.timer_deadline.take().is_some() {
        let _ = KillTimer(Some(hwnd), PET_TIMER);
    }
}
unsafe extern "system" fn vfx_window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_MOUSEACTIVATE {
        return LRESULT(MA_NOACTIVATE as isize);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}
unsafe fn stop_vfx(hwnd: HWND, surface: &Surface) {
    surface.vfx_engine.borrow_mut().clear();
    if surface.vfx_timer_ms.take().is_some() {
        let _ = KillTimer(Some(hwnd), VFX_TIMER);
    }
    if let Some(vfx) = surface.vfx_hwnd.get() {
        let _ = ShowWindow(vfx, SW_HIDE);
    }
}
unsafe fn ensure_vfx_window(surface: &Surface) -> Option<HWND> {
    if let Some(existing) = surface.vfx_hwnd.get() {
        return Some(existing);
    }
    let instance = GetModuleHandleW(None).unwrap_or_default();
    let created = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
        w!("AieyesDigimonVfx"),
        w!("Aieyes VFX"),
        WS_POPUP,
        0,
        0,
        1,
        1,
        None,
        None,
        Some(instance.into()),
        None,
    )
    .ok()?;
    surface.vfx_hwnd.set(Some(created));
    Some(created)
}
unsafe fn set_vfx_timer(hwnd: HWND, surface: &Surface, ms: Option<u32>) {
    if surface.vfx_timer_ms.get() == ms {
        return;
    }
    if surface.vfx_timer_ms.take().is_some() {
        let _ = KillTimer(Some(hwnd), VFX_TIMER);
    }
    if let Some(delay) = ms
        && SetTimer(Some(hwnd), VFX_TIMER, delay, None) != 0
    {
        surface.vfx_timer_ms.set(Some(delay));
    }
}
unsafe fn sync_wide_window(hwnd: HWND, surface: &Surface) {
    let sprite = surface.pet_sprite.borrow();
    if !sprite.is_wide()
        || surface.evolution.borrow().is_some()
        || !IsWindowVisible(hwnd).as_bool()
        || surface.quiet.get()
        || surface.dragged.get()
    {
        if let Some(vfx) = surface.vfx_hwnd.get() {
            let _ = ShowWindow(vfx, SW_HIDE);
        }
        return;
    }
    let dpi_scale = GetDpiForWindow(hwnd).max(96) as f64 / 96.0;
    let user_scale = pet_scale(hwnd);
    let mut pet_rect = RECT::default();
    if GetWindowRect(hwnd, &mut pet_rect).is_err() {
        return;
    }
    let (_, _, pad) = pet_canvas_size(hwnd);
    let body_x = pet_rect.left as f64 / dpi_scale + (pad.0 + 6.0) * user_scale;
    let body_y = pet_rect.top as f64 / dpi_scale + pad.1 * user_scale;
    let flip_left = surface.vfx_flip_left.get();
    let (wx, wy, ww, wh) = sprite.wide_logical_rect(body_x, body_y, user_scale, flip_left);
    let phys_x = (wx * dpi_scale).round() as i32;
    let phys_y = (wy * dpi_scale).round() as i32;
    let phys_w = (ww * dpi_scale).round() as i32;
    let phys_h = (wh * dpi_scale).round() as i32;
    let clear_x = ((body_x - wx) * dpi_scale).round() as i32;
    let clear_y = ((body_y - wy) * dpi_scale).round() as i32;
    let clear_w = (132.0 * user_scale * dpi_scale).round() as i32;
    let clear_h = (143.0 * user_scale * dpi_scale).round() as i32;
    let frame = surface.frame_index(pet::reduced_motion());
    if phys_w > 8
        && phys_h > 8
        && let Some(vfx_hwnd) = ensure_vfx_window(surface)
    {
        pet::paint_wide(
            vfx_hwnd,
            phys_x,
            phys_y,
            phys_w,
            phys_h,
            clear_x,
            clear_y,
            clear_w,
            clear_h,
            &sprite,
            frame,
            flip_left,
            &mut surface.vfx_renderer.borrow_mut(),
        );
        let _ = SetWindowPos(
            vfx_hwnd,
            Some(hwnd),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER,
        );
    }
}
unsafe fn sync_vfx(hwnd: HWND, surface: &Surface) {
    let digimon_enabled = surface.info.borrow()["digimon"]["enabled"] == true;
    let dpi_scale = GetDpiForWindow(hwnd).max(96) as f64 / 96.0;
    let user_scale = pet_scale(hwnd);
    let mut pet_rect = RECT::default();
    let _ = GetWindowRect(hwnd, &mut pet_rect);
    let work = area(hwnd);
    let wide_reach = surface.pet_sprite.borrow().wide_reach();
    let max_reach =
        crate::digimon_vfx::max_reach_for_state(&surface.pet_state.borrow()).max(wide_reach);
    let flip_left = crate::digimon_vfx::should_flip_left(
        digimon_enabled,
        pet_rect.left as f64 / dpi_scale,
        pet_rect.right as f64 / dpi_scale,
        work.left as f64 / dpi_scale,
        work.right as f64 / dpi_scale,
        max_reach,
        user_scale,
    );
    if surface.vfx_flip_left.replace(flip_left) != flip_left {
        let _ = InvalidateRect(Some(hwnd), None, false);
    }
    if surface.pet_sprite.borrow().is_wide() {
        surface.vfx_engine.borrow_mut().clear();
        set_vfx_timer(hwnd, surface, None);
        sync_wide_window(hwnd, surface);
        return;
    }
    if !digimon_enabled
        || !IsWindowVisible(hwnd).as_bool()
        || surface.quiet.get()
        || surface.dragged.get()
        || pet::reduced_motion()
    {
        stop_vfx(hwnd, surface);
        return;
    }
    let vfx_path = surface.info.borrow()["digimon"]["vfxSpritePath"]
        .as_str()
        .unwrap_or("")
        .to_owned();
    if !vfx_path.is_empty()
        && surface
            .vfx_atlas
            .borrow()
            .as_ref()
            .is_none_or(|a| a.path != vfx_path)
    {
        *surface.vfx_atlas.borrow_mut() = crate::digimon_vfx::VfxAtlas::load(&vfx_path);
    }
    let atlas_guard = surface.vfx_atlas.borrow();
    let Some(atlas) = atlas_guard.as_ref() else {
        stop_vfx(hwnd, surface);
        return;
    };
    let (_, _, pad) = pet_canvas_size(hwnd);
    let sprite_rect = crate::digimon_vfx::Rect {
        x: pet_rect.left as f64 / dpi_scale + (pad.0 + 6.0) * user_scale,
        y: pet_rect.top as f64 / dpi_scale + pad.1 * user_scale,
        w: 132.0 * user_scale,
        h: 143.0 * user_scale,
    };
    let work_rect = crate::digimon_vfx::Rect {
        x: work.left as f64 / dpi_scale,
        y: work.top as f64 / dpi_scale,
        w: (work.right - work.left).max(0) as f64 / dpi_scale,
        h: (work.bottom - work.top).max(0) as f64 / dpi_scale,
    };
    let now_ms = surface.vfx_clock.elapsed().as_millis() as u64;
    let anim_elapsed_ms = surface.pet_start.get().elapsed().as_millis() as u64;
    let state = surface.pet_state.borrow();
    let mut engine = surface.vfx_engine.borrow_mut();
    let active = engine.step(
        now_ms,
        true,
        false,
        &state,
        anim_elapsed_ms,
        sprite_rect,
        user_scale,
        flip_left,
    );
    if !active {
        if let Some(vfx) = surface.vfx_hwnd.get() {
            let _ = ShowWindow(vfx, SW_HIDE);
        }
        let next = crate::digimon_vfx::VfxEngine::has_vfx_spec(&state)
            .then_some(crate::digimon_vfx::VFX_POLL_MS as u32);
        set_vfx_timer(hwnd, surface, next);
        return;
    }
    let overlay_rect = engine.corridor_rect(&state, sprite_rect, work_rect, user_scale, flip_left);
    let cmds = engine.render_commands(now_ms, sprite_rect, overlay_rect);
    let phys_x = (overlay_rect.x * dpi_scale).round() as i32;
    let phys_y = (overlay_rect.y * dpi_scale).round() as i32;
    let phys_w = (overlay_rect.w * dpi_scale).round() as i32;
    let phys_h = (overlay_rect.h * dpi_scale).round() as i32;
    if phys_w > 8
        && phys_h > 8
        && let Some(vfx_hwnd) = ensure_vfx_window(surface)
    {
        pet::paint_vfx(
            vfx_hwnd,
            phys_x,
            phys_y,
            phys_w,
            phys_h,
            dpi_scale,
            &cmds,
            atlas,
            &mut surface.vfx_renderer.borrow_mut(),
        );
        let _ = SetWindowPos(
            vfx_hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER,
        );
    }
    set_vfx_timer(hwnd, surface, Some(crate::digimon_vfx::VFX_FRAME_MS as u32));
}
unsafe fn pet_canvas_size(hwnd: HWND) -> (f64, f64, (f64, f64)) {
    let pointer = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Surface;
    if pointer.is_null() {
        return (WIDTH, HEIGHT, (0.0, 0.0));
    }
    let surface = &*pointer;
    let has_orbit = !surface.orbit_agents.borrow().is_empty();
    let (w, h) = aieyes_core::pets::canvas_size(&surface.pet_state.borrow(), has_orbit);
    let (orbit_x, orbit_top) = aieyes_core::pets::orbit_padding(has_orbit);
    let hud = if surface.evolution.borrow().is_some() {
        None
    } else {
        crate::pet_digimon::parse_hud(&surface.info.borrow())
    };
    let hovered = surface.hover.get() && !surface.dragged.get();
    let (extra_left, extra_right) =
        crate::pet_digimon::extra_padding(hud.as_ref(), hovered, surface.digimon_flip_left.get());
    (
        w + extra_left + extra_right,
        h,
        (orbit_x + extra_left, orbit_top),
    )
}
unsafe fn pet_scale(hwnd: HWND) -> f64 {
    let pointer = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Surface;
    if pointer.is_null() {
        return 1.0;
    }
    aieyes_core::pets::normalized_scale(
        (&*pointer).info.borrow()["petScale"]
            .as_f64()
            .unwrap_or(1.0),
    )
}
unsafe fn is_topmost(hwnd: HWND) -> bool {
    GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 != 0
}
/// Check the foreground client area as well as the shell's notification heuristic.
/// Borderless fullscreen windows are not consistently reported as QUNS_BUSY on every shell.
unsafe fn foreground_fullscreen() -> bool {
    let hwnd = GetForegroundWindow();
    if hwnd.is_invalid()
        || hwnd == GetDesktopWindow()
        || hwnd == GetShellWindow()
        || !IsWindowVisible(hwnd).as_bool()
        || IsIconic(hwnd).as_bool()
    {
        return false;
    }
    let mut process = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut process));
    if process == 0 || process == GetCurrentProcessId() {
        return false;
    }
    let mut class = [0u16; 64];
    let length = GetClassNameW(hwnd, &mut class) as usize;
    if matches!(
        String::from_utf16_lossy(&class[..length]).as_str(),
        "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    ) {
        return false;
    }
    let mut client = RECT::default();
    let mut origin = POINT::default();
    let mut monitor = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if GetClientRect(hwnd, &mut client).is_err()
        || !ClientToScreen(hwnd, &mut origin).as_bool()
        || !GetMonitorInfoW(
            MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST),
            &mut monitor,
        )
        .as_bool()
    {
        return false;
    }
    // Client bounds exclude the caption and resize frame. An ordinary maximized
    // window therefore does not count, even when the taskbar auto-hides.
    origin.x <= monitor.rcMonitor.left
        && origin.y <= monitor.rcMonitor.top
        && origin.x + client.right >= monitor.rcMonitor.right
        && origin.y + client.bottom >= monitor.rcMonitor.bottom
}
/// Fullscreen apps and presentation mode silence session sounds. Pet visibility
/// additionally follows the user's fullscreen preference.
pub fn quiet_desktop() -> bool {
    use windows::Win32::UI::Shell::{
        QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
        SHQueryUserNotificationState,
    };
    unsafe { SHQueryUserNotificationState() }.is_ok_and(|state| {
        [
            QUNS_BUSY,
            QUNS_RUNNING_D3D_FULL_SCREEN,
            QUNS_PRESENTATION_MODE,
        ]
        .contains(&state)
    }) || unsafe { foreground_fullscreen() }
}
unsafe fn raise_pet(hwnd: HWND, surface: &Surface, show: bool) {
    let mut flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
    if show {
        flags |= SWP_SHOWWINDOW;
    }
    if let Err(error) = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags) {
        let _ = surface.app.emit("desktop:error", &error.to_string());
    }
}
unsafe fn sync_quiet(hwnd: HWND, surface: &Surface) {
    let quiet = surface.hide_in_fullscreen.get() && quiet_desktop();
    if quiet != surface.quiet.replace(quiet) && surface.wanted.get() {
        if quiet {
            let _ = ShowWindow(hwnd, SW_HIDE);
        } else {
            raise_pet(hwnd, surface, true);
        }
        animate(hwnd);
        sync_vfx(hwnd, surface);
    }
}
unsafe fn update_digimon_flip_left(hwnd: HWND, surface: &Surface) {
    let hud = if surface.evolution.borrow().is_some() {
        None
    } else {
        crate::pet_digimon::parse_hud(&surface.info.borrow())
    };
    let Some(hud) = hud else {
        surface.digimon_flip_left.set(false);
        return;
    };
    let hovered = surface.hover.get() && !surface.dragged.get();
    let need_logical = if hovered {
        crate::pet_digimon::HOVER_CARD_WIDTH + crate::pet_digimon::HOVER_CARD_GAP
    } else if hud.can_evolve {
        crate::pet_digimon::EVOLVE_BUBBLE_WIDTH + crate::pet_digimon::EVOLVE_BUBBLE_GAP
    } else {
        surface.digimon_flip_left.set(false);
        return;
    };
    let work = area(hwnd);
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() {
        return;
    }
    let scale = GetDpiForWindow(hwnd).max(96) as f64 / 96.0 * pet_scale(hwnd);
    let (orbit_x, _) = aieyes_core::pets::orbit_padding(!surface.orbit_agents.borrow().is_empty());
    let applied_extra_left = (surface.applied_pad.get().0 - orbit_x).max(0.0);
    let canvas_right = rect.left as f64
        + (applied_extra_left + aieyes_core::pets::BASE_WIDTH + orbit_x * 2.0) * scale;
    surface
        .digimon_flip_left
        .set((canvas_right + need_logical * scale) > work.right as f64);
}
unsafe fn reshape_preserving_drag(hwnd: HWND, surface: &Surface) {
    let mut before = RECT::default();
    let had_before = GetWindowRect(hwnd, &mut before).is_ok();
    reshape(hwnd);
    if had_before && let Some((start, mut press_rect)) = surface.press.get() {
        let mut after = RECT::default();
        if GetWindowRect(hwnd, &mut after).is_ok() {
            let shift_x = after.left - before.left;
            let shift_y = after.top - before.top;
            press_rect.left += shift_x;
            press_rect.right += shift_x;
            press_rect.top += shift_y;
            press_rect.bottom += shift_y;
            surface.press.set(Some((start, press_rect)));
        }
    }
}
unsafe fn reshape(hwnd: HWND) {
    let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
    if style & WS_EX_LAYERED.0 == 0 {
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (style | WS_EX_LAYERED.0) as isize);
        SetWindowRgn(hwnd, None, true);
    }
    let scale = GetDpiForWindow(hwnd).max(96) as f64 / 96.0 * pet_scale(hwnd);
    let (logical_w, logical_h, next_pad) = pet_canvas_size(hwnd);
    let target_w = (logical_w * scale).round() as i32;
    let target_h = (logical_h * scale).round() as i32;
    let pointer = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Surface;
    let mut rect = RECT::default();
    let has_rect = GetWindowRect(hwnd, &mut rect).is_ok();
    let mut move_origin = None;
    if !pointer.is_null() {
        let surface = &*pointer;
        let old_pad = surface.applied_pad.replace(next_pad);
        if old_pad != next_pad && has_rect {
            let dx = ((next_pad.0 - old_pad.0) * scale).round() as i32;
            let dy = ((next_pad.1 - old_pad.1) * scale).round() as i32;
            move_origin = Some((rect.left - dx, rect.top - dy));
        }
        if has_rect && target_w > 0 && target_h > 0 {
            let (nx, ny) = move_origin.unwrap_or((rect.left, rect.top));
            // Update position, size, and layered alpha surface atomically so expanding
            // the Digimon hover/evolve HUD leftward never leaves the pet body transparent
            // or visually shifted while waiting for an asynchronous WM_PAINT.
            if paint_surface(hwnd, surface, Some((nx, ny, target_w, target_h))) {
                animate(hwnd);
                return;
            }
        }
    }
    let (x, y, flags) = if let Some((nx, ny)) = move_origin {
        (nx, ny, SWP_NOACTIVATE | SWP_NOZORDER)
    } else {
        (0, 0, SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOZORDER)
    };
    let _ = SetWindowPos(hwnd, None, x, y, target_w, target_h, flags);
    SetWindowRgn(hwnd, None, true);
    animate(hwnd);
    let _ = InvalidateRect(Some(hwnd), None, false);
}
unsafe fn place(hwnd: HWND, position: Option<(i32, i32)>, snap: bool) {
    if let Some((x, y)) = position {
        let _ = SetWindowPos(
            hwnd,
            None,
            x,
            y,
            0,
            0,
            SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
        );
    }
    let work = area(hwnd);
    let mut rect = RECT::default();
    let _ = GetWindowRect(hwnd, &mut rect);
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    let (mut x, mut y) = position.unwrap_or((
        work.right - width - 24,
        work.top + (work.bottom - work.top - height) / 2,
    ));
    let threshold = (48.0 * GetDpiForWindow(hwnd).max(96) as f64 / 96.0) as i32;
    if snap {
        if x - work.left <= threshold {
            x = work.left;
        } else if work.right - width - x <= threshold {
            x = work.right - width;
        }
        if y - work.top <= threshold {
            y = work.top;
        } else if work.bottom - height - y <= threshold {
            y = work.bottom - height;
        }
    }
    x = x.clamp(work.left, (work.right - width).max(work.left));
    y = y.clamp(work.top, (work.bottom - height).max(work.top));
    let _ = SetWindowPos(
        hwnd,
        None,
        x,
        y,
        0,
        0,
        SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
    );
}
unsafe fn native_menu(hwnd: HWND, surface: &Surface) {
    let Ok(menu) = CreatePopupMenu() else { return };
    let info = surface.info.borrow().clone();
    let open = info["panelOpen"].as_bool().unwrap_or(false);
    let dev_mode = info["digimon"]["devMode"] == true;
    let dev_prompt = info["digimon"]["devEvolvePrompt"] == true;
    let base_rows = crate::context_menu::entries(true, true, info["trayAvailable"] == true, false);
    let mut actions: Vec<&'static str> = Vec::new();
    for row in base_rows {
        if row.action == "quit" && dev_mode {
            let prompt_label = if dev_prompt {
                crate::localization::label("取消可进化提示")
            } else {
                crate::localization::label("模拟可进化提示")
            };
            for (label_str, act) in [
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
                actions.push(act);
                let label: Vec<u16> = label_str.encode_utf16().chain(Some(0)).collect();
                let _ = AppendMenuW(menu, MF_STRING, actions.len(), PCWSTR(label.as_ptr()));
            }
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, None);
        }
        if row.action == "separator" {
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, None);
            continue;
        }
        actions.push(row.action);
        let label: Vec<u16> = row.label.encode_utf16().chain(Some(0)).collect();
        let flags = if row.enabled {
            MF_STRING
        } else {
            MF_STRING | MF_GRAYED
        };
        let _ = AppendMenuW(menu, flags, actions.len(), PCWSTR(label.as_ptr()));
    }
    crate::desktop::native_interaction(&surface.app, true);
    let mut point = POINT::default();
    let _ = GetCursorPos(&mut point);
    let _ = SetForegroundWindow(hwnd);
    surface.outside.menu.store(true, Ordering::Relaxed);
    let selected = TrackPopupMenu(
        menu,
        TPM_RETURNCMD | TPM_RIGHTBUTTON,
        point.x,
        point.y,
        None,
        hwnd,
        None,
    )
    .0;
    surface.outside.menu.store(false, Ordering::Relaxed);
    let _ = DestroyMenu(menu);
    let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
    crate::desktop::native_interaction(&surface.app, false);
    if selected > 0
        && let Some(action) = actions.get(selected as usize - 1)
    {
        dispatch(surface, action);
    } else if open {
        dispatch(surface, "focus-panel");
    }
}
unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_NCCREATE {
        let create = &*(lparam.0 as *const CREATESTRUCTW);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
    }
    if msg == WM_MOUSEACTIVATE {
        return LRESULT(MA_NOACTIVATE as isize);
    }
    let pointer = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Surface;
    if pointer.is_null() {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    let surface = &*pointer;
    match msg {
        WAKE => {
            while let Result::Ok(command) = surface.rx.try_recv() {
                match command {
                    Command::Status(info) => {
                        // Error-only status messages must preserve the last saved preference.
                        let fullscreen_changed = info["petHideInFullscreen"]
                            .as_bool()
                            .is_some_and(|hide| surface.hide_in_fullscreen.replace(hide) != hide);
                        surface
                            .dark
                            .set(info["dark"].as_bool().unwrap_or(surface.dark.get()));

                        let asset_changed = surface.info.borrow()["petAsset"]["spritePath"]
                            != info["petAsset"]["spritePath"];
                        if asset_changed {
                            surface.pet_sprite.replace(
                                pet::Sprite::load(&info["petAsset"])
                                    .unwrap_or_else(pet::Sprite::empty),
                            );
                        } else if crate::pet_frames::DragClips::timing_changed(
                            &surface.info.borrow(),
                            &info,
                        ) {
                            surface.pet_sprite.borrow_mut().drag_clips =
                                crate::pet_frames::DragClips::from_asset(&info["petAsset"]);
                        }
                        let (previous_width, previous_height, previous_pad) = pet_canvas_size(hwnd);
                        let previous_scale = pet_scale(hwnd);
                        let state = serde_json::from_value(info["pet"].clone())
                            .unwrap_or_else(|_| aieyes_core::pets::project(&Default::default()));
                        let next_orbit = crate::pet_orbit::parse_agents(&info);
                        let had_orbit = !surface.orbit_agents.borrow().is_empty();
                        if !had_orbit && !next_orbit.is_empty() {
                            surface.orbit_start.set(std::time::Instant::now());
                        }
                        if surface
                            .orbit_hover
                            .get()
                            .is_some_and(|i| i >= next_orbit.len())
                        {
                            surface.orbit_hover.set(None);
                        }
                        surface.orbit_agents.replace(next_orbit);
                        let changed = asset_changed
                            || surface.pet_state.borrow().behavior != state.behavior
                            || !aieyes_core::pets::same_animation(
                                &surface.pet_state.borrow(),
                                &state,
                            );
                        if changed {
                            let transition = if asset_changed
                                || surface.dragged.get()
                                || pet::reduced_motion()
                            {
                                Default::default()
                            } else {
                                crate::pet_frames::WorkTransition::between(
                                    &surface.pet_state.borrow(),
                                    &state,
                                    &info["petAsset"],
                                )
                            };
                            surface.transition.replace(transition);
                        }
                        surface.pet_state.replace(state);
                        surface.info.replace(info);
                        if fullscreen_changed {
                            sync_quiet(hwnd, surface);
                        }
                        if !surface.dragged.get() {
                            update_digimon_flip_left(hwnd, surface);
                        }
                        let (next_width, next_height, next_pad) = pet_canvas_size(hwnd);
                        if next_width != previous_width
                            || next_height != previous_height
                            || next_pad != previous_pad
                            || pet_scale(hwnd) != previous_scale
                        {
                            reshape_preserving_drag(hwnd, surface);
                            if !surface.dragged.get() {
                                let mut rect = RECT::default();
                                let _ = GetWindowRect(hwnd, &mut rect);
                                place(hwnd, Some((rect.left, rect.top)), false);
                            }
                        }
                        if changed {
                            surface.pet_start.set(std::time::Instant::now());
                        }
                        animate(hwnd);
                        sync_vfx(hwnd, surface);
                        let title = format!(
                            "Aieyes · {} · 单击打开面板，右键菜单",
                            crate::localization::text(
                                surface.info.borrow()["summary"].as_str().unwrap_or("")
                            )
                        );
                        let title = crate::localization::text(&title);
                        tooltip(hwnd, surface, &title, false);
                        let title: Vec<u16> = title.encode_utf16().chain(Some(0)).collect();
                        let _ = SetWindowTextW(hwnd, PCWSTR(title.as_ptr()));
                        let _ = InvalidateRect(Some(hwnd), None, false);
                    }
                    Command::Evolve(payload) => {
                        if !pet::reduced_motion()
                            && let Some(from_sprite) =
                                crate::pet_frames::Sprite::load(&payload["fromPet"])
                            && let Some(to_sprite) =
                                crate::pet_frames::Sprite::load(&payload["toPet"])
                        {
                            let flip = surface.vfx_flip_left.get();
                            if let (
                                Some((from_bgra, from_w, from_h)),
                                Some((to_bgra, to_w, to_h)),
                            ) = (
                                crate::pet_digimon::extract_body_frame0(&from_sprite, flip),
                                crate::pet_digimon::extract_body_frame0(&to_sprite, flip),
                            ) {
                                let accent = crate::pet_digimon::parse_hex_rgb(
                                    payload["digimon"]["accentHex"]
                                        .as_str()
                                        .unwrap_or("#f59e0b"),
                                );
                                *surface.evolution.borrow_mut() = Some(EvolutionState {
                                    from_bgra,
                                    from_w,
                                    from_h,
                                    to_bgra,
                                    to_w,
                                    to_h,
                                    accent_rgb: accent,
                                    started: std::time::Instant::now(),
                                });
                                stop_vfx(hwnd, surface);
                                reshape(hwnd);
                                animate(hwnd);
                                let _ = InvalidateRect(Some(hwnd), None, false);
                            }
                        }
                    }
                    Command::Visible(show) => {
                        surface.wanted.set(show);
                        sync_quiet(hwnd, surface);
                        if show && !surface.quiet.get() {
                            raise_pet(hwnd, surface, true);
                        } else {
                            let _ = ShowWindow(hwnd, SW_HIDE);
                        }
                        animate(hwnd);
                        sync_vfx(hwnd, surface);
                    }
                    Command::Position(position) => {
                        place(hwnd, position, false);
                        reshape(hwnd);
                        save_position(hwnd, surface);
                        sync_vfx(hwnd, surface);
                    }
                    Command::WatchPanel(panel) => {
                        surface
                            .outside
                            .panel
                            .store(panel.unwrap_or(0), Ordering::Relaxed);
                        if let Some(thread) = surface.hook_thread.get() {
                            let watch = WPARAM(usize::from(panel.is_some()));
                            let _ = PostThreadMessageW(thread, HOOK_WATCH, watch, LPARAM(0));
                        }
                    }
                    Command::Stop => {
                        let _ = DestroyWindow(hwnd);
                    }
                }
            }
            LRESULT(0)
        }
        WM_WINDOWPOSCHANGING => {
            if surface.wanted.get() && !surface.quiet.get() {
                crate::passive_window::preserve_topmost(hwnd, lparam);
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_WINDOWPOSCHANGED => {
            // Recover synchronously if a window manager bypassed CHANGING with
            // SWP_NOSENDCHANGING. A posted repair leaves the pet behind for a frame.
            if IsWindowVisible(hwnd).as_bool() && !is_topmost(hwnd) {
                raise_pet(hwnd, surface, false);
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_TIMER if wparam.0 == QUIET_TIMER => {
            sync_quiet(hwnd, surface);
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == VFX_TIMER => {
            sync_vfx(hwnd, surface);
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == PET_TIMER => {
            let _ = KillTimer(Some(hwnd), PET_TIMER);
            surface.timer_deadline.set(None);
            if IsWindowVisible(hwnd).as_bool() {
                let reduced = pet::reduced_motion();
                let mut evolution_finished = false;
                let evolving = {
                    let mut evo = surface.evolution.borrow_mut();
                    if let Some(active) = evo.as_ref() {
                        if active.started.elapsed().as_millis() as u64
                            >= crate::pet_digimon::EVOLUTION_DURATION_MS
                        {
                            *evo = None;
                            evolution_finished = true;
                            false
                        } else {
                            true
                        }
                    } else {
                        false
                    }
                };
                if evolution_finished {
                    reshape(hwnd);
                    sync_vfx(hwnd, surface);
                }
                let frame = surface.frame_index(reduced);
                let has_orbit = !surface.orbit_agents.borrow().is_empty();
                let can_evolve = surface.info.borrow()["digimon"]["canEvolve"] == true;
                if surface.painted_frame.get() != Some(frame)
                    || evolving
                    || evolution_finished
                    || ((has_orbit || can_evolve) && !reduced)
                {
                    let _ = InvalidateRect(Some(hwnd), None, false);
                }
            }
            animate(hwnd);
            LRESULT(0)
        }
        WM_SETTINGCHANGE | WM_THEMECHANGED => {
            animate(hwnd);
            sync_vfx(hwnd, surface);
            crate::desktop::refresh_materials(&surface.app);
            crate::desktop::refresh_tray_icon(&surface.app);
            let _ = InvalidateRect(Some(hwnd), None, false);
            LRESULT(0)
        }
        WM_PAINT => {
            paint(hwnd, surface);
            LRESULT(0)
        }
        WM_ERASEBKGND => LRESULT(1),
        WM_LBUTTONDOWN => {
            let mut point = POINT::default();
            let mut rect = RECT::default();
            let _ = GetCursorPos(&mut point);
            let _ = GetWindowRect(hwnd, &mut rect);
            surface.press.set(Some((point, rect)));
            surface.dragged.set(false);
            let _ = InvalidateRect(Some(hwnd), None, false);
            crate::desktop::native_interaction(&surface.app, true);
            SetCapture(hwnd);
            LRESULT(0)
        }
        WM_MOUSELEAVE => {
            let prev = pet_canvas_size(hwnd);
            let was_hover = surface.hover.replace(false);
            if !surface.dragged.get() {
                update_digimon_flip_left(hwnd, surface);
            }
            if was_hover && pet_canvas_size(hwnd) != prev {
                reshape_preserving_drag(hwnd, surface);
            }
            if surface.orbit_hover.replace(None).is_some() {
                let title = format!(
                    "Aieyes · {} · 单击打开面板，右键菜单",
                    crate::localization::text(
                        surface.info.borrow()["summary"].as_str().unwrap_or("")
                    )
                );
                let title = crate::localization::text(&title);
                tooltip(hwnd, surface, &title, false);
            }
            let _ = InvalidateRect(Some(hwnd), None, false);
            LRESULT(0)
        }
        WM_MOUSEMOVE => {
            if !surface.dragged.get()
                && surface.press.get().is_none()
                && !surface.hover.replace(true)
            {
                let mut tracking = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut tracking);
                if crate::pet_digimon::parse_hud(&surface.info.borrow()).is_some() {
                    update_digimon_flip_left(hwnd, surface);
                    reshape_preserving_drag(hwnd, surface);
                } else {
                    let _ = InvalidateRect(Some(hwnd), None, false);
                }
            }
            let local_x = (lparam.0 & 0xffff) as i16 as f64;
            let local_y = ((lparam.0 >> 16) & 0xffff) as i16 as f64;
            let scale = GetDpiForWindow(hwnd).max(96) as f64 / 96.0 * pet_scale(hwnd);
            let extra_left = crate::pet_digimon::extra_padding(
                crate::pet_digimon::parse_hud(&surface.info.borrow()).as_ref(),
                surface.hover.get() && !surface.dragged.get(),
                surface.digimon_flip_left.get(),
            )
            .0;
            let hovered = {
                let agents = surface.orbit_agents.borrow();
                crate::pet_orbit::hit_test(local_x - extra_left * scale, local_y, scale, &agents)
            };
            if surface.orbit_hover.replace(hovered) != hovered {
                let tip = if let Some(index) = hovered {
                    surface
                        .orbit_agents
                        .borrow()
                        .get(index)
                        .map(crate::pet_orbit::node_tooltip)
                        .unwrap_or_default()
                } else {
                    let title = format!(
                        "Aieyes · {} · 单击打开面板，右键菜单",
                        crate::localization::text(
                            surface.info.borrow()["summary"].as_str().unwrap_or("")
                        )
                    );
                    crate::localization::text(&title)
                };
                tooltip(hwnd, surface, &tip, false);
                let _ = InvalidateRect(Some(hwnd), None, false);
            }
            if let Some((start, rect)) = surface.press.get() {
                let mut point = POINT::default();
                let _ = GetCursorPos(&mut point);
                let dx = point.x - start.x;
                let dy = point.y - start.y;
                if surface.dragged.get() || dx.abs() + dy.abs() > 5 {
                    let mut active_rect = rect;
                    if !surface.dragged.get() {
                        let prev = pet_canvas_size(hwnd);
                        surface.dragged.set(true);
                        surface
                            .transition
                            .borrow_mut()
                            .cancel_pending(surface.pet_start.get().elapsed().as_millis() as u64);
                        surface
                            .alternate_drag
                            .set(crate::pet_frames::DragClips::choose_alternate());
                        surface.drag_start.set(std::time::Instant::now());
                        animate(hwnd);
                        let _ = InvalidateRect(Some(hwnd), None, false);
                        surface.hover.set(false);
                        stop_vfx(hwnd, surface);
                        update_digimon_flip_left(hwnd, surface);
                        if pet_canvas_size(hwnd) != prev {
                            reshape_preserving_drag(hwnd, surface);
                            if let Some((_, updated_rect)) = surface.press.get() {
                                active_rect = updated_rect;
                            }
                        }
                    }
                    let _ = SetWindowPos(
                        hwnd,
                        None,
                        active_rect.left + dx,
                        active_rect.top + dy,
                        0,
                        0,
                        SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
                    );
                }
            }
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            let pressed = surface.press.take().is_some();
            let dragged = surface.dragged.replace(false);
            let _ = ReleaseCapture();
            crate::desktop::native_interaction(&surface.app, false);
            if pressed {
                if dragged {
                    animate(hwnd);
                    let mut rect = RECT::default();
                    let _ = GetWindowRect(hwnd, &mut rect);
                    place(hwnd, Some((rect.left, rect.top)), true);
                    save_position(hwnd, surface);
                    let prev = pet_canvas_size(hwnd);
                    update_digimon_flip_left(hwnd, surface);
                    if pet_canvas_size(hwnd) != prev {
                        reshape(hwnd);
                        let mut snapped = RECT::default();
                        if GetWindowRect(hwnd, &mut snapped).is_ok() {
                            place(hwnd, Some((snapped.left, snapped.top)), false);
                        }
                    }
                    sync_vfx(hwnd, surface);
                } else {
                    let local_x = (lparam.0 & 0xffff) as i16 as f64;
                    let local_y = ((lparam.0 >> 16) & 0xffff) as i16 as f64;
                    let scale = GetDpiForWindow(hwnd).max(96) as f64 / 96.0 * pet_scale(hwnd);
                    let hud = crate::pet_digimon::parse_hud(&surface.info.borrow());
                    let hovered = surface.hover.get() && !surface.dragged.get();
                    let flip = surface.digimon_flip_left.get();
                    let (pad_x, pad_top) =
                        aieyes_core::pets::orbit_padding(!surface.orbit_agents.borrow().is_empty());
                    if surface.evolution.borrow().is_none()
                        && crate::pet_digimon::hit_test_evolve(
                            hud.as_ref(),
                            hovered,
                            flip,
                            pad_x,
                            pad_top,
                            local_x,
                            local_y,
                            scale,
                        )
                    {
                        dispatch(surface, "digimon-evolve");
                    } else {
                        let extra_left =
                            crate::pet_digimon::extra_padding(hud.as_ref(), hovered, flip).0;
                        let hit_provider = {
                            let agents = surface.orbit_agents.borrow();
                            crate::pet_orbit::hit_test(
                                local_x - extra_left * scale,
                                local_y,
                                scale,
                                &agents,
                            )
                            .and_then(|idx| agents.get(idx).map(|a| a.provider.clone()))
                        };
                        if let Some(provider) = hit_provider {
                            dispatch(surface, &format!("orbit-agent:{provider}"));
                        } else {
                            dispatch(surface, "toggle-panel");
                        }
                    }
                }
            }
            let _ = InvalidateRect(Some(hwnd), None, false);
            LRESULT(0)
        }
        WM_CAPTURECHANGED | WM_CANCELMODE => {
            surface.press.set(None);
            let was_dragged = surface.dragged.replace(false);
            if was_dragged {
                animate(hwnd);
                let prev = pet_canvas_size(hwnd);
                update_digimon_flip_left(hwnd, surface);
                if pet_canvas_size(hwnd) != prev {
                    reshape(hwnd);
                }
                sync_vfx(hwnd, surface);
            }
            let _ = InvalidateRect(Some(hwnd), None, false);
            crate::desktop::native_interaction(&surface.app, false);
            LRESULT(0)
        }
        WM_CONTEXTMENU => {
            native_menu(hwnd, surface);
            LRESULT(0)
        }
        // WS_EX_NOACTIVATE is deliberately not a keyboard focus target.
        // Keyboard users enter through the system tray or the main window.
        WM_DPICHANGED => {
            if surface.dragged.get() {
                reshape_preserving_drag(hwnd, surface);
                return LRESULT(0);
            }
            let suggested = &*(lparam.0 as *const RECT);
            let _ = SetWindowPos(
                hwnd,
                None,
                suggested.left,
                suggested.top,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
            );
            reshape(hwnd);
            place(hwnd, Some((suggested.left, suggested.top)), false);
            save_position(hwnd, surface);
            LRESULT(0)
        }
        WM_DISPLAYCHANGE => {
            let mut rect = RECT::default();
            let _ = GetWindowRect(hwnd, &mut rect);
            place(hwnd, Some((rect.left, rect.top)), false);
            reshape(hwnd);
            save_position(hwnd, surface);
            LRESULT(0)
        }
        WM_CLOSE => {
            dispatch(surface, "hide-ball");
            LRESULT(0)
        }
        WM_DESTROY => {
            stop_vfx(hwnd, surface);
            if let Some(vfx) = surface.vfx_hwnd.take() {
                let _ = DestroyWindow(vfx);
            }
            PostQuitMessage(0);
            LRESULT(0)
        }
        WM_NCDESTROY => {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}
unsafe fn save_position(hwnd: HWND, surface: &Surface) {
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_ok() {
        crate::desktop::pet_moved(&surface.app, rect.left, rect.top);
    }
}
// System contrast colors use COLORREF (BGR); GDI+ takes opaque ARGB.
unsafe fn system_argb(index: SYS_COLOR_INDEX) -> u32 {
    let color = GetSysColor(index);
    0xff000000 | ((color & 0xff) << 16) | (color & 0xff00) | ((color >> 16) & 0xff)
}
unsafe fn high_contrast() -> bool {
    let mut settings = HIGHCONTRASTW {
        cbSize: std::mem::size_of::<HIGHCONTRASTW>() as u32,
        ..Default::default()
    };
    SystemParametersInfoW(
        SPI_GETHIGHCONTRAST,
        settings.cbSize,
        Some((&mut settings as *mut HIGHCONTRASTW).cast()),
        SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
    )
    .is_ok()
        && settings.dwFlags.contains(HCF_HIGHCONTRASTON)
}
// Animation uses only the imported atlas.
unsafe fn paint_surface(
    hwnd: HWND,
    surface: &Surface,
    target_rect: Option<(i32, i32, i32, i32)>,
) -> bool {
    let info = surface.info.borrow();
    let state = surface.pet_state.borrow();
    let frame = surface.frame_index(pet::reduced_motion());
    let evo_guard = surface.evolution.borrow();
    let evo_render = evo_guard.as_ref().map(|e| {
        let t = (e.started.elapsed().as_millis() as f32
            / crate::pet_digimon::EVOLUTION_DURATION_MS as f32)
            .clamp(0.0, 1.0);
        pet::EvolutionRender {
            from_bgra: &e.from_bgra,
            from_w: e.from_w,
            from_h: e.from_h,
            to_bgra: &e.to_bgra,
            to_w: e.to_w,
            to_h: e.to_h,
            t,
            accent_rgb: e.accent_rgb,
        }
    });
    let updated = pet::paint(
        hwnd,
        target_rect,
        &surface.pet_sprite.borrow(),
        &state,
        frame,
        surface.font.font,
        &info,
        &surface.orbit_agents.borrow(),
        surface.orbit_hover.get(),
        surface.orbit_start.get().elapsed().as_millis() as u64,
        surface.hover.get() && !surface.dragged.get(),
        surface.digimon_flip_left.get(),
        surface.vfx_flip_left.get(),
        evo_render.as_ref(),
        &mut surface.renderer.borrow_mut(),
    );
    drop(evo_guard);
    if updated {
        surface.painted_frame.set(Some(frame));
        if surface.pet_sprite.borrow().is_wide() && surface.evolution.borrow().is_none() {
            sync_wide_window(hwnd, surface);
        }
    }
    updated
}
unsafe fn paint(hwnd: HWND, surface: &Surface) {
    let mut ps = PAINTSTRUCT::default();
    BeginPaint(hwnd, &mut ps);
    let _ = paint_surface(hwnd, surface, None);
    let _ = EndPaint(hwnd, &ps);
}
