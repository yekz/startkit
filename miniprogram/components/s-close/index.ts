/**
 * s-close：弹层内**唯一**关闭单元（同日收口）。
 *
 * 规范源：docs/design/小程序端/视觉规范.md §3.11「关闭按钮」——全仓关闭按钮一律走本组件，
 * 禁任何页面/组件自造（守卫 tests/test_components.py = 唯一化硬零 + 玻璃族契约）。
 *
 * 几何：壳 36rpx 正圆 = 弹层标题行高视觉档（标题是裸文本、没有 64rpx 的盒，关闭钮也不该有）；
 *   ✕ 外接 20rpx（自绘双斜杆）；64rpx 热区不占布局，由透明 ::after { inset: -14rpx } 外扩承载
 *   （守卫 的 hit-slop 判据：视觉盒 ≥36rpx + 显式负 inset 热区补足 ≥64rpx）。
 *
 * 玻璃壳（配方对齐 s-navbar-back 返回钮）：底取 --nav-cap-bg 半透明玻璃 + 0.5px --nav-cap-border 描边
 *   iOS 下祖先的 backdrop-filter 会建新 backdrop root 使本层模糊失效 → 自动退化为半透明白底
 *   （视觉由面板玻璃兜底），与 s-team-picker 店铺胶囊同况，属已知且接受的降级。
 *
 * ✕ 字形：组件内自绘两条斜杆（currentColor），**不用字体字形**——字形随端字体（iOS/Android/开发者工具）
 *   笔画不一且显粗糙；亦不走 s-icon 的 base64 data URI（独立文档不解析 var()，色值只能字面 hex，
 *   无法随 --nav-cap-fg 在全部 26 个主题的深浅切换间自适应）。
 *
 * 无动画（裁定）：曾有的 360° 点击旋转已删除——关闭即弹层退场，转圈是噪音。
 *
 * 契约：不发起任何网络请求、不持有弹层状态——只管「点一下，喊一声 bind:close」。
 */
const __sDebugBehavior_SClose = require('../_s-debug-behavior/index');

Component({
  behaviors: [__sDebugBehavior_SClose],
  methods: {
    onTap() {
      this.triggerEvent('close');
    },
  },
});
