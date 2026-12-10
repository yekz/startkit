// 页面驱动 · 团队页 / 成员页（「更多」页两枚入口的落地页）
// 本份证「逻辑契约」：取数入参与优先级、全局选队态写入（app.setTeam 同源，禁另起一套）、
// 可见店只由成员行推导（无 is_view 授权腿）、缺 team_id 的提示与退回。
// 渲染级 DOM 判据（行渲染／空态／邀请块不落图）在 page-render-team-member.test.js。
const assert = require('node:assert');
const { seedFull } = require('./page-driven-helpers');
const {
  call, resetDb, setupApp, asActor, flush, ensureCompiled, loadPage,
  seedCanon, makeRecord, memberRecord, getErrorToasts, stest,
} = require('./harness');
const { ROLE_IDS } = require('./fixtures/builtin-roles');
const {
  MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_5, MEMBER_7,
  OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME,
} = require('./fixtures/ids');

/** 待加入行的历史 invite_code 值：阶段 2 起该列退役，用例只证「不再出网／不再渲染」 */
const INVITE_CODE = 'K7M2QX';

/**
 * 成员面覆盖：老板在 TEAM_1／TEAM_2 各一行 owner（团队页两行），TEAM_1 内另有
 * 店长／店员各一行 + 一条待加入行（邀请码面已退役，该行只证成员行渲染）。
 * 第四角色 supervisor 已退役（K10b）：不再造「区域主管」成员行，故 TEAM_1 在职三行 + 待加入一行。
 *
 * 授权面同步收窄到「只授自己所属团队」：rawSeed 是整集合 DELETE+INSERT，
 * 不重写 user_role_teams 会留着 seedFull 给店员的 TEAM_2 授权（授权本身不再注入可见店，
 * 但留着会让「只见自己团队」的断言失去区分度）。
 */
async function seedTeamFaces(db) {
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: OWNER, role: 'owner', status: 'active', nickname: '老板' })),
    makeRecord('members', memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: MANAGER, role: 'manager', status: 'active', nickname: '店长' })),
    makeRecord('members', memberRecord({ id: MEMBER_3, team_id: TEAM_1, user_id: STAFF, role: 'staff', status: 'active', nickname: '店员' })),
    makeRecord('members', memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: OTHER, role: 'owner', status: 'active', nickname: '他店老板' })),
    makeRecord('members', memberRecord({ id: MEMBER_5, team_id: TEAM_2, user_id: OWNER, role: 'owner', status: 'active', nickname: '老板' })),
    makeRecord('members', memberRecord({
      id: MEMBER_7, team_id: TEAM_1, user_id: null, role: 'staff', status: 'pending',
      nickname_hint: '小张', invite_code: INVITE_CODE,
    })),
  ]);
}

/**
 * 授权但非成员世界：店长是 TEAM_1 的成员，又经角色授权覆盖自己没加入的 TEAM_2。
 * ⇒ 2026-11-07 阶段 2 起 getVisibleTeamIds 只从 members 行推导可见店，TEAM_2 不得注入（无 is_view 腿）。
 */
async function seedViewOnlyFace(db) {
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: OWNER, role: 'owner', status: 'active', nickname: '老板' })),
    makeRecord('members', memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: MANAGER, role: 'manager', status: 'active', nickname: '店长' })),
  ]);
}

/** 把「设为当前团队」的全局写入换成可断言的桩：记录入参 + 落 globalData（与 app.ts setTeam 同语义） */
function spySetTeam() {
  const app = getApp();
  const calls = [];
  app.setTeam = (team) => {
    calls.push(team);
    app.globalData.teamId = team.id;
    app.globalData.teamName = team.name;
    app.globalData.teamChoice = team.id;
  };
  return calls;
}

// ── 团队页 ──────────────────────────────────────────────────────────────

