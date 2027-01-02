use crate::config;
use crate::metrics::{
    collect_quick_memory_summary, format_bytes_compact, format_speed_compact,
    trim_process_working_set, NetworkSpeed, NetworkSpeedSampler,
};
use crate::pty_manager::PtyManager;
use crate::quota;
use fleet_core::{AgentQuotaReport, AppConfig, ProxyCheckResult, ProxyHealth, SessionStatus};
use parking_lot::{Mutex, RwLock};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tokio::sync::Notify;

const TRAY_ID: &str = "agent-fleet-tray";
pub const TRAY_POPOVER_LABEL: &str = "tray-popover";
pub const POPOVER_LOGICAL_WIDTH: f64 = 352.0; // 328px card + 12px outer transparent shadow margin on each side
const POPOVER_INITIAL_HEIGHT: f64 = 436.0;

pub struct TrayDeps {
    pub pty: Arc<PtyManager>,
    pub config: Arc<RwLock<AppConfig>>,
    pub proxy_health: Arc<RwLock<ProxyHealth>>,
    pub proxy_egress: Arc<RwLock<Option<ProxyCheckResult>>>,
    pub quota_cache: Arc<RwLock<Option<AgentQuotaReport>>>,
    pub quitting: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct TrayTelemetry {
    pub window_shown: bool,
    pub total_sessions: usize,
    pub running_sessions: usize,
    pub rx_bytes_per_sec: u64,
    pub tx_bytes_per_sec: u64,
    pub total_rss_bytes: u64,
    pub rust_rss_bytes: u64,
    pub webview_rss_bytes: u64,
    pub agents_rss_bytes: u64,
    pub proxy_configured: bool,
    pub proxy_alive: bool,
    pub proxy_addr: Option<String>,
    pub proxy_country: Option<String>,
    pub proxy_ip: Option<String>,
    pub proxy_latency_ms: u64,
    pub quota: Option<AgentQuotaReport>,
}

struct PopoverAnchor {
    click_x: f64,
    click_y: f64,
    open_above: bool,
}

pub struct TrayRuntime {
    deps: TrayDeps,
    latest: Arc<RwLock<TrayTelemetry>>,
    refresh_notify: Arc<Notify>,
    force_refresh: Arc<AtomicBool>,
    last_shown_at: Mutex<Option<Instant>>,
    last_anchor: Mutex<Option<PopoverAnchor>>,
}

pub fn show_main_window(app: &AppHandle) {
    hide_tray_popover(app);
    if let Some(win) = app.get_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn hide_main_window(app: &AppHandle) {
    if let Some(win) = app.get_window("main") {
        let _ = win.hide();
    }
    trim_process_working_set();
}

pub fn is_main_window_shown(app: &AppHandle) -> bool {
    app.get_window("main")
        .map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
        .unwrap_or(false)
}

pub fn hide_tray_popover(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        let _ = win.hide();
    }
}

fn is_tray_popover_visible(app: &AppHandle) -> bool {
    app.get_webview_window(TRAY_POPOVER_LABEL)
        .map(|w| w.is_visible().unwrap_or(false))
        .unwrap_or(false)
}

/// Auto-hides the custom tray flyout when the user clicks anywhere outside it.
pub fn handle_popover_focus_loss(app: &AppHandle) {
    if let Some(rt) = app.try_state::<TrayRuntime>() {
        if let Some(shown_at) = *rt.last_shown_at.lock() {
            // Ignore transient focus handoff flicker right after opening from Windows tray overflow
            if shown_at.elapsed() < Duration::from_millis(240) {
                return;
            }
        }
    }
    hide_tray_popover(app);
}

fn compute_popover_position(
    app: &AppHandle,
    click_x: f64,
    click_y: f64,
    logical_w: f64,
    logical_h: f64,
) -> (i32, i32, bool) {
    let monitor = app
        .monitor_from_point(click_x, click_y)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());

    if let Some(mon) = monitor {
        let scale = mon.scale_factor();
        let wa = mon.work_area();
        let wa_left = wa.position.x as f64;
        let wa_top = wa.position.y as f64;
        let wa_right = wa_left + wa.size.width as f64;
        let wa_bottom = wa_top + wa.size.height as f64;

        let pop_w = logical_w * scale;
        let pop_h = logical_h * scale;
        let pad = 4.0 * scale;

        let open_above = click_y > wa_top + (wa.size.height as f64) * 0.5;
        let raw_x = click_x - pop_w * 0.5;
        let raw_y = if open_above {
            click_y - pop_h - 6.0 * scale
        } else {
            click_y + 8.0 * scale
        };

        let min_x = wa_left + pad;
        let max_x = (wa_right - pop_w - pad).max(min_x);
        let min_y = wa_top + pad;
        let max_y = (wa_bottom - pop_h - pad).max(min_y);

        let x = raw_x.clamp(min_x, max_x).round() as i32;
        let y = raw_y.clamp(min_y, max_y).round() as i32;
        (x, y, open_above)
    } else {
        (
            (click_x - logical_w * 0.5).max(8.0).round() as i32,
            (click_y - logical_h - 8.0).max(8.0).round() as i32,
            true,
        )
    }
}

