const __sDebugBehavior_SInput = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SInput],
  options: {
    styleIsolation: 'apply-shared' // 允许页面布局类（grow/num-input 等）穿透到组件根节点
  },
  /**
   * 框内清空 X（「所有搜索框，输入内容后框内右侧应有 X 按钮（点击清空并自动重新搜索
   * 恢复未搜索状态）」）——s-input 侧走 **opt-in**：`clearable` 默认 false，宿主显式传才生效。
   * 缘由：s-input 全仓 40+ 处绝大多数是表单录入框（金额/名称/原因），给它们统一挂 X 属越界外推；
   *   承载搜索语义的只有「输入即检索」的六处宿主（s-master-picker 分类 / entry 分类 / item.edit 分类 /
   *   `clearable` 认领（作用域纪律）。漏认领由渲染级锁当场拦
   *   （tests/miniprogram/search-clear-behavior.test.js「认领面锁」）。
   * 事件姿势与 s-search 同源但**只派发 input**：这几处宿主的 bindinput 就是防抖重跑检索
   *   （s-master-picker.ts:145「清空关键字 = 回全量列表」即既有口径），故 input('') 已等价「恢复未搜索态」；
   *   再补一发 confirm 会让宿主重复检索一次（且 s-input 的 confirm 是键盘完成键语义，不是搜索）。
   * 与 isTextarea/disabled 互斥：多行草稿与禁用回显都不该有清空钮（见 index.wxml 的 wx:if）。
   */
  properties: {
    label: { type: String, value: '' },
    value: { type: String, value: '' },
    placeholder: { type: String, value: '' },
    inputType: { type: String, value: 'text' },
    isTextarea: { type: Boolean, value: false },
    autoHeight: { type: Boolean, value: true },
    disabled: { type: Boolean, value: false },
    full: { type: Boolean, value: false },
    error: { type: Boolean, value: false },
    maxlength: { type: Number, value: 140 },
    confirmType: { type: String, value: 'done' }, // done | send | search | next | go
    focused: { type: Boolean, value: false }, // 内部样式态（onFocus/onBlur 维护，外部不用传）
    // 受控自动聚焦（评论弹窗起）：外部 false→true 翻转触发聚焦，与 s-search 的 focus 同款命名
    focus: { type: Boolean, value: false },
    // 键盘是否自动顶起（透传微信 adjust-position，默认 true = 现状不变）：
    // 底部弹层（s-sheet keyboardAvoid）手动抬升时传 false，避免系统顶起与弹层抬升双重位移
    adjustPosition: { type: Boolean, value: true },
    // 框内清空 X（起）：默认关，仅承载搜索语义的宿主显式开启（契约见上方注释块）
    clearable: { type: Boolean, value: false }
  },
  methods: {
    onInput(e: WechatMiniprogram.Input) {
      this.setData({ value: e.detail.value });
      this.triggerEvent('input', { value: e.detail.value });
    },
    /** 点框内 X：清值 + 派发与「用户逐字删到空」完全等价的 input，宿主按原绑定重跑检索回未搜索态。
     *  守卫条件与 index.wxml 的 wx:if 严格同式（三态互斥）——模板已不渲染，这里再挡一道，
     *  防后续有人从别处直调 onClear 绕开模板判据。 */
    onClear() {
      if (!this.data.clearable || !this.data.value || this.data.disabled || this.data.isTextarea) return;
      this.setData({ value: '' });
      this.triggerEvent('input', { value: '' });
      this.triggerEvent('clear', { value: '' });
    },
    /** focus 透传 detail.height（基础库 1.9.90 起微信随聚焦事件下发键盘高）：
     *  这是底部弹层键盘避让的**主源**——自绘键盘（如 type=number）在部分机型不喂
     *  设备未给高时回 0，调用方据 0 判「本源未给高」、交回落源。 */
    onFocus(e: WechatMiniprogram.Input) {
      this.setData({ focused: true });
      const detail = e.detail as WechatMiniprogram.Input['detail'] & { height?: number };
      this.triggerEvent('focus', { value: detail.value, height: detail.height || 0 });
    },
    onBlur(e: WechatMiniprogram.Input) {
      this.setData({ focused: false });
      this.triggerEvent('blur', { value: e.detail.value });
    },
    onConfirm(e: WechatMiniprogram.Input) {
      this.triggerEvent('confirm', { value: e.detail.value });
    }
  }
});

