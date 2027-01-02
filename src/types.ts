export type AgentKind = 'claude' | 'codex' | 'gemini' | 'agy' | 'shell' | 'custom';

export type SessionStatus =
  | 'starting'
  | 'running'
  | 'idle'
  | 'needs_attention'
  | 'exited';

export type DeliveryMode = 'pty' | 'inbox';

export type LayoutMode = 'focus' | 'split2' | 'grid4' | 'overview';

export type ThemeMode = 'dark' | 'light';

export interface SessionInfo {
  id: string;
  name: string;
  workspace: string;
  role: string;
  kind: AgentKind;
  command: string;
  args: string[];
  cwd: string;
  git_branch: string | null;
  status: SessionStatus;
  attention_reason: string | null;
  last_preview: string;
  unread_count: number;
  exit_code: number | null;
  created_at: number;
  last_activity_at: number;
  inject_comms: boolean;
  proxy_enabled: boolean;
}

export interface AgentMessage {
  id: string;
  from_id: string;
  from_name: string;
  to_id: string;
  to_name: string;
  content: string;
  mode: DeliveryMode;
  delivered: boolean;
  read: boolean;
  created_at: number;
}

export interface SendMessageRequest {
  from_id?: string | null;
  from_name?: string | null;
  target: string;
  content: string;
  mode: DeliveryMode;
  when_idle?: boolean;
  timeout_secs?: number | null;
}

export interface SendMessageResponse {
  ok: boolean;
  message_ids: string[];
  delivered_to: string[];
  error: string | null;
}

export interface PeekResponse {
  session_id: string;
  session_name: string;
  status: SessionStatus;
  lines: string[];
}

export interface SpawnSessionRequest {
  name: string;
  workspace: string;
  role: string;
  kind: AgentKind;
  command?: string | null;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  inject_comms: boolean;
  initial_prompt?: string | null;
  use_proxy?: boolean | null;
  cols?: number | null;
  rows?: number | null;
}

export interface AgentPreset {
  id: string;
  label: string;
  kind: AgentKind;
  command: string;
  args: string[];
  role: string;
  default_cwd?: string | null;
  env: Record<string, string>;
  inject_comms: boolean;
  use_proxy?: boolean;
}

export interface FleetMemberTemplate {
  name: string;
  role: string;
  kind: AgentKind;
  command?: string | null;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  inject_comms: boolean;
  initial_prompt?: string | null;
}

export interface FleetTemplate {
  id: string;
  name: string;
  description: string;
  workspace: string;
  layout: string;
  members: FleetMemberTemplate[];
}

export interface ProxyConfig {
  enabled: boolean;
  http_proxy: string;
  https_proxy: string;
  all_proxy: string;
  no_proxy: string;
  check_url: string;
  auto_check_on_startup: boolean;
}

export interface ProxyHealth {
  http_addr: string | null;
  http_alive: boolean;
  socks_addr: string | null;
  socks_alive: boolean;
  checked_at: number;
}

export interface DetectedProxy {
  found: boolean;
  source: string;
  http_proxy: string;
  https_proxy: string;
  all_proxy: string;
}

export interface ProxyCheckResult {
  ok: boolean;
  proxy_enabled: boolean;
  ip: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  org: string | null;
  timezone: string | null;
  latency_ms: number;
  raw_json: string | null;
  error: string | null;
  checked_at: number;
}

export interface ShellProfile {
  id: string;
  label: string;
  short: string;
  program: string;
  args: string[];
  family: 'powershell' | 'cmd' | 'posix' | string;
}

export interface AppConfig {
  presets: AgentPreset[];
  fleets: FleetTemplate[];
  groups?: string[];
  default_cwd: string;
  default_shell?: string | null;
  font_size: number;
  font_family: string;
  line_height?: number;
  proxy: ProxyConfig;
  browser_data_dir?: string | null;
  browser_use_proxy?: boolean;
}

export interface SavedUiLayout {
  layout: string;
  active_session_id: string | null;
  slot_ids: string[];
}

