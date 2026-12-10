// 用工关系「待补报队列」= 本机只暂存待上报的模板 ID，**不参与订阅判据**（方案 E）
// ============ 根因（线上 P1） ============
// 旧实现把本机 storage 同时当「授权条显隐判据」与「发起入参集合」：一次记错（只看第一条的旧判据）
// 即「永不再发起 + 条永不消失」，且换机/清缓存全丢。订阅真值已收归服务端 wx_employee_subscriptions，
// 判据唯一来源 = notification.wechat_auth 的 pending_tpl_ids；本机这份只剩「上报没送达时下次再补」的队列职责。
// ============ 本例钉死的口径 ============
// ① 队列语义：入队合并去重、返回合并后全集（上报集合必须＝队列全集，否则 clearQueued 会无声丢掉旧条目）；
// ② 读侧兼容历史三形态（数组 / 逐条 map 取键 / 逗号整串切分），老设备升级后第一次进页面即自动补报，无需清缓存；
// ③ 判据换源的接线：发起集合只能来自服务端 pending_tpl_ids，本机队列只出现在「上报」调用点。
// 运行：node --test tests/miniprogram/wx-notify-subscription.test.js
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { compile, BUILD, stest } = require('./harness');

compile();

// 存储键是微信授权上报队列的本机暂存位，非数据库主键（主键 INTEGER 化闸口径外的字符串列）
const KEY = 'app_wx_notify_subscribed'; // fixture-allow: app_wx_notify_subscribed
const PAGE = path.resolve(__dirname, '../../miniprogram/pages/notification/index.ts');

function loadModule() {
  const fp = path.join(BUILD, 'utils/wx-notify-subscription.js');
  delete require.cache[require.resolve(fp)];
  return require(fp);
}

/** 就地替换 wx 存储 API 为内存实现，返回模块句柄、原始读位与还原函数。 */
function withStorage(seed) {
  const team = Object.assign({}, seed || {});
  const origGet = global.wx.getStorageSync;
  const origSet = global.wx.setStorageSync;
  const origRemove = global.wx.removeStorageSync;
  global.wx.getStorageSync = (k) => (k in team ? team[k] : '');
  global.wx.setStorageSync = (k, v) => { team[k] = JSON.parse(JSON.stringify(v)); };
  global.wx.removeStorageSync = (k) => { delete team[k]; };
  const mod = loadModule();
  return {
    mod,
    raw: () => team[KEY],
    restore() {
      global.wx.getStorageSync = origGet;
      global.wx.setStorageSync = origSet;
      global.wx.removeStorageSync = origRemove;
    },
  };
}

stest('queueAccepted：入队合并去重并返回全集（上报集合必须＝队列全集）', () => {
  const env = withStorage();
  try {
    assert.deepStrictEqual(env.mod.queueAccepted(['TPL_A', 'TPL_B', 'TPL_A']), ['TPL_A', 'TPL_B']);
    assert.deepStrictEqual(env.mod.takeQueued(), ['TPL_A', 'TPL_B']);
    // 第二次发起（补订阅新模板）不得覆盖旧条目——旧条目若未送达过，仍须随本次一起上报
    assert.deepStrictEqual(env.mod.queueAccepted(['TPL_B', 'TPL_C']), ['TPL_A', 'TPL_B', 'TPL_C']);
  } finally {
    env.restore();
  }
});

stest('空入队不写脏：undefined / 空集合时队列保持原样', () => {
  const env = withStorage();
  try {
    assert.deepStrictEqual(env.mod.queueAccepted([]), []);
    assert.strictEqual(env.raw(), undefined, '从未订阅过就不该凭空造存储位');
    assert.deepStrictEqual(env.mod.takeQueued(), []);
    assert.deepStrictEqual(env.mod.queueAccepted(null), []);
  } finally {
    env.restore();
  }
});

stest('读侧兼容历史三形态：数组直接用、逐条 map 取键、逗号整串切分（升级即自动补报）', () => {
  [
    { [KEY]: ['TPL_A', 'TPL_B'] },
    { [KEY]: { TPL_A: 'accept', TPL_B: 'accept' } },
    { [KEY]: 'TPL_A,TPL_B' },
  ].forEach((seed) => {
    const env = withStorage(seed);
    try {
      assert.deepStrictEqual(env.mod.takeQueued(), ['TPL_A', 'TPL_B'], `形态 ${JSON.stringify(seed[KEY])} 须读成队列`);
    } finally {
      env.restore();
    }
  });
});

