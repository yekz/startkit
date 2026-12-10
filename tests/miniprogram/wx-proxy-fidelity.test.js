// wx 基座保真度用例（老板改裁 R9 甲：`global.wx` Proxy 兜底不再「静默 no-op」）
//
// 钉死的是什么：
//   ① 未落桩的回调式 API 走兜底时，回调**必须发**（success→complete，默认腿）
//   ② fail 腿可注入（`global.__wxFailApis`），产品码 28 处 `fail:` 降级分支由此可驱动
//   ③ 监听注册类（on*/off*）只登记、**不伪造事件**
//   ④ `wx.nextTick(cb)` 的 cb 在微任务里执行（旧兜底永不调用 ⇒ 页面「下一帧」链路整段空转）
//   ⑤ 同步式 API 落显式真桩（返回值形状对，不再回 Promise）
//   ⑥ miss 记账 `global.__unstubbedWx` 仍在（静态棘轮 `scripts/check_wx_stub_coverage.mjs` 消费）
//   ⑦ 显式桩的 fail 腿与兜底同口径（`__wxFailApis` 逐枚可驱动，导航类 fail 不落账）
//
// 本档不建库、不跑桥（只 require harness 立基座 + 读编译产物跑一件纯函数），故零 DB 依赖。
// 运行：node --test tests/miniprogram/wx-proxy-fidelity.test.js
const assert = require('node:assert');
const path = require('path');
const { compile, BUILD, stest } = require('./harness');

compile();

function loadCompiled(rel) {
  const fp = path.join(BUILD, rel);
  delete require.cache[require.resolve(fp)];
  return require(fp);
}

/** 清掉 fail 腿注入（本档自带清理，不依赖 resetDb——本档不建库）。 */
function driveFail(name) {
  global.__wxFailApis.add(name);
  return () => global.__wxFailApis.delete(name);
}

stest('兜底：未落桩的 options 式 API 必发 success→complete（旧形态两个都不发）', async () => {
  const legs = [];
  const ret = global.wx.pageScrollTo({
    selector: '#a',
    duration: 300,
    success: (r) => legs.push(['success', r]),
    fail: (r) => legs.push(['fail', r]),
    complete: (r) => legs.push(['complete', r]),
  });
  assert.ok(ret && typeof ret.then === 'function', '返回值仍是 Promise（既有 await 调用方不翻转）');
  await ret;
  assert.deepStrictEqual(legs.map((l) => l[0]), ['success', 'complete'],
    '默认腿必须是 success 然后 complete，实际 ' + legs.map((l) => l[0]).join(','));
  assert.strictEqual(legs[0][1].errMsg, 'mock pageScrollTo:ok', 'success 读数带 API 名可归因');
});

stest('兜底：__wxFailApis 切 fail 腿 ⇒ 发 fail+complete、不发 success', () => {
  const legs = [];
  const undo = driveFail('vibrateShort');
  try {
    global.wx.vibrateShort({
      type: 'light',
      success: () => legs.push('success'),
      fail: (r) => legs.push('fail:' + r.errMsg),
      complete: () => legs.push('complete'),
    });
  } finally { undo(); }
  assert.deepStrictEqual(legs, ['fail:mock vibrateShort:fail', 'complete'],
    'fail 腿要发 fail 与 complete，且不得发 success；实际 ' + legs.join(','));
  // 切回默认腿：同一枚 API 不注入时仍走 success（证明开关是逐枚、可摘除的）
  const back = [];
  global.wx.vibrateShort({ success: () => back.push('success'), fail: () => back.push('fail') });
  assert.deepStrictEqual(back, ['success'], '摘除注入后回落默认 success 腿');
});

stest('兜底：监听注册类只登记，不得伪造事件立即回调', () => {
  let fired = 0;
  global.wx.onKeyboardHeightChange(() => { fired += 1; });
  global.wx.onThemeChange(() => { fired += 1; });
  assert.strictEqual(fired, 0, 'on* 类回调只在真机事件发生时触发，兜底不得凭空发');
});

stest('兜底：wx.nextTick 的回调在微任务里执行（旧形态永不调用）', async () => {
  const order = [];
  global.wx.nextTick(() => order.push('tick'));
  assert.deepStrictEqual(order, [], 'nextTick 不得同步执行（真机语义＝本次渲染更新后）');
  await Promise.resolve();
  assert.deepStrictEqual(order, ['tick'], '微任务排空后回调必须已执行');
});

