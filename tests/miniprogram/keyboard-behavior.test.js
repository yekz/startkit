// 批F 键盘抬升 + QA 进页定位（老板真机报障）：
//   ⑤ 工作台浮窗展开后 focus 输入框，浮窗没被抬到键盘上方；
//   ⑦ 全屏问答页输入栏应固定贴底、进页应停在**最新**对话（原先停在最老一条）。
// 本文件钉死四件事：
//   ① utils/keyboard-behavior 的几何与触发/去重/解绑语义；
//   ② qa 页滚动锚点的**下发时机**（必须在消息数据落盘之后，不得同批 setData）；
//   ③ s-sheet 键盘避让：抬升量与面板可用高同源（padding + --kb-h）；
//   ④ 全仓禁 `wx.offKeyboardHeightChange()` 无参调用——官方文档：不传参数则移除**所有**监听，
//      会把同页其它监听者（s-sheet 的键盘避让）一并拔掉；
//   ⑤ s-dialog 键盘最小抬升：只抬到面板底贴键盘上沿（对话框居中，整量抬升会飞屏上半区）。
// 运行：node --test tests/miniprogram/keyboard-behavior.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { compile, BUILD, stest, waitFor } = require('./harness');

compile();

const MP_ROOT = path.resolve(__dirname, '../../miniprogram');

function loadCompiled(rel) {
  const fp = path.join(BUILD, rel);
  delete require.cache[require.resolve(fp)];
  return require(fp);
}

/** 以 Behavior/Component 选项构造最小实例（data + methods，setData 记录调用序列）。 */
function makeInst(opts) {
  const data = Object.assign({}, opts.data || {});
  for (const [k, spec] of Object.entries(opts.properties || {})) {
    if (!(k in data)) data[k] = spec && typeof spec === 'object' ? spec.value : undefined;
  }
  const calls = [];
  const inst = {
    data,
    calls,
    setData(patch, cb) {
      calls.push(patch);
      Object.assign(inst.data, patch);
      if (cb) cb();
    },
    triggerEvent() {},
  };
  for (const [k, fn] of Object.entries(opts.methods || {})) inst[k] = fn.bind(inst);
  return inst;
}

function loadOptions(rel, key) {
  const fp = path.join(BUILD, rel);
  delete require.cache[require.resolve(fp)];
  let captured = null;
  const orig = global[key];
  global[key] = (opts) => { captured = opts; };
  try { require(fp); } finally { global[key] = orig; }
  assert.ok(captured, `${rel} 未注册 ${key}()`);
  return captured;
}

// ───────── ① keyboard-behavior 语义 ─────────

stest('keyboard：kbInit 按屏宽折算 basePx/deductPx（140/108rpx → 70/54px@375）', () => {
  const opts = loadCompiled('utils/keyboard-behavior.js');
  const inst = makeInst(opts);
  inst.kbInit({ baseRpx: 140, deductRpx: 108, extraPx: 15 });
  assert.strictEqual(inst.data.kbBottomPx, 70, '收起态底边=140rpx 折算 70px');
  assert.strictEqual(inst.data.kbBottomRpx, 140, 'rpx 形态与 px 形态同源（悬浮球与容器恒同值）');
});

stest('keyboard：focus 事件（带 detail.height）直接抬升，底边=base+max(0,h-deduct)+extra', () => {
  const opts = loadCompiled('utils/keyboard-behavior.js');
  const inst = makeInst(opts);
  inst.kbInit({ baseRpx: 140, deductRpx: 108, extraPx: 15 });
  inst.kbShouldLift = () => true;
  inst.kbOnInputFocus({ detail: { height: 336 } });
  assert.strictEqual(inst.data.kbBottomPx, 70 + (336 - 54) + 15, ' 336px 键盘：抬升量须扣掉被键盘盖住的 tabBar 54px');
  inst.kbOnInputBlur();
  assert.strictEqual(inst.data.kbBottomPx, 70, '失焦复位到基线');
});

stest('keyboard：同一高度重复触发被忽略（官方 tip：相同 height 应忽略）', () => {
  const opts = loadCompiled('utils/keyboard-behavior.js');
  const inst = makeInst(opts);
  inst.kbInit({ baseRpx: 0 });
  inst.kbShouldLift = () => true;
  inst.kbOnInputFocus({ detail: { height: 300 } });
  const n = inst.calls.length;
  inst.kbOnInputFocus({ detail: { height: 300 } });
  inst.kbOnInputFocus({ detail: { height: 300 } });
  assert.strictEqual(inst.calls.length, n, '同值不得重复 setData（狂触发会导致抖动）');
});

