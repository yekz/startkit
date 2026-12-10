// 覆盖率 ratchet 欠账清零（wave-c）：补驱动 74 个未驱动 WXML handler + 7 条 L3 未覆盖流程边。
// 判据来自 tools/coverage_ratchet.py / gen_handler_drive.py / gen_coverage_matrix.py：
//   - handler 驱动按 (页面, handler) 二元组归因：测试源码须先有字面量 loadPage('pages/X')，
//     随后出现 page.<handler>(...) 调用。本文件逐 handler 显式写出，不用动态拼名。
//   - L3 流程边归因：含 __nav 的断言行 + 目标 URL 字面量，归到最近一次字面量 loadPage 的 from 页。
// 用例真跑（node:test）：「点下去不崩」= handler 调用不抛、无未处理拒绝。
const assert = require('node:assert');
const test = require('node:test');
const { compile, loadPage, resetDb, asActor, setupApp, flush, withLock, setAiMock, clearAiMock } = require('./harness');
const { seedFull } = require('./page-driven-helpers');
const { TEAM_1 } = require('./fixtures/ids');

compile();

const AI_MOCK = { answer: 'ratchet 补测回答', fallback: false, domain: 'task', context: '{}',
  entities: [], conversation_id: 8951, blocks: [] };

function driveTest(name, fn) {
  test(name, async () => {
    let unhandled = null;
    const h = (r) => { unhandled = r; };
    process.on('unhandledRejection', h);
    try {
      await withLock(fn);
      await flush(60);
    } finally {
      process.off('unhandledRejection', h);
      clearAiMock();
    }
    assert.strictEqual(unhandled, null, name + ' 不应产生未处理拒绝：' + (unhandled && unhandled.message));
  });
}

async function bootWorld(withAi) {
  const db = await resetDb();
  const w = await seedFull(db);
  asActor(w.owner);
  setupApp({ primaryTeamId: TEAM_1 });
  if (withAi) setAiMock(AI_MOCK);
  return { db, w };
}

function collector(label) {
  const errs = [];
  return {
    async call(fn) { try { await fn(); } catch (e) { errs.push(label + ': ' + ((e && e.message) || String(e))); } },
    check() { assert.deepStrictEqual(errs, [], 'handler 调用不应抛错：\n' + errs.join('\n')); },
  };
}

// ============ pages/approval/detail（10 个未驱动 handler）============
driveTest('驱动 approval/detail 的 10 个 WXML handler', async () => {
  await bootWorld();
  const page = loadPage('pages/approval/detail');
  page.onLoad({ kind: 'leave', id: '1', team_id: String(TEAM_1) });
  page.setData({ _cf: { visible: true, action: 'reject', inputValue: '原因', showInput: true }, _submitBusy: {},
    kind: 'leave', id: 1, teamId: String(TEAM_1) });
  const c = collector('approval/detail');
  await c.call(() => page._cfCancel());
  await c.call(() => page._cfInput({ detail: { value: '原因' } }));
  await c.call(() => page._cfOk());
  await c.call(() => page.approve());
  await c.call(() => page.cancelApply());
  await c.call(() => page.reject());
  await c.call(() => page.remindApply());
  await c.call(() => page.resubmit());
  await c.call(() => page.rollback());
  await c.call(() => page.withdrawApply());
  await flush(60);
  c.check();
});

// ============ pages/approval/index（6 个未驱动 handler）============
driveTest('驱动 approval/index 的 6 个 WXML handler', async () => {
  await bootWorld();
  const page = loadPage('pages/approval/index');
  page.onLoad({});
  page.setData({ teamId: String(TEAM_1), tab: 'todo', tabIndex: 0, status: 'pending', tabList: [{ key: 'todo' }, { key: 'initiated' }] });
  const c = collector('approval/index');
  await c.call(() => page.closeKindPicker());
  await c.call(() => page.onFilterChange({ detail: { value: 'done' } }));
  await c.call(() => page.onKindPickerConfirm({ detail: { value: 'leave' } }));
  await c.call(() => page.onScopeChange({ detail: { index: 0 } }));
  await c.call(() => page.onTeamChange({ detail: { value: 0 } }));
  await c.call(() => page.openKindPicker());
  await flush(60);
  c.check();
});

// ============ pages/c/home/home + pages/c/login/login（各 1 个）============
driveTest('驱动 c 端 home/login 的 2 个 WXML handler', async () => {
  await bootWorld();
  const home = loadPage('pages/c/home/home');
  const c1 = collector('c/home');
  await c1.call(() => home.onLogout());
  c1.check();
  const login = loadPage('pages/c/login/login');
  const c2 = collector('c/login');
  await c2.call(() => login.onLogin());
  c2.check();
});

