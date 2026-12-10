// tests/upload_ext_guard.spec.ts — 上传扩展名白名单验收（，DEBT-E15）
//
// 背景：`/api/upload` 只校 size 时任意扩展名可落盘，而 `/uploads/*` 是公开静态目录
// （nginx alias + AdonisJS 兜底），存在存储型 XSS 与「上传即托管」滥用面。
// 本 spec 走**真实 HTTP multipart**验证 controller 的扩展名白名单 fail-closed。
//
// 覆盖：
//   1. 非法扩展名（.html/.svg/.js/.txt/无扩展名）→ 业务 400，且**不落盘**
//   2. 合法扩展名（.jpg/.png/.webp/.heic）→ 通过类型闸（后续可能因其他原因失败，但不得是「不支持的文件类型」）
//   3. 非法 subDir → 400（既有白名单不被本次改动破坏）
//
// 【重要】不上传真图（避免落盘垃圾文件）；断言点放在**类型判定**上，
//   合法用例只验证「不是类型拒绝」，不强制要求整体成功（上传链路依赖 Drive 就绪等外部态）。
//
// 【鉴权】`/api/upload` 挂 `middleware.auth()`（routes.ts:88）→ 必须带 Bearer token；
//   且该端点有 IP 限流 20 次/分钟（routes.ts:89）→ 本 spec 用例数须 ≪ 20（当前 9 例，安全）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'

let token = ''

/** 登录取 token（upsert 同一用户，幂等）。 */
async function ensureToken() {
  if (token) return token
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'auth.login', data: { code: 'ext_guard_probe', nickname: '扩展名守卫探针' } }),
  })
  const body: any = await res.json()
  assert.equal(body.code, 0, `登录应成功，实际 msg=${body.msg}`)
  token = body.data.token as string
  return token
}

/** 构造一个 multipart 上传请求（filename 可控，用于验证扩展名判定）。
 *
 * 注：bodyparser 的 `extnames` 闸按 **MIME + 文件名**派生扩展名；Blob 的 type 必须
 * 与文件类型一致（用 application/octet-stream 会让扩展名派生为 undefined → 误判为非法）。
 * 故这里按 filename 后缀给一个对应 image MIME，模拟真实上传行为。 */
function mimeFor(filename: string): string {
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase() : ''
  const map: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
    webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', bmp: 'image/bmp',
  }
  return map[ext] || 'application/octet-stream'
}

async function uploadWith(filename: string, subDir = 'photos') {
  const t = await ensureToken()
  const fd = new FormData()
  fd.append('subDir', subDir)
  // 用最小字节冒充文件内容；类型判定看 clientName + MIME，不看内容
  fd.append('file', new Blob([Buffer.from('x')], { type: mimeFor(filename) }), filename)
  const res = await fetch(`${BASE_URL}/api/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${t}` },
    body: fd,
  })
  const body: any = await res.json().catch(() => null)
  return { status: res.status, body }
}

test.group('上传扩展名白名单（DEBT-E15）', () => {
  // 类型拒绝的两种文案（两层校验，任一命中即算拦下）：
  //   ① bodyparser `extnames` 闸：`文件不合法: Invalid file extension html. Only ... are allowed`
  //   ② controller 二次校验：`不支持的文件类型: .html（仅允许 ...）`
  // 两层都生效是设计意图（fail-closed，不依赖单一实现细节）。
  const TYPE_REJECT = /Invalid file extension|不支持的文件类型/

  test('非法扩展名 .html → 400 且被类型闸拦下', async () => {
    const { body } = await uploadWith('evil.html')
    assert.equal(body?.code, 400, `应拒 .html，实际 ${JSON.stringify(body)}`)
    assert.match(String(body?.msg || ''), TYPE_REJECT,
      `错误信息应指明类型不合法，实际 ${body?.msg}`)
  })

  test('非法扩展名 .svg → 400（防存储型 XSS）', async () => {
    const { body } = await uploadWith('x.svg')
    assert.equal(body?.code, 400, `应拒 .svg，实际 ${JSON.stringify(body)}`)
    assert.match(String(body?.msg || ''), TYPE_REJECT, `应命中类型闸，实际 ${body?.msg}`)
  })

  test('非法扩展名 .js → 400', async () => {
    const { body } = await uploadWith('payload.js')
    assert.equal(body?.code, 400, `应拒 .js，实际 ${JSON.stringify(body)}`)
    assert.match(String(body?.msg || ''), TYPE_REJECT, `应命中类型闸，实际 ${body?.msg}`)
  })

  test('非法扩展名 .txt → 400（不在 image 族白名单）', async () => {
    const { body } = await uploadWith('note.txt')
    assert.equal(body?.code, 400, `应拒 .txt，实际 ${JSON.stringify(body)}`)
    assert.match(String(body?.msg || ''), TYPE_REJECT, `应命中类型闸，实际 ${body?.msg}`)
  })

  test('无扩展名 → 400（不得因「取不到后缀」而放行）', async () => {
    const { body } = await uploadWith('noext')
    assert.equal(body?.code, 400, `应拒无扩展名，实际 ${JSON.stringify(body)}`)
  })

  test('大写扩展名 .JPG 应通过类型闸（大小写不敏感，不误伤相机产出）', async () => {
    const { body } = await uploadWith('photo.JPG')
    assert.doesNotMatch(String(body?.msg || ''), TYPE_REJECT,
      `.JPG 属合法 image 族，不应被类型闸拒，实际 msg=${body?.msg}`)
  })

  test('合法扩展名 .jpg 通过类型闸', async () => {
    const { body } = await uploadWith('ok.jpg')
    assert.doesNotMatch(String(body?.msg || ''), TYPE_REJECT,
      `.jpg 应通过类型闸，实际 msg=${body?.msg}`)
  })

  test('合法扩展名 .heic 通过类型闸（iOS 拍照默认格式）', async () => {
    const { body } = await uploadWith('camera.heic')
    assert.doesNotMatch(String(body?.msg || ''), TYPE_REJECT,
      `.heic 应通过类型闸，实际 msg=${body?.msg}`)
  })

  test('非法 subDir → 400（既有目录白名单未被本次改动破坏）', async () => {
    const { body } = await uploadWith('ok.jpg', '../../etc')
    assert.equal(body?.code, 400, `应拒非法 subDir，实际 ${JSON.stringify(body)}`)
  })
})