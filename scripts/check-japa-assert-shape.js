// Japa 用例「断言被控制流吞掉」形态守卫（R7 甲，测试用例实现深度审计）。
//
// 判据（claim-level，人核口径，见 docs/方案/-测试用例实现深度审计.md §3 R7）：
//   一条 assert 若只会在「循环集合为空 / if 条件不成立」时执行，且**它自己那条主张**
//   没有任何同尺护栏，则该断言可以永不执行而用例仍绿＝假绿形态。
//   注意口径不是「整条用例有没有硬断言」——同用例别的断言钉的是别的 claim，
//   不证明这条 claim 被验过（人核 15 例中 9 例据此判为误报，见 tests/test_japa_assert_shape.py 金标表）。
//
// 护栏（任一命中即不判）：
//   1) else 分支里也有 assert（if/else 恒有一条执行）。
//   2) 循环可迭代对象是字面量集合（ArrayLiteral/ObjectLiteral/Object.entries·keys(字面量)，
//      或指向本体内字面量常量的别名）⇒ 循环必执行。
//   3) 幂等播种守卫：if 条件引用的本地变量在本分支体内被赋值 ⇒ 它是去重而非放弃断言。
//   4) 同 subject 护栏：本用例内存在「必执行」的 assert，其引用链与被条件化的
//      subject（循环的可迭代对象／if 条件＋该断言自身实参）成前缀关系。
//      引用链做一跳别名展开（`const keys = r.data.map(...)` ⇒ keys 与 r.data 同尺）。
//      ★ import 进来的标识符（`import { COPY } from './fixtures/error-copy.js'`）不充当
//        护栏侧的 subject：模块级常量与本地数据同尺会造成假放行——两条断言「e1 文案应为 X」
//        与「e2 文案不得为 X」钉的是不同响应的相反 claim，共享的只是常量名 X
//        （实证：leave_approved_caliber_guards 的 `if (e2)` 被此道静默放行）。
//
// 只读：纯静态分析，不执行被测代码、不碰 DB。
//
// 运行：
//   node scripts/check-japa-assert-shape.js              # 对账棘轮
//   node scripts/check-japa-assert-shape.js --snapshot   # 重建基线（消化后下压）
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEBUG = process.argv.includes('--debug');
// 两个 env 口子只供 tests/test_japa_assert_shape.py 的「守卫的守卫」夹具树使用
// （新增必红／空转必红不能拿真树做实验）；缺省恒指真实面。
const TESTS_DIR = process.env.JAPA_SHAPE_TESTS_DIR || path.join(ROOT, 'server', 'tests');
const BASELINE = process.env.JAPA_SHAPE_BASELINE || path.join(ROOT, 'tests', 'japa_assert_shape_baseline.txt');

function loadTs() {
  const cands = [
    path.join(ROOT, 'server', 'node_modules', 'typescript'),
    path.join(ROOT, 'node_modules', 'typescript'),
  ];
  for (const p of cands) {
    if (fs.existsSync(p)) return require(p);
  }
  console.error(
    '[japa-assert-shape] 找不到 typescript（server/node_modules 或仓库根 node_modules）。' +
      '跑 `bash scripts/bootstrap-dev.sh`（或 `cd server && npm ci`）装依赖后重试——' +
      '本守卫 fail-closed：环境缺件判红，不静默跳过。',
  );
  process.exit(1);
}
const ts = loadTs();

const LITERAL_COLLECTION_METHODS = new Set([
  'map', 'filter', 'join', 'some', 'every', 'forEach', 'includes', 'indexOf',
  'lastIndexOf', 'find', 'findIndex', 'reduce', 'sort', 'slice', 'concat', 'flat',
]);

// 遇到纯成员链之外的构造（CallExpression 的接收者、计算属性等）就地截断，宁缺勿滥。
// 表达式取链时解掉 `(x)` / `x as any` / `x as const` 包装，且不进入类型位置
// （否则 `as const` 的类型引用会把 `const` 当成引用链，把字面量循环误判成「有 subject」）。
const REF_STOPLIST = new Set(['const', 'undefined', 'assert', 'null', 'true', 'false']);

function unwrap(node) {
  let cur = node;
  while (cur && (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isTypeAssertionExpression?.(cur) === true)) {
    cur = cur.expression;
  }
  return cur;
}

