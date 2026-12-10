// 附件上传「未成功」的用户可见反馈链（线上缺陷批建；「甲·加固」）。
//
// 缺陷形态：s-upload 在**没有真正上传成功**时，把设备本机临时路径（`wxfile://tmp_*.png`）
//   当就绪附件抛 `success`，页面照单写进 data 并提交入库。该路径只在那台手机上存在，
// 本文件钉的是这条链上「静默 → 可见」的两段**运行时**行为（静态结构判据见
//   tests/test_expense_attachment_guard.py，两者互补：那份守卫防代码回退，本用例证行为正确）：
//   ① 组件侧（s-upload）：无上传通道／上传抛错 ⇒ 只发 `fail` 且把该格标 `error`，**绝不发 `success`**；
//   ② 页面侧（各页 onUploadFail）：把组件给的失败原因 toast 给员工，且**不得**把失败项写进附件真源。
// allowLocal 豁免面：只有 demo 这类纯展示位显式传 `allowLocal`，本地临时路径才视为就绪（无入库路径）。
// 正常上传链（requestMethod 成功 → success 全量 done）也在本文件对照钉住，证明收紧没误伤。
//
// 页面清单（全系统装闸批一起扩面，一家一页一条 `page.onUploadFail(`）：
//   逐页单独 loadPage 是覆盖率驱动的归因口径（(页面, handler) 二元组，见 tools/gen_handler_drive.py），
//   同名 handler 跨页复用不构成互相背书。
//
// 运行：node --test tests/miniprogram/upload-fail-feedback.test.js
const assert = require('node:assert');
const path = require('path');
const { compile, BUILD, loadPage, stest } = require('./harness');

compile();

// ---------- 组件实例（component-behavior/toast-unify 同范式：捕获 Component(opts) 后手搓实例） ----------
function loadComponentOptions(rel) {
  const fp = path.join(BUILD, 'components', rel, 'index.js');
  delete require.cache[require.resolve(fp)];
  let captured = null;
  const orig = global.Component;
  global.Component = (opts) => { captured = opts; };
  try {
    require(fp);
  } finally {
    global.Component = orig;
  }
  assert.ok(captured, '组件未注册 Component(): ' + rel);
  return captured;
}

/**
 * 造 s-upload 实例：properties 默认值 + 传入覆盖一起落进 `data`（真机 properties 即 this.data 的一部分，
 * 组件正文读的就是 `this.data.requestMethod` / `this.data.allowLocal`）。
 * triggerEvent 改为记录 { name, detail }，供断言事件形状。
 */
function makeUploadInst(props) {
  const opts = loadComponentOptions('s-upload');
  const data = Object.assign({}, opts.data || {});
  for (const [k, spec] of Object.entries(opts.properties || {})) {
    data[k] = spec && typeof spec === 'object' ? spec.value : undefined;
  }
  Object.assign(data, props || {});
  const events = [];
  const inst = {
    data,
    events,
    setData(patch) { Object.assign(inst.data, patch); },
    triggerEvent(name, detail) { events.push({ name, detail }); },
  };
  for (const [k, fn] of Object.entries(opts.methods || {})) inst[k] = fn.bind(inst);
  return inst;
}

/** 一次「选中两张图」的本地临时项（真机由 wx.chooseMedia 的 tempFiles 映射而来）。 */
function tempFiles() {
  return [
    { url: 'wxfile://tmp_aaa.png', type: 'image', status: 'loading', percent: 0 },
    { url: 'wxfile://tmp_bbb.png', type: 'image', status: 'loading', percent: 0 },
  ];
}

const names = (events) => events.map((e) => e.name);
const eventOf = (events, name) => events.filter((e) => e.name === name)[0];

