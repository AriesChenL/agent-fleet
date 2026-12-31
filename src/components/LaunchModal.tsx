import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Globe,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  SlidersHorizontal,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { fleetApi } from '../api';
import { usePresence } from '../hooks/usePresence';
import {
  AGENT_META,
  type AgentKind,
  type AgentPreset,
  type AppConfig,
  type FleetMemberTemplate,
  type FleetTemplate,
  type ProxyCheckResult,
  type ProxyConfig,
  type SpawnSessionRequest,
} from '../types';
import { HigSegmentedControl, HigSwitch } from './HigControls';

interface LaunchModalProps {
  open: boolean;
  initialTab: 'single' | 'fleet' | 'proxy' | 'presets';
  defaultWorkspace: string;
  config: AppConfig;
  availableClis: Record<string, boolean>;
  proxyCheck: ProxyCheckResult | null;
  checkingProxy: boolean;
  onClose: () => void;
  onSpawnSingle: (req: SpawnSessionRequest) => Promise<void>;
  onLaunchFleet: (fleet: FleetTemplate, cwdOverride?: string, useProxy?: boolean) => Promise<void>;
  onSaveConfig: (cfg: AppConfig) => Promise<void>;
  onRunProxyCheck: (override?: ProxyConfig) => Promise<void>;
}

const KINDS: AgentKind[] = ['claude', 'codex', 'agy', 'shell'];

const FONT_PRESETS: Array<{ label: string; value: string }> = [
  {
    label: 'SF Mono',
    value: '"SF Mono", ui-monospace, Menlo, Consolas, monospace',
  },
  {
    label: 'JetBrains Mono',
    value: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
  },
  {
    label: 'Maple Mono',
    value: '"Maple Mono NF CN", "Maple Mono", "SF Mono", Menlo, monospace',
  },
  {
    label: 'Fira Code',
    value: '"Fira Code", "SF Mono", Menlo, Consolas, monospace',
  },
  {
    label: 'MesloLGS NF',
    value: '"MesloLGS NF", "MesloLGS Nerd Font", "SF Mono", Menlo, monospace',
  },
  {
    label: 'Menlo',
    value: 'Menlo, Monaco, Consolas, monospace',
  },
  {
    label: 'Cascadia Code',
    value: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
  },
];

