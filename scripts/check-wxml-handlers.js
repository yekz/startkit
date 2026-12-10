// A 类硬 bug 守卫：页面 WXML 事件绑定 handler 是否存在对应页面方法（正式固化）。
//
// 由 scripts/tmp/scan-page-handlers.js 提升而来（tmp 诊断脚本 → 正式守卫）：
//   - 判据不变：harness.loadPage 真实加载页面后 typeof page[handler] 判定——运行时判定
//     天然穿透 Behavior（confirmBehavior 的 _cfOk/_cfCancel/_cfInput 等已合并到页面实例上），
//     无需、也不该再静态扣 methods 块。
//   - 新增退出码：存在任一 handler 缺失（A 类真 bug）→ process.exit(1)。供 pytest 断言。
//
// 背景（判据失真治理）：WXML bind:tap="xxx" 但页面无 xxx 方法 = 用户点下去直接报错，
// 此类「点一下就崩」此前无任何机器闸门。本守卫把它钉死（A=0 固化，防回潮）。
//
//  测试用例实现深度审计，**R6 乙**：扫描范围外的 `components/**`＋
// `custom-tab-bar` 也纳入判定，但**不并入 A=0 口径**——它们对照
// `tests/wxml_extra_handlers_baseline.txt`（存量豁免台账）走棘轮：新增缺失判红、
// 基线空转判红（逼下压）。为什么不直接扩 A=0：那会把一批「合法 triggerEvent 转发／
// 存量真缺方法」一次性拉进红数，污染既有 A=0 口径，也就没人敢跑这一步了。
//
// 运行：node scripts/check-wxml-handlers.js            （A 类缺失或范围外棘轮失守 → 退出码 1）
//       node scripts/check-wxml-handlers.js --snapshot-extra   （重建范围外基线，需 DB）
const path = require('path');
const fs = require('fs');
const H = require(path.resolve(__dirname, '../tests/miniprogram/harness'));

const MINI = path.resolve(__dirname, '../miniprogram');
const EXTRA_BASELINE = path.resolve(__dirname, '../tests/wxml_extra_handlers_baseline.txt');
// 范围外根目录（A=0 只扫 pages/，本表里的目录走棘轮对照）
const EXTRA_ROOTS = ['components', 'custom-tab-bar'];

// 提取页面 WXML 的事件绑定 handler（只扫 pages/，排除 components/）
function collectPageHandlers() {
  return collectUnder('pages');
}

