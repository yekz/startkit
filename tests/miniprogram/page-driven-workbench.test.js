//
//   本档只保留**存活面**的三组驱动，并把被删面的去向写在这里（禁无声消失）：
//
// 归因纪律（`tools/gen_handler_drive.py::collect_driven_pairs`）：spec 块里的 `page.<handler>(`
//   才会被认成「前端已驱动」，故每个 handler 显式写出，不用循环拼名字。
const { TEAM_1, TEAM_1_NAME, TEAM_2_NAME } = require('./fixtures/ids');
const assert = require('node:assert');
const { seedCanon } = require('./fixtures/canon-fixture');
const { compile, seedFull, runOps } = require('./page-driven-helpers');
const { waitFor } = require('./harness');

compile();

const OP_SPECS = [
  {
    // 智能问答浮窗：ask → ai.ask → 追加助手气泡并复位 askAsking。
    rel: 'pages/workbench/workbench', label: '智能问答（ask→ai.ask）', perm: 'team.view',
    aiMock: { 'ai.ask': { answer: '「咖啡豆」还有 5 件', fallback: false, domain: 'stock', context: '{}', entities: [{ type: 'item', id: 8210, name: '咖啡豆' }] } },
    boot(page, w) { page.onLoad({}); page.onShow(); page.setData({ teamId: TEAM_1, question: '咖啡豆还有多少？' }); },
    act(page, w, role) {
      page.ask();
    },
    ok(db, page, w, role) {
      const msgs = page.data.askMsgs || [];
      assert.ok(msgs.length >= 2, role + ' ask 应渲染 user+assistant，实际 ' + msgs.length);
      assert.strictEqual(msgs[msgs.length - 1].role, 'assistant', '末条应为助手回复');
      assert.ok(String(msgs[msgs.length - 1].content).includes('咖啡豆'), '回复应含实体名');
      assert.strictEqual(page.data.askAsking, false, role + ' 回复后 askAsking 应复位');
    },
  },
  {
    // owner 冷启动默认全部店铺（allMode＝true、teamId 空 → 各接口跨店聚合）
    rel: 'pages/workbench/workbench', label: 'owner 冷启动默认全部店铺（allMode）', perm: 'team.view',
    seed(db) { /* 最小 seed：allMode 分支不落库 */ },
    boot(page, w, role) {
      const app = getApp();
      app.globalData.teamChoice = ''; // 冷启动未决定
      app.globalData.teams = [
        { id: 8001, name: TEAM_1_NAME, status: 'active', my_role: 'owner' },
        { id: 8002, name: TEAM_2_NAME, status: 'active', my_role: 'manager' },
      ];
      app.getTeamId = () => '';
      page.onLoad({});
      page.onShow();
    },
    act(page) {
      assert.strictEqual(page.data.allMode, true, 'owner 冷启动应全部模式，实际 ' + page.data.allMode);
      assert.strictEqual(page.data.teamId, '', 'allMode 下 teamId 应为空（跨店聚合），实际 ' + page.data.teamId);
    },
  },
  {
    // 通知铃铛：未读角标（notification.unread_count）＋ 点击直达通知中心
    rel: 'pages/workbench/workbench', label: '通知铃铛入口直达通知中心（未读角标 + 点击 navTo）', perm: 'team.view',
    async seed(db, w, role) {
      const now = new Date().toISOString();
      await seedCanon(db, 'notifications', [
        { user_id: w.seats[role], team_id: TEAM_1, notify_type: 'task_remind', title: '任务待办', content: '巡逻打卡', page: 'pages/task-detail/index?instance_id=1&team_id=' + TEAM_1, channels: '[]', dispatch_status: 'skipped', created_at: now, updated_at: now },
      ]);
    },
    boot(page) { page.onLoad({}); page.onShow(); },
    async act(page, w, role) {
      // onShow → load → _syncNotifyUnread 拉未读数，写入 data.notifyUnread
      await waitFor(() => Number(page.data.notifyUnread) === 1, 4000).catch(() => {});
      page._lastNavAt = 0; // nav-behavior 节流防护（load 内无 nav，防御性重置）
      page.goNotificationCenter();
    },
    async ok(db, page, w, role) {
      const navs = (global.__nav && global.__nav.navigateTo) || [];
      assert.strictEqual(Number(page.data.notifyUnread), 1, role + ' 铃铛未读角标应=1，实际 ' + page.data.notifyUnread);
      assert.ok(navs.includes('/pages/notification/index'),
        role + ' 铃铛点击应直达通知中心，实际 ' + JSON.stringify(navs));
    },
  },
];

runOps(OP_SPECS);
