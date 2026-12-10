// s-modal 退场动效行为测试（建；对应「所有底部弹层统一退场」）
//
// 契约（见 components/s-modal/index.ts 的 _startExit）：
//   visible→false 不立刻摘节点，而是先置 closing 播退场动画（遮罩淡出 + 面板下移），
//   定时器（utils/motion.ts 的 MODAL_EXIT_MS）到期后才做「摘节点 + 归还 tabBar 隐藏权」的
//   那一次 setData——单个 setData 出，不再出现「面板先消失、遮罩随后淡出」的两段式卡顿。
//
// 三条断言各自对应一类真实退化：
//   ① 退场期间节点被提前摘掉 → 退场动画根本没机会播（观感回到瞬间消失）；
//   ② 隐藏权在 visible=false 当刻就归还 → 框架原生 tabBar 浮在正在收起的弹层之上；
//   ③ 退场中重开未撤销定时器 → 新开的弹层被旧定时器摘掉（弹层闪现即消失）。
//
// 纯组件行为测试，不依赖 harness/bridge；编译产物缺失时 spawn compile.js 自愈合。
// 运行：node --test tests/miniprogram/modal-exit-motion.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('node:child_process');

const BUILD = path.join(__dirname, '.build');
const modalPath = path.join(BUILD, 'components', 's-modal', 'index.js');
const motionPath = path.join(BUILD, 'utils', 'motion.js');
if (!fs.existsSync(modalPath) || !fs.existsSync(motionPath)) {
  execFileSync('node', [path.join(__dirname, 'compile.js')], { stdio: 'ignore' });
}
const tabbarHide = require(path.join(BUILD, 'utils', 'tabbar-hide.js'));
const { MODAL_EXIT_MS } = require(motionPath);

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
global.Behavior = (opts) => opts;
try {
  require(modalPath);
} finally {
  global.Component = origComponent;
  global.Behavior = origBehavior;
  global.wx = origWx;
}
if (!captured) throw new Error('s-modal 未注册 Component()');
const opts = captured;

/** 打桩 getCurrentPages + tabBar：applyHidden 推理由集全集判定，只记录**变化**。 */
function stubTabBar() {
  const calls = [];
  let last = null;
  const tabBar = {
    applyHidden() {
      const v = tabbarHide.isHidden();
      if (v !== last) { last = v; calls.push(v); }
    },
  };
  const page = { route: 'pages/workbench/workbench', getTabBar: () => tabBar };
  const origPages = global.getCurrentPages;
  global.getCurrentPages = () => [page];
  return {
    calls,
    restore() { global.getCurrentPages = origPages; },
  };
}

