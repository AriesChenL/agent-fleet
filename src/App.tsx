import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, X } from 'lucide-react';
import { fleetApi, isTauriRuntime } from './api';
import { BrowserPanel } from './components/BrowserPanel';
import { CommandPalette } from './components/CommandPalette';
import { LaunchModal } from './components/LaunchModal';
import { MessageDrawer } from './components/MessageDrawer';
import { Sidebar } from './components/Sidebar';
import { Stage } from './components/Stage';
import { TopBar } from './components/TopBar';
import { WindowResizeHandles } from './components/WindowResizeHandles';
import { usePresence } from './hooks/usePresence';
import { useShortcuts } from './hooks/useShortcuts';
import { terminalRegistry } from './terminalRegistry';
import type {
  AgentKind,
  AgentMessage,
  AgentPreset,
  AppConfig,
  BrowserStateSummary,
  DeliveryMode,
  FleetTemplate,
  LayoutMode,
  PeekResponse,
  ProxyCheckResult,
  ProxyConfig,
  ProxyHealth,
  SessionInfo,
  SpawnSessionRequest,
  ThemeMode,
} from './types';

const FALLBACK_CONFIG: AppConfig = {
  presets: [],
  fleets: [],
  groups: ['Default'],
  default_cwd: '~',
  font_size: 13,
  font_family: '"SF Mono", ui-monospace, Menlo, Consolas, monospace',
  line_height: 1.28,
  proxy: {
    enabled: false,
    http_proxy: '',
    https_proxy: '',
    all_proxy: '',
    no_proxy: '127.0.0.1,localhost,::1',
    check_url: 'https://ipinfo.io/json',
    auto_check_on_startup: false,
  },
};

