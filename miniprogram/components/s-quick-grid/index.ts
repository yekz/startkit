const __sDebugBehavior_SQuickGrid = require('../_s-debug-behavior/index');
interface QuickItem {
  icon: string;
  label: string;
  count?: number; // 红标数字（临期/借用/库存不足等未读计数）
  active?: boolean; // 高亮态（筛选激活时，如「库存不足」）
}

Component({
  behaviors: [__sDebugBehavior_SQuickGrid],
  properties: {
    items: { type: Array, value: [] as QuickItem[] }
  },
  methods: {
    onItemTap(e: WechatMiniprogram.TouchEvent) {
      const index = e.currentTarget.dataset.index;
      this.triggerEvent('select', { index, item: this.data.items[index] });
    }
  }
});
