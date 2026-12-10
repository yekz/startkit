// server/tests/p4_risk_guards.spec.ts
//  缺陷审计批四·潜在风险红线（R-01 / R-03）
// 方案：docs/方案/-系统缺陷审计批四修复方案.md（三项均选 A）
//
//   R-01 resolveAiScope：owner 未设主店 → 全平台 active 店（双 owner 部署即跨租户泄露）。
//        修法＝删特判，收归 getVisibleTeamIds 单源（无可见行 owner 为空集，fail-closed）。
//   R-03 guessExt 放行 svg + saveUploadBuffer 零校验 → /uploads 存储型 XSS。
//        修法＝白名单上收 services/upload.ts 单源，saveUploadBuffer 入口即闸，svg 不在名单（heic 保留）。
//
// 〔 平台化删知识库域〕原 R-02（kb.importMarkdown 图片引用 LFI/SSRF/XSS 面收口）随
// kb 域整组删除——该组 8 条用例的取证面全是 `kb.importMarkdown` action 与 `kb.image_host_allowlist`
// 配置键，两者都已不在仓内；其中 ⑥「saveUploadBuffer 白名单闸」测的是 R-03 的上传单源、与 kb
// 无关，故单独留为本档 R-03 段。⑦⑧（许可域大图体积夹取）的取数面是 kb 导入链的图片转存腿，
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const Teams = (await import('../app/models/Teams.js')).default
const { resolveAiScope } = await import('../app/auth/ai-scope.js')
const { saveUploadBuffer, uploadDir } = await import('../app/services/upload.js')
import { seedMember, openidOf } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

async function login(code: string, nickname: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  const body: any = await res.json()
  assert.equal(body.code, 0, `login 应成功: ${JSON.stringify(body).slice(0, 200)}`)
  return { token: body.data.token, userId: body.data.user_id }
}

/** 建 active 店；withMember=true 时同步写 owner 成员行（建店链路的真实形态） */
async function createTeam(ownerId: number, name: string, withMember: boolean) {
  const team = await TeamFactory.merge({
    name, address: '测试路1号', status: 'active',
    sort_order: 0, created_by: ownerId, version: 1, created_at: nowISO(), updated_at: nowISO(),
  }).create()
  if (withMember) {
    await seedMember({ teamId: team.id, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO(),
    })
  }
  return team
}

// ─── R-01 · AI 作用域单源收口 ───────────────────────────────────────

test.group('R-01·resolveAiScope 不再取全平台店集', () => {
  let ownerB = 0
  /** 测试里伪造 ctx 必须带**真 openid**：按人取成员行以 openid 为唯一跨域锚，
   *  随手编个 'p4r01b' 会取到空集，把「作用域为空」误当成业务缺陷。 */
  let ownerBOpenid = ''
  let teamBId = 0
  let otherTeamId = 0
  let staffId = 0
  let staffOpenid = ''
  let seed: Promise<void> | null = null

  async function ensure() {
    if (!seed) {
      seed = (async () => {
        const ownerA = await login(`p4-r01-ownerA-${Date.now()}`, 'A老板')
        const teamA = await createTeam(ownerA.userId, `P4-R01-A店-${Date.now()}`, true)
        otherTeamId = teamA.id
        const b = await login(`p4-r01-ownerB-${Date.now()}`, 'B老板')
        ownerB = b.userId
        ownerBOpenid = await openidOf(ownerB)
        const teamB = await createTeam(ownerB, `P4-R01-B店-${Date.now()}`, true)
        teamBId = teamB.id
        staffId = (await login(`p4-r01-staff-${Date.now()}`, '店员丙')).userId
        staffOpenid = await openidOf(staffId)
        await seedMember({ teamId: teamBId, userId: staffId, role: 'staff', status: 'active', joinedAt: nowISO(),
        })
      })()
    }
    return seed
  }

  test('① owner 未设主店且仅本店成员 → 作用域只含本店，不含他店', async () => {
    await ensure()
    const ctx: any = { auth_user: { id: ownerB, openid: ownerBOpenid }, state: {} }
    const scope = await resolveAiScope(ctx)
    assert.ok(scope.includes(teamBId), `本店应在作用域内: ${JSON.stringify(scope)}`)
    assert.equal(scope.includes(otherTeamId), false, '他店（另一 owner 名下店）不得进入 AI 作用域')
  })

  test('② 只有建档人列命中、无 active owner 成员行 → 空集 fail-closed，不得回退全量', async () => {
    await ensure()
    const c = await login(`p4-r01-ownerC-${Date.now()}`, 'C老板')
    await createTeam(c.userId, `P4-R01-C店-${Date.now()}`, false) // 仅 owner_id 命中，无成员行
    const ctx: any = { auth_user: { id: c.userId, openid: await openidOf(c.userId) }, state: {} }
    const scope = await resolveAiScope(ctx)
    assert.deepEqual(scope, [], '无可见行的 owner AI 作用域为空集（fail-closed）')
  })

  test('③ 对照：普通店员可见店作用域不回归', async () => {
    await ensure()
    const ctx: any = { auth_user: { id: staffId, openid: staffOpenid }, state: {} }
    const scope = await resolveAiScope(ctx)
    assert.deepEqual(scope, [teamBId])
  })
})


// ─── R-03 · 上传白名单单源入口 ─────────────────────────────────────

test.group('R-03·saveUploadBuffer 白名单闸：svg 抛错、png/heic 放行', () => {
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  )

  test('① svg 抛错、png/heic 放行（白名单单源同闸）', async () => {
    await assert.rejects(() => saveUploadBuffer(png1x1, 'misc', '.svg'), 'buffer 入口须拒 svg')
    const relPng = await saveUploadBuffer(png1x1, 'misc', '.png')
    await fs.unlink([uploadDir(), relPng].join('/')).catch(() => {})
    const relHeic = await saveUploadBuffer(png1x1, 'misc', 'heic')
    await fs.unlink([uploadDir(), relHeic].join('/')).catch(() => {})
  })
})
