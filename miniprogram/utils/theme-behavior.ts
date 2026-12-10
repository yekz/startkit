// 页面主题混入（主题类从未挂到页面根节点，var(--bg-canvas) 等 token 不生效）。
// 页面混入本 behavior → 根节点挂 .theme-<id> 类 → CSS 变量沿继承链覆盖 _base page{} 默认块。
// 用法：页面 ts 顶部 require 本文件，加入 behaviors 数组（如 behaviors: [navBehavior, themeBehavior]）。
// Behavior 不支持页面级生命周期（onLoad/onShow 等页面方法不可用）；attached/detached 走组件生命周期，
// 页面每次 show 的重同步走 pageLifetimes.show（全部页面均为 Component 构造，对页面生效）。
const themeTeam = require('./theme');
const debugMode = require('./s-debug-mode');

// 文件局部交叠型：本 behavior 挂在实例上的两枚订阅句柄（attached 写入 / detached 读取）。
// Behavior 泛型默认 TCustomInstanceProperty = Record<string, never>，noImplicitThis 开启后
// 对未声明实例字段直接赋值会被判「赋给 never」。实例别名一律叫 self（禁 inst/instance）。
type ThemeScratch = { _themeSync?: () => void; _debugSync?: (on: boolean) => void };

function buildThemeClass(): string {
  let cls = themeTeam.getThemeClass();
  // 调试模式：开关开启时给页面根挂 s-debug-on，触发 app.wxss 的组件 border 可视化（即时生效，无需切页）
  if (debugMode.isDebugOn()) {
    cls = cls ? cls + ' s-debug-on' : 's-debug-on';
  }
  return cls;
}

module.exports = Behavior({
  data: { themeClass: buildThemeClass() },
  lifetimes: {
    attached() {
      const self = this as typeof this & ThemeScratch;
      self.setData({ themeClass: buildThemeClass() });
      themeTeam.syncNavBar();
      // 切主题/深浅对账时同步（applyTheme 与 syncNavBar 变化分支 → listeners 通知）；
      // 忽略入参走 buildThemeClass() 重算：入参只有 theme-<id>，直传会丢 s-debug-on 调试类
      self._themeSync = () => self.setData({ themeClass: buildThemeClass() });
      themeTeam.onThemeChange(self._themeSync);
      // 调试开关切换即时刷新（修复「开调试要切页才看到 border」）
      self._debugSync = (on: boolean) => self.setData({ themeClass: buildThemeClass() });
      debugMode.subscribe(self._debugSync);
    },
  },
  // 页面每次 show 重同步窗口背景/导航栏：wx.setBackgroundColor 是页面级状态，
  // 仅 attached 同步一次会让「其它主题下创建的页面」在切主题后残留旧窗口背景
  // —— 深色主题下切 tab 露出旧浅色窗口背景即白闪（page 元素已透明，窗口背景是唯一兜底面）。
  // 全部页面均为 Component 构造，Behavior 的 pageLifetimes 对页面生效。
  pageLifetimes: {
    show() {
      themeTeam.syncNavBar();
    },
  },
  detached() {
    if (this._themeSync) themeTeam.offThemeChange(this._themeSync);
    if (this._debugSync) debugMode.unsubscribe(this._debugSync);
  },
});
