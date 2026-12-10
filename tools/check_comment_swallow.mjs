// check_comment_swallow.mjs — 检「块注释吞掉代码」与未闭合块注释。
//
// 判据：用 TypeScript 词法器取每个节点的前导注释区间，注释体内出现顶层声明形态即命中。
// 为什么需要它：删掉块注释的收尾行（`*/`）不产生语法错，被包住的 export/function 只是从
// 导出面消失，调用方到运行时或类型解析才现形。 批 3660578d1 的注释批量改写
// 一次造成 5 枚文件受害（含 form_mount.resolve 线上 404），tsc 三端只照出其中 1 枚。
//
// 用法：
//   node tools/check_comment_swallow.mjs                  扫默认源码面
//   node tools/check_comment_swallow.mjs <相对路径...>     只扫指定文件
//   node tools/check_comment_swallow.mjs --self-test      合成样本自证（违规必被抓、合法不误伤）
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const SKIP = new Set(['node_modules', 'dist', '.build', 'miniprogram_npm', 'docs_dist', 'tmp', '__pycache__', 'out', 'coverage']);
const DEFAULT_DIRS = ['server', 'miniprogram', 'admin-web', 'packages', 'tests', 'tools', 'scripts'];
const EXT = /\.(ts|tsx|js|cjs|mjs|vue)$/;
const DECL = /^\s*(?:export\s+(?:async\s+)?(?:function|const|let|var|class|interface|type|enum|default)|async\s+function\s+\w|function\s+\w+\s*\(|const\s+\w+\s*=|let\s+\w+\s*=|class\s+\w+)/;

function loadTs() {
  const p = path.join(ROOT, 'server', 'node_modules', 'typescript', 'lib', 'typescript.js');
  if (!fs.existsSync(p)) {
    throw new Error('缺 typescript（判据基座）：先跑 bash scripts/bootstrap-dev.sh，或 cd server && npm install --install-links=true');
  }
  return createRequire(import.meta.url)(p);
}

function* walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) yield* walk(path.join(dir, e.name));
    } else if (EXT.test(e.name) && !e.name.endsWith('.d.ts') && !e.name.endsWith('.min.js')) {
      yield path.join(dir, e.name);
    }
  }
}

/** 用 TS 扫描器枚举全部注释区间（字符串/正则里的 `/*` 不会被误当注释）。 */
function allCommentRanges(ts, text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  const ranges = [];
  for (;;) {
    const kind = scanner.scan();
    if (kind === ts.SyntaxKind.EndOfFileToken) break;
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      ranges.push({ pos: scanner.getTokenPos(), end: scanner.getTextPos() });
    }
  }
  return ranges;
}

/** 扫一枚源码文本，返回 {line, code, opener} 命中列表。 */
export function scanSource(ts, relPath, text) {
  let body = text;
  if (relPath.endsWith('.vue')) {
    const m = text.match(/<script[^>]*>([\s\S]*?)<\/script>/);
    if (!m) return [];
    body = m[1];
  }
  const lineOf = (idx) => body.slice(0, idx).split('\n').length;
  const hits = [];
  for (const r of allCommentRanges(ts, body)) {
    const raw = body.slice(r.pos, r.end);
    if (raw[1] !== '*') continue;
    // 只判「注释体内出现声明」这一形态。未闭合块注释由语法检查承接：tsc 与 `node --check` 对它是
    // 硬语法错（本工具在含 glob 字符串 `**/*` 的行注释上会误报 `/**/`，故不重复判）。
    const inside = raw.endsWith('*/') ? raw.slice(2, -2) : raw.slice(2);
    const opener = lineOf(r.pos);
    inside.split('\n').forEach((line, off) => {
      const s = line.trim();
      if (!s || s.startsWith('*') || s.startsWith('//')) return;
      if (DECL.test(line)) hits.push({ line: opener + off, code: s.slice(0, 90), opener });
    });
  }
  return hits;
}

/** 扫磁盘文件（绝对路径）。 */
export function scanFile(ts, abs) {
  const rel = path.relative(ROOT, abs).replace(/\\/g, '/');
  return scanSource(ts, rel, fs.readFileSync(abs, 'utf8')).map((h) => ({ ...h, file: rel }));
}

function selfTest(ts) {
  const bad = [
    '/** 说明文字（收尾行被删）\nexport async function gone() { return 1 }\nfunction tail() { return 2 }\n',
    '/** 说明\nconst KEYS = [1, 2];\nexport default KEYS;\n',
    'function ok() {}\n/* 永不闭合的块注释\nexport function eaten() {}\n',
  ];
  const good = [
    '/** 一行式 JSDoc */\nexport function fine() { return "*.ts" }\n',
    '/**\n * 多行 JSDoc，体内全是星号行。\n * @param a 甲\n */\nexport function alsoFine(a) { return a }\n',
    'const glob = "./app/**/*.task.ts";\nexport default glob;\n',
    '// 行注释里写 /* 与 */ 不算块注释\nexport const n = 1;\n',
  ];
  const missed = bad.flatMap((t, i) => (scanSource(ts, 'sample-bad-' + i + '.ts', t).length ? [] : ['bad#' + i]));
  const falsely = good.flatMap((t, i) => (scanSource(ts, 'sample-good-' + i + '.ts', t).length ? ['good#' + i] : []));
  if (missed.length || falsely.length) {
    console.error('自证失败：漏报=' + missed + ' 误报=' + falsely);
    return 1;
  }
  console.log('自证通过：3 枚违规样本全部被抓、4 枚合法形态零误伤');
  return 0;
}

function main(argv) {
  const ts = loadTs();
  if (argv[0] === '--self-test') process.exit(selfTest(ts));
  const files = argv.length
    ? argv.map((a) => path.resolve(ROOT, a)).filter((f) => fs.existsSync(f))
    : DEFAULT_DIRS.flatMap((d) => [...walk(path.join(ROOT, d))]);
  const all = [];
  for (const f of files) {
    try {
      all.push(...scanFile(ts, f));
    } catch (e) {
      all.push({ file: path.relative(ROOT, f).replace(/\\/g, '/'), line: -1, code: 'PARSE_FAIL ' + e.message });
    }
  }
  console.log(`扫描 ${files.length} 枚源码文件，命中 ${all.length} 处`);
  for (const h of all) console.log(`  ${h.file}:${h.line}  ${h.code}`);
  process.exit(all.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
