// 表单规则共用判据（「条件字段」：非 HIC 隐藏手工字段）——渲染/出参/校验三处同源。
// 服务端副本＝server/app/services/FormSchemaValidator.ts::isRuleVisible，
// 两处语义必须逐字一致（跨仓两处禁单改一处；本文件默认只读 formData，不依赖任何页面状态）。
//
// 语义（与服务端注释同文）：
//   ① 无 visible_when ＝恒可见；
//   ② 有则按「条件字段值 ∈ visible_when.values（String 归一比较）」判定——
//      条件字段缺值按空串参与比较（缺省即走「非 HIC」分支，与建单页默认口径同向）；
//   ③ 结构非法（缺 field / values 空数组）＝ fail-open 恒可见——保持必填校验在场，
//      禁静默把字段藏掉导致「看不见也不校验」。
//
// 表单永远收不到它）——此类键经 context 入参补进判定：schema-form context 属性 ← form-mount-panel
// 按 slot 透传 ← 宿主页注入。优先级＝formData 现值优先（声明的字段值权威）、缺位回落 context。
// 服务端不需要 context：页级键随 form_content 顶层原样上行，服务端读原始 content 即是全量。
type VisibleWhen = { field?: string; values?: Array<string | number> };
type RuleLike = { visible_when?: VisibleWhen } | null | undefined;

/** 字段当前是否可见（条件判据按「formData ＋ 外部上下文」现值求值）。 */
function isRuleVisible(
  rule: RuleLike,
  formData: Record<string, unknown>,
  context?: Record<string, unknown> | null,
): boolean {
  const cond = rule && rule.visible_when;
  if (!cond || typeof cond !== 'object') return true;
  const dep = cond.field;
  const vals = Array.isArray(cond.values) ? cond.values : [];
  if (typeof dep !== 'string' || !dep || !vals.length) return true;
  const data = formData || {};
  let raw = data[dep];
  if (raw === undefined && context) raw = context[dep];
  const cur = raw !== undefined && raw !== null ? String(raw) : '';
  return vals.some((v) => String(v) === cur);
}

module.exports = { isRuleVisible };
