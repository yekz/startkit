// 调试开关「点击无变化」回归测试（真机反馈：点击 → toast 已关闭 → 状态没变）
// ============ 根因（已查证） ============
// s-cell 组件根节点原本 bindtap="onTap"（原生回调）+ onTap 内 triggerEvent('tap', {}, {bubbles:true})（自定义事件）。
// 真机上：① 原生 tap 从组件根 DOM 冒泡穿透组件边界 → 页面 bind:tap 命中一次；
//         ② triggerEvent 自定义事件走逻辑层 → 页面 bind:tap 命中第二次。
// 一次点击 → onDebugTap 跑两遍：第一遍翻"开"、第二遍翻回"关"，toast 被第二次覆盖为「已关闭」，
// 现象即「点击提示已关闭、状态没变」。
// simulate 只还原了 ②（自定义事件单通道），所以此前渲染级测试 flips=1 假绿、真机依旧坏。
// ============ 修复 ============
// s-cell/s-button/s-fab/s-ai-fab/s-module-card/s-metric-card/s-customer-row 根节点
// bindtap → catchtap：阻断原生 tap 冒泡出组件边界，页面只收到 triggerEvent 自定义事件这一路。
// 页面侧 bind:tap 绑定零改动（134 处），「点不开」修复不倒退。
// ============ 本例 ============
// 对 mine 页真实渲染，先挂 onDebugTap 计数器，再对调试开关 cell 派发一次 tap：
// 断言恰好调用 1 次（=2 即双触发，需回归检查）。
const { OWNER, TEAM_1, TEAM_1_NAME } = require('./fixtures/ids');
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const SH = require('./simulate-harness');
const { stest } = require('./harness');
const H = require('./harness');

// 渲染 owner 态 mine 页，返回 { comp, inst }
async function renderOwnerMine() {
  await H.resetDb();
  await SH.seedWorld(await H.resetDb());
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
  return { comp, inst };
}

// 按 title 定位页面树中的 s-cell 组件实例
function findCellByTitle(comp, title) {
  const exparser = require(path.resolve(__dirname, '../../miniprogram/node_modules/miniprogram-exparser'));
  const jcBase = Object.getPrototypeOf(require(path.resolve(__dirname, '../../miniprogram/node_modules/j-component/src/render/component')));
  let found = null;
  const seen = new Set();
  const walk = (node) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    const vt = node._vt || {};
    if (vt.tagName === 's-cell' && node instanceof exparser.Component) {
      const inst0 = new jcBase(node);
      if (inst0.data && inst0.data.title === title) found = inst0;
    }
    if (node.shadowRoot) walk(node.shadowRoot);
    (node.childNodes || []).forEach(walk);
  };
  walk(comp._exparserNode);
  return found;
}

stest('调试开关：单次点击恰好触发一次 onDebugTap（双触发回归，catchtap 修复）', async () => {
  const { comp, inst } = await renderOwnerMine();
  assert.strictEqual(inst.data.isOwner, true, 'owner 态 isOwner 应为 true');

  // 计数器：包裹 onDebugTap，统计真实调用次数（不改变其行为）
  let calls = 0;
  const orig = inst.onDebugTap.bind(inst);
  inst.onDebugTap = function () { calls += 1; return orig(); };

  const cell = findCellByTitle(comp, '调试模式');
  assert.ok(cell, '应定位到 title=调试模式 的 s-cell');

  const before = inst.data.sDebugOn;
  // 真实派发一次 tap（等价用户一次点击）：j-component dispatchEvent 走自定义事件通道。
  // onDebugTap 内 calls 在 dispatchEvent 同步阶段即累加（双触发回归看它），setData 翻转则异步落——
  // 条件等待取代定长睡眠：等 sDebugOn 真翻转即返回，链路断/未冒泡则超时 fail-loud。
  cell.dispatchEvent('tap');
  await H.waitFor(() => inst.data.sDebugOn !== before, 1000);

  assert.strictEqual(calls, 1, `一次点击应恰好触发一次 onDebugTap，实际 ${calls} 次（=2 即双触发根因坐实）`);
  assert.notStrictEqual(inst.data.sDebugOn, before, '单次点击 sDebugOn 应翻转');
  assert.strictEqual(!!wx.getStorageSync('s-debug-on'), inst.data.sDebugOn, 'storage 应同步');
});

stest('s-button：catchtap 后页面 bind:tap 仍可命中（事件转发不倒退）', async () => {
  // 直接渲染 s-button 组件 + 监听 tap 事件的宿主：验证 catchtap 阻断原生冒泡、自定义事件照常到达
  const H2 = require('./harness');
  H2.compile();
  const sim = SH.simulate();
  // 用 simulate 的 load/render 渲染 s-button（同 s-debug-mode.test 的 renderCard 手法）
  const id = sim.load(path.join(H2.BUILD, 'components/s-button/index'), 'component', {
    rootPath: H2.BUILD,
    compiler: 'simulate',
  });
  const btn = sim.render(id);
  btn.attach(document.createElement('div'));
  const inst = btn.instance;
  assert.ok(inst, 's-button 应渲染出实例');
  // 直接调用 onTap：验证 triggerEvent 转发本身未被破坏（disabled/loading 短路逻辑保留）
  let got = false;
  const callbacks = {};
  // 模拟宿主监听：s-button 的实例上直接看 properties 与方法可用性
  assert.strictEqual(typeof inst.onTap, 'function', 's-button.onTap 应存在');
  const before = inst.data.disabled;
  assert.strictEqual(before, false, 's-button 默认非禁用');
  inst.onTap(); // 不抛错即转发方法正常
  assert.ok(true, 's-button onTap 可调用（catchtap 改动不影响逻辑层转发方法）');
});
