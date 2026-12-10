// s-watermark：身份水印（照飞书 App 身份水印还原）
//
// 用途：全屏斜排平铺「姓名 手机号」的浅色文字，用于截图溯源与威慑。
// 形态约束：小程序 WebView 渲染层无全局节点注入能力（root-portal 是 Skyline 专属），
//   故水印只能做成组件由各页显式引入——页面 wxml 根节点内一行 <s-watermark /> 即可。
//
// 数据源（SSOT）：getApp().globalData.user —— auth.login / auth.me 下发的
//   display_name（回退 nickname）与 phone。手机号为空时只显示姓名（watermarkContent 拼装规则）。
//
// 渲染约束：fixed 全屏、pointer-events:none（不吃点击）、不参与页面布局（各页无需改 wxss）。
//
// 主题适配（深色主题下水印完全不可见）：
//   43 个页面的 <s-watermark /> 都写在页面根 view 之外（page 元素的直接子节点），
//   而主题类 .theme-<id> 由 theme-behavior 挂在该根 view 上 —— 水印不在主题类作用域内，
//   var(--text) 恒解析 _base.wxss page{} 的基层深色 #191819（与 app.wxss 早前修的
//   「page 元素变量落基层 → 黑底深字」同族）。深色主题下底 #0A0A0A + 字 #191819 + opacity .08
//   → 混后差异约 1/255，等于隐形。
//   修法：组件自挂主题类（混 theme-behavior 拿 themeClass），让组件内部进入 .theme-<id> 作用域，
//   43 页零改动；配合 styleIsolation: apply-shared 放行 app.wxss（默认 isolated 下 app.wxss
//   的 class 规则不作用于组件内部节点，挂了类也不会解析变量）。
const themeBehavior = require('../../utils/theme-behavior');
const __sDebugBehavior_SWatermark = require('../_s-debug-behavior/index');

// 视觉规格（照飞书还原；调密度/角度只改这里一处，与 index.wxss 的 cell 宽 / row 高同源）
const ANGLE = -30; // 倾斜角（deg）
const GAP_X = 440; // 横向步进（rpx）
const GAP_Y = 260; // 纵向步进（rpx）
const OVERSCAN = 1.2; // 旋转后覆盖系数（沿屏幕对角线外扩，防旋转后四角露白）

// px 档步进（unit="px"，供横屏页）：竖屏 375 逻辑宽下 1rpx=0.5px，物理 px = rpx ÷ 2。
// 横屏下 rpx 按屏宽换算（844/750≈1.125），同值放大约 2.25 倍 ⇒ 横屏页一律走 px 档。
// 与 index.wxss 的 .s-watermark--px 覆写值（220px/130px/12px/-110px）同源，改一处须同步另一处。
const GAP_X_PX = 220; // 横向步进（px）
const GAP_Y_PX = 130; // 纵向步进（px）

Component({
  behaviors: [themeBehavior, __sDebugBehavior_SWatermark],
  options: {
    // apply-shared：放行 app.wxss（主题 .theme-<id> 变量块）到组件内部节点。
    // 默认 isolated 下 app.wxss 的 class 规则不作用于组件内部，根节点挂了主题类也读不到 --text。
    // 组件内节点类名均为 s-watermark* 前缀，与全局/页面类无冲突，放宽隔离无外溢风险。
    styleIsolation: 'apply-shared',
  },
  properties: {
    // 覆盖文案：缺省按当前登录身份拼「姓名 手机号」；特殊页面可显式指定
    text: { type: String, value: '' },
    // 尺寸档位：'rpx' 缺省（竖屏）；'px' 供横屏 px-only 页（matrix/report_landscape），
    // 根节点挂 .s-watermark--px 覆写为竖屏物理 px，行列步进按 GAP_X_PX/GAP_Y_PX 折算
    unit: { type: String, value: 'rpx' },
  },
  data: {
    content: '',
    angle: ANGLE,
    rows: [] as number[],
    cells: [] as number[],
  },
  observers: {
    text() {
      this._refresh();
    },
    // unit 档位变更 → 行列数按新步进口径重算
    unit() {
      this._layout();
    },
  },
  lifetimes: {
    attached() {
      this._layout();
      this._refresh();
    },
  },
  pageLifetimes: {
    // 登录是冷启动异步过程：首个 show 可能早于 auth.login/auth.me 落定，
    // 每次 show 重取一次兜底刷新（手机号/昵称后续变更也在下次 show 生效）
    show() {
      this._refresh();
    },
    resize() {
      this._layout();
    },
  },
  methods: {
    /** 按屏幕对角线长度换算行列数：小屏不空、大屏不溢。步进按 unit 档取 rpx 或 px 口径 */
    _layout() {
      let w = 375;
      let h = 812;
      try {
        const info = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync();
        w = info.windowWidth || w;
        h = info.windowHeight || h;
      } catch (e) { /* 系统信息不可用：按基准尺寸铺满 */ }
      // windowWidth/Height 为逻辑 px；对角线先按 px 算，rpx 档再折 750 基准，px 档直接除 px 步进
      const diagPx = Math.sqrt(w * w + h * h) * OVERSCAN;
      // `this.data` 的类型只含 data 块、不含 properties，故 unit/text 走交叠加宽（零 `any`、不动全局基座）
      const d = this.data as typeof this.data & { unit: string; text: string };
      const isPx = d.unit === 'px';
      const diag = isPx ? diagPx : diagPx * (750 / (w || 375));
      const cols = Math.ceil(diag / (isPx ? GAP_X_PX : GAP_X)) + 1;
      const rows = Math.ceil(diag / (isPx ? GAP_Y_PX : GAP_Y)) + 1;
      const cells: number[] = [];
      const rowList: number[] = [];
      for (let i = 0; i < cols; i++) cells.push(i);
      for (let i = 0; i < rows; i++) rowList.push(i);
      this.setData({ cells, rows: rowList });
    },

    /** 取当前登录身份拼文案；身份未就绪时不渲染（wxml wx:if 收敛） */
    _refresh() {
      // 同上：text 属 properties，不进 `this.data` 的推断面，走交叠加宽
      const d = this.data as typeof this.data & { text: string };
      const fixed = d.text || '';
      let content = fixed;
      if (!content) {
        let user: { display_name?: string; nickname?: string; phone?: string } | null = null;
        try {
          const app = getApp();
          user = (app && app.globalData && app.globalData.user) || null;
        } catch (e) { user = null; }
        const name = (user && (user.display_name || user.nickname)) || '';
        const phone = (user && user.phone) || '';
        content = [name, phone].filter(Boolean).join(' ').trim();
      }
      if (content !== d.content) this.setData({ content });
    },
  },
});
