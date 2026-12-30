import { useEffect } from 'react';

interface ShortcutHandlers {
  onCommandPalette: () => void;
  onJumpAttention: () => void;
  onToggleOverview: () => void;
  onToggleComms: () => void;
  onNewSession: () => void;
  onNewShell: () => void;
  onToggleSplit: () => void;
  onJumpIndex: (index: number) => void;
}

export function useShortcuts(handlers: ShortcutHandlers) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        handlers.onCommandPalette();
      } else if (key === 'j') {
        e.preventDefault();
        handlers.onJumpAttention();
      } else if (key === 'g') {
        e.preventDefault();
        handlers.onToggleOverview();
      } else if (key === 'm' && e.shiftKey) {
        e.preventDefault();
        handlers.onToggleComms();
      } else if (key === 'n') {
        e.preventDefault();
        handlers.onNewSession();
      } else if (key === 't' && !e.shiftKey) {
        e.preventDefault();
        handlers.onNewShell();
      } else if (key === '\\') {
        e.preventDefault();
        handlers.onToggleSplit();
      } else if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(key)) {
        e.preventDefault();
        handlers.onJumpIndex(parseInt(key, 10) - 1);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handlers]);
}
