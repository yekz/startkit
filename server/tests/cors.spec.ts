// tests/cors.spec.ts — CORS 预检回归用例
// 背景：admin-web（BE-06）所有请求带 X-Device-Id 头；CORS 白名单须放行该头，
// 否则浏览器预检失败 → admin-web 全部请求报「网络请求失败」。
// 覆盖：OPTIONS 预检放行 X-Device-Id / 非简单请求放行 / 无 Origin 请求不受 CORS 干扰。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { APP_ORIGIN } from '../app/services/lib/canon-endpoints.generated.js'

test.group('CORS - 预检与响应头', () => {

  test('OPTIONS 预检：content-type + x-device-id 均在 allow-headers 白名单', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        // Origin 样本取 canon 生产端点生成物（域名轮换后用例不失效，且恒为白名单成员）
        'Origin': APP_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,x-device-id',
      },
    })
    assert.equal(res.status, 204)
    const allowHeaders = (res.headers.get('access-control-allow-headers') || '').toLowerCase()
    assert.ok(allowHeaders.includes('x-device-id'), `allow-headers 须含 x-device-id，实际: ${allowHeaders}`)
    assert.ok(allowHeaders.includes('content-type'), `allow-headers 须含 content-type，实际: ${allowHeaders}`)
    assert.ok(res.headers.get('access-control-allow-origin'), '须返回 allow-origin')
  })

  test('非简单请求预检（仅 content-type）同样放行', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        'Origin': 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    })
    assert.equal(res.status, 204)
    assert.ok(res.headers.get('access-control-allow-origin'))
  })

  test('无 Origin 头的请求不触发 CORS 短路，正常到达路由', async () => {
    // server-to-server / 小程序场景：无 Origin，不应被 CORS 层拦成 204 空响应
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'japa-cors-no-origin' }),
    })
    const body: any = await res.json()
    assert.equal(body.code, 0)
    assert.ok(body.data?.token, '无 Origin 的登录请求应正常处理而非被 CORS 拦截')
  })
})
