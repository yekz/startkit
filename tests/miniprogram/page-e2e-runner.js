// 渲染级「用户操作全链路」步骤链执行器（，方案「用户故事 E2E 层」的渲染级半模拟形态）。
//
// 与 flow-runner（后端步骤链）的差别：
//   - flow-runner 的 act 直连 call('action')，测后端状态机/鉴权流转，不碰前端。
//   - 本执行器真实渲染页面组件树（renderPage → exparser），按语义组件标签 + 文案定位按钮，
//     dispatchEvent('tap') → 触发真实 bind:tap → 页面 handler 组包 → wx.cloud.callFunction → 真实后端，
//     覆盖「用户手指点按 → 数据落库」的完整链路，抓后端步骤链看不见的前端 bug
//     （如 wxml 绑定错、handler 未接、call 参数组包错、成功回调里调了不存在的方法）。
//   - 原生控件（picker/input/textarea/chooseMessageFile）simulate 不真弹，采用「fill 灌表单」半模拟：
//     真实的事件链只到「点按钮」这一层，表单输入用 setData 直灌或 method 灌事件对象替代。
//
// step 契约：
//   role        : 'owner'|'manager'|'staff'   // 本步 actor，可跨步切换（同步 app.globalData.user；第四角色 supervisor 已退役）
//   rel         : 'pages/xxx'                              // 渲染页面（renderPage）
//   onLoad      : object                                    // 可选：路由参数 → inst.onLoad(obj)
//   onShow      : true                                      // 可选：渲染后调 inst.onShow()
//   seed(db,w,ctx)                                         // 可选：seed 业务数据
//   fill(inst,ctx)                                          // 可选：灌表单（setData 直灌）
//   tap         : '按钮文案' | { text, tag='s-button' }     // 可选：按文案定位并真实 dispatchEvent('tap')
//   method(inst,ctx,w)                                      // 可选：直接调页面方法（灌事件对象/复杂场景）
//   expectToast : string[]                                  // 可选：本步预期 toast 白名单（含成功提示「已通过」等）
//   assert(db,ctx,inst,w)                                   // 可选：断言中间态/最终态
//
// fail-loud 口径（关键）：harness 的 getErrorToasts() 会把所有 icon:'none' 且 title 非空的 showToast
// 记入队列，包括「已通过/已驳回/已撤回」这类成功提示。故本执行器按「步骤增量 diff」判定：
//   本步新增的 toast 必须全部落在 step.expectToast 白名单里，否则失败。未给 expectToast 的步骤要求零新增。
// 这样「成功 toast」不会被误判，而真实错误（如 this.$confirm is not a function）必被拦截。
const { TEAM_1, TEAM_1_NAME } = require('./fixtures/ids');
const path = require('path');
const assert = require('node:assert');
const SH = require('./simulate-harness');
const { seedFull } = require('./page-driven-helpers');
const { stest, seedPurposes } = require('./harness');

const ROOT = path.resolve(__dirname, '..', '..');
const _exparser = () => require(path.join(ROOT, 'miniprogram/node_modules/miniprogram-exparser'));
const _jcBaseComponent = () => Object.getPrototypeOf(require(path.join(ROOT, 'miniprogram/node_modules/j-component/src/render/component')));

// 深度遍历 exparser 树，收集所有 tagName 匹配的组件节点。
// 返回 [{ node, data }]，node 为可 dispatchEvent 的 j-component Component 实例。
function _collectComponents(comp, tagName) {
  const exparser = _exparser();
  const jcBase = _jcBaseComponent();
  const root = comp._exparserNode;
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
  walk(root);
  return found.map((n) => {
    const node = n.__componentNode__ || new jcBase(n);
    const data = node.data || (node.instance && node.instance.data);
    return { node, data: data || {} };
  });
}

// 按文案定位按钮（默认 s-button 标签）。返回 { node, data } 或 null。
function findButtonByText(comp, text, tag = 's-button') {
  return _collectComponents(comp, tag).find((c) => c.data && c.data.text === text) || null;
}

// 按组件标签名定位（返回全部匹配节点 [{ node, data }]；供点击非按钮组件如 s-box-card 用）。
function findComponentsByTag(comp, tag) {
  return _collectComponents(comp, tag);
}

