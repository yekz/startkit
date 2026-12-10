const __sDebugBehavior_SToast = require('../_s-debug-behavior/index');

/** 实例私有暂存（toast 自动隐藏定时器句柄），不进 `data`（避免响应式污染）。
 *  收型姿势＝方法内 `const self = this as typeof this & Scratch`（定死的交叠加宽，零 `any`、零全局基座污染）。 */
type Scratch = { _timer: number | null };

Component({
  behaviors: [__sDebugBehavior_SToast],
  properties: {},
  data: {
    visible: false,
    rendered: false,
    message: '',
    icon: ''
  },
  lifetimes: {
    attached() {
      const self = this as typeof this & Scratch;
      self._timer = null as number | null;
    },
    detached() {
      const self = this as typeof this & Scratch;
      if (self._timer) clearTimeout(self._timer);
    }
  },
  methods: {
    show(options: { message: string; icon?: string; duration?: number }) {
      const self = this as typeof this & Scratch;
      const { message, icon = '', duration = 1800 } = options;
      if (self._timer) clearTimeout(self._timer);
      this.setData({ rendered: true, message, icon, visible: true });
      self._timer = setTimeout(() => {
        this.setData({ visible: false });
        setTimeout(() => this.setData({ rendered: false }), 200);
      }, duration);
    }
  }
});
