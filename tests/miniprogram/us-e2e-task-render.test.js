// 用户故事 E2E · 渲染级「用户操作全链路」：循环任务与手动任务（US-H1）。
//
// 与 us-e2e-task.test.js（后端步骤链）的差别：真实渲染 pages/task/index/index 组件树，
// 按按钮文案 dispatchEvent('tap') → bind:tap → handler 组包 → 真实后端 → 落库断言。
//
// 半模拟边界：s-fab（新建浮动入口，无 text 属性）与列表勾选圈（view catchtap 非语义组件）
// 无文案可定位，用 method 直接调对应 handler（等价真实点按的 handler 链）；sheet 内「创建」按钮有文案，真实点按。
const { STAFF, TEAM_1, MEMBER_1, MEMBER_2, MEMBER_3 } = require('./fixtures/ids');
const { runPageFlow, findButtonByText } = require('./page-e2e-runner');
const { call, waitFor } = require('./harness');
const assert = require('node:assert');

// ---------------------- ① 新建手动任务：打开 sheet → 填名 → 点「创建」→ 落库 ----------------------
runPageFlow('任务新建主链：店员打开新建 sheet → 填名 → 点「创建」→ 落库', [
  {
    role: 'staff',
    rel: 'pages/task/index/index',
    onLoad: { team_id: TEAM_1 },
    onShow: true,
    method: async (inst, ctx, w, comp) => {
      // onShow 的初始化链（app.waitLogin().then → initTeamPicker）回包才把可见店落进 data.teams：
      // 先轮询到候选店已回填再钉具体团队，否则本次钉选会被那条链的二次 setData 覆盖
      await waitFor(() => (inst.data.teams || []).length > 0, 3000);
      //  重建：openCreate 需先有具体团队（team-picker 定位 TEAM_1），且负责人默认指派给自己
      inst.initTeamPicker({ showAll: false, initialTeamId: TEAM_1 });
      // 选店装载是 team.list 异步回包：openCreate 在 teams 为空时直接弹「暂无可选团队」并 return
      // （整条链此后只测一个错误 toast），故必须轮询到「TEAM_1 已在候选」再驱动，禁定长窗
      await waitFor(() => (inst.data.teams || []).some((s) => String(s.id) === String(TEAM_1)), 5000);
      inst.openCreate(); // s-fab 点按等价（bind:tap="openCreate"，无 text 无法按文案定位）
      await waitFor(() => inst.data.showCreate === true, 3000); // 弹层开合随 setData 落定（判据即下一行断言）
      assert.strictEqual(inst.data.showCreate, true, 'openCreate 后 showCreate 应为 true');
      // 默认负责人＝本人席位，由 loadCreateMembers 的 member.list 异步回包回填（members.id 域）；
      // 回包前的「创建」会被 submitCreate 的「请至少选择一位负责人」拦下，故先轮询已选落定
      await waitFor(() => (inst.data.assigneeIds || []).length > 0, 5000);
      inst.setData({ 'createForm.name': '晚市陈列补货' }); // 任务名 s-input 半模拟
      const btn = findButtonByText(comp, '创建');
      assert.ok(btn, '新建 sheet 应能定位「创建」按钮');
      btn.node.dispatchEvent('tap'); // → submitCreate → task.create
      // 建单回包才关层（submitCreate 的 .then 里 setData showCreate:false 并发「已创建」toast）：
      // 开层时已钉过 true，故「变回 false」是无歧义的落定身份，禁定长窗
      await waitFor(() => inst.data.showCreate === false, 5000);
    },
    expectToast: ['已创建'],
    async assert(db, ctx) {
      const inst = (await db.all('test_task_instances')).find((x) => x.name === '晚市陈列补货');
      assert.ok(inst, '点「创建」后应落库任务实例');
      // 人员列取值域＝members.id（席位）：店员席＝MEMBER_3，不是 persona STAFF(4)
      assert.strictEqual(inst.creator_id, MEMBER_3, '创建人应为店员席位');
      //  重建：负责人默认预选「我自己」（方案 §5），故 assignee 应指给自己而非 null
      assert.strictEqual(inst.assignee_id, MEMBER_3, '重建后默认指派给自己席位');
      const assigneeIds = Array.isArray(inst.assignee_ids) ? inst.assignee_ids : JSON.parse(inst.assignee_ids || '[]');
      assert.ok(assigneeIds.includes(MEMBER_3), 'assignee_ids 应包含自己席位');
      assert.strictEqual(inst.origin, 'manual', '手动任务 origin=manual');
    },
  },
]);

