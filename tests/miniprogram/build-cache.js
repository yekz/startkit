'use strict';
/**
 * .build 编译缓存纯函数模块（ARCH-10）。
 *
 * 职责：把「缓存新鲜度判定」从 harness.js 抽成**无副作用纯函数**（不写仓库、不跑 tsc），
 * 供两个消费方复用同一份口径（反模式根治）：
 *   1. harness.js compile() 消费真实路径（.build/manifest.json 读写 + 锁 + tsc 在 harness 侧）；
 *   2. tests/test_build_cache_fresh.py 经 `node -e require('./build-cache')` 探针做守卫的守卫
 *      （篡改源码 hash 样本必须改变 key / 伪 manifest 篡改必须判不新鲜）。
 *
 * 机制（架构师方案 A2.6）：
 *   - 新鲜度 = manifest.key === 当前 key（**内容 hash，mtime 不再参与**——根治
 *     08-21 跑旧实现 / 08-23 孤儿产物 两类 mtime 判定缺陷）。
 *   - key = sha256( 按相对路径排序的 [relPath:contentSha256]… + '|tsconfig:' + sha256(tsconfig) )。
 *   - 只 hash .ts 源码 + tsconfig；静态资源（.wxml/.wxss/.json）仍走逐文件 mtime 拷贝
 *     （harness.syncStaticAssets，与缓存独立）。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const CACHE_VERSION = 2;

/** sha256 hex。 */
function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * 计算缓存 key（纯函数）。
 * @param {{rel:string, sha:string}[]} entries 参与编译的 .ts 源码条目（rel 为相对根 posix 路径）
 * @param {string} tsconfigSha tsconfig.sim.json 内容 sha256
 * @returns {string}
 */
function computeCacheKey(entries, tsconfigSha) {
  const sorted = entries
    .slice()
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const parts = sorted.map((e) => `${e.rel}:${e.sha}`);
  return sha256(parts.join('\n') + '\n|tsconfig:' + tsconfigSha);
}

/**
 * 扫描目录树，收集全部 .ts 源码条目 [{rel, sha}]（只读；root 可注入供探针用）。
 * @param {string} root 源码根（真实=miniprogram；探针=tmp 样本树）
 * @param {string[]} roots 参与编译的根条目（文件或目录，相对 root）
 * @returns {{rel:string, sha:string}[]}
 */
function collectSourceEntries(root, roots) {
  const entries = [];
  const walk = (rel) => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return;
    const st = fs.statSync(abs);
    if (st.isFile()) {
      if (rel.endsWith('.ts')) {
        entries.push({ rel: rel.replace(/\\/g, '/'), sha: sha256(fs.readFileSync(abs)) });
      }
    } else if (st.isDirectory()) {
      for (const name of fs.readdirSync(abs)) walk(path.join(rel, name));
    }
  };
  for (const d of roots) walk(d);
  return entries;
}

/**
 * 解析 manifest 文本 → 对象；非法/版本不符 → null（fail-closed：宁重编不误判新鲜）。
 * @param {string} text
 * @returns {{version:number, key:string, builtAt?:string, files?:Record<string,string>}|null}
 */
function parseManifest(text) {
  try {
    const m = JSON.parse(text);
    if (!m || m.version !== CACHE_VERSION || typeof m.key !== 'string' || !m.key) return null;
    return m;
  } catch (e) {
    return null;
  }
}

/**
 * 新鲜度判定（纯函数）：manifest 非空且 key === 当前 key → 新鲜（可复用 .build）。
 *
 *  补**产物存在性校验**（待办 L65 第 7 类）：key 只反映「源码集合 + tsconfig」，
 * 不反映产物是否真在盘上。manifest 先于产物写入、或 .build 被外部清理/部分损坏时，
 * key 仍相等而 .js 已缺 → 旧口径误判 fresh 跳过 tsc，43 个页面齐报「编译产物不存在」，
 * 且因 MP_REBUILD 需显式指定、排查成本极高。故允许调用方传入 buildDir：
 * 非空时对 manifest.files 登记的全部产物逐个 existsSync，任一缺失即判不新鲜（fail-closed）。
 *
 * @param {object|null} manifest parseManifest 产物（null = 不新鲜）
 * @param {string} currentKey 当前源码计算出的 key
 * @param {string} [buildDir] 产物根（.build）。**可选**：不传则只比 key，
 *        保持纯函数语义，供 tests/test_build_cache_fresh.py 探针向后兼容。
 * @returns {boolean}
 */
function manifestFresh(manifest, currentKey, buildDir) {
  if (!manifest || manifest.key !== currentKey) return false;
  if (!buildDir) return true;
  const files = manifest.files;
  // version 2 的 manifest 必带非空 files；无 files / 空清单 → 无可复用产物 → 不新鲜
  if (!files || typeof files !== 'object' || Object.keys(files).length === 0) return false;
  for (const rel of Object.keys(files)) {
    if (!fs.existsSync(path.join(buildDir, rel))) return false;
  }
  return true;
}

module.exports = {
  CACHE_VERSION,
  sha256,
  computeCacheKey,
  collectSourceEntries,
  parseManifest,
  manifestFresh,
};
