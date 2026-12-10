// 用户故事 E2E · 渲染级「用户操作全链路」：更多页（mine）——主题类注入 + 更新头像。
//
// 覆盖两个本轮改动点：
//   ① 主题修复：Page→Component 迁移后 behavior 的 onShow 被页面自身 onShow 覆盖，
//      data.themeClass 初始硬编码 '' → 深色主题失效（页面白、仅 tab-bar 黑）。修复后根节点 themeClass 必须非空。
//   ② 更新头像：mine 页头像卡新增「更新头像」按钮（button open-type=chooseAvatar），
//      onChooseAvatar 取临时路径 → uploadAvatar 上传云存储转 fileID → auth.login 落库 avatar_url。
//
// 半模拟边界：微信 chooseAvatar 不真弹，手动 dispatch 等价事件对象 { detail:{avatarUrl} } 驱动 onChooseAvatar。
const { MEMBER_1, OWNER, TEAM_1, TEAM_1_NAME } = require('./fixtures/ids');
const { runPageFlow } = require('./page-e2e-runner');
const { seedCanon, memberRecord } = require('./fixtures/canon-fixture');
const { asActor, getErrorToasts, waitFor, flush, stest } = require('./harness');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// ---------------------- ① 主题类注入修复 + ② 更新头像全链路 ----------------------
runPageFlow('更多页：主题类正确注入 + 更新头像（chooseAvatar→上传→落库）', [
  {
    // seedWorld 的 owner：active 成员 + 可见店，auth.me/auth.login 均可返回 user
    seed: async (db) => {
      // 直接建 owner 用户 + 成员 + 店铺（与 seedWorld 语义一致，避免跨 spec 依赖）
      await seedCanon(db, 'users', [{ id: OWNER, status: 'active', nickname: '老板', avatar_url: '' }]);
      await seedCanon(db, 'members', [memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: OWNER, role: 'owner', status: 'active' })]);
      await seedCanon(db, 'teams', [{ id: TEAM_1, name: TEAM_1_NAME, owner_id: OWNER, status: 'active', version: 1 }]);
      asActor(OWNER);
    },
    rel: 'pages/mine/mine',
    onLoad: {},
    onShow: true,
    assert: async (db, ctx, inst) => {
      // ① 主题修复：根节点 themeClass 必须非空（深色主题差异块靠它注入）
      assert.ok(inst.data.themeClass && inst.data.themeClass.startsWith('theme-'),
        '主题修复失败：themeClass 应非空并以 theme- 开头，实际=' + JSON.stringify(inst.data.themeClass));

      // 预设登录态（mine.onShow 已拉取，但此处显式确保有 user 可用于头像落库断言）
      const app = (typeof getApp === 'function' ? getApp() : null) || global.__app;
      app.globalData.user = { id: OWNER, nickname: '老板', avatar_url: '' };
      //   无 token 则 header 空 → 断言「须带 Bearer」红。真实登录链 auth.login 会写 storage。
      wx.setStorageSync('syt_token', 'mock-token');

      // ② 更新头像：模拟微信 chooseAvatar 回调（临时路径）
      inst.onChooseAvatar({ detail: { avatarUrl: '/tmp/avatar_mock.png' } });
      // 等 uploadFile.then → saveAvatar.then（call auth.login 落库，真实 MySQL 多次 round-trip）
      // 固定轮数 setImmediate 排不空 I/O 事件（曾挂 20s 超时），改用 waitFor 按谓词就绪（B3）
      await waitFor(() => {
        const u = (app.globalData.user && app.globalData.user.avatar_url) || '';
        return typeof u === 'string' && u.startsWith('/uploads/');
      }, 5000);
      await flush(100); // 留一轮兜底排空微任务（waitFor 就绪后还可能有 setData 回调未触发）

      // ⚠️ 鉴权盲区回归（线上 401 修复）：上传接口 middleware.auth() 已启用，
      //   上传请求 header 必须带 Bearer token——否则真机 401、头像更新显示失败
      //   （root cause：mine.ts 裸 wx.uploadFile 不带 header；photos 走 utils/upload.ts 带 token 故正常）。
      const up = global.__uploads || [];
      assert.ok(Array.isArray(up) && up.length >= 1, '应发生至少一次上传调用，实际=' + JSON.stringify(up));
      const authHeaders = up.map((u) => (u.header && u.header.Authorization) || '');
      assert.ok(authHeaders.some((h) => /^Bearer\s+\S+/.test(h)),
        '上传请求必须带 Bearer token（否则线上 /api/upload 401），实际 headers=' + JSON.stringify(up.map((u) => u.header)));
      assert.ok(up.some((u) => u.subDir === 'avatars'), '头像上传 subDir 应为 avatars，实际=' + JSON.stringify(up.map((u) => u.subDir)));

      const updated = (app.globalData.user && app.globalData.user.avatar_url) || '';
      assert.ok(updated.startsWith('/uploads/'), '头像应上传自建后端落相对路径，实际=' + JSON.stringify(updated));
      assert.ok((inst.data.user && inst.data.user.avatar_url || '').startsWith('/uploads/'),
        'mine 页 data.user 头像应同步更新为相对路径');

      // 无异常 toast（更新失败会被错误守卫捕获）
      const errs = getErrorToasts();
      assert.ok(!errs.some((t) => /失败/.test(t)), '更新头像不应产生失败 toast，实际=' + JSON.stringify(errs));
    },
  },
]);

// ---------------------- ③ R10 结构契约：整头像可点=更新 ----------------------
// 真机报障「点更新小胶囊没反应」（iPhone 从未触发、安卓多次才中一次）——32rpx 高入口热区过小，
// 修形态=微信官方「我的」页同款：s-avatar 放进 chooseAvatar 按钮 slot，胶囊降级为 pointer-events:none 角标。
// 本用例钉死结构，禁回退成「头像本体无交互、只有小胶囊可点」。
stest('mine：chooseAvatar 按钮必须包住 s-avatar（整头像即热区），「更新」角标不得是可点控件', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../miniprogram/pages/mine/mine.wxml'), 'utf8');
  const m = src.match(/<button[^>]*open-type="chooseAvatar"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(m, 'mine.wxml 应有 open-type="chooseAvatar" 的按钮');
  assert.ok(/<s-avatar/.test(m[1]),
    's-avatar 应包在 chooseAvatar 按钮内（点头像任意处=弹官方选择器），实际按钮内容=' + JSON.stringify(m[1].trim()));
  assert.ok(!/<button[^>]*avatar-edit-badge/.test(src),
    '「更新」角标必须是 view（pointer-events:none 穿透），不得保留第二个独立可点小控件');
});
