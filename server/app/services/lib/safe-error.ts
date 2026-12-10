export function getMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'object' && err !== null && 'message' in err) return String((err as { message: unknown }).message)
  return String(err)
}

export function getCode(err: unknown): string | number | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const o = err as Record<string, unknown>
  const code = o.code
  if (typeof code === 'string' || typeof code === 'number') return code
  return undefined
}

export function getErrno(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const o = err as Record<string, unknown>
  const errno = o.errno
  if (typeof errno === 'number') return errno
  return undefined
}

export function getStack(err: unknown): string | undefined {
  if (err instanceof Error) return err.stack
  if (typeof err === 'object' && err !== null && 'stack' in err) return String((err as { stack: unknown }).stack)
  return undefined
}

export function getMessages(err: unknown): unknown[] | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const o = err as Record<string, unknown>
  if (Array.isArray(o.messages)) return o.messages
  return undefined
}

/**
  * 唯一键冲突判定。
 *
 * 单一事实源：唯一索引冲突重试类逻辑的判据收敛点——
 * `getCode(e) === 'ER_DUP_ENTRY' || getErrno(e) === 1062`，
 * 避免「唯一索引冲突重试」类逻辑各写一份（判据漂移即静默漏重试 → 直接 500）。
 *
 * 判据取驱动层特征字段（`code` / `errno`），不匹配 message 文本——文本随驱动版本漂移。
 */
export function isDuplicateKey(err: unknown): boolean {
  return getCode(err) === 'ER_DUP_ENTRY' || getErrno(err) === 1062
}

/**
  * 数据库 / 驱动异常特征识别。
 *
 * knex + mysql2 抛出的错误对象形如 `{ code: 'ER_BAD_FIELD_ERROR', errno: 1054, sqlMessage: "Unknown column 'location.del' in 'where clause'", sql: '...' }`。
 * 其 `message` 会原样回显**表名、列名乃至 SQL 片段**——属内部实现细节，对外回显即信息泄漏
 * （实测响应体回显 `Unknown column 'location.del'`，可直接推导库表结构与软删除字段名）。
 *
 * 判定取「驱动层特征字段」而非 message 文本匹配：文本匹配会随驱动版本/文案本地化漂移。
 */
export function isDbLikeError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const o = err as Record<string, unknown>
  // mysql2 错误码：ER_BAD_FIELD_ERROR / ER_DUP_ENTRY / ER_NO_SUCH_TABLE / ER_PARSE_ERROR …
  if (typeof o.code === 'string' && /^ER_[A-Z0-9_]+$/.test(o.code)) return true
  // knex 包装形态：sqlMessage / sql 为驱动独有字段
  if (typeof o.sqlMessage === 'string' || typeof o.sql === 'string') return true
  return false
}

/**
  * 意外异常（非 ApiError）的**对外**文案。
 *
 * 环境口径：
 *   - `production` → 一律返回 fallback，详情只入日志（error_log / logger）；
 *   - 其它环境（dev / test）→ 保留原文，本地排查直接看响应体，无需翻日志。
 *
 * 调用方职责：返回 fallback 前必须自行 logger.error 落详情，否则生产 500 会静默失联。
 */
export function publicErrorText(err: unknown, fallback = '服务内部错误'): string {
  if (process.env.NODE_ENV === 'production') return fallback
  const m = getMessage(err)
  return m || fallback
}
