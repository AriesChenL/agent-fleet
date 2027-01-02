use crate::broker::MessageBroker;
use crate::browser_manager::BrowserManager;
use crate::config;
use crate::launcher::{detect_available_clis, detect_available_shells};
use crate::metrics;
use crate::pty_manager::PtyManager;
use crate::quota;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use fleet_core::{
    AgentKind, AgentMessage, AgentQuotaReport, AppConfig, BrowserActionResult, BrowserConsoleEntry,
    BrowserEngine, BrowserImportResult, BrowserProfile, BrowserRect, BrowserSnapshotResult,
    BrowserStateSummary, BrowserStorageInfo, BrowserStorageMigrationResult, BrowserStorageState,
    BrowserTab, BrowserViewportSlot, DetectedProxy,
    PeekResponse,
    ProxyCheckResult, ProxyConfig, ProxyHealth, ResourceMetrics, SavedUiLayout, SendMessageRequest,
    SendMessageResponse, SessionInfo, ShellProfile, SpawnSessionRequest, StorageCleanupResult,
};
use parking_lot::RwLock;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tauri::State;

pub struct AppState {
    pub pty: Arc<PtyManager>,
    pub broker: Arc<MessageBroker>,
    pub browser: Arc<BrowserManager>,
    pub config: Arc<RwLock<AppConfig>>,
    pub proxy_health: Arc<RwLock<ProxyHealth>>,
    pub proxy_egress: Arc<RwLock<Option<ProxyCheckResult>>>,
    pub quota_cache: Arc<RwLock<Option<AgentQuotaReport>>>,
    pub ui_layout: Arc<RwLock<SavedUiLayout>>,
    pub quitting: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapState {
    pub sessions: Vec<SessionInfo>,
    pub messages: Vec<AgentMessage>,
    pub config: AppConfig,
    pub ui_layout: SavedUiLayout,
    pub proxy_health: ProxyHealth,
    pub proxy_egress: Option<ProxyCheckResult>,
    pub ipc_url: String,
    pub fleet_cli_path: Option<String>,
    pub available_clis: HashMap<String, bool>,
    pub available_shells: Vec<ShellProfile>,
    pub platform: String,
}

#[tauri::command]
pub async fn get_bootstrap_state(state: State<'_, AppState>) -> Result<BootstrapState, String> {
    let pty = state.pty.clone();
    let broker = state.broker.clone();
    let cfg = state.config.read().clone();
    let ui_layout = state.ui_layout.read().clone();
    let proxy_health = state.proxy_health.read().clone();
    let proxy_egress = state.proxy_egress.read().clone();
    tokio::task::spawn_blocking(move || {
        let fleet_bin = pty.fleet_bin_path();
        BootstrapState {
            sessions: pty.list_sessions(),
            messages: broker.list_messages(),
            config: cfg,
            ui_layout,
            proxy_health,
            proxy_egress,
            ipc_url: pty.ipc_url(),
            fleet_cli_path: fleet_bin.as_deref().map(|p| p.to_string_lossy().to_string()),
            available_clis: detect_available_clis(fleet_bin.as_deref()),
            available_shells: detect_available_shells(fleet_bin.as_deref()),
            platform: std::env::consts::OS.to_string(),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_ui_layout(state: State<'_, AppState>, ui_layout: SavedUiLayout) {
    *state.ui_layout.write() = ui_layout;
}

#[tauri::command]
pub fn set_window_theme(app: tauri::AppHandle, theme: String) {
    use tauri::{Emitter, Manager};
    if let Some(win) = app.get_window("main") {
        let t = match theme.as_str() {
            "light" => Some(tauri::Theme::Light),
            "dark" => Some(tauri::Theme::Dark),
            _ => None,
        };
        let _ = win.set_theme(t);
    }
    let _ = app.emit("fleet://theme-changed", &theme);
}

#[tauri::command]
pub fn tray_get_telemetry(app: tauri::AppHandle) -> crate::tray::TrayTelemetry {
    crate::tray::current_telemetry(&app)
}

#[tauri::command]
pub fn tray_refresh(app: tauri::AppHandle) {
    crate::tray::request_tray_refresh(&app);
}

#[tauri::command]
pub fn tray_action(app: tauri::AppHandle, action: String) {
    crate::tray::run_tray_action(&app, &action);
}

#[tauri::command]
pub fn tray_resize_popover(app: tauri::AppHandle, height: f64) {
    crate::tray::resize_tray_popover(&app, height);
}

#[tauri::command]
pub async fn resume_session(
    state: State<'_, AppState>,
    session_id: String,
    extra_args: Option<Vec<String>>,
    use_proxy: Option<bool>,
    continue_session: Option<bool>,
) -> Result<SessionInfo, String> {
    let pty = state.pty.clone();
    let args = extra_args.unwrap_or_default();
    tokio::task::spawn_blocking(move || {
        pty.resume_session(&session_id, args, use_proxy, continue_session)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn spawn_session(
    state: State<'_, AppState>,
    req: SpawnSessionRequest,
) -> Result<SessionInfo, String> {
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || pty.spawn_session(req))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn launch_fleet(
    state: State<'_, AppState>,
    fleet_id: String,
    cwd_override: Option<String>,
    use_proxy: Option<bool>,
) -> Result<Vec<SessionInfo>, String> {
    let fleet = {
        let cfg = state.config.read();
        cfg.fleets
            .iter()
            .find(|f| f.id == fleet_id)
            .cloned()
            .ok_or_else(|| format!("Fleet template '{}' not found", fleet_id))?
    };
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || {
        let mut launched = Vec::new();
        for m in fleet.members {
            let cwd = cwd_override
                .clone()
                .filter(|c| !c.trim().is_empty())
                .unwrap_or(m.cwd);
            let req = SpawnSessionRequest {
                name: m.name,
                workspace: fleet.workspace.clone(),
                role: m.role,
                kind: m.kind,
                command: m.command,
                args: m.args,
                cwd,
                env: m.env,
                inject_comms: m.inject_comms,
                initial_prompt: m.initial_prompt,
                use_proxy: Some(use_proxy.unwrap_or(false)),
                cols: None,
                rows: None,
            };
            let info = pty.spawn_session(req).map_err(|e| format!("{:#}", e))?;
            launched.push(info);
        }
        Ok(launched)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn write_pty(
    state: State<'_, AppState>,
    session_id: String,
    data_b64: String,
) -> Result<(), String> {
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || {
        let bytes = BASE64.decode(data_b64).map_err(|e| e.to_string())?;
        pty.write_pty(&session_id, &bytes)
            .map_err(|e| format!("{:#}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn resize_pty(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || {
        pty.resize_pty(&session_id, cols, rows)
            .map_err(|e| format!("{:#}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_session_replay(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<String, String> {
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || {
        pty.get_replay_b64(&session_id)
            .map_err(|e| format!("{:#}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn close_session(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    let pty = state.pty.clone();
    let broker = state.broker.clone();
    tokio::task::spawn_blocking(move || {
        broker.remove_session(&session_id);
        pty.close_session(&session_id)
            .map_err(|e| format!("{:#}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn relaunch_session(
    state: State<'_, AppState>,
    session_id: String,
    use_proxy: Option<bool>,
) -> Result<SessionInfo, String> {
    let pty = state.pty.clone();
    let broker = state.broker.clone();
    tokio::task::spawn_blocking(move || {
        broker.remove_session(&session_id);
        pty.relaunch_session(&session_id, use_proxy)
            .map_err(|e| format!("{:#}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn rename_session(
    state: State<'_, AppState>,
    session_id: String,
    name: Option<String>,
    role: Option<String>,
    workspace: Option<String>,
) -> Result<SessionInfo, String> {
    state
        .pty
        .rename_session(&session_id, name, role, workspace)
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn promote_session_to_agent(
    state: State<'_, AppState>,
    session_id: String,
    kind: AgentKind,
    command: Option<String>,
    args: Vec<String>,
    role: Option<String>,
    inject_comms: bool,
) -> Result<SessionInfo, String> {
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || {
        pty.promote_to_agent(&session_id, kind, command, args, role, inject_comms)
            .map_err(|e| format!("{:#}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn rename_workspace_group(
    state: State<'_, AppState>,
    old_name: String,
    new_name: String,
) -> Result<AppConfig, String> {
    let target = new_name.trim().to_string();
    if target.is_empty() {
        return Err("Group name cannot be empty".into());
    }
    state.pty.reassign_workspace(&old_name, &target);
    let updated_cfg = {
        let mut cfg = state.config.write();
        let mut next: Vec<String> = Vec::new();
        for g in &cfg.groups {
            let mapped = if g == &old_name { &target } else { g };
            if !next.contains(mapped) {
                next.push(mapped.clone());
            }
        }
        if !next.contains(&target) {
            next.push(target);
        }
        cfg.groups = next;
        cfg.clone()
    };
    config::save_config(&updated_cfg).map_err(|e| format!("{:#}", e))?;
    Ok(updated_cfg)
}

#[tauri::command]
pub fn delete_workspace_group(
    state: State<'_, AppState>,
    name: String,
) -> Result<AppConfig, String> {
    if name == "Default" {
        return Err("Cannot delete Default group".into());
    }
    // Safely move any running sessions in this group back to Default (never kills them)
    state.pty.reassign_workspace(&name, "Default");
    let updated_cfg = {
        let mut cfg = state.config.write();
        cfg.groups.retain(|g| g != &name);
        if !cfg.groups.iter().any(|g| g == "Default") {
            cfg.groups.insert(0, "Default".into());
        }
        cfg.clone()
    };
    config::save_config(&updated_cfg).map_err(|e| format!("{:#}", e))?;
    Ok(updated_cfg)
}

#[tauri::command]
pub fn reset_session_to_shell(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<SessionInfo, String> {
    state
        .pty
        .reset_to_shell(&session_id)
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub fn dismiss_attention(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<SessionInfo, String> {
    state
        .pty
        .dismiss_attention(&session_id)
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub fn toggle_shell_proxy(
    state: State<'_, AppState>,
    session_id: String,
    enable: bool,
) -> Result<SessionInfo, String> {
    state
        .pty
        .toggle_shell_proxy(&session_id, enable)
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub fn mark_session_read(
    state: State<'_, AppState>,
    session_id: String,
) -> Option<SessionInfo> {
    state.pty.clear_unread(&session_id)
}

#[tauri::command]
pub async fn send_agent_message(
    state: State<'_, AppState>,
    req: SendMessageRequest,
) -> Result<SendMessageResponse, String> {
    Ok(state.broker.send_message(req).await)
}

#[tauri::command]
pub fn peek_session(
    state: State<'_, AppState>,
    target: String,
    lines: Option<usize>,
) -> Result<PeekResponse, String> {
    let (info, out) = state
        .pty
        .peek_lines(&target, lines.unwrap_or(40))
        .map_err(|e| format!("{:#}", e))?;
    Ok(PeekResponse {
        session_id: info.id,
        session_name: info.name,
        status: info.status,
        lines: out,
    })
}

#[tauri::command]
pub async fn save_config(
    state: State<'_, AppState>,
    new_config: AppConfig,
) -> Result<AppConfig, String> {
    state.browser.sync_use_proxy_from_config(new_config.browser_use_proxy);
    *state.config.write() = new_config.clone();
    let cfg_to_save = new_config.clone();
    tokio::task::spawn_blocking(move || config::save_config(&cfg_to_save))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{:#}", e))?;
    Ok(new_config)
}

#[tauri::command]
pub async fn check_proxy(
    state: State<'_, AppState>,
    proxy_override: Option<ProxyConfig>,
) -> Result<ProxyCheckResult, String> {
    let mut cfg = proxy_override.unwrap_or_else(|| state.config.read().proxy.clone());
    // When testing proxy connectivity explicitly, always probe via the configured proxy ports
    if proxy_override_is_default_check(&cfg) {
        cfg.enabled = true;
    }
    let cfg_health = cfg.clone();
    let health = tokio::task::spawn_blocking(move || config::probe_proxy_health(&cfg_health))
        .await
        .map_err(|e| format!("Proxy health probe failed: {}", e))?;
    *state.proxy_health.write() = health.clone();
    state.pty.sink().emit_proxy_health(health);

    let res = tokio::task::spawn_blocking(move || config::check_proxy(&cfg))
        .await
        .map_err(|e| format!("Proxy check task failed: {}", e))?;
    *state.proxy_egress.write() = Some(res.clone());
    state.pty.sink().emit_proxy_egress(res.clone());
    Ok(res)
}

fn proxy_override_is_default_check(cfg: &ProxyConfig) -> bool {
    !cfg.http_proxy.trim().is_empty()
        || !cfg.https_proxy.trim().is_empty()
        || !cfg.all_proxy.trim().is_empty()
}

#[tauri::command]
pub async fn detect_local_proxy() -> Result<DetectedProxy, String> {
    tokio::task::spawn_blocking(config::detect_local_proxy)
        .await
        .map_err(|e| format!("Failed to detect local proxy: {}", e))
}

#[tauri::command]
pub async fn get_resource_metrics(state: State<'_, AppState>) -> Result<ResourceMetrics, String> {
    let pty = state.pty.clone();
    let broker = state.broker.clone();
    tokio::task::spawn_blocking(move || metrics::collect_resource_metrics(&pty, &broker))
        .await
        .map_err(|e| format!("Failed to collect resource metrics: {}", e))
}

#[tauri::command]
pub async fn cleanup_storage(state: State<'_, AppState>) -> Result<StorageCleanupResult, String> {
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || metrics::cleanup_stale_temp_files(&pty))
        .await
        .map_err(|e| format!("Failed to cleanup storage: {}", e))
}

#[tauri::command]
pub async fn get_agent_quotas(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<AgentQuotaReport, String> {
    let force = force_refresh.unwrap_or(false);
    let now = chrono::Utc::now().timestamp_millis();
    if !force {
        if let Some(cached) = state.quota_cache.read().clone() {
            if now - cached.collected_at < 45_000 {
                return Ok(cached);
            }
        }
    }
    let proxy_cfg = state.config.read().proxy.clone();
    let report = tokio::task::spawn_blocking(move || quota::collect_agent_quotas(&proxy_cfg))
        .await
        .map_err(|e| format!("Failed to collect agent quotas: {}", e))?;
    *state.quota_cache.write() = Some(report.clone());
    Ok(report)
}

// ---------------------------------------------------------------------------
// Embedded Hybrid Browser Commands (Native WebView + Chrome CDP)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn browser_get_state(state: State<'_, AppState>) -> BrowserStateSummary {
    state.browser.get_state()
}

#[tauri::command]
pub fn browser_set_panel_open(state: State<'_, AppState>, open: bool) -> BrowserStateSummary {
    state.browser.set_panel_open(open);
    state.browser.get_state()
}

#[tauri::command]
pub fn browser_sync_bounds(state: State<'_, AppState>, rect: BrowserRect, visible: bool) {
    state.browser.sync_bounds(rect, visible);
}

#[tauri::command]
pub fn browser_sync_slots(
    state: State<'_, AppState>,
    slots: Vec<BrowserViewportSlot>,
    visible: bool,
) {
    state.browser.sync_slots(slots, visible);
}

#[tauri::command]
pub fn browser_set_use_proxy(state: State<'_, AppState>, use_proxy: bool) -> BrowserStateSummary {
    state.browser.set_use_proxy(use_proxy);
    state.browser.get_state()
}

#[tauri::command]
pub async fn browser_switch_engine(
    state: State<'_, AppState>,
    engine: BrowserEngine,
    attach_port: Option<u16>,
) -> Result<BrowserStateSummary, String> {
    state
        .browser
        .switch_engine(engine, attach_port)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_create_tab(
    state: State<'_, AppState>,
    url: String,
    engine: Option<BrowserEngine>,
    profile_id: Option<String>,
    focus: Option<bool>,
) -> Result<BrowserTab, String> {
    state
        .browser
        .create_tab(&url, engine, profile_id, focus.unwrap_or(true))
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_switch_tab(
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<BrowserTab, String> {
    state
        .browser
        .switch_tab(&tab_id)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_close_tab(
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<BrowserStateSummary, String> {
    state
        .browser
        .close_tab(&tab_id)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_navigate(
    state: State<'_, AppState>,
    tab_id: Option<String>,
    url: String,
) -> Result<BrowserTab, String> {
    state
        .browser
        .navigate(tab_id.as_deref(), &url)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_back(
    state: State<'_, AppState>,
    tab_id: Option<String>,
) -> Result<BrowserActionResult, String> {
    state
        .browser
        .go_back(tab_id.as_deref())
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_forward(
    state: State<'_, AppState>,
    tab_id: Option<String>,
) -> Result<BrowserActionResult, String> {
    state
        .browser
        .go_forward(tab_id.as_deref())
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_reload(
    state: State<'_, AppState>,
    tab_id: Option<String>,
) -> Result<BrowserActionResult, String> {
    state
        .browser
        .reload(tab_id.as_deref())
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_snapshot(
    state: State<'_, AppState>,
    tab_id: Option<String>,
    interactive: Option<bool>,
    selector: Option<String>,
) -> Result<BrowserSnapshotResult, String> {
    state
        .browser
        .snapshot(
            tab_id.as_deref(),
            interactive.unwrap_or(true),
            selector.as_deref(),
        )
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_console(
    state: State<'_, AppState>,
    tab_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<BrowserConsoleEntry>, String> {
    state
        .browser
        .get_console(tab_id.as_deref(), limit)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_screenshot(
    state: State<'_, AppState>,
    tab_id: Option<String>,
    format: Option<String>,
    quality: Option<u8>,
) -> Result<serde_json::Value, String> {
    state
        .browser
        .capture_screenshot(tab_id.as_deref(), format.as_deref(), quality)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_cdp_interact(
    state: State<'_, AppState>,
    tab_id: Option<String>,
    kind: String,
    x: f64,
    y: f64,
    delta_y: Option<f64>,
    text: Option<String>,
    key: Option<String>,
) -> Result<(), String> {
    state
        .browser
        .cdp_interact(
            tab_id.as_deref(),
            &kind,
            x,
            y,
            delta_y,
            text.as_deref(),
            key.as_deref(),
        )
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub fn browser_create_profile(
    state: State<'_, AppState>,
    name: String,
    imported_from: Option<String>,
) -> Result<BrowserProfile, String> {
    state
        .browser
        .create_profile(&name, imported_from)
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub fn browser_delete_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<Vec<BrowserProfile>, String> {
    state
        .browser
        .delete_profile(&profile_id)
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub fn browser_select_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<BrowserStateSummary, String> {
    state
        .browser
        .select_profile(&profile_id)
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_import_state(
    state: State<'_, AppState>,
    profile_id: Option<String>,
    raw_input: String,
    source_label: Option<String>,
) -> Result<BrowserImportResult, String> {
    state
        .browser
        .import_storage_state(profile_id.as_deref(), &raw_input, source_label)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_export_state(
    state: State<'_, AppState>,
    tab_id: Option<String>,
) -> Result<BrowserStorageState, String> {
    state
        .browser
        .export_storage_state(tab_id.as_deref())
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_get_storage_info(
    state: State<'_, AppState>,
) -> Result<BrowserStorageInfo, String> {
    let browser = state.browser.clone();
    tokio::task::spawn_blocking(move || browser.get_storage_info())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_set_data_dir(
    state: State<'_, AppState>,
    target_dir: Option<String>,
) -> Result<BrowserStorageMigrationResult, String> {
    state
        .browser
        .migrate_browser_data_dir(target_dir)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn browser_clear_data(state: State<'_, AppState>) -> Result<u64, String> {
    state
        .browser
        .clear_browser_data()
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub fn open_path_in_explorer(path: String) -> Result<(), String> {
    config::open_directory_in_os(&path).map_err(|e| format!("{:#}", e))
}
