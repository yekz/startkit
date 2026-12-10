// api/registry.ts — POST /api 统一入口的**注册表层**（M-B，从 ApiController 抽离）
// 四重注册表 + 鉴权链函数，ApiController 只做 handle dispatch + re-export。
// 新增 action 只改此文件（或拆域 meta/ 子文件后 import 聚合）。
import type { HttpContext } from '@adonisjs/core/http'
import type { AuthCtx } from '../auth/scope.js'
import type { ResolvedSession } from '../auth/login-router.js'
import { ApiError } from '../services/util.js'
import { toPositiveInt } from '../utils/to-int.js'

// 预加载动态 import 的模块——避免运行时首次 import 触发 ESM 重新求值
import { applyImpersonation, assertActionAllowedUnderImpersonation } from '../auth/impersonate.js'
import { requirePlatformPerm, platformSessionPerms } from '../auth/login-router.js'
import { requireUser } from '../auth/extract.js'
import { requireTeamAccess, requireOwner, requireOwnedTeam, requirePrimaryShopTeam } from '../auth/team-access.js'
import { requirePerm, requireAnyPerm, requireAnyTeamPerm } from '../auth/rbac.js'

// 预加载所有 Controller —— 避免运行时动态 import 首次加载触发副作用
import * as AuthCtrl from '../controllers/AuthController.js'
import * as TeamsCtrl from '../controllers/TeamsController.js'
import * as TeamMembersCtrl from '../controllers/TeamMembersController.js'
import * as InvitationsCtrl from '../controllers/InvitationsController.js'
import * as TasksCtrl from '../controllers/TasksController.js'
import * as UserPrefsCtrl from '../controllers/UserPrefsController.js'
import * as AuditLogsCtrl from '../controllers/AuditLogsController.js'
import * as ClientCtrl from '../controllers/ClientController.js'
import * as RolesCtrl from '../controllers/RolesController.js'
import * as UserCtrl from '../controllers/UserController.js'
import * as UserRoleCtrl from '../controllers/UserRoleController.js'
import * as ApprovalCenterCtrl from '../controllers/ApprovalCenterController.js'
import * as ApprovalFlowsCtrl from '../controllers/ApprovalFlowsController.js'
import * as AdminCtrl from '../controllers/AdminController.js'
import * as AiCtrl from '../controllers/AiController.js'
import * as FormSchemasCtrl from '../controllers/FormSchemasController.js'
import * as FormMountsCtrl from '../controllers/FormMountsController.js'
import * as NotifyChannelsCtrl from '../controllers/NotifyChannelsController.js'
import * as NotifyPointCtrl from '../controllers/NotifyPointController.js'
import * as NotifyRecordCtrl from '../controllers/NotifyRecordController.js'
import * as FormSubmissionsCtrl from '../controllers/FormSubmissionsController.js'
import * as NotificationsCtrl from '../controllers/NotificationsController.js'
import * as AuditCtrl from '../controllers/AuditController.js'
import * as PlatformCtrl from '../controllers/PlatformController.js'

/**
 * Controller 模块命名空间的读取形状（导出名 → handler）。
 * 调用侧只有 `ApiController` 一处：它按 `typeof handler !== 'function'` 先 fail-closed 404，
 * 收窄后才调用——故本表无需把每个 handler 的签名抄进来（抄了就是第二份真相，必然漂移）。
 */
export type CtrlModule = Record<string, unknown>

/** action 前缀 → 已预加载的 Controller 模块（避免运行时动态 import 触发副作用） */
export const ACTION_TO_MODULE: Record<string, CtrlModule> = {
  auth: AuthCtrl,
  team: TeamsCtrl,
  team_member: TeamMembersCtrl,
  invitation: InvitationsCtrl,
  task: TasksCtrl,
  user_prefs: UserPrefsCtrl,
  audit: AuditLogsCtrl,
  client: ClientCtrl,
  role: RolesCtrl,
  user: UserCtrl,
  userRole: UserRoleCtrl,
  approval: ApprovalCenterCtrl,
  approval_flow: ApprovalFlowsCtrl,
  admin: AdminCtrl,
  ai: AiCtrl,
  form_schema: FormSchemasCtrl,
  form_mount: FormMountsCtrl,
  form_submission: FormSubmissionsCtrl,
  notify_channel: NotifyChannelsCtrl,
  // 通知点级配置
  notify_point: NotifyPointCtrl,
  // 通知发送记录（老板审核视角）
  notify_record: NotifyRecordCtrl,
  member: TeamMembersCtrl,
  // 系统内通知中心
  notification: NotificationsCtrl,
  // SaaS 平台域（§三 5 个平台权限点对应的 action，阶段 2 第 2 片）
  platform: PlatformCtrl,
}

