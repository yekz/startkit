const __sDebugBehavior_SActionSheet = require('../_s-debug-behavior/index');
interface ActionItem {
  text: string;
  danger?: boolean;
}

Component({
  behaviors: [__sDebugBehavior_SActionSheet],
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '' },
    actions: { type: Array, value: [] as ActionItem[] }
  },
  methods: {
    onClose() {
      this.setData({ visible: false });
      this.triggerEvent('close');
    },
    onActionTap(e: WechatMiniprogram.TouchEvent) {
      const index = e.currentTarget.dataset.index;
      this.triggerEvent('select', { index, action: this.data.actions[index] });
      this.onClose();
    }
  }
});
