const __sDebugBehavior_SButton = require('../_s-debug-behavior/index');
// 等待期分档提示的文案与档位单源（默认关闭；仅带 AI 核验等长耗时腿的提交按钮显式开 waitStage）
const { startAiWaitHint } = require('../../utils/ai-wait');

/** 实例私有暂存（等待期分档提示的 stop 句柄，utils/ai-wait 返回），不进 `data`（避免响应式污染）。
 *  收型姿势＝方法内 `const self = this as typeof this & Scratch`（定死的交叠加宽，零 `any`、零全局基座污染）。 */
type Scratch = { _waitStop: (() => void) | null };

Component({
  behaviors: [__sDebugBehavior_SButton],
  options: {
    multipleSlots: true,
    styleIsolation: 'apply-shared' // 允许页面布局类（grow/mt8 等）穿透到组件根节点
  },
  properties: {
    type: { type: String, value: 'primary' },  // primary | brand | ghost | danger | success | accent | muted（brand=方案 C 情绪按钮）
    size: { type: String, value: 'normal' },   // normal | mini | mini-s（mini-s=芯片级紧凑按钮组专用）
    variant: { type: String, value: 'default' }, // default | solid（solid=实心填色白字，对齐大按钮配色；mini/mini-s 均生效）
    text: { type: String, value: '' },
    disabled: { type: Boolean, value: false },
    loading: { type: Boolean, value: false },
    loadingText: { type: String, value: '加载中…' },
    block: { type: Boolean, value: false },
    icon: { type: String, value: '' },
    // 等待期分档提示开关（opt-in）：loading 转 true 起按 utils/ai-wait 的档位换按钮文案，转 false 即复位。
    // 关闭时显示逻辑与改造前逐字一致（单档 loadingText）——本组件全站数百处共用，
    // 默认开档会把「提交」类短等待也念成核验话术，故禁默认开启。
    waitStage: { type: Boolean, value: false }
  },
  data: {
    stageText: '',
  },
  lifetimes: {
    detached() {
      this._stopWaitStage();
    },
  },
  observers: {
    'loading, waitStage'(loading: boolean, waitStage: boolean) {
      if (loading && waitStage) this._startWaitStage();
      else this._stopWaitStage();
    },
  },
  methods: {
    onTap() {
      if (this.data.disabled || this.data.loading) return;
      this.triggerEvent('tap');
    },
    /** 进入等待：立即落首档（不等第一个跨档点），后续由 utils/ai-wait 按阈值排程 */
    _startWaitStage() {
      const self = this as typeof this & Scratch;
      if (self._waitStop) return; // 已在等待中：禁重复起排程（两个 stop 句柄会漏清一个）
      self._waitStop = startAiWaitHint((text: string) => {
        if (text !== this.data.stageText) this.setData({ stageText: text });
      });
    },
    /** 退出等待／组件销毁：停排程并复位，避免打到已销毁实例或复用旧档 */
    _stopWaitStage() {
      const self = this as typeof this & Scratch;
      if (self._waitStop) {
        self._waitStop();
        self._waitStop = null;
      }
      if (this.data.stageText) this.setData({ stageText: '' });
    }
  }
});
