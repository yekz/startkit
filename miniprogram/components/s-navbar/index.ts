// s-navbar：沉浸式导航栏（全屏模式 navigationStyle:custom 的配套头部）
//
// 背景：微信原生导航栏在 custom 模式下消失，页面内容顶到状态栏/胶囊按钮那一行。
// 本组件负责：① 状态栏高度 + 胶囊按钮位置测量（getWindowInfo + getMenuButtonBoundingClientRect）
//            ② 头部高度 = 状态栏 + 导航条（胶囊行），布局避开右上角原生胶囊（微信原生控件不可覆盖）
//            ④ 固定布局：外层占位容器（高度=状态栏+导航条）保持文档流，内层 position:fixed
//               顶格——导航不随页面滚动，且页面内容被占位容器自然下推，无需手动 padding 补偿
//            ⑤ 胶囊避让：rightPad = 胶囊右侧空白宽度（屏宽 - 胶囊右缘），导航条内容
//               右侧留出该宽度，避免「内容与微信胶囊挨太近」
// 页面不渲染标题（所有页面不要标题，导航条仅保留返回/左右 slot）。
// 对外契约：
//   - showBack:  是否显示返回按钮（默认 true；tab 页显式传 false）
//   - backUrl:   返回跳转目标（默认 wx.navigateBack；传了则 navigateTo）
//   - slot="left": 左侧扩展区（如店铺选择器上移与胶囊同排）
//   - slot="banner": 导航条下方附属区（原 `impersonate`#15 残骸清理改名——
//       随 .s-navbar-fixed 一起 fixed，不随页面滚动；extra=true 时外层占位高度
//       追加 extraPadPx（extraHeight rpx 换算），保证页面首个区块不被延伸的导航条遮住。
//   - extra:      是否渲染附属区 + 计入占位高度（有横幅内容时传 true）
//   - extraHeight: 附属区高度（rpx，默认 56；与 slot 内容实际高度保持一致，避免遮挡或空档）
//   - themeClass 挂根节点（theme-behavior），CSS 变量随主题生效
// 说明：handler 均在组件内部（onBack 等），不进 pages/ 口径，不产生页面级 ratchet 欠账。
const themeBehavior = require('../../utils/theme-behavior');
const navBehavior = require('../../utils/nav-behavior');
const __sDebugBehavior_Navbar = require('../_s-debug-behavior/index');

