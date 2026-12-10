// start/events.ts — 事件监听器注册（@poppinss/events 落地）
// 经 adonisrc.ts preloads 显式加载（v7 无自动发现），server 进程启动即注册；
// 非 HTTP 进程（进程内直调 / cron worker）由 audit()/LeaveService emit 惰性保底注册。
import { registerAuditListener } from '../app/services/audit.js'
import { registerNotifyListener } from '../app/listeners/NotifyListener.js'
import { registerApprovalListener } from '../app/listeners/ApprovalListener.js'
import { registerApprovalRealtime } from '../app/services/ApprovalRealtime.js'
import { registerFollowNotifyListener } from '../app/listeners/FollowNotifyListener.js'
import { registerConfigListeners } from '../app/services/ConfigService.js'
// type-only：载荷复用 NotifyRecipients 的域联合，禁在此抄第二份字面量联合（运行时零依赖）
import type { FollowEntityType } from '../app/services/lib/NotifyRecipients.js'

// 立即注册（server 进程启动即加载；registerApprovalListener 惰性幂等，重复调用安全）
registerApprovalListener()
// 审批中心 SSE 频道授权闸（方案；内部走 app.booted 惰性挂接，无 preload 时序假设）
registerApprovalRealtime()

// ConfigService 配置变更副作用订阅（invite token 清理 / 千问凭证重连 / 飞书重连...）
registerConfigListeners()

// ── audit:log payload（事件载荷统一集中在 events.ts，emit 方 audit.ts + 消费方 AuditListener 均引用本定义）──
export interface AuditPayload {
  ctx: { user_id?: number | string | null; id?: number; team_id?: number | string | null; on_behalf_of?: number | string | null }
  action: string
  targetType: string
  targetId: string | number
  before: string | null
  after: string | null
  trx?: any
  /** 落库后的 audit_logs.id（由 AuditListener 写入后回填，供下游 listener 追溯/幂等）。
   *  仅当 AuditListener 先于下游 listener 注册时有值；下游须按「可能为 undefined」处理。 */
  audit_log_id?: number
  /** 流水时间覆盖（仅历史回填用）：有值时排班流水行按它落库，而非数据库默认当前时间。
   *  实时链路一律不传——由 `created_at` 列的 DEFAULT CURRENT_TIMESTAMP 兜底。 */
  occurred_at?: string | null
}

// ── task:completed payload（定义在独立文件便于跨模块引用）──
// 契约（收窄）：**不含任何业务专属字段**（§11.3 依赖倒置）。
//  随团队组＋排班组删除：打卡（punch）与交班会签（handover）两类 origin 的业务侧
export interface TaskCompletedPayload {
  /** task_instances.id（PunchService.submit 路径必带；会签路径必有） */
  instanceId?: number
  teamId: number
  /** 最后完成的人（userId）——会签场景下是签满最后一人 / punch 场景是打卡人 */
  completedBy: number
  /** 会签累计已签人列表 */
  completedByList: number[]
  /** 任务实例来源（manual／template） */
  origin: string
  /** 业务类型（保留域暂无业务单形态，恒 null） */
  businessType: string | null
  /** 业务表主键（同上，恒 null） */
  businessId: number | null
  completedAt: string
}

// ── schedule:changed payload（新增 · §4.1/§4.2）──
// 排班模块 7 个写入口经 _commitScheduleChange() 事务提交后统一 emit；
// PunchListener 是唯一消费方，按 §4.2 矩阵联动打卡行/任务，version 幂等。
export interface ScheduleChangedPayload {
  teamId: number
  /** 受影响的排班人（userId；取消排班等场景为当事人） */
  userId: number
  /** 排班日期 YYYY-MM-DD */
  date: string
  /** 变更前班次/状态（无班次时 shiftId=null） */
  before: { shiftId: number | null; status: string | null }
  /** 变更后班次/状态（取消排班时 shiftId=null） */
  after: { shiftId: number | null; status: string | null }
  /** schedules.version（事件幂等：≤ 打卡行 schedule_version 则丢弃） */
  version: number
  /** 变更类型（事件载荷词表，不入 DB 故不进 canon 枚举：assign/unassign/cancel/swap/rollback/template/import/restore） */
  changeType: string
}

