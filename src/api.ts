import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import type {
  AgentKind,
  AgentMessage,
  AppConfig,
  BootstrapState,
  DetectedProxy,
  PeekResponse,
  ProxyCheckResult,
  ProxyConfig,
  ProxyHealth,
  PtyDataEvent,
  ResourceMetrics,
  SavedUiLayout,
  SendMessageRequest,
  SendMessageResponse,
  SessionInfo,
  SpawnSessionRequest,
  StorageCleanupResult,
} from './types';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const utf8Encoder = new TextEncoder();

export function utf8ToBase64(text: string): string {
  const bytes = utf8Encoder.encode(text);
  const parts: string[] = [];
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export const fleetApi = {
  getBootstrapState: (): Promise<BootstrapState> => invoke('get_bootstrap_state'),

  saveUiLayout: (uiLayout: SavedUiLayout): Promise<void> =>
    invoke('save_ui_layout', { uiLayout }),

  resumeSession: (
    sessionId: string,
    extraArgs?: string[],
    useProxy?: boolean | null
  ): Promise<SessionInfo> =>
    invoke('resume_session', {
      sessionId,
      extraArgs: extraArgs ?? null,
      useProxy: useProxy ?? null,
    }),

  spawnSession: (req: SpawnSessionRequest): Promise<SessionInfo> =>
    invoke('spawn_session', { req }),

  launchFleet: (
    fleetId: string,
    cwdOverride?: string | null,
    useProxy?: boolean | null
  ): Promise<SessionInfo[]> =>
    invoke('launch_fleet', {
      fleetId,
      cwdOverride: cwdOverride ?? null,
      useProxy: useProxy ?? false,
    }),

  writePty: (sessionId: string, text: string): Promise<void> =>
    invoke('write_pty', { sessionId, dataB64: utf8ToBase64(text) }),

  resizePty: (sessionId: string, cols: number, rows: number): Promise<void> =>
    invoke('resize_pty', { sessionId, cols, rows }),

  getSessionReplay: (sessionId: string): Promise<string> =>
    invoke('get_session_replay', { sessionId }),

  closeSession: (sessionId: string): Promise<void> =>
    invoke('close_session', { sessionId }),

  relaunchSession: (sessionId: string, useProxy?: boolean | null): Promise<SessionInfo> =>
    invoke('relaunch_session', { sessionId, useProxy: useProxy ?? null }),

  renameSession: (
    sessionId: string,
    payload: { name?: string; role?: string; workspace?: string }
  ): Promise<SessionInfo> =>
    invoke('rename_session', {
      sessionId,
      name: payload.name ?? null,
      role: payload.role ?? null,
      workspace: payload.workspace ?? null,
    }),

  promoteSessionToAgent: (
    sessionId: string,
    payload: {
      kind: AgentKind;
      command?: string | null;
      args: string[];
      role?: string | null;
      injectComms: boolean;
    }
  ): Promise<SessionInfo> =>
    invoke('promote_session_to_agent', {
      sessionId,
      kind: payload.kind,
      command: payload.command ?? null,
      args: payload.args,
      role: payload.role ?? null,
      injectComms: payload.injectComms,
    }),

  renameWorkspaceGroup: (oldName: string, newName: string): Promise<AppConfig> =>
    invoke('rename_workspace_group', { oldName, newName }),

  deleteWorkspaceGroup: (name: string): Promise<AppConfig> =>
    invoke('delete_workspace_group', { name }),

  resetSessionToShell: (sessionId: string): Promise<SessionInfo> =>
    invoke('reset_session_to_shell', { sessionId }),

  dismissAttention: (sessionId: string): Promise<SessionInfo> =>
    invoke('dismiss_attention', { sessionId }),

  toggleShellProxy: (sessionId: string, enable: boolean): Promise<SessionInfo> =>
    invoke('toggle_shell_proxy', { sessionId, enable }),

  markSessionRead: (sessionId: string): Promise<SessionInfo | null> =>
    invoke('mark_session_read', { sessionId }),

  sendAgentMessage: (req: SendMessageRequest): Promise<SendMessageResponse> =>
    invoke('send_agent_message', { req }),

  peekSession: (target: string, lines = 40): Promise<PeekResponse> =>
    invoke('peek_session', { target, lines }),

  saveConfig: (newConfig: AppConfig): Promise<AppConfig> =>
    invoke('save_config', { newConfig }),

  checkProxy: (proxyOverride?: ProxyConfig | null): Promise<ProxyCheckResult> =>
    invoke('check_proxy', { proxyOverride: proxyOverride ?? null }),

  detectLocalProxy: (): Promise<DetectedProxy> => invoke('detect_local_proxy'),

  getResourceMetrics: (): Promise<ResourceMetrics> => invoke('get_resource_metrics'),

  cleanupStorage: (): Promise<StorageCleanupResult> => invoke('cleanup_storage'),

  pickFolder: async (defaultPath?: string): Promise<string | null> => {
    if (!isTauriRuntime()) return null;
    const picked = await openDialog({
      directory: true,
      multiple: false,
      defaultPath,
      title: '选择工作目录',
    });
    return typeof picked === 'string' ? picked : null;
  },

  onPtyData: (cb: (ev: PtyDataEvent) => void): Promise<UnlistenFn> =>
    listen<PtyDataEvent>('fleet://pty-data', (e) => cb(e.payload)),

  onSessionUpdate: (cb: (session: SessionInfo) => void): Promise<UnlistenFn> =>
    listen<SessionInfo>('fleet://session-update', (e) => cb(e.payload)),

  onSessionRemoved: (cb: (sessionId: string) => void): Promise<UnlistenFn> =>
    listen<string>('fleet://session-removed', (e) => cb(e.payload)),

  onMessage: (cb: (msg: AgentMessage) => void): Promise<UnlistenFn> =>
    listen<AgentMessage>('fleet://message', (e) => cb(e.payload)),

  onProxyHealth: (cb: (health: ProxyHealth) => void): Promise<UnlistenFn> =>
    listen<ProxyHealth>('fleet://proxy-health', (e) => cb(e.payload)),

  onProxyEgress: (cb: (res: ProxyCheckResult) => void): Promise<UnlistenFn> =>
    listen<ProxyCheckResult>('fleet://proxy-egress', (e) => cb(e.payload)),

  onConfigUpdate: (cb: (cfg: AppConfig) => void): Promise<UnlistenFn> =>
    listen<AppConfig>('fleet://config-update', (e) => cb(e.payload)),

  onFocusSession: (cb: (sessionId: string) => void): Promise<UnlistenFn> =>
    listen<string>('fleet://focus-session', (e) => cb(e.payload)),
};
