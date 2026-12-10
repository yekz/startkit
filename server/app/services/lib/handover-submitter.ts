//
// 的 submitted_by。凡是「谁交接的」都要走本模块反查，禁从 creator_id / assignee_ids 猜：
//   - 可见性与收件：交班人既非负责人也非创建人，靠本模块拿到他的只读腿与通知腿；
// business_id 为空／提交行缺失／submitted_by 为空一律返回 0（调用方据此不授权、不回落）。
import FormSubmissions from '../../models/FormSubmissions.js'

/** 交班人 users.id；查无返回 0。 */
export async function handoverSubmitterOf(teamId: number, businessId: unknown): Promise<number> {
  const bid = Number(businessId)
  if (!Number.isFinite(bid) || bid <= 0) return 0
  const row = await FormSubmissions.query()
    .where('team_id', teamId)
    .where('id', bid)
    .select('submitted_by')
    .first()
  return Number(row?.submitted_by) || 0
}

/** 单行谓词：该用户是否为这条 handover 任务的交班人。 */
export async function isHandoverSubmitter(
  inst: { team_id?: unknown; business_id?: unknown; origin?: string | null } | null | undefined,
  userId: number,
): Promise<boolean> {
  const uid = Number(userId)
  if (!inst || inst.origin !== 'handover' || !(uid > 0)) return false
  return (await handoverSubmitterOf(Number(inst.team_id), inst.business_id)) === uid
}

/** 列表／批量面的 SQL 等价：交班人在 form_submissions 上有本人提交行的 handover 任务。
 *  占位符一个 `?`＝当前用户 id；与 `task_instances` 主表名同查询作用域内使用。
 *  business_id 不是物理 FK，故同店同 origin 双条件都要绑住，禁只按 id 相等放行。 */
export const HANDOVER_SUBMITTER_EXISTS = `(
  EXISTS (
    SELECT 1 FROM form_submissions fs
    WHERE fs.id = task_instances.business_id
      AND task_instances.origin = 'handover'
      AND fs.team_id = task_instances.team_id
      AND fs.submitted_by = ?
  )
)`
