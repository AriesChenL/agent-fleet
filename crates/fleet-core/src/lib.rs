use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Supported native CLI agent families.
/// Agent Fleet never replaces the native runtime or subagent harness of these CLIs;
/// it spawns them inside a real PTY and optionally injects MCP/CLI comms bridges.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentKind {
    Claude,
    Codex,
    Gemini,
    Agy,
    Shell,
    Custom,
}

impl AgentKind {
    pub fn default_command(&self) -> &'static str {
        match self {
            AgentKind::Claude => "claude",
            AgentKind::Codex => "codex",
            AgentKind::Gemini => "gemini",
            AgentKind::Agy => "agy",
            AgentKind::Shell => {
                #[cfg(target_os = "windows")]
                {
                    "powershell.exe"
                }
                #[cfg(not(target_os = "windows"))]
                {
                    "zsh"
                }
            }
            AgentKind::Custom => "",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            AgentKind::Claude => "Claude Code",
            AgentKind::Codex => "Codex",
            AgentKind::Gemini => "Gemini CLI",
            AgentKind::Agy => "Agy",
            AgentKind::Shell => "Shell",
            AgentKind::Custom => "Custom",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Starting,
    Running,
    Idle,
    NeedsAttention,
    Exited,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInfo {
    pub id: String,
    pub name: String,
    pub workspace: String,
    pub role: String,
    pub kind: AgentKind,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub git_branch: Option<String>,
    pub status: SessionStatus,
    pub attention_reason: Option<String>,
    pub last_preview: String,
    pub unread_count: usize,
    pub exit_code: Option<i32>,
    pub created_at: i64,
    pub last_activity_at: i64,
    pub inject_comms: bool,
    #[serde(default)]
    pub proxy_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryMode {
    /// Injects message directly into the target PTY using bracketed paste + Enter.
    Pty,
    /// Places message into target's mailbox/inbox without interrupting PTY input.
    Inbox,
}

impl Default for DeliveryMode {
    fn default() -> Self {
        DeliveryMode::Pty
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentMessage {
    pub id: String,
    pub from_id: String,
    pub from_name: String,
    pub to_id: String,
    pub to_name: String,
    pub content: String,
    pub mode: DeliveryMode,
    pub delivered: bool,
    pub read: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendMessageRequest {
    pub from_id: Option<String>,
    pub from_name: Option<String>,
    /// Target session ID or case-insensitive session name (or "*" for broadcast).
    pub target: String,
    pub content: String,
    #[serde(default)]
    pub mode: DeliveryMode,
    /// When true and mode == Pty, wait briefly until target session becomes Idle before pasting.
    #[serde(default)]
    pub when_idle: bool,
    /// Max seconds to wait if when_idle is true (default 30).
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendMessageResponse {
    pub ok: bool,
    pub message_ids: Vec<String>,
    pub delivered_to: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeekResponse {
    pub session_id: String,
    pub session_name: String,
    pub status: SessionStatus,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusReportRequest {
    pub session_id: String,
    pub status: SessionStatus,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpawnSessionRequest {
    pub name: String,
    pub workspace: String,
    #[serde(default)]
    pub role: String,
    pub kind: AgentKind,
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: String,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default = "default_true")]
    pub inject_comms: bool,
    /// Optional initial prompt sent automatically after startup delay.
    pub initial_prompt: Option<String>,
    /// Override global proxy setting for this session (None = follow global config.proxy.enabled).
    #[serde(default)]
    pub use_proxy: Option<bool>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentPreset {
    pub id: String,
    pub label: String,
    pub kind: AgentKind,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub role: String,
    pub default_cwd: Option<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default = "default_true")]
    pub inject_comms: bool,
    #[serde(default)]
    pub use_proxy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FleetMemberTemplate {
    pub name: String,
    pub role: String,
    pub kind: AgentKind,
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: String,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default = "default_true")]
    pub inject_comms: bool,
    pub initial_prompt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FleetTemplate {
    pub id: String,
    pub name: String,
    pub description: String,
    pub workspace: String,
    /// Preferred layout after launch: "focus" | "split2" | "grid4" | "overview"
    #[serde(default = "default_layout")]
    pub layout: String,
    pub members: Vec<FleetMemberTemplate>,
}

fn default_layout() -> String {
    "split2".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub http_proxy: String,
    #[serde(default)]
    pub https_proxy: String,
    #[serde(default)]
    pub all_proxy: String,
    #[serde(default = "default_no_proxy")]
    pub no_proxy: String,
    #[serde(default = "default_check_url")]
    pub check_url: String,
    #[serde(default)]
    pub auto_check_on_startup: bool,
}

fn default_no_proxy() -> String {
    "127.0.0.1,localhost,::1".to_string()
}

fn default_check_url() -> String {
    "https://ipinfo.io/json".to_string()
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            http_proxy: String::new(),
            https_proxy: String::new(),
            all_proxy: String::new(),
            no_proxy: default_no_proxy(),
            check_url: default_check_url(),
            auto_check_on_startup: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedProxy {
    pub found: bool,
    pub source: String,
    pub http_proxy: String,
    pub https_proxy: String,
    pub all_proxy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProxyHealth {
    pub http_addr: Option<String>,
    pub http_alive: bool,
    pub socks_addr: Option<String>,
    pub socks_alive: bool,
    pub checked_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyCheckResult {
    pub ok: bool,
    pub proxy_enabled: bool,
    pub ip: Option<String>,
    pub city: Option<String>,
    pub region: Option<String>,
    pub country: Option<String>,
    pub org: Option<String>,
    pub timezone: Option<String>,
    pub latency_ms: u64,
    pub raw_json: Option<String>,
    pub error: Option<String>,
    pub checked_at: i64,
}

fn default_line_height() -> f32 {
    1.28
}

fn default_groups() -> Vec<String> {
    vec!["Default".to_string()]
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ShellProfile {
    /// Stable identifier: "pwsh" | "powershell" | "cmd" | "git-bash" | "wsl" | "zsh" | "bash" | "fish"
    pub id: String,
    /// Human-readable label shown in terminal picker & settings
    pub label: String,
    /// Compact badge shown on sidebar / pane header: "PWSH" | "PS" | "CMD" | "BASH" | "WSL" | "ZSH" | "SH"
    pub short: String,
    /// Executable name or full path
    pub program: String,
    /// Default interactive launch arguments
    #[serde(default)]
    pub args: Vec<String>,
    /// Syntax family for in-place commands: "powershell" | "cmd" | "posix"
    pub family: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub presets: Vec<AgentPreset>,
    pub fleets: Vec<FleetTemplate>,
    #[serde(default = "default_groups")]
    pub groups: Vec<String>,
    pub default_cwd: String,
    #[serde(default)]
    pub default_shell: Option<String>,
    pub font_size: u16,
    pub font_family: String,
    #[serde(default = "default_line_height")]
    pub line_height: f32,
    #[serde(default)]
    pub proxy: ProxyConfig,
    /// Optional custom directory for embedded browser user data (WebView2/WKWebView cookies, storage & cache).
    #[serde(default)]
    pub browser_data_dir: Option<String>,
    /// Whether the embedded browser routes new tabs through the configured local proxy by default.
    #[serde(default)]
    pub browser_use_proxy: bool,
}

/// Environment variable names shared between Agent Fleet desktop app and `fleet` CLI/MCP bridge.
pub mod env_keys {
    pub const IPC_URL: &str = "FLEET_IPC_URL";
    pub const TOKEN: &str = "FLEET_TOKEN";
    pub const SESSION_ID: &str = "FLEET_SESSION_ID";
    pub const SESSION_NAME: &str = "FLEET_SESSION_NAME";
    pub const WORKSPACE: &str = "FLEET_WORKSPACE";
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionResourceUsage {
    pub session_id: String,
    pub session_name: String,
    pub kind: AgentKind,
    pub rss_bytes: u64,
    pub process_count: u32,
    pub buffer_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResourceMetrics {
    /// Resident / private working-set memory of Agent Fleet main process + WebView helper processes
    pub app_rss_bytes: u64,
    /// Resident / private working-set memory of the Rust host binary itself (`agent-fleet`)
    #[serde(default)]
    pub rust_rss_bytes: u64,
    /// Resident / private working-set memory of WebView2 / WKWebView helper processes
    #[serde(default)]
    pub webview_rss_bytes: u64,
    /// Resident / private working-set memory of all running CLI agent subtrees (Claude/Codex/Antigravity/Shell/MCP)
    pub agents_rss_bytes: u64,
    /// Total resident memory (app + all running agent subtrees)
    pub total_rss_bytes: u64,
    /// In-memory Rust PTY replay buffers, line buffers, and message broker history
    pub rust_buffers_bytes: u64,
    /// Total active processes across app + agent trees
    pub total_process_count: u32,
    /// Per-session memory breakdown (sorted descending by rss_bytes)
    pub sessions: Vec<SessionResourceUsage>,
    /// User config & data directory (~/.agent-fleet)
    pub config_dir_path: String,
    pub config_dir_bytes: u64,
    /// Runtime temp MCP config files (/tmp/agent-fleet-mcp-*.json)
    pub temp_files_count: u32,
    pub temp_files_bytes: u64,
    /// Installed application bundle / binary footprint on disk
    pub app_bundle_bytes: u64,
    /// Total user data + temp cache storage bytes
    pub total_data_bytes: u64,
    pub collected_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageCleanupResult {
    pub removed_files: u32,
    pub freed_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedSessionSnapshot {
    pub info: SessionInfo,
    pub orig_req: SpawnSessionRequest,
    /// Last <= 128 KiB of raw ANSI PTY output (Base64) so terminal content restores visually
    #[serde(default)]
    pub replay_b64: String,
    /// Last <= 80 stripped plain-text lines so peek works even before resuming
    #[serde(default)]
    pub text_lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SavedUiLayout {
    #[serde(default)]
    pub layout: String,
    #[serde(default)]
    pub active_session_id: Option<String>,
    #[serde(default)]
    pub slot_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WorkspaceSnapshot {
    #[serde(default)]
    pub sessions: Vec<SavedSessionSnapshot>,
    #[serde(default)]
    pub messages: Vec<AgentMessage>,
    #[serde(default)]
    pub ui: SavedUiLayout,
    #[serde(default)]
    pub saved_at: i64,
}

// ---------------------------------------------------------------------------
// Embedded Hybrid Browser Types (Native WebView + Chrome CDP)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BrowserEngine {
    /// Tauri native child WebView (WKWebView on macOS, WebView2 on Windows)
    Native,
    /// Local Chrome / Chromium / Edge controlled over Chrome DevTools Protocol
    Cdp,
}

impl Default for BrowserEngine {
    fn default() -> Self {
        BrowserEngine::Native
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserProfile {
    pub id: String,
    pub name: String,
    pub data_dir: String,
    #[serde(default)]
    pub imported_from: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserTab {
    pub id: String,
    pub title: String,
    pub url: String,
    pub engine: BrowserEngine,
    pub profile_id: String,
    #[serde(default)]
    pub loading: bool,
    #[serde(default)]
    pub can_go_back: bool,
    #[serde(default)]
    pub can_go_forward: bool,
    #[serde(default)]
    pub cdp_target_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BrowserCookie {
    pub name: String,
    pub value: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default = "default_cookie_path")]
    pub path: String,
    /// Unix timestamp in seconds (supports both Playwright `expires` and Cookie-Editor `expirationDate`)
    #[serde(default, alias = "expirationDate")]
    pub expires: Option<f64>,
    #[serde(default, alias = "httpOnly")]
    pub http_only: bool,
    #[serde(default)]
    pub secure: bool,
    #[serde(default, alias = "sameSite")]
    pub same_site: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

fn default_cookie_path() -> String {
    "/".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BrowserLocalStorageItem {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BrowserOriginStorage {
    pub origin: String,
    #[serde(default, alias = "localStorage")]
    pub local_storage: Vec<BrowserLocalStorageItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BrowserStorageState {
    #[serde(default)]
    pub cookies: Vec<BrowserCookie>,
    #[serde(default)]
    pub origins: Vec<BrowserOriginStorage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserConsoleEntry {
    pub level: String,
    pub text: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserSnapshotResult {
    pub tab_id: String,
    pub engine: BrowserEngine,
    pub url: String,
    pub title: String,
    pub snapshot: String,
    pub element_count: usize,
    #[serde(default)]
    pub auth_notice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserActionResult {
    pub ok: bool,
    pub tab_id: String,
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub data: serde_json::Value,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserImportResult {
    pub ok: bool,
    pub profile_id: String,
    pub cookies_imported: usize,
    pub origins_imported: usize,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserStateSummary {
    pub open: bool,
    pub engine: BrowserEngine,
    pub active_tab_id: Option<String>,
    pub active_profile_id: String,
    pub tabs: Vec<BrowserTab>,
    pub profiles: Vec<BrowserProfile>,
    pub cdp_connected: bool,
    pub cdp_port: Option<u16>,
    pub cdp_browser_name: Option<String>,
    pub use_proxy: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
pub struct BrowserRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserViewportSlot {
    pub tab_id: String,
    pub rect: BrowserRect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserActivityEvent {
    pub tab_id: String,
    pub action: String,
    pub detail: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserStorageInfo {
    pub config_dir: String,
    pub browser_data_dir: String,
    pub default_browser_data_dir: String,
    pub is_custom_browser_dir: bool,
    pub browser_data_bytes: u64,
    pub browser_open_tab_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserStorageMigrationResult {
    pub old_dir: String,
    pub new_dir: String,
    pub files_copied: usize,
    pub bytes_copied: u64,
    pub tabs_reopened: usize,
}

// ---------------------------------------------------------------------------
// Agent Quota & Token Usage Telemetry (Claude Code, Codex, Antigravity)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuotaWindow {
    pub id: String,
    pub label: String,
    /// Remaining percentage (0.0 - 100.0) when officially reported
    #[serde(default)]
    pub remaining_percent: Option<f64>,
    /// Used percentage (0.0 - 100.0) when officially reported
    #[serde(default)]
    pub used_percent: Option<f64>,
    /// Unix epoch milliseconds when this quota window resets
    #[serde(default)]
    pub reset_at: Option<i64>,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ModelTokenStat {
    pub model: String,
    pub tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TokenUsageSummary {
    pub window_5h_tokens: u64,
    pub window_5h_messages: u64,
    pub today_tokens: u64,
    pub today_input_tokens: u64,
    pub today_output_tokens: u64,
    pub today_cache_read_tokens: u64,
    pub today_messages: u64,
    pub week_tokens: u64,
    #[serde(default)]
    pub estimated_today_usd: Option<f64>,
    #[serde(default)]
    pub top_models: Vec<ModelTokenStat>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentQuotaProvider {
    pub kind: AgentKind,
    pub name: String,
    pub available: bool,
    /// "ok" | "unavailable" | "error"
    pub status: String,
    #[serde(default)]
    pub plan: Option<String>,
    pub source: String,
    #[serde(default)]
    pub windows: Vec<QuotaWindow>,
    #[serde(default)]
    pub usage: Option<TokenUsageSummary>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentQuotaReport {
    pub providers: Vec<AgentQuotaProvider>,
    pub collected_at: i64,
}
