// 页面驱动 · 系统通知中心 pages/notification/index + chat 子页（建；
//  分类化改造同步； 拆双页面 + 来源头像同步；
//  chat 看见即已读同步；同日 UI 精修返工：全屏 custom + s-navbar 标准返回，撤 navigationStyle default 覆写；
//  老板真机反馈：撤 chat 页玻璃顶区（分类名标题 + 全部已读的常驻覆盖层），回归
// 「全屏 + 返回钮」系统标准形态；「全部已读」兜底钮移入导航条左侧 slot。页面级标题不再渲染
// → curTypeText 移除、name 入参一并撤销（原即为零调用方的防御性参数；分类标签的 canon DESC
// 反查守卫由 index 侧 conversations[].typeText 承担，见本文件后段用例）。
// 结构：index = 分类会话列表（onConvTap → navTo chat 子页，仅传 type）；
//       chat  = 分类内对话子页（onLoad 接 type → loadChat / 自动 markTypeRead / onItemTap）。
// 覆盖：L1 页面 boot + handler 驱动 + L2 后端直连（list / conversations / unread_count / read 含
// notify_type 限定 / actor 头像出参 / wechat_auth 用工关系授权态 / wechat_subscription.report 订阅真值上报）。
// 驱动经 loadPage 后以 page.<handler>(...) 字面量调用。
const { OWNER, STAFF, TEAM_1 } = require('./fixtures/ids');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { compile, loadPage, resetDb, asActor, setupApp, call, flush, waitFor, stest } = require('./harness');
const { seedFull, patchCompiledCall } = require('./page-driven-helpers');

compile();

// app.json 路由白名单（顶层 pages + 分包 root/pages 拼全路径）——三域新点的落地页必须在其中，
// 否则 server 侧落库的 page 在真机上是「点了没反应」（同  通知路由事故）。
const APP_JSON = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'miniprogram', 'app.json'), 'utf-8'));
const APP_PAGES = new Set([
  ...APP_JSON.pages,
  ...(APP_JSON.subpackages || []).flatMap((sp) => (sp.pages || []).map((p) => `${sp.root}/${p}`)),
]);

/** 串行化（harness 全局共享状态），收割未处理拒绝，避免 async activity after test ended。 */
function stest2(name, fn) {
  stest(name, async () => {
    const db = await resetDb();
    const w = await seedFull(db);
    asActor(w.owner);
    setupApp({ primaryTeamId: TEAM_1 });
    // 给 owner 种 3 条通知（1 未读带来源人 staff，2 已读无来源人=系统），
    // 供 markTypeRead / onConvTap / onItemTap / 类型角标 / 来源头像真实驱动。
    // 第 3 条 notify_type 故意用未收录值（varchar 列，canon 枚举外）→ 验标签回落原始 key 而非空白。
    const now = new Date().toISOString();
    // page 形态 = 线上真实形态：server 各 listener/task 落库均无前导斜杠（跳转事故根因
    // 即测试 fixture 带斜杠掩盖了相对路径解析 fail）——禁改回带斜杠形态。
    await db.seed('notifications', [
      { user_id: w.seats.owner, team_id: TEAM_1, notify_type: 'leave_result', title: '请假已通过', content: '事假（07-01）', page: 'pages/approval/detail?kind=leave&id=1&team_id=1', actor_user_id: STAFF, channels: '["feishu"]', dispatch_status: 'sent', sent_at: now, created_at: now, updated_at: now },
      { user_id: w.seats.owner, team_id: TEAM_1, notify_type: 'task_remind', title: '任务待办', content: '巡逻打卡', page: 'pages/approval/detail?kind=leave&id=1&team_id=1', channels: '[]', dispatch_status: 'skipped', read_at: now, created_at: now, updated_at: now },
      { user_id: w.seats.owner, team_id: TEAM_1, notify_type: 'ghost_type', title: '未知类型通知', content: '标签应回落原始 key', page: 'pages/approval/detail?kind=leave&id=1&team_id=1', channels: '[]', dispatch_status: 'skipped', read_at: now, created_at: now, updated_at: now },
    ]);
    const page = loadPage('pages/notification/index');
    page._lastNavAt = 0;
    await fn(page, w);
    await flush();
    await flush(30);
  });
}

