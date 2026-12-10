// services/lib/member-identity.ts — 成员行（`members`）的最小读原语与档位换算
//
// 【本件答的两个问题】
//   ① 「某人跨租户的全部身份行」——一行＝一个微信在一个租户里的身份，唯一键 (openid, team_id)。
//   ② 「这行是什么档」——`members.role_id` 指 roles.id，档位名由内置角色整型主键反查。
//
// 【为什么要单独成文件】鉴权每一层（owner-guard／member-resolution／auth/*）都要这两件，
//   而 owner-guard 与 member-resolution 互为消费方（member-resolution 的老板判定接单源给
//   owner-guard，owner-guard 又要按人取行）——原语放在任何一侧都会成环。本件只依赖
//   `Members` 模型与 `auth/builtin-role-ids` 两枚叶子，禁长出对 auth/ 或 services/ 的依赖。
//
// 【档位名的边界】`tenantRoleKeyOf` 只对内置三档给出档位名。平台档与 C 端档不隶属任何租户、
//   自定义角色行没有档位语义，三者一律返回 null——准入分层读 `roles.scope`（生成物
//   `utils/canon-rbac.ts` 的 BUILTIN_ROLES），禁按角色名（「老板／店长」）判。
import Members from '../../models/Members.js'
import Users from '../../models/Users.js'
import { BUILTIN_ROLE_IDS } from '../../auth/builtin-role-ids.js'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

type Tx = any // Lucid Transaction 或 connection client；用 any 避免类型依赖循环

/** 内置租户三档的整型主键（判据取值一律从这里走，禁在调用点写字面量数字） */
export const OWNER_ROLE_ID: number = BUILTIN_ROLE_IDS.role_builtin_owner
export const MANAGER_ROLE_ID: number = BUILTIN_ROLE_IDS.role_builtin_manager
export const STAFF_ROLE_ID: number = BUILTIN_ROLE_IDS.role_builtin_staff

/** 租户档位名的取值域 */
export type TenantRoleKey = 'owner' | 'manager' | 'staff'

/** `members.role_id` → 租户档位名；平台档／C 端档／自定义角色行返回 null。 */
export function tenantRoleKeyOf(roleId: number | null | undefined): TenantRoleKey | null {
  if (roleId == null) return null
  if (roleId === OWNER_ROLE_ID) return 'owner'
  if (roleId === MANAGER_ROLE_ID) return 'manager'
  if (roleId === STAFF_ROLE_ID) return 'staff'
  return null
}

/** 档位名 → `members.role_id` 取值；未知档位返回 null（自定义角色不在档位体系里）。 */
export function roleIdOfTenantRole(key: TenantRoleKey): number {
  return key === 'owner' ? OWNER_ROLE_ID : key === 'manager' ? MANAGER_ROLE_ID : STAFF_ROLE_ID
}

/** 一组档位名 → `role_id` 取值集合（按 id 升序，供 `whereIn('role_id', …)` 用）。 */
export function roleIdsOfTenantRoles(keys: readonly TenantRoleKey[]): number[] {
  return [...new Set(keys.map(roleIdOfTenantRole))].sort((a, b) => a - b)
}

/**
 * 某个成员行所属人的全部身份行（同一 openid 跨租户即多行），按 id 升序。
 *
 * 「按人」的锚是 `openid`：一个微信在三个租户就是三行，角色各行自持，
 * 不存在「一份角色跨租户共用」。行不存在返回空集（不抛错——调用方的判据是「无行即无权限」）。
 * openid 为空（未绑微信的占位行）时无跨租户可推，只回本人这一行。
 *
 * 唯一性锚点：`members` 带 `uk_members_openid_team(openid, team_id)`（迁移 100 建表段）——每个
 * （人, 租户）至多一行，故「按租户取 active 行」与 SQL 的 `.first()` 不可能给出两个答案。
 * 放开多行历史前，本件的派生读法须同时改成「按 id 倒序取最新一行」。
 */
