// 全链路 E2E 覆盖 · 域「AI」（coverage-ai，ARCH-01 按域重组 ）
// 收敛来源：coverage-full-2（AI 段 2 stest，权威） + coverage-full-8（AI 会话段 8 stest）
//            + coverage-full-10（AI 无 Key 降级链路 2 stest）
// 经新后端桥（AdonisJS）进程内直调，断言「正确业务结果」。
// 本文件 = ai.* 的**权威契约层**（每 action 恰 1 个契约文件）；越权/错误码语义在此唯一验证。
// 运行：node --test tests/miniprogram/coverage-ai.test.js
//
// 说明：ai.ask 依赖真实 QWEN_API_KEY 的实时网络调用，本地测试环境无法断言确定性结果；
//       其「无 key 优雅降级」分支通过临时移除环境变量强制触发。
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

const w = { owner: OWNER, manager: MANAGER, staff: STAFF, other: OTHER, seats: SEATS };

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
  return { ...w };
}

async function setup() {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const ww = await seedFull(db);
  return { db, w: ww };
}

// ============ ① AI：会话管理（conversationList / Detail / Delete） ============
stest('ai.conversationList owner 返回本人会话', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedCanon(db, 'ai_conversations', [
    { id: 10001, team_id: TEAM_1, user_id: w.seats.owner, title: '会话1', created_at: '2026-08-17T10:00:00+08:00', updated_at: '2026-08-17T10:00:00+08:00' },
    { id: 10002, team_id: TEAM_1, user_id: w.staff, title: '他人会话', created_at: '2026-08-17T10:00:00+08:00', updated_at: '2026-08-17T10:00:00+08:00' },
  ]);
  const r = await call('ai.conversationList', { team_id: TEAM_1 }, w.owner);
  assert.ok(r.conversations.find((c) => c.conversation_id === 10001), '会话列表应包含本人会话 conv1');
  assert.ok(!r.conversations.find((c) => c.conversation_id === 10002), '不应含他人会话');
  // 批 L-50 ③ 接线：出网键名册单源＝server/app/transformers/ai-conversation.ts（本轨是这两枚 action
  // 面的唯一线级执法处，Japa 轨禁再插一腿顶破跨轨双钉棘轮）。归属列 team_id／user_id 须被裁掉。
  const CONV_KEYS = ['conversation_id', 'title', 'created_at', 'updated_at'];  // fixture-allow: conversation_id, created_at, updated_at  # 列名当断言数据（出网键名册），非字符串 id 面值
  assert.deepStrictEqual(Object.keys(r.conversations[0]), CONV_KEYS);
});

stest('ai.conversationList 空店 → 老板全局归并（不再 400）', async () => {
  //  语义演进：老板主店空 + 空店 = 全局归并（见 ai-global.test）；空店不再 400。
  // 本用例作语义演进存证（400 负例演进为正例）：无可见店时才 403。
  await setup(); asActor(w.owner);
  const r = await call('ai.conversationList', {}, w.owner);
  assert.ok(Array.isArray(r.conversations), '空店应返回全局归并会话列表');
});

stest('ai.conversationDetail owner 返回消息', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedCanon(db, 'ai_conversations', [{ id: 10001, team_id: TEAM_1, user_id: w.seats.owner, title: '会话1', created_at: '2026-08-17T10:00:00+08:00', updated_at: '2026-08-17T10:00:00+08:00' }]);
  await seedCanon(db, 'ai_messages', [{ id: 10101, conversation_id: 10001, team_id: TEAM_1, user_id: w.seats.owner, role: 'user', content: '问题', entities: null, created_at: '2026-08-17T10:00:00+08:00' }]);
  const r = await call('ai.conversationDetail', { team_id: TEAM_1, conversation_id: 10001 }, w.owner);
  assert.strictEqual(r.conversation_id, 10001);
  assert.ok(r.messages.find((m) => m.content === '问题'), '会话详情应包含提问消息');
  // 批 L-50 ③ 接线：档面三键＋消息行五键同由 ai-conversation.ts 单源决定；
  // 消息行主键 `id`、归属列 `conversation_id`/`team_id`/`user_id` 须被裁掉（派生列 entities/blocks 留位）。
  assert.deepStrictEqual(Object.keys(r), ['conversation_id', 'title', 'messages']);  // fixture-allow: conversation_id  # 同上：键名册数据，值侧仍是整数别名
  assert.deepStrictEqual(Object.keys(r.messages[0]), ['role', 'content', 'entities', 'blocks', 'created_at']);  // fixture-allow: created_at  # 同上：键名册数据
});

