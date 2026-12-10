// AI 全局聚合：
//   老板主店空（primary_team_id=null）→ ai.ask 空店不再 400，按 resolveAiScope **可见店集**聚合上下文；
//      现口径见 server/app/auth/ai-scope.ts 头注）。
//   会话 conversationList/Detail/Delete 空店 → 全局归并（team_id='' 会话 + 全部可见店会话）。
// 职责分层（避免依赖 QWEN_API_KEY / 外部网络）：
//   - 聚合上下文（buildDomainContext / collectEntities / resolveAiScope）直接 require routes/ai 断言
//   - 会话归并与入口放行（conversationList/Detail/Delete、ai.ask 无 Key fallback）走 call() 全链路
// 无 Key 时 ai.ask 在聚合之前就 fallback，故聚合正确性由 buildDomainContext/collectEntities 直接覆盖；
// 「空店不再 400」由 ask 全链路无 Key fallback 断言。
delete process.env.QWEN_API_KEY;

const { BASE_TENANT_NAME, MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_5, MEMBER_6, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const test = require('node:test');
const assert = require('node:assert');
const { compile, resetDb, asActor, setupApp, call, withLock, seedCanon, makeRecord, memberRecord, flush, clearAiKey } = require('./harness');
const { stest } = require('./harness');
const { BUILTIN_ROLES, ROLE_IDS } = require('./fixtures/builtin-roles');

// 席位映射（members.id）：persona（users.id）→ 其在某店的席位行主键。
// 业务人员列取值域＝members.id，与 users.id 不同源；用例里「指派谁」一律取这里的席位号。
// ⚠️ 本文件席位编号与标准世界不同（见 seedGlobal：staff 在 TEAM_2 的席位是 MEMBER_5）。
const SEATS = {
  owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3,
  other: MEMBER_4, staffT2: MEMBER_5, ownerTeam3: MEMBER_6,
};

// ask-context / ai-shared，与旧 routes/ai / lib/auth 的 A 类桥接等价），断言按新编号
// id 格式适配。
let _NEW_AI = null;
async function aiNew() {
  if (_NEW_AI) return _NEW_AI;
  const { pathToFileURL } = require('node:url');
  const path = require('node:path');
  const base = path.resolve(__dirname, '..', '..', 'server', 'app');
  const [aiScope, askCtx, aiShared] = await Promise.all([
    import(pathToFileURL(path.join(base, 'auth', 'ai-scope.ts')).href),
    import(pathToFileURL(path.join(base, 'services', 'ask-context.ts')).href),
    import(pathToFileURL(path.join(base, 'services', 'ai-shared.ts')).href),
  ]);
  _NEW_AI = { aiScope, askCtx, aiShared };
  return _NEW_AI;
}
function newAiCtx(w) {
  // 新侧 resolveAiScope/buildDomainContext 只读 ctx.auth_user.id / ctx.state（缓存挂点）
  return { state: {}, auth_user: { id: w.owner } };
}

const w = { owner: OWNER, manager: MANAGER, staff: STAFF, other: OTHER, seats: SEATS };

// 自定义世界：老板主店空（全局聚合触发条件）+ 名下两家可见店（st_1 / st_102），
// manager 在 st_1、staff 双店、other  owns st_2（**老板对 st_2 无任何可见行 → 不得进作用域**）
const TEAM_OWN_2 = 102;
async function seedGlobal(db) {
  await seedCanon(db, 'users', [
    makeRecord('users', { id: w.owner, status: 'active', nickname: '老板', primary_team_id: null }),
    makeRecord('users', { id: w.manager, status: 'active', nickname: '店长', primary_team_id: TEAM_1 }),
    makeRecord('users', { id: w.staff, status: 'active', nickname: '店员', primary_team_id: TEAM_1 }),
    makeRecord('users', { id: w.other, status: 'active', nickname: '他店老板', primary_team_id: TEAM_2 }),
  ]);
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: w.owner, role: 'owner', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: w.manager, role: 'manager', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_3, team_id: TEAM_1, user_id: w.staff, role: 'staff', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: w.other, role: 'owner', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_5, team_id: TEAM_2, user_id: w.staff, role: 'staff', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_6, team_id: TEAM_OWN_2, user_id: w.owner, role: 'owner', status: 'active' })),
  ]);
  await seedCanon(db, 'teams', [
    makeRecord('teams', {
      id: TEAM_1, name: TEAM_1_NAME, owner_id: w.owner, status: 'active', version: 1,
      }),
    makeRecord('teams', { id: TEAM_2, name: TEAM_2_NAME, owner_id: w.other, status: 'active', version: 1 }),
    makeRecord('teams', { id: TEAM_OWN_2, name: BASE_TENANT_NAME + ' 3', owner_id: w.owner, status: 'active', version: 1 }),
    makeRecord('teams', { id: 101, name: '已删店', owner_id: w.owner, status: 'deleted', version: 1 }),
  ]);
  await db.seed('test_roles', BUILTIN_ROLES.map((r) => ({ ...r })));
  await seedCanon(db, 'global_config', [{ id: 14001, key: 'finance_approver_openid', value: w.owner }]);
  return { db, w };
}