export async function personMemberRows(memberId: number, trx?: Tx): Promise<Members[]> {
  if (!memberId) return []
  const client = trx ? { client: trx as TransactionClientContract } : undefined
  const anchor = await Members.query(client).where('id', memberId).first()
  if (!anchor) return []
  const openid = anchor.openid
  if (!openid) return [anchor]
  return await Members.query(client).where('openid', openid).orderBy('id', 'asc').exec()
}

/**
 * 同一人的全部身份行——**以 openid 为锚**（跨身份域的唯一稳定键）。
 *
 * 为什么需要两个入口：`ctx.auth_user` 是**按会话来源**注入的不同模型实例
 * （平台会话＝PlatformAdmins 行、租户会话＝Members 行、小程序 B 端登录腿与会话＝Users 行），
 * 三者的 `.id` 各属不同 id 空间，但 `Members` 与 `Users` **都有 `openid` 列**且语义完全相同
 * （一个微信身份）。故「按人取成员行」一律以 openid 为锚，只有拿不到 openid 时才退回
 * `personMemberRows(members.id)`——本文件头注「按人的锚是 openid」即此意，此处把它落到唯一入口。
 *
 * openid 为空/空串（未绑微信的占位成员行、历史空号 users 行）⇒ 空集：
 * 这类身份**没有跨租户可推**， caller 若确定自己手里是 members.id，请用 `personMemberRows`。
 */
export async function personMemberRowsByOpenid(
  openid: string | null | undefined,
  trx?: Tx,
): Promise<Members[]> {
  if (!openid) return []
  const client = trx ? { client: trx as TransactionClientContract } : undefined
  return await Members.query(client).where('openid', openid).orderBy('id', 'asc').exec()
}

/**
 * 「这是哪一位操作人」的入参形态——跨身份域的**唯一**归一入口。
 *
 * `ctx.auth_user` 按会话来源注入的是**不同模型实例**（平台会话＝PlatformAdmins 行、
 * 租户会话＝Members 行、小程序 B 端登录腿＝Users 行），三者 `.id` 属不同 id 空间，
 * 只有 `openid` 是跨身份域的稳定锚。故护栏/准入一律收 actor 对象而非裸 id：
 *   · 给了 openid → 按 openid 锚取行（唯一安全路径）；
 *   · 只有裸 id（老写法）→ 按 `members.id` 锚取行，**语义即「这是席位主键」**；
 *     调用方传 `users.id` / `platform_admins.id` 进来会取到别人的行或空集，禁这么用。
 *     手里是 `ctx.auth_user`（会话注入的任何一种模型行）时**禁**走这条腿——那类身份请用
 *     `sessionActorMemberRows`：它只认 openid 锚，缺锚即空集（fail-closed）。
 */
export type IdentityActor = { id?: number | null; openid?: string | null } | number | null | undefined

/**
 * 按 actor 取「这一位人」的全部身份行——openid 有值必走 openid 锚。
 *
 * 只给裸 id 时按 `members.id` 语义取（老写法，调用方须自证手里是席位主键）。
 * 本函数是「身份域归一」的**唯一实现**：owner-guard 的老板判据、admin-console 的后台准入
 * 都消费它，禁在各自文件里再写一份「有 openid 走 openid、否则退回 members.id」的分支。
 */
export async function actorMemberRows(actor: IdentityActor, trx?: Tx): Promise<Members[]> {
  if (actor == null) return []
  if (typeof actor === 'number') return actor > 0 ? await personMemberRows(actor, trx) : []
  const openid = actor.openid != null && actor.openid !== '' ? String(actor.openid) : null
  if (openid) return await personMemberRowsByOpenid(openid, trx)
  const id = Number(actor.id ?? 0)
  return id > 0 ? await personMemberRows(id, trx) : []
}

/**
 * 「会话操作人」入参形态——`ctx.auth_user` 及其派生 actor 一律是这一形。
 *
 * 与 `IdentityActor` 只差一条：**本形只认 openid 锚，裸 id 不参与推导**。
 * 会话注入的 `.id` 属 users.id / platform_admins.id 空间（见上 `actorMemberRows` 的 id 空间说明），
 * 拿它与 `members.id` 互推就是越权：`members` 里恰有同号的别人的 active 老板行时，
  * 非老板会被判成老板，造成 `ApprovalFlowService.canManageFlow` 越权。
 */
