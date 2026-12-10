// 全链路 E2E 覆盖 · 域「角色与授权」（coverage-role，ARCH-01 按域重组 ）
// 收敛来源：coverage-full-2（ROLE 段 5 stest + USER-ROLE 段 3 stest，权威）
// 经新后端桥（AdonisJS）进程内直调，断言「正确业务结果」。
// 本文件 = role.* / userRole.* 的**权威契约层**（每 action 恰 1 个契约文件）；越权/错误码语义在此唯一验证。
// 运行：node --test tests/miniprogram/coverage-role.test.js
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

// 每测试体串行化（harness 共享全局状态）
/**
 * 本地世界种子（含 RBAC 表）：复用 seedWorld 的 openid/team-id 语义，
 * 额外补齐 test_roles / test_user_role_teams / test_global_config，使 RBAC 重路由可用。
 * 第四角色 supervisor 已退役（K10b）：manager 只持自身内置角色（role_builtin_manager），
 * 不再以 supervisor urs 抑制兜底权限这条旧路径造断言。
 */
async function seedFull(db) {
  const owner = OWNER, manager = MANAGER, staff = STAFF, other = OTHER;
  // openid 必须写：桥的 resolveActor 靠 users.openid → members.openid 换席；缺值则
  // auth_user 停在 Users 行，personMemberRows(persona id) 会误撞同号的别人席位（403 假红）。
  await seedCanon(db, 'users', [
    { id: owner, openid: String(owner), status: 'active', nickname: '老板', primary_team_id: TEAM_1 },
    { id: manager, openid: String(manager), status: 'active', nickname: '店长', primary_team_id: TEAM_1 },
    { id: staff, openid: String(staff), status: 'active', nickname: '店员', primary_team_id: TEAM_1 },
    { id: other, openid: String(other), status: 'active', nickname: '他店老板', primary_team_id: TEAM_2 },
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

// ============ ① ROLE：角色库 ============
stest('role.list owner 返回租户档内置角色 + grant_count', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const r = await call('role.list', {}, w.owner);
  assert.ok(Array.isArray(r.roles) && r.roles.length === 3,
    '租户会话只应看到租户档 3 枚（老板/店长/店员）；平台与 C 端档按 scope 隔离，实得 ' + (r.roles && r.roles.length));
  assert.deepEqual(r.roles.map((x) => x.name).sort(), ['店长', '店员', '老板'].sort(), '租户档角色名漂移');
  // 权限点断言层：保留面必须包含审批查看点（SSOT S1 四层覆盖的 ④ 层证据）
  assert.ok(r.roles.some((x) => Array.isArray(x.permissions) && x.permissions.includes('approval.view')),
    '内置角色授权应含 approval.view');
  assert.ok(r.roles.some((x) => Array.isArray(x.permissions) && x.permissions.includes('task.manage')),
    '内置角色授权应含 task.manage');
  // 成员邀请码透出闸＝member.manage（老板内置角色持有；读侧判据见 TeamMembersController 的按店门控）
  assert.ok(r.roles.some((x) => x.name === '老板' && x.permissions.includes('member.manage')),
    '老板内置角色应含 member.manage');
  assert.ok(r.roles.every((x) => typeof x.grant_count === 'number'), '每个角色应带 grant_count');
});

// 角色模板的分层权限点登记（权限点真值单源 canon.d/data.rbac.yaml → gen_rbac_js 产物）。
// 本用例钉两件事：平台档持满平台层点、C 端档持本人范围点；租户三档一律不越层持点。
stest('角色模板分层：平台档／C 端档点位正确，租户库不越层', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const r = await call('role.list', {}, w.owner);
  const byCanon = (canonId) => BUILTIN_ROLES.find((x) => x.canon_id === canonId);

  const platformRole = byCanon('role_builtin_platform_admin');
  assert.ok(platformRole.permissions.includes('platform.tenant.manage'), '系统管理员模板应含 platform.tenant.manage');
  assert.ok(platformRole.permissions.includes('platform.account.manage'), '系统管理员模板应含 platform.account.manage');
  assert.ok(platformRole.permissions.includes('platform.config.manage'), '系统管理员模板应含 platform.config.manage');
  assert.ok(platformRole.permissions.includes('platform.audit.view'), '系统管理员模板应含 platform.audit.view');
  assert.ok(platformRole.permissions.includes('platform.impersonate'), '系统管理员模板应含 platform.impersonate');

  const endUserRole = byCanon('role_builtin_end_user');
  assert.ok(endUserRole.permissions.includes('user.profile'), '注册用户模板应含 user.profile');

  for (const tenantCanonId of ['role_builtin_owner', 'role_builtin_manager', 'role_builtin_staff']) {
    const tenantRole = byCanon(tenantCanonId);
    assert.ok(tenantRole.permissions.every((p) => !p.startsWith('platform.') && !p.startsWith('user.')),
      '租户档角色的权限点不应越层（平台层与 C 端点不授租户档）');
  }

  // 库侧回读：租户会话只回租户档，且任何一枚都不越层持平台点／C 端点
  assert.ok(r.roles.every((x) => Array.isArray(x.permissions)
    && x.permissions.every((perm) => !perm.startsWith('platform.') && !perm.startsWith('user.'))),
    '租户角色库回读不应出现 platform.* 或 user.* 权限点');
});

stest('role.create owner 创建自定义角色 + update + delete', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('role.create', { name: '测试角色', permissions: ['team.view'] }, w.owner);
  assert.ok(c.role_id, '应返回 role_id');
  const upd = await call('role.update', { role_id: c.role_id, name: '测试角色2', version: 1 }, w.owner);
  assert.strictEqual(upd.role_id, c.role_id);
  const del = await call('role.delete', { role_id: c.role_id }, w.owner);
  assert.strictEqual(del.role_id, c.role_id);
  assert.ok(!(await db.all('test_roles')).some((x) => x.id === c.role_id), '删除后不应存在');
});