stest('keyboard：kbShouldLift=false 不动底边，且不污染去重游标（重开仍能抬）', () => {
  const opts = loadCompiled('utils/keyboard-behavior.js');
  const inst = makeInst(opts);
  inst.kbInit({ baseRpx: 140, deductRpx: 108, extraPx: 15 });
  let liftEnabled = false;
  inst.kbShouldLift = () => liftEnabled;
  inst.kbOnInputFocus({ detail: { height: 336 } });
  assert.strictEqual(inst.data.kbBottomPx, 70, '收起态（浮窗未展开）不得随键盘乱跑');
  liftEnabled = true;
  inst.kbOnInputFocus({ detail: { height: 336 } });
  assert.strictEqual(inst.data.kbBottomPx, 367, '浮窗展开后同一键盘高度必须立刻生效（游标未被污染）');
});

stest('keyboard：首帧即收起态（kbShouldLift=false）kbInit 仍须落到基线——真机回归锚：底边停在初值 0 会让悬浮球贴屏底被原生 tabBar 挡住', () => {
  const opts = loadCompiled('utils/keyboard-behavior.js');
  const inst = makeInst(opts);
  inst.kbShouldLift = () => false; // 工作台形态：进入页面时浮窗未展开
  inst.kbInit({ baseRpx: 140, deductRpx: 108, extraPx: 15 });
  assert.strictEqual(inst.data.kbBottomPx, 70, '不接管 = 钉基线，而非什么都不做（data 初值 0 = 屏底）');
  assert.strictEqual(inst.data.kbBottomRpx, 140, 'rpx 形态同步（s-ai-fab bottom 属性消费方）');
  const n = inst.calls.length;
  inst.kbOnInputFocus({ detail: { height: 336 } });
  inst.kbReset();
  assert.strictEqual(inst.calls.length, n, '已在基线时收起态事件不得重复 setData');
  assert.strictEqual(inst.data.kbBottomPx, 70, '收起态全程恒为基线');
});

stest('keyboard：kbReset 回基线；无 kbInit 时所有入口安全（不抛）', () => {
  const opts = loadCompiled('utils/keyboard-behavior.js');
  const inst = makeInst(opts);
  inst.kbOnInputFocus({ detail: { height: 300 } }); // 未 init
  inst.kbReset();
  inst.kbInit({ baseRpx: 0 });
  inst.kbShouldLift = () => true;
  inst.kbOnInputFocus({ detail: { height: 320 } });
  assert.strictEqual(inst.data.kbBottomPx, 320, 'qa 口径：base=0 → 输入栏底边=键盘高度');
  inst.kbReset();
  assert.strictEqual(inst.data.kbBottomPx, 0, '复位贴屏底');
});

stest('keyboard：kbUnbindGlobal 必须传本实例回调（禁无参 off 拔掉全进程监听）', () => {
  const opts = loadCompiled('utils/keyboard-behavior.js');
  const inst = makeInst(opts);
  const origOn = global.wx.onKeyboardHeightChange;
  const origOff = global.wx.offKeyboardHeightChange;
  const bound = [];
  const offed = [];
  global.wx.onKeyboardHeightChange = (cb) => { bound.push(cb); };
  global.wx.offKeyboardHeightChange = (cb) => { offed.push(cb); };
  try {
    inst.kbBindGlobal();
    inst.kbBindGlobal(); // 重复绑定须幂等
    assert.strictEqual(bound.length, 1, '重复 kbBindGlobal 不得重复注册');
    inst.kbUnbindGlobal();
    assert.strictEqual(offed.length, 1, '须解绑一次');
    assert.strictEqual(offed[0], bound[0], 'off 必须传与 on 同一个函数对象（无参=移除全部监听）');
    assert.ok(offed[0], 'off 回调不得为 undefined');
  } finally {
    global.wx.onKeyboardHeightChange = origOn;
    global.wx.offKeyboardHeightChange = origOff;
  }
});

// ───────── ② qa 页进页定位时序 ─────────

