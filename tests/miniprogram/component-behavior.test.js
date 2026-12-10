// 组件行为测试（s-qr-box / s-ai-fab）：真实执行组件逻辑，而非仅结构/文件存在性快照。
// 运行：node --test tests/miniprogram/component-behavior.test.js
//
// 原理：复用 tests/miniprogram/harness.js 的编译与运行时（wx mock / Component 捕获），
// 把编译后的组件 options 加载进来，构造最小组件实例（setData / triggerEvent /
// createSelectorQuery 打桩），断言「属性驱动渲染」与「事件发射」等真实行为。
const { TEAM_1_NAME, TEAM_2_NAME } = require('./fixtures/ids');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { compile, withLock, BUILD, waitFor } = require('./harness');
const { stest } = require('./harness');

// 自愈合：若本次测试依赖的组件编译产物缺失（.build 过期 / 曾未包含 s-ai-fab），
// 强制重建一次，保证行为测试在任意干净检出上可复现，不被 harness 的 .build 缓存早期返回坑到。
const _sAiFabBuild = path.join(BUILD, 'components', 's-ai-fab', 'index.js');
if (!fs.existsSync(_sAiFabBuild)) {
  process.env.MP_REBUILD = '1';
}
compile();

// 串行化（harness 共享全局状态）
// 加载编译后的组件 options（复用 harness 的 Component 捕获模式）
function loadComponent(rel) {
  const fp = path.join(BUILD, 'components', rel, 'index.js');
  if (!fs.existsSync(fp)) throw new Error('编译产物不存在: ' + fp + '（先运行 compile()）');
  delete require.cache[require.resolve(fp)];
  let captured = null;
  const orig = global.Component;
  global.Component = (opts) => { captured = opts; };
  try {
    require(fp);
  } finally {
    global.Component = orig;
  }
  if (!captured) throw new Error('组件未注册 Component(): ' + rel);
  return captured;
}

// 最小组件实例：注入 setData / triggerEvent / createSelectorQuery 等运行时 API
function swapWx(name, impl) {
  /** 临时替换 wx API，返回还原句柄；原值为 undefined 时用 delete 还原（避免留 undefined 影子盖掉兜底）。 */
  const orig = global.wx[name];
  global.wx[name] = impl;
  return () => {
    if (orig === undefined) delete global.wx[name];
    else global.wx[name] = orig;
  };
}
function makeInst(opts) {
  const data = Object.assign({}, opts.data || {});
  for (const [k, spec] of Object.entries(opts.properties || {})) {
    if (!(k in data)) data[k] = spec && typeof spec === 'object' ? spec.value : undefined;
  }
  const inst = {
    data,
    __events: [],
    setData(patch, cb) {
      Object.assign(inst.data, patch);
      if (typeof cb === 'function') cb();
    },
    triggerEvent(name, detail) {
      inst.__events.push({ name, detail });
    },
    createSelectorQuery() {
      return { select: () => ({ fields: () => ({ exec() {} }) }) };
    },
  };
  for (const [k, fn] of Object.entries(opts.lifetimes || {})) inst['__lt_' + k] = fn.bind(inst);
  for (const [k, fn] of Object.entries(opts.methods || {})) inst[k] = fn.bind(inst);
  for (const [k, fn] of Object.entries(opts.observers || {})) inst['__obs_' + k] = fn.bind(inst);
  return inst;
}

// 2D 上下文记录器：s-qr-box 的 renderQr 会为暗模块 fillRect
function makeCtx(rec) {
  const noop = () => {};
  return {
    set fillStyle(v) {},
    set globalAlpha(v) {},
    set globalCompositeOperation(v) {},
    beginPath: noop, moveTo: noop, quadraticCurveTo: noop, closePath: noop,
    fill: noop, save: noop, restore: noop, scale: noop, clearRect: noop,
    fillRect: () => { rec.fills++; },
    createLinearGradient: () => ({ addColorStop: noop }),
    requestAnimationFrame: noop,
  };
}

// 给实例装一个「返回真实画布节点」的 createSelectorQuery（用于绘制断言）
function withCanvas(inst, rec) {
  const ctx = makeCtx(rec);
  const node = { width: 0, height: 0, getContext: () => ctx };
  inst.createSelectorQuery = () => ({
    select: () => ({ fields: () => ({ exec: (cb) => cb([{ node }]) }) }),
  });
  return node;
}

// ===================== s-qr-box =====================
stest('s-qr-box：属性默认值正确（value/qrSize/qrLevel）', () => {
  const c = loadComponent('s-qr-box');
  const inst = makeInst(c);
  assert.strictEqual(inst.data.value, '');
  assert.strictEqual(inst.data.qrSize, 200);
  assert.strictEqual(inst.data.qrLevel, 'M');
});

stest('s-qr-box：attached 生成 25 个伪码点（3n/5n 透明，13 实心）', () => {
  const c = loadComponent('s-qr-box');
  const inst = makeInst(c);
  inst.__lt_attached();
  assert.strictEqual(inst.data.dots.length, 25, '应生成 25 个点');
  const trues = inst.data.dots.filter(Boolean).length;
  assert.strictEqual(trues, 13, '25 点中应有 13 个实心（i%3!=0 且 i%5!=0）');
});

stest('s-qr-box：value 为空时 renderQr 直接 return（不绘制，无异常）', () => {
  const c = loadComponent('s-qr-box');
  const rec = { fills: 0 };
  const inst = makeInst(c);
  withCanvas(inst, rec);
  inst.setData({ value: '' });
  assert.doesNotThrow(() => inst.renderQr());
  assert.strictEqual(rec.fills, 0, '空 value 不应绘制任何模块');
});

stest('s-qr-box：有 value 时 renderQr 真正绘制暗模块（fillRect > 0）', () => {
  const c = loadComponent('s-qr-box');
  const rec = { fills: 0 };
  const inst = makeInst(c);
  withCanvas(inst, rec);
  inst.setData({ value: 'https://example.com/invite/abc' });
  inst.renderQr();
  assert.ok(rec.fills > 0, '应至少为暗模块调用一次 fillRect（真实绘制）');
});

stest('s-qr-box：value observer 在值变化时触发 renderQr', () => {
  const c = loadComponent('s-qr-box');
  const rec = { fills: 0 };
  const inst = makeInst(c);
  withCanvas(inst, rec);
  inst.setData({ value: 'https://example.com/seed' });
  inst.__obs_value(); // 模拟属性变化 observer
  assert.ok(rec.fills > 0, 'observer 应触发绘制');
});

// ===================== s-ai-fab =====================
stest('s-ai-fab：属性默认值正确（size/bottom/active）', () => {
  const c = loadComponent('s-ai-fab');
  const inst = makeInst(c);
  assert.strictEqual(inst.data.size, 132);
  assert.strictEqual(inst.data.bottom, 140);
  assert.strictEqual(inst.data.active, false);
});

stest('s-ai-fab：onTap 触发 tap 事件（emit）', () => {
  const c = loadComponent('s-ai-fab');
  const inst = makeInst(c);
  inst.onTap();
  assert.strictEqual(inst.__events.length, 1, '应发射一个事件');
  assert.strictEqual(inst.__events[0].name, 'tap');
});

stest('s-ai-fab：onTouch 将指针幅度夹在 [-1.5, 1.5]', () => {
  const c = loadComponent('s-ai-fab');
  const inst = makeInst(c);
  const saved = global.wx.getWindowInfo;
  // 提供真实屏幕尺寸，使 pointer 计算可断言
  global.wx.getWindowInfo = () => ({ screenWidth: 750, screenHeight: 1334, pixelRatio: 2 });
  try {
    inst.onTouch({ touches: [{ clientY: 1334 }] }); // 顶部
    assert.ok(inst._pointer >= -1.5 && inst._pointer <= 1.5, '顶部指针应在范围内');
    assert.strictEqual(inst._pointer, 1.5, '顶部应被夹到 +1.5');
    inst.onTouch({ touches: [{ clientY: 0 }] }); // 底部
    assert.strictEqual(inst._pointer, -1.5, '底部应被夹到 -1.5');
  } finally {
    global.wx.getWindowInfo = saved;
  }
});

