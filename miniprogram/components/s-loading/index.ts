const __sDebugBehavior_SLoading = require('../_s-debug-behavior/index');
// 全站页面级加载转圈的唯一承载件（覆盖 28 页 37 处）：
// 收口前各页各写两行 <view class="loading-wrap"><view class="loading-spinner"></view></view>、
// 样式统一在 app.wxss 全局，是「样式统一了、结构没统一」的半组件化形态。
// 取值与 app.wxss 的 .loading-wrap/.loading-spinner 逐项等值（能落到 token 档位的已落 token，
// 36rpx/3rpx 无对应档位故保持原值），替换前后视觉零差异。
Component({
  behaviors: [__sDebugBehavior_SLoading],
  properties: {
    size: { type: String, value: 'default' },  // default 页级 100rpx 留白 / small 卡内或列表底部 32rpx
    text: { type: String, value: '' },         // 可选右侧说明文案；缺省只渲染转圈
  },
});
