// 时间人性化显示工具（后台 UI 收口 ）：
//   fmtRelative —— 相对时间（刚刚 / N 分钟前 / N 小时前 / 今天 / 昨天 / 前天 / N 天前 / 日期）
//   fmtFull     —— 原始完整时间（YYYY-MM-DD HH:mm:ss），点击切换显示；纯日期原样返回
// 纯日期（YYYY-MM-DD）不拼 00:00：日期列没有「时刻」这层信息，拼上去只会读出「10月3日 00:00」这种假精度。
// 仅对 ISO 时间戳生效。
// （P1-③ 建包）：pad 收敛自 @app/common（三端共享层）。

import * as common from '@app/common';
const { pad } = common;

// ── 东八区口径（U-W-29，；与 U-P1-16 同族）────────────────────────
// 后端 normalizeDateTime（packages/common）把一切 datetime 归一成
// 'YYYY-MM-DD HH:mm:ss' 的**东八墙钟裸串**（无时区偏移）。原 parse 直接 `new Date(裸串)`，
// JS 会按**浏览器本地时区**解释它 → 非东八机器上整体偏 (8 − 本地偏移) 小时：
// 「刚刚」显示成「8 小时前」、跨日边界还会多/少算一天。
// 统一口径：裸串按 +08:00 解析；展示一律按东八墙钟取字段（与后端同源）。
const EAST8_MS = 8 * 60 * 60 * 1000;
/** 东八裸串：'YYYY-MM-DD HH:mm:ss' 或 'YYYY-MM-DDTHH:mm:ss'（无 Z / 无 ±HH:mm）。 */
const BARE_DT = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** 解析时间戳：裸串/纯日期按东八，带偏移或 Z 的按自身。无效返回 null。 */
export function parse(iso: string): Date | null {
  if (!iso) return null;
  const s = iso.trim();
  let src = s;
  const m = BARE_DT.exec(s);
  if (m) src = `${m[1]}T${m[2]}+08:00`;
  else if (DATE_ONLY.test(s)) src = `${s}T00:00:00+08:00`;
  const d = new Date(src);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 东八墙钟字段：绝对时刻 +8h 后用 getUTC* 取值（等价于后端 _fmtEast8）。 */
function east8(d: Date) {
  const e = new Date(d.getTime() + EAST8_MS);
  return {
    y: e.getUTCFullYear(),
    mo: e.getUTCMonth() + 1,
    day: e.getUTCDate(),
    h: e.getUTCHours(),
    mi: e.getUTCMinutes(),
    s: e.getUTCSeconds(),
  };
}

/** 完整时间：YYYY-MM-DD HH:mm:ss（**东八区**，与后端下发的裸串同口径）。 */
export function fmtFull(iso: string): string {
  const d = parse(iso);
  if (!d) return iso || '—';
  const t = east8(d);
  return `${t.y}-${pad(t.mo)}-${pad(t.day)} ${pad(t.h)}:${pad(t.mi)}:${pad(t.s)}`;
}

/** 人性化相对时间。纯日期（YYYY-MM-DD）走「今天/昨天/N 天前/M月D日」档，禁拼上无意义的 00:00。 */
export function fmtRelative(iso: string): string {
  const d = parse(iso);
  if (!d) return iso || '—';
  const dayOnly = isDateOnly(iso);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (!dayOnly) {
    if (diffMs >= 0) {
      if (diffMin < 1) return '刚刚';
      if (diffMin < 60) return `${diffMin} 分钟前`;
      const diffHour = Math.floor(diffMin / 60);
      if (diffHour < 24) return `${diffHour} 小时前`;
    } else {
      const absMin = -diffMin;
      if (absMin < 1) return '刚刚';
      if (absMin < 60) return `${absMin} 分钟后`;
      if (absMin < 1440) return `${Math.floor(absMin / 60)} 小时后`;
    }
  }
  // 超过 24h：昨天 / 今年内 M月D日 / 更早 YYYY年M月D日
  // 东八日界：用东八墙钟的「今天 0 点」与「目标日 0 点」相减，避免按浏览器时区切日
  // （跨日判定差一天 = 与 U-P1-16 同源的时区口径问题）
  const nE = east8(now);
  const dE = east8(d);
  const startOfToday = Date.UTC(nE.y, nE.mo - 1, nE.day);
  const dayStart = Date.UTC(dE.y, dE.mo - 1, dE.day);
  const dayDiff = Math.round((startOfToday - dayStart) / 86400000);
  // 未来时间落到日期分支时用「（后）」前缀与过去时间区分（MI-09）
  const futureMark = diffMs < 0 ? '（后）' : '';
  const hm = dayOnly ? '' : ` ${pad(dE.h)}:${pad(dE.mi)}`;
  if (dayDiff === 0) return `今天${hm}`;
  if (dayDiff === 1) return `昨天${hm}`;
  if (dayDiff === 2) return `前天${hm}`;
  if (dayDiff > 2 && dayDiff < 7) return `${dayDiff} 天前`;
  if (dE.y === nE.y) return `${futureMark}${dE.mo}月${dE.day}日${hm}`;
  return `${futureMark}${dE.y}年${dE.mo}月${dE.day}日`;
}

/** 纯日期（YYYY-MM-DD）判断：人性化只针对时间戳，日期字段原样显示。 */
export function isDateOnly(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso || '');
}
