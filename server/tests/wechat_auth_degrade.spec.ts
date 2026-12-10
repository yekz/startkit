// tests/wechat_auth_degrade.spec.ts — U-P0-04 登录降级收紧 + openid 形态校验 红线
// 缺陷本尊：code2session 的降级判定含 `(!appid && !secret)`，而 canon
//   `wechat.app_id` / `wechat.app_secret` 的默认值就是空串 → **生产漏配凭据时同样命中降级**，
//   `code.trim()` 被原样当作 openid 返回。配合 AuthController.login 的三重匹配
//   （openid 串 → Number 查 openid → Number 查 id），任何人传目标用户的 openid 字符串或数字 id
//   即可登录成该用户 → 账号接管。
// 修法：① 降级仅限「WECHAT_MOCK=1」或「显式非生产环境 + 占位/双空凭据」，NODE_ENV 缺失视为生产
//   （fail-closed，与 admin.devQuickLogin 同口径）；② 生产路径对 code2session 返回的 openid
//   做形态校验（复用 services/openid.ts 的单一事实源）。
// 环境变量在用例内临时改写并在 finally 还原（Japa 单进程顺序执行，窗口最短化）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { COPY, COPY_RE, COPY_TEXT } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

const { isDevCreds, code2session } = await import('../app/services/wechat-auth.js')
const { default: logger } = await import('@adonisjs/core/services/logger')

const DEV_APPID = 'wx_dev_appid'
const DEV_SECRET = 'dev_secret'
const REAL_APPID = 'wx0123456789abcdef'
const REAL_SECRET = '0123456789abcdef0123456789abcdef'

const ENV_KEYS = ['NODE_ENV', 'WECHAT_MOCK', 'WECHAT_APPID', 'WECHAT_SECRET'] as const

