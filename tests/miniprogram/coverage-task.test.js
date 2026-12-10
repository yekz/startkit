// 全链路 E2E 覆盖 · 域「任务」（coverage-task，ARCH-01 按域重组 ）
// 收敛来源：coverage-full-2（TASK 段 14 stest，权威）；full-8 的任务段留后续批次收敛。
// 经新后端桥（AdonisJS）进程内直调，断言「正确业务结果」。
// 本文件 = task.* 的**权威契约层**（每 action 恰 1 个契约文件）；越权/错误码语义在此唯一验证。
// 运行：node --test tests/miniprogram/coverage-task.test.js
const { MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_6, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const test = require('node:test');
const { seedCanon, memberRecord } = require('./fixtures/canon-fixture');
const assert = require('node:assert');
const { resetDb, asActor, setupApp, call, stest } = require('./harness');
const { nextMonday, addDays } = require('./page-driven-helpers');

// 预置 RBAC 角色（含精确权限点）
const { BUILTIN_ROLES, ROLE_IDS } = require('./fixtures/builtin-roles');

/**
 * 席位映射（members.id）：persona（users.id）→ 其在某店的席位行主键。
 *
 * 【为什么要有这张表】业务人员列（`assignee_ids`／`assignee_id`／`creator_id`／
 * `submitted_by`）的取值域是 **members.id**，与 `users.id` **不同源**（身份域归一后的硬契约）。
 * 用例里凡是「指派谁／谁提交」都必须取这里的席位号；直接写 persona（users.id）会被服务端
 * 判成「存在非本店成员，无法指派」（实测 400）。
 */
const SEATS = {
  owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3,
  other: MEMBER_4, staffT2: MEMBER_6,
};

// 旧锚写死 /15，一过当天语义即退化（逾期/统计口径随真实时钟漂移）。
const D1 = nextMonday();   // 周一
const D2 = addDays(D1, 1); // 周二
const D3 = addDays(D1, 2); // 周三
const D4 = addDays(D1, 3); // 周四：任务截止时间主锚点

// 每测试体串行化（harness 共享全局状态）
/**
 * 本地世界种子（含 RBAC 表）：复用 seedWorld 的 openid/team-id 语义，
 * 额外补齐 test_roles / test_user_role_teams / test_global_config，使 RBAC 重路由可用。
 * 第四角色 supervisor 已退役（K10b）：manager 不额外持 supervisor 授权，只看自身内置角色与成员身份。
 */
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
  // 〔A〕三枚成员角色模板已恢复：manager 授 `role_builtin_manager`（含
  // task.manage／approval.view）、staff 授 `role_builtin_staff`（含 approval.view），
  // 与 actor 的成员身份一致。
  return { owner, manager, staff, other, seats: SEATS };
}

// 模块级世界常量 + setup helper（full-8 收敛段 stest 复用）
const w = { owner: OWNER, manager: MANAGER, staff: STAFF, other: OTHER, seats: SEATS };
async function setup() {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const ww = await seedFull(db);
  return { db, w: ww };
}

// 预置一个本店 active 清单（owner 角色），供清单类动作测试
async function seedList(db, owner, id = 8954) {
  await seedCanon(db, 'task_lists', [{
    id: id, team_id: TEAM_1, name: '清单A', icon: '📋',
    members: [{ user_id: owner, role: 'owner' }],
    custom_fields: [], created_by: w.seats.owner,
    created_at: '2026-01-01T00:00:00+08:00', updated_at: '2026-01-01T00:00:00+08:00',
    deleted: false, deleted_at: null,
  }]);
}

// ============ ① TASK：模板 ============
stest('task.template.upsert manager 创建 simple 模板', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.manager);
  const r = await call('task.template.upsert', { team_id: TEAM_1, name: '每日巡检', type: 'simple' }, w.manager);
  assert.ok(r.template_id, '应返回 template_id');
  assert.ok(!('ai_check' in r.template), 'D4：模板 DTO 不再下发 ai_check（核验改由 task_complete 挂载决定）');
});

stest('task.template.upsert staff 被拒(403)', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.staff);
  await assert.rejects(
    () => call('task.template.upsert', { team_id: TEAM_1, name: 'x', type: 'simple' }, w.staff),
    (e) => e.code === 403,
    '店员建模板应 403'
  );
});

