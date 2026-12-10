const themeBehavior = require('../../utils/theme-behavior');
const __sDebugBehavior_SModal = require('../_s-debug-behavior/index');
const tabbarHide = require('../../utils/tabbar-hide');
const { MODAL_EXIT_MS } = require('../../utils/motion');

/**
 * 弹窗组件级自动控制 tabBar（s-modal 是所有弹层统一底座）：
 *   - center=false（s-sheet/s-action-sheet/s-picker 底部全屏弹层）→ visible 自动隐藏自定义 tabBar，
 *     规避框架原生容器 tabBar（z-index:60 + position:relative）无法被页面 fixed+z-index 覆盖的问题；
 *   - center=true（s-dialog 居中对话框，仅遮中间不遮底部）→ 不控制 tabBar；
 *
 * 隐藏权走 utils/tabbar-hide 的理由集，每个弹层实例持一份 reason（uniqueReason）：
 *   - 幂等：同一实例重复 acquire 不重复占位，release 只摘自己那一份；
 *     同为 s-modal 底座），内层关闭只释放内层 reason → 外层仍隐藏，不再出现「内层关闭瞬间
 *     tabBar 浮到仍打开的外层弹层之上」（框架原生容器 z-index 无效）；
 *   - 防泄漏：detached 释放本实例 reason（页面被切走时组件销毁不触发 visible observer）。
 *   - 归还时机：走退场单步收口——动画播完、节点摘除后才归还（见 _startExit）。原生 tabBar 盖在
 *     页面内容之上，若在 visible=false 当刻就归还，退场动画期间底部导航会浮在正在收起的弹层上。
 *
 * 经 getCurrentPages() 取 getTabBar 在部分时序下会静默失效，因此这类页面打开弹层时仍建议页面侧显式占一份 reason
 */

/**
 * 主题自持（深色主题白底弹窗修复）：
 * 页面根 view 之外的弹层（写在页面 wxml 尾部的顶层 s-dialog/s-sheet）拿不到 theme-behavior
 * 挂在页面根 view 上的 .theme-<id> → --glass-panel / --text 回落 _base.wxss page{} 的浅色基准，
 * 深色主题下弹窗白底。修法与 s-watermark 同款：底座根节点自挂 themeClass + apply-shared
 * 放行 app.wxss 变量块（二者缺一变量都落回基层值）；变量经继承链下传 slot 内容，
 * 外壳 s-dialog/s-sheet 与页面零改动（静态守卫：tests/test_themes.py 弹层主题自持两条）。
 */

/** 弹层退出/隐藏 tabBar 的实例私有暂存：理由串与退场计时器句柄，都不进 `data`
 *  （定时器与理由串不参与渲染，进 setData 会被序列化坏）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = { _tabBarHideReason: string | null; _exitTimer: ReturnType<typeof setTimeout> | null };
Component({
  behaviors: [themeBehavior, __sDebugBehavior_SModal],
  options: {
    // apply-shared：放行 app.wxss（主题 .theme-<id> 变量块）到组件内部节点。
    // 默认 isolated 下 app.wxss 的 class 规则不作用于组件内部，根节点挂了主题类也读不到变量。
    // 组件内节点类名均为 s-modal* 前缀，与全局/页面类无冲突，放宽隔离无外溢风险。
    styleIsolation: 'apply-shared',
  },
  properties: {
    visible: { type: Boolean, value: false },
    maskClosable: { type: Boolean, value: true },
    dark: { type: Boolean, value: false },
    center: { type: Boolean, value: false },
    // 带标准弹层内容边距（40×32）的底座，供页面自造弹层复用（回归弹层原语）
    padded: { type: Boolean, value: false }
  },
  data: {
    // 仅负责「随 visible 挂/摘节点」：置 true 即挂载遮罩与内容，入场动画由 .s-modal-show 自身的
    // animation 播放（见 index.wxss）——新节点不触发 transition，只有 animation 能播。
    rendered: false,
    // 退场态：置 true 期间节点仍在，遮罩与面板播退场动画（仅底部弹层，见 index.wxss），
    // MODAL_EXIT_MS 之后才摘节点。关闭过程因此是「一个 setData 进、一个 setData 出」的单步收口，
    // 不再出现「面板先消失、遮罩随后淡出」的两段式卡顿。
    closing: false
  },
  observers: {
    'visible': function(val: boolean) {
      if (val) {
        // 退场中重新打开：节点还没摘，撤销退场直接回到打开态（入场动画随 s-modal-show 重挂而重播）
        this._cancelExit();
        this.setData({ rendered: true, closing: false });
        // 底部全屏弹层（center=false）打开 → 占一份 tabBar 隐藏权（居中对话框不遮挡，跳过）
        if (!this.data.center) this._holdTabBar();
      } else {
        // 底部全屏弹层关闭 → 先播退场动画，动画结束后才摘节点并归还隐藏权
        this._startExit();
      }
    }
  },
  lifetimes: {
    detached() {
      // 弹层打开期间页面被切走/组件销毁（visible=false observer 不触发）→ 归还本实例理由防泄漏，
      // 并撤销未触发的退场定时器（对已销毁实例 setData 无意义）。
      // 其它页残留的理由由 custom-tab-bar 的 pageLifetimes.show 按路由清理（见 utils/tabbar-hide）。
      this._cancelExit();
      this._releaseTabBar();
    }
  },
  methods: {
    /** 占一份隐藏权（幂等）：同一实例重复打开不重复占位。 */
    _holdTabBar() {
      const inst = this as typeof this & Scratch;
      if (inst._tabBarHideReason) return;
      inst._tabBarHideReason = tabbarHide.uniqueReason(tabbarHide.currentRoute(), 'sheet');
      tabbarHide.acquire(inst._tabBarHideReason);
    },
    /** 只归还本实例的理由（幂等）。 */
    _releaseTabBar() {
      const inst = this as typeof this & Scratch;
      const reason = inst._tabBarHideReason;
      if (!reason) return;
      inst._tabBarHideReason = null;
      tabbarHide.release(reason);
    },
    /** 退场：置 closing 播动画 → MODAL_EXIT_MS 后摘节点并归还隐藏权（重入安全，重复调用只生效一次）。 */
    _startExit() {
      const inst = this as typeof this & Scratch;
      if (!this.data.rendered || this.data.closing) return;
      this.setData({ closing: true });
      inst._exitTimer = setTimeout(() => {
        inst._exitTimer = null;
        // 归还必须在 setData 回调**之外**：持有弹层的页面此刻可能已被压入栈后台
        // （弹层选中项即跳转的发起流：select→close→navigateTo 同拍），后台页 setData
        // 的完成回调会被运行时延迟/丢失，挂在回调里归还理由就泄漏 → 返回该 tab 时
        // 底部导航永久消失（单实锤）。摘节点的 setData 与归还互不依赖。
        if (!this.data.center) this._releaseTabBar();
        this.setData({ rendered: false, closing: false });
      }, MODAL_EXIT_MS);
    },
    /** 撤销未触发的退场定时器（退场中重开 / 组件销毁）。 */
    _cancelExit() {
      const inst = this as typeof this & Scratch;
      const timer = inst._exitTimer;
      if (!timer) return;
      clearTimeout(timer);
      inst._exitTimer = null;
    },
    onMaskTap() {
      if (this.data.maskClosable) {
        this.close();
      }
    },
    close() {
      this.setData({ visible: false });
      this.triggerEvent('close');
    },
    stopPropagation() {}
  }
});
