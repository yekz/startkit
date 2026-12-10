// 流程级步骤链执行器（方案-测试覆盖完备性-20260821 §5 步骤 5b）。
// 操作级（runOps）验证「单个动作 × 角色」；流程级验证「跨页面/跨角色状态流转」，
//
// flow spec: { label, steps: [step] }
// step 契约：
//   role  : 'owner'|'manager'|'staff'  // 本步 actor，可跨步切换（现役三档；第四角色 supervisor 已退役）
//   rel   : 'pages/xxx'                              // 可选：加载页面
//   boot  : (page, w, ctx) => void                   // 页面 onLoad 参数注入
//   act   : async (ctx, page) => any                 // 执行操作，返回结果传给 assert
//   assert: (db, result, ctx, page) => void          // 断言中间状态
// 全程 fail-loud：任一步产生错误 toast 即失败（复用 harness 的 getErrorToasts 守卫）。
const { TEAM_1 } = require('./fixtures/ids');
const { resetDb, setupApp, asActor, loadPage, flush, getErrorToasts, compile, stest, seedPurposes } = require('./harness');
const { seedFull } = require('./page-driven-helpers');
const assert = require('node:assert');

// ARCH-09：runFlow 会 loadPage（渲染入口）→ 本模块顶部显式编译（不再依赖 pdh 顶层 compile()）
compile();

function runFlow(label, steps) {
  stest('[流程] ' + label, async () => {
    const db = await resetDb();
    setupApp({ primaryTeamId: TEAM_1 });
    const w = await seedFull(db);
    // harness 的 PURPOSE.<KEY> 引用此播种（单一源见 harness.seedPurposes）。
    await seedPurposes(db);
    const ctx = {};
    let page = null;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step.role) asActor(w[step.role]);
      if (step.seed) await step.seed(db, w, ctx);
      if (step.rel) {
        page = loadPage(step.rel);
        if (step.boot) await step.boot(page, w, ctx);
        await flush();
      }
      let result = null;
      if (step.act) {
        result = await step.act(ctx, page);
        await flush();
      }
      if (step.assert) await step.assert(db, result, ctx, page);
      const toasts = getErrorToasts();
      assert.deepStrictEqual(toasts, [], `流程「${label}」步骤 ${i + 1} 产生错误 toast: ${JSON.stringify(toasts)}`);
    }
  });
}

module.exports = { runFlow };