stest('task.template.disable manager 停用模板', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.manager);
  const t = await call('task.template.upsert', { team_id: TEAM_1, name: '每日巡检', type: 'simple' }, w.manager);
  const r = await call('task.template.disable', { team_id: TEAM_1, template_id: t.template_id, enabled: false }, w.manager);
  assert.strictEqual(r.template_id, t.template_id);
  assert.strictEqual(r.enabled, false);
});

// ============ ② TASK：实例生命周期 ============
stest('task.create owner 创建手动任务 + detail 可见', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '整理货架', assignee_ids: [w.seats.owner], due_at: `${D4} 18:00:00` }, w.owner);
  assert.ok(c.instance_id, '应返回 instance_id');
  const d = await call('task.detail', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner);
  assert.strictEqual(d.instance.id, c.instance_id, '详情应命中该实例');
  assert.ok(Array.isArray(d.comments), '应返回 comments 数组');
});

stest('task.submit owner（本人为负责人）simple 任务直接 verified', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '整理货架', assignee_ids: [w.seats.owner], due_at: `${D4} 18:00:00` }, w.owner);
  const r = await call('task.submit', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner);
  assert.strictEqual(r.status, 'verified', 'simple 任务应直接通过');
  assert.ok(!('ai_check' in r), 'D4：submit 响应不再回 ai_check');
});

stest('task.submit 非负责人被拒(403)', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '整理货架', assignee_ids: [w.seats.staff], due_at: `${D4} 18:00:00` }, w.owner);
  asActor(w.owner);
  await assert.rejects(
    () => call('task.submit', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner),
    (e) => e.code === 403,
    '非负责人提交应 403'
  );
});

stest('task.list owner 返回分页结构', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  await call('task.create', { team_id: TEAM_1, name: '整理货架', assignee_ids: [w.seats.owner], due_at: `${D4} 18:00:00` }, w.owner);
  const r = await call('task.list', { team_id: TEAM_1 }, w.owner);
  assert.ok(Array.isArray(r.instances) && r.total >= 1, '应至少一条实例');
  assert.ok(typeof r.overdue_count === 'number' && typeof r.page === 'number', '应含分页与 overdue 字段');
});

stest('task.manualVerify manager 人工通过 → verified（verify_history 追加）', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '拍照核验', assignee_ids: [w.seats.staff], due_at: `${D4} 18:00:00` }, w.owner);
  asActor(w.manager);
  const r = await call('task.manualVerify', { team_id: TEAM_1, instance_id: c.instance_id, passed: true }, w.manager);
  assert.strictEqual(r.status, 'verified', '人工通过应 verified');
  // 核验历史应追加一条「人工核验通过」（新增：详情页独立块数据源）
  const inst = (await db.all('test_task_instances')).find((t) => t.id === c.instance_id);
  assert.ok(Array.isArray(inst.verify_history) && inst.verify_history.length === 1, '应追加 1 条核验历史');
  assert.strictEqual(inst.verify_history[0].status, 'verified', '历史记录应为 verified');
  assert.strictEqual(inst.verify_history[0].manual, true, '历史应标记人工核验');
});

stest('task.manualVerify manager 人工驳回 → rejected（verify_history 追加）', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '拍照核验', assignee_ids: [w.seats.staff], due_at: `${D4} 18:00:00` }, w.owner);
  asActor(w.manager);
  const r = await call('task.manualVerify', { team_id: TEAM_1, instance_id: c.instance_id, passed: false, note: '照片不合格' }, w.manager);
  assert.strictEqual(r.status, 'rejected', '人工驳回应 rejected');
  // 驳回历史应记录（含备注）— 详情页「核验历史」块数据源
  const inst = (await db.all('test_task_instances')).find((t) => t.id === c.instance_id);
  assert.ok(Array.isArray(inst.verify_history) && inst.verify_history.length === 1, '驳回应追加 1 条核验历史');
  assert.strictEqual(inst.verify_history[0].status, 'rejected', '历史记录应为 rejected');
  assert.strictEqual(inst.verify_history[0].manual, true, '历史应标记人工核验');
  assert.ok(inst.verify_history[0].note.includes('照片不合格'), '历史应含备注');
});

stest('task.escalate.handle manager forceDone → verified', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '升级任务', assignee_ids: [w.seats.staff], due_at: `${D4} 18:00:00` }, w.owner);
  asActor(w.manager);
  const r = await call('task.escalate.handle', { team_id: TEAM_1, instance_id: c.instance_id, action: 'forceDone' }, w.manager);
  assert.strictEqual(r.status, 'verified', '强制完成应 verified');
});

