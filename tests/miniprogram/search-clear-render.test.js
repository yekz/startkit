// 搜索框框内清空 X · 渲染级（老板交办十项批 ⑨）。
//
// 与 search-clear-behavior.test.js 的分工：那份证「逻辑契约」（事件序列/属性默认值），
// 本份证「真实渲染产物」：
//   ① 空值 → DOM 里查不到 X 节点（＝老板口径「输入内容后」才应有 X）；
//   ② 有值 → X 节点出现，且它在真实渲染树里绑的 handler 就是 onClear、并且是 catchtap（断冒泡）；
//   ③ 真实点按 X（exparser 官方 tap 通道）→ 组件值清空、X 随渲染消失、宿主恰好收到一次搜索事件。
// 组件直挂渲染（同 picker-unify / schema-form 范式：sim.load(…, 'component')），不依赖页面与后端。
//
// 运行（主会话）：bash scripts/run-miniprogram-tests.sh tests/miniprogram/search-clear-render.test.js
const assert = require('node:assert');
const path = require('path');
const SH = require('./simulate-harness');
const { stest, compile, waitFor } = require('./harness');
const { findViewsByHandler, findByClass, tapElement } = require('./page-e2e-runner');

function renderComp(dir, properties) {
  const sim = SH.simulate();
  const id = sim.load(path.join(SH.BUILD, 'components', dir, 'index'), 'component', {
    rootPath: SH.BUILD,
    compiler: 'simulate',
  });
  const comp = sim.render(id, properties);
  if (!comp) throw new Error(`${dir} 渲染返回 undefined（编译产物缺失？）`);
  comp.attach(document.createElement('div'));
  return comp;
}

/** 取一个 dom 元素节点的 class 串（j-component 的 dom 包装两种读法都兜一下）。 */
function _clsOf(el) {
  if (!el) return '';
  let v = '';
  try { v = typeof el.getAttribute === 'function' ? el.getAttribute('class') : ''; } catch (e) { v = ''; }
  return String(v || el.className || '');
}

/**
 * 精确令牌匹配：[class*=...] 会把 -x / -bar / -clearable 一并命中，故按 token 全等再筛一遍。
 *
 * ⚠️ DOM 侧的 class 带**组件作用域前缀**——组件直挂渲染编成 `component--s-search-clear`，
 * 挂进页面时编成 `<组件名>--s-search-clear`（同 AGENTS.md 环境事实里 `page--xxx` 一族）。
 * 只比原始 token 会恒 0 命中且**不报错**（假绿：连「不得渲染 X」的负例都蒙绿），
 * 故先剥掉首个 `--` 之前的前缀再比全等；剥后仍要求全等，`-x` / `-bar` 不会误命中。
 */
function _hasToken(cls, token) {
  return String(cls || '').split(/\s+/).some((t) => {
    if (!t) return false;
    if (t === token) return true;
    const i = t.indexOf('--');
    return i > -1 && t.slice(i + 2) === token;
  });
}

function findClearNodes(comp, token) {
  return Array.from(comp.dom.querySelectorAll(`[class*="${token}"]`))
    .filter((el) => _hasToken(_clsOf(el), token));
}

/** 在真实组件实例上劫听 triggerEvent（methods 里的 this.triggerEvent 调用点在运行时取值）。 */
function spyOnTriggerEvent(comp) {
  const events = [];
  const orig = comp.instance.triggerEvent.bind(comp.instance);
  comp.instance.triggerEvent = (name, detail) => {
    events.push({ name, detail });
    return orig(name, detail);
  };
  return () => events;
}

// ── s-search ──────────────────────────────────────────────────────────
stest('s-search 渲染：空值不出 X、有值出 X（老板口径「输入内容后框内右侧应有 X」）', () => {
  compile();
  const empty = renderComp('s-search', { placeholder: '搜索…' });
  const filled = renderComp('s-search', { placeholder: '搜索…', value: '生抽' });
  try {
    assert.strictEqual(findClearNodes(empty, 's-search-clear').length, 0,
      '空值时框内不应出现清空 X');
    assert.strictEqual(findClearNodes(filled, 's-search-clear').length, 1,
      '有值时框内右侧应恰有一个清空 X');
    // ✕ 图形为自绘双斜杆（禁字体字形／禁 s-icon，理由见 index.wxml 注释）
    assert.ok(Array.from(filled.dom.querySelectorAll('[class*="s-search-clear-bar"]')).length >= 2,
      '清空 X 应由两条自绘斜杆组成');
  } finally {
    empty.detach();
    filled.detach();
  }
});

stest('s-search 渲染：clearable=false 时即使有值也不出 X（宿主可关）', () => {
  const comp = renderComp('s-search', { value: '生抽', clearable: false });
  try {
    assert.strictEqual(findClearNodes(comp, 's-search-clear').length, 0,
      'clearable=false 不应渲染清空 X');
  } finally {
    comp.detach();
  }
});

stest('s-search 渲染：X 在真实渲染树里绑 onClear 且为 catchtap（断冒泡，禁连带触发宿主行 tap）', () => {
  compile();
  const comp = renderComp('s-search', { value: '生抽' });
  try {
    const bound = findViewsByHandler(comp, 'onClear');
    assert.strictEqual(bound.length, 1, `onClear 应恰绑在 1 个节点上，实际 ${bound.length}`);
    assert.strictEqual(bound[0].catch, true, '清空 X 必须用 catchtap（bindtap 会把点击冒泡给宿主行/卡片）');
    assert.ok(String(bound[0].cls).split(/\s+/).indexOf('s-search-clear') > -1,
      `绑 onClear 的节点即清空 X，实际 class=${bound[0].cls}`);
    assert.ok(bound[0].attrs['aria-label'], '清空 X 须带 aria-label（无障碍）');
  } finally {
    comp.detach();
  }
});

