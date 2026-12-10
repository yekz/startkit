// 页面驱动 · 加入店铺页（接受邀请入口 · pages/join/index）
// 本份证「逻辑契约」：口令只收数字截 6 位、query.code 预填可直提、
// 成功 → 服务端已入队 → 成功 toast → 刷新全局选队 → switchTab 工作台；
// 失败 → 服务端 message 原样上屏（callOrToast 单源，本页不另造文案）、不跳转。
// 渲染级 DOM 判据（输入框形态／按钮文案／提示条）在 page-render 套件，本文件只驱动逻辑。
const assert = require('node:assert');
const { seedFull } = require('./page-driven-helpers');
const {
  resetDb, setupApp, asActor, flush, ensureCompiled, loadPage,
  seedCanon, makeRecord, getErrorToasts, stest, waitFor,
} = require('./harness');
const { ROLE_IDS } = require('./fixtures/builtin-roles');
const { TEAM_1, TEAM_2, OTHER, STAFF } = require('./fixtures/ids');

const STAFF_ROLE = ROLE_IDS['role_builtin_staff'];
/** 接受后可直达的工作台路由（与既有 tabBar 页一致，禁新造路由）。 */
const WORKBENCH = '/pages/workbench/workbench';

/** 邀请行最小必填集（canon invitations）：team_id/code/role_id/status/created_at；过期时间给远未来。 */
function invitation(id, code, overrides = {}) {
  return makeRecord('invitations', {
    id,
    team_id: TEAM_1,
    code,
    role_id: STAFF_ROLE,
    status: 'pending',
    expires_at: '2099-01-01 00:00:00',
    created_at: '2026-11-01 10:00:00',
    ...overrides,
  });
}

/** 成功 toast 走 icon:'success'，不进 __errorToasts，故直采原生 showToast（页面无 s-toast 实例时回退这条）。 */
function recordToasts() {
  const orig = global.wx.showToast;
  const toasts = [];
  global.wx.showToast = (o) => { toasts.push(o); };
  return {
    toasts,
    restore() { global.wx.showToast = orig; },
  };
}

/** 载页 + 预置可断言的选队写入（app.setTeam 与真机同语义：落 globalData.teamId）。 */
function mountJoin(app) {
  const setTeamCalls = [];
  app.setTeam = (team) => {
    setTeamCalls.push(team);
    app.globalData.teamId = team.id;
  };
  const page = loadPage('pages/join/index');
  return { page, setTeamCalls };
}

stest('[加入店铺] 手输口令：只留数字截 6 位 + query.code 预填，成功后入队／切工作台', async () => {
  const db = await resetDb();
  await seedFull(db);
  await seedCanon(db, 'invitations', [invitation(91001, '482913')]);
  ensureCompiled();
  const app = setupApp({ primaryTeamId: TEAM_2 });
  asActor(String(OTHER)); // 他店老板：TEAM_1 非本店，可走完整入队腿
  const { page, setTeamCalls } = mountJoin(app);
  const rec = recordToasts();
  try {
    page.onLoad({ code: ' 48a2913 ' });
    await flush();
    assert.strictEqual(page.data.code, '482913', '扫码 code 须只留数字并截 6 位预填');
    assert.strictEqual(page.data.submitting, false);

    page.onCodeInput({ detail: { value: '48a291345' } });
    assert.strictEqual(page.data.code, '482913', '手输也须剥非数字并截断到 6 位');

    page.onSubmit();
    await waitFor(() => (global.__nav.switchTab || []).includes(WORKBENCH), 8000);
    await flush();

    assert.deepStrictEqual(getErrorToasts(), [], '成功腿不应产生错误 toast');
    const success = rec.toasts.filter((t) => t && t.title === '已加入店铺');
    assert.strictEqual(success.length, 1, `成功 toast 须一次，实际: ${JSON.stringify(rec.toasts)}`);
    assert.strictEqual(success[0].icon, 'success', '成功提示须用 success 图标（icon:none 会被当错误 toast）');
    assert.ok((global.__nav.switchTab || []).includes(WORKBENCH), '成功后须切到工作台');
    assert.strictEqual(page.data.submitting, false, '提交态须复位');

    // 服务端真入队：成员行落 team_id=TEAM_1 / openid=OTHER / staff 角色 / active
    const members = await db.all('test_members');
    const joined = members.find((m) => String(m.openid) === String(OTHER) && Number(m.team_id) === TEAM_1);
    assert.ok(joined, '接受邀请后须落成员行');
    assert.strictEqual(joined.status, 'active');
    assert.strictEqual(Number(joined.role_id), STAFF_ROLE);

    const inv = (await db.all('test_invitations')).find((r) => r.code === '482913');
    assert.strictEqual(inv.status, 'accepted', '口令须被标记为已使用（一次性）');
    assert.strictEqual(Number(inv.accepted_member_id), Number(joined.id));

    // 选队态切到该店：setTeam 被调用且 id 对齐（工作台 onShow 读 globalData.teams）
    assert.strictEqual(setTeamCalls.length >= 1, true, '须写入全局选队态');
    assert.strictEqual(Number(setTeamCalls[0].id), TEAM_1);
    assert.strictEqual(Number(app.globalData.teamId), TEAM_1);
    assert.ok(Array.isArray(app.globalData.teams) && app.globalData.teams.some((t) => Number(t.id) === TEAM_1));
  } finally {
    rec.restore();
  }
});