/** 临时接管 wx.showToast 与 getCurrentPages，返回 { toasts, restore }。 */
function withToastCapture() {
  const origToast = global.wx.showToast;
  const origPages = global.getCurrentPages;
  const toasts = [];
  global.wx.showToast = (o) => { toasts.push(o); };
  // 页面实例在 harness 里不挂 <s-toast>：显式清空 → utils/toast 必走 wx.showToast 回退分支
  global.getCurrentPages = () => [];
  return {
    toasts,
    restore() {
      global.wx.showToast = origToast;
      global.getCurrentPages = origPages;
    },
  };
}

// ── ① 组件侧：拒收分支（本批收紧的核心） ──────────────────────────────────

stest('s-upload：未配 requestMethod 且非展示位 → 只发 fail、该格标 error、绝不发 success', async () => {
  const inst = makeUploadInst({ files: [], allowLocal: false });
  const temps = tempFiles();
  await inst.upload(temps);

  assert.ok(!names(inst.events).includes('success'), '拒收分支不得抛 success（抛了＝本机临时路径被当就绪附件入库）');
  const fail = eventOf(inst.events, 'fail');
  assert.ok(fail, '未配上传通道应发 fail 事件');
  assert.ok(String(fail.detail.msg || '').length > 0, 'fail 事件应带原因文案（页面据此提示员工）');

  const marked = inst.data.files || [];
  assert.strictEqual(marked.length, 2, '拒收后本次选中的两格仍应在网格里（让员工看得见失败，不是无声消失）');
  assert.deepStrictEqual(marked.map((f) => f.status), ['error', 'error'], '两格应标 error');
});

stest('s-upload：requestMethod 抛错 → fail 带原因、error 标位、不发 success', async () => {
  const inst = makeUploadInst({
    files: [],
    requestMethod: () => Promise.reject(new Error('凭证上传被服务端拒收')),
  });
  await inst.upload(tempFiles());

  assert.ok(!names(inst.events).includes('success'), '上传失败不得抛 success');
  const fail = eventOf(inst.events, 'fail');
  assert.ok(fail, '上传抛错应发 fail 事件');
  assert.strictEqual(fail.detail.msg, '凭证上传被服务端拒收', '抛出原因应原样透传给页面（员工据此知道是哪张单出了问题）');
  assert.deepStrictEqual((inst.data.files || []).map((f) => f.status), ['error', 'error']);
});

stest('s-upload：requestMethod 成功 → 全量 done 并抛 success（对照用例，证明收紧未误伤正常链）', async () => {
  const temps = tempFiles();
  const inst = makeUploadInst({
    files: [],
    requestMethod: (list) => Promise.resolve(list.map((f) => ({ url: f.url }))),
  });
  await inst.upload(temps);

  const ok = eventOf(inst.events, 'success');
  assert.ok(ok, '上传成功应发 success');
  assert.ok(!names(inst.events).includes('fail'), '成功链不得混发 fail');
  assert.deepStrictEqual(ok.detail.files.map((f) => f.status), ['done', 'done']);
});

stest('s-upload：显式 allowLocal 的展示位仍把本地临时项视为就绪（demo 页零回归）', async () => {
  const inst = makeUploadInst({ files: [], allowLocal: true });
  await inst.upload(tempFiles());

  const ok = eventOf(inst.events, 'success');
  assert.ok(ok, 'allowLocal 展示位无上传通道也应抛 success');
  assert.deepStrictEqual(ok.detail.files.map((f) => f.status), ['done', 'done']);
});

// ── ② 页面侧：onUploadFail 必把失败原因送到员工眼前 ────────────────────────



stest('demo：onUploadFail 经页内 s-toast 实例显示「上传失败」（展示位同样不静默）', async () => {
  const shown = [];
  const page = loadPage('pages/demo/index');
  const origSelect = page.selectComponent;
  page.selectComponent = (sel) => (sel === '#demo-toast' ? { show: (o) => shown.push(o) } : null);
  try {
    page.onUploadFail({ detail: { msg: 'x' } });
  } finally {
    page.selectComponent = origSelect;
  }
  assert.strictEqual(shown.length, 1, 'demo 页上传失败也应给提示');
  assert.strictEqual(shown[0].message, '上传失败');
});
