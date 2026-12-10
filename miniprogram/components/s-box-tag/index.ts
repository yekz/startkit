// s-box-tag：箱子链接胶囊（收口各处手写「📦 箱名」纯文本 + 裸跳转文案）
// 胶囊 = 可点的箱子详情入口：catch:tap → triggerEvent('tap')，业务数据（box_id/team_id）
// 由宿主节点 data-* 自取、跳转走宿主 navTo——组件禁持路由（本仓规矩，见 utils/nav-behavior）。
// name 取页面经 utils/format derivePlaceDisplay 解析后的展示箱名，组件不造兜底名副本。
// boxId 为空即「无箱可跳」：退化为不可点纯展示态（onTap 短路、无按压反馈）。
// 箱子四态配色口径未定（状态机改造进行中），本件不带 status。
const __sDebugBehavior_SBoxTag = require('../_s-debug-behavior/index');

Component({
  behaviors: [__sDebugBehavior_SBoxTag],
  properties: {
    // 箱名（宿主注入已解析的展示名，如「厨房杂物箱」）
    name: { type: String, value: '' },
    // 箱 id：非空即可点；空串退化为纯展示（调用方把 derivePlaceDisplay 的 box_id 原样传入）
    boxId: { type: String, value: '' },
  },
  methods: {
    onTap() {
      if (!this.data.boxId) return;
      this.triggerEvent('tap');
    },
  },
});