// ─────────── 原生元素（plain view/text）定位与真实派发（固化） ───────────
// 为什么需要这一组：tile 行容器/箱段是原生 `<view>`/`<text>`（不是自定义组件），
//   _collectComponents（只收 `_vt.componentId`）看不到它们，comp.dom 对本页又是个
//   `<virtual>` 空壳（querySelectorAll 恒 0 命中、outerHTML 不含内容），DOM 侧查不动。
// 可行通道（探针实测）：
//   · 节点定位——`_vt.tagName` 判原生标签、`_vt.event.tap.handler` 读绑定 handler 名
//     （字符串，绑定写法在 wxml 里就是 handler 名）、`_vt.attrs` 读 class 与 data-*；
//   · 真实派发——j-component 的 dispatchEvent 对原生节点不可用（`this.dom = node.$$` 为 null，
//     TypeError 被吞进微任务的 .catch，表现为「点了没反应」）；改用 exparser 官方
//     `Event.dispatchEvent` + `Event.create`（bubbles/capturePhase/composed 全开）。
//     探针实证：该通道会向祖先冒泡（点 tile-t1 能触发 tile 的 bindtap），
//     且尊重 catchtap 阻断（点 tile 内 catchtap 箱段时祖先 handler 不被调用）。
// ⚠️ 断言陷阱（实测，踩了会假死）：find* 返回的 entry 里带 `node`（exparser 实例），
//   禁止对其写 `assert.strictEqual(nodeA, nodeB)`——一旦不等，Node 组装 AssertionError 消息时
//   inspect 整棵 exparser 图（环引用+巨型内部对象），RSS 冲到 3GB 被系统 SIGKILL：
//   症状＝整文件静默假死无任何输出（易误判成环境/并发问题，实测复现多次）。用前先算成
//   布尔/字符串再断言（`const same = a === b; assert.ok(same, 'msg')`），恒等比较本身是安全的。
//   另：exparser 给 `wx:if` 子级包一层虚拟节点（tagName `wx:if`），判「子级归属」用祖先链/首子位，禁写直父。
function _exparserOf() {
  return require(path.join(ROOT, 'miniprogram/node_modules/miniprogram-exparser'));
}

// 全 exparser 树（含组件 shadowRoot）收集原生 Element；TextNode 不收集但计入 text。
function _collectElements(comp) {
  const exparser = _exparserOf();
  const out = [];
  const seen = new Set();
  const walk = (n) => {
    if (!n || seen.has(n)) return;
    seen.add(n);
    if (n instanceof exparser.Element) out.push(n);
    if (n.shadowRoot) walk(n.shadowRoot);
    (n.childNodes || []).forEach(walk);
  };
  walk(comp._exparserNode);
  return out;
}

// 元素子树文本（原生节点没有 textContent getter，须递归收 TextNode）
function elementText(node) {
  const exparser = _exparserOf();
  const walk = (n) => {
    if (!n) return '';
    if (n instanceof exparser.TextNode) return String(n.textContent);
    let s = '';
    (n.childNodes || []).forEach((c) => { s += walk(c); });
    return s;
  };
  return walk(node);
}

function _tapOf(node) {
  return (node._vt && node._vt.event && node._vt.event.tap) || null;
}

function _describe(node) {
  const cls = ((node._vt && node._vt.attrs) || [])
    .filter((a) => a.name === 'class')
    .map((a) => String(a.value))
    .join(' ');
  const attrs = {};
  ((node._vt && node._vt.attrs) || []).forEach((a) => { attrs[a.name] = a.value; });
  const h = _tapOf(node);
  return { node, tag: (node._vt && node._vt.tagName) || '', cls, attrs, catch: !!(h && h.isCatch), text: elementText(node) };
}

// 按 tap handler 名定位原生元素（返回 [{ node, tag, cls, attrs, catch, text }]）。
// 注意：`_vt.event.tap` 只挂在绑了 tap 的节点上——组件宿主（如 s-item-card 的 bind:tap）也能被命中，
// 需按 tag 过滤时用 `entry.tag`（如只取原生 tile 容器用 tag === 'view'）。
function findViewsByHandler(comp, handler) {
  return _collectElements(comp)
    .filter((n) => { const h = _tapOf(n); return h && h.handler === handler; })
    .map(_describe);
}

// 按 class 子串定位原生元素（页面级类名在 _vt.attrs 里是 wxml 原样，如 'purpose-head'；
// 但组件级类名可能带组件前缀，故一律子串匹配，禁写全等）。
function findByClass(comp, substr) {
  return _collectElements(comp)
    .filter((n) => {
      const attrs = (n._vt && n._vt.attrs) || [];
      return attrs.some((a) => a.name === 'class' && String(a.value).indexOf(substr) > -1);
    })
    .map(_describe);
}

