const __sDebugBehavior_SIcon = require('../_s-debug-behavior/index');
const theme = require('../../utils/theme');
import { svgToDataUri } from '../../utils/svg-data-uri';

// 内置 SVG 图标路径数据（viewBox 24x24，fill=currentColor）。
// 仅覆盖项目实际用到的图标（team / usergroup / calendar / check-circle / check / back / wechat / alert-circle），零运行时依赖。
// 微信 WXML 内联 <svg> 非标准标签（真机不渲染、miniprogram-simulate 编译报
// "component svg not found"）→ 改为与 custom-tab-bar 同源方案：SVG 源按 currentColor 编译为
// base64 data URI，由 <image> 渲染（微信 <image> 原生支持 data URI SVG，真机+模拟器一致）。
// 二次修复：data URI 是独立文档 <image> 内 currentColor 不继承父样式 →
// color 为空时默认取当前主题 muted 灰（getThemeDef().tabInactive，#595A5C 系），
// 保证图标有真实色值而非失效的 currentColor。
// 图标条目：string = 单 path（fill-rule 默认 nonzero，与历史行为一致）；
// { d, rule } = 显式 fill-rule（evenodd 用于挖孔，如 wechat 双眼；initials 无需）。
const ICON_PATHS: Record<string, string | { d: string; rule?: 'nonzero' | 'evenodd' }> = {
  // 店铺（更换）：Material team 标准店铺门面（雨棚 + 门 + 双墙），
  // 替换原「飞书组织树形」（上框分叉两框）——后者太丑、语义如组织树而非店铺
  team: 'M20 4H4v2h16V4zm1 10v-2l-1-5H4l-1 5v2h1v6h10v-6h4v6h2v-6h1zm-9 4H6v-4h6v4z',
  // 返回箭头（Material chevron_left 风格：左向弯箭头，同微信原生返回图标美学）
  back: 'M15.4 7.4L14 6l-6 6 6 6 1.4-1.4L10.8 12z',
  usergroup: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-3.3 0-6 1.8-6 4v2h12v-2c0-2.2-2.7-4-6-4zm8-2a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 2c-2.3 0-4 1.2-4 2.8V17h8v-1.2c0-1.6-1.7-2.8-4-2.8z',
  calendar: 'M7 2v2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2H7zM5 8h14v11H5V8zm3 2v2h2v-2H8zm0 4v2h2v-2H8zm4-4v2h2v-2h-2zm0 4v2h2v-2h-2z',
  'check-circle': 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1.2 14.2L6 11.4l1.4-1.4 3.4 3.4 6.6-6.6L19 8.2l-8.2 8z',
  // 纯勾选（无圆底）：Material check 勾形，替代系统字体 ✓ 字形——
  // 字形随端字体（iOS/Android/开发者工具）笔画不一且显粗糙；勾标记统一走 SVG。
  // 圆底由调用方样式提供（s-check-mark 的 44rpx brand-strong 圆、s-picker 的 36rpx 圆），
  // 本图标只负责勾形，白色等字面色由 color 传字面 hex（data URI 独立文档不解析 var()）。
  check: 'M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z',
  // 微信已绑定：Material chat 气泡 + 双眼（evenodd 挖孔），绿色语义 =
  // 已绑定真实 openid。非微信官方 logo，规避商标复制。
  wechat: {
    d: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-5 5V6zM8.5 8.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM13.5 8.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
    rule: 'evenodd',
  },
  // 标准 path（细圆环 + 「!」），作报告行的「偏技术面」开关钮字形——禁 emoji 顶替（跨端字形不稳）。
  // evenodd：环＝外圆/内圆奇偶相消成孔，「!」两枚矩形再补一层穿越 ⇒ 与 path 绕向无关恒出环＋感叹号。
  'alert-circle': {
    d: 'M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z',
    rule: 'evenodd',
  },
};

// 把 SVG 源（fill=currentColor）编码为 base64 data URI＝utils/svg-data-uri 单源
// （收归前本组件自写一份 `charCodeAt(i) & 0xff` latin1 版；本图标源现查纯 ASCII，
//   两种编码对 ASCII 逐字节同解 ⇒ 换入口不改一字节输出。禁在本文件再复写）。

function defaultColor(): string {
  try {
    const def = theme.getThemeDef(theme.getTheme());
    return (def && def.tabInactive) || '#595A5C';
  } catch (e) {
    return '#595A5C';
  }
}

// 语义色名：s-icon 走 <image> 渲染 base64 data URI——独立文档，
// CSS 变量（var(--success)）不解析会静默落黑，故调用方传语义色名（如 color="success"），
// 组件内 resolve 为字面 hex。值须与 styles/themes/_base.wxss 的 --{name} 严格一致
// （SSOT 锚定守卫：tests/test_s_icon_colors.py，改这里必须同步主题侧）。
const SEMANTIC_COLORS: Record<string, string> = {
  success: '#22c55e',
  danger: '#e34d59',
  // 品牌红（s-team 零量档的图标取色；值锚 _base.wxss --brand 字面档）
  brand: '#EF3340',
};

function compilePayload(name: string, color: string): string {
  const entry = ICON_PATHS[name];
  if (!entry) return '';
  // 语义色名 resolve；否则原样透传（hex / 任意 CSS 色值；var() 在独立文档不解析，调用方勿传）
  const fill = SEMANTIC_COLORS[color] || color || defaultColor();
  const d = typeof entry === 'string' ? entry : entry.d;
  // evenodd 用于挖孔路径（如 wechat 双眼）；其余保持默认 nonzero，历史图标零影响。
  const rule = typeof entry === 'string' ? '' : entry.rule === 'evenodd' ? ' fill-rule="evenodd"' : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${fill}"${rule}><path d="${d}"/></svg>`;
  return svgToDataUri(svg);
}

Component({
  behaviors: [__sDebugBehavior_SIcon],
  properties: {
    name: { type: String, value: '' },       // 图标名（内置 SVG 映射）
    size: { type: Number, value: 19 },       // px 值（默认 19px）
    color: { type: String, value: '' }       // 颜色，默认 currentColor
  },
  data: {
    sizeRpx: 38,
    src: ''                                   // base64 data URI（由 name/color 编译）
  },
  observers: {
    'name, color': function(val: string, color: string) {
      this.setData({ src: compilePayload(val, color) });
    },
    'size': function(val: number) {
      this.setData({ sizeRpx: val * 2 });
    }
  },
  lifetimes: {
    attached() {
      this.setData({
        sizeRpx: this.data.size * 2,
        src: compilePayload(this.data.name, this.data.color)
      });
    }
  }
});