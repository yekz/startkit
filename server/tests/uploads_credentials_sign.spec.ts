// server/tests/uploads_credentials_sign.spec.ts
// 凭证类上传签名 URL 的「派生 + 校验」单源自证（方案 「乙·新子目录＋只对它签名」）。
//
// 钉住四件事：
//   1. credentials/ 的对外 URL 必带 `?e=<毫秒>&s=<64hex>`；合法签名 verify 通过。
//   2. 未带 / 过期 / 篡改 / 非凭证路径一律 verify=false（读侧一律 403 的判据源）。
//   3. fail-closed：缺 UPLOADS_SIGN_SECRET 时 uploadUrl(credentials)=null（拒签，调用方禁回落公开 URL）。
//   4. 零回归：avatars/photos/attachments 等其余子目录 URL 与收口前逐字节一致（无查询串）。
// 纯函数测试——不碰 HTTP / DB（env 在组内显式设定并复原）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
// 可控时钟统一入口（判据＝tests/test_time_family.py §OD-12A）：本组把 `Date.now()` 从「读真实墙钟」
// 换成钉死时刻。这里敢用字面量时刻（不像 wechat／notify 那样锚在「真实今天」）的前提就是文件头那句
// 「不碰 HTTP / DB」——全链没有 DB 侧 `NOW()` 与冻结后的 JS 日对齐，钉到任意日都不会把两侧错开。
import { freezeTime, restoreFrozenTime } from './helpers.js'

const upload = await import('../app/services/upload.js')
const { uploadUrl, signUploadUrl, verifyUploadSignature, stripUploadsPrefix, stripUploadSignature, displayUploadRef, isCredentialsRel, CREDENTIALS_SUBDIR } = upload

const SECRET = 'test-sign-secret'
const DAY_MS = 24 * 60 * 60 * 1000

function withEnv(fn: () => void | Promise<void>) {
  return async () => {
    const saved = { ...process.env }
    process.env.UPLOADS_SIGN_SECRET = SECRET
    delete process.env.UPLOADS_SIGN_TTL_DAYS
    try { await fn() } finally { process.env = saved }
  }
}

function parseSigned(url: string): { rel: string; e: string; s: string } {
  const m = /^\/uploads\/(.+)\?e=(\d+)&s=([0-9a-f]{64})$/.exec(url)
  assert.ok(m, `URL 应为签名形态，实际 ${url}`)
  return { rel: m![1]!, e: m![2]!, s: m![3]! }
}

