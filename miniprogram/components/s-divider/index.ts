const __sDebugBehavior_SDivider = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SDivider],
  options: { multipleSlots: true },
  properties: {
    type: { type: String, value: 'solid' },  // solid | dashed
    text: { type: String, value: '' },
    hasContent: { type: Boolean, value: false },  // 使用slot时外部设true
  }
});
