// 用户故事 E2E · 渲染级「用户操作全链路」：AI 智能问答（问答 + 会话管理）。
//
// 与 us-e2e-ai.test.js（后端步骤链）的差别：真实渲染 pages/qa/qa 组件树，
// 点「发送」→ s-search onSearch → 页面 send() → ask() → ai.ask → 真实后端 → 断言消息回填。
// 覆盖后端步骤链看不见的前端 bug（s-search 事件未接 / send 未读 question / ask 回调组包错）。
//
// 半模拟边界：s-search 的 input 不真敲键盘，用 fill 直灌页面 data.question；
// 无 QWEN_API_KEY 时 ai.ask 静默降级（答案固定为「AI 服务未配置，请稍后再试」），确定性可控。
// 环境可能注入真实 QWEN_API_KEY（server/.env，桥 boot 时 dotenv 回填 + ConfigService 缓存）
// → fill 内调 harness.clearAiKey() 显式清掉，避免走真实外部链路。
const { runPageFlow, findButtonByText } = require('./page-e2e-runner');
const { call, clearAiKey } = require('./harness');
const assert = require('node:assert');

// ---------------------- 主链：店员问 → 点「发送」→ ai.ask 降级回答回填 ----------------------
runPageFlow('AI 问答主链：店员点「发送」→ ai.ask 降级回答回填', [
  {
    role: 'staff',
    rel: 'pages/qa/qa',
    onLoad: {}, // 无 query → loadLatestConversation（空库不报错）
    async fill(inst) {
      await clearAiKey(); // 桥 boot 后显式清 Key，强制走降级分支
      inst.setData({ question: '我这周的排班是什么？' }); // s-search input 半模拟
    },
    tap: '发送', // s-search 按钮 text=buttonText=「发送」→ onSearch → triggerEvent('search') → send()
    assert(db, ctx, inst) {
      const msgs = inst.data.messages || [];
      assert.ok(msgs.length >= 2, '点「发送」后应回填 user + assistant 两条消息');
      const userMsg = msgs.find((m) => m.role === 'user');
      const botMsg = msgs.find((m) => m.role === 'assistant');
      assert.ok(userMsg, '应含用户消息');
      assert.strictEqual(userMsg.content, '我这周的排班是什么？', '用户消息应为所问内容');
      assert.ok(botMsg, '应含助手消息');
      assert.strictEqual(botMsg.content, 'AI 服务未配置，请稍后再试', '无 Key 应降级为固定答案');
      assert.strictEqual(inst.data.asking, false, 'ask 完成后 asking 应复位');
    },
  },
]);

// ---------------------- 输入栏键盘抬升 + 实体 ref 跳转（批F/G-1） ----------------------
// 三处 handler 此前为「WXML 已绑但零驱动」：onInputFocus / onInputBlur（s-search focus/blur → 固定
// 输入栏底边跟随键盘）与 onRefTap（s-md-view 行内实体 ref → entity-route 唯一入口）。本用例把三者
// 纳入真实渲染驱动面，顺带把覆盖率 ratchet 的「未驱动 handler」欠账压回上限内。
runPageFlow('AI 问答：输入栏键盘抬升与实体 ref 跳转', [
  {
    rel: 'pages/qa/qa',
    role: 'staff',
    onLoad: {},
    async method(inst) {
      // s-search 的 focus 事件带 detail.height（键盘高度 px）→ 固定输入栏（adjust-position=false）自行抬升
      inst.onInputFocus({ detail: { height: 300 } });
      global.__qaKbLifted = inst.data.kbBottomPx;
      inst.onInputBlur();
      global.__qaKbRest = inst.data.kbBottomPx;
      // 行内实体 ref 点击 → entity-route 唯一路由表
      inst.onRefTap({ detail: { type: 'task', id: '8204' } });
    },
    assert(db, ctx, inst) {
      const navs = (global.__nav && global.__nav.navigateTo) || [];
      assert.ok(global.__qaKbLifted >= 300, 'focus 带键盘高度 300 后底边应 ≥300，实际 ' + global.__qaKbLifted);
      assert.strictEqual(global.__qaKbRest, 0, '失焦后底边应复位到 qa 基线 0，实际 ' + global.__qaKbRest);
      assert.ok(navs.some((u) => u.includes('/pages/task-detail/index?instance_id=8204')),
        '实体 ref 点击应经 entity-route 跳任务详情，实际 ' + JSON.stringify(navs));
    },
  },
]);

// ---------------------- 快捷提问 chip：点「试试问」→ 以该问原文发起提问 ----------------------
// 覆盖 s-chip 的真实链路：组件内 catch:tap → triggerEvent('tap') → 页面 useExample 读
// e.currentTarget.dataset.q。自定义事件下 dataset 是否仍挂在宿主节点上，是本用例要钉死的点
// （组件语义变更时最易静默失效：chip 渲染正常但点了没反应）。
runPageFlow('AI 问答：点「试试问」chip → 以该问原文发起提问', [
  {
    rel: 'pages/qa/qa',
    role: 'staff',
    onLoad: {},
    async fill(inst) {
      await clearAiKey(); // 强制降级分支，答案确定
    },
    tap: { tag: 's-chip', text: '今天谁值班？' },
    assert(db, ctx, inst) {
      const msgs = inst.data.messages || [];
      const userMsg = msgs.find((m) => m.role === 'user');
      assert.ok(userMsg, '点 chip 后应发起提问（回填用户消息）');
      assert.strictEqual(userMsg.content, '今天谁值班？',
        '提问内容应为 chip 原文（宿主 data-q 经自定义事件 currentTarget.dataset 送达），实际 ' + userMsg.content);
    },
  },
]);
