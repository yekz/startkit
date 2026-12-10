// LeftMemberShield.ts — 离职成员在途单据的「读时屏蔽」判据
//
// 口径：**读时屏蔽，不改别人已提交的单据数据**——离职写入点不对他人/离职者的
// 变更单列表）按「发起人在该店已 left」把在途项挡出口径。
//
// 屏蔽判据单源（本文件）：单据在途（status=pending）且发起人在其归属店成员行 status='left'。
// 不屏蔽：① 终态单（approved/rejected/cancelled…历史留痕照常可见）；
//        ② 「我发起的」视图（离职者本人看自己的单不构成对他人的干扰）；
//        ③ 发起人缺失（null）的单——无从判定，放行不吞。
//
// 可逆性：复职（member.rejoin）后 left 行消失 → 在途项自动恢复可见，全程零写侧回滚。
// 风险与取舍（如实登记）：被屏蔽的在途单会「看不见但仍在」，若长期不处理会滞留；
//   需要推进时由店长走正常审批/取消流程处理，或复职发起人后操作。
import Members from '../../models/Members.js'

/** 该店 status='left' 的成员行 id 集合（发起人维度屏蔽判据的原料；取值域＝members.id） */
export async function leftUserIdsByTeam(teamId: number): Promise<Set<number>> {
  const rows = await Members.query()
    .where('team_id', teamId)
    .where('status', 'left')
    .select('id')
  const out = new Set<number>()
  for (const r of rows) {
    if (r.id != null) out.add(Number(r.id))
  }
  return out
}

/** 多店批量版：Map<teamId, Set<left 成员行 id>>（审批中心聚合按店判定用） */
export async function leftUsersByTeamIds(teamIds: number[]): Promise<Map<number, Set<number>>> {
  const uniq = [...new Set(teamIds.filter((s) => Number.isFinite(Number(s))))].map(Number)
  const out = new Map<number, Set<number>>()
  if (!uniq.length) return out
  const rows = await Members.query()
    .whereIn('team_id', uniq)
    .where('status', 'left')
    .select('team_id', 'id')
  for (const r of rows) {
    const sid = Number(r.team_id)
    let bucket = out.get(sid)
    if (!bucket) {
      bucket = new Set()
      out.set(sid, bucket)
    }
    if (r.id != null) bucket.add(Number(r.id))
  }
  return out
}

/** 单条读结果是否命中屏蔽：归属店 + 发起人 + 在途态 三条件同时成立才屏蔽 */
export function isLeftApplicantPending(
  leftMap: Map<number, Set<number>>,
  teamId: number | null | undefined,
  applicantId: number | null | undefined,
): boolean {
  if (teamId == null || applicantId == null) return false
  return leftMap.get(Number(teamId))?.has(Number(applicantId)) === true
}
