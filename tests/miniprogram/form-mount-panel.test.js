// form-mount-panel 多挂载全渲染 · 渲染级测试
// （丙 「:72 mounts[0] 读侧语义 → 面板支持多挂载全渲染」的验收覆盖；
//   实现落点：miniprogram/components/form-mount-panel/index.ts 的编辑态 for-mi 循环 +
//   mountTitle / pickSubmissionContent / validate 写侧闸 / onSlotFormChange 按 data-idx 路由）。
//
// 覆盖矩阵（与任务书 1:1 对应）：
//   C1 单挂载常态零变化：1 slot × 1 mount → 1 条 slotForm、title=slotTitles 原值（禁拼变体名）、
//      formData 走 submissions[0] 回填、mountIndex=0；DOM 只 1 个 schema-form、无分隔类；
//   C2 多挂载全渲染：1 slot × 2 mounts（不同 schema_id/version + 平铺单键 schema_name）→
//      2 条 slotForm，mountIndex=0/1，标题走 mountTitle（baseTitle · variant），rules 各按 mount 独立；
//   C3 多挂载回填按 (schema_id, schema_version) 精确匹配：仅一份属于 B 的提交 →
//      B 表单吃到该值、A 表单停留在初始化空值（禁把 B 塞进 A）；
//   C4 validate 写侧闸（fail-close）：多挂载下两份都填 → validate() 返回 false
//      且两份都在各自 rules[0].field 上带 '同一栏位只可填写一份表单'；只填一份 → validate() 通过，
//      getPayload() 返回 2 条同 slot 条目（未填那份 content 全空值）；
//   C5 变更路由：wxml `data-idx="{{index}}"` 上第二条 schema-form 的 change 事件
//      → 只写进 slotForms[1]，slotForms[0] 的 formData 保持不动。
//
// 与 form-mount-panel-multimount.test.js 的关系：本文件按任务书逐条独立可跑（写侧闸 C4
// = 本文件独有覆盖；C1/C2/C3/C5 亦按任务书指定口径重述），不引用也不依赖既有文件。
//
// 运行：bash scripts/run-miniprogram-tests.sh tests/miniprogram/form-mount-panel.test.js
//   （= `node --import tsx --test ...`；.mts 桥动态 import 需 tsx 把 `.js` 解析回 `.ts`，
//     裸 `node --test` 会卡在 ERR_MODULE_NOT_FOUND baseline_tables.js）
//
// 断言口径（同 schema-form-readonly.test.js / multimount 一套模拟器事实）：
//   · j-component 布尔属性不落 DOM，状态读组件实例 properties / data；
//   · DOM class 判定用 [class*=...] 子串选择器；组件内类带 `form-mount-panel--` 前缀；
//   · 自定义事件经 j-component 是 microtask 异步派发，dispatchEvent 后须等到「变更落进 data」这一身份
//     （harness.waitFor，禁定长墙钟窗——负载下一跳即假红）。
const assert = require('node:assert');
const path = require('node:path');
const test = require('node:test');
const SH = require('./simulate-harness');
const { waitFor } = require('./harness');

/** 变体 A：schema 21 v3、字段 noteA（text 非必填，避免 required 校验干扰写侧闸断言）。 */
const MOUNT_A = {
  mount: {
    id: 11, slot: 'handover_checklist', ref_type: 'task_template', ref_id: 7,
    schema_id: 21, version: 3, ordinal: 0, enabled: true,
    schema_name: '关门交接清单',
  },
  formRules: [{ field: 'noteA', title: '备注 A', type: 'text' }],
};

/** 变体 B：schema 22 v1、字段 noteB（与 A 不同 schema/版本/字段名，用于回填精确匹配 + anchor 区分）。 */
const MOUNT_B = {
  mount: {
    id: 12, slot: 'handover_checklist', ref_type: 'task_template', ref_id: 8,
    schema_id: 22, version: 1, ordinal: 0, enabled: true,
    schema_name: '非关门交接清单',
  },
  formRules: [{ field: 'noteB', title: '备注 B', type: 'textarea' }],
};

