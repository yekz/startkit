// 小程序前端 JS 错误监听 + 上报（可观测性重塑：失败在丢失前必送达）
// 供 app.ts 的 App({ onError, onUnhandledRejection, onHide }) 调用。
// 策略（三条送达通道，缓冲不再随进程关闭蒸发表面）：
//  ① 即时单条：report(..., { immediate: true }) 入队后立即整队直发（App.onError 的整页死类错误走此通道）；
//  ② 批量兜底：普通错误满 5 条或 30s 定时器触发 flush；
//  ③ 后台前强制冲刷：App.onHide 调 flush(true)，drain 全部队列（在途请求期间到达的强制冲刷排队补跑）。
// DAILY_LIMIT=200 仍是单用户单日速率闸（入队即计数），但触顶丢弃不再静默：
//  console 显式告警 + 计数，并随下一次 flush 携带一条摘要（含最新被抑制错误的 message），
//  保证「首批/最新错误」即使被限流也在服务端留痕。
// 上报走 HTTP POST {API_BASE}/api，刻意不经 request.ts 的 call：
//  401 不重登、不跳登录；网络失败回填队列头下轮重试并显式 console.error（fail-loud，缓冲不被静默吃掉）。
'use strict';

const { east8Today } = require('@app/common');
const config = require('../config');

const QUEUE: Array<Record<string, unknown>> = [];
const MAX_BATCH = 5;    // 批量自动冲刷阈值（flush 本身 drain 全队列，此值只决定入队后是否立即触发）
const FLUSH_MS = 30000; // 批量兜底定时器 + 失败重试间隔
const DAILY_LIMIT = 200;
const MAX_QUEUE = 50;   // 缓冲上限：失败回填防无界增长，溢出丢最旧并计入抑制摘要（最新错误始终优先保留）
const DAY_KEY = 'err_mon_day';
const CNT_KEY = 'err_mon_cnt';
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let flushAgain = false; // 在途请求期间收到强制冲刷 → 本轮 complete 后补跑，onHide 不因「正在冲刷」丢尾部
let suppressed = 0;     // 被 DAILY_LIMIT / MAX_QUEUE 抑制的条数
let latestSuppressedMsg = '';

/** 东八区业务日（与后端 created_at 口径一致；复用 @app/common 唯一实现，消除双端重复）。 */
function todayKey(): string {
  return east8Today();
}

function dailyCount(): number {
  try {
    if (wx.getStorageSync(DAY_KEY) !== todayKey()) return 0;
    const n = Number(wx.getStorageSync(CNT_KEY) || 0);
    return Number.isFinite(n) ? n : 0;
  } catch { return 0; }
}

function bumpCount(): void {
  try {
    // 先读后写——dailyCount 的跨天归零分支依赖 DAY_KEY !== todayKey；
    // 若先覆写 DAY_KEY 再读，昨日计数会被当作今日残留（跨天首条不清零，200 上限卡死）。
    const next = dailyCount() + 1;
    wx.setStorageSync(DAY_KEY, todayKey());
    wx.setStorageSync(CNT_KEY, next);
  } catch { /* 存储不可用不阻塞上报 */ }
}

/** 当前页面路由（全局错误发生时定位现场）。 */
function currentPage(): string {
  try {
    const pages = getCurrentPages();
    const top = pages[pages.length - 1];
    return top && top.route ? top.route : '';
  } catch { return ''; }
}

/** 限流/溢出丢弃的显式记账：console 告警 + 计数，摘要随下一次 flush 送达服务端（禁静默蒸发）。 */
function suppress(entries: Array<Record<string, unknown>> | number, why: string): void {
  const list = typeof entries === 'number' ? [] : entries;
  const n = typeof entries === 'number' ? entries : entries.length;
  suppressed += n;
  const last = list.length ? list[list.length - 1] : undefined;
  const latest = last ? String(last.message || '') : latestSuppressedMsg;
  if (latest) latestSuppressedMsg = latest;
  try {
    console.warn('[error-monitor] ' + why + '：抑制 ' + n + ' 条（累计 ' + suppressed + '），摘要随下次 flush 上报');
  } catch { /* console 不可用不影响主流程 */ }
}

