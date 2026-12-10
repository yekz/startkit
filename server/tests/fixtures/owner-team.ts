// tests/fixtures/owner-team.ts — 「自建一家有老板席位的店」的测试造数单源
//
// 为什么需要它（两个一起收掉的历史包袱）：
//   ① **写死库内预置主键**：一批 spec 直接吃 `TEAM_1 = 1` / `TEAM_2 = 2` / `STORE_1 = 1`，
//      指望基线库里有那家店。可测试库是从模板**结构克隆**出来的，主键 1/2 有没有、是什么，
//      取决于 BaselineSeeder 跑没跑；模板一变就整档撞 `*_team_id_foreign`。
//   ② **老板判据换位**：`f35eb2917` 起「谁是老板」只看 `members` 里 role_id=内置 owner 档
//      且 status='active' 的行（单源＝services/lib/owner-guard）。光有 `users` 行、
//      或光有 `teams.created_by` 列，`assertAnyTeamOwner` 一律 403。
//
// 口径（照 member-seed 的三条硬约束办，别当普通 helper 改）：
//   · 返回的 `seatId` 取值域是 **members.id**：`created_by` / `updated_by` / `creator_id` /
//     `assignee_id` / `assignee_ids` / `approver_id` / audit `user_id` 以及 service 层 actor
//     全部落这一域；`userId` 是 **users.id**，只用于建店列与清理。
//   · 不吞错：`seedMember` 内部 fail-loud（role slug 未知、teamId 非法即抛）。
//   · 自清理：`dropOwnerTeam` 按 FK 依赖序删（先业务行后成员行再店），调用方在 `teardown` 里调。
import Teams from '../../app/models/Teams.js'
import Members from '../../app/models/Members.js'
import { seedMember } from './member-seed.js'

const nowISO = () => new Date().toISOString()

export interface OwnerTeam {
  /** `teams.id` */
  teamId: number
  /** 老板席位的 `members.id` —— 业务人员列与 service actor 的取值域 */
  seatId: number
  /** 建店人的 `users.id`（与 seatId 不同域，禁混用） */
  userId: number
}

/**
 * 建一家店并播一枚 active 老板席位行。
 *
 * @param name      店名（建议带 `process.pid` / 时间戳，避免同名干扰断言）
 * @param ownerUserId 建店人与老板的 **users.id**（一般来自 `login().data.user_id`）
 */
export async function seedOwnerTeam(name: string, ownerUserId: number): Promise<OwnerTeam> {
  // fixture-allow: seedOwnerTeam # 本桩不是「再造一份 teams 造数语义」，而是「建店 + 老板席位」两表联动的生命周期单源：TeamFactory 只覆盖 teams 单表，无法在同一处返回 members.id 席位键、也无法按 FK 依赖序反向回收（挂靠它的 spec 全部靠 dropOwnerTeam 收尾）。
  const team = await Teams.create({
    name,
    address: '测试',
    status: 'active',
    sort_order: 0,
    // 人员列取值域＝members.id；建店时席位行还没建，这里先落建店人 id 占位（仅建档人标签，
    // 老板判据不看这一列），席位建好后再由调用方按需修正。
    created_by: ownerUserId,
    version: 1,
    created_at: nowISO(),
    updated_at: nowISO(),
  })
  const seat = await seedMember({
    teamId: team.id,
    userId: ownerUserId,
    role: 'owner',
    status: 'active',
    joinedAt: nowISO(),
  })
  return { teamId: team.id, seatId: Number(seat.id), userId: ownerUserId }
}

/** 删店：先清成员行再删店（`members.team_id` 是 RESTRICT 外键，顺序反了会当场炸）。 */
export async function dropOwnerTeam(teamId: number): Promise<void> {
  if (!teamId) return
  await Members.query().where('team_id', teamId).delete()
  await Teams.query().where('id', teamId).delete()
}