stest('task.complete owner 完成（或签）→ verified', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '完成项', assignee_ids: [w.seats.owner], due_at: `${D4} 18:00:00` }, w.owner);
  const r = await call('task.complete', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner);
  assert.strictEqual(r.status, 'verified', '或签完成应 verified');
  assert.strictEqual(r.completed, true);
});

stest('task.assignee.add owner 增负责人 + commentAdd + del', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '协作任务', assignee_ids: [w.seats.owner], due_at: `${D4} 18:00:00` }, w.owner);
  const add = await call('task.assignee.add', { team_id: TEAM_1, instance_id: c.instance_id, user_id: w.seats.manager }, w.owner);
  assert.ok(add.assignee_ids.includes(w.seats.manager), 'manager 应被加入负责人');
  const cm = await call('task.comment.add', { team_id: TEAM_1, instance_id: c.instance_id, content: '进度如何' }, w.owner);
  assert.ok(cm.comment_id, '应返回 comment_id');
  const del = await call('task.delete', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner);
  assert.strictEqual(del.deleted, true);
  const rec = (await db.all('test_task_instances')).find((x) => x.id === c.instance_id);
  assert.strictEqual(rec.deleted, true, '删除应软删');
});

// ── task.batchClose：管理端多选关闭（方案 D1，closed 终态）──
stest('task.batchClose owner 批量关闭 pending → closed（closed_at/closed_by/原因落库）', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c1 = await call('task.create', { team_id: TEAM_1, name: '待关闭A', assignee_ids: [w.seats.staff], due_at: `${D4} 18:00:00` }, w.owner);
  const c2 = await call('task.create', { team_id: TEAM_1, name: '待关闭B', assignee_ids: [w.seats.staff], due_at: `${D4} 18:00:00` }, w.owner);
  const r = await call('task.batchClose', { team_id: TEAM_1, instance_ids: [c1.instance_id, c2.instance_id], note: '模板重复生成' }, w.owner);
  assert.strictEqual(r.closed, 2, '应关闭 2 条');
  assert.strictEqual(r.skipped.length, 0, '可关闭态不应有 skipped');
  const rec = (await db.all('test_task_instances')).find((t) => t.id === c1.instance_id);
  assert.strictEqual(rec.status, 'closed', '状态应为 closed 终态');
  assert.ok(rec.closed_at, '应落 closed_at');
  assert.strictEqual(Number(rec.closed_by), Number(w.seats.owner), '应落 closed_by（席位域）');
  assert.strictEqual(rec.note, '模板重复生成', '关闭原因写入 note');
});

stest('task.batchClose staff 被拒(403)', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '待关闭', assignee_ids: [w.seats.staff], due_at: `${D4} 18:00:00` }, w.owner);
  asActor(w.staff);
  await assert.rejects(
    () => call('task.batchClose', { team_id: TEAM_1, instance_ids: [c.instance_id] }, w.staff),
    (e) => e.code === 403,
    '店员无 schedule.manage → 关闭应 403'
  );
});

// ============ ③ TASK：清单 / 统计 ============
stest('task.list.create + task.list.list manager 创建清单并列出', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.manager);
  const c = await call('task.list.create', { team_id: TEAM_1, name: '开业清单', members: [{ user_id: w.seats.manager, role: 'editor' }] }, w.manager);
  assert.ok(c.list_id, '应返回 list_id');
  const r = await call('task.list.list', { team_id: TEAM_1 }, w.manager);
  assert.ok(r.lists.some((l) => l.id === c.list_id), '清单应出现在列表');
});

stest('task.stats manager 统计当日完成率', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.manager);
  await seedCanon(db, 'task_instances', [{
    id: 5001, team_id: TEAM_1, template_id: null, name: '统计项', target: 'fixed',
    assignee_id: null, assignee_ids: [], status: 'verified', reject_count: 0,
    due_at: D3, completed_at: `${D3} 10:00:00`, completed_by: [], deleted: false,
    creator_id: w.seats.manager, created_at: D2, updated_at: D3,
  }]);
  const r = await call('task.stats', { team_id: TEAM_1, date: D3 }, w.manager);
  assert.strictEqual(r.total, 1);
  assert.strictEqual(r.verified, 1);
  assert.strictEqual(r.complete_rate, 100, '完成率应为 100');
});

