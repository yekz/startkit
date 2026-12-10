#!/usr/bin/env node
/**
 * wx 桩面覆盖对账（测试用例实现深度审计，**R9 甲**：只改暴露方式＋棘轮）。
 *
 * 一句话：产品码里调用了、但 `tests/miniprogram/harness.js` 没有显式落桩的 `wx.*` API，
 * 会落进 `harness.js` 尾部的 Proxy 兜底。** 老板改裁 R9 甲**：兜底不再是「静默 no-op」，
 * 它按真机语义发回调（`success`→`complete`，可切 `fail`；监听类只登记）。⇒ 「空转计绿」这一格已封。
 * 但兜底给的是**万能空读数**，不是该接口的真实返回形状，所以未落桩面仍要量、仍要钉：
 * 本脚本数「落进兜底」的量并钉住**只降不升**。
 *
 * 判据（两条都算红）：
 *   ① 基线外新出现的 API 名（＝产品码新调了一个 harness 没桩的 API）；
 *   ② 同名 API 的调用位点数高于基线（＝同一枚没桩的 API 又多了个调用点）；
 *   ③ 基线里的 API 名已不再出现（空转条目）⇒ 同样判红，逼补桩者删条目（防基线变永久豁免）。
 *
 * 用法（node 由 pre-commit 的 `$NODE` 提供，门禁侧走 `NODE_EXE`）：
 *   node scripts/check_wx_stub_coverage.mjs                 # 对账，rc≠0 即棘轮失守
 *   node scripts/check_wx_stub_coverage.mjs --snapshot      # 重写基线（补桩下压后用，须随批提交）
 *   node scripts/check_wx_stub_coverage.mjs --root DIR      # 指向副本树（守卫的守卫自证用）
 *   node scripts/check_wx_stub_coverage.mjs --json          # 机器读输出
 *
 * 口径与限制（如实写明，别把它当成「运行时真实 miss 面」）：
 *   · 本脚本是**静态**对账：数的是「产品码写了这个调用」，不是「某条用例跑到了它」；
 *     运行时真发生了几次 miss 看 `global.__unstubbedWx`（harness 尾部同一口径记账）。
 *   · 桩名识别＝对 `const wx = {` 做花括号配对后取深度 0 的键，`wx.cloud` 子对象单独取；
 *     新增桩请写在对象顶层（缩进 2），写在嵌套对象里的键不会被认成桩。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const getFlag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? null : argv[i + 1];
};
const ROOT = getFlag('root') || path.resolve(HERE, '..');
const BASELINE = path.resolve(ROOT, getFlag('baseline') || 'scripts/wx_stub_baseline.json');
const SNAPSHOT = argv.includes('--snapshot');
const AS_JSON = argv.includes('--json');

const HARNESS = path.join(ROOT, 'tests', 'miniprogram', 'harness.js');
const PRODUCT_DIR = path.join(ROOT, 'miniprogram');
const SKIP_DIRS = new Set(['node_modules', '.build', 'typings']);

/** 从 harness.js 源码取「显式落桩」的 wx API 名（花括号配对，深度 0 的键）。 */
function harnessStubs(src) {
  const start = src.indexOf('const wx = {');
  if (start === -1) throw new Error('harness.js 里找不到 `const wx = {`——桩面口径已漂移，脚本必须改');
  const objOpen = src.indexOf('{', start);
  let depth = 0;
  let objClose = -1;
  for (let p = objOpen; p < src.length; p++) {
    if (src[p] === '{') depth++;
    else if (src[p] === '}') { depth--; if (depth === 0) { objClose = p; break; } }
  }
  if (objClose === -1) throw new Error('harness.js 的 wx 桩对象花括号不配对');
  const body = src.slice(objOpen + 1, objClose);
  const stubs = new Set();
  const cloud = new Set();
  let d = 0;
  for (const ln of body.split('\n')) {
    const m = ln.match(/^ {2}([a-zA-Z_$][\w$]*)\s*[(:=]/);
    if (d === 0 && m) stubs.add(m[1]);
    d += (ln.match(/\{/g) || []).length - (ln.match(/\}/g) || []).length;
  }
  stubs.delete('_default');
  const cm = src.match(/cloud:\s*\{([\s\S]*?)\n {2}\},/);
  if (cm) for (const k of cm[1].matchAll(/^ {4}([a-zA-Z_$][\w$]*)\s*[(:=]/gm)) cloud.add(k[1]);
  return { stubs, cloud };
}

/** 走产品码目录，返回 { 未落桩 API → 调用位点数 } 与总位点数。 */
function scan() {
  const src = fs.readFileSync(HARNESS, 'utf8');
  const { stubs, cloud } = harnessStubs(src);
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p); }
      else if (/\.(ts|js)$/.test(e.name) && !e.name.includes('project.config')) files.push(p);
    }
  })(PRODUCT_DIR);
  const sites = new Map();
  let total = 0;
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/wx\.([a-zA-Z_$][\w$]*)(\.([a-zA-Z_$][\w$]*))?\s*[(.]/g)) {
      const top = m[1];
      const key = m[3] ? `${m[1]}.${m[3]}` : m[1];
      if (top === 'cloud' && !m[3]) continue; // 裸 wx.cloud / wx.cloud.env 不是方法调用
      const has = top === 'cloud' ? cloud.has(m[3]) : stubs.has(top);
      if (!has) sites.set(key, (sites.get(key) || 0) + 1);
      total++;
    }
  }
  return { sites, total, stubCount: stubs.size, cloudCount: cloud.size, fileCount: files.length };
}

