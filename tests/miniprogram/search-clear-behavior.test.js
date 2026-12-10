// 搜索框框内清空 X · 行为级（老板交办十项批 ⑨：「所有搜索框，输入内容后框内右侧应有
// X 按钮（点击清空并自动重新搜索恢复未搜索状态）」）。
//
// 本文件锁的是**组件契约**（组件级实现、宿主零改动，故判据全落在 s-search / s-input 自身）：
//   ① 空值 → 模板不渲染 X（wx:if 判据）＋ onClear 直调也必须 no-op（防有人绕模板调用）；
//   ② 有值 → 出 X；点 X 后组件值必须清空，且**恰好触发一次**既有搜索事件（禁多发/漏发）；
//   ③ 派发的事件名必须是宿主**原已监听**的名字（input / search），不新增宿主必须改绑的契约；
//   ④ 「发送」语义（confirm-type="send"：qa 页 bind:search="send"、workbench 提问 bind:search="ask"）
//      清空时禁派发 search——清空等价于敲回车会把空问题发出去（workbench.ts:1727 会弹「先输入问题」）；
//   ⑤ s-input 属表单控件族，清空 X 走 opt-in（clearable 默认 false），默认态行为零漂移。
//
// 配套渲染级用例见 search-clear-render.test.js（真实 exparser 渲染 + 真实点按）。
// 运行（主会话）：bash scripts/run-miniprogram-tests.sh tests/miniprogram/search-clear-behavior.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { compile, BUILD, stest } = require('./harness');

compile();

// 捕获组件 options（component-behavior.test.js / toast-unify.test.js 同范式）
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

// 最小组件实例：setData 真改 data、triggerEvent 记账，供逐条断言事件序列
function makeInst(opts, init) {
  const data = Object.assign({}, opts.data || {});
  for (const [k, spec] of Object.entries(opts.properties || {})) {
    if (!(k in data)) data[k] = spec && typeof spec === 'object' ? spec.value : undefined;
  }
  const inst = {
    data: Object.assign(data, init || {}),
    __events: [],
    setData(patch) { Object.assign(inst.data, patch); },
    triggerEvent(name, detail) { inst.__events.push({ name, detail }); },
  };
  for (const [k, fn] of Object.entries(opts.methods || {})) inst[k] = fn.bind(inst);
  return inst;
}

const S_SEARCH = loadComponentOptions('s-search');
const S_INPUT = loadComponentOptions('s-input');

/** 事件名按序取出（判「恰好一次」最直接的口径）。 */
const names = (inst) => inst.__events.map((e) => e.name);

// ── ① 属性契约：s-search 默认开、s-input 默认关（opt-in） ──────────────────
stest('s-search：clearable 属性存在且默认 true（老板裁定「所有搜索框」→ 搜索框族默认开）', () => {
  const spec = S_SEARCH.properties.clearable;
  assert.ok(spec, 's-search 必须声明 clearable 属性');
  assert.strictEqual(spec.type, Boolean, 'clearable 应为布尔属性');
  assert.strictEqual(spec.value, true, 's-search 的 clearable 默认值须为 true');
  // 既有属性零漂移（宿主依赖面）
  ['placeholder', 'value', 'buttonText', 'confirmType', 'focus', 'adjustPosition']
    .forEach((k) => assert.ok(S_SEARCH.properties[k], `s-search 既有属性 ${k} 不得消失`));
});

stest('s-input：clearable 属性存在且默认 false（40+ 处表单框不得被顺带挂 X）', () => {
  const spec = S_INPUT.properties.clearable;
  assert.ok(spec, 's-input 必须声明 clearable 属性');
  assert.strictEqual(spec.type, Boolean, 'clearable 应为布尔属性');
  assert.strictEqual(spec.value, false, 's-input 属表单控件族，清空 X 须 opt-in（默认 false）');
});

// ── ② 空值无 X / 有值出 X（模板判据 + 直调防御） ─────────────────────────
stest('s-search：空值时点 X 必须 no-op（模板本不渲染，绕模板直调也不得发事件）', () => {
  const inst = makeInst(S_SEARCH, { value: '' });
  inst.onClear();
  assert.deepStrictEqual(inst.__events, [], '空值不得派发任何事件（否则宿主会被“清空”一次检索）');
  assert.strictEqual(inst.data.value, '');
});

