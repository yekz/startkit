// 通知中心时间分组纯函数回归（建，收非确定性）：
// dayBucket = 日历日分桶（今天/昨天/M月D日/跨年带年，key=东八墙钟 YYYY-MM-DD）；
// shortRelative = 日内相对时间（刚刚/N分钟前/N小时前）；dayDiff 既有函数补导出。
// 约定与 utils/time.ts 一致：服务端墙钟 +08:00，parseMs 把 "YYYY-MM-DD HH:mm:ss" 按 +08 解析。
//
// 为什么不再取真实 Date.now()：原写法在同一条用例里多次调 Date.now()（实参一次、
// 期望 wallKey(0) 又一次），跨日界时实参与期望自相矛盾 → 23:59 之后跑必红。
// 现一律显式传 now（锚点 = 年中正午  12:00 +08），断言改字面量期望，
// 与运行时刻彻底无关；仅「缺省 now 走内部 Date.now()」这条分支用冻结时钟各钉一次。
// 复现取证（改前必红）：scripts/tmp/prove-time-grouping-flake-20260920.js。
const test = require('node:test');
const assert = require('node:assert');
const { compile, withFrozenClock } = require('./harness');
compile();
const t = require('@/utils/time');

/** 锚点「now」= 东八 （周一）12:00:59；距日界与年界都最远，
 *  且带 59 秒——裸墙钟串 input 的秒位照取，于是 '12:00:00' 距锚点恰 59 秒，
 *  压的是「<60 秒 → 刚刚」这条真边界，而不是旧实现「秒恒归 :00」留下的假边界。 */
const ANCHOR_ISO = '2026-06-15T12:00:59+08:00';
const ANCHOR = Date.parse(ANCHOR_ISO);

test('dayBucket：今天 → key=墙钟日期，label=今天', () => {
  const b = t.dayBucket('2026-06-15 12:00:00', ANCHOR);
  assert.deepStrictEqual(b, { key: '2026-06-15', label: '今天' });
});

test('dayBucket：昨天（取昨日 23:59:59，钉住日界内侧）→ label=昨天', () => {
  const b = t.dayBucket('2026-06-14 23:59:59', ANCHOR);
  assert.deepStrictEqual(b, { key: '2026-06-14', label: '昨天' });
});

test('dayBucket：前天 → 同年 M月D日（不带年）', () => {
  const b = t.dayBucket('2026-06-13 00:00:01', ANCHOR);
  assert.deepStrictEqual(b, { key: '2026-06-13', label: '6月13日' });
});

test('dayBucket：今年更早（1月2日）→ M月D日', () => {
  const b = t.dayBucket('2026-01-02 10:00:00', ANCHOR);
  assert.deepStrictEqual(b, { key: '2026-01-02', label: '1月2日' });
});

test('dayBucket：跨年 → YYYY年M月D日 + 完整日期 key', () => {
  const b = t.dayBucket('2000-01-02 09:30:00', ANCHOR);
  assert.deepStrictEqual(b, { key: '2000-01-02', label: '2000年1月2日' });
});

test('dayBucket：未来时间归今天（通知不允许未来，防御分支）', () => {
  const b = t.dayBucket('2027-03-04 08:00:00', ANCHOR);
  assert.deepStrictEqual(b, { key: '2027-03-04', label: '今天' });
});

test('dayBucket：非法输入返回 null（不抛异常）', () => {
  assert.strictEqual(t.dayBucket('', ANCHOR), null);
  assert.strictEqual(t.dayBucket('garbage', ANCHOR), null);
  assert.strictEqual(t.dayBucket(null, ANCHOR), null);
});

