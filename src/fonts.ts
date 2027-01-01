// Only load the default primary font upfront to keep initial CSS/font memory tiny;
// the other 11 bundled developer fonts load lazily on demand (active config or Settings gallery).
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/600.css';

const CJK_FALLBACK = '"Microsoft YaHei UI", "PingFang SC", "Noto Sans Mono CJK SC", monospace';

export interface FontPreset {
  id: string;
  label: string;
  tag: string;
  desc: string;
  bundled: boolean;
  primaryFamily: string;
  value: string;
}

export const BUNDLED_FONT_PRESETS: FontPreset[] = [
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    tag: '开发者首选',
    desc: '字形高挑锐利，0/O 与 1/l/I 极易区分',
    bundled: true,
    primaryFamily: 'JetBrains Mono',
    value: `"JetBrains Mono", ${CJK_FALLBACK}`,
  },
  {
    id: 'maple-mono',
    label: 'Maple Mono',
    tag: '圆润护眼',
    desc: '圆角现代编程体，长时间盯屏柔和不累',
    bundled: true,
    primaryFamily: 'Maple Mono',
    value: `"Maple Mono", "Maple Mono NF CN", ${CJK_FALLBACK}`,
  },
  {
    id: 'geist-mono',
    label: 'Geist Mono',
    tag: '极简现代',
    desc: 'Vercel 出品，现代 AI IDE 质感',
    bundled: true,
    primaryFamily: 'Geist Mono Variable',
    value: `"Geist Mono Variable", "Geist Mono", ${CJK_FALLBACK}`,
  },
  {
    id: 'fira-code',
    label: 'Fira Code',
    tag: '经典编程',
    desc: '几何比例经典耐看，代码结构清晰',
    bundled: true,
    primaryFamily: 'Fira Code',
    value: `"Fira Code", ${CJK_FALLBACK}`,
  },
  {
    id: 'cascadia-code',
    label: 'Cascadia Code',
    tag: '微软终端',
    desc: 'Windows Terminal 旗舰字体，利落干练',
    bundled: true,
    primaryFamily: 'Cascadia Code Variable',
    value: `"Cascadia Code Variable", "Cascadia Code", "Cascadia Mono", ${CJK_FALLBACK}`,
  },
  {
    id: 'ibm-plex-mono',
    label: 'IBM Plex Mono',
    tag: '工程精密',
    desc: 'IBM 工程美学，小字号依然锐利稳健',
    bundled: true,
    primaryFamily: 'IBM Plex Mono',
    value: `"IBM Plex Mono", ${CJK_FALLBACK}`,
  },
  {
    id: 'source-code-pro',
    label: 'Source Code Pro',
    tag: '舒展耐看',
    desc: 'Adobe 经典等宽体，长文本阅读轻松',
    bundled: true,
    primaryFamily: 'Source Code Pro',
    value: `"Source Code Pro", ${CJK_FALLBACK}`,
  },
  {
    id: 'victor-mono',
    label: 'Victor Mono',
    tag: '修长精致',
    desc: '窄体高对比度，单行可显示更多列',
    bundled: true,
    primaryFamily: 'Victor Mono',
    value: `"Victor Mono", ${CJK_FALLBACK}`,
  },
  {
    id: 'inconsolata',
    label: 'Inconsolata',
    tag: '人文极客',
    desc: '终端极客经典之选，轻盈流畅',
    bundled: true,
    primaryFamily: 'Inconsolata',
    value: `"Inconsolata", ${CJK_FALLBACK}`,
  },
  {
    id: 'roboto-mono',
    label: 'Roboto Mono',
    tag: '均衡清晰',
    desc: 'Google 标准等宽体，屏幕渲染均衡',
    bundled: true,
    primaryFamily: 'Roboto Mono',
    value: `"Roboto Mono", ${CJK_FALLBACK}`,
  },
  {
    id: 'ubuntu-mono',
    label: 'Ubuntu Mono',
    tag: '紧凑高效',
    desc: '高信息密度，特别适合双屏 / 四屏并行',
    bundled: true,
    primaryFamily: 'Ubuntu Mono',
    value: `"Ubuntu Mono", ${CJK_FALLBACK}`,
  },
  {
    id: 'space-mono',
    label: 'Space Mono',
    tag: '复古几何',
    desc: '强烈几何科技感，个性鲜明的终端风格',
    bundled: true,
    primaryFamily: 'Space Mono',
    value: `"Space Mono", ${CJK_FALLBACK}`,
  },
];

