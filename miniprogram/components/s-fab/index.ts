// s-fab：悬浮操作按钮（Floating Action Button）
// 定位：页面右侧浮动，统一避让自定义 tabBar；bottom 支持 JS 动态抬升（键盘场景传 rpx 值）
const __sDebugBehavior_SFab = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SFab],
  properties: {
    text: { type: String, value: '＋' },   // 按钮内容（文字/符号）
    size: { type: Number, value: 96 },      // 直径 rpx
    fontSize: { type: Number, value: 52 },  // 内容字号 rpx
    bottom: { type: Number, value: 176 },   // 距屏底 rpx（不含安全区，会叠加 env(safe-area-inset-bottom)）
  },
  methods: {
    onTap() {
      this.triggerEvent('tap');
    },
  },
});
