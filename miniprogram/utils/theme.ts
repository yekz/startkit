// 主题系统：注册表 + 本地存储 + 应用与监听。
// 变量一处管理：miniprogram/styles/themes/（app.wxss 顶部 @import styles/themes/index.wxss）。
// 切换机制：页面根节点挂 .theme-<id> class（themeClass），CSS 变量沿继承链覆盖 page 默认块。
// 账户保存：auth.setTheme（后端 action，注册见 server/app/api/registry.ts）。
// 主题色值由 canon.d/design.yaml 的 themeRegistry 统一定义，生成后落 theme.generated.ts。

// 主题注册表/分组/默认主题 由 canon.d/design.yaml 的 themeRegistry 生成（tools/gen_theme_code.py）。
// 单一事实源 = canon；新增/修改主题只改 canon → 跑 python tools/gen_theme_code.py。
// 本文件只保留「应用与监听」逻辑，不再手写主题数据。
import { THEMES, THEME_GROUPS, DEFAULT_THEME, DARK_FOLLOW_MAP } from './theme.generated';
import type { ThemeDef } from './theme.generated';
export { THEMES, THEME_GROUPS, DEFAULT_THEME };

const STORAGE_KEY = 'sy_theme';
export const THEME_STORAGE_KEY = STORAGE_KEY;

// 跟随系统深浅（canon themeSystemFollow；橄榄/丹枫/墨玉→墨夜、其余非联名→默认 Dark，
// 联名 ip 组与深色主题豁免——生成器已从 DARK_FOLLOW_MAP 排除；规则全量生效、无开关）。
// 语义：STORAGE_KEY 恒存「手选主题」；系统深色且手选命中映射表 → 生效映射目标（临时覆盖），
// 系统回浅色自动切回手选；手选联名/深色主题任何档位都保持不动（锁定深色入口）。
let systemDark: boolean | null = null; // null = 系统档未知（老基础库/取值失败），不干预

/** 系统深浅档的取用面：wx.getAppBaseInfo（现行）与 wx.getSystemInfoSync（降级取用）都带 theme 键。 */
type SystemThemeInfo = { theme?: 'dark' | 'light' } | null;

function readSystemDark(): boolean | null {
  try {
    const info: SystemThemeInfo = (wx.getAppBaseInfo && wx.getAppBaseInfo()) || (wx.getSystemInfoSync ? wx.getSystemInfoSync() : null);
    if (info && info.theme === 'dark') return true;
    if (info && info.theme === 'light') return false;
  } catch (e) { /* 取值失败按未知处理 */ }
  return null;
}

function resolveThemeId(picked: string): string {
  if (systemDark !== true) return picked;
  return DARK_FOLLOW_MAP[picked] || picked; // 查无（联名/深色手选）→ 保持手选
}

type Listener = (themeClass: string) => void;
const listeners: Listener[] = [];

/** 注册表异常清空时的常量兜底：字段沿用 ThemeDef 契约，色值与默认主题同档。
 *  THEMES 由生成器产出且恒定包含 DEFAULT_THEME，本兜底仅在表被异常清空时触及；
 *  用显式常量代替非空断言，不把「表为空」糊过去。 */
const FALLBACK_THEME: ThemeDef = {
  id: String(DEFAULT_THEME),
  name: '默认',
  desc: '',
  swatches: ['#FFFFFF'],
  navBg: '#FFFFFF',
  navFg: 'black',
  chart: [],
  brand: ['#EF3340', '#C92B36', '#A7242D'],
  text: ['#191819', '#595A5C'],
};

export function getThemeDef(id: string): ThemeDef {
  // fallback 必须回退到 DEFAULT_THEME（signal-ink），而非 THEMES[0]（warm-aurora），
  // 否则白名单校验失败时会落回非默认主题，与 canon 默认主题分裂。
  return THEMES.find((t) => String(t.id) === String(id))
    || THEMES.find((t) => String(t.id) === String(DEFAULT_THEME))
    || THEMES[0]
    || FALLBACK_THEME;
}

/** 读「手选主题」（存储原始值 + 白名单回退，不做深浅跟随映射）。一切写存储/上云/幂等比较必须用它——
 *  禁用 getTheme()（生效值）回写：深色冷启时生效值=映射深色主题，回写会把豁免主题烤成手选值，
 *  系统回浅色后永远切不回（根因）。 */
export function getPickedTheme(): string {
  const stored = wx.getStorageSync(STORAGE_KEY);
  return typeof stored === 'string' && THEMES.some((t) => String(t.id) === String(stored)) ? stored : DEFAULT_THEME;
}

/** 当前「生效主题」= 手选值经深浅跟随映射后的结果，只读展示/渲染用，禁回写存储。 */
export function getTheme(): string {
  return resolveThemeId(getPickedTheme());
}

export function getThemeClass(): string {
  return 'theme-' + getTheme();
}

export function onThemeChange(l: Listener): void {
  listeners.push(l);
}

export function offThemeChange(l: Listener): void {
  const i = listeners.indexOf(l);
  if (i >= 0) listeners.splice(i, 1);
}

/** 应用主题：存储「手选主题」+ 按生效主题（含跟随覆盖）设导航栏并通知已注册页面。云端同步存手选值（auth.setTheme）。 */
export function applyTheme(id: string, opts?: { silent?: boolean }): void {
  const picked = getThemeDef(id);
  wx.setStorageSync(STORAGE_KEY, picked.id);
  const active = getThemeDef(resolveThemeId(picked.id));
  setNavBar(active);
  if (!opts || !opts.silent) {
    listeners.forEach((l) => l('theme-' + active.id));
  }
}

/** 页面 onShow / App onShow 重设导航栏（导航栏为页面级状态，切页需跟随主题）。
 *  兼作深浅跟随对账：系统档位变化常发生在小程序退后台期间，基础库不保证送达 wx.onThemeChange，
 *  每次 show 重读档位，档位有变则同步刷新已注册页面的 themeClass（否则回前台停在旧生效主题）。 */
export function syncNavBar(): void {
  const next = readSystemDark();
  const changed = next !== systemDark;
  systemDark = next;
  const active = getThemeDef(getTheme());
  setNavBar(active);
  if (changed) listeners.forEach((l) => l('theme-' + active.id));
}

function setNavBar(def: ThemeDef): void {
  wx.setNavigationBarColor({
    frontColor: def.navFg === 'white' ? '#ffffff' : '#000000',
    backgroundColor: def.navBg,
  });
  wx.setBackgroundColor({ backgroundColor: def.swatches[0] });
}

// 系统档初始化（module 加载即同步读取，早于任何页面构建）+ 运行期监听切换。
// 档位变化 → 生效主题可能切走（深色档命中映射）或切回手选 → 导航栏 + 已注册页面同步。
systemDark = readSystemDark();
try {
  wx.onThemeChange((res: { theme: string }) => {
    const next = res && res.theme === 'dark' ? true : res && res.theme === 'light' ? false : null;
    if (next === systemDark) return;
    systemDark = next;
    const active = getThemeDef(getTheme());
    setNavBar(active);
    listeners.forEach((l) => l('theme-' + active.id));
  });
} catch (e) { /* 老基础库无 wx.onThemeChange：跟随降级为仅启动时按档解析 */ }
