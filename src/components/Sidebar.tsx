import React, { useMemo, useState } from 'react';
import {
  Bell,
  ChevronDown,
  ChevronRight,
  Columns2,
  GitBranch,
  Globe,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { AGENT_META, type AgentPreset, type SessionInfo, type SessionStatus } from '../types';

interface SidebarProps {
  sessions: SessionInfo[];
  activeSessionId: string | null;
  visibleSessionIds: string[];
  presets: AgentPreset[];
  availableClis: Record<string, boolean>;
  onSelectSession: (id: string) => void;
  onPinToSplit: (id: string) => void;
  onCloseSession: (id: string) => void;
  onRelaunchSession: (id: string) => void;
  onRenameSession: (
    id: string,
    payload: { name?: string; role?: string; workspace?: string }
  ) => void;
  onQuickLaunchPreset: (preset: AgentPreset, useProxy: boolean) => void;
  onOpenLauncher: (tab: 'single' | 'fleet' | 'proxy' | 'presets') => void;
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
      return '#8e8e93';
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
  sessions,
  activeSessionId,
  visibleSessionIds,
  presets,
  availableClis,
  onSelectSession,
  onPinToSplit,
  onCloseSession,
  onRelaunchSession,
  onRenameSession,
  onQuickLaunchPreset,
  onOpenLauncher,
}) => {
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [launchWithProxy, setLaunchWithProxy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editWorkspace, setEditWorkspace] = useState('');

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

  const startEdit = (s: SessionInfo, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(s.id);
    setEditName(s.name);
    setEditRole(s.role);
    setEditWorkspace(s.workspace);
  };

  const commitEdit = () => {
    if (!editingId) return;
    onRenameSession(editingId, {
      name: editName,
      role: editRole,
      workspace: editWorkspace,
    });
    setEditingId(null);
  };

  const renderRow = (s: SessionInfo) => {
    const meta = AGENT_META[s.kind];
    const isActive = s.id === activeSessionId;
    const isVisible = visibleSessionIds.includes(s.id);
    const num = indexMap.get(s.id);
    const isEditing = editingId === s.id;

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
              if (e.key === 'Escape') setEditingId(null);
            }}
          />
          <div className="flex gap-1.5">
            <input
              value={editRole}
              onChange={(e) => setEditRole(e.target.value)}
              placeholder="角色"
              className="hig-input w-1/2 h-7 px-2 text-[11px] rounded-lg"
              onKeyDown={(e) => e.key === 'Enter' && commitEdit()}
            />
            <input
              value={editWorkspace}
              onChange={(e) => setEditWorkspace(e.target.value)}
              placeholder="分组"
              className="hig-input w-1/2 h-7 px-2 text-[11px] rounded-lg"
              onKeyDown={(e) => e.key === 'Enter' && commitEdit()}
            />
          </div>
          <div className="flex justify-end gap-1.5">
            <button
              onClick={() => setEditingId(null)}
              className="px-2.5 py-1 text-[11px] rounded-full cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              取消
            </button>
            <button
              onClick={commitEdit}
              className="px-3 py-1 text-[11px] rounded-full text-white font-medium cursor-pointer"
              style={{ background: 'var(--hig-blue)' }}
            >
              保存
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        key={s.id}
        onClick={() => onSelectSession(s.id)}
        className="group relative px-2.5 py-2 rounded-xl transition-all cursor-pointer"
        style={{
          background: isActive
            ? 'var(--hig-blue-soft)'
            : isVisible
            ? 'var(--hig-row-hover)'
            : s.status === 'needs_attention'
            ? 'var(--hig-orange-soft)'
            : 'transparent',
          border: `1px solid ${
            isActive
              ? 'var(--hig-blue-border)'
              : s.status === 'needs_attention'
              ? 'rgba(255, 159, 10, 0.30)'
              : 'transparent'
          }`,
        }}
      >
        {/* Row 1: Status Dot + CLI Pill + Session Name + Badge/Hover Controls */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                s.status === 'running' || s.status === 'needs_attention' ? 'animate-pulse' : ''
              }`}
              style={{ background: statusColor(s.status) }}
              title={statusLabel(s.status)}
            />
            <span
              className="px-1.5 py-[1px] rounded-md text-[9.5px] sf-mono font-semibold shrink-0"
              style={{
                background: meta.tint,
                color: meta.hex,
              }}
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
            {s.unread_count > 0 && (
              <span
                className="px-1.5 rounded-full text-[10px] font-semibold text-white tabular"
                style={{ background: 'var(--hig-blue)' }}
              >
                {s.unread_count}
              </span>
            )}
            {num && num <= 9 && (
              <span
                className="text-[10.5px] sf-mono tabular group-hover:hidden"
                style={{ color: 'var(--hig-label-tertiary)' }}
              >
                {num}
              </span>
            )}

            <div className="hidden group-hover:flex items-center gap-0.5">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onPinToSplit(s.id);
                }}
                title="加入分屏"
                className="p-1 rounded-md hover:bg-black/15 cursor-pointer"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <Columns2 className="w-3 h-3" />
              </button>
              <button
                onClick={(e) => startEdit(s, e)}
                title="重命名 / 角色 / 分组"
                className="p-1 rounded-md hover:bg-black/15 cursor-pointer"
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
                  className="p-1 rounded-md hover:bg-black/15 cursor-pointer"
                  style={{ color: 'var(--hig-green)' }}
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseSession(s.id);
                }}
                title="关闭会话"
                className="p-1 rounded-md hover:bg-black/15 cursor-pointer"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>

        {/* Row 2: Role + Folder + Git Branch */}
        <div
          className="mt-1 pl-4 flex items-center gap-1.5 text-[11px] min-w-0"
          style={{ color: 'var(--hig-label-secondary)' }}
        >
          {s.role && <span className="truncate max-w-[82px] shrink-0">{s.role}</span>}
          {s.role && <span className="opacity-40">·</span>}
          <span className="sf-mono text-[10.5px] truncate" title={s.cwd}>
            {basename(s.cwd)}
          </span>
          {s.git_branch && (
            <span
              className="inline-flex items-center gap-0.5 sf-mono text-[10px] px-1.5 py-0 rounded-full truncate max-w-[88px] shrink-0"
              style={{
                background: 'var(--hig-green-soft)',
                color: 'var(--hig-green)',
              }}
            >
              <GitBranch className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">{s.git_branch}</span>
            </span>
          )}
        </div>

        {/* Row 3: Attention Reason OR Quiet 1-line Live Preview */}
        {s.attention_reason ? (
          <div
            className="mt-1 pl-4 text-[11px] font-medium flex items-center gap-1 truncate"
            style={{ color: 'var(--hig-orange)' }}
          >
            <Bell className="w-3 h-3 shrink-0" />
            <span className="truncate">{s.attention_reason}</span>
          </div>
        ) : (
          <div
            className="mt-0.5 pl-4 text-[10.5px] sf-mono truncate"
            style={{ color: 'var(--hig-label-tertiary)' }}
          >
            {s.last_preview || statusLabel(s.status)}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="w-[276px] shrink-0 hig-glass rounded-2xl flex flex-col overflow-hidden select-none">
      {/* Apple HIG Sidebar Search Field */}
      <div className="p-2.5" style={{ borderBottom: '1px solid var(--hig-hairline)' }}>
        <div className="relative">
          <Search
            className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--hig-label-tertiary)' }}
          />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤会话、角色或分支"
            className="hig-input w-full h-7 pl-8 pr-7 rounded-lg text-[12px]"
          />
          {filter && (
            <button
              onClick={() => setFilter('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
              style={{ color: 'var(--hig-label-tertiary)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Hierarchical Workspace List */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-3.5">
        {attentionList.length > 0 && (
          <div>
            <div
              className="px-2 mb-1 flex items-center justify-between text-[11px] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--hig-orange)' }}
            >
              <span className="flex items-center gap-1.5">
                <Bell className="w-3 h-3" />
                需要关注
              </span>
              <span className="tabular text-[10.5px]">{attentionList.length}</span>
            </div>
            <div className="space-y-0.5">{attentionList.map(renderRow)}</div>
          </div>
        )}

        {grouped.length === 0 ? (
          <div
            className="px-4 py-10 text-center text-[12px] space-y-1"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <div>{sessions.length === 0 ? '暂无活跃 Agent' : '无匹配会话'}</div>
            <div className="text-[11px]" style={{ color: 'var(--hig-label-tertiary)' }}>
              点击下方预设一键拉起原生 CLI
            </div>
          </div>
        ) : (
          grouped.map(([ws, items]) => {
            const isCollapsed = !!collapsed[ws];
            return (
              <div key={ws}>
                <button
                  onClick={() => setCollapsed((prev) => ({ ...prev, [ws]: !prev[ws] }))}
                  className="w-full px-2 py-1 flex items-center justify-between text-[11px] font-semibold tracking-[-0.01em] cursor-pointer"
                  style={{ color: 'var(--hig-label-secondary)' }}
                >
                  <span className="flex items-center gap-1 truncate">
                    {isCollapsed ? (
                      <ChevronRight className="w-3 h-3 shrink-0 opacity-70" />
                    ) : (
                      <ChevronDown className="w-3 h-3 shrink-0 opacity-70" />
                    )}
                    <span className="truncate">{ws}</span>
                  </span>
                  <span
                    className="tabular text-[10.5px]"
                    style={{ color: 'var(--hig-label-tertiary)' }}
                  >
                    {items.length}
                  </span>
                </button>
                {!isCollapsed && (
                  <div className="mt-0.5 space-y-0.5">{items.map(renderRow)}</div>
                )}
              </div>
            );
          })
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
          <div className="flex items-center gap-2">
            <button
              onClick={() => setLaunchWithProxy((v) => !v)}
              title="切换下方一键拉起时是直连还是携带代理"
              className="h-5 px-2 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer"
              style={{
                background: launchWithProxy ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                color: launchWithProxy ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
                border: `1px solid ${
                  launchWithProxy ? 'rgba(48, 209, 88, 0.35)' : 'var(--hig-hairline)'
                }`,
              }}
            >
              <Globe className="w-2.5 h-2.5" />
              <span>{launchWithProxy ? '带代理' : '直连'}</span>
            </button>
            <button
              onClick={() => onOpenLauncher('presets')}
              className="inline-flex items-center gap-1 hover:opacity-80 cursor-pointer"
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
    </aside>
  );
};