// ===================== s-navbar（新建：沉浸式导航栏） =====================
stest('s-navbar：属性默认值正确（showBack/backUrl/edge/fixed，无 title/bg 属性）', () => {
  const c = loadComponent('s-navbar');
  const props = c.properties || {};
  assert.ok(!props.title, '不暴露 title 属性（页面不渲染标题）');
  assert.ok(!props.bg, '不暴露 bg 属性（导航区不给整条背景；元素级玻璃由返回钮、店铺选择器胶囊各自承载）');
  assert.strictEqual(props.showBack && props.showBack.value, true, 'showBack 默认 true');
  assert.strictEqual(props.backUrl && props.backUrl.value, '', 'backUrl 默认空');
  assert.strictEqual(props.edge && props.edge.value, true, 'edge 默认 true（贴边抵消 page padding）');
  assert.strictEqual(props.fixed && props.fixed.value, true, 'fixed 默认 true（钉视口顶不随滚动）');
  // 数据默认：胶囊高度与避让留白（与微信胶囊同高居中的基础）
  assert.strictEqual((c.data || {}).capH, 32, 'capH 默认 32（胶囊高度兜底）');
  assert.strictEqual((c.data || {}).rightPad, 0, 'rightPad 默认 0（未测量不避让）');
});

stest('s-navbar：attached 按微信胶囊测量导航条高度（官方公式）+ 右侧避让', () => {
  const c = loadComponent('s-navbar');
  const inst = makeInst(c);
  // 模拟：状态栏 20px、胶囊 top=32 height=32 → 导航条高 = (32-20)*2+32 = 56；
  // 屏宽 375、胶囊 right=340 → rightPad = 375-340 = 35；capH = 胶囊高 32（导航元素统一此高）
  const restoreWindow = swapWx('getWindowInfo', () => ({ statusBarHeight: 20, windowWidth: 375 }));
  const restoreMenu = swapWx('getMenuButtonBoundingClientRect', () => ({ top: 32, height: 32, right: 340 }));
  try {
    inst.__lt_attached && inst.__lt_attached();
    assert.strictEqual(inst.data.statusBarHeight, 20, '状态栏高度应为 20');
    assert.strictEqual(inst.data.navBarHeight, 56, '导航条高度应为 (32-20)*2+32=56');
    assert.strictEqual(inst.data.capH, 32, '胶囊高度应为 32（导航元素统一高度）');
    assert.strictEqual(inst.data.rightPad, 35, '右侧避让应为 屏宽-胶囊右缘=35');
  } finally {
    restoreMenu();
    restoreWindow();
  }
});

stest('s-navbar：测量失败时回落默认值（状态栏 20 / 导航条 44）', () => {
  const c = loadComponent('s-navbar');
  const inst = makeInst(c);
  const restoreWindow = swapWx('getWindowInfo', () => { throw new Error('no win'); });
  const restoreMenu = swapWx('getMenuButtonBoundingClientRect', () => { throw new Error('no menu'); });
  try {
    inst.__lt_attached && inst.__lt_attached();
    assert.strictEqual(inst.data.statusBarHeight, 20, '测量失败回落 20');
    assert.strictEqual(inst.data.navBarHeight, 44, '测量失败回落 44');
    assert.strictEqual(inst.data.capH, 32, '测量失败回落 32（胶囊默认高）');
    assert.strictEqual(inst.data.rightPad, 0, '测量失败回落 0（不避让）');
  } finally {
    restoreMenu();
    restoreWindow();
  }
});

stest('s-navbar：backUrl 存在时 onBack 走 navigateTo，否则 navigateBack', () => {
  const c = loadComponent('s-navbar');
  const inst = makeInst(c);
  // nav-behavior 的 navTo 以 Behavior 形式混入，makeInst 只绑组件自身 methods；
  // 这里按 nav-behavior 语义注入等效 stub（含 500ms 防重锁，与真实行为一致）
  inst._lastNavAt = 0;
  inst.navTo = (url) => { const now = Date.now(); if (inst._lastNavAt && now - inst._lastNavAt < 500) return; inst._lastNavAt = now; wx.navigateTo({ url }); };
  const nav = [];
  const restoreNavigateTo = swapWx('navigateTo', (o) => nav.push(['navigateTo', o.url]));
  const restoreNavigateBack = swapWx('navigateBack', () => nav.push(['navigateBack']));
  const restoreSwitchTab = swapWx('switchTab', (o) => nav.push(['switchTab', o.url]));
  const origPages = global.getCurrentPages;
  try {
    // 有 backUrl → navigateTo
    inst.setData({ backUrl: '/pages/inventory/inventory' });
    inst.onBack();
    assert.deepStrictEqual(nav[nav.length - 1], ['navigateTo', '/pages/inventory/inventory'], 'backUrl 应 navigateTo');

    // 无 backUrl 且栈 >1 → navigateBack
    const pages = [{ route: 'pages/task-detail/index' }, { route: 'pages/workbench/workbench' }];
    global.getCurrentPages = () => pages;
    inst.setData({ backUrl: '' });
    inst.onBack();
    assert.deepStrictEqual(nav[nav.length - 1], ['navigateBack'], '栈深>1 应 navigateBack');

    // 栈=1 → switchTab workbench
    global.getCurrentPages = () => [{ route: 'pages/workbench/workbench' }];
    inst.onBack();
    assert.deepStrictEqual(nav[nav.length - 1], ['switchTab', '/pages/workbench/workbench'], '栈=1 应 switchTab 回工作台');
  } finally {
    restoreSwitchTab();
    restoreNavigateBack();
    restoreNavigateTo();
    global.getCurrentPages = origPages;
  }
});

stest('s-navbar：extra=false 占位高度不含附加区（默认 0）', () => {
  const c = loadComponent('s-navbar');
  const inst = makeInst(c);
  // attached 测量（让 statusBarHeight/navBarHeight 有真实值）
  const restoreWindow = swapWx('getWindowInfo', () => ({ statusBarHeight: 20, windowWidth: 375 }));
  const restoreMenu = swapWx('getMenuButtonBoundingClientRect', () => ({ top: 32, height: 32, right: 340 }));
  try {
    inst.__lt_attached && inst.__lt_attached();
    assert.strictEqual(inst.data.extraPadPx, 0, 'extra=false 应无附加区占位');
  } finally {
    restoreMenu();
    restoreWindow();
  }
});

stest('s-navbar：extra=true 按 extraHeight rpx 换算附加区占位高度', () => {
  const c = loadComponent('s-navbar');
  const inst = makeInst(c);
  const restoreWindow = swapWx('getWindowInfo', () => ({ statusBarHeight: 20, windowWidth: 375 }));
  const restoreMenu = swapWx('getMenuButtonBoundingClientRect', () => ({ top: 32, height: 32, right: 340 }));
  try {
    inst.__lt_attached && inst.__lt_attached();
    // 观察者键为 'extra, extraHeight'（makeInst 绑定为 __obs_extra, extraHeight，点号访问不到）
    const obsKey = 'extra, extraHeight';
    const obs = Object.entries(c.observers || {}).find(([k]) => k.replace(/\s/g, '') === obsKey.replace(/\s/g, ''));
    assert.ok(obs, 's-navbar 应存在 extra, extraHeight 观察者');
    const fn = obs[1].bind(inst);
    // 375 宽 → 1rpx = 0.5px；56rpx = 28px（ceil）
    inst.setData({ extra: true, extraHeight: 56 });
    fn();
    assert.strictEqual(inst.data.extraPadPx, 28, '56rpx 换算 375 屏宽应为 28px，实际 ' + inst.data.extraPadPx);
    // 关闭后回落 0（退出模拟条消失，占位回收）
    inst.setData({ extra: false });
    fn();
    assert.strictEqual(inst.data.extraPadPx, 0, 'extra=false 后占位应回落 0');
  } finally {
    restoreMenu();
    restoreWindow();
  }
});

