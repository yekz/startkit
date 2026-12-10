// services/TaskDutyService.ts — target='duty'（当班每人一份）逐人单的维护口
//
// 与 TaskService 的分工：TaskService 是任务域总入口（模板/实例 CRUD，行数已被
// `tests/test_architecture.py::test_file_size_ratchets` 冻结），duty 档这类新增的
// 「逐人单专属写口」落在本文件，不再往 God class 里长。
import TaskInstances from '../models/TaskInstances.js'
import { now, type Actor, SYSTEM_ACTOR } from './util.js'
import { audit } from './audit.js'
import lucidDb from '@adonisjs/lucid/services/db'

/**
 * duty 档（当天值班人每人一份）pending 单的转指派：双列同写 `assignee_id` ＋ `assignee_ids`。
 * 返回 false＝不满足转派条件（行不存在/非 pending/顶替者非本店 active 成员），调用方记日志。
 *
 * 不复用 `TaskService.syncAssignees`：它是 team 多人共享单的重算口，会把 `assignee_id` 置 null；
 * 而 duty 的逐人幂等键正是 `assignee_id`（`task-helpers.hasInstanceTodayFor` 非 team 分支），
 * 置 null 后下一轮 task_gen 认不出「顶替者已有单」→ 同日同人重复生成。
 * 不复用 `handleEscalation` 的 reassign：那是管理端处置腿（须 `task.manage`、写 `task.escalate.*`
 * （原登记理由「该函数锁内重读不拦 status='closed'」已于 甲补守卫闭环，见归档。）
 */
export async function transferDutyAssignee(
  teamId: number,
  instanceId: number,
  toUserId: number,
  actor: Actor = SYSTEM_ACTOR,
): Promise<boolean> {
  return await lucidDb.transaction(async (tx) => {
    const cur = await TaskInstances.query({ client: tx as never })
      .where('id', instanceId).where('team_id', teamId).forUpdate().first()
    if (!cur || cur.deleted_at) return false
    // 只转 pending：已提交/已核验/已升级的单工作已经发生，改派＝篡改他人完成记录
    if (cur.status !== 'pending') return false
    // 顶替者须是本店 active 成员（范式同 reassign）：外人 id 落进负责人列会让「我的任务」命中一个不属于本店的人
    const Members = (await import('../models/Members.js')).default
    const memberRow = await Members.query({ client: tx as never })
      .where('team_id', teamId).where('id', toUserId).where('status', 'active').first()
    if (!memberRow) return false

    const before = cur.toJSON()
    cur.assignee_id = toUserId
    cur.assignee_ids = JSON.stringify([toUserId])
    cur.updated_at = now()
    cur.useTransaction(tx as never)
    await cur.save()
    await audit(actor, 'task_instance.transfer_duty_assignee', 'task_instances', cur.id, before, cur.toJSON(), tx)
    return true
  })
}
