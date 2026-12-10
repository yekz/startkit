const __sDebugBehavior_SSearch = require('../_s-debug-behavior/index');

/**
 * s-search：框内右侧清空按钮（X）契约（「所有搜索框，输入内容后框内右侧应有
 * X 按钮（点击清空并自动重新搜索恢复未搜索状态）」）。组件级落地，宿主页面零改动即全覆盖。
 *
 * 显隐：`clearable && value` —— 空值不渲染 X（无值可清时不占框内右侧、不误导可点）。
 * 点 X（catchtap 断冒泡，禁连带触发宿主行/卡片的 tap）依次做三件事，全部走**既有事件名**，
 * 与「用户逐字删到空 + 敲回车」对宿主完全等价，故宿主无需为新契约改一行代码：
 *   1. setData({ value: '' })      —— 清组件内值（自持态 + 受控回显同步消失）
 *   3. triggerEvent('search')      —— 仅「搜索语义」才派发：宿主 bind:search 接的是重新检索
 * 外加一枚语义事件 'clear'（现有宿主均未监听，零影响；供后续需要区分「清空」与「普通输入」的宿主用）。
 *
 * ⚠️ 为什么 search 要按 confirmType 分档（禁无条件派发）：本组件在仓内承担两种语义——
 *   提问输入框（confirm-type="send"：qa 页 bind:search="send"、workbench 提问浮窗 bind:search="ask"）。
 *   后两处的 bind:search 是「发送问题」，清空若等价于敲回车就会把空问题发出去，且 workbench 的
 *   ask() 会因此弹「先输入问题」toast（实测 workbench.ts:1729）。故 send 语义只清文本、不派发 search。
 *
 * 禁私改宿主 data：组件只 triggerEvent，页面自己 setData（同 s-input/s-picker 的既有姿势）。
 */
Component({
  behaviors: [__sDebugBehavior_SSearch],
  properties: {
    placeholder: { type: String, value: '搜索…' },
    value: { type: String, value: '' },
    buttonText: { type: String, value: '搜索' },   // 操作按钮文案（搜索/提问等，语义通用）
    confirmType: { type: String, value: 'search' }, // 键盘确认键：search/send 等；同时是「搜索语义」判据（见文件头）
    focus: { type: Boolean, value: false },         // 自动聚焦（AI 对话等场景）
    adjustPosition: { type: Boolean, value: true }, // 键盘是否自动顶起（AI 对话页手动抬升时传 false）
    clearable: { type: Boolean, value: true },      // 框内清空 X（所有搜索框默认开）
  },
  data: {
    focused: false, // 聚焦态：自绘占位文本据此隐藏（原生 placeholder 已弃用，见 index.wxml 注释）
  },
  methods: {
    onInput(e: WechatMiniprogram.Input) {
      this.setData({ value: e.detail.value });
      this.triggerEvent('input', { value: e.detail.value });
    },
    onSearch() {
      this.triggerEvent('search', { value: this.data.value });
    },
    /** 点框内 X：清值 + 派发与「删空后敲回车」等价的事件序列（契约见文件头）。 */
    onClear() {
      if (!this.data.clearable || !this.data.value) return;
      this.setData({ value: '' });
      this.triggerEvent('input', { value: '' });
      this.triggerEvent('clear', { value: '' });
      if (this.data.confirmType === 'search') this.triggerEvent('search', { value: '' });
    },
    onFocus(e: WechatMiniprogram.CustomEvent) {
      this.setData({ focused: true });
      this.triggerEvent('focus', e.detail);
    },
    onBlur(e: WechatMiniprogram.CustomEvent) {
      this.setData({ focused: false });
      this.triggerEvent('blur', e.detail);
    },
  },
});
