// 用户故事 E2E · 域「AI 问答与会话」（智能问答 + 会话管理）。
//
// 一条用户故事 = 一条跨角色步骤链（flow-runner.runFlow）。
// 后端口径（新后端 server/app/controllers/AiController.ts）：
//   - 无 QWEN_API_KEY 时各入口一律静默降级（不抛错）：
//     ai.ask       → { answer:'AI 服务未配置，请稍后再试', fallback:true }
//   - ai.conversationList 空库跑通返回 { conversations:[] }；conversationDetail 缺 id → 400、他人/不存在 → 404。
// 本文件专测「无 Key 静默降级 + 会话归属」确定性契约，不依赖外部 AI 网络。
// 环境可能注入真实 QWEN_API_KEY（server/.env，桥 boot 时 dotenv 回填 + ConfigService 5 分钟缓存），
// 故降级用例在 act 内调 harness.clearAiKey()（删 env + 清缓存），而非文件顶层 delete（与 boot 竞态失效）。
const { TEAM_1 } = require('./fixtures/ids');
const { runFlow } = require('./flow-runner');
const { call, clearAiKey } = require('./harness');
const assert = require('node:assert');

// ---------- ① ai.ask 无 Key → 静默降级 ----------
runFlow('AI 智能问答：无 Key → ask 静默降级', [
  {
    role: 'staff',
    act: async () => { await clearAiKey(); return call('ai.ask', { team_id: TEAM_1, question: '今天有哪些物品临期？' }); },
    assert(db, r) {
      assert.strictEqual(r.fallback, true, '无 Key 应 fallback=true');
      assert.strictEqual(r.answer, 'AI 服务未配置，请稍后再试', '降级答案应为固定文案');
    },
  },
]);

// ---------- ② 会话管理归属校验 ----------
runFlow('AI 会话归属：会话列表空跑通 + 越权详情 404', [
  {
    role: 'staff',
    act: async () => call('ai.conversationList', { team_id: TEAM_1 }),
    assert(db, r) {
      assert.ok(Array.isArray(r.conversations), '会话列表应为数组');
      assert.strictEqual(r.conversations.length, 0, '空库应返回空会话列表');
    },
  },
  {
    role: 'staff',
    act: async () => {
      // 缺 conversation_id → 400；不存在的会话 → 404（归属/存在校验）
      let missingCode = 0;
      try { await call('ai.conversationDetail', { team_id: TEAM_1 }); } catch (e) { missingCode = e.code; }
      let notFoundCode = 0;
      try { await call('ai.conversationDetail', { team_id: TEAM_1, conversation_id: 9009 }); } catch (e) { notFoundCode = e.code; }
      return { missingCode, notFoundCode };
    },
    assert(db, r) {
      assert.strictEqual(r.missingCode, 400, '缺 conversation_id 应 400');
      assert.strictEqual(r.notFoundCode, 404, '不存在的会话应 404');
    },
  },
]);
