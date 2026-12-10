// 页面驱动 · 操作级用例 · 任务（task）（按功能模块拆分；角色矩阵全展开）
// 共享设施（seedFull/ROLES/runOps）见 ./page-driven-helpers.js。
// 角色矩阵：勾选完成/任务完成=本人（assignee，seed 用 w.seats[role]＝席位号）；新建=本店成员（requireTeamAccess）；
// 评论=本店成员（creator/assignee 命中即可看该任务）；删除=仅创建人（seed 用 w.seats[role]）。
// 以上 4 角色均成功，无反向角色。
const { OWNER, STAFF, TEAM_1, TEAM_1_NAME, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4 } = require('./fixtures/ids');
const assert = require('node:assert');
const { seedCanon } = require('./fixtures/canon-fixture');
const { compile, seedFull, ROLES, runOps, addDays } = require('./page-driven-helpers');
const { waitFor, getErrorToasts } = require('./harness');

compile();

/** 今天日期串（seed 任务 due_at 用）。 */
async function todayStr() {
  const t = new Date();
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
}

const OP_SPECS = [
  // 进详情页完成；「完成任务」操作级覆盖见本文件 op「完成任务（assignee）」（task-detail completeTask），
  // 渲染级覆盖见 us-e2e-task-render「详情页完成任务」全链路。此处不再保留列表页勾选用例。
  {
    rel: 'pages/task/index/index', label: '新建任务', perm: 'team.view',
    boot(page, w) { page.onLoad({}); },
    act(page, w, role) {
      //  重建：submitCreate 采用新 createForm 结构（priority 存 P0-P3）+ assignee_ids 必填指派
      page.setData({
        createForm: { name: '盘库', priority: 'P2', priLabel: '中', dueDate: '', dueTime: '17:00', description: '' },
        assigneeIds: [w.seats[role]],
      });
      page.submitCreate();
    },
    async ok(db, page, w, role) {
      const ts = (await db.all('test_task_instances'));
      assert.ok(ts.length === 1, role + ' 应落 1 条任务，实际 ' + ts.length);
      assert.strictEqual(ts[0].name, '盘库');
      assert.strictEqual(ts[0].creator_id, w.seats[role], '创建人应为当前角色');
      assert.strictEqual(ts[0].assignee_id, w.seats[role], '重建后负责人应指派给自己');
      assert.strictEqual(ts[0].priority, 'P2', '优先级应存标准枚举 P2');
    },
  },
  {
    //  补测 #44：提交任务 task.submit——此前 submit（拍照核验提交）从未被页面驱动。
    //   经 task.submit 直通 verified。结果断言：status→verified + completed_at 置位。
    rel: 'pages/task-detail/index', label: '提交任务（simple 直接完成）', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [{ id: 5002, team_id: TEAM_1, name: '拍摄陈列照', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: await todayStr(), deleted: false }]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5002, team_id: TEAM_1 }); },
    act(page, w, role) {
      assert.ok(page.data.instance, '任务应加载');
      //   task_complete 表单分流 task.submit / task.complete），确认弹窗经 _cfOk 放行。
      page.completeTask();
      page._cfOk();
    },
    async ok(db, page, w, role) {
      const t = (await db.all('test_task_instances')).find((x) => x.id === 5002);
      assert.strictEqual(t.status, 'verified', role + ' simple 任务提交后应 verified，实际 ' + t.status);
      assert.ok(t.completed_at, 'completed_at 应被设置');
    },
  },
  {
    //  补测 #44：重启任务 task.restart——此前 restartTask 从未被页面驱动。
    // 结果断言：verified 任务重启后 status→pending + completed_at 清空。
    rel: 'pages/task-detail/index', label: '重启已完成任务', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [{ id: 5003, team_id: TEAM_1, name: '月度盘点', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'verified', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: await todayStr() + 'T09:00:00+08:00', completed_by: [w.seats[role]], creator_id: w.seats[role], created_at: await todayStr(), deleted: false }]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5003, team_id: TEAM_1 }); },
    act(page, w, role) {
      assert.ok(page.data.instance, '任务应加载');
      assert.strictEqual(page.data.canRestart, true, 'assignee 已完成应可重启');
      page.restartTask();
      page._cfOk();
    },
    async ok(db, page, w, role) {
      const t = (await db.all('test_task_instances')).find((x) => x.id === 5003);
      assert.strictEqual(t.status, 'pending', role + ' 重启后应回 pending，实际 ' + t.status);
      assert.strictEqual(t.completed_at, null, '重启后 completed_at 应清空');
    },
  },
  {
    rel: 'pages/task-detail/index', label: '完成任务（assignee）', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [{ id: 5004, team_id: TEAM_1, name: '巡查货架', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: await todayStr(), deleted: false }]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5004, team_id: TEAM_1 }); },
    act(page, w, role) {
      assert.ok(page.data.instance, '任务应加载');
      assert.strictEqual(page.data.canComplete, true, 'assignee 未完成应可勾选完成');
      page.completeTask();
      page._cfOk();
    },
    async ok(db, page, w, role) {
      const t = (await db.all('test_task_instances')).find((x) => x.id === 5004);
      // 或签模式（mode 缺省=2）完成时设 completed_at/status，不 push completed_by（会签才 push）
      assert.strictEqual(t.status, 'verified', '任务应 verified，实际 ' + t.status);
      assert.ok(t.completed_at, 'completed_at 应被设置');
    },
  },
  {
    //  第六效率批·丙③（「顺手把三枚都收掉再走真门」）：对端 fd4adae5f 把详情页
    // 常驻的「完成表单」卡改成 s-sheet 弹层，新增三枚 handler，覆盖率 ratchet 欠账 239→241
    // 破上限 240。本 op 收其中**两枚纯页面态判据**（这两枚的业务语义在老板那条令里已写死，
    // 不需要猜对端的交互设计）：
    //   · onCompleteFormMounted ＝「以本事件为准」的二次校准（count>0 ⇒ 有挂载 ⇒ 底栏按钮开弹层；
    //     count=0 ⇒ 无挂载 ⇒ 回直通；同时解冻骨架闸 completeFormLoading）；
    //   · closeCompleteSheet ＝「提交中禁关」（读独立标志位 completeSubmitting，非 submitGuard 的
    //     _submitBusy——那枚不进 Component 类型面）。
    // 第三枚 submitComplete **不在本批收**：它要 form-mount-panel.validate() 与 task.submit 的
    // 契约语义＝对端那条二段流的本体，代填只能写成空壳断言（判据源 tools/gen_handler_drive.py
    // 认「方法调用形式」且先剥注释，写名字不算驱动——所以也不许用注释糊）。已作疑点登记，
    // 见 docs/方案/-门禁与测试体系效率审计.md §15.9。
    rel: 'pages/task-detail/index', label: '完成弹层：挂载校准与提交中禁关', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [{ id: 5111, team_id: TEAM_1, name: '换季陈列调整', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: await todayStr(), deleted: false }]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5111, team_id: TEAM_1 }); },
    act(page, w, role) {
      assert.ok(page.data.instance, '任务应加载');
      assert.strictEqual(page.data.canComplete, true, role + ' assignee 未完成应可完成');
      // 非提交中 ⇒ 允许关；提交中 ⇒ 禁关（同一次调用两种结果，禁关那条是对端令里的显式约束）
      page.setData({ completeSheetOpen: true, completeSubmitting: false });
      page.closeCompleteSheet();
      assert.strictEqual(page.data.completeSheetOpen, false, role + ' 非提交中应能关弹层');
      page.setData({ completeSheetOpen: true, completeSubmitting: true });
      page.closeCompleteSheet();
      assert.strictEqual(page.data.completeSheetOpen, true, role + ' 提交中应禁止关弹层');
      // mounted 事件二次校准：份数决定分流位，且顺带解冻骨架闸
      page.setData({ completeFormLoading: true, hasMountedForm: false });
      page.onCompleteFormMounted({ detail: { count: 2 } });
      assert.strictEqual(page.data.hasMountedForm, true, role + ' 挂载 2 份应判「有表单⇒走弹层」');
      assert.strictEqual(page.data.completeFormLoading, false, role + ' mounted 后骨架闸应解冻');
      page.setData({ hasMountedForm: true, completeFormLoading: true });
      page.onCompleteFormMounted({ detail: { count: 0 } });
      assert.strictEqual(page.data.hasMountedForm, false, role + ' 挂载 0 份应判「无表单⇒走直通」');
      assert.strictEqual(page.data.completeFormLoading, false, role + ' 零挂载同样要解冻');
    },
    async ok(db, page, w, role) {
      // 反证「开关弹层／校准挂载位」不是完成动作：服务端账一字不动（禁把页面态测试写成改库测试）
      const t = (await db.all('test_task_instances')).find((x) => x.id === 5111);
      assert.strictEqual(t.status, 'pending', role + ' 弹层开关不得改任务状态，实际 ' + t.status);
      assert.strictEqual(t.completed_at, null, 'completed_at 不得被设置');
      assert.deepStrictEqual(t.completed_by, [], 'completed_by 不得被写入');
    },
  },
  {
    rel: 'pages/task-detail/index', label: '任务加评论', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [{ id: 5005, team_id: TEAM_1, name: '清点仓库', assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: w.seats[role], created_at: await todayStr(), deleted: false }]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5005, team_id: TEAM_1 }); },
    act(page, w) {
      //  s-comment-list 组件事件契约演进：bind:submit（detail={content, images}）→ 页面 addComment
      page.addComment({ detail: { content: '今天完成清点', images: ['/uploads/photos/task-1.jpg'] } });
    },
    async ok(db, page, w, role) {
      const cs = (await db.all('test_comments'));
      assert.ok(cs.length === 1, role + ' 应落 1 条评论，实际 ' + cs.length);
      assert.strictEqual(cs[0].content, '今天完成清点');
      const imgs = Array.isArray(cs[0].images) ? cs[0].images : JSON.parse(cs[0].images || '[]');
      assert.deepStrictEqual(imgs, ['/uploads/photos/task-1.jpg'], '评论图片应落库');
      assert.strictEqual(cs[0].module_type, 'task');
      assert.strictEqual(cs[0].module_id, 5005);
      assert.strictEqual(cs[0].user_id, w.seats[role], '评论人应为当前角色');
    },
  },
  {
    // 纯图片评论（无文字）：页面 addComment 的「内容为空即 return」守卫须放宽为「文字与图片至少一项」
    rel: 'pages/task-detail/index', label: '任务纯图片评论', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [{ id: 5007, team_id: TEAM_1, name: '清点仓库', assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: w.seats[role], created_at: await todayStr(), deleted: false }]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5007, team_id: TEAM_1 }); },
    act(page, w) {
      page.addComment({ detail: { content: '', images: ['/uploads/photos/task-only.jpg'] } });
    },
    async ok(db, page, w, role) {
      const cs = (await db.all('test_comments'));
      assert.ok(cs.length === 1, role + ' 应落 1 条纯图片评论，实际 ' + cs.length);
      assert.strictEqual(cs[0].content, '', '纯图片评论 content 落空串');
      const imgs = Array.isArray(cs[0].images) ? cs[0].images : JSON.parse(cs[0].images || '[]');
      assert.deepStrictEqual(imgs, ['/uploads/photos/task-only.jpg']);
      assert.strictEqual(cs[0].module_id, 5007);
    },
  },
  {
    rel: 'pages/task-detail/index', label: '删除任务（creator）', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [{ id: 5006, team_id: TEAM_1, name: '临时任务', assignee_ids: [MEMBER_3], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: w.seats[role], created_at: await todayStr(), deleted: false }]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5006, team_id: TEAM_1 }); },
    act(page, w) {
      assert.strictEqual(page.data.canDelete, true, 'creator 应可删除');
      page.deleteTask();
      page._cfOk();
    },
    async ok(db, page, w, role) {
      const t = (await db.all('test_task_instances')).find((x) => x.id === 5006);
      assert.strictEqual(t.deleted, true, role + ' 任务应软删');
    },
  },
  {
    // （任务列表层级重构）：一级 tab=角色维度（我负责的/我创建的/我关注的，
    // 「已完成」挪到 status 下拉）；二级筛选胶囊顺序=今日/逾期/全部且带角标计数；
// 「全店」tab 加入（管理角色 owner/manager 首位展示 + 默认选中）。
    rel: 'pages/task/index/index', label: 'tab 三维过滤结构（角色 tab + status 下拉 + 时间胶囊）', perm: 'team.view',
    boot(page, w) { page.onLoad({}); page.onShow(); },
    act(page, w, role) {
      // 筛选胶囊顺序：今日 / 逾期 / 全部
      assert.strictEqual(page.data.filterList[0].label, '今日', '筛选首项应为「今日」');
      assert.strictEqual(page.data.filterList[0].value, 'today', '筛选首项 value 应为 today');
      assert.strictEqual(page.data.filterList[1].value, 'overdue', '筛选次项应为 overdue');
      assert.strictEqual(page.data.filterList[2].value, 'all', '筛选末项应为 all');
      // 默认时间筛选 = 全部（未完成收口由 status 下拉默认 incomplete 承担）
      assert.strictEqual(page.data.filterValue, 'all', '默认时间筛选应为 all');
      assert.strictEqual(page.data.statusFilter, 'incomplete', 'status 默认应为 incomplete（未完成）');
      // 一级 tab：管理角色（owner/manager 持 task.manage）含「全店」与「待核验」共 5 个，
      // 并默认选中「全店」；店员维持 3 个角色 tab 且默认 mine（； 追加「待核验」）。
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      // 第四角色 supervisor 已退役（K10b）：矩阵只跑 owner/manager/staff 三档。
      const isAdmin = role === 'owner' || role === 'manager';
      assert.strictEqual(page.data.tabList.length, isAdmin ? 5 : 3, role + ' tab 数应为 ' + (isAdmin ? '5（含全店 + 待核验）' : '3'));
      assert.strictEqual(page.data.tab, isAdmin ? 'all' : 'mine', role + ' 默认 tab 应为 ' + (isAdmin ? 'all（全店）' : 'mine'));
    },
    ok(db, page, w, role) {
      // 胶囊角标计数可达（count 字段随 loadAll/updateFilterCounts 刷新）
      assert.strictEqual(typeof page.data.filterList[0].count, 'number', '今日胶囊应有 count 角标');
      assert.ok(Array.isArray(page.data.viewItems), 'viewItems 应为数组（过滤后渲染源）');
    },
  },
  {
// 老板/店长「全店」tab——看当前店铺范围全员任务（服务端 isAdmin + 省略 relation，零后端改动）。
    // seed 两条他人任务闭锁可见性边界：5051 assignee=STAFF（管理角色全店视图应可见）、
    // 5052 assignee=OWNER（店员应在自己的角色 tab 视图不可见 + 无全店 tab）。
    // 服务端 isAdmin 判定同源 → 与 owner/manager 同权看全店）。
    rel: 'pages/task/index/index', label: '全店 tab（管理角色看全员任务）', roles: ['owner', 'manager', 'staff'],
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [
        { id: 5051, team_id: TEAM_1, name: '陈列巡检', assignee_id: MEMBER_3, assignee_ids: [MEMBER_3], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: await todayStr(), deleted: false },
        { id: 5052, team_id: TEAM_1, name: '店长专属盘点', assignee_id: MEMBER_1, assignee_ids: [MEMBER_1], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: await todayStr(), deleted: false },
      ]);
    },
    boot(page, w) { page.onLoad({}); page.onShow(); },
    async act(page, w, role) {
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      const isAdmin = role === 'owner' || role === 'manager';
      assert.strictEqual(page.data.tabList.length, isAdmin ? 5 : 3, role + ' tab 数应为 ' + (isAdmin ? '5（含全店 + 待核验）' : '3'));
      assert.strictEqual(page.data.tab, isAdmin ? 'all' : 'mine', role + ' 默认 tab 应为 ' + (isAdmin ? 'all（全店）' : 'mine'));
      if (isAdmin) {
        // 全店视图应包含他人负责的任务（5051 assignee=STAFF），且任务卡附带店名前缀
        await waitFor(() => {
          const it = page.data.viewItems.find((x) => String(x.id) === '5051');
          return it && it._teamName === TEAM_1_NAME;
        }, 4000);
      } else {
        // 店员：无「全店」tab + 他人（assignee=OWNER）任务在自己的角色 tab 视图不可见
        assert.ok(!page.data.tabList.some((t) => t.key === 'all'), role + ' 不应有全店 tab');
        await waitFor(() => !page.data.listLoading, 4000);
        assert.ok(!page.data.viewItems.some((x) => String(x.id) === '5052'), role + ' 不应看到他人负责任务');
      }
    },
    async assert() { /* 断言已在 act 内完成 */ },
  },
  {
    //  §6 验收 2 补测：建单不填负责人 → 前端拦截（toast「请至少选择一位负责人」），
    // 请求根本不发 → 库中零任务。顺带驱动 onCreateName。
    rel: 'pages/task/index/index', label: '新建任务·不填负责人被前端拦截', perm: 'team.view',
    boot(page) { page.onLoad({}); },
    act(page) {
      page.onCreateName({ detail: { value: '盘库' } });
      assert.strictEqual(page.data.createForm.name, '盘库', 'onCreateName 应写入任务名');
      page.setData({ assigneeIds: [] });  // 〔 follow 域删除〕原同时重置 followerIds，该键已下线
      page.submitCreate();
    },
    async ok(db, page, w, role) {
      assert.strictEqual((await db.all('test_task_instances')).length, 0, role + ' 未选负责人不应落库');
      assert.ok(
        getErrorToasts().some((t) => String(t).indexOf('请至少选择一位负责人') >= 0),
        role + ' 应提示「请至少选择一位负责人」，实际 ' + JSON.stringify(getErrorToasts()),
      );
    },
  },
  {
    //  §6 验收 7 补测：优先级选「高」（PRIORITY_OPTIONS[1]）→ 落库 P1（标准枚举，非中文标签）。
    // 顺带驱动 onPriChange。
    rel: 'pages/task/index/index', label: '新建任务·优先级选「高」落库 P1', perm: 'team.view',
    boot(page) { page.onLoad({}); },
    act(page, w, role) {
      page.onCreateName({ detail: { value: '紧急巡店' } });
      page.onPriChange({ detail: { value: [1] } }); // 批D s-picker：change 回传 [idx]
      assert.strictEqual(page.data.priIndex, 1, 'onPriChange 应更新 priIndex');
      assert.strictEqual(page.data.createForm.priority, 'P1', '优先级「高」应映射 P1');
      assert.strictEqual(page.data.createForm.priLabel, '高', '优先级中文标签应随选项同步');
      page.setData({ assigneeIds: [w.seats[role]] });
      page.submitCreate();
    },
    async ok(db, page, w, role) {
      const ts = await db.all('test_task_instances');
      assert.strictEqual(ts.length, 1, role + ' 应落 1 条任务，实际 ' + ts.length);
      assert.strictEqual(ts[0].priority, 'P1', role + ' 优先级应落标准枚举 P1');
    },
  },
  {
    //  §6 验收 5 补测：填截止时间 → due_at 落 'YYYY-MM-DD HH:mm:ss'
    //（服务端 TaskService.create 对入参 due_at 做 slice(0,20)）。
    // 日期用「明天」动态锚（今日日期会撞 buildDueAt 的「不得早于现在」闸，且硬编码日期是时间炸弹）。
    // 顺带驱动 onDueDateChange / onDueChange / onDescInput。
    rel: 'pages/task/index/index', label: '新建任务·填截止时间落库 due_at', perm: 'team.view',
    boot(page) { page.onLoad({}); },
    async act(page, w, role) {
      const due = addDays(await todayStr(), 1);
      page.onCreateName({ detail: { value: '明日盘点' } });
      page.onDescInput({ detail: { value: '备货核对' } });
      page.onDueDateChange({ detail: { value: due } });
      page.onDueChange({ detail: { value: '18:00' } });
      assert.strictEqual(page.data.createForm.dueDate, due, 'onDueDateChange 应写入截止日期');
      assert.strictEqual(page.data.createForm.dueTime, '18:00', 'onDueChange 应写入截止时刻');
      assert.strictEqual(page.buildDueAt(), due + ' 18:00:00', 'buildDueAt 应拼「日期 时刻:00」');
      page.setData({ assigneeIds: [w.seats[role]] });
      page.submitCreate();
    },
    async ok(db, page, w, role) {
      const ts = await db.all('test_task_instances');
      assert.strictEqual(ts.length, 1, role + ' 应落 1 条任务，实际 ' + ts.length);
      assert.strictEqual(ts[0].due_at, addDays(await todayStr(), 1) + ' 18:00:00', role + ' due_at 应落「日期 时刻:00」');
    },
  },
  {
    //  §6 验收 1/10 配套补测：新建弹窗成员选择链——
    // openCreate（开弹窗 + 拉本店在职成员候选）→ 负责人弹层开关/取消/确认 → closeCreate。
    // 弹窗内选店（onCreateTeamChange）由主链 op 覆盖，此处不再重复。
    // 〔 平台化删关注（follow）域·乙案〕原链末还有「关注人弹层」三步
    //   新建任务页的关注人选择入口（onOpenFollowerPicker）与 `task.create` 的 `follower_ids`
    rel: 'pages/task/index/index', label: '新建任务·成员选择链（负责人弹层）', perm: 'team.view',
    boot(page) { page.onLoad({}); return page.initTeamPicker({ showAll: true, initialTeamId: TEAM_1 }); },
    async act(page, w, role) {
      page.openCreate();
      assert.strictEqual(page.data.showCreate, true, 'openCreate 应打开新建弹窗');
      await waitFor(() => !page.data.assigneeLoading, 4000);
      assert.ok(page.data.memberOptions.length > 0, role + ' 应拉到本店在职成员候选');
      // 负责人弹层：打开 → 取消（不改已选）→ 再打开 → 确认（改已选）
      page.onOpenAssigneePicker();
      assert.strictEqual(page.data.showAssigneePicker, true, 'onOpenAssigneePicker 应打开负责人弹层');
      page.onMemberCancel();
      assert.strictEqual(page.data.showAssigneePicker, false, 'onMemberCancel 应关闭弹层');
      page.onOpenAssigneePicker();
      page.onMemberConfirm({ detail: { value: [Number(w.seats[role])] } });
      assert.deepStrictEqual(page.data.assigneeIds, [Number(w.seats[role])], 'onMemberConfirm 应写入负责人');
      page.closeCreate();
      assert.strictEqual(page.data.showCreate, false, 'closeCreate 应关闭弹窗');
    },
    async ok(db, page) {
      assert.strictEqual(page.data.showCreate, false, '收尾弹窗应为关闭态');
    },
  },
  {
    //  §6 验收 11/12 配套补测：列表交互链——切角色 tab / 切完成态 / 切店 / 进详情。
    // 四个 handler（onTabChange/onStatusDropdownChange/onTeamChange/goDetail）此前无任何用例驱动。
    // 可见性边界：本人 pending 任务在「我负责的 + 未完成」可见、「已完成」不可见（角色维度与完成态均下推服务端）。
    rel: 'pages/task/index/index', label: '列表交互链（切 tab / 切完成态 / 切店 / 进详情）', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [{ id: 5061, team_id: TEAM_1, name: '本人任务', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: await todayStr(), deleted: false }]);
    },
    boot(page) { page.onLoad({}); page.onShow(); },
    async act(page, w, role) {
      await waitFor(() => !page.data.listLoading, 5000);
      // 切到角色 tab「我负责的」
      const mineIdx = page.data.tabList.findIndex((t) => t.key === 'mine');
      assert.ok(mineIdx >= 0, '应有「我负责的」tab');
      page.onTabChange({ detail: { index: mineIdx } });
      assert.strictEqual(page.data.tab, 'mine', 'onTabChange 应切到「我负责的」');
      await waitFor(() => !page.data.listLoading, 5000);
      // 完成态切「已完成」→ 本人 pending 任务应不可见
      page.onStatusDropdownChange({ detail: { value: [1] } }); // 批D s-picker：change 回传 [idx]
      assert.strictEqual(page.data.statusFilter, 'completed', 'onStatusDropdownChange 应切到已完成');
      await waitFor(() => !page.data.listLoading, 5000);
      assert.ok(!page.data.viewItems.some((x) => String(x.id) === '5061'), '未完成任务不应出现在「已完成」视图');
      // 切回「未完成」→ 本人任务应可见
      page.onStatusDropdownChange({ detail: { value: [0] } });
      assert.strictEqual(page.data.statusFilter, 'incomplete', 'onStatusDropdownChange 应切回未完成');
      await waitFor(() => !page.data.listLoading, 5000);
      assert.ok(page.data.viewItems.some((x) => String(x.id) === '5061'), '本人未完成任务应可见');
      // 切店（behavior 转发，_onTeamChanged 重载）
      page.onTeamChange({ detail: { value: 0 } });
      assert.strictEqual(page.data.teamIdx, 0, 'onTeamChange 应更新店铺下标');
      // 进详情
      page.goDetail({ currentTarget: { dataset: { id: '5061', team: TEAM_1 } } });
      assert.ok(
        (global.__nav.navigateTo || []).some((u) => u.indexOf('/pages/task-detail/index?instance_id=5061') >= 0 && u.indexOf('team_id=' + TEAM_1) >= 0),
        'goDetail 应跳任务详情（带 team_id），实际 ' + JSON.stringify(global.__nav.navigateTo),
      );
    },
    async ok(db, page, w, role) {
      assert.strictEqual(page.data.teamIdx, 0, role + ' 收尾应停在具体店');
    },
  },

  {
    //  老板批·详情页协作区单人收起模式标签：会签/或签是多人指派语义，
    // 显示成「会签 · 1 名负责人」，员工看不懂。多人会签仍保留标签。
    rel: 'pages/task-detail/index', label: '协作区：单人任务收起会签标签、多人保留', perm: 'team.view',
    async seed(db, w, role) {
      const other = w[role === 'owner' ? 'staff' : 'owner'];
      const due = await todayStr() + 'T18:00:00+08:00';
      await seedCanon(db, 'task_instances', [
        { id: 5072, team_id: TEAM_1, name: '交接班会签（单人班）', origin: 'handover', mode: 1, assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'store', due_at: due, completed_at: null, completed_by: [], creator_id: null, created_at: await todayStr(), deleted: false },
        { id: 5073, team_id: TEAM_1, name: '交接班会签（多人班）', origin: 'handover', mode: 1, assignee_id: w.seats[role], assignee_ids: [w.seats[role], MEMBER_4], status: 'pending', target: 'store', due_at: due, completed_at: null, completed_by: [], creator_id: null, created_at: await todayStr(), deleted: false },
      ]);
    },
    boot(page) { page.onLoad({ instance_id: 5072, team_id: TEAM_1 }); },
    act(page, w, role) {
      assert.strictEqual(page.data.totalCount, 1, role + ' 前置：单人班应只有 1 名负责人');
      assert.strictEqual(page.data.modeText, '', role + ' 单人任务不应显示会签/或签，实际 ' + page.data.modeText);
    },
    async ok(db, page) {
      page.onLoad({ instance_id: 5073, team_id: TEAM_1 });
      await waitFor(() => Number(page.data.instance && page.data.instance.id) === 5073, 4000);
      assert.strictEqual(page.data.totalCount, 2, '前置：多人班应有 2 名负责人');
      assert.strictEqual(page.data.modeText, '会签', '多人会签应保留标签');
    },
  },

  {
    //  老板批·系统建单创建人统一显示「系统」：判据从「creator_id === 0」改为
    // 「origin ≠ manual」——task_instances.creator_id 有 FK→users.id，系统身份根本写不进 0，
    // manual 单缺创建人仍出「未知」（禁把「没记创建人」美化成系统建的）。
    rel: 'pages/task-detail/index', label: '创建人文案：系统建单（origin≠manual）出「系统」、manual 缺人仍出「未知」', perm: 'team.view',
    async seed(db, w, role) {
      await seedCanon(db, 'task_instances', [
        { id: 5071, team_id: TEAM_1, name: '营业前检查（系统生成）', origin: 'handover', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: await todayStr() + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: null, created_at: await todayStr(), deleted: false },
      ]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5071, team_id: TEAM_1 }); },
    act(page, w, role) {
      assert.ok(page.data.instance, '系统建的任务应能加载（负责人＝本人）');
      assert.strictEqual(page.data.instance.creator_id, null, '本用例世界＝origin handover + creator_id NULL');
      assert.strictEqual(page.data.instance._creator_name, '系统',
        role + ' 系统建单在详情页应显示「系统」，实际 ' + page.data.instance._creator_name);
    },
    async ok(db, page, w, role) {
      // 真空值走另一条判据分支（未加载实例，直接点函数面，禁与系统建单混成同一回落）
      assert.strictEqual(page.memberName(null), '未知', 'null 创建人≠系统建单，禁美化');
      assert.strictEqual(page.memberName(''), '未知', '空串创建人≠系统建单（Number("")===0 的同族 fail-open）');
      assert.strictEqual(page.memberName(undefined), '未知', '未下发创建人应如实「未知」');
      const ownerName = page.memberName(OWNER);
      assert.ok(ownerName && ownerName !== '系统' && ownerName !== '未知',
        '真实 userId 应解析成姓名，不落两档回落，实际 ' + ownerName);
    },
  },
  {
    //  批2（「全量落地」）：逾期/全部档列表按清单分组。
    // 四条口径各有样本：① 店级清单（8901）取本店目录名；② 全局清单（8902 team_id 空 + scope=global，
    // 批0 新增）与店级清单同表可见、同规则成组；③ 未挂清单（8803）落「未分类」；
    // ④ 挂了目录里查不到的清单 id（8804→8999，清单已软删——实例是快照不回写）同样落「未分类」，
    // 「未分类」恒末位。组名店名前缀与卡片 `_teamName` 同源（管理角色默认「全店」tab 有前缀、店员无）。
    // 目录补拉只按任务所属店且限当前可见店 ⇒ 本世界只应产生 TEAM_1 一份缓存。
    rel: 'pages/task/index/index', label: '列表按清单分组（店级/全局/未分类末位 + 组名口径）', perm: 'team.view',
    async seed(db, w, role) {
      const t = await todayStr();
      const ts = t + 'T00:00:00+08:00';
      await seedCanon(db, 'task_lists', [
        { id: 8901, team_id: TEAM_1, scope: 'store', name: '日常运营', icon: '📋', members: [{ user_id: w.seats[role], role: 'owner' }], custom_fields: [], created_by: w.seats[role], created_at: ts, updated_at: ts, deleted: false, deleted_at: null },
        { id: 8902, team_id: null, scope: 'global', name: '全店通用标准', icon: '🌐', members: [], custom_fields: [], created_by: OWNER, created_at: ts, updated_at: ts, deleted: false, deleted_at: null },
      ]);
      await seedCanon(db, 'task_instances', [
        { id: 8801, team_id: TEAM_1, task_list_id: 8901, name: '开店检查', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: ts, deleted: false },
        { id: 8802, team_id: TEAM_1, task_list_id: 8902, name: '全店卫生标准', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: ts, deleted: false },
        { id: 8803, team_id: TEAM_1, task_list_id: null, name: '临时事项', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: ts, deleted: false },
        { id: 8804, team_id: TEAM_1, task_list_id: 8999, name: '清单已删的活', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: ts, deleted: false },
      ]);
    },
    boot(page) { page.onLoad({}); page.onShow(); },
    async act(page, w, role) {
      await waitFor(() => !page.data.listLoading && page.data.viewGroups.length > 0, 8000);
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      const isAdmin = role === 'owner' || role === 'manager';
      // 管理角色默认「全店」tab ⇒ 卡片带店名前缀，组头取同一前缀；店员「我负责的」无前缀
      assert.strictEqual(page.data.tab, isAdmin ? 'all' : 'mine', role + ' 默认 tab 应与角色匹配');
      const pfx = isAdmin ? TEAM_1_NAME + ' · ' : '';
      const groups = page.data.viewGroups;
      const idsIn = (label) => {
        const g = groups.find((x) => x.label === label);
        return g ? g.rows.map((r) => String(r.id)).sort() : null;
      };
      assert.strictEqual(groups.length, 3, role + ' 应分成 3 组（日常运营/全店通用标准/未分类），实际 ' + JSON.stringify(groups.map((g) => g.label)));
      assert.deepStrictEqual(idsIn(pfx + '日常运营'), ['8801'], '店级清单组应只含本店清单任务');
      assert.deepStrictEqual(idsIn(pfx + '全店通用标准'), ['8802'], '全局清单应在本店目录里出现并单独成组');
      assert.deepStrictEqual(idsIn('未分类'), ['8803', '8804'], '未挂清单 + 目录查不到的 id 应统一落未分类');
      assert.strictEqual(groups[groups.length - 1].label, '未分类', '未分类组必须恒末位');
      groups.forEach((g) => assert.strictEqual(g.count, g.rows.length, '组头计数应等于组内条数'));
      // 补拉的目录缓存按店收敛：本世界只有 TEAM_1 一个可见店
      assert.deepStrictEqual(Object.keys(page._listNameMaps || {}), [String(TEAM_1)], '清单目录应按可见店各拉一份');
      // 平铺源与分组源同源（WXML 空态判 viewItems、渲染走 viewGroups，两者必须同一批）
      assert.strictEqual(
        groups.reduce((n, g) => n + g.rows.length, 0), page.data.viewItems.length,
        '分组条数应等于当前视图条数',
      );
    },
    async ok(db, page, w, role) {
      assert.strictEqual(page.data.viewItems.length, 4, role + ' 未完成视图应 4 条');
    },
  },
  {
    //  批2 配套：切完成态后分组须随新视图整体重建（禁留上一视图的组），
    // 且分组改造后卡片整行 goDetail 仍可跳转（WXML 里 bindtap 挂在组内 s-card 上，data-* 由 t 提供）。
    rel: 'pages/task/index/index', label: '切完成态后分组重建 + 组内卡片进详情', perm: 'team.view',
    async seed(db, w, role) {
      const t = await todayStr();
      const ts = t + 'T00:00:00+08:00';
      await seedCanon(db, 'task_lists', [
        { id: 8911, team_id: TEAM_1, scope: 'store', name: '周务', icon: '📋', members: [{ user_id: w.seats[role], role: 'owner' }], custom_fields: [], created_by: w.seats[role], created_at: ts, updated_at: ts, deleted: false, deleted_at: null },
      ]);
      await seedCanon(db, 'task_instances', [
        { id: 8811, team_id: TEAM_1, task_list_id: 8911, name: '周盘点', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: ts, deleted: false },
        { id: 8812, team_id: TEAM_1, task_list_id: null, name: '临时采购', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: ts, deleted: false },
        { id: 8813, team_id: TEAM_1, task_list_id: 8911, name: '上周周盘', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'verified', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: t + 'T09:00:00+08:00', completed_by: [w.seats[role]], creator_id: MEMBER_1, created_at: ts, deleted: false },
      ]);
    },
    boot(page) { page.onLoad({}); page.onShow(); },
    async act(page, w, role) {
      await waitFor(() => !page.data.listLoading && page.data.viewGroups.length > 0, 8000);
      const before = page.data.viewGroups.map((g) => g.label);
      assert.ok(before.some((l) => l.indexOf('周务') >= 0) && before.some((l) => l === '未分类'), role + ' 未完成视图应有「周务」与「未分类」两组，实际 ' + JSON.stringify(before));
      // 切「已完成」：只剩 8813（挂周务清单），未分类组须整体消失而非残留空组
      page.onStatusDropdownChange({ detail: { value: [1] } });
      assert.strictEqual(page.data.statusFilter, 'completed', '应切到已完成');
      await waitFor(() => !page.data.listLoading && page.data.viewGroups.length === 1, 8000);
      const g = page.data.viewGroups[0];
      assert.deepStrictEqual(g.rows.map((r) => String(r.id)), ['8813'], role + ' 已完成视图应只剩该条');
      assert.ok(g.label.indexOf('周务') >= 0, '组名应仍为所属清单，实际 ' + g.label);
      assert.strictEqual(page.data.viewItems.length, 1, '平铺源应同步收缩（禁旧视图残留）');
      // 组内卡片点击：data-id/data-team 由组内行提供，跳转仍带 team_id
      page.goDetail({ currentTarget: { dataset: { id: String(g.rows[0].id), team: g.rows[0].team_id } } });
      assert.ok(
        (global.__nav.navigateTo || []).some((u) => u.indexOf('/pages/task-detail/index?instance_id=8813') >= 0 && u.indexOf('team_id=' + TEAM_1) >= 0),
        role + ' 组内卡片应能进详情，实际 ' + JSON.stringify(global.__nav.navigateTo),
      );
    },
    async ok(db, page, w, role) {
      assert.strictEqual(page.data.statusFilter, 'completed', role + ' 收尾应停在已完成视图');
    },
  },
  {
    // 核验型任务提交后停在 submitted（待核验），而「我负责的」只按
    //   assignee_ids 命中本人 ⇒ 待核验任务的责任人是员工，老板在里面恒空。
    //   管理角色（owner/manager）额外有「待核验」tab：下推 status='submitted'（服务端管理态跨店全量）。
    rel: 'pages/task/index/index', label: '待核验 tab（仅管理角色 + status 下推）', perm: 'team.view',
    async seed(db, w, role) {
      const t = await todayStr();
      const ts = t + 'T00:00:00+08:00';
      await seedCanon(db, 'task_instances', [
        { id: 8831, team_id: TEAM_1, name: '等老板核验的活', assignee_id: MEMBER_3, assignee_ids: [MEMBER_3], status: 'submitted', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: ts, deleted: false },
        { id: 8832, team_id: TEAM_1, name: '自己的待办', assignee_id: w.seats[role], assignee_ids: [w.seats[role]], status: 'pending', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: ts, deleted: false },
      ]);
    },
    boot(page) { page.onLoad({}); page.onShow(); },
    async act(page, w, role) {
      await waitFor(() => !page.data.listLoading, 8000);
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      const isAdmin = role === 'owner' || role === 'manager';
      const keys = page.data.tabList.map((x) => x.key);
      assert.strictEqual(keys.indexOf('verify') >= 0, isAdmin,
        role + ' 的「待核验」tab 可见性应与管理角色一致，实际 ' + JSON.stringify(keys));
      if (!isAdmin) return;
      assert.strictEqual(keys.indexOf('verify') < keys.indexOf('mine'), true, '「待核验」应排在「我负责的」之前');
      // 切到「待核验」：只见 submitted 那条；filter 行隐藏 ⇒ filterValue 须归 'all'（禁落时间轴分支）
      page.onTabChange({ detail: { index: keys.indexOf('verify') } });
      await waitFor(() => !page.data.listLoading && page.data.viewItems.length > 0, 8000);
      assert.strictEqual(page.data.filterValue, 'all', '待核验 tab 应把 filterValue 归 all');
      assert.deepStrictEqual(page.data.viewItems.map((r) => String(r.id)), ['8831'],
        '待核验 tab 只应显示 status=submitted 的任务（8832 为 pending，不得混入）');
    },
    async ok(db, page, w, role) {
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      const isAdmin = role === 'owner' || role === 'manager';
      assert.strictEqual(page.data.tab, isAdmin ? 'verify' : 'mine', role + ' 收尾 tab 应与角色匹配');
    },
  },
  {
    // 核验人在小程序内直接核验（通过 / 驳回），走 task.manualVerify。
    //   服务端仍按 schedule.manage 鉴权，端上判定只为显隐（canVerify）。
    rel: 'pages/task-detail/index', label: '核验按钮（核验人 + 待核验态）', perm: 'team.view',
    async seed(db, w, role) {
      const t = await todayStr();
      await seedCanon(db, 'task_instances', [
        { id: 5101, team_id: TEAM_1, name: '待核验任务', assignee_id: MEMBER_3, assignee_ids: [MEMBER_3], status: 'submitted', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [], creator_id: MEMBER_1, created_at: t, deleted: false },
      ]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5101, team_id: TEAM_1 }); },
    async act(page, w, role) {
      // 〔A〕三模板恢复后 manager 持有 `task.manage` ⇒ `canViewInstance`
      // 对「creator=OWNER、assignee=STAFF」的种子**整店可见**（管理视角）；staff 因是 assignee
      // 也可见；三角色都能加载出 instance，差异落在 `isAdmin`（仅管理角色可核验）。
      await waitFor(() => !!page.data.instance, 8000);
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      const isAdmin = role === 'owner' || role === 'manager';
      assert.strictEqual(page.data.canVerify, isAdmin,
        role + ' 的核验按钮可见性应与核验人身份一致（非核验人不得看到）');
      if (!isAdmin) return;
      page.onVerifyPass();
      page._cfOk();
      // 断言以页面回读为准（act 无 db 句柄）：核验通过后 load() 重取详情 → instance.status 变 verified
      await waitFor(() => page.data.instance && page.data.instance.status === 'verified', 8000);
    },
    async ok(db, page, w, role) {
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      const isAdmin = role === 'owner' || role === 'manager';
      const t = (await db.all('test_task_instances')).find((x) => x.id === 5101);
      if (!isAdmin) {
        assert.strictEqual(t.status, 'submitted', role + ' 非核验人不得改动任务状态');
        return;
      }
      assert.strictEqual(t.status, 'verified', role + ' 核验通过应置 verified，实际 ' + t.status);
      assert.ok(t.completed_at, '核验通过应落 completed_at');
    },
  },
  {
    // 驳回 = 整单打回未签署（服务端清空 completed_by），端上按钮与「通过」同门
    //   （同一 canVerify 判据），故本用例专测驳回腿，避免该 handler 成为未驱动源点。
    rel: 'pages/task-detail/index', label: '核验驳回（核验人 + 待核验态）', perm: 'team.view',
    async seed(db, w, role) {
      const t = await todayStr();
      await seedCanon(db, 'task_instances', [
        { id: 5102, team_id: TEAM_1, name: '待驳回任务', assignee_id: MEMBER_3, assignee_ids: [MEMBER_3], status: 'submitted', target: 'fixed', due_at: t + 'T18:00:00+08:00', completed_at: null, completed_by: [MEMBER_3], creator_id: MEMBER_1, created_at: t, deleted: false },
      ]);
    },
    boot(page, w) { page.onLoad({ instance_id: 5102, team_id: TEAM_1 }); },
    async act(page, w, role) {
      // 同上：三模板恢复后 manager 持 task.manage ⇒ 整店可见；差异仍只在 isAdmin（仅 owner 可核验）
      await waitFor(() => !!page.data.instance, 8000);
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      const isAdmin = role === 'owner' || role === 'manager';
      if (!isAdmin) return;
      page.onVerifyReject();
      page._cfOk();
      await waitFor(() => page.data.instance && page.data.instance.status === 'rejected', 8000);
    },
    async ok(db, page, w, role) {
      // 〔A〕三枚成员角色模板恢复：manager 持 `task.manage` ⇒ 端上 `_isVerifier` 与 _applyAdminTabs
      // 一并恢复「owner || manager」判据；staff 无 task.manage ⇒ 不可核验。
      const isAdmin = role === 'owner' || role === 'manager';
      const t = (await db.all('test_task_instances')).find((x) => x.id === 5102);
      if (!isAdmin) {
        assert.strictEqual(t.status, 'submitted', role + ' 非核验人不得改动任务状态');
        return;
      }
      assert.strictEqual(t.status, 'rejected', role + ' 驳回应置 rejected，实际 ' + t.status);
      assert.strictEqual(t.completed_at, null, '驳回应清 completed_at');
      assert.ok(!t.completed_by || t.completed_by.length === 0,
        role + ' 驳回应整单清空签署名单（打回未签署），实际 ' + JSON.stringify(t.completed_by));
    },
  },
];

runOps(OP_SPECS);