stest('[团队页] team.list 取数：两行 + 状态／角色文案 + 全局可见团队同源刷新', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();
  const app = getApp();
  app.globalData.teams = [];

  const page = loadPage('pages/team/index');
  page.onLoad({});
  await flush();

  assert.strictEqual(page.data.loading, false, '取数完成后 loading 必须收起');
  assert.strictEqual(page.data.rows.length, 2, '老板两枚 owner 团队全列出');
  const first = page.data.rows.find((r) => r.name === TEAM_1_NAME);
  const second = page.data.rows.find((r) => r.name === TEAM_2_NAME);
  assert.ok(first && second, `应按名称命中两行，实际: ${JSON.stringify(page.data.rows.map((r) => r.name))}`);
  assert.strictEqual(first.roleText, '老板', '角色文案走术语口径（老板／店长／店员）');
  assert.strictEqual(first.statusText, '正常', 'active 状态出中文文案');
  assert.strictEqual(first.statusTag, 'approved', '状态色档由数据侧给，禁在 wxml 里拼');
  assert.strictEqual(first.isCurrent, true, '当前团队（app.getTeamId）须标记');
  assert.strictEqual(first.actionText, '当前团队');
  assert.strictEqual(second.isCurrent, false);
  assert.strictEqual(second.actionText, '设为当前');
  assert.strictEqual(page.data.currentLabel, TEAM_1_NAME, '页头回显当前团队名');
  assert.deepStrictEqual(
    app.globalData.teams.map((t) => t.name).sort(),
    [TEAM_1_NAME, TEAM_2_NAME].sort(),
    '服务端团队须回写 globalData.teams（选队组件与工作台读同一份，禁两处各存一套）',
  );
});

stest('[团队页] 授权但非成员店不进可见集：无 is_view 腿，角色文案只出角色名', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedViewOnlyFace(db);
  asActor(MANAGER);
  ensureCompiled();

  const page = loadPage('pages/team/index');
  page.onLoad({});
  await flush();

  const member = page.data.rows.find((r) => r.name === TEAM_1_NAME);
  assert.ok(member, `成员店须在列表，实际: ${JSON.stringify(page.data.rows.map((r) => r.name))}`);
  assert.strictEqual(page.data.rows.length, 1, '授权但非成员店不得注入可见集（阶段 2 已移除 is_view 腿）');
  assert.strictEqual(member.roleText, '店长', '角色文案只出角色名，禁拼可见性后缀');
  assert.ok(
    page.data.rows.every((r) => !r.roleText.includes('仅查看')),
    `任何行都禁出「仅查看」后缀，实际: ${JSON.stringify(page.data.rows.map((r) => r.roleText))}`,
  );
});

stest('[团队页] 无可见团队：零行 + loading 收起 + 页头占位文案', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1, teams: [] });
  await seedFull(db);
  // 老板的成员行整表摘除：team.list 的可见团队白名单为空 → data.teams = []
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: OTHER, role: 'owner', status: 'active', nickname: '他店老板' })),
  ]);
  asActor(OWNER);
  ensureCompiled();

  const page = loadPage('pages/team/index');
  page.onLoad({});
  await flush();

  assert.strictEqual(page.data.loading, false);
  assert.deepStrictEqual(page.data.rows, [], '零可见团队须出空行集');
  assert.strictEqual(page.data.currentLabel, '未选择团队', '无当前团队须回显占位文案，禁留空串');
});

stest('[团队页] 点一行 = 设为当前团队：写全局选队态 + 本行转「当前团队」', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();
  const setTeamCalls = spySetTeam();

  const page = loadPage('pages/team/index');
  page.onLoad({});
  await flush();
  const app = getApp();
  const target = page.data.rows.find((r) => r.name === TEAM_2_NAME);
  page.onTeamTap({ currentTarget: { dataset: { id: String(target.id) } } });
  await flush();

  assert.strictEqual(setTeamCalls.length, 1, '设为当前须且仅须写一次全局选队态');
  assert.strictEqual(setTeamCalls[0].name, TEAM_2_NAME, '写入的是被点那一行（复用 app.setTeam，禁页面另存一套）');
  assert.strictEqual(app.globalData.teamId, target.id);
  assert.strictEqual(app.globalData.teamChoice, target.id, '显式选队须落会话内记忆，禁被「老板默认全部」覆盖');
  assert.strictEqual(page.data.currentLabel, TEAM_2_NAME);
  const after = page.data.rows.find((r) => r.name === TEAM_2_NAME);
  const before = page.data.rows.find((r) => r.name === TEAM_1_NAME);
  assert.strictEqual(after.isCurrent, true);
  assert.strictEqual(after.actionText, '当前团队');
  assert.strictEqual(before.isCurrent, false, '同一时刻只能一枚当前团队');
  assert.strictEqual(before.actionText, '设为当前');
  assert.deepStrictEqual(getErrorToasts(), [], `成功切换不应产生错误提示，实际: ${JSON.stringify(getErrorToasts())}`);
});

