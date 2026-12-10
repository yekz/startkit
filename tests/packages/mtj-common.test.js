'use strict';
// @app/common 共享包单测（node:test）
// 覆盖两类：① 入口导出成员（fmt / logger / error-map.isUnauthorized·normalize / 缩略图派生）
//           ② 包内保留、未从入口导出的模块直测（events 内部模块、error-map.describeError）
// 入口导出面本身的一致性（index.js ↔ index.mjs ↔ index.d.ts 逐名相等）与「导出↔消费」对账
// 由 tests/test_common_export_surface.py 常驻门禁承担，不在本文件重复。
const test = require('node:test');
const assert = require('node:assert');
const { east8Today, daysUntil, pad, formatDate } = require('../../packages/common');

// ---------- fmt ----------
test('fmt: east8Today 返回当天 YYYY-MM-DD', () => {
  const d = east8Today();
  assert.match(d, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(d, new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10));
});

test('fmt: daysUntil 东八区语义（今天=0，明天=1，昨天=-1）', () => {
  const today = east8Today();
  assert.equal(daysUntil(today), 0);
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const tomorrow = new Date(d.getTime() + 86400000).toISOString().slice(0, 10);
  const yesterday = new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
  assert.equal(daysUntil(tomorrow), 1);
  assert.equal(daysUntil(yesterday), -1);
  assert.equal(daysUntil(''), null);
  assert.equal(daysUntil(null), null);
  assert.equal(daysUntil(undefined), null);
});

test('fmt: pad 补零', () => {
  assert.equal(pad(3), '03');
  assert.equal(pad(13), '13');
  assert.equal(pad(0), '00');
});

test('fmt: formatDate 截取 ISO 前 10 位', () => {
  assert.equal(formatDate('2026-08-26T10:00:00+08:00'), '2026-08-26');
  assert.equal(formatDate(''), '');
  assert.equal(formatDate(null), '');
});

// ---------- logger ----------
test('logger: 分级过滤（minLevel 默认 info，debug 不输出）', () => {
  const calls = [];
  const orig = console.debug;
  console.debug = (...a) => calls.push(['debug', ...a]);
  try {
    const l = require('../../packages/common').createLogger('t');
    l.debug('d');
    assert.equal(calls.length, 0);
  } finally {
    console.debug = orig;
  }
});

test('logger: error 级触发 report hook', () => {
  const reported = [];
  const l = require('../../packages/common').createLogger('t', { report: (lv, msg, meta) => reported.push([lv, msg, meta]) });
  l.error('boom', { id: 1 });
  assert.deepEqual(reported, [['error', 'boom', { id: 1 }]]);
  l.warn('w');
  assert.equal(reported.length, 1); // warn 不触发上报
});

// ---------- error-map ----------
test('error-map: isUnauthorized 数字码严格判定', () => {
  const { isUnauthorized } = require('../../packages/common');
  assert.equal(isUnauthorized(401), true);
  assert.equal(isUnauthorized('401'), false); // 字符串 '401' 不等于数字 401
  assert.equal(isUnauthorized(403), false);
  assert.equal(isUnauthorized(undefined), false);
  assert.equal(isUnauthorized(null), false);
});

test('error-map: normalize code=0 / 非 0 分支', () => {
  const { normalize } = require('../../packages/common');
  const messages = { 0: '成功', 403: '无权限', 404: '不存在' };
  // code=0 → ok 分支，返回 data
  assert.deepEqual(normalize({ code: 0, data: { id: 1 } }, messages), { ok: true, data: { id: 1 } });
  // 非 0 → 错误分支；无 res.msg 时文案取 messages
  assert.deepEqual(normalize({ code: 403 }, messages), { ok: false, code: 403, msg: '无权限' });
  // 服务端特定 msg（res.msg）优先于 messages[code]
  assert.deepEqual(normalize({ code: 404, msg: '自定义' }, messages), { ok: false, code: 404, msg: '自定义' });
  // messages 缺失时取 fallback（res.msg）
  assert.deepEqual(normalize({ code: 500, msg: '服务端错误' }, null), { ok: false, code: 500, msg: '服务端错误' });
});

