// scripts/lib/in_type_guard.ts — 契约生成器的「入参键集退化」判据（fail-closed 单源）
//
// 为什么要有这一档（批 L-12 实证，「乙 本批顺手修生成器」）：
//   `vine.array(vine.string()).required()`，`gen_action_types.ts` 用 TS compiler API 取
//   `VineObject` 的 `typeArguments[1]` 再 `typeToString` 时落穿到底层约束，产出的入参类型变成
//   `{ [x: string]: any; }`。这份文本被写进 `packages/common/action-contract.d.ts` 后——
//   下游 `tools/survey_contract_in_blast.js::objectLiteralTypeKeys()`（:86-114）把顶层 `[k: string]:`
//   记为 note=`index-signature`，`legalKeysOf()`（:468-476）于是拿不到该 action 的合法键集，
//   越键检查整族 `continue`（:570 `keys-unknown`）——**该 action 在
//   `tests/caller_key_excess_baseline.json` 里的越键条目会静默消失**。表现是「改了校验器、
//   重生成产物、重钉基线全绿」，实为闸门口径被一次 schema 写法变更无声撑大：守卫变空壳。
//   当时是人工比对基线才抓出来（越键位点没按预期增加）。本档把这条人工取证固化成机器闸。
//
// 判据（与 survey 侧同一口径，勿在此放宽）：已绑定 validator schema 的 action，其 `in` 类型若为
//   ① 顶层索引签名（`{ [x: string]: any }`），或
//   ② 顶层无键集 `Record<string, …>`／`any`／`unknown`／`object`／`Record<string, unknown>` 兜底，
//   或 union 的任一顶层成员落在 ①② ——即判退化。**嵌套**对象属性里的索引签名不在此列
//   （如 `{ meta: { [x: string]: number } }`：外层键集仍可静态判定，越键闸照常工作）。

/** `gen_action_types.ts::extractTypeStrings` 取不到类型时的兜底文本——出现即说明键集不可判定 */
export const FALLBACK_IN_TYPE = 'Record<string, unknown>'

const IDENT = '[A-Za-z_$][\\w$]*'
/** 顶层索引签名开头：`[key:` / `[k?:` ——与 survey 侧 :99 同一形状 */
const TOP_LEVEL_INDEX_SIG = new RegExp(`^\\[\\s*${IDENT}\\s*\\??\\s*:`)

function isKeylessShape(member: string): boolean {
  const t = member.trim()
  if (!t) return false
  if (t === FALLBACK_IN_TYPE) return true
  if (/^(any|unknown|object|never)$/.test(t)) return true
  // 顶层无键集 Record：`Record<string, X>`；连带其 `Readonly<…>` 包装形式
  if (/^Record<\s*string\s*,/.test(t)) return true
  if (/^Readonly<\s*Record<\s*string\s*,/.test(t)) return true
  return false
}

/** 去掉一层平衡的最外层花括号（`{ … }` → `…`）；非对象形状原样返回 */
function stripOuterBraces(t: string): string | null {
  if (!t.startsWith('{') || !t.endsWith('}')) return null
  let depth = 0
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]
    if (ch === '{' || ch === '[' || ch === '(' || ch === '<') depth++
    else if (ch === '}' || ch === ']' || ch === ')' || ch === '>') {
      depth--
      if (depth === 0 && i < t.length - 1) return null // 外层花括号后还有内容，不是单一对象
    }
  }
  return t.slice(1, -1)
}

/** 按顶层 `|` / `&` 切分（忽略尖括号／圆括号／方括号／花括号内部） */
function splitTopLevel(body: string, sep: '|' | '&'): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '{' || ch === '[' || ch === '(' || ch === '<') depth++
    else if (ch === '}' || ch === ']' || ch === ')' || ch === '>') depth--
    if (depth === 0 && ch === sep) {
      parts.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  parts.push(cur)
  return parts
}

/** 一个类型文本的**顶层**是否含索引签名（嵌套对象里的不算） */
function hasTopLevelIndexSignature(member: string): boolean {
  const t = member.trim()
  const body = stripOuterBraces(t)
  if (body === null) return false
  let depth = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '}' || ch === ']' || ch === ')' || ch === '>') {
      depth--
      continue
    }
    if (depth !== 0) {
      if (ch === '{' || ch === '[' || ch === '(' || ch === '<') depth++
      continue
    }
    // depth==0 的 `[`：既可能是索引签名 `[k: string]:`，也可能是元组带标签成员 `[first: string]`。
    // 区分靠前一个非空白字符——签名总在 `{`／`;`／`,`／串首之后，元组标签在 `:` 之后。
    if (ch === '[') {
      const prev = body.slice(0, i).trimEnd().slice(-1)
      if (prev === '' || prev === '{' || prev === ';' || prev === ',') {
        const m = TOP_LEVEL_INDEX_SIG.exec(body.slice(i))
        if (m) return true
      }
      depth++
      continue
    }
    if (ch === '{' || ch === '(' || ch === '<') depth++
  }
  return false
}

/**
 * 单条 `in` 类型文本是否退化成「键集不可静态判定」。
 * union／intersection 逐顶层成员判：任一成员退化＝整个 action 的键集不可判定。
 */
export function isDegenerateInType(typeStr: string | undefined): boolean {
  if (typeStr == null) return false
  const t = typeStr.replace(/\s+/g, ' ').trim()
  if (!t) return false
  if (isKeylessShape(t)) return true
  const members: string[] = []
  for (const u of splitTopLevel(t, '|')) members.push(...splitTopLevel(u, '&'))
  return members.some((m) => isKeylessShape(m) || hasTopLevelIndexSignature(m))
}

/**
 * 扫 `extractTypeStrings` 的结果，返回退化的 action 名（升序）。
 * 只看**已绑定 validator schema** 的 action：未绑定者本就落 `ActionContractEntry` 裸基底，
 * 那是待办 #23（片 2「剥 in 基底」）的范围，不由本闸执法——否则每次跑生成器都会因历史存量红。
 */
export function findDegenerateInTypes(
  typeMap: Record<string, string>,
  boundActions: Iterable<string> = Object.keys(typeMap),
): string[] {
  const bound = new Set(boundActions)
  return Object.keys(typeMap)
    .filter((a) => bound.has(a) && isDegenerateInType(typeMap[a]))
    .sort()
}
