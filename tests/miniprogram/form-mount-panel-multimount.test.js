// form-mount-panel 多挂载全渲染验证（丙 · 「:72 mounts[0] 读侧语义 →
// 面板支持多挂载全渲染」）。
//
// 背景：读侧 FormSubmissionService.resolveMounts 的生效集是「最高层全集、层内 ordinal asc」，
// 一个 slot 可以回多条挂载——现网仍可触发：
//   · 同层多挂载（global / team / approval_flow 层各挂 >1 条）。
// 旧面板每 slot 只渲染 mounts[0] → 第二份清单在界面上根本不存在（admin-web 侧 FormMountPanel
// 早已逐条渲染，两端读侧语义不一致）。本用例锁死「回几条渲染几条」，并锁死单挂载零排版变化。
//
// 运行：bash scripts/run-miniprogram-tests.sh tests/miniprogram/form-mount-panel-multimount.test.js
//
// 断言口径（与 schema-form-readonly.test.js 同一套模拟器事实）：
//   · j-component 不把布尔属性落 DOM 属性，状态判定读组件实例 properties / data；
//   · 渲染产物类名带作用域前缀（`<组件名>--form-mount-panel-slot`），且组件内类名互为子串
//     （slot ⊂ slot-title），故计数用「剥前缀后按 token 精确匹配」、存在性用 [class*=...]；
//   · 自定义事件经 j-component 是 microtask 异步派发，dispatchEvent 后须等到「变更落进 data/事件已转发」的身份
//     （harness.waitFor，禁定长墙钟窗——负载下一跳即假红）。
const assert = require('node:assert');
const path = require('path');
const test = require('node:test');
const SH = require('./simulate-harness');
const { waitFor } = require('./harness');

/** 关门班变体（schema 21 v3，checklist 两项） */
const MOUNT_CLOSE = {
  mount: {
    id: 11, slot: 'handover_checklist', ref_type: 'task_template', ref_id: 7, // fixture-allow: handover_checklist, task_template  # slot/ref_type 是字符串枚举列，非主键
    schema_id: 21, version: 3, ordinal: 0, enabled: true,
    schema_name: '关门交接清单',
  },
  formRules: [
    { field: 'items', title: '检查项', type: 'checklist', required: true, items: [{ key: 'item_1', title: '现金' }, { key: 'item_2', title: '门锁' }] }, // fixture-allow: item_1, item_2  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
  ],
};
/** 非关门班变体（schema 22 v1，textarea 一项） */
const MOUNT_OTHER = {
  mount: {
    id: 12, slot: 'handover_checklist', ref_type: 'task_template', ref_id: 8, // fixture-allow: handover_checklist, task_template  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
    schema_id: 22, version: 1, ordinal: 0, enabled: true,
    schema_name: '非关门交接清单',
  },
  formRules: [{ field: 'note', title: '备注', type: 'textarea' }],
};

/** 渲染面板并把 resolveForRef 打成指定回包（每个 slot 一条）。 */
function renderPanel(responses, props) {
  SH.compile();
  const req = require(path.join(SH.BUILD, 'utils', 'request.js'));
  // 必须在 sim.load 之前打桩：面板 js 顶部 `const { call } = require('../../utils/request')`
  // 是加载期解构，加载后再改 module.exports 对它无效。
  req.call = async (_action, data) => {
    const r = responses[data.slot];
    return typeof r === 'function' ? r(data) : r;
  };
  const sim = SH.simulate();
  const id = sim.load(path.join(SH.BUILD, 'components', 'form-mount-panel', 'index'), 'component', {
    rootPath: SH.BUILD,
    compiler: 'simulate',
  });
  const comp = sim.render(id, props);
  if (!comp) throw new Error('form-mount-panel 渲染返回 undefined（编译产物缺失？）');
  comp.attach(document.createElement('div'));
  return comp;
}

/** 按 class token 精确计数（规避 `<作用域>--` 前缀与 slot/slot-title 子串包含）。 */
function countByClassToken(comp, token) {
  return [...comp.dom.querySelectorAll('[class]')].filter((el) =>
    String(el.getAttribute('class') || '').split(/\s+/).some((c) => c === token || c.endsWith(`--${token}`)),
  ).length;
}

test('多挂载回包：面板逐条渲染（不再只取 mounts[0]），标题带变体名、次条起加分隔线', async () => {
  const comp = renderPanel(
    { handover_checklist: { mounts: [MOUNT_CLOSE, MOUNT_OTHER], submissions: [] } },
    { slots: ['handover_checklist'], teamId: 1, slotTitles: { handover_checklist: '交接检查单' } }, // fixture-allow: handover_checklist  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
  );
  try {
    await comp.instance.resolve();
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms.length, 2, `两条挂载应渲染两份表单，实际 ${forms.length}`);
    assert.deepStrictEqual(forms.map((f) => f.slot), ['handover_checklist', 'handover_checklist']); // fixture-allow: handover_checklist  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
    assert.strictEqual(forms[0].title, '交接检查单 · 关门交接清单');
    assert.strictEqual(forms[1].title, '交接检查单 · 非关门交接清单');
    assert.deepStrictEqual(forms.map((f) => f.mountIndex), [0, 1]);
    // 渲染层：两个挂载块 / 两个变体标题 / 仅第二条带分隔类
    assert.strictEqual(countByClassToken(comp, 'form-mount-panel-slot'), 2, '应有 2 个挂载块');
    assert.strictEqual(countByClassToken(comp, 'form-mount-panel-slot-title'), 2, '应有 2 个变体标题');
    assert.strictEqual(comp.dom.querySelectorAll('[class*="form-mount-panel--mount-divided"]').length, 1,
      '分隔类只应落在第二条挂载上');
    assert.strictEqual(SH.queryComponents(comp, 'schema-form').length, 2, 'DOM 应出现 2 个 schema-form');
    assert.strictEqual(comp.instance.getPayload().length, 2, 'payload 逐挂载出条');
  } finally {
    comp.detach();
  }
});