export interface BootstrapState {
  sessions: SessionInfo[];
  messages: AgentMessage[];
  config: AppConfig;
  ui_layout?: SavedUiLayout;
  proxy_health: ProxyHealth;
  proxy_egress: ProxyCheckResult | null;
  ipc_url: string;
  fleet_cli_path: string | null;
  available_clis: Record<string, boolean>;
  available_shells?: ShellProfile[];
  platform: string;
}

export interface PtyDataEvent {
  session_id: string;
  data_b64: string;
}

export interface SessionResourceUsage {
  session_id: string;
  session_name: string;
  kind: AgentKind;
  rss_bytes: number;
  process_count: number;
  buffer_bytes: number;
}

export interface ResourceMetrics {
  app_rss_bytes: number;
  rust_rss_bytes?: number;
  webview_rss_bytes?: number;
  agents_rss_bytes: number;
  total_rss_bytes: number;
  rust_buffers_bytes: number;
  total_process_count: number;
  sessions: SessionResourceUsage[];
  config_dir_path: string;
  config_dir_bytes: number;
  temp_files_count: number;
  temp_files_bytes: number;
  app_bundle_bytes: number;
  total_data_bytes: number;
  collected_at: number;
}

export interface StorageCleanupResult {
  removed_files: number;
  freed_bytes: number;
}

// ---------------------------------------------------------------------------
// Embedded Hybrid Browser Types (Native WebView + Chrome CDP)
// ---------------------------------------------------------------------------

export type BrowserEngine = 'native' | 'cdp';

export interface BrowserProfile {
  id: string;
  name: string;
  data_dir: string;
  imported_from?: string | null;
  created_at: number;
}

export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  engine: BrowserEngine;
  profile_id: string;
  loading: boolean;
  can_go_back: boolean;
  can_go_forward: boolean;
  cdp_target_id?: string | null;
  created_at: number;
}

export interface BrowserCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number | null;
  http_only: boolean;
  secure: boolean;
  same_site?: string | null;
  url?: string | null;
}

export interface BrowserStorageState {
  cookies: BrowserCookie[];
  origins: Array<{
    origin: string;
    local_storage: Array<{ name: string; value: string }>;
  }>;
}

export interface BrowserConsoleEntry {
  level: string;
  text: string;
  timestamp: number;
}

export interface BrowserSnapshotResult {
  tab_id: string;
  engine: BrowserEngine;
  url: string;
  title: string;
  snapshot: string;
  element_count: number;
  auth_notice?: string | null;
}

export interface BrowserActionResult {
  ok: boolean;
  tab_id: string;
  url: string;
  title: string;
  data: unknown;
  error?: string | null;
}

export interface BrowserImportResult {
  ok: boolean;
  profile_id: string;
  cookies_imported: number;
  origins_imported: number;
  notes: string[];
}

export interface BrowserStateSummary {
  open: boolean;
  engine: BrowserEngine;
  active_tab_id: string | null;
  active_profile_id: string;
  tabs: BrowserTab[];
  profiles: BrowserProfile[];
  cdp_connected: boolean;
  cdp_port: number | null;
  cdp_browser_name: string | null;
  use_proxy: boolean;
}

export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserViewportSlot {
  tab_id: string;
  rect: BrowserRect;
}

export interface BrowserActivityEvent {
  tab_id: string;
  action: string;
  detail: string;
  timestamp: number;
}

export interface BrowserStorageInfo {
  config_dir: string;
  browser_data_dir: string;
  default_browser_data_dir: string;
  is_custom_browser_dir: boolean;
  browser_data_bytes: number;
  browser_open_tab_count: number;
}

export interface BrowserStorageMigrationResult {
  old_dir: string;
  new_dir: string;
  files_copied: number;
  bytes_copied: number;
  tabs_reopened: number;
}

// ---------------------------------------------------------------------------
// Agent Quota & Token Usage Telemetry
// ---------------------------------------------------------------------------