test('shortRelative：<1 分钟 → 刚刚；30 分钟前；3 小时前', () => {
  // 注：裸墙钟串的秒位照取（旧实现恒归 :00，见下枚回归钉）。锚点带 59 秒 ⇒「12:00:00」距 now 恰 59 秒，
  //   走的仍是 <60 秒那支，不是靠把秒抹零蒙过去的。
  assert.strictEqual(t.shortRelative('2026-06-15 12:00:00', ANCHOR), '刚刚');
  // 回归钉（批 I｜parseMs 秒位）：旧实现把裸墙钟 'HH:mm:ss' 切到分钟再补 ':00'，秒全丢 ⇒
  //   diff 恒被放大「输入那枚秒数」，两支都会翻面，故下面两枚是**旧写法必红**的形状：
  //   ① 真实 30 秒前被算成 80 秒前 ⇒「刚刚」错显成「1分钟前」——这正是 workbench
  //      「更新 刚刚」（老板补令 <60 秒显刚刚）在每分钟头 10 秒内翻红的那一支；
  //   ② 真实 58 分 30 秒被算成 59 分 30 秒 ⇒ 桶不翻，但反向（真实 59 分 30 秒）会被算成 60 分 30 秒
  //      ⇒「59分钟前」错显成「1小时前」，取此形钉住上向翻桶。
  assert.strictEqual(
    t.shortRelative('2026-06-15 12:00:30', Date.parse('2026-06-15T12:01:00+08:00')),
    '刚刚', '①带秒输入 30 秒前 ⇒ 刚刚（旧写法算成 90 秒前 ⇒ 1分钟前）');
  assert.strictEqual(
    t.shortRelative('2026-06-15 11:00:30', Date.parse('2026-06-15T12:00:00+08:00')),
    '59分钟前', '②真实 59 分 30 秒 ⇒ 59分钟前（旧写法算成 60 分 30 秒 ⇒ 1小时前）');
  assert.strictEqual(t.shortRelative('2026-06-15 11:59:00', ANCHOR), '1分钟前');
  assert.strictEqual(t.shortRelative('2026-06-15 11:30:00', ANCHOR), '30分钟前');
  assert.strictEqual(t.shortRelative('2026-06-15 09:00:00', ANCHOR), '3小时前');
});

test('shortRelative：非法输入返回空串（不抛异常）', () => {
  assert.strictEqual(t.shortRelative('', ANCHOR), '');
  assert.strictEqual(t.shortRelative('nope', ANCHOR), '');
});

test('带 Z 的 ISO 走绝对解析：不误按 +08 墙钟（03:49Z=北京11:49）', () => {
  const iso = '2026-09-16T03:49:00.000Z';
  const now = Date.parse('2026-09-16T04:19:00.000Z'); // = 北京 12:19
  const b = t.dayBucket(iso, now);
  assert.strictEqual(b.key, '2026-09-16', '应按 +08 墙钟归入 9月16日 桶');
  assert.strictEqual(b.label, '今天');
  assert.strictEqual(t.shortRelative(iso, now), '30分钟前', '11:49 → 12:19 应为 30分钟前');
});

test('dayDiff：既有函数补导出（日历日差，东八墙钟）', () => {
  assert.strictEqual(typeof t.dayDiff, 'function');
  const today = Date.parse('2026-06-15T00:00:00+08:00');
  assert.strictEqual(t.dayDiff(today, today), 0);
  assert.strictEqual(t.dayDiff(today - 86400e3, today), 1);
});

// ===== 缺省 now 分支（实现内 `now = now || Date.now()`）：冻结时钟钉死，仍与真实时刻无关 =====

test('缺省 now：dayBucket / shortRelative 走内部时钟（冻结在锚点）', async () => {
  const b = await withFrozenClock(ANCHOR_ISO, () => {
    return {
      bucket: t.dayBucket('2026-06-14 18:00:00'),
      rel: t.shortRelative('2026-06-15 11:30:00'),
    };
  });
  assert.deepStrictEqual(b.bucket, { key: '2026-06-14', label: '昨天' });
  assert.strictEqual(b.rel, '30分钟前');
});