stest('[团队页] 点已是当前的一行：只提示，禁重复写全局态', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();
  const setTeamCalls = spySetTeam();

  const page = loadPage('pages/team/index');
  page.onLoad({});
  await flush();
  const current = page.data.rows.find((r) => r.isCurrent);
  page.onTeamTap({ currentTarget: { dataset: { id: String(current.id) } } });
  await flush();

  assert.strictEqual(setTeamCalls.length, 0, '已是当前＝不写全局态');
  assert.deepStrictEqual(getErrorToasts(), ['已是当前团队'], '须给可见反馈，禁静默');
  assert.strictEqual(page.data.rows.find((r) => r.id === current.id).isCurrent, true, '行集不得被改写');
});

// ── 成员页 ──────────────────────────────────────────────────────────────

stest('[成员页] 老板取数：成员行齐全，邀请码面已退役不出邀请块', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();

  const page = loadPage('pages/member/index');
  page.onLoad({ team_id: String(TEAM_1) });
  await flush();

  assert.strictEqual(page.data.loading, false);
  assert.strictEqual(page.data.rows.length, 4, 'TEAM_1 的在职三行（老板／店长／店员）+ 待加入一行全列出');
  const names = page.data.rows.map((r) => r.name);
  assert.ok(names.includes('老板') && names.includes('店长') && names.includes('店员'), `实际: ${JSON.stringify(names)}`);
  assert.ok(names.includes('小张'), '待加入行取邀请时填的提示名');
  const pending = page.data.rows.find((r) => r.name === '小张');
  assert.strictEqual(pending.statusText, '待加入');
  assert.strictEqual(pending.statusTag, 'pending');
  assert.strictEqual(pending.roleText, '店员', '待加入行的角色按成员行取值');
  assert.strictEqual(page.data.inviteRows, undefined, '邀请块已随阶段 2 下线：页内不得再有 inviteRows 数据源');
  assert.ok(page.data.rows.every((r) => r.inviteCode === undefined),
    `成员行不得再派生 inviteCode，实际: ${JSON.stringify(page.data.rows.map((r) => r.inviteCode))}`);
  assert.strictEqual(page.data.groupTitle, `团队成员（${page.data.rows.length}）`);
});

stest('[成员页] 店员取数：成员行不因权限收窄，邀请块同样不渲染', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(STAFF);
  ensureCompiled();

  const page = loadPage('pages/member/index');
  page.onLoad({ team_id: String(TEAM_1) });
  await flush();

  assert.strictEqual(page.data.rows.length, 4, '成员行不因权限收窄（列表本身全员可见）');
  assert.strictEqual(page.data.inviteRows, undefined, '邀请块已下线，店员页同样无 inviteRows');
  assert.ok(page.data.rows.every((r) => r.inviteCode === undefined),
    `任何角色下成员行都不派生 inviteCode，实际: ${JSON.stringify(page.data.rows.map((r) => r.inviteCode))}`);
  assert.deepStrictEqual(getErrorToasts(), [], `读取不应报错，实际: ${JSON.stringify(getErrorToasts())}`);
});

