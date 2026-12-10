// 页面驱动 · 表单数据（「有的我默认是不需要看的」＝下拉多选 + 记住状态 + 只列选中表单）
// 覆盖四档＝本页交互全集：进页渲染（全量）、勾选→确定（落 storage + 即时过滤）、全选/清空/取消关闭（草稿不动生效集）、
const assert = require('node:assert');
const { runOps, seedFull, stest } = require('./page-driven-helpers');
const { call, resetDb, setupApp, asActor, flush, seedCanon, makeRecord } = require('./harness');
const { MEMBER_3, STAFF, TEAM_1, TEAM_1_NAME } = require('./fixtures/ids');

// storage 键与页面常量同值（页面侧 SCHEMA_FILTER_KEY）
const FILTER_KEY = 'form_data.schema_ids';
const SCHEMA_ON = 9201;    // 上班打卡表单
const SCHEMA_TASK = 9202;  // 任务完成表单
const SUB_ON_1 = 9301;
const SUB_TASK = 9302;
const SUB_ON_2 = 9303;

const RULES_ON = [
  { field: 'field_1', title: '在岗状态', type: 'single_select', options: ['正常', '异常'], required: true },
];
const RULES_TASK = [
  { field: 'field_1', title: '完成说明', type: 'textarea', required: false },
];

/** 两张已发布表单 + 三条提交（两条属打卡表单、一条属任务表单），供过滤与注名断言。 */
async function seedForms(db, w) {
  await seedCanon(db, 'form_schemas', [
    makeRecord('form_schemas', {
      id: SCHEMA_ON, name: '上班打卡表单', description: null, form_rules: RULES_ON,
      status: 'published', current_version: 1, created_by: w.owner, updated_by: null,
    }),
    makeRecord('form_schemas', {
      id: SCHEMA_TASK, name: '任务完成表单', description: null, form_rules: RULES_TASK,
      status: 'published', current_version: 1, created_by: w.owner, updated_by: null,
    }),
  ]);
  await seedCanon(db, 'form_schema_versions', [
    makeRecord('form_schema_versions', {
      id: 9211, schema_id: SCHEMA_ON, version: 1, name: '上班打卡表单', form_rules: RULES_ON, created_by: w.owner,
    }),
    makeRecord('form_schema_versions', {
      id: 9212, schema_id: SCHEMA_TASK, version: 1, name: '任务完成表单', form_rules: RULES_TASK, created_by: w.owner,
    }),
  ]);
  await seedCanon(db, 'form_submissions', [
    makeRecord('form_submissions', {
      id: SUB_ON_1, team_id: TEAM_1, slot: 'punch_on', ref_type: 'shift_punch', ref_id: 9401,
      schema_id: SCHEMA_ON, schema_version: 1, content: JSON.stringify({ field_1: '正常' }),
      submitted_by: w.seats.staff, submitted_at: new Date(), task_instance_id: null,
    }),
    makeRecord('form_submissions', {
      id: SUB_TASK, team_id: TEAM_1, slot: 'task_complete', ref_type: 'task_instance', ref_id: 9402,
      schema_id: SCHEMA_TASK, schema_version: 1, content: JSON.stringify({ field_1: '已对账' }),
      submitted_by: w.seats.owner, submitted_at: new Date(), task_instance_id: null,
    }),
    makeRecord('form_submissions', {
      id: SUB_ON_2, team_id: TEAM_1, slot: 'punch_on', ref_type: 'shift_punch', ref_id: 9403,
      schema_id: SCHEMA_ON, schema_version: 1, content: JSON.stringify({ field_1: '异常' }),
      submitted_by: w.seats.staff, submitted_at: new Date(), task_instance_id: null,
    }),
  ]);
}

/** 勾选事件对象：WXML 行用 data-id 携带表单 id（字符串），页面侧 Number 化。 */
function toggleEvent(id) {
  return { currentTarget: { dataset: { id: String(id) } } };
}

