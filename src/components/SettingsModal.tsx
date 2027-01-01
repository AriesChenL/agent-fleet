import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Compass,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { fleetApi, isTauriRuntime } from '../api';
import {
  BUNDLED_FONT_PRESETS,
  SYSTEM_FONT_PRESETS,
  matchesFontPreset,
  preloadTerminalFont,
  type FontPreset,
} from '../fonts';
import { usePresence } from '../hooks/usePresence';
import { AgentIconTile } from './AgentIcon';
import {
  AGENT_META,
  type AgentKind,
  type AgentPreset,
  type AppConfig,
  type BrowserStorageInfo,
  type ProxyCheckResult,
  type ProxyConfig,
  type ShellProfile,
  type ThemeMode,
} from '../types';
import { HigSegmentedControl, HigSwitch } from './HigControls';

export type SettingsSection = 'general' | 'terminal' | 'presets' | 'proxy';

interface SettingsModalProps {
  open: boolean;
  initialSection: SettingsSection;
  isMac: boolean;
  theme: ThemeMode;
  config: AppConfig;
  availableClis: Record<string, boolean>;
  availableShells: ShellProfile[];
  proxyCheck: ProxyCheckResult | null;
  checkingProxy: boolean;
  onClose: () => void;
  onChangeTheme: (theme: ThemeMode) => void;
  onSaveConfig: (cfg: AppConfig) => Promise<void>;
  onSetDefaultShell: (shell: ShellProfile) => Promise<void>;
  onRunProxyCheck: (override?: ProxyConfig) => Promise<void>;
  onNotify: (msg: string) => void;
}

const KINDS: AgentKind[] = ['claude', 'codex', 'agy', 'shell'];

type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
interface ModalRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SETTINGS_RECT_KEY = 'agent-fleet-settings-rect';
const MIN_MODAL_W = 580;
const MIN_MODAL_H = 420;
const DEFAULT_MODAL_W = 820;
const DEFAULT_MODAL_H = 650;
const EDGE_MARGIN = 12;

function getDefaultModalRect(): ModalRect {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 820;
  const w = Math.min(DEFAULT_MODAL_W, Math.max(MIN_MODAL_W, vw - 48));
  const h = Math.min(DEFAULT_MODAL_H, Math.max(MIN_MODAL_H, vh - 48));
  return {
    x: Math.max(EDGE_MARGIN, Math.round((vw - w) / 2)),
    y: Math.max(EDGE_MARGIN, Math.round((vh - h) / 2)),
    w: Math.round(w),
    h: Math.round(h),
  };
}

function clampModalRect(rect: ModalRect): ModalRect {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 820;
  const maxW = Math.max(360, vw - EDGE_MARGIN * 2);
  const maxH = Math.max(320, vh - EDGE_MARGIN * 2);
  const minW = Math.min(MIN_MODAL_W, maxW);
  const minH = Math.min(MIN_MODAL_H, maxH);
  const w = Math.round(Math.min(Math.max(rect.w, minW), maxW));
  const h = Math.round(Math.min(Math.max(rect.h, minH), maxH));
  const x = Math.round(Math.min(Math.max(rect.x, EDGE_MARGIN), Math.max(EDGE_MARGIN, vw - w - EDGE_MARGIN)));
  const y = Math.round(Math.min(Math.max(rect.y, EDGE_MARGIN), Math.max(EDGE_MARGIN, vh - h - EDGE_MARGIN)));
  return { x, y, w, h };
}

function loadSavedModalRect(): ModalRect {
  try {
    const raw = window.localStorage.getItem(SETTINGS_RECT_KEY);
    if (!raw) return getDefaultModalRect();
    const parsed = JSON.parse(raw) as Partial<ModalRect>;
    if (
      typeof parsed.x === 'number' &&
      typeof parsed.y === 'number' &&
      typeof parsed.w === 'number' &&
      typeof parsed.h === 'number' &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y) &&
      Number.isFinite(parsed.w) &&
      Number.isFinite(parsed.h)
    ) {
      return clampModalRect({ x: parsed.x, y: parsed.y, w: parsed.w, h: parsed.h });
    }
  } catch {
    // ignore invalid persisted rect
  }
  return getDefaultModalRect();
}

const RESIZE_CURSORS: Record<ResizeDirection, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  if (idx === 0) return `${Math.round(val)} B`;
  return val >= 100 ? `${Math.round(val)} ${units[idx]}` : `${val.toFixed(1)} ${units[idx]}`;
}