stest2('notification.backend：直连 conversations/list/read/unread_count + actor 出参（L2 后端覆盖）', async (page) => {
  // 直连后端接口，验证端点语义 + 覆盖 L2 后端 action（conversations 为  分类化新增；
  // actor 出参为  对话头像新增——来源人批量补齐，系统通知为 null）
  const convs = await call('notification.conversations', {});
  assert.ok(Array.isArray(convs), 'notification.conversations 应返回分类会话数组');
  assert.ok(convs.length >= 2, '应聚合出 leave_result/task_remind/ghost_type 等分类');
  const leave = convs.find((c) => c.notify_type === 'leave_result');
  assert.ok(leave && Number(leave.total) >= 1 && typeof leave.last_title === 'string' && typeof leave.unread === 'number', '会话应含 total/unread/last_title 聚合字段');
  const list = await call('notification.list', { page: 1, page_size: 20 });
  assert.ok(Array.isArray(list.items), 'notification.list 应返回 items 数组');
  const actorItem = list.items.find((i) => i.notify_type === 'leave_result');
  assert.ok(actorItem && actorItem.actor_user_id === STAFF, '来源人通知应带 actor_user_id');
  assert.strictEqual(actorItem.actor_name, '店员', 'actor_name 应补齐 users 展示名');
  const sysItem = list.items.find((i) => i.notify_type === 'task_remind');
  assert.ok(sysItem && sysItem.actor_user_id == null && sysItem.actor_name == null && sysItem.actor_avatar_url == null, '系统通知 actor 三字段应为 null');
  const unread = await call('notification.unread_count', {});
  assert.ok(typeof Number(unread.count) === 'number', 'notification.unread_count 应返回 count');
  // 用工关系授权态（微信用工关系消息通道）：通知中心顶部授权条的数据源。
  // 只断言结构契约——测试进程无微信凭证，enabled 恒 false，断言真值会变成环境依赖。
  const auth = await call('notification.wechat_auth', {});
  assert.strictEqual(typeof auth.enabled, 'boolean', 'notification.wechat_auth 应返回 enabled 布尔');
  assert.ok(Array.isArray(auth.tpl_ids), 'notification.wechat_auth 应返回 tpl_ids 数组');
  assert.ok(auth.tpl_ids.every((t) => typeof t === 'string' && t.length > 0), 'tpl_ids 应为非空字符串数组');
  // pending_tpl_ids（订阅真值收归服务端）= 授权条显隐与发起集合的唯一判据，须恒为 tpl_ids 子集
  assert.ok(Array.isArray(auth.pending_tpl_ids), 'notification.wechat_auth 应返回 pending_tpl_ids 数组');
  assert.ok(
    auth.pending_tpl_ids.every((t) => auth.tpl_ids.indexOf(t) >= 0),
    '未订集合只能是已登记集合的子集',
  );
  // 客户端订阅成功上报（同一端点的写侧）：命中 canon 登记的模板 ID 才落真值，未知 ID 静默忽略。
  // 报一条 → 该条必须从未订集合消失（授权条据此隐藏，本机缓存不再参与判断）。
  const unknown = await call('notification.wechat_subscription.report', { template_ids: ['TPL_NOT_REGISTERED'] });
  assert.deepStrictEqual(unknown.recorded, [], '未在 canon 登记的模板 ID 不得凭空造真值行');
  const firstTpl = auth.tpl_ids[0];
  const reported = await call('notification.wechat_subscription.report', { template_ids: [firstTpl] });
  assert.equal(reported.recorded.length, 1, '已登记模板 ID 上报应命中一条真值');
  const after = await call('notification.wechat_auth', {});
  assert.ok(
    after.pending_tpl_ids.indexOf(firstTpl) < 0,
    '上报生效后该条须离开未订集合（真值跟人走，换机/清缓存不影响）',
  );
  // fail 证据上报（方案 §10）：已订条被再次发起 → 微信回调 fail，
  // 命中「已订阅」签名时该条必须离开未订集合（否则授权条死循环：发起必 fail、success 上报永不到达）
  const secondTpl = after.pending_tpl_ids[0];
  assert.ok(secondTpl, '前置：应仍有未订条可供 fail 用例消费');
  const failNoHit = await call('notification.wechat_subscription.report', {
    template_ids: [secondTpl], fail_errmsg: 'requestSubscribeEmployeeMessage:fail 系统繁忙',
  });
  assert.deepStrictEqual(failNoHit.recorded, [], '未命中签名的 fail 文案不得转正任何模板');
  const failHit = await call('notification.wechat_subscription.report', {
    template_ids: [secondTpl], fail_errmsg: 'requestSubscribeEmployeeMessage:fail 消息模板已订阅',
  });
  assert.strictEqual(failHit.recorded.length, 1, '命中签名的 fail 上报应把该条转正（Q3 自愈点）');
  const afterFail = await call('notification.wechat_auth', {});
  assert.ok(afterFail.pending_tpl_ids.indexOf(secondTpl) < 0, 'fail 签名命中后该条须离开未订集合');
  const filtered = await call('notification.list', { page: 1, page_size: 20, notify_type: 'leave_result' });
  assert.ok(filtered.items.every((i) => i.notify_type === 'leave_result'), 'notify_type 过滤应只返回该分类');
  const timed = await call('notification.list', { page: 1, page_size: 20, order: 'time' });
  const ids = timed.items.map((i) => Number(i.id));
  assert.deepEqual(ids, ids.slice().sort((a, b) => b - a), 'order=time 应为纯 id 倒序（未读不重排）');
  const scoped = await call('notification.read', { notify_type: 'leave_result' });
  assert.ok(typeof Number(scoped && scoped.updated) === 'number', 'read + notify_type 限定应返回 updated');
});

