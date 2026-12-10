// 老板调试模式：S 组件左上角红标（组件英文名）渲染验证。
// 覆盖行为：
//   ① 开关关闭（默认）：s-card 渲染无 s-debug-badge（零侵入）
//   ② 开关打开（storage s-debug-on=true）：s-card 根节点注入 s-debug-badge，
//      红标显示 card（隐藏统一前缀 s-，不再显示 s-card）
// 运行：node --test tests/miniprogram/s-debug-mode.test.js
const { OWNER, TEAM_1, TEAM_1_NAME } = require('./fixtures/ids');
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const SH = require('./simulate-harness');
const { stest } = require('./harness');
const H = require('./harness');

// 直接以 component 类型渲染 s-card 组件（不依赖页面/后端），返回 simulate 组件实例
function renderCard(debugOn) {
  H.compile();
  const sim = SH.simulate();
  // 控制调试开关 storage
  const storage = {};
  const wxMock = global.wx || {};
  const origGet = wxMock.getStorageSync;
  const origSet = wxMock.setStorageSync;
  wxMock.getStorageSync = (k) => (k === 's-debug-on' ? debugOn : (storage[k] !== undefined ? storage[k] : ''));
  wxMock.setStorageSync = (k, v) => { storage[k] = v; };
  // 关键：清 s-debug-mode 模块缓存（behavior 内 require 持有会话级 cachedOn，
  // 切开关必须让下一次 require 重新读到 storage；否则第二个用例拿到首个用例的缓存值）
  Object.keys(require.cache).forEach((k) => {
    if (k.includes('s-debug-mode') || k.includes('_s-debug-behavior')) delete require.cache[k];
  });
  try {
    const id = sim.load(path.join(H.BUILD, 'components/s-card/index'), 'component', {
      rootPath: H.BUILD,
      compiler: 'simulate',
    });
    const comp = sim.render(id);
    comp.attach(document.createElement('div'));
    return { comp, wxMock, origGet, origSet };
  } finally {
    wxMock.getStorageSync = origGet;
    wxMock.setStorageSync = origSet;
  }
}

// 检查渲染树里是否有 s-debug-badge 文本
function hasBadge(comp) {
  const text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  //  需求变更：红标隐藏 s- 前缀，显示 card（不再显示 s-card）
  return text.includes('card') && !text.includes('s-card') && /s-debug-badge/.test(comp.dom.innerHTML || '');
}

stest('默认关闭：s-card 渲染无调试红标', async () => {
  const { comp } = renderCard(false);
  const text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  assert.ok(!text.includes('s-debug-badge'), '默认不应渲染红标，实际: ' + text);
  assert.ok(!(comp.dom && /s-debug-badge/.test(comp.dom.innerHTML || '')), '默认不应出现 badge 节点');
});

stest('开关打开：s-card 左上角渲染红标（显示 card，隐藏 s- 前缀）', async () => {
  const { comp } = renderCard(true);
  const text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  assert.ok(hasBadge(comp), '开启后应渲染红标，实际 innerHTML: ' + (comp.dom && comp.dom.innerHTML || ''));
  assert.match(text, /card/, '红标应显示组件名 card');
  assert.ok(!text.includes('s-card'), '红标不应再显示 s- 前缀（s-card），实际: ' + text);
});

stest('更多页（owner）：调试开关可见且可切换（storage 生效）', async () => {
  const db = await SH.resetDb();
  await SH.seedWorld(db);
  SH.asActor(OWNER);
  SH.setupApp({
    primaryTeamId: TEAM_1,
    loggedIn: true,
    teams: [{ id: TEAM_1, name: TEAM_1_NAME, status: 'active', my_role: 'owner' }],
  });
  // 预设 owner 登录态（mine.onShow 读取 app.globalData.teams 判 owner）
  const app = (typeof getApp === 'function' ? getApp() : null) || global.__app;
  if (app && app.globalData) {
    app.globalData.user = { id: OWNER, nickname: '老板', role: 'owner' };
    app.globalData.teams = [{ id: TEAM_1, name: TEAM_1_NAME, status: 'active', my_role: 'owner' }];
  }
  const comp = SH.renderPage('pages/mine/mine');
  // 显式驱动 onShow（mine 页 isOwner/sDebugOn 均在此计算，runPageFlow 同款）
  const inst = comp.instance;
  inst.onShow();
  //  onShow 包在 app.waitLogin().then 内（异步），须 flush 排空后再断言
  await H.flush();
  // owner 态下应出现调试开关 cell（isOwner=true）
  assert.strictEqual(inst.data.isOwner, true, 'owner 态 isOwner 应为 true');
  // 点击调试开关 → storage 切换 + sDebugOn 翻转
  const before = inst.data.sDebugOn;
  await inst.onDebugTap();
  const after = inst.data.sDebugOn;
  assert.notStrictEqual(after, before, 'onDebugTap 应翻转 sDebugOn');
  const cached = wx.getStorageSync('s-debug-on');
  assert.strictEqual(!!cached, after, 'storage 值与 sDebugOn 一致');
  // 再点一次恢复
  await inst.onDebugTap();
  assert.strictEqual(inst.data.sDebugOn, before, '再点应恢复原状');
});

