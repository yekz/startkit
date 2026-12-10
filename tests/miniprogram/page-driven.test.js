// 页面驱动 E2E（前端真实模拟轨道，新增）
// 定位：与 closed-loop（call 直连为主）/ pages（生命周期冒烟）互补——本文件聚焦「真实页面逻辑驱动 +
// 派生字段断言」：seed 后端数据 → loadPage 加载真实页面 → boot（onLoad/onShow/load）→ 触发关键方法 →
// flush 等微任务链 → 断言 page.data 派生字段 + 后端状态。
// 运行：`export NODE_OPTIONS= && node --test tests/miniprogram/page-driven.test.js`
//
//  扩展：新增「35 页 × 3 角色」矩阵（PAGE_SPECS 驱动）——每页按 owner/manager/staff
// 分别 boot 真实页面，断言「该角色打开该页不崩 + data 形状正确 + 角色分叉行为」。
// 第四角色 supervisor 已退役（K10b：canon builtin_roles 无此档，builtin-role-ids.ts 只剩 3 枚），
// 矩阵按现役三档收敛，不留空壳格。
// 角色分叉页（mine/attendance/item-detail/approval/matrix-landscape/workbench/member/wifi）逐角色断言差异。
const { MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_6, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const test = require('node:test');
const { seedCanon, memberRecord } = require('./fixtures/canon-fixture');
const assert = require('node:assert');
const { compile, loadPage, resetDb, asActor, setupApp, seedWorld, call, flush, withLock, getErrorToasts } = require('./harness');
const { stest, boxItemRecord } = require('./harness');

compile();

// 串行化：harness 全局共享状态（db/actor/require.cache）
// K11 效率：每个用例的「重置 + 建店」只做一次。本文件曾出现 beforeEach 与用例体内各调一次
// resetDb（全表 truncate ≈ 39 ms）＋ setupApp，白付 19 份重复重置。改用本变量交接同一份 db。
let currentDb = null;
test.beforeEach(async () => {
  currentDb = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
});

// 角标计数），拆分为按语义分组的小 test（文案 / 副标题 / 角标各一组）；seed 名统一引 fixtures/ids 常量。
async function seedApprovalPending(db, w) {
  await seedCanon(db, 'leaves', [
    { id: 3001, team_id: TEAM_1, member_id: STAFF, type: 'annual', status: 'pending', start_date: '2026-08-20', end_date: '2026-08-21', current_node_id: 9101, serial_number: 'L-P1', created_at: '2026-08-19T09:00:00' },
  ]);
  await seedCanon(db, 'approval_tasks', [
    { id: 3101, team_id: TEAM_1, business_type: 'leave', business_id: 3001, node_seq: 1, node_key: 'n1', node_name: '店长', approver_id: w.owner, status: 'pending', kind: 'approval', remind_count: 0, created_at: '2026-08-19T09:00:00' },
  ]);
  // 注：不重复 seed test_users——seedWorld 已预置 u_owner/u_manager/u_staff 等（db.seed 是覆盖语义，二次 seed 会清掉 owner 导致权限解析异常）
}

/** 加载审批中心待我审批列表（todo/pending），返回 page 实例。 */
function bootApprovalTodo() {
  const page = loadPage('pages/approval/index');
// approval 页 onShow 有「kindOptions 未就绪则 defer 给 onLoad」闸门，
  // 必须按真实生命周期先 onLoad（拉 registry → kindOptions）再 onShow，否则 load() 永不触发
  page.onLoad({});
  page.setData({ teamId: TEAM_1, tab: 'todo', status: 'pending' });
  page.onShow();
  return page;
}


stest('P5 task/index：默认视图渲染未完成任务并派生逾期标记与胶囊角标', async () => {
  const db = global.__db;
  const { owner, seats } = await seedWorld(db);
  asActor(owner);
  // 页面从 app.globalData.user 读 myId（mine tab 过滤键，取值域＝members.id）；
  // asActor 只设后端身份，需同步前端态，且 openid 是「我」换席的唯一键
  global.getApp().globalData.user = { id: seats.owner, openid: String(owner), nickname: 'owner' };

  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const tomorrow = new Date(Date.now() + 86400000);
  const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  await seedCanon(db, 'task_instances', [
    // 未到期（明天到期、未完成）→ 默认视图可见、不逾期、不计今日
    { id: 5001, team_id: TEAM_1, name: '巡查收银台', assignee_id: MEMBER_1, assignee_ids: [MEMBER_1], status: 'pending', target: 'fixed', due_at: `${tomorrowStr}T18:00:00+08:00`, completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: todayStr, deleted: false },
    // 已逾期（今天 0 点到期、未完成）→ 默认视图可见、派生逾期、计入今日/逾期角标
    { id: 5002, team_id: TEAM_1, name: '检查货架', assignee_id: MEMBER_1, assignee_ids: [MEMBER_1], status: 'pending', target: 'fixed', due_at: `${todayStr}T00:00:00+08:00`, completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: todayStr, deleted: false },
    // 已完成 → status=incomplete 默认视图排除
    { id: 5003, team_id: TEAM_1, name: '已办任务', assignee_id: MEMBER_1, assignee_ids: [MEMBER_1], status: 'verified', target: 'fixed', due_at: `${todayStr}T09:00:00+08:00`, completed_at: todayStr, completed_by: [MEMBER_1], creator_id: MEMBER_1, created_at: todayStr, deleted: false },
  ]);

  // 新页面实例 = 冷缓存：真实微信 tab 页单例复用 listItems，harness 每次 loadPage 是新实例，
  // onShow 无条件重拉（30s 窗口已废，无需清新鲜标记），直接调 onShow 即可拉新实例数据
  const page = loadPage('pages/task/index/index');
  page.setData({ teamId: TEAM_1 });
  if (typeof page.onLoad === 'function') page.onLoad({});
  if (typeof page.onShow === 'function') page.onShow();
  await flush();

  assert.strictEqual(page.__tabActive, 'task', 'onShow 应对齐 tabBar 选中态（task）');
  assert.ok(Array.isArray(page.data.viewItems), 'viewItems 应为数组');
  // 默认视图（mine + incomplete + all）：明天到期 + 已逾期两条未完成，已办排除
  assert.strictEqual(page.data.viewItems.length, 2, '默认视图应含 2 条未完成（已办排除）');
  const overdue = page.data.viewItems.filter((t) => t._overdue);
  assert.strictEqual(overdue.length, 1, '应派生 1 条逾期（ti_t2）');
  // 胶囊角标（基于 status 过滤后的 base 计算）：今日=1（ti_t2 今天到期）、逾期=1
  const todayCap = page.data.filterList.find((f) => f.value === 'today');
  const overdueCap = page.data.filterList.find((f) => f.value === 'overdue');
  assert.strictEqual(todayCap.count, 1, '今日胶囊角标应为 1');
  assert.strictEqual(overdueCap.count, 1, '逾期胶囊角标应为 1');
  // decorate 派生优先级圆点档位
  const t2 = page.data.viewItems.find((t) => t.id === 5002);
  assert.strictEqual(t2._priClass, 'l', '无 priority 应回落低档 l');

// 单人负责任务不显示【会签/或签】模式标签，也不显示逐个完成勾选圈（与行首整体完成圈重复）
  const single = page.decorate({ id: 9101, team_id: TEAM_1, name: '单人会签', assignee_ids: [MEMBER_1], mode: 1, completed_by: [] });
  assert.strictEqual(single._singleAssignee, true, '单人任务应标记 _singleAssignee');
  assert.strictEqual(single._modeText, '', '单人任务不显示会签/或签标签');
  assert.strictEqual(single._assigneeChips.length, 1);
  const singleOr = page.decorate({ id: 9103, team_id: TEAM_1, name: '单人或签', assignee_id: MEMBER_3, mode: 2, completed_by: [] });
  assert.strictEqual(singleOr._singleAssignee, true, 'assignee_id 单人回退同样标记');
  assert.strictEqual(singleOr._modeText, '', '单人或签也不显示标签');
  // 多人会签：保留模式标签 + 进度文案
  const duo = page.decorate({ id: 9102, team_id: TEAM_1, name: '双人会签', assignee_ids: [MEMBER_1, MEMBER_3], mode: 1, completed_by: [] });
  assert.strictEqual(duo._singleAssignee, false);
  assert.strictEqual(duo._modeText, '会签', '多人会签保留标签');
  assert.strictEqual(duo._signProgressText, '0/2', '多人会签保留签署进度');

// 新建弹窗内置店铺选择——「全部店铺」视图打开也自动落到具体店，切店重置并重拉成员
  // harness 单店 fixture 无 my_role（initTeamPicker 落主店 idx=0），显式置 -1 模拟全部店铺视图
  page.setData({ teamIdx: -1 });
  page.openCreate();
  assert.strictEqual(page.data.showCreate, true);
  assert.strictEqual(page.data.createTeamIdx, 0, '弹窗店铺应回落第一家具体店（不再 toast 拦截）');
  await flush();
  assert.ok(page.data.memberOptions.length >= 1, '应加载本店成员候选');
  assert.deepStrictEqual(page.data.assigneeIds, [seats.owner], '默认负责人=自己席位（本店 active 成员）');
  // 模拟弹窗内切店：先置未选态再选回 0 店，应重置已选并按新店重拉成员
  page.setData({ createTeamIdx: -1, assigneeIds: [], followerIds: [] });
  page.onCreateTeamChange({ detail: { value: 0 } });
  assert.strictEqual(page.data.createTeamIdx, 0, '切店后 createTeamIdx 更新');
  assert.strictEqual(page.data.assigneeLoading, true, '切店重拉成员期间 loading');
  await flush();
  assert.ok(page.data.memberOptions.length >= 1, '切店后应重拉目标店成员');
  assert.deepStrictEqual(page.data.assigneeIds, [seats.owner], '切店后默认负责人按新店成员重算（席位域）');
});

// ============================================================================
// ② 35 页 × 4 角色矩阵
// 每页一个 spec：{ rel, label, seed?, boot, assert?, roles? }
//   seed(db, w, role)  可选：为该角色准备后端数据
//   boot(page, w, role)  触发页面加载（onLoad/onShow/load 等）
//   assert(page, w, role) 可选：断言（默认仅断言 page.data 存在 + 无未处理拒绝）
//   roles               可选：限定适用角色（默认全 3 角色）
// 无角色分叉页：断言「任意角色打开不崩 + data 形状正确」；
// 角色分叉页（approval/mine/attendance/item-detail/matrix-landscape/member/wifi/workbench）：
//   逐角色断言分叉行为（可见性/操作位/403 踢回）。
// ============================================================================
const { BUILTIN_ROLES, ROLE_IDS } = require('./fixtures/builtin-roles');

// 席位映射（members.id）：persona（users.id）→ 其在某店的席位行主键。
// 业务人员列（assignee_ids／assignee_id／creator_id／submitted_by）取值域＝members.id，
// 与 users.id 不同源——用例里「指派谁／谁提交」一律取这里的席位号。
const SEATS = {
  owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3,
  other: MEMBER_4, staffT2: MEMBER_6,
};

// 现役角色矩阵（K10b）：owner / manager / staff。第四角色 supervisor 已退役，禁补回第四项。
const ROLES = ['owner', 'manager', 'staff'];

/** 三现役角色世界（含 RBAC 表）：owner/manager/staff 均在 st_1，other 在 st_2。 */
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
  return { owner, manager, staff, other, seats: SEATS };
}



