// database/seeder_lib/baseline.ts
// 测试数据基准层 —— 从库中真实数据派生「谁在哪个租户是什么角色、能做什么」。
// 文档：docs/方案/-测试数据全量重构方案.md
//
// 【唯一数据基准】teams / roles / members / platform_admins / users(C 端) 由 BaselineSeeder
//   造出，本模块只读不写；其余全部业务数据由此派生。
// 【身份口径】Actor.userId 是 members.id（租户内身份行主键），不是 C 端 users.id ——
//   业务表的 user_id／created_by／approver_id 等人员列同样指向 members。
// 【角色口径】Actor.role 由 members.role_id 反查内置角色 slug 得到（单源
//   server/app/auth/builtin-role-ids.ts）；自定义角色行不在基线里，故返回 undefined 即跳过。
import Teams from '../../app/models/Teams.js'
import Members from '../../app/models/Members.js'
import { BUILTIN_ROLE_IDS } from '../../app/auth/builtin-role-ids.js'

export interface Actor {
  userId: number
  nickname: string
  role: 'owner' | 'manager' | 'staff'
}

/** members.role_id → 内置角色档位名；非内置档返回 undefined */
function actorRole(roleId: number | null): Actor['role'] | undefined {
  if (roleId == null) return undefined
  const slug = (Object.keys(BUILTIN_ROLE_IDS) as (keyof typeof BUILTIN_ROLE_IDS)[])
    .find((k) => BUILTIN_ROLE_IDS[k] === roleId)
  if (!slug) return undefined
  const tail = slug.replace('role_builtin_', '')
  return tail === 'owner' || tail === 'manager' || tail === 'staff' ? tail : undefined
}

export interface Baseline {
  teamIds: number[]
  teamById: Map<number, { id: number; name: string }>
  /** 基线内全部成员行 id（业务人员列的取值域） */
  userIds: number[]
  userById: Map<number, { id: number; nickname: string; primaryTeamId: number | null }>
  /** 各租户 active 成员（含 owner） */
  allMembersByTeam: Map<number, Actor[]>
  /** 各租户 active 且**非** owner 成员 —— 业务申请人池 */
  applicantsByTeam: Map<number, Actor[]>
  /** applicantsByTeam 的 userId 版本 —— 供 created_by 等 NOT NULL 人员列直接取用 */
  applicantIdsByTeam: Map<number, number[]>
  /** 各租户 active 全体成员（含 owner）的 id —— 通用「本租户人」池 */
  memberIdsByTeam: Map<number, number[]>
  /** 各租户 owner —— 报销/WiFi 审批人池（expense.review / wifi.manage 仅 owner） */
  ownersByTeam: Map<number, number[]>
  /** 各租户 manager —— n1 审批人池（R-SCHD-10） */
  managersByTeam: Map<number, number[]>
  /** 各租户可排班人员（成员行天然绑定单租户，非 owner 即候选） */
  schedulableByTeam: Map<number, number[]>
}

