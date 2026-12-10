// 收敛来源：coverage-full-2（ADMIN 段 6 + AUDIT 段 2，权威）
//            + coverage-full-8（admin.* 段 11 stest）
//   「report.view 收敛」例保留其 audit.list 半（保留域），沿革＝本批台账 §6.13。
// 经新后端桥（AdonisJS）进程内直调，断言「正确业务结果」。
// 本文件 = admin.* / audit.* / report.* 的**权威契约层**（每 action 恰 1 个契约文件）；越权/错误码语义在此唯一验证。
// 运行：node --test tests/miniprogram/coverage-admin.test.js
//

const { MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_6, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const test = require('node:test');
const { seedCanon, memberRecord } = require('./fixtures/canon-fixture');
const assert = require('node:assert');
const { resetDb, asActor, setupApp, call, stest, seedPurposes, PURPOSE } = require('./harness');

// 预置 RBAC 角色（含精确权限点）
const { BUILTIN_ROLES, ROLE_IDS } = require('./fixtures/builtin-roles');

// 席位映射（members.id）：persona（users.id）→ 其在某店的席位行主键。
// 业务人员列（assignee_ids／assignee_id／creator_id／submitted_by）取值域＝members.id，
// 与 users.id 不同源——用例里「指派谁／谁提交」一律取这里的席位号。
const SEATS = {
  owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3,
  other: MEMBER_4, staffT2: MEMBER_6,
};

const w = { owner: OWNER, manager: MANAGER, staff: STAFF, other: OTHER, seats: SEATS };

// 播种行与常量单一源在 harness.seedPurposes / harness.PURPOSE（规则 11.2）。
const PURPOSE_ELEC = PURPOSE.ELECT; // 电子
const PURPOSE_FOOD = PURPOSE.FOOD;  // 食品
const PURPOSE_ELEC_NAME = '电子';    // per_purpose 展示名（报表按 purposes.name 出图）
const PURPOSE_FOOD_NAME = '食品';

// 每测试体串行化（harness 共享全局状态）
async function seedFull(db) {
  await seedCanon(db, 'users', [
    { id: w.owner, status: 'active', nickname: '老板', primary_team_id: TEAM_1 },
    { id: w.manager, status: 'active', nickname: '店长', primary_team_id: TEAM_1 },
    { id: w.staff, status: 'active', nickname: '店员', primary_team_id: TEAM_1 },
    { id: w.other, status: 'active', nickname: '他店老板', primary_team_id: TEAM_2 },
  ]);
  await seedCanon(db, 'members', [
    memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: w.owner, role: 'owner', status: 'active' }),
    memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: w.manager, role: 'manager', status: 'active' }),
    memberRecord({ id: MEMBER_3, team_id: TEAM_1, user_id: w.staff, role: 'staff', status: 'active' }),
    memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: w.other, role: 'owner', status: 'active' }),
    memberRecord({ id: MEMBER_6, team_id: TEAM_2, user_id: w.staff, role: 'staff', status: 'active' }),
  ]);
  await seedCanon(db, 'teams', [
    {
      id: TEAM_1, name: TEAM_1_NAME, owner_id: w.owner, status: 'active', version: 1,
      },
    { id: TEAM_2, name: TEAM_2_NAME, owner_id: w.other, status: 'active', version: 1 },
  ]);
  await db.seed('test_roles', BUILTIN_ROLES.map((r) => ({ ...r })));
  await seedCanon(db, 'global_config', [{ id: 14001, key: 'finance_approver_openid', value: w.owner }]);
  await seedPurposes(db);
  return { ...w };
}

async function setup() {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const ww = await seedFull(db);
  return { db, w: ww };
}

// ============ ① ADMIN：会话 / 特性开关 / 备份 ============
stest('SEC-1：admin.login 直登已移除（新端行为断言：调用 404 + loginQr/checkLoginQr 仍公开）', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  // 「某张表的某个键」。新端未注册的 action 由 dispatch 返回 404。
  await assert.rejects(
    () => call('admin.login', { username: 'boss', password: 'x' }, w.owner),
    (e) => e.code === 404,
    'admin.login 未在新端注册，调用应 404'
  );
  // 公开性（新端 ACTION_META auth:[]）：未登录调用 loginQr / checkLoginQr 不得 401。
  asActor('');
  const qr = await call('admin.loginQr', { device_id: 'dev-sec1' });
  assert.match(qr.code, /^[A-Z2-9]{8}$/, '未登录也应能取到登录码（loginQr 公开）');
  let checkCode = 0;
  try {
    await call('admin.checkLoginQr', { code: 'ZZZZZZZZ', device_id: 'dev-sec1' });
  } catch (e) {
    checkCode = e.code;
  }
  assert.notStrictEqual(checkCode, 401, '未登录调用 checkLoginQr 不应 401（该 action 公开）');
});

