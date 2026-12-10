// 路由守卫 Behavior（铁律 3.4）：统一 navTo / navToTab 防重复投递 + tabBar 跳转 fail 兜底，
// 禁止页面裸 wx.navigateTo / wx.switchTab
// 用法：页面 require 本 Behavior 并加入 behaviors；非 tab 页跳转 this.navTo(url)，
//      tab 页跳转 this.navToTab(url)（navigateTo 跳 tabBar 页必然 fail，只能 switchTab）
// 背景：「路由两次」= 单次点击被框架/组件层重复投递，wx.navigateTo 被执行两次跳两页；
//      本 Behavior 是全仓统一出口。
// 裸 switchTab 无 fail 处理 = 切换被平台拒绝时静默失败，用户停在只剩 logo 的死页；
//      navToTab 补 fail → toast + reLaunch 兜底。
// eslint 强制：no-restricted-syntax 禁裸 wx.navigateTo，本文件为唯一豁免之一；
// wx.switchTab 的字面量调用点单源守卫 = tests/test_mp_switchtab_guard.py（家族）。
const { showToast } = require('./toast');

// 路径归一 + 500ms 防重复投递：navTo / navToTab 共用（时间戳走实例属性 this._lastNavAt，
// 同一页面的 navigateTo 与 switchTab 也在同一窗口内互斥；守卫见 tests/test_mp_switchtab_guard.py）
function _throttle(url: string, lastNavAt: number): { target: string } | null {
  const now = Date.now();
  if (lastNavAt && now - lastNavAt < 500) return null;
  // 后端下发的 notifications.page 是 `pages/x?...` 无前导斜杠形态，
  // 路由 API 会按「当前页目录相对路径」解析直接 fail（线上：通知点击不跳转）。
  return { target: url && url.charAt(0) !== '/' ? '/' + url : url };
}

// 防重复投递时间戳挂在实例属性 _lastNavAt 上。Behavior 泛型默认
// TCustomInstanceProperty = Record<string, never>，noImplicitThis 开启后对该字段赋值会被判
// 「赋给 never」，以文件局部交叠型 self 收口（纯类型层，零运行时改动；别名一律叫 self）。
// 字段声明为非可选 number：读点原样传 _throttle 的 number 形参，无需补任何运行期兜底。
type NavScratch = { _lastNavAt: number };

module.exports = Behavior({
  methods: {
    // 路由守卫：两次调用时间差 < 500ms 视为重复投递，直接丢弃
    navTo(url: string) {
      const self = this as typeof this & NavScratch;
      const r = _throttle(url, self._lastNavAt);
      if (!r) return;
      self._lastNavAt = Date.now();
      wx.navigateTo({ url: r.target }); // eslint-disable-line no-restricted-syntax -- 唯一豁免：守卫本体
    },
    // tabBar 页跳转唯一出口：防重复投递 + fail 兜底（toast 可见提示 + reLaunch 重试直达）
    navToTab(url: string) {
      const self = this as typeof this & NavScratch;
      const r = _throttle(url, self._lastNavAt);
      if (!r) return;
      self._lastNavAt = Date.now();
      wx.switchTab({
        url: r.target,
        fail: () => {
          // 目标 tab 页未就绪 / 被平台拒绝：静默失败 = 死页。提示后 reLaunch 兜底
          //（reLaunch 可直达 tabBar 页且销毁全部页面栈，天然绕开 switchTab 的页面就绪限制）。
          showToast({ title: '页面切换失败，正在重试', icon: 'none' });
          wx.reLaunch({ url: r.target });
        },
      }); // 唯一豁免：tabBar 跳转守卫本体（字面量目标禁出现在本文件之外，见 tests/test_mp_switchtab_guard.py）
    },
  },
});
