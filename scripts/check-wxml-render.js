// 渲染层边界守卫（L4 补闸，正式固化）。
//
// 由 scripts/tmp/scan-page-render.js 提升而来：
//   - 对 pages/ 下全部页面逐一 simulate 渲染，捕获「component t-* not found / parse error」等渲染级失败。
//   - 凡渲染失败页面必须已登记在 guards.yaml `rendering.simulate_fail_exempt`，
//     否则 FAIL——防止「渲染失败页面悄悄增多却不被发现」。
//   - 反向：登记了「模拟失败豁免」的页面，若现已能渲染成功，则提醒撤销豁免（豁免只减不增）。
//
// ——但为诚实起见，本正式版仍跑真实 simulate 渲染，结论可信。
//
// 运行：node scripts/check-wxml-render.js    （有未登记失败则退出码 1）
const path = require('path');
const fs = require('fs');
const SH = require(path.resolve(__dirname, '../tests/miniprogram/simulate-harness'));

const MINI = path.resolve(__dirname, '../miniprogram');
const GUARDS = path.resolve(__dirname, '../canon.d/guards.yaml');

function collectPages() {
  const out = [];
  const walk = (dir, relDir) => {
    for (const name of fs.readdirSync(dir)) {
      const fp = path.join(dir, name);
      const rel = relDir ? relDir + '/' + name : name;
      if (fs.statSync(fp).isDirectory()) { walk(fp, rel); continue; }
      if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(rel.slice(0, -3));
    }
  };
  walk(path.join(MINI, 'pages'), 'pages');
  return out.sort();
}

// 从 guards.yaml 读 rendering.simulate_fail_exempt.values（轻量正则，不引 Python）
function readExempt() {
  const text = fs.readFileSync(GUARDS, 'utf-8');
  const m = text.match(/simulate_fail_exempt:\s*[\s\S]*?values:\s*([\s\S]*?)(?:\n\w|$)/);
  if (!m) return [];
  const out = [];
  const re = /-\s*([a-z][a-zA-Z0-9_/-]+)/g;
  let mm;
  while ((mm = re.exec(m[1]))) out.push(mm[1]);
  return out;
}

const pages = collectPages();
const exempt = new Set(readExempt());
const ok = [];
const fail = [];
async function main() {
  // 非 node:test 上下文无 before() 钩子：单轨后 resetDb 恒走桥，须先加载桥。
  await SH.ensureBridgeReady();
  for (const rel of pages) {
    SH.resetDb();
    SH.setupApp({ loggedIn: true });
    let comp = null;
    try {
      comp = SH.renderPage(rel);
      comp.detach();
      ok.push(rel);
    } catch (e) {
      fail.push({ rel, err: e.message.split('\n')[0] });
      try { if (comp) comp.detach(); } catch (_) {}
    }
  }
  console.log('页面总数: ' + pages.length);
  console.log('  渲染成功: ' + ok.length);
  console.log('  渲染失败: ' + fail.length);

  let bad = 0;
  if (fail.length) {
    console.log('\n== 渲染失败明细（L4 盲区）==');
    for (const x of fail) {
      const inExempt = exempt.has(x.rel) ? '（已登记豁免）' : '（⚠️ 未登记豁免！）';
      console.log('  ' + x.rel + ' : ' + x.err + ' ' + inExempt);
      if (!exempt.has(x.rel)) bad++;
    }
  }

  // 反向：已豁免但现已渲染成功的页面 —— 提示撤销豁免
  const stale = [...exempt].filter((r) => !fail.some((x) => x.rel === r));
  if (stale.length) {
    console.log('\n== 已豁免但现已渲染成功的页面（建议从 guards.yaml 撤销豁免）==');
    for (const r of stale) console.log('  ' + r);
  }

  if (bad > 0) {
    console.log('\n❌ 存在 ' + bad + ' 个渲染失败页面未登记豁免，请补 guards.yaml rendering.simulate_fail_exempt');
    process.exit(1);
  }
  if (fail.length === 0) {
    console.log('\n✅ 全部页面渲染成功，simulate 边界已全部消除');
  }
  process.exit(0);
}

main();