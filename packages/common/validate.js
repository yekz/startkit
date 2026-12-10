// 机器生成 · 禁手改 —— 唯一手写源：validate.mjs（ESM）
// 生成器：packages/common/scripts/gen-cjs.mjs；改逻辑请改 validate.mjs 后运行 node packages/common/scripts/gen-cjs.mjs
'use strict';
// @app/common/validate —— 通用数据校验原语（P2-⑨）
// 枚举白名单 / 必填 / 类型校验；消费方可组合（canon 枚举值由调用方从生成物传入）。
//  审计候选⑥扩展：isDateStr / requireFields / oneOf 收口后端 4 处手写日期正则与必填样板。

/** 日期格式 YYYY-MM-DD（仅格式，不校验真实日历日）。
 * @param {*} v
 * @returns {boolean}
 */
function isDateStr(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(v || '');
}

/**
 * 枚举白名单校验。
 * @param {*} value
 * @param {Array<*>} allowed 合法值集合
 * @returns {boolean}
 */
function isEnumValue(value, allowed) {
  return Array.isArray(allowed) && allowed.indexOf(value) >= 0;
}

/** 非空字符串（trim 后）。 */
function isNonEmptyStr(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/** 有限数字。 */
function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 必填（非 undefined/null/空串）。 */
function isRequired(v) {
  return v !== undefined && v !== null && v !== '';
}

/** 必填字段缺失检查：返回缺失字段名数组（空数组 = 全部齐备）。
 * @param {Record<string, any>} obj
 * @param {string[]} keys
 * @returns {string[]}
 */
function requireFields(obj, keys) {
  return (keys || []).filter((k) => !isRequired(obj ? obj[k] : undefined));
}

/** 枚举白名单校验（带 label 报错文案，供调用方抛错）：
 * 合法返回 null，不合法返回 `${label}不合法`（label 缺省用 value）。
 * @param {*} v
 * @param {Array<*>} allowed
 * @param {string} [label]
 * @returns {string|null}
 */
function oneOf(v, allowed, label) {
  if (Array.isArray(allowed) && allowed.indexOf(v) >= 0) return null;
  return `${label || v}不合法`;
}

/** 校验单条：{ok, errors}。rules: [{key, label, valid, message}] */
function validate(rules) {
  const errors = [];
  (rules || []).forEach((r) => {
    if (r && r.valid === false) errors.push((r.message) || ((r.label || r.key) + '不合法'));
  });
  return { ok: errors.length === 0, errors };
}

module.exports = { isDateStr, isEnumValue, isNonEmptyStr, isFiniteNumber, isRequired, requireFields, oneOf, validate };
