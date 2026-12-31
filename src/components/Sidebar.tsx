import React, { useEffect, useMemo, useState } from 'react';
import {
  AlignJustify,
  Bell,
  Check,
  ChevronRight,
  Columns2,
  GitBranch,
  Globe,
  LayoutList,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { AGENT_META, type AgentPreset, type ProxyConfig, type SessionInfo, type SessionStatus } from '../types';

interface SidebarProps {
  open: boolean;
  sessions: SessionInfo[];
  activeSessionId: string | null;
  visibleSessionIds: string[];
  presets: AgentPreset[];
  proxy: ProxyConfig;
  availableClis: Record<string, boolean>;
  onSelectSession: (id: string) => void;
  onPinToSplit: (id: string) => void;
  onCloseSession: (id: string) => void;
  onCloseExitedSessions: () => void;
  onRelaunchSession: (id: string) => void;
  onRenameSession: (
    id: string,
    payload: { name?: string; role?: string; workspace?: string }
  ) => void;
  onDismissAttention: (id: string) => void;
  onQuickLaunchPreset: (preset: AgentPreset, useProxy: boolean) => void;
  onOpenLauncher: (tab: 'single' | 'fleet' | 'proxy' | 'presets') => void;
  onRefocusTerminal: () => void;
}

function statusColor(status: SessionStatus): string {
  switch (status) {
    case 'running':
      return 'var(--hig-blue)';
    case 'needs_attention':
      return 'var(--hig-orange)';
    case 'idle':
      return 'var(--hig-green)';
    case 'starting':
      return 'var(--hig-gray)';
    case 'exited':
      return 'var(--hig-red)';
  }
}

function statusLabel(status: SessionStatus): string {
  switch (status) {
    case 'running':
      return '运行中';
    case 'needs_attention':
      return '待确认';
    case 'idle':
      return '空闲';
    case 'starting':
      return '启动中';
    case 'exited':
      return '已退出';
  }
}

function basename(p: string) {
  const clean = p.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
  sessions,
  activeSessionId,
  visibleSessionIds,
  presets,
  proxy,
  availableClis,
  onSelectSession,
  onPinToSplit,
  onCloseSession,
  onCloseExitedSessions,
  onRelaunchSession,
  onRenameSession,
  onDismissAttention,
  onQuickLaunchPreset,
  onOpenLauncher,
  onRefocusTerminal,
}) => {
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [compact, setCompact] = useState(false);
  const [launchWithProxy, setLaunchWithProxy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editWorkspace, setEditWorkspace] = useState('');
  const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmCloseId) return;
    const t = window.setTimeout(() => setConfirmCloseId(null), 3000);
    return () => window.clearTimeout(t);
  }, [confirmCloseId]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.role.toLowerCase().includes(q) ||
        s.workspace.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        (s.git_branch ?? '').toLowerCase().includes(q) ||
        s.kind.toLowerCase().includes(q) ||
        s.last_preview.toLowerCase().includes(q)
    );
  }, [sessions, filter]);

  const attentionList = useMemo(
    () => filtered.filter((s) => s.status === 'needs_attention' || s.unread_count > 0),
    [filtered]
  );

  const exitedCount = useMemo(
    () => sessions.filter((s) => s.status === 'exited').length,
    [sessions]
  );

  const grouped = useMemo(() => {
    const map = new Map<string, SessionInfo[]>();
    for (const s of filtered) {
      const ws = s.workspace || 'Default';
      const arr = map.get(ws) ?? [];
      arr.push(s);
      map.set(ws, arr);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const indexMap = useMemo(() => {
    const map = new Map<string, number>();
    sessions.forEach((s, idx) => map.set(s.id, idx + 1));
    return map;
  }, [sessions]);

  const visibleSlotMap = useMemo(() => {
    const map = new Map<string, number>();
    if (visibleSessionIds.length > 1) {
      visibleSessionIds.forEach((id, idx) => map.set(id, idx + 1));
    }
    return map;
  }, [visibleSessionIds]);

  const startEdit = (s: SessionInfo, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(s.id);
    setEditName(s.name);
    setEditRole(s.role);
    setEditWorkspace(s.workspace);
  };

  const cancelEdit = () => {
    setEditingId(null);
    onRefocusTerminal();
  };

  const commitEdit = () => {
    if (!editingId) return;
    onRenameSession(editingId, {
      name: editName,
      role: editRole,
      workspace: editWorkspace,
    });
    setEditingId(null);
    onRefocusTerminal();
  };

  const handleCloseClick = (s: SessionInfo, e: React.MouseEvent) => {
    e.stopPropagation();
    if (s.status === 'exited' || e.shiftKey || confirmCloseId === s.id) {
      setConfirmCloseId(null);
      onCloseSession(s.id);
    } else {
      setConfirmCloseId(s.id);
    }
  };

  const renderRow = (s: SessionInfo) => {
    const meta = AGENT_META[s.kind];
    const isActive = s.id === activeSessionId;
    const slotNum = visibleSlotMap.get(s.id);
    const num = indexMap.get(s.id);
    const isEditing = editingId === s.id;
    const confirmingClose = confirmCloseId === s.id;

    if (isEditing) {
      return (
        <div
          key={s.id}
          className="p-2.5 rounded-xl space-y-2"
          style={{
            background: 'var(--hig-surface-elevated)',
            border: '1px solid var(--hig-blue-border)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            autoFocus
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            placeholder="会话名 (如 backend-claude)"
            className="hig-input w-full h-7 px-2.5 text-xs rounded-lg sf-mono"
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitEdit();
              if (e.key === 'Escape') cancelEdit();
            }}
          />
          <div className="flex gap-1.5">
            <input
              value={editRole}
              onChange={(e) => setEditRole(e.target.value)}
              placeholder="角色"
              className="hig-input w-1/2 h-7 px-2 text-[11px] rounded-lg"
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitEdit();
                if (e.key === 'Escape') cancelEdit();
              }}
            />
            <input
              value={editWorkspace}
              onChange={(e) => setEditWorkspace(e.target.value)}
              placeholder="分组"
              className="hig-input w-1/2 h-7 px-2 text-[11px] rounded-lg"
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitEdit();
                if (e.key === 'Escape') cancelEdit();
              }}
            />
          </div>
          <div className="flex justify-end gap-1.5">
            <button
              onClick={cancelEdit}
              className="px-2.5 py-1 text-[11px] rounded-full cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              取消
            </button>
            <button
              onClick={commitEdit}
              className="hig-primary-btn px-3 py-1 text-[11px] rounded-full text-white font-medium cursor-pointer"
            >
              保存
            </button>
          </div>
        </div>
      );
    }

    const dotAnim =
      s.status === 'running'
        ? 'hig-dot-running'
        : s.status === 'needs_attention'
        ? 'hig-dot-attention'
        : '';

    return (
      <div
        key={s.id}
        onClick={() => onSelectSession(s.id)}
        className={`hig-sidebar-row group relative px-2.5 rounded-xl cursor-pointer ${
          compact ? 'py-1.5' : 'py-2'
        }`}
        style={{
          background: isActive
            ? 'var(--hig-blue-soft)'
            : s.status === 'needs_attention'
            ? 'var(--hig-orange-soft)'
            : slotNum
            ? 'var(--hig-row-hover)'
            : undefined,
          border: `1px solid ${
            isActive
              ? 'var(--hig-blue-border)'
              : s.status === 'needs_attention'
              ? 'var(--hig-orange-border)'
              : slotNum
              ? 'var(--hig-hairline)'
              : 'transparent'
          }`,
        }}
      >
        {/* Row 1: Status Halo + CLI Pill + Session Name + Slot/Badge/Actions */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${dotAnim}`}
              style={{ background: statusColor(s.status) }}
              title={statusLabel(s.status)}
            />
            <span
              className="px-1.5 py-[1px] rounded-md text-[9.5px] sf-mono font-semibold shrink-0"
              style={{ background: meta.tint, color: meta.hex }}
            >
              {meta.short}
            </span>
            <span
              className="text-[12.5px] font-medium truncate tracking-[-0.01em]"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              {s.name}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {slotNum && !confirmingClose && (
              <span
                className="px-1 py-0 rounded text-[9px] sf-mono font-semibold group-hover:hidden"
                style={{
                  background: 'var(--hig-blue-soft)',
                  color: 'var(--hig-blue)',
                }}
                title={`当前显示在分屏槽位 P${slotNum}`}
              >
                P{slotNum}
              </span>
            )}
            {s.unread_count > 0 && !confirmingClose && (
              <span
                className="px-1.5 rounded-full text-[10px] font-semibold text-white tabular"
                style={{ background: 'var(--hig-blue)' }}
              >
                {s.unread_count}
              </span>
            )}
            {num && num <= 9 && !confirmingClose && (
              <span
                className="text-[10.5px] sf-mono tabular group-hover:hidden"
                style={{ color: 'var(--hig-label-tertiary)' }}
              >
                {num}
              </span>
            )}

            {confirmingClose ? (
              <button
                onClick={(e) => handleCloseClick(s, e)}
                className="px-2 py-0.5 rounded-full text-[10px] font-semibold text-white cursor-pointer"
                style={{ background: 'var(--hig-red)' }}
              >
                确认关闭
              </button>
            ) : (
              <div className="opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity duration-150 flex items-center gap-0.5">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onPinToSplit(s.id);
                  }}
                  title="加入分屏"
                  className="hig-icon-btn p-1 rounded-md cursor-pointer"
                  style={{ color: 'var(--hig-label-secondary)' }}
                >
                  <Columns2 className="w-3 h-3" />
                </button>
                <button
                  onClick={(e) => startEdit(s, e)}
                  title="重命名 / 角色 / 分组"
                  className="hig-icon-btn p-1 rounded-md cursor-pointer"
                  style={{ color: 'var(--hig-label-secondary)' }}
                >
                  <Pencil className="w-3 h-3" />
                </button>
                {s.status === 'exited' && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onRelaunchSession(s.id);
                    }}
                    title="重启会话"
                    className="hig-icon-btn p-1 rounded-md cursor-pointer"
                    style={{ color: 'var(--hig-green)' }}
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
                <button
                  onClick={(e) => handleCloseClick(s, e)}
                  title={s.status === 'exited' ? '关闭会话' : '关闭会话（点击两次确认，Shift+点击直接关闭）'}
                  className="hig-icon-btn p-1 rounded-md cursor-pointer"
                  style={{ color: 'var(--hig-label-secondary)' }}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Row 2: Role + Folder + Git Branch + Proxy dot */}
        {!compact && (
          <div
            className="mt-1 pl-3.5 flex items-center gap-1.5 text-[11px] min-w-0"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            {s.role && <span className="truncate max-w-[78px] shrink-0">{s.role}</span>}
            {s.role && <span className="opacity-40">·</span>}
            <span className="sf-mono text-[10.5px] truncate" title={s.cwd}>
              {basename(s.cwd)}
            </span>
            {s.git_branch && (
              <span
                className="inline-flex items-center gap-0.5 sf-mono text-[10px] px-1.5 py-0 rounded-full truncate max-w-[82px] shrink-0"
                style={{
                  background: 'var(--hig-green-soft)',
                  color: 'var(--hig-green)',
                }}
              >
                <GitBranch className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate">{s.git_branch}</span>
              </span>
            )}
            {s.proxy_enabled && (
              <Globe
                className="w-2.5 h-2.5 shrink-0"
                style={{ color: 'var(--hig-green)' }}
              />
            )}
          </div>
        )}

        {/* Row 3: Attention Reason (with 1-click dismiss) OR Quiet 1-line Preview */}
        {s.attention_reason ? (
          <div
            className="mt-1 pl-3.5 text-[11px] font-medium flex items-center justify-between gap-1"
            style={{ color: 'var(--hig-orange)' }}
          >
            <span className="flex items-center gap-1 truncate">
              <Bell className="w-3 h-3 shrink-0" />
              <span className="truncate">{s.attention_reason}</span>
            </span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDismissAttention(s.id);
              }}
              title="忽略此提醒"
              className="hig-icon-btn px-1 py-0 rounded text-[10px] shrink-0 cursor-pointer"
              style={{ color: 'var(--hig-orange)' }}
            >
              <Check className="w-3 h-3" />
            </button>
          </div>
        ) : !compact ? (
          <div
            className="mt-0.5 pl-3.5 text-[10.5px] sf-mono truncate"
            style={{ color: 'var(--hig-label-tertiary)' }}
          >
            {s.last_preview || statusLabel(s.status)}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <aside
      data-state={open ? 'open' : 'closed'}
      aria-hidden={!open}
      className="hig-sidebar-shell shrink-0"
    >
      <div className="hig-sidebar-inner hig-glass rounded-2xl flex flex-col overflow-hidden select-none">
        {/* Search + Compact Density Toggle */}
        <div
          className="p-2.5 flex items-center gap-1.5"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          <div className="relative flex-1">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--hig-label-tertiary)' }}
            />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="过滤会话、角色或分支"
              className="hig-input w-full h-7 pl-8 pr-6 rounded-lg text-[12px]"
            />
            {filter && (
              <button
                onClick={() => setFilter('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
                style={{ color: 'var(--hig-label-tertiary)' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            onClick={() => setCompact((v) => !v)}
            title={compact ? '切换为标准卡片视图' : '切换为紧凑列表（适合 10+ 窗口）'}
            className="hig-icon-btn w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer"
            style={{
              background: compact ? 'var(--hig-blue-soft)' : 'transparent',
              color: compact ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
            }}
          >
            {compact ? <LayoutList className="w-3.5 h-3.5" /> : <AlignJustify className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Compact Attention Strip (Non-duplicating quick jump pills!) */}
        {attentionList.length > 0 && (
          <div
            className="px-2.5 py-2 space-y-1.5"
            style={{
              borderBottom: '1px solid var(--hig-hairline)',
              background: 'var(--hig-orange-soft)',
            }}
          >
            <div
              className="flex items-center justify-between text-[10.5px] font-semibold"
              style={{ color: 'var(--hig-orange)' }}
            >
              <span className="flex items-center gap-1">
                <Bell className="w-3 h-3" />
                待处理队列 ({attentionList.length})
              </span>
            </div>
            <div className="flex flex-wrap gap-1">
              {attentionList.map((s) => (
                <button
                  key={`att-${s.id}`}
                  onClick={() => onSelectSession(s.id)}
                  className="px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 max-w-full transition-opacity hover:opacity-85 cursor-pointer"
                  style={{
                    background: 'var(--hig-surface-elevated)',
                    color: 'var(--hig-label-primary)',
                    border: '1px solid var(--hig-orange-border)',
                  }}
                >
                  <span className="truncate max-w-[120px]">{s.name}</span>
                  {s.unread_count > 0 && (
                    <span
                      className="text-[9.5px] sf-mono font-semibold"
                      style={{ color: 'var(--hig-blue)' }}
                    >
                      +{s.unread_count}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Hierarchical Workspace Groups (Smooth Disclosure!) */}
        <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-3">
          {grouped.length === 0 ? (
            <div
              className="px-4 py-10 text-center text-[12px] flex flex-col items-center gap-2.5"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <div
                className="w-10 h-10 rounded-2xl flex items-center justify-center"
                style={{
                  background: 'var(--hig-glass-pill)',
                  border: '1px solid var(--hig-hairline)',
                }}
              >
                <Terminal className="w-4 h-4 opacity-70" />
              </div>
              <div className="space-y-0.5">
                <div>{sessions.length === 0 ? '暂无活跃 Agent' : '无匹配会话'}</div>
                <div className="text-[11px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                  点击下方预设或按 ⌘T 启动终端
                </div>
              </div>
            </div>
          ) : (
            grouped.map(([ws, items]) => {
              const isCollapsed = !!collapsed[ws];
              const hasHiddenAttention =
                isCollapsed &&
                items.some((s) => s.status === 'needs_attention' || s.unread_count > 0);
              return (
                <div key={ws}>
                  <button
                    onClick={() => setCollapsed((prev) => ({ ...prev, [ws]: !prev[ws] }))}
                    className="w-full px-2 py-1 flex items-center justify-between text-[11px] font-semibold tracking-[-0.01em] cursor-pointer"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    <span className="flex items-center gap-1 min-w-0">
                      <ChevronRight
                        className={`w-3 h-3 shrink-0 opacity-70 transition-transform duration-200 ${
                          isCollapsed ? '' : 'rotate-90'
                        }`}
                      />
                      <span className="truncate">{ws}</span>
                      {hasHiddenAttention && (
                        <span
                          className="w-1.5 h-1.5 rounded-full hig-dot-attention shrink-0 ml-1"
                          style={{ background: 'var(--hig-orange)' }}
                        />
                      )}
                    </span>
                    <span
                      className="tabular text-[10.5px]"
                      style={{ color: 'var(--hig-label-tertiary)' }}
                    >
                      {items.length}
                    </span>
                  </button>

                  <div className="hig-disclosure" data-open={!isCollapsed ? 'true' : 'false'}>
                    <div className="pt-0.5 space-y-0.5">{items.map(renderRow)}</div>
                  </div>
                </div>
              );
            })
          )}

          {exitedCount > 0 && (
            <div className="pt-1 px-1">
              <button
                onClick={onCloseExitedSessions}
                className="hig-capsule w-full h-7 px-2.5 text-[11px] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <Trash2 className="w-3 h-3" />
                清理已退出会话 ({exitedCount})
              </button>
            </div>
          )}
        </div>

        {/* Bottom Quick Launch Tray */}
        <div
          className="p-2.5 space-y-2"
          style={{
            borderTop: '1px solid var(--hig-hairline)',
            background: 'var(--hig-row-hover)',
          }}
        >
          <div className="px-1 flex items-center justify-between text-[11px] gap-1.5">
            <span className="font-medium" style={{ color: 'var(--hig-label-secondary)' }}>
              一键拉起
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setLaunchWithProxy((v) => !v)}
                title={
                  launchWithProxy
                    ? `当前一键拉起将携带代理 (${proxy.http_proxy || '未配置'})`
                    : `当前一键拉起为直连 — 点击切换携带代理 (${proxy.http_proxy || '未配置'})`
                }
                className="h-5 px-2 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1 transition-all active:scale-[0.96] cursor-pointer"
                style={{
                  background: launchWithProxy ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                  color: launchWithProxy ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
                  border: `1px solid ${
                    launchWithProxy ? 'var(--hig-green-border)' : 'var(--hig-hairline)'
                  }`,
                }}
              >
                <Globe className="w-2.5 h-2.5" />
                <span>{launchWithProxy ? '带代理' : '直连'}</span>
              </button>
              <button
                onClick={() => onOpenLauncher('presets')}
                title="偏好设置与 CLI 检测"
                className="hig-icon-btn w-5 h-5 rounded-md inline-flex items-center justify-center cursor-pointer"
                style={{ color: 'var(--hig-blue)' }}
              >
                <SlidersHorizontal className="w-3 h-3" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {presets.slice(0, 6).map((preset) => {
              const meta = AGENT_META[preset.kind];
              const detected =
                preset.kind === 'shell' || preset.kind === 'custom'
                  ? true
                  : availableClis[preset.command] ?? true;
              return (
                <button
                  key={preset.id}
                  onClick={() => onQuickLaunchPreset(preset, launchWithProxy)}
                  title={`一键拉起 ${preset.label}（${launchWithProxy ? '携带代理' : '直连'}）`}
                  className="hig-capsule h-7 px-2.5 flex items-center justify-between gap-1.5 cursor-pointer"
                  style={{ color: 'var(--hig-label-primary)' }}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <Plus className="w-3 h-3 shrink-0 opacity-60" />
                    <span className="text-[11.5px] font-medium truncate">
                      {preset.label.replace(' Code', '').replace(' CLI', '')}
                    </span>
                  </span>
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: detected ? meta.hex : 'var(--hig-label-tertiary)' }}
                  />
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
};