export type SessionActor = { id?: number | null; openid?: string | null }

/**
 * 会话操作人 → 身份行（**openid 唯一锚**，禁退回 `members.id`）。
 *
 * 为什么不能直接用 `actorMemberRows`：它在 openid 为空时会退回按 `members.id` 取行，
 * 于是 `{ id: auth_user.id, openid: '' }` 这种「形状补齐了、锚却丢了」的调用点看似合法、
 * 实则就是越权入口。服务层判据（`ApprovalFlowService.canManageFlow`）与 owner-guard 的
 * 会话腿一律走本入口。
 *
 * openid 为空/空白（平台管理员未绑微信、历史空号行）⇒ 空集：该会话没有可锚定的租户身份，
 * 判据按「无行即无权限」fail-closed。这类身份要判权，须先给它补 openid。
 */
export async function sessionActorMemberRows(
  actor: SessionActor | null | undefined,
  trx?: Tx,
): Promise<Members[]> {
  const openid = actor?.openid == null ? '' : String(actor.openid).trim()
  if (!openid) return []
  return await personMemberRowsByOpenid(openid, trx)
}

/**
 * actor → **`users` 行**（C 端身份行）。
 *
 * 用途＝出网 `user` 块：其中 `id` / `user_id` / `openid` 三枚别名按契约恒等于 **users.id 域**
 * （登录两腿也按 users.id 发）。而中间件对「该微信有租户席位」的会话注入的是 Members 行
 * （`.id` = members.id）——直接透传会让同一个人 `login` 拿 5、`me` 拿 3，端上按 user_id 做的
 * 缓存与比对整体错位。故一律按 **openid** 回查（按 id 会取到同号却无关的用户行）。
 *
 * 只有拿不到 openid（占位成员行）时才按 id 查——那种会话注入的本来就是 users 行，两域同源。
 * 本函数是这枚回查的**唯一实现**：auth 两处 `me`（C 端 / 后台）都消费它，禁各写一份。
 */
export async function usersRowOfActor(actor: IdentityActor): Promise<Users | null> {
  if (actor == null) return null
  if (typeof actor === 'number') return actor > 0 ? await Users.find(actor) : null
  const openid = actor.openid != null && actor.openid !== '' ? String(actor.openid) : null
  if (openid) return await Users.query().where('openid', openid).first()
  const id = Number(actor.id ?? 0)
  return id > 0 ? await Users.find(id) : null
}

/**
 * 某个微信身份的首个 active 成员行（按 id 升序）。
 * 用途＝登录腿只有 openid 时的身份落点；「该选哪一行身份进会话」属多租户选择器，不在本件裁。
 */
export async function firstActiveMemberRowByOpenid(
  openid: string | null | undefined,
  trx?: Tx,
): Promise<Members | null> {
  if (!openid) return null
  const client = trx ? { client: trx as TransactionClientContract } : undefined
  return await Members.query(client)
    .where('openid', openid)
    .where('status', 'active')
    .orderBy('id', 'asc')
    .first()
}

/** 内存版「某租户的 active 成员行」；与 `personMemberRows` 的唯一键锚点同源。 */
export function activeMemberRowAmong(rows: readonly Members[], teamId: number): Members | null {
  const sid = Number(teamId)
  for (const r of rows) {
    if (Number(r.team_id) === sid && r.status === 'active') return r
  }
  return null
}

/**
 * 内存版「某租户的在册成员行」——按状态取行的通用形（`status=null` 即不看状态）。
 * 与 `activeMemberRowAmong` 同一条唯一键锚点，每（人, 租户）至多一行。
 */
export function memberRowAmong(rows: readonly Members[], teamId: number, status: string | null): Members | null {
  const sid = Number(teamId)
  for (const r of rows) {
    if (Number(r.team_id) !== sid) continue
    if (status == null || r.status === status) return r
  }
  return null
}
