// 底部 tabBar「待办」红标驱动用例（老板  现查两枚）。
//
// 覆盖两件事：
//  ① 口径＝「全部我负责的（未完成，跨所有可见店）」＋「待核验」，禁再用 task.today.pending 长度
//     （pending 只含截止日＝今天那批，往日逾期不进 → 红标恒小于页面所见）。
//  ② 显示＝冷启动那一发失败后不得把红标钉死在 0：失败不清零、节流戳只在成功时落，
//     下一次页面 show 即可重试（旧写法先落戳再发请求 + catch 归零 ⇒ 30s 锁死，
//     现象＝「打开小程序不显示，点进待办才出来」）。
//  ③ 身份＝节流窗口按身份分账：模拟登录／退出模拟＝窗口作废、必须重取（
//     现查「我说模拟登录的唐薇」＋「底部没出来」。旧窗口只看时间、不看身份 ⇒ 老板本人
//     「我负责的」合法为 0 时那一发把 0 钉进模块戳，30s 内切到唐薇仍读旧身份的 0，红标不出）。
//
// 本文件零 DB、零 action 真调（call 全程热补丁）⇒ 不走 stest 的 withLock。
const assert = require('node:assert');
const test = require('node:test');
const path = require('node:path');
const { compile, setupApp } = require('./harness');
const { patchCompiledCall } = require('./page-driven-helpers');
// 身份 id 一律取 fixture 唯一数据源（`tests/miniprogram/fixtures/ids.js` ← BaselineSeeder）：
// 主键已 INTEGER 化，测试代码禁裸写字符串 id（`tests/test_fixture_literal_guard.py` 判红）。
const { OWNER, MANAGER_TEAM3 } = require('./fixtures/ids'); // OWNER＝示例老板（老板）／MANAGER_TEAM3＝唐薇

compile();

const BUILD = path.join(__dirname, '.build');
const TAB_TASK = 1; // TABS 序：0 工作台 / 1 待办 / 2 售后 / 3 审批 / 4 更多

/** 取一份全新的 custom-tab-bar 组件 options（每次 require 前清缓存 ⇒ 模块级 TABS 与节流戳归零）。 */
function loadTabBarOptions() {
  const fp = path.join(BUILD, 'custom-tab-bar', 'index.js');
  delete require.cache[require.resolve(fp)];
  let captured = null;
  const orig = global.Component;
  global.Component = (opts) => { captured = opts; };
  try {
    require(fp); // eslint-disable-line global-require
  } finally {
    global.Component = orig;
  }
  assert.ok(captured, 'custom-tab-bar 未注册 Component()');
  return captured;
}

/** 最小组件实例：只给驱动 attached/show 所需的运行时面（setData 按值合并）。 */
function makeInst(opts) {
  const inst = {
    data: JSON.parse(JSON.stringify(opts.data || {})),
    setData(patch) { Object.assign(inst.data, patch); },
    triggerEvent() {},
  };
  Object.keys(opts.methods || {}).forEach((k) => { inst[k] = opts.methods[k].bind(inst); });
  return inst;
}

/** 待办红标读数（组件视图侧，非模块内部变量）。 */
function badgeOf(inst) { return inst.data.list[TAB_TASK].count; }

/** 排干微任务与定时器：attached 不返回 promise，靠 tick 收敛。 */
async function settle(n = 12) {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0));
}

/**
 * 热补丁 call：按 action 路由到 handler，并记录每次调用的形参。
 * 未登记的 action 一律回空对象（fetchMoreBadge / fetchApprovalBadge 走此分支，不打真后端）。
 */
function stubCall(handlers) {
  const seen = [];
  const restore = patchCompiledCall(() => (action, data) => {
    seen.push({ action, data });
    const h = handlers[action];
    return h ? h(action, data) : Promise.resolve({});
  });
  return { seen, restore, of: (action) => seen.filter((s) => s.action === action) };
}

// ─────────────────────────────────────────────────────────────────────────────
// ① 口径
// ─────────────────────────────────────────────────────────────────────────────