function collectRefs(node) {
  const refs = new Set();
  const seen = new Set();
  const walk = (n) => {
    if (seen.has(n)) return;
    seen.add(n);
    if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n)) {
      walk(n.expression); // 类型侧（`as readonly string[]`）不参与取链
      return;
    }
    if (ts.isPropertyAccessExpression(n)) {
      const parts = [];
      let cur = n;
      while (ts.isPropertyAccessExpression(cur)) {
        parts.unshift(cur.name.text);
        cur = cur.expression;
      }
      if (ts.isIdentifier(cur)) {
        parts.unshift(cur.text);
      } else if (ts.isPropertyAccessExpression(cur)) {
        const inner = [];
        let c2 = cur;
        while (ts.isPropertyAccessExpression(c2)) {
          inner.unshift(c2.name.text);
          c2 = c2.expression;
        }
        if (ts.isIdentifier(c2)) inner.unshift(c2.text);
        if (inner.length) refs.add(inner.join('.'));
      }
      if (parts.length) refs.add(parts.join('.'));
    } else if (ts.isIdentifier(n)) {
      const p = n.parent;
      if (!(p && ts.isPropertyAccessExpression(p) && p.name === n) &&
          !(p && ts.isTypeReferenceNode?.(p))) refs.add(n.text);
    }
    ts.forEachChild(n, walk);
  };
  walk(node);
  const arr = [...refs].filter((r) => r && !REF_STOPLIST.has(r.split('.')[0]));
  return arr.filter((r) => !arr.some((o) => o !== r && o.startsWith(r + '.')));
}

// 断言自身的引用面：只取实参，不含 callee（`assert.ok` 若入链，任意两条同方法断言会互相充当护栏）。
function assertArgRefs(call) {
  const out = new Set();
  for (const a of call.arguments) for (const r of collectRefs(a)) out.add(r);
  // 跨实参再做一次「短链吃掉」：`stringify(body)` 带的裸 `body` 若与别处的 `body.code`
  // 同现，必须被吃掉，否则裸变量名会充当万能前缀把真命中洗白（实证：kb-ai-inject）。
  const arr = [...out];
  return arr.filter((r) => !arr.some((o) => o !== r && o.startsWith(r + '.')));
}

// 一跳别名展开：`const keys = r.data.map(...)` ⇒ keys 的引用面含 r.data。
function expandRefs(refs, aliases) {
  const out = new Set(refs);
  for (const r of refs) {
    const root = r.split('.')[0];
    const alias = aliases.get(root);
    if (alias) for (const a of alias) out.add(a);
  }
  // 展开出来的链再吃掉其短链（保留长链由前缀规则负责匹配）
  return out;
}

function prefixMatch(a, b) {
  return a === b || a.startsWith(b + '.') || b.startsWith(a + '.');
}

// 字面量常量名（初值是对象/数组字面量）＋一跳别名表。
// 除本体外还并入文件顶层 const：`const SENSITIVE_KEYS = [...] as const` 这类
// 模块级清单循环恒执行，不该算「集合可空」。
function collectLocalAliases(body, fileLevel) {
  const literalNames = new Set(fileLevel ? fileLevel.literalNames : []);
  const aliases = new Map(fileLevel ? fileLevel.aliases : []);
  const collect = (stmts) => {
    for (const st of stmts) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const nm = d.name.text;
        if (d.initializer && (ts.isObjectLiteralExpression(d.initializer) || ts.isArrayLiteralExpression(d.initializer))) {
          literalNames.add(nm);
        }
        if (d.initializer) aliases.set(nm, collectRefs(d.initializer));
      }
    }
  };
  // 只取 test 体顶层的声明（一跳，够用且不误吞深层临时变量）
  if (body && body.statements) collect(body.statements);
  return { literalNames, aliases };
}

function collectTopLevel(sf, into) {
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name)) continue;
      const init = d.initializer ? unwrap(d.initializer) : null;
      if (init && (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init))) {
        into.literalNames.add(d.name.text);
      }
      if (d.initializer) into.aliases.set(d.name.text, collectRefs(d.initializer));
    }
  }
}