stest('s-search：clearable=false 时点 X 必须 no-op（宿主可关）', () => {
  const inst = makeInst(S_SEARCH, { value: '生抽', clearable: false });
  inst.onClear();
  assert.deepStrictEqual(inst.__events, [], '关掉清空能力后不得派发事件');
  assert.strictEqual(inst.data.value, '生抽', '关掉清空能力后不得改组件值');
});

stest('s-search：有值点 X → 值清空且恰好一次 input + 一次 search（＝“删空后敲回车”等价）', () => {
  const inst = makeInst(S_SEARCH, { value: '生抽' });
  inst.onClear();
  assert.strictEqual(inst.data.value, '', '点 X 必须清空组件值（受控回显据此消失）');
  assert.deepStrictEqual(names(inst), ['input', 'clear', 'search'],
    `搜索语义点 X 的事件序列应为 input→clear→search 各一次，实际 ${JSON.stringify(names(inst))}`);
  inst.__events.forEach((e) => assert.deepStrictEqual(e.detail, { value: '' },
    `${e.name} 的 detail 必须携带清空后的值，宿主据此重跑检索`));
  // 事件名必须是宿主原已监听的名字（禁新增必须改绑的契约）
  assert.ok(names(inst).includes('input') && names(inst).includes('search'),
    '宿主侧 bind:input / bind:search 是唯一既有收口点');
});

stest('s-search：confirm-type="send"（qa 提问 / workbench 提问）点 X 只清文本，禁派发 search', () => {
  const inst = makeInst(S_SEARCH, { value: '', confirmType: 'send' });
  inst.setData({ value: '买牛奶' });   // 真实链路：先输入再清空
  inst.onClear();
  assert.strictEqual(inst.data.value, '');
  assert.ok(!names(inst).includes('search'),
    `send 语义清空不得等价于“发空问题”，实际事件 ${JSON.stringify(names(inst))}`);
  assert.deepStrictEqual(names(inst), ['input', 'clear'],
    'send 语义仍要通知宿主文本已空（否则宿主侧关键字会残留）');
});

stest('s-search：既有 onInput / onSearch 行为零漂移（清空钮不得劫持原链路）', () => {
  const inst = makeInst(S_SEARCH, { value: '' });
  inst.onInput({ detail: { value: '牛' } });
  assert.strictEqual(inst.data.value, '牛');
  assert.deepStrictEqual(names(inst), ['input']);
  inst.onSearch();
  assert.deepStrictEqual(names(inst), ['input', 'search'], '敲回车仍只派 search 一发');
  assert.deepStrictEqual(inst.__events[1].detail, { value: '牛' }, 'onSearch 应带当前值');
});

// ── ③ s-input：opt-in 开启动作与事件姿势 ────────────────────────────────
stest('s-input：默认关（无 clearable）点 X 必须 no-op', () => {
  const inst = makeInst(S_INPUT, { value: '现金' });
  inst.onClear();
  assert.deepStrictEqual(inst.__events, [], '未认领 clearable 的表单框不得发事件');
  assert.strictEqual(inst.data.value, '现金', '未认领 clearable 的表单框不得被清空');
});

stest('s-input：clearable 开启 → 清空并恰好一次 input（bindinput 即宿主防抖检索，禁再派 confirm）', () => {
  const inst = makeInst(S_INPUT, { value: '生抽', clearable: true });
  inst.onClear();
  assert.strictEqual(inst.data.value, '');
  assert.deepStrictEqual(names(inst), ['input', 'clear'],
    `s-input 只派 input（＋语义标记 clear）：宿主 bindinput 就是防抖重跑检索，再派 confirm 会检索两次`);
  assert.deepStrictEqual(inst.__events[0].detail, { value: '' });
});