stest('qa：scrollToBottom 置 pending 闸门 → 同值才清空 → 下一帧指锚点 → 收尾放行「加载更早」', async () => {
  const opts = loadOptions('pages/qa/qa.js', 'Component');
  const inst = makeInst(opts);
  inst._bottomPending = false;
  // 基座口径：harness 已为 wx.nextTick 落显式桩（微任务执行，与真机
  // 「本次数据更新渲染完成后再执行、不进渲染队列」同形），本例不再就地自建桩。
  inst.scrollToBottom();
  // pending 闸门必须先于任何 setData 置位：锚点未变时首帧可以零 setData，闸门却不能缺席
  assert.strictEqual(inst._bottomPending, true, '定位期间上滑加载须被挡住（否则定位被插数据推翻）');
  // 初值 scrollToView='' 与目标不同值 → 清空步骤须跳过（同值 setData 不触发滚动，清了反而多一帧）
  assert.ok(!inst.calls.some((c) => c.scrollToView === ''),
    '锚点本就是空值时不得先清一次（多余 setData）：' + JSON.stringify(inst.calls));
  // 锚点经 wx.nextTick 落定；等「bottom-anchor 已下发」这一身份，替代定长小窗
  await waitFor(() => inst.calls.some((c) => c.scrollToView === 'bottom-anchor'), 3000);
  assert.ok(inst.calls.some((c) => c.scrollToView === 'bottom-anchor'),
    '须在数据落盘后的下一帧把锚点指向底部');
  // 第二次调用（锚点已 = bottom-anchor）才走「先清后指」——scroll-into-view 同值不重新触发
  const before = inst.calls.length;
  inst.scrollToBottom();
  assert.strictEqual(inst.calls[before].scrollToView, '', '锚点已指底部时须先清空，否则第二次定位失效');
  // 收尾在 400ms 定时器（第二次定位叠 120ms 重试，收尾实际 ≈430ms）：等 pending 闸门放下
  // 且锚点复位这两个身份都成立，替代定长 500ms 窗
  await waitFor(() => inst._bottomPending === false && inst.data.scrollToView === '', 3000);
  assert.strictEqual(inst._bottomPending, false, '定位收尾后放行加载更早');
  assert.strictEqual(inst.data.scrollToView, '', '锚点收尾须复位（否则下次新增消息不会再触发滚动）');
});

stest('qa：scrollToView 不得与消息数据同批下发（旧 bug 的回归锚）', () => {
  const src = fs.readFileSync(path.join(BUILD, 'pages/qa/qa.js'), 'utf8');
  const offenders = src.split('\n').filter((ln) =>
    /scrollToView\s*:/.test(ln) && /(messages|historyMessages)\s*:/.test(ln));
  assert.strictEqual(offenders.length, 0,
    '锚点与消息数据同批 setData → 渲染异步导致定位落空（进页停在最老一条）：\n' + offenders.join('\n'));
});

// ───────── ③ s-sheet 键盘避让：抬升量必须与面板可用高同源 ─────────
//  老板实机报障「出库弹窗·出库原因显示不全」：键盘弹起后 .s-sheet 仍按 85vh 计高，
// 而包裹层又被塞进 padding-bottom=键盘高 → 总高 > 屏高，面板顶边被推出屏幕上方，
// 靠上的字段（出库原因）整块被裁。修法 = 抬升量落 CSS 变量 --kb-h，面板 max-height 同量收缩。

/** 取 s-sheet 组件 options（编译产物；harness 已给 global.Behavior 桩）。 */
function sheetOptions() {
  return loadOptions('components/s-sheet/index.js', 'Component');
}

/** 打桩 wx 键盘监听，返回 { bind, fire, offed }：fire(h) 模拟一次键盘高度变化。 */
function stubKeyboard() {
  const origOn = global.wx.onKeyboardHeightChange;
  const origOff = global.wx.offKeyboardHeightChange;
  let cb = null;
  const offed = [];
  global.wx.onKeyboardHeightChange = (fn) => { cb = fn; };
  global.wx.offKeyboardHeightChange = (fn) => { offed.push(fn); };
  return {
    offed,
    hasBinding: () => !!cb,
    fire: (h) => cb && cb({ height: h }),
    restore() {
      global.wx.onKeyboardHeightChange = origOn;
      global.wx.offKeyboardHeightChange = origOff;
    },
  };
}