function isLiteralIterable(rawExpr, literalNames, aliases) {
  const expr = unwrap(rawExpr);
  if (ts.isArrayLiteralExpression(expr) || ts.isObjectLiteralExpression(expr)) return true;
  if (ts.isCallExpression(expr)) {
    const fn = expr.expression;
    if (ts.isPropertyAccessExpression(fn) && /^(entries|keys|values)$/.test(fn.name.text)) {
      const arg = expr.arguments[0];
      if (arg && (ts.isObjectLiteralExpression(arg) || ts.isArrayLiteralExpression(arg))) return true;
      if (arg && ts.isIdentifier(arg) && literalNames.has(arg.text)) return true;
      if (arg && ts.isIdentifier(arg)) {
        const init = aliases.get(arg.text);
        if (init && init.some((r) => literalNames.has(r.split('.')[0]))) return true;
      }
    }
  }
  if (ts.isIdentifier(expr)) {
    if (literalNames.has(expr.text)) return true;
    const init = aliases.get(expr.text);
    if (init && init.some((r) => literalNames.has(r.split('.')[0]))) return true;
  }
  return false;
}
const ASSERT_ROOTS = new Set(['assert', 't', 'expect']);
function assertInfo(call) {
  const fn = call.expression;
  let root = null;
  let method = null;
  if (ts.isIdentifier(fn)) {
    root = fn.text;
    method = '';
  } else if (ts.isPropertyAccessExpression(fn)) {
    let cur = fn;
    const parts = [];
    while (ts.isPropertyAccessExpression(cur)) {
      parts.unshift(cur.name.text);
      cur = cur.expression;
    }
    if (ts.isIdentifier(cur)) {
      root = cur.text;
      method = parts.join('.');
    }
  }
  if (!root) return null;
  const isAssertor = root === 'assert' || method === 'assert' || (root === 't' && method && method.startsWith('assert'));
  if (!isAssertor) return null;
  const m = (method.split('.').pop() || root).toLowerCase();
  return { call, method: m, tolerant: isTolerantCodeAssert(call) };
}

// 「多值宽容接受式」断言：`assert.ok([0, 403].includes(r.code))` 这类把两种结局都算过
// —— 它证明不了任何一侧真实发生，不得充当护栏。
function isTolerantCodeAssert(call) {
  const a = call.arguments[0];
  if (!a || !ts.isCallExpression(a)) return false;
  const fn = a.expression;
  if (!ts.isPropertyAccessExpression(fn) || fn.name.text !== 'includes') return false;
  return ts.isArrayLiteralExpression(fn.expression) && fn.expression.elements.length > 1;
}

