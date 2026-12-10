const __sDebugBehavior_SFilter = require('../_s-debug-behavior/index');
interface SFilterOption {
  label: string;
  value: string;
  count?: number;
}

Component({
  behaviors: [__sDebugBehavior_SFilter],
  properties: {
    options: { type: Array, value: [] as SFilterOption[] },
    value: { type: String, value: '' }
  },
  lifetimes: {
    attached() {
      const first = this.data.options[0];
      if (this.data.options.length && !this.data.value && first) {
        this.setData({ value: first.value });
      }
    }
  },
  observers: {
    'options': function(options: SFilterOption[]) {
      const first = options[0];
      if (options.length && !this.data.value && first) {
        this.setData({ value: first.value });
      }
    }
  },
  methods: {
    onTap(e: WechatMiniprogram.TouchEvent) {
      const val = e.currentTarget.dataset.value;
      this.setData({ value: val });
      this.triggerEvent('change', { value: val, index: this.data.options.findIndex((o: SFilterOption) => o.value === val) });
    }
  }
});
