// s-time：时间展示组件
// 默认显示人性化相对时间（如「2小时前」「昨天」「3天前」）；
// 点击切换为精确时间（如「2026.01.12 15:29」），再次点击回落。
// catchtap 阻止冒泡，避免嵌入可点击卡片时误触发父级跳转。
const __sDebugBehavior_STime = require('../_s-debug-behavior/index');
const time = require('../../utils/time');

Component({
  behaviors: [__sDebugBehavior_STime],
  properties: {
    value: { type: String, value: '' },          // ISO 8601 或 "YYYY-MM-DD HH:mm"
    prefix: { type: String, value: '' },          // 前缀文案，如「截止 」
    format: { type: String, value: 'YYYY.MM.DD HH:mm' }, // 精确时间格式
    toggle: { type: Boolean, value: true },       // 是否允许点击切换精确时间
  },
  data: {
    display: '',
    showExact: false,
    relative: '',
    exact: '',
  },
  observers: {
    'value,format': function (value, format) {
      const relative = time.humanizeTime(value);
      const exact = time.formatExact(value, format || 'YYYY.MM.DD HH:mm');
      this.setData({ relative, exact, showExact: false, display: relative });
    },
  },
  methods: {
    onTap() {
      if (!this.data.toggle) return;
      const showExact = !this.data.showExact;
      this.setData({ showExact, display: showExact ? this.data.exact : this.data.relative });
    },
  },
});