/**
 * ACTION_TO_HANDLER —— action 名 → Controller handler 的**显式**映射
 *
  * 为什么需要它：`handle()` 的默认解析规则是「首个 '.' 前为前缀，其后全部为方法名」，
  * 但 action 名（如 `schedule.swap.commentAdd`）与 Controller 导出名（`swapCommentAdd`）
 * 之间**不是机械可推导的**（前缀法解析出 `swap.commentAdd`，导出名里不存在）。
  *  默认解析不适用的 action 会返回 `code:404 action 不存在`，前端零改动兼容要求保留这些名字。
  * 故用本表显式映射：逐条以 service 函数语义对准 Controller 方法语义。
 *
  * defaults：action 语义中隐含的固定参数（如 `leave.approve` 隐含 `approve: true`），
 * 合并规则为 `{...defaults, ...data}` —— 前端显式传值时以前端为准。
 */
export const ACTION_TO_HANDLER: Record<string, { module: CtrlModule; method: string; defaults?: Record<string, unknown> }> = {
  // ── 导出类（handler 为 exportItems，语义较 export 收窄） ──
  'audit.export': { module: AuditLogsCtrl, method: 'exportItems' },
  // ── 删除类（handler 为 del：避开 TS/JS 保留字歧义） ──
  'role.delete': { module: RolesCtrl, method: 'del' },
  // ── notification 域：snake_case → camelCase handler 显式映射（unread_count → unreadCount） ──
  'notification.unread_count': { module: NotificationsCtrl, method: 'unreadCount' },
  // 用工关系授权信息：通知中心顶部授权条读模板 ID 列表，snake_case 同款显式映射
  'notification.wechat_auth': { module: NotificationsCtrl, method: 'wechatAuth' },
  // 用工关系订阅真值上报：微信订阅 success 后把本次发起的模板集合报上来记已订
  'notification.wechat_subscription.report': { module: NotificationsCtrl, method: 'wechatSubscriptionReport' },
  // ── client 域：action 第二段 `error.report` 含点，默认规则会拿它当方法名 → 必 404 ──
  'client.error.report': { module: ClientCtrl, method: 'errorReport' },
  'audit.monthly': { module: AuditCtrl, method: 'monthly' },
  // ── 表单引擎：delete 为 JS 保留字，handler 导出名为 del（同 role.delete 等惯例）──
  'form_mount.delete': { module: FormMountsCtrl, method: 'del' },
  // ── task 域（task.* 为任务实例，task.template.*/task.list.* 为模板与清单） ──
  'task.assignee.add': { module: TasksCtrl, method: 'assigneeAdd' },
  'task.assignee.remove': { module: TasksCtrl, method: 'assigneeRemove' },
  'task.comment.add': { module: TasksCtrl, method: 'commentAdd' },
  'task.comment.list': { module: TasksCtrl, method: 'commentList' },
  'task.complete': { module: TasksCtrl, method: 'instanceComplete' },
  'task.create': { module: TasksCtrl, method: 'instanceCreate' },
  'task.delete': { module: TasksCtrl, method: 'instanceDel' },
  'task.escalate.handle': { module: TasksCtrl, method: 'escalateHandle' },
  'task.escalate.list': { module: TasksCtrl, method: 'escalateList' },
  'task.list': { module: TasksCtrl, method: 'instanceList' },
  'task.list.create': { module: TasksCtrl, method: 'listCreate' },
  'task.list.customField.upsert': { module: TasksCtrl, method: 'listCustomField' },
  'task.list.delete': { module: TasksCtrl, method: 'listDelete' },
  'task.list.list': { module: TasksCtrl, method: 'listList' },
  'task.list.tasks': { module: TasksCtrl, method: 'listTasks' },
  'task.list.update': { module: TasksCtrl, method: 'listUpdate' },
  'task.restart': { module: TasksCtrl, method: 'instanceRestart' },
  'task.template.disable': { module: TasksCtrl, method: 'tplDisable' },
  'task.template.list': { module: TasksCtrl, method: 'tplList' },
  'task.template.upsert': { module: TasksCtrl, method: 'tplUpsert' },
  'task.update': { module: TasksCtrl, method: 'instanceUpdate' },
  // ── user.prefs.*：ACTION_TO_MODULE 的 `user` 前缀指向 UserController，偏好设置在独立 Controller ──
  'user.prefs.get': { module: UserPrefsCtrl, method: 'get' },
  'user.prefs.set': { module: UserPrefsCtrl, method: 'set' },
  // ── 平台域（action 名含两段点，默认前缀解析会取不存在的导出名 → 逐条显式映射）──
  'platform.tenant.list': { module: PlatformCtrl, method: 'tenantList' },
  'platform.account.list': { module: PlatformCtrl, method: 'accountList' },
  'platform.config.list': { module: PlatformCtrl, method: 'configList' },
  'platform.audit.list': { module: PlatformCtrl, method: 'auditList' },
  'platform.member.list': { module: PlatformCtrl, method: 'memberList' },
  'platform.impersonate.start': { module: PlatformCtrl, method: 'impersonateStart' },
  // ── 邀请域：默认前缀解析已能命中，仍逐条显式登记，
  //    好让 `ACTION_TO_HANDLER` 成为四枚 action 的单一注册面（守卫 test_action_meta_guard 对表）──
  'invitation.create': { module: InvitationsCtrl, method: 'create' },
  'invitation.list': { module: InvitationsCtrl, method: 'list' },
  'invitation.revoke': { module: InvitationsCtrl, method: 'revoke' },
  'invitation.accept': { module: InvitationsCtrl, method: 'accept' },
  //    goods_detail / pur_deliver_bills），默认前缀规则会推出 `goods_detail` 这类不存在的导出名 → 线上 404，
  //    故尾段含下划线的 action 全部显式映射到驼峰 handler（同 audit.schedule_flow 一族先例）。
  //    团队／员工绑定视图与两枚同步、两枚绑定写＝绑定域 handler，落
  // 列表族（多店作用域 team_ids + 分页）
  // 详情族（单头 + 细行）
  //   店 + 单号精确查，出参是清单（撞号多行）——不属「按 id 单点取」的详情族，语义独立
  //   尾段带下划线（diary_home…），默认前缀规则会推出不存在的导出名 → 必须显式映射驼峰 handler。
  //    尾段 snake_case（admin_signals / team_signals / share_get / share_set）⇒ 默认前缀规则
}