stest('兜底：每次 miss 仍记进 __unstubbedWx（静态棘轮的运行时同口径）', () => {
  // 产品码的未落桩面本批已清零，故用合成 API 名验证记账通道本身仍在位：
  // 通道一旦被摘，未来任何回潮的未落桩调用都会重新变不可见。
  const before = global.__unstubbedWx.__missProbeApi || 0;
  global.wx.__missProbeApi({ backgroundColorTop: '#fff' });
  assert.strictEqual(global.__unstubbedWx.__missProbeApi, before + 1,
    'miss 记账被摘掉 ⇒ 未落桩面重新变不可见（R9 甲的可见化面退化）');
});

stest('同步式真桩：getAccountInfoSync／getMenuButtonBoundingClientRect 形状与真机同形', () => {
  const info = global.wx.getAccountInfoSync();
  assert.ok(info && info.miniProgram, '返回值直接可取（不得是 Promise）');
  assert.strictEqual(info.miniProgram.envVersion, 'trial',
    "envVersion 'trial' ⇒ config.ts 派生 env='test'，与补桩前的实际解析结果逐字相同");
  const menu = global.wx.getMenuButtonBoundingClientRect();
  for (const k of ['top', 'left', 'right', 'bottom', 'width', 'height']) {
    assert.strictEqual(typeof menu[k], 'number', `胶囊矩形 ${k} 应为数字`);
  }
  // 桩值不改图像素：s-navbar 官方公式算得 44／capH 32／rightPad 0＝该组件自己的回落默认
  assert.strictEqual((menu.top - 20) * 2 + menu.height, 44, '导航条高度算得 44（不牵动像素断言）');
  assert.strictEqual(375 - menu.right, 0, '右侧避让算得 0（不牵动像素断言）');
});

stest('同步式真桩：arrayBufferToBase64 出真 base64，非 ASCII 字节面可往返', () => {
  const svg = '<svg>中🎨</svg>';
  const utf8 = unescape(encodeURIComponent(svg));
  const buf = new ArrayBuffer(utf8.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < utf8.length; i += 1) view[i] = utf8.charCodeAt(i);
  const b64 = global.wx.arrayBufferToBase64(buf);
  assert.strictEqual(typeof b64, 'string', '同步返回字符串（旧兜底回 Promise → 拼出 [object Object]）');
  assert.ok(!b64.includes('[object'), '读数不得是对象字面量：' + b64);
  assert.strictEqual(Buffer.from(b64, 'base64').toString('utf8'), svg, 'base64 解回 UTF-8 须等于原文');
});

stest('同步式真桩：getFileSystemManager().saveFile 回调 savedFilePath（整链今天必 TypeError）', () => {
  const legs = [];
  global.wx.getFileSystemManager().saveFile({
    tempFilePath: '/tmp/mock.png',
    success: (r) => legs.push(['success', r.savedFilePath]),
    fail: () => legs.push(['fail']),
  });
  assert.strictEqual(legs.length, 1, 'saveFile 必须回调（custom-tab-bar 主题图标预取靠它落盘）');
  assert.strictEqual(legs[0][0], 'success');
  assert.ok(legs[0][1].includes('/tmp/mock.png'), 'savedFilePath 由 tempFilePath 派生：' + legs[0][1]);
});

stest('产品码端到端：svgToDataUri 的 base64 段解回原 SVG（旧基座产出 [object Object]）', () => {
  const { svgToDataUri } = loadCompiled('utils/svg-data-uri.js');
  const svg = '<svg width="10" height="10"><text>销售</text></svg>';
  const uri = svgToDataUri(svg);
  assert.ok(uri.startsWith('data:image/svg+xml;base64,'), '前缀不变：' + uri.slice(0, 40));
  const b64 = uri.slice('data:image/svg+xml;base64,'.length);
  assert.ok(b64.length > 0 && !b64.includes('[object'), 'base64 段须是编码内容而非对象字面量：' + b64);
  assert.strictEqual(Buffer.from(b64, 'base64').toString('utf8'), svg, '解回原文＝端上真能渲染这张图');
});

stest('剪贴板桩：补齐回调腿后，成功链路与 fail 链路都可见', () => {
  const ok = [];
  global.wx.setClipboardData({ data: 'APP-1', success: () => ok.push('success'), complete: () => ok.push('complete') });
  assert.deepStrictEqual(ok, ['success', 'complete'], 'setClipboardData 须发腿（2026-09-17 登记的缺口面）');
  assert.deepStrictEqual(global.__clipboard, ['APP-1'], '记录面不得因补腿而丢');
  const bad = [];
  const undo = driveFail('setClipboardData');
  try {
    global.wx.setClipboardData({ data: 'APP-2', success: () => bad.push('success'), fail: () => bad.push('fail') });
  } finally { undo(); }
  assert.deepStrictEqual(bad, ['fail'], '切 fail 后成功腿不得再触发');
});

