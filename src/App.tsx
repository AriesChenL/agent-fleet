import { useCallback, useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { fleetApi, isTauriRuntime } from './api';
import { CommandPalette } from './components/CommandPalette';
import { LaunchModal } from './components/LaunchModal';
import { MessageDrawer } from './components/MessageDrawer';
import { Sidebar } from './components/Sidebar';
import { Stage } from './components/Stage';
import { TopBar } from './components/TopBar';
import { useShortcuts } from './hooks/useShortcuts';
import { terminalRegistry } from './terminalRegistry';
import type {
  AgentKind,
  AgentMessage,
  AgentPreset,
  AppConfig,
  DeliveryMode,
  FleetTemplate,
  LayoutMode,
  PeekResponse,
  ProxyCheckResult,
  ProxyConfig,
  SessionInfo,
  SpawnSessionRequest,
  ThemeMode,
} from './types';

const FALLBACK_CONFIG: AppConfig = {
  presets: [],
  fleets: [],
  default_cwd: '~',
  font_size: 13,
  font_family: '"SF Mono", ui-monospace, Menlo, Consolas, monospace',
  proxy: {
    enabled: false,
    http_proxy: 'http://127.0.0.1:7001',
    https_proxy: 'http://127.0.0.1:7001',
    all_proxy: 'socks5://127.0.0.1:7002',
    no_proxy: '127.0.0.1,localhost,::1',
    check_url: 'https://ipinfo.io/json',
    auto_check_on_startup: false,
  },
};

export default function App() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
  const [availableClis, setAvailableClis] = useState<Record<string, boolean>>({});
  const [platform, setPlatform] = useState<string>('macos');

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = window.localStorage.getItem('agent-fleet-theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const [layout, setLayout] = useState<LayoutMode>('focus');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [slotIds, setSlotIds] = useState<string[]>([]);
  const [commsOpen, setCommsOpen] = useState(false);
  const [commsTarget, setCommsTarget] = useState('*');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [launcherState, setLauncherState] = useState<{
    open: boolean;
    tab: 'single' | 'fleet' | 'proxy' | 'presets';
  }>({ open: false, tab: 'single' });
  const [proxyCheck, setProxyCheck] = useState<ProxyCheckResult | null>(null);
  const [checkingProxy, setCheckingProxy] = useState(false);
  const [peekData, setPeekData] = useState<PeekResponse | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const runProxyCheck = useCallback(async (override?: ProxyConfig) => {
    if (!isTauriRuntime()) return;
    setCheckingProxy(true);
    try {
      const res = await fleetApi.checkProxy(override ?? null);
      setProxyCheck(res);
    } catch (err) {
      setProxyCheck({
        ok: false,
        proxy_enabled: override?.enabled ?? true,
        ip: null,
        city: null,
        region: null,
        country: null,
        org: null,
        timezone: null,
        latency_ms: 0,
        raw_json: null,
        error: String(err),
        checked_at: Date.now(),
      });
    } finally {
      setCheckingProxy(false);
    }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem('agent-fleet-theme', theme);
    terminalRegistry.setTheme(theme);
  }, [theme]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let mounted = true;
    const unlisteners: Array<() => void> = [];

    (async () => {
      try {
        const boot = await fleetApi.getBootstrapState();
        if (!mounted) return;
        setSessions(boot.sessions);
        setMessages(boot.messages);
        setConfig(boot.config);
        setAvailableClis(boot.available_clis);
        setPlatform(boot.platform);
        terminalRegistry.setAppearance(boot.config.font_size, boot.config.font_family);
        if (boot.config.proxy?.auto_check_on_startup) {
          void runProxyCheck(boot.config.proxy);
        }
        if (boot.sessions.length > 0) {
          setActiveSessionId(boot.sessions[0].id);
          setSlotIds(boot.sessions.slice(0, 4).map((s) => s.id));
        }

        const u1 = await fleetApi.onPtyData((ev) => {
          terminalRegistry.writeBase64(ev.session_id, ev.data_b64);
        });
        const u2 = await fleetApi.onSessionUpdate((updated) => {
          setSessions((prev) => {
            const idx = prev.findIndex((s) => s.id === updated.id);
            if (idx === -1) return [...prev, updated];
            const next = [...prev];
            next[idx] = updated;
            return next;
          });
        });
        const u3 = await fleetApi.onSessionRemoved((sid) => {
          terminalRegistry.dispose(sid);
          setSessions((prev) => prev.filter((s) => s.id !== sid));
          setSlotIds((prev) => prev.filter((id) => id !== sid));
          setActiveSessionId((prev) => (prev === sid ? null : prev));
        });
        const u4 = await fleetApi.onMessage((msg) => {
          setMessages((prev) => [...prev.slice(-499), msg]);
        });
        unlisteners.push(u1, u2, u3, u4);
      } catch (err) {
        showToast(`初始化失败: ${String(err)}`);
      }
    })();

    return () => {
      mounted = false;
      for (const fn of unlisteners) fn();
    };
  }, [showToast]);

  useEffect(() => {
    if (sessions.length === 0) {
      setActiveSessionId(null);
      return;
    }
    if (!activeSessionId || !sessions.some((s) => s.id === activeSessionId)) {
      setActiveSessionId(sessions[0].id);
    }
  }, [sessions, activeSessionId]);

  const attentionSessions = useMemo(
    () => sessions.filter((s) => s.status === 'needs_attention' || s.unread_count > 0),
    [sessions]
  );

  const unreadMessages = useMemo(
    () => sessions.reduce((acc, s) => acc + s.unread_count, 0),
    [sessions]
  );

  const visibleSessionIds = useMemo(() => {
    if (layout === 'overview') return [];
    if (layout === 'focus') return activeSessionId ? [activeSessionId] : [];
    const max = layout === 'split2' ? 2 : 4;
    const result: string[] = [];
    for (const id of slotIds) {
      if (sessions.some((s) => s.id === id) && !result.includes(id)) {
        result.push(id);
      }
      if (result.length >= max) break;
    }
    for (const s of sessions) {
      if (result.length >= max) break;
      if (!result.includes(s.id)) result.push(s.id);
    }
    return result;
  }, [layout, activeSessionId, slotIds, sessions]);

  const selectSession = useCallback(
    (id: string) => {
      setActiveSessionId(id);
      if (layout === 'overview') {
        setLayout('focus');
      } else if (layout !== 'focus' && !slotIds.includes(id)) {
        setSlotIds((prev) => [id, ...prev.filter((x) => x !== id)].slice(0, 4));
      }
      fleetApi.markSessionRead(id).catch(() => {});
    },
    [layout, slotIds]
  );

  const pinToSplit = useCallback(
    (id: string) => {
      setActiveSessionId(id);
      setSlotIds((prev) => {
        const filtered = prev.filter((x) => x !== id);
        if (activeSessionId && activeSessionId !== id) {
          return [activeSessionId, id, ...filtered.filter((x) => x !== activeSessionId)].slice(
            0,
            4
          );
        }
        return [id, ...filtered].slice(0, 4);
      });
      if (layout === 'focus' || layout === 'overview') {
        setLayout('split2');
      }
      fleetApi.markSessionRead(id).catch(() => {});
    },
    [activeSessionId, layout]
  );

  const spawnSingle = useCallback(
    async (req: SpawnSessionRequest) => {
      try {
        const created = await fleetApi.spawnSession(req);
        setSessions((prev) =>
          prev.some((s) => s.id === created.id) ? prev : [...prev, created]
        );
        setActiveSessionId(created.id);
        setSlotIds((prev) => [created.id, ...prev.filter((x) => x !== created.id)].slice(0, 4));
        if (layout === 'overview') setLayout('focus');
      } catch (err) {
        showToast(`启动失败: ${String(err)}`);
      }
    },
    [layout, showToast]
  );

  const quickLaunchPreset = useCallback(
    async (preset: AgentPreset, useProxy = false) => {
      const activeSession = sessions.find((s) => s.id === activeSessionId);
      const cwd = preset.default_cwd || activeSession?.cwd || config.default_cwd;
      const workspace = activeSession?.workspace || 'Default';
      await spawnSingle({
        name: preset.id,
        workspace,
        role: preset.role,
        kind: preset.kind,
        command: preset.command,
        args: preset.args,
        cwd,
        env: preset.env,
        inject_comms: preset.inject_comms,
        initial_prompt: null,
        use_proxy: useProxy,
      });
    },
    [sessions, activeSessionId, config.default_cwd, spawnSingle]
  );

  const quickNewShell = useCallback(
    async (useProxy = false) => {
      const activeSession = sessions.find((s) => s.id === activeSessionId);
      const cwd = activeSession?.cwd || config.default_cwd;
      const workspace = activeSession?.workspace || 'Default';
      await spawnSingle({
        name: 'shell',
        workspace,
        role: '终端',
        kind: 'shell',
        command: null,
        args: [],
        cwd,
        env: {},
        inject_comms: true,
        initial_prompt: null,
        use_proxy: useProxy,
      });
    },
    [sessions, activeSessionId, config.default_cwd, spawnSingle]
  );

  const promoteSession = useCallback(
    async (
      sessionId: string,
      payload: {
        kind: AgentKind;
        command?: string | null;
        args: string[];
        role?: string | null;
        injectComms: boolean;
      }
    ) => {
      try {
        await fleetApi.promoteSessionToAgent(sessionId, payload);
        terminalRegistry.focus(sessionId);
      } catch (err) {
        showToast(`转换 Agent 失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const launchFleet = useCallback(
    async (fleet: FleetTemplate, cwdOverride?: string, useProxy = false) => {
      try {
        const launched = await fleetApi.launchFleet(
          fleet.id,
          cwdOverride ?? null,
          useProxy
        );
        if (launched.length > 0) {
          setSessions((prev) => {
            const existing = new Set(prev.map((s) => s.id));
            return [...prev, ...launched.filter((s) => !existing.has(s.id))];
          });
          setActiveSessionId(launched[0].id);
          setSlotIds(launched.slice(0, 4).map((s) => s.id));
          const targetLayout = (
            ['focus', 'split2', 'grid4', 'overview'].includes(fleet.layout)
              ? fleet.layout
              : launched.length >= 3
              ? 'grid4'
              : 'split2'
          ) as LayoutMode;
          setLayout(targetLayout);
          showToast(`已一键拉起编队「${fleet.name}」（${launched.length} 个原生 CLI）`);
        }
      } catch (err) {
        showToast(`编队启动失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const closeSession = useCallback(
    async (id: string) => {
      try {
        await fleetApi.closeSession(id);
      } catch (err) {
        showToast(`关闭失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const relaunchSession = useCallback(
    async (id: string) => {
      try {
        const restarted = await fleetApi.relaunchSession(id);
        setActiveSessionId(restarted.id);
        setSlotIds((prev) =>
          [restarted.id, ...prev.filter((x) => x !== id && x !== restarted.id)].slice(0, 4)
        );
      } catch (err) {
        showToast(`重启失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const renameSession = useCallback(
    async (id: string, payload: { name?: string; role?: string; workspace?: string }) => {
      try {
        await fleetApi.renameSession(id, payload);
      } catch (err) {
        showToast(`更新失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const sendMessage = useCallback(
    async (payload: {
      target: string;
      content: string;
      mode: DeliveryMode;
      whenIdle: boolean;
    }) => {
      try {
        const resp = await fleetApi.sendAgentMessage({
          from_id: 'human',
          from_name: 'You',
          target: payload.target,
          content: payload.content,
          mode: payload.mode,
          when_idle: payload.whenIdle,
          timeout_secs: 30,
        });
        if (!resp.ok) {
          showToast(resp.error || '发送失败');
        }
      } catch (err) {
        showToast(`发送失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const handlePeek = useCallback(
    async (session: SessionInfo) => {
      try {
        const res = await fleetApi.peekSession(session.id, 60);
        setPeekData(res);
      } catch (err) {
        showToast(`读取输出失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const saveConfig = useCallback(
    async (next: AppConfig) => {
      try {
        const saved = await fleetApi.saveConfig(next);
        setConfig(saved);
        terminalRegistry.setAppearance(saved.font_size, saved.font_family);
        showToast('偏好设置已保存');
      } catch (err) {
        showToast(`保存配置失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const jumpAttention = useCallback(() => {
    if (attentionSessions.length === 0) {
      showToast('当前没有待处理或未读会话');
      return;
    }
    const idx = attentionSessions.findIndex((s) => s.id === activeSessionId);
    const next = attentionSessions[(idx + 1) % attentionSessions.length];
    selectSession(next.id);
  }, [attentionSessions, activeSessionId, selectSession, showToast]);

  useShortcuts(
    useMemo(
      () => ({
        onCommandPalette: () => setPaletteOpen((v) => !v),
        onJumpAttention: jumpAttention,
        onToggleOverview: () =>
          setLayout((prev) => (prev === 'overview' ? 'focus' : 'overview')),
        onToggleComms: () => setCommsOpen((v) => !v),
        onNewSession: () => setLauncherState({ open: true, tab: 'single' }),
        onNewShell: () => void quickNewShell(),
        onToggleSplit: () =>
          setLayout((prev) => (prev === 'split2' ? 'focus' : 'split2')),
        onJumpIndex: (idx) => {
          if (sessions[idx]) selectSession(sessions[idx].id);
        },
      }),
      [jumpAttention, quickNewShell, sessions, selectSession]
    )
  );

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ background: 'var(--hig-canvas)', color: 'var(--hig-label-primary)' }}
    >
      {/* Unified macOS Liquid Glass Toolbar */}
      <TopBar
        sessions={sessions}
        attentionSessions={attentionSessions}
        unreadMessages={unreadMessages}
        layout={layout}
        commsOpen={commsOpen}
        theme={theme}
        proxy={config.proxy}
        proxyCheck={proxyCheck}
        checkingProxy={checkingProxy}
        isMac={platform === 'macos'}
        onChangeLayout={setLayout}
        onJumpAttention={jumpAttention}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenLauncher={(tab) => setLauncherState({ open: true, tab })}
        onQuickNewShell={(useProxy) => void quickNewShell(useProxy)}
        onToggleComms={() => setCommsOpen((v) => !v)}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onSelectSession={selectSession}
      />

      {/* Apple HIG Inset Floating Three-Column Workspace */}
      <div className="flex-1 min-h-0 flex gap-2.5 px-2.5 pb-2.5 overflow-hidden">
        <Sidebar
          sessions={sessions}
          activeSessionId={activeSessionId}
          visibleSessionIds={visibleSessionIds}
          presets={config.presets}
          availableClis={availableClis}
          onSelectSession={selectSession}
          onPinToSplit={pinToSplit}
          onCloseSession={closeSession}
          onRelaunchSession={relaunchSession}
          onRenameSession={renameSession}
          onQuickLaunchPreset={quickLaunchPreset}
          onOpenLauncher={(tab) => setLauncherState({ open: true, tab })}
        />

        <Stage
          sessions={sessions}
          layout={layout}
          activeSessionId={activeSessionId}
          slotIds={slotIds}
          presets={config.presets}
          fleets={config.fleets}
          onFocusSession={(id) => {
            setActiveSessionId(id);
            fleetApi.markSessionRead(id).catch(() => {});
          }}
          onSetSlotSession={(slotIdx, newId) => {
            setSlotIds((prev) => {
              const next = [...prev];
              while (next.length <= slotIdx) next.push(newId);
              next[slotIdx] = newId;
              return next;
            });
            setActiveSessionId(newId);
          }}
          onPromoteSession={(sid, payload) => void promoteSession(sid, payload)}
          onCloseSession={closeSession}
          onRelaunchSession={relaunchSession}
          onQuickLaunchPreset={(preset, useProxy) => void quickLaunchPreset(preset, useProxy)}
          onLaunchFleet={(fleet, useProxy) => void launchFleet(fleet, undefined, useProxy)}
          onOpenLauncher={(tab) => setLauncherState({ open: true, tab })}
          onOpenQuickSend={(targetName) => {
            setCommsTarget(targetName);
            setCommsOpen(true);
          }}
          onPeekSession={handlePeek}
          onEnterFocus={(id) => {
            setActiveSessionId(id);
            setLayout('focus');
            fleetApi.markSessionRead(id).catch(() => {});
          }}
        />

        <MessageDrawer
          open={commsOpen}
          sessions={sessions}
          messages={messages}
          defaultTarget={commsTarget}
          onClose={() => setCommsOpen(false)}
          onJumpSession={selectSession}
          onSend={sendMessage}
        />
      </div>

      {/* Spotlight Command Palette */}
      <CommandPalette
        open={paletteOpen}
        sessions={sessions}
        activeSessionId={activeSessionId}
        presets={config.presets}
        fleets={config.fleets}
        onClose={() => setPaletteOpen(false)}
        onSelectSession={selectSession}
        onQuickLaunchPreset={(p) => void quickLaunchPreset(p, false)}
        onQuickNewShell={() => void quickNewShell(false)}
        onPromoteActiveToPreset={(p) => {
          if (activeSessionId) {
            void promoteSession(activeSessionId, {
              kind: p.kind,
              command: p.command,
              args: p.args,
              role: p.role,
              injectComms: p.inject_comms,
            });
          }
        }}
        onLaunchFleet={(f) => void launchFleet(f)}
        onChangeLayout={setLayout}
      />

      {/* macOS Sheet Modal */}
      <LaunchModal
        open={launcherState.open}
        initialTab={launcherState.tab}
        config={config}
        availableClis={availableClis}
        proxyCheck={proxyCheck}
        checkingProxy={checkingProxy}
        onClose={() => setLauncherState((prev) => ({ ...prev, open: false }))}
        onSpawnSingle={spawnSingle}
        onLaunchFleet={launchFleet}
        onSaveConfig={saveConfig}
        onRunProxyCheck={runProxyCheck}
      />

      {/* Quick Look / Peek Sheet */}
      {peekData && (
        <div
          onClick={() => setPeekData(null)}
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[75vh] rounded-2xl hig-sheet flex flex-col overflow-hidden"
          >
            <div
              className="h-11 px-4 flex items-center justify-between"
              style={{ borderBottom: '1px solid var(--hig-hairline)' }}
            >
              <span className="text-[12.5px] sf-mono" style={{ color: 'var(--hig-label-primary)' }}>
                @{peekData.session_name} · 最近 {peekData.lines.length} 行输出 ({peekData.status})
              </span>
              <button
                onClick={() => setPeekData(null)}
                className="hig-capsule w-7 h-7 flex items-center justify-center cursor-pointer"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <pre
              className="flex-1 overflow-auto p-4 text-[12px] sf-mono leading-relaxed whitespace-pre-wrap break-words"
              style={{
                background: 'var(--hig-terminal-bg)',
                color: 'var(--hig-label-primary)',
              }}
            >
              {peekData.lines.join('\n') || '(暂无输出)'}
            </pre>
          </div>
        </div>
      )}

      {/* macOS Floating Pill Notification */}
      {toast && (
        <div
          className="fixed bottom-5 right-5 z-50 px-4 py-2 rounded-full hig-sheet text-[12.5px] font-medium"
          style={{ color: 'var(--hig-label-primary)' }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