// ---------- events ----------
test('events: 模块导出 on/once/off/emit/createEventBus 均为函数', () => {
// 入口 index.js 按 6cb488a7 orphan pruning 有意不导出 events（无 CJS 消费方，
  //   index.mjs ESM 面保留），故本段直测内部 events.js 模块契约。
  const m = require('../../packages/common/events');
  assert.equal(typeof m.on, 'function');
  assert.equal(typeof m.once, 'function');
  assert.equal(typeof m.off, 'function');
  assert.equal(typeof m.emit, 'function');
  assert.equal(typeof m.createEventBus, 'function');
});

test('events: on/emit 同步调用且 emit 等待订阅者异步完成', async () => {
  const bus = require('../../packages/common/events').createEventBus();
  const order = [];
  bus.on('e', async () => {
    await new Promise((r) => setTimeout(r, 20));
    order.push('a');
  });
  await bus.emit('e', {});
  order.push('b');
  assert.deepEqual(order, ['a', 'b']); // emit await 订阅者 → 'a' 先于 'b'
});

test('events: once 只触发一次', async () => {
  const bus = require('../../packages/common/events').createEventBus();
  let n = 0;
  bus.once('e', () => { n++; });
  await bus.emit('e', {});
  await bus.emit('e', {});
  assert.equal(n, 1);
});

test('events: 订阅者抛错被隔离且不影响后续订阅者', async () => {
  const bus = require('../../packages/common/events').createEventBus();
  const order = [];
  const orig = console.error;
  console.error = () => {};
  try {
    bus.on('e', async () => { throw new Error('boom'); });
    bus.on('e', async () => { order.push('second'); });
    await bus.emit('e', {}); // 不应抛错
    assert.deepEqual(order, ['second']);
  } finally {
    console.error = orig;
  }
});

test('events: off 注销后不再触发 / on 返回的 unsubscribe 可注销', async () => {
  const bus = require('../../packages/common/events').createEventBus();
  let n = 0;
  const fn = () => { n++; };
  bus.on('e', fn);
  bus.off('e', fn);
  await bus.emit('e', {});
  assert.equal(n, 0);

  let m = 0;
  const unsub = bus.on('e2', () => { m++; });
  await bus.emit('e2', {});
  unsub();
  await bus.emit('e2', {});
  assert.equal(m, 1);
});

test('events: emit 无订阅者不抛错', async () => {
  const bus = require('../../packages/common/events').createEventBus();
  await bus.emit('no-such', {}); // 不应抛错
});

// ---------- error-map ----------
test('error-map: describeError 服务端特定 msg（fallback）优先 / messages 兜底 / 未知错误', () => {
  const { describeError } = require('../../packages/common/error-map');
  const messages = { 0: '成功', 401: '未登录' };
  // 有 fallback（服务端特定 msg）→ 优先取 fallback，即使 code 命中 messages
  assert.equal(describeError(401, messages, '登录已过期'), '登录已过期');
  // code 未命中 messages 且有 fallback → 取 fallback
  assert.equal(describeError(999, messages, '兜底'), '兜底');
  // 无 fallback → 取 messages[code]
  assert.equal(describeError(401, messages, undefined), '未登录');
  // 无 fallback 且 code 未命中 messages → 未知错误
  assert.equal(describeError(999, messages, undefined), '未知错误');
  assert.equal(describeError(999, null, undefined), '未知错误');
});

// ---------- 缩略图 URL 派生（thumbRelPath / thumbUrl，方案 ） ----------
test('thumbRelPath: 基本派生（插档位段 + 发射格式统一 .webp）', () => {
  const { thumbRelPath } = require('../../packages/common');
  assert.equal(thumbRelPath('photos/x.jpg', 'sm'), 'thumbs/sm/photos/x.webp');
  assert.equal(thumbRelPath('photos/x.jpg', 'md'), 'thumbs/md/photos/x.webp');
  // 无扩展名存量头像同样补缩略扩展名
  assert.equal(thumbRelPath('avatars/u_12_169', 'sm'), 'thumbs/sm/avatars/u_12_169.webp');
  // 多级子目录保留结构；多重扩展名取最后一段
  assert.equal(thumbRelPath('kb/a/b.png', 'md'), 'thumbs/md/kb/a/b.webp');
  assert.equal(thumbRelPath('photos/a.b.webp', 'sm'), 'thumbs/sm/photos/a.b.webp');
});

