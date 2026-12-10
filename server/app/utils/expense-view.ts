//
// 在 ApprovalCenterController 里手抄了三遍——列表 todo/all 腿、列表 initiated 腿、
// 详情 header。三处副本＝「同一枚枚举三处副本不同源」那类线上缺陷的重演条件
// （判据与教训见 docs/testing/E2E-用户故事映射.md 条目 143 ①）。
//
// 语义约定：
//   - `expenseAmountText` 只出「1,234.56」纯数字串，¥ 符号由调用方按所在面决定
//     （标题里是 `¥${amt}`，字段行里是 `¥${amt}`，两处形态一致）。
//     详情面不需要（`approval.detail` 的 `extra.totalAmount` 已单行显示，重复即双源）。
//
// 纯函数：不发 DB 查询、不读 HttpContext。

/** 报销金额显示串：千分位＋固定两位小数（`null`／脏值退 0.00，禁 NaN 上屏）。 */
export function expenseAmountText(raw: unknown): string {
  const n = Number(raw ?? 0)
  return (Number.isFinite(n) ? n : 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/**
 */
export function expenseFields(
  teamName: string,
  typeName: string,
  reason: unknown,
  totalAmount?: unknown,
): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [
    { label: '所属团队', value: teamName },
    { label: '报销类型', value: typeName },
  ]
  if (totalAmount !== undefined) rows.push({ label: '报销总额', value: `¥${expenseAmountText(totalAmount)}` })
  rows.push({ label: '报销事由', value: String(reason ?? '') })
  return rows
}
