// 契约层丙档：小程序侧按键白名单断言与 request.call 接线。
// 判据数据＝utils/action-keys.generated.ts（生成物）；数据漂移由 pytest 侧新鲜度闸拦。
// 运行：node --test tests/miniprogram/contract-keys-guard.test.js
const assert = require('node:assert');
const path = require('path');
const { TEAM_1 } = require('./fixtures/ids');
const { compile, BUILD, stest } = require('./harness');

compile();

function loadCompiled(rel) {
  const fp = path.join(BUILD, rel);
  delete require.cache[require.resolve(fp)];
  return require(fp);
}

/** 临时改 config.env（同一模块实例，request.js 读的是活值），返回还原句柄。 */
function withEnv(env) {
  const config = require(path.join(BUILD, 'config.js'));
  const prev = config.env;
  config.env = env;
  return { restore() { config.env = prev; } };
}

function captureConsoleError() {
  const logs = [];
  const orig = console.error;
  console.error = (...args) => { logs.push(args.join(' ')); };
  return { logs, restore() { console.error = orig; } };
}

stest('checkActionKeys：合法键与 team_id 放行、契约外键升序点名', () => {
  const { checkActionKeys } = loadCompiled('utils/assert-legal-keys.js');
  assert.deepStrictEqual(checkActionKeys('task.list', { team_id: TEAM_1 }), []);
  assert.deepStrictEqual(checkActionKeys('task.list', { zzz: 1, aaa: 2 }), ['aaa', 'zzz']);
});

stest('checkActionKeys：裸基底与未知 action 跳过、缺省 data 放行', () => {
  const { checkActionKeys } = loadCompiled('utils/assert-legal-keys.js');
  assert.deepStrictEqual(checkActionKeys('admin.backupList', { anything: 1 }), []);
  assert.deepStrictEqual(checkActionKeys('no.such.action', { anything: 1 }), []);
  assert.deepStrictEqual(checkActionKeys('task.list', undefined), []);
  assert.deepStrictEqual(checkActionKeys('task.list', {}), []);
});

stest('assertLegalKeys：命中即抛错并点名 action 与键', () => {
  const { assertLegalKeys } = loadCompiled('utils/assert-legal-keys.js');
  assert.throws(() => assertLegalKeys('task.list', { nope: 1 }), /task\.list.*nope/);
  assert.doesNotThrow(() => assertLegalKeys('task.list', { team_id: TEAM_1 }));
});

stest('request.call：dev 环境对契约外键硬拦（Promise reject，发网为零）', async () => {
  const request = loadCompiled('utils/request.js');
  const env = withEnv('dev');
  try {
    await assert.rejects(request.call('task.list', { nope: 1 }), /契约外键：nope/);
  } finally {
    env.restore();
  }
});

stest('request.call：test 环境只留痕不拦（随后走既有未登录守卫）', async () => {
  const request = loadCompiled('utils/request.js');
  const env = withEnv('test');
  const cap = captureConsoleError();
  try {
    // 拦在请求前会先报契约错；此处应看到 console.error 留痕，随后被未登录守卫 reject(401)
    await assert.rejects(request.call('task.list', { nope: 1 }), (e) => e && e.code === 401);
    assert.ok(cap.logs.some((s) => /契约外键：nope/.test(s)), `缺契约外键留痕：${JSON.stringify(cap.logs)}`);
  } finally {
    cap.restore();
    env.restore();
  }
});

stest('request.call：prod 环境整段跳过（零留痕，合同外键不拦）', async () => {
  const request = loadCompiled('utils/request.js');
  const env = withEnv('prod');
  const cap = captureConsoleError();
  try {
    await assert.rejects(request.call('task.list', { nope: 1 }), (e) => e && e.code === 401);
    assert.deepStrictEqual(cap.logs.filter((s) => /契约外键/.test(s)), [], 'prod 不得留契约外键日志');
  } finally {
    cap.restore();
    env.restore();
  }
});

stest('request.call：dev 环境合法键不被契约断言误拦（仍走既有未登录守卫）', async () => {
  const request = loadCompiled('utils/request.js');
  const env = withEnv('dev');
  try {
    await assert.rejects(request.call('task.list', { team_id: TEAM_1, page: 1 }), (e) => e && e.code === 401);
  } finally {
    env.restore();
  }
});