test('待办红标·口径＝我负责的全部未完成 ＋ 待核验', async () => {
  setupApp({});
  const stub = stubCall({
    'task.list': () => Promise.resolve({ total: 9 }),
    'task.today': () => Promise.resolve({ verify_count: 2 }),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    assert.strictEqual(badgeOf(inst), 11, '红标应＝9（我负责的全部未完成）＋2（待核验）');
  } finally {
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});

test('待办红标·我负责的那腿走 task.list 且不带 team_id（跨所有可见店，老板 2026-10-09 裁定）', async () => {
  setupApp({});
  const stub = stubCall({
    'task.list': () => Promise.resolve({ total: 9 }),
    'task.today': () => Promise.resolve({ verify_count: 0 }),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    const lists = stub.of('task.list');
    assert.strictEqual(lists.length, 1, '只应发一枚 task.list 计数请求');
    const p = lists[0].data;
    assert.strictEqual(p.relation, 'mine', '角色维度＝我负责的');
    assert.strictEqual(p.completed, false, '完成态＝未完成');
    assert.strictEqual(p.team_id, undefined, '禁带 team_id＝按可见店聚合，不随页面切店而变');
    assert.ok(Number(p.pageSize) === 1 || Number(p.page_size) === 1, '计数只取 1 行，禁整页拉回');
  } finally {
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});

test('待办红标·禁回潮到 task.today.pending 长度（只含今日到期，往日逾期会漏）', async () => {
  setupApp({});
  const stub = stubCall({
    // pending 给 3 行、页面口径 total 给 9：红标必须取 9，取 3 即回潮到旧口径
    'task.list': () => Promise.resolve({ total: 9 }),
    'task.today': () => Promise.resolve({ pending: [{ id: 1 }, { id: 2 }, { id: 3 }], verify_count: 0 }),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    assert.strictEqual(badgeOf(inst), 9, '红标读 total，禁读 pending.length');
  } finally {
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ② 冷启动显示
// ─────────────────────────────────────────────────────────────────────────────

test('待办红标·取数失败不清零，下一次页面 show 立刻重试出数（30s 锁死回归钉）', async () => {
  setupApp({});
  let fail = true;
  const stub = stubCall({
    'task.list': () => (fail ? Promise.reject(new Error('构造：冷启动那一发失败')) : Promise.resolve({ total: 9 })),
    'task.today': () => (fail ? Promise.reject(new Error('构造：冷启动那一发失败')) : Promise.resolve({ verify_count: 2 })),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    assert.strictEqual(badgeOf(inst), 0, '首发失败：还没有过真数，红标保持 0');

    fail = false;
    opts.pageLifetimes.show.call(inst); // 同一次会话内的下一次页面 show（旧写法此刻被 30s 节流挡死）
    await settle();
    assert.strictEqual(badgeOf(inst), 11, '失败不留锁：下一次 show 即重试并出数');
  } finally {
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});

test('待办红标·刷新失败保留上一次真数（禁把网络抖动画成「没有待办」）', async () => {
  setupApp({});
  let fail = false;
  const stub = stubCall({
    'task.list': () => (fail ? Promise.reject(new Error('构造：弱网')) : Promise.resolve({ total: 9 })),
    'task.today': () => (fail ? Promise.reject(new Error('构造：弱网')) : Promise.resolve({ verify_count: 2 })),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    assert.strictEqual(badgeOf(inst), 11, '首发出数');

    fail = true;
    // 越过 30s 节流窗（模块级戳＝上次成功时刻），构造一次「刷新失败」
    await new Promise((r) => setTimeout(r, 35));
    const before = badgeOf(inst);
    opts.pageLifetimes.show.call(inst);
    await settle();
    assert.strictEqual(badgeOf(inst), before, '刷新失败应保持上一次真数，禁归零');
  } finally {
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});

test('待办红标·等登录落地再取数（未拿到 token 时那一发必失败）', async () => {
  setupApp({});
  const app = getApp();
  let releaseLogin = null;
  const realWait = app.waitLogin;
  app.waitLogin = () => new Promise((resolve) => { releaseLogin = resolve; });
  const stub = stubCall({
    'task.list': () => Promise.resolve({ total: 9 }),
    'task.today': () => Promise.resolve({ verify_count: 2 }),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    assert.strictEqual(stub.of('task.list').length, 0, '登录未就绪前禁发取数请求');
    assert.strictEqual(stub.of('task.today').length, 0, '登录未就绪前禁发取数请求');

    releaseLogin();
    await settle();
    assert.strictEqual(stub.of('task.list').length, 1, '登录就绪后补发一次');
    assert.strictEqual(badgeOf(inst), 11, '登录就绪即出数');
  } finally {
    app.waitLogin = realWait;
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});

test('待办红标·成功取数后 30s 内不重发（节流仍在，防请求风暴）', async () => {
  setupApp({});
  const stub = stubCall({
    'task.list': () => Promise.resolve({ total: 9 }),
    'task.today': () => Promise.resolve({ verify_count: 2 }),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    assert.strictEqual(stub.of('task.list').length, 1);
    opts.pageLifetimes.show.call(inst);
    await settle();
    assert.strictEqual(stub.of('task.list').length, 1, '30s 窗口内 show 不再发请求');
    assert.strictEqual(badgeOf(inst), 11, '被节流那次仍要把已有真数回填视图');
  } finally {
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ③ 身份（模拟登录／退出模拟）
// ─────────────────────────────────────────────────────────────────────────────

/** 把身份落到 harness fake app（setupApp 不管 user／impersonating 这两枚键）。`id`＝fixtures/ids 的整数主键。 */
function setIdentity(app, id, impersonating) {
  app.globalData.user = id ? { id } : null;
  app.globalData.impersonating = impersonating;
}

test('待办红标·换身份（模拟登录）后必须重取，禁沿用上一身份的 30s 窗口', async () => {
  const app = setupApp({});
  setIdentity(app, OWNER, false);
  // 形状＝老板现查那一屏：老板本人「我负责的」合法为 0（待办都派给了店员），唐薇名下 25 条
  const stub = stubCall({
    'task.list': () => Promise.resolve({ total: app.globalData.impersonating ? 25 : 0 }),
    'task.today': () => Promise.resolve({ verify_count: 0 }),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    assert.strictEqual(badgeOf(inst), 0, '老板本人 0 条：红标不出（这是真数，不是故障）');
    assert.strictEqual(stub.of('task.list').length, 1);

    setIdentity(app, MANAGER_TEAM3, true); // 模拟登录唐薇（同一次会话内，未越过 30s）
    opts.pageLifetimes.show.call(inst);
    await settle();
    assert.strictEqual(stub.of('task.list').length, 2, '身份变了＝窗口作废，必须重取');
    assert.strictEqual(badgeOf(inst), 25, '红标要出唐薇名下的条数（老板 2026-10-09「底部没出来」那一屏）');
  } finally {
    setIdentity(app, null, false);
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});

test('待办红标·在途换身份：上一身份的回包丢弃不写视图，且下一次 show 要重取', async () => {
  const app = setupApp({});
  setIdentity(app, OWNER, false);
  let release = null;
  const inflight = new Promise((resolve) => { release = resolve; });
  let n = 0;
  const stub = stubCall({
    'task.list': () => {
      n += 1;
      if (n === 1) return inflight; // 老板那一发挂在途（弱网形状）
      return Promise.resolve({ total: app.globalData.impersonating ? 25 : 0 });
    },
    'task.today': () => Promise.resolve({ verify_count: 0 }),
  });
  const opts = loadTabBarOptions();
  const inst = makeInst(opts);
  try {
    opts.lifetimes.attached.call(inst);
    await settle();
    assert.strictEqual(stub.of('task.list').length, 1, '老板那一发应在途');

    setIdentity(app, MANAGER_TEAM3, true);
    release({ total: 9 }); // 老板名下的 9 条此刻才回包
    await settle();
    assert.strictEqual(badgeOf(inst), 0, '在途包身份不匹配＝丢弃，禁把上一身份的 9 画到唐薇脸上');

    opts.pageLifetimes.show.call(inst);
    await settle();
    assert.strictEqual(stub.of('task.list').length, 2, '被丢弃那次没落戳，下一次 show 必须重取');
    assert.strictEqual(badgeOf(inst), 25, '按当前身份重取后红标出数');
  } finally {
    setIdentity(app, null, false);
    stub.restore();
    opts.lifetimes.detached.call(inst);
  }
});