// 同一正则、同一 walk，只是换根目录——两面的判据必须只有一个口径
// --ghost="<relkey>|<handler>"（可重复，relkey＝wxml 相对 miniprogram/ 去后缀的路径）：
// 扫描时给该 wxml 追加一条「绑定了不存在方法」的行，用于「守卫的守卫」反证。
// 为什么需要它：反证原靠**真写盘**给页面塞幽灵 handler，这使两个用例必须串行（跨进程
// 并行会让别的 worker 读到脏源码，审计 §四 P2）。改成内存注入后测试对仓库
// 只读 ⇒ 可出串行组（效率审计 §9.13）。默认不传 ⇒ 与改动前逐字节同行为。
const GHOSTS = new Map();
for (const _a of process.argv.slice(2)) {
  const _m = /^--ghost=(.+)\|([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(_a);
  if (_m) GHOSTS.set(_m[1], _m[2]);
}

function collectUnder(relRoot) {
  const result = {};
  const walk = (dir, relDir) => {
    for (const name of fs.readdirSync(dir)) {
      const fp = path.join(dir, name);
      const rel = relDir ? relDir + '/' + name : name;
      if (fs.statSync(fp).isDirectory()) { walk(fp, rel); continue; }
      if (name.endsWith('.wxml')) {
        let text = fs.readFileSync(fp, 'utf-8');
        const _ghost = GHOSTS.get(rel.slice(0, -5));
        if (_ghost) text += `\n<view bind:tap="${_ghost}">x</view>\n`;
        const handlers = new Set();
        const re = /\b(?:bind|catch):?[a-z]+\s*=\s*"([a-zA-Z_$][a-zA-Z0-9_$]*)"/g;
        let m;
        while ((m = re.exec(text))) handlers.add(m[1]);
        if (handlers.size) result[rel.slice(0, -5)] = [...handlers];
      }
    }
  };
  const abs = path.join(MINI, relRoot);
  if (fs.existsSync(abs)) walk(abs, relRoot);
  return result;
}

function collectExtraHandlers() {
  const result = {};
  for (const root of EXTRA_ROOTS) Object.assign(result, collectUnder(root));
  return result;
}

// 基线文件：每行 `组件路径|handler`，# 与空行为注释
function loadExtraBaseline() {
  if (!fs.existsSync(EXTRA_BASELINE)) return null;
  const set = new Set();
  for (const ln of fs.readFileSync(EXTRA_BASELINE, 'utf-8').split('\n')) {
    const s = ln.trim();
    if (s && !s.startsWith('#')) set.add(s);
  }
  return set;
}

H.compile();
const pages = collectPageHandlers();
let total = 0, missing = 0, ok = 0;
const missingList = [];

async function main() {
  // 非 node:test 上下文无 before() 钩子：单轨后 resetDb 恒走桥，须先加载桥。
  await H.ensureBridgeReady();
  const extra = collectExtraHandlers();
  // 与改造前逐字同口径：加载失败计 1 条缺失、不计入 total；每个 handler 各计 total/ok/missing
  async function scanInto(map, sink) {
    const stats = { total: 0, ok: 0, missing: 0 };
    for (const rel of Object.keys(map)) {
      const handlers = map[rel];
      H.resetDb();
      H.setupApp({});
      let page;
      try {
        page = H.loadPage(rel);
      } catch (e) {
        sink.push({ rel, handler: '(加载失败)', err: e.message });
        stats.missing++;
        continue;
      }
      for (const h of handlers) {
        stats.total++;
        if (typeof page[h] === 'function') stats.ok++;
        else { stats.missing++; sink.push({ rel, handler: h, err: 'typeof 非 function' }); }
      }
    }
    return stats;
  }
  const pageStats = await scanInto(pages, missingList);
  total = pageStats.total;
  missing = pageStats.missing;
  ok = pageStats.ok;

  const extraList = [];
  const extraStats = await scanInto(extra, extraList);
  console.log('范围外（components/custom-tab-bar）绑定 ' + (extraStats.total + extraStats.missing) +
    ' 处，判定缺失 ' + extraList.length + ' 处');

  if (process.argv.includes('--snapshot-extra')) {
    const header = [
      '# WXML 事件绑定「扫描范围外面」（components/** ＋ custom-tab-bar）棘轮基线——scripts/check-wxml-handlers.js 生成，R6 乙。',
      '# 条目格式：`组件路径（去 .wxml 后缀，同 harness.loadPage 口径）|handler 名`＝当前「绑定无对应方法」的存量清单。',
      '# 只降不升：范围外新出现一条缺失绑定 ⇒ 判红；条目已被修好/绑定已消失 ⇒ 也判红（跑 --snapshot-extra 下压），',
      '# 防基线退化成永久豁免名单。',
      '# 建线时点（2026-10-02）实测＝范围外 **109 处绑定、判定缺失 0 处** ⇒ 本表当前为空，',
      '#   效果等价于「把 A=0 直接扩到组件面」（比原计划的登记豁免更强，且零既存红）。',
      '#   这推翻了审计档 §7 D-3 原先的静态推断（「45 处、可能有相当比例是合法 triggerEvent 转发」）：',
      '#   转发目标确实都在页面/组件 methods 里，运行时判定穿透 Behavior 后 109 处全部命中。',
      '#   将来本表若出现条目，先定性「是真 A 类 bug 还是判据口径问题」再处置，别把条目当豁免签。',
      '# 详见 docs/方案/2026-10-02-测试用例实现深度审计.md §7 D-3 与 §8 R6 落地记录。',
    ];
    fs.writeFileSync(EXTRA_BASELINE, header.concat(
      extraList.map((x) => x.rel + '|' + x.handler).sort()).join('\n') + '\n', 'utf-8');
    console.log('[extra] 已写基线 ' + path.relative(path.resolve(__dirname, '..'), EXTRA_BASELINE) +
      '：' + extraList.length + ' 条');
    process.exit(missing ? 1 : 0);
  }

  const base = loadExtraBaseline();
  if (!base && extraList.length) {
    console.error('[extra] 基线缺失但范围外有 ' + extraList.length + ' 处缺失——跑 --snapshot-extra 建线，不许删守卫');
    process.exit(1);
  }
  const baseSet = base || new Set();
  const curSet = new Set(extraList.map((x) => x.rel + '|' + x.handler));
  const grown = [...curSet].filter((k) => !baseSet.has(k)).sort();
  const stale = [...baseSet].filter((k) => !curSet.has(k)).sort();
  for (const k of grown) console.error('[extra] 棘轮失守·新增缺失绑定：' + k + '（范围外面只降不升）');
  for (const k of stale) console.error('[extra] 棘轮失守·基线空转条目：' + k + '（已修好请跑 --snapshot-extra 下压，防基线变永久豁免）');

  console.log('页面 WXML 绑定 handler 总数: ' + total);
  console.log('  存在（typeof === function）: ' + ok);
  console.log('  缺失（A 类真 bug）: ' + missing);
  if (missingList.length) {
    console.log('\n== A 类缺失明细 ==');
    for (const x of missingList) {
      console.log('  ' + x.rel + ' : ' + x.handler + (x.err ? ' （' + x.err + '）' : ''));
    }
    process.exit(1);
  }
  if (grown.length || stale.length) process.exit(1);
  process.exit(0);
}

main();