// ============ ④ TASK（coverage-full-8 收敛段） ============
// ==================== task.template.list ====================
stest('task.template.list owner 按店返回模板（落 test_task_templates）', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedCanon(db, 'task_templates', [{
    id: 5101, team_id: TEAM_1, name: '模板A', scope: 'store', enabled: true, type: 'simple',
  }]);
  const r = await call('task.template.list', { team_id: TEAM_1 }, w.owner);
  assert.ok(Array.isArray(r.templates), 'templates 应为数组');
  assert.ok(r.templates.find((t) => t.id === 5101), '应返回已播种模板');
});

stest('task.template.list 店员无 team_id → requireAnyOwner 403', async () => {
  await setup(); asActor(w.staff);
  await assert.rejects(() => call('task.template.list', {}, w.staff), (e) => e.code === 403, '无店员无权管模板');
});

// ==================== task.today ====================
stest('task.today owner 返回今日待办形状 + 命中本人任务', async () => {
  const { db } = await setup(); asActor(w.owner);
  const first = await call('task.today', { team_id: TEAM_1 }, w.owner);
  assert.ok(typeof first.date === 'string', '日期应为字符串');
  assert.ok(Array.isArray(first.today_list), '今日列表应为数组');
  assert.strictEqual(typeof first.overdue_count, 'number');
  // 建一个指派给 owner、due_at 为今天的任务（MySQL DATETIME 格式：空格分隔无时区）
  const r = await call('task.create', {
    team_id: TEAM_1, name: '今日任务', due_at: `${first.date} 18:00:00`, assignee_ids: [w.seats.owner],
  }, w.owner);
  const again = await call('task.today', { team_id: TEAM_1 }, w.owner);
  assert.ok(again.today_list.find((t) => t.id === r.instance_id), '本人任务应出现在今日列表');
});

// ==================== task.escalate.list ====================
stest('task.escalate.list owner 返回升级任务（落 test_task_instances）', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedCanon(db, 'task_instances', [{
    id: 5002, team_id: TEAM_1, status: 'escalated', name: '升级任务',
    assignee_ids: [], creator_id: w.seats.owner, due_at: `${D3} 18:00:00`,
    target: 'fixed', completed_at: null, completed_by: [], deleted: false,
    escalated_at: '2026-08-17T12:00:00+08:00',
  }]);
  const r = await call('task.escalate.list', { team_id: TEAM_1 }, w.owner);
  assert.ok(Array.isArray(r.escalated), '应返回升级任务数组');
  assert.ok(r.escalated.find((t) => t.id === 5002), '应返回升级任务');
});

stest('task.escalate.list 店员无 schedule.manage → 403', async () => {
  await setup(); asActor(w.staff);
  await assert.rejects(() => call('task.escalate.list', { team_id: TEAM_1 }, w.staff), (e) => e.code === 403, '店员无权');
});

// ==================== task.detail ====================
stest('task.detail owner 查看自建任务返回 instance', async () => {
  const { db } = await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '明细任务' }, w.owner);
  const r = await call('task.detail', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner);
  assert.strictEqual(r.instance.id, c.instance_id);
  assert.ok(Array.isArray(r.comments), '任务详情应返回 comments 数组');
});

stest('task.detail 店员查看他人任务 → 403', async () => {
  await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '他人任务' }, w.owner);
  asActor(w.staff);
  await assert.rejects(() => call('task.detail', { team_id: TEAM_1, instance_id: c.instance_id }, w.staff), (e) => e.code === 403, '店员不可见他人任务');
});

stest('task.detail 不存在实例 → 404', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.detail', { team_id: TEAM_1, instance_id: 'nope' }, w.owner), (e) => e.code === 404, '不存在应 404');
});

stest('task.detail 缺 instance_id → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.detail', { team_id: TEAM_1 }, w.owner), (e) => e.code === 400, '缺 ID 应 400');
});

// ==================== task.create ====================
stest('task.create owner 创建任务落库 test_task_instances', async () => {
  const { db } = await setup(); asActor(w.owner);
  const r = await call('task.create', { team_id: TEAM_1, name: '新建任务', assignee_ids: [w.seats.staff] }, w.owner);
  assert.ok(r.instance_id, '应返回 instance_id');
  const rec = (await db.all('test_task_instances')).find((x) => x.id === r.instance_id);
  assert.ok(rec && rec.name === '新建任务', '新建任务应落库且名称正确');
  assert.deepStrictEqual(rec.assignee_ids, [w.seats.staff]);
});

stest('task.create 缺名称 → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.create', { team_id: TEAM_1 }, w.owner), (e) => e.code === 400, '缺名称应 400');
});

