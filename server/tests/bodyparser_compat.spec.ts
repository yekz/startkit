// tests/bodyparser_compat.spec.ts — P0-01 官方 bodyparser 接入验收
//
// 覆盖面：
//   1. 好 JSON 两条入口（POST /api + action）→ 能解析进 body_，走业务逻辑
//   2. 坏 JSON 负例 ≥2：结构坏（{"a": 开头 {）+ 非对象（纯文本）→ 业务 400「请求体 JSON 解析失败」
//   3. form（application/x-www-form-urlencoded）→ 字段进 body_
//   4. multipart/form-data → 非文件字段进 body_（文件消费/50MB 边界/非法类型属于 P0-02 附件存储层）
//   5. 区分「坏 JSON 400」与「业务 400」（缺 action）
//
// 挂靠端点：POST /api（ApiController.handle）。bodyparser 在路由前解析，
// 坏 JSON 抛错冒泡到全局异常处理器 → 转 { code:400, msg:'请求体 JSON 解析失败' }。
// 好 JSON 正常进 handle → 业务响应（无 action → 400 缺 action；未知 action → 404）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { COPY_TEXT } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

const BAD_JSON_MSG = '请求体 JSON 解析失败'

test.group('bodyparser 兼容（P0-01）', () => {
  // ── 1. 好 JSON：能解析进 body_，走业务逻辑 ──
  test('好 JSON {action: 未知} → 业务 404（证明解析成功且进 handle）', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'no.such.action', data: {} }),
    })
    assert.equal(res.status, 200, `期望 HTTP 200，实际 ${res.status}`)
    const body: any = await res.json()
    assert.equal(body.code, 404, `未知 action 应 404，实际 ${body.code} msg=${body.msg}`)
    assert.notEqual(body.msg, BAD_JSON_MSG)
  })

  test('好 JSON 缺 action → 业务 400「缺少 action 字段」（与坏 JSON 400 可区分）', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ foo: 'bar' }),
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, ERROR_CODES.badRequest)
    assert.equal(body.msg, COPY_TEXT.action_missing_field)
  })

  // ── 2. 坏 JSON 负例 ≥2 → 400「请求体 JSON 解析失败」（不要误伤好 JSON）──
  test('坏 JSON：结构坏（{ 开头语法错）→ 400 解析失败', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"action": "item.create", "data": {', // 语法坏
    })
    assert.equal(res.status, 200, `期望 HTTP 200（业务包络），实际 ${res.status}`)
    const body: any = await res.json()
    assert.equal(body.code, 400, `期望 code=400，实际 ${body.code} msg=${body.msg}`)
    assert.equal(body.msg, BAD_JSON_MSG)
    assert.equal(body.data, null)
  })

  test('坏 JSON：非对象/数组（纯文本）→ 400 解析失败', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'action=item.create',
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 400, `期望 code=400，实际 ${body.code} msg=${body.msg}`)
    assert.equal(body.msg, BAD_JSON_MSG)
  })

  test('坏 JSON：空对象 {} 是合法 JSON → 业务 400 缺 action（不误判坏）', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, ERROR_CODES.badRequest, `{} 是合法 JSON，应走业务 400 缺 action，实际 ${body.code} msg=${body.msg}`)
    assert.equal(body.msg, COPY_TEXT.action_missing_field)
  })

  // ── 3. form（application/x-www-form-urlencoded）→ 字段进 body_ ──
  test('form 编码 action → 业务 404（证明 form 解析进 body_）', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'action=no.such.action',
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 404, `form action 应进 body_ → 404 未知 action，实际 ${body.code} msg=${body.msg}`)
    assert.notEqual(body.msg, BAD_JSON_MSG)
  })

  // ── 4. multipart/form-data → 非文件字段进 body_ ──
  test('multipart 带 action 字段 → 业务 404（证明 multipart 非文件字段进 body_）', async () => {
    const fd = new FormData()
    fd.append('action', 'no.such.action')
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      body: fd, // Node 自动带 multipart boundary
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 404, `multipart action 应进 body_ → 404 未知 action，实际 ${body.code} msg=${body.msg}`)
    assert.notEqual(body.msg, BAD_JSON_MSG)
  })

  // ── 5. 无 body 请求（POST 空体）→ 正常走业务（官方 hasBody 短路，不进解析）──
  test('POST /api 空 body → 业务 400 缺 action（不崩不误判坏 JSON）', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, ERROR_CODES.badRequest, `空 body 应走业务 400 缺 action，实际 ${body.code} msg=${body.msg}`)
    assert.equal(body.msg, COPY_TEXT.action_missing_field)
  })
})