test('多挂载回显：提交按 (schema_id, schema_version) 精确回填，禁把 A 变体塞进 B 变体', async () => {
  const comp = renderPanel(
    {
      handover_checklist: {
        mounts: [MOUNT_CLOSE, MOUNT_OTHER],
        submissions: [{ slot: 'handover_checklist', schema_id: 22, schema_version: 1, content: JSON.stringify({ note: '中班备注' }) }], // fixture-allow: handover_checklist  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
      },
    },
    { slots: ['handover_checklist'], teamId: 1, slotTitles: { handover_checklist: '交接检查单' } }, // fixture-allow: handover_checklist  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
  );
  try {
    await comp.instance.resolve();
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms.length, 2);
    assert.strictEqual(forms[0].formData.note, undefined, '关门变体表单不应吃到非关门变体的提交');
    assert.strictEqual(forms[1].formData.note, '中班备注', '非关门变体按 schema 命中回填');
  } finally {
    comp.detach();
  }
});

test('单挂载（常态）：标题 / 回填 / 排版与旧口径逐字节一致', async () => {
  const comp = renderPanel(
    {
      punch_on: {
        mounts: [MOUNT_CLOSE],
        submissions: [{ slot: 'punch_on', schema_id: 21, schema_version: 3, content: '{"items":{"item_1":true,"item_2":false}}' }], // fixture-allow: punch_on, item_1, item_2  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
      },
    },
    { slots: ['punch_on'], teamId: 1, slotTitles: { punch_on: '上班注意事项' } }, // fixture-allow: punch_on  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
  );
  try {
    await comp.instance.resolve();
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms.length, 1);
    assert.strictEqual(forms[0].title, '上班注意事项', '单挂载标题必须原样取 slotTitles，不拼变体名');
    assert.strictEqual(forms[0].mountIndex, 0);
    assert.deepStrictEqual(forms[0].formData.items, { item_1: true, item_2: false }, '单挂载沿用 submissions[0] 回填');
    assert.strictEqual(countByClassToken(comp, 'form-mount-panel-slot'), 1);
    assert.strictEqual(comp.dom.querySelectorAll('[class*="form-mount-panel--mount-divided"]').length, 0,
      '单挂载不应出现分隔线');
  } finally {
    comp.detach();
  }
});

test('多挂载变更路由：第二份表单的 change 只写进它自己（data-idx 定位）', async () => {
  const comp = renderPanel(
    { handover_checklist: { mounts: [MOUNT_CLOSE, MOUNT_OTHER], submissions: [] } },
    { slots: ['handover_checklist'], teamId: 1, slotTitles: { handover_checklist: '交接检查单' } }, // fixture-allow: handover_checklist  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
  );
  try {
    await comp.instance.resolve();
    const forms0 = comp.instance.data.slotForms;
    assert.strictEqual(forms0.length, 2);
    const nodes = SH.queryComponents(comp, 'schema-form');
    assert.strictEqual(nodes.length, 2);
    const emitted = [];
    comp.addEventListener('change', (e) => emitted.push(e.detail));
    nodes[1].dispatchEvent('change', { detail: { field: 'note', value: '第二份填的' } });
    // 身份＝变更落进 idx=1 那份的 formData ＋ 对外 change 已转发（下面两段断言消费的就是这两个值）
    await waitFor(() => {
      const f = comp.instance.data.slotForms;
      return f.length > 1 && f[1].formData.note === '第二份填的' && emitted.length >= 1;
    }, 3000);
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms[1].formData.note, '第二份填的', '变更应落在 idx=1 的那份');
    assert.ok(!forms[0].formData.note, 'idx=0 的那份不应被写入');
    // 首条 = 面板对外的 change；子 schema-form 同名事件也会冒泡到宿主，故只断言首条。
    // 宿主按它识别关心的字段（如关联面挂载槽）。
    assert.deepStrictEqual(emitted[0], { slot: 'handover_checklist', field: 'note', value: '第二份填的', exportKey: '' }); // fixture-allow: handover_checklist  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
  } finally {
    comp.detach();
  }
});

test('直挂字段的 mounts 元素（无 mount 子对象、schema_name 缺失）：仍全渲染，标题退化为序号', async () => {
  const comp = renderPanel(
    {
      defect_create: {
        mounts: [
          { slot: 'defect_create', schema_id: 31, version: 2, form_rules: [{ field: 'a', title: 'A', type: 'text' }] }, // fixture-allow: defect_create  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
          { slot: 'defect_create', schema_id: 32, version: 1, form_rules: [{ field: 'b', title: 'B', type: 'text' }] }, // fixture-allow: defect_create  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
        ],
        submissions: [],
      },
    },
    { slots: ['defect_create'], teamId: 1, slotTitles: {} }, // fixture-allow: defect_create  # slot 名／挂载 ref_type／checklist 项键＝字符串枚举列，非主键 id
  );
  try {
    await comp.instance.resolve();
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms.length, 2, '平铺形态同样全渲染');
    assert.strictEqual(forms[0].title, '表单 1');
    assert.strictEqual(forms[1].title, '表单 2');
    assert.strictEqual(SH.queryComponents(comp, 'schema-form').length, 2);
  } finally {
    comp.detach();
  }
});