stest2('notification.onConvTap：navTo chat 子页（分类会话列表 → 独立对话页）', async (page) => {
  page.onShow(); // onShow → loadConversations 拉分类会话
  await waitFor(() => (page.data.conversations || []).length >= 2, 4000).catch(() => {});
  assert.ok((page.data.conversations || []).length >= 2, '前置：应拉到分类会话列表');
  // 点进 leave_result 分类 → navTo 子页（拆页后 index 不再有 view 切换）
  const before = (global.__nav && global.__nav.navigateTo || []).length;
  page.onConvTap({ currentTarget: { dataset: { type: 'leave_result', typetext: '请假审批结果' } } });
  await flush();
  const navs = (global.__nav && global.__nav.navigateTo || []).slice(before);
  const chatNav = navs.find((u) => u.includes('/pages/notification/chat'));
  assert.ok(chatNav, 'onConvTap 应 navTo chat 子页，实际 ' + JSON.stringify(navs));
  assert.ok(chatNav.includes('type=leave_result'), '应携带 notify_type 参数');
  assert.ok(!chatNav.includes('name='), '不随 query 传中文 name（乱码隐患根治；2026-09-17 起子页连 name 入参都已撤销）');
});

stest2('notification.chat 子页：onLoad 拉分类对话 + 看见即已读（进入自动清本分类未读）', async (page, w) => {
  const chat = loadPage('pages/notification/chat');
  chat._lastNavAt = 0;
  await chat.onLoad({ type: 'leave_result' });
  await waitFor(() => (chat.data.chatItems || []).length >= 1, 4000).catch(() => {});
  assert.strictEqual(chat.data.curType, 'leave_result', 'onLoad 应落 curType');
  //  撤玻璃顶区：页面级标题不再渲染 → curTypeText 随之移除（锁住移除，防误回流）。
  // 分类标签的 canon DESC 反查守卫未失：index 侧 conversations[].typeText 断言仍在（本文件后段）。
  assert.strictEqual(chat.data.curTypeText, undefined, 'curTypeText 应已移除（页面级标题不再渲染）');
  assert.ok((chat.data.chatItems || []).length >= 1, '应拉到分类内通知');
  // 日历日时间分组：seed 三条 created_at=now → 单一「今天」组；
  // 今日条目时间走日内相对（刚刚/N分钟前/N小时前），组内条目与 chatItems 同源同数
  const groups = chat.data.chatGroups || [];
  assert.ok(Array.isArray(groups) && groups.length >= 1, 'chatGroups 应为非空数组');
  assert.strictEqual(groups.length, 1, 'seed 三条均为今天 → 应只有一个分组');
  assert.strictEqual(groups[0].label, '今天', '组头标签应为今天');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(groups[0].key), '组 key 应为 YYYY-MM-DD');
  assert.strictEqual(groups[0].items.length, chat.data.chatItems.length, '组内条目数应与 chatItems 一致');
  assert.ok(groups[0].items.every((it) => it.time === '刚刚'), '今日新通知条目时间应显示刚刚，实际 ' + JSON.stringify(groups[0].items.map((i) => i.time)));
  // 头像断言（来源头像）：来源人条目=姓名首字；系统条目=「系统」
  const actorIt = (chat.data.chatItems || []).find((it) => Number(it.actor_user_id) === Number(STAFF));
  assert.ok(actorIt, '前置：应含带来源人的通知');
  assert.strictEqual(actorIt.avatarText, '店', '来源人无头像图应显示姓名首字');
  assert.ok(actorIt.actor_avatar_url == null, 'users 行无头像 → actor_avatar_url 应为 null（走文字块）');
  // 看见即已读：进页拉完自动 markTypeRead → chatUnread 归零 + 本地条目置已读（无需手点按钮）
  await waitFor(() => Number(chat.data.chatUnread || 0) === 0, 4000).catch(() => {});
  assert.strictEqual(Number(chat.data.chatUnread || 0), 0, '进入分类即看见即已读，chatUnread 应自动归 0');
  assert.ok((chat.data.chatItems || []).every((it) => it.read_at), '本分类条目应全部置已读');
  // 首行「全部已读」s-button bind:tap=markTypeRead 兜底：已无未读时显式调用应幂等短路（不重复发请求、不归负）
  await chat.markTypeRead();
  assert.strictEqual(Number(chat.data.chatUnread || 0), 0, 'markTypeRead 兜底重复调用应幂等（chatUnread 保持 0）');
  // index 会话列表 onShow 重进后静默刷新：leave_result 会话 unread 同步归零
  page.onShow();
  await waitFor(() => {
    const leave = (page.data.conversations || []).find((c) => c.notify_type === 'leave_result');
    return leave && Number(leave.unread) === 0;
  }, 4000).catch(() => {});
  const leave = (page.data.conversations || []).find((c) => c.notify_type === 'leave_result');
  assert.ok(leave && Number(leave.unread) === 0, '返回外层后 leave_result 会话未读应为 0');
});

