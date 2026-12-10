// 用户故事 E2E · 域「后台管理 API」（后台扫码会话登录 + 全量导出备份 + 权限面）。
//
// 一条用户故事 = 一条跨角色步骤链（flow-runner.runFlow）。
// 后端口径（新后端 server/app/controllers/AdminController.ts）：
//     admin.loginQr（公开）→ 小程序 auth.confirmLoginQr（owner 确认）→ admin.checkLoginQr（领取 token）。
//   - admin.me 需登录（openid）→ { user, teams, permissions }。
//   - admin.backupList / admin.exportAll / admin.importData 均需 backup.manage（默认仅 owner）。
//   - admin.logout → { ok: true }。
const { OWNER, STAFF } = require('./fixtures/ids');
const { runFlow } = require('./flow-runner');
const { call } = require('./harness');
const assert = require('node:assert');

// ---------- ① 后台登录：扫码闭环（loginQr → confirmLoginQr → checkLoginQr 领取 token + 全量权限） ----------
runFlow('后台登录：扫码生成 → 老板确认 → 领取会话 token + user/teams/permissions', [
  {
    role: 'owner',
    act: async (ctx) => {
      const r = await call('admin.loginQr', { device_id: 'dev-001' });
      ctx.qrCode = r.code;
      return r;
    },
    assert(db, r) {
      assert.match(r.code, /^[A-Z2-9]{8}$/, '应返回 8 位登录码');
      assert.ok(r.qr_text, '应返回二维码文本');
    },
  },
  {
    role: 'owner',
    act: async (ctx) => call('auth.confirmLoginQr', { code: ctx.qrCode }),
    assert(db, r) {
      assert.strictEqual(r.ok, true, 'owner 应确认登录码');
    },
  },
  {
    role: 'owner',
    act: async (ctx) => call('admin.checkLoginQr', { code: ctx.qrCode, device_id: 'dev-001' }),
    assert(db, r) {
      assert.strictEqual(r.status, 'ok', '确认后应领取 token');
      assert.ok(r.token, '应返回会话 token');
      assert.strictEqual(r.user.nickname, '老板', 'user 应取老板昵称');
      assert.ok(Array.isArray(r.teams), '应返回可见店铺列表');
      assert.ok(r.permissions.includes('backup.manage'), 'owner 权限应含 backup.manage');
      assert.ok(r.permissions.includes('task.manage'), 'owner 权限应含 task.manage（原 schedule.manage，2026-11-04 改名）');
    },
  },
]);

// ---------- ② 备份与导出：owner 查备份记录 + 全量导出业务集合 ----------
runFlow('备份与导出：老板查备份记录 → 全量导出业务集合', [
  {
    role: 'owner',
    act: async () => call('admin.backupList', { page: 1, page_size: 10 }),
    assert(db, r) {
      assert.ok(Array.isArray(r.backups), 'backupList 应返回备份数组');
      assert.strictEqual(typeof r.total, 'number', '应返回 total 计数');
      assert.strictEqual(r.page, 1, '应回显 page');
    },
  },
  {
    role: 'owner',
    act: async () => call('admin.exportAll'),
    assert(db, r) {
      assert.ok(r.collections && typeof r.collections === 'object', 'exportAll 应返回 collections 对象');
      assert.ok(r.generated_at, '应返回 generated_at');
      // 至少包含核心业务集合（导出白名单派生自 canon collections 标记）
      assert.ok(Array.isArray(r.collections.teams), '应含 teams 集合');
      assert.ok(Array.isArray(r.collections.tasks ?? r.collections.task_instances), '应含任务集合');
    },
  },
]);

runFlow('后台权限隔离：店员导出 → 403；直登 action 已移除；店员扫码确认 → 放行（RBAC 收敛）', [
  {
    role: 'staff',
    act: async () => {
      try { await call('admin.exportAll'); return { threw: false }; }
      catch (e) { return { threw: true, code: e.code }; }
    },
    assert(db, r) {
      assert.strictEqual(r.threw, true, '店员全量导出应被拒');
      assert.strictEqual(r.code, 403, '无 backup.manage 应 403');
    },
  },
  {
    role: 'staff',
    act: async () => {
      try { await call('admin.login', { username: 'staff', password: 'x' }); return { threw: false, code: 0 }; }
      catch (e) { return { threw: true, code: e.code }; }
    },
    assert(db, r) {
      assert.strictEqual(r.threw, true, 'admin.login 直登应不可达');
      assert.strictEqual(r.code, 404, 'admin.login 未在新端注册，应 404（与旧端「路由表无注册」同义）');
    },
  },
  {
    role: 'staff',
    async seed(db) {
      // 预置一个 pending 登录码，让「店员确认」走到权限判定（否则码不存在先 400）
      await db.seed('test_admin_login_qrs', [
        { id: 12201, code: 'ABC12345', status: 'pending', expires_at: '2999-12-31T23:59:59+08:00', device_id: 'dev-003', user_id: null, created_at: '2026-08-26T10:00:00+08:00' },
      ]);
    },
    act: async () => {
      try { await call('auth.confirmLoginQr', { code: 'ABC12345' }); return { threw: false }; }
      catch (e) { return { threw: true, code: e.code }; }
    },
    assert(db, r) {
      // 阶段 2 口径（2026-11-07 身份域归一后）：确认资格按**登录分流**判，有 active 席位
      // 即租户身份 → 可确认登录码；进后台后能做什么由角色 RBAC 收敛（本 flow 上一步已证
      // 店员导出 403）。旧的「非老板一律 403」是 C 端/无身份口径，不再适用。
      assert.strictEqual(r.threw, false, '店员有席位＝租户身份，确认登录码应放行');
    },
  },
]);
