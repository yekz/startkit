#!/usr/bin/env node
/**
 * @app/common 双格式（ESM / CJS）单源生成器
 *
 * 现状：包里每个模块有两份手写文件 —— `<名>.mjs`（ESM，server tsx / admin-web vite）与
 * `<名>.js`（CJS，小程序 require）。两份除模块语法外实现体逐字相同，手写双份必然漂移。
 * 本生成器把 `<名>.mjs` 定为**唯一手写源**，确定性产出 `<名>.js`：
 *   1. 去掉 `export default ...` → 换成 `module.exports = ...`；
 *   2. 按 MODULES 的 strict 位置插入 `'use strict';`（CJS 需要，ESM 隐式严格）；
 *   3. 顶部加两行「机器生成 · 禁手改」头注。
 *
 * 用法：
 *   node packages/common/scripts/gen-cjs.mjs           # 重写 5 份 .js
 *   node packages/common/scripts/gen-cjs.mjs --check   # 只读校验；漂移 exit 1（守卫 tests/test_common_dual_sync.py 调它）
 *   node packages/common/scripts/gen-cjs.mjs --root <dir>  # 对指定目录生成（守卫的漂移自测用）
 *
 * 为什么 index 不在此列：index.js / index.mjs 是入口，两份各带**不同的**说明注释块
 * （ESM 版 4 行入口说明、CJS 版 11 行消费面/构建约束），且 ESM 侧用 `export function` 内联导出、
 * CJS 侧用尾部 `module.exports` 清单。生成任一侧都会吞掉另一侧注释 ⇒ 无法满足「产出与现状逐字节一致」。
 * 入口两份仍手写，导出面与实现体一致性由 tests/test_common_export_surface.py（三入口对账）与
 * tests/test_batch_c_guard.py（weekdayOf 实现体逐字）两支守卫钉住。
 *
 * 零依赖、纯 Node 内置模块；输出 LF，不改变源文件换行。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..');

// strict = 'use strict'; 的插入位。这不是风格选择，而是现状字节约束：
// 三个模块（cache/logger/validate）现状把它放在注释之前，两个（error-map/events）放在首段
// `//` 说明注释之后。--check 逐字节对账，错位即红。
const MODULES = [
  { name: 'cache', strict: 'top' },
  { name: 'error-map', strict: 'after-header' },
  { name: 'events', strict: 'after-header' },
  { name: 'logger', strict: 'top' },
  { name: 'validate', strict: 'top' },
];

const EXPORT_MARKER = 'export default ';

function header(name) {
  return [
    `// 机器生成 · 禁手改 —— 唯一手写源：${name}.mjs（ESM）`,
    `// 生成器：packages/common/scripts/gen-cjs.mjs；改逻辑请改 ${name}.mjs 后运行 node packages/common/scripts/gen-cjs.mjs`,
  ].join('\n') + '\n';
}

function insertStrict(body, placement, name) {
  if (placement === 'top') return "'use strict';\n" + body;
  if (placement !== 'after-header') throw new Error(`${name}: 未知 strict 位置 ${placement}`);
  const lines = body.split('\n');
  let i = 0;
  while (i < lines.length && lines[i].startsWith('//')) i += 1;
  lines.splice(i, 0, "'use strict';");
  return lines.join('\n');
}

export function buildCjs(name, esmSrc, placement) {
  const at = esmSrc.indexOf(EXPORT_MARKER);
  if (at < 0) throw new Error(`${name}.mjs: 未找到顶层 '${EXPORT_MARKER}'（形态变更须同步生成器）`);
  if (esmSrc.indexOf(EXPORT_MARKER, at + 1) !== -1) {
    throw new Error(`${name}.mjs: '${EXPORT_MARKER}' 不唯一（生成器只支持单条默认导出）`);
  }
  const body = esmSrc.slice(0, at) + 'module.exports = ' + esmSrc.slice(at + EXPORT_MARKER.length);
  return header(name) + insertStrict(body, placement, name);
}

function main(argv) {
  let root = DEFAULT_ROOT;
  let check = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') check = true;
    else if (arg === '--root') {
      i += 1;
      if (!argv[i]) {
        console.error('ERROR: --root 需要目录参数');
        return 2;
      }
      root = path.resolve(argv[i]);
    } else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/gen-cjs.mjs [--check] [--root <dir>]');
      return 0;
    } else {
      console.error(`ERROR: 未知参数 ${arg}`);
      return 2;
    }
  }

  const drifted = [];
  for (const mod of MODULES) {
    const esmPath = path.join(root, `${mod.name}.mjs`);
    const cjsPath = path.join(root, `${mod.name}.js`);
    if (!existsSync(esmPath)) {
      console.error(`ERROR: 缺源文件 ${esmPath}`);
      return 2;
    }
    const expected = buildCjs(mod.name, readFileSync(esmPath, 'utf8'), mod.strict);
    if (!check) {
      writeFileSync(cjsPath, expected, 'utf8');
      continue;
    }
    if (!existsSync(cjsPath)) {
      drifted.push(`${mod.name}.js 缺失`);
      continue;
    }
    if (readFileSync(cjsPath, 'utf8') !== expected) {
      drifted.push(`${mod.name}.js 与 ${mod.name}.mjs 不同步`);
    }
  }

  if (!check) {
    console.log(`generated ${MODULES.length} CJS files from .mjs sources (root=${root})`);
    return 0;
  }
  if (drifted.length > 0) {
    console.error('DRIFT:');
    for (const line of drifted) console.error(`  - ${line}`);
    console.error(`rerun: node packages/common/scripts/gen-cjs.mjs`);
    return 1;
  }
  console.log(`OK: ${MODULES.length} generated CJS files in sync with .mjs sources`);
  return 0;
}

process.exit(main(process.argv.slice(2)));
