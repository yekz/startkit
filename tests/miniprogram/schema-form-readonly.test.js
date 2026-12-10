// schema-form 只读态渲染验证：readonly=true 时输入控件必须真禁用、图片上传/删除入口隐藏。
// 运行：bash scripts/run-miniprogram-tests.sh tests/miniprogram/schema-form-readonly.test.js
//
// 背景：模板 `{{readonly}}` 在组件 properties 未声明时恒 undefined，只读回显会渲染成
// 可编辑控件且运行时无任何报错。本用例按渲染产物 + 子组件属性断言，防「声明缺失 → 假只读」复发。
//
// 断言口径（模拟器行为已实测）：j-component 不把布尔属性渲染为 HTML 属性（disabled=true 与
// false 的产物相同），故禁用态改用「子组件实例 properties」判定；可见性用「元素存在性」判定；
// 组件内类名带 `<组件名>--` 前缀，故选择器一律用 [class*=...] 匹配。
const assert = require('node:assert');
const path = require('path');
const test = require('node:test');
const SH = require('./simulate-harness');

const RULES = [
  { field: 'note', title: '备注', type: 'textarea' },
  {
    field: 'result',
    title: '结论',
    type: 'single_select',
    options: [{ label: '通过', value: 'pass' }, { label: '不通过', value: 'fail' }],
  },
  { field: 'photos', title: '照片', type: 'image', maxCount: 3 },
];
const FORM_DATA = { note: '已填写内容', result: 'pass', photos: [] };

function renderSchemaForm(properties) {
  const sim = SH.simulate();
  const p = path.join(SH.BUILD, 'components', 'schema-form', 'index');
  const id = sim.load(p, 'component', { rootPath: SH.BUILD, compiler: 'simulate' });
  const comp = sim.render(id, properties);
  if (!comp) throw new Error('schema-form 渲染返回 undefined（编译产物缺失？）');
  comp.attach(document.createElement('div'));
  return comp;
}

test('schema-form readonly=true：输入控件禁用 + 图片入口隐藏 + 选择控件 readonly 透传', () => {
  SH.compile();
  const comp = renderSchemaForm({ rules: RULES, formData: FORM_DATA, readonly: true });
  try {
    const input = SH.queryComponent(comp, 's-input');
    assert.ok(input, '应渲染出 s-input 子组件');
    assert.strictEqual(
      input.instance.properties.disabled, true,
      'readonly=true 时 s-input 的 disabled 应为 true（数据流判定）'
    );
    assert.strictEqual(
      comp.dom.querySelectorAll('[class*="schema-image-add"]').length, 0,
      'readonly=true 时不应出现图片上传入口'
    );
    assert.strictEqual(
      comp.dom.querySelectorAll('[class*="schema-image-del"]').length, 0,
      'readonly=true 时不应出现图片删除按钮'
    );
    // 只读外观类已随控件迁移进 s-select 自身（其 wxss 注释按同口径承接），故按数据流判定
    const select = SH.queryComponent(comp, 's-select');
    assert.ok(select, '应渲染出 s-select 子组件（选择类控件）');
    assert.strictEqual(
      select.instance.properties.readonly, true,
      'readonly=true 时 s-select 的 readonly 应为 true（数据流判定）'
    );
  } finally {
    comp.detach();
  }
});

test('schema-form 只读态图片格：data-field 落在规则字段名（防嵌套 wx:for 变量遮蔽复发）', () => {
  // 背景：图片内层 `wx:for="{{imageFiles[item.field]}}"` 若沿用默认 item，会把外层规则 item
  // 遮蔽成 ImageFile（只有 url/thumb/raw、无 field）。此时 `data-field="{{item.field}}"` 恒 undefined，
  // onImagePreview 查 imageFiles[undefined] 得空表 ⇒ wx.previewImage 从不触发＝「点了没反应」。
  // 判据：渲染出的图片格 data-field 必须等于规则字段名（本例 photos），非空/非 undefined。
  SH.compile();
  const comp = renderSchemaForm({
    rules: [{ field: 'photos', title: '照片', type: 'image', maxCount: 3 }],
    formData: { photos: ['/uploads/demo.jpg'] },
    readonly: true,
  });
  try {
    const cells = comp.dom.querySelectorAll('[class*="schema-image-cell"]');
    assert.ok(cells.length > 0, 'formData 有图时应渲染出图片格');
    for (const cell of Array.from(cells)) {
      assert.strictEqual(
        cell.getAttribute('data-field'), 'photos',
        '图片格 data-field 应为规则字段名（遮蔽会导致 undefined ⇒ 预览静默失效）'
      );
    }
  } finally {
    comp.detach();
  }
});

test('schema-form 默认态：可编辑（无禁用、有上传入口）', () => {
  SH.compile();
  const comp = renderSchemaForm({ rules: RULES, formData: FORM_DATA });
  try {
    const input = SH.queryComponent(comp, 's-input');
    assert.ok(input, '应渲染出 s-input 子组件');
    assert.strictEqual(
      input.instance.properties.disabled, false,
      '默认态 s-input 的 disabled 应为 false'
    );
    assert.ok(
      comp.dom.querySelectorAll('[class*="schema-image-add"]').length > 0,
      '默认态应渲染图片上传入口'
    );
    const select = SH.queryComponent(comp, 's-select');
    assert.ok(select, '应渲染出 s-select 子组件（选择类控件）');
    assert.strictEqual(
      select.instance.properties.readonly, false,
      '默认态 s-select 的 readonly 应为 false'
    );
  } finally {
    comp.detach();
  }
});
