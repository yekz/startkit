// server/app/tasks/remind-log.ts
// teams.remind_log（TEXT 列，JSON 文本）命名空间化读写单源。
// 约束：expiry_remind 与 schedule_remind 同跑 08:00，各自写回必须只替换本命名空间、保留他方键——
// 否则后跑者涂掉先跑者的当日幂等标记，先跑者次日被残留 date 误判「今日已提醒」常年不发。
// 口径：列结构不动；幂等只认本命名空间键（log[ns].date）。
// 平铺形态（{date,count,sent}）不命中任何命名空间，读侧一律按空处理。

export type RemindNamespace = 'schedule' | 'expiry'

export function parseRemindLog(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const o: unknown = JSON.parse(raw)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 本命名空间当日是否已提醒（脏 JSON fail-open=未提醒：漏发比误跳过危害大） */
export function remindDoneOn(raw: string | null | undefined, ns: RemindNamespace, date: string): boolean {
  const entry = parseRemindLog(raw)[ns]
  return !!entry && typeof entry === 'object' && (entry as { date?: unknown }).date === date
}

/** 写回：整键覆盖本命名空间 entry，保留他方（含 legacy 平铺键）不动，返回 JSON 字符串 */
export function mergeRemindEntry(
  raw: string | null | undefined,
  ns: RemindNamespace,
  entry: Record<string, unknown>,
): string {
  const log = parseRemindLog(raw)
  log[ns] = entry
  return JSON.stringify(log)
}
