// @app/common/error-map —— 跨端错误码映射纯函数（Adapter 的共享核心）
// 消除 miniprogram / admin-web 双门面「错误码→文案、401 判定」镜像重复。
// 错误码本体仍由 canon.d/data.error_codes.yaml 生成（SSOT 不变，本包不引 canon 生成物），
// 文案表由调用端注入（DEFAULT_MESSAGES）。纯 JS、禁 Node 内置库。

function describeError(code, messages, fallback) {
  // fallback = 服务端特定 msg（如「物品名称已存在」），优先；messages[code] = canon 泛化默认文案，兜底
  return fallback || (messages && messages[code]) || '未知错误';
}
function isUnauthorized(code) {          // canon 错误码为数字，ERROR_CODES.unauthorized = 401
  return code === 401;
}
function normalize(res, messages) {      // res = { code, msg, data }
  if (res && res.code === 0) return { ok: true, data: res.data };
  return { ok: false, code: (res && res.code), msg: describeError(res && res.code, messages, res && res.msg) };
}
export default { describeError, isUnauthorized, normalize };