// loadMatrix 失败时 catch 静默置 null —— 与「未加载」同形，
// 页面既无错误提示也无重试入口，现场排查会被误导向「后端没数据」。
// 本次修：失败保留 matrixError + WXML 补「错误态 / 未加载态」两个分支（点击重试 → 同一 handler）。
// 本用例锁两件事：① 店员视角 loadMatrix 走 schedule.matrix.all **跨店**聚合（含他店分组，

// ---------- 日期闸豁免纯函数（原 matrix-render.annotateLocks）----------

// ---------- 时间轴纯函数（matrix-render.buildTimelineFromAll，样式拍板） ----------

// ---------- 草稿隐藏语义（matrix-render hideDrafts） ----------


// ---------- spec 循环 ----------
const PAGE_SPECS = [
  // ============ 角色分叉页（逐角色断言差异） ============
  {
    rel: 'pages/mine/mine',
    label: '我的（isOwner 分叉）',
    boot(page) { page.onLoad({}); page.onShow(); },
    assert(page, w, role) {
      const expectOwner = role === 'owner';
      assert.strictEqual(page.data.isOwner, expectOwner, `mine 页 isOwner 应为 ${expectOwner}（${role}）`);
    },
  },
  {
    rel: 'pages/workbench/workbench',
    label: '工作台（角色加载）',
    boot(page) { page.onLoad({}); page.onShow(); },
    assert(page, w, role) {
      assert.ok(page.data && typeof page.data === 'object', '工作台应可加载');
    },
  },
  // ============ 浏览/列表类（boot 需 seed） ============
// expense/detail、leave/detail 旧路径 redirect shim 整体删除，
  // 不做旧链接兼容——审批详情唯一入口 = /pages/approval/detail?kind=<expense|leave>&id=<>，
  // 渲染与审批操作断言归 approval/detail 页用例（本文件 + us-e2e-*-render）。
  {
    rel: 'pages/task-detail/index',
    label: '任务详情',
    async seed(db) {
      await seedCanon(db, 'task_instances', [
        { id: 5004, team_id: TEAM_1, name: '巡查货架', assignee_ids: [MEMBER_3], status: 'pending', target: 'fixed', due_at: '2026-08-20T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: '2026-08-19', deleted: false },
      ]);
    },
    boot(page) { page.onLoad({ instance_id: 5004, team_id: TEAM_1 }); },
    assert(page) {
      assert.ok(page.data && typeof page.data === 'object', '页面 data 应为对象');
    },
  },
  {
    rel: 'pages/qa/qa',
    label: '智能问答',
    boot(page) { page.onLoad({}); },
    assert(page) {
      assert.ok(page.data && typeof page.data === 'object', '页面 data 应为对象');
    },
  },
  // 随域摘除，沿革＝台账 §6.13。
  // ============ 无角色分叉/简单页（boot 不依赖 seed） ============
  {
    rel: 'pages/login/login',
    label: '登录引导',
    roles: ['owner'],
    boot(page) { page.onLoad({}); },
    assert(page) {
      assert.ok(page.data && typeof page.data === 'object', '页面 data 应为对象');
    },
  },
  {
    rel: 'pages/splash/splash',
    label: '启动闪屏',
    roles: ['owner'],
    boot(page) { page.onShow(); },
    assert(page) {
      assert.ok(page.data && typeof page.data === 'object', '页面 data 应为对象');
    },
  },
  {
    rel: 'pages/demo/index',
    label: '组件演示',
    roles: ['owner'],
    boot() { /* 纯静态演示页，无加载生命周期 */ },
    assert(page) {
      assert.strictEqual(page.data.demoTab, 'components', '演示页默认 tab 应为 components');
      // s-chip 陈列位（对端批新增）：胶囊 tap 由宿主 data-* 承载业务数据，
      //   组件只抛 tap。harness 里 page.selectComponent 恒返回 null，故打桩记录
      //   传给 s-toast 的 message——不断言即恒绿，断 dataset → 文案的拼接真实发生。
      const shown = [];
      page.selectComponent = (sel) => (sel === '#demo-toast' ? { show: (o) => shown.push(o) } : null);
      page.onDemoChipTap({ currentTarget: { dataset: { q: '今天谁值班？' } } });
      assert.strictEqual(shown.length, 1, '点胶囊应触发一次 toast');
      assert.strictEqual(shown[0].message, '胶囊点击：今天谁值班？', 'toast 文案应带 dataset.q');
    },
  },
  // ============ 已有 P1/P3/P4/P5/P7 深度用例的页面——补 4 角色矩阵（角色差异见 assert） ============
  {
    rel: 'pages/task/index/index',
    label: '任务列表默认视图（角色矩阵）',
    async seed(db, w, role) {
      const today = new Date();
      const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      await seedCanon(db, 'task_instances', [
        { id: 5005, team_id: TEAM_1, name: '巡查收银台', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: `${todayStr}T18:00:00+08:00`, completed_at: null, completed_by: [], creator_id: w.seats.owner, created_at: todayStr, deleted: false },
      ]);
    },
    boot(page) {
      // 新页面实例 = 冷缓存（见 P5 注释）；onShow 无条件重拉（窗口已废）
      page.onLoad({});
      page.onShow();
    },
    assert(page, w, role) {
      assert.ok(Array.isArray(page.data.viewItems), 'viewItems 应为数组');
      assert.strictEqual(page.data.viewItems.length, 1, `${role} 默认视图应见本人 1 条未完成任务`);
    },
  },
];

for (const spec of PAGE_SPECS) {
  for (const role of (spec.roles || ROLES)) {
    stest(`[矩阵] ${spec.label} · ${role}`, async () => {
      // beforeEach 已重置库并建店（见文件头 currentDb 注释），此处复用同一份 db，不再二次 truncate。
      const db = currentDb;
      const w = await seedFull(db);
      asActor(w[role]);
      // 按角色注入当前店 my_role（页面从 app.globalData.teams 读角色分叉）
      const roleOf = { owner: 'owner', manager: 'manager', staff: 'staff' };
      const app = getApp();
      app.globalData.teams = [{ id: TEAM_1, id: TEAM_1, name: TEAM_1_NAME, status: 'active', my_role: roleOf[role] }];
      app.globalData.user = { id: w[role], id: w[role], nickname: role };
      if (spec.seed) await spec.seed(db, w, role);
      const page = loadPage(spec.rel);
      let unhandled = null;
      const handler = (r) => { unhandled = r; };
      process.on('unhandledRejection', handler);
      try {
        spec.boot(page, w, role);
        await flush();
      } finally {
        process.off('unhandledRejection', handler);
      }
      assert.strictEqual(unhandled, null, `${spec.rel} ${role} 生命周期不应产生未处理拒绝`);
      // 错误 toast 守卫：页面 catch 吞错会 showToast(icon:'none') → 假绿。
      // 默认 fail-loud；spec.expectErrorToast 为 true 或返回 true 的 (role)=>bool 时豁免
      // （「预期降级」场景——403 无权限时页面主动 toast 提示是正确的用户反馈，非 bug）。
      const _expectToast = typeof spec.expectErrorToast === 'function'
        ? spec.expectErrorToast(role)
        : !!spec.expectErrorToast;
      if (!_expectToast) {
        const toasts = getErrorToasts();
        assert.deepStrictEqual(toasts, [], `${spec.rel} ${role} 不应产生错误 toast（页面把错误静默化了），实际 ${JSON.stringify(toasts)}`);
      }
      if (spec.assert) spec.assert(page, w, role);
      else assert.ok(page && typeof page.data === 'object', `${spec.rel} ${role} 应注册为 Page`);
    });
  }
}


// ============================================================================
// ③ 操作级页面驱动（TDD 红→绿轨道，扩展）
// 定位：矩阵是「boot 级」（打开不崩），本段驱动「写操作」——seed 前置数据 → boot 到可操作态 →
// 触发真实操作方法（含 $confirm 的 onOk 链路）→ flush → 断言后端状态变化 + page.data。
// 原则（TDD）：先写用例跑红（暴露前端/后端契约缺陷），再修复转绿。
// 每操作一个 spec：{ rel, label, role, seed?, boot, act, assert, expectCode? }
//   role          执行角色（owner/manager/staff）
//   seed(db, w)   为该操作准备前置数据（不传则用矩阵世界空库）
//   boot(page, w) 加载页面到可操作态（onLoad/onShow/load 等）
//   act(page, w)  触发操作：直接调方法；若方法走 $confirm，先触发方法再 page._cfOk()
//                 （showInput 弹窗先 page.setData({'_cf.inputValue': '原因'}))
//   assert(db, page, w) 断言后端状态（db.all 落库/状态变化）+ 页面反馈
// ============================================================================