stest('[成员页] query 的 team_id 优先于全局当前团队', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();

  const page = loadPage('pages/member/index');
  page.onLoad({ team_id: String(TEAM_2) });
  await flush();

  assert.strictEqual(page.data.teamId, String(TEAM_2), '入口带 team_id 时须按入口查，禁被全局当前团队顶掉');
  assert.strictEqual(page.data.rows.length, 2, 'TEAM_2 的成员＝他店老板 + 老板本人两行');
  assert.deepStrictEqual(page.data.rows.map((r) => r.name).sort(), ['他店老板', '老板'].sort(),
    '查的须是 query 指定那枚团队的成员，禁混进 TEAM_1 的三行');
  assert.ok(page.data.rows.every((r) => r.roleText === '老板'), 'TEAM_2 两行都是 owner 角色');
});

stest('[成员页] query 缺 team_id 时回落全局当前团队', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();

  const page = loadPage('pages/member/index');
  page.onLoad({});
  await flush();

  assert.strictEqual(page.data.teamId, String(TEAM_1), '缺省须回落到 app.getTeamId()');
  assert.strictEqual(page.data.rows.length, 4);
});

stest('[成员页] 既无 query 也无全局当前团队：提示后退回，禁发必被 400 的请求', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: '', teams: [] });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();
  const backBefore = global.__nav.back;

  const page = loadPage('pages/member/index');
  page.onLoad({});
  await flush();

  assert.deepStrictEqual(getErrorToasts(), ['请先选择团队'], `须提示先选团队，实际: ${JSON.stringify(getErrorToasts())}`);
  assert.strictEqual(global.__nav.back, backBefore + 1, '提示后退回来源页');
  assert.strictEqual(page.data.loading, false, '退回前须收起 loading，禁闪一屏转圈');
  assert.deepStrictEqual(page.data.rows, []);
});

stest('[成员页] 邀请复制入口已随邀请码面下线（页内无 onCopyCode）', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();

  const page = loadPage('pages/member/index');
  page.onLoad({ team_id: String(TEAM_1) });
  await flush();
  assert.strictEqual(typeof page.onCopyCode, 'undefined', '邀请码面退役后页内不得再留复制入口');
  assert.deepStrictEqual(global.__clipboard, [], `无可点入口，剪贴板不得被写，实际: ${JSON.stringify(global.__clipboard)}`);
});

stest('[成员页] 已移除成员行不计数：列表只含在职与待加入行', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: OWNER, role: 'owner', status: 'active', nickname: '老板' })),
    makeRecord('members', memberRecord({
      id: MEMBER_3, team_id: TEAM_1, user_id: STAFF, role: 'staff', status: 'removed', removed_at: new Date(),
    })),
    makeRecord('members', memberRecord({
      id: MEMBER_7, team_id: TEAM_1, user_id: null, role: 'staff', status: 'removed', invite_code: INVITE_CODE,
    })),
  ]);
  asActor(OWNER);
  ensureCompiled();

  const page = loadPage('pages/member/index');
  page.onLoad({ team_id: String(TEAM_1) });
  await flush();

  assert.strictEqual(page.data.rows.length, 1, '仅老板自己的 active 行仍在（include_owner 默认 true）');
  assert.strictEqual(page.data.inviteRows, undefined, '页内无 inviteRows 数据源（邀请码面已退役）');
});

// ── 「更多」页两枚入口（原为死按钮：目标页未注册，点了必失败）────────────

stest('[入口] 更多页「团队管理」跳 pages/team/index', async () => {
  await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  ensureCompiled();

  const page = loadPage('pages/mine/mine');
  page.goTeams();
  assert.deepStrictEqual(global.__nav.navigateTo, ['/pages/team/index']);
});

stest('[入口] 更多页「成员管理」带当前团队跳 pages/member/index', async () => {
  await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  ensureCompiled();

  const page = loadPage('pages/mine/mine');
  page.goMembers();
  const urls = global.__nav.navigateTo;
  assert.strictEqual(urls.length, 1, `应恰好导航一次，实际: ${JSON.stringify(urls)}`);
  assert.ok(String(urls[0]).indexOf('/pages/member/index?team_id=') === 0,
    `入口须携带 team_id，实际: ${JSON.stringify(urls)}`);
});

