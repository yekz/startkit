// 页面级渲染冒烟：真实渲染组件树，驱动 onShow/onLoad + WXML 渲染，断言 dom 文本 / data。
// 这是「测试覆盖盲区」调研（渲染层从未被驱动）的落地第一刀：迁移到 Component 构造器后，
// miniprogram-simulate 可将页面作为组件加载，closure 补齐了「用户手指能碰到、测试从未驱动」的盲区。
// 运行：node --test tests/miniprogram/page-render-smoke.test.js
const { STAFF, OWNER, TEAM_1, TEAM_1_NAME } = require('./fixtures/ids');
const test = require('node:test');
const assert = require('node:assert');
const SH = require('./simulate-harness');
const { stest, waitFor, flush } = require('./harness');

// 串行化（复用 harness 共享全局状态锁）
// 后续每个用例独立 detach，避免组件实例泄漏
const opened = [];

// s-activity-feed 一行的 dom 文本口径＝「标签 + 作者 + 正文」，作者位由 s-user 带头像渲染：
// 头像兜底格出姓名首字，紧随其后再出全名（组件 wxml：tag → s-user → body），故 dom 文本里
// 姓名首字出现两次（如「周」＋「周八」＝「周周八」）。本函数把这条渲染口径收在一处，
// 用例只写业务意图（标签/人名/正文三段），禁在每条断言里手抄重复字。
const feedText = (label, name, body) => `${label}${name.charAt(0)}${name}：${body}`;

stest('splash 页面渲染出品牌文案 + themeClass 数据绑定', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });
  const comp = SH.renderPage('pages/splash/splash');
  opened.push(comp);
  const text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  assert.match(text, /示例项目/);
  assert.match(text, /SAMPLEAPP/);
  assert.ok('themeClass' in (comp.instance.data || comp.data || {}), '页面 data 应含 themeClass');
});

// （新用户必填 + 无权限页可达）：splash 启动路由分支——
// 登录但资料不完整/无可见店 → login 页（needAuth/unauthorized 收敛）；登录完整有店 → workbench
stest('splash 登录态不完整（无可见店）→ 去 login 页（无权限页可达）', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true, teams: [], profile_complete: true });
  const before = (global.__nav && global.__nav.reLaunch || []).length;
  const comp = SH.renderPage('pages/splash/splash');
  opened.push(comp);
  comp.instance.onShow();
  // 条件等待（P3 定长 sleep 转换）：身份＝下一步断言消费的 __nav.reLaunch 增量中出现 login 路由；
  // 页面内部 minShow 200ms 刻意延迟由轮询时窗覆盖，超时 fail-loud（harness.waitFor 带超时毫秒+最后值）
  await waitFor(() => ((global.__nav && global.__nav.reLaunch) || []).slice(before).includes('/pages/login/login'), 5000);
  const relaunches = (global.__nav && global.__nav.reLaunch || []).slice(before);
  assert.ok(relaunches.includes('/pages/login/login'), '无可见店应 reLaunch login 页，实际 ' + JSON.stringify(relaunches));
});

stest('splash 登录完整且有可见店 → 去工作台', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true, teams: [{ id: TEAM_1, name: TEAM_1_NAME, status: 'active' }], profile_complete: true });
  const before = (global.__nav && global.__nav.switchTab || []).length;
  const comp = SH.renderPage('pages/splash/splash');
  opened.push(comp);
  comp.instance.onShow();
  // 条件等待：身份＝__nav.switchTab 增量中出现工作台路由（页面内 200ms 延迟由轮询覆盖）
  await waitFor(() => ((global.__nav && global.__nav.switchTab) || []).slice(before).includes('/pages/workbench/workbench'), 5000);
  const tabs = (global.__nav && global.__nav.switchTab || []).slice(before);
  assert.ok(tabs.includes('/pages/workbench/workbench'), '资料完整有店应 switchTab 工作台，实际 ' + JSON.stringify(tabs));
});



//  随团队组删除：原『s-button → 页面 join → 真实后端』事件闭环用例随加入面下线。

//   列表卡题行、s-activity-feed 挂载）全部挂在这两页的 wxml 上，页面没了就没有可断言的宿主。
//   `s-activity-feed` 的组件渲染由 `page-render-smoke` 任务列表一例与 `component-behavior.test.js` 覆盖。

