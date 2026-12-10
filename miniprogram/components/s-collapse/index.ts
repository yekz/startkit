const __sDebugBehavior_SCollapse = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SCollapse],
  properties: {
    title: { type: String, value: '' },
    defaultExpanded: { type: Boolean, value: false }
  },
  data: {
    expanded: false
  },
  lifetimes: {
    attached() {
      this.setData({ expanded: this.data.defaultExpanded });
    }
  },
  methods: {
    toggle() {
      this.setData({ expanded: !this.data.expanded });
      this.triggerEvent('toggle', { expanded: this.data.expanded });
    }
  }
});
