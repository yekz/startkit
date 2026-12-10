/**
 * 弹层动效契约。
 *
 * 退场动画时长的**唯一事实源**是 styles/themes/_base.wxss 的 --dur-exit-scrim / --dur-exit-panel；
 * 本常量是「摘节点定时器」的下限——退场走的是「先播动画、动画走完才摘节点」的单步收口，
 * 定时器一旦短于动画，动画会被中途截断，观感回到「瞬间消失」。
 *
 * 守卫：tests/test_components.py （定时器 ≥ 退场动画最长值；退场态动画只准引用令牌不写裸时长）。
 */
const MODAL_EXIT_MS = 170;

module.exports = {
  MODAL_EXIT_MS,
};
