// 从 catch 捕获值中安全提取错误消息（CommonJS）
//
// 背景：开启 `useUnknownInCatchVariables`（miniprogram strict 渐进）后，
// catch 变量的类型是 `unknown`，直接取 `.message` 会报 TS2339。
// 本函数把「取 message」的收窄逻辑收在一处，避免各页面各写一遍断言（也避免用 any 抹掉类型）。
//
// 取值语义：只在拿到**非空字符串** message 时才返回它；
// 空串 / null / undefined 一律回落 fallback。

/**
 * @param e        catch 捕获到的值（unknown）
 * @param fallback 取不到消息时的兜底文案
 */
function errMsg(e: unknown, fallback: string): string {
  // Error 实例：取其 message（空串则回落 fallback）
  if (e instanceof Error) return e.message || fallback

  // 字符串本身即消息（throw 'xxx' 的场景）
  if (typeof e === 'string') return e || fallback

  // 非 Error 但带 message 字段的对象（部分 wx / 自定义错误对象），同样只取非空字符串
  if (e && typeof e === 'object' && 'message' in e) {
    const m = (e as { message?: unknown }).message
    if (typeof m === 'string' && m) return m
  }

  return fallback
}

module.exports = { errMsg };