// ============ pages/demo/index（25 个未驱动 handler，drive_exempt 演示页也须扫描归零）============
driveTest('驱动 demo/index 的 25 个 WXML handler', async () => {
  await bootWorld();
  const page = loadPage('pages/demo/index');
  if (typeof page.onLoad === 'function') page.onLoad({});
  page.setData({ pickerOptions: [{ value: 'a', label: 'A' }], demoFilterValue: '', demoSearchValue: '' });
  const c = collector('demo/index');
  await c.call(() => page.closeActionSheet());
  await c.call(() => page.closeDialog());
  await c.call(() => page.closeModal());
  await c.call(() => page.closeSheet());
  await c.call(() => page.onActionSelect({ detail: { action: { text: '操作' } } }));
  await c.call(() => page.onDemoBoxTagTap({ currentTarget: { dataset: { boxId: 'b1', teamId: String(TEAM_1) } } }));
  await c.call(() => page.onDemoItemAction());
  await c.call(() => page.onDemoItemTap({ currentTarget: { dataset: { name: '物品' } } }));
  await c.call(() => page.onDemoTabTap({ currentTarget: { dataset: { tab: 'layout' } } }));
  await c.call(() => page.onDialogConfirm());
  await c.call(() => page.onFabTap());
  await c.call(() => page.onFilterChange({ detail: { value: '过滤' } }));
  await c.call(() => page.onPickerCancel());
  await c.call(() => page.onPickerChange({ detail: { value: ['a'] } }));
  await c.call(() => page.onQuickSelect({ detail: { item: { label: '快捷' } } }));
  await c.call(() => page.onSearch({ detail: { value: '搜索' } }));
  await c.call(() => page.onTabChange({ detail: { index: 1 } }));
  await c.call(() => page.onUploadRemove());
  await c.call(() => page.onUploadSuccess());
  await c.call(() => page.openActionSheet());
  await c.call(() => page.openDialog());
  await c.call(() => page.openModal());
  await c.call(() => page.openPicker());
  await c.call(() => page.openSheet());
  await c.call(() => page.showToast('ratchet 驱动'));
  c.check();
});

// ============ pages/mine/mine（5 个未驱动 handler）============
driveTest('驱动 mine 的 5 个 WXML handler', async () => {
  await bootWorld();
  const page = loadPage('pages/mine/mine');
  page.onLoad({});
  page.setData({ _cf: { visible: true, inputValue: 'r' } });
  const c = collector('mine');
  await c.call(() => page._cfCancel());
  await c.call(() => page._cfInput({ detail: { value: 'r' } }));
  await c.call(() => page._cfOk());
  await c.call(() => page.goDemo());
  await c.call(() => page.goLogin());
  await flush(60);
  c.check();
});

// ============ pages/notification/chat + notification/index（各 1 个）============
driveTest('驱动 notification 两页的 2 个 WXML handler', async () => {
  await bootWorld();
  const chat = loadPage('pages/notification/chat');
  chat.onLoad({ type: 'task' });
  const c1 = collector('notification/chat');
  await c1.call(() => chat.onChatScrollUpper());
  await flush(60);
  c1.check();
  const idx = loadPage('pages/notification/index');
  if (typeof idx.onLoad === 'function') idx.onLoad({});
  const c2 = collector('notification/index');
  await c2.call(() => idx.onAuthTap());
  c2.check();
});

// ============ pages/qa/qa（3 个未驱动 handler）============
driveTest('驱动 qa 的 3 个 WXML handler', async () => {
  await bootWorld(true);
  const page = loadPage('pages/qa/qa');
  page.onLoad({});
  const c = collector('qa');
  await c.call(() => page.onQuestion({ detail: { value: '问题' } }));
  page.setData({ question: 'ratchet 提问' });
  await c.call(() => page.send());
  await flush(60);
  await c.call(() => page.useExample({ currentTarget: { dataset: { q: '示例问题' } } }));
  await flush(60);
  c.check();
});

// ============ pages/task-detail/index（6 个未驱动 handler）============
driveTest('驱动 task-detail 的 6 个 WXML handler', async () => {
  await bootWorld();
  const page = loadPage('pages/task-detail/index');
  page.onLoad({});
  const c = collector('task-detail');
  await c.call(() => page._cfCancel());
  await c.call(() => page._cfInput({ detail: { value: 'r' } }));
  await c.call(() => page.onFormError({ detail: { errors: [] } }));
  await c.call(() => page.onFormValid({ detail: { values: {} } }));
  await c.call(() => page.onViewMounted());
  await c.call(() => page.submitComplete({ detail: { ok: true } }));
  await flush(60);
  c.check();
});