stest('s-input：disabled / isTextarea 与清空 X 互斥（守卫式 no-op，与模板 wx:if 同式）', () => {
  const byDisabled = makeInst(S_INPUT, { value: '回显', clearable: true, disabled: true });
  byDisabled.onClear();
  assert.deepStrictEqual(names(byDisabled), [], '禁用回显框不得被清空');
  assert.strictEqual(byDisabled.data.value, '回显');

  const byTextarea = makeInst(S_INPUT, { value: '草稿', clearable: true, isTextarea: true });
  byTextarea.onClear();
  assert.deepStrictEqual(names(byTextarea), [], '多行草稿框不得被清空');
  assert.strictEqual(byTextarea.data.value, '草稿');
});

// ── ④ 结构锁：X 节点必须挂在框内右侧、catchtap 绑 onClear、命名禁含 close ──
// 为什么在 node 侧再做一遍 fs 正则：这类判据（绑定名、catchtap、类名族）在 exparser 渲染里
// 只能证明“存在”，证不了“断了冒泡”；而冒泡会让点 X 连带触发宿主行/卡片 tap（先例：守卫 ⑫/⑯）。
const SRC = path.join(__dirname, '..', '..', 'miniprogram', 'components');
const readSrc = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

stest('结构锁：s-search / s-input 的清空节点＝wx:if 有值 + catchtap="onClear" + 类名禁含 close', () => {
  for (const [comp, cls] of [['s-search', 's-search-clear'], ['s-input', 's-input-clear']]) {
    const wxml = readSrc(`${comp}/index.wxml`);
    const tag = _tagOfClass(wxml, cls);
    assert.ok(tag, `${comp} 应存在 class="${cls}" 的清空节点`);
    assert.ok(/catchtap="onClear"/.test(tag), `${comp}.${cls} 必须用 catchtap 绑 onClear（断冒泡）`);
    assert.ok(/wx:if="\{\{[^}]*value/.test(tag), `${comp}.${cls} 必须由 value 驱动显隐（空值不出 X）`);
    assert.ok(!/close/i.test(tag), '清空 affordance 节点禁含 close 族命名（守卫 ⑯：控件清空 ≠ 弹层关闭单元）');
    assert.ok(/aria-role="button"/.test(tag) && /aria-label="/.test(tag),
      `${comp}.${cls} 须带无障碍标注（可点单元不得只靠图形）`);
  }
});

/** 取 wxml 里带 class="<cls>" 的那个标签原文（从它前面的 <view 起到它后面第一个 > 止）。 */
function _tagOfClass(wxml, cls) {
  const at = wxml.indexOf(`class="${cls}"`);
  if (at < 0) return null;
  const start = wxml.lastIndexOf('<view', at);
  if (start < 0) return null;
  const end = wxml.indexOf('>', at);
  return wxml.slice(start, end < 0 ? wxml.length : end + 1);
}


stest('结构锁：清空钮热区显式 ≥88rpx（视觉规范 §3.10 的 44×44px），前景禁 --text-muted', () => {
  for (const [comp, cls] of [['s-search', '.s-search-clear'], ['s-input', '.s-input-clear']]) {
    const wxss = readSrc(`${comp}/index.wxss`);
    const body = new RegExp(`${cls}\\s*\\{([^}]*)\\}`).exec(wxss);
    assert.ok(body, `${comp} 应有 ${cls} 规则（显式几何，不靠 padding 凑）`);
    const decl = body[1];
    const w = /(?<![-\w])width\s*:\s*(\d+)rpx/.exec(decl);
    const h = /(?<![-\w])height\s*:\s*(\d+)rpx/.exec(decl);
    assert.ok(w && h, `${comp} ${cls} 必须显式声明 width/height，实得 ${decl.trim()}`);
    assert.ok(Number(w[1]) >= 88 && Number(h[1]) >= 88,
      `${comp} ${cls} 热区须 ≥88rpx（=44px），实得 ${w[1]}×${h[1]}rpx`);
    assert.ok(!/--text-muted/.test(decl),
      `${comp} ${cls} 前景禁 --text-muted（可点单元须可读，先例＝守卫 ⑫ 对关闭钮的同一判据）`);
  }
});

stest('结构锁：s-search 输入区为清空钮预留右侧空间（禁 X 压住文字/输入区抖动）', () => {
  const wxss = readSrc('s-search/index.wxss');
  const input = /\.s-search-input\s*\{([^}]*)\}/.exec(wxss);
  assert.ok(input, 's-search 应有 .s-search-input 规则');
  const right = _paddingRight(input[1]);
  assert.ok(right !== null, `.s-search-input 应显式声明 padding / padding-right，实得 ${input[1].trim()}`);
  assert.ok(right >= 88,
    `输入区右侧常驻内距须 ≥ 热区宽（88rpx＝44px），实得 ${right}rpx（不留位则点 X 前后文字会横移）`);
});