// ==================== task.update ====================
stest('task.update owner 改名落库', async () => {
  const { db } = await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '旧名' }, w.owner);
  const r = await call('task.update', { team_id: TEAM_1, instance_id: c.instance_id, name: '新名' }, w.owner);
  assert.strictEqual(r.instance.name, '新名');
  assert.strictEqual((await db.all('test_task_instances')).find((x) => x.id === c.instance_id).name, '新名');
});

stest('task.update 店员改他人任务 → 403', async () => {
  await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '他人任务' }, w.owner);
  asActor(w.staff);
  await assert.rejects(() => call('task.update', { team_id: TEAM_1, instance_id: c.instance_id, name: 'x' }, w.staff), (e) => e.code === 403, '店员不可改');
});

stest('task.update 不存在实例 → 404', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.update', { team_id: TEAM_1, instance_id: 'nope', name: 'x' }, w.owner), (e) => e.code === 404, '不存在应 404');
});

// ==================== task.restart ====================
stest('task.restart owner 重置为 pending', async () => {
  const { db } = await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '重启任务' }, w.owner);
  const r = await call('task.restart', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner);
  assert.strictEqual(r.status, 'pending');
  assert.strictEqual((await db.all('test_task_instances')).find((x) => x.id === c.instance_id).completed_at, null);
});

stest('task.restart 店员操作他人任务 → 403', async () => {
  await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '他人任务' }, w.owner);
  asActor(w.staff);
  await assert.rejects(() => call('task.restart', { team_id: TEAM_1, instance_id: c.instance_id }, w.staff), (e) => e.code === 403, '店员不可重启');
});

// ==================== task.delete ====================
stest('task.delete owner 软删（deleted=true）', async () => {
  const { db } = await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '删除任务' }, w.owner);
  const r = await call('task.delete', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner);
  assert.strictEqual(r.deleted, true);
  assert.strictEqual((await db.all('test_task_instances')).find((x) => x.id === c.instance_id).deleted, true);
});

stest('task.delete 店员删他人任务 → 403', async () => {
  await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '他人任务' }, w.owner);
  asActor(w.staff);
  await assert.rejects(() => call('task.delete', { team_id: TEAM_1, instance_id: c.instance_id }, w.staff), (e) => e.code === 403, '店员不可删');
});

// ==================== task.assignee.remove ====================
stest('task.assignee.remove owner 移除负责人', async () => {
  const { db } = await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '移除负责人', assignee_ids: [w.seats.staff] }, w.owner);
  const r = await call('task.assignee.remove', { team_id: TEAM_1, instance_id: c.instance_id, user_id: w.seats.staff }, w.owner);
  assert.ok(!r.assignee_ids.includes(w.seats.staff), '移除后 assignee 不应包含 staff');
});

stest('task.assignee.remove 缺 user_id → 400', async () => {
  await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '任务' }, w.owner);
  await assert.rejects(() => call('task.assignee.remove', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner), (e) => e.code === 400, '缺 user_id 应 400');
});

stest('task.assignee.remove 不存在实例 → 404', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.assignee.remove', { team_id: TEAM_1, instance_id: 'nope', user_id: w.staff }, w.owner), (e) => e.code === 404, '不存在应 404');
});

stest('task.assignee.remove 店员改他人任务 → 403', async () => {
  await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '他人任务' }, w.owner);
  asActor(w.staff);
  await assert.rejects(() => call('task.assignee.remove', { team_id: TEAM_1, instance_id: c.instance_id, user_id: w.staff }, w.staff), (e) => e.code === 403, '店员无权');
});

// `ACTION_META` 摘除），靶＝被删对象且**无等价面**（不存在「关注人」这个产品概念了）。
// ⚠️ 不是静默删测试——这 5 例守的行为分两类，处置逐类有据：
//      同位置语义由 `task.assignee.add`／`task.assignee.remove` 的 `r.assignee_ids` 出网腿承载；
//   ② 缺参 400／不存在 404／店员改他人任务 403：三道闸都在 `mutateMembers` 的 `field` 分支
//      **之前**（`err.badRequest('缺少用户 ID')`／`notFound`／`canManageInstance`），与 field 无关
//      ⇒ 由 `task.assignee.remove` 那三例同形承载，不另补 `task.assignee.add` 的镜像例
//      （补了＝同一行代码两个用例名，属于「用例数换覆盖感」）；
//   Japa 侧同形态判据另有 `server/tests/task_json_rmw_collision.spec.ts` ⑤／⑥（409 面值换靶档）。

