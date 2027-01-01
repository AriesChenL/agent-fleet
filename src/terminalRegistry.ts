import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { base64ToUint8Array, fleetApi } from './api';
import { preloadTerminalFont } from './fonts';
import type { ThemeMode } from './types';

const DEFAULT_SCROLLBACK = 5000;
const MAX_BG_BUFFER_BYTES = 384 * 1024;
const MAX_DISPOSED_IDS = 256;

interface PendingBuffer {
  chunks: Uint8Array[];
  bytes: number;
  overflowed: boolean;
}

export interface TerminalEntry {
  sessionId: string;
  term: Terminal;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
  webglAddon: WebglAddon | null;
  hostEl: HTMLDivElement;
  opened: boolean;
  attached: boolean;
  webglLoaded: boolean;
  replayed: boolean;
  needsReplay: boolean;
  appliedThemeVersion: number;
  appliedAppearanceVersion: number;
  lastCols: number;
  lastRows: number;
  lastScrolledUp: boolean;
  savedViewportY: number;
  savedAtBottom: boolean;
  scrollRafId: number | null;
  writeRafId: number | null;
  pendingWrites: Uint8Array[];
  pendingBytes: number;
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

function mergeChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

function readInitialThemeMode(): ThemeMode {
  if (typeof window !== 'undefined') {
    const saved = window.localStorage.getItem('agent-fleet-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  }
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') return attr;
  }
  return 'dark';
}

class TerminalRegistry {
  private map = new Map<string, TerminalEntry>();
  private unopenedBuffers = new Map<string, PendingBuffer>();
  private disposedIds = new Set<string>();
  private fontSize = 13;
  private fontFamily = '"JetBrains Mono", "Microsoft YaHei UI", "PingFang SC", ui-monospace, Menlo, Consolas, monospace';
  private lineHeight = 1.28;
  private themeMode: ThemeMode = readInitialThemeMode();
  private themeVersion = 1;
  private appearanceVersion = 1;
  private fontLoadSeq = 0;

  constructor() {
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      const observer = new MutationObserver(() => {
        const attr = document.documentElement.getAttribute('data-theme');
        if (attr === 'light' || attr === 'dark') {
          this.setTheme(attr);
        }
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
  }

  private currentTheme(): ITheme {
    return this.themeMode === 'light' ? LIGHT_THEME : DARK_THEME;
  }

  private applyThemeToEntry(entry: TerminalEntry, force = false) {
    const target = this.currentTheme();
    const currentBg = entry.term.options.theme?.background;
    if (
      !force &&
      entry.appliedThemeVersion === this.themeVersion &&
      currentBg === target.background
    ) {
      return;
    }
    entry.term.options.theme = { ...target };
    entry.appliedThemeVersion = this.themeVersion;
    const viewport = entry.hostEl.querySelector('.xterm-viewport') as HTMLElement | null;
    if (viewport && target.background) {
      viewport.style.backgroundColor = target.background;
    }
    if (entry.opened && entry.attached) {
      try {
        entry.term.clearTextureAtlas();
      } catch {
        // ignore if renderer not ready
      }
      if (entry.term.rows > 0) {
        entry.term.refresh(0, entry.term.rows - 1);
      }
    }
  }

  private refreshEntryGlyphs(entry: TerminalEntry, shouldFit: boolean) {
    if (!entry.opened || !entry.attached) return;
    try {
      entry.term.clearTextureAtlas();
    } catch {
      // ignore if canvas renderer or disposed
    }
    if (shouldFit) {
      this.fitAndSync(entry);
    }
    if (entry.term.rows > 0) {
      entry.term.refresh(0, entry.term.rows - 1);
    }
  }

  private scheduleFontAtlasRefresh(fontStack: string) {
    const seq = ++this.fontLoadSeq;
    void preloadTerminalFont(fontStack).then(() => {
      if (seq !== this.fontLoadSeq) return;
      for (const entry of this.map.values()) {
        if (entry.opened && entry.attached) {
          this.refreshEntryGlyphs(entry, true);
        }
      }
    });
  }

  private applyAppearanceToEntry(entry: TerminalEntry, shouldFit: boolean) {
    if (entry.appliedAppearanceVersion === this.appearanceVersion) return;
    let changed = false;
    if (entry.term.options.fontSize !== this.fontSize) {
      entry.term.options.fontSize = this.fontSize;
      changed = true;
    }
    if (entry.term.options.fontFamily !== this.fontFamily) {
      entry.term.options.fontFamily = this.fontFamily;
      changed = true;
    }
    if (entry.term.options.lineHeight !== this.lineHeight) {
      entry.term.options.lineHeight = this.lineHeight;
      changed = true;
    }
    entry.appliedAppearanceVersion = this.appearanceVersion;
    if (changed && shouldFit && entry.opened && entry.attached) {
      this.refreshEntryGlyphs(entry, true);
    }
  }

  setTheme(mode: ThemeMode) {
    const changed = this.themeMode !== mode;
    this.themeMode = mode;
    if (changed) {
      this.themeVersion += 1;
    }
    // Always sync attached terminals (self-heals after HMR or WebGL context restore)
    for (const entry of this.map.values()) {
      if (entry.attached) {
        this.applyThemeToEntry(entry, changed);
      }
    }
  }

  setAppearance(fontSize: number, fontFamily: string, lineHeight = 1.28) {
    const nextFamily =
      fontFamily ||
      '"JetBrains Mono", "Microsoft YaHei UI", "PingFang SC", ui-monospace, Menlo, Consolas, monospace';
    const nextLineHeight = Math.max(1.0, Math.min(1.8, lineHeight || 1.28));
    if (
      this.fontSize === fontSize &&
      this.fontFamily === nextFamily &&
      this.lineHeight === nextLineHeight
    ) {
      return;
    }
    this.fontSize = fontSize;
    this.fontFamily = nextFamily;
    this.lineHeight = nextLineHeight;
    this.appearanceVersion += 1;
    // Update attached terminals immediately; detached terminals update lazily on attach
    for (const entry of this.map.values()) {
      if (entry.attached) {
        this.applyAppearanceToEntry(entry, true);
      }
    }
    this.scheduleFontAtlasRefresh(nextFamily);
  }

  private loadWebgl(entry: TerminalEntry) {
    if (entry.webglLoaded || !entry.opened || !entry.attached) return;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        entry.webglAddon = null;
        entry.webglLoaded = false;
        try {
          webgl.dispose();
        } catch {
          // ignore
        }
      });
      entry.term.loadAddon(webgl);
      entry.webglAddon = webgl;
      entry.webglLoaded = true;
    } catch {
      entry.webglAddon = null;
      entry.webglLoaded = false;
    }
  }

  private releaseWebgl(entry: TerminalEntry) {
    if (!entry.webglAddon) {
      entry.webglLoaded = false;
      return;
    }
    const addon = entry.webglAddon;
    entry.webglAddon = null;
    entry.webglLoaded = false;
    // Explicitly release the WebGL context slot so WKWebView never hits its 8-16 context cap
    try {
      const canvases = entry.hostEl.querySelectorAll('canvas');
      canvases.forEach((canvas) => {
        try {
          const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
          gl?.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore
    }
    try {
      addon.dispose();
    } catch {
      // ignore
    }
  }

  private scheduleScrollNotify(entry: TerminalEntry) {
    if (entry.scrollListeners.size === 0 || entry.scrollRafId !== null) return;
    entry.scrollRafId = window.requestAnimationFrame(() => {
      entry.scrollRafId = null;
      if (this.map.get(entry.sessionId) !== entry) return;
      const buf = entry.term.buffer.active;
      const scrolledUp = buf.baseY - buf.viewportY > 3;
      if (scrolledUp !== entry.lastScrolledUp) {
        entry.lastScrolledUp = scrolledUp;
        for (const cb of entry.scrollListeners) cb(scrolledUp);
      }
    });
  }

  private flushPendingWrites(entry: TerminalEntry) {
    if (entry.pendingWrites.length === 0) return;
    const merged = mergeChunks(entry.pendingWrites, entry.pendingBytes);
    entry.pendingWrites = [];
    entry.pendingBytes = 0;
    entry.term.write(merged);
  }

  private scheduleWriteFlush(entry: TerminalEntry) {
    if (entry.writeRafId !== null) return;
    entry.writeRafId = window.requestAnimationFrame(() => {
      entry.writeRafId = null;
      if (this.map.get(entry.sessionId) !== entry || !entry.opened || !entry.attached) {
        return;
      }
      this.flushPendingWrites(entry);
    });
  }

  getOrCreate(sessionId: string): TerminalEntry {
    this.disposedIds.delete(sessionId);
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
      scrollback: DEFAULT_SCROLLBACK,
      smoothScrollDuration: 0,
      macOptionIsMeta: true,
      fastScrollModifier: 'shift',
      fastScrollSensitivity: 6,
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

    const unopened = this.unopenedBuffers.get(sessionId);
    this.unopenedBuffers.delete(sessionId);

    const entry: TerminalEntry = {
      sessionId,
      term,
      fitAddon,
      searchAddon,
      webglAddon: null,
      hostEl,
      opened: false,
      attached: false,
      webglLoaded: false,
      replayed: false,
      needsReplay: unopened?.overflowed ?? false,
      appliedThemeVersion: this.themeVersion,
      appliedAppearanceVersion: this.appearanceVersion,
      lastCols: 0,
      lastRows: 0,
      lastScrolledUp: false,
      savedViewportY: 0,
      savedAtBottom: true,
      scrollRafId: null,
      writeRafId: null,
      pendingWrites: unopened && !unopened.overflowed ? unopened.chunks : [],
      pendingBytes: unopened && !unopened.overflowed ? unopened.bytes : 0,
      scrollListeners: new Set(),
    };

    const onViewportChange = () => this.scheduleScrollNotify(entry);
    term.onScroll(onViewportChange);
    term.onLineFeed(onViewportChange);

    this.map.set(sessionId, entry);
    return entry;
  }

  subscribeScroll(sessionId: string, cb: (scrolledUp: boolean) => void): () => void {
    const entry = this.getOrCreate(sessionId);
    entry.scrollListeners.add(cb);
    const buf = entry.term.buffer.active;
    const scrolledUp = buf.baseY - buf.viewportY > 3;
    entry.lastScrolledUp = scrolledUp;
    cb(scrolledUp);
    return () => {
      entry.scrollListeners.delete(cb);
    };
  }

  attach(sessionId: string, container: HTMLElement): TerminalEntry {
    const entry = this.getOrCreate(sessionId);
    entry.attached = true;

    if (entry.hostEl.parentElement !== container) {
      container.innerHTML = '';
      container.appendChild(entry.hostEl);
    }

    const domTheme = readInitialThemeMode();
    if (domTheme !== this.themeMode) {
      this.themeMode = domTheme;
      this.themeVersion += 1;
    }

    this.applyThemeToEntry(entry);
    this.applyAppearanceToEntry(entry, false);

    if (!entry.opened) {
      entry.term.open(entry.hostEl);
      entry.opened = true;
      this.loadWebgl(entry);
      this.applyThemeToEntry(entry, true);
      this.scheduleFontAtlasRefresh(this.fontFamily);

      if (entry.needsReplay || (!entry.replayed && entry.pendingBytes === 0)) {
        entry.replayed = true;
        entry.needsReplay = false;
        entry.pendingWrites = [];
        entry.pendingBytes = 0;
        fleetApi
          .getSessionReplay(sessionId)
          .then((b64) => {
            if (this.map.get(sessionId) !== entry) return;
            if (b64) {
              entry.term.write(base64ToUint8Array(b64));
            }
          })
          .catch(() => {});
      } else {
        entry.replayed = true;
        this.flushPendingWrites(entry);
      }
    } else {
      // Re-attaching an already-opened terminal: re-acquire WebGL, flush buffered bg output,
      // and restore exact scroll position (prevents WKWebView scrollTop=0 reset on DOM re-insert).
      this.loadWebgl(entry);
      this.applyThemeToEntry(entry, true);
      if (entry.needsReplay) {
        entry.needsReplay = false;
        entry.pendingWrites = [];
        entry.pendingBytes = 0;
        entry.term.reset();
        fleetApi
          .getSessionReplay(sessionId)
          .then((b64) => {
            if (this.map.get(sessionId) !== entry) return;
            if (b64) {
              entry.term.write(base64ToUint8Array(b64));
            }
          })
          .catch(() => {});
      } else if (entry.pendingWrites.length > 0) {
        this.flushPendingWrites(entry);
      }
    }

    this.fitAndSync(entry);

    // Restore saved scroll position after DOM layout settles
    const savedAtBottom = entry.savedAtBottom;
    const savedY = entry.savedViewportY;
    window.requestAnimationFrame(() => {
      if (this.map.get(sessionId) !== entry || !entry.attached || !entry.opened) return;
      if (savedAtBottom) {
        entry.term.scrollToBottom();
      } else {
        entry.term.scrollToLine(savedY);
      }
      if (entry.term.rows > 0) {
        entry.term.refresh(0, entry.term.rows - 1);
      }
      this.scheduleScrollNotify(entry);
    });

    return entry;
  }

  detach(sessionId: string) {
    const entry = this.map.get(sessionId);
    if (!entry) return;

    if (entry.opened) {
      const buf = entry.term.buffer.active;
      entry.savedViewportY = buf.viewportY;
      entry.savedAtBottom = buf.baseY - buf.viewportY <= 1;
    }

    entry.attached = false;
    if (entry.writeRafId !== null) {
      window.cancelAnimationFrame(entry.writeRafId);
      entry.writeRafId = null;
    }
    if (entry.scrollRafId !== null) {
      window.cancelAnimationFrame(entry.scrollRafId);
      entry.scrollRafId = null;
    }

    // Release WebGL context immediately when not visible so active contexts stay <= visible panes (max 4)
    this.releaseWebgl(entry);
  }

  fitAndSync(entry: TerminalEntry, forceSync = false) {
    if (!entry.opened || !entry.attached || !entry.hostEl.isConnected) return;
    const rect = entry.hostEl.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    try {
      entry.fitAddon.fit();
      const { cols, rows } = entry.term;
      if (cols >= 10 && rows >= 4 && (forceSync || cols !== entry.lastCols || rows !== entry.lastRows)) {
        entry.lastCols = cols;
        entry.lastRows = rows;
        fleetApi.resizePty(entry.sessionId, cols, rows).catch(() => {});
      }
    } catch {
      // ignore transient resize errors
    }
  }

  findNext(sessionId: string, query: string, incremental = false): boolean {
    const entry = this.map.get(sessionId);
    if (!entry || !query) return false;
    return entry.searchAddon.findNext(query, {
      caseSensitive: false,
      incremental,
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

  clearScrollback(sessionId: string) {
    const entry = this.map.get(sessionId);
    if (!entry?.opened) return;
    entry.term.clear();
    entry.lastScrolledUp = false;
    for (const cb of entry.scrollListeners) cb(false);
  }

  clearAllScrollbacks(): number {
    let cleared = 0;
    for (const entry of this.map.values()) {
      if (entry.opened) {
        entry.term.clear();
        entry.lastScrolledUp = false;
        for (const cb of entry.scrollListeners) cb(false);
        cleared += 1;
      }
    }
    return cleared;
  }

  scrollToBottom(sessionId: string) {
    const entry = this.map.get(sessionId);
    if (!entry?.opened) return;
    entry.savedAtBottom = true;
    entry.term.scrollToBottom();
    entry.term.focus();
  }

  focus(sessionId: string) {
    const entry = this.map.get(sessionId);
    if (entry?.opened && entry.attached) {
      entry.term.focus();
    }
  }

  writeBase64(sessionId: string, b64: string) {
    // Ignore trailing chunks from already-closed sessions so zombie entries can never resurrect
    if (this.disposedIds.has(sessionId)) return;

    const bytes = base64ToUint8Array(b64);
    const entry = this.map.get(sessionId);

    if (!entry) {
      // Never-opened session: keep a lightweight byte-capped buffer instead of eagerly instantiating Terminal
      let buf = this.unopenedBuffers.get(sessionId);
      if (!buf) {
        buf = { chunks: [], bytes: 0, overflowed: false };
        this.unopenedBuffers.set(sessionId, buf);
      }
      if (buf.overflowed) return;
      if (buf.bytes + bytes.length > MAX_BG_BUFFER_BYTES) {
        buf.chunks = [];
        buf.bytes = 0;
        buf.overflowed = true;
      } else {
        buf.chunks.push(bytes);
        buf.bytes += bytes.length;
      }
      return;
    }

    if (entry.opened && entry.attached) {
      // Visible terminal: coalesce incoming chunks and flush once per animation frame
      entry.pendingWrites.push(bytes);
      entry.pendingBytes += bytes.length;
      this.scheduleWriteFlush(entry);
    } else {
      // Detached/background terminal: buffer raw bytes up to cap without blocking main thread on VT parsing
      if (entry.needsReplay) return;
      if (entry.pendingBytes + bytes.length > MAX_BG_BUFFER_BYTES) {
        entry.pendingWrites = [];
        entry.pendingBytes = 0;
        entry.needsReplay = true;
      } else {
        entry.pendingWrites.push(bytes);
        entry.pendingBytes += bytes.length;
      }
    }
  }

  dispose(sessionId: string) {
    this.disposedIds.add(sessionId);
    if (this.disposedIds.size > MAX_DISPOSED_IDS) {
      const oldest = this.disposedIds.values().next().value;
      if (oldest !== undefined) this.disposedIds.delete(oldest);
    }
    this.unopenedBuffers.delete(sessionId);

    const entry = this.map.get(sessionId);
    if (!entry) return;
    if (entry.writeRafId !== null) {
      window.cancelAnimationFrame(entry.writeRafId);
      entry.writeRafId = null;
    }
    if (entry.scrollRafId !== null) {
      window.cancelAnimationFrame(entry.scrollRafId);
      entry.scrollRafId = null;
    }
    this.releaseWebgl(entry);
    try {
      entry.term.dispose();
    } catch {
      // ignore
    }
    entry.pendingWrites = [];
    entry.pendingBytes = 0;
    entry.scrollListeners.clear();
    entry.hostEl.remove();
    this.map.delete(sessionId);
  }
}

export const terminalRegistry = new TerminalRegistry();

// Prevent Vite HMR from splitting the singleton across hot updates (which would leave
// already-mounted xterm instances orphaned from theme/appearance updates).
const hmr = (import.meta as ImportMeta & { hot?: { decline?: () => void } }).hot;
if (hmr?.decline) {
  hmr.decline();
}
