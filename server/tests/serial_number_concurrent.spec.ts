// tests/serial_number_concurrent.spec.ts — U-P0-05 红线：单号必须「原子分配」
//
// 背景（docs/方案/-Bug审计合并总报告.md U-P0-05，必然触发·500）：
//   同店同毫秒两笔提交必然撞 `uk_exp_store_serial`（UNIQUE(team_id, serial_number)）
//   → 第二笔直接 500（两请求都来自正常用户操作，非异常路径）。
//   同族的 `LeaveService.nextLeaveSerial` 是「读 seq → 内存 +1 → 写回」无锁三段式，
// 修复：抽 `app/services/lib/serial-number.ts` 单源，以单条
//   `UPDATE … SET seq = LAST_INSERT_ID(seq + 1)` 原子递增 + 同语句取回本次分配值；
//   修复前实测 16 并发 → 12 笔 500「Timeout acquiring a connection」+ 4 笔成功，
//   耗时 60s（= acquireTimeoutMillis）。真因不在序号分配，而在事务内用裸 `db`
//   取第二条连接（`FlowEngine.resolveFlow`，已在同批修复）。
//
// 红线：本文件每条用例在修复前必红——
//   ① 原子性：40 并发分配必须得到 40 个互不相同的序号（读-改-写实现会重复）；
//      （旧实现格式为 `EXP-<base36 时间戳>`，此断言对旧实现恒红）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import mysql from 'mysql2/promise'
import { getTestDbConfig, login, q } from './helpers'

import './factory_helper.js'

const MYSQL_CFG = getTestDbConfig()

async function exec(sql: string, ...params: any[]): Promise<void> {
  const conn = await mysql.createConnection(MYSQL_CFG)
  try {
    await conn.execute(sql, params)
  } finally {
    await conn.end()
  }
}

const nowISO = () => new Date().toISOString()

const Teams = (await import('../app/models/Teams.js')).default
const { nextTeamDaySerial, serialDayPrefix } = await import('../app/services/lib/serial-number.js')
import { seedMember } from './fixtures/member-seed.js'


test.group('U-P0-05：单号原子分配（报销 EXP- / 请假同族）', (group) => {
  let teamId = 0
  const createdUserIds: number[] = []

  group.setup(async () => {
    const owner = await login('u-p0-05-boss', 'U-P0-05老板')
    const staff = await login('u-p0-05-staff', 'U-P0-05店员')
    createdUserIds.push(owner.data.user_id, staff.data.user_id)
    void (staff.data.token)
    const team = await Teams.create({
      name: `U-P0-05店-${process.pid}-${Date.now()}`, address: '测试', status: 'active',
      sort_order: 0, created_by: owner.data.user_id, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    await seedMember({ teamId: teamId, userId: owner.data.user_id, role: 'owner', status: 'active', joinedAt: nowISO(),
    })
    await seedMember({ teamId: teamId, userId: staff.data.user_id, role: 'staff', status: 'active', joinedAt: nowISO(),
    })
  })

  group.teardown(async () => {
    // 子表 → 父表顺序（测试库已补建生产全部外键）
    for (const t of ['approval_tasks', 'serial_counters']) {
      await exec(`DELETE FROM ${t} WHERE team_id = ?`, teamId)
    }
    // 身份域归一口径：业务人员列与 `user_prefs` / `notify_channels` / `error_log` 等的
    // `user_id` 一律指 **members.id**，故先取本店席位主键、按席位清子行，再删席位行。
    // 原写法 ① 删已下线的 `team_members`（表随模型删除 ⇒ teardown 直接抛 TABLE doesn't exist）；
    // ② 用 users.id 去清 members 域的子行，等于什么都没删到。
    const seats = await q<{ id: number }>('SELECT id FROM members WHERE team_id = ?', teamId)
    for (const t of ['user_prefs', 'notify_channels', 'impersonation_sessions', 'error_log', 'audit_logs']) {
      for (const s of seats) await exec(`DELETE FROM ${t} WHERE user_id = ?`, Number(s.id)).catch(() => {})
    }
    await exec('DELETE FROM members WHERE team_id = ?', teamId)
    await exec('DELETE FROM teams WHERE id = ?', teamId)
    // login 会为每个 openid 建 admin_sessions（FK→users）——必须先清，否则删 users 被外键拦
    for (const id of createdUserIds) await exec('DELETE FROM admin_sessions WHERE user_id = ?', id).catch(() => {})
    for (const id of createdUserIds) await exec('DELETE FROM users WHERE id = ?', id)
  })

  test('① 序号分配原子性：40 并发 → 40 个互不相同的序号', async () => {
    const N = 40
    const results = await Promise.all(
      Array.from({ length: N }, () => nextTeamDaySerial(teamId, 'EXP-')),
    )
    assert.equal(results.length, N)
    const uniq = new Set(results)
    assert.equal(
      uniq.size, N,
      `单号分配不原子：${N} 次并发只得到 ${uniq.size} 个不同单号（读-改-写实现会互相覆盖）`,
    )
    // 格式：EXP-<YYYYMMDD><4 位补零序号>
    const day = serialDayPrefix()
    for (const s of results) {
      assert.match(s, new RegExp(`^EXP-${day}\\d{4,}$`), `单号格式不符：${s}`)
    }
  })


})