export interface QuotaWindow {
  id: string;
  label: string;
  remaining_percent?: number | null;
  used_percent?: number | null;
  reset_at?: number | null;
  detail?: string | null;
}

export interface ModelTokenStat {
  model: string;
  tokens: number;
}

export interface TokenUsageSummary {
  window_5h_tokens: number;
  window_5h_messages: number;
  today_tokens: number;
  today_input_tokens: number;
  today_output_tokens: number;
  today_cache_read_tokens: number;
  today_messages: number;
  week_tokens: number;
  estimated_today_usd?: number | null;
  top_models: ModelTokenStat[];
}

export interface AgentQuotaProvider {
  kind: AgentKind;
  name: string;
  available: boolean;
  status: string;
  plan?: string | null;
  source: string;
  windows: QuotaWindow[];
  usage?: TokenUsageSummary | null;
  note?: string | null;
  error?: string | null;
  updated_at: number;
}

export interface AgentQuotaReport {
  providers: AgentQuotaProvider[];
  collected_at: number;
}

export interface TrayTelemetry {
  window_shown: boolean;
  total_sessions: number;
  running_sessions: number;
  rx_bytes_per_sec: number;
  tx_bytes_per_sec: number;
  total_rss_bytes: number;
  rust_rss_bytes: number;
  webview_rss_bytes: number;
  agents_rss_bytes: number;
  proxy_configured: boolean;
  proxy_alive: boolean;
  proxy_addr: string | null;
  proxy_country: string | null;
  proxy_ip: string | null;
  proxy_latency_ms: number;
  quota: AgentQuotaReport | null;
}

/* Apple HIG Theme-Aware System Semantic Accents per CLI family */
export const AGENT_META: Record<
  AgentKind,
  { label: string; short: string; hex: string; tint: string }
> = {
  claude: {
    label: 'Claude Code',
    short: 'CLD',
    hex: 'var(--hig-agent-claude)',
    tint: 'var(--hig-agent-claude-tint)',
  },
  codex: {
    label: 'Codex',
    short: 'CDX',
    hex: 'var(--hig-agent-codex)',
    tint: 'var(--hig-agent-codex-tint)',
  },
  agy: {
    label: 'Antigravity',
    short: 'AGY',
    hex: 'var(--hig-agent-agy)',
    tint: 'var(--hig-agent-agy-tint)',
  },
  gemini: {
    label: 'Gemini CLI',
    short: 'GEM',
    hex: 'var(--hig-agent-gemini)',
    tint: 'var(--hig-agent-gemini-tint)',
  },
  shell: {
    label: '普通 Shell',
    short: 'SH',
    hex: 'var(--hig-agent-shell)',
    tint: 'var(--hig-agent-shell-tint)',
  },
  custom: {
    label: 'Custom',
    short: 'CLI',
    hex: 'var(--hig-agent-custom)',
    tint: 'var(--hig-agent-custom-tint)',
  },
};

/** Returns a concise shell-specific badge (PS / CMD / BASH / PWSH / WSL / ZSH) for Shell sessions, or the agent family badge otherwise. */
export function sessionBadgeShort(session: Pick<SessionInfo, 'kind' | 'command'>): string {
  if (session.kind !== 'shell') {
    return AGENT_META[session.kind].short;
  }
  const raw = (session.command || '').trim();
  if (!raw) return 'SH';
  const base = raw.split(/[\\/]/).pop()?.toLowerCase() ?? raw.toLowerCase();
  const stem = base.replace(/\.(exe|cmd|bat)$/i, '');
  switch (stem) {
    case 'pwsh':
      return 'PWSH';
    case 'powershell':
      return 'PS';
    case 'cmd':
      return 'CMD';
    case 'bash':
    case 'git-bash':
      return 'BASH';
    case 'wsl':
      return 'WSL';
    case 'zsh':
      return 'ZSH';
    case 'fish':
      return 'FISH';
    default:
      return 'SH';
  }
}