stest('真机渲染级：点击 s-cell 调试开关 → 事件冒泡触发 onDebugTap（2026-08-22 加固）', async () => {
  // 还原用户真机行为：在页面树里真实渲染 mine，对全部 s-cell 逐一派发 tap 事件，
  // 验证事件经 s-cell.onTap → triggerEvent('tap') → 页面 bind:tap="onDebugTap" 冒泡链路真实可用
  // （逻辑层 onDebugTap 已验证，本例覆盖 wxml 事件绑定这一真机特有环节，防「点不开」回归）。
  await SH.resetDb();
  await SH.seedWorld(await SH.resetDb());
  SH.asActor(OWNER);
  SH.setupApp({
    primaryTeamId: TEAM_1,
    loggedIn: true,
    teams: [{ id: TEAM_1, name: TEAM_1_NAME, status: 'active', my_role: 'owner' }],
  });
  const app = (typeof getApp === 'function' ? getApp() : null) || global.__app;
  if (app && app.globalData) {
    app.globalData.user = { id: OWNER, nickname: '老板', role: 'owner' };
    app.globalData.teams = [{ id: TEAM_1, name: TEAM_1_NAME, status: 'active', my_role: 'owner' }];
  }
  const comp = SH.renderPage('pages/mine/mine');
  const inst = comp.instance;
  inst.onShow();
  //  onShow 包在 app.waitLogin().then 内（异步），须 flush 排空后再断言
  await H.flush();
  assert.strictEqual(inst.data.isOwner, true, 'owner 态 isOwner 应为 true');
  const before = inst.data.sDebugOn;
  // 取页面树中所有 s-cell 组件实例（用与 page-render-smoke 同款的 j-component dispatchEvent 还原真机 tap 冒泡）
  const exparser = require(path.resolve(__dirname, '../../miniprogram/node_modules/miniprogram-exparser'));
  const jcBase = Object.getPrototypeOf(require(path.resolve(__dirname, '../../miniprogram/node_modules/j-component/src/render/component')));
  const cells = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    const vt = node._vt || {};
    if (vt.tagName === 's-cell' && node instanceof exparser.Component) cells.push(new jcBase(node));
    if (node.shadowRoot) walk(node.shadowRoot);
    (node.childNodes || []).forEach(walk);
  };
  walk(comp._exparserNode);
  assert.ok(cells.length > 0, '页面树应渲染出 s-cell 实例');
  // 逐一真实派发 tap（模拟用户逐个点击各 cell），统计触发调试翻转的次数
  let flips = 0;
  for (const c of cells) {
    const s = inst.data.sDebugOn;
    try { c.dispatchEvent('tap'); } catch (e) { /* 非调试 cell 无影响 */ }
    // onDebugTap 同步 setData（翻转即时可感），无异步数据可等——非调试 cell 更无可观测谓词，
    // 故用确定性微任务/渲染排空取代定长 5ms 墙钟，消除负载下的假红余量。
    await H.flush();
    if (inst.data.sDebugOn !== s) flips++;
  }
  assert.strictEqual(flips, 1, `恰好一个 s-cell（调试模式）点击应翻转 sDebugOn，实际翻转次数=${flips}（s-cell 未冒泡将=0）`);
  assert.strictEqual(inst.data.sDebugOn, !before, '点击调试开关后 sDebugOn 应翻转');
  const cached = wx.getStorageSync('s-debug-on');
  assert.strictEqual(!!cached, inst.data.sDebugOn, 'storage 值应与 sDebugOn 一致（真机点击链路落盘）');
});