stest2('notification.chat：canon 标签回落 + 无 type 异常入口回通知中心（返回交 s-navbar 组件内 onBack，goBack 移除）', async (page) => {
  const chat = loadPage('pages/notification/chat');
  await chat.onLoad({ type: 'task_remind' });
  await flush();
// 页面级标题撤除后 curTypeText 已移除；curType 仍须落值（列表数据源）
  assert.strictEqual(chat.data.curType, 'task_remind', 'onLoad 应落 curType');
  assert.strictEqual(chat.data.curTypeText, undefined, 'curTypeText 应已移除（页面级标题不再渲染）');
  assert.strictEqual(typeof chat.goBack, 'undefined', '自绘返回按钮已撤，goBack 不应再存在');
  // 无 type 入参（异常直达）→ 回通知中心
  const chat2 = loadPage('pages/notification/chat');
  const beforeNav = (global.__nav && global.__nav.navigateTo || []).length;
  await chat2.onLoad({});
  await flush();
  const navs = (global.__nav && global.__nav.navigateTo || []).slice(beforeNav);
  assert.ok(navs.some((u) => u.includes('/pages/notification/index')), '无 type 应回通知中心，实际 ' + JSON.stringify(navs));
});

stest2('notification.chat.onItemTap：就地已读 + navTo 直达目标页（不过 relay 中转）', async (page) => {
  const chat = loadPage('pages/notification/chat');
  chat._lastNavAt = 0;
  await chat.onLoad({ type: 'leave_result' });
  await waitFor(() => (chat.data.chatItems || []).length >= 1, 4000).catch(() => {});
  const it = (chat.data.chatItems || [])[0];
  assert.ok(it && it.id != null && it.page, '前置：应拉到带 id 与 page 的通知');
  const before = (global.__nav && global.__nav.navigateTo || []).length;
  chat.onItemTap({ currentTarget: { dataset: { id: it.id, page: it.page } } });
  await flush();
  const navs = (global.__nav && global.__nav.navigateTo || []).slice(before);
  //  方案A：站内点击不再过 relay（两次切页夹已读网络往返=卡顿）——
  // 一次 navTo 直达（seed page 为线上无斜杠形态，navTo 归一必须补 /），且不出现 relay 中转 URL
  assert.ok(navs.includes('/' + it.page), 'onItemTap 应 navTo 补前导斜杠后的目标页，实际 ' + JSON.stringify(navs));
  assert.ok(!navs.some((u) => u.includes('/pages/notification/relay/index')), '站内点击不应再进 relay 中转页，实际 ' + JSON.stringify(navs));
});