// ===================== s-team-picker（单店收敛：隐藏「全部店铺」） =====================
// 观察者键 = 'teams, value, showAll, allLabel'（按 whitespace 归一后匹配）
function pickerObserver(c) {
  const obs = Object.entries(c.observers || {}).find(([k]) => k.replace(/\s/g, '') === 'teams,value,showAll,allLabel');
  return obs ? obs[1] : null;
}

stest('s-team-picker：多店 + showAll → 选项含「全部店铺」首行', () => {
  const c = loadComponent('s-team-picker');
  const inst = makeInst(c);
  const fn = pickerObserver(c);
  assert.ok(typeof fn === 'function', '应存在 observers（teams/value/showAll/allLabel）');
  fn.call(inst, [
    { id: 8001, name: TEAM_1_NAME },
    { id: 8002, name: TEAM_2_NAME },
  ], -1, true, '全部店铺');
  const opts = inst.data.teamOptions || [];
  assert.strictEqual(opts.length, 3, '两店 + 全部首行应 3 项，实际 ' + JSON.stringify(opts));
  assert.strictEqual(opts[0].label, '全部店铺', '首行应是「全部店铺」');
  assert.strictEqual(inst.data.displayName, '全部店铺', 'value=-1 多店应显示「全部店铺」');
});

stest('s-team-picker：单店 + showAll → 隐藏「全部店铺」，选中回落该店', () => {
  const c = loadComponent('s-team-picker');
  const inst = makeInst(c);
  const fn = pickerObserver(c);
  assert.ok(typeof fn === 'function', '应存在 picker observers');
  fn.call(inst, [
    { id: 8001, name: TEAM_1_NAME },
  ], -1, true, '全部店铺');
  const opts = inst.data.teamOptions || [];
  assert.strictEqual(opts.length, 1, '单店应只剩 1 项（无全部首行），实际 ' + JSON.stringify(opts));
  assert.strictEqual(opts[0].value, 0, '唯一选项 value 应为 0（单店下标）');
  assert.strictEqual(inst.data.displayName, TEAM_1_NAME, '单店 value=-1 应回落到该店名，避免显示空「选择店铺」');
});

stest('s-team-picker：单店 + showAll=false → 不含全部（老语义保持）', () => {
  const c = loadComponent('s-team-picker');
  const inst = makeInst(c);
  const fn = pickerObserver(c);
  assert.ok(typeof fn === 'function', '应存在 picker observers');
  fn.call(inst, [
    { id: 8001, name: TEAM_1_NAME },
  ], 0, false, '全部店铺');
  assert.strictEqual(inst.data.teamOptions.length, 1, 'showAll=false 单店仍 1 项');
  assert.strictEqual(inst.data.displayName, TEAM_1_NAME);
});

//  文案统一：allLabel 默认「全部店铺」；新增 subLabel 副文案（弹层提示可见性收敛）
stest('s-team-picker：文案统一默认「全部店铺」+ subLabel 副文案契约', () => {
  const c = loadComponent('s-team-picker');
  assert.strictEqual(
    c.properties.allLabel && c.properties.allLabel.value,
    '全部店铺',
    'allLabel 默认值应统一为「全部店铺」（原「全部可见店铺」）'
  );
  assert.ok(
    c.properties.subLabel && typeof c.properties.subLabel.value === 'string' && c.properties.subLabel.value.length > 0,
    '应新增 subLabel 属性（弹层副文案，提示可见性收敛）'
  );
  const inst = makeInst(c);
  assert.strictEqual(inst.data.subLabel, c.properties.subLabel.value, 'subLabel 实例值应等于属性默认值');
});


// ===================== s-md-view（锚点滚动：>>> 主路径 + 组件内保底） =====================
// 背景：长正文页锚点不可用——锚点 id 在组件内部节点，页面层普通 selector 选不中。
// 真机 exec 语义：exec 只派发「当次已注册」的请求，exec 之后往同一链追加的注册永不执行
// （上一版在同链回调里追加 selectViewport 且无第二次 exec → 真机静默不滚，harness 单链
// mock 却全绿——假绿教训）。现主路径 pageScrollTo({selector:'>>> '})（基础库 2.23+），
// 保底为两段独立查询，mock 按真机语义建模：节点链上没有 selectViewport，逼实现分段。
stest('s-md-view：scrollToAnchor 主路径 pageScrollTo({selector:#mdv>>>#锚点})，不查坐标', () => {
  const c = loadComponent('s-md-view');
  const inst = makeInst(c);
  const scrolled = [];
  const restorePageScroll = swapWx('pageScrollTo', (o) => scrolled.push(o));
  // 组件内查询若被误用（主路径不应触达）→ 立刻暴露
  inst.createSelectorQuery = () => { throw new Error('主路径不得触发组件内查询'); };
  try {
    inst.scrollToAnchor('blk-1');
    assert.strictEqual(scrolled.length, 1, '应调用一次 pageScrollTo');
    assert.strictEqual(scrolled[0].selector, '#mdv >>> #blk-1', '应使用跨组件 >>> 选择器');
    assert.strictEqual(scrolled[0].duration, 300);
    assert.strictEqual(scrolled[0].scrollTop, undefined, '主路径不手工算 scrollTop');
  } finally {
    restorePageScroll();
  }
});

stest('s-md-view：主路径 fail → 保底两段独立查询（节点 exec + viewport 独立 exec）→ pageScrollTo(scrollTop)', () => {
  const c = loadComponent('s-md-view');
  const inst = makeInst(c);
  const scrolled = [];
  const restorePageScroll = swapWx('pageScrollTo', (o) => {
    scrolled.push(o);
    if (o.selector && typeof o.fail === 'function') o.fail({ errMsg: 'pageScrollTo:fail' });
  });
  // 节点查询链：只有 select/boundingClientRect/exec（真机语义：链上没有 selectViewport）
  const nodeChain = {
    in() { return this; },
    select() { return this; },
    boundingClientRect(cb) { this._cb = cb; return this; },
    exec() { if (this._cb) this._cb({ top: 560, height: 40 }); },
  };
  inst.createSelectorQuery = () => nodeChain;
  // viewport 查询链：独立创建、独立 exec（模拟 wx.createSelectorQuery()）
  let viewportCallback = null;
  const restoreSelectorQuery = swapWx('createSelectorQuery', () => ({
    selectViewport() { return this; },
    scrollOffset(cb) { viewportCallback = cb; return this; },
    exec() { if (viewportCallback) viewportCallback({ scrollTop: 120 }); },
  }));
  try {
    inst.scrollToAnchor('blk-1');
    assert.ok(scrolled.some((o) => typeof o.scrollTop === 'number'), '保底路径应回退 scrollTop 滚动');
    // 目标 = 当前滚动(120) + 节点top(560) - 头部偏移(88) = 592
    const s = scrolled.find((o) => typeof o.scrollTop === 'number');
    assert.strictEqual(s.scrollTop, 592, '应计算滚动目标（当前滚动+节点top-导航偏移）');
    assert.strictEqual(s.duration, 300);
  } finally {
    restoreSelectorQuery();
    restorePageScroll();
  }
});

stest('s-md-view：保底节点未命中（rect 空）→ 静默不滚；查询构造异常 → 静默；空锚点 → return', () => {
  const c = loadComponent('s-md-view');
  const inst = makeInst(c);
  const scrolled = [];
  const restorePageScroll = swapWx('pageScrollTo', (o) => scrolled.push(o));
  // 节点未命中：exec 无回调
  const noopChain = {
    in() { return this; },
    select() { return this; },
    boundingClientRect() { return this; },
    exec() {},
  };
  inst.createSelectorQuery = () => noopChain;
  try {
    inst.scrollToAnchor('blk-x'); // 直接走保底语义（无 fail 通路时主路径 mock 不触发 fail）
    assert.doesNotThrow(() => inst.scrollToAnchor(''), '空锚点应直接 return');
    inst.createSelectorQuery = () => { throw new Error('query unavailable'); };
    assert.doesNotThrow(() => inst.scrollToAnchor('blk-1'), '查询构造异常应静默降级');
    assert.strictEqual(scrolled.filter((o) => typeof o.scrollTop === 'number').length, 0, '未命中/异常不得产生 scrollTop 滚动');
  } finally {
    restorePageScroll();
  }
});

