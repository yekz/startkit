//
//   审批队列连审）。三域下线后审批引擎只留通用骨架、注册表零业务类型（
//   Q3 甲＝引擎留作通用能力，零类型是认下的后果）⇒ 本档改钉**空注册面**的页面契约：
//     ① 中心页空态：approval.center 返回空列表时渲染「暂无」而不是报错；
//     ② 详情页参数缺失：onLoad 缺 kind/id/team_id → 直接出错误态（不发请求）；
//     ③ 详情页未注册 kind：approval.detail 400 → 页面落错误态（不白屏、不吞异常）；
//     ④ 评论提交：approval.commentAdd 400 → 页面不抛未处理拒绝（评论加载/compose 可交互）。
//   其余断言（N-33 竞态、N-36 registry 驱动）保留在中心页 onShow/load 的存活链路上，
//   由后端 approval.center 的真回包继续覆盖（见 server/tests/approval_engine_generic.spec.ts）。
const { TEAM_1 } = require('./fixtures/ids');
const assert = require('node:assert');
const { compile, seedFull, runOps } = require('./page-driven-helpers');
const { waitFor } = require('./harness');

compile();

const OP_SPECS = [
  {
    // 中心页空态：boot → onShow → load → approval.center（零注册 kind 必回空列表）
    rel: 'pages/approval/index', label: '中心页空态渲染（approval.center 空列表）', perm: 'approval.view',
    boot(page, w) {
      page.onLoad({});
      page.setData({ teamId: String(TEAM_1), tab: 'todo', status: 'pending' });
      page.onShow();
    },
    async act(page) {
      // onShow 内部 load() 是异步链：等 loading 归零再断言渲染面
      await waitFor(() => page.data.loading === false, 4000).catch(() => {});
    },
    async ok(db, page, w, role) {
      assert.strictEqual(page.data.loading, false, role + ' 列表 loading 应收尾');
      assert.ok(Array.isArray(page.data.items), role + ' items 应为数组，实际 ' + typeof page.data.items);
      assert.strictEqual(page.data.items.length, 0, role + ' 零注册 kind ⇒ 待我审批列表为空');
      const tabs = page.data.tabList || [];
      assert.strictEqual(Number(tabs[0] && tabs[0].count) || 0, 0, role + ' 待我审批角标应归零');
    },
  },
  {
    // 中心页点卡片：onTap 按 dataset 组详情路由（跳转目标仍指存活页 approval/detail）
    rel: 'pages/approval/index', label: '点卡片进详情（onTap → navTo approval/detail）', perm: 'approval.view',
    boot(page, w) {
      page.onLoad({});
      page.setData({ teamId: String(TEAM_1) });
      page.onShow();
    },
    act(page) {
      page._lastNavAt = 0; // 破除 nav-behavior 防重锁
      page.onTap({ currentTarget: { dataset: { kind: 'leave', id: 1, team: String(TEAM_1) } } });
    },
    async ok(db, page, w, role) {
      const navs = (global.__nav && global.__nav.navigateTo) || [];
      const hit = navs.find((u) => String(u).startsWith('/pages/approval/detail'));
      assert.ok(hit, role + ' 点卡片应跳审批详情，实际 ' + JSON.stringify(navs));
      assert.ok(String(hit).includes('kind=leave') && String(hit).includes('id=1'),
        role + ' 跳转须带 kind 与 id：' + hit);
    },
  },
  {
    // 详情页参数缺失：不发请求，直接错误态（守卫在 onLoad 内）
    rel: 'pages/approval/detail', label: '详情页参数缺失直接报错（不发请求）', perm: 'approval.view',
    boot(page) {
      page.onLoad({});
    },
    act(page) {
      assert.strictEqual(page.data.loading, false, '参数缺失不得停在 loading');
    },
    async ok(db, page, w, role) {
      assert.ok(String(page.data.error || '').includes('参数缺失'), role + ' 应给出参数缺失错误态，实际 ' + page.data.error);
    },
  },
  {
    // 详情页未注册 kind：approval.detail 400 → 错误态（引擎在册、无类型可装配）
    rel: 'pages/approval/detail', label: '详情页未注册 kind → 错误态（approval.detail 400）', perm: 'approval.view',
    boot(page) {
      page.onLoad({ kind: 'leave', id: '1', team_id: String(TEAM_1) });
    },
    async act(page) {
      await waitFor(() => page.data.loading === false, 4000).catch(() => {});
    },
    async ok(db, page, w, role) {
      assert.strictEqual(page.data.loading, false, role + ' 详情 loading 应收尾（禁白屏）');
      assert.ok(page.data.error, role + ' 未注册 kind 应落错误态，实际 error=' + page.data.error);
    },
  },
  {
    // 评论提交：approval.commentAdd 400 被页面吞成 toast，不得抛未处理拒绝、不得清空输入
    rel: 'pages/approval/detail', label: '评论提交失败不抛未处理拒绝（approval.commentAdd）', perm: 'approval.view',
    boot(page) {
      page.onLoad({ kind: 'leave', id: '1', team_id: String(TEAM_1) });
    },
    async act(page) {
      await waitFor(() => page.data.loading === false, 4000).catch(() => {});
      await page.addComment({ detail: { content: '空注册面回归' } });
    },
    async ok(db, page, w, role) {
      // 只钉「链路跑完且页面状态自洽」：评论内容位在组件内，页面侧不持副本
      assert.strictEqual(page.data.loading, false, role + ' 评论失败后页面不得卡在 loading');
    },
  },
];

runOps(OP_SPECS);