stest('[入口] 更多页无当前团队：成员入口只提示不导航', async () => {
  await resetDb();
  setupApp({ primaryTeamId: '', teams: [] });
  ensureCompiled();
  getApp().globalData.teams = [];

  const page = loadPage('pages/mine/mine');
  page.goMembers();
  assert.deepStrictEqual(global.__nav.navigateTo, [], '无队可查时禁跳到一个必报错的页面');
  assert.deepStrictEqual(getErrorToasts(), ['请先选择团队'], `提示文案须用框架用语，实际: ${JSON.stringify(getErrorToasts())}`);
});

// ── 契约段：直调 action 取服务端口径 ────────────────────────────────────

stest('[契约] team.list：可见团队白名单 + 逐行 my_role（无 is_view 授权腿）', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);

  const asOwner = await call('team.list', {}, OWNER);
  assert.deepStrictEqual(
    (asOwner.teams || []).map((t) => t.name).sort(),
    [TEAM_1_NAME, TEAM_2_NAME].sort(),
    '老板两枚 owner 团队全可见',
  );
  assert.ok((asOwner.teams || []).every((t) => t.my_role === 'owner'), '逐行须带我在该团队的角色');

  const asStaff = await call('team.list', {}, STAFF);
  assert.deepStrictEqual((asStaff.teams || []).map((t) => t.name), [TEAM_1_NAME], '店员只见自己所属团队');
  assert.strictEqual((asStaff.teams || [])[0].my_role, 'staff');

  const asOther = await call('team.list', {}, OTHER);
  assert.deepStrictEqual((asOther.teams || []).map((t) => t.name), [TEAM_2_NAME], '他店老板只见自己的团队');

  await seedViewOnlyFace(db);
  const asViewer = await call('team.list', {}, MANAGER);
  assert.deepStrictEqual((asViewer.teams || []).map((t) => t.name), [TEAM_1_NAME],
    '授权但非成员店不得注入（阶段 2 移除 is_view 腿）');
});

stest('[契约] member.list 单店腿：invite_code 已随阶段 2 退役，任何角色都不出网', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  const teamId = String(TEAM_1);

  const ownerRes = await call('member.list', { team_id: teamId }, OWNER);
  const ownerPending = ownerRes.members.find((m) => m.status === 'pending');
  assert.ok(ownerPending, '待加入行须出现在默认（pending+active）口径里');
  assert.strictEqual(ownerPending.invite_code, undefined,
    '阶段 2 起邀请迁 invitations 表，老板也不再透出成员级邀请码');

  const staffRes = await call('member.list', { team_id: teamId }, STAFF);
  const staffPending = staffRes.members.find((m) => m.status === 'pending');
  assert.ok(staffPending, '店员同样看到该成员行（列表不收窄）');
  assert.strictEqual(staffPending.invite_code, undefined, '任何角色都不出 invite_code（服务端已不出网）');
  assert.strictEqual(staffPending.nickname, '小张', '提示名不受权限影响');

  const managerRes = await call('member.list', { team_id: teamId }, MANAGER);
  assert.strictEqual((managerRes.members.find((m) => m.status === 'pending') || {}).invite_code, undefined,
    '店长同样不出 invite_code（与权限无关，该列已退役）');

  await assert.rejects(
    () => call('member.list', {}, OWNER),
    (e) => e.code === 400,
    '单店腿缺 team_id 即 400 —— 页面须先回落全局当前团队、取不到就退回',
  );
});

// ── 成员页 · 邀请块（invitation.create / list / revoke 的前端驱动腿） ──────────

