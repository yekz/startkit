const __sDebugBehavior_SCell = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SCell],
  options: {
    multipleSlots: true
  },
  relations: {
    '../s-cell-group/index': {
      type: 'ancestor'
    }
  },
  properties: {
    title: { type: String, value: '' },
    subtitle: { type: String, value: '' },
    desc: { type: String, value: '' },
    note: { type: String, value: '' },
    // 右区金额/徽标位具名槽：置 true 时渲染 <slot name="noteSlot">
    // 并以槽内容替位 note 文本；slot 内容组件侧无法自动探测（微信限制），故显式开关，不传＝逐像素不变。
    hasNoteSlot: { type: Boolean, value: false },
    arrow: { type: Boolean, value: false },
    last: { type: Boolean, value: false }, // 独立使用（不在 s-cell-group 内）时末行无线增加
    // 页面以具名 slot 传图标（如 <text class="emoji-icon">🏪</text>）时须置 true；
    // slot 内容无法被组件自动探测（微信限制），故用显式属性开关。
    hasIconSlot: { type: Boolean, value: false },
    // 水平全出血：容器已有左右 padding（如 s-section）时置 true，消除自身 32rpx 水平 padding，
    // 让 cell 内容左边缘与容器标题对齐（默认 false，兼容 s-cell-group 0-padding 场景）
    flush: { type: Boolean, value: false },
    card: { type: Boolean, value: false }
  },
  data: {
    isFirstChild: false,
    isLastChild: false
  },
  methods: {
    onTap() {
      // 组件事件转发（二次修复）：根节点用 catchtap 阻断原生 tap 冒泡，
      // 仅保留 triggerEvent 自定义事件这一路到达页面 —— 若根节点用 bindtap，真机原生冒泡 +
      // triggerEvent({bubbles:true}) 会同名双路到达页面 bind:tap，一次点击触发两次
      // （调试开关表现为：点一下 toast「已关闭」、状态没变 = 第一次翻"开"第二次翻回"关"）。
      this.triggerEvent('tap', {}, { bubbles: true });
    }
  }
});
