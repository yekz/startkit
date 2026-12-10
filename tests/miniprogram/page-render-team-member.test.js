// 渲染级 · 团队页 / 成员页（真实渲染组件树，判「用户看得见什么」）
// 与 page-driven-team-member.test.js 的分工：那份证逻辑契约（取数入参、全局选队态、权限门控），
// 本份证渲染产物：取数成功出几行、空态出 s-empty、邀请块已随阶段 2 下线（任何角色都不落图）。
// 断言一律落 dom 可见文本与 [class*="…"] 子串选择器（页面自带类名在渲染树里带 page-- 前缀，
// 写死 .xxx 恒 0 命中且不报错）。
const assert = require('node:assert');
const SH = require('./simulate-harness');
const { seedFull } = require('./page-driven-helpers');
const { seedCanon, makeRecord, memberRecord, stest, waitFor, flush, resetDb, setupApp, asActor } = require('./harness');
const {
  MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_5, MEMBER_7,
  OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME,
} = require('./fixtures/ids');
const { ROLE_IDS } = require('./fixtures/builtin-roles');

/** 待加入行的历史 invite_code 值：阶段 2 起该列退役，用例只证不再落图 */
const INVITE_CODE = 'K7M2QX';

// 世界种子（与逻辑那份同形，两份各自持有一份：测试文件之间不互相 require）。
// 老板两枚 owner 团队 + TEAM_1 三名在职成员 + 一条待加入行（第四角色 supervisor 已退役，K10b）。
// user_role_teams 一并收窄到「只授自己所属团队」，保持「只见自己团队」断言的区分度。
async function seedTeamFaces(db) {
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: OWNER, role: 'owner', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: MANAGER, role: 'manager', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_3, team_id: TEAM_1, user_id: STAFF, role: 'staff', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: OTHER, role: 'owner', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_5, team_id: TEAM_2, user_id: OWNER, role: 'owner', status: 'active' })),
    makeRecord('members', memberRecord({
      id: MEMBER_7, team_id: TEAM_1, user_id: null, role: 'staff', status: 'pending',
      nickname_hint: '小张', invite_code: INVITE_CODE,
    })),
  ]);
}

/** 渲染树里 detach 不了的实例登记表（与 page-render-smoke 同一写法：用例各自独立建实例） */
const opened = [];

/** 页面类名子串定位（禁写死全等：渲染树里的类名带 page-- 前缀） */
function nodes(comp, token) {
  return Array.from(comp.dom.querySelectorAll(`[class*="${token}"]`));
}

function pageText(comp) {
  return (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
}

/** 渲染页面并按真实路由入参驱动 onLoad（返回实例供数据与 DOM 双向断言） */
function openPage(rel, query) {
  const comp = SH.renderPage(rel);
  opened.push(comp);
  comp.instance.onLoad(query || {});
  return comp;
}

// ── 团队页 ──────────────────────────────────────────────────────────────

stest('[渲染] 团队页取数成功：两枚团队行 + 状态标签文案 + 恰一枚当前标记', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);

  const comp = openPage('pages/team/index', {});
  await waitFor(() => comp.instance.data.loading === false && comp.instance.data.rows.length === 2, 5000);
  await flush();

  assert.strictEqual(nodes(comp, 'tm-row').length, 2, '两枚团队行须真渲染（组件未注册/分支没挂都渲染不出）');
  const text = pageText(comp);
  // pageText 已抹掉所有空白，团队名入参也要同比归一（TEAM_2_NAME 形如「测试租户 2」带空格）
  const norm = (s) => String(s).replace(/\s+/g, '');
  assert.ok(text.includes(norm(TEAM_1_NAME)) && text.includes(norm(TEAM_2_NAME)), `团队名须落在页面上，实际: ${text}`);
  assert.ok(text.includes('老板'), '角色文案须渲染');
  assert.ok(text.includes('正常'), '状态标签文本须渲染');
  assert.strictEqual(nodes(comp, 'tm-action-cur').length, 1, '同一时刻恰一枚当前团队标记');
  assert.ok(text.includes('当前团队') && text.includes('设为当前'), '当前行与可切换行须给不同动作文案');
});

