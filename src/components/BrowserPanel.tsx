import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  Chrome,
  Compass,
  Copy,
  Download,
  Globe,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import { fleetApi, isTauriRuntime } from '../api';
import type {
  BrowserConsoleEntry,
  BrowserEngine,
  BrowserSnapshotResult,
  BrowserStateSummary,
  ProxyConfig,
} from '../types';

interface BrowserPanelProps {
  open: boolean;
  state: BrowserStateSummary;
  overlayOccluded: boolean;
  proxy: ProxyConfig;
  onStateChange: (next: BrowserStateSummary) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const QUICK_BOOKMARKS = [
  { label: 'Localhost 3000', url: 'http://localhost:3000' },
  { label: 'Vite 5173', url: 'http://localhost:5173' },
  { label: 'GitHub', url: 'https://github.com' },
  { label: 'Google', url: 'https://www.google.com' },
];

export const BrowserPanel: React.FC<BrowserPanelProps> = ({
  open,
  state,
  overlayOccluded,
  proxy,
  onStateChange,
  onClose,
  onNotify,
}) => {
  const [panelWidth, setPanelWidth] = useState<number>(() => {
    const saved = Number(window.localStorage.getItem('agent-fleet-browser-width'));
    return Number.isFinite(saved) && saved >= 380 && saved <= 960 ? saved : 540;
  });
  const [draggingResize, setDraggingResize] = useState(false);

  const [urlInput, setUrlInput] = useState('');
  const [busyEngine, setBusyEngine] = useState(false);
  const [subView, setSubView] = useState<'none' | 'profiles' | 'import' | 'inspector'>('none');

  // Profile creation state
  const [newProfileName, setNewProfileName] = useState('');
  const [attachPortInput, setAttachPortInput] = useState('9222');

  // Cookie / storage import-export state
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Agent snapshot / console inspector state
  const [inspectorTab, setInspectorTab] = useState<'snapshot' | 'console'>('snapshot');
  const [snapshotData, setSnapshotData] = useState<BrowserSnapshotResult | null>(null);
  const [consoleLogs, setConsoleLogs] = useState<BrowserConsoleEntry[]>([]);
  const [loadingInspector, setLoadingInspector] = useState(false);

  // Chrome CDP live preview state
  const [cdpFrameSrc, setCdpFrameSrc] = useState<string | null>(null);
  const [cdpFrameError, setCdpFrameError] = useState<string | null>(null);
  const [cdpTypeDraft, setCdpTypeDraft] = useState('');
  const cdpImgRef = useRef<HTMLImageElement | null>(null);
  const cdpPollInFlightRef = useRef(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);

  const visibleTabs = useMemo(
    () => state.tabs.filter((t) => t.engine === state.engine),
    [state.tabs, state.engine]
  );

  const activeTab = useMemo(() => {
    if (state.active_tab_id) {
      const found = state.tabs.find((t) => t.id === state.active_tab_id);
      if (found) return found;
    }
    return visibleTabs[0] ?? null;
  }, [state.tabs, state.active_tab_id, visibleTabs]);

  const activeProfile = useMemo(
    () => state.profiles.find((p) => p.id === state.active_profile_id) ?? state.profiles[0],
    [state.profiles, state.active_profile_id]
  );

  // Keep address bar synced with active tab URL
  useEffect(() => {
    if (activeTab) {
      setUrlInput(activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url]);

  // Native WebView should ONLY be visible when panel is open, engine is native,
  // a native tab is active, and no React modal/subView/resize-drag covers the viewport.
  const nativeShouldShow =
    open &&
    state.engine === 'native' &&
    Boolean(activeTab && activeTab.engine === 'native') &&
    subView === 'none' &&
    !overlayOccluded &&
    !draggingResize;

  const pushNativeBounds = useCallback(() => {
    if (!isTauriRuntime()) return;
    const el = viewportRef.current;
    if (!el || !nativeShouldShow) {
      fleetApi.browserSyncBounds({ x: 0, y: 0, width: 0, height: 0 }, false).catch(() => {});
      return;
    }
    const r = el.getBoundingClientRect();
    fleetApi
      .browserSyncBounds(
        {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.max(0, Math.round(r.width)),
          height: Math.max(0, Math.round(r.height)),
        },
        r.width >= 40 && r.height >= 40
      )
      .catch(() => {});
  }, [nativeShouldShow]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const raf = requestAnimationFrame(pushNativeBounds);
    const el = viewportRef.current;
    const ro = el ? new ResizeObserver(() => pushNativeBounds()) : null;
    if (el && ro) ro.observe(el);
    window.addEventListener('resize', pushNativeBounds);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', pushNativeBounds);
    };
  }, [pushNativeBounds, panelWidth, activeTab?.id]);

  // Hide native child webview immediately on unmount
  useEffect(() => {
    return () => {
      if (isTauriRuntime()) {
        fleetApi.browserSyncBounds({ x: 0, y: 0, width: 0, height: 0 }, false).catch(() => {});
      }
    };
  }, []);

  // Drag handle to resize browser drawer width smoothly (locks body cursor so it never flickers)
  const startResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      setDraggingResize(true);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      const startX = e.clientX;
      const startW = panelWidth;
      const onMove = (ev: MouseEvent) => {
        const delta = startX - ev.clientX;
        const maxW = Math.min(960, Math.max(460, window.innerWidth - 360));
        const next = Math.min(maxW, Math.max(380, startW + delta));
        setPanelWidth(next);
      };
      const onUp = () => {
        setDraggingResize(false);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [panelWidth]
  );

  useEffect(() => {
    window.localStorage.setItem('agent-fleet-browser-width', String(panelWidth));
  }, [panelWidth]);

  // Chrome CDP live frame capture loop (only active when panel is open + CDP tab active + visible)
  const refreshCdpFrame = useCallback(async () => {
    if (!isTauriRuntime() || !activeTab || activeTab.engine !== 'cdp') return;
    if (cdpPollInFlightRef.current) return;
    cdpPollInFlightRef.current = true;
    try {
      const res = await fleetApi.browserScreenshot(activeTab.id, 'jpeg', 72);
      if (res.image_b64) {
        setCdpFrameSrc(`data:image/${res.format};base64,${res.image_b64}`);
        setCdpFrameError(null);
      }
    } catch (err) {
      setCdpFrameError(String(err));
    } finally {
      cdpPollInFlightRef.current = false;
    }
  }, [activeTab?.id, activeTab?.engine]);

  useEffect(() => {
    if (!open || state.engine !== 'cdp' || !activeTab || activeTab.engine !== 'cdp' || subView !== 'none') {
      return;
    }
    void refreshCdpFrame();
    const timer = window.setInterval(() => {
      void refreshCdpFrame();
    }, 650);
    return () => window.clearInterval(timer);
  }, [open, state.engine, activeTab?.id, activeTab?.engine, subView, refreshCdpFrame]);

  // Actions
  const handleOpenOrNavigate = async (targetUrl: string, forceNewTab = false) => {
    const cleaned = targetUrl.trim();
    if (!cleaned) return;
    try {
      if (forceNewTab || !activeTab) {
        await fleetApi.browserCreateTab(cleaned, state.engine, state.active_profile_id, true);
      } else {
        await fleetApi.browserNavigate(cleaned, activeTab.id);
      }
      const next = await fleetApi.browserGetState();
      onStateChange(next);
      if (next.engine === 'cdp') {
        window.setTimeout(() => void refreshCdpFrame(), 400);
      }
    } catch (err) {
      onNotify(`打开网页失败: ${String(err)}`);
    }
  };

  const handleSwitchEngine = async (engine: BrowserEngine, attachPort?: number) => {
    setBusyEngine(true);
    setCdpFrameError(null);
    try {
      const next = await fleetApi.browserSwitchEngine(engine, attachPort ?? null);
      onStateChange(next);
      onNotify(
        engine === 'cdp'
          ? `已切换到 Chrome CDP (${next.cdp_browser_name ?? 'Chrome'} · :${next.cdp_port})`
          : '已切换到内置原生 WebView'
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setBusyEngine(false);
    }
  };

  const handleCreateProfile = async () => {
    const name = newProfileName.trim();
    if (!name) return;
    try {
      const p = await fleetApi.browserCreateProfile(name);
      const next = await fleetApi.browserSelectProfile(p.id);
      onStateChange(next);
      setNewProfileName('');
      onNotify(`已创建并切换到浏览器账号档案「${p.name}」`);
    } catch (err) {
      onNotify(`创建档案失败: ${String(err)}`);
    }
  };

  const handleDeleteProfile = async (profileId: string, name: string) => {
    try {
      await fleetApi.browserDeleteProfile(profileId);
      const next = await fleetApi.browserGetState();
      onStateChange(next);
      onNotify(`已删除档案「${name}」`);
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleImportState = async () => {
    if (!importText.trim()) {
      onNotify('请先粘贴 Cookie JSON / Playwright state.json / cookies.txt 内容');
      return;
    }
    setImporting(true);
    try {
      const res = await fleetApi.browserImportState(
        importText,
        state.active_profile_id,
        'Manual Import'
      );
      const next = await fleetApi.browserGetState();
      onStateChange(next);
      setImportText('');
      setSubView('none');
      onNotify(
        `已导入 ${res.cookies_imported} 条 Cookie${
          res.origins_imported > 0 ? ` 与 ${res.origins_imported} 个站点存储` : ''
        }到「${activeProfile?.name ?? res.profile_id}」`
      );
    } catch (err) {
      onNotify(`导入失败: ${String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const handleExportState = async () => {
    setExporting(true);
    try {
      const exported = await fleetApi.browserExportState(activeTab?.id ?? null);
      const text = JSON.stringify(exported, null, 2);
      await navigator.clipboard?.writeText(text);
      onNotify(
        `已复制 ${exported.cookies.length} 条 Cookie 与 ${exported.origins.length} 个站点 LocalStorage (Playwright state.json 格式)`
      );
    } catch (err) {
      onNotify(`导出失败: ${String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const handlePickImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportText(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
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

  const handleCdpClick = async (e: React.MouseEvent<HTMLImageElement>) => {
    const img = cdpImgRef.current;
    if (!img || !activeTab) return;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const scaleX = img.naturalWidth / rect.width;
    const scaleY = img.naturalHeight / rect.height;
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;
    try {
      await fleetApi.browserCdpInteract({ tabId: activeTab.id, kind: 'click', x, y });
      window.setTimeout(() => void refreshCdpFrame(), 180);
    } catch {}
  };

  const handleCdpWheel = async (e: React.WheelEvent<HTMLImageElement>) => {
    const img = cdpImgRef.current;
    if (!img || !activeTab) return;
    const rect = img.getBoundingClientRect();
    const scaleX = img.naturalWidth / Math.max(1, rect.width);
    const scaleY = img.naturalHeight / Math.max(1, rect.height);
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;
    try {
      await fleetApi.browserCdpInteract({
        tabId: activeTab.id,
        kind: 'wheel',
        x,
        y,
        deltaY: e.deltaY,
      });
      window.setTimeout(() => void refreshCdpFrame(), 180);
    } catch {}
  };

  if (!open) return null;

  const proxyConfigured = Boolean(
    proxy.http_proxy?.trim() || proxy.https_proxy?.trim() || proxy.all_proxy?.trim()
  );

  return (
    <aside
      className="relative shrink-0 h-full ml-2.5 flex flex-col hig-glass rounded-2xl overflow-hidden"
      style={{ width: `${panelWidth}px` }}
    >
      {/* Left Interactive Resize Handle */}
      <div
        onMouseDown={startResize}
        title="左右拖拽调整内置浏览器宽度"
        className="group/resize absolute left-0 top-0 bottom-0 w-2.5 z-30 flex items-center justify-center cursor-col-resize"
        style={{ cursor: 'col-resize' }}
      >
        <div
          className={`w-[3px] h-10 rounded-full transition-all duration-150 ${
            draggingResize
              ? 'opacity-100 scale-y-125'
              : 'opacity-0 group-hover/resize:opacity-100'
          }`}
          style={{ background: 'var(--hig-blue)' }}
        />
      </div>

      {/* Row 1: Header — Engine Switcher, Profile Pill, Import/Export, Inspector, Close */}
      <div
        className="h-10 px-2.5 flex items-center justify-between gap-1.5 shrink-0"
        style={{ borderBottom: '1px solid var(--hig-hairline)' }}
      >
        {/* Hybrid Engine Segmented Pill */}
        <div
          className="inline-flex items-center p-0.5 rounded-full shrink-0"
          style={{
            background: 'var(--hig-surface-elevated)',
            border: '1px solid var(--hig-hairline)',
          }}
        >
          <button
            disabled={busyEngine}
            onClick={() => void handleSwitchEngine('native')}
            title="原生嵌入式 WebView（轻量、60fps、独立持久化 Profile + Cookie 导入）"
            className="h-6 px-2 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer"
            style={{
              background: state.engine === 'native' ? 'var(--hig-blue)' : 'transparent',
              color: state.engine === 'native' ? '#fff' : 'var(--hig-label-secondary)',
            }}
          >
            <Compass className="w-3 h-3" />
            <span>原生</span>
          </button>
          <button
            disabled={busyEngine}
            onClick={() => void handleSwitchEngine('cdp')}
            title="本机 Chrome CDP 引擎（完整 Chrome 登录态/Passkey/截图/可信点击）"
            className="h-6 px-2 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer"
            style={{
              background: state.engine === 'cdp' ? 'var(--hig-blue)' : 'transparent',
              color: state.engine === 'cdp' ? '#fff' : 'var(--hig-label-secondary)',
            }}
          >
            {busyEngine ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Chrome className="w-3 h-3" />
            )}
            <span>Chrome CDP</span>
          </button>
        </div>

        {/* Profile + Import + Proxy + Inspector + Close */}
        <div className="flex items-center gap-1 min-w-0">
          <button
            onClick={() => setSubView((v) => (v === 'profiles' ? 'none' : 'profiles'))}
            title="切换或新建持久化浏览器账号档案 (Profile)"
            className="hig-capsule h-7 px-2 text-[11px] font-medium inline-flex items-center gap-1 max-w-[116px] cursor-pointer"
            style={{
              background: subView === 'profiles' ? 'var(--hig-blue-soft)' : undefined,
              color: subView === 'profiles' ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
            }}
          >
            <UserCheck className="w-3 h-3 shrink-0" />
            <span className="truncate">{activeProfile?.name ?? '默认账号'}</span>
          </button>

          <button
            onClick={() => setSubView((v) => (v === 'import' ? 'none' : 'import'))}
            title="导入 / 导出 Cookies 与 LocalStorage 登录态"
            className="hig-capsule h-7 px-2 text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
            style={{
              background: subView === 'import' ? 'var(--hig-blue-soft)' : undefined,
              color: subView === 'import' ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
            }}
          >
            <KeyRound className="w-3 h-3" />
            <span className="hidden xl:inline">登录态</span>
          </button>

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
                ? '浏览器已启用代理（新建标签页或重连 CDP 生效）'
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
            title="关闭浏览器面板"
            className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Row 2: Tab Strip */}
      <div
        className="h-8 px-2 flex items-center gap-1 overflow-x-auto shrink-0"
        style={{ borderBottom: '1px solid var(--hig-hairline)' }}
      >
        {visibleTabs.map((tab) => {
          const isActive = activeTab?.id === tab.id;
          return (
            <div
              key={tab.id}
              onClick={async () => {
                try {
                  await fleetApi.browserSwitchTab(tab.id);
                  const next = await fleetApi.browserGetState();
                  onStateChange(next);
                } catch {}
              }}
              className="group h-6 max-w-[165px] px-2 rounded-lg flex items-center gap-1.5 text-[11px] shrink-0 cursor-pointer transition-colors"
              style={{
                background: isActive ? 'var(--hig-surface-elevated)' : 'transparent',
                border: `1px solid ${isActive ? 'var(--hig-hairline)' : 'transparent'}`,
                color: isActive ? 'var(--hig-label-primary)' : 'var(--hig-label-secondary)',
              }}
            >
              {tab.loading ? (
                <Loader2 className="w-3 h-3 animate-spin shrink-0" style={{ color: 'var(--hig-blue)' }} />
              ) : (
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    background: tab.engine === 'cdp' ? 'var(--hig-green)' : 'var(--hig-blue)',
                  }}
                />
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
                className="opacity-50 hover:opacity-100 p-0.5 rounded cursor-pointer"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </div>
          );
        })}

        <button
          onClick={() => void handleOpenOrNavigate('https://www.google.com', true)}
          title="新建浏览器标签页"
          className="h-6 w-6 rounded-lg flex items-center justify-center shrink-0 hover:bg-[var(--hig-surface-elevated)] cursor-pointer"
          style={{ color: 'var(--hig-label-secondary)' }}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Row 3: Navigation Bar */}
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
          onClick={async () => {
            if (!activeTab) return;
            await fleetApi.browserReload(activeTab.id).catch(() => {});
            if (activeTab.engine === 'cdp') {
              window.setTimeout(() => void refreshCdpFrame(), 350);
            }
          }}
          title="刷新"
          className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 disabled:opacity-40 cursor-pointer"
          style={{ color: 'var(--hig-label-secondary)' }}
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleOpenOrNavigate(urlInput, false);
          }}
          className="flex-1 min-w-0"
        >
          <input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="输入网址（如 localhost:3000 或 github.com）回车访问…"
            className="w-full h-7 px-3 rounded-full text-[12px] outline-none"
            style={{
              background: 'var(--hig-surface-elevated)',
              border: '1px solid var(--hig-hairline)',
              color: 'var(--hig-label-primary)',
            }}
          />
        </form>

        {state.engine === 'cdp' && activeTab && (
          <button
            onClick={() => void refreshCdpFrame()}
            title="立即刷新 Chrome 画面"
            className="hig-capsule h-7 px-2 text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <Camera className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Main Viewport Area (or Inline SubViews: Profiles / Cookie Import / Agent Inspector) */}
      <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* SubView 1: Persistent Profile Manager + External Chrome CDP Attach */}
        {subView === 'profiles' && (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[13px] font-semibold">持久化账号档案 (Profiles)</div>
                <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                  每个档案拥有独立 Cookie / LocalStorage，登录一次后永久保留，Agent 可按档案操作网页。
                </div>
              </div>
              <button
                onClick={() => setSubView('none')}
                className="hig-capsule h-7 px-2.5 text-[11px] cursor-pointer"
              >
                返回网页
              </button>
            </div>

            <div className="space-y-1.5">
              {state.profiles.map((p) => {
                const selected = p.id === state.active_profile_id;
                return (
                  <div
                    key={p.id}
                    className="p-2.5 rounded-xl flex items-center justify-between gap-2"
                    style={{
                      background: selected ? 'var(--hig-blue-soft)' : 'var(--hig-surface-elevated)',
                      border: `1px solid ${selected ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'}`,
                    }}
                  >
                    <button
                      onClick={async () => {
                        const next = await fleetApi.browserSelectProfile(p.id);
                        onStateChange(next);
                        onNotify(`已切换默认账号档案为「${p.name}」`);
                      }}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5 text-[12px] font-medium">
                        {selected && <Check className="w-3.5 h-3.5" style={{ color: 'var(--hig-blue)' }} />}
                        <span className="truncate">{p.name}</span>
                        <span className="sf-mono text-[10px] opacity-60">({p.id})</span>
                      </div>
                      <div
                        className="text-[10.5px] truncate mt-0.5 sf-mono"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      >
                        {p.imported_from ? `已导入: ${p.imported_from}` : p.data_dir}
                      </div>
                    </button>
                    {p.id !== 'default' && (
                      <button
                        onClick={() => void handleDeleteProfile(p.id, p.name)}
                        title="删除此档案"
                        className="p-1.5 rounded-lg hover:bg-[var(--hig-red-soft)] cursor-pointer"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Create New Profile */}
            <div className="flex items-center gap-2">
              <input
                value={newProfileName}
                onChange={(e) => setNewProfileName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleCreateProfile()}
                placeholder="新建账号档案名称（如 Work / GitHub / Staging）"
                className="flex-1 h-8 px-3 rounded-xl text-[12px] outline-none"
                style={{
                  background: 'var(--hig-surface-elevated)',
                  border: '1px solid var(--hig-hairline)',
                  color: 'var(--hig-label-primary)',
                }}
              />
              <button
                onClick={() => void handleCreateProfile()}
                className="hig-primary-btn h-8 px-3 rounded-xl text-[12px] font-medium text-white cursor-pointer"
              >
                新建
              </button>
            </div>

            {/* Optional: Attach to Existing Chrome Remote Debugging Port */}
            <div
              className="p-3 rounded-xl space-y-2"
              style={{
                background: 'var(--hig-surface-elevated)',
                border: '1px solid var(--hig-hairline)',
              }}
            >
              <div className="text-[12px] font-medium flex items-center gap-1.5">
                <Chrome className="w-3.5 h-3.5" style={{ color: 'var(--hig-blue)' }} />
                接管本机已打开的 Chrome（可选）
              </div>
              <div className="text-[11px] leading-relaxed" style={{ color: 'var(--hig-label-secondary)' }}>
                若你用 <span className="sf-mono">--remote-debugging-port=9222</span> 启动了 Chrome，可直接输入端口接管其全部已打开页面与登录态。
              </div>
              <div className="flex items-center gap-2">
                <input
                  value={attachPortInput}
                  onChange={(e) => setAttachPortInput(e.target.value)}
                  className="w-24 h-7 px-2.5 rounded-lg text-[12px] sf-mono outline-none"
                  style={{
                    background: 'var(--hig-terminal-bg)',
                    border: '1px solid var(--hig-hairline)',
                    color: 'var(--hig-label-primary)',
                  }}
                />
                <button
                  disabled={busyEngine}
                  onClick={() => {
                    const port = Number(attachPortInput);
                    if (Number.isFinite(port) && port > 0) {
                      setSubView('none');
                      void handleSwitchEngine('cdp', port);
                    }
                  }}
                  className="hig-capsule h-7 px-3 text-[11.5px] font-medium cursor-pointer"
                  style={{ color: 'var(--hig-blue)' }}
                >
                  连接此 CDP 端口
                </button>
              </div>
            </div>
          </div>
        )}

        {/* SubView 2: Cookie / LocalStorage Import & Export */}
        {subView === 'import' && (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[13px] font-semibold">
                  导入 / 导出用户信息（{activeProfile?.name ?? '默认账号'}）
                </div>
                <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                  支持 Chrome <b>Cookie-Editor JSON</b>、<b>Playwright state.json</b>（含 LocalStorage）及 <b>cookies.txt</b>，原生写入 HttpOnly Cookie。
                </div>
              </div>
              <button
                onClick={() => setSubView('none')}
                className="hig-capsule h-7 px-2.5 text-[11px] cursor-pointer"
              >
                返回网页
              </button>
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.txt"
                onChange={handlePickImportFile}
                className="hidden"
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                className="hig-capsule h-8 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                <Upload className="w-3.5 h-3.5" />
                从文件读取 (.json / .txt)
              </button>
              <button
                disabled={exporting}
                onClick={() => void handleExportState()}
                className="hig-capsule h-8 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={{ color: 'var(--hig-blue)' }}
              >
                <Download className="w-3.5 h-3.5" />
                {exporting ? '导出中…' : '导出当前登录态 JSON'}
              </button>
            </div>

            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={10}
              placeholder={`在此粘贴 Cookie JSON 或 Playwright state.json，例如：\n[\n  { "name": "session", "value": "...", "domain": ".github.com", "path": "/", "httpOnly": true, "secure": true }\n]`}
              className="w-full p-3 rounded-xl text-[11.5px] sf-mono leading-relaxed outline-none resize-none"
              style={{
                background: 'var(--hig-terminal-bg)',
                border: '1px solid var(--hig-hairline)',
                color: 'var(--hig-label-primary)',
              }}
            />

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                所有导入数据仅保存在本机 <span className="sf-mono">~/.agent-fleet/browser-profiles/</span>
              </span>
              <button
                disabled={importing || !importText.trim()}
                onClick={() => void handleImportState()}
                className="hig-primary-btn h-8 px-4 rounded-xl text-[12px] font-medium text-white disabled:opacity-50 cursor-pointer"
              >
                {importing ? '导入中…' : '立即导入并生效'}
              </button>
            </div>
          </div>
        )}

        {/* SubView 3: Agent Snapshot (@e1/@e2) & Console Inspector */}
        {subView === 'inspector' && (
          <div className="flex-1 flex flex-col min-h-0 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setInspectorTab('snapshot')}
                  className="hig-capsule h-7 px-2.5 text-[11.5px] font-medium cursor-pointer"
                  style={{
                    background: inspectorTab === 'snapshot' ? 'var(--hig-blue-soft)' : undefined,
                    color: inspectorTab === 'snapshot' ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
                  }}
                >
                  Agent 快照 ({snapshotData?.element_count ?? 0})
                </button>
                <button
                  onClick={() => setInspectorTab('console')}
                  className="hig-capsule h-7 px-2.5 text-[11.5px] font-medium cursor-pointer"
                  style={{
                    background: inspectorTab === 'console' ? 'var(--hig-blue-soft)' : undefined,
                    color: inspectorTab === 'console' ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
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

        {/* Primary Web Viewport */}
        {subView === 'none' && (
          <div ref={viewportRef} className="flex-1 min-h-0 relative flex flex-col">
            {!activeTab ? (
              /* Apple HIG Empty Start Screen */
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
                <div className="space-y-1 max-w-[360px]">
                  <div className="text-[14px] font-semibold">Agent Fleet 内置浏览器</div>
                  <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--hig-label-secondary)' }}>
                    原生 WebView 与 Chrome CDP 双引擎。登录状态按档案永久保存，Claude Code / Codex / Antigravity 可直接通过 CLI 与 MCP 操作网页。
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

                {/* Quick Actions */}
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setSubView('import')}
                    className="hig-capsule h-8 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    style={{ color: 'var(--hig-blue)' }}
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    导入 Cookie / 登录态
                  </button>
                  <button
                    onClick={() => void handleSwitchEngine('cdp')}
                    className="hig-capsule h-8 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    <Chrome className="w-3.5 h-3.5" />
                    启动 Chrome CDP 模式
                  </button>
                </div>

                {/* Agent Command Cheat Sheet */}
                <div
                  className="w-full max-w-[380px] p-3 rounded-xl text-left space-y-1.5"
                  style={{
                    background: 'var(--hig-surface-elevated)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="flex items-center justify-between text-[11px] font-medium">
                    <span style={{ color: 'var(--hig-label-secondary)' }}>Agent 命令行 & MCP 自动操作</span>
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
            ) : state.engine === 'cdp' ? (
              /* Interactive Embedded Chrome CDP Viewport */
              <div className="flex-1 min-h-0 flex flex-col">
                <div
                  className="px-2.5 py-1 flex items-center justify-between gap-2 text-[10.5px] shrink-0"
                  style={{
                    background: 'var(--hig-surface-elevated)',
                    borderBottom: '1px solid var(--hig-hairline)',
                    color: 'var(--hig-label-secondary)',
                  }}
                >
                  <span className="truncate">
                    <span
                      className="inline-block w-1.5 h-1.5 rounded-full mr-1.5"
                      style={{ background: 'var(--hig-green)' }}
                    />
                    {state.cdp_browser_name ?? 'Chrome'} · 127.0.0.1:{state.cdp_port}（支持直接点击、滚轮及 Agent 完整 CDP 控制）
                  </span>
                  <span className="sf-mono opacity-65 shrink-0">{activeTab.id}</span>
                </div>

                <div className="flex-1 min-h-0 overflow-auto flex items-center justify-center bg-black/20 p-1">
                  {cdpFrameSrc ? (
                    <img
                      ref={cdpImgRef}
                      src={cdpFrameSrc}
                      alt={activeTab.title}
                      draggable={false}
                      onClick={(e) => void handleCdpClick(e)}
                      onWheel={(e) => void handleCdpWheel(e)}
                      className="max-w-full max-h-full object-contain rounded-lg cursor-pointer shadow-sm"
                    />
                  ) : (
                    <div className="p-4 text-center space-y-2 text-[12px]" style={{ color: 'var(--hig-label-secondary)' }}>
                      {cdpFrameError ? (
                        <div style={{ color: 'var(--hig-orange)' }}>{cdpFrameError}</div>
                      ) : (
                        <div className="inline-flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          正在同步 Chrome 实时画面…
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Quick Keyboard / Text Bar for Embedded CDP Preview */}
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!cdpTypeDraft) return;
                    await fleetApi.browserCdpInteract({
                      tabId: activeTab.id,
                      kind: 'text',
                      x: 0,
                      y: 0,
                      text: cdpTypeDraft,
                    });
                    setCdpTypeDraft('');
                    window.setTimeout(() => void refreshCdpFrame(), 180);
                  }}
                  className="h-9 px-2 flex items-center gap-1.5 shrink-0"
                  style={{ borderTop: '1px solid var(--hig-hairline)' }}
                >
                  <input
                    value={cdpTypeDraft}
                    onChange={(e) => setCdpTypeDraft(e.target.value)}
                    placeholder="向当前聚焦输入框发送文本…"
                    className="flex-1 h-7 px-2.5 rounded-lg text-[11.5px] outline-none"
                    style={{
                      background: 'var(--hig-surface-elevated)',
                      border: '1px solid var(--hig-hairline)',
                      color: 'var(--hig-label-primary)',
                    }}
                  />
                  <button
                    type="submit"
                    className="hig-capsule h-7 px-2.5 text-[11px] font-medium cursor-pointer"
                  >
                    输入
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await fleetApi.browserCdpInteract({
                        tabId: activeTab.id,
                        kind: 'key',
                        x: 0,
                        y: 0,
                        key: 'Enter',
                      });
                      window.setTimeout(() => void refreshCdpFrame(), 220);
                    }}
                    className="hig-capsule h-7 px-2 text-[11px] sf-mono cursor-pointer"
                  >
                    Enter
                  </button>
                </form>
              </div>
            ) : (
              /* Native Child WebView Host Container (OS WKWebView / WebView2 renders pixel-aligned over this box) */
              <div className="flex-1 min-h-0 flex items-center justify-center">
                {overlayOccluded || draggingResize ? (
                  <div className="text-[12px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                    {draggingResize ? '调整窗口尺寸中…' : '弹出层已激活，关闭后自动恢复网页视图'}
                  </div>
                ) : (
                  <div className="inline-flex items-center gap-2 text-[12px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    原生 WebView 渲染中…
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