stest('admin.me owner 返回用户/店铺/权限', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const r = await call('admin.me', {}, w.owner);
  assert.ok(r.user && r.user.openid === w.owner, '应返回用户');
  assert.ok(Array.isArray(r.permissions), '应返回权限');
});

stest('admin.backupList staff 被拒(403)（需 owner 身份）', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.staff);
  await assert.rejects(
    () => call('admin.backupList', { team_id: TEAM_1 }, w.staff),
    (e) => e.code === 403,
    '店员查备份应 403'
  );
});

// backup.manage 双向：owner 正向 + manager 反向 403（seedFull 未给 manager 授 backup.manage；第四角色 supervisor 已退役，不再靠 supervisor urs 抑制兜底）
stest('backup.manage 收敛：admin.backupList owner 正向 ✅ / manager 被拒(403)', async () => {
  // owner 正向：空备份列表可读（结构完整）
  const dbOk = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const wOk = await seedFull(dbOk); asActor(wOk.owner);
  const r = await call('admin.backupList', {}, wOk.owner);
  assert.ok(Array.isArray(r.backups) && typeof r.total === 'number' && typeof r.page === 'number', 'owner 应读到备份列表结构');

  // manager 反向：seedFull 未给 manager 授 backup.manage → 403
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.manager);
  await assert.rejects(
    () => call('admin.backupList', {}, w.manager),
    (e) => e.code === 403,
    '店长查备份应 403（无 backup.manage）'
  );
});

// backup.manage 收敛：admin.exportAll 同卡点（平台级 requireAnyPerm，non-owner 无权）
stest('backup.manage 收敛：admin.exportAll owner 正向 ✅ / manager 被拒(403)', async () => {
  const dbOk = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const wOk = await seedFull(dbOk); asActor(wOk.owner);
  const r = await call('admin.exportAll', {}, wOk.owner);
  assert.ok(r.collections && typeof r.generated_at === 'string', 'owner 应导出全量集合');

  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.manager);
  await assert.rejects(
    () => call('admin.exportAll', {}, w.manager),
    (e) => e.code === 403,
    '店长导出应 403（无 backup.manage）'
  );
});

// ============ ② AUDIT：审计日志 ============
//  收尾 Q2 丙＋audit 挂点甲：`report.view` 权限点摘除，三枚 audit action 改
// auth:['user'] ＋ handler 内 owner 护栏 ⇒ 断言从「无 report.view 被拒」演进为「非老板被拒」。
stest('audit.list staff 非老板被拒(403)（owner 护栏）', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.staff);
  await assert.rejects(
    () => call('audit.list', { team_id: TEAM_1 }, w.staff),
    (e) => e.code === 403,
    '店员（非老板）查审计应 403'
  );
});

stest('audit.list owner 返回日志 + export 出 CSV', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  await seedCanon(db, 'audit_logs', [{
    id: 12001, team_id: TEAM_1, action: 'test.action', user_id: w.owner, result: 'success', created_at: '2026-08-17T00:00:00Z', object_type: 'x', object_id: 'y',
  }]);
  const r = await call('audit.list', { team_id: TEAM_1 }, w.owner);
  assert.ok(Array.isArray(r.logs) && r.logs.length >= 1, '应返回日志');
  assert.ok(typeof r.total === 'number' && typeof r.page === 'number', '应含分页字段');
  const ex = await call('audit.export', { team_id: TEAM_1 }, w.owner);
  assert.ok(typeof ex.csv === 'string' && ex.csv.length > 0, '应返回 CSV 文本');
  assert.ok(ex.count >= 1, '应统计行数');
});

// report.view 摘除后（Q2 丙）：manager 已非老板（fallback 亦清空），原「manager 持
// report.view 正向」用例随之作废——正向腿改由 owner 承担（见上一条），本段钉住 manager 反向。
stest('audit.list manager 非老板同样被拒(403)', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.manager);
  await assert.rejects(
    () => call('audit.list', { team_id: TEAM_1 }, w.manager),
    (e) => e.code === 403,
    '店长（非老板）查审计应 403（owner 护栏口径收紧）'
  );
});

// ============ ④ ADMIN（full-8 段）：QR 登录 / 登出 / 导入导出 / 归并 ============
stest('admin.loginQr 生成登录码落库', async () => {
  const { db } = await setup(); asActor(w.owner);
  const r = await call('admin.loginQr', { device_id: 'devX' }, w.owner);
  assert.ok(/^[A-Z0-9]{8}$/.test(r.code), '应为 8 位登录码');
  assert.strictEqual(r.qr_text, `SYT-LOGIN:${r.code}`);
  assert.ok((await db.all('test_admin_login_qrs')).find((x) => x.code === r.code && x.status === 'pending'), '登录码应落库且状态 pending');
});