stest('s-search 渲染：真实点 X → 值清空 + X 消失 + 宿主恰好收到一次 search（回未搜索态）', async () => {
  compile();
  const comp = renderComp('s-search', { value: '生抽' });
  const events = spyOnTriggerEvent(comp);
  try {
    const target = findByClass(comp, 's-search-clear').find((n) => n.cls.split(/\s+/).indexOf('s-search-clear') > -1);
    assert.ok(target, '渲染树里应能定位到清空 X 节点');
    tapElement(target);
    await SH.flush();
    // 条件等待：身份＝下一步断言消费的两项——组件值清空 + X 随 wx:if 渲染移除（超时 fail-loud）
    await waitFor(() => comp.instance.data.value === '' && findClearNodes(comp, 's-search-clear').length === 0, 5000);
    assert.strictEqual(comp.instance.data.value, '', '点 X 后组件值应清空');
    assert.strictEqual(findClearNodes(comp, 's-search-clear').length, 0,
      '值清空后 X 应随 wx:if 一起消失（否则点第二次会再发一次检索）');
    const names = events().map((e) => e.name);
    assert.deepStrictEqual(names, ['input', 'clear', 'search'],
      `一次点按须恰好派发 input→clear→search，实际 ${JSON.stringify(names)}`);
    events().forEach((e) => assert.deepStrictEqual(e.detail, { value: '' }));
  } finally {
    comp.detach();
  }
});

stest('s-search 渲染：send 语义（confirm-type="send"）点 X 只清文本、不发搜索', async () => {
  compile();
  const comp = renderComp('s-search', { value: '买牛奶', confirmType: 'send' });
  const events = spyOnTriggerEvent(comp);
  try {
    const target = findByClass(comp, 's-search-clear').find((n) => n.cls.split(/\s+/).indexOf('s-search-clear') > -1);
    assert.ok(target, 'send 语义（提问框）同样要有清空 X（老板口径＝所有搜索框）');
    tapElement(target);
    await SH.flush();
    // 条件等待：身份＝下一步断言消费的组件值清空（input→clear 派发在 onClear 内同步完成，不靠时窗）
    await waitFor(() => comp.instance.data.value === '', 5000);
    assert.strictEqual(comp.instance.data.value, '');
    assert.ok(!events().some((e) => e.name === 'search'),
      `qa / workbench 的 bind:search 是「发送问题」，清空不得替用户发问：${JSON.stringify(events().map((e) => e.name))}`);
    assert.deepStrictEqual(events().map((e) => e.name), ['input', 'clear']);
  } finally {
    comp.detach();
  }
});

// ── s-input（opt-in 档）────────────────────────────────────────────────
stest('s-input 渲染：默认关＝有值也不出 X；显式 clearable 才出（40+ 处表单框零外溢）', () => {
  compile();
  const off = renderComp('s-input', { value: '现金' });
  const on = renderComp('s-input', { value: '生抽', clearable: true });
  try {
    assert.strictEqual(findClearNodes(off, 's-input-clear').length, 0,
      '未认领 clearable 的 s-input 不得渲染清空 X');
    assert.strictEqual(findClearNodes(on, 's-input-clear').length, 1,
      'clearable 的 s-input 应在框内右侧渲染 X');
  } finally {
    off.detach();
    on.detach();
  }
});

stest('s-input 渲染：textarea 变体与 disabled 都不出 X（模板互斥判据）', () => {
  compile();
  const ta = renderComp('s-input', { value: '草稿内容', clearable: true, isTextarea: true });
  const dis = renderComp('s-input', { value: '回显内容', clearable: true, disabled: true });
  try {
    assert.strictEqual(findClearNodes(ta, 's-input-clear').length, 0, '多行草稿不应出 X');
    assert.strictEqual(findClearNodes(dis, 's-input-clear').length, 0, '禁用回显不应出 X');
  } finally {
    ta.detach();
    dis.detach();
  }
});

stest('s-input 渲染：点 X 清空并恰好一次 input（宿主 bindinput 即防抖检索，禁再派 confirm）', async () => {
  compile();
  const comp = renderComp('s-input', { value: '生抽', clearable: true });
  const events = spyOnTriggerEvent(comp);
  try {
    const target = findByClass(comp, 's-input-clear').find((n) => n.cls.split(/\s+/).indexOf('s-input-clear') > -1);
    assert.ok(target, '渲染树里应能定位到 s-input 的清空 X');
    assert.strictEqual(target.catch, true, 's-input 的 X 亦须 catchtap（宿主常把整行绑 tap）');
    tapElement(target);
    await SH.flush();
    // 条件等待：身份＝下一步断言消费的 s-input 组件值清空
    await waitFor(() => comp.instance.data.value === '', 5000);
    assert.strictEqual(comp.instance.data.value, '');
    assert.deepStrictEqual(events().map((e) => e.name), ['input', 'clear'],
      's-input 清空只补 input（＋clear 标记）：再派 confirm 会让宿主检索两次');
  } finally {
    comp.detach();
  }
});
