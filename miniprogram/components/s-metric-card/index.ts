const __sDebugBehavior_SMetricCard = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SMetricCard],
  properties: {
    label: { type: String, value: '' },
    value: { type: String, value: '' },
    unit: { type: String, value: '' },
    colorIndex: { type: Number, value: 0 },
    clickable: { type: Boolean, value: false },
    valueClass: { type: String, value: '' }
  },
  methods: {
    onTap() {
      if (this.data.clickable) {
        this.triggerEvent('tap');
      }
    }
  }
});