/**
 * ACTION_ID_PARAM —— action → 该 action 的「实体 id」在 data 中的键名
 *
 * 背景：新 Controller 一律按 RESTful 习惯从 `params.id` 取实体主键（63 处 `Number(params.id)`），
 * 而前端传的是**具名参数**（`box_id` / `team_id` / `item_id` …）。
 * dispatch 层若只搬运 `data.id`，具名参数到不了 params.id → `Number(undefined)` = NaN
 * → 大面积 400「无效店铺 ID / 无效 ID」。
 * 故本表声明「每个 action 的 params.id 应该取自 data 的哪个键」。
 *
 * 【证据链：三路独立信号交叉验证，非启发式猜测】
 *   S1 = 新端 service 函数首个形参名（最硬，语义即实体 id）
 *   S2 = 新端 Controller 左侧变量名（如 `const boxId = Number(params.id)`）
 *   S3 = 测试实传键
 * 禁用「取第一个 data.*_id」的启发式：调用方常先取 teamId 再取实体 id，会把
 * `leave.detail` 误判成 team_id（真值 leave_id）。映射一律按 service 形参语义逐条核对。
 *
 * 【为什么必须 per-action，不能按控制器一刀切】
 * 同族不同参：`expense.approve` 用 `approval_id`，而 `expense.detail/cancel/commentAdd/commentList`
 * 用 `expense_id`。按 Controller 归一会把两者混为一谈。
 *
 * 【刻意不收录的两条 —— 新旧契约语义分歧，非映射问题】
  *   按 scheduleId 操作单条的两枚 action：调用方只传 team_id/user_id，没有 schedule_id，
  *   按 id 取值跑不通，故不收录（如需支持须先补齐入参契约）。
 */
export const ACTION_ID_PARAM: Record<string, string> = {
  'role.delete': 'role_id',
  'role.update': 'role_id',
  'task.complete': 'instance_id',
  'task.delete': 'instance_id',
  'task.detail': 'instance_id',
  'task.restart': 'instance_id',
  'task.update': 'instance_id',
  'task.list.customField.upsert': 'list_id',
  'task.list.delete': 'list_id',
  'task.list.tasks': 'list_id',
  'task.list.update': 'list_id',
}

/**
 * gated_in_handler —— 该 action 实际越权面判定在 handler 侧的取值（8 枚定域）
 * 无 perms 的条目必须声明本字段；必填由 `tests/test_gated_in_handler_roster.py` 钉，
 * TS 层保持可选，好让带 perms 的条目不引用它。
 * 逐枚取值单源＝`docs/方案/-CP-02-A-184枚无perms条目的handler门禁名册.md` §二
 */
export type GatedInHandler = 'owner' | 'scope' | 'row' | 'perm' | 'role' | 'none' | 'public' | 'multi'

