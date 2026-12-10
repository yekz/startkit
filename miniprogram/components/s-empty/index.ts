const __sDebugBehavior_SEmpty = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SEmpty],
  options: {
    // 具名 slot（icon）必须开 multipleSlots（全组件普查补）；默认槽（重试钮等）不受影响
    multipleSlots: true,
  },
  properties: {
    title: { type: String, value: '暂无数据' },
    desc: { type: String, value: '' },
    // icon 留空时渲染中性默认图标 🗂️；传入则覆盖（如失败态 📡）
    icon: { type: String, value: '' }
  }
});
