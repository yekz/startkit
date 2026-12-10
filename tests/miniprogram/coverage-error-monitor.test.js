// 前端错误监控日计数红线（批三 N-35）
// 缺陷：error-monitor.bumpCount 先覆写 DAY_KEY 再读 dailyCount——其跨天归零分支
// 依赖 DAY_KEY !== todayKey，先写会把昨日计数当作今日残留（昨日 200 → 今日首条 201，
// 且被 DAILY_LIMIT 闸门永久丢弃）。修复契约 = 先读后写，跨天首条从 1 重新计数。
// 驱动方式：直接 require 编译产物 utils/error-monitor（纯 storage + wx.request，无页面态），
// storage 桩 = harness global.__storage（resetDb 清零）。
const assert = require('node:assert');
const { compile, resetDb, stest } = require('./harness');

compile();
const errorMonitor = require('@/utils/error-monitor');
const { east8Today } = require('@app/common');

const DAY = 'err_mon_day';
const CNT = 'err_mon_cnt';

/** 东八日界回退 n 天（与 east8Today 同口径的纯偏移算法）。 */
function east8DayAgo(n) {
  const e = new Date(Date.now() + 8 * 3600_000 - n * 86400_000);
  return e.toISOString().slice(0, 10);
}

function seedStorage(day, cnt) {
  global.__storage[DAY] = day;
  global.__storage[CNT] = cnt;
}

stest('N-35 跨天首条从 1 重新计数（昨日 200 不得结转今日）', async () => {
  await resetDb();
  seedStorage(east8DayAgo(1), 200);
  errorMonitor.report('error', 'boom-1');
  assert.strictEqual(Number(global.__storage[CNT]), 1, 'N-35：修复前 bumpCount 先写 DAY_KEY → 读到昨日残留 200 → 计成 201');
  // 后续 4 条继续入队（修复前第 2 条起就被 200 上限闸门丢弃）；第 5 条触发 flush 顺带清定时器
  for (let i = 2; i <= 5; i += 1) errorMonitor.report('error', 'boom-' + i);
  assert.strictEqual(Number(global.__storage[CNT]), 5, '跨天后应可连续计数 1..5（修复前恒 201 且全部丢弃）');
});

stest('N-35 对照：同日累加不回归（先读后写不改当日语义）', async () => {
  await resetDb();
  seedStorage(east8Today(), 5);
  errorMonitor.report('error', 'same-day');
  assert.strictEqual(Number(global.__storage[CNT]), 6, '同日内应在既有计数上 +1');
  for (let i = 0; i < 4; i += 1) errorMonitor.report('error', 'drain-' + i);
  assert.strictEqual(Number(global.__storage[CNT]), 10);
});
