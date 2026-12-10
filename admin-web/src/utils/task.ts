// 任务展示工具：逾期/完成判定（后台 TaskView + 小程序 task 页共用语义，vitest 可测）
import { stringValue } from './string-value';

/** 归一化 due_at（兼容 ISO 8601 与 "YYYY-MM-DD HH:mm"）→ 时间戳；解析失败返回 null。 */
export function parseTime(str: unknown): number | null {
  if (!str) return null;
  const s = stringValue(str).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) {
    return new Date(`${s.slice(0, 10)}T${s.slice(11, 16)}:00+08:00`).getTime();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

interface TaskLike {
  completed_at?: unknown;
  status?: string;
  due_at?: unknown;
}

/** 是否已完成：completed_at 已置，或状态为 verified/completed。 */
export function isTaskCompleted(t: TaskLike): boolean {
  return !!t.completed_at || t.status === 'verified' || t.status === 'completed';
}

/** 是否逾期：未完成且 due_at < now。 */
export function isTaskOverdue(t: TaskLike): boolean {
  if (isTaskCompleted(t)) return false;
  const due = parseTime(t.due_at);
  return due !== null && due < Date.now();
}

/** 清单行（task.list.list 出参的判定子集）。 */
interface TaskListLike {
  team_id?: unknown;
  scope?: unknown;
}

/**
 * 是否全局清单（全局档）：`team_id` 空 **且** `scope==='global'`。
 * 两者缺一按店级处理——服务端 getList 对坏行（空 team_id 却 scope='store'）一律 404，
 * 前端跟同一判据，避免把坏行当全局清单摆出去。
 */
export function isGlobalTaskList(l: TaskListLike): boolean {
  const noTeam = l.team_id === null || l.team_id === undefined || l.team_id === '';
  return noTeam && l.scope === 'global';
}
