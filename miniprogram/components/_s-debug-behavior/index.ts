// s-debug-behavior：S 组件调试红标挂载行为（老板调试模式专用）
// 开关单源：utils/s-debug-mode（storage）。「更多」页调试开关（仅老板可见）写入。
// 机制：attached 时读开关；开启时 setData 置 _sDebugOn=true，
//       组件 wxml 根节点首行已注入 <s-debug-badge wx:if="{{_sDebugOn}}" name="s-xxx"/>（脚本硬编码 name）。
//       组件英文名亦可由 this.is 推导，但 name 显式硬编码更直白、与脚本注入一一对应。
// 实时性：订阅 s-debug-mode，开关变化即时刷新红标，无需切页/重进页面。
// 归属：仅注入 S 系列组件（scripts/tmp/inject-s-debug-behavior.py 批量注入），与业务行为互不干扰；默认关闭，普通用户不可见。
const debugMode = require('../../utils/s-debug-mode');

/** 实例私有暂存（pub/sub 回调句柄，detached 时按它退订），不进 `data`（避免响应式污染）。
 *  收型姿势＝方法内 `const self = this as typeof this & Scratch`（定死的交叠加宽，零 `any`、零全局基座污染）。 */
type Scratch = { _sDebugSync: (on: boolean) => void };

module.exports = Behavior({
  lifetimes: {
    attached() {
      const self = this as typeof this & Scratch;
      this.setData({ _sDebugOn: debugMode.isDebugOn() });
      self._sDebugSync = (on: boolean) => this.setData({ _sDebugOn: on });
      debugMode.subscribe(self._sDebugSync);
    },
  },
  detached() {
    const self = this as typeof this & Scratch;
    if (self._sDebugSync) debugMode.unsubscribe(self._sDebugSync);
  },
});