stest('resolveAiScope：老板主店空 → 仅自己可见的 active 店（他店与已删店均剔除）', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: '' });
  await seedGlobal(db);
  asActor(w.owner);
  const { aiScope } = await aiNew();
  const list = await aiScope.resolveAiScope(newAiCtx(w));
  assert.ok(list.includes(TEAM_1), '应含 st_1');
  assert.ok(list.includes(TEAM_OWN_2), '老板名下第二家可见店应进作用域');
  assert.ok(!list.includes(TEAM_2), '他店（老板无任何可见行）不得进作用域——空集 fail-closed，不回退全平台店集');
  assert.ok(!list.includes(101), '已删店不得进 AI 作用域');
});

// ---------- ④ conversationList：空店 → 全局归并（全局会话 + 全部可见店会话） ----------
stest('conversationList：老板空店 → 全局归并（含 team_id="" 会话 + 跨店会话）', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: '' });
  await seedGlobal(db);
  asActor(w.owner);
  await seedCanon(db, 'ai_conversations', [
    { id: 10001, team_id: null, user_id: w.seats.owner, title: '全局会话', created_at: '2026-08-25T10:00:00+08:00', updated_at: '2026-08-25T10:00:00+08:00' },
    { id: 10002, team_id: TEAM_1, user_id: w.seats.owner, title: '一店会话', created_at: '2026-08-25T09:00:00+08:00', updated_at: '2026-08-25T09:00:00+08:00' },
    { id: 10003, team_id: TEAM_2, user_id: w.seats.owner, title: '跨店会话', created_at: '2026-08-25T08:00:00+08:00', updated_at: '2026-08-25T08:00:00+08:00' },
    { id: 10004, team_id: TEAM_1, user_id: w.seats.staff, title: '他人会话', created_at: '2026-08-25T07:00:00+08:00', updated_at: '2026-08-25T07:00:00+08:00' },
  ]);
  const r = await call('ai.conversationList', {}, w.owner);
  const ids = r.conversations.map((c) => c.conversation_id);
  assert.ok(ids.includes(10001), '应含全局归并会话');
  assert.ok(ids.includes(10002), '应含 st_1 会话');
  assert.ok(ids.includes(10003), '应含 st_2 会话（老板可见）');
  assert.ok(!ids.includes(10004), '不应含他人会话');
});