stest('role.update 乐观锁版本不符 → 409', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('role.create', { name: '锁测试', permissions: ['team.view'] }, w.owner);
  await assert.rejects(
    () => call('role.update', { role_id: c.role_id, name: '改名', version: 99 }, w.owner),
    (e) => e.code === 409,
    '版本不符应 409'
  );
});

stest('role.list staff 被拒(403)', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.staff);
  await assert.rejects(
    () => call('role.list', {}, w.staff),
    (e) => e.code === 403,
    '店员看角色应 403'
  );
});

// role.manage 双向：owner 正向（role.create/update/delete 已覆盖）+ manager 反向 403
// （seedFull 未给 manager 授 role.manage → 必 403）
stest('role.manage 收敛：role.create manager 被拒(403)', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.manager);
  await assert.rejects(
    () => call('role.create', { name: '店长自建角色', permissions: ['team.view'] }, w.manager),
    (e) => e.code === 403,
    '店长建角色应 403（无 role.manage）'
  );
  assert.ok(!(await db.all('test_roles')).some((r) => r.name === '店长自建角色'), 'manager 不应写入角色');
});

// ============ ② USER-ROLE：授权 ============
// 〔A〕三枚成员角色模板已恢复（owner 才是老板；manager/staff 各自职能点），
// 故授权用例改以 owner 角色为样本；授权/回收机制的语义（upsert + 可查可销）不变。
// 身份域归一后，grant/revoke 的语义＝**改/清席位行的 role_id**（`UserRoleController.ts:92-99`），
// 而非新增一条授权记录。故目标席位若已持该角色 → changed=0 → 404「无可授权的在册成员」。
// 用例改授一个目标当前**不持有**的角色（manager 席位 → staff 角色），语义仍是「可授可销」。
stest('userRole.grant owner 授权内置角色 → byUser 可见', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const g = await call('userRole.grant', { user_id: w.seats.manager, role_id: ROLE_IDS.role_builtin_staff, team_ids: [TEAM_1] }, w.owner);
  assert.ok(g.grant_id, '应返回 grant_id');
  const r = await call('userRole.byUser', { user_id: w.seats.manager }, w.owner);
  assert.ok(r.grants.some((x) => x.role_id === ROLE_IDS.role_builtin_staff), '应查到本次授权');
});

stest('userRole.revoke owner 回收授权', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  await call('userRole.grant', { user_id: w.seats.manager, role_id: ROLE_IDS.role_builtin_staff, team_ids: [TEAM_1] }, w.owner);
  const r = await call('userRole.revoke', { user_id: w.seats.manager, role_id: ROLE_IDS.role_builtin_staff }, w.owner);
  assert.ok(r.revoked, '应返回被回收记录 id');
  const after = await call('userRole.byUser', { user_id: w.seats.manager }, w.owner);
  assert.ok(!after.grants.some((x) => x.role_id === ROLE_IDS.role_builtin_staff), '回收后不应查到');
});

stest('userRole.byUser staff 被拒(403)', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.staff);
  await assert.rejects(
    () => call('userRole.byUser', { user_id: w.seats.manager }, w.staff),
    (e) => e.code === 403,
    '店员查授权应 403'
  );
});
