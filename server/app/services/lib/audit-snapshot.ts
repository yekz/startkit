// services/lib/audit-snapshot.ts — 审计「变更前／变更后快照」的单一取法
//
// 为什么要有本件：审计快照是「整行序列化后交给 audit() 落库」，不是「出网字段拼装」，
// 但它写成 `row.toJSON()` 时与出网第 2 轨同形 ⇒ 守卫 `tests/test_architecture.py::DP-02-A`
// （扫描根＝`server/app/controllers`，判据＝`.toJSON()` 出现次数）把审计腿一并计数。
// 本件让 controller 侧只写 `auditSnapshot(行)`：快照口径收到一条腿上，DP-02-A 的计数
// 恢复只反映它要管的对象（出网拼装）。守卫 `tests/test_audit_snapshot_single_source.py` 锁这三面。
//
// 形状约定（与 `services/audit.ts::audit` 的入参一致）：
//   · 行不存在返回 `null`——审计的「无前态」（新建）与「无后态」（删除）就是 null，禁塞空对象；
//   · 返回浅拷贝，脱敏只改写副本，禁回写模型实例（实例后续还要参与 save／出网序列化）；
//   · `redact` 由调用方点名凭据列，值为 string 的按 URL 末段口径折起。列值若是非 URL 的
//     凭据明文（token 裸列），必须先扩本函数再入快照，禁在 controller 里就地拼。
type JsonRow = { toJSON(): Record<string, unknown> } | null | undefined
/** 审计快照的行形状＝整行序列化后的浅拷贝（非出网字段拼装）。 */
type AuditSnapshot = Record<string, unknown>

/** URL 末段折起（沿用 `notify.ts::maskUrl` 口径：前缀结构保留供人核对通道归属）。 */
function maskUrlTail(url: string): string {
  const idx = url.lastIndexOf('/')
  return idx < 0 ? '***redacted***' : `${url.slice(0, idx + 1)}***redacted***`
}

/**
 * 整行审计快照；`row` 为空（查无此行）返回 null。
 * @param redact 需脱敏的列名清单，默认不脱敏（非凭据表按默认调用）。
 */
export function auditSnapshot(
  row: JsonRow,
  redact: readonly string[] = [],
): Record<string, unknown> | null {
  if (!row) return null
  const snap = { ...row.toJSON() } as AuditSnapshot
  for (const key of redact) {
    if (typeof snap[key] === 'string') snap[key] = maskUrlTail(snap[key] as string)
  }
  return snap
}