/** 受控定时器：可断言"尚未到期"、按需推进，并记录 clearTimeout 撤销（退场可取消的前提）。 */
function installTimers() {
  const origSet = global.setTimeout;
  const origClear = global.clearTimeout;
  const timers = [];
  global.setTimeout = (fn, ms) => {
    const t = { fn, ms, cancelled: false };
    timers.push(t);
    return t;
  };
  global.clearTimeout = (t) => { if (t) t.cancelled = true; };
  return {
    timers,
    last() { return timers[timers.length - 1]; },
    run(t) { t.fn(); },
    restore() { global.setTimeout = origSet; global.clearTimeout = origClear; },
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

test('关闭先进退场态：退场期间节点仍在，定时器到期才摘节点', () => {
  const timers = installTimers();
  try {
    const a = makeInst();
    a.__obs_visible(true);
    assert.strictEqual(a.data.rendered, true, '打开后应挂载节点');

    a.__obs_visible(false);
    assert.strictEqual(a.data.closing, true, '关闭当刻应进入退场态（否则没有动画可播）');
    assert.strictEqual(a.data.rendered, true, '退场期间节点必须仍在（提前摘掉 = 瞬间消失）');

    const t = timers.last();
    assert.strictEqual(t.ms, MODAL_EXIT_MS, '退场定时器时长须取自 utils/motion.ts 的共享常量');
    timers.run(t);
    assert.strictEqual(a.data.rendered, false, '定时器到期才摘节点');
    assert.strictEqual(a.data.closing, false, '摘节点后应退出退场态');
  } finally {
    timers.restore();
  }
});

test('隐藏权延后归还：退场期间 tabBar 仍隐藏，摘节点后才恢复', () => {
  const stub = stubTabBar();
  const timers = installTimers();
  try {
    const a = makeInst();
    a.__obs_visible(true);
    assert.deepStrictEqual(stub.calls, [true], '打开即隐藏 tabBar');

    a.__obs_visible(false);
    assert.deepStrictEqual(stub.calls, [true],
      '退场期间不得归还隐藏权（原生 tabBar 会浮在正在收起的弹层之上）');
    assert.strictEqual(tabbarHide.isHidden(), true);

    timers.run(timers.last());
    assert.deepStrictEqual(stub.calls, [true, false], '摘节点之后才恢复 tabBar');
  } finally {
    timers.restore();
    stub.restore();
  }
});

test('退场中重开：撤销退场定时器，节点不被旧定时器摘掉', () => {
  const stub = stubTabBar();
  const timers = installTimers();
  try {
    const a = makeInst();
    a.__obs_visible(true);
    a.__obs_visible(false);
    const stale = timers.last();

    a.__obs_visible(true);
    assert.strictEqual(a.data.closing, false, '重开应退出退场态');
    assert.strictEqual(a.data.rendered, true, '节点不得被摘');
    assert.strictEqual(stale.cancelled, true, '重开必须撤销未触发的退场定时器');
    assert.deepStrictEqual(stub.calls, [true], '重开不改变隐藏状态（理由集仍有本实例一份）');
  } finally {
    timers.restore();
    stub.restore();
  }
});

test('组件销毁撤销未触发的退场定时器（防对已销毁实例 setData）', () => {
  const stub = stubTabBar();
  const timers = installTimers();
  try {
    const a = makeInst();
    a.__obs_visible(true);
    a.__obs_visible(false);
    const pending = timers.last();

    a.__lt_detached();
    assert.strictEqual(pending.cancelled, true, 'detached 必须撤销退场定时器');
    assert.deepStrictEqual(stub.calls, [true, false], 'detached 仍归还本实例理由（防泄漏）');
  } finally {
    timers.restore();
    stub.restore();
  }
});

test('居中对话框（s-dialog 底座）：不占隐藏权，退场态照常置位', () => {
  const stub = stubTabBar();
  const timers = installTimers();
  try {
    const dlg = makeInst();
    dlg.data.center = true;
    dlg.__obs_visible(true);
    dlg.__obs_visible(false);
    assert.deepStrictEqual(stub.calls, [], '居中对话框不遮挡 tabBar，不应占用任何理由');
    assert.strictEqual(dlg.data.closing, true, '退场态仍置位（退场动画由 wxss 按 :not(.s-modal-center) 决定是否播）');
    timers.run(timers.last());
    assert.strictEqual(dlg.data.rendered, false);
  } finally {
    timers.restore();
    stub.restore();
  }
});

test('退场归还不得依赖 setData 完成回调（发起流：select→close→navigateTo 同拍，后台页回调可能被延迟/丢失）', () => {
  // 现场（发起审批单）：弹层选中项即跳转，持有弹层的 tab 页被压入栈后台，
  // 退场定时器到期时页面处于后台 —— 若归还挂在 setData 完成回调里，回调被运行时
  // 延迟/丢失 → 理由泄漏（同路由理由被重可见清洗刻意保留）→ 返回该 tab 时底部导航永久消失。
  const stub = stubTabBar();
  const timers = installTimers();
  try {
    const a = makeInst();
    // 该实例的 setData 完成回调永不执行（模拟后台页回调延迟/丢失）
    a.setData = (patch) => { Object.assign(a.data, patch); };
    a.__obs_visible(true);
    assert.strictEqual(stub.calls[stub.calls.length - 1], true, '打开应隐藏 tabBar');

    a.__obs_visible(false);
    timers.run(timers.last());
    assert.strictEqual(a.data.rendered, false, '摘节点 setData 照常同步落 data');
    assert.strictEqual(tabbarHide.isHidden(), false, '归还必须在定时器体内完成，不依赖 setData 回调');
    assert.strictEqual(stub.calls[stub.calls.length - 1], false, '归还后 tabBar 恢复显示');

    // 配套场景（模拟发起流时序）：关闭后栈顶已切到新页（getTabBar 为空），理由集仍必须清干净
    tabbarHide._reset();
    const b = makeInst();
    b.setData = (patch) => { Object.assign(b.data, patch); };
    b.__obs_visible(true);
    global.getCurrentPages = () => [{ route: 'pages/task/index/index', getTabBar: () => null }];
    b.__obs_visible(false);
    timers.run(timers.last());
    assert.strictEqual(tabbarHide._reasons().length, 0, '栈顶已变也必须归还理由（防同路由残留）');
  } finally {
    timers.restore();
    stub.restore();
  }
});