stest('s-md-view：onLinkTap #锚点 → 触发滚动；外链 → 复制；无 href → return', () => {
  const c = loadComponent('s-md-view');
  const inst = makeInst(c);
  // 打桩 scrollToAnchor 记录调用
  const anchorHits = [];
  inst.scrollToAnchor = (a) => anchorHits.push(a);

  // # 分支
  inst.onLinkTap({ currentTarget: { dataset: { href: '#blk-2' } } });
  assert.deepStrictEqual(anchorHits, ['blk-2'], '# 锚点链接应触发组件滚动');

  // 外链分支 → setClipboardData
  const copied = [];
  const restoreClipboard = swapWx('setClipboardData', (o) => copied.push(o.data));
  const restoreToast = swapWx('showToast', () => {});
  try {
    inst.onLinkTap({ currentTarget: { dataset: { href: 'https://example.com/a' } } });
    assert.deepStrictEqual(copied, ['https://example.com/a'], '外链应复制到剪贴板');
    // 无 href → 不抛
    assert.doesNotThrow(() => inst.onLinkTap({ currentTarget: { dataset: {} } }));
    // 相对路径（非 http 非 #）→ 现状不处理（白名单外不复制不跳）
    const before = copied.length;
    inst.onLinkTap({ currentTarget: { dataset: { href: '/uploads/x.png' } } });
    assert.strictEqual(copied.length, before, '相对路径现状不复制');
  } finally {
    restoreToast();
    restoreClipboard();
  }
});

// ===================== form-submission-view =====================
// A-13：content 注入模式接入审批详情页「审批附加表单」区。
// 图片 URL 断言以编译产物 config.resolveUploadUrl 为基线（渲染契约单源），不硬编码基址。
const mpConfig = require(path.join(BUILD, 'config.js'));

// form-submission-view 的注入/自取路径读 this.properties（labels/mountSlot/三元组）——
// makeInst 只把属性默认值并入 data，故测试侧显式补 properties 对象，贴近真机运行时形态。
function fsvInst(overrides) {
  const c = loadComponent('form-submission-view');
  const inst = makeInst(c);
  const props = {};
  for (const [k, spec] of Object.entries(c.properties || {})) props[k] = spec && typeof spec === 'object' ? spec.value : undefined;
  Object.assign(props, overrides || {});
  inst.properties = props;
  return inst;
}

// 观察器键序单源＝组件 observers 声明串（content → submission → 三元组 → mountSlot → rules）
const FSV_OBS = '__obs_content, submission, teamId, refType, refId, mountSlot, rules';
/** 按当前键序触发观察器：位置参数对齐，缺省项走「注入裸 content」旧形态 */
function fsvObserve(inst, content, { submission = null, teamId = 0, refType = '', refId = 0, mountSlot = '', rules = null } = {}) {
  inst[FSV_OBS](content, submission, teamId, refType, refId, mountSlot, rules);
}

stest('form-submission-view：content 注入 → 构建单卡，字段按类型探测（text/array/object）', () => {
  const inst = fsvInst({ mountSlot: 'leave' });
  fsvObserve(inst, { remark: '加班报备', tags: ['a', 'b'], meta: { x: 1 } }, { mountSlot: 'leave' });
  assert.strictEqual(inst.data.cards.length, 1, '注入模式应产出一张卡');
  const fields = inst.data.cards[0].fields;
  assert.strictEqual(fields.length, 3, '三个键 → 三个字段');
  assert.strictEqual(fields[0].kind, 'text');
  assert.strictEqual(fields[1].kind, 'array');
  assert.deepStrictEqual(fields[1].textArray, ['a', 'b']);
  assert.strictEqual(fields[2].kind, 'object');
  assert.strictEqual(inst.data.cards[0].slot, 'leave', '卡头 slot 取 properties.slot');
});

stest('form-submission-view：labels 映射生效，未命中键回退原始 key', () => {
  const inst = fsvInst({ labels: { remark: '备注' } });
  fsvObserve(inst, { remark: 'x', other: 'y' });
  const fields = inst.data.cards[0].fields;
  assert.strictEqual(fields[0].label, '备注', 'labels 命中 → 展示映射名');
  assert.strictEqual(fields[1].label, 'other', '未命中 → 回退原始 key');
});

// 「要把内容渲染成表单内容」：数据面必须拿该提交当时版本的规则快照渲染，
// 题面取 title、选项取 label、勾选项出 ✓ 与备注——禁把 content 裸 JSON 当正文。
stest('form-submission-view：rules 快照（JSON 串形态）驱动渲染——title 出题面／选项出 label／勾选项出 ✓ 与备注', () => {
  const inst = fsvInst();
  const rules = JSON.stringify([
    { field: 'shift', title: '班次', type: 'single_select', options: [{ label: '早班', value: 'am' }] },
    { field: 'areas', title: '区域', type: 'multi_select', options: [{ label: '前厅', value: 'hall' }, { label: '后厨', value: 'kitchen' }] },
    { field: 'check', title: '检查项', type: 'checklist', items: [{ key: 'ice', title: '冰块机' }, { key: 'floor', title: '地面' }] },
  ]);
  const fields = inst._fieldsOf(
    { shift: 'am', areas: ['hall', 'kitchen'], check: { ice: true, floor: false, _note: '缺水' } },
    {},
    rules,
  );
  assert.strictEqual(fields.length, 3, '三个有值字段 → 三个展示项');
  assert.strictEqual(fields[0].label, '班次', '题面取规则 title，不是 content key');
  assert.strictEqual(fields[0].value, '早班', 'single_select 出选项 label，不是裸值 am');
  assert.strictEqual(fields[1].value, '前厅、后厨', 'multi_select 逐项映射 label 后顿号连接');
  assert.strictEqual(fields[2].kind, 'checklist', 'checklist 走独立形态（不塌成 object）');
  assert.deepStrictEqual(fields[2].items.map((it) => it.checked), [true, false], '勾选项按规则 items 全量列出，含未勾项');
  assert.strictEqual(fields[2].items[0].title, '冰块机', '勾选项题面取 item title');
  assert.strictEqual(fields[2].note, '缺水', '备注从 _note 取，不混进勾选项');
});

stest('form-submission-view：规则外 content 残键补在规则字段之后（禁静默丢）；空值字段不出行；无规则退回值形态猜测', () => {
  const inst = fsvInst();
  const fields = inst._fieldsOf(
    { shift: 'am', extra: '临时补充', blank: '' },
    {},
    [{ field: 'shift', title: '班次', type: 'text' }],
  );
  assert.strictEqual(fields.length, 2, '空串不展示；规则未覆盖的 extra 仍要出');
  assert.strictEqual(fields[0].label, '班次');
  assert.strictEqual(fields[1].key, 'extra', '残键排在规则字段之后');
  assert.strictEqual(fields[1].label, 'extra', '残键无 title → 回落 labels/key');
  const guess = inst._fieldsOf({ photos: ['https://e.com/a.jpg'] }, undefined, null);
  assert.strictEqual(guess[0].kind, 'image', '不传 rules＝按值形态猜测（消费方未升级时行为逐字不变）');
});

