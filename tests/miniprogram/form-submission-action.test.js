// 任务完成表单 action 全链路（修复）：
//   form_submission.submit 以 task_instance 维度提交 → 后端经实例 template_id 回退查模板级挂载
//   （修复前：挂载定义在 task_template 级、提交数据存 task_instance 级，attach 用实例维度查不到挂载
//    → 400「未挂载」，前端 .catch(()=>null) 静默吞错，完成表单数据从未落库）；
//   form_submission.resolveForRef 同维度回显挂载+提交；会签任务两位负责人各存一份、同人重复提交更新自己那份。
// node_ratchet 显式 call 覆盖（ARCH-19）。
const test = require('node:test');
const assert = require('node:assert');
const { call, resetDb, seedWorld, withLock, seedCanon, makeRecord } = require('./harness');
const { OWNER, STAFF, TEAM_1 } = require('./fixtures/ids');

const RULES = [
  { field: 'field_1', title: '今日对账表上传', type: 'image', required: true, maxCount: 1 },
];

async function seedTaskCompleteForm(db, w) {
  await seedCanon(db, 'task_templates', [
    makeRecord('task_templates', {
      id: 9101, team_id: TEAM_1, name: '每日对账', type: 'simple', cycle_type: 'daily',
      due_time: '17:00', assignee_ids: [w.seats.owner, w.seats.staff], enabled: true, mode: 1,
      priority: 'P2', origin: 'template', scope: 'store', created_by: w.owner,
    }),
  ]);
  await seedCanon(db, 'task_instances', [
    makeRecord('task_instances', {
      id: 9101, team_id: TEAM_1, template_id: 9101, name: '9月8日对账',
      rule_text: null, threshold: 80, description: null,
      assignee_id: w.seats.owner, assignee_ids: [w.seats.owner, w.seats.staff], available_at: null, due_at: null, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: [],
      mode: 1, origin: 'manual', priority: 'P2', target: 'fixed',
      creator_id: w.seats.owner, verify_history: [],
    }),
  ]);
  await seedCanon(db, 'form_schemas', [
    makeRecord('form_schemas', {
      id: 9101, name: '对账表单', description: null, form_rules: RULES,
      status: 'published', current_version: 1, created_by: w.owner, updated_by: null,
    }),
  ]);
  await seedCanon(db, 'form_schema_versions', [
    makeRecord('form_schema_versions', {
      id: 9101, schema_id: 9101, version: 1, name: '对账表单', form_rules: RULES, created_by: w.owner,
    }),
  ]);
  await seedCanon(db, 'form_mounts', [
    makeRecord('form_mounts', {
      id: 9101, slot: 'task_complete', ref_type: 'task_template', ref_id: 9101, ordinal: 0,
      schema_id: 9101, version: 1, enabled: true, created_by: w.owner, updated_by: null,
    }),
  ]);
}

test('form_submission.submit/resolveForRef：task_instance 维度提交经模板级挂载落库，会签两人各一份', async () => {
  await withLock(async () => {
    const db = await resetDb();
    const w = await seedWorld(db);
    await seedTaskCompleteForm(db, w);

    // ① owner 提交（修复前此处 400「未挂载」，前端 catch 吞错、数据 0 落库）
    const sub1 = await call('form_submission.submit', {
      team_id: TEAM_1, slot: 'task_complete',
      ref_type: 'task_instance', ref_id: 9101,
      content: { field_1: ['/uploads/photos/owner.png'] },
    }, w.owner);
    assert.ok(sub1 && sub1.id, 'submit 应返回落库记录');
    assert.strictEqual(sub1.submitted_by, w.seats.owner);

    // ② resolveForRef 回显：挂载经 template_id 回退 1 条 + 提交 1 份
    const r1 = await call('form_submission.resolveForRef', {
      team_id: TEAM_1, slot: 'task_complete',
      ref_type: 'task_instance', ref_id: 9101,
    }, w.owner);
    assert.strictEqual(r1.mounts.length, 1, '应回退查到模板级挂载');
    assert.strictEqual(r1.submissions.length, 1, '应回显 1 份提交');
    assert.strictEqual(r1.submissions[0].submitted_by, w.seats.owner);

    // ③ 会签第二人 staff 提交 → 两份（修复前旧唯一键不含 submitted_by，第二人唯一键冲突）
    await call('form_submission.submit', {
      team_id: TEAM_1, slot: 'task_complete',
      ref_type: 'task_instance', ref_id: 9101,
      content: { field_1: ['/uploads/photos/staff.png'] },
    }, w.staff);
    const r2 = await call('form_submission.resolveForRef', {
      team_id: TEAM_1, slot: 'task_complete',
      ref_type: 'task_instance', ref_id: 9101,
    }, w.staff);
    assert.strictEqual(r2.submissions.length, 2, '会签应有 2 份提交');
    const submitters = r2.submissions.map((s) => s.submitted_by).sort((a, b) => a - b);
    assert.deepStrictEqual(submitters, [w.seats.owner, w.seats.staff].sort((a, b) => a - b));

    // ④ owner 重复提交 → upsert 更新自己那份，总数仍 2
    await call('form_submission.submit', {
      team_id: TEAM_1, slot: 'task_complete',
      ref_type: 'task_instance', ref_id: 9101,
      content: { field_1: ['/uploads/photos/owner-v2.png'] },
    }, w.owner);
    const rows = await db.all('test_form_submissions');
    assert.strictEqual(rows.length, 2, '同人重复提交应 upsert 自己那份，不新增行');
  });
});