const OP_SPECS = [
  {
    rel: 'pages/form-data/index',
    label: '进页全量渲染（表单清单 + 提交行 + 当时版本规则快照 + 提交人注名）',
    roles: ['owner'],
    async seed(db, w) { await seedForms(db, w); },
    boot(page) { page.onLoad({}); page.onShow(); },
    act() {},
    async assert(db, page) {
      const d = page.data;
      assert.strictEqual(d.schemas.length, 2, '应拉到两张表单作筛选数据源');
      assert.strictEqual(d.rows.length, 3, '未选＝不限表单，三条提交全列出');
      assert.strictEqual(d.total, 3);
      assert.strictEqual(d.selectedIds.length, 0, '无 storage 记录时生效集为空＝不限表单');
      assert.ok(String(d.filterText).indexOf('表单：全部') === 0, `触发器文案应为全部口径，实际: ${d.filterText}`);
      assert.strictEqual(d.rows[0].rules.length, 1, '填写内容须按当时版本规则渲染（禁空规则退化成值倾倒）');
      assert.strictEqual(d.rows[0].schemaName, '上班打卡表单');
      assert.strictEqual(d.rows[0].submitterName, '店员', '提交人取真实归属人（submitted_by），非兜底「系统」');
      assert.strictEqual(d.rows[0].submitterId, String(MEMBER_3), '提交人 id 取值域＝members.id（店员席位）');
    },
  },
  {
    rel: 'pages/form-data/index',
    label: '下拉多选：勾选一项→确定（生效集收窄 + 落 storage + 只列选中表单）',
    roles: ['owner'],
    async seed(db, w) { await seedForms(db, w); },
    boot(page) { page.onLoad({}); page.onShow(); },
    act(page) {
      page.openSchemaSheet();
      page.onDraftToggle(toggleEvent(SCHEMA_TASK));
      page.confirmSheet();
    },
    async assert(db, page) {
      const d = page.data;
      assert.deepStrictEqual(d.selectedIds, [SCHEMA_TASK], '确定即把草稿落为生效集');
      assert.deepStrictEqual(global.__storage[FILTER_KEY], [SCHEMA_TASK], '选中状态须记住（落本机 storage）');
      assert.strictEqual(d.rows.length, 1, '只列出选中的表单：另两条属打卡表单的提交须被过滤掉');
      assert.strictEqual(d.rows[0].schemaName, '任务完成表单');
      assert.strictEqual(d.filterText, '表单：已选 1/2');
      assert.strictEqual(d.sheetOpen, false, '确定后弹层关闭');
    },
  },
  {
    rel: 'pages/form-data/index',
    label: '弹层草稿：全选/清空只改草稿，关闭不写生效集与 storage',
    roles: ['owner'],
    async seed(db, w) { await seedForms(db, w); },
    boot(page) { page.onLoad({}); page.onShow(); },
    act(page) {
      page.openSchemaSheet();
      page.onDraftSelectAll();
      // 服务端 form_schema.list 按 id 倒序（新表单在前），草稿顺序随数据源，故按集合比对
      assert.deepStrictEqual([...page.data.draftIds].sort((a, b) => a - b), [SCHEMA_ON, SCHEMA_TASK], '全选＝草稿覆盖全部表单项');
      assert.strictEqual(page.data.draftOptions[0].checked, true, '勾选态须在数据侧算好（WXML 无 includes）');
      page.onDraftClearAll();
      assert.deepStrictEqual(page.data.draftIds, [], '清空只清草稿');
      page.onSheetClose();
    },
    async assert(db, page) {
      assert.deepStrictEqual(page.data.selectedIds, [], '未点确定＝生效集不变');
      assert.strictEqual(global.__storage[FILTER_KEY], undefined, '未点确定＝不写 storage，禁把草稿当状态持久化');
      assert.strictEqual(page.data.sheetOpen, false);
      assert.strictEqual(page.data.rows.length, 3, '列表仍是进页时的全量');
    },
  },
  {
    rel: 'pages/form-data/index',
    label: '记住状态：上次多选在进页即生效（跨会话）',
    roles: ['owner'],
    async seed(db, w) {
      await seedForms(db, w);
      global.__storage[FILTER_KEY] = [SCHEMA_ON];
    },
    boot(page) { page.onLoad({}); page.onShow(); },
    act() {},
    async assert(db, page) {
      assert.deepStrictEqual(page.data.selectedIds, [SCHEMA_ON], 'storage 里的选中集须进页读回');
      assert.strictEqual(page.data.rows.length, 2, '只列选中表单＝打卡表单的两条提交');
      assert.strictEqual(page.data.filterText, '表单：已选 1/2');
    },
  },
  {
    rel: 'pages/form-data/index',
    label: '已删表单剔除：隐形筛选条件不许留（选中集与 storage 同步收窄）',
    roles: ['owner'],
    async seed(db, w) {
      await seedForms(db, w);
      global.__storage[FILTER_KEY] = [SCHEMA_ON, 999];
    },
    boot(page) { page.onLoad({}); page.onShow(); },
    act() {},
    async assert(db, page) {
      assert.deepStrictEqual(page.data.selectedIds, [SCHEMA_ON], '界面上看不见的表单 id 须被剔除');
      assert.deepStrictEqual(global.__storage[FILTER_KEY], [SCHEMA_ON], '剔除结果须同步落盘，禁隐形条件长期生效');
      assert.strictEqual(page.data.rows.length, 2, '剔除后过滤口径不变（仍列打卡表单的提交）');
    },
  },
  {
    rel: 'pages/mine/mine',
    label: '更多页入口（goFormData → form-data/index，老板专属）',
    roles: ['owner'],
    boot(page) { page.onLoad({}); },
    act(page) { page.goFormData(); },
    async assert(db, page) {
      const navs = (global.__nav && global.__nav.navigateTo) || [];
      assert.ok(navs.some((u) => String(u).indexOf('/pages/form-data/index') === 0),
        `入口应跳表单数据页，实际导航: ${JSON.stringify(navs)}`);
    },
  },
];