export const LaunchModal: React.FC<LaunchModalProps> = ({
  open,
  initialTab,
  defaultWorkspace,
  config,
  availableClis,
  proxyCheck,
  checkingProxy,
  onClose,
  onSpawnSingle,
  onLaunchFleet,
  onSaveConfig,
  onRunProxyCheck,
}) => {
  const { mounted, state } = usePresence(open, 220);
  const [tab, setTab] = useState<'single' | 'fleet' | 'proxy' | 'presets'>(initialTab);

  // Single agent form
  const [kind, setKind] = useState<AgentKind>('claude');
  const [name, setName] = useState('dev-claude');
  const [workspace, setWorkspace] = useState('Default');
  const [command, setCommand] = useState('claude');
  const [argsText, setArgsText] = useState('');
  const [cwd, setCwd] = useState(config.default_cwd);
  const [injectComms, setInjectComms] = useState(true);
  const [useProxy, setUseProxy] = useState(false);
  const [initialPrompt, setInitialPrompt] = useState('');

  // Proxy draft form
  const [proxyDraft, setProxyDraft] = useState<ProxyConfig>(config.proxy);
  const [detectingProxy, setDetectingProxy] = useState(false);
  const [detectHint, setDetectHint] = useState<string | null>(null);

  // Fleet override / builder (supports both Create & Edit!)
  const [fleetCwdOverride, setFleetCwdOverride] = useState('');
  const [fleetUseProxy, setFleetUseProxy] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingFleetId, setEditingFleetId] = useState<string | null>(null);
  const [confirmDeleteFleetId, setConfirmDeleteFleetId] = useState<string | null>(null);
  const [newFleetName, setNewFleetName] = useState('');
  const [newFleetWorkspace, setNewFleetWorkspace] = useState('Project');
  const [newFleetDesc, setNewFleetDesc] = useState('');
  const [newFleetLayout, setNewFleetLayout] = useState('split2');
  const [newFleetMembers, setNewFleetMembers] = useState<FleetMemberTemplate[]>([]);

  // Settings & Presets
  const [defaultCwd, setDefaultCwd] = useState(config.default_cwd);
  const [fontSize, setFontSize] = useState(config.font_size);
  const [fontFamily, setFontFamily] = useState(config.font_family);
  const [lineHeight, setLineHeight] = useState(config.line_height ?? 1.28);
  const [addingPreset, setAddingPreset] = useState(false);
  const [newPresetKind, setNewPresetKind] = useState<AgentKind>('claude');
  const [newPresetLabel, setNewPresetLabel] = useState('');
  const [newPresetCmd, setNewPresetCmd] = useState('claude');
  const [newPresetArgs, setNewPresetArgs] = useState('');
  const [newPresetProxy, setNewPresetProxy] = useState(false);

  // Inline preset editor state
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [editPresetKind, setEditPresetKind] = useState<AgentKind>('claude');
  const [editPresetLabel, setEditPresetLabel] = useState('');
  const [editPresetCmd, setEditPresetCmd] = useState('');
  const [editPresetArgs, setEditPresetArgs] = useState('');
  const [editPresetCwd, setEditPresetCwd] = useState('');
  const [editPresetProxy, setEditPresetProxy] = useState(false);
  const [editPresetComms, setEditPresetComms] = useState(true);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setWorkspace(defaultWorkspace || 'Default');
      setCwd(config.default_cwd);
      setDefaultCwd(config.default_cwd);
      setFontSize(config.font_size);
      setFontFamily(config.font_family);
      setLineHeight(config.line_height ?? 1.28);
      setProxyDraft(config.proxy);
      const matched = config.presets.find((p) => p.kind === kind);
      setUseProxy(Boolean(matched?.use_proxy));
      setFleetUseProxy(false);
      setConfirmDeleteFleetId(null);
      setEditingPresetId(null);
    }
  }, [
    open,
    initialTab,
    defaultWorkspace,
    config.default_cwd,
    config.font_size,
    config.font_family,
    config.line_height,
    config.proxy,
  ]);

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
    if (!confirmDeleteFleetId) return;
    const t = window.setTimeout(() => setConfirmDeleteFleetId(null), 3000);
    return () => window.clearTimeout(t);
  }, [confirmDeleteFleetId]);

  if (!mounted) return null;

  const pickDir = async (onPicked: (dir: string) => void, current?: string) => {
    const dir = await fleetApi.pickFolder(current || config.default_cwd);
    if (dir) onPicked(dir);
  };

  const handleKindChange = (k: AgentKind) => {
    setKind(k);
    const matched = config.presets.find((p) => p.kind === k);
    const defaultCmd = matched?.command ?? (k === 'shell' ? '' : k === 'custom' ? '' : k);
    setCommand(defaultCmd);
    setArgsText(matched?.args?.join(' ') ?? '');
    setUseProxy(Boolean(matched?.use_proxy));
    setInjectComms(matched?.inject_comms ?? true);
    if (matched?.default_cwd) {
      setCwd(matched.default_cwd);
    }
    setName(k === 'shell' ? 'shell' : `${k}-agent`);
  };

  const submitSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    const args = argsText.trim().split(/\s+/).filter(Boolean);
    await onSpawnSingle({
      name: name.trim() || `${kind}-agent`,
      workspace: workspace.trim() || 'Default',
      role: '',
      kind,
      command: command.trim() || null,
      args,
      cwd: cwd.trim() || config.default_cwd,
      env: {},
      inject_comms: injectComms,
      initial_prompt: initialPrompt.trim() || null,
      use_proxy: useProxy,
    });
    onClose();
  };

  const saveProxyConfig = async (andCheck = false) => {
    const cleaned: ProxyConfig = {
      ...proxyDraft,
      http_proxy: proxyDraft.http_proxy.trim(),
      https_proxy: proxyDraft.https_proxy.trim(),
      all_proxy: proxyDraft.all_proxy.trim(),
      no_proxy: proxyDraft.no_proxy.trim() || '127.0.0.1,localhost,::1',
      check_url: proxyDraft.check_url.trim() || 'https://ipinfo.io/json',
    };
    await onSaveConfig({ ...config, proxy: cleaned });
    if (andCheck) {
      await onRunProxyCheck({ ...cleaned, enabled: true });
    }
  };

  const handleAutoDetectProxy = async () => {
    setDetectingProxy(true);
    setDetectHint(null);
    try {
      const res = await fleetApi.detectLocalProxy();
      if (res.found) {
        setProxyDraft((p) => ({
          ...p,
          http_proxy: res.http_proxy || p.http_proxy,
          https_proxy: res.https_proxy || res.http_proxy || p.https_proxy,
          all_proxy: res.all_proxy,
        }));
        setDetectHint(`已自动识别：${res.source}（记得点击保存生效）`);
      } else {
        setDetectHint(res.source || '未检测到运行中的本机代理，可手动填写或选下方模板');
      }
    } catch (err) {
      setDetectHint(`探测失败：${String(err)}`);
    } finally {
      setDetectingProxy(false);
    }
  };

  const applyProxyClientPreset = (http: string, socks: string, label: string) => {
    setProxyDraft((p) => ({
      ...p,
      http_proxy: http,
      https_proxy: http,
      all_proxy: socks,
    }));
    setDetectHint(label ? `已填入 ${label} 默认端口（点击保存生效）` : '已清空代理端口');
  };

  const openNewFleetBuilder = () => {
    setEditingFleetId(null);
    setNewFleetName('');
    setNewFleetWorkspace('Project');
    setNewFleetDesc('');
    setNewFleetLayout('split2');
    setNewFleetMembers([
      {
        name: 'dev-claude',
        role: '',
        kind: 'claude',
        command: null,
        args: [],
        cwd: config.default_cwd,
        env: {},
        inject_comms: true,
        initial_prompt: null,
      },
      {
        name: 'review-codex',
        role: '',
        kind: 'codex',
        command: null,
        args: [],
        cwd: config.default_cwd,
        env: {},
        inject_comms: true,
        initial_prompt: null,
      },
    ]);
    setBuilderOpen(true);
  };

  const openEditFleetBuilder = (fleet: FleetTemplate) => {
    setEditingFleetId(fleet.id);
    setNewFleetName(fleet.name);
    setNewFleetWorkspace(fleet.workspace);
    setNewFleetDesc(fleet.description);
    setNewFleetLayout(fleet.layout);
    setNewFleetMembers(fleet.members.map((m) => ({ ...m })));
    setBuilderOpen(true);
  };

  const saveFleetBuilder = async () => {
    if (!newFleetName.trim() || newFleetMembers.length === 0) return;
    const built: FleetTemplate = {
      id: editingFleetId ?? `fleet-${Date.now()}`,
      name: newFleetName.trim(),
      description: newFleetDesc.trim() || '自定义多 Agent 原生编队',
      workspace: newFleetWorkspace.trim() || 'Default',
      layout: newFleetLayout,
      members: newFleetMembers,
    };
    const nextFleets = editingFleetId
      ? config.fleets.map((f) => (f.id === editingFleetId ? built : f))
      : [...config.fleets, built];
    await onSaveConfig({ ...config, fleets: nextFleets });
    setBuilderOpen(false);
    setEditingFleetId(null);
  };

  const deleteFleet = async (id: string) => {
    if (confirmDeleteFleetId !== id) {
      setConfirmDeleteFleetId(id);
      return;
    }
    setConfirmDeleteFleetId(null);
    await onSaveConfig({
      ...config,
      fleets: config.fleets.filter((f) => f.id !== id),
    });
  };

  const saveNewPreset = async () => {
    if (!newPresetLabel.trim() || !newPresetCmd.trim()) return;
    const preset: AgentPreset = {
      id: `custom-${Date.now()}`,
      label: newPresetLabel.trim(),
      kind: newPresetKind,
      command: newPresetCmd.trim(),
      args: newPresetArgs.trim().split(/\s+/).filter(Boolean),
      role: '',
      default_cwd: null,
      env: {},
      inject_comms: true,
      use_proxy: newPresetProxy,
    };
    await onSaveConfig({
      ...config,
      presets: [...config.presets, preset],
    });
    setAddingPreset(false);
    setNewPresetLabel('');
    setNewPresetArgs('');
    setNewPresetProxy(false);
  };

  const togglePresetProxy = async (preset: AgentPreset) => {
    const nextVal = !Boolean(preset.use_proxy);
    await onSaveConfig({
      ...config,
      presets: config.presets.map((p) =>
        p.id === preset.id ? { ...p, use_proxy: nextVal } : p
      ),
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
    const nextPresets = config.presets.map((p) =>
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
    );
    await onSaveConfig({
      ...config,
      presets: nextPresets,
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

  const saveSettings = async () => {
    await onSaveConfig({
      ...config,
      default_cwd: defaultCwd.trim() || config.default_cwd,
      font_size: Math.max(10, Math.min(24, Number(fontSize) || 13)),
      font_family:
        fontFamily.trim() || '"SF Mono", ui-monospace, Menlo, Consolas, monospace',
      line_height: Math.max(1.0, Math.min(1.8, Number(lineHeight) || 1.28)),
    });
    onClose();
  };

  return (
    <div
      data-state={state}
      onClick={onClose}
      className="hig-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        data-state={state}
        onClick={(e) => e.stopPropagation()}
        className="hig-modal-sheet w-full max-w-[680px] max-h-[86vh] rounded-2xl hig-sheet flex flex-col overflow-hidden"
      >
        {/* Header with Gliding Segmented Control */}
        <div
          className="h-14 px-5 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          <HigSegmentedControl<'single' | 'fleet' | 'proxy' | 'presets'>
            value={tab}
            onChange={setTab}
            options={[
              { value: 'single', label: '新建 Agent', icon: <Terminal className="w-3.5 h-3.5" /> },
              { value: 'fleet', label: '一键编队', icon: <Rocket className="w-3.5 h-3.5" /> },
              { value: 'proxy', label: '网络代理', icon: <Globe className="w-3.5 h-3.5" /> },
              {
                value: 'presets',
                label: '偏好设置',
                icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
              },
            ]}
          />
          <button
            onClick={onClose}
            title="关闭 (ESC)"
            className="hig-capsule w-7 h-7 flex items-center justify-center cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Animated Sheet Body */}
        <div className="flex-1 overflow-y-auto p-5">
          <div key={tab} className="hig-animate-tab">
            {tab === 'single' && (
              <form onSubmit={submitSingle} className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    className="text-[11.5px] font-medium"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    原生 CLI 类型
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {KINDS.map((k) => {
                      const meta = AGENT_META[k];
                      const active = kind === k;
                      return (
                        <button
                          type="button"
                          key={k}
                          onClick={() => handleKindChange(k)}
                          className="py-2 px-2 rounded-xl text-[12px] font-medium transition-all active:scale-[0.97] cursor-pointer"
                          style={{
                            background: active ? meta.tint : 'var(--hig-glass-pill)',
                            color: active ? meta.hex : 'var(--hig-label-secondary)',
                            border: `1px solid ${active ? meta.hex : 'var(--hig-hairline)'}`,
                          }}
                        >
                          {meta.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  className="p-3.5 rounded-2xl space-y-3"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        会话名（@标识）
                      </label>
                      <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="backend-claude"
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        工作区分组（可点选或输新分组名）
                      </label>
                      <input
                        list="agent-fleet-groups-list"
                        value={workspace}
                        onChange={(e) => setWorkspace(e.target.value)}
                        placeholder="Default"
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px]"
                      />
                      <datalist id="agent-fleet-groups-list">
                        {(config.groups ?? ['Default']).map((g) => (
                          <option key={g} value={g} />
                        ))}
                      </datalist>
                      {(config.groups?.length ?? 0) > 1 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {(config.groups ?? ['Default']).map((g) => {
                            const selected = workspace.trim() === g;
                            return (
                              <button
                                key={g}
                                type="button"
                                onClick={() => setWorkspace(g)}
                                className="h-5 px-2 rounded-full text-[10.5px] font-medium transition-colors cursor-pointer"
                                style={{
                                  background: selected
                                    ? 'var(--hig-blue-soft)'
                                    : 'var(--hig-glass-pill)',
                                  color: selected
                                    ? 'var(--hig-blue)'
                                    : 'var(--hig-label-secondary)',
                                  border: `1px solid ${
                                    selected
                                      ? 'var(--hig-blue-border)'
                                      : 'var(--hig-hairline)'
                                  }`,
                                }}
                              >
                                {g}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                      工作目录 (CWD)
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={cwd}
                        onChange={(e) => setCwd(e.target.value)}
                        className="hig-input flex-1 h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                      <button
                        type="button"
                        onClick={() => pickDir(setCwd, cwd)}
                        className="hig-capsule h-8 px-3 text-[12px] inline-flex items-center gap-1.5 cursor-pointer"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        选择
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        执行命令
                      </label>
                      <input
                        value={command}
                        onChange={(e) => setCommand(e.target.value)}
                        placeholder={kind === 'shell' ? '默认系统 Shell' : kind}
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        附加参数
                      </label>
                      <input
                        value={argsText}
                        onChange={(e) => setArgsText(e.target.value)}
                        placeholder="--dangerously-skip-permissions"
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                      启动后自动投喂初始指令（可选）
                    </label>
                    <textarea
                      value={initialPrompt}
                      onChange={(e) => setInitialPrompt(e.target.value)}
                      rows={2}
                      placeholder="留空则直接进入原生交互界面…"
                      className="hig-input w-full p-2.5 rounded-xl text-[12px] resize-none"
                    />
                  </div>
                </div>

                {/* Apple GPU Toggle Rows */}
                <div
                  onClick={() => setInjectComms((v) => !v)}
                  className="p-3.5 rounded-2xl flex items-center justify-between gap-4 cursor-pointer select-none"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="space-y-0.5">
                    <div
                      className="text-[12.5px] font-medium"
                      style={{ color: 'var(--hig-label-primary)' }}
                    >
                      注入零侵入跨会话通信桥（MCP + fleet CLI）
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                      保留原厂子代理与 Harness，允许该 Agent 用原生工具向兄弟会话发消息。
                    </div>
                  </div>
                  <HigSwitch checked={injectComms} onChange={setInjectComms} ariaLabel="通信桥" />
                </div>

                <div
                  onClick={() => setUseProxy((v) => !v)}
                  className="p-3.5 rounded-2xl flex items-center justify-between gap-4 cursor-pointer select-none"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="space-y-0.5">
                    <div
                      className="text-[12.5px] font-medium"
                      style={{ color: 'var(--hig-label-primary)' }}
                    >
                      本次启动携带网络代理（默认直连）
                    </div>
                    <div
                      className="text-[11px] sf-mono"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      {useProxy
                        ? `将注入 ${config.proxy.http_proxy || 'HTTP'} · ${config.proxy.all_proxy || 'SOCKS5'}`
                        : '当前选择：直连（不注入代理环境变量）'}
                    </div>
                  </div>
                  <HigSwitch checked={useProxy} onChange={setUseProxy} ariaLabel="携带代理" />
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    className="hig-capsule h-8 px-4 text-[12px] cursor-pointer"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="hig-primary-btn h-8 px-5 rounded-full text-white text-[12.5px] font-medium cursor-pointer"
                  >
                    立即拉起
                  </button>
                </div>
              </form>
            )}

            {tab === 'fleet' && (
              <div className="space-y-4">
                <div
                  className="p-3.5 rounded-2xl space-y-2.5"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label
                      className="text-[11.5px] font-medium"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      临时覆盖本次拉起的工作目录（留空则按模板目录启动）
                    </label>
                    <button
                      type="button"
                      onClick={() => setFleetUseProxy((v) => !v)}
                      title={`代理地址：${config.proxy.http_proxy || '未配置'}`}
                      className="h-6 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition-all active:scale-[0.96] cursor-pointer shrink-0"
                      style={{
                        background: fleetUseProxy ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                        color: fleetUseProxy ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
                        border: `1px solid ${
                          fleetUseProxy ? 'var(--hig-green-border)' : 'var(--hig-hairline)'
                        }`,
                      }}
                    >
                      <Globe className="w-3 h-3" />
                      {fleetUseProxy ? '本次带代理' : '本次直连'}
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={fleetCwdOverride}
                      onChange={(e) => setFleetCwdOverride(e.target.value)}
                      placeholder="/Users/lynn/work/code/my-project"
                      className="hig-input flex-1 h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                    />
                    <button
                      type="button"
                      onClick={() => pickDir(setFleetCwdOverride, fleetCwdOverride)}
                      className="hig-capsule h-8 px-3 text-[12px] inline-flex items-center gap-1.5 cursor-pointer"
                      style={{ color: 'var(--hig-label-primary)' }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      选择
                    </button>
                  </div>
                </div>

                {/* Saved Fleet Cards */}
                <div className="space-y-2.5">
                  {config.fleets.map((fleet) => {
                    const confirmingDel = confirmDeleteFleetId === fleet.id;
                    return (
                      <div
                        key={fleet.id}
                        className="p-4 rounded-2xl flex items-center justify-between gap-4"
                        style={{
                          background: 'var(--hig-surface)',
                          border: '1px solid var(--hig-hairline)',
                        }}
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className="text-[13.5px] font-semibold tracking-[-0.01em]"
                              style={{ color: 'var(--hig-label-primary)' }}
                            >
                              {fleet.name}
                            </span>
                            <span
                              className="text-[10.5px] sf-mono px-2 py-0 rounded-full"
                              style={{
                                background: 'var(--hig-glass-pill)',
                                color: 'var(--hig-label-secondary)',
                              }}
                            >
                              {fleet.workspace} · {fleet.layout}
                            </span>
                          </div>
                          <p className="text-[12px]" style={{ color: 'var(--hig-label-secondary)' }}>
                            {fleet.description}
                          </p>
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {fleet.members.map((m, i) => {
                              const meta = AGENT_META[m.kind];
                              return (
                                <span
                                  key={i}
                                  className="px-2 py-0.5 rounded-full text-[10.5px] sf-mono font-medium"
                                  style={{ background: meta.tint, color: meta.hex }}
                                >
                                  @{m.name}
                                </span>
                              );
                            })}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={async () => {
                              await onLaunchFleet(
                                fleet,
                                fleetCwdOverride.trim() || undefined,
                                fleetUseProxy
                              );
                              onClose();
                            }}
                            className="hig-primary-btn h-8 px-3.5 rounded-full text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Rocket className="w-3.5 h-3.5" />
                            拉起
                          </button>
                          <button
                            onClick={() => openEditFleetBuilder(fleet)}
                            title="编辑编队模板"
                            className="hig-capsule h-8 w-8 flex items-center justify-center cursor-pointer"
                            style={{ color: 'var(--hig-label-secondary)' }}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => void deleteFleet(fleet.id)}
                            title={confirmingDel ? '再次点击确认删除' : '删除编队模板'}
                            className="h-8 px-2.5 rounded-full flex items-center justify-center text-[11px] font-medium transition-colors cursor-pointer"
                            style={{
                              background: confirmingDel ? 'var(--hig-red)' : 'var(--hig-glass-pill)',
                              color: confirmingDel ? '#ffffff' : 'var(--hig-label-secondary)',
                              border: `1px solid ${
                                confirmingDel ? 'transparent' : 'var(--hig-hairline)'
                              }`,
                            }}
                          >
                            {confirmingDel ? '确认删除' : <Trash2 className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {!builderOpen && (
                  <button
                    onClick={openNewFleetBuilder}
                    className="w-full h-9 rounded-2xl border border-dashed text-[12px] inline-flex items-center justify-center gap-1.5 transition-colors hover:bg-white/[0.03] cursor-pointer"
                    style={{
                      borderColor: 'var(--hig-glass-border)',
                      color: 'var(--hig-blue)',
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    新建自定义编队模板
                  </button>
                )}

                {/* Smooth Disclosure: Create / Edit Fleet Builder */}
                <div className="hig-disclosure" data-open={builderOpen ? 'true' : 'false'}>
                  <div
                    className="p-4 rounded-2xl space-y-3"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-blue-border)',
                    }}
                  >
                    <div
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--hig-blue)' }}
                    >
                      {editingFleetId ? '编辑编队模板' : '新建编队模板'}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        value={newFleetName}
                        onChange={(e) => setNewFleetName(e.target.value)}
                        placeholder="编队名称（必填）"
                        className="hig-input h-8 px-2.5 rounded-lg text-[12px]"
                      />
                      <input
                        value={newFleetWorkspace}
                        onChange={(e) => setNewFleetWorkspace(e.target.value)}
                        placeholder="分组名"
                        className="hig-input h-8 px-2.5 rounded-lg text-[12px]"
                      />
                      <select
                        value={newFleetLayout}
                        onChange={(e) => setNewFleetLayout(e.target.value)}
                        className="hig-input hig-select h-8 px-2 rounded-lg text-[12px]"
                      >
                        <option value="split2">默认双屏</option>
                        <option value="grid4">默认四屏</option>
                        <option value="overview">默认总览</option>
                        <option value="focus">默认单屏</option>
                      </select>
                    </div>
                    <input
                      value={newFleetDesc}
                      onChange={(e) => setNewFleetDesc(e.target.value)}
                      placeholder="编队说明（可选）"
                      className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px]"
                    />

                    <div className="space-y-2">
                      {newFleetMembers.map((m, idx) => (
                        <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                          <select
                            value={m.kind}
                            onChange={(e) => {
                              const next = [...newFleetMembers];
                              next[idx] = { ...m, kind: e.target.value as AgentKind };
                              setNewFleetMembers(next);
                            }}
                            className="hig-input hig-select col-span-2 h-7 px-1.5 rounded-lg text-[11px]"
                          >
                            {KINDS.map((k) => (
                              <option key={k} value={k}>
                                {AGENT_META[k].label}
                              </option>
                            ))}
                          </select>
                          <input
                            value={m.name}
                            onChange={(e) => {
                              const next = [...newFleetMembers];
                              next[idx] = { ...m, name: e.target.value };
                              setNewFleetMembers(next);
                            }}
                            placeholder="会话名"
                            className="hig-input col-span-4 h-7 px-2 rounded-lg text-[11px] sf-mono"
                          />
                          <div className="col-span-5 flex gap-1">
                            <input
                              value={m.cwd}
                              onChange={(e) => {
                                const next = [...newFleetMembers];
                                next[idx] = { ...m, cwd: e.target.value };
                                setNewFleetMembers(next);
                              }}
                              placeholder="目录"
                              className="hig-input flex-1 min-w-0 h-7 px-2 rounded-lg text-[11px] sf-mono"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                pickDir((dir) => {
                                  const next = [...newFleetMembers];
                                  next[idx] = { ...m, cwd: dir };
                                  setNewFleetMembers(next);
                                }, m.cwd)
                              }
                              title="选择成员目录"
                              className="hig-icon-btn w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer"
                              style={{ color: 'var(--hig-label-secondary)' }}
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setNewFleetMembers((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="hig-icon-btn col-span-1 h-7 rounded-lg flex items-center justify-center cursor-pointer"
                            style={{ color: 'var(--hig-label-tertiary)' }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          setNewFleetMembers((prev) => [
                            ...prev,
                            {
                              name: `agent-${prev.length + 1}`,
                              role: '协作者',
                              kind: 'claude',
                              command: null,
                              args: [],
                              cwd: config.default_cwd,
                              env: {},
                              inject_comms: true,
                              initial_prompt: null,
                            },
                          ])
                        }
                        className="text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                        style={{ color: 'var(--hig-blue)' }}
                      >
                        <Plus className="w-3.5 h-3.5" /> 添加成员
                      </button>
                    </div>

                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setBuilderOpen(false);
                          setEditingFleetId(null);
                        }}
                        className="hig-capsule h-7 px-3 text-[11.5px] cursor-pointer"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={!newFleetName.trim() || newFleetMembers.length === 0}
                        onClick={() => void saveFleetBuilder()}
                        className="hig-primary-btn h-7 px-3.5 rounded-full text-white disabled:opacity-40 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Save className="w-3 h-3" /> 保存编队
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tab === 'proxy' && (
              <div className="space-y-4">
                <div
                  className="p-3.5 rounded-2xl space-y-2.5"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div
                        className="text-[13px] font-semibold"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        按需代理配置（默认不自动携带）
                      </div>
                      <div
                        className="text-[11.5px]"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        自动读取系统代理或常见客户端端口，也可任意自定义；每次启动或按预设独立决定是否携带代理。
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={detectingProxy}
                      onClick={() => void handleAutoDetectProxy()}
                      className="hig-capsule h-7 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-45"
                      style={{ color: 'var(--hig-blue)' }}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${detectingProxy ? 'animate-spin' : ''}`} />
                      {detectingProxy ? '探测中…' : '自动探测本机代理'}
                    </button>
                  </div>

                  {/* Common Proxy Client Quick-Fill Presets */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="text-[10.5px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                      常见客户端模板：
                    </span>
                    {[
                      { label: 'Clash Verge (7897)', http: 'http://127.0.0.1:7897', socks: 'socks5://127.0.0.1:7897' },
                      { label: 'Clash (7890)', http: 'http://127.0.0.1:7890', socks: 'socks5://127.0.0.1:7890' },
                      { label: 'Surge (6152/6153)', http: 'http://127.0.0.1:6152', socks: 'socks5://127.0.0.1:6153' },
                      { label: 'V2Ray (10809/10808)', http: 'http://127.0.0.1:10809', socks: 'socks5://127.0.0.1:10808' },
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
                    <div
                      className="text-[11px] font-medium"
                      style={{ color: 'var(--hig-blue)' }}
                    >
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
                      <div className="flex items-center justify-between">
                        <label
                          className="text-[11px] sf-mono"
                          style={{ color: 'var(--hig-label-secondary)' }}
                        >
                          http_proxy / HTTP_PROXY
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setProxyDraft((p) => ({ ...p, https_proxy: p.http_proxy }))
                          }
                          className="text-[10.5px] hover:opacity-80 cursor-pointer"
                          style={{ color: 'var(--hig-blue)' }}
                        >
                          同步到 HTTPS
                        </button>
                      </div>
                      <input
                        value={proxyDraft.http_proxy}
                        onChange={(e) =>
                          setProxyDraft((p) => ({ ...p, http_proxy: e.target.value }))
                        }
                        placeholder="例如 http://127.0.0.1:7890"
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        className="text-[11px] sf-mono"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        https_proxy / HTTPS_PROXY
                      </label>
                      <input
                        value={proxyDraft.https_proxy}
                        onChange={(e) =>
                          setProxyDraft((p) => ({ ...p, https_proxy: e.target.value }))
                        }
                        placeholder="例如 http://127.0.0.1:7890"
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label
                        className="text-[11px] sf-mono"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        all_proxy / ALL_PROXY (SOCKS5)
                      </label>
                      <input
                        value={proxyDraft.all_proxy}
                        onChange={(e) =>
                          setProxyDraft((p) => ({ ...p, all_proxy: e.target.value }))
                        }
                        placeholder="例如 socks5://127.0.0.1:7890"
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        className="text-[11px] sf-mono"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        no_proxy / NO_PROXY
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

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        出口 IP 检测地址（内置 proxycheck）
                      </label>
                      <input
                        value={proxyDraft.check_url}
                        onChange={(e) =>
                          setProxyDraft((p) => ({ ...p, check_url: e.target.value }))
                        }
                        placeholder="https://ipinfo.io/json"
                        className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                    </div>

                    <div
                      onClick={() =>
                        setProxyDraft((p) => ({
                          ...p,
                          auto_check_on_startup: !p.auto_check_on_startup,
                        }))
                      }
                      className="h-8 px-3 rounded-lg flex items-center justify-between gap-2 text-[11.5px] cursor-pointer select-none"
                      style={{
                        background: 'var(--hig-input-bg)',
                        border: '1px solid var(--hig-hairline)',
                        color: 'var(--hig-label-secondary)',
                      }}
                    >
                      <span>启动时自动检测代理出口</span>
                      <HigSwitch
                        checked={proxyDraft.auto_check_on_startup}
                        onChange={(v) =>
                          setProxyDraft((p) => ({ ...p, auto_check_on_startup: v }))
                        }
                      />
                    </div>
                  </div>
                </div>

                {/* Built-in `proxycheck` Live Result Card */}
                <div
                  className="p-4 rounded-2xl space-y-3"
                  style={{
                    background: 'var(--hig-surface)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Globe className="w-4 h-4" style={{ color: 'var(--hig-blue)' }} />
                      <span
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        代理连通性与公网出口检测 (proxycheck)
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={checkingProxy}
                      onClick={() => void onRunProxyCheck({ ...proxyDraft, enabled: true })}
                      className="hig-capsule h-7 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                      style={{ color: 'var(--hig-blue)' }}
                    >
                      {checkingProxy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      {checkingProxy ? '检测中…' : '立即检测'}
                    </button>
                  </div>

                  {proxyCheck ? (
                    proxyCheck.ok ? (
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {[
                            { label: '出口 IP', value: proxyCheck.ip || '-' },
                            {
                              label: '地区',
                              value:
                                [proxyCheck.city, proxyCheck.region, proxyCheck.country]
                                  .filter(Boolean)
                                  .join(', ') || '-',
                            },
                            { label: '延迟', value: `${proxyCheck.latency_ms} ms` },
                            { label: '模式', value: proxyCheck.proxy_enabled ? '代理通道' : '直连' },
                          ].map((item) => (
                            <div
                              key={item.label}
                              className="p-2.5 rounded-xl"
                              style={{
                                background: 'var(--hig-row-hover)',
                                border: '1px solid var(--hig-hairline)',
                              }}
                            >
                              <div
                                className="text-[10.5px]"
                                style={{ color: 'var(--hig-label-tertiary)' }}
                              >
                                {item.label}
                              </div>
                              <div
                                className="mt-0.5 text-[12px] sf-mono font-medium truncate tabular"
                                style={{ color: 'var(--hig-label-primary)' }}
                                title={item.value}
                              >
                                {item.value}
                              </div>
                            </div>
                          ))}
                        </div>
                        {proxyCheck.org && (
                          <div
                            className="text-[11.5px] flex items-center gap-1.5"
                            style={{ color: 'var(--hig-green)' }}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">ISP / Org: {proxyCheck.org}</span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div
                        className="p-3 rounded-xl text-[12px] flex items-start gap-2"
                        style={{
                          background: 'var(--hig-orange-soft)',
                          color: 'var(--hig-orange)',
                        }}
                      >
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <div className="font-medium">
                            代理检测失败 ({proxyCheck.latency_ms} ms)
                          </div>
                          <div className="text-[11.5px] opacity-90 break-all">
                            {proxyCheck.error}
                          </div>
                        </div>
                      </div>
                    )
                  ) : (
                    <div className="text-[12px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                      点击右上角「立即检测」，验证当前配置的代理端口连通性与公网出口位置。
                    </div>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    className="hig-capsule h-8 px-4 text-[12px] cursor-pointer"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveProxyConfig(true)}
                    className="hig-capsule h-8 px-4 text-[12px] font-medium cursor-pointer"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    保存并检测
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await saveProxyConfig(false);
                      onClose();
                    }}
                    className="hig-primary-btn h-8 px-5 rounded-full text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    保存代理配置
                  </button>
                </div>
              </div>
            )}

            {tab === 'presets' && (
              <div className="space-y-4">
                <div
                  className="p-4 rounded-2xl space-y-2.5"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div
                    className="text-[12px] font-semibold"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    本机检测到的原生 Agent CLI
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(availableClis).map(([cli, ok]) => (
                      <span
                        key={cli}
                        className="px-3 py-1 rounded-full text-[11.5px] sf-mono"
                        style={{
                          background: ok ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                          color: ok ? 'var(--hig-green)' : 'var(--hig-label-tertiary)',
                        }}
                      >
                        {cli}: {ok ? '已就绪' : '未检测到'}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Quick-Launch Presets Manager */}
                <div
                  className="p-4 rounded-2xl space-y-2.5"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="text-[12px] font-semibold"
                      style={{ color: 'var(--hig-label-primary)' }}
                    >
                      侧边栏一键预设 ({config.presets.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setAddingPreset((v) => !v)}
                      className="text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                      style={{ color: 'var(--hig-blue)' }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      添加自定义预设
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {config.presets.map((p) => {
                      const pm = AGENT_META[p.kind];
                      const isEditing = editingPresetId === p.id;
                      const proxyOn = Boolean(p.use_proxy);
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
                          <div className="px-3 py-2 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="px-1.5 py-[1px] rounded-md text-[9.5px] sf-mono font-semibold shrink-0"
                                style={{ background: pm.tint, color: pm.hex }}
                              >
                                {pm.short}
                              </span>
                              <span className="text-[12px] font-medium truncate">{p.label}</span>
                              <span
                                className="text-[11px] sf-mono truncate"
                                style={{ color: 'var(--hig-label-tertiary)' }}
                              >
                                {p.command} {p.args.join(' ')}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {/* 1-Click Per-Preset Proxy Toggle */}
                              <button
                                type="button"
                                onClick={() => void togglePresetProxy(p)}
                                title={
                                  proxyOn
                                    ? `点击切换：当前「${p.label}」一键拉起默认携带代理 (${config.proxy.http_proxy || '未配置'})`
                                    : `点击切换：当前「${p.label}」一键拉起默认直连`
                                }
                                className="h-6 px-2.5 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1 transition-all active:scale-[0.96] cursor-pointer"
                                style={{
                                  background: proxyOn
                                    ? 'var(--hig-green-soft)'
                                    : 'var(--hig-glass-pill)',
                                  color: proxyOn
                                    ? 'var(--hig-green)'
                                    : 'var(--hig-label-secondary)',
                                  border: `1px solid ${
                                    proxyOn
                                      ? 'var(--hig-green-border)'
                                      : 'var(--hig-hairline)'
                                  }`,
                                }}
                              >
                                <Globe className="w-3 h-3 shrink-0" />
                                <span>{proxyOn ? '带代理' : '直连'}</span>
                              </button>

                              {/* Edit Preset Button */}
                              <button
                                type="button"
                                onClick={() => startEditPreset(p)}
                                title="编辑预设名称、命令、参数与代理"
                                className="hig-icon-btn w-6 h-6 rounded-md flex items-center justify-center shrink-0 cursor-pointer"
                                style={{
                                  background: isEditing ? 'var(--hig-blue-soft)' : 'transparent',
                                  color: isEditing
                                    ? 'var(--hig-blue)'
                                    : 'var(--hig-label-secondary)',
                                }}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>

                              {config.presets.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => void deletePreset(p.id)}
                                  title="删除此预设"
                                  className="hig-icon-btn w-6 h-6 rounded-md flex items-center justify-center shrink-0 cursor-pointer"
                                  style={{ color: 'var(--hig-label-tertiary)' }}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Inline Preset Editor */}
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
                                    CLI 类型
                                  </label>
                                  <select
                                    value={editPresetKind}
                                    onChange={(e) => setEditPresetKind(e.target.value as AgentKind)}
                                    className="hig-input hig-select w-full h-7 px-2 rounded-lg text-[11.5px]"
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
                                    预设名称
                                  </label>
                                  <input
                                    value={editPresetLabel}
                                    onChange={(e) => setEditPresetLabel(e.target.value)}
                                    placeholder="显示名称"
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
                                    placeholder="claude"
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
                                  默认启动目录（留空则跟随当前目录或全局默认目录）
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
                                  <div className="inline-flex items-center gap-2 text-[11.5px] select-none">
                                    <HigSwitch
                                      checked={editPresetProxy}
                                      onChange={setEditPresetProxy}
                                      ariaLabel="此预设默认携带代理"
                                    />
                                    <span style={{ color: 'var(--hig-label-primary)' }}>
                                      默认携带代理
                                    </span>
                                  </div>
                                  <div className="inline-flex items-center gap-2 text-[11.5px] select-none">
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

                  <div className="hig-disclosure" data-open={addingPreset ? 'true' : 'false'}>
                    <div
                      className="pt-2.5 mt-1 space-y-2"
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
                      <div className="flex items-center justify-between">
                        <div className="inline-flex items-center gap-2 text-[11.5px] select-none">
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

                {/* Terminal Font & Appearance Settings */}
                <div
                  className="p-4 rounded-2xl space-y-3.5"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="text-[12px] font-semibold"
                      style={{ color: 'var(--hig-label-primary)' }}
                    >
                      终端字体与排版（也可用 ⌘+ / ⌘- / ⌘0 随时缩放）
                    </span>
                  </div>

                  {/* Quick Monospace Font Presets */}
                  <div className="space-y-1.5">
                    <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                      常用等宽字体快捷选择
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {FONT_PRESETS.map((fp) => {
                        const active = fontFamily.trim() === fp.value;
                        return (
                          <button
                            key={fp.label}
                            type="button"
                            onClick={() => setFontFamily(fp.value)}
                            className="h-7 px-2.5 rounded-full text-[11.5px] font-medium transition-all active:scale-[0.97] cursor-pointer"
                            style={{
                              fontFamily: fp.value,
                              background: active ? 'var(--hig-blue-soft)' : 'var(--hig-glass-pill)',
                              color: active ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                              border: `1px solid ${
                                active ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                              }`,
                            }}
                          >
                            {fp.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Custom Font Family Input */}
                  <div className="space-y-1">
                    <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                      自定义字体名称（Font Family，支持本机任意已安装字体）
                    </label>
                    <input
                      value={fontFamily}
                      onChange={(e) => setFontFamily(e.target.value)}
                      placeholder='"SF Mono", "JetBrains Mono", Menlo, Consolas, monospace'
                      className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                    />
                  </div>

                  {/* Font Size & Line Height Sliders */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span style={{ color: 'var(--hig-label-secondary)' }}>终端字号</span>
                        <span
                          className="sf-mono tabular font-medium"
                          style={{ color: 'var(--hig-label-primary)' }}
                        >
                          {fontSize} px
                        </span>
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
                        <span
                          className="sf-mono tabular font-medium"
                          style={{ color: 'var(--hig-label-primary)' }}
                        >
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

                  {/* Live Terminal Font Preview */}
                  <div
                    className="p-3 rounded-xl overflow-hidden"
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
                      <span style={{ color: 'var(--hig-green)' }}>lynn@mac</span>{' '}
                      <span style={{ color: 'var(--hig-blue)' }}>~/agent-fleet</span>{' '}
                      <span>% fleet send review-codex "帮我审查鉴权改动"</span>
                    </div>
                    <div style={{ color: 'var(--hig-label-secondary)' }}>
                      ✓ Delivered to @review-codex · 0123456789 != == =&gt; -&gt;
                    </div>
                  </div>
                </div>

                {/* General Directory Preferences */}
                <div
                  className="p-4 rounded-2xl space-y-3"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-hairline)',
                  }}
                >
                  <div className="space-y-1">
                    <label className="text-[11.5px]" style={{ color: 'var(--hig-label-secondary)' }}>
                      默认启动目录
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={defaultCwd}
                        onChange={(e) => setDefaultCwd(e.target.value)}
                        className="hig-input flex-1 h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                      />
                      <button
                        type="button"
                        onClick={() => pickDir(setDefaultCwd, defaultCwd)}
                        className="hig-capsule h-8 px-3 text-[12px] inline-flex items-center gap-1.5 cursor-pointer"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        选择
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    onClick={onClose}
                    className="hig-capsule h-8 px-4 text-[12px] cursor-pointer"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    取消
                  </button>
                  <button
                    onClick={saveSettings}
                    className="hig-primary-btn h-8 px-5 rounded-full text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    保存设置
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