/**
 * ACTION_META —— 全部 action 的 auth/perms 元数据
 * 规模不在本注释写死：以 `docs/architecture/系统架构.md` §6.4 的 `action_registry_stats`
 * 派生块为准（源 `tools/build_docs.py::_block_action_registry_stats`，禁手写副本）
  * auth 数组为**依赖链**，顺序执行
 * perms 字段在 auth 含 perm/anyperm/anyteamperm 时生效
 */
export const ACTION_META: Record<string, { auth: string[]; perms?: string | string[]; gated_in_handler?: GatedInHandler }> = {
  // handler 硬依赖 auth_user.id，无 token 时 null.id → TypeError 500；
  // 后台管理端点要求登录，auth: ['user'] 由鉴权层统一拦截返回 401
  'admin.backupList': { auth: ['user'], gated_in_handler: 'owner' },
  'admin.checkLoginQr': { auth: [], gated_in_handler: 'role' },
  // dev-only 本地快捷登录：公开注册，handler 内部以 NODE_ENV!=='production' 兜底（生产 404）
  'admin.devQuickLogin': { auth: [], gated_in_handler: 'role' },
  'admin.errorLogList': { auth: ['user'], gated_in_handler: 'owner' },
  'admin.exportAll': { auth: ['user'], gated_in_handler: 'owner' },
  'admin.importData': { auth: ['anyperm'], perms: 'backup.manage' },
  'admin.loginQr': { auth: [], gated_in_handler: 'public' },
  'admin.logout': { auth: ['user'], gated_in_handler: 'owner' },
  'admin.me': { auth: ['user'], gated_in_handler: 'multi' },
  // 阶段 2 多租户选择/切换：公开轮询腿同款（auth:[]），准入由 handler 内一次性凭证
  // （select_key / token 归属）校验承担，越权面登记为 row（行级凭证判定）。
  'admin.selectTenant': { auth: [], gated_in_handler: 'row' },
  'admin.switchTenant': { auth: [], gated_in_handler: 'row' },
  'admin.seedPresetTemplates': { auth: ['anyperm'], perms: 'backup.manage' },
  // 用户审计列表：owner 专属（handler 内 isAnyTeamOwner 门禁）；
  // handler 硬依赖 auth_user.id，auth: ['user'] 由鉴权层统一拦截
  'admin.userList': { auth: ['user'], gated_in_handler: 'owner' },
  //  系统配置中心：configList 只读登录可查，configUpdate 需 backup.manage 写权限
  // 读侧与写侧（configUpdate/configDelete）同门槛 —— backup.manage
  // （老板专属、不可委派，见 canon.d/data.rbac.yaml），读写对称。
  // 理由：配置项本身（是否配了飞书/微信凭据、各类阈值）即敏感信息，值脱敏只是纵深防御第二层，
  // 第一层必须是鉴权，故不开放给任意登录用户（含店员）。
  'admin.configList': { auth: ['user', 'anyperm'], perms: ['backup.manage', 'platform.config.manage'] },
  'admin.configUpdate': { auth: ['user', 'anyperm'], perms: ['backup.manage', 'platform.config.manage'] },
  'admin.configDelete': { auth: ['user', 'anyperm'], perms: ['backup.manage', 'platform.config.manage'] },
  // ai.ask 豁免 RBAC（越权收窄方案）：全局聚合形态仅挂 auth:['user']，
  //   范围由 handler 内 resolveVisibleTeamIds 收窄（显式店校验可见性，空店走 resolveAiScope 全局聚合；
  //   与 audit.schedule_flow / report.attendance_* 同族豁免——全员可用、无权限点，
  'ai.ask': { auth: ['user'], gated_in_handler: 'multi' },
  'ai.conversationDelete': { auth: ['user'], gated_in_handler: 'owner' },
  'ai.conversationDetail': { auth: ['user'], gated_in_handler: 'owner' },
  'ai.conversationList': { auth: ['user'], gated_in_handler: 'row' },
  // 审批中心（权限审计 AUD-P4）：查询类补 approval.view 门禁。
  // 该点已全员持有（owner/supervisor/manager/staff 及 manager/staff 身份兜底），
  // 故不影响小程序店员侧 scope='initiated'（我发起的）视图。
  'approval.center': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  // 审批类型注册表（客户端取列表筛选 tab + detail 操作按钮可见性）
  'approval.registry': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  // 统一审批详情页入口——后端内部做 team-scope 过滤
  'approval.detail': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  // 统一审批操作入口（：聚合 approve/reject/rollback/cancel/commentAdd/commentList）
  //  权限审计 AUD-P4：action 层统一挂 approval.view（全员持有）；
  //   审批人专属操作（approve/reject/rollback/transfer）的目标域权限点由 dispatchOp 内
  //   按 canonical admin_perms 二次校验（见 ApprovalCenterController.assertApproverPerm）。
  'approval.approve': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  'approval.reject': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  'approval.rollback': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  'approval.cancel': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  'approval.commentAdd': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  'approval.commentList': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  'approval.withdraw': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  'approval.resubmit': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  // 催办：统一入口 approval.remind（P0-3，上线；approval_tasks.reminded_at/remind_count，1h 限流）
  'approval.remind': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  // 转交（service 内部守卫：当前节点审批人本人或 team owner）
  'approval.transfer': { auth: ['user', 'anyperm'], perms: 'approval.view' },
  // 审批流程管理（handler 内部 canManageFlow 守卫 owner 或 approval.flow_manage 权限）
  'approval_flow.create_custom': { auth: ['user'], gated_in_handler: 'multi' },
  'approval_flow.history': { auth: ['user'], gated_in_handler: 'multi' },
  'approval_flow.list': { auth: ['user'], gated_in_handler: 'multi' },
  'approval_flow.preview': { auth: ['user'], gated_in_handler: 'multi' },
  'approval_flow.reset_to_global': { auth: ['user'], gated_in_handler: 'multi' },
  'approval_flow.rollback': { auth: ['user'], gated_in_handler: 'multi' },
  'approval_flow.show': { auth: ['user'], gated_in_handler: 'multi' },
  'approval_flow.update': { auth: ['user'], gated_in_handler: 'multi' },
  // 三枚 audit action 用 auth:['user'] 加 handler 内 assertAnyTeamOwner（沿用 approval_flow.* 先例）。
  // 权限门不放宽：owner 护栏挡「非老板」，且比 anyperm(report.view) 更严
  // （任一可见店持 report.view 即通的 manager 也挡；只认成员表 active owner 行）。
  'audit.export': { auth: ['user'], gated_in_handler: 'owner' },
  'audit.list': { auth: ['user'], gated_in_handler: 'owner' },
  // 支持 all=true 全部可见店聚合，与 audit.list 同口径：
  // auth:['user'] 加 gated_in_handler:'owner'，不挂 report.view 权限点。
  'audit.monthly': { auth: ['user'], gated_in_handler: 'owner' },
  'auth.confirmLoginQr': { auth: ['user'], gated_in_handler: 'role' },
  // 阶段 2 第 2 片：C 端分包独立登录腿（不改 auth.login，B 端 17 页现役 syt_token 入口零改动）。
  // 公开腿，准入在 handler 内：仅 routeLoginByOpenid===c_end 的纯 C 端身份才签 c_ 独立 token。
  'auth.cLogin': { auth: [], gated_in_handler: 'public' },
  'auth.inviteLogin': { auth: [], gated_in_handler: 'public' },
  'auth.login': { auth: [], gated_in_handler: 'public' },
  'auth.me': { auth: ['user'], gated_in_handler: 'scope' },
  'auth.setTheme': { auth: ['user'], gated_in_handler: 'row' },
  'client.error.report': { auth: [], gated_in_handler: 'public' },
  // ── 表单引擎（form_schemas 表单库 + form_mounts 挂载器；全局资产，老板专属）──
  // 沿用 approval_flow.* 先例：auth:['user']，owner 护栏在 handler 内 assertAnyTeamOwner
  // （成员表任一 active 店 role=owner，判据单源见 services/lib/owner-guard）；不注册 RBAC 权限点
  // （form_schema.manage 语义 = owner 专属）。
  'form_schema.list': { auth: ['user'], gated_in_handler: 'owner' },
  'form_schema.show': { auth: ['user'], gated_in_handler: 'owner' },
  'form_schema.save': { auth: ['user'], gated_in_handler: 'owner' },
  'form_schema.publish': { auth: ['user'], gated_in_handler: 'owner' },
  'form_schema.disable': { auth: ['user'], gated_in_handler: 'owner' },
  'form_schema.revertDraft': { auth: ['user'], gated_in_handler: 'owner' },
  'form_schema.versions': { auth: ['user'], gated_in_handler: 'owner' },
  'form_schema.del': { auth: ['user'], gated_in_handler: 'owner' },
  'form_mount.list': { auth: ['user'], gated_in_handler: 'owner' },
  'form_mount.resolve': { auth: ['team'], gated_in_handler: 'none' },
  'form_mount.save': { auth: ['user'], gated_in_handler: 'owner' },
  'form_mount.delete': { auth: ['user'], gated_in_handler: 'owner' },
  'form_submission.list': { auth: ['user'], gated_in_handler: 'owner' },
  'form_submission.listForRef': { auth: ['team'], gated_in_handler: 'none' },
  'form_submission.resolveForRef': { auth: ['team'], gated_in_handler: 'none' },
  'form_submission.submit': { auth: ['team'], gated_in_handler: 'row' },
  // ── notify_channel（通知通道配置；全局资产，老板专属）──
  // 沿用 form_schema.* 先例：auth:['user']，owner 护栏在 handler 内 assertAnyTeamOwner
  // （成员表任一 active 店 role=owner）；不注册 RBAC 权限点。
  'notify_channel.list': { auth: ['user'], gated_in_handler: 'owner' },
  'notify_channel.save': { auth: ['user'], gated_in_handler: 'owner' },
  'notify_channel.del': { auth: ['user'], gated_in_handler: 'owner' },
  'notify_channel.toggle': { auth: ['user'], gated_in_handler: 'owner' },
  'notify_channel.testSend': { auth: ['user'], gated_in_handler: 'owner' },
  // ── notify_point（通知点级配置：启停/外发/抄送；全局资产，老板专属）──
  // 沿用 notify_channel 口径：auth:['user']，owner 护栏在 handler 内 assertAnyTeamOwner；
  // 不注册 RBAC 权限点（系统级配置，仅老板配置面，属权限点豁免范围）
  'notify_point.list': { auth: ['user'], gated_in_handler: 'owner' },
  'notify_point.save': { auth: ['user'], gated_in_handler: 'owner' },
  // ── notify_record（通知发送记录：时间/通知点/接收人/成败/内容/已读；全局资产，老板专属）──
  // 沿用 notify_point 口径：auth:['user'] 无 RBAC 权限点（老板审核视角全局资产，
  // 与 notify_point/notify_channel 同口径，owner 护栏在 handler 内 assertAnyTeamOwner）
  'notify_record.list': { auth: ['user'], gated_in_handler: 'owner' },
  // ── notification（系统内通知中心）──
  // 个人数据读自己（team_scoped=false 与选店解耦），auth:['user'] 即可，不注册 RBAC 权限点
  'notification.list': { auth: ['user'], gated_in_handler: 'row' },
  'notification.conversations': { auth: ['user'], gated_in_handler: 'row' },
  'notification.unread_count': { auth: ['user'], gated_in_handler: 'row' },
  'notification.read': { auth: ['user'], gated_in_handler: 'row' },
  // 用工关系授权信息：读模板 ID 列表供前端拉起绑定/订阅，个人态只读，无 RBAC 权限点
  'notification.wechat_auth': { auth: ['user'], gated_in_handler: 'row' },
  // 订阅真值上报：只写自己的 (人 × 模板) 真值行，个人态写入，无 RBAC 权限点（同 notification.read）
  'notification.wechat_subscription.report': { auth: ['user'], gated_in_handler: 'row' },
  // member.list 免权限点（auth:['user']）：全员读取成员列表 + 每店 can_invite 门控
  // （can_invite = 本店 member.manage 持有）——可邀目标过滤纯前端展示、
  // 写入由 invitation.create 的服务端 member.manage 硬拦截（店围栏另在 handler 复核）。
  'member.list': { auth: ['user'], gated_in_handler: 'multi' },
  // ── 邀请域四枚 ──
  //   三枚管理动作走 member.manage（canon.d/data.rbac.yaml 明写该点仅 owner 持有）；
  //   accept 的 actee 是持码人，本人尚非本店成员，不能用店铺权限点
  //   → auth ['user'] + row 定域，码归属/租户/状态机在 InvitationService.acceptInvitation。
  'invitation.create': { auth: ['user', 'perm'], perms: 'member.manage' },
  'invitation.list': { auth: ['user', 'perm'], perms: 'member.manage' },
  'invitation.revoke': { auth: ['user', 'perm'], perms: 'member.manage' },
  'invitation.accept': { auth: ['user'], gated_in_handler: 'row' },
  // ── SaaS 平台域 6 枚（权限点 → action）──
  //   auth:['user','platform']：先确保登录态，再由 requirePlatformPerm 校验「平台会话 + 对应权限点」；
  //   平台管理员不隶属任何租户，故不走 anyperm（会落到成员行/可见店判定而必然拒绝）。
  //   member.list 复用 platform.impersonate：唯一消费方是「进入租户」页选只读身份。
  'platform.tenant.list': { auth: ['user', 'platform'], perms: 'platform.tenant.manage' },
  'platform.account.list': { auth: ['user', 'platform'], perms: 'platform.account.manage' },
  'platform.config.list': { auth: ['user', 'platform'], perms: 'platform.config.manage' },
  'platform.audit.list': { auth: ['user', 'platform'], perms: 'platform.audit.view' },
  'platform.member.list': { auth: ['user', 'platform'], perms: 'platform.impersonate' },
  'platform.impersonate.start': { auth: ['user', 'platform'], perms: 'platform.impersonate' },
  'role.create': { auth: ['anyperm'], perms: ['role.manage', 'platform.config.manage'] },
  'role.delete': { auth: ['anyperm'], perms: ['role.manage', 'platform.config.manage'] },
  'role.list': { auth: ['anyperm'], perms: ['role.manage', 'platform.config.manage'] },
  'role.update': { auth: ['anyperm'], perms: ['role.manage', 'platform.config.manage'] },
  'team.list': { auth: ['user'], gated_in_handler: 'multi' },
  //  收尾阶段 Q7／P2 L25 裁乙：业绩考核三列的最小写入口（Q1 甲删团队 CRUD 面时
  // `team.update` 的注册被抹、方法体留成死码，三列遂无写入口；而三列是保留能力）。
  // auth:['user'] ＋ handler 内 assertAnyTeamOwner（owner-guard 单源），不注册 RBAC 权限点。
  'team.updatePerfReview': { auth: ['user'], gated_in_handler: 'owner' },
  'task.assignee.add': { auth: ['team'], gated_in_handler: 'multi' },
  'task.assignee.remove': { auth: ['team'], gated_in_handler: 'multi' },
  // 管理端多选关闭任务实例（方案 docs/方案/archive/-任务关闭态与升级停用方案.md，归档件仅溯源）：
  // 与 task.escalate.handle 同权限点（管理端任务处置口径统一）。handler 走默认解析（task 域 + batchClose）
  'task.batchClose': { auth: ['team', 'perm'], perms: 'task.manage' },
  'task.comment.add': { auth: ['team'], gated_in_handler: 'multi' },
  'task.comment.list': { auth: ['team'], gated_in_handler: 'multi' },
  'task.complete': { auth: ['team'], gated_in_handler: 'owner' },
  'task.create': { auth: ['team'], gated_in_handler: 'none' },
  'task.delete': { auth: ['team'], gated_in_handler: 'owner' },
  'task.detail': { auth: ['team'], gated_in_handler: 'multi' },
  'task.escalate.handle': { auth: ['team', 'perm'], perms: 'task.manage' },
  'task.escalate.list': { auth: ['team', 'perm'], perms: 'task.manage' },
  'task.list': { auth: ['user'], gated_in_handler: 'multi' },
  // 「team_id 空 = 全局清单」一档须在后台全店模式（不带 team_id）下可增删改查，
  // 而 team/owner/owned/perm 四个店围栏步硬要 data.team_id、缺即 400「缺少店铺 ID」
  // （见 tests/test_no_team_fence_actions.py 的口径注）。
  // 故这族动作 auth 用 ['user']，围栏与权限点判定全部下沉 `services/lib/task-lists.ts`，
  // 与 task.template.upsert/disable 同构：
  //   · 店级路径＝requireTeamAccess + task.manage / 清单 owner 判据；
  //   · 全局路径＝requireAnyPerm role.manage（仅老板）；
  //   · 任务可见性不变：listTasksByList 仍按 team_id 硬过滤，task.list.tasks 保留店围栏。
  'task.list.create': { auth: ['user'], gated_in_handler: 'perm' },
  'task.list.customField.upsert': { auth: ['user'], gated_in_handler: 'multi' },
  'task.list.delete': { auth: ['user'], gated_in_handler: 'multi' },
  'task.list.list': { auth: ['user'], gated_in_handler: 'multi' },
  'task.list.tasks': { auth: ['team'], gated_in_handler: 'none' },
  'task.list.update': { auth: ['user'], gated_in_handler: 'multi' },
  'task.manualVerify': { auth: ['team', 'perm'], perms: 'task.manage' },
  'task.restart': { auth: ['team'], gated_in_handler: 'owner' },
  'task.stats': { auth: ['team', 'perm'], perms: 'task.manage' },
  'task.submit': { auth: ['team'], gated_in_handler: 'owner' },
  'task.template.list': { auth: ['user'], gated_in_handler: 'multi' },
  //  修复「停用任务模板：缺少店铺 id」（upsert 同族二犯）：disable 支持「team_id 空 = 全局模板」路径，
  // 权限下沉 service disableTemplate 分支（team_id 非空判 task.manage，空判 role.manage 且只许碰 scope=global），
  // registry 只校验用户登录态——全店模式下停用全局模板依赖此路径（同 task.template.upsert 先例）。
  'task.template.disable': { auth: ['user'], gated_in_handler: 'perm' },
  //  修复「保存任务模板：缺少店铺 id」：upsert 支持「team_id 空 = 全局模板」路径，
  // 店级/全局两级权限判定在 service upsertTemplate 内分支（team_id 非空判 task.manage，空判 role.manage），
  // registry 只校验用户登录态，不强制 team_id——全局模板保存依赖此路径。
  'task.template.upsert': { auth: ['user'], gated_in_handler: 'perm' },
  'task.today': { auth: ['user'], gated_in_handler: 'multi' },
  'task.update': { auth: ['team'], gated_in_handler: 'owner' },
  'user.prefs.get': { auth: ['user'], gated_in_handler: 'row' },
  'user.prefs.set': { auth: ['user'], gated_in_handler: 'row' },
  'userRole.byUser': { auth: ['anyperm'], perms: 'role.manage' },
  'userRole.grant': { auth: ['anyperm'], perms: 'role.manage' },
  'userRole.revoke': { auth: ['anyperm'], perms: 'role.manage' },
}

