// 页面分享混入：onShareAppMessage / onShareTimeline 全局兜底。
// 用法：页面 behaviors 数组加入 shareBehavior（与 themeBehavior/navBehavior 同范式），页面即解锁「转发」；
// 需自定义卡片标题/直达路径的页面（详情页/问答页），在自身 methods 定义 onShareAppMessage 覆盖
//（组件自身 methods 合并优先于 behaviors）。
// 标题/兜底工具在 utils/share.ts（shareTitle / defaultShare）——Behavior() 返回字符串 id，
// 往 module.exports 挂函数会抛「Cannot create property on string」，故工具独立成模块。
const share = require('./share');

module.exports = Behavior({
  methods: {
    onShareAppMessage() {
      return share.defaultShare();
    },
    onShareTimeline() {
      return { title: share.baseTitle() };
    },
  },
});
