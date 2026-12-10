// tabBar 隐藏权（理由集）行为守卫（建）
//
// 只能显式隐藏；而弹窗不与任何隐藏权机制挂钩时，两条路径都会把隐藏复位：① 弹窗内层选择器
// （s-picker，同为底部弹层）关闭时无条件恢复；② 页面回前台触发 tabBar 重算。
//
// 本用例锁隐藏权的四条语义（模块为纯函数 + 全局 getCurrentPages，不依赖 DB / 桥）：
//   ① 嵌套：内层释放不得把外层仍在打开的弹层暴露出去；
//   ② 重可见：只清洗**其它页面**残留的理由，本页仍在打开的自造弹层继续隐藏；
//   ③ 幂等：同一 reason 反复 acquire 只占一份；
//   ④ 推导：组件按理由集全集取值（不接收布尔开关，避免第二权威）。
const test = require('node:test');
const assert = require('node:assert');
const { compile } = require('./harness');
compile();
const tabbarHide = require('@/utils/tabbar-hide');

/** 假 tabBar 组件：applyHidden 按理由集取值，记录每次推导结果。 */
function fakeTabBar() {
  const seen = [];
  return {
    seen,
    applyHidden() {
      seen.push(tabbarHide.isHidden());
    },
  };
}

/** 把栈顶页面置为 route（reason 前缀来源），getTabBar 返回给定实例。 */
function pushPage(route, tb) {
  const page = { route, getTabBar: () => tb };
  global.getCurrentPages = () => [page];
  return page;
}

test.beforeEach(() => {
  tabbarHide._reset();
});

test('reason 前缀 = 页面路由（页面重可见的清洗依赖这个格式）', () => {
  const tb = fakeTabBar();
  pushPage('pages/x/x', tb);
  assert.strictEqual(tabbarHide.currentRoute(), '/pages/x/x');
  assert.strictEqual(tabbarHide.stableReason(tabbarHide.currentRoute(), 'layer'), '/pages/x/x#layer');
});

test('嵌套弹层：内层关闭不得把外层仍在打开的弹层暴露给 tabBar', () => {
  const tb = fakeTabBar();
  const page = pushPage('pages/workbench/workbench', tb);
  const outer = tabbarHide.stableReason(tabbarHide.currentRoute(), 'punch-modal');
  const inner = tabbarHide.uniqueReason(tabbarHide.currentRoute(), 'sheet');

  tabbarHide.hold(page, 'punch-modal', true);
  tabbarHide.acquire(inner);
  assert.deepStrictEqual(tabbarHide._reasons(), [outer, inner], '两层应各持一份理由');

  tabbarHide.release(inner);
  assert.strictEqual(tabbarHide.isHidden(), true, '内层关闭后外层仍打开 → tabBar 必须保持隐藏');
  assert.deepStrictEqual(tabbarHide._reasons(), [outer]);

  tabbarHide.hold(page, 'punch-modal', false);
  assert.strictEqual(tabbarHide.isHidden(), false, '最后一层关闭 → 恢复显示');
  assert.strictEqual(tb.seen[0], true, '首次占位即隐藏');
  assert.strictEqual(tb.seen.indexOf(false), tb.seen.length - 1,
                     '隐藏中途不得出现「恢复」（出现即外层弹层被 tabBar 压住）');
});

test('页面重可见：只清洗其它页残留的理由（本页自造弹层继续隐藏）', () => {
  const tb = fakeTabBar();
  const page = pushPage('pages/workbench/workbench', tb);
  tabbarHide.hold(page, 'punch-modal', true);
  tabbarHide.acquire('/pages/defect/list#legacy-sheet'); // 别页弹层打开时被切走，未释放（原 aftersale/list 2026-10-22 已删）

  tabbarHide.syncForRoute('/pages/workbench/workbench', tb);
  assert.deepStrictEqual(tabbarHide._reasons(), ['/pages/workbench/workbench#punch-modal'],
                          '别页残留的理由必须被清掉（防新页底部导航永久消失）');
  assert.strictEqual(tabbarHide.isHidden(), true, '本页弹层仍在打开 → 保持隐藏');

  tabbarHide.syncForRoute('/pages/task/index/index', tb);
  assert.strictEqual(tabbarHide.isHidden(), false, '切到别的页面 → 理由集为空，导航可见');
});

test('页面路由为空时不清洗（判据不可靠时不误伤）', () => {
  const tb = fakeTabBar();
  const page = pushPage('pages/workbench/workbench', tb);
  tabbarHide.hold(page, 'punch-modal', true);
  tabbarHide.syncForRoute('', tb);
  assert.strictEqual(tabbarHide.isHidden(), true, '路由未知时不得清掉理由');
});

test('重复 acquire 幂等，重复 release 无副作用', () => {
  const tb = fakeTabBar();
  const page = pushPage('pages/workbench/workbench', tb);
  tabbarHide.hold(page, 'punch-modal', true);
  tabbarHide.hold(page, 'punch-modal', true);
  assert.strictEqual(tabbarHide._reasons().length, 1, '同一页面同一 tag 只占一份');
  tabbarHide.hold(page, 'punch-modal', false);
  tabbarHide.hold(page, 'punch-modal', false);
  assert.strictEqual(tabbarHide.isHidden(), false);
  assert.deepStrictEqual(tb.seen, [true, false]);
});

test('hold() 复用 reason：页面被压栈改变栈顶路由后仍能摘掉自己那一份', () => {
  const tb = fakeTabBar();
  const page = pushPage('pages/workbench/workbench', tb);
  tabbarHide.hold(page, 'punch-modal', true);
  const held = tabbarHide._reasons()[0];
  global.getCurrentPages = () => [{ route: 'pages/detail/detail', getTabBar: () => tb }];
  tabbarHide.hold(page, 'punch-modal', false);
  assert.deepStrictEqual(tabbarHide._reasons(), [], 'tag 复用 reason，不因调用时路由变化而漏摘（' + held + '）');
});