export async function loadBaseline(): Promise<Baseline> {
  // 注意：本项目 Model 由 tools/gen_db_schema.py 生成，属性名一律 snake_case
  // （例：declare public team_id），非 Lucid 默认 camelCase。以下全部按 snake_case 取值。
  const teams = await Teams.query().whereNull('deleted_at')
  const members = await Members.query().where('status', 'active')

  const userById = new Map<number, { id: number; nickname: string; primaryTeamId: number | null }>()
  for (const m of members) {
    userById.set(m.id, {
      id: m.id,
      nickname: m.nickname ?? `#${m.id}`,
      // 成员行即租户绑定，「主租户」恒等于本行 team_id
      primaryTeamId: m.team_id ?? null,
    })
  }

  const teamById = new Map<number, { id: number; name: string }>()
  for (const s of teams) teamById.set(s.id, { id: s.id, name: s.name })

  const allMembersByTeam = new Map<number, Actor[]>()
  const applicantsByTeam = new Map<number, Actor[]>()
  const applicantIdsByTeam = new Map<number, number[]>()
  const memberIdsByTeam = new Map<number, number[]>()
  const ownersByTeam = new Map<number, number[]>()
  const managersByTeam = new Map<number, number[]>()
  const schedulableByTeam = new Map<number, number[]>()

  for (const s of teams) {
    allMembersByTeam.set(s.id, [])
    applicantsByTeam.set(s.id, [])
    applicantIdsByTeam.set(s.id, [])
    memberIdsByTeam.set(s.id, [])
    ownersByTeam.set(s.id, [])
    managersByTeam.set(s.id, [])
    schedulableByTeam.set(s.id, [])
  }

  for (const m of members) {
    // members.team_id 可空（待接受邀请的占位行），null 行不参与基准派生
    if (m.team_id == null) continue
    if (!teamById.has(m.team_id)) continue
    const role = actorRole(m.role_id ?? null)
    if (!role) continue
    const nickname = m.nickname ?? `#${m.id}`
    const actor: Actor = { userId: m.id, nickname, role }

    const allMembers = allMembersByTeam.get(m.team_id) ?? []
    allMembers.push(actor)
    allMembersByTeam.set(m.team_id, allMembers)
    const memberIds = memberIdsByTeam.get(m.team_id) ?? []
    memberIds.push(m.id)
    memberIdsByTeam.set(m.team_id, memberIds)
    if (role === 'owner') {
      const owners = ownersByTeam.get(m.team_id) ?? []
      owners.push(m.id)
      ownersByTeam.set(m.team_id, owners)
    } else {
      const applicants = applicantsByTeam.get(m.team_id) ?? []
      applicants.push(actor)
      applicantsByTeam.set(m.team_id, applicants)
      const applicantIds = applicantIdsByTeam.get(m.team_id) ?? []
      applicantIds.push(m.id)
      applicantIdsByTeam.set(m.team_id, applicantIds)
      if (role === 'manager') {
        const managers = managersByTeam.get(m.team_id) ?? []
        managers.push(m.id)
        managersByTeam.set(m.team_id, managers)
      }
      const schedulable = schedulableByTeam.get(m.team_id) ?? []
      schedulable.push(m.id)
      schedulableByTeam.set(m.team_id, schedulable)
    }
  }

  return {
    teamIds: teams.map((s) => s.id),
    teamById,
    userIds: members.map((m) => m.id),
    userById,
    allMembersByTeam,
    applicantsByTeam,
    applicantIdsByTeam,
    memberIdsByTeam,
    ownersByTeam,
    managersByTeam,
    schedulableByTeam,
  }
}

// ── 时间工具（本地时区）──

export function startOfDay(d: Date): Date {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

export function addDays(base: Date, n: number): Date {
  const x = new Date(base)
  x.setDate(x.getDate() + n)
  return x
}

/** date 列专用：'YYYY-MM-DD' */
export function ymd(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 'YYYY-MM' */
export function ym(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** 在给定日期上拼出 'HH:mm' 的 Date */
export function atTime(d: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number)
  const x = new Date(d)
  x.setHours(h || 0, m || 0, 0, 0)
  return x
}

/** dateTime 列：返回 'YYYY-MM-DD HH:mm:ss'（MySQL 直接可写，绕开时区歧义） */
export function dt(d: Date): string {
  return `${ymd(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
    d.getSeconds()
  ).padStart(2, '0')}`
}

export function pick<T>(arr: T[], rnd: () => number): T {
  if (arr.length === 0) throw new Error('pick() requires a non-empty array')
  // 索引经 % arr.length 落在界内；上面已排除空数组，取不到项时显式抛错而非断言
  const picked = arr[Math.floor(rnd() * arr.length) % arr.length]
  if (picked === undefined) throw new Error('pick() index out of bounds')
  return picked
}

export function randInt(min: number, max: number, rnd: () => number): number {
  return min + Math.floor(rnd() * (max - min + 1))
}