// ==================== task.comment.list ====================
stest('task.comment.list 返回任务评论', async () => {
  const { db } = await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '评论任务' }, w.owner);
  await call('task.comment.add', { team_id: TEAM_1, instance_id: c.instance_id, content: '评论1' }, w.owner);
  const r = await call('task.comment.list', { team_id: TEAM_1, instance_id: c.instance_id }, w.owner);
  assert.ok(Array.isArray(r.comments), '评论列表应为数组');
  assert.strictEqual(r.comments.length, 1, '应有 1 条评论');
});

stest('task.comment.list 缺 instance_id → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.comment.list', { team_id: TEAM_1 }, w.owner), (e) => e.code === 400, '缺 ID 应 400');
});

stest('task.comment.list 不存在实例 → 404', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.comment.list', { team_id: TEAM_1, instance_id: 'nope' }, w.owner), (e) => e.code === 404, '不存在应 404');
});

stest('task.comment.list 店员看他人任务 → 403', async () => {
  await setup(); asActor(w.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '他人任务' }, w.owner);
  asActor(w.staff);
  await assert.rejects(() => call('task.comment.list', { team_id: TEAM_1, instance_id: c.instance_id }, w.staff), (e) => e.code === 403, '店员不可见');
});

// ==================== task.list.update ====================
stest('task.list.update owner 重命名清单', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedList(db, w.seats.owner);
  const r = await call('task.list.update', { team_id: TEAM_1, list_id: 8954, name: '清单B' }, w.owner);
  assert.strictEqual(r.list.name, '清单B');
});

stest('task.list.update 店员非成员 → 403', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedList(db, w.seats.owner);
  asActor(w.staff);
  await assert.rejects(() => call('task.list.update', { team_id: TEAM_1, list_id: 8954, name: 'x' }, w.staff), (e) => e.code === 403, '店员无权');
});

// ==================== task.list.delete ====================
stest('task.list.delete owner 软删清单', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedList(db, w.seats.owner);
  const r = await call('task.list.delete', { team_id: TEAM_1, list_id: 8954 }, w.owner);
  assert.strictEqual(r.deleted, true);
  assert.strictEqual((await db.all('test_task_lists')).find((x) => x.id === 8954).deleted, true);
});

stest('task.list.delete 不存在清单 → 404', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.list.delete', { team_id: TEAM_1, list_id: 'nope' }, w.owner), (e) => e.code === 404, '不存在应 404');
});

// ==================== task.list.customField.upsert ====================
stest('task.list.customField.upsert owner 新增字段', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedList(db, w.seats.owner);
  const r = await call('task.list.customField.upsert', { team_id: TEAM_1, list_id: 8954, key: 'cf1', type: 'text' }, w.owner);
  assert.ok(r.custom_fields.find((f) => f.key === 'cf1' && f.type === 'text'), '自定义字段 cf1 应存在且类型为 text');
});

stest('task.list.customField.upsert 缺 key → 400', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedList(db, w.seats.owner);
  await assert.rejects(() => call('task.list.customField.upsert', { team_id: TEAM_1, list_id: 8954, type: 'text' }, w.owner), (e) => e.code === 400, '缺 key 应 400');
});

stest('task.list.customField.upsert 店员 → 403', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedList(db, w.seats.owner);
  asActor(w.staff);
  await assert.rejects(() => call('task.list.customField.upsert', { team_id: TEAM_1, list_id: 8954, key: 'cf1', type: 'text' }, w.staff), (e) => e.code === 403, '店员无权');
});

// ==================== task.list.tasks ====================
stest('task.list.tasks 返回清单内任务', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedList(db, w.seats.owner);
  const c = await call('task.create', { team_id: TEAM_1, name: '清单任务', task_list_id: 8954 }, w.owner);
  const r = await call('task.list.tasks', { team_id: TEAM_1, list_id: 8954 }, w.owner);
  assert.ok(Array.isArray(r.instances), '清单任务应返回 instances 数组');
  assert.strictEqual(r.total, 1);
  assert.ok(r.instances.find((t) => t.id === c.instance_id), 'instances 应包含新建任务');
});

stest('task.list.tasks 不存在清单 → 404', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('task.list.tasks', { team_id: TEAM_1, list_id: 'nope' }, w.owner), (e) => e.code === 404, '不存在应 404');
});