test('无页面上下文时静默 no-op（不抛错，也不误判）', () => {
  global.getCurrentPages = () => [];
  assert.strictEqual(tabbarHide.currentRoute(), '');
  assert.strictEqual(tabbarHide.currentTabBar(), null);
  assert.strictEqual(tabbarHide.syncTo(null), false);
  assert.strictEqual(tabbarHide.isHidden(), false);
});

test('发起审批单流：页面级 hold 的理由在 select→close→navigateTo 同拍内归还，重可见不残留', () => {
  //  实锤：approval/index FAB 弹层原先只依赖 s-modal 组件级领取/归还，
  // 其归还挂在退场定时器的 setData 完成回调里——选中项即跳转（navigateTo）后持有页
  // 入栈后台，回调延迟/丢失 → 同路由理由残留 → 返回审批列表 tabBar 永久消失。
  // 修复后页面侧 hold('fab-sheet') 与 closeFabSheet 同步归还，本用例锁该时序语义。
  const tb = fakeTabBar();
  const approvalRoute = 'pages/approval/index';
  const page = pushPage(approvalRoute, tb);

  tabbarHide.hold(page, 'fab-sheet', true); // 打开发起弹层
  assert.strictEqual(tabbarHide.isHidden(), true, '弹层打开 → tabBar 隐藏');

  // 选中 → 同拍归还 + navigateTo（栈顶已切到表单页）
  tabbarHide.hold(page, 'fab-sheet', false);
  global.getCurrentPages = () => [{ route: 'pages/task/index/index', getTabBar: () => null }];
  assert.deepStrictEqual(tabbarHide._reasons(), [], '跳转前理由必须已归还（不靠组件级退场定时器）');

  // 提交后 redirectTo 审批详情 → navigateBack 回审批列表：重可见清洗后必须显示
  global.getCurrentPages = () => [{ route: 'pages/approval/detail', getTabBar: () => null }];
  global.getCurrentPages = () => [{ route: approvalRoute, getTabBar: () => tb }];
  tabbarHide.syncForRoute('/' + approvalRoute, tb);
  assert.strictEqual(tabbarHide.isHidden(), false, '返回审批列表 tabBar 必须恢复显示');
});

test('发起审批单流（2026-09-15 二次实锤）：归还发生在栈顶切走后，持有页 tabBar 实例必须立即收到恢复', () => {
  // 现场：select→close→navigateTo 同拍，s-modal 退场定时器（170ms）归还组件级理由时
  // 栈顶已是发起页（getTabBar()=null）→ syncTo 落空，审批列表 tabBar 组件 hidden 卡 true；
  // 唯一兜底 custom-tab-bar 的 pageLifetimes.show 在 navigateBack 场景不可靠（官方范式
  // 用页面 onShow 而非组件 pageLifetimes）→ 返回后 tabBar 永久消失（上轮修复盲区）。
  // 修复语义：tabBar 实例注册表（attached 注册 / detached 注销）+ 理由集变化广播全部实例。
  const tbApproval = fakeTabBar();
  const approvalRoute = 'pages/approval/index';
  const page = pushPage(approvalRoute, tbApproval);
  tabbarHide.registerTabBar(tbApproval); // custom-tab-bar attached 时注册

  try {
    // FAB 弹层打开：页面级 hold + s-modal 组件级 acquire 各占一份
    tabbarHide.hold(page, 'fab-sheet', true);
    const sheet = tabbarHide.uniqueReason('/' + approvalRoute, 'sheet');
    tabbarHide.acquire(sheet);
    assert.strictEqual(tabbarHide.isHidden(), true, '弹层打开 → tabBar 隐藏');

    // 选中 → navigateTo：栈顶已切到发起页（非 tab 页，getTabBar()=null）
    global.getCurrentPages = () => [{ route: 'pages/task/index/index', getTabBar: () => null }];
    tabbarHide.hold(page, 'fab-sheet', false); // 页面级归还（同步）
    tabbarHide.release(sheet); // 组件级退场定时器归还（此时栈顶是发起页）

    assert.deepStrictEqual(tabbarHide._reasons(), [], '理由集应清空');
    assert.ok(tbApproval.seen.indexOf(false) >= 0,
      '栈顶已切走也必须广播到审批列表的 tabBar 实例（不能依赖 pageLifetimes.show 兜底），实际 ' + JSON.stringify(tbApproval.seen));
  } finally {
    tabbarHide.unregisterTabBar(tbApproval);
  }
});

test('注册表：注销后不再收到广播，重复注册幂等', () => {
  const tb = fakeTabBar();
  // 栈顶页面 getTabBar()=null：隔离 syncTo 的「栈顶推导」回退路径，只验证注册表广播本身
  global.getCurrentPages = () => [{ route: 'pages/x/x', getTabBar: () => null }];
  tabbarHide.registerTabBar(tb);
  tabbarHide.registerTabBar(tb); // 幂等
  tabbarHide.acquire('/pages/x/x#sheet');
  tabbarHide.release('/pages/x/x#sheet');
  const seenAfterAcquireRelease = tb.seen.length;
  tabbarHide.unregisterTabBar(tb);
  tabbarHide.acquire('/pages/x/x#sheet2');
  assert.strictEqual(tb.seen.length, seenAfterAcquireRelease, '注销后不得再收到广播');
  tabbarHide.release('/pages/x/x#sheet2');
});
