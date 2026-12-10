// 键盘抬升 Behavior（问小明浮窗 / 全屏问答输入栏共用）
//
// 背景：这两处的输入都显式关掉了系统顶起（s-search 的 adjust-position=false），
// 抬升必须自己做。抬升高度有两个来源，约束如下：
//   ① 全局监听 off 时必须传回本实例回调——微信文档明写「不传此参数则移除所有监听函数」，
//      否则工作台 onUnload 会把**同页其它监听者**（如 s-sheet 的键盘避让）一并拔掉；
//   ② input 的 focus 事件本身带键盘高度（detail.height，基础库 1.9.90 起），
//      它比全局事件更贴「点进输入框」这一动作，且不受「监听注册时机/被他人清空」影响。
// 当前口径：**focus 事件为主源、全局事件为回落**，同一高度去重（官方 tip：相同 height 应忽略）。
//
// 单位：对外暴露 px（固定层 bottom 用 px 最稳，免去 rpx 换算误差）。
//   底边 = basePx + max(0, kbHeightPx - deductPx) + extraPx
//   basePx   收起态底边（rpx 入参，按屏宽折算）
//   deductPx 键盘弹出后**被键盘盖住**的那部分底边（如自定义 tabBar 高），要从抬升量里扣掉，
//              否则会多抬一截
//   extraPx  与键盘的期望间距

// `_kb`/`_kbCb` 属实例私有暂存（不进 data，避免响应式污染），
// 交叠加宽姿势与定死的 `this as typeof this & Scratch` 同款；形参与 typings/mp-behavior-this.d.ts
// 的 kbInit 声明同形（源签名单源，改一侧须同步另一侧）。
type KbOpts = { baseRpx?: number; deductRpx?: number; extraPx?: number };
type KbState = { w: number; basePx: number; deductPx: number; extraPx: number; lastPx: number };
type KbListener = (res: WechatMiniprogram.OnKeyboardHeightChangeListenerResult) => void;
type Scratch = { _kb: KbState; _kbCb: KbListener | null };

module.exports = Behavior({
  data: {
    // 抬升后的底边（px）。页面自行决定挂到哪个节点（浮窗容器 / 固定输入栏）。
    kbBottomPx: 0,
    // 同一底边的 rpx 形态：给仍按 rpx 取值的消费方（如 s-ai-fab 的 bottom 属性）用，
    // 保证「浮窗容器」与「悬浮球」恒同值，不会各算各的。
    kbBottomRpx: 0,
  },
  methods: {
    /** 页面可覆写：是否允许抬升（如工作台仅在浮窗展开态抬升）。默认恒允许。 */
    kbShouldLift() {
      return true;
    },

    /** 初始化几何。baseRpx/deductRpx 为 rpx 值；extraPx 为 px 余量。 */
    kbInit(opts?: KbOpts) {
      const inst = this as typeof this & Scratch;
      const o = opts || {};
      const info = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync() || {};
      const w = info.windowWidth || 375;
      inst._kb = {
        w,
        basePx: Math.round((o.baseRpx || 0) * w / 750),
        deductPx: Math.round((o.deductRpx || 0) * w / 750),
        extraPx: o.extraPx || 0,
        // 去重游标初值 -1（不是 0）：否则紧接着的 _kbApply(0) 会被「同一高度」判重吞掉，
        // 首帧底边停在 data 初值 0 上（测试实测踩到）。
        lastPx: -1,
      };
      this._kbApply(0);
      return this._kb;
    },

    /** 主源：s-search/s-input 的 focus 事件（detail.height = 键盘高度 px；基础库 1.9.90 起随 focus 下发，缺省即 0）。 */
    kbOnInputFocus(e: WechatMiniprogram.CustomEvent<{ height?: number }>) {
      const h = e && e.detail && typeof e.detail.height === 'number' ? e.detail.height : 0;
      if (h > 0) this._kbApply(h);
    },

    /** 次要源：失焦即复位（键盘可能因用户主动收起而不再触发高度变化）。 */
    kbOnInputBlur() {
      this._kbApply(0);
    },

    /** 回落源：全局键盘高度变化。同一高度去重（官方 tip：相同 height 应忽略）。 */
    kbBindGlobal() {
      const inst = this as typeof this & Scratch;
      if (typeof wx.onKeyboardHeightChange !== 'function') return;
      if (this._kbCb) return;
      inst._kbCb = (res: WechatMiniprogram.OnKeyboardHeightChangeListenerResult) => this._kbApply((res && res.height) || 0);
      wx.onKeyboardHeightChange(inst._kbCb);
    },

    /** 解绑：必须传本实例回调——无参调用会移除全进程监听（含 s-sheet 等其他组件）。 */
    kbUnbindGlobal() {
      const inst = this as typeof this & Scratch;
      const cb = inst._kbCb;
      if (cb && typeof wx.offKeyboardHeightChange === 'function') {
        wx.offKeyboardHeightChange(cb);
      }
      inst._kbCb = null;
    },

    /** 复位到收起态底边（浮窗收起 / 失焦）。 */
    kbReset() {
      this._kbApply(0);
    },

    /** 内部：按键盘高度（px）算底边并下发。 */
    _kbApply(kbPx: number) {
      const inst = this as typeof this & Scratch;
      const kb = inst._kb;
      if (!kb) return;
      if (!this.kbShouldLift()) { this._kbSetBase(); return; }
      if (kb.lastPx === kbPx) return;   // 同一高度重复触发 → 忽略
      kb.lastPx = kbPx;
      // extraPx 是「与键盘的期望间距」，只在键盘弹起时叠加；收起态恒等于基线，
      // 否则收起态会比 s-fab 基线凭空高出一截（测试实测踩到）。
      const bottom = kbPx > 0
        ? kb.basePx + Math.max(0, kbPx - kb.deductPx) + kb.extraPx
        : kb.basePx;
      this.setData({
        kbBottomPx: bottom,
        kbBottomRpx: Math.round(bottom * 750 / kb.w),
      });
    },

    /** 内部：不接管（浮窗收起态）≠「什么都不做」——必须钉回收起态基线。
        data 初值是 0，若 kbInit 首帧就撞上 kbShouldLift=false（工作台收起态），
        早退会让底边永远停在 0 → 悬浮球贴屏底被原生 tabBar 层盖住。 */
    _kbSetBase() {
      const inst = this as typeof this & Scratch;
      const kb = inst._kb;
      if (this.data.kbBottomPx === kb.basePx) return; // 已在基线 → 不重复 setData
      this.setData({
        kbBottomPx: kb.basePx,
        kbBottomRpx: Math.round(kb.basePx * 750 / kb.w),
      });
    },
  },
});