// ---------------------- ② 详情页完成：店员进任务详情 → 点「完成任务」→ task.complete → verified ------
// 完成动作的渲染级覆盖随之落到 task-detail 页（真实 s-button 点按 → completeTask → task.complete）。
// 底栏按钮去掉 emoji 图标，文案「✅ 完成任务」→「完成任务」，本断言同步。
runPageFlow('任务完成：店员进详情页点「完成任务」→ task.complete → verified', [
  {
    role: 'staff',
    seed: async (db, w, ctx) => {
      const r = await call('task.create', { team_id: TEAM_1, name: '补货', assignee_ids: [MEMBER_3] });
      ctx.instance_id = r.instance_id;
    },
    assert() {},
  },
  {
    role: 'staff',
    rel: 'pages/task-detail/index',
    // task-detail 为跳转页（无 onShow，数据在 onLoad → load 拉取）
    onLoad: (ctx) => ({ instance_id: ctx.instance_id, team_id: TEAM_1 }),
    method: async (inst, ctx, w, comp) => {
      // 详情 load（task.detail + member.list 两路）回包才回填 canComplete/titleMain，两者初值
      // 依次是 false / '' ⇒ 「均为真值」即落定身份，禁定长窗
      await waitFor(() => inst.data.canComplete === true && !!inst.data.titleMain, 5000);
      assert.ok(inst.data.canComplete, 'assignee 未完成应可完成（canComplete）');
      //  P0 回归：主卡标题必须非空。根因是读了实例上不存在的列（title，实际列名 name），
      // 渲染成空白卡 —— 此前用例只断言 canComplete，从不检查标题文本，故漏网。
      assert.ok(inst.data.titleMain, '主卡标题应非空（titleMain 派生自实例 name 列，不是 title）');
      const btn = findButtonByText(comp, '完成任务');
      assert.ok(btn, '详情页应能定位「完成任务」按钮');
      btn.node.dispatchEvent('tap'); // → completeTask → $confirm 弹 s-dialog
      // _cfOk 要读弹窗上的 onOk 回调（$confirm 内 setData _cf.visible 才挂得上）：轮询弹窗已开
      await waitFor(() => !!(inst.data._cf && inst.data._cf.visible === true), 3000);
      await inst._cfOk(); // 对话框「确定」→ onOk → task.complete（render 用例统一驱动法，见 us-e2e-request-render）
      // completeTask 的 onOk 完成后 this.load() 重算状态位：canComplete 由 true 翻 false 即整腿落定
      // （toast 在重算前一句发出，故此刻 runner 收尾的 toast 白名单也已对齐）
      await waitFor(() => inst.data.canComplete === false, 5000);
    },
    async assert(db, ctx) {
      const inst = (await db.all('test_task_instances')).find((x) => x.id === ctx.instance_id);
      assert.strictEqual(inst.status, 'verified', '完成后应为 verified');
      assert.ok(inst.completed_at, '应写 completed_at');
    },
  },
]);

