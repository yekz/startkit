// 全链路 E2E 覆盖 · 域「账户与会话」（coverage-auth，ARCH-01 按域重组 ）
// 收敛来源：coverage-full-2（AUTH 段 3 stest，权威） + coverage-full-8（auth.confirmLoginQr 段 4 stest）
// 经新后端桥（AdonisJS）进程内直调，断言「正确业务结果」。
// 本文件 = auth.* 的**权威契约层**（每 action 恰 1 个契约文件）；越权/错误码语义在此唯一验证。
// 运行：node --test tests/miniprogram/coverage-auth.test.js
const { MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_6, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const test = require('node:test');
const { seedCanon, memberRecord } = require('./fixtures/canon-fixture');
const assert = require('node:assert');
const { resetDb, asActor, setupApp, call, stest } = require('./harness');

// 预置 RBAC 角色（含精确权限点）
const { BUILTIN_ROLES, ROLE_IDS } = require('./fixtures/builtin-roles');

// 席位映射（members.id）：persona（users.id）→ 其在某店的席位行主键。
// 业务人员列（assignee_ids／assignee_id／creator_id／submitted_by）取值域＝members.id，
// 与 users.id 不同源——用例里「指派谁／谁提交」一律取这里的席位号。
const SEATS = {
  owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3,
  other: MEMBER_4, staffT2: MEMBER_6,
};

// 模块级世界常量（full-8 段 stest 复用）
const w = { owner: OWNER, manager: MANAGER, staff: STAFF, other: OTHER, seats: SEATS };

// 每测试体串行化（harness 共享全局状态）
async function seedFull(db) {
  const owner = OWNER, manager = MANAGER, staff = STAFF, other = OTHER;
  await seedCanon(db, 'users', [
    { id: owner, status: 'active', nickname: '老板', primary_team_id: TEAM_1 },
    { id: manager, status: 'active', nickname: '店长', primary_team_id: TEAM_1 },
    { id: staff, status: 'active', nickname: '店员', primary_team_id: TEAM_1 },
    { id: other, status: 'active', nickname: '他店老板', primary_team_id: TEAM_2 },
  ]);
  await seedCanon(db, 'members', [
    memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: owner, role: 'owner', status: 'active' }),
    memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: manager, role: 'manager', status: 'active' }),
    memberRecord({ id: MEMBER_3, team_id: TEAM_1, user_id: staff, role: 'staff', status: 'active' }),
    memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: other, role: 'owner', status: 'active' }),
    memberRecord({ id: MEMBER_6, team_id: TEAM_2, user_id: staff, role: 'staff', status: 'active' }),
  ]);
  await seedCanon(db, 'teams', [
    {
      id: TEAM_1, name: TEAM_1_NAME, owner_id: owner, status: 'active', version: 1,
      },
    { id: TEAM_2, name: TEAM_2_NAME, owner_id: other, status: 'active', version: 1 },
  ]);
  await db.seed('test_roles', BUILTIN_ROLES.map((r) => ({ ...r })));
  await seedCanon(db, 'global_config', [{ id: 14001, key: 'finance_approver_openid', value: owner }]);
  return { owner, manager, staff, other, seats: SEATS };
}

async function setup() {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db);
  return { db, w };
}

// ============ ① AUTH：登录 / 本人 / 主题 ============
stest('auth.login 返回用户上下文', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const r = await call('auth.login', {}, w.owner);
  assert.strictEqual(r.openid, w.owner, 'openid 应与 actor 一致');
  assert.ok(Array.isArray(r.teams), '应返回 teams');
});

stest('auth.me 返回本人与店铺', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const r = await call('auth.me', {}, w.owner);
  assert.ok(r.user && r.user.id === w.owner, '应返回当前用户');
  assert.strictEqual(r.primary_team_id, TEAM_1);
});

stest('auth.setTheme 合法主题生效 + 非法 400', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const r = await call('auth.setTheme', { theme: 'seal-red' }, w.owner);
  assert.strictEqual(r.theme, 'seal-red');
  // 主题落在**身份行**（members.theme，一行一租户）——users 表没有 theme 列，读 users 恒 undefined
  const u = (await db.all('test_members')).find((x) => x.id === w.seats.owner);  // fixture-allow: test_members  # 表名（非 id 面值）
  assert.strictEqual(u.theme, 'seal-red', '主题应落库（身份行）');
  await assert.rejects(
    () => call('auth.setTheme', { theme: 'not-a-theme' }, w.owner),
    (e) => e.code === 400,
    '非法主题应 400'
  );
});

// ============ ② AUTH：确认登录码（QR 闭环） ============
stest('auth.confirmLoginQr owner 确认登录码', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedCanon(db, 'admin_login_qrs', [{ id: 12201, code: 'ABC12345', status: 'pending', expires_at: '2999-12-31T23:59:59+08:00', device_id: 'dev1', user_id: null, created_at: '2026-08-17T10:00:00+08:00' }]);
  const r = await call('auth.confirmLoginQr', { code: 'ABC12345' }, w.owner);
  assert.strictEqual(r.ok, true);
  assert.strictEqual((await db.all('test_admin_login_qrs')).find((x) => x.id === 12201).status, 'confirmed');
});

stest('auth.confirmLoginQr 缺 code → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('auth.confirmLoginQr', {}, w.owner), (e) => e.code === 400, '缺 code 应 400');
});

stest('auth.confirmLoginQr 无效 code → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('auth.confirmLoginQr', { code: 'ZZZ99999' }, w.owner), (e) => e.code === 400, '无效 code 应 400');
});

