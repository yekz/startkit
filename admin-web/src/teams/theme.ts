// 主题配置 team（主题配置器）：per-user 持久化（user_prefs 集合，按 openid 隔离）。
// 可配置：风格(8 style 观感)/色板(24)/基础色(7)/深浅色/字体(24)/圆角(5 档)/菜单色/菜单强调。
// 实现：CSS 变量层运行时覆盖（theme 彩色变量 + baseColor 中性变量 + style 观感参数），切换即生效。
// 组件结构固定 lyra（静态编译）；style 为视觉覆盖层（radius 档/密度/阴影倾向等观感差异）。
import { reactive } from 'vue';
import { post } from '../api/client';
import { auth } from './auth';
import { THEMES, BASES, FONTS, RADII, STYLES, BOLD_ACCENTS } from '../theme/presets';

export interface ThemeConfig {
  style: string;      // 风格（STYLES 名，8 种观感）
  theme: string;      // 色板（THEMES 名，24 色）
  baseColor: string;  // 基础色（BASES 名，7 种中性色系）
  mode: 'light' | 'dark';
  font: string;       // 字体（FONTS 名）
  radius: string;     // 圆角档（RADII 名）
  menuColor: string;  // default | inverted（菜单底色）
  menuAccent: string; // subtle | bold（菜单强调）
}

export const DEFAULT_CONFIG: ThemeConfig = {
  style: 'lyra',
  theme: 'neutral',
  baseColor: 'neutral',
  mode: 'light',
  font: 'jetbrains-mono',
  radius: 'default',
  menuColor: 'default',
  menuAccent: 'subtle',
};

/** 当前主题配置（响应式，UI 直接绑定） */
export const themePref = reactive<ThemeConfig>({ ...DEFAULT_CONFIG });

// 色板（theme）贡献的彩色变量；基础色（baseColor）贡献中性变量
const THEME_KEYS = ['primary', 'primary-foreground', 'destructive', 'ring',
  'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5',
  'sidebar-primary', 'sidebar-primary-foreground'];

// 中文字体兜底（实测）：preset 栈尾是 monospace/sans-serif 泛族且栈内无中文字体，
// Windows 中文落到等宽中文 face NSimSun（CDP CSS.getPlatformFontsForNode 取证，观感即「字体不对」）。
// 兜底插在泛族之前：PingFang 仅 macOS/iOS 内置，Windows 命中 'Microsoft YaHei UI'，Linux/Android 命中 Noto Sans SC。
const CJK_FALLBACK = ["'PingFang SC'", "'Microsoft YaHei UI'", "'Microsoft YaHei'", "'Noto Sans SC'", "'Source Han Sans SC'"];
const GENERIC_FAMILIES = new Set(['monospace', 'sans-serif', 'serif']);

/** preset 栈在泛族之前插入中文兜底；泛族保留在尾，拉丁仍走 preset 首选字体。 */
function stackWithCjkFallback(stack: string[]): string {
  const body = [...stack];
  const tail = GENERIC_FAMILIES.has(body[body.length - 1] ?? '') ? body.pop() : undefined;
  return [...body, ...CJK_FALLBACK, tail ?? 'sans-serif'].join(', ');
}

/** 预设表在编译期即非空；模块加载时显式判空一次，后续兜底值均为确定类型（不用 `!`）。 */
function requirePreset<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`主题预设缺失：${label}`);
  return value;
}

// 无效配置的兜底：各预设表首项与默认圆角（模块加载时已判空）
const FALLBACK_THEME = requirePreset(THEMES[0], 'THEMES[0]');
const FALLBACK_BASE = requirePreset(BASES[0], 'BASES[0]');
const FALLBACK_STYLE = requirePreset(STYLES[0], 'STYLES[0]');
const FALLBACK_RADIUS = requirePreset(RADII.default, 'RADII.default');

