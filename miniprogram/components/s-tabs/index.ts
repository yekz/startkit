const __sDebugBehavior_STabs = require('../_s-debug-behavior/index');
interface STabItem {
  label: string;
  count?: number;
  dot?: boolean;
}

Component({
  behaviors: [__sDebugBehavior_STabs],
  properties: {
    tabs: { type: Array, value: [] as STabItem[] },
    active: { type: Number, value: 0 },
    compact: { type: Boolean, value: false }, // 紧凑模式：嵌入 navbar slot 时缩尺寸
  },
  methods: {
    onTap(e: WechatMiniprogram.TouchEvent) {
      const index = e.currentTarget.dataset.index;
      this.setData({ active: index });
      this.triggerEvent('change', { index });
    }
  }
});