/**
  * checkActionAuth —— 按 auth 依赖链声明顺序执行
 * authTypes 数组内每个类型按需惰性 import 对应 auth 函数，顺序执行
 * 任何一个类型抛出 ApiError → 整个鉴权链中断
 */
export async function checkActionAuth(
  ctx: HttpContext & AuthCtx,
  action: string,
  data: Record<string, unknown>
): Promise<void> {
  const meta = ACTION_META[action]
  if (!meta) {
    // fail-closed：未登记 ACTION_META 即拒绝——分发约定
     // （ACTION_TO_MODULE 前缀 × 导出函数名）使每个导出函数都是隐式入口，
     // 未登记即放行会让匿名请求直达业务层。
    // 文案与 ApiController「action 不存在」同款：不区分「未登记/不存在」，不给探测者差分信息。
    throw new ApiError(404, `action 不存在: ${action}`)
  }

  // 只读 impersonation（Q5）：会话带 readonly 标记时，写类 handler 一律拒绝。
  // 服务层强制，不依赖前端隐藏按钮；白名单外（含未知 action）一律 fail-closed。
  assertActionAllowedUnderImpersonation(
    ctx.admin_session as ResolvedSession | null | undefined,
    action,
  )

  if (!meta.auth.length) {
    // 空 auth 数组 = 公开接口，无需鉴权
    return
  }

  // team_id 提取：优先 data.team_id，其次 data[teamKey] 约定（F1 容错数字字符串）
  const teamId = toPositiveInt(data.team_id)

  for (const authType of meta.auth) {
    switch (authType) {
      case 'user': {
        await requireUser(ctx)
        break
      }
      case 'team': {
        if (teamId == null) throw new ApiError(400, '缺少店铺 ID')
        await requireTeamAccess(ctx, teamId)
        break
      }
      case 'owner': {
        if (teamId == null) throw new ApiError(400, '缺少店铺 ID')
        await requireOwner(ctx, teamId)
        break
      }
      case 'owned': {
        if (teamId == null) throw new ApiError(400, '缺少店铺 ID')
        await requireOwnedTeam(ctx, teamId)
        break
      }
      case 'perm': {
        if (!meta.perms || Array.isArray(meta.perms)) throw new ApiError(500, `action ${action} 缺 perms 元数据`)
        if (teamId == null) throw new ApiError(400, '缺少店铺 ID')
        await requirePerm(ctx, meta.perms, teamId)
        break
      }
      case 'anyperm': {
        if (!meta.perms) throw new ApiError(500, `action ${action} 缺 perms 元数据`)
        // 平台账号不隶属租户，anyperm 的可见店判定必然拒绝；此处按平台权限点等价放行（口径同 requirePlatformPerm）。
        const platformGranted = await platformSessionPerms(ctx)
        if (platformGranted) {
          const wanted = Array.isArray(meta.perms) ? meta.perms : [meta.perms]
          if (!wanted.some((perm) => platformGranted.includes(perm))) {
            throw new ApiError(403, `无权限执行该操作（${wanted.join('／')}）`)
          }
          break
        }
        await requireAnyPerm(ctx, meta.perms)
        break
      }
      case 'anyteamperm': {
        if (!meta.perms || Array.isArray(meta.perms)) throw new ApiError(500, `action ${action} 缺 perms 元数据`)
        await requireAnyTeamPerm(ctx, meta.perms)
        break
      }
      case 'platform': {
        // 平台域：只认平台会话且持对应平台权限点
        if (!meta.perms || Array.isArray(meta.perms)) throw new ApiError(500, `action ${action} 缺 perms 元数据`)
        await requirePlatformPerm(ctx, meta.perms)
        break
      }
      case 'primary': {
        await requirePrimaryShopTeam(ctx, data)
        break
      }
      default:
        throw new ApiError(500, `未知 auth 类型: ${authType}`)
    }
  }
}

// re-export applyImpersonation（ApiController.handle 内用，从 registry 统一出口）
export { applyImpersonation }