// 原生元素真实 tap 派发（exparser 官方通道，见上方说明）。接受 node 或 find* 返回的 entry。
function tapElement(target) {
  const exparser = _exparserOf();
  const node = target && target.node ? target.node : target;
  exparser.Event.dispatchEvent(node, exparser.Event.create('tap', {}, {
    originalEvent: null,
    bubbles: true,
    capturePhase: true,
    composed: true,
    extraFields: { touches: {}, changedTouches: {} },
  }));
}

// 页面操作全链路执行器。label + steps 见文件头契约。
function runPageFlow(label, steps) {
  stest('[页面流程] ' + label, async () => {
    const db = await SH.resetDb();
    SH.setupApp({ primaryTeamId: TEAM_1 });
    const w = await seedFull(db);
    // harness 的 PURPOSE.<KEY> 引用此播种（单一源见 harness.seedPurposes）。
    await seedPurposes(db);
    const ctx = {};
    const opened = [];
    try {
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const toastBefore = SH.getErrorToasts().length;

        if (step.role) {
          SH.asActor(w[step.role]);
          const g = global.getApp();
          g.globalData.user = { id: w[step.role], nickname: step.role, openid: w[step.role] };
          // E-23 去 id 化：team-picker-behavior 读 s.id，真实链路（auth.login
          // 返回 Lucid id + bridge 投影 id）两字段并存 → 模拟注入同灌双字段，勿只灌 id。
          g.globalData.teams = [{ id: TEAM_1, id: TEAM_1, name: TEAM_1_NAME, status: 'active', my_role: step.role }];
        }
        if (step.seed) await step.seed(db, w, ctx);

        let comp = null;
        let inst = null;
        if (step.rel) {
          comp = SH.renderPage(step.rel);
          opened.push(comp);
          inst = comp.instance;
          if (step.onLoad !== undefined) {
            const params = typeof step.onLoad === 'function' ? step.onLoad(ctx) : step.onLoad;
            inst.onLoad(params);
          }
          if (step.onShow) inst.onShow();
          await SH.flush();
        }

        if (step.fill) {
          await step.fill(inst, ctx); // 支持 async fill（如 clearAiKey 异步清配置缓存）
          await SH.flush();
        }
        if (step.tap !== undefined) {
          const spec = typeof step.tap === 'string' ? { text: step.tap } : step.tap;
          const btn = findButtonByText(comp, spec.text, spec.tag || 's-button');
          assert.ok(btn, `步骤「${label}」第 ${i + 1} 步应能定位到按钮「${spec.text}」`);
          btn.node.dispatchEvent('tap');
          await SH.flush();
          // j-component dispatchEvent 走 Promise.resolve().then（微任务），flush 的 setImmediate
          // 已必然排空微任务，此处仅保留「让出一个宏任务周期」的时序兜底，固定毫秒为冗余等待（消除）。
          await new Promise((r) => setTimeout(r, 0));
        }
        if (step.method) {
          // method 第 4 参透传 comp：供「打开页面 → 中间态变更 → 真实点按钮」这类
          // 单步内需二次定位组件 dispatchEvent 的时序（如乐观锁冲突：打开缓存旧 version
          // 后他人抢改，再点保存吃 409）。
          await step.method(inst, ctx, w, comp);
          await SH.flush();
          await new Promise((r) => setTimeout(r, 0));
        }

        if (step.assert) await step.assert(db, ctx, inst, w);

        // fail-loud：本步新增 toast 必须全部落在白名单
        const added = SH.getErrorToasts().slice(toastBefore);
        const expect = step.expectToast || [];
        const unexpected = added.filter((t) => !expect.includes(t));
        assert.deepStrictEqual(
          unexpected,
          [],
          `流程「${label}」步骤 ${i + 1} 产生未预期错误 toast: ${JSON.stringify(unexpected)}（本步新增 ${JSON.stringify(added)}）`
        );
      }
    } finally {
      // 每个用例独立 detach，避免组件实例/dom 跨用例泄漏
      while (opened.length) {
        try { opened.pop().detach(); } catch (e) { /* ignore */ }
      }
    }
  });
}

module.exports = {
  runPageFlow,
  findButtonByText,
  findComponentsByTag,
  findViewsByHandler,
  findByClass,
  tapElement,
  elementText,
};