fn ensure_tray_popover_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(existing) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        return Ok(existing);
    }

    let builder = WebviewWindowBuilder::new(
        app,
        TRAY_POPOVER_LABEL,
        WebviewUrl::App("index.html#tray".into()),
    )
    .title("Agent Fleet")
    .inner_size(POPOVER_LOGICAL_WIDTH, POPOVER_INITIAL_HEIGHT)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false);

    builder.build()
}

pub fn toggle_tray_popover(app: &AppHandle, click_pos: PhysicalPosition<f64>) {
    if let Some(win) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
            return;
        }
    }

    let Ok(win) = ensure_tray_popover_window(app) else {
        show_main_window(app);
        return;
    };

    let scale = win.scale_factor().unwrap_or(1.0);
    let cur_h_logical = win
        .inner_size()
        .map(|s| (s.height as f64) / scale)
        .unwrap_or(POPOVER_INITIAL_HEIGHT)
        .clamp(240.0, 560.0);

    let (x, y, open_above) = compute_popover_position(
        app,
        click_pos.x,
        click_pos.y,
        POPOVER_LOGICAL_WIDTH,
        cur_h_logical,
    );

    let _ = win.set_position(PhysicalPosition::new(x, y));

    if let Some(rt) = app.try_state::<TrayRuntime>() {
        *rt.last_shown_at.lock() = Some(Instant::now());
        *rt.last_anchor.lock() = Some(PopoverAnchor {
            click_x: click_pos.x,
            click_y: click_pos.y,
            open_above,
        });
        let snap = current_telemetry(app);
        let _ = win.emit("fleet://tray-telemetry", snap);
        rt.refresh_notify.notify_one();
    }

    let _ = win.show();
    let _ = win.set_focus();
}

pub fn resize_tray_popover(app: &AppHandle, logical_height: f64) {
    let Some(win) = app.get_webview_window(TRAY_POPOVER_LABEL) else {
        return;
    };
    let clamped_h = logical_height.clamp(240.0, 560.0);
    let _ = win.set_size(LogicalSize::new(POPOVER_LOGICAL_WIDTH, clamped_h));

    if let Some(rt) = app.try_state::<TrayRuntime>() {
        if let Some(anchor) = rt.last_anchor.lock().as_ref() {
            let (x, y, _) = compute_popover_position(
                app,
                anchor.click_x,
                anchor.click_y,
                POPOVER_LOGICAL_WIDTH,
                clamped_h,
            );
            let _ = anchor.open_above;
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
    }
}

pub fn current_telemetry(app: &AppHandle) -> TrayTelemetry {
    if let Some(rt) = app.try_state::<TrayRuntime>() {
        let mut snap = rt.latest.read().clone();
        snap.window_shown = is_main_window_shown(app);
        snap
    } else {
        TrayTelemetry::default()
    }
}

pub fn request_tray_refresh(app: &AppHandle) {
    if let Some(rt) = app.try_state::<TrayRuntime>() {
        rt.force_refresh.store(true, Ordering::Release);
        rt.refresh_notify.notify_one();
    }
}

pub fn run_tray_action(app: &AppHandle, action: &str) {
    match action {
        "toggle_window" => {
            hide_tray_popover(app);
            if is_main_window_shown(app) {
                hide_main_window(app);
            } else {
                show_main_window(app);
            }
        }
        "show_main" => {
            show_main_window(app);
        }
        "open_settings" => {
            show_main_window(app);
            let _ = app.emit("fleet://open-launcher", "presets");
        }
        "open_proxy" => {
            show_main_window(app);
            let _ = app.emit("fleet://open-launcher", "proxy");
        }
        "hide_popover" => {
            hide_tray_popover(app);
        }
        "quit" => {
            hide_tray_popover(app);
            if let Some(rt) = app.try_state::<TrayRuntime>() {
                rt.deps.quitting.store(true, Ordering::Release);
            }
            app.exit(0);
        }
        _ => {}
    }
}

/// Loads the platform-optimized crisp tray icon (keeps macOS app bundle icon.icns untouched).
fn load_tray_icon() -> Image<'static> {
    #[cfg(target_os = "macos")]
    {
        tauri::include_image!("icons/tray-mac.png")
    }
    #[cfg(not(target_os = "macos"))]
    {
        tauri::include_image!("icons/tray-win.png")
    }
}

