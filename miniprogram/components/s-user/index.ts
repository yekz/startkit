// s-user：小头像 + 姓名（所有显示姓名处统一收口到本组件，头像+姓名内联展示。
// 全局重构：名字字号取**该场景同行内容基准**，头像直径 = 字号 × 1.4（头像略大于字，视觉锚点清晰
// 且 inline-flex + line-height:1 不撑行），圆内占位字 = 头像 × 0.45。
// size 支持：档位名 xs=20rpx(--font-2xs) / sm=28rpx(--font-sm) / md=32rpx(--font-md 正文基准) / lg=40rpx(--font-lg)，
// 或**数字 + px 后缀直传精确 px**（如 size="10px"）——供**横屏页**使用：rpx 在横屏按屏幕宽度换算会放大
// 约 2 倍（375px→850px），横屏页纪律是一律用 px（见 pages/attendance/matrix_landscape/index.wxss 头部），
// 故本组件给 px 档让横屏页不必再退化成裸文本名。
// 设计：全局用户缓存（app.globalData.userMap，见 app.ts loadUsers）——进入小程序时经 member.list all 拉一次全量
// 用户头像/姓名缓存，此后各页面直接按 user_id 取值，无需每页各自构造。
// 兜底：缓存未命中时按首字符生成占位头像（s-avatar 四色），不阻塞渲染。
const __sDebugBehavior_SUser = require('../_s-debug-behavior/index');
const { resolveUploadUrl, resolveThumbUrl } = require('../../config');

Component({
  behaviors: [__sDebugBehavior_SUser],
  properties: {
    userId: { type: String, value: '' },   // users.id 或 user_id
    size: { type: String, value: 'md' },   // 档位 xs=20/sm=28/md=32/lg=40 rpx；或数字直传 rpx（"22"）；或数字+px 后缀直传 px（"10px"）；头像高度=字号
    name: { type: String, value: '' },     // 外部直接给名（如后端已返回 applicant_name）时优先用，免查缓存
    fallback: { type: String, value: '' }, // 无 userId 且无 name 时的兜底文案
    colorIndex: { type: Number, value: 0 },
  },
  data: {
    displayName: '',
    avatarUrl: '',      // 显示位：sm 缩略图（头像恒 ≤56rpx ⇒ 小图档）
    avatarOrigin: '',   // 回退位：原图（缩略图未回填 / 生成失败时 error 回退，不裂图）
    sizeUnit: 'rpx',    // 尺寸单位（'rpx' 缺省 / 'px' 由 size="10px" 档启用）
    avatarSize: 44,     // 头像直径 = 字号 × 1.4
    nameSize: 32,       // 名字字号 = 标准字号档
    charSize: 20,       // 圆内占位字（≈头像×0.45，随 resolve 重算）
    gapCss: '8rpx',     // 头像与姓名间距（rpx 档固定 8rpx；px 档按字号折算，防横屏放大）
    char: '',
  },
  observers: {
    'userId, name': function (userId: string, name: string) {
      this.resolve(userId, name);
    },
  },
  lifetimes: {
    attached() {
      this.resolve(this.data.userId, this.data.name);
    },
    // 全局缓存加载完成后若本组件尚未渲染姓名（缓存异步就绪），补一次
    ready() {
      const app = getApp();
      if (app && app.globalData && app.globalData.userMapReady && !this.data.displayName) {
        this.resolve(this.data.userId, this.data.name);
      }
    },
  },
  methods: {
    /** 从全局缓存取用户信息（display_name/nickname/avatar_url）；无则用外部 name / fallback。 */
    resolve(userId: string, name: string) {
      const app = getApp();
      const userMap = (app && app.globalData && app.globalData.userMap) || {};
      const u = (userId && userMap[userId]) || null;
      const displayName = name
        || (u && (u.display_name || u.nickname))
        || this.data.fallback
        || '未命名';
      const avatarRaw = (u && u.avatar_url) || '';
      const avatarUrl = resolveThumbUrl(avatarRaw, 'sm');
      // 标准字号档（_base.wxss：--font-2xs 20rpx / --font-sm 28rpx / --font-md 32rpx / --font-lg 40rpx）；
      // 数字直传（size="22"）按该场景同行内容精确基准取；数字+px 后缀（size="10px"）按 px 精确基准取
      const raw = String(this.data.size);
      const pxMatch = /^(\d+)px$/.exec(raw);
      const numeric = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
      const sizeMap: Record<string, number> = { xs: 20, sm: 28, md: 32, lg: 40 };
      const unit = pxMatch ? 'px' : 'rpx';
      const px = pxMatch
        ? parseInt(pxMatch[1] ?? '', 10)
        : (Number.isFinite(numeric) ? numeric : (sizeMap[raw] || 32));
      const char = displayName ? displayName.charAt(0) : '?';
      // 头像直径 = 字号 × 1.4（四舍五入到偶数，保证小字号下渲染不糊）；占位字 = 头像 × 0.45
      const avatarSize = Math.round((px * 1.4) / 2) * 2;
      // 占位字下限按单位折算（14rpx ↔ 7px 为同档物理尺寸）：防小字号把占位字缩成针尖
      const charFloor = unit === 'px' ? 7 : 14;
      this.setData({
        displayName,
        avatarUrl,
        avatarOrigin: resolveUploadUrl(avatarRaw),
        sizeUnit: unit,
        avatarSize,
        nameSize: px,
        charSize: Math.max(charFloor, Math.round(avatarSize * 0.45)),
        // 头像与姓名间距：rpx 档维持既有 8rpx 固定值；px 档按字号 0.4 折算——rpx 间距在横屏同样被放大，
        // 不折算会让 px 档的头像与姓名之间空出近一倍距离（size="10px" ⇒ 4px）
        gapCss: unit === 'px' ? `${Math.max(2, Math.round(px * 0.4))}px` : '8rpx',
        char,
      });
    },
    /** 缩略图加载失败 → 切原图；原图也失败则不再重试（防回环）。 */
    onAvatarError() {
      const orig = this.data.avatarOrigin;
      if (orig && this.data.avatarUrl !== orig) this.setData({ avatarUrl: orig });
    },
  },
});