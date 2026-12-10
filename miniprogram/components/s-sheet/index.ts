/**
 * s-sheet： 底部弹层（全项目底部弹层统一原语）
 *
 * 分层：wxml 里 .s-sheet 是非滚动外壳（圆角/底色/阴影/裁切），.s-sheet-body 是滚动层
 *   与内边距载体——滚动容器自带 border-radius 在 iOS 内核会被方形化（内容超长可滚时才复现）。
 *
 * 高度伸缩：内容异步就位（挂载表单等）时，页面把 contentReady 置 false 传入。
 *   加载中本组件周期性把外壳高冻在「骨架实际渲染高」（shellStyle 内联 height），内容就位
 *   （contentReady→true）后量出自然高、做一次 height 过渡——弹层平滑长高，不走
 *   「矮骨架 → 高表单」的瞬间跳变。冻结值只取实测，不预估表单高（骨架高与表单高无关）。
 *   contentReady 默认 true：同步内容弹层完全不走该路径（无内联高、无过渡、无测量）。
 */
const __sDebugBehavior_SSheet = require('../_s-debug-behavior/index');
const themeBehavior = require('../../utils/theme-behavior');

// 首次测量延时：s-modal 入场动画（+20ms 加类 + --dur-enter-panel .12s）期间 .s-modal-content 带 scale，
// 量到的是缩放后尺寸（偏小）→ 等动画走完再开始量，此后按 80ms 复量，保证 contentReady 翻转前
// 最后一次测量是「无缩放、无过渡」的真实布局高。
const FIRST_MEASURE_DELAY = 150;
const REMEASURE_INTERVAL = 80;
// 就位后的测量重试：页面 setData 到视图层渲染有延迟，首量可能仍读到旧内容
const GROW_RETRY_DELAY = 90;
const GROW_MAX_RETRY = 2;
// 过渡收尾（--dur-slow .2s + 余量）后清内联高，回到 auto
const GROW_SETTLE_DELAY = 260;

