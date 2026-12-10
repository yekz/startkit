// 后台前端 JS 错误上报：window error / unhandledrejection → 批量上报 client.error.report
// 策略与小程序一致：内存队列 + 满 5 条/30s flush + 单日 100 条上限；
// 用裸 fetch 直发（不经 client.ts post，避免网络错误 → logger → 再上报的死循环；上报自身失败静默）。
import { east8Today } from '@app/common';
import { stringValue } from './string-value';

const BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) || '/api';

const QUEUE: Array<Record<string, unknown>> = [];
const MAX_BATCH = 5;
const FLUSH_MS = 30000;
const DAILY_LIMIT = 100;
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let dayKeyNow = '';
let count = 0;

/** 东八区业务日（与后端 created_at 口径一致；复用 @app/common 唯一实现，消除双端重复）。 */
function todayKey(): string {
  return east8Today();
}

function dailyCount(): number {
  if (dayKeyNow !== todayKey()) {
    dayKeyNow = todayKey();
    count = 0;
  }
  return count;
}

function enqueue(entry: Record<string, unknown>): void {
  if (dailyCount() >= DAILY_LIMIT) return;
  QUEUE.push(entry);
  count += 1;
  if (QUEUE.length >= MAX_BATCH) {
    flush();
  } else if (!timer) {
    timer = setTimeout(flush, FLUSH_MS);
  }
}

function flush(keepalive = false): void {
  if (timer) { clearTimeout(timer); timer = null; }
  if (flushing || QUEUE.length === 0) return;
  const batch = QUEUE.splice(0, MAX_BATCH);
  count -= batch.length; // 已移出队列的条目释放配额：成功上报后不再占用当日额度
  flushing = true;
  fetch(BASE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'client.error.report', data: { batch } }),
    // 页面卸载兜底 flush 时保持请求存活（：队列最长积压 30s，卸载不带 keepalive 会整批丢失）
    keepalive,
  })
    .catch(() => { QUEUE.unshift(...batch); count += batch.length; }) // 失败回填重试 + 配额回退
    .finally(() => {
      flushing = false;
      // 回填/剩余条目重新排程，保证失败批次仍会被再次 flush（AW-04）
      if (QUEUE.length > 0 && !timer) timer = setTimeout(flush, FLUSH_MS);
    });
}

function report(type: 'error' | 'unhandledrejection', message: unknown, stack?: unknown): void {
  const msg = stringValue(message || '');
  const stk = stringValue(stack || '');
  if (!msg && !stk) return;
  enqueue({
    source: 'web',
    type,
    message: msg.slice(0, 500),
    stack: stk.slice(0, 2000),
    page: typeof location !== 'undefined' ? location.pathname : '',
  });
}

/** 供 Vue app.config.errorHandler 使用：捕获渲染/生命周期错误（window error 监听收不到） */
export function reportVueError(err: unknown, info: string): void {
  const msg = err instanceof Error ? err.message : stringValue(err || 'unknown error');
  report('error', `${msg}（${info}）`, err instanceof Error ? err.stack : undefined);
}

/** 挂载全局错误监听（main.ts 调用一次）。 */
export function initErrorMonitor(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('error', (e) => {
    const err = e.error as Error | null;
    report('error', e.message || err?.message || 'unknown error', err?.stack);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as Error | undefined;
    report('unhandledrejection', (r && (r.message || String(r))) || 'unhandledrejection', r && r.stack);
  });
  // 页面卸载兜底：未满批/未到 30s 的队列直接发掉，防刷新/关页丢错
  window.addEventListener('pagehide', () => {
    if (QUEUE.length > 0 && !flushing) flush(true);
  });
}