stest('admin.loginQr 缺 device_id → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('admin.loginQr', {}, w.owner), (e) => e.code === 400, '缺 device_id 应 400');
});

stest('admin.checkLoginQr 轮询 pending 状态', async () => {
  const { db } = await setup(); asActor(w.owner);
  const qr = await call('admin.loginQr', { device_id: 'devX' }, w.owner);
  const r = await call('admin.checkLoginQr', { code: qr.code, device_id: 'devX' }, w.owner);
  assert.strictEqual(r.status, 'pending');
});

stest('admin.checkLoginQr 缺参数 → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('admin.checkLoginQr', {}, w.owner), (e) => e.code === 400, '缺参数应 400');
});

stest('admin.logout 返回 ok', async () => {
  await setup(); asActor(w.owner);
  const r = await call('admin.logout', { token: 'anytoken' }, w.owner);
  assert.strictEqual(r.ok, true);
});

stest('admin.exportAll owner 返回全量集合', async () => {
  const { db } = await setup(); asActor(w.owner);
  const r = await call('admin.exportAll', {}, w.owner);
  assert.ok(typeof r.collections === 'object', 'collections 应为对象');
  assert.ok(typeof r.generated_at === 'string', 'generated_at 应为字符串');
});

stest('admin.exportAll 店员 → 403', async () => {
  await setup(); asActor(w.staff);
  await assert.rejects(() => call('admin.exportAll', {}, w.staff), (e) => e.code === 403, '店员无权');
});

stest('admin.importData owner 导入 global_config 落库', async () => {
  const { db } = await setup(); asActor(w.owner);
  const KEY = 'import_probe_key' // fixture-allow: import_probe_key
  const TBL = 'test_global_config' // fixture-allow: test_global_config
  const r = await call('admin.importData', { collections: { global_config: [{ id: 8209, key: KEY, value: '导入值', updated_by: w.owner }] } }, w.owner);
  assert.strictEqual(r.ok, true);
  assert.strictEqual((await db.all(TBL)).find((x) => x.id === 8209).value, '导入值');
});

stest('admin.importData 店员 → 403', async () => {
  await setup(); asActor(w.staff);
  await assert.rejects(() => call('admin.importData', { collections: { global_config: [{ id: 8210, key: 'k' }] } }, w.staff), (e) => e.code === 403, '店员无权');
});

// ============ ④b ADMIN·userList（用户审计列表）============
// 全量用户列表（含未设置头像昵称者）：owner 正向（返回全部 users + profile_complete）+ staff/manager 403 反向
stest('admin.userList owner 正向：全量用户 + 资料完整度标记', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  // ⚠️ seedCanon = 整表替换：必须把 seedFull 的 5 个用户一并重播，否则 owner 被删、鉴权报 500
  // seedFull 里 owner 昵称「老板」（非占位）→ profile_complete=true；追加占位用户（昵称=微信用户）验证「未设置」审计标记
  await seedCanon(db, 'users', [
    { id: w.owner, status: 'active', nickname: '老板', primary_team_id: TEAM_1 },
    { id: w.manager, status: 'active', nickname: '店长', primary_team_id: TEAM_1 },
    { id: w.staff, status: 'active', nickname: '店员', primary_team_id: TEAM_1 },
    { id: w.other, status: 'active', nickname: '他店老板', primary_team_id: TEAM_2 },
    { id: 8888, nickname: '微信用户', status: 'active', openid: 'wx_placeholder_8888' }, // fixture-allow: wx_placeholder_8888  # openid 本就是字符串列（非主键 id）
  ]);
  const r = await call('admin.userList', {}, w.owner);
  assert.ok(Array.isArray(r.users) && typeof r.total === 'number', '应返回 users 数组 + total');
  const owner = r.users.find((u) => u.id === w.owner);
  assert.ok(owner, '列表应含 owner');
  assert.strictEqual(owner.profile_complete, true, 'owner 昵称真实 → profile_complete=true');
  const placeholder = r.users.find((u) => u.id === 8888);
  assert.ok(placeholder, '列表应含未设置资料的用户');
  assert.strictEqual(placeholder.profile_complete, false, '昵称=微信用户占位 → profile_complete=false');
  assert.strictEqual(placeholder.nickname, '微信用户', '占位用户应完整列出（审计含未设置者）');
});

stest('admin.userList 非 owner 被拒（staff/manager 403）', async () => {
  // staff 反向
  const dbS = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const wS = await seedFull(dbS); asActor(wS.staff);
  await assert.rejects(() => call('admin.userList', {}, wS.staff), (e) => e.code === 403, '店员无权看用户列表');
  // manager 反向（seedFull 未给 manager 授 admin 点，且无 owner 身份 → 403）
  const dbM = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const wM = await seedFull(dbM); asActor(wM.manager);
  await assert.rejects(() => call('admin.userList', {}, wM.manager), (e) => e.code === 403, '店长无权看用户列表');
});
