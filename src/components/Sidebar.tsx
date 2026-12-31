import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignJustify,
  Bell,
  Check,
  ChevronRight,
  Columns2,
  FolderPlus,
  GitBranch,
  Globe,
  GripVertical,
  LayoutList,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  AGENT_META,
  type AgentPreset,
  type ProxyConfig,
  type SessionInfo,
  type SessionStatus,
} from '../types';

interface SidebarProps {
  open: boolean;
  sessions: SessionInfo[];
  groups: string[];
  activeGroup: string;
  activeSessionId: string | null;
  visibleSessionIds: string[];
  presets: AgentPreset[];
  proxy: ProxyConfig;
  availableClis: Record<string, boolean>;
  onSelectGroup: (group: string) => void;
  onSelectSession: (id: string) => void;
  onPinToSplit: (id: string) => void;
  onCloseSession: (id: string) => void;
  onCloseExitedSessions: () => void;
  onResumeAllExited: () => void;
  onRelaunchSession: (id: string) => void;
  onRenameSession: (
    id: string,
    payload: { name?: string; role?: string; workspace?: string }
  ) => void;
  onDismissAttention: (id: string) => void;
  onCreateGroup: (name: string) => void;
  onRenameGroup: (oldName: string, newName: string) => void;
  onDeleteGroup: (name: string) => void;
  onQuickLaunchPreset: (preset: AgentPreset, useProxy: boolean, workspace?: string) => void;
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
  groups,
  activeGroup,
  activeSessionId,
  visibleSessionIds,
  presets,
  proxy,
  availableClis,
  onSelectGroup,
  onSelectSession,
  onPinToSplit,
  onCloseSession,
  onCloseExitedSessions,
  onResumeAllExited,
  onRelaunchSession,
  onRenameSession,
  onDismissAttention,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onQuickLaunchPreset,
  onOpenLauncher,
  onRefocusTerminal,
}) => {
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [compact, setCompact] = useState(false);
  const [proxyMode, setProxyMode] = useState<'preset' | 'proxy' | 'direct'>('preset');
  const resolvePresetProxy = (p: AgentPreset) =>
    proxyMode === 'proxy' ? true : proxyMode === 'direct' ? false : Boolean(p.use_proxy);
  const cycleProxyMode = () =>
    setProxyMode((m) => (m === 'preset' ? 'proxy' : m === 'proxy' ? 'direct' : 'preset'));

  // Session inline editing
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editWorkspace, setEditWorkspace] = useState('');
  const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);

  // Group CRUD & per-group quick add
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  const [editGroupName, setEditGroupName] = useState('');
  const [groupMenuTarget, setGroupMenuTarget] = useState<string | null>(null);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const groupMenuRef = useRef<HTMLDivElement | null>(null);
  const targetPickerRef = useRef<HTMLDivElement | null>(null);
  const editRowRef = useRef<HTMLDivElement | null>(null);
  const editGroupRef = useRef<HTMLDivElement | null>(null);
  const newGroupRef = useRef<HTMLDivElement | null>(null);
  const newGroupBtnRef = useRef<HTMLButtonElement | null>(null);

  // Drag & Drop session -> group
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmCloseId) return;
    const t = window.setTimeout(() => setConfirmCloseId(null), 3000);
    return () => window.clearTimeout(t);
  }, [confirmCloseId]);

  useEffect(() => {
    if (!groupMenuTarget) return;
    const onOutside = (e: MouseEvent) => {
      if (groupMenuRef.current && !groupMenuRef.current.contains(e.target as Node)) {
        setGroupMenuTarget(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGroupMenuTarget(null);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [groupMenuTarget]);

  useEffect(() => {
    if (!targetPickerOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (targetPickerRef.current && !targetPickerRef.current.contains(e.target as Node)) {
        setTargetPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTargetPickerOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [targetPickerOpen]);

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

  // Merge persisted groups + any dynamic workspace names from sessions
  const allGroupNames = useMemo(() => {
    const ordered: string[] = [];
    const base = groups.length > 0 ? groups : ['Default'];
    for (const g of base) {
      if (g.trim() && !ordered.includes(g)) ordered.push(g);
    }
    for (const s of sessions) {
      const ws = s.workspace || 'Default';
      if (!ordered.includes(ws)) ordered.push(ws);
    }
    return ordered;
  }, [groups, sessions]);

  const grouped = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const map = new Map<string, SessionInfo[]>();
    for (const g of allGroupNames) {
      if (!q || g.toLowerCase().includes(q)) {
        map.set(g, []);
      }
    }
    for (const s of filtered) {
      const ws = s.workspace || 'Default';
      const arr = map.get(ws) ?? [];
      arr.push(s);
      map.set(ws, arr);
    }
    return Array.from(map.entries());
  }, [allGroupNames, filtered, filter]);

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
      workspace: editWorkspace,
    });
    setEditingId(null);
    onRefocusTerminal();
  };

  const commitNewGroup = () => {
    const trimmed = newGroupName.trim();
    if (trimmed) {
      onCreateGroup(trimmed);
    }
    setNewGroupName('');
    setCreatingGroup(false);
    onRefocusTerminal();
  };

  const commitRenameGroup = () => {
    if (editingGroup && editGroupName.trim() && editGroupName.trim() !== editingGroup) {
      onRenameGroup(editingGroup, editGroupName.trim());
    }
    setEditingGroup(null);
    setEditGroupName('');
    onRefocusTerminal();
  };

  // Keep latest draft values in a ref so click-outside listeners never re-register per keystroke
  const editDraftRef = useRef({ editName, editWorkspace, editGroupName });
  editDraftRef.current = { editName, editWorkspace, editGroupName };

  // Click anywhere outside inline session rename -> auto-save & exit edit mode
  useEffect(() => {
    if (!editingId) return;
    const onOutside = (e: MouseEvent) => {
      if (editRowRef.current && !editRowRef.current.contains(e.target as Node)) {
        const d = editDraftRef.current;
        onRenameSession(editingId, {
          name: d.editName,
          workspace: d.editWorkspace,
        });
        setEditingId(null);
      }
    };
    window.addEventListener('mousedown', onOutside, true);
    return () => window.removeEventListener('mousedown', onOutside, true);
  }, [editingId, onRenameSession]);

  // Click anywhere outside inline group rename -> auto-save & exit edit mode
  useEffect(() => {
    if (!editingGroup) return;
    const onOutside = (e: MouseEvent) => {
      if (editGroupRef.current && !editGroupRef.current.contains(e.target as Node)) {
        const trimmed = editDraftRef.current.editGroupName.trim();
        if (trimmed && trimmed !== editingGroup) {
          onRenameGroup(editingGroup, trimmed);
        }
        setEditingGroup(null);
        setEditGroupName('');
      }
    };
    window.addEventListener('mousedown', onOutside, true);
    return () => window.removeEventListener('mousedown', onOutside, true);
  }, [editingGroup, onRenameGroup]);

  // Click anywhere outside new group box -> collapse cleanly
  useEffect(() => {
    if (!creatingGroup) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        newGroupRef.current &&
        !newGroupRef.current.contains(target) &&
        !(newGroupBtnRef.current && newGroupBtnRef.current.contains(target))
      ) {
        setCreatingGroup(false);
        setNewGroupName('');
      }
    };
    window.addEventListener('mousedown', onOutside, true);
    return () => window.removeEventListener('mousedown', onOutside, true);
  }, [creatingGroup]);

  const handleCloseClick = (s: SessionInfo, e: React.MouseEvent) => {
    e.stopPropagation();
    if (s.status === 'exited' || e.shiftKey || confirmCloseId === s.id) {
      setConfirmCloseId(null);
      onCloseSession(s.id);
    } else {
      setConfirmCloseId(s.id);
    }
  };

  const handleDropToGroup = (targetGroup: string, e: React.DragEvent) => {
    e.preventDefault();
    const sid = e.dataTransfer.getData('text/agent-fleet-session') || draggingSessionId;
    setDragOverGroup(null);
    setDraggingSessionId(null);
    if (!sid) return;
    const session = sessions.find((s) => s.id === sid);
    if (session && session.workspace !== targetGroup) {
      onRenameSession(sid, { workspace: targetGroup });
      setCollapsed((prev) => ({ ...prev, [targetGroup]: false }));
    }
  };

  const renderRow = (s: SessionInfo) => {
    const meta = AGENT_META[s.kind];
    const isActive = s.id === activeSessionId;
    const slotNum = visibleSlotMap.get(s.id);
    const num = indexMap.get(s.id);
    const isEditing = editingId === s.id;
    const confirmingClose = confirmCloseId === s.id;
    const isDragging = draggingSessionId === s.id;

    if (isEditing) {
      return (
        <div
          key={s.id}
          ref={editRowRef}
          className="p-2.5 rounded-xl space-y-2"
          style={{
            background: 'var(--hig-surface-elevated)',
            border: '1px solid var(--hig-blue-border)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            placeholder="会话名 (如 backend-claude)"
            className="hig-input w-full h-7 px-2.5 text-xs rounded-lg sf-mono"
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitEdit();
              if (e.key === 'Escape') cancelEdit();
            }}
          />
          <select
            value={editWorkspace}
            onChange={(e) => setEditWorkspace(e.target.value)}
            className="hig-input hig-select w-full h-7 px-2 text-[11px] rounded-lg"
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitEdit();
              if (e.key === 'Escape') cancelEdit();
            }}
          >
            {allGroupNames.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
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
        draggable
        onDragStart={(e) => {
          setDraggingSessionId(s.id);
          e.dataTransfer.setData('text/agent-fleet-session', s.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          setDraggingSessionId(null);
          setDragOverGroup(null);
        }}
        onClick={() => onSelectSession(s.id)}
        onDoubleClick={(e) => startEdit(s, e)}
        title="单击切换会话，双击重命名"
        className={`hig-sidebar-row group relative px-2.5 rounded-xl cursor-pointer ${
          compact ? 'py-1.5' : 'py-2'
        } ${isDragging ? 'opacity-45' : ''}`}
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
        <div className="relative h-5 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <GripVertical
              className="w-2.5 h-2.5 shrink-0 opacity-0 group-hover:opacity-45 -ml-1 transition-opacity duration-150 cursor-grab"
              style={{ color: 'var(--hig-label-tertiary)' }}
            />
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

          {/* Trailing badges (fade out on hover without shifting layout) */}
          {!confirmingClose && (
            <div className="flex items-center gap-1 shrink-0 transition-opacity duration-150 group-hover:opacity-0 group-hover:pointer-events-none">
              {slotNum && (
                <span
                  className="px-1 py-0 rounded text-[9px] sf-mono font-semibold"
                  style={{
                    background: 'var(--hig-blue-soft)',
                    color: 'var(--hig-blue)',
                  }}
                  title={`当前显示在分屏槽位 P${slotNum}`}
                >
                  P{slotNum}
                </span>
              )}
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
                  className="text-[10.5px] sf-mono tabular"
                  style={{ color: 'var(--hig-label-tertiary)' }}
                >
                  {num}
                </span>
              )}
            </div>
          )}

          {/* Hover actions overlay (zero layout shift on hover) */}
          {confirmingClose ? (
            <button
              onClick={(e) => handleCloseClick(s, e)}
              className="px-2 py-0.5 rounded-full text-[10px] font-semibold text-white shrink-0 cursor-pointer"
              style={{ background: 'var(--hig-red)' }}
            >
              确认关闭
            </button>
          ) : (
            <div
              className="absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-0.5 pl-2 rounded-lg opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity duration-150"
              style={{
                background: isActive
                  ? 'var(--hig-blue-soft)'
                  : s.status === 'needs_attention'
                  ? 'var(--hig-orange-soft)'
                  : 'var(--hig-surface-elevated)',
              }}
            >
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onPinToSplit(s.id);
                }}
                title="加入分屏"
                className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <Columns2 className="w-3 h-3" />
              </button>
              <button
                onClick={(e) => startEdit(s, e)}
                title="重命名 / 移动分组"
                className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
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
                  className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
                  style={{ color: 'var(--hig-green)' }}
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
              <button
                onClick={(e) => handleCloseClick(s, e)}
                title={
                  s.status === 'exited'
                    ? '关闭会话'
                    : '关闭会话（点击两次确认，Shift+点击直接关闭）'
                }
                className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        {!compact && (
          <div
            className="mt-1 pl-4 flex items-center gap-1.5 text-[11px] min-w-0"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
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
              <Globe className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--hig-green)' }} />
            )}
          </div>
        )}

        {s.attention_reason ? (
          <div
            className="mt-1 pl-4 text-[11px] font-medium flex items-center justify-between gap-1"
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
            className="mt-0.5 pl-4 text-[10.5px] sf-mono truncate"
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
        {/* Top Bar: Search + New Group + Compact Density */}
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
              placeholder="过滤会话、分组或分支"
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
            ref={newGroupBtnRef}
            onClick={() => setCreatingGroup((v) => !v)}
            title="新建分组（可拖拽或直接放入 Agent / Shell）"
            className="hig-icon-btn w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer"
            style={{
              background: creatingGroup ? 'var(--hig-blue-soft)' : 'transparent',
              color: creatingGroup ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
            }}
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => setCompact((v) => !v)}
            title={compact ? '切换为标准卡片视图' : '切换为紧凑列表（适合 10+ 窗口）'}
            className="hig-icon-btn w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer"
            style={{
              background: compact ? 'var(--hig-blue-soft)' : 'transparent',
              color: compact ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
            }}
          >
            {compact ? (
              <LayoutList className="w-3.5 h-3.5" />
            ) : (
              <AlignJustify className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {/* Smooth Disclosure: Inline New Group Creator */}
        <div className="hig-disclosure" data-open={creatingGroup ? 'true' : 'false'}>
          <div
            ref={newGroupRef}
            className="p-2.5 flex items-center gap-1.5"
            style={{
              borderBottom: '1px solid var(--hig-hairline)',
              background: 'var(--hig-row-hover)',
            }}
          >
            <input
              autoFocus={creatingGroup}
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="输入新分组名（如 后端重构）"
              className="hig-input flex-1 h-7 px-2.5 rounded-lg text-[12px]"
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitNewGroup();
                if (e.key === 'Escape') {
                  setCreatingGroup(false);
                  setNewGroupName('');
                  onRefocusTerminal();
                }
              }}
            />
            <button
              disabled={!newGroupName.trim()}
              onClick={commitNewGroup}
              className="hig-primary-btn h-7 px-2.5 rounded-full text-white disabled:opacity-40 text-[11px] font-medium shrink-0 cursor-pointer"
            >
              创建
            </button>
          </div>
        </div>

        {/* Compact Attention Strip */}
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

        {/* Workspace Groups with Drag & Drop + Per-Group Add/Rename/Delete */}
        <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-2.5">
          {grouped.map(([ws, items]) => {
            const isCollapsed = !!collapsed[ws];
            const isDropTarget = dragOverGroup === ws;
            const isRenamingThis = editingGroup === ws;
            const hasHiddenAttention =
              isCollapsed &&
              items.some((s) => s.status === 'needs_attention' || s.unread_count > 0);

            return (
              <div
                key={ws}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverGroup !== ws) setDragOverGroup(ws);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDragOverGroup((prev) => (prev === ws ? null : prev));
                  }
                }}
                onDrop={(e) => handleDropToGroup(ws, e)}
                className="rounded-xl p-1 transition-all duration-150"
                style={{
                  background: isDropTarget ? 'var(--hig-blue-soft)' : 'transparent',
                  border: `1px solid ${isDropTarget ? 'var(--hig-blue-border)' : 'transparent'}`,
                }}
              >
                {/* Group Header (strict fixed h-7 so hover actions NEVER cause vertical or horizontal layout bounce) */}
                {isRenamingThis ? (
                  <div ref={editGroupRef} className="h-7 px-1 flex items-center gap-1">
                    <input
                      autoFocus
                      onFocus={(e) => e.currentTarget.select()}
                      value={editGroupName}
                      onChange={(e) => setEditGroupName(e.target.value)}
                      className="hig-input flex-1 h-6 px-2 rounded-md text-[11.5px]"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRenameGroup();
                        if (e.key === 'Escape') {
                          setEditingGroup(null);
                          onRefocusTerminal();
                        }
                      }}
                    />
                    <button
                      onClick={commitRenameGroup}
                      className="hig-primary-btn h-6 px-2 rounded-full text-white text-[10.5px] cursor-pointer"
                    >
                      保存
                    </button>
                  </div>
                ) : (
                  <div
                    className="group/ws relative h-7 px-1.5 rounded-lg flex items-center justify-between gap-1 transition-colors"
                    style={{
                      background:
                        activeGroup === ws && !isDropTarget
                          ? 'var(--hig-blue-soft)'
                          : 'transparent',
                    }}
                  >
                    <div className="flex-1 h-full flex items-center gap-1 min-w-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setCollapsed((prev) => ({ ...prev, [ws]: !prev[ws] }));
                        }}
                        title={isCollapsed ? '展开分组' : '折叠分组'}
                        className="w-4 h-4 flex items-center justify-center rounded shrink-0 opacity-75 hover:opacity-100 cursor-pointer"
                        style={{
                          color:
                            isDropTarget || activeGroup === ws
                              ? 'var(--hig-blue)'
                              : 'var(--hig-label-secondary)',
                        }}
                      >
                        <ChevronRight
                          className={`w-3 h-3 transition-transform duration-200 ${
                            isCollapsed ? '' : 'rotate-90'
                          }`}
                        />
                      </button>
                      <button
                        onClick={() => {
                          onSelectGroup(ws);
                          if (isCollapsed) {
                            setCollapsed((prev) => ({ ...prev, [ws]: false }));
                          }
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setEditingGroup(ws);
                          setEditGroupName(ws);
                          setCollapsed((prev) => ({ ...prev, [ws]: false }));
                        }}
                        title={
                          activeGroup === ws
                            ? `当前目标分组「${ws}」（新建会话默认放入此处 · 双击重命名）`
                            : `点击设为当前目标分组「${ws}」（双击重命名）`
                        }
                        className="flex-1 h-full flex items-center gap-1.5 min-w-0 text-[11px] font-semibold tracking-[-0.01em] text-left cursor-pointer"
                        style={{
                          color:
                            isDropTarget || activeGroup === ws
                              ? 'var(--hig-blue)'
                              : 'var(--hig-label-secondary)',
                        }}
                      >
                        <span className="truncate">{ws}</span>
                        {activeGroup === ws && (
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ background: 'var(--hig-blue)' }}
                          />
                        )}
                        {hasHiddenAttention && (
                          <span
                            className="w-1.5 h-1.5 rounded-full hig-dot-attention shrink-0 ml-0.5"
                            style={{ background: 'var(--hig-orange)' }}
                          />
                        )}
                      </button>
                    </div>

                    {/* Count & Hover Action Stack: pure opacity crossfade inside fixed-size slot */}
                    <div className="relative h-5 min-w-[64px] flex items-center justify-end shrink-0">
                      <span
                        className={`tabular text-[10.5px] px-1 transition-opacity duration-150 ${
                          groupMenuTarget === ws
                            ? 'opacity-0 pointer-events-none'
                            : 'opacity-100 group-hover/ws:opacity-0 group-hover/ws:pointer-events-none'
                        }`}
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      >
                        {items.length}
                      </span>

                      <div
                        className={`absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-0.5 transition-opacity duration-150 ${
                          groupMenuTarget === ws
                            ? 'opacity-100 pointer-events-auto'
                            : 'opacity-0 pointer-events-none group-hover/ws:opacity-100 group-hover/ws:pointer-events-auto'
                        }`}
                      >
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setGroupMenuTarget((prev) => (prev === ws ? null : ws));
                          }}
                          title={`在「${ws}」分组下新建 Agent 或 Shell`}
                          className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
                          style={{ color: 'var(--hig-blue)' }}
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingGroup(ws);
                            setEditGroupName(ws);
                          }}
                          title="重命名分组"
                          className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
                          style={{ color: 'var(--hig-label-secondary)' }}
                        >
                          <Pencil className="w-2.5 h-2.5" />
                        </button>
                        {ws !== 'Default' && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteGroup(ws);
                            }}
                            title="删除分组（组内会话将安全移回 Default）"
                            className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
                            style={{ color: 'var(--hig-label-secondary)' }}
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Per-Group Quick Launch Mini Popover */}
                    {groupMenuTarget === ws && (
                      <div
                        ref={groupMenuRef}
                        onMouseDown={(e) => e.stopPropagation()}
                        className="absolute right-0 top-7 z-40 w-48 rounded-2xl hig-sheet p-1.5 space-y-0.5"
                      >
                        <div
                          className="px-2 py-1 text-[10px] font-medium truncate"
                          style={{ color: 'var(--hig-label-secondary)' }}
                        >
                          添加到「{ws}」
                          {proxyMode === 'proxy'
                            ? '（强制代理）'
                            : proxyMode === 'direct'
                            ? '（强制直连）'
                            : '（按预设代理）'}
                        </div>
                        {presets.map((p) => {
                          const pm = AGENT_META[p.kind];
                          const willProxy = resolvePresetProxy(p);
                          return (
                            <button
                              key={p.id}
                              onClick={() => {
                                setGroupMenuTarget(null);
                                setCollapsed((prev) => ({ ...prev, [ws]: false }));
                                onQuickLaunchPreset(p, willProxy, ws);
                              }}
                              className="hig-menu-item w-full px-2 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                              style={{ color: 'var(--hig-label-primary)' }}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <span
                                  className="px-1.5 py-[1px] rounded-md text-[9px] sf-mono font-semibold shrink-0"
                                  style={{ background: pm.tint, color: pm.hex }}
                                >
                                  {pm.short}
                                </span>
                                <span className="text-[11.5px] truncate">{p.label}</span>
                              </span>
                              {willProxy && (
                                <span title="将携带代理启动" className="shrink-0 inline-flex">
                                  <Globe
                                    className="w-3 h-3"
                                    style={{ color: 'var(--hig-green)' }}
                                  />
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Group Body */}
                <div className="hig-disclosure" data-open={!isCollapsed ? 'true' : 'false'}>
                  <div className="pt-0.5 space-y-0.5">
                    {items.length === 0 ? (
                      <div
                        onClick={() => onSelectGroup(ws)}
                        className="px-2.5 py-2 rounded-xl text-[11px] text-center border border-dashed cursor-pointer transition-colors"
                        style={{
                          borderColor:
                            isDropTarget || activeGroup === ws
                              ? 'var(--hig-blue-border)'
                              : 'var(--hig-hairline)',
                          color:
                            isDropTarget || activeGroup === ws
                              ? 'var(--hig-blue)'
                              : 'var(--hig-label-tertiary)',
                        }}
                      >
                        {isDropTarget
                          ? `松开即可移入「${ws}」`
                          : activeGroup === ws
                          ? `已选中 · 底部新建将放入「${ws}」`
                          : '点击选中此分组，或拖拽会话到此'}
                      </div>
                    ) : (
                      items.map(renderRow)
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {exitedCount > 0 && (
            <div className="pt-1 px-1 flex items-center gap-1.5">
              <button
                onClick={onResumeAllExited}
                title="原地恢复所有已保存/已退出会话（Claude 自动续接上次对话）"
                className="hig-capsule flex-1 h-7 px-2 text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                style={{ color: 'var(--hig-blue)' }}
              >
                <RotateCcw className="w-3 h-3" />
                全部恢复 ({exitedCount})
              </button>
              <button
                onClick={onCloseExitedSessions}
                title="移除所有已退出会话"
                className="hig-capsule h-7 px-2.5 text-[11px] inline-flex items-center justify-center gap-1 cursor-pointer"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <Trash2 className="w-3 h-3" />
                清理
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
            <div ref={targetPickerRef} className="relative flex items-center gap-1 min-w-0">
              <span
                className="font-medium shrink-0"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                拉起到
              </span>
              <button
                onClick={() => setTargetPickerOpen((v) => !v)}
                title={`当前新建会话的目标分组：${activeGroup}（点击快速切换）`}
                className="h-5 px-1.5 rounded-md text-[10.5px] font-medium inline-flex items-center gap-1 max-w-[92px] cursor-pointer transition-colors"
                style={{
                  background:
                    activeGroup !== 'Default'
                      ? 'var(--hig-blue-soft)'
                      : 'var(--hig-glass-pill)',
                  color:
                    activeGroup !== 'Default'
                      ? 'var(--hig-blue)'
                      : 'var(--hig-label-primary)',
                  border: `1px solid ${
                    activeGroup !== 'Default'
                      ? 'var(--hig-blue-border)'
                      : 'var(--hig-hairline)'
                  }`,
                }}
              >
                <span className="truncate">{activeGroup}</span>
              </button>
              {targetPickerOpen && (
                <div
                  onMouseDown={(e) => e.stopPropagation()}
                  className="absolute left-0 bottom-7 z-40 w-44 rounded-2xl hig-sheet p-1.5 space-y-0.5"
                >
                  <div
                    className="px-2 py-1 text-[10px] font-medium"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    选择新会话目标分组
                  </div>
                  {allGroupNames.map((g) => (
                    <button
                      key={g}
                      onClick={() => {
                        onSelectGroup(g);
                        setCollapsed((prev) => ({ ...prev, [g]: false }));
                        setTargetPickerOpen(false);
                      }}
                      className="hig-menu-item w-full px-2 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 text-[11.5px] cursor-pointer"
                      style={{
                        color:
                          g === activeGroup
                            ? 'var(--hig-blue)'
                            : 'var(--hig-label-primary)',
                      }}
                    >
                      <span className="truncate">{g}</span>
                      {g === activeGroup && <Check className="w-3 h-3 shrink-0" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={cycleProxyMode}
                title={
                  proxyMode === 'preset'
                    ? '当前按每个预设各自的代理配置启动（点击可临时切换为全部代理 / 全部直连）'
                    : proxyMode === 'proxy'
                    ? `当前临时强制全部携带代理 (${proxy.http_proxy || '未配置'}) — 点击切换全部直连`
                    : '当前临时强制全部直连 — 点击恢复按预设配置'
                }
                className="h-5 px-2 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1 transition-all active:scale-[0.96] cursor-pointer"
                style={{
                  background:
                    proxyMode === 'proxy'
                      ? 'var(--hig-green-soft)'
                      : proxyMode === 'preset'
                      ? 'var(--hig-blue-soft)'
                      : 'var(--hig-glass-pill)',
                  color:
                    proxyMode === 'proxy'
                      ? 'var(--hig-green)'
                      : proxyMode === 'preset'
                      ? 'var(--hig-blue)'
                      : 'var(--hig-label-secondary)',
                  border: `1px solid ${
                    proxyMode === 'proxy'
                      ? 'var(--hig-green-border)'
                      : proxyMode === 'preset'
                      ? 'var(--hig-blue-border)'
                      : 'var(--hig-hairline)'
                  }`,
                }}
              >
                <Globe className="w-2.5 h-2.5" />
                <span>
                  {proxyMode === 'preset'
                    ? '按预设'
                    : proxyMode === 'proxy'
                    ? '全部代理'
                    : '全部直连'}
                </span>
              </button>
              <button
                onClick={() => onOpenLauncher('presets')}
                title="编辑预设代理、命令、字体与 CLI 检测"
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
              const willProxy = resolvePresetProxy(preset);
              return (
                <button
                  key={preset.id}
                  onClick={() => onQuickLaunchPreset(preset, willProxy, activeGroup)}
                  title={`在「${activeGroup}」中一键拉起 ${preset.label}（${willProxy ? '携带代理' : '直连'}）`}
                  className="hig-capsule h-7 px-2.5 min-w-0 flex items-center justify-between gap-1 cursor-pointer"
                  style={{ color: 'var(--hig-label-primary)' }}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <Plus className="w-3 h-3 shrink-0 opacity-60" />
                    <span className="text-[11.5px] font-medium truncate">{preset.label}</span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    {willProxy && (
                      <Globe
                        className="w-2.5 h-2.5 shrink-0"
                        style={{ color: 'var(--hig-green)' }}
                      />
                    )}
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: detected ? meta.hex : 'var(--hig-label-tertiary)' }}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
};
