import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlignJustify,
  ArrowUpDown,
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
import { usePresence } from '../hooks/usePresence';
import { AgentIcon, AgentIconTile } from './AgentIcon';
import {
  AGENT_META,
  sessionBadgeShort,
  type AgentPreset,
  type ProxyConfig,
  type SessionInfo,
  type SessionStatus,
} from '../types';

type SortMode = 'activity' | 'created_desc';

const SORT_OPTIONS: Array<{
  id: SortMode;
  label: string;
}> = [
  { id: 'activity', label: '最后活跃' },
  { id: 'created_desc', label: '创建倒序' },
];

function readSavedSortMode(key: string, fallback: SortMode, legacyKey?: string): SortMode {
  const saved = window.localStorage.getItem(key);
  if (saved === 'activity' || saved === 'created_desc') return saved;
  if (legacyKey) {
    const legacy = window.localStorage.getItem(legacyKey);
    if (legacy === 'activity' || legacy === 'created_desc') return legacy;
  }
  return fallback;
}

function readSavedGroupCreatedAt(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem('agent-fleet-group-created-at');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function sortModeLabel(mode: SortMode): string {
  return mode === 'created_desc' ? '创建倒序' : '最后活跃';
}

function compareSessions(a: SessionInfo, b: SessionInfo, mode: SortMode): number {
  if (mode === 'created_desc') {
    const diff = b.created_at - a.created_at;
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  }
  const aAct = a.last_activity_at || a.created_at;
  const bAct = b.last_activity_at || b.created_at;
  if (bAct !== aAct) return bAct - aAct;
  const createdDiff = b.created_at - a.created_at;
  return createdDiff !== 0 ? createdDiff : a.id.localeCompare(b.id);
}

interface SidebarProps {
  open: boolean;
  width: number;
  resizing: boolean;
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

function isRunningStatus(status: SessionStatus): boolean {
  return status === 'running' || status === 'starting';
}

function statusColor(status: SessionStatus): string {
  return isRunningStatus(status) ? 'var(--hig-green)' : 'var(--hig-gray)';
}

function statusLabel(status: SessionStatus): string {
  return isRunningStatus(status) ? '运行中' : '已停止';
}

function basename(p: string) {
  const clean = p.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
  width,
  resizing,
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
  const [groupSortMode, setGroupSortMode] = useState<SortMode>(() =>
    readSavedSortMode('agent-fleet-sidebar-group-sort', 'activity')
  );
  const [sessionSortMode, setSessionSortMode] = useState<SortMode>(() =>
    readSavedSortMode('agent-fleet-sidebar-session-sort', 'activity', 'agent-fleet-sidebar-sort')
  );
  const [groupCreatedAt, setGroupCreatedAt] = useState<Record<string, number>>(
    readSavedGroupCreatedAt
  );
  const groupCreatedSeededRef = useRef(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuPresence = usePresence(sortMenuOpen, 150);
  const sortMenuRef = useRef<HTMLDivElement | null>(null);
  const [proxyMode, setProxyMode] = useState<'preset' | 'proxy' | 'direct'>('preset');
  const resolvePresetProxy = (p: AgentPreset) =>
    proxyMode === 'proxy' ? true : proxyMode === 'direct' ? false : Boolean(p.use_proxy);
  const cycleProxyMode = () =>
    setProxyMode((m) => (m === 'preset' ? 'proxy' : m === 'proxy' ? 'direct' : 'preset'));

  useEffect(() => {
    window.localStorage.setItem('agent-fleet-sidebar-group-sort', groupSortMode);
  }, [groupSortMode]);

  useEffect(() => {
    window.localStorage.setItem('agent-fleet-sidebar-session-sort', sessionSortMode);
  }, [sessionSortMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'agent-fleet-group-created-at',
        JSON.stringify(groupCreatedAt)
      );
    } catch {
      // ignore storage quota errors
    }
  }, [groupCreatedAt]);

  useEffect(() => {
    if (!sortMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setSortMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSortMenuOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [sortMenuOpen]);

  // Nested FLIP smooth reorder animation refs (both outer folders & inner sessions)
  const groupElMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const prevGroupTopMapRef = useRef<Map<string, number>>(new Map());
  const groupFlipTimersRef = useRef<Map<string, number>>(new Map());
  const rowElMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const rowGroupMapRef = useRef<Map<string, string>>(new Map());
  const prevTopMapRef = useRef<Map<string, number>>(new Map());
  const flipCleanupTimersRef = useRef<Map<string, number>>(new Map());

  const registerGroupRef = useCallback((ws: string, el: HTMLDivElement | null) => {
    if (el) {
      groupElMapRef.current.set(ws, el);
    } else {
      groupElMapRef.current.delete(ws);
    }
  }, []);

  const registerRowRef = useCallback((id: string, ws: string, el: HTMLDivElement | null) => {
    if (el) {
      rowElMapRef.current.set(id, el);
      rowGroupMapRef.current.set(id, ws);
    } else {
      rowElMapRef.current.delete(id);
      rowGroupMapRef.current.delete(id);
    }
  }, []);

  useEffect(() => {
    return () => {
      groupFlipTimersRef.current.forEach((t) => window.clearTimeout(t));
      groupFlipTimersRef.current.clear();
      flipCleanupTimersRef.current.forEach((t) => window.clearTimeout(t));
      flipCleanupTimersRef.current.clear();
    };
  }, []);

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

  // Pointer-based Drag & Drop session -> group (immune to WebView2/Tauri native dragDropEnabled interception)
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null);
  const [dragPointer, setDragPointer] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{
    sessionId: string;
    startX: number;
    startY: number;
    active: boolean;
    targetGroup: string | null;
  } | null>(null);
  const suppressNextClickRef = useRef<number>(0);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const onRenameSessionRef = useRef(onRenameSession);
  onRenameSessionRef.current = onRenameSession;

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

  // Seed & maintain persisted group creation timestamps for accurate folder sorting
  useEffect(() => {
    setGroupCreatedAt((prev) => {
      let changed = false;
      const next = { ...prev };
      const now = Date.now();
      const seeded = groupCreatedSeededRef.current;

      allGroupNames.forEach((ws, idx) => {
        if (next[ws] !== undefined) return;
        changed = true;
        if (ws === 'Default') {
          next[ws] = 0;
          return;
        }
        if (seeded) {
          next[ws] = now + idx;
          return;
        }
        const wsSessions = sessions.filter((s) => (s.workspace || 'Default') === ws);
        if (wsSessions.length > 0) {
          next[ws] = Math.min(...wsSessions.map((s) => s.created_at));
        } else {
          next[ws] = now - (allGroupNames.length - idx) * 1000;
        }
      });

      groupCreatedSeededRef.current = true;
      return changed ? next : prev;
    });
  }, [allGroupNames, sessions]);

  const grouped = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const map = new Map<string, SessionInfo[]>();
    const groupIndex = new Map<string, number>();
    allGroupNames.forEach((g, idx) => groupIndex.set(g, idx));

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
    for (const arr of map.values()) {
      arr.sort((a, b) => compareSessions(a, b, sessionSortMode));
    }

    const fullGroupActivity = new Map<string, number>();
    for (const s of sessions) {
      const ws = s.workspace || 'Default';
      const act = s.last_activity_at || s.created_at;
      const cur = fullGroupActivity.get(ws) ?? -1;
      if (act > cur) fullGroupActivity.set(ws, act);
    }

    const getGroupCreated = (ws: string): number => {
      const recorded = groupCreatedAt[ws];
      if (recorded !== undefined) return recorded;
      return ws === 'Default' ? 0 : (groupIndex.get(ws) ?? 0);
    };

    const getGroupActivity = (ws: string, items: SessionInfo[]): number => {
      if (items.length > 0) {
        let maxAct = -1;
        for (const s of items) {
          const act = s.last_activity_at || s.created_at;
          if (act > maxAct) maxAct = act;
        }
        return maxAct;
      }
      const fallback = fullGroupActivity.get(ws);
      return fallback !== undefined ? fallback : getGroupCreated(ws);
    };

    const entries = Array.from(map.entries());
    entries.sort(([wsA, itemsA], [wsB, itemsB]) => {
      if (groupSortMode === 'created_desc') {
        const diff = getGroupCreated(wsB) - getGroupCreated(wsA);
        if (diff !== 0) return diff;
        const idxDiff = (groupIndex.get(wsB) ?? 0) - (groupIndex.get(wsA) ?? 0);
        return idxDiff !== 0 ? idxDiff : wsA.localeCompare(wsB);
      }
      const actDiff = getGroupActivity(wsB, itemsB) - getGroupActivity(wsA, itemsA);
      if (actDiff !== 0) return actDiff;
      const createdDiff = getGroupCreated(wsB) - getGroupCreated(wsA);
      if (createdDiff !== 0) return createdDiff;
      const idxDiff = (groupIndex.get(wsB) ?? 0) - (groupIndex.get(wsA) ?? 0);
      return idxDiff !== 0 ? idxDiff : wsA.localeCompare(wsB);
    });

    return entries;
  }, [allGroupNames, filtered, filter, sessions, groupCreatedAt, groupSortMode, sessionSortMode]);

  const orderSignature = useMemo(
    () =>
      grouped
        .map(([ws, items]) => `${ws}:${items.map((s) => s.id).join(',')}`)
        .join('|'),
    [grouped]
  );

  // Silky nested GPU FLIP animation whenever folders or sessions reorder
  useLayoutEffect(() => {
    if (!open) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const currentGroupTops = new Map<string, number>();
    const currentTops = new Map<string, number>();
    const pendingGroupMoves: Array<{ ws: string; el: HTMLDivElement; deltaY: number }> = [];
    const pendingMoves: Array<{ id: string; el: HTMLDivElement; deltaY: number }> = [];
    const appliedGroupDeltas = new Map<string, number>();

    // 1) Clear any mid-flight transforms so we measure exact destination layout rects
    groupElMapRef.current.forEach((el) => {
      el.style.transition = 'none';
      el.style.transform = '';
      el.style.zIndex = '';
    });
    rowElMapRef.current.forEach((el) => {
      el.style.transition = 'none';
      el.style.transform = '';
      el.style.zIndex = '';
    });

    // 2) Measure all target positions in one batch
    groupElMapRef.current.forEach((el, ws) => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) {
        currentGroupTops.set(ws, rect.top);
      }
    });
    rowElMapRef.current.forEach((el, id) => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) {
        currentTops.set(id, rect.top);
      }
    });

    // 3) Compute deltas (subtract parent folder's delta from child rows to avoid double-offset)
    if (!prefersReduced && !draggingSessionId) {
      if (prevGroupTopMapRef.current.size > 0) {
        currentGroupTops.forEach((newTop, ws) => {
          const prevTop = prevGroupTopMapRef.current.get(ws);
          if (prevTop === undefined) return;
          const deltaY = prevTop - newTop;
          if (Math.abs(deltaY) > 0.5 && Math.abs(deltaY) < 900) {
            const el = groupElMapRef.current.get(ws);
            if (el) {
              pendingGroupMoves.push({ ws, el, deltaY });
              appliedGroupDeltas.set(ws, deltaY);
            }
          }
        });
      }

      if (prevTopMapRef.current.size > 0) {
        currentTops.forEach((newTop, id) => {
          const prevTop = prevTopMapRef.current.get(id);
          if (prevTop === undefined) return;
          const ws = rowGroupMapRef.current.get(id);
          const parentDeltaY = ws ? appliedGroupDeltas.get(ws) ?? 0 : 0;
          const deltaY = prevTop - newTop - parentDeltaY;
          if (Math.abs(deltaY) > 0.5 && Math.abs(deltaY) < 700) {
            const el = rowElMapRef.current.get(id);
            if (el) pendingMoves.push({ id, el, deltaY });
          }
        });
      }
    }

    prevGroupTopMapRef.current = currentGroupTops;
    prevTopMapRef.current = currentTops;

    if (pendingGroupMoves.length === 0 && pendingMoves.length === 0) return;

    // 4) Invert immediately to previous visual positions
    for (const gm of pendingGroupMoves) {
      const prevTimer = groupFlipTimersRef.current.get(gm.ws);
      if (prevTimer) window.clearTimeout(prevTimer);
      gm.el.style.willChange = 'transform';
      gm.el.style.transition = 'none';
      gm.el.style.transform = `translate3d(0, ${gm.deltaY}px, 0)`;
      if (gm.deltaY > 0) gm.el.style.zIndex = '2';
    }
    for (const m of pendingMoves) {
      const prevTimer = flipCleanupTimersRef.current.get(m.id);
      if (prevTimer) window.clearTimeout(prevTimer);
      m.el.style.willChange = 'transform';
      m.el.style.transition = 'none';
      m.el.style.transform = `translate3d(0, ${m.deltaY}px, 0)`;
      if (m.deltaY > 0) m.el.style.zIndex = '2';
    }

    // Force single layout flush before playing transition
    void document.body.offsetHeight;

    // 5) Play smooth spring glide to destination
    for (const gm of pendingGroupMoves) {
      gm.el.style.transition = 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)';
      gm.el.style.transform = 'translate3d(0, 0, 0)';
      const t = window.setTimeout(() => {
        if (groupElMapRef.current.get(gm.ws) === gm.el) {
          gm.el.style.transition = '';
          gm.el.style.transform = '';
          gm.el.style.willChange = '';
          gm.el.style.zIndex = '';
        }
        groupFlipTimersRef.current.delete(gm.ws);
      }, 360);
      groupFlipTimersRef.current.set(gm.ws, t);
    }
    for (const m of pendingMoves) {
      m.el.style.transition = 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)';
      m.el.style.transform = 'translate3d(0, 0, 0)';
      const t = window.setTimeout(() => {
        if (rowElMapRef.current.get(m.id) === m.el) {
          m.el.style.transition = '';
          m.el.style.transform = '';
          m.el.style.willChange = '';
          m.el.style.zIndex = '';
        }
        flipCleanupTimersRef.current.delete(m.id);
      }, 360);
      flipCleanupTimersRef.current.set(m.id, t);
    }
  }, [orderSignature, open, draggingSessionId]);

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

  const migrateGroupTimestamp = useCallback((oldName: string, newName: string) => {
    setGroupCreatedAt((prev) => {
      const next = { ...prev };
      const existing = next[oldName];
      delete next[oldName];
      if (next[newName] === undefined) {
        next[newName] = existing ?? Date.now();
      }
      return next;
    });
  }, []);

  const commitNewGroup = () => {
    const trimmed = newGroupName.trim();
    if (trimmed) {
      setGroupCreatedAt((prev) =>
        prev[trimmed] !== undefined ? prev : { ...prev, [trimmed]: Date.now() }
      );
      onCreateGroup(trimmed);
    }
    setNewGroupName('');
    setCreatingGroup(false);
    onRefocusTerminal();
  };

  const commitRenameGroup = () => {
    if (editingGroup && editGroupName.trim() && editGroupName.trim() !== editingGroup) {
      const trimmed = editGroupName.trim();
      migrateGroupTimestamp(editingGroup, trimmed);
      onRenameGroup(editingGroup, trimmed);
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
          migrateGroupTimestamp(editingGroup, trimmed);
          onRenameGroup(editingGroup, trimmed);
        }
        setEditingGroup(null);
        setEditGroupName('');
      }
    };
    window.addEventListener('mousedown', onOutside, true);
    return () => window.removeEventListener('mousedown', onOutside, true);
  }, [editingGroup, onRenameGroup, migrateGroupTimestamp]);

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

  const startPointerDrag = (s: SessionInfo, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a')) return;

    dragRef.current = {
      sessionId: s.id,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      targetGroup: null,
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
      window.removeEventListener('keydown', onKey, true);
      document.body.style.cursor = '';
      dragRef.current = null;
      setDraggingSessionId(null);
      setDragOverGroup(null);
      setDragPointer(null);
    };

    const onKey = (ke: KeyboardEvent) => {
      if (ke.key === 'Escape') {
        cleanup();
      }
    };

    const onMove = (me: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.active) {
        const dist = Math.hypot(me.clientX - d.startX, me.clientY - d.startY);
        if (dist < 5) return;
        d.active = true;
        document.body.style.cursor = 'grabbing';
        setDraggingSessionId(d.sessionId);
      }
      setDragPointer({ x: me.clientX, y: me.clientY });

      const hitEls = document.elementsFromPoint(me.clientX, me.clientY);
      let hitGroup: string | null = null;
      for (const el of hitEls) {
        const groupEl = (el as HTMLElement).closest?.('[data-group-drop]');
        const g = groupEl?.getAttribute('data-group-drop');
        if (g) {
          hitGroup = g;
          break;
        }
      }
      d.targetGroup = hitGroup;
      setDragOverGroup((prev) => (prev === hitGroup ? prev : hitGroup));
    };

    const onEnd = (ue: PointerEvent) => {
      const d = dragRef.current;
      if (!d) {
        cleanup();
        return;
      }
      const wasActive = d.active;
      const sid = d.sessionId;
      const targetGroup = d.targetGroup;
      cleanup();

      if (wasActive) {
        suppressNextClickRef.current = Date.now() + 250;
        if (ue.type === 'pointerup' && targetGroup) {
          const session = sessionsRef.current.find((item) => item.id === sid);
          if (session && session.workspace !== targetGroup) {
            onRenameSessionRef.current(sid, { workspace: targetGroup });
            setCollapsed((prev) => ({ ...prev, [targetGroup]: false }));
          }
        }
      }
    };

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
    window.addEventListener('keydown', onKey, true);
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

    const running = isRunningStatus(s.status);
    const dotAnim = running ? 'hig-dot-running' : '';

    return (
      <div
        key={s.id}
        ref={(el) => registerRowRef(s.id, s.workspace || 'Default', el)}
        className="relative"
      >
        <div
          onPointerDown={(e) => startPointerDrag(s, e)}
          onClick={() => {
            if (Date.now() < suppressNextClickRef.current) return;
            onSelectSession(s.id);
          }}
          onDoubleClick={(e) => startEdit(s, e)}
          title="单击打开或切换窗口，按住拖拽可移至其他分组，双击重命名"
          className={`hig-sidebar-row group relative px-2.5 rounded-xl cursor-pointer touch-none ${
            compact ? 'py-1.5' : 'py-2'
          } ${isDragging ? 'opacity-45' : ''}`}
          style={{
          background: isActive
            ? 'var(--hig-blue-soft)'
            : slotNum
            ? 'var(--hig-row-hover)'
            : undefined,
          border: `1px solid ${
            isActive
              ? 'var(--hig-blue-border)'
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
            {s.kind === 'shell' ? (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-md text-[9.5px] sf-mono font-semibold shrink-0"
                style={{ background: meta.tint, color: meta.hex }}
                title={meta.label}
              >
                <AgentIcon kind="shell" size={10} />
                {sessionBadgeShort(s)}
              </span>
            ) : (
              <AgentIconTile
                kind={s.kind}
                tileSize={19}
                iconSize={13}
                title={meta.label}
              />
            )}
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
              <span
                className="px-1.5 py-0 rounded-full text-[9.5px] font-medium"
                style={{
                  background: running ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                  color: running ? 'var(--hig-green)' : 'var(--hig-label-tertiary)',
                }}
              >
                {statusLabel(s.status)}
              </span>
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
              确认删除
            </button>
          ) : (
            <div
              className="absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-0.5 pl-2 rounded-lg opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity duration-150"
              style={{
                background: isActive
                  ? 'var(--hig-blue-soft)'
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
                    ? '删除会话记录'
                    : '彻底终止并删除会话（点击两次确认，Shift+点击直接删除）'
                }
                className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <Trash2 className="w-3 h-3" />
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

        {!compact && (
          <div
            className="mt-0.5 pl-4 text-[10.5px] sf-mono truncate"
            style={{ color: 'var(--hig-label-tertiary)' }}
          >
            {s.last_preview || statusLabel(s.status)}
          </div>
        )}
        </div>
      </div>
    );
  };

  return (
    <aside
      data-state={open ? 'open' : 'closed'}
      aria-hidden={!open}
      className="hig-sidebar-shell shrink-0"
      style={{
        width: open ? `${width + 12}px` : '0px',
        transition: resizing ? 'none' : undefined,
      }}
    >
      <div
        className="hig-sidebar-inner hig-glass rounded-2xl flex flex-col overflow-hidden select-none"
        style={{
          width: `${width}px`,
          transition: resizing ? 'none' : undefined,
        }}
      >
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

          {/* Sort Mode Selector Popover (Folder & Session Dimensions) */}
          <div ref={sortMenuRef} className="relative shrink-0">
            <button
              onClick={() => setSortMenuOpen((v) => !v)}
              title={`排序：文件夹(${sortModeLabel(groupSortMode)}) · 会话(${sortModeLabel(
                sessionSortMode
              )})`}
              className="hig-icon-btn w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer"
              style={{
                background: sortMenuOpen ? 'var(--hig-blue-soft)' : 'transparent',
                color: sortMenuOpen ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
              }}
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>

            {sortMenuPresence.mounted && (
              <div
                data-state={sortMenuPresence.state}
                onMouseDown={(e) => e.stopPropagation()}
                className="hig-popover absolute right-0 top-9 z-40 w-56 rounded-2xl hig-overlay-surface p-2.5 space-y-2.5"
              >
                {/* Dimension 1: Folder / Group */}
                <div className="space-y-1">
                  <div
                    className="px-1 flex items-center justify-between text-[10.5px] font-semibold"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    <span>文件夹排序</span>
                    <span
                      className="text-[10px] font-normal"
                      style={{ color: 'var(--hig-label-tertiary)' }}
                    >
                      外层分组
                    </span>
                  </div>
                  <div
                    className="relative grid grid-cols-2 p-0.5 rounded-xl"
                    style={{
                      background: 'var(--hig-input-bg)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-[9px]"
                      style={{
                        background: 'var(--hig-blue-soft)',
                        border: '1px solid var(--hig-blue-border)',
                        transform:
                          groupSortMode === 'created_desc'
                            ? 'translate3d(100%, 0, 0)'
                            : 'translate3d(0, 0, 0)',
                        transition: 'transform 220ms var(--hig-spring-snappy)',
                      }}
                    />
                    {SORT_OPTIONS.map((opt) => {
                      const active = groupSortMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setGroupSortMode(opt.id)}
                          className="relative z-10 h-7 rounded-[9px] text-[11.5px] font-medium transition-colors duration-150 cursor-pointer"
                          style={{
                            color: active ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Dimension 2: Session inside Folder */}
                <div className="space-y-1">
                  <div
                    className="px-1 flex items-center justify-between text-[10.5px] font-semibold"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    <span>会话排序</span>
                    <span
                      className="text-[10px] font-normal"
                      style={{ color: 'var(--hig-label-tertiary)' }}
                    >
                      文件夹内
                    </span>
                  </div>
                  <div
                    className="relative grid grid-cols-2 p-0.5 rounded-xl"
                    style={{
                      background: 'var(--hig-input-bg)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-[9px]"
                      style={{
                        background: 'var(--hig-blue-soft)',
                        border: '1px solid var(--hig-blue-border)',
                        transform:
                          sessionSortMode === 'created_desc'
                            ? 'translate3d(100%, 0, 0)'
                            : 'translate3d(0, 0, 0)',
                        transition: 'transform 220ms var(--hig-spring-snappy)',
                      }}
                    />
                    {SORT_OPTIONS.map((opt) => {
                      const active = sessionSortMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setSessionSortMode(opt.id)}
                          className="relative z-10 h-7 rounded-[9px] text-[11.5px] font-medium transition-colors duration-150 cursor-pointer"
                          style={{
                            color: active ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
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

        {/* Workspace Groups with Drag & Drop + Per-Group Add/Rename/Delete */}
        <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-2.5">
          {grouped.map(([ws, items]) => {
            const isCollapsed = !!collapsed[ws];
            const isDropTarget = dragOverGroup === ws;
            const isRenamingThis = editingGroup === ws;
            const hasHiddenUnread =
              isCollapsed && items.some((s) => s.unread_count > 0);

            return (
              <div
                key={ws}
                ref={(el) => registerGroupRef(ws, el)}
                data-group-drop={ws}
                className="relative rounded-xl p-1 transition-colors duration-150"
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
                        {hasHiddenUnread && (
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0 ml-0.5"
                            style={{ background: 'var(--hig-blue)' }}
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
                              setGroupCreatedAt((prev) => {
                                if (prev[ws] === undefined) return prev;
                                const next = { ...prev };
                                delete next[ws];
                                return next;
                              });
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
                                <AgentIconTile kind={p.kind} tileSize={20} iconSize={13} />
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
                  <div className="min-h-0">
                    <div className="pt-1 pb-1.5 px-0.5 space-y-1">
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
              </div>
            );
          })}

          {exitedCount > 0 && (
            <div className="pt-1 px-1 flex items-center gap-1.5">
              <button
                onClick={onResumeAllExited}
                title="原地恢复所有已保存/已退出会话（自动续接各 Agent 上次对话）"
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
                    <AgentIcon kind={preset.kind} size={13} />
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

      {/* Floating drag ghost pill (Pointer Events DnD — works reliably on Windows WebView2 & macOS WKWebView) */}
      {draggingSessionId && dragPointer && (() => {
        const dragged = sessions.find((item) => item.id === draggingSessionId);
        if (!dragged) return null;
        const dm = AGENT_META[dragged.kind];
        const canDrop = Boolean(dragOverGroup && dragOverGroup !== dragged.workspace);
        return (
          <div
            className="fixed z-50 pointer-events-none px-2.5 py-1.5 rounded-full hig-sheet inline-flex items-center gap-1.5 shadow-lg"
            style={{
              left: dragPointer.x + 12,
              top: dragPointer.y + 12,
              border: `1px solid ${canDrop ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'}`,
            }}
          >
            {dragged.kind === 'shell' ? (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded text-[9.5px] sf-mono font-semibold"
                style={{ background: dm.tint, color: dm.hex }}
              >
                <AgentIcon kind="shell" size={10} />
                {sessionBadgeShort(dragged)}
              </span>
            ) : (
              <AgentIconTile kind={dragged.kind} tileSize={18} iconSize={12} />
            )}
            <span
              className="text-[12px] font-medium sf-mono"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              @{dragged.name}
            </span>
            {canDrop && dragOverGroup && (
              <span
                className="text-[11px] font-semibold"
                style={{ color: 'var(--hig-blue)' }}
              >
                → {dragOverGroup}
              </span>
            )}
          </div>
        );
      })()}
    </aside>
  );
};
