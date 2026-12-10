// tests/fixtures/member-seed.ts — Japa spec 的成员造数集中源（members 单表）
//
// 为什么要有本文件（`f35eb2917` SaaS 阶段 2 身份腿的测试侧欠账）：
//   该批把成员身份从 `team_members`（`user_id` + 字符串 `role` + `invite_code`）收成
//   `members`（`openid` + `role_id`）单表，模型与 factory 一并删除，但 **63 支 spec 仍
//   在 `import TeamMembers` 并 `TeamMembers.create({ user_id, role })`**，模块解析即抛
//   `ERR_MODULE_NOT_FOUND`，整个 Japa 轨道无法起跑。
//
// 口径（三条硬约束，别当普通 helper 改）：
//   ① **只做等价换算，不改语义**：`user_id` → 该用户行的 `openid`（走 Users.find 实查，
//      禁按 id 拼字符串）；`role` slug → `role_id`（走 `BUILTIN_ROLE_IDS` 单源，禁散整型字面量）。
//   ② **未知取值一律 fail-loud**：role slug 不在内置档、status 不在 members 枚举时直接抛错，
//      由调用点逐个判语义——绝不静默落到 null 造出「看着绿、其实没造对」的假绿。
//   ③ **状态档不是照抄**：旧 `team_members` 的 `invited` 在 members 里已并档为 `pending`
//      （未绑微信的占位身份），本文件按显式映射处理，不做隐式直通。
import Members from '../../app/models/Members.js'
import Users from '../../app/models/Users.js'
import { BUILTIN_ROLE_IDS } from '../../app/auth/builtin-role-ids.js'
import { VALUES } from '../../app/canon-enums.generated.js'

/** 旧 `team_members.role` 字符串 → members 的 `role_id`（只收内置三档，其余一律报错）。 */
const ROLE_ID_BY_SLUG: Record<string, number> = {
  owner: BUILTIN_ROLE_IDS.role_builtin_owner,
  manager: BUILTIN_ROLE_IDS.role_builtin_manager,
  staff: BUILTIN_ROLE_IDS.role_builtin_staff,
  platform_admin: BUILTIN_ROLE_IDS.role_builtin_platform_admin,
}

/** members.status 的合法取值＝canon 枚举单源（禁在此抄副本，守卫 G-2③ 逐枚查）。 */
const MEMBER_STATUS = new Set(VALUES.member_status ?? [])

/** 旧状态名 → members 状态名（唯一映射项：invited 已并档 pending）。 */
const STATUS_ALIAS: Record<string, string> = { invited: 'pending' }

export interface SeedMemberInput {
  teamId: number
  /** 旧腿写法：users.id。给了它就实查该行的 openid（推荐，等价换算的唯一入口）。 */
  userId?: number | null
  /** 新腿写法：直接给 openid（占位身份 / 已从用户行取过 openid 时用）。 */
  openid?: string | null
  /** 内置角色 slug；也可直接给 role_id（数字）。 */
  role?: string | number | null
  status?: string | null
  /** 展示面：生产侧建身份行时是从「锚身份行」复制这三个字段（见 TeamsController 老板身份行播种），
   *  即**展示名长在成员行上**、每租户一份。名册读侧（TeamMemberTransformer / listTeamUsers）
   *  只读成员行，故造数要用展示名时须在此显式给，不能指望回落 users 行。 */
  nickname?: string | null
  displayName?: string | null
  avatarUrl?: string | null
  joinedAt?: string | null
  invitedAt?: string | null
  leftAt?: string | null
  removedAt?: string | null
  /** 未绑微信的绑定码（旧 `invite_code` 在新模型里由 bind_code 承载）。 */
  bindCode?: string | null
}

function roleIdOf(role: SeedMemberInput['role']): number | null {
  if (role == null) return null
  if (typeof role === 'number') return role
  const id = ROLE_ID_BY_SLUG[role]
  if (id === undefined) {
    throw new Error(
      `[member-seed] 未知角色 slug: ${role}（内置档只有 `
      + `${Object.keys(ROLE_ID_BY_SLUG).join(' / ')}；自定义角色请直接传 role_id 数字）`,
    )
  }
  return id
}

function statusOf(status: SeedMemberInput['status']): string {
  if (status == null) return 'active'
  const mapped = STATUS_ALIAS[status] ?? status
  if (!MEMBER_STATUS.has(mapped)) {
    throw new Error(
      `[member-seed] 未知成员状态: ${status}（members 只认 `
      + `${[...MEMBER_STATUS].join(' / ')}；旧 invited 请用 pending）`,
    )
  }
  return mapped
}

/** users.id → openid。查不到直接抛错：占位/错号造出来的成员行等于没造。 */
export async function openidOf(userId: number): Promise<string> {
  const u = await Users.find(userId)
  if (!u) throw new Error(`[member-seed] users 表无 id=${userId} 的行，无法换算 openid`)
  if (u.openid == null || u.openid === '') {
    throw new Error(`[member-seed] users.id=${userId} 的 openid 为空，无法作为成员身份键`)
  }
  return String(u.openid)
}

/**
 * 造一行租户成员（等价于旧 `TeamMembers.create({ team_id, user_id, role, status })`）。
 * 返回 Members 实例，调用方可继续读 `.id` 等字段。
 */
export async function seedMember(input: SeedMemberInput, trx?: any): Promise<Members> {
  const { teamId } = input
  if (!Number.isFinite(teamId) || teamId <= 0) {
    throw new Error(`[member-seed] teamId 必须是正数，收到 ${String(teamId)}`)
  }

  let openid = input.openid ?? null
  if (openid == null && input.userId != null) openid = await openidOf(input.userId)

  const client = trx ? { client: trx as never } : undefined
  return await Members.create({
    team_id: teamId,
    openid,
    role_id: roleIdOf(input.role),
    status: statusOf(input.status),
    nickname: input.nickname ?? null,
    display_name: input.displayName ?? null,
    avatar_url: input.avatarUrl ?? null,
    joined_at: input.joinedAt ?? null,
    invited_at: input.invitedAt ?? null,
    left_at: input.leftAt ?? null,
    removed_at: input.removedAt ?? null,
    bind_code: input.bindCode ?? null,
    perf_review_enabled: true,
  }, client)
}

/** 清某个租户下的全部成员行（等价于旧 `TeamMembers.query().where('team_id', x).delete()`）。 */
export async function clearTeamMembers(teamId: number): Promise<void> {
  await Members.query().where('team_id', teamId).delete()
}

/**
 * 某 `users.id` 在某租户的成员行主键（`members.id`）。
 *
 * 用途：测试造数里的业务人员列（`created_by` / `updated_by` / `creator_id` / `assignee_id` /
 * `assignee_ids` / `approver_id`）取值域一律是 **`members.id`** —— canon 的 6 枚 belongsTo
 * 关系与外键都这么建，`ctx.auth_user` 经身份域归一后也落到席位行，两侧同域。
 * 登录返回的 `user_id` 是 `users.id`（与 members.id 取值域重叠但不同源），**禁直接写进人员列**。
 *
 * 找不到该席位即 throw（fail-loud）：静默返回 0 会让外键在几百行之后才炸。
 */
export async function memberIdOf(userId: number, teamId: number): Promise<number> {
  const openid = await openidOf(userId)
  const row = await Members.query().where('openid', openid).where('team_id', Number(teamId)).first()
  const id = row?.id != null ? Number(row.id) : 0
  if (!id) {
    throw new Error(`[member-seed] users.id=${userId} 在 team_id=${teamId} 下没有成员行——先 seedMember 再取 memberIdOf`)
  }
  return id
}
