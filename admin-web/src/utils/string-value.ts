/**
 * 把表单值 / 事件 payload / 日志字段转成显示文本。
 * 标量走原生 String()；对象与数组走 JSON.stringify，避免 [object Object] 这类无信息文案。
 * 显式分支让 no-base-to-string 在调用点不再把 unknown 当成潜在对象隐式 stringify。
 */
export function stringValue(v: unknown): string {
  if (v === null || v === undefined) return String(v);
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch { return ''; }
  }
  if (typeof v === 'function') return v.toString();
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint' || typeof v === 'symbol') return String(v);
  return '';
}