stest('显式桩 fail 腿：navigateTo 发 fail→complete，且不把 URL 记成已导航', () => {
  const legs = [];
  const navBefore = global.__nav.navigateTo.length;
  const undo = driveFail('navigateTo');
  try {
    global.wx.navigateTo({
      url: '/pages/mock/fail-only',
      success: () => legs.push('success'),
      fail: (r) => legs.push('fail:' + r.errMsg),
      complete: () => legs.push('complete'),
    });
  } finally { undo(); }
  assert.deepStrictEqual(legs, ['fail:mock navigateTo:fail', 'complete'],
    '显式桩的 fail 腿须与兜底同形（fail 后 complete，无 success）；实际 ' + legs.join(','));
  assert.strictEqual(global.__nav.navigateTo.length, navBefore, 'fail 腿不得把目标 URL 记成已导航');
  // 摘除注入后回落成功腿并恢复记账
  global.wx.navigateTo({ url: '/pages/mock/ok' });
  assert.strictEqual(global.__nav.navigateTo[global.__nav.navigateTo.length - 1], '/pages/mock/ok');
});

stest('显式桩 fail 腿：pageScrollTo／request 均可驱动 fail 分支（产品码降级链可测）', () => {
  const scrollLegs = [];
  const reqLegs = [];
  const undoScroll = driveFail('pageScrollTo');
  const undoReq = driveFail('request');
  try {
    global.wx.pageScrollTo({
      selector: '#a',
      success: () => scrollLegs.push('success'),
      fail: (r) => scrollLegs.push('fail:' + r.errMsg),
      complete: () => scrollLegs.push('complete'),
    });
    global.wx.request({
      url: 'https://mock/api',
      method: 'POST',
      data: { action: 'item.list', data: {} },
      success: () => reqLegs.push('success'),
      fail: (r) => reqLegs.push('fail:' + r.errMsg),
      complete: () => reqLegs.push('complete'),
    });
  } finally { undoScroll(); undoReq(); }
  assert.deepStrictEqual(scrollLegs, ['fail:mock pageScrollTo:fail', 'complete'],
    'pageScrollTo fail 腿应驱动 s-md-view 的保底查询链');
  assert.deepStrictEqual(reqLegs, ['fail:mock request:fail', 'complete'],
    'request fail 腿应驱动 request.ts 的网络失败降级');
});

stest('显式桩 downloadFile：真机形状（tempFilePath + statusCode 200），fail 腿可注入', () => {
  const ok = [];
  global.wx.downloadFile({
    url: 'https://mock/f.txt',
    success: (r) => ok.push(r),
    complete: (r) => ok.push(['complete', r.statusCode]),
  });
  assert.strictEqual(ok.length, 2, '成功腿须发 success→complete');
  assert.strictEqual(typeof ok[0].tempFilePath, 'string', 'tempFilePath 须是串（旧兜底是 Promise 对象）');
  assert.strictEqual(ok[0].statusCode, 200, 'statusCode 供产品码按 200 分支判定');
  assert.ok(ok[0].tempFilePath.indexOf('/tmp/mock-download-') === 0, '临时文件名可归因：' + ok[0].tempFilePath);
  assert.deepStrictEqual(ok[1], ['complete', 200], 'complete 读数与 success 同形');
  const bad = [];
  const undo = driveFail('downloadFile');
  try {
    global.wx.downloadFile({ url: 'https://mock/f.txt', success: () => bad.push('success'), fail: () => bad.push('fail') });
  } finally { undo(); }
  assert.deepStrictEqual(bad, ['fail'], 'fail 腿不得再发 success');
});

stest('监听注册：on 收进注册表、事件派发可达，off 摘除后不再收', () => {
  const saved = global.__wxKeyboardHeightCallbacks;
  global.__wxKeyboardHeightCallbacks = [];
  const hits = [];
  const cb = (r) => hits.push(r.height);
  try {
    global.wx.onKeyboardHeightChange(cb);
    assert.deepStrictEqual(global.__wxKeyboardHeightCallbacks, [cb], 'on 须登记回调（返回 undefined，真机同形）');
    global.__wxKeyboardHeightCallbacks.slice().forEach((f) => f({ height: 320 }));
    assert.deepStrictEqual(hits, [320], '派发事件后回调须收到读数');
    global.wx.offKeyboardHeightChange(cb);
    assert.deepStrictEqual(global.__wxKeyboardHeightCallbacks, [], 'off 须按引用摘除');
    global.__wxKeyboardHeightCallbacks.slice().forEach((f) => f({ height: 0 }));
    assert.deepStrictEqual(hits, [320], 'off 之后不得再收到事件');
  } finally {
    global.__wxKeyboardHeightCallbacks = saved;
  }
});
