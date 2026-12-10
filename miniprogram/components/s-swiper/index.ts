const __sDebugBehavior_SSwiper = require('../_s-debug-behavior/index');
interface SlideItem {
  kicker?: string;
  title: string;
  cta?: string;
}

/** 实例私有暂存（轮播自动播放定时器句柄），不进 `data`（避免响应式污染）。
 *  收型姿势＝方法内 `const self = this as typeof this & Scratch`（定死的交叠加宽，零 `any`、零全局基座污染）。 */
type Scratch = { _timer: number | null };

Component({
  behaviors: [__sDebugBehavior_SSwiper],
  properties: {
    slides: { type: Array, value: [] as SlideItem[] },
    interval: { type: Number, value: 5200 },  //  轮播间隔
    autoplay: { type: Boolean, value: true }
  },
  data: {
    currentIndex: 0
  },
  lifetimes: {
    attached() {
      const self = this as typeof this & Scratch;
      if (this.data.autoplay && this.data.slides.length > 1) {
        self._timer = setInterval(() => {
          this.next();
        }, this.data.interval);
      }
    },
    detached() {
      const self = this as typeof this & Scratch;
      if (self._timer) clearInterval(self._timer);
    }
  },
  methods: {
    next() {
      const { currentIndex, slides } = this.data;
      const nextIndex = (currentIndex + 1) % slides.length;
      this.setData({ currentIndex: nextIndex });
    },
    onScroll() {
      // 可根据 scroll 位置更新 currentIndex
    }
  }
});