// ============ pages/task/index/index（4 个未驱动 handler）============
driveTest('驱动 task/index 的 4 个 WXML handler', async () => {
  await bootWorld();
  const page = loadPage('pages/task/index/index');
  page.onLoad({});
  const c = collector('task/index');
  await c.call(() => page.closePriPicker());
  await c.call(() => page.closeStatusPicker());
  await c.call(() => page.openPriPicker());
  await c.call(() => page.openStatusPicker());
  c.check();
});

// ============ pages/workbench/workbench（11 个未驱动 handler）============
driveTest('驱动 workbench 的 11 个 WXML handler', async () => {
  await bootWorld(true);
  const page = loadPage('pages/workbench/workbench');
  page.onLoad({});
  page.onShow();
  page.setData({ question: 'ratchet 提问', teamId: String(TEAM_1) });
  const c = collector('workbench');
  await c.call(() => page.askExample({ currentTarget: { dataset: { q: '示例问题' } } }));
  await c.call(() => page.ensurePrivacy());
  await c.call(() => page.goFull());
  await c.call(() => page.loadMoreAskHistory());
  await c.call(() => page.onBlur());
  await c.call(() => page.onChooseAvatar({ detail: { avatarUrl: 'avatar.png' } }));
  await c.call(() => page.onFocus({ detail: { value: '', cursor: 0 } }));
  await c.call(() => page.onQuestion({ detail: { value: '问题' } }));
  await c.call(() => page.onRefTap({ detail: { type: 'task', id: '8701' } }));
  await c.call(() => page.onTeamChange({ detail: { value: 0 } }));
  await c.call(() => page.toggleAsk());
  await flush(60);
  c.check();
});

// ============ 7 条 L3 流程边：真跳转 + __nav 目标 URL 断言 ============
driveTest('L3 mine → demo/index（goDemo 真跳转）', async () => {
  await bootWorld();
  const page = loadPage('pages/mine/mine');
  page.onLoad({});
  page._lastNavAt = 0;
  page.goDemo();
  await flush(60);
  assert.ok(global.__nav.navigateTo.includes('/pages/demo/index'), 'goDemo 应跳 /pages/demo/index');
});

driveTest('L3 mine → login/login（goLogin 真跳转）', async () => {
  await bootWorld();
  const page = loadPage('pages/mine/mine');
  page.onLoad({});
  page._lastNavAt = 0;
  page.goLogin();
  await flush(60);
  assert.ok(global.__nav.navigateTo.includes('/pages/login/login'), 'goLogin 应跳 /pages/login/login');
});

driveTest('L3 mine → member/index（goMembers 带 team_id 真跳转）', async () => {
  await bootWorld();
  const page = loadPage('pages/mine/mine');
  page.onLoad({});
  page._lastNavAt = 0;
  page.goMembers();
  await flush(60);
  assert.ok(global.__nav.navigateTo.includes('/pages/member/index?team_id=' + TEAM_1),
    'goMembers 应跳 /pages/member/index?team_id=' + TEAM_1);
});

driveTest('L3 notification/chat → notification/index（无 type 回中心）', async () => {
  await bootWorld();
  const page = loadPage('pages/notification/chat');
  page.onLoad({});
  await flush(60);
  assert.ok(global.__nav.navigateTo.includes('/pages/notification/index'),
    'chat 无 type 应回 /pages/notification/index');
});

driveTest('L3 notification/index → chat（onConvTap 带 type 真跳转）', async () => {
  await bootWorld();
  const page = loadPage('pages/notification/index');
  if (typeof page.onLoad === 'function') page.onLoad({});
  page._lastNavAt = 0;
  page.onConvTap({ currentTarget: { dataset: { type: 'task' } } });
  await flush(60);
  assert.ok(global.__nav.navigateTo.includes('/pages/notification/chat?type=task'),
    'onConvTap 应跳 /pages/notification/chat?type=task');
});

driveTest('L3 workbench → approval/detail（goTodayDetail 带 id/kind/team_id 真跳转）', async () => {
  await bootWorld();
  const page = loadPage('pages/workbench/workbench');
  page.onLoad({});
  page.setData({ teamId: String(TEAM_1) });
  page._lastNavAt = 0;
  page.goTodayDetail({ currentTarget: { dataset:
    { type: 'approvalItem', id: 1, kind: 'leave', team: String(TEAM_1) } } });
  await flush(60);
  assert.ok(global.__nav.navigateTo.includes('/pages/approval/detail?team_id=' + TEAM_1 + '&kind=leave&id=1'),
    'goTodayDetail 应跳审批详情并带齐 id/kind/team_id');
});

driveTest('L3 workbench → qa/qa（goQa 真跳转）', async () => {
  await bootWorld();
  const page = loadPage('pages/workbench/workbench');
  page.onLoad({});
  page._lastNavAt = 0;
  page.goQa();
  await flush(60);
  assert.ok(global.__nav.navigateTo.includes('/pages/qa/qa'), 'goQa 应跳 /pages/qa/qa');
});
