// 页面级渲染测试基建（miniprogram-simulate 集成层）
// 原理：复用 harness 的编译（.build 四件套）+ 后端直连（wx.callFunction → 真实 api 入口）+ 运行时桩
//   （global.getApp / global.wx / global.Component），叠加 miniprogram-simulate 渲染真实组件树，
//   实现「渲染层驱动（WXML 事件/数据绑定）→ 逻辑层（页面 methods）→ 真实后端」三栈串联。
//
// 加载顺序铁律（不可改变）：
//   1) require('./harness') —— 编译 + 定义 global.wx/getApp/Component/Page/Behavior + makeFakeApp
//   2) 初始化 jsdom —— global.window/document/Event/HTMLElement/Node/navigator/location
//   3) require('miniprogram-simulate') —— 它 injectDefinition() 时用 Object.assign(api, global.wx)
//      合并 harness 的 wx（callFunction/navigateTo 等被保留），并覆盖 global.Component/Behavior 为 simulate 版。
//   若先 require simulate 再 require harness，会丢失 harness 的 cloud.callFunction 直连（后端真实链路断裂）。
const path = require('path');
const H = require('./harness'); // 先（依赖其全局运行时）
const { JSDOM } = require(path.resolve(__dirname, '../../miniprogram/node_modules/jsdom'));

let _simulate = null;

function ensureDom() {
  if (global.window) return;
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.Event = dom.window.Event;
  global.CustomEvent = dom.window.CustomEvent;
  global.HTMLElement = dom.window.HTMLElement;
  global.Node = dom.window.Node;
  global.navigator = dom.window.navigator;
  global.location = dom.window.location;
}

function simulate() {
  if (!_simulate) {
    ensureDom();
    _simulate = require(path.resolve(__dirname, '../../miniprogram/node_modules/miniprogram-simulate'));
    installSlotNameRepair();
  }
  return _simulate;
}

// ── 具名插槽分发修复（落甲·）────────────────────────────────────────
// 缺陷（j-component 侧，非页面写法侧）：<slot name="x"> 的 exparser 节点名字停在 ''，
// 于是宿主名字表 __slots 里没有 x 这一档 ⇒ 光节点 slot="x" 的内容整棵不落、默认槽内容被错投进
// 具名槽。取证（探针 scripts/tmp/slot-probe/p19）：破损站点的槽节点一律 __slotName=""、
// _vt.slotName="header"，即 setSlotName 被以空名调用过，而 j-component 换 _vt 时不重放该调用
// （render/diff.js 复用节点只改 _vt：`newNode._vt = newChildren[index]`；render.js:154 的命名
// 只在节点首建时跑一次）。真机按声明名分发 ⇒ 与本基座不一致。
// 修法＝按声明名重放命名：只对「exparser 侧名字 ≠ 声明名」且该名字未被别的槽占用的 <slot> 调
// exparser.Element.setSlotName（exparser 据此标脏、重建名字表并重新分发）。已按声明命名的槽零介入，
// 故首帧即正确的站点不受影响（p18/p19 实测：正确站点修复前后位置不变，重放枚数 0）。
// 时机＝两处缺一不可：① 每次 diff 之后（覆盖波后/分支内创建的槽，p16 的 C 形只有这一档才修得好）；
// ② 页面首帧 attach 之后（覆盖建实例后不再 diff 的组件级用法）。
function nm(mod) {
  return path.resolve(__dirname, '../../miniprogram/node_modules', mod);
}

function repairSlotNames(root) {
  if (!root) return 0;
  const exparser = require(nm('miniprogram-exparser'));
  const CONSTANT = require(nm('j-component/src/tool/constant'));
  const seen = new Set();
  let touched = 0;
  const walk = (n) => {
    if (!n || seen.has(n)) return;
    seen.add(n);
    const vt = n._vt;
    if (vt && vt.type === CONSTANT.TYPE_SLOT) {
      const want = vt.slotName || '';
      if (n.__slotName !== want) {
        const sr = n.ownerShadowRoot;
        const host = sr && sr.__wxHost;
        let map = null;
        if (host) map = host.__singleSlot !== undefined ? { '': host.__singleSlot } : host.__slots || null;
        // 同名已被别的槽占用＝模板本身重复声明，交给 exparser 的「取首个」口径，不抢先改判
        if (!(map && map[want] && map[want] !== n)) {
          exparser.Element.setSlotName(n, want);
          touched += 1;
        }
      }
    }
    if (n.shadowRoot) walk(n.shadowRoot);
    (n.childNodes || []).forEach(walk);
  };
  walk(root);
  return touched;
}

let _slotRepairInstalled = false;
function installSlotNameRepair() {
  if (_slotRepairInstalled) return;
  // componentmanager 以 `diff.diffVt(...)` 属性形式调用 ⇒ 替换模块导出即生效；
  // diffVt 的递归走的是本地引用，故本钩子只在每轮更新的顶层各跑一次。
  const diffMod = require(nm('j-component/src/render/diff'));
  const origDiffVt = diffMod.diffVt;
  diffMod.diffVt = function (oldVt, newVt) {
    const ret = origDiffVt.apply(this, arguments);
    const node = oldVt && oldVt.exparserNode;
    if (node) repairSlotNames(node.ownerShadowRoot || node);
    return ret;
  };
  _slotRepairInstalled = true;
}

