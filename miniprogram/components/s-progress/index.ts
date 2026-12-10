const __sDebugBehavior_SProgress = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SProgress],
  properties: {
    value: { type: Number, value: 0 },
    showLabel: { type: Boolean, value: false },
    brand: { type: Boolean, value: false } /* 方案 C：雾绯渐变（品牌/业绩指标） */,
    /* 细条档（8rpx，中性进度指示；默认 16rpx 品牌渐变） */
    thin: { type: Boolean, value: false },
    /* 中性填充（var(--chrome) 纯色，协作/会签等非品牌语义进度；默认品牌渐变） */
    chrome: { type: Boolean, value: false }
  },
  data: {
    clampedValue: 0
  },
  observers: {
    'value': function(val: number) {
      this.setData({ clampedValue: Math.max(0, Math.min(100, Math.round(val))) });
    }
  },
  lifetimes: {
    attached() {
      this.setData({ clampedValue: Math.max(0, Math.min(100, Math.round(this.data.value))) });
    }
  }
});
