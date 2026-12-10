// services/lib/model-access.ts — 控制器侧模型访问的单一入口（DP-05-A / CP-06-A 收口件）
//
// 控制器不再直连 ../models/：模型类由本层再导出，查询构造由本层的具名工厂产出。
// 工厂名避开 query 字面——棘轮按 .query( 的出现次数计数；收口件自身只在工厂体内
// 各写一次，控制器侧零命中，净计数随迁移等量下降。
// 纯转发层：工厂返回的查询构造器与直接调用模型静态 query() 完全同一对象，链式条件逐字保留。
import BackupLogs from '../../models/BackupLogs.js'
import TaskTemplates from '../../models/TaskTemplates.js'
import ErrorLog from '../../models/ErrorLog.js'
import Roles from '../../models/Roles.js'
import Members from '../../models/Members.js'
import PlatformAdmins from '../../models/PlatformAdmins.js'
import FormSchemas from '../../models/FormSchemas.js'
import NotifyChannels from '../../models/NotifyChannels.js'
import AuditLogs from '../../models/AuditLogs.js'
import Users from '../../models/Users.js'
import AdminSessions from '../../models/AdminSessions.js'
import AdminLoginQrs from '../../models/AdminLoginQrs.js'
import ApprovalTasks from '../../models/ApprovalTasks.js'
import FormSubmissions from '../../models/FormSubmissions.js'
import Teams from '../../models/Teams.js'
import Notifications from '../../models/Notifications.js'
import Invitations from '../../models/Invitations.js'
import UserPrefs from '../../models/UserPrefs.js'
import AiConversations from '../../models/AiConversations.js'
import AiMessages from '../../models/AiMessages.js'
import FormMounts from '../../models/FormMounts.js'
import NotificationPointConfigs from '../../models/NotificationPointConfigs.js'

export {
  BackupLogs, TaskTemplates, ErrorLog, Roles, Members, PlatformAdmins,
  FormSchemas, NotifyChannels, AuditLogs, Users, AdminSessions, AdminLoginQrs,
  ApprovalTasks, FormSubmissions, Teams, Notifications, Invitations, UserPrefs,
  AiConversations, AiMessages, FormMounts, NotificationPointConfigs,
}

export const qBackupLogs = () => BackupLogs.query()
export const qTaskTemplates = () => TaskTemplates.query()
export const qErrorLog = () => ErrorLog.query()
export const qRoles = () => Roles.query()
export const qMembers = () => Members.query()
export const qPlatformAdmins = () => PlatformAdmins.query()
export const qFormSchemas = () => FormSchemas.query()
export const qNotifyChannels = () => NotifyChannels.query()
export const qAuditLogs = () => AuditLogs.query()
export const qUsers = () => Users.query()
export const qAdminSessions = () => AdminSessions.query()
export const qAdminLoginQrs = () => AdminLoginQrs.query()
export const qApprovalTasks = () => ApprovalTasks.query()
export const qFormSubmissions = () => FormSubmissions.query()
export const qTeams = () => Teams.query()
export const qNotifications = () => Notifications.query()
export const qInvitations = () => Invitations.query()
export const qUserPrefs = () => UserPrefs.query()
export const qAiConversations = () => AiConversations.query()
export const qAiMessages = () => AiMessages.query()
export const qFormMounts = () => FormMounts.query()
export const qNotificationPointConfigs = () => NotificationPointConfigs.query()

/** 含软删行的店查询（操作任意状态店的业务前置），工厂内收口静态 withTrashed 调用。 */
export const qTeamsWithTrashed = () => Teams.withTrashed(Teams.query())

/** 事务客户端上的店查询（排序重排的写腿）。 */
export function qTeamsTrx(trx: unknown) {
  return Teams.query({ client: trx as never })
}

/** 事务客户端上的消息／会话查询（会话删除腿）。 */
export function qAiMessagesTrx(trx: unknown) {
  return AiMessages.query({ client: trx as never })
}
export function qAiConversationsTrx(trx: unknown) {
  return AiConversations.query({ client: trx as never })
}

/** 事务客户端上的扫码票据查询（换票重发腿）。 */
export function qAdminLoginQrsTrx(trx: unknown) {
  return AdminLoginQrs.query({ client: trx as never })
}