function violations(cur, baseApis) {
  const bad = [];
  for (const [api, n] of Object.entries(cur).sort()) {
    if (!(api in baseApis)) {
      bad.push(`新增未落桩 wx API：wx.${api}（${n} 个调用位点全部走 Proxy 兜底的万能空读数）——补真桩或显式登记`);
      continue;
    }
    if (n > baseApis[api]) {
      bad.push(`wx.${api} 未落桩位点数上涨：基线 ${baseApis[api]} → 现值 ${n}（棘轮只降不升）`);
    }
  }
  for (const api of Object.keys(baseApis)) {
    if (!(api in cur)) bad.push(`基线空转条目：wx.${api} 已不再被产品码调用或已补桩——请删条目/跑 --snapshot 下压`);
  }
  return bad;
}

function main() {
  if (!fs.existsSync(PRODUCT_DIR) || !fs.existsSync(HARNESS)) {
    console.error(`[wx-stub] 扫描面缺失：${PRODUCT_DIR} / ${HARNESS}`);
    return 2;
  }
  const { sites, total, stubCount, cloudCount, fileCount } = scan();
  const cur = Object.fromEntries([...sites.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  const noStub = Object.values(cur).reduce((a, b) => a + b, 0);
  if (SNAPSHOT) {
    const doc = {
      _说明: 'wx 未落桩 API 棘轮基线（scripts/check_wx_stub_coverage.mjs 生成，tests/test_wx_stub_coverage.py 消费）。键＝wx API 名，值＝该产品码里落进 harness Proxy 兜底的调用位点数。兜底自 2026-10-17 起会按真机语义发回调，但回的是万能空读数而非该接口的真实形状，故本表仍只降不升；补桩或调用消失后跑 --snapshot 下压。',
      apis: cur,
    };
    fs.writeFileSync(BASELINE, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    console.log(`[wx-stub] 已写基线 ${path.relative(ROOT, BASELINE)}：${Object.keys(cur).length} 枚 API／${noStub} 个位点`);
    return 0;
  }
  if (!fs.existsSync(BASELINE)) {
    console.error(`[wx-stub] 基线缺失：${BASELINE}（不许靠删守卫跑绿，跑 --snapshot 建线）`);
    return 1;
  }
  const doc = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  const bad = violations(cur, doc.apis || {});
  if (AS_JSON) {
    console.log(JSON.stringify({ stubs: stubCount, cloudStubs: cloudCount, sites: total, unstubbed: noStub, apis: cur, files: fileCount, violations: bad }, null, 2));
  } else {
    console.log(`[wx-stub] 显式桩 ${stubCount} 枚（+ cloud ${cloudCount}）｜产品码 wx.* 位点 ${total}（${fileCount} 文件）｜落进 Proxy 兜底（万能空读数）${noStub}＝${(noStub / total * 100).toFixed(1)}%，API ${Object.keys(cur).length} 枚`);
    for (const [api, n] of Object.entries(cur)) console.log(`  wx.${api} ×${n}`);
  }
  if (bad.length) {
    for (const b of bad) console.error(`[wx-stub] 棘轮失守：${b}`);
    return 1;
  }
  if (!AS_JSON) console.log('[wx-stub] 棘轮持平或已下压 ✅（下压请跑 --snapshot 并提交基线）');
  return 0;
}

process.exit(main());
