const __sDebugBehavior_SFormItem = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SFormItem],
  properties: {
    label: { type: String, value: '' },
    required: { type: Boolean, value: false },
    help: { type: String, value: '' },
    error: { type: String, value: '' },
    inlineError: { type: Boolean, value: false } // true：label 行内右侧 error（对齐页面 .form-label 布局）
  }
});
