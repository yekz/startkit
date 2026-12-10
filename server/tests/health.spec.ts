// tests/health.spec.ts — Phase 0 验收用例（框架 @adonisjs/health 驱动）
// 响应包络 SSOT: { code: 0|1, msg: 'ok'|'warning'|'error', data: HealthReport }
// HealthReport 结构见 @adonisjs/core/health 的 HealthChecks.run() 返回值
//
// 两面判据（就绪面 / 观测面分开设）：
//   · /health          ＝ 就绪面，只含 DB。它同时是 `deploy-ecs.sh` 就绪探针的落点，
//                        503 会触发自动回滚，因此**容量水位不得进本面**——本组用例锁死这一点。
//   · /health/resources＝ 观测面，含内存与磁盘。HTTP 恒 200，越线只体现在 code/status 上。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'

test.group('Health check', () => {

  test('GET /health → HTTP 200，只判 DB（就绪面不含内存/磁盘）', async () => {
    const res = await fetch(`${BASE_URL}/health`)
    // 就绪面只剩 DB：全量套件跑满内存也不会再翻 503（旧踩坑面已拆）
    assert.equal(res.status, 200, `就绪面应恒 200（DB 可达），实际 ${res.status}`)
    const body: any = await res.json()
    assert.ok(body, '响应体不能为空')
    assert.equal(body.code, 0, `期望 code 0，实际 ${body.code} msg=${body.msg}`)
    assert.equal(body.msg, 'ok')

    const report = body.data
    assert.ok(report, 'data 不能为空')
    assert.equal(typeof report.isHealthy, 'boolean', 'data.isHealthy 应为 boolean')
    assert.ok(Array.isArray(report.checks), 'data.checks 应为数组')

    // 必须有 DB check
    const dbCheck = report.checks.find((c: any) => c.name.toLowerCase().includes('database'))
    assert.ok(dbCheck, 'checks 应包含 Database health check')
    assert.equal(dbCheck.status, 'ok', `DB check 应 ok，实际 ${dbCheck.status}`)

    // 就绪面反例闸：内存/磁盘一旦回流本面，本用例即红
    const names = report.checks.map((c: any) => String(c.name).toLowerCase())
    for (const forbidden of ['memory', 'heap', 'rss', 'disk']) {
      assert.ok(
        !names.some((n: any) => n.includes(forbidden)),
        `就绪面 /health 不得包含容量水位检查（命中 "${forbidden}"）：${names.join(', ')}`,
      )
    }
  })

  test('POST /health → HTTP 200 + 包络正确（bodyparser 通）', async () => {
    const res = await fetch(`${BASE_URL}/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ test: true }),
    })
    assert.equal(res.status, 200, `POST 就绪面应 200，实际 ${res.status}`)
    const body: any = await res.json()
    assert.equal(body.code, 0)
    assert.ok(Array.isArray(body.data?.checks))
  })

  test('GET /health/resources → 恒 HTTP 200 + 内存/磁盘全在观测面', async () => {
    const url = `${BASE_URL}/health/resources`
    const res = await fetch(url)
    // 观测面的存在意义＝越线也不改 HTTP 状态，故这里必须是 200（哪怕 body 判红）
    assert.equal(res.status, 200, `观测面应恒 200，实际 ${res.status}`)
    const body: any = await res.json()
    assert.ok([0, 1].includes(body.code), `code 应是 0/1，实际 ${body.code}`)
    assert.ok(['ok', 'warning', 'error'].includes(body.msg), `msg 应是 ok/warning/error，实际 ${body.msg}`)
    assert.ok(Array.isArray(body.data?.checks), 'data.checks 应为数组')

    // 单次取数：checks 直接复用上一步 body（原实现对同一 URL 再 fetch 一次，磁盘检查跑两遍＝单例 4.00 s）
    const names: string[] = ((body.data?.checks ?? []) as any[]).map((c) => String(c.name).toLowerCase())
    for (const expected of ['memory heap', 'memory rss', 'disk']) {
      assert.ok(
        names.some((n) => n.includes(expected)),
        `观测面应包含 "${expected}" 检查，实际：${names.join(', ')}`,
      )
    }
    // 就绪探针的消费面：DB 不得出现在观测面报告里（否则它成了第二个就绪判定入口）
    assert.ok(
      !names.some((n) => n.includes('database')),
      `观测面不应包含 DB 检查：${names.join(', ')}`,
    )
  })

  test('GET /healthy → 安全基线检查端点存在 + 包络正确', async () => {
    const res = await fetch(`${BASE_URL}/healthy`)
    assert.ok([200, 401, 503].includes(res.status), `期望 200/401/503，实际 ${res.status}`)
    if (res.status === 401) return // health_token 生效时 dev 也会拦
    const body: any = await res.json()
    assert.ok(body, '响应体不能为空')
    assert.ok([0, 1].includes(body.code))
    const checks = body.data?.checks || []
    assert.ok(checks.length >= 1, '应有至少 1 个基线检查')
    // 第一个 check 应带 meta（包含 total/passed/failed/checks 详情）
    const firstCheck = checks[0]
    assert.ok(firstCheck?.meta, '安全基线 check 应带 meta 详情')
    assert.ok(typeof firstCheck.meta.total === 'number', 'meta.total 应为 number')
  })
})
