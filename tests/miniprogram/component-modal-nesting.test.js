//
// 若 visible→false 无条件恢复 tabBar → B 关闭瞬间 tabBar 提前露出，浮在仍打开的 A 之上。
// 契约：隐藏权 = utils/tabbar-hide 的**理由集**，每个弹层实例持一份 reason；
// 释放只摘自己那一份，全部释放才恢复；detached 归还本实例理由防泄漏。
//
// 纯组件行为测试，不依赖 harness/bridge（bridge before 钩子需 server 构建产物）；
// 编译产物缺失时 spawn compile.js 自愈合。
// 运行：node --test tests/miniprogram/component-modal-nesting.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('node:child_process');

const BUILD = path.join(__dirname, '.build');
const modalPath = path.join(BUILD, 'components', 's-modal', 'index.js');
if (!fs.existsSync(modalPath)) {
  execFileSync('node', [path.join(__dirname, 'compile.js')], { stdio: 'ignore' });
}
const tabbarHide = require(path.join(BUILD, 'utils', 'tabbar-hide.js'));

// 同一份编译模块只 require 一次（理由集是模块级共享状态，两个实例必须共用）；
// Component() 只注册一次 options，两个实例由同一 options 构造。
delete require.cache[require.resolve(modalPath)];
let captured = null;
const origComponent = global.Component;
const origBehavior = global.Behavior;
// s-modal 自持主题链引入 theme-behavior：该模块在**加载期**即执行
// buildThemeClass() 读 wx.getStorageSync —— 无 harness 的纯组件测试必须先打桩 wx，
// 否则整个文件在 require 时崩（ReferenceError: wx is not defined）。
const origWx = global.wx;
global.wx = { getStorageSync: () => '' };
global.Component = (opts) => { captured = opts; };
global.Behavior = (opts) => opts; // _s-debug-behavior 走 Behavior()
try {
  require(modalPath);
} finally {
  global.Component = origComponent;
  global.Behavior = origBehavior;
  global.wx = origWx;
}
if (!captured) throw new Error('s-modal 未注册 Component()');
const opts = captured;

/** 打桩 getCurrentPages + tabBar：applyHidden 推理由集的全集判定，只记录**变化**（同组件按值 sync 去重）。 */
function stubTabBar() {
  const calls = [];
  let last = null;
  const tabBar = {
    applyHidden() {
      const v = tabbarHide.isHidden();
      if (v !== last) { last = v; calls.push(v); }
    },
  };
  const page = { route: 'pages/defect/list', getTabBar: () => tabBar };
  const origPages = global.getCurrentPages;
  global.getCurrentPages = () => [page];
  return {
    calls,
    restore() { global.getCurrentPages = origPages; },
  };
}

function makeInst() {
  const data = Object.assign({}, opts.data || {});
  for (const [k, spec] of Object.entries(opts.properties || {})) {
    if (!(k in data)) data[k] = spec && typeof spec === 'object' ? spec.value : undefined;
  }
  const inst = {
    data,
    setData(patch, cb) {
      Object.assign(inst.data, patch);
      if (typeof cb === 'function') cb();
    },
    triggerEvent() {},
  };
  for (const [k, fn] of Object.entries(opts.lifetimes || {})) inst['__lt_' + k] = fn.bind(inst);
  for (const [k, fn] of Object.entries(opts.methods || {})) inst[k] = fn.bind(inst);
  for (const [k, fn] of Object.entries(opts.observers || {})) inst['__obs_' + k] = fn.bind(inst);
  return inst;
}

test.beforeEach(() => {
  tabbarHide._reset();
});

test('s-modal 嵌套弹层：内层关闭不恢复 tabBar，外层（最后一个）关闭才恢复', () => {
  const stub = stubTabBar();
  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn) => { fn(); return 0; }; // 退场定时器立即触发（摘节点 + 归还隐藏权），避免测试悬挂
  try {
    const a = makeInst(); // 外层：新建瑕疵单 s-sheet
    const b = makeInst(); // 内层：负责销售 s-picker

    a.__obs_visible(true);
    b.__obs_visible(true);
    assert.deepStrictEqual(stub.calls, [true], '两层各自占一份理由，tabBar 隐藏（同值不重推）');

    b.__obs_visible(false);
    assert.deepStrictEqual(stub.calls, [true], '内层关闭时外层仍开着，tabBar 不得恢复（越权恢复会在此 push false）');
    assert.strictEqual(tabbarHide.isHidden(), true, '理由集非空 → 仍应隐藏');

    a.__obs_visible(false);
    assert.deepStrictEqual(stub.calls, [true, false], '最后一个弹层关闭才恢复 tabBar');
    assert.strictEqual(tabbarHide.isHidden(), false);
  } finally {
    global.setTimeout = origSetTimeout;
    stub.restore();
  }
});

test('s-modal 防泄漏：弹层未走 visible=false 即 detached，归还理由后后续弹层可正常恢复', () => {
  const stub = stubTabBar();
  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn) => { fn(); return 0; };
  try {
    // 泄漏场景：弹层打开后页面被切走，组件直接 detached
    const leaked = makeInst();
    leaked.__obs_visible(true);
    leaked.__lt_detached();
    assert.deepStrictEqual(stub.calls, [true, false], 'detached 归还本实例理由 → 判定回到「显示」');
    assert.strictEqual(tabbarHide.isHidden(), false, 'detached 后不得残留理由（否则新页底部导航会永久消失）');

    // 新弹层开/关一轮：理由集已干净，关闭时必须能恢复
    const next = makeInst();
    next.__obs_visible(true);
    next.__obs_visible(false);
    assert.deepStrictEqual(stub.calls, [true, false, true, false], 'detached 归还后，新弹层开关应正常显隐');
  } finally {
    global.setTimeout = origSetTimeout;
    stub.restore();
  }
});

test('s-modal center=true 居中对话框不参与 tabBar 隐藏权', () => {
  const stub = stubTabBar();
  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn) => { fn(); return 0; };
  try {
    const dlg = makeInst();
    dlg.data.center = true;
    dlg.__obs_visible(true);
    dlg.__obs_visible(false);
    assert.deepStrictEqual(stub.calls, [], '居中对话框不遮挡 tabBar，不应占用任何理由');

    // 其后底部弹层开关理由集仍从空起，关闭正常恢复
    const sheet = makeInst();
    sheet.__obs_visible(true);
    sheet.__obs_visible(false);
    assert.deepStrictEqual(stub.calls, [true, false]);
  } finally {
    global.setTimeout = origSetTimeout;
    stub.restore();
  }
});