/// On Windows, also apply the full-bleed (96% fill) crisp icon to the main window & taskbar
/// so both dev mode and installed builds match standard Windows desktop/taskbar icon sizes.
#[cfg(target_os = "windows")]
pub fn apply_windows_window_icon(app: &AppHandle) {
    if let Some(win) = app.get_window("main") {
        let _ = win.set_icon(tauri::include_image!("icons/icon.ico"));
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_windows_window_icon(_app: &AppHandle) {}

pub fn setup_tray(app: &AppHandle, deps: TrayDeps) -> tauri::Result<()> {
    apply_windows_window_icon(app);

    let latest = Arc::new(RwLock::new(TrayTelemetry::default()));
    let refresh_notify = Arc::new(Notify::new());
    let force_refresh = Arc::new(AtomicBool::new(false));

    let deps_for_loop = TrayDeps {
        pty: deps.pty.clone(),
        config: deps.config.clone(),
        proxy_health: deps.proxy_health.clone(),
        proxy_egress: deps.proxy_egress.clone(),
        quota_cache: deps.quota_cache.clone(),
        quitting: deps.quitting.clone(),
    };

    app.manage(TrayRuntime {
        deps,
        latest: latest.clone(),
        refresh_notify: refresh_notify.clone(),
        force_refresh: force_refresh.clone(),
        last_shown_at: Mutex::new(None),
        last_anchor: Mutex::new(None),
    });

    // Pure custom Control-Center flyout (no legacy Win32 native menu)
    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(load_tray_icon())
        .tooltip("Agent Fleet")
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Up,
                position,
                ..
            } => {
                toggle_tray_popover(tray.app_handle(), position);
            }
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                ..
            } => {
                #[cfg(target_os = "macos")]
                {
                    toggle_tray_popover(tray.app_handle(), position);
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = position;
                    show_main_window(tray.app_handle());
                }
            }
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                show_main_window(tray.app_handle());
            }
            _ => {}
        })
        .build(app)?;

    spawn_tray_telemetry_loop(
        app.clone(),
        deps_for_loop,
        latest,
        refresh_notify,
        force_refresh,
    );

    Ok(())
}

