import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import type {
  AgentKind,
  AgentMessage,
  AgentQuotaReport,
  AppConfig,
  BootstrapState,
  BrowserActionResult,
  BrowserActivityEvent,
  BrowserConsoleEntry,
  BrowserEngine,
  BrowserImportResult,
  BrowserProfile,
  BrowserRect,
  BrowserSnapshotResult,
  BrowserStateSummary,
  BrowserStorageInfo,
  BrowserStorageMigrationResult,
  BrowserStorageState,
  BrowserTab,
  BrowserViewportSlot,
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
  TrayTelemetry,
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

  setWindowTheme: (theme: 'dark' | 'light'): Promise<void> =>
    invoke('set_window_theme', { theme }),

  resumeSession: (
    sessionId: string,
    extraArgs?: string[],
    useProxy?: boolean | null,
    continueSession?: boolean | null
  ): Promise<SessionInfo> =>
    invoke('resume_session', {
      sessionId,
      extraArgs: extraArgs ?? null,
      useProxy: useProxy ?? null,
      continueSession: continueSession ?? null,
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

  getAgentQuotas: (forceRefresh = false): Promise<AgentQuotaReport> =>
    invoke('get_agent_quotas', { forceRefresh }),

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

  onOpenLauncher: (
    cb: (tab: 'single' | 'fleet' | 'proxy' | 'presets') => void
  ): Promise<UnlistenFn> =>
    listen<'single' | 'fleet' | 'proxy' | 'presets'>('fleet://open-launcher', (e) =>
      cb(e.payload)
    ),

  // --- Embedded Hybrid Browser API ---
  browserGetState: (): Promise<BrowserStateSummary> => invoke('browser_get_state'),

  browserSetPanelOpen: (open: boolean): Promise<BrowserStateSummary> =>
    invoke('browser_set_panel_open', { open }),

  browserSyncBounds: (rect: BrowserRect, visible: boolean): Promise<void> =>
    invoke('browser_sync_bounds', { rect, visible }),

  browserSyncSlots: (slots: BrowserViewportSlot[], visible: boolean): Promise<void> =>
    invoke('browser_sync_slots', { slots, visible }),

  browserSetUseProxy: (useProxy: boolean): Promise<BrowserStateSummary> =>
    invoke('browser_set_use_proxy', { useProxy }),

  browserSwitchEngine: (
    engine: BrowserEngine,
    attachPort?: number | null
  ): Promise<BrowserStateSummary> =>
    invoke('browser_switch_engine', { engine, attachPort: attachPort ?? null }),

  browserCreateTab: (
    url: string,
    engine?: BrowserEngine | null,
    profileId?: string | null,
    focus = true
  ): Promise<BrowserTab> =>
    invoke('browser_create_tab', {
      url,
      engine: engine ?? null,
      profileId: profileId ?? null,
      focus,
    }),

  browserSwitchTab: (tabId: string): Promise<BrowserTab> =>
    invoke('browser_switch_tab', { tabId }),

  browserCloseTab: (tabId: string): Promise<BrowserStateSummary> =>
    invoke('browser_close_tab', { tabId }),

  browserNavigate: (url: string, tabId?: string | null): Promise<BrowserTab> =>
    invoke('browser_navigate', { tabId: tabId ?? null, url }),

  browserBack: (tabId?: string | null): Promise<BrowserActionResult> =>
    invoke('browser_back', { tabId: tabId ?? null }),

  browserForward: (tabId?: string | null): Promise<BrowserActionResult> =>
    invoke('browser_forward', { tabId: tabId ?? null }),

  browserReload: (tabId?: string | null): Promise<BrowserActionResult> =>
    invoke('browser_reload', { tabId: tabId ?? null }),

  browserSnapshot: (
    tabId?: string | null,
    interactive = true,
    selector?: string | null
  ): Promise<BrowserSnapshotResult> =>
    invoke('browser_snapshot', {
      tabId: tabId ?? null,
      interactive,
      selector: selector ?? null,
    }),

  browserConsole: (
    tabId?: string | null,
    limit = 50
  ): Promise<BrowserConsoleEntry[]> =>
    invoke('browser_console', { tabId: tabId ?? null, limit }),

  browserScreenshot: (
    tabId?: string | null,
    format: 'png' | 'jpeg' = 'jpeg',
    quality = 75
  ): Promise<{
    ok: boolean;
    tab_id: string;
    engine: string;
    format: string;
    url: string;
    title: string;
    image_b64: string;
  }> =>
    invoke('browser_screenshot', { tabId: tabId ?? null, format, quality }),

  browserCdpInteract: (payload: {
    tabId?: string | null;
    kind: 'click' | 'wheel' | 'text' | 'key';
    x: number;
    y: number;
    deltaY?: number;
    text?: string;
    key?: string;
  }): Promise<void> =>
    invoke('browser_cdp_interact', {
      tabId: payload.tabId ?? null,
      kind: payload.kind,
      x: payload.x,
      y: payload.y,
      deltaY: payload.deltaY ?? null,
      text: payload.text ?? null,
      key: payload.key ?? null,
    }),

  browserCreateProfile: (
    name: string,
    importedFrom?: string | null
  ): Promise<BrowserProfile> =>
    invoke('browser_create_profile', { name, importedFrom: importedFrom ?? null }),

  browserDeleteProfile: (profileId: string): Promise<BrowserProfile[]> =>
    invoke('browser_delete_profile', { profileId }),

  browserSelectProfile: (profileId: string): Promise<BrowserStateSummary> =>
    invoke('browser_select_profile', { profileId }),

  browserImportState: (
    rawInput: string,
    profileId?: string | null,
    sourceLabel?: string | null
  ): Promise<BrowserImportResult> =>
    invoke('browser_import_state', {
      profileId: profileId ?? null,
      rawInput,
      sourceLabel: sourceLabel ?? null,
    }),

  browserExportState: (tabId?: string | null): Promise<BrowserStorageState> =>
    invoke('browser_export_state', { tabId: tabId ?? null }),

  browserGetStorageInfo: (): Promise<BrowserStorageInfo> =>
    invoke('browser_get_storage_info'),

  browserSetDataDir: (
    targetDir: string | null
  ): Promise<BrowserStorageMigrationResult> =>
    invoke('browser_set_data_dir', { targetDir }),

  browserClearData: (): Promise<number> =>
    invoke('browser_clear_data'),

  openPathInExplorer: (path: string): Promise<void> =>
    invoke('open_path_in_explorer', { path }),

  onBrowserState: (cb: (state: BrowserStateSummary) => void): Promise<UnlistenFn> =>
    listen<BrowserStateSummary>('fleet://browser-state', (e) => cb(e.payload)),

  onBrowserActivity: (cb: (ev: BrowserActivityEvent) => void): Promise<UnlistenFn> =>
    listen<BrowserActivityEvent>('fleet://browser-activity', (e) => cb(e.payload)),

  trayGetTelemetry: (): Promise<TrayTelemetry> => invoke('tray_get_telemetry'),

  trayRefresh: (): Promise<void> => invoke('tray_refresh'),

  trayAction: (
    action: 'toggle_window' | 'show_main' | 'open_settings' | 'open_proxy' | 'hide_popover' | 'quit'
  ): Promise<void> => invoke('tray_action', { action }),

  trayResizePopover: (height: number): Promise<void> =>
    invoke('tray_resize_popover', { height }),

  onTrayTelemetry: (cb: (data: TrayTelemetry) => void): Promise<UnlistenFn> =>
    listen<TrayTelemetry>('fleet://tray-telemetry', (e) => cb(e.payload)),

  onThemeChanged: (cb: (theme: string) => void): Promise<UnlistenFn> =>
    listen<string>('fleet://theme-changed', (e) => cb(e.payload)),
};