stest('auth.confirmLoginQr 店员确认 → 200（有席位＝租户身份，后台权限由 RBAC 收敛）', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedCanon(db, 'admin_login_qrs', [{ id: 12201, code: 'ABC12345', status: 'pending', expires_at: '2999-12-31T23:59:59+08:00', device_id: 'dev1', user_id: null, created_at: '2026-08-17T10:00:00+08:00' }]);
  asActor(w.staff);
  // 阶段 2 口径：确认资格按登录分流判（platform / members 即后台身份），不再按「是不是老板」判。
  const r = await call('auth.confirmLoginQr', { code: 'ABC12345' }, w.staff);
  assert.strictEqual(r.ok, true, '店员有 active 席位 ⇒ 租户身份 ⇒ 确认应放行');
  const row = (await db.all('test_admin_login_qrs')).find((x) => x.id === 12201);
  assert.strictEqual(row.status, 'confirmed');
  // 落库口径＝**persona（users.id）**：领取票据的 checkLoginQr 按 users.id → openid 分流，
  // 落席位号会让老板确认后也领不到 token（身份域归一的取表错位）。
  assert.strictEqual(Number(row.user_id), Number(w.staff), 'user_id 应落 persona（users.id），不是席位号');
});

stest('auth.confirmLoginQr 纯 C 端（无席位）→ 403', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedCanon(db, 'admin_login_qrs', [{ id: 12202, code: 'CDE34567', status: 'pending', expires_at: '2999-12-31T23:59:59+08:00', device_id: 'dev1', user_id: null, created_at: '2026-08-17T10:00:00+08:00' }]);
  // 只在 users 表、没有任何 members 行 ⇒ 分流 kind=c_end ⇒ 无后台身份
  await seedCanon(db, 'users', [{ id: 9801, status: 'active', nickname: 'C端用户' }]);
  asActor(9801);
  await assert.rejects(
    () => call('auth.confirmLoginQr', { code: 'CDE34567' }, 9801),
    (e) => e.code === 403,
    'C 端用户无后台身份应 403'
  );
  assert.strictEqual((await db.all('test_admin_login_qrs')).find((x) => x.id === 12202).status, 'rejected');
});

// ---- 用户偏好（user.prefs.get/set，主题配置器持久化） ----
stest('user.prefs.set 保存白名单字段 + get 读回（按 openid 隔离）', async () => {
  const { db } = await setup(); asActor(w.owner);
  // 测试 facade 建表（user_prefs 集合不存在时 add 抛错）
  await db.seed('test_user_prefs', []);
  // set：白名单内字段落库；白名单外字段被过滤
  const r = await call('user.prefs.set', { prefs: { theme: 'neutral', mode: 'dark', radius: 'default', evil_field: 'x' } }, w.owner);
  assert.strictEqual(r.ok, true);
  // 行按 user_id 隔离（openid 降级为可空凭证列）；prefs 列为 JSON 字符串，读回需 parse
  const rec = (await db.all('test_user_prefs')).find((p) => p.user_id === w.seats.owner);
  assert.ok(rec, 'user_prefs 应按 user_id 落库');
  const saved = typeof rec.prefs === 'string' ? JSON.parse(rec.prefs) : rec.prefs;
  assert.strictEqual(saved.theme, 'neutral');
  assert.strictEqual(saved.mode, 'dark');
  assert.strictEqual(saved.evil_field, undefined, '白名单外字段不应写入');
  // get：读回
  const g = await call('user.prefs.get', {}, w.owner);
  assert.strictEqual(g.prefs.theme, 'neutral');
});

// ---- 邀请口令登录（auth.inviteLogin，公开接口；ARCH-19 补测） ----
stest('auth.inviteLogin 系统口令 → 以叶子烟身份登录（source=invite session）', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db);
  // 用户 6 = OWNER（示例老板／示例昵称）已由 seedFull 播种；配置系统口令
  await seedCanon(db, 'global_config', [{ id: 14002, key: 'system.invite_code', value: 'INVITE2026' }]);
  // 公开接口：不发 actor；harness call 以匿名身份
  const r = await call('auth.inviteLogin', { code: 'INVITE2026' }, null);
  assert.ok(r.token, '应返回会话 token');
  assert.strictEqual(r.user_id, OWNER, '应以叶子烟（user 6）身份登录');
  assert.strictEqual(r.is_new, false, '叶子烟非新用户');
  // 审计落库 + source=invite session 应存在
  const sessions = await db.all('test_admin_sessions');
  const target = sessions.find((s) => s.user_id === OWNER);
  assert.ok(target, '应创建 invite 来源 session');
  assert.strictEqual(target.source, 'invite', 'session source 应为 invite');
  const audits = await db.all('test_audit_logs');
  assert.ok(audits.some((a) => a.action === 'auth.inviteLogin'), '应记录 inviteLogin 审计');
});

stest('auth.inviteLogin 口令未配置 → 400', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  await seedFull(db);
  await assert.rejects(
    () => call('auth.inviteLogin', { code: 'INVITE2026' }, null),
    (e) => e.code === 400,
    '未配置口令应 400'
  );
});

stest('auth.inviteLogin 口令错误 → 400', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db);
  await seedCanon(db, 'global_config', [{ id: 14002, key: 'system.invite_code', value: 'INVITE2026' }]);
  await assert.rejects(
    () => call('auth.inviteLogin', { code: 'WRONG12' }, null),
    (e) => e.code === 400,
    '口令错误应 400'
  );
});

stest('auth.inviteLogin 缺 code → 400', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db);
  await seedCanon(db, 'global_config', [{ id: 14002, key: 'system.invite_code', value: 'INVITE2026' }]);
  await assert.rejects(
    () => call('auth.inviteLogin', {}, null),
    (e) => e.code === 400,
    '缺 code 应 400'
  );
});
