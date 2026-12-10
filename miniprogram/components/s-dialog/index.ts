const __sDebugBehavior_SDialog = require('../_s-debug-behavior/index');

// 键盘避让：面板底与键盘上沿的目标留白（px）
const KB_GAP = 12;

/** 视口高（px）：键盘弹起不改变 windowHeight，抬升几何以它作基准 */
function windowHeight(): number {
  const info = (typeof wx.getWindowInfo === 'function' && wx.getWindowInfo()) || wx.getSystemInfoSync();
  return (info && info.windowHeight) || 0;
}

/** 键盘回调句柄：实例私有暂存，不进 `data`（函数经 setData 序列化即丢，且它不参与渲染）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = { _kbCb: ((res: { height?: number }) => void) | null };

Component({
  behaviors: [__sDebugBehavior_SDialog],
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '' },
    content: { type: String, value: '' },
    confirmText: { type: String, value: '确定' },
    cancelText: { type: String, value: '取消' },
    showCancel: { type: Boolean, value: true },
    maskClosable: { type: Boolean, value: false },
    /** 显示 textarea 输入框（驳回等场景），输入值通过 input 事件回传 */
    showInput: { type: Boolean, value: false },
    inputPlaceholder: { type: String, value: '' },
    inputValue: { type: String, value: '' },
    /** 确认按钮 loading 态（由 confirm-behavior 自动管理） */
    confirmLoading: { type: Boolean, value: false }
  },
  data: {
    // 键盘抬升样式：只写包裹层内联 padding-bottom（最小抬升，几何推导见 _kbPad）
    kbStyle: ''
  },
  observers: {
    'visible': function(val: boolean) {
      if (!val && this.data.kbStyle) this.setData({ kbStyle: '' });
    }
  },
  lifetimes: {
    attached() {
      this._bindKeyboard();
    },
    detached() {
      this._unbindKeyboard();
    }
  },
  methods: {
    onClose() {
      this.setData({ visible: false });
      this.triggerEvent('close');
    },
    onCancel() {
      this.onClose();
      this.triggerEvent('cancel');
    },
    onConfirm() {
      if (!this.data.confirmLoading) {
        this.onClose();
      }
      this.triggerEvent('confirm', { inputValue: this.data.inputValue });
    },
    onInput(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      this.setData({ inputValue: e.detail.value });
      this.triggerEvent('input', { value: e.detail.value });
    },

    /** 键盘避让绑定（真机输入法工具条 + 键盘整体盖住按钮行）：
     *  抬升量走包裹层 padding-bottom，不用 transform——变换祖先会建 backdrop root，iOS 上面板玻璃失效。
     *  最小抬升：只抬到面板底贴键盘上沿（+KB_GAP），不像 s-sheet 那样整量抬键盘高——对话框居中，
     *  整量抬升会让短对话框飞到屏幕上半区。选择性解绑（off 传本实例回调），不碰同页其它监听者。 */
    _bindKeyboard() {
      const self = this as typeof this & Scratch;
      if (self._kbCb) return;
      if (typeof wx.onKeyboardHeightChange !== 'function') return;
      const cb = (res: { height?: number }) => {
        const kb = this.data.visible && res && res.height ? res.height : 0;
        if (!kb) {
          if (this.data.kbStyle) this.setData({ kbStyle: '' });
          return;
        }
        this._measurePanel((panelH: number) => {
          if (!this.data.visible) return;
          const style = `padding-bottom:${this._kbPad(panelH, kb)}px;`;
          if (this.data.kbStyle !== style) this.setData({ kbStyle: style });
        });
      };
      self._kbCb = cb;
      wx.onKeyboardHeightChange(cb);
    },

    _unbindKeyboard() {
      const self = this as typeof this & Scratch;
      const cb = self._kbCb;
      if (cb && typeof wx.offKeyboardHeightChange === 'function') wx.offKeyboardHeightChange(cb);
      self._kbCb = null;
      if (this.data.kbStyle) this.setData({ kbStyle: '' });
    },

    /** 量面板实际渲染高（px），量不到给 0 走回退 */
    _measurePanel(cb: (h: number) => void) {
      this.createSelectorQuery()
        .select('.s-dialog')
        .boundingClientRect((r: WechatMiniprogram.BoundingClientRectCallbackResult | null) => {
          cb(r && r.height ? r.height : 0);
        })
        .exec();
    },

    /** 包裹层 padding-bottom（px）：
     *  设屏高 H、键盘高 kb、面板高 panelH——居中态下包裹层 padding P 使面板上移 P/2，
     *  需要的位移 R = 面板底贴键盘上沿 = (panelH - H)/2 + kb + KB_GAP，故 P = panelH - H + 2(kb + KB_GAP)。
     *  钉顶上限：R 不得超过居中位到顶边的距离 (H - panelH)/2 - KB_GAP，即 P ≤ H - panelH - 2·KB_GAP
     *  （面板高于可用空间时钉住顶边不裁切，底边溢出交由面板自身处理）。
     *  测不到面板高（panelH=0）时按整量 kb 抬升（P = 2kb）：面板高必小于屏高的对话框恒能脱出键盘。 */
    _kbPad(panelH: number, kb: number) {
      const H = windowHeight();
      if (!panelH || !H) return kb * 2;
      const need = panelH - H + 2 * (kb + KB_GAP);
      const max = H - panelH - 2 * KB_GAP;
      return Math.max(0, Math.min(need, Math.max(0, max)));
    }
  }
});