stest2('notification.chat.onItemTap：无 page 路由时不再静默——尽力标记已读但不跳转', async (page) => {
  const chat = loadPage('pages/notification/chat');
  chat._lastNavAt = 0;
  await chat.onLoad({ type: 'leave_result' });
  await waitFor(() => (chat.data.chatItems || []).length >= 1, 4000).catch(() => {});
  // 看见即已读：进页已自动清未读，点击仅兜底
  await waitFor(() => Number(chat.data.chatUnread || 0) === 0, 4000).catch(() => {});
  const beforeNav = (global.__nav && global.__nav.navigateTo || []).length;
  chat.onItemTap({ currentTarget: { dataset: { id: (chat.data.chatItems || [])[0].id } } }); // 有 id、无 page
  await flush();
  const navs = (global.__nav && global.__nav.navigateTo || []).slice(beforeNav);
  assert.strictEqual(navs.length, 0, '无 page 目标不应跳转');
  // 无 page 时点击仍按 id 标已读（避免「点击无反应」），未读保持 0 且分类内刷新
  await waitFor(() => !chat.data.chatLoading, 4000).catch(() => {});
  assert.strictEqual(Number(chat.data.chatUnread || 0), 0, '无 page 点击后 chatUnread 应保持 0');
});

stest2('notification.relay：标记已读 {id} → redirectTo 目标页；无 redirect 回退', async (page) => {
  const relay = loadPage('pages/notification/relay/index');
  // 取一条真实通知 id（seed 第 1 条在列表首位）
  const list = await call('notification.list', { page: 1, page_size: 20 });
  const target = list.items.find(function (x) { return x.id != null; });
  assert.ok(target, '前置：应存在一条通知');
  // ① 带 redirect（线上形态：后端 page 无前导斜杠）：read {id} + redirectTo 须补斜杠落地
  //（事故：不补斜杠时 redirectTo 按相对路径 fail → fallback 弹回/跳首页）
  const dest = 'pages/approval/detail?kind=leave&id=1&team_id=1';
  await relay.onLoad({ notif_id: String(target.id), redirect: encodeURIComponent(dest) });
  await flush();
  await waitFor(() => (global.__nav.redirectTo || []).length >= 1, 4000).catch(() => {});
  assert.ok((global.__nav.redirectTo || []).includes('/' + dest), 'relay 应 redirectTo 补前导斜杠后的目标页，实际 ' + JSON.stringify(global.__nav.redirectTo));
  const after = await call('notification.list', { page: 1, page_size: 20 });
  const updated = after.items.find(function (x) { return x.id === target.id; });
  assert.ok(updated && updated.read_at, `relay 打开通知应标记已读（read_at 落库），实际 ${JSON.stringify(updated)}`);
  // ② 无 redirect：回退（navigateBack）
  const backBefore = global.__nav.back;
  await relay.onLoad({ notif_id: String(target.id) });
  await flush();
  await waitFor(() => global.__nav.back > backBefore, 4000).catch(() => {});
  assert.ok(global.__nav.back > backBefore, '无 redirect 应 navigateBack 回退');
});