stest('form-submission-view：image 字段 URL 绝对化（/uploads 拼基址；http(s) 原样）', () => {
  const inst = fsvInst();
  fsvObserve(inst, { photos: ['/uploads/a.png', 'https://e.com/b.jpg'] });
  const f = inst.data.cards[0].fields[0];
  assert.strictEqual(f.kind, 'image', '首个元素为图片形态应判 image');
  assert.strictEqual(f.imageUrls[0], mpConfig.resolveUploadUrl('/uploads/a.png'), '相对路径应经 resolveUploadUrl 拼基址');
  assert.ok(/^https?:\/\//.test(f.imageUrls[0]), 'previewImage 契约：绝对 URL');

  assert.strictEqual(f.imageUrls[1], 'https://e.com/b.jpg', 'http(s) 原样通过');
});

stest('form-submission-view：content 空对象/清空 → cards 归零；自取模式条件不受注入分支影响', () => {
  const inst = fsvInst();
  fsvObserve(inst, { a: 1 });
  assert.strictEqual(inst.data.cards.length, 1);
  // content 归 null 且无 ref 三元组 → 清空（不触网）
  fsvObserve(inst, null);
  assert.strictEqual(inst.data.cards.length, 0, 'content 撤销后应清空展示');
  assert.strictEqual(inst.data.errorMsg, '', '清空路径不应残留错误');
});

// 待办残余 b「原因透给员工」的端上一段：AI 外呼失败的服务端原因段（by_field.msg → 顶层 summary）
// 必须只在 skipped 落成可见提示——passed/rejected 的判定话术不得复用这条通道（员工会把 AI 结论读成故障说明）。
stest('form-submission-view：_aiNoteOf 只在 skipped 取降级原因段，脏数据一律空串不抛', () => {
  const inst = fsvInst();
  const reason = 'AI 核验失败（HTTP 400 Arrearage），请人工核验';
  const skipped = JSON.stringify({ by_field: { scene: { msg: reason, fallback: true } }, summary: reason, fallback: true });

  assert.strictEqual(inst._aiNoteOf(skipped, 'skipped'), reason, 'skipped 须把原因段透给员工');
  assert.strictEqual(inst._aiNoteOf(skipped, 'passed'), '', 'passed 不得复用降级通道');
  assert.strictEqual(inst._aiNoteOf(skipped, 'rejected'), '', 'rejected 的画像是 AI 结论，不是故障说明');
  assert.strictEqual(inst._aiNoteOf(skipped, null), '', '无 ai_status 不展示');
  assert.strictEqual(inst._aiNoteOf(null, 'skipped'), '', '无 ai_result 不展示（老数据形态）');
  assert.strictEqual(inst._aiNoteOf('{"summary":', 'skipped'), '', '脏 JSON 不得让展示面抛错');
  assert.strictEqual(inst._aiNoteOf(JSON.stringify({ summary: 123 }), 'skipped'), '', 'summary 非字符串视为无内容');
  assert.strictEqual(inst._aiNoteOf(JSON.stringify({ summary: 'x'.repeat(300) }), 'skipped').length, 120, '超长须截断，不撑爆卡头');

  // 注入模式（页面直给 content）没有核验结果可取，卡片须带空串占位而非 undefined——wxml 判空依赖字段存在
  fsvObserve(inst, { remark: 'x' });
  assert.strictEqual(inst.data.cards[0].aiNote, '', '注入模式 aiNote 恒空串');
});

// ---------------------- s-chip：可点快捷标签（qa「试试问」/ 工作台浮窗空对话示例共用） ----------------------
stest('s-chip：text 属性默认空串且可注入', () => {
  const c = loadComponent('s-chip');
  const inst = makeInst(c);
  assert.strictEqual(inst.data.text, '', 'text 默认空串');
  inst.setData({ text: '今天谁值班？' });
  assert.strictEqual(inst.data.text, '今天谁值班？', 'text 应随注入更新');
});

stest('s-chip：onTap 抛 tap 事件且不带 detail（业务数据由宿主 data-* 承载）', () => {
  const c = loadComponent('s-chip');
  const inst = makeInst(c);
  inst.onTap();
  assert.strictEqual(inst.__events.length, 1, 'onTap 应恰好抛一个事件');
  assert.strictEqual(inst.__events[0].name, 'tap', '事件名应为 tap');
  assert.strictEqual(inst.__events[0].detail, undefined, 'detail 应为空——组件不认识业务字段，由宿主 data-* 传递');
});

// ===================== s-activity-feed（列表混合时间线方案 §五； 批作者走 s-user）=====================
// 纯展示件：无网络、无事件，全部逻辑在 observer（kind → 标签 + 作者/正文拆分），故只断言出参形状。
const AF_OBS = '__obs_items';

stest('s-activity-feed：四类 kind 落四类标签，作者名拆出交 s-user，正文留「：内容」后缀，时间原样透传', () => {
  const inst = makeInst(loadComponent('s-activity-feed'));
  inst[AF_OBS]([
    { kind: 'followup', text: '已联系售后专员', author_name: '李航', author_id: 11, at: '2027-01-05 09:00:00' },
    { kind: 'status', text: '待处理 → 跟进中', author_name: '林可', author_id: 12, at: '2027-01-04 09:00:00' },
    { kind: 'verify', text: '核验不通过', author_name: '科忠', author_id: 13, at: '2027-01-03 09:00:00' },
    { kind: 'comment', text: '客户已到店', author_name: '唐薇', author_id: 14, at: '2027-01-02 09:00:00' },
  ]);
  assert.deepStrictEqual(inst.data.rows.map((r) => r.label), ['跟进', '状态', '核验', '评论']);
  assert.strictEqual(inst.data.rows[0].authorName, '李航', '作者名进 authorName（wxml 交 s-user 出头像）');
  assert.strictEqual(inst.data.rows[0].authorId, '11', 'author_id 原样转字符串（wxml 透 s-user，禁 Number()）');
  assert.strictEqual(inst.data.rows[0].body, '：已联系售后专员', '正文只剩分隔后缀（名字已移出）');
  assert.strictEqual(inst.data.rows[3].at, '2027-01-02 09:00:00', 'at 交 s-time 做相对时间，组件不预格式化（防时区二次真相）');
});

stest('s-activity-feed：未知 kind 兜底「进展」；人名为空只出正文（禁悬空冒号）', () => {
  const inst = makeInst(loadComponent('s-activity-feed'));
  inst[AF_OBS]([
    // kind 取单词形（不含下划线）：fixture 字面量守卫的「字符串 id 形态」ratchet 会拦下划线形新 token
    { kind: 'unknown', text: '系统留痕', author_name: '', at: '2027-01-06 09:00:00' },
  ]);
  assert.strictEqual(inst.data.rows[0].label, '进展');
  assert.strictEqual(inst.data.rows[0].authorId, '', 'author_id 缺位＝空串（wxml 连 s-user 节点都不出）');
  assert.strictEqual(inst.data.rows[0].body, '系统留痕');
});

stest('s-activity-feed：items 缺省 / 非数组 / 元素为 null 都不炸（后端 N=0 时字段整条不下发）', () => {
  const inst = makeInst(loadComponent('s-activity-feed'));
  inst[AF_OBS](undefined);
  assert.deepStrictEqual(inst.data.rows, [], '空数组整块不渲染，页面侧无须再判 wx:if');
  inst[AF_OBS]('not-an-array');
  assert.deepStrictEqual(inst.data.rows, []);
  inst[AF_OBS]([null]);
  assert.deepStrictEqual(inst.data.rows, [{ label: '进展', authorId: '', authorName: '', body: '', at: '' }]);
});

stest('s-activity-feed：脏元素夹在好元素之间只让自己成为空文案行，好元素行不受牵连', () => {
  const inst = makeInst(loadComponent('s-activity-feed'));
  inst[AF_OBS]([
    null,
    { kind: 'followup', text: '已联系售后专员', author_name: '李航', author_id: 11, at: '2027-01-05 09:00:00' },
    undefined,
  ]);
  assert.strictEqual(inst.data.rows.length, 3, '行数与入参元素数逐一对位（脏元素不吞行，否则时间线错位）');
  assert.deepStrictEqual(inst.data.rows[0], { label: '进展', authorId: '', authorName: '', body: '', at: '' });
  assert.deepStrictEqual(inst.data.rows[1], { label: '跟进', authorId: '11', authorName: '李航', body: '：已联系售后专员', at: '2027-01-05 09:00:00' });
  assert.deepStrictEqual(inst.data.rows[2], { label: '进展', authorId: '', authorName: '', body: '', at: '' });
});

// ===================== s-chip（加 active/disabled） =====================
stest('s-chip：属性默认值正确（text 空 / active / disabled 均 false，向后兼容旧消费方）', () => {
  const inst = makeInst(loadComponent('s-chip'));
  assert.strictEqual(inst.data.text, '');
  assert.strictEqual(inst.data.active, false);
  assert.strictEqual(inst.data.disabled, false);
});

stest('s-chip：未禁用时 onTap 抛一次 tap 事件', () => {
  const inst = makeInst(loadComponent('s-chip'));
  inst.onTap();
  assert.strictEqual(inst.__events.length, 1);
  assert.strictEqual(inst.__events[0].name, 'tap');
});

stest('s-chip：disabled 为真时 onTap 短路，不抛 tap（禁点即禁反馈）', () => {
  const inst = makeInst(loadComponent('s-chip'));
  inst.setData({ disabled: true });
  inst.onTap();
  assert.strictEqual(inst.__events.length, 0, '禁用态不得抛 tap');
});

stest('s-banner：属性默认值正确（tone 默认 danger / text 空）', () => {
  const inst = makeInst(loadComponent('s-banner'));
  assert.strictEqual(inst.data.tone, 'danger');
  assert.strictEqual(inst.data.text, '');
});

stest('s-banner：onTap 抛一次 tap 事件（可清除筛选/关闭提示）', () => {
  const inst = makeInst(loadComponent('s-banner'));
  inst.onTap();
  assert.strictEqual(inst.__events.length, 1);
  assert.strictEqual(inst.__events[0].name, 'tap');
});


// ===================== s-box-tag（新建，箱子链接胶囊） =====================
stest('s-box-tag：属性默认值正确（name/boxId 均空串，boxId 空即纯展示态）', () => {
  const inst = makeInst(loadComponent('s-box-tag'));
  assert.strictEqual(inst.data.name, '');
  assert.strictEqual(inst.data.boxId, '');
});

stest('s-box-tag：boxId 非空时 onTap 抛一次 tap 且不带 detail（业务数据由宿主 data-* 自取）', () => {
  const inst = makeInst(loadComponent('s-box-tag'));
  inst.setData({ boxId: 'BOX-0001' });
  inst.onTap();
  assert.strictEqual(inst.__events.length, 1);
  assert.strictEqual(inst.__events[0].name, 'tap');
  assert.strictEqual(inst.__events[0].detail, undefined);
});

stest('s-box-tag：boxId 为空时 onTap 短路，不抛 tap（无箱可跳即不可点）', () => {
  const inst = makeInst(loadComponent('s-box-tag'));
  inst.setData({ name: '厨房杂物箱', boxId: '' });
  inst.onTap();
  assert.strictEqual(inst.__events.length, 0, '纯展示态不得抛 tap');
});

// 「点箱名只进箱详情、不连带整行」全部由本组件承担——各页只 bind:tap 监听组件抛出的自定义 tap，
// 因此这条源码锁是全仓唯一的冒泡保证，页面用例不得重复断组件模板。
stest('s-box-tag：模板条带独占 catch:tap、抛给宿主的 tap 不开 bubbles（断冒泡单源）', () => {
  const src = path.join(__dirname, '..', '..', 'miniprogram', 'components', 's-box-tag');
  const wxml = fs.readFileSync(path.join(src, 'index.wxml'), 'utf8');
  assert.match(wxml, /catch:tap="onTap"/, '条带须用 catch:tap 截住原生点按（bind:tap 会冒泡给宿主行）');
  assert.ok(!/bind:tap="onTap"/.test(wxml), '同一条带禁再挂 bind:tap（两者并存＝冒泡没断）');
  const ts = fs.readFileSync(path.join(src, 'index.ts'), 'utf8');
  assert.ok(!/triggerEvent\(\s*'tap'[^)]*bubbles/.test(ts),
    'triggerEvent("tap") 禁带 bubbles:true——自定义事件一旦冒泡，宿主祖先的 tap 照样被连带');
});

// 在箱呈现改为 **boxPills 一排胶囊**（与位置文本并列，禁互相顶替），boxName/boxId 是单值兜底形态。
stest('s-item-card：属性默认值正确（size 默认 standard / qtyInline 默认 false / metaLine 空 / desc 空 / boxPills 空数组）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  assert.strictEqual(inst.data.size, 'standard');
  assert.strictEqual(inst.data.qtyInline, false, '数量落位缺省档＝并入元信息行（既有消费页零影响）');
  assert.strictEqual(inst.data.photo, '');
  assert.strictEqual(inst.data.name, '');
  assert.strictEqual(inst.data.boxName, '');
  assert.strictEqual(inst.data.boxId, '');
  assert.deepStrictEqual(inst.data.boxPills, [], '未装箱默认不出胶囊');
  assert.strictEqual(inst.data.metaLine, '');
  assert.strictEqual(inst.data.desc, '');
  assert.ok(!('showBatch' in inst.data) && !('batch' in inst.data), '到货号属性已随 items.batch 退役，组件不得留口子');
});

