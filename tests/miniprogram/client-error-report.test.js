// 前端错误上报：client.error.report → error_log（source=client, kind=js）
// 覆盖：公开 action（未登录可上报）+ 批量落库；node_ratchet 显式 call 覆盖（ARCH-19）
const test = require('node:test');
const assert = require('node:assert');
const { call, resetDb, seedWorld, withLock } = require('./harness');

test('client.error.report：未登录批量上报落 error_log（source=client, kind=js）', async () => {
  await withLock(async () => {
    const db = await resetDb();
    // 不登录（公开 action）：直接 call 上报批量前端错误
    const r = await call('client.error.report', {
      batch: [
        { source: 'mp', type: 'error', message: 'e1', stack: 's1', page: 'pages/index' },
        { source: 'web', type: 'unhandledrejection', message: 'e2', stack: 's2', page: '/reports' },
      ],
    });
    assert.strictEqual(r.received, 2);
    const logs = (await db.all('test_error_log'));
    assert.strictEqual(logs.length, 2);
    assert.ok(logs.every((l) => l.source === 'client' && l.kind === 'js'));
    const mp = logs.find((l) => l.client_source === 'mp');
    const web = logs.find((l) => l.client_source === 'web');
    assert.strictEqual(mp.client_type, 'error');
    assert.strictEqual(web.client_type, 'unhandledrejection');
    assert.strictEqual(web.page, '/reports');
  });
});

test('admin.errorLogList：owner 可查错误日志（含上一条上报记录）；非 owner 403', async () => {
  await withLock(async () => {
    const db = await resetDb();
    const w = await seedWorld(db);
    // 先上报一条前端错误作为数据
    await call('client.error.report', { source: 'mp', type: 'error', message: 'e1', page: 'pages/index' });
    // owner 查询（老板专属 backup.manage）
    const res = await call('admin.errorLogList', { page: 1, page_size: 20 }, w.owner);
    assert.ok(Array.isArray(res.logs), 'owner 应能查到错误日志');
    assert.ok(res.logs.some((l) => l.source === 'client' && l.kind === 'js'), '应包含刚上报的前端错误');
    // 店员 → 403
    await assert.rejects(() => call('admin.errorLogList', {}, w.staff), (e) => e.code === 403);
  });
});

// 长度边界（Bug 修复 · ER_DATA_TOO_LONG）：列已升 LONGTEXT，
// 真实 MP 调用栈常 >255 字符；controller 按 MAX_STACK=2000 / MAX_MESSAGE=500 截断入库。
// 旧基线 varchar(255) 必爆 ER_DATA_TOO_LONG；现 LONGTEXT 应整批成功。
const longStack = 'Error: request:fail\n    at fail (http://127.0.0.1:46507/appservice/getmainpackagebundle.js?t=wechat&s=&v=7ce701294f47a785237d6b043c596e12:3461:17)\n    at Object.fail (http://127.0.0.1:46507/__dev__/WASubContext.js?t=wechat&v=3.17.0:1:143806)\n    at Object.fail (http://127.0.0.1:46507/__dev__/WASubContext.js?t=wechat&v=3.17.0:1:144079)\n    at forEach.h.<computed> [as fail] (http://127.0.0.1:46507/__dev__/WAServiceMainContext.js?t=wechat&v=3.17.0:1:1614805)\n    at Function.<anonymous> (http://127.0.0.1:46507/__dev__/WAServiceMainContext.js?t=wechat&v=3.17.0:1:1354686)\n    at p (http://127.0.0.1:46507/__dev__/WAServiceMainContext.js?t=wechat&v=3.17.0:1:176435)\n    at http://127.0.0.1:46507/__dev__/WAServiceMainContext.js?t=wechat&v=3.17.0:1:176878\n    at http://127.0.0.1:46507/__dev__/WAServiceMainContext.js?t=wechat&v=3.17.0:1:831435\n    at http://127.0.0.1:46507/__dev__/WAServiceMainContext.js?t=wechat&v=3.17.0:1:831597\n    at Array.forEach (<anonymous>)';
const longMessage = 'x'.repeat(600); // > MAX_MESSAGE(500)，会被 controller 截断到 500

test('client.error.report：stack >255 字符 + message >255 字符不爆 ER_DATA_TOO_LONG（LONGTEXT 修复回归）', async () => {
  await withLock(async () => {
    const db = await resetDb();
    assert.ok(longStack.length > 255, `测试前置：longStack 应 >255 字符，实际 ${longStack.length}`);
    assert.ok(longMessage.length > 255, `测试前置：longMessage 应 >255 字符，实际 ${longMessage.length}`);
    const r = await call('client.error.report', {
      source: 'mp', type: 'unhandledrejection', message: longMessage, stack: longStack, page: 'pages/workbench/workbench',
    });
    assert.strictEqual(r.received, 1);
    const logs = (await db.all('test_error_log'));
    assert.strictEqual(logs.length, 1);
    // 落库的 stack 应完整（≤ MAX_STACK=2000）
    const row = logs[0];
    assert.ok(row.stack && row.stack.length > 255, `LONGTEXT 应保留 >255 字符 stack，实际 ${row.stack?.length}`);
    assert.strictEqual(row.stack, longStack, 'LONGTEXT 列应保留完整 stack');
    // controller 按 MAX_MESSAGE=500 截断 message
    assert.strictEqual(row.message.length, 500, 'message 应被 controller 截断到 500');
  });
});
