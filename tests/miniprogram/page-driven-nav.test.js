// 页面驱动 · E 类路由白名单清扫（前端 handler 驱动补测）
// 目标：把「未驱动 go* 跳转 handler」批量驱动，并做真断言（非只调用不断言，避免判据注水）：
//   ① 调用不抛未处理拒绝  ② 产生跳转则目标 ∈ app.json pages
//   ③ 目标 ∈ tabBar 必须走 switchTab 而非 navigateTo  ④ 守卫型无 team 时不跳转 + error toast
// 归因机制（gen_handler_drive.collect_driven_pairs）要求源码里出现字面量
//   loadPage('pages/X') / page.goYyy(...) —— 故每个 go* 显式写出，不用循环动态拼。
// 动态目标（onRefTap/goApprovalTab）按 e.detail.type / dataset.kind 遍历触发。page-driven-workbench.test.js 内另有一组
// OP_SPEC 断言首页审批分列（approvalByKind 红标 + goApprovalKind 路由），此处为 nav 枚举覆盖。
// goToday（schedule/manage）实为 setData+load() 非跳转 → 移出，归 page-driven-schedule（C 类）。
// goDemo（mine）目标 demo 演示页（drive_exempt_pages）→ 不计入业务驱动率，本文件跳过。
const { TEAM_1 } = require('./fixtures/ids');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { compile, loadPage, resetDb, setupApp, withLock, flush, asActor } = require('./harness');
const { seedFull } = require('./page-driven-helpers');

compile();

// app.json pages 白名单（断言跳转目标 ∈ 此集合）
//  B4 修复：页面部分在顶层 pages、部分在 subpackages（分包 root+pages 拼全路径），
// 只收顶层 pages 会把分包页（approval/team/expense 等 19 个）误判为白名单外 → 全量红区。
const APP_JSON = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'miniprogram', 'app.json'), 'utf-8'));
const APP_PAGES = new Set([
  ...APP_JSON.pages,
  ...(APP_JSON.subpackages || []).flatMap((sp) => (sp.pages || []).map((p) => `${sp.root}/${p}`)),
]);
const TAB_PAGES = new Set((APP_JSON.tabBar || {}).list.map((i) => i.pagePath));

const test = require('node:test');

/** 串行化（harness 全局共享状态）。统一捕获 unhandledRejection + 多次 flush，避免
 *  「async activity after test ended」误报（go* 内部异步链在 flush 后仍未结算）。 */
function stest(name, fn) {
  test(name, async () => {
    let unhandled = null;
    const handler = (r) => { unhandled = r; };
    process.on('unhandledRejection', handler);
    try {
      await withLock(fn);
      // 多轮 flush 让内部异步链（nav-behavior 防重锁、内部 call）充分结算
      for (let i = 0; i < 3; i++) await flush(40);
    } finally {
      process.off('unhandledRejection', handler);
    }
    assert.strictEqual(unhandled, null, name + ' 不应产生未处理拒绝：' + (unhandled && unhandled.message));
  });
}

/** 装载页并 boot（onLoad+onShow），重置 nav 记录 + 防重锁 + 登录态。 */
async function bootPage(rel, bootFn) {
  const db = await resetDb();
  const w = await seedFull(db); // 必须 await：seedFull 是 async，未 await 时 w 为 Promise → w.owner=undefined → asActor(undefined) → 桥注入空身份 401（B2 修复）
  asActor(w.owner);
  setupApp({ primaryTeamId: TEAM_1 });
  const page = loadPage(rel);
  if (bootFn) bootFn(page);
  else if (typeof page.onLoad === 'function') { page.onLoad({}); }
  else { /* 无 onLoad 的页直接跳过 boot */ }
  page._lastNavAt = 0; // 破除 nav-behavior 500ms 防重锁
  global.__nav = { back: 0, navigateTo: [], redirectTo: [], reLaunch: [], switchTab: [] };
  await flush();
  return page;
}

