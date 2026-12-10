// 后台菜单 badge 计数：待我核验 / 待我审批 / 近 1 小时错误。
// 侧边栏与页面内共用同一数据源；页面操作（审批/核验）后调 refreshBadges() 同步。
import { reactive } from 'vue';
import { post } from '../api/client';
import { auth } from './auth';
import { countVerifyPending } from '../utils/verify-fetch';
import { parse } from '../utils/time';

export const badges = reactive<{
  verify: number;
  approval: number; // 待我审批（approval.center counts.todo，注册表驱动）
  errorRecentCount: number; // 近 1 小时错误数（仅老板可见）
  errorLatest: string; // 最新一条错误摘要（近 1 小时内，用于 tooltip）
}>({ verify: 0, approval: 0, errorRecentCount: 0, errorLatest: '' });

/** 刷新 badge（登录后/切页后/操作后调用；失败静默不影响页面）。 */
export async function refreshBadges(): Promise<void> {
  if (!auth.token) return;
  try {
    // 待我核验：服务端过滤计数（N-11——缺省 20 条窗口 + 本地 filter 会漏计
    // 第 21 条起的积压；口径与核验页 fetchByStatus 同源 verify-fetch.ts）
    const verify = await countVerifyPending();
    // 待我审批：approval.center 全 kind 聚合计数 counts.todo
    const aTodo = await post<{ counts?: { todo: number } }>('approval.center', {}).catch(() => ({ counts: undefined }));
    badges.verify = verify;
    badges.approval = aTodo.counts?.todo || 0;
    // 近 1 小时错误提醒（仅老板/backup.manage）
    badges.errorRecentCount = 0;
    badges.errorLatest = '';
    if (auth.permissions.includes('backup.manage')) {
      try {
        const errs = await post<{ logs?: Array<{ created_at?: string; message?: string; action?: string }>; page_size?: number }>(
          'admin.errorLogList', { page: 1, page_size: 20 },
        ).catch(() => null);
        const now = Date.now();
        // N-37：created_at 是东八裸串，禁裸 new Date(串)（非东八浏览器/Safari 会偏算或 NaN）
        const recent = (errs?.logs || []).filter((l) => {
          const t = l.created_at ? parse(l.created_at)?.getTime() : undefined;
          return t != null && now - t <= 3600_000;
        });
        badges.errorRecentCount = recent.length;
        const top = recent[0];
        if (top) {
          badges.errorLatest = `${top.action || top.message || '未知'}（${top.created_at}）`;
        }
      } catch { /* 静默 */ }
    }
  } catch {
    // 计数失败静默
  }
}
