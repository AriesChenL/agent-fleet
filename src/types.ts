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

export interface AppConfig {
  presets: AgentPreset[];
  fleets: FleetTemplate[];
  groups?: string[];
  default_cwd: string;
  font_size: number;
  font_family: string;
  line_height?: number;
  proxy: ProxyConfig;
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
