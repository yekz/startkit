// server/app/tasks/task-helpers.ts
// 职责：循环规则匹配 / 当日实例幂等判断 / 超时判断

/** +08:00 时区下 date 字符串的 JS Date（UTC 毫秒）。 */
export function dateInTZ(dateStr: string): number {
  return new Date(`${dateStr}T00:00:00+08:00`).getTime()
}

/** 今天是周几（0=周日，1-6=周一至周六，按 dateStr 本身解析）。 */
export function todayWeekday(dateStr: string): number {
  // date-only 字符串按 UTC 零点解析，getUTCDay 即该日星期
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay()
}

/** 今天是几号（1-31）。 */
export function todayMonthDay(dateStr: string): number {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDate()
}

/**
 * 模板是否命中今天（按循环规则）。
 * daily：总是命中；weekly：cycle_days 含今天周几（1-7=周一~周日）；monthly：cycle_days 含今天几号。
 */
export function matchesCycle(template: { cycle_type?: string | null; cycle_days?: unknown }, dateStr: string): boolean {
  const type = template.cycle_type || 'daily'
  const days = Array.isArray(template.cycle_days) ? (template.cycle_days as number[]) : []
  if (type === 'daily') return true
  if (type === 'weekly') {
    const wd = todayWeekday(dateStr)
    const norm = wd === 0 ? 7 : wd // 周日至周日约定 1-7
    return days.includes(norm)
  }
  if (type === 'monthly') return days.includes(todayMonthDay(dateStr))
  return true
}

/** 当日实例幂等：同一模板当天已生成过实例。 */
export function hasInstanceToday(
  instances: Array<{ template_id: string | number; due_at?: string | null }>,
  templateId: string | number,
  dateStr: string,
): boolean {
  return (instances || []).some((it) => it.template_id === templateId && (it.due_at || '').startsWith(dateStr))
}

/** 当日实例幂等（按模板 + 日期 + 责任人/店铺级）。
 * userId=null 表示店铺级实例（target=team，按模板+日期去重）。
 */
export function hasInstanceTodayFor(
  instances: Array<{ template_id: string | number; due_at?: string | null; target?: string; assignee_id?: string | number | null }>,
  templateId: string | number,
  dateStr: string,
  userId: string | number | null,
): boolean {
  return (instances || []).some((it) => {
    if (it.template_id !== templateId) return false
    if (!(it.due_at || '').startsWith(dateStr)) return false
    if (userId == null) return it.target === 'store'
    return it.assignee_id === userId
  })
}

/** 组合任务到期时间：date + HH:mm → ISO +08:00。默认 17:00。 */
export function dueAt(dateStr: string, time: string | null | undefined): string {
  const t = typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '17:00'
  return `${dateStr}T${t}:00+08:00`
}

/** 是否已超时（超时=当前时刻 > due_at + deadline_hours）。 */
export function isOverdue(dueAtStr: string | null | undefined, deadlineHours: number | string | null | undefined, nowIso?: string): boolean {
  if (!dueAtStr) return false
  const due = new Date(dueAtStr).getTime()
  const nowMs = nowIso ? new Date(nowIso).getTime() : Date.now()
  return nowMs > due + (Number(deadlineHours) || 0) * 3600 * 1000
}
