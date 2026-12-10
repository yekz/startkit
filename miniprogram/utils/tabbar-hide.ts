// tabBar 隐藏权（隐藏理由集）—— 「底部导航该不该藏」的唯一判定依据。
//
// 机制：自定义 tabBar 由框架原生容器承载，页面里的 fixed + z-index 覆盖不住它，
// 只能显式隐藏；原生容器不参与 page 的变量作用域，故 hidden 由 custom-tab-bar 组件
// 自己按本模块的理由集推导（组件只暴露 applyHidden()，不接收布尔开关）。
//
// 为什么不是布尔：隐藏需求来自多处——页面自造弹层、s-modal 系底部弹层、以及
// 「弹层里再开弹层」的嵌套场景。各处各持一个布尔时，任一处在收尾时复位就会把
// 弹窗内层选择器关闭、页面回前台这两条路径都会直接复位布尔）。
//
// 语义：每个打开中的层用唯一 reason 注册，释放只摘自己那一份，理由集为空才恢复显示。
// reason 形如 `<页面路由>#<标签>`，供 syncForRoute() 在页面重新可见时丢弃**其它页面**
// 残留的理由——弹层打开期间页面被切走时组件卸载不触发关闭事件，理由若跟着走会让
// 新页的底部导航永久消失（反向故障，同样必须防）。

/** 当前注册中的隐藏理由集（模块级单例：同一 JS 上下文内所有页面/组件共用）。 */
const reasons: string[] = [];
let seq = 0;

/** 本模块消费的 tabBar 组件实例面：按理由集重算显隐的唯一入口（custom-tab-bar 暴露）。 */
type TabBarTarget = { applyHidden?: () => void };

/** 栈顶页面实例上本模块用到的成员：route 判路由，getTabBar 取本页 tabBar 实例（非 tab 页无此成员）。 */
type PageHost = { route?: string; getTabBar?: () => TabBarTarget | null };

/** hold 的宿主页面实例：隐藏理由按 `__tabBarHide_<tag>` 挂在实例上（不进 data，免被 setData 序列化）。 */
type HoldTarget = { [key: string]: unknown };

/**
 * tabBar 实例注册表（二次实锤补位）：custom-tab-bar 组件 attached 注册 / detached 注销
 * （每 tab 页一份，全局最多 5 个）。理由集变化必须广播全部注册实例——_releaseTabBar 等归还时机
 * 往往发生在**持有页已被压栈后台**之后（如发起审批单流 select→close→navigateTo 同拍，退场定时器
 * 到期时栈顶已是发起页），此时按「栈顶页面 getTabBar()」推导拿到的恒是 null/别页实例，
 * 持有页的 tabBar 组件 hidden 就卡在 true；唯一兜底 pageLifetimes.show 在 navigateBack 场景
 * 不可靠（官方范式即用页面 onShow 而非组件 pageLifetimes）→ 返回后 tabBar 永久消失。
 */
const tabBars: TabBarTarget[] = [];

/** custom-tab-bar attached 时注册（幂等）。 */
function registerTabBar(inst?: TabBarTarget | null): void {
  if (inst && tabBars.indexOf(inst) < 0) tabBars.push(inst);
}

/** custom-tab-bar detached 时注销。 */
function unregisterTabBar(inst?: TabBarTarget | null): void {
  const i = tabBars.indexOf(inst as never);
  if (i >= 0) tabBars.splice(i, 1);
}

function pages(): PageHost[] {
  try {
    return typeof getCurrentPages === 'function' ? (getCurrentPages() as PageHost[]) : [];
  } catch (e) {
    return [];
  }
}

/** 栈顶页面路由（含前导斜杠，同 wx 导航 URL 口径；无页面时返回空串）。 */
function currentRoute(): string {
  const stack = pages();
  const top = stack && stack[stack.length - 1];
  return top && top.route ? '/' + top.route : '';
}