const NAV_ITEMS: Array<{
  id: SettingsSection;
  label: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'general',
    label: '通用与存储',
    desc: '外观、默认目录与内置浏览器数据位置',
    icon: <HardDrive className="w-4 h-4" />,
  },
  {
    id: 'terminal',
    label: '终端与排版',
    desc: '默认本机终端、字体、字号与行高',
    icon: <Terminal className="w-4 h-4" />,
  },
  {
    id: 'presets',
    label: 'Agent 预设',
    desc: '管理启动命令、专属目录与默认代理',
    icon: <Sparkles className="w-4 h-4" />,
  },
  {
    id: 'proxy',
    label: '网络代理',
    desc: '本地代理端口、浏览器代理与出口检测',
    icon: <Globe className="w-4 h-4" />,
  },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialSection,
  isMac,
  theme,
  config,
  availableClis,
  availableShells,
  proxyCheck,
  checkingProxy,
  onClose,
  onChangeTheme,
  onSaveConfig,
  onSetDefaultShell,
  onRunProxyCheck,
  onNotify,
}) => {
  const { mounted, state } = usePresence(open, 220);
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [navDir, setNavDir] = useState<'down' | 'up'>('down');
  const navBtnRefs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});
  const [glider, setGlider] = useState<{ top: number; height: number; ready: boolean }>({
    top: 0,
    height: 36,
    ready: false,
  });

  // Draggable + 8-direction resizable window geometry
  const [modalRect, setModalRect] = useState<ModalRect>(loadSavedModalRect);
  const modalRectRef = useRef<ModalRect>(modalRect);
  modalRectRef.current = modalRect;
  const [interacting, setInteracting] = useState<'drag' | 'resize' | null>(null);
  const suppressScrimClickRef = useRef<number>(0);

  const persistModalRect = useCallback((rect: ModalRect) => {
    try {
      window.localStorage.setItem(SETTINGS_RECT_KEY, JSON.stringify(rect));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const resetModalRect = useCallback(() => {
    const def = getDefaultModalRect();
    setModalRect(def);
    persistModalRect(def);
  }, [persistModalRect]);

  useEffect(() => {
    if (!open) return;
    setModalRect((prev) => clampModalRect(prev));
    const onWinResize = () => {
      setModalRect((prev) => clampModalRect(prev));
    };
    window.addEventListener('resize', onWinResize);
    return () => window.removeEventListener('resize', onWinResize);
  }, [open]);

  const startModalDrag = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, input, select, textarea, a')) return;
      e.preventDefault();

      const startX = e.clientX;
      const startY = e.clientY;
      const start = modalRectRef.current;
      let latest = start;

      setInteracting('drag');
      document.body.style.cursor = 'grabbing';
      document.body.style.userSelect = 'none';

      const onMove = (me: PointerEvent) => {
        const dx = me.clientX - startX;
        const dy = me.clientY - startY;
        latest = clampModalRect({
          x: start.x + dx,
          y: start.y + dy,
          w: start.w,
          h: start.h,
        });
        setModalRect(latest);
      };

      const onEnd = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onEnd, true);
        window.removeEventListener('pointercancel', onEnd, true);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        setInteracting(null);
        suppressScrimClickRef.current = Date.now() + 220;
        persistModalRect(latest);
      };

      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onEnd, true);
      window.addEventListener('pointercancel', onEnd, true);
    },
    [persistModalRect]
  );

  const startModalResize = useCallback(
    (dir: ResizeDirection, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const start = modalRectRef.current;
      let latest = start;

      setInteracting('resize');
      document.body.style.cursor = RESIZE_CURSORS[dir];
      document.body.style.userSelect = 'none';

      const onMove = (me: PointerEvent) => {
        const dx = me.clientX - startX;
        const dy = me.clientY - startY;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const maxAvailW = Math.max(360, vw - EDGE_MARGIN * 2);
        const maxAvailH = Math.max(320, vh - EDGE_MARGIN * 2);
        const minW = Math.min(MIN_MODAL_W, maxAvailW);
        const minH = Math.min(MIN_MODAL_H, maxAvailH);

        let x = start.x;
        let y = start.y;
        let w = start.w;
        let h = start.h;

        if (dir.includes('e')) {
          const maxW = Math.max(minW, vw - start.x - EDGE_MARGIN);
          w = Math.round(Math.min(Math.max(start.w + dx, minW), maxW));
        }
        if (dir.includes('w')) {
          const maxW = Math.max(minW, start.x + start.w - EDGE_MARGIN);
          w = Math.round(Math.min(Math.max(start.w - dx, minW), maxW));
          x = Math.round(start.x + (start.w - w));
        }
        if (dir.includes('s')) {
          const maxH = Math.max(minH, vh - start.y - EDGE_MARGIN);
          h = Math.round(Math.min(Math.max(start.h + dy, minH), maxH));
        }
        if (dir.includes('n')) {
          const maxH = Math.max(minH, start.y + start.h - EDGE_MARGIN);
          h = Math.round(Math.min(Math.max(start.h - dy, minH), maxH));
          y = Math.round(start.y + (start.h - h));
        }

        latest = { x, y, w, h };
        setModalRect(latest);
      };

      const onEnd = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onEnd, true);
        window.removeEventListener('pointercancel', onEnd, true);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        setInteracting(null);
        suppressScrimClickRef.current = Date.now() + 220;
        persistModalRect(latest);
      };

      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onEnd, true);
      window.addEventListener('pointercancel', onEnd, true);
    },
    [persistModalRect]
  );

  const selectSection = useCallback(
    (next: SettingsSection) => {
      if (next === section) return;
      const curIdx = NAV_ITEMS.findIndex((n) => n.id === section);
      const nextIdx = NAV_ITEMS.findIndex((n) => n.id === next);
      setNavDir(nextIdx >= curIdx ? 'down' : 'up');
      setSection(next);
    },
    [section]
  );

  useLayoutEffect(() => {
    if (!mounted) return;
    const btn = navBtnRefs.current[section];
    if (!btn) return;
    setGlider({
      top: btn.offsetTop,
      height: btn.offsetHeight,
      ready: true,
    });
  }, [section, mounted]);

  // General & Storage state
  const [defaultCwd, setDefaultCwd] = useState(config.default_cwd);
  const [storageInfo, setStorageInfo] = useState<BrowserStorageInfo | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [migratingBrowserDir, setMigratingBrowserDir] = useState(false);
  const [clearingBrowserData, setClearingBrowserData] = useState(false);
  const [confirmClearBrowser, setConfirmClearBrowser] = useState(false);
  const [cleaningTemp, setCleaningTemp] = useState(false);

  // Terminal & Typography state
  const [fontSize, setFontSize] = useState(config.font_size);
  const [fontFamily, setFontFamily] = useState(config.font_family);
  const [lineHeight, setLineHeight] = useState(config.line_height ?? 1.28);

  // Presets state
  const [addingPreset, setAddingPreset] = useState(false);
  const [newPresetKind, setNewPresetKind] = useState<AgentKind>('claude');
  const [newPresetLabel, setNewPresetLabel] = useState('');
  const [newPresetCmd, setNewPresetCmd] = useState('claude');
  const [newPresetArgs, setNewPresetArgs] = useState('');
  const [newPresetCwd, setNewPresetCwd] = useState('');
  const [newPresetProxy, setNewPresetProxy] = useState(false);

  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [editPresetKind, setEditPresetKind] = useState<AgentKind>('claude');
  const [editPresetLabel, setEditPresetLabel] = useState('');
  const [editPresetCmd, setEditPresetCmd] = useState('');
  const [editPresetArgs, setEditPresetArgs] = useState('');
  const [editPresetCwd, setEditPresetCwd] = useState('');
  const [editPresetProxy, setEditPresetProxy] = useState(false);
  const [editPresetComms, setEditPresetComms] = useState(true);

  // Network & Proxy state
  const [proxyDraft, setProxyDraft] = useState<ProxyConfig>(config.proxy);
  const [browserUseProxy, setBrowserUseProxy] = useState(Boolean(config.browser_use_proxy));
  const [detectingProxy, setDetectingProxy] = useState(false);
  const [detectHint, setDetectHint] = useState<string | null>(null);

  const fetchStorageInfo = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoadingStorage(true);
    try {
      const info = await fleetApi.browserGetStorageInfo();
      setStorageInfo(info);
    } catch {
      // ignore transient errors
    } finally {
      setLoadingStorage(false);
    }
  }, []);

  // Only reset active nav section when modal opens or initialSection changes
  useEffect(() => {
    if (open) {
      setSection(initialSection);
      setEditingPresetId(null);
      setConfirmClearBrowser(false);
      setDetectHint(null);
      void fetchStorageInfo();
    }
  }, [open, initialSection, fetchStorageInfo]);

  useEffect(() => {
    if (open) {
      setDefaultCwd(config.default_cwd);
      setFontSize(config.font_size);
      setFontFamily(config.font_family);
      setLineHeight(config.line_height ?? 1.28);
      setProxyDraft(config.proxy);
      setBrowserUseProxy(Boolean(config.browser_use_proxy));
    }
  }, [
    open,
    config.default_cwd,
    config.font_size,
    config.font_family,
    config.line_height,
    config.proxy,
    config.browser_use_proxy,
  ]);

  // Warm up bundled developer fonts when entering the Terminal & Typography gallery
  useEffect(() => {
    if (open && section === 'terminal') {
      for (const fp of BUNDLED_FONT_PRESETS) {
        void preloadTerminalFont(fp.value);
      }
    }
  }, [open, section]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!confirmClearBrowser) return;
    const t = window.setTimeout(() => setConfirmClearBrowser(false), 3500);
    return () => window.clearTimeout(t);
  }, [confirmClearBrowser]);

  if (!mounted) return null;

  const pickDir = async (onPicked: (dir: string) => void, current?: string) => {
    const dir = await fleetApi.pickFolder(current || config.default_cwd);
    if (dir) onPicked(dir);
  };

  const openInExplorer = async (path: string) => {
    if (!path.trim()) return;
    try {
      await fleetApi.openPathInExplorer(path);
    } catch (err) {
      onNotify(`打开目录失败：${String(err)}`);
    }
  };

  // General & Storage Actions
  const saveDefaultCwd = async () => {
    const trimmed = defaultCwd.trim();
    if (!trimmed) return;
    await onSaveConfig({ ...config, default_cwd: trimmed });
  };

  const handleChangeBrowserDataDir = async () => {
    if (migratingBrowserDir) return;
    const picked = await fleetApi.pickFolder(
      storageInfo?.browser_data_dir || config.default_cwd
    );
    if (!picked) return;
    setMigratingBrowserDir(true);
    try {
      const res = await fleetApi.browserSetDataDir(picked);
      await fetchStorageInfo();
      onNotify(
        `已迁移浏览器数据到新目录（复制 ${res.files_copied} 个文件，${formatBytes(
          res.bytes_copied
        )}${res.tabs_reopened > 0 ? `，已恢复 ${res.tabs_reopened} 个标签页` : ''}）`
      );
    } catch (err) {
      onNotify(`迁移失败：${String(err)}`);
    } finally {
      setMigratingBrowserDir(false);
    }
  };

  const handleResetBrowserDataDir = async () => {
    if (migratingBrowserDir) return;
    setMigratingBrowserDir(true);
    try {
      const res = await fleetApi.browserSetDataDir(null);
      await fetchStorageInfo();
      onNotify(
        `已恢复默认浏览器保存目录（迁移 ${res.files_copied} 个文件，${formatBytes(
          res.bytes_copied
        )}）`
      );
    } catch (err) {
      onNotify(`恢复默认目录失败：${String(err)}`);
    } finally {
      setMigratingBrowserDir(false);
    }
  };

  const handleClearBrowserData = async () => {
    if (clearingBrowserData) return;
    if (!confirmClearBrowser) {
      setConfirmClearBrowser(true);
      return;
    }
    setConfirmClearBrowser(false);
    setClearingBrowserData(true);
    try {
      const freed = await fleetApi.browserClearData();
      await fetchStorageInfo();
      onNotify(`已清空内置浏览器登录态与缓存（释放 ${formatBytes(freed)}）`);
    } catch (err) {
      onNotify(`清空失败：${String(err)}`);
    } finally {
      setClearingBrowserData(false);
    }
  };

  const handleCleanupTemp = async () => {
    if (cleaningTemp) return;
    setCleaningTemp(true);
    try {
      const res = await fleetApi.cleanupStorage();
      onNotify(
        res.removed_files > 0
          ? `已清理 ${res.removed_files} 个残留临时文件（释放 ${formatBytes(res.freed_bytes)}）`
          : '暂无残留临时文件需要清理'
      );
    } catch (err) {
      onNotify(`清理失败：${String(err)}`);
    } finally {
      setCleaningTemp(false);
    }
  };

  // Terminal Typography Save
  const saveTypography = async (override?: {
    font_size?: number;
    font_family?: string;
    line_height?: number;
  }) => {
    const nextSize = Math.max(10, Math.min(24, Number(override?.font_size ?? fontSize) || 13));
    const nextFamily =
      (override?.font_family ?? fontFamily).trim() ||
      BUNDLED_FONT_PRESETS[0].value;
    const nextLineHeight = Math.max(
      1.0,
      Math.min(1.8, Number(override?.line_height ?? lineHeight) || 1.28)
    );
    await preloadTerminalFont(nextFamily);
    await onSaveConfig({
      ...config,
      font_size: nextSize,
      font_family: nextFamily,
      line_height: nextLineHeight,
    });
  };

  const applyFontPreset = async (fp: FontPreset) => {
    setFontFamily(fp.value);
    await saveTypography({ font_family: fp.value });
  };

  // Preset CRUD
  const saveNewPreset = async () => {
    if (!newPresetLabel.trim() || !newPresetCmd.trim()) return;
    const item: AgentPreset = {
      id: `preset-${Date.now()}`,
      label: newPresetLabel.trim(),
      kind: newPresetKind,
      command: newPresetCmd.trim(),
      args: newPresetArgs.trim().split(/\s+/).filter(Boolean),
      role: '',
      default_cwd: newPresetCwd.trim() || null,
      env: {},
      inject_comms: true,
      use_proxy: newPresetProxy,
    };
    await onSaveConfig({
      ...config,
      presets: [...config.presets, item],
    });
    setAddingPreset(false);
    setNewPresetLabel('');
    setNewPresetArgs('');
    setNewPresetCwd('');
    setNewPresetProxy(false);
  };

  const togglePresetProxy = async (id: string, nextVal: boolean) => {
    await onSaveConfig({
      ...config,
      presets: config.presets.map((p) => (p.id === id ? { ...p, use_proxy: nextVal } : p)),
    });
  };

  const startEditPreset = (p: AgentPreset) => {
    if (editingPresetId === p.id) {
      setEditingPresetId(null);
      return;
    }
    setEditingPresetId(p.id);
    setEditPresetKind(p.kind);
    setEditPresetLabel(p.label);
    setEditPresetCmd(p.command);
    setEditPresetArgs(p.args.join(' '));
    setEditPresetCwd(p.default_cwd || '');
    setEditPresetProxy(Boolean(p.use_proxy));
    setEditPresetComms(p.inject_comms);
  };

  const saveEditPreset = async () => {
    if (!editingPresetId || !editPresetLabel.trim() || !editPresetCmd.trim()) return;
    await onSaveConfig({
      ...config,
      presets: config.presets.map((p) =>
        p.id === editingPresetId
          ? {
              ...p,
              kind: editPresetKind,
              label: editPresetLabel.trim(),
              command: editPresetCmd.trim(),
              args: editPresetArgs.trim().split(/\s+/).filter(Boolean),
              default_cwd: editPresetCwd.trim() || null,
              use_proxy: editPresetProxy,
              inject_comms: editPresetComms,
            }
          : p
      ),
    });
    setEditingPresetId(null);
  };

  const deletePreset = async (id: string) => {
    if (editingPresetId === id) setEditingPresetId(null);
    await onSaveConfig({
      ...config,
      presets: config.presets.filter((p) => p.id !== id),
    });
  };

  // Proxy Actions
  const handleAutoDetectProxy = async () => {
    setDetectingProxy(true);
    setDetectHint(null);
    try {
      const detected = await fleetApi.detectLocalProxy();
      if (detected.found) {
        const nextProxy: ProxyConfig = {
          ...proxyDraft,
          http_proxy: detected.http_proxy || proxyDraft.http_proxy,
          https_proxy: detected.https_proxy || detected.http_proxy || proxyDraft.https_proxy,
          all_proxy: detected.all_proxy || proxyDraft.all_proxy,
        };
        setProxyDraft(nextProxy);
        setDetectHint(
          `已自动识别到「${detected.source}」(${detected.http_proxy || detected.all_proxy})`
        );
        await onRunProxyCheck({ ...nextProxy, enabled: true });
      } else {
        setDetectHint('未探测到正在监听的本地代理端口，可手动填写或点下方常见模板');
      }
    } catch (err) {
      setDetectHint(`探测失败：${String(err)}`);
    } finally {
      setDetectingProxy(false);
    }
  };

  const applyProxyClientPreset = (http: string, socks: string, label: string) => {
    setProxyDraft((prev) => ({
      ...prev,
      http_proxy: http,
      https_proxy: http,
      all_proxy: socks,
    }));
    setDetectHint(label ? `已填入 ${label} 默认端口，点击下方「保存代理配置」生效` : null);
  };

  const saveProxy = async (andCheck: boolean) => {
    const nextCfg: AppConfig = {
      ...config,
      proxy: { ...proxyDraft, enabled: false },
      browser_use_proxy: browserUseProxy,
    };
    await onSaveConfig(nextCfg);
    if (andCheck) {
      await onRunProxyCheck({ ...nextCfg.proxy, enabled: true });
    }
  };

  const activeNav = NAV_ITEMS.find((n) => n.id === section) ?? NAV_ITEMS[0];
  const mod = isMac ? '⌘' : 'Ctrl+';

  return (
    <div
      data-state={state}
      onClick={() => {
        if (Date.now() < suppressScrimClickRef.current) return;
        onClose();
      }}
      className="hig-scrim fixed inset-0 z-50"
    >
      <div
        data-state={state}
        onClick={(e) => e.stopPropagation()}
        className="hig-modal-sheet fixed rounded-2xl hig-sheet flex overflow-hidden"
        style={{
          left: `${modalRect.x}px`,
          top: `${modalRect.y}px`,
          width: `${modalRect.w}px`,
          height: `${modalRect.h}px`,
          transition: interacting ? 'none' : undefined,
        }}
      >
        {/* Left Navigation Column */}
        <nav
          className="w-[196px] shrink-0 flex flex-col justify-between p-3 select-none"
          style={{
            background: 'var(--hig-surface)',
            borderRight: '1px solid var(--hig-hairline)',
          }}
        >
          <div className="space-y-3">
            <div
              onPointerDown={startModalDrag}
              onDoubleClick={resetModalRect}
              title="按住拖动窗口位置 · 双击居中重置大小"
              className={`px-2 pt-1 pb-1 rounded-lg flex items-center gap-2 ${
                interacting === 'drag' ? 'cursor-grabbing' : 'cursor-grab'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" style={{ color: 'var(--hig-blue)' }} />
              <span
                className="text-[14px] font-semibold tracking-[-0.015em]"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                统一设置
              </span>
            </div>

            <div className="relative space-y-1">
              {glider.ready && (
                <div
                  aria-hidden="true"
                  className="hig-nav-glider"
                  style={{
                    transform: `translate3d(0, ${glider.top}px, 0)`,
                    height: `${glider.height}px`,
                  }}
                />
              )}
              {NAV_ITEMS.map((item) => {
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      navBtnRefs.current[item.id] = el;
                    }}
                    type="button"
                    onClick={() => selectSection(item.id)}
                    className="relative z-10 w-full px-2.5 py-2 rounded-xl text-left flex items-center gap-2.5 transition-colors duration-180 cursor-pointer hover:bg-[var(--hig-row-hover)] active:scale-[0.985]"
                    style={{
                      background: active ? 'transparent' : undefined,
                      color: active ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                    }}
                  >
                    <span
                      className="shrink-0 transition-transform duration-200"
                      style={{
                        opacity: active ? 1 : 0.72,
                        transform: active ? 'scale(1.06)' : 'scale(1)',
                      }}
                    >
                      {item.icon}
                    </span>
                    <span className="text-[12.5px] font-medium truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className="px-2 pt-2 text-[10.5px] flex items-center justify-between"
            style={{
              color: 'var(--hig-label-tertiary)',
              borderTop: '1px solid var(--hig-hairline)',
            }}
          >
            <span>快捷键</span>
            <span className="kbd">{mod},</span>
          </div>
        </nav>

        {/* Right Detail Content Column */}
        <div className="@container flex-1 min-w-0 flex flex-col">
          {/* Draggable Header */}
          <div
            onPointerDown={startModalDrag}
            onDoubleClick={resetModalRect}
            title="按住拖动窗口位置 · 双击居中重置大小"
            className={`h-14 px-5 flex items-center justify-between gap-3 shrink-0 select-none ${
              interacting === 'drag' ? 'cursor-grabbing' : 'cursor-grab'
            }`}
            style={{ borderBottom: '1px solid var(--hig-hairline)' }}
          >
            <div
              key={`hdr-${section}`}
              className={`min-w-0 ${
                navDir === 'down' ? 'hig-animate-section-down' : 'hig-animate-section-up'
              }`}
            >
              <div
                className="text-[14px] font-semibold tracking-[-0.015em]"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                {activeNav.label}
              </div>
              <div
                className="text-[11px] truncate"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                {activeNav.desc}
              </div>
            </div>
            <button
              onClick={onClose}
              title="关闭 (ESC)"
              className="hig-capsule w-7 h-7 flex items-center justify-center shrink-0 cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto p-5">
            <div
              key={section}
              className={`space-y-4 ${
                navDir === 'down' ? 'hig-animate-section-down' : 'hig-animate-section-up'
              }`}
            >
              {/* SECTION 1: GENERAL & STORAGE PATHS */}
              {section === 'general' && (
                <>
                  {/* Theme Appearance */}
                  <div
                    className="p-4 rounded-2xl flex items-center justify-between gap-4"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="space-y-0.5">
                      <div
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        界面外观主题
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        同步切换主界面与所有终端窗口配色
                      </div>
                    </div>
                    <HigSegmentedControl<ThemeMode>
                      size="sm"
                      value={theme}
                      onChange={onChangeTheme}
                      options={[
                        { value: 'dark', label: '深色', icon: <Moon className="w-3 h-3" /> },
                        { value: 'light', label: '浅色', icon: <Sun className="w-3 h-3" /> },
                      ]}
                    />
                  </div>

                  {/* Agent Default Startup Directory */}
                  <div
                    className="p-4 rounded-2xl space-y-2.5"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div
                          className="text-[12.5px] font-semibold"
                          style={{ color: 'var(--hig-label-primary)' }}
                        >
                          Agent 默认启动目录
                        </div>
                        <div
                          className="text-[11px]"
                          style={{ color: 'var(--hig-label-secondary)' }}
                        >
                          新建会话或终端时默认进入的工作目录（也可在「Agent 预设」里为单个 Agent 单独指定）
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        value={defaultCwd}
                        onChange={(e) => setDefaultCwd(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void saveDefaultCwd()}
                        className="hig-input flex-1 h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          pickDir((dir) => {
                            setDefaultCwd(dir);
                            void onSaveConfig({ ...config, default_cwd: dir });
                          }, defaultCwd)
                        }
                        className="hig-capsule h-8 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        选择
                      </button>
                      <button
                        type="button"
                        onClick={() => void openInExplorer(defaultCwd)}
                        title="在文件管理器中打开此目录"
                        className="hig-capsule w-8 h-8 flex items-center justify-center shrink-0 cursor-pointer"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                      {defaultCwd.trim() !== config.default_cwd && (
                        <button
                          type="button"
                          onClick={() => void saveDefaultCwd()}
                          className="hig-primary-btn h-8 px-3 rounded-full text-[11.5px] font-medium text-white shrink-0 cursor-pointer"
                        >
                          保存
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Embedded Browser (Chrome/WebView2) Data & Cookie Storage Location */}
                  <div
                    className="p-4 rounded-2xl space-y-3"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <Compass className="w-3.5 h-3.5" style={{ color: 'var(--hig-blue)' }} />
                          <span
                            className="text-[12.5px] font-semibold"
                            style={{ color: 'var(--hig-label-primary)' }}
                          >
                            内置浏览器数据保存位置（登录态 / Cookie / 缓存）
                          </span>
                          <span
                            className="px-1.5 py-0 rounded-full text-[10px] font-medium"
                            style={{
                              background: storageInfo?.is_custom_browser_dir
                                ? 'var(--hig-blue-soft)'
                                : 'var(--hig-glass-pill)',
                              color: storageInfo?.is_custom_browser_dir
                                ? 'var(--hig-blue)'
                                : 'var(--hig-label-secondary)',
                            }}
                          >
                            {storageInfo?.is_custom_browser_dir ? '自定义目录' : '默认位置'}
                          </span>
                        </div>
                        <div
                          className="text-[11px]"
                          style={{ color: 'var(--hig-label-secondary)' }}
                        >
                          所有标签页与所有 Agent 共享此目录；更改目录时会自动迁移现有登录态与 Cookie，不丢登录状态。
                        </div>
                      </div>
                      <span
                        className="text-[11px] sf-mono tabular shrink-0"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        {loadingStorage
                          ? '统计中…'
                          : storageInfo
                          ? formatBytes(storageInfo.browser_data_bytes)
                          : ''}
                      </span>
                    </div>

                    <div
                      className="px-3 py-2 rounded-xl text-[11.5px] sf-mono break-all flex items-center justify-between gap-2"
                      style={{
                        background: 'var(--hig-terminal-bg)',
                        border: '1px solid var(--hig-hairline)',
                        color: 'var(--hig-label-primary)',
                      }}
                    >
                      <span className="truncate" title={storageInfo?.browser_data_dir}>
                        {storageInfo?.browser_data_dir || '加载中…'}
                      </span>
                      <button
                        type="button"
                        disabled={!storageInfo}
                        onClick={() =>
                          storageInfo && void openInExplorer(storageInfo.browser_data_dir)
                        }
                        title="打开浏览器数据目录"
                        className="hig-icon-btn w-6 h-6 rounded-md flex items-center justify-center shrink-0 cursor-pointer"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={migratingBrowserDir || clearingBrowserData}
                        onClick={() => void handleChangeBrowserDataDir()}
                        className="hig-primary-btn h-8 px-3.5 rounded-full text-[11.5px] font-medium text-white inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                      >
                        {migratingBrowserDir ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderOpen className="w-3.5 h-3.5" />
                        )}
                        {migratingBrowserDir ? '正在安全迁移数据…' : '更改保存位置（自动迁移）'}
                      </button>

                      {storageInfo?.is_custom_browser_dir && (
                        <button
                          type="button"
                          disabled={migratingBrowserDir || clearingBrowserData}
                          onClick={() => void handleResetBrowserDataDir()}
                          className="hig-capsule h-8 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                          style={{ color: 'var(--hig-label-primary)' }}
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          恢复默认位置
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={migratingBrowserDir || clearingBrowserData}
                        onClick={() => void handleClearBrowserData()}
                        className="hig-capsule h-8 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                        style={{
                          background: confirmClearBrowser ? 'var(--hig-red)' : undefined,
                          color: confirmClearBrowser ? '#fff' : 'var(--hig-red)',
                          borderColor: confirmClearBrowser
                            ? 'var(--hig-red)'
                            : 'var(--hig-red-border)',
                        }}
                      >
                        {clearingBrowserData ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        {confirmClearBrowser
                          ? '再次点击确认清空'
                          : clearingBrowserData
                          ? '清空中…'
                          : '清空登录态与缓存'}
                      </button>
                    </div>
                  </div>

                  {/* App Config & Snapshot Directory */}
                  <div
                    className="p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        应用配置与会话快照目录
                      </div>
                      <div
                        className="text-[11px] sf-mono truncate"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                        title={storageInfo?.config_dir}
                      >
                        {storageInfo?.config_dir || '~/.config/agent-fleet'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={!storageInfo}
                        onClick={() => storageInfo && void openInExplorer(storageInfo.config_dir)}
                        className="hig-capsule h-7.5 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        <ExternalLink className="w-3 h-3" />
                        打开目录
                      </button>
                      <button
                        type="button"
                        disabled={cleaningTemp}
                        onClick={() => void handleCleanupTemp()}
                        className="hig-capsule h-7.5 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        <Trash2 className="w-3 h-3" />
                        {cleaningTemp ? '清理中…' : '清理临时缓存'}
                      </button>
                    </div>
                  </div>
                </>
              )}

              {/* SECTION 2: TERMINAL & TYPOGRAPHY */}
              {section === 'terminal' && (
                <>
                  {/* Default Shell Selector (Instant-Save, PowerShell / CMD only on Windows) */}
                  <div
                    className="p-4 rounded-2xl space-y-3"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="space-y-0.5">
                      <div
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        默认本机终端（点击即刻生效）
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        同时作用于新建普通 Shell 以及 Agent 按 Ctrl+C / /exit 退出后落回的交互式终端。
                      </div>
                    </div>

                    {availableShells.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {availableShells.map((sh, idx) => {
                          const effectiveSpec = (config.default_shell ?? '').trim().toLowerCase();
                          const active = effectiveSpec
                            ? effectiveSpec === sh.id.toLowerCase() ||
                              effectiveSpec === sh.program.toLowerCase()
                            : idx === 0;
                          return (
                            <button
                              key={sh.id}
                              type="button"
                              onClick={() => void onSetDefaultShell(sh)}
                              title={sh.program}
                              className="h-8 px-3.5 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 transition-all active:scale-[0.97] cursor-pointer"
                              style={{
                                background: active ? 'var(--hig-blue-soft)' : 'var(--hig-surface)',
                                color: active ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                                border: `1px solid ${
                                  active ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                                }`,
                              }}
                            >
                              <span
                                className="px-1.5 py-[1px] rounded text-[9.5px] sf-mono font-semibold"
                                style={{
                                  background: active ? 'var(--hig-blue)' : 'var(--hig-glass-pill)',
                                  color: active ? '#fff' : 'var(--hig-label-secondary)',
                                }}
                              >
                                {sh.short}
                              </span>
                              <span>{sh.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Font & Line Height */}
                  <div
                    className="p-4 rounded-2xl space-y-4"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="space-y-0.5">
                      <div
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        终端字体与排版（也可用 {mod}+ / {mod}- / {mod}0 随时缩放）
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        已内置 12 款开发者高人气编程字体（离线即用，无需本机额外安装），点击卡片即刻生效并自动搭配清晰中文回退。
                      </div>
                    </div>

                    {/* Live Preview (sticky visual feedback right above gallery) */}
                    <div
                      className="p-3 rounded-xl overflow-hidden space-y-0.5"
                      style={{
                        background: 'var(--hig-terminal-bg)',
                        border: '1px solid var(--hig-hairline)',
                        fontFamily: fontFamily || 'monospace',
                        fontSize: `${fontSize}px`,
                        lineHeight,
                        color: 'var(--hig-label-primary)',
                      }}
                    >
                      <div>
                        <span style={{ color: 'var(--hig-green)' }}>fleet@local</span>{' '}
                        <span style={{ color: 'var(--hig-blue)' }}>~/agent-fleet</span>{' '}
                        <span>% claude --resume &quot;重构鉴权模块&quot;</span>
                      </div>
                      <div style={{ color: 'var(--hig-label-secondary)' }}>
                        ✓ Ready · const ratio = (0O, 1lI) =&gt; a !== b &amp;&amp; x &gt;= 42;
                      </div>
                    </div>

                    {/* 12 Bundled Developer-Favorite Fonts Visual Gallery */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span style={{ color: 'var(--hig-label-secondary)' }}>
                          内置开发者精选字体（点击即刻应用）
                        </span>
                        <span
                          className="text-[10.5px] tabular"
                          style={{ color: 'var(--hig-label-tertiary)' }}
                        >
                          {BUNDLED_FONT_PRESETS.length} 款内置
                        </span>
                      </div>
                      <div className="grid grid-cols-1 @[480px]:grid-cols-2 @[780px]:grid-cols-3 gap-2">
                        {BUNDLED_FONT_PRESETS.map((fp) => {
                          const active = matchesFontPreset(fontFamily, fp);
                          return (
                            <button
                              key={fp.id}
                              type="button"
                              onClick={() => void applyFontPreset(fp)}
                              className="p-2.5 rounded-xl text-left space-y-1.5 transition-all active:scale-[0.985] cursor-pointer"
                              style={{
                                background: active
                                  ? 'var(--hig-blue-soft)'
                                  : 'var(--hig-surface)',
                                border: `1px solid ${
                                  active ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                                }`,
                              }}
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className="text-[12.5px] font-semibold truncate"
                                    style={{
                                      fontFamily: fp.value,
                                      color: active
                                        ? 'var(--hig-blue)'
                                        : 'var(--hig-label-primary)',
                                    }}
                                  >
                                    {fp.label}
                                  </span>
                                  <span
                                    className="px-1.5 py-[1px] rounded-full text-[9.5px] font-medium shrink-0"
                                    style={{
                                      background: active
                                        ? 'var(--hig-blue)'
                                        : 'var(--hig-glass-pill)',
                                      color: active
                                        ? '#ffffff'
                                        : 'var(--hig-label-secondary)',
                                    }}
                                  >
                                    {fp.tag}
                                  </span>
                                </div>
                                {active && (
                                  <Check
                                    className="w-3.5 h-3.5 shrink-0"
                                    style={{ color: 'var(--hig-blue)' }}
                                  />
                                )}
                              </div>

                              <div
                                className="px-2 py-1 rounded-lg text-[11.5px] truncate"
                                style={{
                                  fontFamily: fp.value,
                                  background: 'var(--hig-terminal-bg)',
                                  color: 'var(--hig-label-primary)',
                                  border: '1px solid var(--hig-hairline)',
                                }}
                              >
                                const fn = (0O, 1lI) =&gt; a !== b;
                              </div>

                              <div
                                className="text-[10.5px] truncate"
                                style={{ color: 'var(--hig-label-tertiary)' }}
                              >
                                {fp.desc}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Local / System / Nerd Font Quick Pills */}
                    <div className="space-y-1.5">
                      <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        本机系统 / Nerd Font（需系统已安装）
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {SYSTEM_FONT_PRESETS.map((fp) => {
                          const active = matchesFontPreset(fontFamily, fp);
                          return (
                            <button
                              key={fp.id}
                              type="button"
                              onClick={() => void applyFontPreset(fp)}
                              title={fp.desc}
                              className="h-7 px-2.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-all active:scale-[0.97] cursor-pointer"
                              style={{
                                fontFamily: fp.value,
                                background: active
                                  ? 'var(--hig-blue-soft)'
                                  : 'var(--hig-glass-pill)',
                                color: active ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                                border: `1px solid ${
                                  active ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                                }`,
                              }}
                            >
                              <span>{fp.label}</span>
                              <span
                                className="text-[9.5px] font-sans opacity-70"
                                style={{ fontFamily: 'inherit' }}
                              >
                                {fp.tag}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        自定义 Font Family
                      </label>
                      <input
                        value={fontFamily}
                        onChange={(e) => setFontFamily(e.target.value)}
                        placeholder='"JetBrains Mono", "Maple Mono", "Microsoft YaHei UI", monospace'
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11.5px]">
                          <span style={{ color: 'var(--hig-label-secondary)' }}>终端字号</span>
                          <span className="sf-mono tabular font-medium">{fontSize} px</span>
                        </div>
                        <input
                          type="range"
                          min={10}
                          max={24}
                          step={1}
                          value={fontSize}
                          onChange={(e) => setFontSize(Number(e.target.value))}
                          className="w-full accent-[var(--hig-blue)] cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11.5px]">
                          <span style={{ color: 'var(--hig-label-secondary)' }}>行高 (Line Height)</span>
                          <span className="sf-mono tabular font-medium">
                            {lineHeight.toFixed(2)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1.0}
                          max={1.8}
                          step={0.04}
                          value={lineHeight}
                          onChange={(e) => setLineHeight(Number(e.target.value))}
                          className="w-full accent-[var(--hig-blue)] cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => void saveTypography()}
                        className="hig-primary-btn h-8 px-4 rounded-full text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        保存字号 / 自定义字体
                      </button>
                    </div>
                  </div>
                </>
              )}

              {/* SECTION 3: AGENT PRESETS */}
              {section === 'presets' && (
                <div
                  className="p-4 rounded-2xl space-y-3"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        内置与自定义 CLI 预设
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        点击铅笔可配置每个 Agent 的启动命令、参数与专属启动目录，也可单独设置是否默认走代理。
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAddingPreset((v) => !v)}
                      className="hig-capsule h-7 px-3 text-[11.5px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      style={{ color: 'var(--hig-blue)' }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新增预设
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {config.presets.map((p) => {
                      const detected =
                        p.kind === 'shell' || p.kind === 'custom'
                          ? true
                          : availableClis[p.command] ?? false;
                      const isBuiltIn = ['claude', 'codex', 'agy', 'shell'].includes(p.id);
                      const isEditing = editingPresetId === p.id;
                      return (
                        <div
                          key={p.id}
                          className="rounded-xl overflow-hidden transition-colors"
                          style={{
                            background: 'var(--hig-surface)',
                            border: `1px solid ${
                              isEditing ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                            }`,
                          }}
                        >
                          <div className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                            <div className="flex items-center gap-2 min-w-0">
                              <AgentIconTile
                                kind={p.kind}
                                tileSize={24}
                                iconSize={15}
                                rounded="rounded-lg"
                              />
                              <span className="font-medium shrink-0">{p.label}</span>
                              <span
                                className="text-[11px] sf-mono truncate"
                                style={{ color: 'var(--hig-label-tertiary)' }}
                              >
                                {p.command} {p.args.join(' ')}
                              </span>
                              {p.default_cwd && (
                                <span
                                  className="hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0 rounded-md text-[10px] sf-mono truncate max-w-[140px]"
                                  style={{
                                    background: 'var(--hig-glass-pill)',
                                    color: 'var(--hig-label-secondary)',
                                  }}
                                  title={`专属启动目录: ${p.default_cwd}`}
                                >
                                  <FolderOpen className="w-2.5 h-2.5 shrink-0" />
                                  <span className="truncate">{p.default_cwd}</span>
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2.5 shrink-0">
                              <div
                                className="inline-flex items-center gap-1.5 text-[11px]"
                                title="开启后，每次快捷拉起此预设时自动携带本地代理"
                              >
                                <span
                                  style={{
                                    color: p.use_proxy
                                      ? 'var(--hig-green)'
                                      : 'var(--hig-label-tertiary)',
                                  }}
                                >
                                  {p.use_proxy ? '走代理' : '直连'}
                                </span>
                                <HigSwitch
                                  checked={Boolean(p.use_proxy)}
                                  onChange={(v) => void togglePresetProxy(p.id, v)}
                                  ariaLabel={`${p.label} 默认携带代理`}
                                />
                              </div>

                              <span
                                className="text-[10.5px] px-2 py-0.5 rounded-full font-medium"
                                style={{
                                  background: detected
                                    ? 'var(--hig-green-soft)'
                                    : 'var(--hig-orange-soft)',
                                  color: detected ? 'var(--hig-green)' : 'var(--hig-orange)',
                                }}
                              >
                                {detected ? '可用' : '未检测到'}
                              </span>

                              <button
                                type="button"
                                onClick={() => startEditPreset(p)}
                                title={isEditing ? '收起编辑' : '编辑命令、参数与专属目录'}
                                className="hig-icon-btn w-6 h-6 rounded-md flex items-center justify-center cursor-pointer"
                                style={{
                                  background: isEditing ? 'var(--hig-blue-soft)' : undefined,
                                  color: isEditing
                                    ? 'var(--hig-blue)'
                                    : 'var(--hig-label-secondary)',
                                }}
                              >
                                <Pencil className="w-3 h-3" />
                              </button>

                              {!isBuiltIn && (
                                <button
                                  type="button"
                                  onClick={() => void deletePreset(p.id)}
                                  title="删除此预设"
                                  className="hig-icon-btn w-6 h-6 rounded-md flex items-center justify-center cursor-pointer"
                                  style={{ color: 'var(--hig-label-tertiary)' }}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>

                          {isEditing && (
                            <div
                              className="px-3 pb-3 pt-2.5 space-y-2.5"
                              style={{
                                borderTop: '1px solid var(--hig-hairline)',
                                background: 'var(--hig-row-hover)',
                              }}
                            >
                              <div className="grid grid-cols-12 gap-2">
                                <div className="col-span-3 space-y-1">
                                  <label
                                    className="text-[10.5px]"
                                    style={{ color: 'var(--hig-label-secondary)' }}
                                  >
                                    类型
                                  </label>
                                  <select
                                    value={editPresetKind}
                                    onChange={(e) =>
                                      setEditPresetKind(e.target.value as AgentKind)
                                    }
                                    className="hig-input hig-select w-full h-7 px-1.5 rounded-lg text-[11.5px]"
                                  >
                                    {KINDS.map((k) => (
                                      <option key={k} value={k}>
                                        {AGENT_META[k].label}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div className="col-span-3 space-y-1">
                                  <label
                                    className="text-[10.5px]"
                                    style={{ color: 'var(--hig-label-secondary)' }}
                                  >
                                    名称
                                  </label>
                                  <input
                                    value={editPresetLabel}
                                    onChange={(e) => setEditPresetLabel(e.target.value)}
                                    className="hig-input w-full h-7 px-2 rounded-lg text-[11.5px]"
                                  />
                                </div>
                                <div className="col-span-3 space-y-1">
                                  <label
                                    className="text-[10.5px]"
                                    style={{ color: 'var(--hig-label-secondary)' }}
                                  >
                                    启动命令
                                  </label>
                                  <input
                                    value={editPresetCmd}
                                    onChange={(e) => setEditPresetCmd(e.target.value)}
                                    className="hig-input w-full h-7 px-2 rounded-lg text-[11.5px] sf-mono"
                                  />
                                </div>
                                <div className="col-span-3 space-y-1">
                                  <label
                                    className="text-[10.5px]"
                                    style={{ color: 'var(--hig-label-secondary)' }}
                                  >
                                    默认参数
                                  </label>
                                  <input
                                    value={editPresetArgs}
                                    onChange={(e) => setEditPresetArgs(e.target.value)}
                                    placeholder="可选"
                                    className="hig-input w-full h-7 px-2 rounded-lg text-[11.5px] sf-mono"
                                  />
                                </div>
                              </div>

                              <div className="space-y-1">
                                <label
                                  className="text-[10.5px]"
                                  style={{ color: 'var(--hig-label-secondary)' }}
                                >
                                  专属默认启动目录（留空则跟随全局默认启动目录）
                                </label>
                                <div className="flex gap-1.5">
                                  <input
                                    value={editPresetCwd}
                                    onChange={(e) => setEditPresetCwd(e.target.value)}
                                    placeholder="留空自动继承"
                                    className="hig-input flex-1 h-7 px-2 rounded-lg text-[11.5px] sf-mono"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => pickDir(setEditPresetCwd, editPresetCwd)}
                                    className="hig-capsule h-7 px-2.5 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                    style={{ color: 'var(--hig-label-primary)' }}
                                  >
                                    <FolderOpen className="w-3 h-3" />
                                    选择
                                  </button>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
                                <div className="flex flex-wrap items-center gap-4">
                                  <div className="inline-flex items-center gap-2 text-[11.5px]">
                                    <HigSwitch
                                      checked={editPresetProxy}
                                      onChange={setEditPresetProxy}
                                      ariaLabel="此预设默认携带代理"
                                    />
                                    <span>默认携带代理</span>
                                  </div>
                                  <div className="inline-flex items-center gap-2 text-[11.5px]">
                                    <HigSwitch
                                      checked={editPresetComms}
                                      onChange={setEditPresetComms}
                                      ariaLabel="注入跨 Agent 通信桥"
                                    />
                                    <span style={{ color: 'var(--hig-label-secondary)' }}>
                                      注入通信桥
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingPresetId(null)}
                                    className="hig-capsule h-7 px-3 text-[11px] cursor-pointer"
                                    style={{ color: 'var(--hig-label-secondary)' }}
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!editPresetLabel.trim() || !editPresetCmd.trim()}
                                    onClick={() => void saveEditPreset()}
                                    className="hig-primary-btn h-7 px-3.5 rounded-full text-white disabled:opacity-40 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Save className="w-3 h-3" />
                                    保存预设
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Add Custom Preset Disclosure */}
                  <div className="hig-disclosure" data-open={addingPreset ? 'true' : 'false'}>
                    <div
                      className="pt-3 mt-1 space-y-2.5"
                      style={{ borderTop: '1px solid var(--hig-hairline)' }}
                    >
                      <div className="grid grid-cols-12 gap-1.5 items-center">
                        <select
                          value={newPresetKind}
                          onChange={(e) => {
                            const k = e.target.value as AgentKind;
                            setNewPresetKind(k);
                            if (k !== 'custom' && k !== 'shell') setNewPresetCmd(k);
                          }}
                          className="hig-input hig-select col-span-3 h-7 px-1.5 rounded-lg text-[11px]"
                        >
                          {KINDS.map((k) => (
                            <option key={k} value={k}>
                              {AGENT_META[k].label}
                            </option>
                          ))}
                        </select>
                        <input
                          value={newPresetLabel}
                          onChange={(e) => setNewPresetLabel(e.target.value)}
                          placeholder="预设名称"
                          className="hig-input col-span-3 h-7 px-2 rounded-lg text-[11px]"
                        />
                        <input
                          value={newPresetCmd}
                          onChange={(e) => setNewPresetCmd(e.target.value)}
                          placeholder="命令"
                          className="hig-input col-span-3 h-7 px-2 rounded-lg text-[11px] sf-mono"
                        />
                        <input
                          value={newPresetArgs}
                          onChange={(e) => setNewPresetArgs(e.target.value)}
                          placeholder="参数（可选）"
                          className="hig-input col-span-3 h-7 px-2 rounded-lg text-[11px] sf-mono"
                        />
                      </div>
                      <div className="flex gap-1.5">
                        <input
                          value={newPresetCwd}
                          onChange={(e) => setNewPresetCwd(e.target.value)}
                          placeholder="专属启动目录（留空继承全局默认目录）"
                          className="hig-input flex-1 h-7 px-2 rounded-lg text-[11px] sf-mono"
                        />
                        <button
                          type="button"
                          onClick={() => pickDir(setNewPresetCwd, newPresetCwd)}
                          className="hig-capsule h-7 px-2.5 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <FolderOpen className="w-3 h-3" />
                          选择
                        </button>
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="inline-flex items-center gap-2 text-[11.5px]">
                          <HigSwitch
                            checked={newPresetProxy}
                            onChange={setNewPresetProxy}
                            ariaLabel="新预设默认携带代理"
                          />
                          <span style={{ color: 'var(--hig-label-secondary)' }}>
                            启动时默认携带代理
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={!newPresetLabel.trim() || !newPresetCmd.trim()}
                          onClick={() => void saveNewPreset()}
                          className="hig-primary-btn h-7 px-4 rounded-full text-white disabled:opacity-40 text-[11px] font-medium cursor-pointer"
                        >
                          添加预设
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* SECTION 4: NETWORK & PROXY */}
              {section === 'proxy' && (
                <>
                  <div
                    className="p-3.5 rounded-2xl space-y-2.5"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="text-[12.5px] font-semibold">
                          本机代理端口配置（按需携带）
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                          自动识别系统代理或常见客户端端口；各 Agent 可在「Agent 预设」中独立开关。
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={detectingProxy}
                        onClick={() => void handleAutoDetectProxy()}
                        className="hig-capsule h-7 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-45"
                        style={{ color: 'var(--hig-blue)' }}
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${detectingProxy ? 'animate-spin' : ''}`}
                        />
                        {detectingProxy ? '探测中…' : '自动探测本机代理'}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10.5px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                        常见客户端模板：
                      </span>
                      {[
                        {
                          label: 'Clash Verge (7897)',
                          http: 'http://127.0.0.1:7897',
                          socks: 'socks5://127.0.0.1:7897',
                        },
                        {
                          label: 'Clash (7890)',
                          http: 'http://127.0.0.1:7890',
                          socks: 'socks5://127.0.0.1:7890',
                        },
                        {
                          label: 'Surge (6152/6153)',
                          http: 'http://127.0.0.1:6152',
                          socks: 'socks5://127.0.0.1:6153',
                        },
                        {
                          label: 'V2Ray (10809/10808)',
                          http: 'http://127.0.0.1:10809',
                          socks: 'socks5://127.0.0.1:10808',
                        },
                      ].map((tpl) => (
                        <button
                          key={tpl.label}
                          type="button"
                          onClick={() => applyProxyClientPreset(tpl.http, tpl.socks, tpl.label)}
                          className="hig-capsule h-6 px-2 text-[10.5px] sf-mono cursor-pointer"
                          style={{ color: 'var(--hig-label-secondary)' }}
                        >
                          {tpl.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => applyProxyClientPreset('', '', '')}
                        className="hig-capsule h-6 px-2 text-[10.5px] cursor-pointer"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      >
                        清空
                      </button>
                    </div>

                    {detectHint && (
                      <div className="text-[11px] font-medium" style={{ color: 'var(--hig-blue)' }}>
                        {detectHint}
                      </div>
                    )}
                  </div>

                  <div
                    className="p-4 rounded-2xl space-y-3"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                          HTTP 代理
                        </label>
                        <input
                          value={proxyDraft.http_proxy}
                          onChange={(e) =>
                            setProxyDraft((p) => ({ ...p, http_proxy: e.target.value }))
                          }
                          placeholder="http://127.0.0.1:7897"
                          className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                          HTTPS 代理
                        </label>
                        <input
                          value={proxyDraft.https_proxy}
                          onChange={(e) =>
                            setProxyDraft((p) => ({ ...p, https_proxy: e.target.value }))
                          }
                          placeholder="http://127.0.0.1:7897"
                          className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                          ALL / SOCKS5 代理
                        </label>
                        <input
                          value={proxyDraft.all_proxy}
                          onChange={(e) =>
                            setProxyDraft((p) => ({ ...p, all_proxy: e.target.value }))
                          }
                          placeholder="socks5://127.0.0.1:7897"
                          className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                          NO_PROXY（本地地址自动绕过）
                        </label>
                        <input
                          value={proxyDraft.no_proxy}
                          onChange={(e) =>
                            setProxyDraft((p) => ({ ...p, no_proxy: e.target.value }))
                          }
                          placeholder="127.0.0.1,localhost,::1"
                          className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                        />
                      </div>
                    </div>

                    <div
                      className="pt-2.5 space-y-2.5"
                      style={{ borderTop: '1px solid var(--hig-hairline)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="text-[12px] font-medium">内置浏览器默认走代理</div>
                          <div
                            className="text-[10.5px]"
                            style={{ color: 'var(--hig-label-secondary)' }}
                          >
                            开启后，右侧内置浏览器新建标签页默认经由上述代理访问网络
                          </div>
                        </div>
                        <HigSwitch
                          checked={browserUseProxy}
                          onChange={setBrowserUseProxy}
                          ariaLabel="内置浏览器默认走代理"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="text-[12px] font-medium">启动时自动检测公网出口 IP</div>
                          <div
                            className="text-[10.5px]"
                            style={{ color: 'var(--hig-label-secondary)' }}
                          >
                            在顶栏实时展示代理出口地区与延迟
                          </div>
                        </div>
                        <HigSwitch
                          checked={proxyDraft.auto_check_on_startup}
                          onChange={(v) =>
                            setProxyDraft((p) => ({ ...p, auto_check_on_startup: v }))
                          }
                          ariaLabel="启动时自动检测出口"
                        />
                      </div>
                    </div>

                    {/* Egress Check Status */}
                    {proxyCheck && (
                      <div
                        className="p-3 rounded-xl flex items-center justify-between gap-2 text-[11.5px]"
                        style={{
                          background: proxyCheck.ok
                            ? 'var(--hig-green-soft)'
                            : 'var(--hig-orange-soft)',
                          border: `1px solid ${
                            proxyCheck.ok ? 'var(--hig-green-border)' : 'var(--hig-orange-border)'
                          }`,
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {proxyCheck.ok ? (
                            <CheckCircle2
                              className="w-4 h-4 shrink-0"
                              style={{ color: 'var(--hig-green)' }}
                            />
                          ) : (
                            <AlertTriangle
                              className="w-4 h-4 shrink-0"
                              style={{ color: 'var(--hig-orange)' }}
                            />
                          )}
                          <span className="truncate sf-mono">
                            {proxyCheck.ok
                              ? `${proxyCheck.ip ?? '-'} · ${[
                                  proxyCheck.city,
                                  proxyCheck.country,
                                ]
                                  .filter(Boolean)
                                  .join(', ')} (${proxyCheck.latency_ms}ms)`
                              : proxyCheck.error || '出口探测失败'}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        disabled={checkingProxy}
                        onClick={() => void saveProxy(true)}
                        className="hig-capsule h-8 px-3.5 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        style={{ color: 'var(--hig-blue)', borderColor: 'var(--hig-blue-border)' }}
                      >
                        {checkingProxy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        保存并测试出口
                      </button>
                      <button
                        type="button"
                        onClick={() => void saveProxy(false)}
                        className="hig-primary-btn h-8 px-4 rounded-full text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        保存代理配置
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* 8-Direction Window Resize Handles */}
        <div
          onPointerDown={(e) => startModalResize('n', e)}
          className="absolute top-0 left-3 right-3 h-1.5 cursor-ns-resize z-30"
        />
        <div
          onPointerDown={(e) => startModalResize('s', e)}
          className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize z-30"
        />
        <div
          onPointerDown={(e) => startModalResize('w', e)}
          className="absolute left-0 top-3 bottom-3 w-1.5 cursor-ew-resize z-30"
        />
        <div
          onPointerDown={(e) => startModalResize('e', e)}
          className="absolute right-0 top-3 bottom-3 w-1.5 cursor-ew-resize z-30"
        />
        <div
          onPointerDown={(e) => startModalResize('nw', e)}
          className="absolute top-0 left-0 w-3.5 h-3.5 cursor-nwse-resize z-40"
        />
        <div
          onPointerDown={(e) => startModalResize('ne', e)}
          className="absolute top-0 right-0 w-3.5 h-3.5 cursor-nesw-resize z-40"
        />
        <div
          onPointerDown={(e) => startModalResize('sw', e)}
          className="absolute bottom-0 left-0 w-3.5 h-3.5 cursor-nesw-resize z-40"
        />
        <div
          onPointerDown={(e) => startModalResize('se', e)}
          title="拖拽调整设置窗口大小"
          className="absolute bottom-0 right-0 w-4 h-4 cursor-nwse-resize z-40 flex items-end justify-end p-1 group"
        >
          <svg
            width="9"
            height="9"
            viewBox="0 0 9 9"
            fill="none"
            className="opacity-35 group-hover:opacity-75 transition-opacity"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <path
              d="M8 2L2 8M8 5.5L5.5 8"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          </svg>
        </div>
      </div>
    </div>
  );
};