stest('ai.conversationDetail 缺 conversation_id → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('ai.conversationDetail', { team_id: TEAM_1 }, w.owner), (e) => e.code === 400, '缺 ID 应 400');
});

stest('ai.conversationDetail 不存在会话 → 404', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('ai.conversationDetail', { team_id: TEAM_1, conversation_id: 'nope' }, w.owner), (e) => e.code === 404, '不存在应 404');
});

stest('ai.conversationDelete owner 删除本人会话', async () => {
  const { db } = await setup(); asActor(w.owner);
  await seedCanon(db, 'ai_conversations', [{ id: 10001, team_id: TEAM_1, user_id: w.seats.owner, title: '会话1', created_at: '2026-08-17T10:00:00+08:00', updated_at: '2026-08-17T10:00:00+08:00' }]);
  await seedCanon(db, 'ai_messages', [{ id: 10101, conversation_id: 10001, team_id: TEAM_1, user_id: w.seats.owner, role: 'user', content: '问题', entities: null, created_at: '2026-08-17T10:00:00+08:00' }]);
  const r = await call('ai.conversationDelete', { team_id: TEAM_1, conversation_id: 10001 }, w.owner);
  assert.strictEqual(r.conversation_id, 10001);
  assert.strictEqual((await db.all('test_ai_conversations')).find((x) => x.id === 10001), undefined);
});

stest('ai.conversationDelete 缺 conversation_id → 400', async () => {
  await setup(); asActor(w.owner);
  await assert.rejects(() => call('ai.conversationDelete', { team_id: TEAM_1 }, w.owner), (e) => e.code === 400, '缺 ID 应 400');
});

stest('ai.conversationDelete 他人会话 → 404', async () => {
  const { db } = await setup(); asActor(w.staff);
  await seedCanon(db, 'ai_conversations', [{ id: 10001, team_id: TEAM_1, user_id: w.seats.owner, title: '会话1', created_at: '2026-08-17T10:00:00+08:00', updated_at: '2026-08-17T10:00:00+08:00' }]);
  await assert.rejects(() => call('ai.conversationDelete', { team_id: TEAM_1, conversation_id: 10001 }, w.staff), (e) => e.code === 404, '他人会话应 404');
});

// ============ ② AI：无 Key 降级链路（ai.ask） ============
// 契约：无 Key 时返回 code===0 ＋ fallback=true（前端转人工路径），禁把提问炸成 500。
stest('AI 降级链路：无 Key 时 ai.ask 应优雅降级返回 fallback（已知缺陷追踪：无 Key 应降级而非 500）', async () => {
  const db = await resetDb(); setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db); asActor(w.owner);
  const savedKey = process.env.QWEN_API_KEY;
  delete process.env.QWEN_API_KEY;
  try {
    let res;
    try {
      res = await call('ai.ask', { team_id: TEAM_1, question: '库存有哪些' }, w.owner);
    } catch (e) {
      // 抛错即违约：降级面必须是 code===0 的正常返回
      throw new Error('无 Key 应降级而非抛出，实际 code=' + (e.code) + ' (' + (e.message) + ')');
    }
    assert.strictEqual(res.fallback, true, '无 Key 应返回降级结构 fallback');
  } finally {
    process.env.QWEN_API_KEY = savedKey;
  }
});

// ai.ask 依赖真实 QWEN_API_KEY 的实时网络调用，本地测试环境无法断言确定性结果，直接跳过（不做任何外部调用）。
// 注：无 Key 优雅降级分支已在「② AI：无 Key 降级链路」以真实 stest 覆盖（临时删 key 强制触发）。
test('ai.ask 依赖外部 QWEN_API_KEY，跳过真实网络调用', { skip: 'ai.ask 需真实 QWEN_API_KEY 实时问答，本地测试环境跳过' }, () => {});
