const __sDebugBehavior_SActionGroup = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SActionGroup],
  options: {
    multipleSlots: true
  },
  properties: {
    /** 布局方向：horizontal（水平，默认）| vertical（垂直） */
    layout: { type: String, value: 'horizontal' },
    /** 是否卡片包裹（默认 false，行内模式） */
    card: { type: Boolean, value: false },
    /** 标题（可选） */
    title: { type: String, value: '' },
    /** 副标题（可选） */
    subtitle: { type: String, value: '' },
    /** 对齐方式：left | center | right（默认 right） */
    align: { type: String, value: 'right' }
  },
  observers: {
    align(val) {
      this.setData({
        _alignLeft: val === 'left',
        _alignCenter: val === 'center',
        _alignRight: val === 'right'
      });
    }
  },
  data: {
    _alignLeft: false,
    _alignCenter: false,
    _alignRight: true
  }
});