/** 临时改写环境变量并执行；无论成败都在 finally 还原（避免污染同进程其他 spec） */
async function withEnv(patch: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const saved: Record<string, string | undefined> = {}
  for (const k of ENV_KEYS) saved[k] = process.env[k]
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    await fn()
  } finally {
    for (const k of ENV_KEYS) {
      const v = saved[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test.group('微信登录降级判定（U-P0-04）', () => {
  test('WECHAT_MOCK=1 恒允许降级（Japa/CI 依赖此开关，收紧不得砍掉它）', async () => {
    await withEnv({ WECHAT_MOCK: '1', NODE_ENV: 'production' }, () => {
      assert.equal(isDevCreds('', ''), true, 'mock 开关须优先于环境判定')
      assert.equal(isDevCreds(REAL_SECRET, REAL_APPID), true)
    })
  })

  test('红线：生产 + 双空凭据 → 不降级（旧实现此处返回 true，即漏洞本体）', async () => {
    await withEnv({ WECHAT_MOCK: undefined, NODE_ENV: 'production' }, () => {
      assert.equal(isDevCreds('', ''),
        false, '生产缺凭据不得降级——否则 code 原样当 openid，等于无凭据可伪造任意身份登录')
    })
  })

  test('红线：NODE_ENV 缺失 → 视为生产，不降级（fail-closed）', async () => {
    await withEnv({ WECHAT_MOCK: undefined, NODE_ENV: undefined }, () => {
      assert.equal(isDevCreds('', ''),
        false, 'NODE_ENV 漏配必须按生产处理（用 !== "production" 判定会误判为开发环境）')
    })
  })

  test('生产 + 开发占位凭据 → 不降级（占位值不得在生产生效）', async () => {
    await withEnv({ WECHAT_MOCK: undefined, NODE_ENV: 'production' }, () => {
      assert.equal(isDevCreds(DEV_SECRET, REAL_APPID), false)
      assert.equal(isDevCreds(REAL_SECRET, DEV_APPID), false)
    })
  })

  test('显式非生产环境 + 双空/占位凭据 → 仍降级（本地开发与既有测试不受影响）', async () => {
    for (const env of ['development', 'test']) {
      await withEnv({ WECHAT_MOCK: undefined, NODE_ENV: env }, () => {
        assert.equal(isDevCreds('', ''), true, `${env} 环境应允许降级`)
        assert.equal(isDevCreds(DEV_SECRET, DEV_APPID), true, `${env} 环境应允许占位凭据`)
      })
    }
  })
})

test.group('code2session openid 形态校验（U-P0-04 后半项）', () => {
  /** 用 fetch stub 模拟微信返回；生产环境 + 真实形态凭据才能走到真实分支 */
  async function withStubbedWechat(
    openidReturned: string,
    fn: () => Promise<void>,
  ) {
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => ({
      json: async () => ({ openid: openidReturned }),
    })) as any
    try {
      await withEnv({
        WECHAT_MOCK: undefined,
        NODE_ENV: 'production',
        WECHAT_APPID: REAL_APPID,
        WECHAT_SECRET: REAL_SECRET,
      }, fn)
    } finally {
      globalThis.fetch = origFetch
    }
  }

  test('红线：上游返回非标准形态 openid → 401 拒绝（不得落库/不得命中存量行）', async () => {
    await withStubbedWechat('6', async () => {
      await assert.rejects(
        () => code2session('anycode'),
        (e: any) => e?.code === ERROR_CODES.unauthorized && COPY.wechat_openid_shape.test(String(e?.message ?? e)),
        '数字型 openid 必须被拒——它是 AuthController 数字兜底匹配的入口',
      )
    })
  })

  test('红线：上游返回空串之外的短串/占位形态 → 401 拒绝', async () => {
    for (const bad of ['bindlock-restart-1', 'o123', '']) {
      await withStubbedWechat(bad, async () => {
        await assert.rejects(
          () => code2session('anycode'),
          (e: any) => e?.code === ERROR_CODES.unauthorized && COPY_RE.wechat_shape_or_login_fail.test(e?.message ?? String(e)),
          `形态 ${JSON.stringify(bad)} 应被拒`,
        )
      })
    }
  })

  test('标准 28 位 openid → 正常返回（校验不得误伤真实凭据）', async () => {
    const good = 'o_fake_openid_28chars_000000'
    await withStubbedWechat(good, async () => {
      assert.equal(await code2session('anycode'), good)
    })
  })
})

// 【红线】`catch (e) { throw err.server('微信登录服务不可用') }` 曾把真因整段丢弃 ⇒ 线上登录挂了
// 只能看到一句固定文案，无从判是 DNS/TLS/超时还是上游改口；同时 jscode2session 的 URL query 带
// appsecret 明文，故留痕必须「落得下真因、落不下凭据」——两条判据同批钉死。
test.group('code2session 网络失败 · 真因留痕且凭据不外泄', () => {
  test('fetch 抛错 → 对外固定文案不变，logger.error 带真因，且日志不含 appsecret 与请求 URL', async () => {
    let seenUrl = ''
    const origFetch = globalThis.fetch
    const origError = logger.error
    const lines: unknown[] = []

    globalThis.fetch = (async (input: unknown) => {
      seenUrl = String(input)
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('connect ETIMEDOUT'), { hostname: 'api.weixin.qq.com', syscall: 'connect' }),
      })
    }) as any
    logger.error = ((...args: unknown[]) => {
      lines.push(args)
    }) as typeof logger.error

    try {
      await withEnv(
        { WECHAT_MOCK: undefined, NODE_ENV: 'production', WECHAT_APPID: REAL_APPID, WECHAT_SECRET: REAL_SECRET },
        async () => {
          await assert.rejects(
            () => code2session('anycode'),
            (e: any) => e?.message === COPY_TEXT.wechat_auth_unavailable,
            '对外文案须保持固定（网络真因不回前端）',
          )
        },
      )
    } finally {
      globalThis.fetch = origFetch
      logger.error = origError
    }

    assert.equal(lines.length, 1, '无痕 ⇒ 症状「微信登录服务不可用」永久不可归因')
    const dump = inspect(lines, { depth: 5 })
    assert.match(dump, /fetch failed/, '真因（fetch 失败）未落日志')

    // 前提自证：请求 URL 的 query 里确实带 secret（不成立则下面两条判据失去意义）
    const sentSecret = new URL(seenUrl).searchParams.get('secret') ?? ''
    assert.ok(sentSecret.length > 0, `URL 未带 secret，本条泄漏判据需重新评估：${seenUrl}`)
    assert.ok(!dump.includes(sentSecret), 'appsecret 进日志 = 凭据外泄（日志面等同入库面）')
    assert.doesNotMatch(dump, /jscode2session/, '请求 URL（含 query）不得出现在日志里')
  })
})
