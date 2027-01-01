import { useEffect, useRef } from 'react';

interface ShortcutHandlers {
  isMac: boolean;
  onCommandPalette: () => void;
  onJumpAttention: () => void;
  onToggleOverview: () => void;
  onToggleComms: () => void;
  onToggleBrowser: () => void;
  onToggleSidebar: () => void;
  onToggleSearch: () => void;
  onNewSession: () => void;
  onOpenSettings: () => void;
  onNewShell: (useProxy: boolean) => void;
  onCloseActive: () => void;
  onToggleSplit: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onJumpIndex: (index: number) => void;
}

export function useShortcuts(handlers: ShortcutHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const h = handlersRef.current;
      // On macOS, strictly require Command (metaKey) and NEVER hijack Control (ctrlKey),
      // so native terminal Ctrl+C / Ctrl+K / Ctrl+J / Ctrl+N / Ctrl+G / Ctrl+T / Ctrl+\ work untouched!
      // On Windows/Linux, use Ctrl+Shift for terminal-conflicting keys (or Ctrl for safe palette/digits).
      const mod = h.isMac
        ? e.metaKey && !e.ctrlKey && !e.altKey
        : e.ctrlKey && !e.metaKey && !e.altKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === ',') {
        e.preventDefault();
        h.onOpenSettings();
      } else if (key === 'k') {
        e.preventDefault();
        h.onCommandPalette();
      } else if (key === 'j') {
        if (!h.isMac && !e.shiftKey) return;
        e.preventDefault();
        h.onJumpAttention();
      } else if (key === 'g') {
        if (!h.isMac && !e.shiftKey) return;
        e.preventDefault();
        h.onToggleOverview();
      } else if (key === 'm' && e.shiftKey) {
        e.preventDefault();
        h.onToggleComms();
      } else if (key === 'b' && e.shiftKey) {
        e.preventDefault();
        h.onToggleBrowser();
      } else if (key === 'b' && !e.shiftKey) {
        if (!h.isMac) return;
        e.preventDefault();
        h.onToggleSidebar();
      } else if (key === 'f' && !e.shiftKey) {
        if (!h.isMac) return;
        e.preventDefault();
        h.onToggleSearch();
      } else if (key === 'f' && e.shiftKey && !h.isMac) {
        e.preventDefault();
        h.onToggleSearch();
      } else if (key === 'n' && !e.shiftKey) {
        if (!h.isMac) return;
        e.preventDefault();
        h.onNewSession();
      } else if (key === 't') {
        if (!h.isMac && !e.shiftKey) return;
        e.preventDefault();
        h.onNewShell(h.isMac ? e.shiftKey : false);
      } else if (key === 'w' && !e.shiftKey) {
        if (!h.isMac) return;
        e.preventDefault();
        h.onCloseActive();
      } else if (key === '\\') {
        e.preventDefault();
        h.onToggleSplit();
      } else if (key === '=' || key === '+') {
        e.preventDefault();
        h.onZoomIn();
      } else if (key === '-') {
        e.preventDefault();
        h.onZoomOut();
      } else if (key === '0' && !e.shiftKey) {
        e.preventDefault();
        h.onZoomReset();
      } else if (!e.shiftKey && /^[1-9]$/.test(key)) {
        e.preventDefault();
        h.onJumpIndex(parseInt(key, 10) - 1);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