stest('s-item-card：refreshMeta 以「 · 」拼接非空段（spec/qtyText/teamName 三段）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ spec: '500ml · 支', qtyText: '12 支', teamName: '极光雾感店' });
  inst.refreshMeta();
  assert.strictEqual(inst.data.metaLine, '500ml · 支 · 12 支 · 极光雾感店');
});

stest('s-item-card：refreshMeta 跳过空段（无规格/无店铺不留空分隔）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ spec: '', qtyText: '2 桶', teamName: '' });
  inst.refreshMeta();
  assert.strictEqual(inst.data.metaLine, '2 桶');
});

// 缺省 false 时数量仍在 metaLine——两个方向都钉，防「开关只单向生效」。
stest('s-item-card：qtyInline 档数量段移出 metaLine（个数改尾随名称行，元信息行只余 spec/teamName）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ spec: '货架第三层', qtyText: '2 桶', teamName: '', qtyInline: true });
  inst.refreshMeta();
  assert.strictEqual(inst.data.metaLine, '货架第三层', 'qtyInline 档 metaLine 禁再带数量（否则个数双写）');
});

stest('s-item-card：qtyInline 翻回 false 数量段回归 metaLine（开关幂等，非单向）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ spec: '货架第三层', qtyText: '2 桶', qtyInline: true });
  inst.refreshMeta();
  inst.setData({ qtyInline: false });
  inst.refreshMeta();
  assert.strictEqual(inst.data.metaLine, '货架第三层 · 2 桶');
});

stest('s-item-card：spec/qtyText/teamName/qtyInline observer 联动 refreshMeta', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  // refreshMeta 读的是 this.data（observer 形参不参与拼接），故先落 data 再按 observer 键名触发，
  // 钉的是「属性表改形后 observer 键仍指向这四个字段」而非拼接本身（拼接由上两条用例钉）。
  inst.setData({ spec: '6 包 · 清洁', qtyText: '', teamName: '' });
  inst['__obs_spec, qtyText, teamName, qtyInline']('6 包 · 清洁', '', '', false);
  assert.strictEqual(inst.data.metaLine, '6 包 · 清洁');
});

stest('s-item-card：desc 是独立第三行，不进 metaLine 拼接（各页备注/时间不污染元信息行）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ spec: '500ml · 支', qtyText: '12 支', teamName: '极光雾感店', desc: '2026-09-24 入库 · 靠窗第二格' });
  inst.refreshMeta();
  assert.strictEqual(inst.data.metaLine, '500ml · 支 · 12 支 · 极光雾感店');
  assert.strictEqual(inst.data.desc, '2026-09-24 入库 · 靠窗第二格');
});

stest('s-item-card：onBoxTap 逐颗转发 box_id（一排多颗时必须按颗分辨，禁吃宿主 data-*）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ boxPills: [{ id: '11', name: '甲箱' }, { id: '12', name: '乙箱' }] });
  inst.onBoxTap({ currentTarget: { dataset: { box: '12' } } });
  assert.strictEqual(inst.__events.length, 1);
  assert.strictEqual(inst.__events[0].name, 'boxtap');
  assert.strictEqual(inst.__events[0].detail.box_id, '12', '胶囊跳转必须用被点那颗的 box_id');
});

stest('s-item-card：onBoxTap 无 box 数据集时转发空串（纯展示胶囊不得跳出 undefined）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.onBoxTap({ currentTarget: {} });
  assert.strictEqual(inst.__events[0].detail.box_id, '');
});