stest('异常形态按空处理：非字符串脏值不得抛错拖垮授权条渲染', () => {
  [{ [KEY]: 0 }, { [KEY]: '' }, { [KEY]: '  ' }].forEach((seed) => {
    const env = withStorage(seed);
    try {
      assert.ok(Array.isArray(env.mod.takeQueued()));
    } finally {
      env.restore();
    }
  });
});

stest('clearQueued：整队列送达后清空，之后再入队从零开始', () => {
  const env = withStorage();
  try {
    env.mod.queueAccepted(['TPL_A']);
    env.mod.clearQueued();
    assert.strictEqual(env.raw(), undefined);
    assert.deepStrictEqual(env.mod.takeQueued(), []);
    assert.deepStrictEqual(env.mod.queueAccepted(['TPL_A']), ['TPL_A']);
  } finally {
    env.restore();
  }
});

stest('上报未送达（不 clear）→ 下次进页面仍带着旧队列补报', () => {
  const env = withStorage();
  try {
    env.mod.queueAccepted(['TPL_A', 'TPL_B']); // 本次上报请求失败：不调 clearQueued
    const next = env.mod.takeQueued();
    assert.deepStrictEqual(next, ['TPL_A', 'TPL_B'], '未确认送达不得丢条目');
    env.mod.clearQueued();
    assert.deepStrictEqual(env.mod.takeQueued(), []);
  } finally {
    env.restore();
  }
});

stest('页面接线单源：发起集合只认服务端 pending_tpl_ids，本机队列只用于上报', () => {
  const src = fs.readFileSync(PAGE, 'utf8');
  assert.ok(/pending_tpl_ids/.test(src), '授权条显隐判据必须取服务端 pending_tpl_ids');
  assert.ok(
    /notification\.wechat_subscription\.report/.test(src),
    '订阅成功后必须向服务端上报本次发起集合（真值落库的唯一客户端来源）',
  );
  assert.ok(!/getStorageSync\(KEY\)|getStorageSync\('app_wx_notify/.test(src), '页面禁直读本机存储判据');
  // 旧判据＝客户端自算的「逐条已订阅」两枚函数（01cb2b1d7 形态：`pendingTplIds(tplIds)` 调用＋
  // `recordResult` 全程）。这里禁的是**函数形态**，不是这个名字本身——strict 批次里页面把服务端
  // pending_tpl_ids 落到一枚局部 const（同名、`.slice()` 取值）不构成旧判据复活。
  assert.ok(!/pendingTplIds\s*\(|\brecordResult\b/.test(src), '逐条判据旧函数已废（真值在服务端）');
  assert.ok(!/res\[tplIds\[0\]\]/.test(src), '禁只看第一条的订阅判据');
  // 队列三函数只准出现在「上报」相关方法体内，禁进入 checkEmployeeRelation / 发起集合计算
  const bind = src.slice(src.indexOf('loadWechatAuth()'), src.indexOf('flushSubscriptionReport()'));
  assert.ok(!/takeQueued\(\)/.test(bind), '发起集合禁由本机队列计算（只能由服务端 pending 计算）');
  assert.ok(/takeQueued\(\)/.test(src.slice(src.indexOf('flushSubscriptionReport()'))), '补报须读队列');
});

stest('fail 证据上报接线（方案 §10）：requestSubscribe fail 须带 fail_errmsg 上报，且禁写本机待补报队列', () => {
  const src = fs.readFileSync(PAGE, 'utf8');
  const req = src.slice(src.indexOf('requestSubscribeEmployeeMessage(tplIds: string[])'), src.indexOf('onAuthTap()'));
  const failPos = req.lastIndexOf('fail:');
  assert.ok(failPos > 0, 'requestSubscribeEmployeeMessage 必须有 fail 分支');
  const failBody = req.slice(failPos);
  assert.ok(/fail_errmsg/.test(failBody), 'fail 分支必须把原始 errMsg 随上报送服务端（Q3 死循环的取证 + 自愈通路）');
  assert.ok(/wechat_subscription\.report/.test(failBody), 'fail 分支必须调上报端点');
  assert.ok(!/queueAccepted/.test(failBody), 'fail 时用户没见过弹窗，禁写「本地确证已订」队列（队列语义不可混）');
});

stest('导出面收敛：只暴露队列三函数，禁再导出订阅判据', () => {
  const env = withStorage();
  try {
    assert.deepStrictEqual(Object.keys(env.mod).sort(), ['clearQueued', 'queueAccepted', 'takeQueued']);
  } finally {
    env.restore();
  }
});
