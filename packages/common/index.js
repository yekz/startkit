'use strict';
// @app/common —— 三端共享层（建包，file: 独立包 + --install-links 实体安装）
// 职责：跨端函数级共享。**入口导出面 = 真实消费成员**（三入口 index.js／index.mjs／index.d.ts
//       必须同名同集，守卫 tests/test_common_export_surface.py；判到消费为空的导出即删）。
// 包内保留但未从入口导出的模块：cache（缓存原语）/ events（事件总线，直测内部模块）/
//       validate 的 isEnumValue·isFiniteNumber·isRequired·validate 四原语 / logger.LEVELS /
//       error-map.describeError——源码仍在包内，需要时先在消费端落消费点、再三入口同批追加导出。
// 分工：常量/类型仍走 canon 生成式共享（tools/canon_orchestrator.py --all），本包只管函数。
// 约束：纯 JS、禁 Node 内置库（微信构建 npm 官方限制：不支持 http/crypto 等）；
//       包内容改动后三端需重跑 `npm install --install-links=true`（复制模式，不自动同步）。
// 注意：module.exports 显式列出所有成员（禁任何 spread），否则 Rollup CJS 插件
// 无法静态分析导出，admin-web vite build 会报 "X is not exported"。

const DAY_MS = 24 * 60 * 60 * 1000;
const OFFSET_MS = 8 * 60 * 60 * 1000;

function east8Today() {
  return new Date(Date.now() + OFFSET_MS).toISOString().slice(0, 10);
}
function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(String(dateStr).slice(0, 10) + 'T00:00:00+08:00').getTime();
  const base = new Date(east8Today() + 'T00:00:00+08:00').getTime();
  return Math.round((target - base) / DAY_MS);
}
function pad(n) { return String(n).padStart(2, '0'); }
function formatDate(iso) { return iso ? String(iso).slice(0, 10) : ''; }

// 星期几（1=周一 … 7=周日，三端唯一实现）。东八墙钟的 date-only 串按**伪 UTC** 解析后取
// getUTCDay —— 结果与进程/设备 TZ 无关。原各端 `new Date(date + 'T00:00:00+08:00').getDay()`
// 让 getDay() 按本地时区解释该时刻，TZ≠东八即整体错一天（U-P1-16，实测 TZ=UTC 下 old=3/new=4）。
function weekdayOf(date) {
  const w = new Date(String(date).slice(0, 10) + 'T00:00:00Z').getUTCDay();
  return w === 0 ? 7 : w;
}
/** 是否周六日（同 weekdayOf 口径：6=周六、7=周日）。 */
function isWeekend(date) {
  return weekdayOf(date) >= 6;
}

// 「永不过期」保质期哨兵：落库即此值，读侧一律短路显示「永不过期」而非距今天数。
// 三端唯一源——小程序 miniprogram/utils/constants.ts 与后台 admin-web/src/utils/format.ts 均消费本常量。
const NEVER_EXPIRE_DATE = '2999-12-31';

