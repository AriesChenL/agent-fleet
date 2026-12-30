import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Globe,
  Loader2,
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
import {
  AGENT_META,
  type AgentKind,
  type AppConfig,
  type FleetMemberTemplate,
  type FleetTemplate,
  type ProxyCheckResult,
  type ProxyConfig,
  type SpawnSessionRequest,
} from '../types';

interface LaunchModalProps {
  open: boolean;
  initialTab: 'single' | 'fleet' | 'proxy' | 'presets';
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

const KINDS: AgentKind[] = ['claude', 'codex', 'agy', 'gemini', 'shell', 'custom'];

export const LaunchModal: React.FC<LaunchModalProps> = ({
  open,
  initialTab,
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
  const [tab, setTab] = useState<'single' | 'fleet' | 'proxy' | 'presets'>(initialTab);

  // Single agent form
  const [kind, setKind] = useState<AgentKind>('claude');
  const [name, setName] = useState('dev-claude');
  const [role, setRole] = useState('主力开发');
  const [workspace, setWorkspace] = useState('Default');
  const [command, setCommand] = useState('claude');
  const [argsText, setArgsText] = useState('');
  const [cwd, setCwd] = useState(config.default_cwd);
  const [injectComms, setInjectComms] = useState(true);
  const [useProxy, setUseProxy] = useState(false);
  const [initialPrompt, setInitialPrompt] = useState('');

  // Proxy draft form
  const [proxyDraft, setProxyDraft] = useState<ProxyConfig>(config.proxy);

  // Fleet override / creation
  const [fleetCwdOverride, setFleetCwdOverride] = useState('');
  const [fleetUseProxy, setFleetUseProxy] = useState(false);
  const [creatingFleet, setCreatingFleet] = useState(false);
  const [newFleetName, setNewFleetName] = useState('');
  const [newFleetWorkspace, setNewFleetWorkspace] = useState('Project');
  const [newFleetDesc, setNewFleetDesc] = useState('');
  const [newFleetLayout, setNewFleetLayout] = useState('split2');
  const [newFleetMembers, setNewFleetMembers] = useState<FleetMemberTemplate[]>([
    {
      name: 'dev-claude',
      role: '主开发',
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
      role: '审查',
      kind: 'codex',
      command: null,
      args: [],
      cwd: config.default_cwd,
      env: {},
      inject_comms: true,
      initial_prompt: null,
    },
  ]);

  // Settings
  const [defaultCwd, setDefaultCwd] = useState(config.default_cwd);
  const [fontSize, setFontSize] = useState(config.font_size);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setCwd(config.default_cwd);
      setDefaultCwd(config.default_cwd);
      setFontSize(config.font_size);
      setProxyDraft(config.proxy);
      setUseProxy(false);
      setFleetUseProxy(false);
    }
  }, [open, initialTab, config.default_cwd, config.font_size, config.proxy]);

  if (!open) return null;

  const pickDir = async (onPicked: (dir: string) => void, current?: string) => {
    const dir = await fleetApi.pickFolder(current || config.default_cwd);
    if (dir) onPicked(dir);
  };

  const handleKindChange = (k: AgentKind) => {
    setKind(k);
    const defaultCmd = k === 'shell' ? '' : k === 'custom' ? '' : k;
    setCommand(defaultCmd);
    setName(k === 'shell' ? 'shell' : `${k}-agent`);
  };

  const submitSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    const args = argsText.trim().split(/\s+/).filter(Boolean);
    await onSpawnSingle({
      name: name.trim() || `${kind}-agent`,
      workspace: workspace.trim() || 'Default',
      role: role.trim(),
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
    await onSaveConfig({
      ...config,
      proxy: cleaned,
    });
    if (andCheck) {
      await onRunProxyCheck({ ...cleaned, enabled: true });
    }
  };

  const saveNewFleet = async () => {
    if (!newFleetName.trim() || newFleetMembers.length === 0) return;
    const fleet: FleetTemplate = {
      id: `fleet-${Date.now()}`,
      name: newFleetName.trim(),
      description: newFleetDesc.trim() || '自定义多 Agent 原生编队',
      workspace: newFleetWorkspace.trim() || 'Default',
      layout: newFleetLayout,
      members: newFleetMembers,
    };
    await onSaveConfig({
      ...config,
      fleets: [...config.fleets, fleet],
    });
    setCreatingFleet(false);
    setNewFleetName('');
    setNewFleetDesc('');
  };

  const deleteFleet = async (id: string) => {
    await onSaveConfig({
      ...config,
      fleets: config.fleets.filter((f) => f.id !== id),
    });
  };

  const saveSettings = async () => {
    await onSaveConfig({
      ...config,
      default_cwd: defaultCwd.trim() || config.default_cwd,
      font_size: Math.max(10, Math.min(22, Number(fontSize) || 13)),
    });
    onClose();
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-4"
    >
      {/* macOS HIG Sheet Modal */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[660px] max-h-[86vh] rounded-2xl hig-sheet flex flex-col overflow-hidden"
      >
        {/* Header with Apple Segmented Capsule Picker */}
        <div
          className="h-14 px-5 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          <div
            className="flex items-center rounded-full p-0.5"
            style={{
              background: 'var(--hig-glass-pill)',
              border: '1px solid var(--hig-hairline)',
            }}
          >
            {(
              [
                { id: 'single', label: '新建 Agent', icon: Terminal },
                { id: 'fleet', label: '一键编队', icon: Rocket },
                { id: 'proxy', label: '网络代理', icon: Globe },
                { id: 'presets', label: '偏好设置', icon: SlidersHorizontal },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className="px-3.5 py-1.5 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer"
                  style={{
                    background: active ? 'var(--hig-surface-elevated)' : 'transparent',
                    color: active ? 'var(--hig-label-primary)' : 'var(--hig-label-secondary)',
                    boxShadow: active ? '0 1px 4px rgba(0,0,0,0.22)' : 'none',
                  }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>
          <button
            onClick={onClose}
            className="hig-capsule w-7 h-7 flex items-center justify-center cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Sheet Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {tab === 'single' && (
            <form onSubmit={submitSingle} className="space-y-4">
              {/* Native CLI Picker */}
              <div className="space-y-1.5">
                <label className="text-[11.5px] font-medium" style={{ color: 'var(--hig-label-secondary)' }}>
                  原生 CLI 类型
                </label>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                  {KINDS.map((k) => {
                    const meta = AGENT_META[k];
                    const active = kind === k;
                    return (
                      <button
                        type="button"
                        key={k}
                        onClick={() => handleKindChange(k)}
                        className="py-2 px-2 rounded-xl text-[12px] font-medium transition-all cursor-pointer"
                        style={{
                          background: active ? meta.tint : 'var(--hig-glass-pill)',
                          color: active ? meta.hex : 'var(--hig-label-secondary)',
                          border: `1px solid ${active ? meta.hex : 'var(--hig-hairline)'}`,
                        }}
                      >
                        {meta.label.split(' ')[0]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Inset Grouped Form Section */}
              <div
                className="p-3.5 rounded-2xl space-y-3"
                style={{
                  background: 'var(--hig-row-hover)',
                  border: '1px solid var(--hig-hairline)',
                }}
              >
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                      角色标签
                    </label>
                    <input
                      value={role}
                      onChange={(e) => setRole(e.target.value)}
                      placeholder="后端 / 审查 / 调研"
                      className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                      工作区分组
                    </label>
                    <input
                      value={workspace}
                      onChange={(e) => setWorkspace(e.target.value)}
                      placeholder="Default"
                      className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px]"
                    />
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

              {/* Apple Settings Toggle Row: Native Comms Bridge */}
              <div
                onClick={() => setInjectComms((v) => !v)}
                className="p-3.5 rounded-2xl flex items-center justify-between gap-4 cursor-pointer select-none"
                style={{
                  background: 'var(--hig-row-hover)',
                  border: '1px solid var(--hig-hairline)',
                }}
              >
                <div className="space-y-0.5">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--hig-label-primary)' }}>
                    注入零侵入跨会话通信桥（MCP + fleet CLI）
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                    保留原厂子代理与 Harness，允许该 Agent 用原生工具向兄弟会话发消息。
                  </div>
                </div>
                <div
                  className="w-10 h-6 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                  style={{
                    background: injectComms ? 'var(--hig-green)' : 'var(--hig-glass-pill-hover)',
                    justifyContent: injectComms ? 'flex-end' : 'flex-start',
                  }}
                >
                  <div className="w-5 h-5 rounded-full bg-white shadow-sm" />
                </div>
              </div>

              {/* Apple Settings Toggle Row: Session Proxy (Default OFF) */}
              <div
                onClick={() => setUseProxy((v) => !v)}
                className="p-3.5 rounded-2xl flex items-center justify-between gap-4 cursor-pointer select-none"
                style={{
                  background: 'var(--hig-row-hover)',
                  border: '1px solid var(--hig-hairline)',
                }}
              >
                <div className="space-y-0.5">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--hig-label-primary)' }}>
                    本次启动携带网络代理（默认不携带）
                  </div>
                  <div className="text-[11px] sf-mono" style={{ color: 'var(--hig-label-secondary)' }}>
                    {useProxy
                      ? `将注入 ${config.proxy.http_proxy || 'HTTP'} · ${config.proxy.all_proxy || 'SOCKS5'}`
                      : '当前选择：直连（不注入代理环境变量）'}
                  </div>
                </div>
                <div
                  className="w-10 h-6 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                  style={{
                    background: useProxy ? 'var(--hig-green)' : 'var(--hig-glass-pill-hover)',
                    justifyContent: useProxy ? 'flex-end' : 'flex-start',
                  }}
                >
                  <div className="w-5 h-5 rounded-full bg-white shadow-sm" />
                </div>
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
                  className="h-8 px-5 rounded-full text-white text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
                  style={{ background: 'var(--hig-blue)' }}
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
                  <label className="text-[11.5px] font-medium" style={{ color: 'var(--hig-label-secondary)' }}>
                    临时覆盖本次拉起的工作目录（留空则按模板目录启动）
                  </label>
                  <button
                    type="button"
                    onClick={() => setFleetUseProxy((v) => !v)}
                    className="h-6 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
                    style={{
                      background: fleetUseProxy ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                      color: fleetUseProxy ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
                      border: `1px solid ${
                        fleetUseProxy ? 'rgba(48, 209, 88, 0.35)' : 'var(--hig-hairline)'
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

              <div className="space-y-2.5">
                {config.fleets.map((fleet) => (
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
                        className="h-8 px-3.5 rounded-full text-white text-[12px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
                        style={{ background: 'var(--hig-blue)' }}
                      >
                        <Rocket className="w-3.5 h-3.5" />
                        拉起
                      </button>
                      <button
                        onClick={() => deleteFleet(fleet.id)}
                        title="删除编队模板"
                        className="hig-capsule h-8 w-8 flex items-center justify-center cursor-pointer"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {!creatingFleet ? (
                <button
                  onClick={() => setCreatingFleet(true)}
                  className="w-full h-9 rounded-2xl border border-dashed text-[12px] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  style={{
                    borderColor: 'var(--hig-glass-border)',
                    color: 'var(--hig-blue)',
                  }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建自定义编队模板
                </button>
              ) : (
                <div
                  className="p-4 rounded-2xl space-y-3"
                  style={{
                    background: 'var(--hig-row-hover)',
                    border: '1px solid var(--hig-blue-border)',
                  }}
                >
                  <div className="text-[12.5px] font-semibold" style={{ color: 'var(--hig-blue)' }}>
                    新建编队模板
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      value={newFleetName}
                      onChange={(e) => setNewFleetName(e.target.value)}
                      placeholder="编队名称"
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
                      className="hig-input h-8 px-2 rounded-lg text-[12px]"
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
                          className="hig-input col-span-2 h-7 px-1.5 rounded-lg text-[11px]"
                        >
                          {KINDS.map((k) => (
                            <option key={k} value={k}>
                              {k}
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
                          className="hig-input col-span-3 h-7 px-2 rounded-lg text-[11px] sf-mono"
                        />
                        <input
                          value={m.role}
                          onChange={(e) => {
                            const next = [...newFleetMembers];
                            next[idx] = { ...m, role: e.target.value };
                            setNewFleetMembers(next);
                          }}
                          placeholder="角色"
                          className="hig-input col-span-2 h-7 px-2 rounded-lg text-[11px]"
                        />
                        <input
                          value={m.cwd}
                          onChange={(e) => {
                            const next = [...newFleetMembers];
                            next[idx] = { ...m, cwd: e.target.value };
                            setNewFleetMembers(next);
                          }}
                          placeholder="目录"
                          className="hig-input col-span-4 h-7 px-2 rounded-lg text-[11px] sf-mono"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setNewFleetMembers((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="col-span-1 h-7 rounded-lg flex items-center justify-center cursor-pointer"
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
                      onClick={() => setCreatingFleet(false)}
                      className="hig-capsule h-7 px-3 text-[11.5px] cursor-pointer"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={saveNewFleet}
                      className="h-7 px-3.5 rounded-full text-white text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                      style={{ background: 'var(--hig-blue)' }}
                    >
                      <Save className="w-3 h-3" /> 保存编队
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'proxy' && (
            <div className="space-y-4">
              {/* Info Banner */}
              <div
                className="p-3.5 rounded-2xl space-y-0.5"
                style={{
                  background: 'var(--hig-row-hover)',
                  border: '1px solid var(--hig-hairline)',
                }}
              >
                <div className="text-[13px] font-semibold" style={{ color: 'var(--hig-label-primary)' }}>
                  按需代理配置（默认不自动携带）
                </div>
                <div className="text-[11.5px]" style={{ color: 'var(--hig-label-secondary)' }}>
                  这里保存你的代理端口；每次打开终端、一键拉起预设或启动编队时，由你自主选择「直连」或「携带代理」。
                </div>
              </div>

              {/* Proxy Endpoints Inset Group */}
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
                      <label className="text-[11px] sf-mono" style={{ color: 'var(--hig-label-secondary)' }}>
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
                      placeholder="http://127.0.0.1:7001"
                      className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] sf-mono" style={{ color: 'var(--hig-label-secondary)' }}>
                      https_proxy / HTTPS_PROXY
                    </label>
                    <input
                      value={proxyDraft.https_proxy}
                      onChange={(e) =>
                        setProxyDraft((p) => ({ ...p, https_proxy: e.target.value }))
                      }
                      placeholder="http://127.0.0.1:7001"
                      className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] sf-mono" style={{ color: 'var(--hig-label-secondary)' }}>
                      all_proxy / ALL_PROXY (SOCKS5)
                    </label>
                    <input
                      value={proxyDraft.all_proxy}
                      onChange={(e) =>
                        setProxyDraft((p) => ({ ...p, all_proxy: e.target.value }))
                      }
                      placeholder="socks5://127.0.0.1:7002"
                      className="hig-input w-full h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] sf-mono" style={{ color: 'var(--hig-label-secondary)' }}>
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

                  <label
                    className="h-8 px-3 rounded-lg flex items-center justify-between gap-2 text-[11.5px] cursor-pointer select-none"
                    style={{
                      background: 'var(--hig-input-bg)',
                      border: '1px solid var(--hig-hairline)',
                      color: 'var(--hig-label-secondary)',
                    }}
                  >
                    <span>启动时自动检测出口 IP</span>
                    <input
                      type="checkbox"
                      checked={proxyDraft.auto_check_on_startup}
                      onChange={(e) =>
                        setProxyDraft((p) => ({
                          ...p,
                          auto_check_on_startup: e.target.checked,
                        }))
                      }
                    />
                  </label>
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
                    <span className="text-[12.5px] font-semibold" style={{ color: 'var(--hig-label-primary)' }}>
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
                        <div className="font-medium">代理检测失败 ({proxyCheck.latency_ms} ms)</div>
                        <div className="text-[11.5px] opacity-90 break-all">{proxyCheck.error}</div>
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
                  onClick={async () => {
                    await saveProxyConfig(true);
                  }}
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
                  className="h-8 px-5 rounded-full text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
                  style={{ background: 'var(--hig-blue)' }}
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
                <div className="text-[12px] font-semibold" style={{ color: 'var(--hig-label-primary)' }}>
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

                <div className="space-y-1">
                  <label className="text-[11.5px]" style={{ color: 'var(--hig-label-secondary)' }}>
                    终端字号 (px)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={22}
                    value={fontSize}
                    onChange={(e) => setFontSize(Number(e.target.value))}
                    className="hig-input w-28 h-8 px-2.5 rounded-lg text-[12px] sf-mono"
                  />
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
                  className="h-8 px-5 rounded-full text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
                  style={{ background: 'var(--hig-blue)' }}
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
  );
};
