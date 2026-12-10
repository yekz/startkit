// 最小单测：config.ts 环境判定（微信审核通道 -102 修复的回归钉）。
// 判据（修复后契约）：develop 仅当 platform==='devtools' 才走本地 127.0.0.1；
// 真机（含审核通道：develop+非 devtools）与 trial/release/取不到环境信息一律生产域名。
// 实现说明：直读 .build/config.js，按用例桩 wx.getAccountInfoSync / getSystemInfoSync 后
// 清 require 缓存重载；[env] 启动日志在与装载同一窗口内捕获。
'use strict';
const path = require('path');
const assert = require('node:assert');
const { compile, stest } = require('./harness');

const BUILD = path.join(__dirname, '.build');
const CONFIG_JS = path.join(BUILD, 'config.js');
const ENDPOINTS_JS = path.join(BUILD, 'utils', 'canon-endpoints.generated.js');

compile();

const { PROD_API_BASE } = require(ENDPOINTS_JS);

// 以给定桩重载 config.js，返回 { env, apiBase, log }；log＝本次装载打出的 [env] 行。
// account===undefined → 模拟无 getAccountInfoSync；platform==='throw' → 模拟 SystemInfo 抛错；
// platform===undefined → 模拟 SystemInfo 无 platform 字段。
function detect({ account, platform }) {
  const wxProxy = global.wx;
  const origSys = wxProxy.getSystemInfoSync;
  if (account === undefined) wxProxy.getAccountInfoSync = undefined;
  else wxProxy.getAccountInfoSync = () => ({ miniProgram: { envVersion: account } });
  if (platform === 'throw') wxProxy.getSystemInfoSync = () => { throw new Error('sysinfo unavailable'); };
  else if (platform === undefined) wxProxy.getSystemInfoSync = () => ({});
  else wxProxy.getSystemInfoSync = () => ({ platform });

  const logs = [];
  const origLog = console.log;
  console.log = function () { logs.push(Array.prototype.join.call(arguments, ' ')); };
  let cfg;
  try {
    delete require.cache[require.resolve(CONFIG_JS)];
    cfg = require(CONFIG_JS);
  } finally {
    console.log = origLog;
    wxProxy.getSystemInfoSync = origSys;
    delete wxProxy.getAccountInfoSync;
  }
  return { env: cfg.env, apiBase: cfg.apiBase, log: logs.find((l) => l.startsWith('[env] ')) || '' };
}

stest('config 环境判定：develop+devtools → dev（本地 127.0.0.1:3340）＋[env] 日志定形', () => {
  const r = detect({ account: 'develop', platform: 'devtools' });
  assert.equal(r.env, 'dev');
  assert.equal(r.apiBase, 'http://127.0.0.1:3340');
  assert.equal(r.log, '[env] envVersion=develop platform=devtools → dev http://127.0.0.1:3340');
});

stest('config 环境判定：develop+ios（审核真机回归）→ 生产域名，禁回环地址', () => {
  const r = detect({ account: 'develop', platform: 'ios' });
  assert.equal(r.env, 'test');
  assert.equal(r.apiBase, PROD_API_BASE);
  assert.ok(!r.apiBase.includes('127.0.0.1'), '-102 根因回归：真机不得落回环地址，实际 ' + r.apiBase);
  assert.ok(r.log.includes('envVersion=develop') && r.log.includes('platform=ios'), '日志须回显实际环境：' + r.log);
});

stest('config 环境判定：develop+android → 生产域名', () => {
  const r = detect({ account: 'develop', platform: 'android' });
  assert.equal(r.env, 'test');
  assert.equal(r.apiBase, PROD_API_BASE);
});

stest('config 环境判定：platform 缺失 / SystemInfo 抛错 → 生产域名（宁打生产不打本机）', () => {
  const missing = detect({ account: 'develop', platform: undefined });
  assert.equal(missing.env, 'test');
  assert.equal(missing.apiBase, PROD_API_BASE);
  const thrown = detect({ account: 'develop', platform: 'throw' });
  assert.equal(thrown.env, 'test');
  assert.equal(thrown.apiBase, PROD_API_BASE);
});

stest('config 环境判定：trial → test / release → prod（均生产域名），且均不带出 dev', () => {
  const trial = detect({ account: 'trial', platform: 'ios' });
  assert.equal(trial.env, 'test');
  assert.equal(trial.apiBase, PROD_API_BASE);
  const release = detect({ account: 'release', platform: 'ios' });
  assert.equal(release.env, 'prod');
  assert.equal(release.apiBase, PROD_API_BASE);
  // AND 语义双向钉住：platform 单独为 devtools、或 version 单独非 develop，都不许落 dev
  const trialDt = detect({ account: 'trial', platform: 'devtools' });
  assert.equal(trialDt.env, 'test');
  const releaseDt = detect({ account: 'release', platform: 'devtools' });
  assert.equal(releaseDt.env, 'prod');
});

stest('config 环境判定：无 getAccountInfoSync → 回退 test 档但走生产域名', () => {
  const r = detect({ account: undefined, platform: 'ios' });
  assert.equal(r.env, 'test');
  assert.equal(r.apiBase, PROD_API_BASE);
  assert.ok(r.log.includes('envVersion=(none)'), '缺环境须以 (none) 回显：' + r.log);
});