stest('任务列表（常规视图）：卡内混合进展时间线渲染「标签+人名：正文」（空数组整块不渲染）', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });
  const comp = SH.renderPage('pages/task/index/index');
  opened.push(comp);
  // 驱动非 today 的常规列表分支：filterValue != 'today' + listLoading=false + listItems 非空。
  // 渲染源不是 viewItems—— 批2 起常规列表按清单分组出图（wxml `wx:for="{{viewGroups}}"`，
  // 组内再渲 rows），viewItems 与 viewGroups 由页面 applyFilter 同一次 setData 写（禁组头比卡片慢一拍；
  // 空态/loading 两枚判据仍读 viewItems，只喂分组源会反向判空）。
  // 故本例喂 listItems 后调页面自己的 applyFilter()，禁在测试里手搓 viewGroups（两套真相＝测到的是测试造的形）。
  const inst = comp.instance;
  inst.setData({
    filterValue: 'all', listLoading: false,
    listItems: [{
      id: 1, name: '整理换季货架', team_id: TEAM_1, _teamName: TEAM_1_NAME,
      _completed: false, _assigneeChips: [], priority: 0, due_at: new Date().toISOString(),
      activity_feed: [
        { kind: 'verify', text: '照片已核验', author_name: '周八', at: '2027-01-04 09:00:00' },
        { kind: 'comment', text: '明早复查', author_name: '吴九', at: '2027-01-05 09:00:00' },
      ],
    }],
  });
  await inst.applyFilter();
  await flush();
  const text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  assert.match(text, /整理换季货架/, '常规列表应渲染任务名');
  assert.match(text, /未分类/, '无清单的任务应落「未分类」组头（分组出图的兜底档）');
  assert.ok(text.includes(feedText('核验', '周八', '照片已核验')), '卡内时间线应渲染「核验 + 人名：正文」（组件未注册/未挂载都渲染不出）');
  assert.ok(text.includes(feedText('评论', '吴九', '明早复查')), '四类 kind 混排在同一时间线内，按时间正序（旧在上）');

  inst.setData({ listItems: [{
    id: 2, name: '盘点库存', team_id: TEAM_1, _teamName: TEAM_1_NAME,
    _completed: false, _assigneeChips: [], priority: 0, due_at: new Date().toISOString(),
    activity_feed: [],
  }] });
  await inst.applyFilter();
  await flush();
  const empty = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  assert.ok(!empty.includes(feedText('核验', '周八', '照片已核验')), '无动静的卡片整块不渲染时间线（列表卡不是空态位，禁「暂无动静」占位）');
});

stest('任务列表（今日时间轴视图）：卡内混合进展时间线同挂法渲染', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });
  const comp = SH.renderPage('pages/task/index/index');
  opened.push(comp);
  // 任务页有**两处** `s-activity-feed` 挂载点（`index.wxml:51` 今日时间轴 / `:76` 常规列表），
  // 上一例只驱动 :76 ⇒ :51 这条视图分支少挂、或挪进具名插槽都测不出来。
  comp.instance.setData({
    filterValue: 'today', todayLoading: false,
    todayItems: [{
      id: 3, name: '早市开箱验货', team_id: TEAM_1, _teamName: TEAM_1_NAME,
      status: 'pending', priority: 1, due_at: '2027-01-05 08:30:00', reject_count: 0,
      activity_feed: [
        { kind: 'verify', text: '缺货待补', author_name: '郑十', at: '2027-01-05 08:40:00' },
      ],
    }],
  });
  const text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  // 今日视图的 feed 落在 s-timeline-item 的默认插槽内（组件模板 `<slot />`），基座可渲染；
  // 「挪进具名插槽即恒红」这条旧口径已随  基座落甲作废（`simulate-harness.js` 事后重放
  // slot 名 ⇒ 具名槽内容也进渲染树，见 us-e2e-workbench-avatar.test.js ①′），本条判据不变。
  assert.match(text, /早市开箱验货/, '今日时间轴节点应渲染任务名');
  assert.ok(text.includes(feedText('核验', '郑十', '缺货待补')), '时间轴节点内同样挂 s-activity-feed，须与常规列表视图同判据');
});