stest('s-sheet：键盘抬升量同时落 padding 与 --kb-h 变量（面板按变量收缩，禁只抬不缩）', () => {
  const opts = sheetOptions();
  const kb = stubKeyboard();
  try {
    const inst = makeInst(opts);
    inst.data.visible = true;
    inst._bindKeyboard();
    assert.ok(kb.hasBinding(), 'keyboardAvoid 须注册键盘高度监听');
    kb.fire(300);
    assert.strictEqual(inst.data.kbStyle, '--kb-h:300px;padding-bottom:300px;',
      '抬升量必须同源两份：padding 抬起面板、--kb-h 供 max-height 扣掉同一段高');
    kb.fire(0);
    assert.strictEqual(inst.data.kbStyle, '', '键盘收起须完全复位（变量残留会让面板永久变矮）');
  } finally {
    kb.restore();
  }
});

stest('s-sheet：弹层关闭态收到键盘事件不得抬升', () => {
  const opts = sheetOptions();
  const kb = stubKeyboard();
  try {
    const inst = makeInst(opts);
    inst.data.visible = false;
    inst._bindKeyboard();
    kb.fire(300);
    assert.strictEqual(inst.data.kbStyle, '', 'visible=false 时不得写入抬升样式');
  } finally {
    kb.restore();
  }
});

stest('s-sheet wxss：面板 max-height 须按 --kb-h 收缩（85vh 裸值＝键盘弹起时顶边出屏）', () => {
  const src = fs.readFileSync(path.join(MP_ROOT, 'components/s-sheet/index.wxss'), 'utf8');
  const bare = src.split('\n').filter((ln) => /^\s*max-height:\s*85vh\s*;/.test(ln));
  assert.strictEqual(bare.length, 0,
    '.s-sheet / .s-sheet-body 不得再写裸 85vh（键盘避让时总高会超屏），须 calc(85vh - var(--kb-h, 0px))：\n'
      + bare.join('\n'));
  const shrunk = src.split('\n').filter((ln) => /max-height:\s*calc\(85vh\s*-\s*var\(--kb-h/.test(ln));
  assert.ok(shrunk.length >= 2, '.s-sheet 与 .s-sheet-body 两层都要按键盘高收缩，实际命中 ' + shrunk.length + ' 行');
});

// ───────── ③-附 键盘避让主源：宿主透传 focus 带下来的键盘高 ─────────
// 一条腿，而微信自绘数字键盘（input type=number）在该机上不喂全局事件 ⇒ 抬升量为 0（实测面板底边贴屏底）。
// 本仓  已定口径（utils/keyboard-behavior 头注）：input 的 focus 事件自带 detail.height，
// 更贴「点进输入框」这一动作且不受监听注册时机影响 ⇒ 现口径＝focus 为主源、全局事件为回落。

stest('s-sheet：keyboardHeight 属性（主源）与全局回调写同一式（padding + --kb-h 同源两份）', () => {
  const opts = sheetOptions();
  const inst = makeInst(opts);
  inst.data.visible = true;
  opts.observers.keyboardHeight.call(inst, 300);
  assert.strictEqual(inst.data.kbStyle, '--kb-h:300px;padding-bottom:300px;',
    '主源抬升量必须与回落源完全同式（两份同源：padding 抬起面板、变量收缩面板高）');
  opts.observers.keyboardHeight.call(inst, 0);
  assert.strictEqual(inst.data.kbStyle, '', '键盘高归 0（失焦）须完全复位');
});

stest('s-sheet：弹层关闭态收到 keyboardHeight 属性变更不得抬升', () => {
  const opts = sheetOptions();
  const inst = makeInst(opts);
  inst.data.visible = false;
  opts.observers.keyboardHeight.call(inst, 300);
  assert.strictEqual(inst.data.kbStyle, '', 'visible=false 时主源同样不得写抬升（同页其它输入框弹键盘不推动已关弹层）');
});

stest('s-input：focus 事件必须透传 detail.height（缺省回 0）——键盘避让主源的取数口', () => {
  const opts = loadOptions('components/s-input/index.js', 'Component');
  const inst = makeInst(opts);
  const sent = [];
  inst.triggerEvent = (name, detail) => { sent.push({ name, detail }); };
  inst.onFocus({ detail: { value: '12323', height: 300 } });
  const focus = sent.find((s) => s.name === 'focus');
  assert.ok(focus, 'focus 事件须照常派发');
  assert.strictEqual(focus.detail.value, '12323', 'value 不得丢（既有契约）');
  assert.strictEqual(focus.detail.height, 300,
    '微信自 focus 事件起就随 detail.height 下发键盘高（基础库 1.9.90），s-input 不得把它吃掉');
  const inst2 = makeInst(opts);
  const sent2 = [];
  inst2.triggerEvent = (name, detail) => { sent2.push({ name, detail }); };
  inst2.onFocus({ detail: { value: '' } });
  assert.strictEqual(sent2.find((s) => s.name === 'focus').detail.height, 0,
    '设备没给高度时须回 0（调用方据此判「本源未给高」，交回落源）');
});

// 组件已不在树里，判据对象消失。键盘避让主源的**通用**判据（s-input focus/blur 透传、s-sheet
// 接 keyboardHeight、禁无参 off）仍在上方与下方各档逐条钉住，此处不留死项。

// ───────── ④ 全仓禁无参 off ─────────

stest('全仓（miniprogram/**/*.ts）禁 wx.offKeyboardHeightChange() 无参调用', () => {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'miniprogram_npm' || e.name === '.build') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.ts')) continue;
      fs.readFileSync(p, 'utf8').split('\n').forEach((ln, i) => {
        if (/offKeyboardHeightChange\s*\(\s*\)/.test(ln)) hits.push(`${path.relative(MP_ROOT, p)}:${i + 1}`);
      });
    }
  };
  walk(MP_ROOT);
  assert.deepStrictEqual(hits, [],
    'offKeyboardHeightChange() 无参 = 移除全进程监听（含 s-sheet 的键盘避让），必须传本实例回调：\n' + hits.join('\n'));
});