Component({
  behaviors: [themeBehavior, navBehavior, __sDebugBehavior_Navbar],
  options: {
    // 命名 slot（slot="left" / slot="right" 等）必须开 multipleSlots，
    // 否则微信静默把命名 slot 内容丢进默认匿名 slot → 店名胶囊渲染到右区与微信胶囊重叠
    multipleSlots: true,
  },
  properties: {
    showBack: { type: Boolean, value: true },
    backUrl: { type: String, value: '' },
    // 贴边模式（默认 true）：根节点用负边距抵消页面 .page 的 padding（16rpx/24rpx），
    // 沉浸导航贴顶全宽；非标准根节点页面（demo-page/qa-page 等）传 false 顺从页面 padding。
    edge: { type: Boolean, value: true },
    // 固定模式（默认 true）：内层 position:fixed 钉在视口顶，导航不随页面滚动。
    // 页面顶部非滚动场景（qa 聊天页 scroll-view 内部滚动、页面本身不滚）传 false，
    // 内层回退文档流占位，避免 fixed 脱离后盖住内容或高度错位。
    fixed: { type: Boolean, value: true },
    // 导航条下方附属区开关：模拟登录提示条等「贴导航条下方」的内容。
    // 为 true 时组件把占位高度扩展到附加区高度（extraPadPx），防止 fixed 延伸盖住页面首个区块。
    extra: { type: Boolean, value: false },
    // 附属区高度 rpx（默认 56；与 slot 内容实际高度一致——过小遮挡、过大留空档）
    extraHeight: { type: Number, value: 56 },
  },
  data: {
    statusBarHeight: 20,   // 状态栏高度 px（iOS 44 / Android 24 等，运行时实测）
    navBarHeight: 44,      // 导航条高度 px（与胶囊同排的那一行）
    capH: 32,              // 微信胶囊高度 px（实测；导航条内所有元素统一此高，与胶囊上下居中对齐）
    rightPad: 0,           // 胶囊右侧空白 px（屏宽-胶囊右缘；导航条内容右侧避让，防止挨太近）
    navCapFg: '#191819',   // 胶囊文字色（返回图标着色；主题差异时由 attached 读 CSS 变量覆盖）
    extraPadPx: 0,         // 附属区占位高度 px（extra=true 时 = extraHeight rpx 换算；外层 height 追加）
  },
  lifetimes: {
    attached() {
      // 测量状态栏 + 胶囊按钮：导航条高度 = (胶囊.top - 状态栏) * 2 + 胶囊.height
      // （微信官方推荐公式，保证导航条与胶囊垂直居中对齐）
      let statusBarHeight = 20;
      let navBarHeight = 44;
      let capH = 32;
      let rightPad = 0;
      let winW = 375;
      try {
        const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        if (win && typeof win.statusBarHeight === 'number') statusBarHeight = win.statusBarHeight;
        if (win && typeof win.windowWidth === 'number') winW = win.windowWidth;
      } catch (e) { /* 测量失败用默认 */ }
      try {
        const menu = wx.getMenuButtonBoundingClientRect();
        if (menu && menu.top && menu.height) {
          navBarHeight = (menu.top - statusBarHeight) * 2 + menu.height;
          capH = menu.height;
        }
        if (menu && typeof menu.right === 'number') {
          rightPad = Math.max(0, winW - menu.right);
        }
      } catch (e) { /* 测量失败用默认 */ }
      // capH = 胶囊实测高度 px：导航条内所有元素（返回按钮/店铺选择器）统一此高，
      // 才能与微信胶囊上下居中对齐（rpx 固定高度在不同屏宽与胶囊 px 高度换算不一致，弃用）
      // navCapFg = 胶囊前景色（返回图标着色）：深色主题 navFg='white' → 白字，否则深墨字。
      // s-icon 的 data URI 是独立文档，不继承 CSS currentColor → 必须显式传色值。
      let navCapFg = '#191819';
      try {
        const themeUtil = require('../../utils/theme');
        const def = themeUtil.getThemeDef(themeUtil.getTheme());
        navCapFg = def && def.navFg === 'white' ? '#FFFFFF' : '#191819';
      } catch (e) { /* 主题读取失败用默认深色 */ }
      this.setData({ statusBarHeight, navBarHeight, capH, rightPad, navCapFg });
      this._applyExtraPad();
    },
  },
  observers: {
    // 附属区开关/高度变化 → 重算占位高度（extra 条随 fixed 导航延伸，占位不足会遮页面首个区块）
    'extra, extraHeight'() {
      this._applyExtraPad();
    },
  },
  methods: {
    // 计算附属区占位高度 px：extra=true → ceil(extraHeight rpx / 750 * 屏宽)
    _applyExtraPad() {
      let winW = 375;
      try {
        const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        if (win && typeof win.windowWidth === 'number') winW = win.windowWidth;
      } catch (e) { /* 用默认屏宽 */ }
      const rpx = this.data.extra ? this.data.extraHeight : 0;
      this.setData({ extraPadPx: Math.ceil(rpx * winW / 750) });
    },
    onBack() {
      if (this.data.backUrl) {
        // 复用 nav-behavior 的 navTo（铁律 3.4 路由守卫本体豁免；防重复投递）
        this.navTo(this.data.backUrl);
        return;
      }
      const pages = getCurrentPages();
      if (pages.length > 1) wx.navigateBack();
      else wx.switchTab({ url: '/pages/workbench/workbench' });
    },
  },
});
