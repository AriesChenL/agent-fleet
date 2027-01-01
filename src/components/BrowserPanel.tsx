import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Compass,
  Copy,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import { fleetApi, isTauriRuntime } from '../api';
import { usePresence } from '../hooks/usePresence';
import type {
  BrowserActivityEvent,
  BrowserConsoleEntry,
  BrowserSnapshotResult,
  BrowserStateSummary,
  BrowserViewportSlot,
  ProxyConfig,
} from '../types';

interface BrowserPanelProps {
  open: boolean;
  width: number;
  resizing: boolean;
  state: BrowserStateSummary;
  overlayOccluded: boolean;
  proxy: ProxyConfig;
  onStateChange: (next: BrowserStateSummary) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const SHARED_PROFILE_ID = 'default';

const QUICK_BOOKMARKS = [
  { label: 'Localhost 3000', url: 'http://localhost:3000' },
  { label: 'Vite 5173', url: 'http://localhost:5173' },
  { label: 'GitHub', url: 'https://github.com' },
  { label: 'Google', url: 'https://www.google.com' },
];

export const BrowserPanel: React.FC<BrowserPanelProps> = ({
  open,
  width,
  resizing,
  state,
  overlayOccluded,
  proxy,
  onStateChange,
  onClose,
  onNotify,
}) => {
  const presence = usePresence(open, 310);
  const [openingTransition, setOpeningTransition] = useState(false);

  // Hold native WebView reveal until the 300ms slide-in animation settles
  useEffect(() => {
    if (open) {
      setOpeningTransition(true);
      const t = window.setTimeout(() => setOpeningTransition(false), 310);
      return () => window.clearTimeout(t);
    }
    setOpeningTransition(false);
  }, [open]);

  const [urlDraft, setUrlDraft] = useState('');
  const [subView, setSubView] = useState<'none' | 'inspector'>('none');

  // Agent snapshot / console inspector state
  const [inspectorTab, setInspectorTab] = useState<'snapshot' | 'console'>('snapshot');
  const [snapshotData, setSnapshotData] = useState<BrowserSnapshotResult | null>(null);
  const [consoleLogs, setConsoleLogs] = useState<BrowserConsoleEntry[]>([]);
  const [loadingInspector, setLoadingInspector] = useState(false);

  // Live Agent browser activity tracker (per tab, fades after 6.5s)
  const [activityByTab, setActivityByTab] = useState<Record<string, BrowserActivityEvent>>({});
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  const viewportRef = useRef<HTMLDivElement | null>(null);

  const nativeTabs = useMemo(
    () => state.tabs.filter((t) => t.engine === 'native'),
    [state.tabs]
  );

  const activeTab = useMemo(() => {
    if (state.active_tab_id) {
      const found = nativeTabs.find((t) => t.id === state.active_tab_id);
      if (found) return found;
    }
    return nativeTabs[0] ?? null;
  }, [nativeTabs, state.active_tab_id]);

  // Keep engine strictly native & profile unified on the single shared browser store
  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    if (state.engine !== 'native') {
      fleetApi.browserSwitchEngine('native').then(onStateChange).catch(() => {});
    }
    if (state.active_profile_id !== SHARED_PROFILE_ID) {
      fleetApi.browserSelectProfile(SHARED_PROFILE_ID).then(onStateChange).catch(() => {});
    }
  }, [open, state.engine, state.active_profile_id, onStateChange]);

  // Sync URL address bar whenever active tab changes or navigates
  useEffect(() => {
    if (activeTab) {
      setUrlDraft(activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url]);

  // Subscribe to real-time Agent browser activity events (click / fill / scroll / snapshot)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    let active = true;
    fleetApi
      .onBrowserActivity((ev) => {
        if (!active) return;
        setActivityByTab((prev) => ({ ...prev, [ev.tab_id]: ev }));
        setNowTick(Date.now());
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  // Expire stale activity indicators smoothly
  useEffect(() => {
    if (Object.keys(activityByTab).length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      setActivityByTab((prev) => {
        let changed = false;
        const next: Record<string, BrowserActivityEvent> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (now - v.timestamp < 8000) {
            next[k] = v;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activityByTab]);

  const nativeShouldShow =
    open &&
    presence.state === 'open' &&
    !openingTransition &&
    Boolean(activeTab) &&
    subView === 'none' &&
    !overlayOccluded &&
    !resizing;

  const pushNativeBounds = useCallback(() => {
    if (!isTauriRuntime()) return;
    if (!nativeShouldShow || !activeTab) {
      fleetApi.browserSyncSlots([], false).catch(() => {});
      return;
    }
    const el = viewportRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) {
      fleetApi.browserSyncSlots([], false).catch(() => {});
      return;
    }
    const slots: BrowserViewportSlot[] = [
      {
        tab_id: activeTab.id,
        rect: {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
      },
    ];
    fleetApi.browserSyncSlots(slots, true).catch(() => {});
  }, [nativeShouldShow, activeTab]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const raf = requestAnimationFrame(pushNativeBounds);
    const ro = new ResizeObserver(() => pushNativeBounds());
    if (viewportRef.current) ro.observe(viewportRef.current);
    window.addEventListener('resize', pushNativeBounds);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', pushNativeBounds);
    };
  }, [
    pushNativeBounds,
    width,
    activeTab?.id,
    subView,
    presence.mounted,
    presence.state,
    openingTransition,
  ]);

  useEffect(() => {
    if (!open && isTauriRuntime()) {
      fleetApi.browserSyncSlots([], false).catch(() => {});
    }
  }, [open]);

  // Actions
  const handleOpenOrNavigate = async (targetUrl: string, forceNewTab = false) => {
    const cleaned = targetUrl.trim();
    if (!cleaned) return;
    try {
      if (forceNewTab || !activeTab) {
        await fleetApi.browserCreateTab(cleaned, 'native', SHARED_PROFILE_ID, true);
      } else {
        await fleetApi.browserNavigate(cleaned, activeTab.id);
      }
      const next = await fleetApi.browserGetState();
      onStateChange(next);
    } catch (err) {
      onNotify(`打开网页失败: ${String(err)}`);
    }
  };

  const refreshInspector = async () => {
    if (!activeTab) return;
    setLoadingInspector(true);
    try {
      const [snap, logs] = await Promise.all([
        fleetApi.browserSnapshot(activeTab.id, true),
        fleetApi.browserConsole(activeTab.id, 60),
      ]);
      setSnapshotData(snap);
      setConsoleLogs(logs);
    } catch (err) {
      onNotify(`读取页面快照失败: ${String(err)}`);
    } finally {
      setLoadingInspector(false);
    }
  };

  if (!presence.mounted) return null;

  const proxyConfigured = Boolean(
    proxy.http_proxy?.trim() || proxy.https_proxy?.trim() || proxy.all_proxy?.trim()
  );

  const activeActivity = activeTab ? activityByTab[activeTab.id] : undefined;
  const showActivityBar = Boolean(activeActivity && nowTick - activeActivity.timestamp < 6500);
  const isShellOpen = presence.state === 'open';

  return (
    <aside
      data-fleet-browser-panel="1"
      data-state={presence.state}
      className="hig-browser-shell relative shrink-0 h-full"
      style={{
        width: isShellOpen ? `${width}px` : '0px',
        marginLeft: '0px',
        transition: resizing ? 'none' : undefined,
      }}
    >
      <div
        className="hig-browser-inner relative flex flex-col hig-glass rounded-2xl overflow-hidden"
        style={{
          width: `${width}px`,
          transition: resizing ? 'none' : undefined,
        }}
      >
        {/* Row 1: Single Shared Multi-Tab Strip + Compact Utility Actions */}
        <div
          className="h-10 px-2 flex items-center gap-1.5 shrink-0"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          {/* Scrollable Chrome-style Tabs */}
          <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto">
            {nativeTabs.map((tab) => {
              const isActive = activeTab?.id === tab.id;
              const tabAct = activityByTab[tab.id];
              const isAgentBusy = Boolean(tabAct && nowTick - tabAct.timestamp < 5000);

              return (
                <div
                  key={tab.id}
                  onClick={async () => {
                    setSubView('none');
                    try {
                      await fleetApi.browserSwitchTab(tab.id);
                      const next = await fleetApi.browserGetState();
                      onStateChange(next);
                    } catch {}
                  }}
                  title={tab.title ? `${tab.title}\n${tab.url}` : tab.url}
                  className="group h-7 max-w-[168px] px-2.5 rounded-lg flex items-center gap-1.5 text-[11.5px] shrink-0 cursor-pointer transition-colors"
                  style={{
                    background: isActive ? 'var(--hig-surface-elevated)' : 'transparent',
                    border: `1px solid ${
                      isAgentBusy
                        ? 'var(--hig-blue-border)'
                        : isActive
                        ? 'var(--hig-hairline)'
                        : 'transparent'
                    }`,
                    color: isActive ? 'var(--hig-label-primary)' : 'var(--hig-label-secondary)',
                  }}
                >
                  {tab.loading ? (
                    <Loader2
                      className="w-3 h-3 animate-spin shrink-0"
                      style={{ color: 'var(--hig-blue)' }}
                    />
                  ) : isAgentBusy ? (
                    <span
                      className="w-1.5 h-1.5 rounded-full hig-dot-running shrink-0"
                      style={{ background: 'var(--hig-blue)' }}
                      title={`Agent 正在操作：${tabAct?.detail ?? ''}`}
                    />
                  ) : (
                    <Globe className="w-3 h-3 shrink-0 opacity-60" />
                  )}
                  <span className="truncate flex-1">{tab.title || tab.url}</span>
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      try {
                        const next = await fleetApi.browserCloseTab(tab.id);
                        onStateChange(next);
                      } catch {}
                    }}
                    title="关闭标签页"
                    className="opacity-45 hover:opacity-100 p-0.5 rounded cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              );
            })}

            <button
              onClick={() => {
                setSubView('none');
                void handleOpenOrNavigate('https://www.google.com', true);
              }}
              title="新建标签页（与所有 Agent 共享登录态）"
              className="h-7 w-7 rounded-lg flex items-center justify-center shrink-0 hover:bg-[var(--hig-surface-elevated)] cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Trailing Compact Utilities */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={async () => {
                const next = await fleetApi.browserSetUseProxy(!state.use_proxy);
                onStateChange(next);
                onNotify(
                  next.use_proxy
                    ? '新打开的浏览器标签页将使用本地代理'
                    : '新打开的浏览器标签页已切换为直连'
                );
              }}
              title={
                !proxyConfigured
                  ? '尚未配置代理（在顶部代理设置中配置）'
                  : state.use_proxy
                  ? '浏览器已启用代理（新建标签页生效）'
                  : '浏览器当前直连（点击开启代理）'
              }
              className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 cursor-pointer"
              style={{
                color: state.use_proxy ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
                background: state.use_proxy ? 'var(--hig-green-soft)' : undefined,
              }}
            >
              <Globe className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={() => {
                if (subView === 'inspector') {
                  setSubView('none');
                } else {
                  setSubView('inspector');
                  void refreshInspector();
                }
              }}
              title="查看 Agent 视角快照 (@e1/@e2) 与 Console 日志"
              className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 cursor-pointer"
              style={{
                background: subView === 'inspector' ? 'var(--hig-blue-soft)' : undefined,
                color: subView === 'inspector' ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
              }}
            >
              <Terminal className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={onClose}
              title="收起浏览器面板"
              className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Row 2: Clean Address & Navigation Bar */}
        <div
          className="h-10 px-2 flex items-center gap-1.5 shrink-0"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          <button
            disabled={!activeTab}
            onClick={() => activeTab && void fleetApi.browserBack(activeTab.id)}
            title="后退"
            className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <button
            disabled={!activeTab}
            onClick={() => activeTab && void fleetApi.browserForward(activeTab.id)}
            title="前进"
            className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            disabled={!activeTab}
            onClick={() => activeTab && void fleetApi.browserReload(activeTab.id).catch(() => {})}
            title="刷新"
            className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSubView('none');
              void handleOpenOrNavigate(urlDraft);
            }}
            className="flex-1 min-w-0"
          >
            <input
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder="输入网址（如 localhost:3000 或 github.com）回车访问…"
              className="w-full h-7 px-3 rounded-full text-[12px] outline-none"
              style={{
                background: 'var(--hig-surface-elevated)',
                border: '1px solid var(--hig-hairline)',
                color: 'var(--hig-label-primary)',
              }}
            />
          </form>
        </div>

        {/* Main Content Area (Web Viewport / Agent Inspector) */}
        <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
          {subView === 'inspector' && (
            <div className="flex-1 flex flex-col min-h-0 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setInspectorTab('snapshot')}
                    className="hig-capsule h-7 px-2.5 text-[11.5px] font-medium cursor-pointer"
                    style={{
                      background: inspectorTab === 'snapshot' ? 'var(--hig-blue-soft)' : undefined,
                      color:
                        inspectorTab === 'snapshot'
                          ? 'var(--hig-blue)'
                          : 'var(--hig-label-secondary)',
                    }}
                  >
                    Agent 快照 ({snapshotData?.element_count ?? 0})
                  </button>
                  <button
                    onClick={() => setInspectorTab('console')}
                    className="hig-capsule h-7 px-2.5 text-[11.5px] font-medium cursor-pointer"
                    style={{
                      background: inspectorTab === 'console' ? 'var(--hig-blue-soft)' : undefined,
                      color:
                        inspectorTab === 'console'
                          ? 'var(--hig-blue)'
                          : 'var(--hig-label-secondary)',
                    }}
                  >
                    Console ({consoleLogs.length})
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    disabled={loadingInspector || !activeTab}
                    onClick={() => void refreshInspector()}
                    className="hig-capsule h-7 px-2.5 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingInspector ? 'animate-spin' : ''}`} />
                    刷新
                  </button>
                  <button
                    onClick={() => setSubView('none')}
                    className="hig-capsule h-7 px-2.5 text-[11px] cursor-pointer"
                  >
                    返回网页
                  </button>
                </div>
              </div>

              {inspectorTab === 'snapshot' ? (
                <div className="flex-1 min-h-0 flex flex-col gap-2">
                  {snapshotData?.auth_notice && (
                    <div
                      className="px-2.5 py-1.5 rounded-lg text-[11px]"
                      style={{
                        background: 'var(--hig-orange-soft)',
                        color: 'var(--hig-orange)',
                        border: '1px solid var(--hig-orange-border)',
                      }}
                    >
                      检测到登录页面提示：{snapshotData.auth_notice}
                    </div>
                  )}
                  <pre
                    className="flex-1 overflow-auto p-3 rounded-xl text-[11px] sf-mono leading-relaxed whitespace-pre-wrap break-words"
                    style={{
                      background: 'var(--hig-terminal-bg)',
                      border: '1px solid var(--hig-hairline)',
                      color: 'var(--hig-label-primary)',
                    }}
                  >
                    {snapshotData?.snapshot || '暂无快照（先打开一个网页后点击刷新）'}
                  </pre>
                </div>
              ) : (
                <div
                  className="flex-1 overflow-auto p-3 rounded-xl space-y-1.5 sf-mono text-[11px]"
                  style={{
                    background: 'var(--hig-terminal-bg)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  {consoleLogs.length === 0 ? (
                    <div style={{ color: 'var(--hig-label-tertiary)' }}>暂无 Console 输出</div>
                  ) : (
                    consoleLogs.map((log, idx) => (
                      <div
                        key={idx}
                        style={{
                          color:
                            log.level === 'error'
                              ? 'var(--hig-red)'
                              : log.level === 'warn'
                              ? 'var(--hig-orange)'
                              : 'var(--hig-label-primary)',
                        }}
                      >
                        <span className="opacity-55 mr-1.5">[{log.level}]</span>
                        <span className="break-words">{log.text}</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {subView === 'none' && (
            <div className="flex-1 min-h-0 relative flex flex-col">
              {nativeTabs.length === 0 ? (
                <div className="flex-1 overflow-y-auto p-5 flex flex-col items-center justify-center text-center gap-4">
                  <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center"
                    style={{
                      background: 'var(--hig-blue-soft)',
                      border: '1px solid var(--hig-blue-border)',
                      color: 'var(--hig-blue)',
                    }}
                  >
                    <Compass className="w-6 h-6" />
                  </div>
                  <div className="space-y-1 max-w-[350px]">
                    <div className="text-[14px] font-semibold">共享内置浏览器</div>
                    <div
                      className="text-[11.5px] leading-relaxed"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      顶部支持多标签页切换，直接登录一次即可永久保存并与所有 Agent 共享；Agent 操作网页时会实时显示光标轨迹、点击波纹与输入高亮。
                    </div>
                  </div>

                  {/* Quick Bookmarks */}
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    {QUICK_BOOKMARKS.map((bm) => (
                      <button
                        key={bm.url}
                        onClick={() => void handleOpenOrNavigate(bm.url, true)}
                        className="hig-capsule h-7 px-3 text-[11.5px] font-medium cursor-pointer"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        {bm.label}
                      </button>
                    ))}
                  </div>

                  {/* Agent Command Cheat Sheet */}
                  <div
                    className="w-full max-w-[370px] p-3 rounded-xl text-left space-y-1.5"
                    style={{
                      background: 'var(--hig-surface-elevated)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between text-[11px] font-medium">
                      <span style={{ color: 'var(--hig-label-secondary)' }}>
                        Agent 自动操作示例（带实时可视化光标）
                      </span>
                      <button
                        onClick={() => {
                          navigator.clipboard
                            ?.writeText(
                              'fleet browser open http://localhost:3000 && fleet browser snapshot'
                            )
                            .catch(() => {});
                          onNotify('已复制示例命令');
                        }}
                        className="inline-flex items-center gap-1 opacity-70 hover:opacity-100 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        复制
                      </button>
                    </div>
                    <pre className="text-[10.5px] sf-mono leading-relaxed opacity-85 whitespace-pre-wrap">
{`fleet browser open https://github.com
fleet browser snapshot
fleet browser click @e3
fleet browser fill @e5 "hello"`}
                    </pre>
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col">
                  <div
                    ref={viewportRef}
                    className="flex-1 min-h-0 flex items-center justify-center"
                  >
                    {resizing ? (
                      <div className="text-[12px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                        调整宽度中（{width} px）
                      </div>
                    ) : !overlayOccluded && open && !openingTransition ? (
                      <div
                        className="inline-flex items-center gap-2 text-[12px]"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        内置浏览器渲染中…
                      </div>
                    ) : (
                      <div
                        className="flex flex-col items-center gap-2 px-6 text-center opacity-55"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      >
                        <Compass className="w-7 h-7" />
                        {activeTab && (
                          <span className="text-[11.5px] max-w-[260px] truncate">
                            {activeTab.title || activeTab.url}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Live Agent Operation Telemetry Bar */}
                  {showActivityBar && activeActivity && (
                    <div
                      className="h-7 px-3 flex items-center justify-between gap-2 text-[11px] shrink-0"
                      style={{
                        background: 'var(--hig-blue-soft)',
                        borderTop: '1px solid var(--hig-blue-border)',
                        color: 'var(--hig-blue)',
                      }}
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium truncate">
                        <Activity className="w-3 h-3 shrink-0 animate-pulse" />
                        <span className="truncate">Agent 正在操作：{activeActivity.detail}</span>
                      </span>
                      <span className="text-[10px] opacity-75 shrink-0">实时可视化光标已激活</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
