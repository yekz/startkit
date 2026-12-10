// 时间展示工具：相对人性化（中文）+ 精确时间格式化
// 解析约定与 pages/task 保持一致：ISO 8601 或 "YYYY-MM-DD HH:mm"，服务端墙钟为 +08:00
// pad 为三端共享实现，由 @app/common 提供
const { pad } = require('@app/common');

// 入参在本端一律先过 String()/Date.parse 兜底，
// 故取「字符串/时间戳 + 空值」并集；消费方全走 require（无类型面），注型不外溢。
type TimeLike = string | number | null | undefined;

/**
 * 归一化时间字符串 → 时间戳；无法解析返回 null。
 * 裸墙钟（'YYYY-MM-DD HH:mm:ss' / 无时区 ISO，服务端东八库格式）按 +08:00 解释；
 * 带显式时区（结尾 Z / ±HH:MM）走绝对解析——正则同样命中 ISO，不区分会把 UTC 时刻误拨 8 小时。
 * 秒必须照取：若只切到分钟再补 ':00'，秒被归 0，「10 秒前」最坏被算成
 *   「59 秒前」，shortRelative 的「<60 秒＝刚刚」在每分钟头 10 秒内必判「1分钟前」；
 *   服务端那两件（XprjSyncRuns.finished_at / notifications.created_at）本就带秒。
 */
function parseMs(str: TimeLike) {
  if (!str) return null;
  const s = String(str).trim();
  // 只认「整串就是裸墙钟」（结尾可带毫秒）；带 Z／±HH:MM 的一律不匹配 ⇒ 落到下面走绝对解析。
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
  if (m) {
    return new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4] || '00'}+08:00`).getTime();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/**
 * 从字符串直接抽取年月日时分（设备本地时区，与服务端 +08:00 墙钟一致）。
 * 裸墙钟按 +08 字面量抽取；带显式时区（Z / ±HH:MM）先绝对解析再按本地时区取件。
 */
function exactParts(str: TimeLike) {
  const s = String(str || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (m && !/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: Number(m[4]), mi: Number(m[5]) };
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) {
    const dt = new Date(t);
    return { y: dt.getFullYear(), mo: dt.getMonth() + 1, d: dt.getDate(), h: dt.getHours(), mi: dt.getMinutes() };
  }
  return null;
}

/** 精确时间格式化，默认 "2026.01.12 15:29"。 */
function formatExact(str: TimeLike, fmt?: string) {
  fmt = fmt || 'YYYY.MM.DD HH:mm';
  const p = exactParts(str);
  if (!p) return '';
  return fmt
    .replace('YYYY', String(p.y))
    .replace('MM', pad(p.mo))
    .replace('DD', pad(p.d))
    .replace('HH', pad(p.h))
    .replace('mm', pad(p.mi));
}

function startOfDay(ts: number | null) {
  const d = new Date(ts as number);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 日历日差（now - t）；设备时区假定 +08:00（与服务端一致）。 */
function dayDiff(t: number | null, now: number) {
  return Math.round((startOfDay(now) - startOfDay(t)) / 86400000);
}

/**
 * 日历日分组桶（通知中心时间分组）：按东八区墙钟把时间归入日历日。
 * 返回 { key: 'YYYY-MM-DD'（同 exactParts 墙钟，分组 wx:key 用）, label }：
 *   今天 / 昨天 / 同年「M月D日」/ 跨年「YYYY年M月D日」；未来时间归今天（通知不允许未来，防御）。
 * 无法解析返回 null（调用方自行兜底，不抛异常）。
 */
function dayBucket(str: TimeLike, now?: number) {
  const p = exactParts(str);
  if (!p) return null;
  now = now || Date.now();
  const t = parseMs(str);
  const d = dayDiff(t, now);
  let label;
  if (d <= 0) {
    label = '今天';
  } else if (d === 1) {
    label = '昨天';
  } else if (p.y === new Date(now).getFullYear()) {
    label = `${p.mo}月${p.d}日`;
  } else {
    label = `${p.y}年${p.mo}月${p.d}日`;
  }
  return { key: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, label };
}

/**
 * 日内相对时间（通知中心时间分组）：刚刚（<1 分钟）/ N分钟前（<1 小时）/ N小时前。
 * 只做「日内」粒度——日维度归 dayBucket；无法解析返回空串。
 */
function shortRelative(str: TimeLike, now?: number) {
  const t = parseMs(str);
  if (t == null) return '';
  now = now || Date.now();
  const diff = now - t;
  const min = 60000;
  const hour = 3600000;
  if (diff < min) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / min)}分钟前`;
  return `${Math.floor(diff / hour)}小时前`;
}

/** 人性化相对时间（中文）。 */
function humanizeTime(str: TimeLike) {
  const t = parseMs(str);
  if (t == null) return '';
  const now = Date.now();
  const diff = now - t;
  const abs = Math.abs(diff);
  const min = 60000;
  const hour = 3600000;
  const day = 86400000;
  if (abs < min) return '刚刚';
  if (abs < hour) return `${Math.floor(abs / min)}${diff < 0 ? '分钟后' : '分钟前'}`;
  if (abs < day) return `${Math.floor(abs / hour)}${diff < 0 ? '小时后' : '小时前'}`;
  const d = dayDiff(t, now);
  if (d < 0) {
    if (d >= -7) return `${-d}天后`;
  } else if (d === 0) {
    return '今天';
  } else if (d === 1) {
    return '昨天';
  } else if (d < 7) {
    return `${d}天前`;
  }
  const dt = new Date(t);
  const sameYear = dt.getFullYear() === new Date(now).getFullYear();
  return sameYear
    ? `${dt.getMonth() + 1}月${dt.getDate()}日`
    : `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日`;
}

module.exports = { pad, parseMs, exactParts, formatExact, humanizeTime, dayDiff, dayBucket, shortRelative };