/** 渲染面板并把 form_submission.resolveForRef 打成指定回包（每个 slot 一条）。 */
function renderPanel(responses, props) {
  SH.compile();
  const req = require(path.join(SH.BUILD, 'utils', 'request.js'));
  // 打桩必须在 sim.load 之前：面板 js 顶部 `const { call } = require('../../utils/request')`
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

const BASE_PROPS = {
  slots: ['handover_checklist'],
  teamId: 1,
  slotTitles: { handover_checklist: '交接检查单' },
};

// ── C1 单挂载常态零变化（回归护栏）────────────────────────────────
test('C1 单挂载：1 条 slotForm、title 取 slotTitles 原值、formData 走 submissions[0]、mountIndex=0', async () => {
  const comp = renderPanel(
    {
      handover_checklist: {
        mounts: [MOUNT_A],
        submissions: [{
          slot: 'handover_checklist',
          schema_id: 21, schema_version: 3,
          content: JSON.stringify({ noteA: '上班备注' }),
        }],
      },
    },
    BASE_PROPS,
  );
  try {
    await comp.instance.resolve();
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms.length, 1, `单挂载只应产 1 条 slotForm，实际 ${forms.length}`);
    assert.strictEqual(forms[0].title, '交接检查单',
      '单挂载标题必须原样取 slotTitles，不拼变体名（回归护栏：与旧 mounts[0] 口径逐字节一致）');
    assert.ok(!forms[0].title.includes(' · '), '单挂载标题禁止出现变体分隔符');
    assert.strictEqual(forms[0].mountIndex, 0);
    assert.strictEqual(forms[0].formData.noteA, '上班备注', '单挂载沿用 submissions[0] 回填');
    // DOM：仅 1 个 schema-form、无分隔类
    assert.strictEqual(SH.queryComponents(comp, 'schema-form').length, 1);
    assert.strictEqual(
      comp.dom.querySelectorAll('[class*="form-mount-panel--mount-divided"]').length, 0,
      '单挂载（mountIndex=0）不加分隔类',
    );
  } finally {
    comp.detach();
  }
});

// ── C2 多挂载全渲染 ────────────────────────────────────────────
test('C2 多挂载：1 slot × 2 mounts 全渲染，mountIndex=0/1，标题走 mountTitle，rules 各自独立', async () => {
  const comp = renderPanel(
    { handover_checklist: { mounts: [MOUNT_A, MOUNT_B], submissions: [] } },
    BASE_PROPS,
  );
  try {
    await comp.instance.resolve();
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms.length, 2, `两条挂载应渲染两份表单，实际 ${forms.length}`);
    assert.deepStrictEqual(forms.map((f) => f.mountIndex), [0, 1]);
    assert.deepStrictEqual(forms.map((f) => f.slot), ['handover_checklist', 'handover_checklist']);
    assert.strictEqual(forms[0].title, '交接检查单 · 关门交接清单');
    assert.strictEqual(forms[1].title, '交接检查单 · 非关门交接清单');
    // 各自 rules：field 名不重叠
    assert.deepStrictEqual(forms[0].rules.map((r) => r.field), ['noteA']);
    assert.deepStrictEqual(forms[1].rules.map((r) => r.field), ['noteB']);
    // DOM 层：2 个 schema-form、分隔类只落在 mountIndex>0 的那条上
    assert.strictEqual(SH.queryComponents(comp, 'schema-form').length, 2);
    assert.strictEqual(
      comp.dom.querySelectorAll('[class*="form-mount-panel--mount-divided"]').length, 1,
      '分隔类只应落在第二条挂载上',
    );
  } finally {
    comp.detach();
  }
});

// ── C3 回填按 (schema_id, schema_version) 精确匹配 ─────────────
test('C3 多挂载回填：属于 B 的提交只回填 B 表单，A 表单保持初始化空值（禁把 B 塞进 A）', async () => {
  const comp = renderPanel(
    {
      handover_checklist: {
        mounts: [MOUNT_A, MOUNT_B],
        // 唯一一份提交落在 B（schema 22 / version 1）——A 表单必须拿不到
        submissions: [{
          slot: 'handover_checklist',
          schema_id: 22, schema_version: 1,
          content: JSON.stringify({ noteB: '中班备注' }),
        }],
      },
    },
    BASE_PROPS,
  );
  try {
    await comp.instance.resolve();
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms.length, 2);
    assert.strictEqual(forms[0].formData.noteA, '', 'A 表单应停留在初始化空值（未命中）');
    assert.ok(!('noteB' in forms[0].formData), 'A 表单字段集不应混入 B 的 noteB');
    assert.strictEqual(forms[1].formData.noteB, '中班备注', 'B 表单按 (schema_id, schema_version) 命中回填');
  } finally {
    comp.detach();
  }
});