runOps(OP_SPECS);

// ── 契约段：直调三枚 action 取服务端口径（老板全局视图 + 多选过滤 + 非老板 403）──

stest('[契约] form_submission.list：多选过滤 / 空数组＝不限 / 隐形条件＝不限 / 非老板 403', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db);
  await seedForms(db, w);
  asActor(w.owner);

  const all = await call('form_submission.list', { page: 1, page_size: 20 }, w.owner);
  assert.strictEqual(all.total, 3, '老板全局视图＝跨店全量');
  assert.strictEqual(all.records[0].submitted_by, w.seats.staff);
  assert.strictEqual(all.records[0].submitter_name, '店员', '展示名由服务端批量注名，前端禁自己拼');
  assert.strictEqual(all.records[0].schema_name, '上班打卡表单');
  assert.strictEqual(all.records[0].team_name, TEAM_1_NAME);

  const one = await call('form_submission.list', { page: 1, page_size: 20, schema_ids: [SCHEMA_TASK] }, w.owner);
  assert.strictEqual(one.total, 1, '多选命中一项＝只出该表单的提交');
  assert.strictEqual(one.records[0].schema_id, SCHEMA_TASK);

  const both = await call('form_submission.list', { page: 1, page_size: 20, schema_ids: [SCHEMA_ON, SCHEMA_TASK] }, w.owner);
  assert.strictEqual(both.total, 3, '选中全部＝与不限表单同结果');

  const blank = await call('form_submission.list', { page: 1, page_size: 20, schema_ids: [] }, w.owner);
  assert.strictEqual(blank.total, 3, '空数组与缺省同义＝不限表单（禁把空选当「什么都不要」筛出零行）');

  const ghost = await call('form_submission.list', { page: 1, page_size: 20, schema_ids: [999] }, w.owner);
  assert.strictEqual(ghost.total, 0, '不存在的表单 id 按过滤条件处理＝零行（隐形条件由页面侧剔除）');

  await assert.rejects(
    () => call('form_submission.list', { page: 1, page_size: 20 }, w.staff),
    (e) => e.code === 403,
    '非老板读全局提交记录须 403',
  );
  await flush();
});

stest('[契约] form_schema.list 与 form_schema.versions：筛选数据源 + 当时版本规则快照', async () => {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db);
  await seedForms(db, w);
  asActor(w.owner);

  const schemas = await call('form_schema.list', {}, w.owner);
  assert.strictEqual(schemas.length, 2, '弹层数据源＝全量表单个数小，一次拉满不分页');
  assert.ok(schemas.every((s) => typeof s.id === 'number'), '表单 id 须为整数（页面侧据此落选中集）');

  const versions = await call('form_schema.versions', { id: SCHEMA_ON }, w.owner);
  assert.strictEqual(versions.length, 1);
  assert.strictEqual(Number(versions[0].version), 1, '规则取版本快照，禁拿当前草稿重新解释历史数据');

  await assert.rejects(
    () => call('form_schema.list', {}, w.staff),
    (e) => e.code === 403,
    '非老板读表单清单须 403',
  );
  await flush();
});