// ---------- ⑤ conversationDetail：空店 → 可读全局/跨店本人会话；他人 404 ----------
stest('conversationDetail：老板空店 → 可读全局会话与他人 404', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: '' });
  await seedGlobal(db);
  asActor(w.owner);
  await seedCanon(db, 'ai_conversations', [
    { id: 10001, team_id: null, user_id: w.seats.owner, title: '全局会话', created_at: '2026-08-25T10:00:00+08:00', updated_at: '2026-08-25T10:00:00+08:00' },
    { id: 10003, team_id: TEAM_2, user_id: w.seats.owner, title: '跨店会话', created_at: '2026-08-25T08:00:00+08:00', updated_at: '2026-08-25T08:00:00+08:00' },
  ]);
  await seedCanon(db, 'ai_messages', [
    { id: 10101, conversation_id: 10001, team_id: null, user_id: w.seats.owner, role: 'user', content: '全局问题', entities: null, created_at: '2026-08-25T10:00:00+08:00' },
  ]);
  const r = await call('ai.conversationDetail', { conversation_id: 10001 }, w.owner);
  assert.strictEqual(r.conversation_id, 10001);
  assert.ok(r.messages.find((m) => m.content === '全局问题'), '应读到全局会话消息');
  // 他人会话（st_1 店员的）→ 404
  await seedCanon(db, 'ai_conversations', [
    { id: 10004, team_id: TEAM_1, user_id: w.seats.staff, title: '他人会话', created_at: '2026-08-25T07:00:00+08:00', updated_at: '2026-08-25T07:00:00+08:00' },
  ]);
  await assert.rejects(
    () => call('ai.conversationDetail', { conversation_id: 10004 }, w.owner),
    (e) => e.code === 404,
    '他人会话应 404'
  );
});

// ---------- ⑥ ai.ask：空店（老板主店空）→ 不再 400（无 Key fallback） ----------
stest('ai.ask：老板空店 → 无 Key 静默降级（不再 400）', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: '' });
  await seedGlobal(db);
  asActor(w.owner);
  await clearAiKey(); // 桥 boot 后 dotenv 会回填 env + ConfigService 缓存，须显式清
  const r = await call('ai.ask', { question: '哪些物品临期？' }, w.owner);
  assert.strictEqual(r.fallback, true, '无 Key 应 fallback=true');
  assert.strictEqual(r.answer, 'AI 服务未配置，请稍后再试', '降级答案固定文案');
});

// ---------- ⑦ 回归：显式店（staff）→ 仍单店语义（conversationList 只含本店） ----------
stest('conversationList：显式店 → 仍单店（回归）', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  await seedGlobal(db);
  asActor(w.staff);
  await seedCanon(db, 'ai_conversations', [
    { id: 10002, team_id: TEAM_1, user_id: w.seats.staff, title: '一店会话', created_at: '2026-08-25T09:00:00+08:00', updated_at: '2026-08-25T09:00:00+08:00' },
    { id: 10003, team_id: TEAM_2, user_id: w.seats.staff, title: '跨店会话', created_at: '2026-08-25T08:00:00+08:00', updated_at: '2026-08-25T08:00:00+08:00' },
  ]);
  const r = await call('ai.conversationList', { team_id: TEAM_1 }, w.staff);
  const ids = r.conversations.map((c) => c.conversation_id);
  assert.ok(ids.includes(10002), '应含本店会话');
  assert.ok(!ids.includes(10003), '显式单店不应含他店会话');
});

// ---------- ⑧ conversationDelete：空店 → 可删本人全局会话 ----------
stest('conversationDelete：老板空店 → 删除本人全局会话', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: '' });
  await seedGlobal(db);
  asActor(w.owner);
  await seedCanon(db, 'ai_conversations', [
    { id: 10001, team_id: null, user_id: w.seats.owner, title: '全局会话', created_at: '2026-08-25T10:00:00+08:00', updated_at: '2026-08-25T10:00:00+08:00' },
  ]);
  const r = await call('ai.conversationDelete', { conversation_id: 10001 }, w.owner);
  assert.strictEqual(r.conversation_id, 10001);
  assert.strictEqual((await db.all('test_ai_conversations')).find((x) => x.id === 10001), undefined, '会话应已删除');
});

module.exports = {};
