import { useEffect } from 'react';

interface ShortcutHandlers {
  isMac: boolean;
  onCommandPalette: () => void;
  onJumpAttention: () => void;
  onToggleOverview: () => void;
  onToggleComms: () => void;
  onToggleSidebar: () => void;
  onToggleSearch: () => void;
  onNewSession: () => void;
  onNewShell: (useProxy: boolean) => void;
  onCloseActive: () => void;
  onToggleSplit: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onJumpIndex: (index: number) => void;
}

export function useShortcuts(handlers: ShortcutHandlers) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // On macOS, strictly require Command (metaKey) and NEVER hijack Control (ctrlKey),
      // so native terminal Ctrl+C / Ctrl+K / Ctrl+J / Ctrl+N / Ctrl+G / Ctrl+T / Ctrl+\ work untouched!
      // On Windows/Linux, use Ctrl+Shift for terminal-conflicting keys (or Ctrl for safe palette/digits).
      const mod = handlers.isMac
        ? e.metaKey && !e.ctrlKey && !e.altKey
        : e.ctrlKey && !e.metaKey && !e.altKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        handlers.onCommandPalette();
      } else if (key === 'j') {
        if (!handlers.isMac && !e.shiftKey) return;
        e.preventDefault();
        handlers.onJumpAttention();
      } else if (key === 'g') {
        if (!handlers.isMac && !e.shiftKey) return;
        e.preventDefault();
        handlers.onToggleOverview();
      } else if (key === 'm' && e.shiftKey) {
        e.preventDefault();
        handlers.onToggleComms();
      } else if (key === 'b' && !e.shiftKey) {
        if (!handlers.isMac) return;
        e.preventDefault();
        handlers.onToggleSidebar();
      } else if (key === 'f' && !e.shiftKey) {
        if (!handlers.isMac) return;
        e.preventDefault();
        handlers.onToggleSearch();
      } else if (key === 'f' && e.shiftKey && !handlers.isMac) {
        e.preventDefault();
        handlers.onToggleSearch();
      } else if (key === 'n' && !e.shiftKey) {
        if (!handlers.isMac) return;
        e.preventDefault();
        handlers.onNewSession();
      } else if (key === 't') {
        if (!handlers.isMac && !e.shiftKey) return;
        e.preventDefault();
        handlers.onNewShell(handlers.isMac ? e.shiftKey : false);
      } else if (key === 'w' && !e.shiftKey) {
        if (!handlers.isMac) return;
        e.preventDefault();
        handlers.onCloseActive();
      } else if (key === '\\') {
        e.preventDefault();
        handlers.onToggleSplit();
      } else if (key === '=' || key === '+') {
        e.preventDefault();
        handlers.onZoomIn();
      } else if (key === '-') {
        e.preventDefault();
        handlers.onZoomOut();
      } else if (key === '0' && !e.shiftKey) {
        e.preventDefault();
        handlers.onZoomReset();
      } else if (!e.shiftKey && /^[1-9]$/.test(key)) {
        e.preventDefault();
        handlers.onJumpIndex(parseInt(key, 10) - 1);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handlers]);
}