// ───────── ⑤ s-dialog 键盘最小抬升 ─────────
//  老板真机报障：confirm 弹窗弹起输入法后，工具条 + 键盘整体盖住按钮行。
// 对话框居中在屏，若照 s-sheet 整量抬键盘高，短对话框会飞到屏幕上半区 → 改为「最小抬升」：
// 包裹层 padding-bottom P 使居中面板上移 P/2，取 P = panelH - H + 2(kb + gap)（面板底贴键盘上沿 + 12px），
// 上限 H - panelH - 2gap（面板高于可用空间时钉住顶边不裁切）；量不到面板高时回退整量抬升 P = 2kb。

/** 取 s-dialog 组件 options（编译产物）。 */
function dialogOptions() {
  return loadOptions('components/s-dialog/index.js', 'Component');
}

/** 打桩 createSelectorQuery：量 .s-dialog 面板高（rect=null 模拟量不到）。 */
function stubPanelQuery(rect) {
  return {
    select: () => ({
      boundingClientRect: (cb) => ({ exec: () => cb(rect) }),
    }),
  };
}

/** 打桩视口高（wx.getWindowInfo），返回恢复函数。 */
function stubWindowH(h) {
  const orig = global.wx.getWindowInfo;
  global.wx.getWindowInfo = () => ({ windowHeight: h });
  return () => { global.wx.getWindowInfo = orig; };
}

stest('s-dialog：最小抬升＝面板底贴键盘上沿 12px（P = panelH - H + 2(kb + gap)）', () => {
  const opts = dialogOptions();
  const kb = stubKeyboard();
  const restoreWin = stubWindowH(800);
  try {
    const inst = makeInst(opts);
    inst.createSelectorQuery = () => stubPanelQuery({ height: 300 });
    inst.data.visible = true;
    inst._bindKeyboard();
    assert.ok(kb.hasBinding(), '键盘监听须在组件挂载时注册');
    kb.fire(336);
    // P = 300 - 800 + 2×(336 + 12) = 196 → 面板上移 98 → 面板底 452 = 键盘上沿 464 - 12 ✓
    assert.strictEqual(inst.data.kbStyle, 'padding-bottom:196px;',
      '短对话框只抬到贴键盘上沿（整量 336 会让面板底与键盘间空出一大段，视觉上飞到上半区）');
  } finally {
    kb.restore();
    restoreWin();
  }
});