export const SYSTEM_FONT_PRESETS: FontPreset[] = [
  {
    id: 'sf-mono',
    label: 'SF Mono',
    tag: 'macOS',
    desc: 'Apple 原生等宽字体',
    bundled: false,
    primaryFamily: 'SF Mono',
    value: `"SF Mono", ui-monospace, Menlo, ${CJK_FALLBACK}`,
  },
  {
    id: 'meslo-nf',
    label: 'MesloLGS NF',
    tag: 'Nerd Font',
    desc: '需本机已安装 Nerd Font',
    bundled: false,
    primaryFamily: 'MesloLGS NF',
    value: `"MesloLGS NF", "MesloLGS Nerd Font", "JetBrains Mono", ${CJK_FALLBACK}`,
  },
  {
    id: 'menlo',
    label: 'Menlo',
    tag: 'macOS',
    desc: 'macOS 经典终端字体',
    bundled: false,
    primaryFamily: 'Menlo',
    value: `Menlo, Monaco, ${CJK_FALLBACK}`,
  },
  {
    id: 'consolas',
    label: 'Consolas',
    tag: 'Windows',
    desc: 'Windows 系统默认等宽',
    bundled: false,
    primaryFamily: 'Consolas',
    value: `Consolas, ${CJK_FALLBACK}`,
  },
];

export const ALL_FONT_PRESETS: FontPreset[] = [
  ...BUNDLED_FONT_PRESETS,
  ...SYSTEM_FONT_PRESETS,
];

const LAZY_FONT_LOADERS: Record<string, () => Promise<unknown>> = {
  'maple-mono': () =>
    Promise.all([
      import('@fontsource/maple-mono/400.css'),
      import('@fontsource/maple-mono/600.css'),
    ]),
  'geist-mono': () => import('@fontsource-variable/geist-mono'),
  'fira-code': () =>
    Promise.all([
      import('@fontsource/fira-code/400.css'),
      import('@fontsource/fira-code/600.css'),
    ]),
  'cascadia-code': () => import('@fontsource-variable/cascadia-code'),
  'ibm-plex-mono': () =>
    Promise.all([
      import('@fontsource/ibm-plex-mono/400.css'),
      import('@fontsource/ibm-plex-mono/600.css'),
    ]),
  'source-code-pro': () =>
    Promise.all([
      import('@fontsource/source-code-pro/400.css'),
      import('@fontsource/source-code-pro/600.css'),
    ]),
  'victor-mono': () =>
    Promise.all([
      import('@fontsource/victor-mono/400.css'),
      import('@fontsource/victor-mono/600.css'),
    ]),
  inconsolata: () =>
    Promise.all([
      import('@fontsource/inconsolata/400.css'),
      import('@fontsource/inconsolata/600.css'),
    ]),
  'roboto-mono': () =>
    Promise.all([
      import('@fontsource/roboto-mono/400.css'),
      import('@fontsource/roboto-mono/600.css'),
    ]),
  'ubuntu-mono': () =>
    Promise.all([
      import('@fontsource/ubuntu-mono/400.css'),
      import('@fontsource/ubuntu-mono/700.css'),
    ]),
  'space-mono': () =>
    Promise.all([
      import('@fontsource/space-mono/400.css'),
      import('@fontsource/space-mono/700.css'),
    ]),
};

const loadedPackPromises = new Map<string, Promise<unknown>>();

export function loadFontPackById(id: string): Promise<unknown> {
  const loader = LAZY_FONT_LOADERS[id];
  if (!loader) return Promise.resolve();
  let p = loadedPackPromises.get(id);
  if (!p) {
    p = loader().catch(() => {});
    loadedPackPromises.set(id, p);
  }
  return p;
}

export async function loadAllBundledFonts(): Promise<void> {
  await Promise.allSettled(Object.keys(LAZY_FONT_LOADERS).map((id) => loadFontPackById(id)));
  await Promise.allSettled(BUNDLED_FONT_PRESETS.map((fp) => preloadTerminalFont(fp.value)));
}

export function extractPrimaryFontFamily(fontStack: string): string | null {
  const first = fontStack.split(',')[0]?.trim();
  if (!first) return null;
  const cleaned = first.replace(/^["']|["']$/g, '').trim();
  if (!cleaned || /^(monospace|ui-monospace|sans-serif|serif|system-ui)$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function matchesFontPreset(currentStack: string, preset: FontPreset): boolean {
  const cur = currentStack.trim().toLowerCase();
  if (cur === preset.value.toLowerCase()) return true;
  const primary = extractPrimaryFontFamily(currentStack)?.toLowerCase();
  if (!primary) return false;
  return (
    primary === preset.primaryFamily.toLowerCase() ||
    primary === preset.label.toLowerCase()
  );
}

/**
 * Lazily injects the bundled CSS chunk (if matching a bundled preset) and ensures
 * the active webfont weights are loaded into document.fonts before xterm.js renders.
 */
export async function preloadTerminalFont(fontStack: string): Promise<void> {
  const matched = BUNDLED_FONT_PRESETS.find((fp) => matchesFontPreset(fontStack, fp));
  if (matched) {
    await loadFontPackById(matched.id);
  }
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  const primary = extractPrimaryFontFamily(fontStack);
  if (!primary) return;
  try {
    await Promise.allSettled([
      document.fonts.load(`400 14px "${primary}"`),
      document.fonts.load(`600 14px "${primary}"`),
      document.fonts.load(`700 14px "${primary}"`),
    ]);
  } catch {
    // ignore invalid font family syntax from custom user input
  }
}