// ── C4 validate 写侧闸（fail-close）────────────────────────────
test('C4 validate 写侧闸：两份都填 → false 且两份都带错误；只填一份 → true 且 getPayload 出 2 条', async () => {
  // 场景 a：两份都填 → validate() false + 两份都带 '同一栏位只可填写一份表单'
  const compFilled = renderPanel(
    { handover_checklist: { mounts: [MOUNT_A, MOUNT_B], submissions: [] } },
    BASE_PROPS,
  );
  try {
    await compFilled.instance.resolve();
    // 通过 onSlotFormChange 走真实路由（dataset.idx 定位），分别填两份各自的字段
    compFilled.instance.onSlotFormChange({
      currentTarget: { dataset: { slot: 'handover_checklist', idx: 0 } },
      detail: { field: 'noteA', value: 'A 侧填的' },
    });
    compFilled.instance.onSlotFormChange({
      currentTarget: { dataset: { slot: 'handover_checklist', idx: 1 } },
      detail: { field: 'noteB', value: 'B 侧填的' },
    });
    const ok = compFilled.instance.validate();
    assert.strictEqual(ok, false, '同 slot 两份都填必须 fail-close（禁默默丢数据）');
    const filled = compFilled.instance.data.slotForms;
    assert.strictEqual(filled[0].errorMap.noteA, '同一栏位只可填写一份表单',
      '错误必须写到两份各自的 anchor 字段（rules[0].field）');
    assert.strictEqual(filled[1].errorMap.noteB, '同一栏位只可填写一份表单');

    // 场景 b：只填一份 → validate() true, getPayload() 出 2 条同 slot（未填那份 content 全空值）
    const compSingle = renderPanel(
      { handover_checklist: { mounts: [MOUNT_A, MOUNT_B], submissions: [] } },
      BASE_PROPS,
    );
    try {
      await compSingle.instance.resolve();
      compSingle.instance.onSlotFormChange({
        currentTarget: { dataset: { slot: 'handover_checklist', idx: 0 } },
        detail: { field: 'noteA', value: '只填 A' },
      });
      assert.strictEqual(compSingle.instance.validate(), true,
        '只填一份必须放行（未填那份不触发写侧闸；无必填字段亦无 required 报错）');
      const payload = compSingle.instance.getPayload();
      assert.strictEqual(payload.length, 2, 'getPayload 必须逐挂载出条');
      assert.deepStrictEqual(payload.map((p) => p.slot),
        ['handover_checklist', 'handover_checklist'],
        '两份 payload 的 slot 相同（丙：同 slot 多份挂载 → 同 slot 多条 payload）');
      assert.deepStrictEqual(payload[0], { slot: 'handover_checklist', content: { noteA: '只填 A' } });
      assert.deepStrictEqual(payload[1], { slot: 'handover_checklist', content: { noteB: '' } },
        '未填那份 content 保持全空值');
    } finally {
      compSingle.detach();
    }
  } finally {
    compFilled.detach();
  }
});

// ── C5 变更路由（wxml data-idx）───────────────────────────────
test('C5 变更路由：wxml data-idx=1 的 schema-form change 事件只写进 slotForms[1]', async () => {
  const comp = renderPanel(
    { handover_checklist: { mounts: [MOUNT_A, MOUNT_B], submissions: [] } },
    BASE_PROPS,
  );
  try {
    await comp.instance.resolve();
    const nodes = SH.queryComponents(comp, 'schema-form');
    assert.strictEqual(nodes.length, 2);
    // 走真实渲染路径：wxml 上 `data-idx="{{index}}"` 已把 idx 落在 exparser dataset
    nodes[1].dispatchEvent('change', { detail: { field: 'noteB', value: '第二份填的' } });
    // 身份＝变更已落进 dataset.idx=1 那份的 formData（下一步断言消费的就是它），非定长墙钟窗
    await waitFor(() => {
      const f = comp.instance.data.slotForms;
      return f.length > 1 && f[1].formData.noteB === '第二份填的';
    }, 3000);
    const forms = comp.instance.data.slotForms;
    assert.strictEqual(forms[1].formData.noteB, '第二份填的',
      '变更应落在 dataset.idx=1 那一份');
    assert.strictEqual(forms[0].formData.noteA, '',
      'idx=0 那份不受影响（slot 相同、mountIndex 不同）');
  } finally {
    comp.detach();
  }
});

