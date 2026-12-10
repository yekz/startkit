// 通用确认弹窗 Behavior：统一使用 s-dialog
// 用法：页面 js 引入本 Behavior；wxml 末尾放一个 <s-dialog>（绑定 _cf.*）；
//      调用 this.$confirm({ title, content, okText, cancelText, onOk, showInput, inputPlaceholder })
interface ConfirmOptions {
  title?: string;
  content?: string;
  okText?: string;
  cancelText?: string;
  showCancel?: boolean;
  showInput?: boolean;
  inputPlaceholder?: string;
  onOk?: (inputValue: string) => void;
  onCancel?: () => void;
}
// _cfOnOk/_cfOnCancel 属实例私有暂存（不进 data，避免响应式污染），
// 交叠加宽姿势与定死的 `this as typeof this & Scratch` 同款。
// 回调返回型在此放宽为 `void | PromiseLike<unknown>`：本 Behavior 的 _cfOk 运行时就按
// 「拿到 thenable 则转 loading、否则立即关」分支处理（见下方 result.then 判据），
// 而 ConfirmOptions 的对外声明保持不变（窄声明赋给宽槽位安全，且不触碰跨文件契约）。
type CfResult = void | PromiseLike<unknown>;
type Scratch = {
  _cfOnOk: ((inputValue: string) => CfResult) | null;
  _cfOnCancel: (() => void) | null;
};
module.exports = Behavior({
  data: {
    _cf: {
      visible: false,
      title: '',
      content: '',
      confirmText: '确定',
      cancelText: '取消',
      showCancel: true,
      showInput: false,
      inputPlaceholder: '',
      inputValue: '',
      /** 确认按钮 loading 态（onOk 返回 Promise 时自动管理） */
      confirmLoading: false,
    },
  },
  methods: {
    $confirm(opts: ConfirmOptions) {
      const inst = this as typeof this & Scratch;
      inst._cfOnOk = typeof opts.onOk === 'function' ? opts.onOk : null;
      inst._cfOnCancel = typeof opts.onCancel === 'function' ? opts.onCancel : null;
      this.setData({
        _cf: {
          visible: true,
          title: opts.title || '提示',
          content: opts.content || '',
          confirmText: opts.okText || '确定',
          cancelText: opts.cancelText || '取消',
          showCancel: opts.showCancel !== false,
          showInput: !!opts.showInput,
          inputPlaceholder: opts.inputPlaceholder || '',
          inputValue: '',
          confirmLoading: false,
        },
      });
    },
    _cfOk() {
      const inst = this as typeof this & Scratch;
      const cb = inst._cfOnOk;
      const inputVal = this.data._cf.inputValue;
      inst._cfOnOk = null;
      inst._cfOnCancel = null;
      if (!cb) {
        this.setData({ '_cf.visible': false });
        return;
      }
      const result = cb(inputVal);
      // onOk 返回 Promise → 保持弹窗不关闭，确认按钮显示 loading，直到 resolve/reject
      if (result && typeof result.then === 'function') {
        this.setData({ '_cf.confirmLoading': true });
        result.then(
          () => this.setData({ '_cf.visible': false, '_cf.confirmLoading': false }),
          () => this.setData({ '_cf.confirmLoading': false }),
        );
      } else {
        // 同步回调：立即关闭
        this.setData({ '_cf.visible': false });
      }
    },
    _cfCancel() {
      const inst = this as typeof this & Scratch;
      const cb = inst._cfOnCancel;
      this.setData({ '_cf.visible': false, '_cf.confirmLoading': false });
      inst._cfOnOk = null;
      inst._cfOnCancel = null;
      if (cb) cb();
    },
    _cfInput(e: WechatMiniprogram.Input) {
      this.setData({ '_cf.inputValue': e.detail.value });
    },
  },
});
