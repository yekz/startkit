const __sDebugBehavior_SBadge = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SBadge],
  properties: {
    count: { type: Number, value: 0 },
    dot: { type: Boolean, value: false },
    size: { type: String, value: 'md' },  // sm | md
    type: { type: String, value: 'red' },  // red | gray（number-dot）
    maxCount: { type: Number, value: 99 }
  },
  data: {
    displayCount: '',
    visible: false
  },
  observers: {
    'count, dot, maxCount': function() {
      this.update();
    }
  },
  lifetimes: {
    attached() {
      this.update();
    }
  },
  methods: {
    update() {
      const { count, dot, maxCount } = this.data;
      const visible = dot || count > 0;
      const displayCount = count > maxCount ? maxCount + '+' : String(count);
      this.setData({ visible, displayCount });
    }
  }
});
