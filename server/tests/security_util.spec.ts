// tests/security_util.spec.ts — 异常文案收敛 + 凭据令牌熵（U-P1-19 / U-P2-17 红线）
//
// U-P1-19【缺陷】DB 异常原样回显表名 / 列名（实测响应体回显 `Unknown column 'location.del'`）。
//   真实泄漏路径在 ApiController 的 catch：`getCode(e)` 会把 MySQL 的**字符串**错误码
//   （ER_BAD_FIELD_ERROR 等）原样返回 → `typeof code === 'number'` 判否 → 落到
//   `msg: e.message` 分支且**不分环境**回显，全局异常处理器的生产脱敏被整段绕过。
//   【修复】safe-error 新增 isDbLikeError / publicErrorText；ApiController 先 logger.error
//   落详情再返回对外文案；handler.ts 补全局兜底。
//   【环境口径】production → 固定文案，详情只入日志；dev/test → 保留原文便于本地排查
//   。
//
// U-P2-17【缺陷】impersonate token 走 genId()，随机段 randomBytes(4) = **32bit 熵**，
//   作鉴权凭据可在线爆破。
//   【修复】新增 genSecureToken()（randomBytes(24) = 192bit），凭据与业务主键语义分离
//   （不动 genId，只改 impersonate 调用点）。
//
// 【红线】publicErrorText 去掉环境判定 → 用例 ② 变红；genSecureToken 换回 randomBytes(4) → 用例 ④ 变红。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { COPY_TEXT } from './fixtures/error-copy.js'
import './factory_helper.js'

const { isDbLikeError, publicErrorText } = await import('../app/services/lib/safe-error.js')
const { genSecureToken, genId } = await import('../app/services/util.js')

/** 临时切换 NODE_ENV（进程单例，用完必须还原） */
async function withNodeEnv<T>(value: string | undefined, fn: () => Promise<T> | T): Promise<T> {
  const prev = process.env.NODE_ENV
  try {
    if (value === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = value
    return await fn()
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = prev
  }
}

test.group('异常文案收敛 · U-P1-19 红线', () => {
  test('① isDbLikeError 识别 mysql2 / knex 驱动异常（按特征字段，不按文案匹配）', () => {
    const badField = Object.assign(new Error("Unknown column 'location.del' in 'where clause'"), {
      code: 'ER_BAD_FIELD_ERROR', errno: 1054,
      sqlMessage: "Unknown column 'location.del' in 'where clause'",
      sql: 'select * from `locations` where `location`.`del` = 0',
    })
    assert.equal(isDbLikeError(badField), true, 'ER_* 错误码 + sqlMessage/sql → 命中')

    const parseErr = Object.assign(new Error('You have an error in your SQL syntax'), {
      code: 'ER_PARSE_ERROR', errno: 1064,
    })
    assert.equal(isDbLikeError(parseErr), true, 'ER_PARSE_ERROR → 命中')

    assert.equal(isDbLikeError(new Error('普通业务异常')), false, '普通 Error 不得误判为 DB 异常')
    assert.equal(isDbLikeError(null), false, 'null → false')
    assert.equal(isDbLikeError('ER_BAD_FIELD_ERROR'), false, '裸字符串 → false')
    assert.equal(
      isDbLikeError({ code: 'MODULE_NOT_FOUND', sqlMessage: 'no such module' }),
      true,
      'knex 形态（无 ER_ 前缀但有 sqlMessage）→ 命中',
    )
  })

  test('② publicErrorText：生产收敛为固定文案，非生产保留原文', async () => {
    const leaky = new Error("Unknown column 'location.del' in 'where clause'")
    // 显式传入的 fallback＝测试数据（不是产品文案），故具名常量、原位两用
    const TEST_FALLBACK = '服务端错误'

    await withNodeEnv('production', () => {
      assert.equal(publicErrorText(leaky), COPY_TEXT.server_internal_error, '生产：一律固定文案')
      assert.equal(
        publicErrorText(leaky, TEST_FALLBACK), TEST_FALLBACK, '生产：指定 fallback 生效',
      )
      assert.ok(
        !publicErrorText(leaky).includes('location.del'),
        '生产响应体绝不可含列名（U-P1-19 核心断言）',
      )
    })

    await withNodeEnv('development', () => {
      assert.equal(
        publicErrorText(leaky), "Unknown column 'location.del' in 'where clause'",
        '非生产：保留原文便于本地排查',
      )
    })

    await withNodeEnv(undefined, () => {
      assert.equal(publicErrorText(leaky), leaky.message, '未设 NODE_ENV（默认非生产）→ 保留原文')
    })
  })
})

test.group('安全凭据令牌 · U-P2-17 红线', () => {
  test('③ genSecureToken 形态与唯一性', () => {
    const a = genSecureToken('imp')
    const b = genSecureToken('imp')
    assert.notEqual(a, b, '两次生成的令牌不得相同')
    assert.match(a, /^imp_[0-9a-z]+_[0-9a-f]{48}$/, `令牌形态应为 imp_<ts36>_<48hex>，实际 ${a}`)
  })

  test('④ 随机段熵 = 192bit（genId 仅 32bit，不得再用于凭据）', () => {
    const secure = genSecureToken('imp').split('_')[2]
    const business = genId('imp').split('_')[2]
    assert.equal(secure!.length, 48, `192bit = 48 hex 字符，实际 ${secure!.length}`)
    assert.equal(business!.length, 8, `业务主键仍为 32bit = 8 hex 字符，实际 ${business!.length}`)
    assert.ok(secure!.length > business!.length, '凭据令牌的随机段必须显著长于业务主键')
  })
})