stest('[加入店铺] 已是本店成员：回 already_member 提示，不重复建行、不消耗口令', async () => {
  const db = await resetDb();
  await seedFull(db);
  await seedCanon(db, 'invitations', [invitation(91002, '482914')]);
  ensureCompiled();
  const app = setupApp({ primaryTeamId: TEAM_1 });
  asActor(String(STAFF)); // 已是 TEAM_1 店员
  const { page } = mountJoin(app);
  const rec = recordToasts();
  try {
    page.onLoad({ code: '482914' });
    await flush();
    const before = (await db.all('test_members')).length;

    page.onSubmit();
    await waitFor(() => (global.__nav.switchTab || []).includes(WORKBENCH), 8000);
    await flush();

    assert.deepStrictEqual(getErrorToasts(), [], '已是成员不是错误，不应报错');
    assert.strictEqual(rec.toasts.filter((t) => t && t.title === '你已在该店').length, 1,
      `已是成员须给专属提示，实际: ${JSON.stringify(rec.toasts)}`);
    assert.strictEqual((await db.all('test_members')).length, before, '不得重复落成员行');
    const inv = (await db.all('test_invitations')).find((r) => r.code === '482914');
    assert.strictEqual(inv.status, 'pending', '已是成员不消耗口令');
  } finally {
    rec.restore();
  }
});

stest('[加入店铺] 拒绝腿·已使用：服务端 message 原样上屏，不跳转', async () => {
  const db = await resetDb();
  await seedFull(db);
  await seedCanon(db, 'invitations', [invitation(91003, '482915', { status: 'accepted', accepted_member_id: 1, accepted_at: '2026-11-08 09:00:00' })]);
  ensureCompiled();
  const app = setupApp({ primaryTeamId: TEAM_2 });
  asActor(String(OTHER));
  const { page } = mountJoin(app);

  page.onLoad({ code: '482915' });
  await flush();
  page.onSubmit();
  await waitFor(() => getErrorToasts().length > 0, 8000);

  assert.deepStrictEqual(getErrorToasts(), ['邀请码已被使用'], '须透传服务端文案，禁改写');
  assert.deepStrictEqual(global.__nav.switchTab, [], '失败不得跳转');
  assert.strictEqual(page.data.submitting, false, '失败须复位提交态，允许重试');
});

stest('[加入店铺] 拒绝腿·已撤销：服务端 message 原样上屏，不跳转', async () => {
  const db = await resetDb();
  await seedFull(db);
  await seedCanon(db, 'invitations', [invitation(91004, '482916', { status: 'revoked' })]);
  ensureCompiled();
  const app = setupApp({ primaryTeamId: TEAM_2 });
  asActor(String(OTHER));
  const { page } = mountJoin(app);

  page.onLoad({ code: '482916' });
  await flush();
  page.onSubmit();
  await waitFor(() => getErrorToasts().length > 0, 8000);

  assert.deepStrictEqual(getErrorToasts(), ['邀请码已撤销'], '须透传服务端文案，禁改写');
  assert.deepStrictEqual(global.__nav.switchTab, [], '失败不得跳转');
});

stest('[加入店铺] 本地校验：不足 6 位不出网，提示后停在原页', async () => {
  const db = await resetDb();
  await seedFull(db);
  ensureCompiled();
  const app = setupApp({ primaryTeamId: TEAM_2 });
  asActor(String(OTHER));
  const { page } = mountJoin(app);

  page.onLoad({});
  await flush();
  page.onCodeInput({ detail: { value: '123' } });
  page.onSubmit();
  await flush();

  assert.deepStrictEqual(getErrorToasts(), ['请输入 6 位数字口令'], '须给可见提示，禁静默');
  assert.deepStrictEqual(global.__nav.switchTab, []);
  assert.deepStrictEqual(global.__nav.navigateTo, []);
});

stest('[加入店铺] 登录态未就绪：提示后回登录页（不空转）', async () => {
  const db = await resetDb();
  await seedFull(db);
  ensureCompiled();
  const app = setupApp({ loggedIn: false });
  const { page } = mountJoin(app);

  page.onLoad({ code: '482917' });
  await flush();

  assert.deepStrictEqual(getErrorToasts(), ['请先登录后再加入店铺']);
  assert.ok((global.__nav.navigateTo || []).includes('/pages/login/login'),
    `须回登录页，实际: ${JSON.stringify(global.__nav.navigateTo)}`);
});

stest('[登录页] 未授权卡入口：凭口令加入店铺 → 落 join 页', async () => {
  const db = await resetDb();
  await seedFull(db);
  ensureCompiled();
  const app = setupApp({ loggedIn: false });
  const page = loadPage('pages/login/login');

  page.onGoJoin();

  assert.ok((global.__nav.navigateTo || []).includes('/pages/join/index'),
    `须进 join 页，实际: ${JSON.stringify(global.__nav.navigateTo)}`);
  assert.strictEqual(app.isLoggedIn(), false, '入口不改变登录态判定');
});