/** 弹层几何冻结的实例私有暂存：冻结高／键盘回调句柄／重测量计时器，都不进 `data`
 *  （函数与定时器句柄经 setData 序列化即丢，且它们不参与渲染）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = {
  _frozenH: number;
  _kbCb: ((res: { height?: number }) => void) | null;
  _freezeTimer: ReturnType<typeof setTimeout> | null;
};
Component({
  behaviors: [themeBehavior, __sDebugBehavior_SSheet],
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '' },
    maskClosable: { type: Boolean, value: true },
    // 内容就绪闸（见文件头「高度伸缩」）：false = 加载中（冻结骨架高，内容由页面出骨架屏），
    // true = 就绪（伸缩到自然高）。同步内容弹层保持默认 true。
    contentReady: { type: Boolean, value: true },
    // 键盘避让（评论弹窗遮挡起）：true = 弹层内输入框聚焦时整层抬到键盘上方。
    // 底座 s-modal 是 position:fixed，微信 adjust-position 自动顶起在 fixed 弹层上不可靠（安卓尤甚）。
    // 默认 false：既有弹层零行为变化。
    // 配套：弹层内 s-input 须传 adjust-position="{{false}}" 关掉系统顶起，避免双重位移。
    keyboardAvoid: { type: Boolean, value: false },
    // 输入框的 focus 事件里取 e.detail.height 回传，失焦/键盘收起回 0。
    // 为什么要有第二条腿：微信自绘键盘（type=number 部分机型）不喂 wx.onKeyboardHeightChange，
    // 只挂全局监听会出现「监听在、回调恒不来、抬升量 0」。本仓（utils/keyboard-behavior 头注）
    // 早定了主源＝focus 自带高度、全局事件为回落；s-sheet 先前只做了回落那条。
    // 两源写同一个 kbStyle 算式，同值不重复 setData。
    keyboardHeight: { type: Number, value: 0 }
  },
  data: {
    // 内联高：仅在「加载中冻结 → 就位过渡」窗口内有值，收尾清空回 auto
    shellStyle: '',
    // 键盘抬升样式（--kb-h 变量 + padding-bottom 同源两份）：独立于 shellStyle
    //（守卫正则锁死 shell 行 style="{{shellStyle}}" 精确匹配，禁并入）
    kbStyle: ''
  },
  observers: {
    'visible': function(val: boolean) {
      const inst = this as typeof this & Scratch;
      if (val) {
        this._startFreeze();
      } else {
        this._stopFreeze();
        inst._frozenH = 0;
        if (this.data.shellStyle) this.setData({ shellStyle: '' });
        if (this.data.kbStyle) this.setData({ kbStyle: '' });
      }
    },
    'contentReady': function(val: boolean) {
      if (!val) return;
      this._stopFreeze();
      // 等页面本次 setData（表单 + 底部按钮一同就位）落到视图层再量
      setTimeout(() => this._grow(0), 60);
    },
    'keyboardHeight': function(h: number) {
      this._applyKeyboard(Number(h) || 0);
    }
  },
  lifetimes: {
    attached() {
      if (this.data.keyboardAvoid) this._bindKeyboard();
    },
    detached() {
      this._stopFreeze();
      this._unbindKeyboard();
    }
  },
  methods: {
    onClose() {
      this.setData({ visible: false });
      this.triggerEvent('close');
    },

    /** 键盘抬升量落盘（两源共用算式，见 keyboardHeight 属性注）：
     *  抬升量走包裹层 padding-bottom，不用 transform——变换祖先会建 backdrop root，
     *  iOS 上面板玻璃采样不到页面（s-modal 注释实证）。
     *  同一量另写 CSS 变量 --kb-h 随继承链下发给面板：max-height 必须扣掉被键盘占走的那一段，
     *  否则「85vh 面板 + 键盘高」总高超过屏幕，顶边字段被推出屏幕外（出库原因被裁）。 */
    _applyKeyboard(height: number) {
      const h = this.data.visible && height > 0 ? height : 0;
      const style = h ? `--kb-h:${h}px;padding-bottom:${h}px;` : '';
      if (this.data.kbStyle !== style) this.setData({ kbStyle: style });
    },

    /** 回落源绑定（keyboardAvoid=true 时）：全局键盘高度事件。
     *  选择性解绑（off 传本实例回调），不碰同页其它监听者（如 workbench AI 问答）。 */
    _bindKeyboard() {
      const inst = this as typeof this & Scratch;
      if (inst._kbCb) return;
      if (typeof wx.onKeyboardHeightChange !== 'function') return;
      const cb = (res: { height?: number }) => {
        this._applyKeyboard(res && res.height ? res.height : 0);
      };
      inst._kbCb = cb;
      wx.onKeyboardHeightChange(cb);
    },

    _unbindKeyboard() {
      const inst = this as typeof this & Scratch;
      const cb = inst._kbCb;
      if (cb && typeof wx.offKeyboardHeightChange === 'function') wx.offKeyboardHeightChange(cb);
      inst._kbCb = null;
      if (this.data.kbStyle) this.setData({ kbStyle: '' });
    },

    /** 量 .s-sheet-body 的自然高：外壳被冻结时子层仍按内容布局，故量到的始终是目标高 */
    _measure(cb: (h: number) => void) {
      this.createSelectorQuery()
        .select('.s-sheet-body')
        .boundingClientRect((r: WechatMiniprogram.BoundingClientRectCallbackResult | null) => {
          if (r && r.height) cb(r.height);
        })
        .exec();
    },

    /** 加载中：周期性把外壳高冻在骨架高，消除内容就位瞬间的高度跳变 */
    _startFreeze() {
      const inst = this as typeof this & Scratch;
      this._stopFreeze();
      const tick = () => {
        if (!this.data.visible || this.data.contentReady) return;
        this._measure((h: number) => {
          if (!this.data.visible || this.data.contentReady) return;
          inst._frozenH = h;
          if (this.data.shellStyle !== `height:${h}px`) {
            this.setData({ shellStyle: `height:${h}px` });
          }
        });
        inst._freezeTimer = setTimeout(tick, REMEASURE_INTERVAL);
      };
      inst._freezeTimer = setTimeout(tick, FIRST_MEASURE_DELAY);
    },

    _stopFreeze() {
      const inst = this as typeof this & Scratch;
      const t = inst._freezeTimer;
      if (t) {
        clearTimeout(t);
        inst._freezeTimer = null;
      }
    },

    /** 就位：从冻结高过渡到自然高，收尾清内联高（回到 auto，后续内容变化照常自适应） */
    _grow(attempt: number) {
      const inst = this as typeof this & Scratch;
      const h0 = inst._frozenH;
      if (!h0 || !this.data.visible) {
        if (this.data.shellStyle) this.setData({ shellStyle: '' });
        return;
      }
      this._measure((h1: number) => {
        if (!this.data.visible) return;
        if (Math.abs(h1 - h0) < 2) {
          // 高度未变：多半是内容还没渲染到视图层，再等一拍复量；反复不变即收摊
          if (attempt < GROW_MAX_RETRY) {
            setTimeout(() => this._grow(attempt + 1), GROW_RETRY_DELAY);
          } else {
            inst._frozenH = 0;
            this.setData({ shellStyle: '' });
          }
          return;
        }
        const keep = 'transition:height var(--dur-slow, .2s ease)';
        this.setData({ shellStyle: `height:${h0}px;${keep}` }, () => {
          // 同值写入不触发过渡：先让视图层落一次 h0，隔一拍再改目标高，过渡才真正跑起来
          setTimeout(() => {
            if (!this.data.visible) return;
            this.setData({ shellStyle: `height:${h1}px;${keep}` });
            setTimeout(() => this._settle(h1, 0), GROW_SETTLE_DELAY);
          }, 20);
        });
      });
    },

    /** 收尾：确认自然高已追平内联高才清——内容仍在长（选择器/图片/自动高输入续渲染）时
        先过渡追平再确认，循环封顶 GROW_MAX_RETRY；否则清内联高瞬间 auto≠h1 会高度跳变（售后/瑕疵
        建单弹层打开时的「闪一下」即此）。 */
    _settle(cur: number, attempt: number) {
      const inst = this as typeof this & Scratch;
      if (!this.data.visible) return;
      this._measure((h: number) => {
        if (!this.data.visible) return;
        if (h && Math.abs(h - cur) > 2 && attempt < GROW_MAX_RETRY) {
          this.setData({ shellStyle: `height:${h}px;transition:height var(--dur-slow, .2s ease)` });
          setTimeout(() => this._settle(h, attempt + 1), GROW_SETTLE_DELAY);
          return;
        }
        inst._frozenH = 0;
        if (this.data.visible) this.setData({ shellStyle: '' });
      });
    }
  }
});