// ── datetime 归一化（MySQL 时代，Lucid prepare 钩子）───────────────────────────
// 覆盖 4 种输入：已目标格式 / ISO 带 T/Z / Unix 毫秒戳字符串 / 纯数字
function _fmtEast8(d) {
  // d.getTime() 是绝对 UTC 时间戳 → 直接 +8h 再用 getUTC* 就是东八区时间
  const cn = new Date(d.getTime() + OFFSET_MS);
  const PAD = (n) => String(n).padStart(2, '0');
  return `${cn.getUTCFullYear()}-${PAD(cn.getUTCMonth() + 1)}-${PAD(cn.getUTCDate())} ${PAD(cn.getUTCHours())}:${PAD(cn.getUTCMinutes())}:${PAD(cn.getUTCSeconds())}`;
}
function normalizeDateTime(v) {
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
const logger = require('./logger');
const errorMap = require('./error-map');

// ── 缩略图 URL 派生（服务端预生成 thumbs/<档>/…；方案 docs/方案/-服务端图片缩略图方案.md）──
// 规则：/uploads/<子目录>/<名>.<ext> → /uploads/thumbs/<档位>/<子目录>/<名>.webp
//   档位：sm 长边 480（≤200rpx 小图位）/ md 长边 1080（hero / KB 全宽）——像素值单源在
//   server/app/services/thumbnails.ts，端上只认档位名。
// 消费：端上渲染用 thumbUrl；server 生成端 / 回填命令用 thumbRelPath（写盘路径）。
// 目录名为何不带点：生产写盘走 flydrive，其 KeyNormalizer 对每个 key 做 `.replace(/^\.|\.$/g,"")`
//   ——`.thumbs` 会被静默改成 `thumbs`，而端上按本函数派生 `.thumbs` URL → 永久 404 不可见。
//   故统一无点 `thumbs/`（nginx 对两者一视同仁；该目录全量可重建，无隐藏语义）。
// fail-safe：非 /uploads/ 形态（外链 http(s) / 本地临时文件 / 空值）、
//   已含 thumbs/ 前缀、档位名非法 —— 一律原样返回，绝不造出不可达地址。
const THUMB_DIR = 'thumbs';
const THUMB_TIER_NAMES = ['sm', 'md'];
// 缩略发射格式＝webp
const THUMB_EXT = '.webp';
// 凭证子目录名（对外 URL 必带签名，且**不产缩略**）。权威源在 server 端，此处副本由
// tests/test_expense_attachment_guard.py 逐字对账锁住。
const UPLOADS_CREDENTIALS_DIR = 'credentials';
function isThumbTier(tier) { return THUMB_TIER_NAMES.indexOf(tier) !== -1; }
function withThumbExt(rel) {
  const dot = rel.lastIndexOf('.');
  const slash = rel.lastIndexOf('/');
  // 扩展名 = 最后一段目录之后的点（无扩展名存量头像同样补缩略扩展名）
  const stem = dot > slash ? rel.slice(0, dot) : rel;
  return stem + THUMB_EXT;
}
function thumbRelPath(rel, tier) {
  if (!rel || typeof rel !== 'string' || !isThumbTier(tier)) return rel;
  if (rel.charAt(0) === '/') return rel; // 带前缀形态不是相对路径（防误用，原样退回）
  if (rel.indexOf(THUMB_DIR + '/') === 0) return rel; // 已是缩略图路径（幂等）
  return THUMB_DIR + '/' + tier + '/' + withThumbExt(rel);
}
function thumbUrl(url, tier) {
  if (!url || typeof url !== 'string' || !isThumbTier(tier)) return url;
  if (url.indexOf('/uploads/') !== 0) return url;
  // 凭证类不产缩略（服务端落盘时同样跳过）：派生出的 thumbs/credentials/* 必 404，
  // 且 withThumbExt 会把尾部 `?e=&s=` 签名一起剪掉——等于既丢了签名又多一次失败请求。
  // 目录名单源在 server/app/services/upload.ts::CREDENTIALS_SUBDIR，
  // 一致性由 tests/test_expense_attachment_guard.py 逐字对账。
  if (url.indexOf('/uploads/' + UPLOADS_CREDENTIALS_DIR + '/') === 0) return url;
  return '/uploads/' + thumbRelPath(url.slice('/uploads/'.length), tier);
}

// ---- 上传引用形态（三端单源判据：写侧拒收 ＋ 读侧渲染兜底共用同一规则）----
// 能落库/能渲染的附件引用只有三种形态：
//   ① `uploads/<子目录>/<文件>`（可带 `/uploads/` 前缀，凭证类可带 `?e=&s=` 签名串）
//   ③ `https://` 外链
// 设备本地临时路径（`wxfile://tmp_*`、`http://tmp/*`、`blob:*`）**不是引用**，
// 它只在那台手机上存在，入库即永久不可读—— 线上报销附件整排空白（DB 里
// 存的就是 wxfile://）正是这个形态被当成附件提交的后果。
function isUploadRef(url) {
  if (!url || typeof url !== 'string') return false;
  const s = url.trim();
  if (!s) return false;
  if (s.indexOf('https://') === 0) return true;
  if (s.indexOf('/uploads/') === 0) return s.length > '/uploads/'.length;
  if (s.indexOf('uploads/') === 0) return s.length > 'uploads/'.length;
  return false;
}

// ---- TeamScope（跨端统一 team 作用域：真实 team_id 字符串 | '__all__' 全店哨兵）----
const ALL_TEAMS = '__all__';
function isAllTeams(scope) { return scope === ALL_TEAMS; }
function normalizeTeamScope(scope) {
  if (scope == null || scope === '' || scope === ALL_TEAMS) return undefined;
  return String(scope);
}

module.exports = {
  // fmt：东八区日期工具（三端全消费）
  east8Today, daysUntil, pad, formatDate,
  // 星期口径（1=周一 … 7=周日）： 随排班组删除后外部消费方归零 ⇒ weekdayOf 只做
  // isWeekend 的内部实现、不再导出（导出面＝真实消费面，孤儿导出由 tests/test_common_export_surface.py 执法）。
  isWeekend,
  // 保质期哨兵（三端全消费：落库值 + 读侧短路显示同源）
  NEVER_EXPIRE_DATE,
  // datetime 归一化（MySQL prepare 钩子）
  normalizeDateTime,
  // logger：分级日志（admin-web 消费）
  createLogger: logger.createLogger,
  // error-map：跨端错误码映射
  isUnauthorized: errorMap.isUnauthorized,
  normalize: errorMap.normalize,
  // 缩略图 URL 派生（端上 thumbUrl / server 生成端 thumbRelPath）
  thumbRelPath, thumbUrl,
  // 附件引用形态判据（写侧拒收 / 读侧渲染兜底共用）
  isUploadRef,
  // TeamScope：跨端统一 team 作用域
  ALL_TEAMS, isAllTeams, normalizeTeamScope,
};