stest('s-dialog：面板高于可用空间时钉住顶边（P 封顶 H - panelH - 2gap，禁推出屏幕）', () => {
  const opts = dialogOptions();
  const kb = stubKeyboard();
  const restoreWin = stubWindowH(800);
  try {
    const inst = makeInst(opts);
    inst.createSelectorQuery = () => stubPanelQuery({ height: 700 });
    inst.data.visible = true;
    inst._bindKeyboard();
    kb.fire(336);
    // need = 700-800+696 = 596 → 封顶 max = 800-700-24 = 76（面板顶边停在 gap=12 处，底边压键盘下）
    assert.strictEqual(inst.data.kbStyle, 'padding-bottom:76px;',
      '面板比可用空间还高时必须钉顶（继续抬会让面板顶边出屏、标题与输入框被裁）');
  } finally {
    kb.restore();
    restoreWin();
  }
});

stest('s-dialog：量不到面板高（无渲染打桩）回退整量抬升 P = 2kb', () => {
  const opts = dialogOptions();
  const kb = stubKeyboard();
  const restoreWin = stubWindowH(800);
  try {
    const inst = makeInst(opts);
    inst.createSelectorQuery = () => stubPanelQuery(null);
    inst.data.visible = true;
    inst._bindKeyboard();
    kb.fire(300);
    assert.strictEqual(inst.data.kbStyle, 'padding-bottom:600px;',
      '量不到高时按整量键盘高抬升（面板高必小于屏高的对话框恒能脱出键盘）');
  } finally {
    kb.restore();
    restoreWin();
  }
});

stest('s-dialog：收起键盘 / 关闭弹窗都必须复位抬升量', () => {
  const opts = dialogOptions();
  const kb = stubKeyboard();
  const restoreWin = stubWindowH(800);
  try {
    const inst = makeInst(opts);
    inst.createSelectorQuery = () => stubPanelQuery({ height: 300 });
    inst.data.visible = true;
    inst._bindKeyboard();
    kb.fire(336);
    assert.notStrictEqual(inst.data.kbStyle, '', '前置：抬升已生效');
    kb.fire(0);
    assert.strictEqual(inst.data.kbStyle, '', '键盘收起须复位（抬升量残留会让下次开弹窗位置错乱）');
    kb.fire(336);
    opts.observers.visible.call(inst, false);
    assert.strictEqual(inst.data.kbStyle, '', '弹窗关闭（visible→false）须清抬升量');
  } finally {
    kb.restore();
    restoreWin();
  }
});

stest('s-dialog：弹窗关闭态收到键盘事件不得写入抬升量', () => {
  const opts = dialogOptions();
  const kb = stubKeyboard();
  const restoreWin = stubWindowH(800);
  try {
    const inst = makeInst(opts);
    inst.createSelectorQuery = () => stubPanelQuery({ height: 300 });
    inst.data.visible = false;
    inst._bindKeyboard();
    kb.fire(336);
    assert.strictEqual(inst.data.kbStyle, '', 'visible=false 时不得抬升（同页其它输入框弹键盘不应推动已关弹窗）');
  } finally {
    kb.restore();
    restoreWin();
  }
});

stest('s-dialog wxml：kbStyle 挂包裹层 + textarea 关系统顶起（避免双重位移）', () => {
  const raw = fs.readFileSync(path.join(MP_ROOT, 'components/s-dialog/index.wxml'), 'utf8');
  const src = raw.replace(/<!--[\s\S]*?-->/g, '');
  assert.match(src, /class="s-dialog-kbwrap"\s+style="\{\{kbStyle\}\}"/,
    '抬升量必须挂包裹层行内样式（面板自身无内联样式，玻璃材质规则纯类承载）');
  assert.match(src, /adjust-position="\{\{false\}\}"/,
    '弹层 textarea 必须关系统顶起：弹层是 position:fixed，系统顶起会与自身抬升双重位移');
  const cancelAt = src.indexOf('bind:tap="onCancel"');
  const confirmAt = src.indexOf('bind:tap="onConfirm"');
  assert.ok(cancelAt > 0 && confirmAt > cancelAt,
    '按钮序必须「取消左 / 确定右」（grid 无显式排列，DOM 行序即视觉序）');
  assert.ok(!/danger/.test(src),
    'danger 参数已退休（2026-09-27 老板裁定：品牌色为红，实心/空心不再承载危险语义）——注释可提历史，活代码禁引用');
});