test('thumbRelPath: fail-safe（已派生 / 带前缀 / 坏档位 / 空值 → 原样返回）', () => {
  const { thumbRelPath } = require('../../packages/common');
  // 已派生形态幂等返回，含存量 .jpg 缩略路径（两代并存期不得二次改写）
  assert.equal(thumbRelPath('thumbs/sm/photos/x.jpg', 'md'), 'thumbs/sm/photos/x.jpg');
  assert.equal(thumbRelPath('/uploads/photos/x.jpg', 'sm'), '/uploads/photos/x.jpg');
  assert.equal(thumbRelPath('photos/x.jpg', 'lg'), 'photos/x.jpg');
  assert.equal(thumbRelPath('', 'sm'), '');
  assert.equal(thumbRelPath(null, 'sm'), null);
});

test('thumbUrl: /uploads/ 形态派生', () => {
  const { thumbUrl } = require('../../packages/common');
  assert.equal(thumbUrl('/uploads/photos/x.jpg', 'sm'), '/uploads/thumbs/sm/photos/x.webp');
  assert.equal(thumbUrl('/uploads/avatars/u_1', 'md'), '/uploads/thumbs/md/avatars/u_1.webp');
});

test('thumbUrl: fail-safe（非 /uploads/ / 已派生 / 坏档位 / 空值 → 原样返回）', () => {
  const { thumbUrl } = require('../../packages/common');
  assert.equal(thumbUrl('https://cdn.example.com/avatars/x.jpg', 'sm'), 'https://cdn.example.com/avatars/x.jpg');
  assert.equal(thumbUrl('https://cdn.example.com/x.jpg', 'sm'), 'https://cdn.example.com/x.jpg');
  assert.equal(thumbUrl('wxfile://tmp_x.jpg', 'sm'), 'wxfile://tmp_x.jpg');
  assert.equal(thumbUrl('/uploads/thumbs/sm/photos/x.jpg', 'md'), '/uploads/thumbs/sm/photos/x.jpg');
  assert.equal(thumbUrl('/uploads/photos/x.jpg', 'xl'), '/uploads/photos/x.jpg');
  assert.equal(thumbUrl('', 'sm'), '');
  assert.equal(thumbUrl(null, 'md'), null);
});

test('error-map: isUnauthorized 数字码严格判定', () => {
  const { isUnauthorized } = require('../../packages/common');
  assert.equal(isUnauthorized(401), true);
  assert.equal(isUnauthorized('401'), false); // 字符串 '401' 不等于数字 401
  assert.equal(isUnauthorized(403), false);
  assert.equal(isUnauthorized(undefined), false);
  assert.equal(isUnauthorized(null), false);
});

test('error-map: normalize code=0 / 非 0 分支', () => {
  const { normalize } = require('../../packages/common');
  const messages = { 0: '成功', 403: '无权限', 404: '不存在' };
  // code=0 → ok 分支，返回 data
  assert.deepEqual(normalize({ code: 0, data: { id: 1 } }, messages), { ok: true, data: { id: 1 } });
  // 非 0 → 错误分支；无 res.msg 时文案取 messages
  assert.deepEqual(normalize({ code: 403 }, messages), { ok: false, code: 403, msg: '无权限' });
  // 服务端特定 msg（res.msg）优先于 messages[code]
  assert.deepEqual(normalize({ code: 404, msg: '自定义' }, messages), { ok: false, code: 404, msg: '自定义' });
  // messages 缺失时取 fallback（res.msg）
  assert.deepEqual(normalize({ code: 500, msg: '服务端错误' }, null), { ok: false, code: 500, msg: '服务端错误' });
});