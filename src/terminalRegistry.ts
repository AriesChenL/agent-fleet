import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { base64ToUint8Array, fleetApi } from './api';
import type { ThemeMode } from './types';

export interface TerminalEntry {
  sessionId: string;
  term: Terminal;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
  hostEl: HTMLDivElement;
  opened: boolean;
  webglLoaded: boolean;
  replayed: boolean;
  pendingWrites: Uint8Array[];
  scrollListeners: Set<(scrolledUp: boolean) => void>;
}

const DARK_THEME: ITheme = {
  background: '#121214',
  foreground: '#ececef',
  cursor: '#0a84ff',
  cursorAccent: '#121214',
  selectionBackground: 'rgba(10, 132, 255, 0.30)',
  black: '#1c1c1e',
  red: '#ff453a',
  green: '#30d158',
  yellow: '#ffd60a',
  blue: '#0a84ff',
  magenta: '#bf5af2',
  cyan: '#64d2ff',
  white: '#e5e5ea',
  brightBlack: '#636366',
  brightRed: '#ff6961',
  brightGreen: '#4cd964',
  brightYellow: '#ffe047',
  brightBlue: '#409cff',
  brightMagenta: '#da8fff',
  brightCyan: '#70d7ff',
  brightWhite: '#ffffff',
};

const LIGHT_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#1d1d1f',
  cursor: '#007aff',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(0, 122, 255, 0.22)',
  black: '#1d1d1f',
  red: '#d70015',
  green: '#248a3d',
  yellow: '#b25000',
  blue: '#007aff',
  magenta: '#8944ab',
  cyan: '#0071a4',
  white: '#e5e5ea',
  brightBlack: '#6e6e73',
  brightRed: '#ff3b30',
  brightGreen: '#28cd41',
  brightYellow: '#ff9500',
  brightBlue: '#007aff',
  brightMagenta: '#af52de',
  brightCyan: '#32ade6',
  brightWhite: '#ffffff',
};

class TerminalRegistry {
  private map = new Map<string, TerminalEntry>();
  private fontSize = 13;
  private fontFamily = '"SF Mono", ui-monospace, Menlo, Consolas, monospace';
  private lineHeight = 1.28;
  private themeMode: ThemeMode = 'dark';

  private currentTheme(): ITheme {
    return this.themeMode === 'light' ? LIGHT_THEME : DARK_THEME;
  }

  setTheme(mode: ThemeMode) {
    this.themeMode = mode;
    const theme = this.currentTheme();
    for (const entry of this.map.values()) {
      entry.term.options.theme = theme;
    }
  }

  setAppearance(fontSize: number, fontFamily: string, lineHeight = 1.28) {
    this.fontSize = fontSize;
    this.fontFamily = fontFamily || '"SF Mono", ui-monospace, Menlo, Consolas, monospace';
    this.lineHeight = Math.max(1.0, Math.min(1.8, lineHeight || 1.28));
    for (const entry of this.map.values()) {
      entry.term.options.fontSize = this.fontSize;
      entry.term.options.fontFamily = this.fontFamily;
      entry.term.options.lineHeight = this.lineHeight;
      if (entry.opened) {
        this.fitAndSync(entry);
      }
    }
  }

  getOrCreate(sessionId: string): TerminalEntry {
    const existing = this.map.get(sessionId);
    if (existing) return existing;

    const hostEl = document.createElement('div');
    hostEl.className = 'w-full h-full';

    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      lineHeight: this.lineHeight,
      scrollback: 10000,
      smoothScrollDuration: 0,
      macOptionIsMeta: true,
      theme: this.currentTheme(),
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(new WebLinksAddon());

    term.onData((data) => {
      fleetApi.writePty(sessionId, data).catch(() => {});
    });

    const scrollListeners = new Set<(scrolledUp: boolean) => void>();
    const emitScroll = () => {
      const buf = term.buffer.active;
      const scrolledUp = buf.baseY - buf.viewportY > 3;
      for (const cb of scrollListeners) cb(scrolledUp);
    };
    term.onScroll(emitScroll);
    term.onLineFeed(emitScroll);

    const entry: TerminalEntry = {
      sessionId,
      term,
      fitAddon,
      searchAddon,
      hostEl,
      opened: false,
      webglLoaded: false,
      replayed: false,
      pendingWrites: [],
      scrollListeners,
    };

    this.map.set(sessionId, entry);
    return entry;
  }

