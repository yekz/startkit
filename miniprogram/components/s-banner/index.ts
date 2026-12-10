const __sDebugBehavior_SBanner = require('../_s-debug-behavior/index');

Component({
  behaviors: [__sDebugBehavior_SBanner],
  properties: {
    // tone：色调语义，目前落 danger（逾期/危险提示条），后续按真实消费方增量补 warn/info，禁凭空造变体。
    tone: { type: String, value: 'danger' },
    // 单行提示文案；带前缀符号（如「⚠️」）由消费方写进 text，组件不内置图标。复杂内容走默认 slot。
    text: { type: String, value: '' }
  },
  methods: {
    onTap() {
      this.triggerEvent('tap');
    }
  }
});