/** 栈顶页面的 tabBar 组件实例（非 tab 页返回 null；取实例失败时同样返回 null）。 */
function currentTabBar(): TabBarTarget | null {
  const stack = pages();
  const top = stack && stack[stack.length - 1];
  try {
    return top && typeof top.getTabBar === 'function' ? top.getTabBar() || null : null;
  } catch (e) {
    return null;
  }
}

/** 理由集是否非空 = 底部导航当前应隐藏。 */
function isHidden(): boolean {
  return reasons.length > 0;
}

/** 把当前判定结果推给 tabBar 组件（按值 sync 去重，重复调用无副作用）。 */
function syncTo(target?: TabBarTarget | null): boolean {
  if (target && typeof target.applyHidden === 'function') {
    target.applyHidden();
    return true;
  }
  // 广播全部注册实例（applyHidden 内部按值去重，非当前页实例重复 setData 无害）。
  if (tabBars.length) {
    tabBars.forEach((tb) => { if (typeof tb.applyHidden === 'function') tb.applyHidden(); });
    return true;
  }
  // 无注册实例（注册前时序/测试环境）→ 回退栈顶推导。
  const tb = currentTabBar();
  if (tb && typeof tb.applyHidden === 'function') {
    tb.applyHidden();
    return true;
  }
  return false;
}

/** 稳定理由：同一页面同一层反复注册时复用（幂等，如弹窗打开态在每次 onShow 重新声明）。 */
function stableReason(scope: string, tag: string): string {
  return scope + '#' + tag;
}

/** 唯一理由：同类型多层并存时各持一份（如嵌套弹层，内层关闭不得影响外层）。 */
function uniqueReason(scope: string, tag: string): string {
  seq += 1;
  return scope + '#' + tag + ':' + seq;
}

function acquire(reason: string): string {
  if (reasons.indexOf(reason) < 0) {
    reasons.push(reason);
    syncTo(null);
  }
  return reason;
}

function release(reason: string): void {
  const i = reasons.indexOf(reason);
  if (i < 0) return;
  reasons.splice(i, 1);
  syncTo(null);
}

function retainRoute(route: string): boolean {
  if (!route) return false;
  const prefix = route + '#';
  let dropped = false;
  for (let i = reasons.length - 1; i >= 0; i--) {
    const reason = reasons[i];
    if (reason === undefined) continue;
    if (reason.indexOf(prefix) !== 0) {
      reasons.splice(i, 1);
      dropped = true;
    }
  }
  return dropped;
}

/**
 * 页面重新可见（custom-tab-bar 的 pageLifetimes.show）：先丢弃**其它页面**残留的理由，
 * 再按当前理由集重算显隐。本页仍在打开的弹层照旧隐藏——这正是「打开态即隐藏权」的落点。
 */
function syncForRoute(route: string, target?: TabBarTarget | null): void {
  retainRoute(route);
  syncTo(target || null);
}

/**
 * 页面侧「占位 / 归还」快捷入口：同一页面实例的同一 tag 复用同一个 reason。
 * 复用而非每次现算，是因为 reason 前缀取调用时的栈顶路由——页面在弹层存续期间被压栈
 * （打开详情页再返回）时现算会得到不同前缀，release 便摘不掉自己那一份而泄漏。
 */
function hold(page: HoldTarget, tag: string, on: boolean): void {
  const key = '__tabBarHide_' + tag;
  const saved = page[key];
  const reason = typeof saved === 'string' ? saved : stableReason(currentRoute(), tag);
  page[key] = reason;
  if (on) acquire(reason);
  else release(reason);
}

/** 测试专用：清空理由集、序号与注册表。 */
function _reset(): void {
  reasons.length = 0;
  seq = 0;
  tabBars.length = 0;
}

/** 测试专用：当前理由集快照。 */
function _reasons(): string[] {
  return reasons.slice();
}

module.exports = {
  currentRoute,
  currentTabBar,
  stableReason,
  uniqueReason,
  acquire,
  release,
  hold,
  isHidden,
  syncTo,
  retainRoute,
  syncForRoute,
  registerTabBar,
  unregisterTabBar,
  _reset,
  _reasons,
};