// ── 登录页三态渲染（提审报障「卡在 logo 页进不去」）──────────────────────
// 缺陷本体：login() 的 .catch 只把 loading 置 false，不置任何可见态 ⇒ auth.login 一旦失败
// （网络/超时/wx.login 失败/成功回调内抛错被尾部 catch 吞掉），整页只剩 hero
// （logo + 项目名），与启动页 splash 视觉同款、且无重试入口
// —— 用户/审核员只能报「卡在 logo 页」。断言一律落 dom 可见文本：仅断 data 会漏掉
// 「分支写了但 wxml 没挂 / 组件没注册」这类缺陷（本文件立档理由）。
stest('登录页：auth.login 失败 → 渲染失败卡（标题+原因+重试钮），禁只剩 logo 的死页', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: false, teams: [] });
  const comp = SH.renderPage('pages/login/login');
  opened.push(comp);
  const realRequest = global.wx.request;
  let requestCount = 0;
  const failTwice = (opts) => {
    requestCount += 1;
    if (opts && typeof opts.fail === 'function') opts.fail({ errMsg: 'request:fail timeout' });
    if (opts && typeof opts.complete === 'function') opts.complete({ errMsg: 'request:fail timeout' });
  };
  global.wx.request = failTwice;
  try {
    comp.instance.onLoad({});
    // 条件等待：身份＝下一步断言消费的 failed/loading 双字段落定（auth.login 失败 → 可见失败态）
    await waitFor(() => comp.instance.data.failed === true && comp.instance.data.loading === false, 5000);
  } finally {
    global.wx.request = realRequest;
  }
  const d = comp.instance.data;
  assert.strictEqual(d.loading, false, '失败后 loading 必须复位');
  assert.strictEqual(d.failed, true, '失败后必须落可见失败态（禁 loading/unauthorized/failed 三态全 false）');
  let text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  assert.match(text, /登录没成功/, '失败卡标题必须渲染');
  assert.match(text, /request:failtimeout/, '失败原因必须落在页面上（这是线上唯一可诊断线索，禁只留一闪即过的 toast）');
  assert.match(text, /重新登录/, '必须给重试入口');
  assert.doesNotMatch(text, /暂无权限/, '失败态不得串进未授权卡');

  // 重试＝两条判据分开钉：① retry() 本身的状态机（回 loading、离失败态、真二次发请求）
  // ② wxml 里 bind:tap="retry" 挂上了（dispatchEvent 打得动才算用户可及，光有方法不够）
  global.wx.request = failTwice;
  try {
    const page = comp.instance;
    page.setData({ loading: false, failed: true, failMsg: 'request:fail timeout' });
    page.retry();
    assert.strictEqual(page.data.loading, true, '点重试必须回到 loading 态');
    assert.strictEqual(page.data.failed, false, '重试期间不得停在失败态（失败卡与转圈禁同屏）');
    await SH.flush();
    // 条件等待：身份＝下一步断言消费的 requestCount（retry 应二次发请求；计数谓词返回本身，0 亦可诊断）
    await waitFor(() => requestCount >= 2, 5000);
    assert.ok(requestCount >= 2, 'retry() 应重新发起 auth.login，实际请求数 ' + requestCount);

    page.setData({ loading: false, failed: true, failMsg: 'request:fail timeout' });
    const btn = SH.queryComponent(comp, 's-button');
    assert.ok(btn, '失败卡内应定位到 s-button 重试钮');
    const before = requestCount;
    btn.dispatchEvent('tap');
    await SH.flush();
    // 条件等待：身份＝点 s-button 经 bind:tap 触发的 requestCount 增量（j-component 异步派发由轮询覆盖）
    await waitFor(() => requestCount > before, 5000);
    assert.ok(requestCount > before, '点 s-button 应经 bind:tap 再发一次请求，实际 ' + requestCount);
  } finally {
    global.wx.request = realRequest;
  }
});

stest('登录页 loading 态带「正在登录」文案（与 splash 品牌页区分）', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });
  const comp = SH.renderPage('pages/login/login');
  opened.push(comp);
  comp.instance.setData({ loading: true });
  const text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  assert.match(text, /正在登录/, '登录页转圈必须带文案，否则与启动页 splash 无法区分');
});

stest('splash 品牌页不渲染登录相关文案（区分属登录页专属，禁外推到启动页）', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });
  const comp = SH.renderPage('pages/splash/splash');
  opened.push(comp);
  const text = (comp.dom && comp.dom.textContent || '').replace(/\s+/g, '');
  assert.match(text, /示例项目/, 'splash 仍应渲染项目名');
  assert.doesNotMatch(text, /正在登录|登录没成功|重新登录/, '登录态文案只属登录页');
});

// 清理：每个测试独立 detach（避免跨用例 dom 泄漏）
test.afterEach(() => {
  while (opened.length) {
    try { opened.pop().detach(); } catch (e) { /* ignore */ }
  }
});
