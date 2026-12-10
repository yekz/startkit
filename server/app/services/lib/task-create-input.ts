// lib/task-create-input.ts — task.create 入参归一与幂等比对（从 TaskService.createInstance 摘出）
//
// 为什么收归本文件：
//   ① `TaskService.ts` 是体积棘轮冻结件（基线单源＝`tests/test_architecture.py::FILE_SIZE_BASELINES`，
//      只准更低），新逻辑必须落在新文件；② client_token 的「写点形态」与「比对面形态」必须是同一份
//      规则（trim → 截 64），两处各写一份即形态漂移＝比对静默失效、重复行照建，故归一与查询同文件单源。
import TaskInstances from '../../models/TaskInstances.js'

/** 幂等令牌截断上限：与 `task_instances.client_token` 落库形态同轨（写点即按本常量截）。 */
const CLIENT_TOKEN_MAX = 64

/** 成员/关注 id 列上限（旧端 `normalizeCreate` :32 口径＝超出即截，禁一次指派无限人）。 */
const ID_LIST_MAX = 50

/**
 * 指派／关注 id 列归一：非数组落空列；逐项取数字，只留正整数并去重，末尾截 50。
 * `assignee_id` 取本列表首项（旧端口径），故归一必须先于落库。
 */
export function normalizeIdList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const ids = [...new Set(raw.map((x: unknown) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))]
  return ids.slice(0, ID_LIST_MAX)
}

/** 幂等令牌归一：非空串 trim 后截 64；缺省／非串／全空白一律 null。 */
export function normalizeClientToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed ? trimmed.slice(0, CLIENT_TOKEN_MAX) : null
}

/**
 * 真幂等比对（「甲·真幂等」）：同店同创建人同令牌已有实例即返回既有行，无令牌／未命中返回 null。
 *
 * 四条判据边界，改动前必读：
 *   · 围栏＝（team_id, creator_id, client_token）三键。令牌由客户端自行生成，禁按「同店同令牌」
 *     命中他人建的单——命中即把他人实例（名称／负责人／完成人）随 task.create 响应出网，
 *     而 task.detail／list 是有可见性判定的；本人建的重放面不需要跨人命中，故收窄到创建人。
 *   · 比对面**含软删行**——令牌语义＝「这发提交对应那次创建」，删后重放若再建一行，连点防重承诺
 *     即被自己的删除动作击穿。`TaskInstances` 继承 AppBaseModel 软删作用域（默认查询注入
 *     `whereNull(deleted_at)`），故须 `withTrashed` 显式绕过；返回行带 `deleted_at` 出网，端上可判。
 *   · null 令牌互不相认（SQL `= NULL` 恒假），未传令牌的调用逐次照常建单。
 *   · 同键多行只可能是幂等闸上线前留下的重复，取 id 最小＝稳定返回最早那条。
 *
 * 无 DB 唯一索引兜底：两发并发同名令牌在「查→插」窗口理论上仍可各落一行（唯一索引的成本评估
 * 见 git log 226ebb2ca）。本函数只保证串行重放面——UI 双击／客户端重试。
 */
export async function findReusableTask(teamId: number, creatorId: number, raw: unknown): Promise<TaskInstances | null> {
  const token = normalizeClientToken(raw)
  if (!token) return null
  return TaskInstances.withTrashed(
    TaskInstances.query()
      .where('team_id', teamId)
      .where('creator_id', creatorId)
      .where('client_token', token)
      .orderBy('id', 'asc'),
  ).first()
}