test.group('凭证签名 URL（纯函数口径）', (group) => {
  const FROZEN_AT = '2026-10-03T10:30:00+08:00'
  // 每条用例执行期钉钟、teardown 还原（Japa 同进程跑完所有 spec，不还原会污染后续 spec）。
  // 签名有效期／TTL 全是「相对 now 的偏移」，钉钟不改变判定，只让失败可复现。
  group.each.setup(() => { freezeTime(FROZEN_AT) })
  group.each.teardown(() => { restoreFrozenTime() })

  test('签发：credentials 对外 URL 带签名且可验；非凭证子目录零改动', withEnv(() => {
    const url = uploadUrl('credentials/1727_x.jpg')
    assert.ok(url, '有密钥时 credentials 应签发成功')
    const { rel, e, s } = parseSigned(url!)
    assert.equal(rel, 'credentials/1727_x.jpg')
    assert.ok(Number(e) > Date.now(), '默认有效期应落在未来')
    assert.equal(verifyUploadSignature('credentials/1727_x.jpg', e, s), true)

    // 零回归：其余子目录仍是无查询串的公开路径（与收口前逐字节一致）
    assert.equal(uploadUrl('photos/a.jpg'), '/uploads/photos/a.jpg')
    assert.equal(uploadUrl('avatars/u_12.jpg'), '/uploads/avatars/u_12.jpg')
    assert.equal(uploadUrl('attachments/b.png'), '/uploads/attachments/b.png')
    assert.equal(uploadUrl('receipts/c.jpeg'), '/uploads/receipts/c.jpeg')
    assert.equal(signUploadUrl('photos/a.jpg'), null, '签名机制只覆盖 credentials 子目录')
  }))

  test('校验：未带/伪造/过期/篡改路径 全拒', withEnv(() => {
    const url = uploadUrl('credentials/ok.jpg')!
    const { e, s } = parseSigned(url)
    assert.equal(verifyUploadSignature('credentials/ok.jpg', e, s), true)
    // 未带签名
    assert.equal(verifyUploadSignature('credentials/ok.jpg', undefined, undefined), false)
    // 伪造 s（改 1 个 hex 字符）
    const forged = (s[0] === 'a' ? 'b' : 'a') + s.slice(1)
    assert.equal(verifyUploadSignature('credentials/ok.jpg', e, forged), false)
    // 空 s / 非 hex / 非纯数字 e
    assert.equal(verifyUploadSignature('credentials/ok.jpg', e, ''), false)
    assert.equal(verifyUploadSignature('credentials/ok.jpg', e, 'zz'.repeat(32)), false)
    assert.equal(verifyUploadSignature('credentials/ok.jpg', `${Number(e) + 1}`, s), false, 'e 被篡改→重算不匹配')
    assert.equal(verifyUploadSignature('credentials/ok.jpg', 'abc', s), false)
    // 过期：用 8 天前的签发时刻（默认 TTL 7d）
    const stale = signUploadUrl('credentials/ok.jpg', Date.now() - 8 * DAY_MS)!
    const sp = parseSigned(stale)
    assert.equal(verifyUploadSignature('credentials/ok.jpg', sp.e, sp.s), false, '过期签名必须拒')
    // 路径替换：签名 rel 与请求 rel 不一致
    assert.equal(verifyUploadSignature('credentials/evil.jpg', e, s), false)
    // 非凭证路径不适用签名机制（读侧根本不该走到这里）
    assert.equal(verifyUploadSignature('photos/a.jpg', e, s), false)
    // 穿越项
    assert.equal(verifyUploadSignature('credentials/../photos/a.jpg', e, s), false)
  }))

  test('fail-closed：缺密钥拒签，不回落公开 URL', async () => {
    const saved = { ...process.env }
    process.env.UPLOADS_SIGN_SECRET = ''
    try {
      assert.equal(uploadUrl('credentials/x.jpg'), null, '缺密钥必须返回 null（拒签）')
      assert.equal(verifyUploadSignature('credentials/x.jpg', String(Date.now() + DAY_MS), '0'.repeat(64)), false)
      // 其余子目录不受缺密钥牵连（零回归）
      assert.equal(uploadUrl('photos/x.jpg'), '/uploads/photos/x.jpg')
    } finally { process.env = saved }
  })

  test('TTL：UPLOADS_SIGN_TTL_DAYS 可调且非法值回 7 天', () => {
    const saved = { ...process.env }
    try {
      process.env.UPLOADS_SIGN_SECRET = SECRET
      process.env.UPLOADS_SIGN_TTL_DAYS = '1'
      const url = uploadUrl('credentials/x.jpg')!
      const { e } = parseSigned(url)
      const ttl = Number(e) - Date.now()
      assert.ok(ttl > 0 && ttl <= DAY_MS + 60_000, `1 天 TTL 应 ≈ 86400000ms，实际 ${ttl}`)
      process.env.UPLOADS_SIGN_TTL_DAYS = 'oops'
      const dflt = Number(parseSigned(uploadUrl('credentials/y.jpg')!).e) - Date.now()
      assert.ok(dflt > 6 * DAY_MS && dflt <= 7 * DAY_MS + 60_000, `非法值应回 7 天默认，实际 ${dflt}`)
    } finally { process.env = saved }
  })

  test('归一：stripUploadsPrefix 剥前缀同时剥签名串（禁把临时签名入库）', withEnv(() => {
    const url = uploadUrl('credentials/a.jpg')!
    assert.equal(stripUploadsPrefix(url), 'credentials/a.jpg')
    assert.equal(stripUploadsPrefix('/uploads/credentials/a.jpg'), 'credentials/a.jpg')
    assert.equal(stripUploadsPrefix('/uploads/photos/a.jpg'), 'photos/a.jpg')
    assert.equal(stripUploadSignature(url), '/uploads/credentials/a.jpg')
    // 非签名形态不动（普通查询串/无查询串均原样）
    assert.equal(stripUploadSignature('/uploads/photos/a.jpg?v=2'), '/uploads/photos/a.jpg?v=2')
    assert.equal(stripUploadSignature('credentials/a.jpg'), 'credentials/a.jpg')
  }))

  test('读投影 displayUploadRef：凭证重签、其余原样、缺密钥不落公开', withEnv(() => {
    const signed = displayUploadRef('/uploads/credentials/a.jpg') as string
    const { rel, e, s } = parseSigned(signed)
    assert.equal(rel, 'credentials/a.jpg')
    assert.equal(verifyUploadSignature(rel, e, s), true)
    // 二次投影幂等（签名串先剥再签，得到的仍是合法签名）
    const again = displayUploadRef(signed) as string
    const p2 = parseSigned(again)
    assert.equal(verifyUploadSignature(p2.rel, p2.e, p2.s), true)
    // 非凭证原样（零回归）
    assert.equal(displayUploadRef('/uploads/photos/a.jpg'), '/uploads/photos/a.jpg')
    assert.equal(displayUploadRef('https://cdn.x/a.jpg'), 'https://cdn.x/a.jpg')
    assert.equal(displayUploadRef(''), '')
    assert.equal(displayUploadRef(null), null)
    const saved = { ...process.env }
    process.env.UPLOADS_SIGN_SECRET = ''
    try {
      // 缺密钥：原样返回（无签读取会被校验路由 403，fail-closed 不回落成「签发成功」假象）
      assert.equal(displayUploadRef('/uploads/credentials/a.jpg'), '/uploads/credentials/a.jpg')
    } finally { process.env = saved }
  }))

  test('子目录名单源：CREDENTIALS_SUBDIR 与 isCredentialsRel 一致', () => {
    assert.equal(CREDENTIALS_SUBDIR, 'credentials')
    assert.equal(isCredentialsRel('credentials/a.jpg'), true)
    assert.equal(isCredentialsRel('photos/a.jpg'), false)
    assert.equal(isCredentialsRel('credentialsx/a.jpg'), false)
    assert.equal(isCredentialsRel('credentials'), false)
  })
})
