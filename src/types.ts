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
  default_cwd: string;
  font_size: number;
  font_family: string;
  proxy: ProxyConfig;
}

export interface BootstrapState {
  sessions: SessionInfo[];
  messages: AgentMessage[];
  config: AppConfig;
  ipc_url: string;
  fleet_cli_path: string | null;
  available_clis: Record<string, boolean>;
  platform: string;
}

export interface PtyDataEvent {
  session_id: string;
  data_b64: string;
}

/* Apple HIG System Semantic Accents per CLI family */
export const AGENT_META: Record<
  AgentKind,
  { label: string; short: string; hex: string; tint: string }
> = {
  claude: {
    label: 'Claude Code',
    short: 'CLD',
    hex: '#FF9F0A',
    tint: 'rgba(255, 159, 10, 0.14)',
  },
  codex: {
    label: 'Codex',
    short: 'CDX',
    hex: '#30D158',
    tint: 'rgba(48, 209, 88, 0.14)',
  },
  agy: {
    label: 'Agy',
    short: 'AGY',
    hex: '#64D2FF',
    tint: 'rgba(100, 210, 255, 0.15)',
  },
  gemini: {
    label: 'Gemini CLI',
    short: 'GEM',
    hex: '#5E5CE6',
    tint: 'rgba(94, 92, 230, 0.16)',
  },
  shell: {
    label: 'Shell',
    short: 'SH',
    hex: '#8E8E93',
    tint: 'rgba(142, 142, 147, 0.15)',
  },
  custom: {
    label: 'Custom',
    short: 'CLI',
    hex: '#BF5AF2',
    tint: 'rgba(191, 90, 242, 0.15)',
  },
};