// ── 审批流通用事件（FlowEngine advanceChain/rebuild 后由各域 Service emit）──
// 统一载荷，不区分域；ApprovalListener 消费，路由到域 Service.onApprovalCompleted() 做领域后处理。
// 域专属事件（leave:approved/swap:approved/...）保留给 NotifyListener 发通知——两者并存，通用事件做解耦、域事件做通知。
export interface ApprovalCompletedPayload {
  /** business_type（保留域现无业务类型；平台化后由新 kind 挂入） */
  businessType: string
  businessId: number
  teamId: number
  /** approved / rejected */
  finalStatus: 'approved' | 'rejected'
  actorId: number
  comment: string | null
  /** chainResult.allDone = true 时 finalStatus 必非 null；= false 时 advanced=true 表示中间节点推进 */
  advanced?: boolean
  nextNodeSeq?: number | null
}

// ── NotifyListener 域事件 payload（task 升级通知； 随排班组删除，
// 统一集中到 events.ts，NotifyListener.ts 仅做 handler 实现 + re-export。

/** 任务升级事件载荷 */
export interface TaskEscalatedPayload {
  instanceId: number
  teamId: number
  taskName: string | null
  assigneeId: number | null
  reason: string | null
  /** 触发升级的操作人（人工核验升级=actor.id；通知对话头像来源用，方案） */
  actorId?: number | null
}

/** 待核验事件载荷（task:pending_verify）
 *  —— 任务提交后停在 submitted（待核验）时发出，收件人 = 本店核验人（owner∪manager）。
 *  载荷只带事实：不含收件人集合（NotifyListener 现算）、不含通道/文案决策。 */
export interface TaskPendingVerifyPayload {
  instanceId: number
  teamId: number
  taskName: string | null
  /** 提交人（收件人集合须排除此人——本人不核验自己那份） */
  submitterId: number
  /** 任务截止时刻（通知 time 槽位用；无截止传 null） */
  dueAt: string | null
}

// ── 评论 / 进度通知事件（方案 docs/方案/-单据关注列表与进度通知方案.md §5.1）──
// 同 stock:submitted（原 points:changed 先例已随积分域  下线）：**只带事实**——不含收件人集合（NotifyRecipients 现算）、
// 不含通知标题/通道决策（FollowNotifyListener 的职责）。

/** 新评论（CommentsService.addComment 唯一入口 → 6 域共用） */
export interface CommentAddedPayload {
  /** comments.module_type 口径；与 NotifyRecipients 的 FollowEntityType 同枚举 */
  moduleType: FollowEntityType
  moduleId: number
  teamId: number
  /** 评论提交人（通知排除对象；原「自动关注对象」身份随 follow 域删除移除） */
  actorId: number
  commentId: number
  /** 评论正文摘要（截断后，供通知文案） */
  excerpt: string
}

/** 进度更新（跟进 / 状态流转 / 任务核验） */
export interface EntityProgressPayload {
  entityType: FollowEntityType
  entityId: number
  teamId: number
  actorId: number
  /** followup=写跟进 · status=关单或重开 · verify=任务核验通过 */
  kind: 'followup' | 'status' | 'verify'
  from_status?: string | null
  to_status?: string | null
  excerpt?: string
}

// 扩展 EventsList 类型（v7 主入口不 re-export EventsList，须挂 @adonisjs/core/types；
// v6 官方示例的 `declare module '@adonisjs/core'` 在 v7 静默失效—— 实测）
declare module '@adonisjs/core/types' {
  interface EventsList {
    'audit:log': AuditPayload
    'task:escalated': TaskEscalatedPayload
    // Phase 6 任务完成事件（TaskService.completeInstance / submitInstance verified 分支 emit）
    'task:completed': TaskCompletedPayload
    // task:pending_verify：任务提交后停在 submitted（待核验）时 emit。
    // 唯一消费方 = NotifyListener（通知本店核验人 owner∪manager）；emit 必须在事务提交后
    'task:pending_verify': TaskPendingVerifyPayload
    //   仅服务于 PointsListener（迟到/早退/超时自动扣分），消费方与生产端同批下线：
    //   PunchListener 不再 emit、task_escalate 不再 emit，载荷类型 Payload 同步删除。
    // comment:added / entity:progress：评论与进度事实（关注列表方案 §5.1）。
    // 唯一消费方 = FollowNotifyListener（角色人 − 操作人；原「自动关注 + 角色人∪关注人扇出」
    'comment:added': CommentAddedPayload
    'entity:progress': EntityProgressPayload
    // 审批流通用事件（ApprovalListener 消费，路由到域 Service）
    'approval:completed': ApprovalCompletedPayload
  }
}

// 顺序即语义：AuditListener 先注册（回填 payload.audit_log_id），下游 listener 后注册（读它）
registerAuditListener()
registerNotifyListener()
// 审批事件、收件人集合互斥的形状随关注面删除消散——本 listener 只订阅 comment:added 与
// entity:progress 两支，发「角色人 − 操作人」；审批结果通知全归 NotifyListener
registerFollowNotifyListener()
