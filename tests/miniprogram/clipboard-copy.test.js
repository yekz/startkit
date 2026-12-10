// 批E 剪贴板收口（老板真机报障「搬家箱导出清单出了两个 toast」）：
// utils/clipboard.ts copyText() = 全仓唯一剪贴板入口。根因 = wx.setClipboardData 成功后
// 微信**自动弹原生「内容已复制」提示（1.5s）**，与跟主题的 s-toast 气泡叠加成双份。
// 抑制口径三条（本文件逐条钉死）：① 成功回调里立刻 hideToast；② 隔一帧补关一次；
// ③ 补关之后才发我们的提示（否则回退原生的页面会把自己的提示关掉）。
// 运行：node --test tests/miniprogram/clipboard-copy.test.js
//
// 基座口径（更新）：harness 的 wx.setClipboardData 已按真机语义发 success/fail/complete，
// 并把复制内容记进 global.__clipboard；本文件不再就地覆盖该 API，只保留 hideToast/showToast
// 的计数桩（需要拦下原生 toast 与主题气泡的调用次数）。失败腿由 global.__wxFailApis 驱动。
const assert = require('node:assert');
const path = require('path');
const { compile, BUILD, stest, waitFor } = require('./harness');

compile();

function loadCompiled(rel) {
  const fp = path.join(BUILD, rel);
  delete require.cache[require.resolve(fp)];
  return require(fp);
}

/** 就地替换 wx.hideToast / wx.showToast，返回还原句柄与记录数组（clip 直接引用 harness 的记录表）。 */
function withEnv({ drive }) {
  const origHide = global.wx.hideToast;
  const origShow = global.wx.showToast;
  const origPages = global.getCurrentPages;
  const calls = { clip: [], hide: 0, native: [], sToast: [] };
  global.__clipboard = calls.clip;
  if (drive === 'fail') global.__wxFailApis.add('setClipboardData');
  else global.__wxFailApis.delete('setClipboardData');
  global.wx.hideToast = () => { calls.hide += 1; };
  global.wx.showToast = (o) => { calls.native.push(o); };
  // 页面挂 s-toast 实例 → showToast 走主题气泡（不打原生），用于验证「补关之后才发提示」
  global.getCurrentPages = () => [{
    route: 'pages/x/x',
    selectComponent: (sel) => (sel === '#s-toast' ? { show: (o) => calls.sToast.push(o) } : null),
  }];
  return {
    calls,
    restore() {
      global.__wxFailApis.delete('setClipboardData');
      global.wx.hideToast = origHide;
      global.wx.showToast = origShow;
      global.getCurrentPages = origPages;
    },
  };
}

// 补关定时器（80ms）若泄漏到下一个用例，会让「失败路径不该关原生提示」这类计数断言假红
//（本文件首版实测踩到）。成功路径一律改用 waitFor 等「补关已触发」的身份条件，排空自然达成；
// 仅失败路径的负向断言（hide 恒为 0）无法用「条件变真」表达，保留一处定长观察窗兜住
// 「失败路径误排补关定时器」的形态——观察窗必须覆盖 NATIVE_TOAST_SUPPRESS_MS(80ms)。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DRAIN_MS = 150;

stest('clipboard.copyText：成功后立刻关原生提示，隔帧补关一次，之后才发主题气泡', async () => {
  const { copyText } = loadCompiled('utils/clipboard.js');
  const env = withEnv({ drive: 'success' });
  try {
    copyText('APP-8899', '订单号已复制');
    assert.strictEqual(env.calls.clip.length, 1, '必须先发起一次复制');
    assert.strictEqual(env.calls.clip[0], 'APP-8899', '复制内容须原样');
    // 时序自证：等「成功回调已关原生提示」这一身份落地（此刻补关定时器(80ms)必未触发，
    // 故下面的「还没发我们的提示」负向检查仍成立）
    await waitFor(() => env.calls.hide === 1, 3000);
    assert.strictEqual(env.calls.hide, 1, '成功回调里须立刻 hideToast 关原生「内容已复制」');
    assert.strictEqual(env.calls.sToast.length, 0, '补关之前不得发提示（否则可能关掉自己的提示）');
    // 补关与发提示是同一定时器回调的两段（先 hideToast 后 showToast）：等两段都落完
    await waitFor(() => env.calls.hide === 2 && env.calls.sToast.length === 1, 3000);
    assert.strictEqual(env.calls.hide, 2, '须隔帧补关第二次（覆盖原生提示晚于回调渲染的时序）');
    assert.deepStrictEqual(env.calls.sToast, [{ message: '订单号已复制', icon: '', duration: undefined }],
      '补关之后才发主题气泡；icon 缺省 → 纯文字');
    assert.strictEqual(env.calls.native.length, 0, '挂载 s-toast 的页面不得再打原生 toast');
  } finally {
    // 收网排空：每次成功复制排 1 个补关定时器（hide 落满 clip.length×2 即全部已触发）。
    // 用例中途抛错时仍有一枚定时器在飞，带本用例 env 引用漏进下一个用例的计数器上；
    // drain-only——超时不再加戏（用例判决已由上方断言作出）。
    await waitFor(() => env.calls.hide === env.calls.clip.length * 2, 3000).catch(() => {});
    env.restore();
  }
});

stest('clipboard.copyText：不传 title 只压制原生提示、不发任何气泡', async () => {
  const { copyText } = loadCompiled('utils/clipboard.js');
  const env = withEnv({ drive: 'success' });
  try {
    copyText('纯复制');
    // 等补关定时器触发（hide 累计到 2）；无 title 时该回调不发提示，条件只剩补关本身
    await waitFor(() => env.calls.hide === 2, 3000);
    assert.strictEqual(env.calls.hide, 2, '无 title 也须压制原生提示');
    assert.strictEqual(env.calls.sToast.length, 0, '无 title 不发主题气泡');
  } finally { env.restore(); }
});

stest('clipboard.copyText：参数归一（null/undefined → 空串，数字 → 字符串）', async () => {
  const { copyText } = loadCompiled('utils/clipboard.js');
  const env = withEnv({ drive: 'success' });
  try {
    copyText(null);
    copyText(undefined);
    copyText(20260917);
    assert.deepStrictEqual(env.calls.clip, ['', '', '20260917'], 'null/undefined 归一空串，其余 String() 化');
  } finally {
    // 收网排空：3 次复制各排 1 枚补关定时器（hide 落满 clip.length×2 = 6 即全部已触发），
    // 不排空会带着本用例 env 引用漏进下一个用例的计数器；drain-only，超时不加戏。
    await waitFor(() => env.calls.hide === env.calls.clip.length * 2, 3000).catch(() => {});
    env.restore();
  }
});

stest('clipboard.copyText：复制失败发「复制失败」（不误报成功提示）', async () => {
  const { copyText } = loadCompiled('utils/clipboard.js');
  const env = withEnv({ drive: 'fail' });
  try {
    copyText('x', '本不该出现');
    // 本文件唯一保留的定长窗：负向断言（失败路径全程不得有任何 hideToast）没有「条件变真」
    // 的形态可等，只能给一个覆盖补关时延(80ms)的观察窗，兜住「失败路径误排补关定时器」的形态
    await sleep(DRAIN_MS);
    assert.strictEqual(env.calls.hide, 0, '失败路径不该关原生提示（没有原生提示可关）');
    assert.deepStrictEqual(env.calls.sToast, [{ message: '复制失败', icon: '', duration: undefined }]);
  } finally { env.restore(); }
});