function containsAssert(node) {
  let found = false;
  const walk = (n) => {
    if (found) return;
    if (ts.isCallExpression(n) && assertInfo(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(node);
  return found;
}

function scanFile(tsSrc, relPath) {
  const src = fs.readFileSync(tsSrc, 'utf8');
  const sf = ts.createSourceFile(tsSrc, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hits = [];
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const fileLevel = collectLocalAliases(null, null);
  collectTopLevel(sf, fileLevel);

  // import 进来的绑定名＝模块级常量根，只许出现在 subject 侧，不得充当护栏（见档头护栏 4 ★ 条）。
  const importedRoots = new Set();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause) continue;
    const ic = st.importClause;
    if (ic.name) importedRoots.add(ic.name.text);
    const nb = ic.namedBindings;
    if (!nb) continue;
    if (ts.isNamespaceImport(nb)) importedRoots.add(nb.name.text);
    else for (const e of nb.elements) importedRoots.add((e.propertyName || e.name).text);
  }

  const isTestCall = (call) => {
    const fn = call.expression;
    let root = null;
    const parts = [];
    let cur = fn;
    while (ts.isPropertyAccessExpression(cur)) {
      parts.unshift(cur.name.text);
      cur = cur.expression;
    }
    if (ts.isIdentifier(cur)) {
      root = cur.text;
      parts.unshift(cur.text);
    }
    if (root !== 'test') return null;
    if (parts.some((p) => p === 'skip' || p === 'todo')) return null;
    const args = call.arguments;
    const cb = args.length ? args[args.length - 1] : null;
    if (!cb || !(ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) return null;
    const nameArg = args[0];
    const title = nameArg && ts.isStringLiteral(nameArg) ? nameArg.text : null;
    return { cb, title: title || '(无名用例)', line: lineOf(call.getStart(sf)) };
  };

  const visitTests = (node) => {
    ts.forEachChild(node, (n) => {
      if (ts.isCallExpression(n)) {
        const info = isTestCall(n);
        if (info && info.title) analyzeTest(n, info);
      }
      visitTests(n);
    });
  };

  function analyzeTest(callNode, info) {
    const body = info.cb.body;
    if (!ts.isBlock(body)) return;
    const { literalNames, aliases } = collectLocalAliases(body, fileLevel);

    // 1) 走一遍，给每个 assert 记条件链
    const asserts = [];
    const walk = (n, chain) => {
      if (ts.isCallExpression(n)) {
        const ai = assertInfo(n);
        if (ai) {
          asserts.push({ node: n, chain, tolerant: ai.tolerant, method: ai.method });
          return;
        }
      }
      let next = chain;
      if (ts.isIfStatement(n)) {
        const condIds = collectRefs(n.expression);
        next = chain.concat([{ kind: 'if', cond: condIds, node: n }]);
      } else if (ts.isForOfStatement(n) || ts.isForInStatement(n)) {
        const expr = ts.isForOfStatement(n) ? n.expression : n.expression;
        next = chain.concat([{ kind: 'for', iterable: expr, node: n }]);
      } else if (ts.isForStatement(n)) {
        const cond = n.condition ? collectRefs(n.condition) : [];
        next = chain.concat([{ kind: 'for-plain', cond, node: n }]);
      } else if (ts.isWhileStatement(n) || ts.isDoStatement(n)) {
        next = chain.concat([{ kind: 'while', cond: collectRefs(n.expression), node: n }]);
      } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
                 n.expression.name.text === 'forEach') {
        next = chain.concat([{ kind: 'for', iterable: n.expression.expression, node: n }]);
      } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
                 ts.isExpressionStatement(n.parent)) {
        next = chain.concat([{ kind: 'and', cond: collectRefs(n.left), node: n }]);
      } else if (ts.isCaseClause(n) || ts.isDefaultClause(n)) {
        next = chain.concat([{ kind: 'switch', cond: [], node: n }]);
      }
      // 不跨函数边界（test 体内定义的 helper 由 helper 自己的判定负责）
      if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) && n !== info.cb) return;
      ts.forEachChild(n, (c) => walk(c, next));
    };
    for (const st of body.statements) walk(st, []);

    // 2) 「必执行」断言集合 = 无条件链，或链上全是字面量集合循环
    const runGuaranteed = (chain) =>
      chain.every((lk) => lk.kind === 'for' && isLiteralIterable(lk.iterable, literalNames, aliases));

    const guardRefs = new Set();
    for (const a of asserts) {
      if (a.tolerant || !runGuaranteed(a.chain)) continue;
      for (const r of assertArgRefs(a.node)) {
        for (const e of expandRefs([r], aliases)) {
          if (!importedRoots.has(e.split('.')[0])) guardRefs.add(e);
        }
      }
    }

    // 3) 逐条条件断言判护栏
    const bad = [];
    for (const a of asserts) {
      if (!a.chain.length) continue;
      if (runGuaranteed(a.chain)) continue;
      // subject：最外层循环的可迭代对象；if/while 则取条件引用 ∪ 该断言自身实参
      let subjects = [];
      const outer = a.chain[0];
      if (outer.kind === 'for') {
        if (isLiteralIterable(outer.iterable, literalNames, aliases)) continue;
        subjects = collectRefs(outer.iterable);
      } else if (outer.kind === 'for-plain' || outer.kind === 'while' || outer.kind === 'and') {
        subjects = outer.cond.slice();
      } else if (outer.kind === 'switch') {
        subjects = [];
      } else {
        subjects = collectRefs(outer.node.expression).slice();
      }
      // 护栏 1：if 有 else 且 else 内有 assert
      if (outer.kind === 'if' && outer.node.elseStatement && containsAssert(outer.node.elseStatement)) continue;
      // 护栏 3：幂等播种（条件里的本地变量在本分支体内被赋值）
      const assigned = new Set();
      const findAssign = (n) => {
        if (ts.isBinaryExpression(n) && n.left && ts.isIdentifier(n.left)) assigned.add(n.left.text);
        if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) {
          if (ts.isIdentifier(n.operand)) assigned.add(n.operand.text);
        }
        ts.forEachChild(n, findAssign);
      };
      findAssign(outer.node);
      if (subjects.some((s) => assigned.has(s.split('.')[0]))) continue;
      // 护栏 4：同 subject 必执行断言
      const own = assertArgRefs(a.node);
      const keys = subjects.concat(outer.kind === 'if' ? own : []);
      const hitGuard = keys.filter((k) => [...guardRefs].some((g) => prefixMatch(k, g)));
      if (hitGuard.length) {
        if (DEBUG) console.log(`  [guarded] ${info.title} @${lineOf(a.node.getStart(sf))} ${outer.kind} keys=${keys.join(',')} 命中护栏=${hitGuard.join(',')} guardRefs=${[...guardRefs].join(',')}`);
        continue;
      }
      if (DEBUG) console.log(`  [HIT] ${info.title} @${lineOf(a.node.getStart(sf))} ${outer.kind} keys=${keys.join(',')} guardRefs=${[...guardRefs].join(',')}`);
      if (!keys.length) continue; // 无可定位 subject（如 switch）：交给人核，不在本守卫执法
      bad.push({
        line: lineOf(a.node.getStart(sf)),
        subject: keys.join(','),
        kind: outer.kind,
        text: a.node.getText(sf).replace(/\s+/g, ' ').slice(0, 110),
      });
    }
    if (bad.length) hits.push({ file: relPath, title: info.title, line: info.line, bad });
  }

  visitTests(sf);
  return hits;
}