/** 取一段规则体里的「右侧内距」（rpx 数值）：优先 padding-right，其次 padding 简写的第二个值。 */
function _paddingRight(body) {
  const one = /(?<![-\w])padding-right\s*:\s*(\d+(?:\.\d+)?)rpx/.exec(body);
  if (one) return Number(one[1]);
  const all = /(?<![-\w])padding\s*:\s*([^;]+)/.exec(body);
  if (!all) return null;
  const toks = all[1].trim().split(/\s+/).filter((t) => /\d/.test(t));
  if (!toks.length) return null;
  const pick = toks.length >= 2 ? toks[1] : toks[0];   // 简写序：上 右 下 左（二值时第二位即左右）
  const n = /(\d+(?:\.\d+)?)rpx/.exec(pick);
  return n ? Number(n[1]) : null;
}

stest('退役锁：端上禁再现「空间利用率」读数与 space_usage 取用（老板 2026-09-29 裁定）', () => {
  const dir = path.join(__dirname, '..', '..', 'miniprogram');
  const hits = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    if (e.name === 'node_modules' || e.name === 'miniprogram_npm' || e.name === '.build') return;
    const p = path.join(d, e.name);
    if (e.isDirectory()) return walk(p);
    if (!/\.(ts|wxml|wxss|json)$/.test(e.name)) return;
    const text = fs.readFileSync(p, 'utf8');
    if (/space_usage/.test(text) || /空间利用率/.test(text)) hits.push(path.relative(dir, p));
  });
  walk(dir);
  // 立锁时唯一允许残留＝pages/reports/index.ts 里记裁定缘由的注释（不含取用代码），
  // 残留面归零 → 锁升级为「端上零残留（含注释）」。
  assert.deepStrictEqual(hits, [], `端上仍有「空间利用率」残留（含注释）: ${hits.join(', ')}`);
});

stest('认领面锁：承载搜索语义的 s-input 宿主必须逐个显式 clearable（批⑨ opt-in 不漏挂）', () => {
  // s-input 的 clearable 默认 false（表单框不得被顺带挂 X），代价＝搜索框族要靠宿主逐个认领。
  // 本锁把「认领取决于改的人记不记得」变成红牌：placeholder 含「搜索」的 <s-input> 未认领即失败。
  const dir = path.join(__dirname, '..', '..', 'miniprogram');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'miniprogram_npm' || e.name === '.build') return [];
    const p = path.join(d, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.wxml$/.test(e.name) ? [p] : [];
  });
  const misses = [];
  walk(dir).forEach((p) => {
    const text = fs.readFileSync(p, 'utf8');
    // 只切「开标签自身」：`<s-input\b[^>]*>`。此前写 `[\s\S]*?\/>` 会在成对写法
    // `<s-input ...></s-input>`（表单框，非自闭合）处一路吞到文件里后出现的下一个 `/>`，
    // 把别人家的搜索 placeholder 算进这个框＝假阳性（实测命中 pages/demo/index.wxml 的用户名框）。
    (text.match(/<s-input\b[^>]*>/g) || []).forEach((tag) => {
      if (!/placeholder[^\n]*搜索/.test(tag)) return;
      if (!/\bclearable\b/.test(tag)) misses.push(`${path.relative(dir, p)} :: ${tag.replace(/\s+/g, ' ').slice(0, 90)}`);
    });
  });
  assert.deepStrictEqual(misses, [], `以下搜索框未认领 clearable（点 X 清空并重搜不可用）:\n${misses.join('\n')}`);
});