const FALLBACK_BROWSER_STATE: BrowserStateSummary = {
  open: false,
  engine: 'native',
  active_tab_id: null,
  active_profile_id: 'default',
  tabs: [],
  profiles: [],
  cdp_connected: false,
  cdp_port: null,
  cdp_browser_name: null,
  use_proxy: false,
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
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeGroup, setActiveGroup] = useState<string>('Default');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [searchSessionId, setSearchSessionId] = useState<string | null>(null);
  const [slotIds, setSlotIds] = useState<string[]>([]);
  const [commsOpen, setCommsOpen] = useState(false);
  const [browserState, setBrowserState] = useState<BrowserStateSummary>(FALLBACK_BROWSER_STATE);
  const [commsTarget, setCommsTarget] = useState<{ name: string; seq: number }>({
    name: '*',
    seq: 0,
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [launcherState, setLauncherState] = useState<{
    open: boolean;
    tab: 'single' | 'fleet' | 'proxy' | 'presets';
  }>({ open: false, tab: 'single' });

  const [proxyHealth, setProxyHealth] = useState<ProxyHealth | null>(null);
  const [proxyCheck, setProxyCheck] = useState<ProxyCheckResult | null>(null);
  const [checkingProxy, setCheckingProxy] = useState(false);

  const [peekData, setPeekData] = useState<PeekResponse | null>(null);
  const lastPeekRef = useRef<PeekResponse | null>(null);
  if (peekData) lastPeekRef.current = peekData;
  const peekPresence = usePresence(Boolean(peekData), 220);

  const [toast, setToast] = useState<string | null>(null);
  const lastToastRef = useRef<string | null>(null);
  if (toast) lastToastRef.current = toast;
  const toastTimerRef = useRef<number | null>(null);
  const toastPresence = usePresence(Boolean(toast), 200);

  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const sessionsRef = useRef<SessionInfo[]>(sessions);
  sessionsRef.current = sessions;

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const refocusActiveTerminal = useCallback(() => {
    requestAnimationFrame(() => {
      const sid = activeSessionIdRef.current;
      if (sid) terminalRegistry.focus(sid);
    });
  }, []);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  const runProxyCheck = useCallback(async (override?: ProxyConfig) => {
    if (!isTauriRuntime()) return;
    setCheckingProxy(true);
    try {
      const res = await fleetApi.checkProxy(
        override ? { ...override, enabled: true } : null
      );
      setProxyCheck(res);
    } catch (err) {
      setProxyCheck({
        ok: false,
        proxy_enabled: true,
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
    if (isTauriRuntime()) {
      fleetApi.setWindowTheme(theme).catch(() => {});
    }
  }, [theme]);

  // Escape closes Peek Quick Look Sheet
  useEffect(() => {
    if (!peekData) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPeekData(null);
        refocusActiveTerminal();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [peekData, refocusActiveTerminal]);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let mounted = true;
    const unlisteners: Array<() => void> = [];
    const pendingUpdates = new Map<string, SessionInfo>();
    let flushTimer: number | null = null;

    const flushPendingUpdates = () => {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (pendingUpdates.size === 0) return;
      const batch = new Map(pendingUpdates);
      pendingUpdates.clear();
      setSessions((prev) => {
        let changed = false;
        const next = prev.map((s) => {
          const upd = batch.get(s.id);
          if (!upd) return s;
          batch.delete(s.id);
          changed = true;
          return upd;
        });
        for (const added of batch.values()) {
          next.push(added);
          changed = true;
        }
        return changed ? next : prev;
      });
    };

    const register = (fn: () => void) => {
      if (!mounted) {
        fn();
        return false;
      }
      unlisteners.push(fn);
      return true;
    };

    (async () => {
      try {
        const boot = await fleetApi.getBootstrapState();
        if (!mounted) return;
        setSessions(boot.sessions);
        setMessages(boot.messages.slice(-500));
        setConfig(boot.config);
        setProxyHealth(boot.proxy_health);
        if (boot.proxy_egress) setProxyCheck(boot.proxy_egress);
        setAvailableClis(boot.available_clis);
        setPlatform(boot.platform);
        fleetApi
          .browserGetState()
          .then((bs) => {
            if (mounted) setBrowserState(bs);
          })
          .catch(() => {});
        terminalRegistry.setAppearance(
          boot.config.font_size,
          boot.config.font_family,
          boot.config.line_height ?? 1.28
        );
        if (boot.config.proxy?.auto_check_on_startup) {
          void runProxyCheck({ ...boot.config.proxy, enabled: true });
        }
        if (boot.sessions.length > 0) {
          const idSet = new Set(boot.sessions.map((s) => s.id));
          const savedUi = boot.ui_layout;
          const restoredActive =
            savedUi?.active_session_id && idSet.has(savedUi.active_session_id)
              ? savedUi.active_session_id
              : boot.sessions[0].id;
          const restoredSlots =
            savedUi?.slot_ids?.filter((id) => idSet.has(id)) ?? [];
          setActiveSessionId(restoredActive);
          const restoredObj = boot.sessions.find((s) => s.id === restoredActive);
          if (restoredObj?.workspace) setActiveGroup(restoredObj.workspace);
          setSlotIds(
            restoredSlots.length > 0
              ? restoredSlots.slice(0, 4)
              : boot.sessions.slice(0, 4).map((s) => s.id)
          );
          if (
            savedUi?.layout &&
            ['focus', 'split2', 'grid4', 'overview'].includes(savedUi.layout)
          ) {
            setLayout(savedUi.layout as LayoutMode);
          }
          if (boot.sessions.every((s) => s.status === 'exited')) {
            showToast(`已恢复上次的 ${boot.sessions.length} 个会话记录，点击「恢复运行」即可原地续接`);
          }
        }

        if (
          !register(
            await fleetApi.onPtyData((ev) => {
              terminalRegistry.writeBase64(ev.session_id, ev.data_b64);
            })
          )
        )
          return;

        if (
          !register(
            await fleetApi.onBrowserState((nextBrowser) => {
              setBrowserState(nextBrowser);
            })
          )
        )
          return;

        if (
          !register(
            await fleetApi.onSessionUpdate((updated) => {
              pendingUpdates.set(updated.id, updated);
              // Flush immediately on status/unread/attention/identity changes; batch preview ticks (200ms)
              const prev = sessionsRef.current.find((s) => s.id === updated.id);
              const urgent =
                !prev ||
                prev.status !== updated.status ||
                prev.unread_count !== updated.unread_count ||
                prev.attention_reason !== updated.attention_reason ||
                prev.name !== updated.name ||
                prev.workspace !== updated.workspace ||
                prev.proxy_enabled !== updated.proxy_enabled ||
                prev.kind !== updated.kind ||
                prev.git_branch !== updated.git_branch;
              if (urgent) {
                flushPendingUpdates();
              } else if (flushTimer === null) {
                flushTimer = window.setTimeout(flushPendingUpdates, 200);
              }
            })
          )
        )
          return;

        if (
          !register(
            await fleetApi.onSessionRemoved((sid) => {
              pendingUpdates.delete(sid);
              terminalRegistry.dispose(sid);
              const curList = sessionsRef.current;
              const idx = curList.findIndex((s) => s.id === sid);
              const remaining = curList.filter((s) => s.id !== sid);
              setSessions(remaining);
              if (activeSessionIdRef.current === sid) {
                if (remaining.length === 0) {
                  setActiveSessionId(null);
                } else {
                  const neighborIdx = Math.min(Math.max(idx, 0), remaining.length - 1);
                  setActiveSessionId(remaining[neighborIdx].id);
                }
              }
              setSlotIds((prev) => prev.filter((id) => id !== sid));
              setSearchSessionId((prev) => (prev === sid ? null : prev));
            })
          )
        )
          return;

        if (
          !register(
            await fleetApi.onMessage((msg) => {
              setMessages((prev) => [...prev.slice(-499), msg]);
              // Auto-clear unread if message arrived for the currently focused active pane
              if (msg.to_id === activeSessionIdRef.current) {
                fleetApi.markSessionRead(msg.to_id).catch(() => {});
              }
            })
          )
        )
          return;

        if (
          !register(
            await fleetApi.onProxyHealth((health) => {
              setProxyHealth(health);
            })
          )
        )
          return;

        if (
          !register(
            await fleetApi.onProxyEgress((res) => {
              setProxyCheck(res);
            })
          )
        )
          return;

        if (
          !register(
            await fleetApi.onConfigUpdate((cfg) => {
              setConfig(cfg);
            })
          )
        )
          return;

        if (
          !register(
            await fleetApi.onFocusSession((sid) => {
              setActiveSessionId(sid);
              setSlotIds((prev) => {
                if (prev.includes(sid)) return prev;
                if (prev.length === 0) return [sid];
                const next = [...prev];
                next[0] = sid;
                return next;
              });
              setLayout((curr) => (curr === 'overview' ? 'focus' : curr));
              requestAnimationFrame(() => terminalRegistry.focus(sid));
            })
          )
        )
          return;
      } catch (err) {
        showToast(`初始化失败: ${String(err)}`);
      }
    })();

    return () => {
      mounted = false;
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      pendingUpdates.clear();
      for (const fn of unlisteners) fn();
    };
  }, [showToast, runProxyCheck]);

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
      const target = sessions.find((s) => s.id === id);
      if (!target) {
        showToast('该会话已关闭');
        return;
      }
      setActiveSessionId(id);
      if (target.workspace) setActiveGroup(target.workspace);
      if (layout === 'overview') {
        setLayout('focus');
      } else if (layout !== 'focus' && !visibleSessionIds.includes(id)) {
        // Replace the currently focused slot in-place to preserve spatial memory
        setSlotIds((prev) => {
          const base = visibleSessionIds.length > 0 ? [...visibleSessionIds] : [...prev];
          const replaceIdx = activeSessionId ? base.indexOf(activeSessionId) : 0;
          const idx = replaceIdx >= 0 ? replaceIdx : 0;
          const next = base.filter((x) => x !== id);
          next.splice(Math.min(idx, next.length), 0, id);
          return next.slice(0, 4);
        });
      }
      fleetApi.markSessionRead(id).catch(() => {});
      requestAnimationFrame(() => terminalRegistry.focus(id));
    },
    [sessions, layout, visibleSessionIds, activeSessionId, showToast]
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
      requestAnimationFrame(() => terminalRegistry.focus(id));
    },
    [activeSessionId, layout]
  );

  const setSlotSession = useCallback(
    (slotIdx: number, newId: string) => {
      setSlotIds((prev) => {
        const base = visibleSessionIds.length > 0 ? [...visibleSessionIds] : [...prev];
        while (base.length <= slotIdx) base.push(newId);
        const existingIdx = base.indexOf(newId);
        if (existingIdx !== -1 && existingIdx !== slotIdx) {
          // Swap cleanly instead of creating duplicates
          const displaced = base[slotIdx];
          base[slotIdx] = newId;
          base[existingIdx] = displaced;
        } else {
          base[slotIdx] = newId;
        }
        return base.slice(0, 4);
      });
      setActiveSessionId(newId);
    },
    [visibleSessionIds]
  );

  const ensureGroupExists = useCallback(
    (groupName: string) => {
      const trimmed = groupName.trim();
      if (!trimmed) return;
      const existing = config.groups ?? ['Default'];
      if (existing.includes(trimmed)) return;
      const nextCfg: AppConfig = {
        ...config,
        groups: [...existing, trimmed],
      };
      setConfig(nextCfg);
      fleetApi.saveConfig(nextCfg).catch(() => {});
    },
    [config]
  );

  const createGroup = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const existing = config.groups ?? ['Default'];
      if (existing.includes(trimmed)) {
        setActiveGroup(trimmed);
        showToast(`已选中分组「${trimmed}」`);
        return;
      }
      const nextCfg: AppConfig = {
        ...config,
        groups: [...existing, trimmed],
      };
      setConfig(nextCfg);
      setActiveGroup(trimmed);
      fleetApi.saveConfig(nextCfg).catch(() => {});
      showToast(`已创建并选中分组「${trimmed}」，新会话将默认放入此分组`);
    },
    [config, showToast]
  );

  const renameGroup = useCallback(
    async (oldName: string, newName: string) => {
      try {
        const saved = await fleetApi.renameWorkspaceGroup(oldName, newName);
        setConfig(saved);
        setActiveGroup((prev) => (prev === oldName ? newName : prev));
        showToast(`已将分组重命名为「${newName}」`);
      } catch (err) {
        showToast(`重命名分组失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const deleteGroup = useCallback(
    async (name: string) => {
      try {
        const saved = await fleetApi.deleteWorkspaceGroup(name);
        setConfig(saved);
        setActiveGroup((prev) => (prev === name ? 'Default' : prev));
        showToast(`已删除分组「${name}」，组内会话已移至 Default`);
      } catch (err) {
        showToast(`删除分组失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const spawnSingle = useCallback(
    async (req: SpawnSessionRequest) => {
      try {
        ensureGroupExists(req.workspace);
        const created = await fleetApi.spawnSession(req);
        setSessions((prev) =>
          prev.some((s) => s.id === created.id) ? prev : [...prev, created]
        );
        setActiveSessionId(created.id);
        setActiveGroup(created.workspace || 'Default');
        setSlotIds((prev) => [created.id, ...prev.filter((x) => x !== created.id)].slice(0, 4));
        if (layout === 'overview') setLayout('focus');
        requestAnimationFrame(() => terminalRegistry.focus(created.id));
      } catch (err) {
        showToast(`启动失败: ${String(err)}`);
      }
    },
    [ensureGroupExists, layout, showToast]
  );

  const quickLaunchPreset = useCallback(
    async (preset: AgentPreset, useProxy = false, targetWorkspace?: string) => {
      const activeSession = sessions.find((s) => s.id === activeSessionId);
      const cwd = preset.default_cwd || activeSession?.cwd || config.default_cwd;
      const workspace = targetWorkspace || activeGroup || activeSession?.workspace || 'Default';
      await spawnSingle({
        name: preset.id,
        workspace,
        role: '',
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
    [sessions, activeSessionId, activeGroup, config.default_cwd, spawnSingle]
  );

  const quickNewShell = useCallback(
    async (useProxy = false) => {
      const activeSession = sessions.find((s) => s.id === activeSessionId);
      const cwd = activeSession?.cwd || config.default_cwd;
      const workspace = activeGroup || activeSession?.workspace || 'Default';
      await spawnSingle({
        name: 'shell',
        workspace,
        role: '',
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
    [sessions, activeSessionId, activeGroup, config.default_cwd, spawnSingle]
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
        requestAnimationFrame(() => terminalRegistry.focus(sessionId));
      } catch (err) {
        showToast(`转换 Agent 失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const resetSessionToShell = useCallback(
    async (sessionId: string) => {
      try {
        await fleetApi.resetSessionToShell(sessionId);
        showToast('已重置会话标签为 Shell');
        requestAnimationFrame(() => terminalRegistry.focus(sessionId));
      } catch (err) {
        showToast(`重置失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const dismissAttention = useCallback(
    async (sessionId: string) => {
      try {
        await fleetApi.dismissAttention(sessionId);
      } catch (err) {
        showToast(`操作失败: ${String(err)}`);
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

  // Keep Rust backend informed of current layout/slots for accurate snapshot persistence
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const t = window.setTimeout(() => {
      fleetApi
        .saveUiLayout({
          layout,
          active_session_id: activeSessionId,
          slot_ids: slotIds,
        })
        .catch(() => {});
    }, 250);
    return () => window.clearTimeout(t);
  }, [layout, activeSessionId, slotIds]);

  const closeExitedSessions = useCallback(async () => {
    const exited = sessions.filter((s) => s.status === 'exited');
    for (const s of exited) {
      await fleetApi.closeSession(s.id).catch(() => {});
    }
    if (exited.length > 0) {
      showToast(`已清理 ${exited.length} 个已退出会话`);
    }
  }, [sessions, showToast]);

  const resumeSession = useCallback(
    async (id: string, extraArgs: string[] = [], useProxyOverride?: boolean) => {
      try {
        const resumed = await fleetApi.resumeSession(
          id,
          extraArgs,
          useProxyOverride ?? null
        );
        setActiveSessionId(resumed.id);
        requestAnimationFrame(() => terminalRegistry.focus(resumed.id));
        showToast(
          extraArgs.includes('--continue')
            ? `正在续接 @${resumed.name} 上次对话…`
            : `已原地恢复 @${resumed.name}`
        );
      } catch (err) {
        showToast(`恢复失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const resumeAllExitedSessions = useCallback(async () => {
    const exited = sessions.filter((s) => s.status === 'exited');
    let okCount = 0;
    for (const s of exited) {
      try {
        const extra = s.kind === 'claude' ? ['--continue'] : [];
        await fleetApi.resumeSession(s.id, extra, null);
        okCount += 1;
      } catch {
        // continue resuming remaining sessions
      }
    }
    if (okCount > 0) {
      showToast(`已原地恢复 ${okCount} 个会话`);
      refocusActiveTerminal();
    }
  }, [sessions, showToast, refocusActiveTerminal]);

  const relaunchSession = useCallback(
    async (id: string, useProxy?: boolean) => {
      try {
        const restarted = await fleetApi.relaunchSession(id, useProxy ?? null);
        // Optimistically upsert restarted session to prevent activeSessionId snapping to sessions[0]
        setSessions((prev) => [
          ...prev.filter((s) => s.id !== id && s.id !== restarted.id),
          restarted,
        ]);
        setActiveSessionId(restarted.id);
        setSlotIds((prev) => {
          const idx = prev.indexOf(id);
          if (idx !== -1) {
            const next = [...prev];
            next[idx] = restarted.id;
            return next;
          }
          return [restarted.id, ...prev.filter((x) => x !== restarted.id)].slice(0, 4);
        });
        requestAnimationFrame(() => terminalRegistry.focus(restarted.id));
      } catch (err) {
        showToast(`重启失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const toggleSessionProxy = useCallback(
    async (session: SessionInfo) => {
      const next = !session.proxy_enabled;
      if (session.kind === 'shell') {
        try {
          await fleetApi.toggleShellProxy(session.id, next);
          showToast(
            next
              ? `已在 @${session.name} 启用代理 (${config.proxy.http_proxy})`
              : `已在 @${session.name} 关闭代理（直连）`
          );
          requestAnimationFrame(() => terminalRegistry.focus(session.id));
        } catch (err) {
          showToast(`切换代理失败: ${String(err)}`);
        }
      } else {
        await relaunchSession(session.id, next);
        showToast(next ? `已携带代理重启 @${session.name}` : `已改为直连重启 @${session.name}`);
      }
    },
    [config.proxy.http_proxy, relaunchSession, showToast]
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
      fromId?: string;
      fromName?: string;
      target: string;
      content: string;
      mode: DeliveryMode;
      whenIdle: boolean;
    }) => {
      try {
        const resp = await fleetApi.sendAgentMessage({
          from_id: payload.fromId ?? 'human',
          from_name: payload.fromName ?? 'You',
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
        terminalRegistry.setAppearance(
          saved.font_size,
          saved.font_family,
          saved.line_height ?? 1.28
        );
        showToast('偏好设置已保存');
      } catch (err) {
        showToast(`保存配置失败: ${String(err)}`);
      }
    },
    [showToast]
  );

  const adjustFontSize = useCallback(
    (nextSize: number) => {
      const clamped = Math.max(10, Math.min(24, nextSize));
      const nextCfg: AppConfig = { ...config, font_size: clamped };
      setConfig(nextCfg);
      terminalRegistry.setAppearance(
        clamped,
        nextCfg.font_family,
        nextCfg.line_height ?? 1.28
      );
      fleetApi.saveConfig(nextCfg).catch(() => {});
      showToast(`终端字号 ${clamped}px`);
    },
    [config, showToast]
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

  const isMac = platform === 'macos';

  useShortcuts(
    useMemo(
      () => ({
        isMac,
        onCommandPalette: () => setPaletteOpen((v) => !v),
        onJumpAttention: jumpAttention,
        onToggleOverview: () =>
          setLayout((prev) => (prev === 'overview' ? 'focus' : 'overview')),
        onToggleComms: () => setCommsOpen((v) => !v),
        onToggleBrowser: () => {
          const nextOpen = !browserState.open;
          if (nextOpen && window.innerWidth < 1480) setCommsOpen(false);
          setBrowserState((prev) => ({ ...prev, open: nextOpen }));
          fleetApi.browserSetPanelOpen(nextOpen).then(setBrowserState).catch(() => {});
        },
        onToggleSidebar: () => setSidebarOpen((v) => !v),
        onToggleSearch: () => {
          if (!activeSessionId) return;
          setSearchSessionId((prev) => (prev === activeSessionId ? null : activeSessionId));
        },
        onNewSession: () => setLauncherState({ open: true, tab: 'single' }),
        onNewShell: (useProxy) => void quickNewShell(useProxy),
        onCloseActive: () => {
          if (!activeSessionId) return;
          const active = sessions.find((s) => s.id === activeSessionId);
          if (!active) return;
          if (active.status === 'exited') {
            void closeSession(active.id);
          } else {
            showToast(`@${active.name} 仍在运行中，请点击标题栏 × 两次确认关闭`);
          }
        },
        onToggleSplit: () =>
          setLayout((prev) => (prev === 'split2' ? 'focus' : 'split2')),
        onZoomIn: () => adjustFontSize(config.font_size + 1),
        onZoomOut: () => adjustFontSize(config.font_size - 1),
        onZoomReset: () => adjustFontSize(13),
        onJumpIndex: (idx) => {
          if (sessions[idx]) selectSession(sessions[idx].id);
        },
      }),
      [
        isMac,
        jumpAttention,
        activeSessionId,
        quickNewShell,
        sessions,
        closeSession,
        selectSession,
        showToast,
        adjustFontSize,
        config.font_size,
        browserState.open,
      ]
    )
  );

  const displayedPeek = peekData ?? lastPeekRef.current;

  return (
    <div
      className="hig-ambient-canvas h-screen w-screen flex flex-col overflow-hidden"
      style={{ color: 'var(--hig-label-primary)' }}
    >
      {/* 8-Direction Window Perimeter Resize Handles (Native Cursors + OS Resize) */}
      <WindowResizeHandles isMac={isMac} />

      {/* Unified macOS Liquid Glass Toolbar */}
      <TopBar
        sessions={sessions}
        attentionSessions={attentionSessions}
        unreadMessages={unreadMessages}
        layout={layout}
        sidebarOpen={sidebarOpen}
        browserOpen={browserState.open}
        browserTabCount={browserState.tabs.length}
        commsOpen={commsOpen}
        theme={theme}
        proxy={config.proxy}
        proxyHealth={proxyHealth}
        proxyCheck={proxyCheck}
        checkingProxy={checkingProxy}
        isMac={isMac}
        onChangeLayout={setLayout}
        onJumpAttention={jumpAttention}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenLauncher={(tab) => setLauncherState({ open: true, tab })}
        onQuickNewShell={(useProxy) => void quickNewShell(useProxy)}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleBrowser={() => {
          const nextOpen = !browserState.open;
          if (nextOpen && window.innerWidth < 1480) setCommsOpen(false);
          setBrowserState((prev) => ({ ...prev, open: nextOpen }));
          fleetApi.browserSetPanelOpen(nextOpen).then(setBrowserState).catch(() => {});
        }}
        onToggleComms={() => setCommsOpen((v) => !v)}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onSelectSession={selectSession}
        onNotify={showToast}
      />

      {/* Apple HIG Floating Three-Column Workspace (Smooth Sidebars, Zero Clipped Shadows!) */}
      <div className="flex-1 min-h-0 flex px-2.5 pb-2.5">
        <Sidebar
          open={sidebarOpen}
          sessions={sessions}
          groups={config.groups ?? ['Default']}
          activeGroup={activeGroup}
          activeSessionId={activeSessionId}
          visibleSessionIds={visibleSessionIds}
          presets={config.presets}
          proxy={config.proxy}
          availableClis={availableClis}
          onSelectGroup={setActiveGroup}
          onSelectSession={selectSession}
          onPinToSplit={pinToSplit}
          onCloseSession={closeSession}
          onCloseExitedSessions={() => void closeExitedSessions()}
          onResumeAllExited={() => void resumeAllExitedSessions()}
          onRelaunchSession={(id) => {
            const target = sessions.find((s) => s.id === id);
            if (target?.status === 'exited') {
              void resumeSession(id);
            } else {
              void relaunchSession(id);
            }
          }}
          onRenameSession={renameSession}
          onDismissAttention={(id) => void dismissAttention(id)}
          onCreateGroup={createGroup}
          onRenameGroup={(oldName, newName) => void renameGroup(oldName, newName)}
          onDeleteGroup={(name) => void deleteGroup(name)}
          onQuickLaunchPreset={(preset, useProxy, ws) =>
            void quickLaunchPreset(preset, useProxy, ws)
          }
          onOpenLauncher={(tab) => setLauncherState({ open: true, tab })}
          onRefocusTerminal={refocusActiveTerminal}
        />

        <Stage
          sessions={sessions}
          layout={layout}
          activeSessionId={activeSessionId}
          searchSessionId={searchSessionId}
          slotIds={slotIds}
          presets={config.presets}
          fleets={config.fleets}
          proxy={config.proxy}
          proxyHealth={proxyHealth}
          proxyCheck={proxyCheck}
          checkingProxy={checkingProxy}
          onFocusSession={(id) => {
            setActiveSessionId(id);
            const found = sessionsRef.current.find((s) => s.id === id);
            if (found?.workspace) setActiveGroup(found.workspace);
            fleetApi.markSessionRead(id).catch(() => {});
          }}
          onCloseSearch={() => setSearchSessionId(null)}
          onSetSlotSession={setSlotSession}
          onPinToSplit={pinToSplit}
          onPromoteSession={(sid, payload) => void promoteSession(sid, payload)}
          onResetSessionToShell={(sid) => void resetSessionToShell(sid)}
          onToggleSessionProxy={(s) => void toggleSessionProxy(s)}
          onRunProxyCheck={() => void runProxyCheck(config.proxy)}
          onDismissAttention={(sid) => void dismissAttention(sid)}
          onCloseSession={closeSession}
          onResumeSession={(id, extraArgs, useProxy) =>
            void resumeSession(id, extraArgs, useProxy)
          }
          onRelaunchSession={(id, useProxy) => void relaunchSession(id, useProxy)}
          onQuickLaunchPreset={(preset, useProxy) => void quickLaunchPreset(preset, useProxy)}
          onLaunchFleet={(fleet, useProxy) => void launchFleet(fleet, undefined, useProxy)}
          onOpenLauncher={(tab) => setLauncherState({ open: true, tab })}
          onOpenQuickSend={(targetName) => {
            setCommsTarget((prev) => ({ name: targetName, seq: prev.seq + 1 }));
            setCommsOpen(true);
          }}
          onPeekSession={handlePeek}
          onEnterFocus={(id) => {
            setActiveSessionId(id);
            setLayout('focus');
            fleetApi.markSessionRead(id).catch(() => {});
            requestAnimationFrame(() => terminalRegistry.focus(id));
          }}
          onNotify={showToast}
        />

        <BrowserPanel
          open={browserState.open}
          state={browserState}
          overlayOccluded={paletteOpen || launcherState.open || Boolean(peekData)}
          proxy={config.proxy}
          onStateChange={setBrowserState}
          onClose={() => {
            setBrowserState((prev) => ({ ...prev, open: false }));
            fleetApi.browserSetPanelOpen(false).then(setBrowserState).catch(() => {});
            refocusActiveTerminal();
          }}
          onNotify={showToast}
        />

        <MessageDrawer
          open={commsOpen}
          sessions={sessions}
          messages={messages}
          defaultTarget={commsTarget}
          onClose={() => {
            setCommsOpen(false);
            refocusActiveTerminal();
          }}
          onJumpSession={selectSession}
          onNotify={showToast}
          onSend={sendMessage}
        />
      </div>

      {/* Spotlight Command Palette */}
      <CommandPalette
        open={paletteOpen}
        isMac={isMac}
        sessions={sessions}
        activeSessionId={activeSessionId}
        presets={config.presets}
        fleets={config.fleets}
        onClose={() => {
          setPaletteOpen(false);
          refocusActiveTerminal();
        }}
        onSelectSession={selectSession}
        onJumpAttention={jumpAttention}
        onQuickLaunchPreset={(p, useProxy) => void quickLaunchPreset(p, useProxy)}
        onQuickNewShell={(useProxy) => void quickNewShell(useProxy)}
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
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleComms={() => setCommsOpen((v) => !v)}
        onToggleSearch={() => {
          if (activeSessionId) setSearchSessionId(activeSessionId);
        }}
        onOpenProxySettings={() => setLauncherState({ open: true, tab: 'proxy' })}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onCloseExited={() => void closeExitedSessions()}
      />

      {/* macOS Sheet Modal */}
      <LaunchModal
        open={launcherState.open}
        initialTab={launcherState.tab}
        defaultWorkspace={activeGroup}
        config={config}
        availableClis={availableClis}
        proxyCheck={proxyCheck}
        checkingProxy={checkingProxy}
        onClose={() => {
          setLauncherState((prev) => ({ ...prev, open: false }));
          refocusActiveTerminal();
        }}
        onSpawnSingle={spawnSingle}
        onLaunchFleet={launchFleet}
        onSaveConfig={saveConfig}
        onRunProxyCheck={runProxyCheck}
      />

      {/* Quick Look / Peek Sheet */}
      {peekPresence.mounted && displayedPeek && (
        <div
          data-state={peekPresence.state}
          onClick={() => {
            setPeekData(null);
            refocusActiveTerminal();
          }}
          className="hig-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            data-state={peekPresence.state}
            onClick={(e) => e.stopPropagation()}
            className="hig-modal-sheet w-full max-w-3xl max-h-[75vh] rounded-2xl hig-sheet flex flex-col overflow-hidden"
          >
            <div
              className="h-11 px-4 flex items-center justify-between gap-2"
              style={{ borderBottom: '1px solid var(--hig-hairline)' }}
            >
              <span
                className="text-[12.5px] sf-mono truncate"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                @{displayedPeek.session_name} · 最近 {displayedPeek.lines.length} 行输出 (
                {displayedPeek.status})
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => {
                    navigator.clipboard
                      ?.writeText(displayedPeek.lines.join('\n'))
                      .catch(() => {});
                    showToast('已复制纯文本输出');
                  }}
                  className="hig-capsule h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                  style={{ color: 'var(--hig-label-primary)' }}
                >
                  <Copy className="w-3 h-3" />
                  复制
                </button>
                <button
                  onClick={() => {
                    setPeekData(null);
                    refocusActiveTerminal();
                  }}
                  title="关闭 (ESC)"
                  className="hig-capsule w-7 h-7 flex items-center justify-center cursor-pointer"
                  style={{ color: 'var(--hig-label-secondary)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <pre
              className="flex-1 overflow-auto p-4 text-[12px] sf-mono leading-relaxed whitespace-pre-wrap break-words"
              style={{
                background: 'var(--hig-terminal-bg)',
                color: 'var(--hig-label-primary)',
              }}
            >
              {displayedPeek.lines.join('\n') || '(暂无输出)'}
            </pre>
          </div>
        </div>
      )}

      {/* Floating Apple Pill Toast */}
      {toastPresence.mounted && lastToastRef.current && (
        <div
          data-state={toastPresence.state}
          className="hig-toast fixed bottom-5 right-5 z-50 px-4 py-2 rounded-full hig-sheet text-[12.5px] font-medium inline-flex items-center gap-2 pointer-events-none"
          style={{ color: 'var(--hig-label-primary)' }}
        >
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: 'var(--hig-blue)' }}
          />
          <span>{lastToastRef.current}</span>
        </div>
      )}
    </div>
  );
}