/** 组装载荷：抑制摘要置顶（type='error'，兼容后端字段口径），其后为正常条目。 */
function buildPayload(batch: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  if (suppressed === 0) return batch;
  const summary = {
    source: 'mp',
    type: 'error',
    message: '[suppressed] ' + suppressed + ' 条错误被限流/队列上限抑制，最新一条: ' + (latestSuppressedMsg || '(无)'),
    stack: '',
    page: currentPage(),
  };
  suppressed = 0;
  latestSuppressedMsg = '';
  return [summary, ...batch];
}

function enqueue(entry: Record<string, unknown>, immediate: boolean): void {
  if (dailyCount() >= DAILY_LIMIT) { // 单日上限闸门（速率保护），丢弃走 suppress 显式留痕
    suppress([entry], 'DAILY_LIMIT 触顶');
    return;
  }
  QUEUE.push(entry);
  bumpCount();
  if (immediate || QUEUE.length >= MAX_BATCH) {
    flush(true);
  } else if (!timer) {
    timer = setTimeout(() => flush(false), FLUSH_MS);
  }
}

/**
 * 冲刷缓冲。force=true（即时上报 / onHide 前）语义：
 *  - drain 全部队列而非单批，后台化前不留残余；
 *  - 在途请求期间收到 force 则记录 flushAgain，本轮完成后补跑，确保最终送达。
 */
function flush(force?: boolean): void {
  if (timer) { clearTimeout(timer); timer = null; }
  if (QUEUE.length === 0 && suppressed === 0) return;
  if (flushing) { if (force) flushAgain = true; return; }
  const batch = QUEUE.splice(0, QUEUE.length);
  send(buildPayload(batch));
}

function send(batch: Array<Record<string, unknown>>): void {
  flushing = true;
  // HTTP 上报（POST /api 的 client.error.report）。不重登、不跳转；
  // 网络失败回填队列头（保持时序）并 console.error 显式告警，下轮定时器/下一次强制冲刷重试。
  wx.request({
    url: `${config.apiBase}/api`,
    method: 'POST',
    header: { 'Content-Type': 'application/json' },
    data: { action: 'client.error.report', data: { batch } },
    fail: (res) => {
      try {
        console.error('[error-monitor] flush 失败（' + ((res && res.errMsg) || 'unknown') + '），'
          + batch.length + ' 条已回填等待重试');
      } catch { /* console 不可用不影响回填 */ }
      QUEUE.unshift(...batch);
      if (QUEUE.length > MAX_QUEUE) {
        const dropped = QUEUE.splice(0, QUEUE.length - MAX_QUEUE); // 溢出丢最旧，最新错误优先保留
        suppress(dropped, '队列超上限');
      }
      if (!timer) timer = setTimeout(() => flush(true), FLUSH_MS); // 失败后下一轮按强制冲刷整队送达
    },
    complete: () => {
      flushing = false;
      if (flushAgain) {
        flushAgain = false;
        flush(true);
      }
    },
  });
}

/**
 * 上报一条前端错误（App.onError / onUnhandledRejection 调用）。
 * opts.immediate=true：整页死类关键失败走即时单条通道（入队后立即直发，不等批量阈值）。
 */
function report(
  type: 'error' | 'unhandledrejection',
  message: unknown,
  stack?: unknown,
  opts?: { immediate?: boolean },
): void {
  const msg = String(message || '');
  const stk = String(stack || '');
  if (!msg && !stk) return;
  enqueue({
    source: 'mp',
    type,
    message: msg.slice(0, 500),
    stack: stk.slice(0, 2000),
    page: currentPage(),
  }, !!(opts && opts.immediate));
}

module.exports = { report, flush };
