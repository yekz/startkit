// 用户故事 E2E · 更新头像隐私兜底（报障批 Bug②）
// 线上现象：除客服1号外，所有人点头像（含「更新」角标）均无反应。
// 取证：nginx 当日零头像上传请求 + 全用户 avatar_url 无新值 → chooseavatar 回调从未触发。
// 机制：button open-type="chooseAvatar" 属微信隐私接口，用户未同意《用户隐私保护指引》
//   （或后台未声明「用户信息-头像」类目）时，原生选择器**静默不弹、零回调、零报错**
//   （社区多方实证；本仓此前无任何隐私处理代码）。客服1号能成功=其早前已同意过弹窗。
// 修法两件套（方案一）：① 后台配置隐私指引（老板侧）；② 代码侧兜底——
//   bind:tap 前置 wx.requirePrivacyAuthorize（未同意即弹官方隐私弹窗，同意后再点即正常）
//   + onChooseAvatar 空回调不再静默 return，改 fail-closed toast。
// 本用例钉死 ②：绑定点存在 + ensurePrivacy 真调 API + 空 detail 有提示。
const { MEMBER_1, OWNER, TEAM_1, TEAM_1_NAME } = require('./fixtures/ids');
const { runPageFlow } = require('./page-e2e-runner');
const { seedCanon, memberRecord } = require('./fixtures/canon-fixture');
const { asActor, getErrorToasts, stest } = require('./harness');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// ---------------------- ① 结构契约：chooseAvatar 按钮必须挂 bind:tap 隐私兜底 ----------------------
stest('mine.wxml：chooseAvatar 按钮必须同时绑 chooseavatar 与 tap（隐私静默拦截的唯一可感知入口）', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../miniprogram/pages/mine/mine.wxml'), 'utf8');
  const m = src.match(/<button[^>]*open-type="chooseAvatar"[^>]*>/);
  assert.ok(m, '应有 open-type="chooseAvatar" 按钮');
  assert.ok(/bind:?tap="ensurePrivacy"/.test(m[0]),
    'chooseAvatar 按钮必须 bind:tap="ensurePrivacy"（未同意隐私时 chooseavatar 永不回调，tap 是兜底弹窗唯一时机），实际=' + m[0]);
  assert.ok(/bind:?chooseavatar="onChooseAvatar"/.test(m[0]), 'chooseavatar 主链路绑定不得丢');
});

// ---------------------- ② 行为契约：ensurePrivacy 真调 wx.requirePrivacyAuthorize ----------------------
runPageFlow('mine：ensurePrivacy 点击即调 requirePrivacyAuthorize（已同意则静默放行）', [
  {
    seed: async (db) => {
      await seedCanon(db, 'users', [{ id: OWNER, status: 'active', nickname: '老板', avatar_url: '' }]);
      await seedCanon(db, 'members', [memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: OWNER, role: 'owner', status: 'active' })]);
      await seedCanon(db, 'teams', [{ id: TEAM_1, name: TEAM_1_NAME, owner_id: OWNER, status: 'active', version: 1 }]);
      asActor(OWNER);
    },
    rel: 'pages/mine/mine',
    onLoad: {},
    onShow: true,
    assert: async (db, ctx, inst) => {
      assert.strictEqual(typeof inst.ensurePrivacy, 'function', '页面须有 ensurePrivacy handler');
      global.__privacy = [];
      inst.ensurePrivacy();
      assert.ok((global.__privacy || []).length === 1,
        '点一次头像应恰好调一次 wx.requirePrivacyAuthorize，实际=' + JSON.stringify(global.__privacy));
    },
  },
]);

// ---------------------- ③ 行为契约：chooseavatar 空回调必须 fail-closed 提示 ----------------------
runPageFlow('mine：onChooseAvatar 拿到空 avatarUrl 不得静默（须 toast 可见反馈）', [
  {
    seed: async (db) => {
      await seedCanon(db, 'users', [{ id: OWNER, status: 'active', nickname: '老板', avatar_url: '' }]);
      await seedCanon(db, 'members', [memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: OWNER, role: 'owner', status: 'active' })]);
      await seedCanon(db, 'teams', [{ id: TEAM_1, name: TEAM_1_NAME, owner_id: OWNER, status: 'active', version: 1 }]);
      asActor(OWNER);
    },
    rel: 'pages/mine/mine',
    onLoad: {},
    onShow: true,
    // 本步预期就是 fail-closed toast——列入白名单防 runner 的「未预期错误 toast」守卫误拦
    expectToast: ['未获取到头像，请重试'],
    assert: async (db, ctx, inst) => {
      inst.onChooseAvatar({ detail: {} }); // 隐私拦截/取消等场景下 detail.avatarUrl 为空的等价事件
      const errs = getErrorToasts();
      assert.ok(errs.some((t) => String(t).includes('头像')),
        '空 avatarUrl 必须给「头像」相关失败提示（禁静默 return——线上无反应缺陷的放大器），实际 toasts=' + JSON.stringify(errs));
    },
  },
]);
