//
// 一条用户故事 = 一条跨角色步骤链（flow-runner.runFlow）。
// 后端口径（新后端 server/app/controllers/TasksController.ts + services/TaskService.ts）：
//   - task.template.upsert 单店需 schedule.manage（owner/manager）→ { template_id, template }；name 必填。
//   - task.template.list 本店成员可见 enabled 模板（含全局）；owner/manager 额外可见停用模板。
//   - task.create 手动任务（target='fixed'）：assignee_ids 需本店 active 成员；creator_id=本人 → { instance_id, instance }。
//   - task.submit 手动任务（template_id=null）→ `!template` 直接 verified（免核验）→ { instance_id, status:'verified' }。
//   - task.complete mode=2 或签：任一负责人完成 → status verified + completed_at。
//   - task.list：owner/manager 全店，staff 仅本人。
const { MANAGER, STAFF, TEAM_1, MEMBER_1, MEMBER_2, MEMBER_3 } = require('./fixtures/ids');
const { runFlow } = require('./flow-runner');
const { call } = require('./harness');
const assert = require('node:assert');

// ---------- ① 循环任务模板：老板建模板 → 列表可见 ----------
runFlow('循环任务模板：老板新建 simple 模板 → 列表可见', [
  {
    role: 'owner',
    act: async (ctx) => {
      const r = await call('task.template.upsert', {
        team_id: TEAM_1, name: '每日开店巡查', type: 'simple',
        cycle_type: 'daily', due_time: '09:00', target: 'fixed', assignee_ids: [MEMBER_3],
      });
      ctx.template_id = r.template_id;
      return r;
    },
    async assert(db, r, ctx) {
      assert.ok(r.template_id, '应返回 template_id');
      const tpl = (await db.all('test_task_templates')).find((t) => t.id === r.template_id);
      assert.ok(tpl, '模板应落库 task_templates');
      assert.strictEqual(tpl.name, '每日开店巡查', '模板名应落库');
      // 注：断言取响应 DTO 而非 DB 行——库列由迁移 146 删除，断言库列会耦合「迁移是否已执行」。
      assert.ok(!('ai_check' in r.template), 'D4：模板 DTO 不再下发 ai_check');
      assert.strictEqual(tpl.scope, 'store', '单店模板 scope=team');
      assert.strictEqual(tpl.team_id, TEAM_1, '模板应归属 st_1');
    },
  },
  {
    role: 'owner',
    act: async () => call('task.template.list', { team_id: TEAM_1 }),
    assert(db, r, ctx) {
      const mine = r.templates.find((t) => t.id === ctx.template_id);
      assert.ok(mine, '模板列表应含刚建模板');
    },
  },
]);

// ---------- ② 手动任务：店员建任务 → 提交直通 verified（无模板免核验） ----------
runFlow('手动任务提交：店员建任务 → 提交 → verified（无模板直通）', [
  {
    role: 'staff',
    act: async (ctx) => {
      const r = await call('task.create', {
        team_id: TEAM_1, name: '擦拭货架', assignee_ids: [MEMBER_3], priority: 'P1',
      });
      ctx.instance_id = r.instance_id;
      return r;
    },
    async assert(db, r, ctx) {
      assert.ok(r.instance_id, '应返回 instance_id');
      const inst = (await db.all('test_task_instances')).find((x) => x.id === r.instance_id);
      assert.strictEqual(inst.status, 'pending', '新建手动任务应为 pending');
      assert.strictEqual(inst.origin, 'manual', '应标记 origin=manual');
      // 人员列（creator_id／assignee_id）取值域＝members.id（席位），不是 users.id
      assert.strictEqual(inst.creator_id, MEMBER_3, '创建人应为店员席位');
      assert.strictEqual(inst.assignee_id, MEMBER_3, '负责人应为店员席位');
      assert.strictEqual(inst.template_id, null, '手动任务 template_id=null');
    },
  },
  {
    role: 'staff',
    act: async (ctx) => call('task.submit', { team_id: TEAM_1, instance_id: ctx.instance_id }),
    async assert(db, r, ctx) {
      assert.strictEqual(r.status, 'verified', '无模板 submit 应直通 verified');
      assert.ok(!('ai_check' in r), 'D4：无模板 submit 响应不再回 ai_check');
      const inst = (await db.all('test_task_instances')).find((x) => x.id === ctx.instance_id);
      assert.strictEqual(inst.status, 'verified', '任务最终态 verified');
      assert.ok(inst.completed_at, '应写 completed_at');
    },
  },
]);

// ---------- ③ 手动任务完成：或签 mode=2 → complete → verified ----------
runFlow('手动任务完成：店员建任务 → complete → verified', [
  {
    role: 'staff',
    act: async (ctx) => {
      const r = await call('task.create', { team_id: TEAM_1, name: '补货', assignee_ids: [MEMBER_3] });
      ctx.instance_id = r.instance_id;
      return r;
    },
  },
  {
    role: 'staff',
    act: async (ctx) => call('task.complete', { team_id: TEAM_1, instance_id: ctx.instance_id }),
    async assert(db, r, ctx) {
      assert.strictEqual(r.status, 'verified', 'complete 应返回 verified');
      assert.strictEqual(r.completed, true, '应标记 completed=true');
      const inst = (await db.all('test_task_instances')).find((x) => x.id === ctx.instance_id);
      assert.strictEqual(inst.status, 'verified', '任务最终态 verified');
      assert.ok(inst.completed_at, '或签应写 completed_at');
      // mode=2 或签不写 completed_by（仅 mode=1 会签才逐人签署记录）
    },
  },
]);

// ---------- ④ 会签 mode=1：两人会签，第一人 done 待第二人，第二人 verified ----------
runFlow('手动任务会签：mode=1 两人会签 → 首签待第二人 → 次签 verified', [
  {
    role: 'owner',
    act: async (ctx) => {
      // 老板建任务，指派 staff + manager 两位负责人会签
      const r = await call('task.create', {
        team_id: TEAM_1, name: '双人盘点', assignee_ids: [MEMBER_3, MEMBER_2], mode: 1,
      });
      ctx.instance_id = r.instance_id;
      return r;
    },
    async assert(db, r, ctx) {
      const inst = (await db.all('test_task_instances')).find((x) => x.id === r.instance_id);
      assert.strictEqual(inst.mode, 1, 'mode 应为 1（会签）');
      assert.deepStrictEqual(inst.assignee_ids, [MEMBER_3, MEMBER_2], '应指派两位负责人');
    },
  },
  {
    role: 'staff',
    act: async (ctx) => call('task.complete', { team_id: TEAM_1, instance_id: ctx.instance_id }),
    async assert(db, r, ctx) {
      assert.strictEqual(r.completed, false, '首签不应 completed（待第二人）');
      const inst = (await db.all('test_task_instances')).find((x) => x.id === ctx.instance_id);
      assert.strictEqual(inst.status, 'pending', '首签后仍 pending');
      assert.deepStrictEqual(inst.completed_by, [MEMBER_3], 'completed_by 应记录首签人席位');
    },
  },
  {
    role: 'manager',
    act: async (ctx) => call('task.complete', { team_id: TEAM_1, instance_id: ctx.instance_id }),
    async assert(db, r, ctx) {
      assert.strictEqual(r.completed, true, '次签应 completed');
      assert.strictEqual(r.status, 'verified', '全部会签后 verified');
      const inst = (await db.all('test_task_instances')).find((x) => x.id === ctx.instance_id);
      assert.strictEqual(inst.status, 'verified', '任务最终态 verified');
      assert.strictEqual(inst.completed_by.length, 2, 'completed_by 应含两人');
    },
  },
]);
