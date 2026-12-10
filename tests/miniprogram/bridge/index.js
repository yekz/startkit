// tests/miniprogram/bridge/index.js —— 桥的测试侧入口（CJS）
//
// 职责边界：本模块只做「加载新后端桥 + 生命周期管理」，
// **不含任何业务逻辑**（业务一律由新后端 ApiController 执行，P-1 等价性的前提）。
//
// 进程内而非跨进程：详见 server/tests/bridge/adonis-bridge.mts 头部注释。
// 历史收益：桥让 TestDb（旧名 SqliteDb）的调用点（all/seed/clear）接口面保持不变，无需改写；
//  迁 MySQL 后接口面未变，但调用点已统一 async-ify（见 bridge/test-db.js 头注释）。
//
// 双开关；历史 isAdonis() 切换点已全部移除。

const path = require('path');
const { pathToFileURL } = require('node:url');

const BRIDGE_MTS = path.resolve(
  __dirname, '..', '..', '..', 'server', 'tests', 'bridge', 'adonis-bridge.mts',
);

let _bridge = null;
let _pending = null;
let _beforeRegistered = false;

/** 幂等加载桥（动态 import → tsx 转译 → Adonis init+boot）。 */
function ensureBridge() {
  if (_bridge) return Promise.resolve(_bridge);
  if (!_pending) {
    _pending = import(pathToFileURL(BRIDGE_MTS).href).then((m) => {
      _bridge = m;
      return m;
    });
  }
  return _pending;
}

/** 同步取桥（供 resetDb() 等同步路径使用；调用前须已 await ensureBridge）。 */
function bridgeSync() {
  if (_bridge) return _bridge;
  if (!_pending) {
    throw new Error(
      '[bridge] 桥未就绪：同步路径（resetDb/db.all/db.seed）在 before() 钩子加载完成前被调用。' +
      '请确认本模块在测试文件里被 require，且 node:test 的 before() 钩子已执行。',
    );
  }
  throw new Error(
    '[bridge] 桥未就绪：ensureBridge() Promise 还没 resolve。' +
    '这通常意味着测试在 before() 钩子执行前就开始跑了。' +
    '请检查 bridge 生命周期管理是否正确。',
  );
}

// ── 生命周期钩子 ───────────────────────────────────────────────
//
// 注意：before() 钩子注册是幂等的（同一个模块只 require 一次）。
//
// shutdown：**不在 node:test 的 after() 里调**。
// 原因：Node v22 isolation=none 下，node:test 的 before/after 是**文件级**的。
// bridge/index.js 只 require 一次（CJS 缓存），所以 after() 只对第一个 require 它的文件生效。
// 如果在 after() 里 shutdown → 连接池/RAW 关闭 → 后续文件的 resetDb/truncateAll 全炸
// （SQLite 时代报 SQLITE_READONLY_DBMOVED；迁 MySQL 后表现为「连接已关闭」类查询错误）。
// 解决方案：shutdown 推迟到进程真正退出时（process 'beforeExit'）。
//
// 进程内有未关闭句柄（Adonis 连接池等）导致事件循环不自然排空时，
// 由 run-miniprogram-tests.sh 的 node --test --test-force-exit 在 runner 级兜底强退。
// ⚠️ 桥内不要再加任何绝对超时 process.exit 安全网（移除）：
// 曾有「3s 后 process.exit」定时器（.unref() 只是不阻止自然退出，到点仍会触发），
// 会把 require 桥后运行超过 3s 的测试文件中途优雅击杀——exit code 0、TAP 用已跑完的
// 数量收尾（如 1..18），表现为「静默丢失 ~290 条测试」且无任何崩溃签名。
try {
  const { before } = require('node:test');
  if (!_beforeRegistered) {
    _beforeRegistered = true;
    before(async () => {
      await ensureBridge();
    });

    // 进程退出时 cleanup：只执行一次（哪怕 after 钩子没被所有文件触发）。
    process.once('beforeExit', async (code) => {
      try {
        if (_bridge && _bridge.shutdown) await _bridge.shutdown();
      } catch (_) { /* 忽略 */ }
      process.exit(code);
    });

  }
} catch (_) { /* 非测试上下文：忽略 */ }

module.exports = { ensureBridge, bridgeSync, BRIDGE_MTS };
