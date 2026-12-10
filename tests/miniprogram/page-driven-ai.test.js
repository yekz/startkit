// 页面驱动 · 操作级用例 · 问答（qa）（工程师 C）
// 口径变更：
//   - 全仓仅 qa 调 ai.*（ai.ask）；故 harness.setAiMock 只在 qa 用例注入。
//   - qa 的 boot 不触发 AI（onLoad 无 question → loadLatestConversation 只走 ai.conversationList 纯 DB），仅 ask() 触发。
// 真实 AI 链路（ai.ask）依赖 QWEN_API_KEY + 外部 https → 本文件用 harness.setAiMock 拦截
// （runOps 的 spec.aiMock 字段：boot 前注入、finally 清理）。ai.ask 被拦截后 persistConversation 不执行（见方案文档豁免）。
const { TEAM_1 } = require('./fixtures/ids');
const assert = require('node:assert');
const { compile, seedFull, ROLES, runOps } = require('./page-driven-helpers');
const { flush, seedCanon, waitFor } = require('./harness');
// 服务端块树派生函数（ai.ask 出参 blocks 的唯一构造处）——fixture 由它现算，禁手写副本：
// 手写副本会随块树演进漂移，届时测试钉的是过期契约而不是线上真发的形态。
const { answerToBlocks } = require('../../server/app/services/ai-answer-blocks.ts');

compile();

// ---------- AI fixture（对齐新后端 server/app/controllers/AiController.ts 真实返回 schema） ----------

/** ai.ask 成功（AiController.ask；qa 唯一调用方）。blocks 走服务端同一派生函数，与线上出参同形。 */
const ASK_ENTITIES = [{ type: 'leave', id: '8204', name: '张三的请假单' }];
const ASK_ANSWER = '「张三的请假单」已通过';
const ASK_FIXTURE = {
  answer: ASK_ANSWER, fallback: false, domain: 'leave', context: '{}',
  entities: ASK_ENTITIES, conversation_id: 8951,
  blocks: answerToBlocks(ASK_ANSWER, ASK_ENTITIES),
};

/** 递归收集块树中的可点实体 run（{t:'ref', ref_type, ref_id}）——不写死块类型，块树增型不破。 */
function collectRefRuns(node, out = []) {
  if (Array.isArray(node)) {
    for (const n of node) collectRefRuns(n, out);
  } else if (node && typeof node === 'object') {
    if (node.t === 'ref') out.push(node);
    for (const v of Object.values(node)) collectRefRuns(v, out);
  }
  return out;
}

const OP_SPECS = [
  {
    rel: 'pages/qa/qa', label: 'Q1 提问→mock 回复→消息渲染+实体高亮', perm: 'team.view',
    aiMock: { 'ai.ask': ASK_FIXTURE },
    boot(page) { page.onLoad({}); }, // boot 不触发 AI（无 question → conversationList 纯 DB）
    act(page) { page.ask('我昨天提交的请假批了吗？'); },
    ok(db, page, w, role) {
      const messages = page.data.messages || [];
      assert.strictEqual(messages.length, 2, role + ' 应渲染 user+assistant 两条，实际 ' + messages.length);
      assert.strictEqual(messages[0].role, 'user', '首条应为用户问题');
      assert.strictEqual(messages[1].role, 'assistant', '次条应为助手回复');
      assert.ok(String(messages[1].content).includes('张三的请假单'), '回复内容应含实体名');
      // 实体高亮 = 服务端块树里的 ref run（前端只透传 blocks，不再自行切段）
      const refs = collectRefRuns(messages[1].blocks || []);
      assert.ok(refs.some((r) => r.ref_type === 'leave' && String(r.ref_id) === '8204'),
        role + ' 回复块树应含 leave 实体 ref run，实际 ' + JSON.stringify(messages[1].blocks));
      assert.strictEqual(page.data.asking, false, role + ' 回复后 asking 应复位');
      assert.strictEqual(page.data.conversationId, 8951, role + ' 应记录会话 id');
    },
  },
  {
    rel: 'pages/qa/qa', label: 'Q2 提问→fallback 回答', perm: 'team.view',
    aiMock: { 'ai.ask': { answer: 'AI 服务暂不可用，请稍后再试', fallback: true } },
    boot(page) { page.onLoad({}); },
    act(page) { page.ask('我昨天提交的请假批了吗？'); },
    ok(db, page, w, role) {
      const messages = page.data.messages || [];
      assert.strictEqual(messages.length, 2, role + ' fallback 也应渲染两条消息');
      assert.strictEqual(messages[1].role, 'assistant', 'fallback 回复应为 assistant');
      assert.strictEqual(messages[1].content, 'AI 服务暂不可用，请稍后再试', role + ' fallback 应展示降级文案');
      assert.strictEqual(page.data.asking, false, role + ' fallback 后 asking 应复位');
    },
  },
  {
    // 历史翻页的前端驱动腿（coverage-ai 只直调 ai.conversationDetail 钉后端半程）：
    // 本例钉端上那套 offset 口径——首屏取最近 5 条，点「加载更早」带 historyOffset 再取一腿，
    // 旧消息须**插到头部**（插尾部＝时间线倒过来），不足一页则 hasMoreHistory 收口。
    rel: 'pages/qa/qa', label: 'H1 加载更早历史（loadMoreHistory → 第二页插到头部并收口）', roles: ['staff'],
    async seed(db, w) {
      await seedCanon(db, 'ai_conversations', [
        { id: 10501, team_id: TEAM_1, user_id: w.seats.staff, title: '七条历史会话', created_at: '2026-10-01T09:00:00+08:00', updated_at: '2026-10-01T09:06:00+08:00' },
      ]);
      // 正序 7 条：服务端按 created_at asc 分页从尾部往前取 ⇒ 首屏拿最近 5 条（h3..h7），
      // 点「加载更早」带 offset=5 才拿得到 h1、h2
      await seedCanon(db, 'ai_messages', [1, 2, 3, 4, 5, 6, 7].map((n) => ({
        id: 10600 + n, conversation_id: 10501, team_id: TEAM_1, user_id: w.seats.staff,
        role: 'user', content: 'h' + n, entities: null,
        created_at: '2026-10-01T09:0' + (n - 1) + ':00+08:00',
      })));
    },
    boot(page) { page.onLoad({}); },
    async act(page) {
      await waitFor(() => (page.data.historyMessages || []).length === 5, 5000);
      // 真机由 scrollToBottom 的 400ms 定位收尾放行「加载更早」；桥内无渲染帧，故显式放行
      page._bottomPending = false;
      page.loadMoreHistory();
      await waitFor(() => (page.data.historyMessages || []).length === 7, 5000);
    },
    assert(db, page) {
      const got = (page.data.historyMessages || []).map((m) => m.content);
      assert.deepStrictEqual(got, ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7'],
        '第二页两条须插到头部（时间线正序），实际 ' + JSON.stringify(got));
      assert.strictEqual(page.data.historyOffset, 7, '偏移须按已取条数推进');
      assert.strictEqual(page.data.hasMoreHistory, false, '不足一页（2 < 5）应收口，禁再发第三页');
    },
  },
];

runOps(OP_SPECS);