// ---------------------- ④ 今日时间轴三态节点 + 竖线连载（重构视觉契约） ----------------------
// 契约：overdue/done 的时间轴项在渲染数据上带对应 _completed/_overdue 修饰位（wxml 由此派生 item-done/item-overdue 类），
// 竖线在末项不画（index < len-1）。数据侧断言直接钉数据契约（wxml 类名派生逻辑在 index.ts decorate）。
runPageFlow('今日时间轴三态 + 竖线：overdue/done 节点修饰位正确、排序稳定', [
  {
    role: 'staff',
    seed: async (db, w, ctx) => {
      const pad = (n) => String(n).padStart(2, '0');
      const t = new Date();
      const today = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
      // 一条已完成（verified）+ 一条未完成今日 → done + current 两种修饰位
      const r1 = await call('task.create', {
        team_id: TEAM_1, name: '轴-已完成', due_at: `${today} 09:00:00`, assignee_ids: [MEMBER_3],
      });
      await call('task.complete', { instance_id: r1.instance_id, team_id: TEAM_1 });
      await call('task.create', {
        team_id: TEAM_1, name: '轴-进行中', due_at: `${today} 11:00:00`, assignee_ids: [MEMBER_3],
      });
    },
    rel: 'pages/task/index/index',
    onLoad: { team_id: TEAM_1 },
    onShow: true,
    method: async (inst, ctx, w, comp) => {
      // 挂载真实数据：loadToday 需要真实后端 + 当前用户为负责人（seed 已让 STAFF 负责）。
      // 默认 statusFilter=未完成 会过滤掉已完成项 → 先切「全部任务」让 done/current 两条都进今日视图。
      inst.setData({ statusFilter: 'all', statusDropdownValue: 2 });
      // loadToday 读的是 this.data.statusFilter（切「全部」才让 done/current 两条都进视图）：
      // 轮询该字段已落到 'all' 再驱动，禁靠定长窗猜 setData 生效
      await waitFor(() => inst.data.statusFilter === 'all', 3000);
      inst.loadToday();
      // 今日轴＝time_scope=today 独立数据源，回包才落 todayItems（初值 []）＋复位 todayLoading
      // 禁 300ms 定长窗：全量并发下这一路往返可远超 300ms
      await waitFor(() => (inst.data.todayItems || []).length >= 2 && inst.data.todayLoading === false, 5000);
      const items = inst.data.todayItems;
      assert.ok(items.length >= 2, '今日应至少 2 条（已完成 + 进行中）');
      // 已完成项带 _completed（→ item-done 修饰），未完成不带（→ current/overdue）
      const doneItem = items.find((i) => i.name === '轴-已完成');
      assert.ok(doneItem && doneItem._completed, '已完成任务应 _completed=true（→ item-done 修饰）');
      const ongoing = items.find((i) => i.name === '轴-进行中');
      assert.ok(ongoing && !ongoing._completed, '进行中任务应 _completed=false（→ current 或 overdue 修饰）');
      // 排序仍按 due_at 从早到晚
      const times = items.map((i) => i._timeText);
      assert.deepStrictEqual(times, [...times].sort(), '今日项应稳定按时刻排序');
    },
    assert() {},
  },
]);
runPageFlow('任务今日时间轴：切「今日」filter → time_scope=today 一次拉全 → 节点时刻 / 排序渲染', [
  {
    role: 'staff',
    seed: async (db, w, ctx) => {
      const pad = (n) => String(n).padStart(2, '0');
      const t = new Date();
      const today = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
      // 三张今日任务：10:00 / 09:00 / 14:00（故意乱序写入，验证前端按 due_at 从早到晚渲染）
      const mk = (name, hhmm) => call('task.create', {
        team_id: TEAM_1, name, due_at: `${today} ${hhmm}:00`, assignee_ids: [MEMBER_3],
      });
      await mk('今日-中', '10:00');
      await mk('今日-早', '09:00');
      await mk('今日-晚', '14:00');
    },
    // 与 ① 号用例同款启动：onLoad+onShow 才会触发实例初始化（runner 里 inst=comp.instance，
    // 无启动钩子的页面 comp.instance 为 null）
    rel: 'pages/task/index/index',
    onLoad: { team_id: TEAM_1 },
    onShow: true,
    method: async (inst, ctx, w, comp) => {
      assert.strictEqual(inst.data.filterValue, 'all');
      inst.onFilterChange({ detail: { value: 'today' } });
      // 切「今日」触发 loadToday 拉全（回包内一次 setData 落 todayItems，紧随的 applyFilter 同步派生
      // viewItems）：钉「两条都到位」才是完整渲染判据，禁 300ms 定长窗（onShow/app.waitLogin 链路）
      await waitFor(() => (inst.data.todayItems || []).length === 3 && (inst.data.viewItems || []).length === 3, 5000);
      // todayItems = 一次拉全 3 条，viewItems 渲染同源
      assert.strictEqual(inst.data.todayItems.length, 3, '今日应为 3 条（time_scope=today 一次拉全）');
      assert.deepStrictEqual(inst.data.viewItems.map((i) => i.name), ['今日-早', '今日-中', '今日-晚'], '应从早到晚按 due_at 排序');
      // 时刻节点已渲染（_timeText 派生自 due_at HH:mm）
      assert.strictEqual(inst.data.viewItems[0]._timeText, '09:00');
      assert.strictEqual(inst.data.viewItems[2]._timeText, '14:00');
    },
    assert() {},
  },
]);

// ---------------------- ⑤ 待办卡面整卡点按（方案 §4.5 端上腿） ----------------------
// 契约：卡面「能不能点」由服务端下发的 `link` 决定——异常三卡不下发 link（W5「条目零跳转」，
//   `tapable` 恒 false），日报结论卡带 link＝整卡进本店报告。端上只有 `onCardTap` 一枚整卡热区，
//   且跳转一律走 behaviors/nav-behavior 的 `navTo`（铁律 §3.4 禁裸 wx.navigateTo）。
//   本步只钉这枚 handler 的两条腿——**无 link 不动作**（禁拿空地址拼跳转）、**有 link 原样跳**。
runPageFlow('待办卡面点按：无 link 的卡不跳、带 link 的卡按服务端给的地址跳', [
  {
    seed: async (db, w, ctx) => {
      const r = await call('task.create', { team_id: TEAM_1, name: '卡面点按', assignee_ids: [MEMBER_3] });
      ctx.instance_id = r.instance_id;
    },
    role: 'staff',
    rel: 'pages/task-detail/index',
    // task-detail 为跳转页（无 onShow，数据在 onLoad → load 拉取）
    onLoad: (ctx) => ({ instance_id: ctx.instance_id, team_id: TEAM_1 }),
    method: async (inst) => {
      await waitFor(() => !!inst.data.titleMain, 5000); // 详情回包落定身份（load 的 setData 之后标题才非空）
      const nav = () => (global.__nav && global.__nav.navigateTo) || [];
      const before = nav().length;
      inst.onCardTap({ currentTarget: { dataset: {} } });
      assert.strictEqual(nav().length, before, '无 link 的卡点按⇒ 一律不动作（异常卡零跳转的端上侧）');
      inst.onCardTap({ currentTarget: { dataset: { link: '/pages/xprj/hot/report?report_id=7' } } });
      assert.ok(nav().some((u) => u === '/pages/xprj/hot/report?report_id=7'),
        '带 link ⇒ 原样跳服务端给的地址，禁端上改写路径');
    },
    async assert() {},
  },
]);