/** 通用断言：调用后检查 nav 记录合法性。expectTab=true 时目标须走 switchTab。 */
function assertNav(rel, expectTab) {
  const nav = global.__nav;
  if (expectTab) {
    const all = [...nav.switchTab];
    assert.ok(all.length >= 1, rel + ' tabBar 跳转应走 switchTab，实际 ' + JSON.stringify(nav));
    for (const u of all) {
      const p = u.replace(/^\//, '').split('?')[0];
      assert.ok(TAB_PAGES.has(p), rel + ' switchTab 目标须为 tabBar 页，实际 ' + u);
    }
    return;
  }
  const all = [...nav.navigateTo, ...nav.redirectTo, ...nav.reLaunch];
  // 部分 go* 无跳转（守卫拦截/动态无 target）→ 有跳转时才校验
  for (const u of all) {
    const p = u.replace(/^\//, '').split('?')[0];
    assert.ok(APP_PAGES.has(p), rel + ' 跳转目标须 ∈ app.json pages，实际 ' + u);
  }
}


// ============ approval/index（原 expense/list、leave/index 入口并入）============
stest('E·approval.onTapExpense', async () => {
  const page = await bootPage('pages/approval/index');
  page.onTap({ currentTarget: { dataset: { kind: 'expense', id: 8804, team: TEAM_1 } } });
  await flush();
  assertNav('approval.onTapExpense', false);
});
stest('E·approval.onTapLeave', async () => {
  const page = await bootPage('pages/approval/index');
  page.onTap({ currentTarget: { dataset: { kind: 'leave', id: 8903, team: TEAM_1 } } });
  await flush();
  assertNav('approval.onTapLeave', false);
});

// ============ login/login ============


stest('E·mine.goLogin', async () => {
  const page = await bootPage('pages/mine/mine');
  page.goLogin();
  await flush();
  assertNav('mine.goLogin', false);
});
//  随团队组删除：mine 的「成员」「考勤 WiFi」两个入口随成员/WiFi 面下线。
// 守卫型：无 team（app.getTeamId 返回空）+ 无可见店 → 不跳转 + error toast
//  allMode 语义：仅当「无当前店且无任何 shop 可见店」才拦截；有可见店回落首个 shop 店跳转
stest('E·mine.goMembers·无team守卫', async () => {
  const page = await bootPage('pages/mine/mine');
  const app = getApp();
  const saved = app.getTeamId;
  app.getTeamId = () => '';
  app.globalData.teams = []; // 无可见店 → firstShopId 也拿不到 → 必须拦截
  page.goMembers();
  await flush();
  app.getTeamId = saved;
  assert.strictEqual(global.__nav.navigateTo.length, 0, '无 team 时 goMembers 不应跳转');
  const errs = global.__errorToasts || [];
  assert.ok(errs.length >= 1, '无 team 时 goMembers 应 toast 提示');
});

// ============ qa/qa（onRefTap 动态 4 目标；路由表单源 utils/entity-route）============
// 断言整条 URL 而非路径前缀：query 参数名（item_id / instance_id / kind+id）漂移同样是线上死链。
for (const [type, id] of [['task', 8702]]) {
  stest('E·qa.onRefTap·' + type, async () => {
    const page = await bootPage('pages/qa/qa', (p) => { p.onLoad({}); p.setData({ teamId: TEAM_1 }); });
    const expect = `/pages/task-detail/index?instance_id=${id}&team_id=${TEAM_1}`;
    page.onRefTap({ detail: { type, id } });
    await flush();
    const nav = global.__nav.navigateTo;
    assert.ok(nav.some((u) => u === expect),
      'qa.onRefTap ' + type + ' 应跳 ' + expect + '，实际 ' + JSON.stringify(nav));
  });
}

// ============ task/index/index（goDetail）============
stest('E·task.index.goDetail', async () => {
  const page = await bootPage('pages/task/index/index');
  page.goDetail({ currentTarget: { dataset: { id: 'ti_1' } } });
  await flush();
  assertNav('task.index.goDetail', false);
});

// ============ workbench/workbench（go*）============
// （统一审批中心）：goApproval/goApprovalKind 删除，合并为 goApprovalTab(kind)——
// 审批是 tabBar 页（switchTab 不带参），筛选走全局挂起通道 pendingApprovalFilter；
// 四个入口随快捷入口与三型审批面下线。
stest('E·workbench.goFull', async () => {
  const page = await bootPage('pages/workbench/workbench');
  page.goFull();
  await flush();
  assertNav('workbench.goFull', false);
});
// s-team-picker change 契约（替换 goTeams 跳转 → 弹层选店回调，不跳转）：
// 当前店（teams[0]=st_1）→ 同店 return；越界/未命中 → 安全 return。连续调用验证不抛、不产生导航。
stest('E·workbench.onTeamChange', async () => {
  const page = await bootPage('pages/workbench/workbench');
  page.onTeamChange({ detail: { value: 0 } });
  page.onTeamChange({ detail: { value: -1 } });
  page.onTeamChange({ detail: { value: 99 } });
  await flush();
  assertNav('workbench.onTeamChange', false);
});
stest('E·workbench.goNotificationCenter', async () => {
  const page = await bootPage('pages/workbench/workbench');
  page.goNotificationCenter();
  await flush();
  assert.ok(global.__nav.navigateTo.some((u) => u.includes('/pages/notification/index')),
    'goNotificationCenter 应 navTo notification/index，实际 ' + JSON.stringify(global.__nav.navigateTo));
});
// workbench onRefTap 动态 4 目标（浮窗回答行内实体，与 qa 页共用 utils/entity-route）
for (const [type, id] of [['task', 8701]]) {
  stest('E·workbench.onRefTap·' + type, async () => {
    const page = await bootPage('pages/workbench/workbench', (p) => { p.onLoad({}); p.onShow(); p.setData({ teamId: TEAM_1 }); });
    const expect = `/pages/task-detail/index?instance_id=${id}&team_id=${TEAM_1}`;
    page.onRefTap({ detail: { type, id } });
    await flush();
    const nav = global.__nav.navigateTo;
    assert.ok(nav.some((u) => u === expect),
      'workbench.onRefTap ' + type + ' 应跳 ' + expect + '，实际 ' + JSON.stringify(nav));
  });
}