stest('s-item-card：onTap 抛一次 tap 事件（整卡点击，跳转口径归宿主页面）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.onTap();
  assert.strictEqual(inst.__events.length, 1);
  assert.strictEqual(inst.__events[0].name, 'tap');
});

// ——  视觉三裁：缩略图贴边条带（首页 tile 款）/ qtyInline 间距档 / boxInline 箱行落位 ——
// 渲染基座 j-component 不上样式（DOM 序不随 flex order 变），故布局口径以组件 wxss/wxml 声明为判据：
// 静态断言 + 组件 properties 断言（见 AGENTS「渲染断言纪律」）。
const S_ITEM_CARD_SRC = path.join(__dirname, '..', '..', 'miniprogram', 'components', 's-item-card');
const sItemCardWxss = () => fs.readFileSync(path.join(S_ITEM_CARD_SRC, 'index.wxss'), 'utf8');
const sItemCardWxml = () => fs.readFileSync(path.join(S_ITEM_CARD_SRC, 'index.wxml'), 'utf8');
// 取 wxss 里某选择器的规则体：锚到规则行首（禁拿 .s-item-desc 前缀撞上「--box-inline .s-item-desc」覆写行），
// 选择器按空白分段做转义 + \s+ 连接（禁拿 .s-item-thumb 前缀吃掉 --empty 档）
function sItemCardRule(wxss, sel) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|[\\n}])\\s*' + sel.split(/\s+/).map(esc).join('\\s+') + '\\s*\\{([^}]*)\\}');
  const m = wxss.match(re);
  return m ? m[1] : '';
}

stest('s-item-card：缩略图＝贴左/上/下边整高条带（宽度单源 --s-item-thumb-w，卡面裁圆角、左内距让位）', () => {
  const wxss = sItemCardWxss();
  const card = sItemCardRule(wxss, '.s-item-card');
  assert.match(card, /--s-item-thumb-w:\s*96rpx/, 'standard 条带宽 96rpx 须落局部变量单源');
  assert.match(card, /position:\s*relative/, '卡面须是贴边条的定位上下文');
  assert.match(card, /padding:\s*var\(--sp-sm\)/, '上/下/右内距保持原档（信息列不贴右缘）');
  assert.match(card, /padding-left:\s*calc\(var\(--s-item-thumb-w\) \+ var\(--sp-sm\)\)/,
    '信息列以左内距为图让位（图宽 + 原图文间距）');
  assert.match(card, /overflow:\s*hidden/, '贴边图条顶到卡角，卡面须裁圆角');
  const thumb = sItemCardRule(wxss, '.s-item-thumb');
  assert.match(thumb, /position:\s*absolute/, '图条须离开布局流（不吃 flex 槽位）');
  assert.match(thumb, /left:\s*0/);
  assert.match(thumb, /top:\s*0/);
  assert.match(thumb, /height:\s*100%/, '<image> 只认宽高，满高须显式 height:100%（同首页 .tile-img）');
  assert.match(thumb, /width:\s*var\(--s-item-thumb-w\)/, '图宽须与卡面让位同源');
  assert.doesNotMatch(thumb, /flex:\s*none/, '绝对定位后 flex 槽位已无意义');
  const compact = sItemCardRule(wxss, '.s-item-card--compact');
  assert.match(compact, /--s-item-thumb-w:\s*64rpx/, 'compact 档条带宽 64rpx');
  assert.match(compact, /padding-left:\s*calc\(var\(--s-item-thumb-w\) \+ var\(--sp-sm\)\)/,
    'compact 档左内距同样随条带宽单源');
  // 无图占位同条带铺满（同一容器承载，文案保留）
  assert.match(sItemCardWxml(), /class="s-item-thumb-empty">无图</, '「无图」占位文案须保留在贴边条带内');
});

stest('s-item-card：qtyInline 个数间距取 --sp-xs 档、样式对齐首页 .tile-qty（长名截断仍先吃名称）', () => {
  const wxss = sItemCardWxss();
  const row = sItemCardRule(wxss, '.s-item-name--inline-qty');
  assert.match(row, /display:\s*flex/);
  assert.match(row, /gap:\s*var\(--sp-xs\)/, '个数与名称间距由 --sp-2xs 提到 --sp-xs 档（对齐首页 .tile-t1）');
  const qty = sItemCardRule(wxss, '.s-item-name-qty');
  assert.match(qty, /flex:\s*none/, '个数不参与收缩——长名截断先吃名称、个数恒可见');
  assert.match(qty, /font-size:\s*var\(--font-xs2\)/);
  assert.match(qty, /font-weight:\s*600/);
  assert.match(qty, /font-variant-numeric:\s*var\(--font-num\)/);
  assert.match(qty, /white-space:\s*nowrap/);
});

stest('s-item-card：boxInline 默认 false（缺省行序＝DOM 序，既有消费页零影响）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  assert.strictEqual(inst.data.boxInline, false, '箱行落位缺省＝信息列末行');
  const wxss = sItemCardWxss();
  assert.match(sItemCardRule(wxss, '.s-item-name'), /order:\s*1/);
  assert.match(sItemCardRule(wxss, '.s-item-meta'), /order:\s*2/);
  assert.match(sItemCardRule(wxss, '.s-item-desc'), /order:\s*3/);
  assert.match(sItemCardRule(wxss, '.s-item-boxline'), /order:\s*4/);
  const wxml = sItemCardWxml();
  const seq = ['class="s-item-name ', 'class="s-item-meta"', 'class="s-item-desc"', 'class="s-item-boxline"']
    .map((c) => wxml.indexOf(c));
  assert.ok(seq.every((v, i) => v > 0 && (i === 0 || v > seq[i - 1])),
    'DOM 序须为 名称 → 元信息 → 第三行 → 箱行，与缺省 order 序列逐一相等');
});

stest('s-item-card：boxInline=true 箱行提到名称行之后（第 2 行）、元信息/第三行顺延（wxml 不复制箱胶囊块）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ boxInline: true });
  assert.strictEqual(inst.data.boxInline, true);
  const wxss = sItemCardWxss();
  assert.match(sItemCardRule(wxss, '.s-item-card--box-inline .s-item-boxline'), /order:\s*2/,
    '箱行提到第 2 行（名称之后）');
  assert.match(sItemCardRule(wxss, '.s-item-card--box-inline .s-item-meta'), /order:\s*3/);
  assert.match(sItemCardRule(wxss, '.s-item-card--box-inline .s-item-desc'), /order:\s*4/);
  const wxml = sItemCardWxml();
  assert.match(wxml, /\{\{boxInline \? 's-item-card--box-inline' : ''\}\}/,
    '开关须落到卡面类（行序规则的选择器锚点）');
  assert.strictEqual((wxml.match(/class="s-item-boxline"/g) || []).length, 2,
    '箱胶囊块只保留两互斥分支（pills 一排 / 单颗兜底），禁为行序复制第三份');
});

//    点缩略图看大图 + 点图不跳页两能力由组件契约承载）——
stest('s-item-card：photoPreview 默认 false（缺省图区点击仍归整卡，既有消费页零影响）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  assert.strictEqual(inst.data.photoPreview, false, '缩略图预览缺省关——开档才拦条带冒泡');
});

stest('s-item-card：photoPreview＋有图时 onPhotoTap 抛一次 phototap（宿主 bind:phototap 接 previewImages，图地址走宿主 data-*）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ photoPreview: true, photo: 'https://static.example.com/uploads/photos/a.jpg' });
  inst.onPhotoTap();
  assert.strictEqual(inst.__events.length, 1);
  assert.strictEqual(inst.__events[0].name, 'phototap');
});

stest('s-item-card：onPhotoTap 缺省档或无图时短路不抛（无图占位格不得成预览点，双保险）', () => {
  const inst = makeInst(loadComponent('s-item-card'));
  inst.setData({ photoPreview: true, photo: '' });
  inst.onPhotoTap();
  inst.setData({ photoPreview: false, photo: 'https://static.example.com/uploads/photos/a.jpg' });
  inst.onPhotoTap();
  assert.strictEqual(inst.__events.length, 0, '档未开 / 无图一律静默');
});

