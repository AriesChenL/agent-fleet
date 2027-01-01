import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, X } from 'lucide-react';
import { fleetApi, isTauriRuntime } from './api';
import { BrowserPanel } from './components/BrowserPanel';
import { CommandPalette } from './components/CommandPalette';
import { LaunchModal } from './components/LaunchModal';
import { MessageDrawer } from './components/MessageDrawer';
import { PanelResizer } from './components/PanelResizer';
import { SettingsModal, type SettingsSection } from './components/SettingsModal';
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
  ShellProfile,
  SpawnSessionRequest,
  ThemeMode,
} from './types';

const FALLBACK_CONFIG: AppConfig = {
  presets: [],
  fleets: [],
  groups: ['Default'],
  default_cwd: '~',
  default_shell: null,
  font_size: 13,
  font_family: '"JetBrains Mono", "Microsoft YaHei UI", "PingFang SC", ui-monospace, Menlo, Consolas, monospace',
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
  const [availableShells, setAvailableShells] = useState<ShellProfile[]>([]);
  const [platform, setPlatform] = useState<string>('macos');

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = window.localStorage.getItem('agent-fleet-theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const [layout, setLayout] = useState<LayoutMode>('focus');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(window.localStorage.getItem('agent-fleet-sidebar-width'));
    return Number.isFinite(saved) && saved >= 210 && saved <= 440 ? saved : 276;
  });
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [browserWidth, setBrowserWidth] = useState<number>(() => {
    const saved = Number(window.localStorage.getItem('agent-fleet-browser-width'));
    return Number.isFinite(saved) && saved >= 360 && saved <= 980 ? saved : 560;
  });
  const [browserResizing, setBrowserResizing] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() => window.innerWidth);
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
    tab: 'single' | 'fleet';
  }>({ open: false, tab: 'single' });
  const [settingsState, setSettingsState] = useState<{
    open: boolean;
    section: SettingsSection;
  }>({ open: false, section: 'general' });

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
  const layoutRef = useRef<LayoutMode>(layout);
  layoutRef.current = layout;
  const slotIdsRef = useRef<string[]>(slotIds);
  slotIdsRef.current = slotIds;

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    window.localStorage.setItem('agent-fleet-sidebar-width', String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    window.localStorage.setItem('agent-fleet-browser-width', String(browserWidth));
  }, [browserWidth]);

  useEffect(() => {
    const onWinResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onWinResize);
    return () => window.removeEventListener('resize', onWinResize);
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
        setAvailableShells(boot.available_shells ?? []);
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
          const validSavedLayout =
            savedUi?.layout &&
            ['focus', 'split2', 'grid4', 'overview'].includes(savedUi.layout)
              ? (savedUi.layout as LayoutMode)
              : null;
          const restoredSlots =
            savedUi?.slot_ids?.filter((id) => idSet.has(id)) ?? [];

          if (validSavedLayout) {
            setLayout(validSavedLayout);
            setSlotIds(restoredSlots.slice(0, 4));
            const restoredActive =
              savedUi?.active_session_id && idSet.has(savedUi.active_session_id)
                ? savedUi.active_session_id
                : validSavedLayout === 'focus'
                ? null
                : restoredSlots[0] ?? null;
            setActiveSessionId(restoredActive);
            const restoredObj = restoredActive
              ? boot.sessions.find((s) => s.id === restoredActive)
              : boot.sessions[0];
            if (restoredObj?.workspace) setActiveGroup(restoredObj.workspace);
          } else {
            const first = boot.sessions[0];
            setActiveSessionId(first.id);
            if (first.workspace) setActiveGroup(first.workspace);
            setSlotIds(boot.sessions.slice(0, 4).map((s) => s.id));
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
              const remainingIds = new Set(remaining.map((s) => s.id));
              const curLayout = layoutRef.current;
              const baseSlots =
                curLayout === 'split2' || curLayout === 'grid4'
                  ? slotIdsRef.current
                      .filter((id) => id === sid || remainingIds.has(id))
                      .slice(0, curLayout === 'split2' ? 2 : 4)
                  : slotIdsRef.current;
              const nextSlots = baseSlots.filter((id) => id !== sid);
              setSessions(remaining);
              if (activeSessionIdRef.current === sid) {
                if (remaining.length === 0) {
                  setActiveSessionId(null);
                  setSlotIds([]);
                } else if (curLayout === 'focus') {
                  const neighborIdx = Math.min(Math.max(idx, 0), remaining.length - 1);
                  const nextId = remaining[neighborIdx].id;
                  setActiveSessionId(nextId);
                  setSlotIds(
                    nextSlots.includes(nextId)
                      ? nextSlots
                      : [nextId, ...nextSlots].slice(0, 4)
                  );
                } else {
                  const nextVisible = nextSlots.find((id) => remainingIds.has(id)) ?? null;
                  setActiveSessionId(nextVisible);
                  setSlotIds(nextSlots);
                }
              } else {
                setSlotIds(nextSlots);
              }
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

        if (
          !register(
            await fleetApi.onOpenLauncher((tab) => {
              if (tab === 'proxy') {
                setLauncherState((prev) => ({ ...prev, open: false }));
                setSettingsState({ open: true, section: 'proxy' });
              } else if (tab === 'presets') {
                setLauncherState((prev) => ({ ...prev, open: false }));
                setSettingsState({ open: true, section: 'general' });
              } else {
                setSettingsState((prev) => ({ ...prev, open: false }));
                setLauncherState({ open: true, tab });
              }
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
      setSlotIds([]);
      return;
    }
    if (activeSessionId && !sessions.some((s) => s.id === activeSessionId)) {
      setActiveSessionId(null);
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
    const idSet = new Set(sessions.map((s) => s.id));
    if (layout === 'focus') {
      return activeSessionId && idSet.has(activeSessionId) ? [activeSessionId] : [];
    }
    const max = layout === 'split2' ? 2 : 4;
    const result: string[] = [];
    for (const id of slotIds) {
      if (idSet.has(id) && !result.includes(id)) {
        result.push(id);
      }
      if (result.length >= max) break;
    }
    return result;
  }, [layout, activeSessionId, slotIds, sessions]);

  const changeLayout = useCallback((nextMode: LayoutMode) => {
    setLayout(nextMode);
    if (nextMode === 'split2' || nextMode === 'grid4') {
      const desired = nextMode === 'split2' ? 2 : 4;
      const curSessions = sessionsRef.current;
      const idSet = new Set(curSessions.map((s) => s.id));
      const seed: string[] = [];
      const curActive = activeSessionIdRef.current;
      if (curActive && idSet.has(curActive)) {
        seed.push(curActive);
      }
      for (const id of slotIdsRef.current) {
        if (idSet.has(id) && !seed.includes(id)) {
          seed.push(id);
        }
      }
      for (const s of curSessions) {
        if (seed.length >= desired) break;
        if (!seed.includes(s.id)) seed.push(s.id);
      }
      const nextSlots = seed.slice(0, desired);
      setSlotIds(nextSlots);
      if (!curActive && nextSlots.length > 0) {
        setActiveSessionId(nextSlots[0]);
        requestAnimationFrame(() => terminalRegistry.focus(nextSlots[0]));
      }
    }
  }, []);

  const hidePane = useCallback(
    (id: string) => {
      const target = sessionsRef.current.find((s) => s.id === id);
      const curLayout = layoutRef.current;
      const validIds = new Set(sessionsRef.current.map((s) => s.id));
      const curVisibleSlots =
        curLayout === 'split2' || curLayout === 'grid4'
          ? slotIdsRef.current
              .filter((x) => validIds.has(x))
              .slice(0, curLayout === 'split2' ? 2 : 4)
          : slotIdsRef.current.filter((x) => validIds.has(x));
      const nextSlots = curVisibleSlots.filter((x) => x !== id);

      setSlotIds(nextSlots);
      setSearchSessionId((prev) => (prev === id ? null : prev));

      if (curLayout === 'focus') {
        if (activeSessionIdRef.current === id) {
          setActiveSessionId(null);
        }
      } else if (activeSessionIdRef.current === id) {
        const removedIdx = curVisibleSlots.indexOf(id);
        if (nextSlots.length === 0) {
          setActiveSessionId(null);
        } else {
          const nextIdx = Math.min(Math.max(removedIdx, 0), nextSlots.length - 1);
          const nextFocusId = nextSlots[nextIdx];
          setActiveSessionId(nextFocusId);
          requestAnimationFrame(() => terminalRegistry.focus(nextFocusId));
        }
      }

      if (target) {
        showToast(
          target.status === 'exited'
            ? `已收起 @${target.name} 窗口，点击左侧随时重新打开`
            : `已收起 @${target.name} 窗口（后台继续运行），点击左侧随时重新打开`
        );
      }
    },
    [showToast]
  );

  const selectSession = useCallback(
    (id: string) => {
      const target = sessions.find((s) => s.id === id);
      if (!target) {
        showToast('该会话已删除');
        return;
      }
      setActiveSessionId(id);
      if (target.workspace) setActiveGroup(target.workspace);
      if (layout === 'overview') {
        setLayout('focus');
        setSlotIds((prev) => [id, ...prev.filter((x) => x !== id)].slice(0, 4));
      } else if (layout === 'focus') {
        setSlotIds((prev) => [id, ...prev.filter((x) => x !== id)].slice(0, 4));
      } else if (!visibleSessionIds.includes(id)) {
        const max = layout === 'split2' ? 2 : 4;
        setSlotIds(() => {
          const base = visibleSessionIds.length > 0 ? [...visibleSessionIds] : [];
          if (base.length < max) {
            // Open directly into an available split slot without replacing existing panes
            return [...base, id].slice(0, 4);
          }
          // Replace the currently focused slot in-place to preserve spatial memory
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
        const validIds = new Set(sessionsRef.current.map((s) => s.id));
        const curVisible =
          layout === 'focus'
            ? activeSessionId && validIds.has(activeSessionId)
              ? [activeSessionId]
              : []
            : prev.filter((x) => validIds.has(x));
        const filtered = curVisible.filter((x) => x !== id);
        if (activeSessionId && activeSessionId !== id && validIds.has(activeSessionId)) {
          return [
            activeSessionId,
            id,
            ...filtered.filter((x) => x !== activeSessionId),
          ].slice(0, 4);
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

  const resolveDefaultShellProfile = useCallback((): ShellProfile | undefined => {
    const spec = config.default_shell?.trim();
    if (spec) {
      const lower = spec.toLowerCase();
      const matched = availableShells.find(
        (s) => s.id.toLowerCase() === lower || s.program.toLowerCase() === lower
      );
      if (matched) return matched;
    }
    return availableShells[0];
  }, [config.default_shell, availableShells]);

  const setDefaultShell = useCallback(
    async (shell: ShellProfile) => {
      const nextPresets = config.presets.map((p) =>
        p.id === 'shell' && p.kind === 'shell'
          ? { ...p, command: shell.program, args: shell.args }
          : p
      );
      const nextCfg: AppConfig = {
        ...config,
        default_shell: shell.id,
        presets: nextPresets,
      };
      setConfig(nextCfg);
      try {
        const saved = await fleetApi.saveConfig(nextCfg);
        setConfig(saved);
        showToast(`默认终端已设为「${shell.label}」（普通终端与 Agent 回落均生效）`);
      } catch (err) {
        showToast(`保存默认终端失败: ${String(err)}`);
      }
    },
    [config, showToast]
  );

  const quickLaunchPreset = useCallback(
    async (preset: AgentPreset, useProxy = false, targetWorkspace?: string) => {
      const activeSession = sessions.find((s) => s.id === activeSessionId);
      const cwd = preset.default_cwd || activeSession?.cwd || config.default_cwd;
      const workspace = targetWorkspace || activeGroup || activeSession?.workspace || 'Default';
      // The built-in "shell" preset always follows the user's chosen default terminal
      const defaultSh =
        preset.id === 'shell' && preset.kind === 'shell'
          ? resolveDefaultShellProfile()
          : undefined;
      await spawnSingle({
        name: defaultSh ? defaultSh.id : preset.id,
        workspace,
        role: '',
        kind: preset.kind,
        command: defaultSh ? defaultSh.program : preset.command,
        args: defaultSh ? defaultSh.args : preset.args,
        cwd,
        env: preset.env,
        inject_comms: preset.inject_comms,
        initial_prompt: null,
        use_proxy: useProxy,
      });
    },
    [
      sessions,
      activeSessionId,
      activeGroup,
      config.default_cwd,
      resolveDefaultShellProfile,
      spawnSingle,
    ]
  );

  const quickNewShell = useCallback(
    async (useProxy = false, shell?: ShellProfile) => {
      const activeSession = sessions.find((s) => s.id === activeSessionId);
      const cwd = activeSession?.cwd || config.default_cwd;
      const workspace = activeGroup || activeSession?.workspace || 'Default';
      const chosen = shell ?? resolveDefaultShellProfile();
      await spawnSingle({
        name: chosen?.id || 'shell',
        workspace,
        role: '',
        kind: 'shell',
        command: chosen?.program ?? null,
        args: chosen?.args ?? [],
        cwd,
        env: {},
        inject_comms: true,
        initial_prompt: null,
        use_proxy: useProxy,
      });
    },
    [
      sessions,
      activeSessionId,
      activeGroup,
      config.default_cwd,
      resolveDefaultShellProfile,
      spawnSingle,
    ]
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
        showToast(`删除失败: ${String(err)}`);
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
    async (
      id: string,
      extraArgs: string[] = [],
      useProxyOverride?: boolean,
      continueSession?: boolean
    ) => {
      try {
        const shouldContinue = continueSession ?? (extraArgs.length === 0 ? true : undefined);
        const resumed = await fleetApi.resumeSession(
          id,
          extraArgs,
          useProxyOverride ?? null,
          shouldContinue ?? null
        );
        setActiveSessionId(resumed.id);
        setSlotIds((prev) =>
          prev.includes(resumed.id) ? prev : [resumed.id, ...prev].slice(0, 4)
        );
        requestAnimationFrame(() => terminalRegistry.focus(resumed.id));
        const proxyLabel = resumed.proxy_enabled ? '带代理' : '直连';
        const isAgent =
          resumed.kind === 'claude' ||
          resumed.kind === 'codex' ||
          resumed.kind === 'agy';
        showToast(
          isAgent && shouldContinue !== false
            ? `正在续接 @${resumed.name} 上次对话（${proxyLabel}）…`
            : isAgent
            ? `已新开 @${resumed.name} 对话（${proxyLabel}）`
            : `已原地恢复 @${resumed.name}（${proxyLabel}）`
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
        await fleetApi.resumeSession(s.id, [], null, true);
        okCount += 1;
      } catch {
        // continue resuming remaining sessions
      }
    }
    if (okCount > 0) {
      showToast(`已原地续接恢复 ${okCount} 个会话`);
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

  const openLauncherOrSettings = useCallback(
    (tab: 'single' | 'fleet' | 'proxy' | 'presets') => {
      if (tab === 'proxy' || tab === 'presets') {
        setLauncherState((prev) => ({ ...prev, open: false }));
        setSettingsState({ open: true, section: tab });
      } else {
        setSettingsState((prev) => ({ ...prev, open: false }));
        setLauncherState({ open: true, tab });
      }
    },
    []
  );

  const openSettings = useCallback((section: SettingsSection = 'general') => {
    setLauncherState((prev) => ({ ...prev, open: false }));
    setPaletteOpen(false);
    setSettingsState({ open: true, section });
  }, []);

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
        onNewSession: () => {
          setSettingsState((prev) => ({ ...prev, open: false }));
          setLauncherState({ open: true, tab: 'single' });
        },
        onOpenSettings: () =>
          setSettingsState((prev) =>
            prev.open ? { ...prev, open: false } : { open: true, section: 'general' }
          ),
        onNewShell: (useProxy) => void quickNewShell(useProxy),
        onCloseActive: () => {
          if (!activeSessionId || layoutRef.current === 'overview') return;
          hidePane(activeSessionId);
        },
        onToggleSplit: () =>
          changeLayout(layoutRef.current === 'split2' ? 'focus' : 'split2'),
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
        hidePane,
        changeLayout,
        selectSession,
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
        onChangeLayout={changeLayout}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenLauncher={(tab) => openLauncherOrSettings(tab)}
        onOpenSettings={(sec) => openSettings(sec ?? 'general')}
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

      {/* Apple HIG Floating Three-Column Workspace with Best-Practice Split Resizers */}
      <div className="flex-1 min-h-0 flex px-2.5 pb-2.5">
        <Sidebar
          open={sidebarOpen}
          width={sidebarWidth}
          resizing={sidebarResizing}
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
              void resumeSession(id, [], undefined, true);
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
          onOpenLauncher={openLauncherOrSettings}
          onRefocusTerminal={refocusActiveTerminal}
        />

        {sidebarOpen && (
          <PanelResizer
            side="left"
            width={sidebarWidth}
            minWidth={210}
            maxWidth={Math.min(
              440,
              Math.max(
                210,
                viewportWidth -
                  (browserState.open ? browserWidth : 0) -
                  (commsOpen ? 356 : 0) -
                  360
              )
            )}
            defaultWidth={276}
            label="调整左侧会话栏宽度"
            onWidthChange={setSidebarWidth}
            onDraggingChange={setSidebarResizing}
          />
        )}

        <Stage
          sessions={sessions}
          layout={layout}
          sidebarOpen={sidebarOpen}
          activeSessionId={activeSessionId}
          searchSessionId={searchSessionId}
          visibleSessionIds={visibleSessionIds}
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
          onSelectSession={selectSession}
          onChangeLayout={changeLayout}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onCloseSearch={() => setSearchSessionId(null)}
          onSetSlotSession={setSlotSession}
          onPinToSplit={pinToSplit}
          onPromoteSession={(sid, payload) => void promoteSession(sid, payload)}
          onResetSessionToShell={(sid) => void resetSessionToShell(sid)}
          onToggleSessionProxy={(s) => void toggleSessionProxy(s)}
          onRunProxyCheck={() => void runProxyCheck(config.proxy)}
          onDismissAttention={(sid) => void dismissAttention(sid)}
          onHidePane={hidePane}
          onCloseSession={closeSession}
          onResumeSession={(id, extraArgs, useProxy, continueSession) =>
            void resumeSession(id, extraArgs, useProxy, continueSession)
          }
          onRelaunchSession={(id, useProxy) => void relaunchSession(id, useProxy)}
          onQuickLaunchPreset={(preset, useProxy) => void quickLaunchPreset(preset, useProxy)}
          onLaunchFleet={(fleet, useProxy) => void launchFleet(fleet, undefined, useProxy)}
          onOpenLauncher={openLauncherOrSettings}
          onOpenQuickSend={(targetName) => {
            setCommsTarget((prev) => ({ name: targetName, seq: prev.seq + 1 }));
            setCommsOpen(true);
          }}
          onPeekSession={handlePeek}
          onEnterFocus={(id) => {
            setActiveSessionId(id);
            setSlotIds((prev) => [id, ...prev.filter((x) => x !== id)].slice(0, 4));
            setLayout('focus');
            fleetApi.markSessionRead(id).catch(() => {});
            requestAnimationFrame(() => terminalRegistry.focus(id));
          }}
          onNotify={showToast}
        />

        {browserState.open && (
          <PanelResizer
            side="right"
            width={browserWidth}
            minWidth={360}
            maxWidth={Math.min(
              980,
              Math.max(
                360,
                viewportWidth -
                  (sidebarOpen ? sidebarWidth : 0) -
                  (commsOpen ? 356 : 0) -
                  360
              )
            )}
            defaultWidth={560}
            label="调整右侧内置浏览器宽度"
            onWidthChange={setBrowserWidth}
            onDraggingChange={setBrowserResizing}
          />
        )}

        <BrowserPanel
          open={browserState.open}
          width={browserWidth}
          resizing={browserResizing}
          state={browserState}
          overlayOccluded={
            paletteOpen || launcherState.open || settingsState.open || Boolean(peekData)
          }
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
        availableShells={availableShells}
        onClose={() => {
          setPaletteOpen(false);
          refocusActiveTerminal();
        }}
        onSelectSession={selectSession}
        onJumpAttention={jumpAttention}
        onQuickLaunchPreset={(p, useProxy) => void quickLaunchPreset(p, useProxy)}
        onQuickNewShell={(useProxy, shell) => void quickNewShell(useProxy, shell)}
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
        onChangeLayout={changeLayout}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleComms={() => setCommsOpen((v) => !v)}
        onToggleSearch={() => {
          if (activeSessionId) setSearchSessionId(activeSessionId);
        }}
        onOpenSettings={(sec) => openSettings(sec ?? 'general')}
        onOpenProxySettings={() => openSettings('proxy')}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onCloseExited={() => void closeExitedSessions()}
      />

      {/* Focused Launcher Modal (New Agent | Fleet) */}
      <LaunchModal
        open={launcherState.open}
        initialTab={launcherState.tab}
        defaultWorkspace={activeGroup}
        config={config}
        availableShells={availableShells}
        onClose={() => {
          setLauncherState((prev) => ({ ...prev, open: false }));
          refocusActiveTerminal();
        }}
        onOpenSettings={(sec) => openSettings(sec ?? 'general')}
        onSpawnSingle={spawnSingle}
        onLaunchFleet={launchFleet}
        onSaveConfig={saveConfig}
      />

      {/* Unified Settings Center (General & Storage | Terminal | Agent Presets | Network Proxy) */}
      <SettingsModal
        open={settingsState.open}
        initialSection={settingsState.section}
        isMac={isMac}
        theme={theme}
        config={config}
        availableClis={availableClis}
        availableShells={availableShells}
        proxyCheck={proxyCheck}
        checkingProxy={checkingProxy}
        onClose={() => {
          setSettingsState((prev) => ({ ...prev, open: false }));
          refocusActiveTerminal();
        }}
        onChangeTheme={setTheme}
        onSaveConfig={saveConfig}
        onSetDefaultShell={setDefaultShell}
        onRunProxyCheck={runProxyCheck}
        onNotify={showToast}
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