// 渲染页面（.build/pages/<rel> 四件套），返回 simulate 组件实例（已 attach 到独立容器）。
// rel 形如 'pages/team/join'（不含 .js 扩展名）；tagName 供 wxss 类名前缀隔离，默认 'page'。
// properties 透传给 render（对应页面 Component properties 应收的路由参数）。
// 关键参数（踩坑固化）：
//   - rootPath 必须指向 .build 根：页面 json 的 usingComponents 用绝对路径 /components/... ，
//     默认 rootPath=dirname(pagePath) 会把它拼成 '../components'（错误）；指向根后正确解析。
//   - compiler:'simulate'（纯 JS 编译器）：官方 wcc 二进制对 .build 目录递归编译时遇 CRLF 报
//     「unexpected character」；纯 JS 编译器逐文件读 wxml，规避该问题。
function renderPage(rel, properties = {}) {
  H.compile();
  simulate();
  const pagePath = path.join(H.BUILD, rel);
  const id = simulate().load(pagePath, 'page', { rootPath: H.BUILD, compiler: 'simulate' });
  const comp = simulate().render(id, properties);
  if (!comp) throw new Error(`simulate render 返回 undefined（页面四件套缺失或 Component 未注册）：${rel}`);
  comp.attach(document.createElement('div'));
  // $nextTick 注入（B1 补位）：swap/leave/expense 页面 onLoad 调
  // `this.$nextTick(=> formPanel?.resolve())`，j-component 未提供该 API（与 harness
  // createPage 补充同语义：flush 后执行回调，不阻塞调用方）。selectComponent 打桩
  // 返回 null，resolve 为 no-op，仅要求 API 存在。
  if (comp.instance && typeof comp.instance.$nextTick !== 'function') {
    comp.instance.$nextTick = (fn) => {
      if (typeof fn !== 'function') return;
      void H.flush().then(() => fn());
    };
  }
  // exparser 兼容：selectComponent 查询 wx:if 未渲染的 id 时会抛
  // 「Cannot read properties of null (reading '__behavior')」，真实微信此时返回 null。
  // 产品代码统一按 `const p = this.selectComponent('#x'); if (p) ...` 防御写法，故将该框架
  // 异常收敛为 null（仅收敛此已知形态，其余异常照常抛，避免掩盖真实问题）。
  if (comp.instance && typeof comp.instance.selectComponent === 'function') {
    const __selectComponent = comp.instance.selectComponent.bind(comp.instance);
    comp.instance.selectComponent = (selector) => {
      try {
        return __selectComponent(selector);
      } catch (e) {
        if (e && /__behavior/.test(String(e.message))) return null;
        throw e;
      }
    };
  }
  // 首帧插槽修复（时机②，见文件内「具名插槽分发修复」段）：diff 钩子只覆盖发生更新的组件，
  // 建实例后不再更新的组件要靠这一趟。
  repairSlotNames(comp._exparserNode);
  return comp;
}

/** 按组件标签名收集页面树中所有匹配的 exparser 组件节点（queryComponent 的多实例底座）。
 *  exparser 的 querySelector 只支持 #id/.class（不支持标签名），而布局类名（如 mt24）会重复且无语义，
 *  故深度遍历 exparser 树，匹配 _vt.tagName（语义标签名，如 's-button' / 's-card'）。
 *  _vt.componentId 为 exparser 编译期写入的组件 id（自定义组件为注册 id、内置标签为 'view' 等常量），
 *  这里保留非空判空仅用于排除无 componentId 的空节点；定位的精确性由 tagName 精确匹配保证。
 *  顺序 = exparser 树的先序（即 WXML 中出现的先后）。 */
function findComponentNodes(comp, tagName) {
  const exparser = require(path.resolve(__dirname, '../../miniprogram/node_modules/miniprogram-exparser'));
  const found = [];
  const seen = new Set();
  const walk = (n) => {
    if (!n || seen.has(n)) return;
    seen.add(n);
    const vt = n._vt || {};
    if (vt.componentId && vt.tagName === tagName) found.push(n);
    if (n.shadowRoot) walk(n.shadowRoot);
    (n.childNodes || []).forEach(walk);
  };
  walk(comp._exparserNode);
  // 页面根自身的 vt.tagName 为 'page'，由 tagName 精确匹配天然排除
  return found.filter((n) => n instanceof exparser.Component);
}

// 按组件标签名定位**所有**匹配实例，返回 j-component Component 实例数组
// ② 对非首个实例派发事件；③ 拿 `_exparserNode` 做子树结构断言。
function queryComponents(comp, tagName) {
  const jcRootComponent = require(path.resolve(__dirname, '../../miniprogram/node_modules/j-component/src/render/component'));
  const jcBaseComponent = Object.getPrototypeOf(jcRootComponent); // Component 基类（含 dispatchEvent）
  return findComponentNodes(comp, tagName).map(
    (n) => n.__componentNode__ || new jcBaseComponent(n),
  );
}

// 按组件标签名定位页面树中的子组件实例（首个）；未找到返回 null。
// 注意：`'tap'` 是 exparser 的自定义事件通道，必须用返回实例的 `dispatchEvent('tap')`——
// 直接对 jsdom DOM 节点 dispatchEvent('tap') 会抛 `parameter 1 is not of type 'Event'`；
// 且该通道**不向祖先冒泡**（实测），「点子节点也能触发祖先 bindtap」不可用本 harness 验证，
// 详见 docs/CHANGE_CHECKLIST-PITFALLS.md §7.5。
function queryComponent(comp, tagName) {
  const list = queryComponents(comp, tagName);
  return list.length ? list[0] : null;
}

module.exports = {
  renderPage,
  simulate,
  repairSlotNames,
  installSlotNameRepair,
  queryComponent,
  queryComponents,
  findComponentNodes,
  ...H, // 透传 harness：resetDb/seedWorld/asActor/setupApp/call/flush/withLock/getErrorToasts/BUILD 等
};