stest('s-item-card：wxml 预览档条带独占 catch:tap 绑定、缺省条带不绑（点图拦原生冒泡＝点图不跳页；缺省档图区点击仍归整卡）', () => {
  const wxml = sItemCardWxml();
  // 判据变量  由 photo → displaySrc（缩略图批）：显示位走渲染副本（error 回退原图后仍应可点开预览），
  // catch:tap 拦截语义不变——档开且有图（displaySrc 非空）即拦原生冒泡，整卡 onTap 不触发。
  assert.match(wxml, /wx:if="{{photoPreview && displaySrc}}" class="s-item-thumb" catch:tap="onPhotoTap"/,
    '预览档须挂 catch:tap——原生冒泡被条带截住，整卡 onTap 不触发');
  assert.match(wxml, /wx:else class="s-item-thumb">/,
    '缺省条带须与预览档互斥且不带任何 tap 绑定');
});

// 为什么钉这一组：带 AI 核验图片字段的提交是同步 await（最坏＝服务端整请求上限，批 D 起各字段并发外呼、
// 不再＝ ai.qwen_timeout_ms × 核验字段数），
// 按钮在等待期内不变化的员工读感是「没点上」，于是连点（重复提交）或退出页面（单据丢半路）。

const aiWait = require(path.join(BUILD, 'utils/ai-wait.js'));

stest('ai-wait：aiWaitStageText 按档位边界取文案，非法输入回落首档（禁空串让按钮失字）', () => {
  const S = aiWait.AI_WAIT_STAGES;
  assert.strictEqual(S[0].afterMs, 0, '首档恒 0：进入等待即有反馈');
  assert.strictEqual(aiWait.aiWaitStageText(0), S[0].text);
  assert.strictEqual(aiWait.aiWaitStageText(S[1].afterMs - 1), S[0].text);
  assert.strictEqual(aiWait.aiWaitStageText(S[1].afterMs), S[1].text);
  assert.strictEqual(aiWait.aiWaitStageText(S[2].afterMs - 1), S[1].text);
  assert.strictEqual(aiWait.aiWaitStageText(S[2].afterMs), S[2].text);
  assert.strictEqual(aiWait.aiWaitStageText(S[3].afterMs), S[3].text);
  assert.strictEqual(aiWait.aiWaitStageText(10 * 60 * 1000), S[3].text, '超末档仍停在末档（禁造新档）');
  assert.strictEqual(aiWait.aiWaitStageText(-5), S[0].text);
  assert.strictEqual(aiWait.aiWaitStageText('abc'), S[0].text);
  assert.strictEqual(aiWait.aiWaitStageText(undefined), S[0].text);
});

stest('ai-wait：startAiWaitHint 立即落首档、按阈值排程且每次按真实耗时重算；stop 后不再回调', () => {
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const realNow = Date.now;
  const jobs = new Map();
  let seq = 0;
  let clock = 1_000_000;
  global.setTimeout = (fn, ms) => { jobs.set(++seq, { fn, ms }); return seq; };
  global.clearTimeout = (id) => { jobs.delete(id); };
  Date.now = () => clock;
  const texts = [];
  try {
    const stop = aiWait.startAiWaitHint((t) => texts.push(t));
    assert.deepStrictEqual(texts, [aiWait.AI_WAIT_STAGES[0].text], '起步须同步落首档（不等第一个跨档点）');
    const S = aiWait.AI_WAIT_STAGES;
    assert.deepStrictEqual([...jobs.values()].map((j) => j.ms), [S[1].afterMs], '未跨档时只排下一档一个定时器');

    clock += S[1].afterMs;
    [...jobs.values()].forEach((j) => { jobs.clear(); j.fn(); });
    assert.deepStrictEqual(texts.slice(1), [S[1].text]);
    assert.deepStrictEqual([...jobs.values()].map((j) => j.ms), [S[2].afterMs - S[1].afterMs], '第二档按剩余量排程');

    // 页面被系统挂起后恢复：一次跨两档 → 文案按真实耗时直接补到末档，禁停在旧档
    clock += 10 * 60 * 1000;
    [...jobs.values()].forEach((j) => { jobs.clear(); j.fn(); });
    assert.strictEqual(texts[texts.length - 1], S[S.length - 1].text, '跨档后须按当下耗时落末档');
    assert.strictEqual(jobs.size, 0, '末档已过即不再排程');

    stop();
    clock += 1;
    assert.doesNotThrow(() => stop(), 'stop 须幂等（终态腿可能重复调）');
  } finally {
    global.setTimeout = realSetTimeout;
    global.clearTimeout = realClearTimeout;
    Date.now = realNow;
  }
});

stest('ai-wait：stop 清掉未触达的排程（禁页面销毁后仍有定时器回调打到已卸载实例）', () => {
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const scheduled = [];
  let cleared = 0;
  global.setTimeout = (fn, ms) => { scheduled.push(ms); return scheduled.length; };
  global.clearTimeout = () => { cleared++; };
  try {
    const stop = aiWait.startAiWaitHint(() => {});
    assert.strictEqual(scheduled.length, 1, '首档之后只应有一个在途定时器');
    stop();
    assert.strictEqual(cleared, 1, 'stop 须 clearTimeout 掉在途定时器');
  } finally {
    global.setTimeout = realSetTimeout;
    global.clearTimeout = realClearTimeout;
  }
});

stest('s-button：waitStage 默认关闭，关闭时显示逻辑与改造前逐字一致（单档 loadingText）', () => {
  const c = loadComponent('s-button');
  const inst = makeInst(c);
  assert.strictEqual(inst.data.waitStage, false, '默认关：全站数百处共用，默认开会把短等待念成核验话术');
  assert.strictEqual(inst.data.stageText, '');
  const obs = Object.keys(c.observers);
  assert.deepStrictEqual(obs, ['loading, waitStage'], 'observer 键＝loading 与 waitStage 联动');
  inst.setData({ loading: true });
  c.observers['loading, waitStage'].call(inst, true, false);
  assert.strictEqual(inst.data.stageText, '', 'waitStage=false 时不得写入分档文案（模板须回落到 loadingText）');
  const src = fs.readFileSync(path.join(__dirname, '../../miniprogram/components/s-button/index.wxml'), 'utf8');
  assert.ok(/\{\{loading \? \(stageText \|\| loadingText\) : text\}\}/.test(src),
    'wxml 须是「分档文案优先、空则回落 loadingText」的单处三元');
});

stest('s-button：waitStage 开且 loading 转真起排程落首档，转假即停表复位', () => {
  const c = loadComponent('s-button');
  const inst = makeInst(c);
  c.observers['loading, waitStage'].call(inst, true, true);
  assert.strictEqual(inst.data.stageText, aiWait.AI_WAIT_STAGES[0].text, '进入等待即有反馈');
  assert.ok(typeof inst._waitStop === 'function', '应持有 stop 句柄');
  const before = inst.data.stageText;
  c.observers['loading, waitStage'].call(inst, true, true); // 重复进入不得二次排程
  assert.strictEqual(inst.data.stageText, before);
  const handles = [];
  const realStop = inst._waitStop;
  inst._waitStop = () => { handles.push('stop'); realStop(); };
  c.observers['loading, waitStage'].call(inst, false, true);
  assert.deepStrictEqual(handles, ['stop'], 'loading 转假须停排程');
  assert.strictEqual(inst.data.stageText, '', '退出等待复位，禁把末档文案留给下次');
  assert.strictEqual(inst._waitStop, null);
});

stest('s-button：detached 停排程（组件销毁不留定时器）', () => {
  const c = loadComponent('s-button');
  const inst = makeInst(c);
  c.observers['loading, waitStage'].call(inst, true, true);
  assert.ok(inst._waitStop);
  c.lifetimes.detached.call(inst);
  assert.strictEqual(inst._waitStop, null);
  assert.strictEqual(inst.data.stageText, '');
});

