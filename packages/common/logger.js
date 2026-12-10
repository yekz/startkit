// 机器生成 · 禁手改 —— 唯一手写源：logger.mjs（ESM）
// 生成器：packages/common/scripts/gen-cjs.mjs；改逻辑请改 logger.mjs 后运行 node packages/common/scripts/gen-cjs.mjs
'use strict';
// @app/common/logger —— 分级日志（P2-⑧：前端可观测性基础）
// 分级 debug/info/warn/error + console 适配（web/mp 均有 console）+ 可选 error 上报 hook
// （report 注入后可接后端 error-log 或第三方；纯 JS 无 Node 内置库）。

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };

/**
 * 创建分级 logger。
 * @param {string} [prefix] 日志前缀（如 'api' / 'workbench'）
 * @param {{minLevel?: string, report?: function(string, string, *): void}} [opts]
 *   minLevel 最低级别（默认 info）；report 仅 error 级触发（level, msg, meta）
 * @returns {{debug: function(*, *): void, info: function(*, *): void, warn: function(*, *): void, error: function(*, *): void}}
 */
function createLogger(prefix, opts) {
  const p = prefix || '';
  const o = opts || {};
  const minLevel = LEVELS[o.minLevel] !== undefined ? LEVELS[o.minLevel] : LEVELS.info;
  const report = o.report || null;
  function log(level, msg, meta) {
    if (LEVELS[level] < minLevel) return;
    const line = p ? '[' + p + '] ' + msg : String(msg);
    const fn = console[level] || console.log;
    if (meta !== undefined) fn(line, meta);
    else fn(line);
    if (report && level === 'error') {
      try { report(level, String(msg), meta); } catch (e) { /* 上报失败不影响主流程 */ }
    }
  }
  return {
    debug: (m, x) => log('debug', m, x),
    info: (m, x) => log('info', m, x),
    warn: (m, x) => log('warn', m, x),
    error: (m, x) => log('error', m, x),
  };
}

module.exports = { createLogger, LEVELS };