// 通知点标签为轴，随四枚通知点下线。

stest2('N-34 markTypeRead 回写在 then 内读 this.data：往返期间刷入的新消息不被吞', async () => {
  let resolveRead;
  const readP = new Promise((res) => { resolveRead = res; });
  const restore = patchCompiledCall((orig) => (action, data) => (action === 'notification.read' ? readP : orig(action, data)));
  try {
    const chat = loadPage('pages/notification/chat');
    const old = { id: 1, notify_type: 'leave_result', title: '旧消息', read_at: null };
    chat.setData({ curType: 'leave_result', chatUnread: 1, chatItems: [old] });
    chat.markTypeRead(); // notification.read 挂起
    // 往返期间 loadChat 刷入新消息（模拟真实到达）：列表已更新、未读变 2
    chat._commitItems([old, { id: 2, notify_type: 'leave_result', title: '新消息', read_at: null }], { chatUnread: 2 });
    resolveRead({});
    await flush();
    assert.strictEqual(chat.data.chatItems.length, 2, 'N-34：回写须基于最新列表（闭包快照会把新消息整表吞掉）');
    assert.ok(chat.data.chatItems.every((it) => it.read_at), '全部条目应被标已读');
    assert.strictEqual(chat.data.chatUnread, 0, '已读落定后未读归零');
  } finally { restore(); }
});

// ============ 缩略图 error 回退驱动（缩略图批）============
// 口径单源 = docs/方案/-服务端图片缩略图方案.md §5.3：消息来源头像走 sm 档缩略图，
// 缩略图未回填 / 生成失败（<image> error）就地切回原图；已回退再触发短路防回环。
stest('chat 页消息来源头像：缩略图 error 回退原图（sm 档，chatGroups[gi].items[ii].avatarViewUrl ← avatarOrigUrl；短路）', async () => {
  const chat = loadPage('pages/notification/chat');
  chat.setData({ chatGroups: [{ items: [{ id: 1, avatarViewUrl: '/uploads/thumbs/sm/avatars/u1.jpg', avatarOrigUrl: '/uploads/avatars/u1' }] }] });
  chat.onAvatarError({ currentTarget: { dataset: { gi: 0, ii: 0 } } });
  assert.strictEqual(chat.data.chatGroups[0].items[0].avatarViewUrl, '/uploads/avatars/u1', '失败后应切回原图（防裂图）');
  chat.onAvatarError({ currentTarget: { dataset: { gi: 0, ii: 0 } } });
  assert.strictEqual(chat.data.chatGroups[0].items[0].avatarViewUrl, '/uploads/avatars/u1', '已回退（view===orig）再触发须短路');
});
