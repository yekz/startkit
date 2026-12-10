// 后台共享格式化工具（vitest 可测）
// （P1-③ 建包）：daysUntil 收敛自三端共享包 @app/common（东八区墙钟语义），
// 包内容改动后重跑 npm install --install-links=true（admin-web 端）
import * as common from '@app/common';
const { daysUntil, NEVER_EXPIRE_DATE } = common;

export { daysUntil, NEVER_EXPIRE_DATE };

/**
 *
 * 与 `server/app/utils/expense-view.ts::expenseAmountText` 同语义——**数值**单源是
 * toLocaleString 分支（那正是「同一枚值多处副本」的成因，判据见映射档条目 143 ①）。
 */
export function expenseAmountText(raw?: number | string | null): string {
  const n = Number(raw ?? 0);
  return (Number.isFinite(n) ? n : 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function expiryText(dateStr?: string | null): string {
  if (!dateStr) return '无保质期';
  // 「永不过期」哨兵短路（与小程序 utils/format.ts::expireInfo 同口径，哨兵值取三端共享源）
  if (dateStr === NEVER_EXPIRE_DATE) return '永不过期';
  const days = daysUntil(dateStr);
  // 非法日期 → null，落安全文案（MI-10）
  if (days === null) return '—';
  if (days < 0) return `已过期 ${-days} 天`;
  if (days === 0) return '今天到期';
  return `${days} 天后`;
}

/** 保质期状态色（Tailwind 原子类；替换旧 .badge/.badge-* 死类——theme.css  已全量移除该体系，实际早已无样式）。 */
export function expiryClass(dateStr?: string | null): string {
  if (!dateStr) return 'text-muted-foreground';
  // 哨兵先于天数比较短路——它的语义是「永不」，不是「还有三十几万天」
  if (dateStr === NEVER_EXPIRE_DATE) return 'text-muted-foreground';
  return (daysUntil(dateStr) ?? 0) <= 7 ? 'text-destructive font-medium' : 'text-success';
}
