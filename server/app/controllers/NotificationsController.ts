// NotificationsController.ts — notification.* 系统内通知中心
// 权限：auth:['user']（通知是个人数据，读自己——team_scoped=false 与选店解耦，无 RBAC 权限点）
// 只用 auth_user.id 过滤，不做 team-scope（红标先例恒跨店聚合）；模拟登录态天然生效
// （applyImpersonation 后 auth_user 为被模拟人 → 看被模拟人的通知）。
import type { HttpContext } from '@adonisjs/core/http'
import { err } from '../services/util.js'
import { listNotifications, unreadNotificationCount, markNotificationsRead, getNotificationConversations } from '../services/notification.js'
import { wechatAuthInfo } from '../services/wechat.js'
import { markSubscribedByTplIds, markSubscribedByFailReport } from '../services/wxSubscription.js'
import { actionBody } from '../api/action-body.js'

type Actor = { id: number; openid?: string }

function actorId(ctx: HttpContext & { auth_user?: Actor }): number {
  const id = ctx.auth_user?.id
  if (!id) throw err.unauthorized()
  return id
}

// list — 本人通知分页（默认未读优先；order='time' 纯时间序）+ 未读数；
// notify_type 限定分类（分类内对话列表，分类化改造）
export async function list(ctx: HttpContext & { auth_user?: Actor }) {
  const userId = actorId(ctx)
  const body = actionBody(ctx.request)
  const page = Number(body.page ?? 1)
  const pageSize = Number(body.page_size ?? 20)
  const notifyType = body.notify_type != null && String(body.notify_type) !== '' ? String(body.notify_type) : null
  const order = body.order === 'time' ? 'time' : 'unread_first'
  const data = await listNotifications(userId, page, pageSize, { notifyType, order })
  return ctx.response.json({ code: 0, msg: 'ok', data })
}

// conversations — 分类会话聚合：按 notify_type 分组，含最后一条摘要与未读数（分类列表页数据源）
export async function conversations(ctx: HttpContext & { auth_user?: Actor }) {
  const userId = actorId(ctx)
  const data = await getNotificationConversations(userId)
  return ctx.response.json({ code: 0, msg: 'ok', data })
}

// unread_count — 未读数（工作台胶囊红标）
export async function unreadCount(ctx: HttpContext & { auth_user?: Actor }) {
  const userId = actorId(ctx)
  const count = await unreadNotificationCount(userId)
  return ctx.response.json({ code: 0, msg: 'ok', data: { count } })
}

// read — 标记已读：有 id 单条；无 id 时全部已读，notify_type 限定则只清该分类（分类内全部已读）
export async function read(ctx: HttpContext & { auth_user?: Actor }) {
  const userId = actorId(ctx)
  const body = actionBody(ctx.request)
  const id = body.id != null ? Number(body.id) : null
  const notifyType = body.notify_type != null && String(body.notify_type) !== '' ? String(body.notify_type) : null
  const updated = await markNotificationsRead(userId, id, notifyType)
  return ctx.response.json({ code: 0, msg: 'ok', data: { updated } })
}

// wechatAuth — 用工关系授权信息：通知中心顶部授权条数据源。
// 返回 enabled（微信凭证是否就绪，false 时前端整块隐藏）+ tpl_ids（已登记模板 ID，绑定一次 ≤6）
// + pending_tpl_ids（该人未订阅的模板 ID，为授权条显隐与发起集合的唯一判据）
export async function wechatAuth(ctx: HttpContext & { auth_user?: Actor }) {
  const userId = actorId(ctx)
  const data = await wechatAuthInfo(userId)
  return ctx.response.json({ code: 0, msg: 'ok', data })
}

// wechatSubscriptionReport — 订阅真值上报（方案 §3.3 + §10）：
// 微信订阅/绑定回调后，小程序把**本次发起的模板 ID 集合**报上来。两种模式：
// · success 语义（无 fail_errmsg）：整集合记已订——不逐条判 accept、不解析 errMsg
//   （微信要求发起集合须为未订阅状态 ⇒ success 即整集合转已订）；真发 50001 会证伪任何误记。
// · fail 证据模式（带 fail_errmsg，§10 Q3 自愈）：已订条被重复发起时微信直接 fail，
//   success 永不到达 ⇒ 卡死。errMsg 命中「已订阅」签名才转已订（last_reason 记 fail: 前缀），
//   未命中零落库只留日志；同为客户端肯定方向，照样可被真发证伪。
export async function wechatSubscriptionReport(ctx: HttpContext & { auth_user?: Actor }) {
  const userId = actorId(ctx)
  const body = actionBody(ctx.request)
  const raw = body.template_ids
  if (!Array.isArray(raw) || !raw.length || raw.length > 20 || raw.some((v: unknown) => typeof v !== 'string' || !v)) {
    throw err.badRequest('template_ids 须为非空字符串数组（本次发起的模板 ID 集合）')
  }
  const failErrmsg = body.fail_errmsg
  if (failErrmsg !== undefined && typeof failErrmsg !== 'string') {
    throw err.badRequest('fail_errmsg 须为字符串（订阅回调 fail 的原始 errMsg）')
  }
  const recorded = typeof failErrmsg === 'string' && failErrmsg
    ? await markSubscribedByFailReport(userId, raw as string[], failErrmsg)
    : await markSubscribedByTplIds(userId, raw as string[])
  return ctx.response.json({ code: 0, msg: 'ok', data: { recorded } })
}