function listSpecs(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) out.push(...listSpecs(p));
    else if (name.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

function main() {
  const specs = listSpecs(TESTS_DIR);
  const all = [];
  for (const p of specs) {
    all.push(...scanFile(p, path.relative(ROOT, p).split(path.sep).join('/')));
  }
  const snapshot = process.argv.includes('--snapshot');
  const jsonIdx = process.argv.indexOf('--json');
  if (jsonIdx > -1 && process.argv[jsonIdx + 1]) {
    fs.writeFileSync(process.argv[jsonIdx + 1], JSON.stringify(all, null, 2));
  }
  const entries = all
    .map((h) => `${h.file}::${h.title}|${h.bad.length}`)
    .sort();

  if (snapshot) {
    const head = [
      '# Japa 用例「断言被控制流吞掉」棘轮基线（R7 甲，2026-10-02 测试用例实现深度审计 §3）。',
      '# 判据本体：scripts/check-japa-assert-shape.js（claim-level：被 for/if 吞掉的断言若自身主张',
      '#   无同尺护栏即命中；同用例别处的硬断言只钉别的 claim，不算护栏）。',
      '# 条目格式：`文件::用例标题|命中断言数`。',
      '# 只降不升：新命中 ⇒ 判红；条目已修好/标题改名 ⇒ 也判红（跑 --snapshot 下压），防基线变永久豁免。',
      `# 现值：${entries.length} 个用例 / ${entries.reduce((a, e) => a + Number(e.split('|')[1]), 0)} 条无护栏条件断言` +
        `（${specs.length} 个 spec 文件全量扫描）。`,
      '# 人核：审计扫描器（scripts/tmp/audit2/japa）A2_vacuous 桶 15 例逐条人核后，9 例为误报',
      '#   （误报清单与理由钉在 tests/test_japa_assert_shape.py 金标表，防口径漂移）。',
      '',
    ];
    fs.writeFileSync(BASELINE, head.concat(entries).join('\n') + '\n');
    console.log('[japa-assert-shape] 基线已重建：' + entries.length + ' 条目');
    return 0;
  }

  console.log(`[japa-assert-shape] 扫描 ${specs.length} 个 spec，命中 ${entries.length} 个用例` +
    `（无护栏条件断言 ${entries.reduce((a, e) => a + Number(e.split('|')[1]), 0)} 条）`);
  if (!fs.existsSync(BASELINE)) {
    if (entries.length) {
      console.error('[japa-assert-shape] 基线缺失但命中非空——跑 --snapshot 建线，不许删守卫');
      return 1;
    }
    console.log('[japa-assert-shape] ✅ 零命中且无基线（体例要求先建线，此处放行）');
    return 0;
  }
  const readBase = () => {
    const set = new Set();
    for (const ln of fs.readFileSync(BASELINE, 'utf8').split('\n')) {
      const t = ln.trim();
      if (!t || t.startsWith('#')) continue;
      set.add(t);
    }
    return set;
  };
  const base = readBase();
  const cur = new Set(entries);
  const grown = [...cur].filter((k) => !base.has(k)).sort();
  const stale = [...base].filter((k) => !cur.has(k)).sort();
  for (const k of grown) console.error('[japa-assert-shape] 棘轮失守·新增无护栏条件断言：' + k);
  for (const k of stale) console.error('[japa-assert-shape] 棘轮失守·基线空转条目：' + k + '（已修好请跑 --snapshot 下压）');
  if (grown.length || stale.length) return 1;
  console.log('[japa-assert-shape] ✅ 棘轮守住（只降不升，当前 ' + entries.length + ' 条目）');
  return 0;
}

process.exit(main());
