const __sDebugBehavior_SChip = require('../_s-debug-behavior/index');

Component({
  behaviors: [__sDebugBehavior_SChip],
  properties: {
    // chip 文案（快捷提问/建议项）。业务数据（如问题原文、目标 id）由消费方挂在宿主节点的 data-*，
    // 页面从 e.currentTarget.dataset 取——组件只负责「可点的胶囊」，不认识业务字段。
    text: { type: String, value: '' },
    // active：选中态（源店/筛选单选等「已选即高亮」场景）；disabled：不可点（禁用不抛 tap）。
    // 二者默认 false，既有消费方（qa / workbench 快捷问）行为不变。
    active: { type: Boolean, value: false },
    disabled: { type: Boolean, value: false },
    // size 尺度档（字符串档位名，取值口径同 s-user）：
    //   'md'（缺省）= 初版尺度，min-height 72rpx / 横向内衬 28rpx / --font-sm——不传即与既有观感一致；
    //   'sm' = 紧凑档，供气泡内的来源/引用类小胶囊（--font-tiny 字 + --sp-xs/--sp-sm 内衬），并开启长文案截断。
    // 截断生效前提：消费方在宿主排布盒上限宽（页面类写 max-width + min-width，见 pages/qa、pages/workbench）。
    size: { type: String, value: 'md' }
  },
  methods: {
    onTap() {
      if (this.data.disabled) return;
      this.triggerEvent('tap');
    }
  }
});