stest('[渲染] 团队页零可见团队：s-empty 空态渲染，团队卡整块不出', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1, teams: [] });
  await seedFull(db);
  // 老板的成员行整表摘除 → team.list 的可见团队白名单为空
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: OTHER, role: 'owner', status: 'active' })),
  ]);
  asActor(OWNER);

  const comp = openPage('pages/team/index', {});
  await waitFor(() => comp.instance.data.loading === false, 5000);
  await flush();

  assert.strictEqual(comp.instance.data.rows.length, 0);
  assert.strictEqual(nodes(comp, 'tm-row').length, 0, '空态禁残留列表行');
  const text = pageText(comp);
  assert.ok(text.includes('暂无团队'), `空态文案须渲染（s-empty 未在页面 json 注册时这里恒红），实际: ${text}`);
  assert.ok(!text.includes('我的团队'), '列表卡与空态互斥，禁同屏');
});

// ── 成员页 ──────────────────────────────────────────────────────────────

stest('[渲染] 成员页 · 老板：成员行全渲染，邀请块已下线不落图', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(OWNER);

  const comp = openPage('pages/member/index', { team_id: String(TEAM_1) });
  await waitFor(() => comp.instance.data.loading === false && comp.instance.data.rows.length === 4, 5000);
  await flush();

  assert.strictEqual(nodes(comp, 'mm-row').length, 4, '四名成员全渲染（在职三行 + 待加入行）');
  assert.strictEqual(nodes(comp, 'mm-inv-row').length, 0, '邀请块已随阶段 2 下线，页内无邀请行');
  const text = pageText(comp);
  assert.ok(!text.includes(INVITE_CODE), `邀请码不得落图，实际: ${text}`);
  assert.ok(text.includes('待加入'), '状态标签须出待加入文案');
  assert.ok(text.includes('在职'), '状态标签须出在职文案');
  assert.ok(!text.includes('点击复制'), '邀请码面退役后不得残留复制入口');
});

stest('[渲染] 成员页 · 店员：邀请块同样不渲染（禁占位假数据）', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await seedTeamFaces(db);
  asActor(STAFF);

  const comp = openPage('pages/member/index', { team_id: String(TEAM_1) });
  await waitFor(() => comp.instance.data.loading === false && comp.instance.data.rows.length === 4, 5000);
  await flush();

  assert.strictEqual(nodes(comp, 'mm-row').length, 4, '成员列表不因权限收窄');
  assert.strictEqual(nodes(comp, 'mm-inv').length, 0, '行／口令／提示全不落图（整块 wx:if，禁只隐藏一半）');
  const text = pageText(comp);
  assert.ok(!text.includes(INVITE_CODE), '页面上禁出现邀请码');
  assert.ok(!text.includes('点击复制'), '禁残留复制入口');
  assert.ok(!text.includes('邀请码交予本人'), '邀请卡副标题随块一起消失，禁写「暂无邀请码」占位');
});

stest('[渲染] 成员页零成员：s-empty 空态渲染，邀请块与成员卡都不出', async () => {
  // 真实服务端不可达该分支：调用者要过 requireTeamAccess，须是该团队的有效成员，其成员行恒在。
  // 故本例只驱动渲染分支（同 page-render-smoke 的喂数据写法）。
  await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const comp = SH.renderPage('pages/member/index');
  opened.push(comp);
  comp.instance.setData({ loading: false, rows: [] });
  await flush();

  assert.strictEqual(nodes(comp, 'mm-row').length, 0);
  assert.strictEqual(nodes(comp, 'mm-inv').length, 0);
  const text = pageText(comp);
  assert.ok(text.includes('暂无成员'), `空态文案须渲染，实际: ${text}`);
});
