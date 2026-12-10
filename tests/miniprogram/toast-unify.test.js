// 批C Toast 统一：
// utils/toast.ts = 唯一入口。当前页挂载了 <s-toast id="s-toast"> 且能取到实例 →
// 走主题气泡（show({message, icon, duration})）；取不到实例（工具层/启动期/测试 harness）
// → 原样回退 wx.showToast，参数与语义零漂移。
// icon 口径：'success'→✅、'error'→❌、'none'/缺省→''（纯文字），其余值原样透传（向前兼容；
// 实测迁移面 showToast 的 icon 仅 success/none 字面量 + task-detail 一处三元，无 emoji）。
// 运行：node --test tests/miniprogram/toast-unify.test.js
const assert = require('node:assert');
const path = require('path');
const { compile, BUILD, stest } = require('./harness');

compile();

function loadCompiled(rel) {
  const fp = path.join(BUILD, rel);
  if (!require.cache[fp]) delete require.cache[require.resolve(fp)];
  delete require.cache[require.resolve(fp)];
  return require(fp);
}

// 捕获组件 options（component-behavior.test.js 同范式）
function loadComponentOptions(rel) {
  const fp = path.join(BUILD, 'components', rel, 'index.js');
  delete require.cache[require.resolve(fp)];
  let captured = null;
  const orig = global.Component;
  global.Component = (opts) => { captured = opts; };
  try { require(fp); } finally { global.Component = orig; }
  assert.ok(captured, '组件未注册 Component(): ' + rel);
  return captured;
}

function makeInst(opts) {
  const data = Object.assign({}, opts.data || {});
  for (const [k, spec] of Object.entries(opts.properties || {})) {
    if (!(k in data)) data[k] = spec && typeof spec === 'object' ? spec.value : undefined;
  }
  const inst = {
    data,
    setData(patch) { Object.assign(inst.data, patch); },
    triggerEvent() {},
  };
  for (const [k, fn] of Object.entries(opts.methods || {})) inst[k] = fn.bind(inst);
  return inst;
}

// 临时替换全局 wx.showToast / getCurrentPages，返回还原句柄
function withToastEnv({ toasts, pages }) {
  const origToast = global.wx.showToast;
  const origPages = global.getCurrentPages;
  if (toasts) global.wx.showToast = (o) => { toasts.push(o); };
  if (pages) global.getCurrentPages = () => pages;
  return () => {
    if (toasts) global.wx.showToast = origToast;
    if (pages) global.getCurrentPages = origPages;
  };
}

stest('toast.showToast：页面无 s-toast 实例 → 原样回退 wx.showToast（参数零漂移）', () => {
  const { showToast } = loadCompiled('utils/toast.js');
  const native = [];
  const restore = withToastEnv({ toasts: native, pages: [] });
  try {
    showToast({ title: '已保存', icon: 'success' });
  } finally { restore(); }
  assert.strictEqual(native.length, 1, '应恰好回退一次原生');
  assert.deepStrictEqual(native[0], { title: '已保存', icon: 'success' }, '回退须原样透传，不得涂改 icon');
});

stest('toast.showToast：createPage 页面（selectComponent 返回 null）→ 仍走回退', () => {
  const { showToast } = loadCompiled('utils/toast.js');
  const native = [];
  const fakePage = { route: 'pages/x/x', selectComponent: () => null };
  const restore = withToastEnv({ toasts: native, pages: [fakePage] });
  try {
    showToast({ title: '加载失败', icon: 'none' });
  } finally { restore(); }
  assert.strictEqual(native.length, 1, 'selectComponent 取不到实例必须静默回退而非抛错');
});

stest('toast.showToast：页面挂载 s-toast → 走主题气泡，success 映射 ✅、缺省 1800ms', () => {
  const { showToast } = loadCompiled('utils/toast.js');
  const shown = [];
  const native = [];
  const sToast = { show: (o) => shown.push(o) };
  const fakePage = { route: 'pages/y/y', selectComponent: (sel) => (sel === '#s-toast' ? sToast : null) };
  const restore = withToastEnv({ toasts: native, pages: [fakePage] });
  try {
    showToast({ title: '保存成功', icon: 'success' });
  } finally { restore(); }
  assert.strictEqual(native.length, 0, '有实例时不得再触原生（否则双弹）');
  assert.deepStrictEqual(shown, [{ message: '保存成功', icon: '✅', duration: undefined }]);
});

stest('toast.showToast：非标准 icon（emoji 等）原样透传，none/缺省 → 纯文字', () => {
  const { showToast } = loadCompiled('utils/toast.js');
  const shown = [];
  const sToast = { show: (o) => shown.push(o) };
  const fakePage = { route: 'pages/z/z', selectComponent: () => sToast };
  const restore = withToastEnv({ toasts: [], pages: [fakePage] });
  try {
    showToast({ title: '装箱', icon: '📦' });
    showToast({ title: '提示', icon: 'none' });
    showToast({ title: '仅文字' });
    showToast({ title: '慢显', duration: 800 });
  } finally { restore(); }
  assert.deepStrictEqual(shown.map((o) => o.icon), ['📦', '', '', ''], 'emoji 透传；none/缺省归一为纯文字');
  assert.deepStrictEqual(shown.map((o) => o.duration), [undefined, undefined, undefined, 800], 'duration 仅在显式给出时下发，默认值归 s-toast 单源');
});

stest('s-toast 组件：show 接受 icon 并落 data（无 icon 调用向后兼容）', () => {
  const opts = loadComponentOptions('s-toast');
  const inst = makeInst(opts);
  inst.show({ message: '复制成功', icon: '✅' });
  assert.strictEqual(inst.data.message, '复制成功');
  assert.strictEqual(inst.data.icon, '✅', 'show 须把 icon 落 data 供 wxml 渲染字形');
  assert.strictEqual(inst.data.visible, true);
  const inst2 = makeInst(opts);
  inst2.show({ message: '纯文字' });
  assert.strictEqual(inst2.data.icon, '', '既有调用方不传 icon 时须回落空串');
});