/** 应用主题：覆盖 CSS 变量 + .dark class + data-* 属性。切换即生效。 */
export function applyTheme(): void {
  const root = document.documentElement;
  const dark = themePref.mode === 'dark';
  // 无效配置回退到各预设表首项（FALLBACK_* 已在模块加载时判空）
  const p = THEMES.find((t) => t.name === themePref.theme) ?? FALLBACK_THEME;
  const b = BASES.find((x) => x.name === themePref.baseColor) ?? FALLBACK_BASE;
  const s = STYLES.find((x) => x.name === themePref.style) ?? FALLBACK_STYLE;
  const themeVars = dark ? p.dark : p.light;
  const baseVars = dark ? b.dark : b.light;

  // 深浅色（.dark class 触发 shadcn dark: 变体；theme.css @custom-variant dark 绑定 .dark）
  root.classList.toggle('dark', dark);

  // 1. 基础色中性变量（background/card/muted/border/sidebar 等）
  for (const [k, v] of Object.entries(baseVars)) {
    root.style.setProperty(`--${k}`, v);
  }
  // 2. 色板彩色变量（primary/chart/sidebar-primary 等）
  for (const k of THEME_KEYS) {
    const v = themeVars[k];
    if (v) root.style.setProperty(`--${k}`, v);
  }
  // 3. 圆角：style 的 radius 档生效（组件圆角随风格变化）；用户手动指定过圆角档（≠default）则覆盖
  const radiusName = themePref.radius !== 'default' ? themePref.radius : (s.radius || 'default');
  root.style.setProperty('--radius', (RADII[radiusName] ?? FALLBACK_RADIUS).value);

  // 4. 字体（fontFamily 栈内联；--font-heading 跟随；栈尾泛族前插中文兜底）
  const f = FONTS[themePref.font];
  if (f) {
    const stack = stackWithCjkFallback(f.stack);
    root.style.setProperty('--font-sans', stack);
    root.style.setProperty('--font-heading', stack);
  }

  // 5. 风格覆盖层（观感参数：阴影/密度因子）
  root.setAttribute('data-style', themePref.style);
  root.setAttribute('data-density', s.density);
  for (const [k, v] of Object.entries(s.vars)) {
    root.style.setProperty(k, v);
  }

  // 6. 菜单风格（inverted = 深色侧边栏：sidebar 变量切深色值）
  root.setAttribute('data-menu-color', themePref.menuColor);
  root.setAttribute('data-menu-accent', themePref.menuAccent);
  const sideVars = themePref.menuColor === 'inverted' ? p.dark : (dark ? p.dark : p.light);
  root.style.setProperty('--sidebar', sideVars.sidebar ?? null);
  root.style.setProperty('--sidebar-foreground', sideVars['sidebar-foreground'] ?? null);
  root.style.setProperty('--sidebar-border', sideVars['sidebar-border'] ?? null);
  root.style.setProperty('--sidebar-accent', sideVars['sidebar-accent'] ?? null);
  root.style.setProperty('--sidebar-accent-foreground', sideVars['sidebar-accent-foreground'] ?? null);

  // 7. 菜单强调（对齐官方机制）：bold = 把 accent/sidebar-accent 切换为主题深档色块 + 白字
  //    官方数据经 BOLD_ACCENTS 按主题色板 24 组（light/dark），值为该主题深档强调色
  const ba = BOLD_ACCENTS[themePref.theme];
  if (themePref.menuAccent === 'bold' && ba) {
    const av = dark ? ba.dark : ba.light;
    root.style.setProperty('--accent', av.accent ?? null);
    root.style.setProperty('--accent-foreground', av['accent-foreground'] ?? null);
    root.style.setProperty('--sidebar-accent', av['sidebar-accent'] ?? null);
    root.style.setProperty('--sidebar-accent-foreground', av['sidebar-accent-foreground'] ?? null);
  } else {
    // subtle：恢复为当前主题默认 accent（第 2 步已设过，但这里兜底保证显式恢复——避免之前 bold 留下的 inline 覆盖）
    root.style.setProperty('--accent', themeVars.accent ?? null);
    root.style.setProperty('--accent-foreground', themeVars['accent-foreground'] ?? null);
    root.style.setProperty('--sidebar-accent', sideVars['sidebar-accent'] ?? null);
    root.style.setProperty('--sidebar-accent-foreground', sideVars['sidebar-accent-foreground'] ?? null);
  }
}

/** 加载当前用户主题偏好（登录后调用；未登录/无配置用默认并应用）。每次调用按当前用户拉取。 */
export async function loadTheme(): Promise<void> {
  // 未登录直接用默认主题，避免登录页发出无意义的 user.prefs.get 请求（401）
  if (!auth.token) {
    Object.assign(themePref, DEFAULT_CONFIG);
    applyTheme();
    return;
  }
  try {
    const r = await post<{ prefs: Partial<ThemeConfig> | null }>('user.prefs.get', {});
    if (r.prefs) {
      Object.assign(themePref, DEFAULT_CONFIG, r.prefs);
    }
  } catch {
    /* 后端失败：保留上次 themePref（可能是之前登录用户的），但兜底重置为默认 */
    Object.assign(themePref, DEFAULT_CONFIG);
  }
  applyTheme();
}

/** 保存当前用户主题偏好（切换后调用；失败静默——主题已本地生效）。 */
export async function saveTheme(): Promise<void> {
  applyTheme();
  try {
    await post('user.prefs.set', { prefs: { ...themePref } });
  } catch {
    /* 静默：本地已生效 */
  }
}
