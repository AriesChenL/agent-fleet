import React, { useEffect, useState } from 'react';
import {
  FolderOpen,
  Globe,
  Pencil,
  Plus,
  Rocket,
  Save,
  Settings,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { fleetApi } from '../api';
import { usePresence } from '../hooks/usePresence';
import {
  AGENT_META,
  type AgentKind,
  type AppConfig,
  type FleetMemberTemplate,
  type FleetTemplate,
  type ShellProfile,
  type SpawnSessionRequest,
} from '../types';
import { HigSegmentedControl, HigSwitch } from './HigControls';
import { AgentIcon } from './AgentIcon';
import type { SettingsSection } from './SettingsModal';

interface LaunchModalProps {
  open: boolean;
  initialTab: 'single' | 'fleet';
  defaultWorkspace: string;
  config: AppConfig;
  availableShells: ShellProfile[];
  onClose: () => void;
  onOpenSettings: (section?: SettingsSection) => void;
  onSpawnSingle: (req: SpawnSessionRequest) => Promise<void>;
  onLaunchFleet: (fleet: FleetTemplate, cwdOverride?: string, useProxy?: boolean) => Promise<void>;
  onSaveConfig: (cfg: AppConfig) => Promise<void>;
}

const KINDS: AgentKind[] = ['claude', 'codex', 'agy', 'shell'];

export const LaunchModal: React.FC<LaunchModalProps> = ({
  open,
  initialTab,
  defaultWorkspace,
  config,
  availableShells,
  onClose,
  onOpenSettings,
  onSpawnSingle,
  onLaunchFleet,
  onSaveConfig,
}) => {
  const { mounted, state } = usePresence(open, 220);
  const [tab, setTab] = useState<'single' | 'fleet'>(initialTab);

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

  // Fleet override / builder (supports both Create & Edit)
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

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setWorkspace(defaultWorkspace || 'Default');
      const matched = config.presets.find((p) => p.kind === kind);
      setCwd(matched?.default_cwd || config.default_cwd);
      setUseProxy(Boolean(matched?.use_proxy));
      if (kind === 'shell') {
        const defSh =
          availableShells.find(
            (s) =>
              config.default_shell &&
              (s.id.toLowerCase() === config.default_shell.toLowerCase() ||
                s.program.toLowerCase() === config.default_shell.toLowerCase())
          ) ?? availableShells[0];
        if (defSh) {
          setCommand(defSh.program);
          setArgsText(defSh.args.join(' '));
          setName(defSh.id);
        }
      }
      setFleetUseProxy(false);
      setConfirmDeleteFleetId(null);
    }
  }, [
    open,
    initialTab,
    defaultWorkspace,
    config.default_cwd,
    config.default_shell,
    config.presets,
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
    if (k === 'shell') {
      const defSh =
        availableShells.find(
          (s) =>
            config.default_shell &&
            (s.id.toLowerCase() === config.default_shell.toLowerCase() ||
              s.program.toLowerCase() === config.default_shell.toLowerCase())
        ) ?? availableShells[0];
      setCommand(defSh?.program ?? matched?.command ?? '');
      setArgsText(defSh?.args?.join(' ') ?? matched?.args?.join(' ') ?? '');
      setName(defSh?.id ?? 'shell');
    } else {
      const defaultCmd = matched?.command ?? (k === 'custom' ? '' : k);
      setCommand(defaultCmd);
      setArgsText(matched?.args?.join(' ') ?? '');
      setName(`${k}-agent`);
    }
    setUseProxy(Boolean(matched?.use_proxy));
    setInjectComms(matched?.inject_comms ?? true);
    setCwd(matched?.default_cwd || config.default_cwd);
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

  return (
    <div
      data-state={state}
      onClick={onClose}
      className="hig-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        data-state={state}
        onClick={(e) => e.stopPropagation()}
        className="hig-modal-sheet w-full max-w-[660px] max-h-[86vh] rounded-2xl hig-sheet flex flex-col overflow-hidden"
      >
        {/* Clean Launcher Header (Single Agent | Fleet only) */}
        <div
          className="h-14 px-5 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          <HigSegmentedControl<'single' | 'fleet'>
            value={tab}
            onChange={setTab}
            options={[
              { value: 'single', label: '新建 Agent', icon: <Terminal className="w-3.5 h-3.5" /> },
              { value: 'fleet', label: '一键编队', icon: <Rocket className="w-3.5 h-3.5" /> },
            ]}
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenSettings('general')}
              title="前往统一设置中心（默认目录、浏览器存储、预设、代理）"
              className="hig-capsule h-7 px-2.5 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <Settings className="w-3 h-3" />
              <span>全局设置</span>
            </button>
            <button
              onClick={onClose}
              title="关闭 (ESC)"
              className="hig-capsule w-7 h-7 flex items-center justify-center cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Body */}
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
                          className="py-2 px-2 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-all active:scale-[0.97] cursor-pointer"
                          style={{
                            background: active ? meta.tint : 'var(--hig-glass-pill)',
                            color: active ? meta.hex : 'var(--hig-label-secondary)',
                            border: `1px solid ${active ? meta.hex : 'var(--hig-hairline)'}`,
                          }}
                        >
                          <AgentIcon kind={k} size={15} />
                          <span>{meta.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {kind === 'shell' && availableShells.length > 0 && (
                  <div className="space-y-1.5">
                    <label
                      className="text-[11.5px] font-medium"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      选择本机终端（Shell）
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {availableShells.map((sh) => {
                        const selected =
                          command.trim().toLowerCase() === sh.program.toLowerCase() ||
                          command.trim().toLowerCase() === sh.id.toLowerCase();
                        return (
                          <button
                            key={sh.id}
                            type="button"
                            onClick={() => {
                              setCommand(sh.program);
                              setArgsText(sh.args.join(' '));
                              setName(sh.id);
                            }}
                            className="h-7 px-2.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-all active:scale-[0.97] cursor-pointer"
                            style={{
                              background: selected
                                ? 'var(--hig-blue-soft)'
                                : 'var(--hig-glass-pill)',
                              color: selected ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                              border: `1px solid ${
                                selected ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                              }`,
                            }}
                          >
                            <span className="text-[9.5px] sf-mono font-semibold opacity-80">
                              {sh.short}
                            </span>
                            <span>{sh.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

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
                    <div className="flex items-center justify-between">
                      <label className="text-[11px]" style={{ color: 'var(--hig-label-secondary)' }}>
                        工作目录 (CWD)
                      </label>
                      <button
                        type="button"
                        onClick={() => onOpenSettings('general')}
                        className="text-[10.5px] hover:underline cursor-pointer"
                        style={{ color: 'var(--hig-blue)' }}
                      >
                        修改默认启动目录
                      </button>
                    </div>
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

                {/* Toggle Rows */}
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
                      placeholder={config.default_cwd}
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
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] sf-mono font-medium"
                                  style={{ background: meta.tint, color: meta.hex }}
                                >
                                  <AgentIcon kind={m.kind} size={11} />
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

                {/* Create / Edit Fleet Builder */}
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
          </div>
        </div>
      </div>
    </div>
  );
};