fn spawn_tray_telemetry_loop(
    app: AppHandle,
    deps: TrayDeps,
    latest: Arc<RwLock<TrayTelemetry>>,
    refresh_notify: Arc<Notify>,
    force_refresh: Arc<AtomicBool>,
) {
    tauri::async_runtime::spawn(async move {
        let mut net_sampler = NetworkSpeedSampler::new();
        let _ = net_sampler.sample();

        let mut last_mem: Option<(u64, u64, u64, u64, u32)> = None;
        let mut last_mem_at = Instant::now() - Duration::from_secs(60);
        let mut last_quota_attempt = Instant::now() - Duration::from_secs(600);
        let quota_in_flight = Arc::new(AtomicBool::new(false));
        let mut prev_tooltip = String::new();
        let mut tick_count: u64 = 0;

        loop {
            if deps.quitting.load(Ordering::Acquire) {
                break;
            }

            let forced = force_refresh.swap(false, Ordering::AcqRel);
            let popover_open = is_tray_popover_visible(&app);

            // 1. Window & sessions
            let window_shown = is_main_window_shown(&app);
            let sess_list = deps.pty.list_sessions();
            let total_sessions = sess_list.len();
            let running_sessions = sess_list
                .iter()
                .filter(|s| matches!(s.status, SessionStatus::Running | SessionStatus::Starting))
                .count();

            // 2. Network throughput
            let speed: NetworkSpeed = net_sampler.sample();

            // 3. Memory usage (fast private working set every 2s while popover open, else every 8s)
            let mem_interval = if popover_open {
                Duration::from_secs(2)
            } else {
                Duration::from_secs(8)
            };
            if forced || last_mem.is_none() || last_mem_at.elapsed() >= mem_interval {
                let pty_c = deps.pty.clone();
                if let Ok(summary) =
                    tokio::task::spawn_blocking(move || collect_quick_memory_summary(&pty_c)).await
                {
                    last_mem = Some(summary);
                    last_mem_at = Instant::now();
                }
            }
            let (total_rss_bytes, rust_rss_bytes, webview_rss_bytes, agents_rss_bytes, _) =
                last_mem.unwrap_or((0, 0, 0, 0, 0));

            // 4. Proxy health & egress
            if forced {
                let mut pcfg = deps.config.read().proxy.clone();
                let health_ref = deps.proxy_health.clone();
                let egress_ref = deps.proxy_egress.clone();
                let pty_sink = deps.pty.clone();
                let notify_for_proxy = refresh_notify.clone();
                tauri::async_runtime::spawn(async move {
                    let probe_cfg = pcfg.clone();
                    if let Ok(health) =
                        tokio::task::spawn_blocking(move || config::probe_proxy_health(&probe_cfg))
                            .await
                    {
                        let alive = health.http_alive || health.socks_alive;
                        *health_ref.write() = health.clone();
                        pty_sink.sink().emit_proxy_health(health);
                        if alive {
                            pcfg.enabled = true;
                            if let Ok(res) =
                                tokio::task::spawn_blocking(move || config::check_proxy(&pcfg))
                                    .await
                            {
                                *egress_ref.write() = Some(res.clone());
                                pty_sink.sink().emit_proxy_egress(res);
                            }
                        }
                        notify_for_proxy.notify_one();
                    }
                });
            }

            let proxy_cfg = deps.config.read().proxy.clone();
            let proxy_configured = !proxy_cfg.http_proxy.trim().is_empty()
                || !proxy_cfg.https_proxy.trim().is_empty()
                || !proxy_cfg.all_proxy.trim().is_empty();
            let health = deps.proxy_health.read().clone();
            let proxy_alive = proxy_configured && (health.http_alive || health.socks_alive);
            let proxy_addr = health.http_addr.or(health.socks_addr);
            let egress = deps.proxy_egress.read().clone();
            let (proxy_country, proxy_ip, proxy_latency_ms) = match egress.as_ref() {
                Some(eg) if eg.ok => (eg.country.clone(), eg.ip.clone(), eg.latency_ms),
                _ => (None, None, 0),
            };

            // 5. Agent quota cache (warm up shortly after startup, refresh every 3 min or on demand)
            let need_quota = forced
                || (tick_count >= 1
                    && deps.quota_cache.read().is_none()
                    && last_quota_attempt.elapsed() >= Duration::from_secs(30))
                || last_quota_attempt.elapsed() >= Duration::from_secs(180);

            if need_quota && !quota_in_flight.swap(true, Ordering::AcqRel) {
                last_quota_attempt = Instant::now();
                let cfg_for_q = deps.config.read().proxy.clone();
                let cache_for_q = deps.quota_cache.clone();
                let inflight_for_q = quota_in_flight.clone();
                let notify_for_q = refresh_notify.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(report) =
                        tokio::task::spawn_blocking(move || quota::collect_agent_quotas(&cfg_for_q))
                            .await
                    {
                        *cache_for_q.write() = Some(report);
                    }
                    inflight_for_q.store(false, Ordering::Release);
                    notify_for_q.notify_one();
                });
            }

            let quota = deps.quota_cache.read().clone();

            let telemetry = TrayTelemetry {
                window_shown,
                total_sessions,
                running_sessions,
                rx_bytes_per_sec: speed.rx_bytes_per_sec,
                tx_bytes_per_sec: speed.tx_bytes_per_sec,
                total_rss_bytes,
                rust_rss_bytes,
                webview_rss_bytes,
                agents_rss_bytes,
                proxy_configured,
                proxy_alive,
                proxy_addr,
                proxy_country: proxy_country.clone(),
                proxy_ip,
                proxy_latency_ms,
                quota,
            };

            *latest.write() = telemetry.clone();

            if popover_open {
                if let Some(win) = app.get_webview_window(TRAY_POPOVER_LABEL) {
                    let _ = win.emit("fleet://tray-telemetry", &telemetry);
                }
            }

            // 6. Compact hover tooltip (strictly under Windows 127-char limit)
            let mem_short = if total_rss_bytes > 0 {
                format_bytes_compact(total_rss_bytes)
            } else {
                "…".to_string()
            };
            let proxy_short = if !proxy_configured {
                "未配置".to_string()
            } else if !proxy_alive {
                "离线".to_string()
            } else if let Some(ref c) = proxy_country {
                format!("在线 ({})", c)
            } else {
                "在线".to_string()
            };
            let tooltip = format!(
                "Agent Fleet · {} 会话\n网速 ↓ {} ↑ {}\n内存 {} · 代理 {}",
                total_sessions,
                format_speed_compact(speed.rx_bytes_per_sec),
                format_speed_compact(speed.tx_bytes_per_sec),
                mem_short,
                proxy_short
            );
            if tooltip != prev_tooltip {
                if let Some(tray) = app.tray_by_id(TRAY_ID) {
                    let _ = tray.set_tooltip(Some(&tooltip));
                }
                prev_tooltip = tooltip;
            }

            tick_count = tick_count.wrapping_add(1);

            let wait_secs = if popover_open { 1 } else { 3 };
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(wait_secs)) => {}
                _ = refresh_notify.notified() => {}
            }
        }
    });
}