  subscribeScroll(sessionId: string, cb: (scrolledUp: boolean) => void): () => void {
    const entry = this.getOrCreate(sessionId);
    entry.scrollListeners.add(cb);
    const buf = entry.term.buffer.active;
    cb(buf.baseY - buf.viewportY > 3);
    return () => {
      entry.scrollListeners.delete(cb);
    };
  }

  attach(sessionId: string, container: HTMLElement): TerminalEntry {
    const entry = this.getOrCreate(sessionId);
    if (entry.hostEl.parentElement !== container) {
      container.innerHTML = '';
      container.appendChild(entry.hostEl);
    }

    if (!entry.opened) {
      entry.term.open(entry.hostEl);
      entry.opened = true;

      if (entry.pendingWrites.length > 0) {
        for (const chunk of entry.pendingWrites) {
          entry.term.write(chunk);
        }
        entry.pendingWrites = [];
      }

      if (!entry.webglLoaded) {
        try {
          const webgl = new WebglAddon();
          webgl.onContextLoss(() => {
            try {
              webgl.dispose();
            } catch {
              // ignore
            }
          });
          entry.term.loadAddon(webgl);
          entry.webglLoaded = true;
        } catch {
          // Canvas fallback
        }
      }

      if (!entry.replayed) {
        entry.replayed = true;
        fleetApi
          .getSessionReplay(sessionId)
          .then((b64) => {
            if (b64 && entry.term.buffer.active.length <= 1) {
              entry.term.write(base64ToUint8Array(b64));
            }
          })
          .catch(() => {});
      }
    }

    this.fitAndSync(entry);
    return entry;
  }

  fitAndSync(entry: TerminalEntry) {
    if (!entry.opened || !entry.hostEl.isConnected) return;
    const rect = entry.hostEl.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    try {
      entry.fitAddon.fit();
      const { cols, rows } = entry.term;
      if (cols >= 10 && rows >= 4) {
        fleetApi.resizePty(entry.sessionId, cols, rows).catch(() => {});
      }
    } catch {
      // ignore transient resize errors
    }
  }

  findNext(sessionId: string, query: string): boolean {
    const entry = this.map.get(sessionId);
    if (!entry || !query) return false;
    return entry.searchAddon.findNext(query, {
      caseSensitive: false,
      incremental: false,
    });
  }

  findPrevious(sessionId: string, query: string): boolean {
    const entry = this.map.get(sessionId);
    if (!entry || !query) return false;
    return entry.searchAddon.findPrevious(query, {
      caseSensitive: false,
    });
  }

  clearSearch(sessionId: string) {
    const entry = this.map.get(sessionId);
    entry?.searchAddon.clearDecorations();
  }

  scrollToBottom(sessionId: string) {
    const entry = this.map.get(sessionId);
    if (!entry) return;
    entry.term.scrollToBottom();
    entry.term.focus();
  }

  focus(sessionId: string) {
    const entry = this.map.get(sessionId);
    if (entry?.opened) {
      entry.term.focus();
    }
  }

  writeBase64(sessionId: string, b64: string) {
    const bytes = base64ToUint8Array(b64);
    const entry = this.getOrCreate(sessionId);
    if (entry.opened) {
      entry.term.write(bytes);
    } else {
      entry.pendingWrites.push(bytes);
      if (entry.pendingWrites.length > 400) {
        entry.pendingWrites.splice(0, entry.pendingWrites.length - 400);
      }
    }
  }

  dispose(sessionId: string) {
    const entry = this.map.get(sessionId);
    if (!entry) return;
    try {
      entry.term.dispose();
    } catch {
      // ignore
    }
    entry.scrollListeners.clear();
    entry.hostEl.remove();
    this.map.delete(sessionId);
  }
}

export const terminalRegistry = new TerminalRegistry();