// ── C6 valid 广播去重（渲染自激环根因护栏）───────────────────────
/** C6 专用：单栏必填文本，判定值随填写翻转（未填=false，填了=true）。 */
const MOUNT_REQ = {
  mount: {
    id: 13, slot: 'handover_checklist', ref_type: 'task_template', ref_id: 9,
    schema_id: 23, version: 1, ordinal: 0, enabled: true,
    schema_name: '必填清单',
  },
  formRules: [{ field: 'noteReq', title: '备注', type: 'text', required: true }],
};

// 环的三条边（page-driven-sheet-reopen 曾在此 OOM）：面板广播 valid → 宿主写页级 data
// → 整棵模板树重渲染、面板属性回灌 → contexts observer 再跑 → 又广播。判定值不变时
// 广播必须静默，否则一轮渲染触发下一轮渲染，永不收敛。
test('C6 valid 广播只在判定翻转时出：同值反复广播静默、翻转才出第二枚', async () => {
  const comp = renderPanel(
    { handover_checklist: { mounts: [MOUNT_REQ], submissions: [] } },
    BASE_PROPS,
  );
  try {
    const emitted = [];
    comp.addEventListener('valid', (e) => emitted.push(e.detail));
    await comp.instance.resolve();
    // 未填必填 → resolve 收尾出第一枚 false
    await waitFor(() => emitted.length >= 1, 3000);
    assert.strictEqual(emitted[0], false, '必填未填应广播 false');

    // 模拟宿主反复回灌（observer → _emitValid 同判定）：值没变就不许再出事件
    for (let i = 0; i < 5; i += 1) comp.instance._emitValid();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(emitted.length, 1,
      `同值反复广播必须静默，实际出了 ${emitted.length} 枚（环未断开的特征）`);

    // 填上 → 判定翻转，允许出第二枚 true
    comp.instance.data.slotForms[0].formData.noteReq = '填了';
    comp.instance._emitValid();
    await waitFor(() => emitted.length === 2, 3000);
    assert.strictEqual(emitted[1], true, '判定翻转为通过应广播 true');
  } finally {
    comp.detach();
  }
});

// ── C7 重新解析＝判定基线作废（去重缓存不得跨会话留痕）────────────
// 于是「重开后判定与上一枚相同」是本场景的常态（两次都没填＝都是 false）：
// 缓存不作废 → 本轮判定被去重静默 → 宿主停在默认 true → 空必填表单可直接提交。
// 本例步 2 就是那条单独执法点（删掉 resolve() 首行的 delete 即红）。
test('C7 重新解析后同值判定仍出一枚：去重缓存随 resolve 作废', async () => {
  const comp = renderPanel(
    { handover_checklist: { mounts: [MOUNT_REQ], submissions: [] } },
    BASE_PROPS,
  );
  try {
    const emitted = [];
    comp.addEventListener('valid', (e) => emitted.push(e.detail));

    // 步 1：首轮解析，必填未填 → false
    await comp.instance.resolve();
    await waitFor(() => emitted.length === 1, 3000);
    assert.strictEqual(emitted[0], false, '首轮必填未填应广播 false');

    // 步 2：重开＝再跑一次 resolve，判定仍是 false（同值）。不作废缓存就会被静默吞掉，
    //        宿主停在 openCreate 置的默认 true ⇒ 空必填表单可提交
    await comp.instance.resolve();
    await waitFor(() => emitted.length === 2, 3000);
    assert.strictEqual(emitted[1], false,
      '重新解析后必须将本轮判定回播，禁拿上一轮同值判定静默吞掉');

    // 步 3：填上 → 翻转 true（作废不等于一律放行，判据本体照旧生效）
    comp.instance.data.slotForms[0].formData.noteReq = '填了';
    comp.instance._emitValid();
    await waitFor(() => emitted.length === 3, 3000);
    assert.strictEqual(emitted[2], true, '填齐后应翻转 true');

    // 步 4：再重开且未填 → 又回到 false，仍要出事件
    await comp.instance.resolve();
    await waitFor(() => emitted.length === 4, 3000);
    assert.strictEqual(emitted[3], false, '第三轮同值判定仍须回播');
  } finally {
    comp.detach();
  }
});
