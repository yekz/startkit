// @app/common ESM 入口 —— 供 Vite / ESM 环境（server tsx、admin-web vite）使用
// **导出集合与 index.js（CJS，供小程序 require）逐名一致**，index.d.ts 同步；三面对账守卫
// = tests/test_common_export_surface.py（改一端入口导出必须同批改另两端，否则门禁红）。
// 子模块 .mjs 均 export default {...}，此处用默认导入拿对象。
import logger from './logger.mjs';
import errorMap from './error-map.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const OFFSET_MS = 8 * 60 * 60 * 1000;

export function east8Today() {
  return new Date(Date.now() + OFFSET_MS).toISOString().slice(0, 10);
}
export function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(String(dateStr).slice(0, 10) + 'T00:00:00+08:00').getTime();
  const base = new Date(east8Today() + 'T00:00:00+08:00').getTime();
  return Math.round((target - base) / DAY_MS);
}
export function pad(n) { return String(n).padStart(2, '0'); }
export function formatDate(iso) { return iso ? String(iso).slice(0, 10) : ''; }

// 星期几（1=周一 … 7=周日，三端唯一实现）。东八墙钟的 date-only 串按**伪 UTC** 解析后取
// getUTCDay —— 结果与进程/设备 TZ 无关。原各端 `new Date(date + 'T00:00:00+08:00').getDay()`
// 让 getDay() 按本地时区解释该时刻，TZ≠东八即整体错一天（U-P1-16，实测 TZ=UTC 下 old=3/new=4）。
// 与 index.js（CJS，小程序 require 那一份）实现体逐字一致，守卫 tests/test_batch_c_guard.py。
function weekdayOf(date) {
  const w = new Date(String(date).slice(0, 10) + 'T00:00:00Z').getUTCDay();
  return w === 0 ? 7 : w;
}
/** 是否周六日（同 weekdayOf 口径：6=周六、7=周日）。 */
export function isWeekend(date) {
  return weekdayOf(date) >= 6;
}

// 「永不过期」保质期哨兵：落库即此值，读侧一律短路显示「永不过期」而非距今天数。
// 三端唯一源——小程序 miniprogram/utils/constants.ts 与后台 admin-web/src/utils/format.ts 均消费本常量。
export const NEVER_EXPIRE_DATE = '2999-12-31';

// ── datetime 归一化（MySQL 时代，Lucid prepare 钩子）───────────────────────────
// 覆盖 4 种输入：已目标格式 / ISO 带 T/Z / Unix 毫秒戳字符串 / 纯数字
function _fmtEast8(d) {
  // d.getTime() 是绝对 UTC 时间戳 → 直接 +8h 再用 getUTC* 就是东八区时间
  const cn = new Date(d.getTime() + OFFSET_MS);
  const PAD = (n) => String(n).padStart(2, '0');
  return `${cn.getUTCFullYear()}-${PAD(cn.getUTCMonth() + 1)}-${PAD(cn.getUTCDate())} ${PAD(cn.getUTCHours())}:${PAD(cn.getUTCMinutes())}:${PAD(cn.getUTCSeconds())}`;
}
export function normalizeDateTime(v) {
  if (typeof v !== 'string' || !v) return v;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) return v;
  if (/^\d{13}(\.\d+)?$/.test(v)) {
    const d = new Date(Number(v));
    return Number.isNaN(d.getTime()) ? v : _fmtEast8(d);
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return _fmtEast8(d);
}
export const createLogger = logger.createLogger;

export const isUnauthorized = errorMap.isUnauthorized;
export const normalize = errorMap.normalize;

// ── 缩略图 URL 派生（服务端预生成 thumbs/<档>/…；方案 docs/方案/-服务端图片缩略图方案.md）──
// 规则 / 档位 / 消费面 / fail-safe / 目录名不带点之理由（flydrive KeyNormalizer 剥首尾点）与 index.js 同源，
// 改一处须三入口同改（CJS/ESM/类型）。
const THUMB_DIR = 'thumbs';
const THUMB_TIER_NAMES = ['sm', 'md'];
// 缩略发射格式＝webp（与 index.js 同源；⑤⑥）
const THUMB_EXT = '.webp';
// 凭证子目录名（包内私有；权威源 server/app/services/upload.ts::CREDENTIALS_SUBDIR，守卫逐字对账）
const UPLOADS_CREDENTIALS_DIR = 'credentials';
function isThumbTier(tier) { return THUMB_TIER_NAMES.indexOf(tier) !== -1; }
function withThumbExt(rel) {
  const dot = rel.lastIndexOf('.');
  const slash = rel.lastIndexOf('/');
  const stem = dot > slash ? rel.slice(0, dot) : rel;
  return stem + THUMB_EXT;
}
export function thumbRelPath(rel, tier) {
  if (!rel || typeof rel !== 'string' || !isThumbTier(tier)) return rel;
  if (rel.charAt(0) === '/') return rel;
  if (rel.indexOf(THUMB_DIR + '/') === 0) return rel; // 已是缩略图路径（幂等）
  return THUMB_DIR + '/' + tier + '/' + withThumbExt(rel);
}
export function thumbUrl(url, tier) {
  if (!url || typeof url !== 'string' || !isThumbTier(tier)) return url;
  if (url.indexOf('/uploads/') !== 0) return url;
  // 凭证类不产缩略：派生的 thumbs/credentials/* 必 404，且 withThumbExt 会剪掉 `?e=&s=` 签名
  if (url.indexOf('/uploads/' + UPLOADS_CREDENTIALS_DIR + '/') === 0) return url;
  return '/uploads/' + thumbRelPath(url.slice('/uploads/'.length), tier);
}

// ---- 上传引用形态（三端单源判据：写侧拒收 ＋ 读侧渲染兜底共用；规则明细见 index.js 同段注释）----
export function isUploadRef(url) {
  if (!url || typeof url !== 'string') return false;
  const s = url.trim();
  if (!s) return false;
  if (s.indexOf('https://') === 0) return true;
  if (s.indexOf('/uploads/') === 0) return s.length > '/uploads/'.length;
  if (s.indexOf('uploads/') === 0) return s.length > 'uploads/'.length;
  return false;
}

// ---- TeamScope（跨端统一 team 作用域）----
export const ALL_TEAMS = '__all__';
export function isAllTeams(scope) { return scope === ALL_TEAMS; }
export function normalizeTeamScope(scope) {
  if (scope == null || scope === '' || scope === ALL_TEAMS) return undefined;
  return String(scope);
}
