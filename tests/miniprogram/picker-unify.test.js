// 批D picker 统一（⑫ 台账单列 selector 全迁 s-picker；
// date/time/multiSelector 移入 wxml_allowed_raw 明文豁免）。
//
// 本文件覆盖 s-picker 组件契约扩展：options 支持**纯字符串数组**。
// 迁移时若强制页侧 map 成 {label,value} 会凭空造一层适配。模板 label 解析链
// `item[keys.label] || item.label || item` 让字符串项直接可渲染，对象项零回归。
//
// 运行：bash scripts/run-miniprogram-tests.sh tests/miniprogram/picker-unify.test.js
const assert = require('node:assert');
const path = require('path');
const SH = require('./simulate-harness');
const { stest } = require('./harness');
const H = require('./harness');

// 直接以 component 类型渲染 s-picker（不依赖页面/后端），返回 simulate 组件实例
function renderPicker(properties) {
  H.compile();
  const sim = SH.simulate();
  const id = sim.load(path.join(H.BUILD, 'components/s-picker/index'), 'component', {
    rootPath: H.BUILD,
    compiler: 'simulate',
  });
  const comp = sim.render(id, properties);
  comp.attach(document.createElement('div'));
  return comp;
}

function domText(comp) {
  return (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
}

stest('s-picker：options 为纯字符串数组 → 每项直接渲染为文本（迁移 batch/points 前提）', () => {
  const comp = renderPicker({ visible: true, options: ['货架', '仓库', '前厅'] });
  const text = domText(comp);
  assert.ok(text.includes('货架'), `字符串项应直接渲染，实际: ${text}`);
  assert.ok(text.includes('仓库'), `字符串项应直接渲染，实际: ${text}`);
  assert.ok(text.includes('前厅'), `字符串项应直接渲染，实际: ${text}`);
});

stest('s-picker：options 为对象数组（label/value）→ 渲染 label，零回归', () => {
  const comp = renderPicker({
    visible: true,
    options: [{ label: '现金', value: 'cash' }, { label: '转账', value: 'bank' }],
  });
  const text = domText(comp);
  assert.ok(text.includes('现金'), `对象项应渲染 label，实际: ${text}`);
  assert.ok(text.includes('转账'), `对象项应渲染 label，实际: ${text}`);
});

stest('s-picker：keys 重命名 label 字段 → 仍取 item[keys.label]，字符串回退不抢占', () => {
  const comp = renderPicker({
    visible: true,
    options: [{ name: '报销类型A' }, { name: '报销类型B' }],
    keys: { label: 'name', value: 'value' },
  });
  const text = domText(comp);
  assert.ok(text.includes('报销类型A'), `keys.label 命中项应渲染，实际: ${text}`);
  assert.ok(text.includes('报销类型B'), `keys.label 命中项应渲染，实际: ${text}`);
});