stest('[成员页] 邀请块：生成 → 展开 → 复制 → 撤销 全链', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);
  ensureCompiled();

  const page = loadPage('pages/member/index');
  page.onLoad({ team_id: String(TEAM_1) });
  await flush();

  assert.strictEqual(page.data.canManage, true, '老板调 invitation.list 不应 403');
  const seededCount = page.data.invites.length;

  // 角色选择：openRolePicker → onRolePickerConfirm（选第 2 项＝店长）→ closeRolePicker
  page.openRolePicker();
  assert.strictEqual(page.data.showRolePicker, true, '点角色须拉起 picker');
  page.onRolePickerConfirm({ detail: { value: [1] } });
  assert.strictEqual(page.data.showRolePicker, false, '确认后须收起 picker');
  assert.strictEqual(page.data.inviteRole, 'manager', '第 2 项＝店长');
  assert.strictEqual(page.data.inviteRoleLabel, '店长');
  page.closeRolePicker();
  assert.strictEqual(page.data.showRolePicker, false, '关闭 picker 幂等');

  // 生成：onCreateInvite → invitation.create（店长角色，避开 seed 里的店员 pending 复用）
  page.onCreateInvite();
  await flush();
  await flush();
  assert.strictEqual(page.data.inviteLoading, false, '生成完成须收起 loading');
  assert.ok(page.data.invites.length >= 1 && page.data.invites.length >= seededCount,
    `生成后须回读列表，实际: ${JSON.stringify(page.data.invites)}`);
  const created = page.data.invites.find((r) => r.roleText === '店长');
  assert.ok(created, `生成后须出现店长邀请行，实际: ${JSON.stringify(page.data.invites)}`);
  assert.match(String(created.code), /^\d{6}$/, '新生成邀请码须为 6 位数字');
  assert.strictEqual(page.data.invitesVisible, true, '生成成功后自动展开邀请列表');
  assert.strictEqual(created.key, String(created.key), 'key 为字符串主键，供 wxml data-id 取用');

  // 展开/收起
  page.onToggleInvites();
  assert.strictEqual(page.data.invitesVisible, false);
  page.onToggleInvites();
  assert.strictEqual(page.data.invitesVisible, true);

  // 复制：onCopyInvite 取 dataset.code（空值静默返回，不报错）
  page.onCopyInvite({ currentTarget: { dataset: { code: created.code } } });
  page.onCopyInvite({ currentTarget: { dataset: {} } });
  await flush();
  // 剪贴板是同步腿，与 toast 定时器无关 → 用它证明「复制真的发生」，不靠提示语出现。
  assert.deepStrictEqual(global.__clipboard, [created.code],
    `复制须恰好写一次剪贴板，实际: ${JSON.stringify(global.__clipboard)}`);

  // 撤销：onRevokeInvite → invitation.revoke（data-id 绑 key）
  const beforeRevoke = page.data.invites.length;
  page.onRevokeInvite({ currentTarget: { dataset: { id: created.key } } });
  await flush();
  await flush();
  assert.strictEqual(page.data.invites.length, beforeRevoke - 1, '撤销后列表须少一行');
  assert.ok(!page.data.invites.some((r) => r.key === created.key),
    `撤销后该码须从列表消失，实际: ${JSON.stringify(page.data.invites.map((r) => r.key))}`);
  // K11 并发假红修复（page-driven-team-member:436 全链用例）：
  // 根因不是「错误 toast」，而是 copyText 的**成功**提示走 wx.showToast({icon:'none'})，
  // 且它被 miniprogram/utils/clipboard.ts 延后 80 ms 发出。harness 的错误 toast 守卫
  // 只按 icon 分类（'none' 一律记入 global.__errorToasts），于是成功提示与错误 toast 共池。
  // 单文件跑时 flush 快于 80 ms，定时器尚未落地 → 池为空 → 绿；并发下 flush 被拉长，
  // 定时器抢在断言前落地 → 池里多出「邀请码已复制」→ 红。是调度时序依赖，不是业务缺陷。
  // 修法：断言改成语义不变式「池内除这条已知成功提示外必须为空」，不等待、不重试、不 sleep，
  // 判定结果与定时器是否已落地无关；同时保留「出现任何其它 toast 即红」的原守卫强度。
  const toasts = getErrorToasts();
  assert.ok(
    toasts.every((t) => t === '邀请码已复制'),
    `全链不应有错误 toast，实际: ${JSON.stringify(toasts)}`,
  );
});
