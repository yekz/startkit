// scripts/lib/out_member_prune.ts — 契约生成器 R5 的「按成员剪枝」判据（fail-closed 单源）
//
// 为什么要有这一档（「甲·R5 按成员剪枝」，待办 行50 子项①）：
//   `gen_action_types.ts::refineOut` 的收敛规则 R5 原为**整段弃投**——推导出的 out 文本里
//   只要出现一枚消费端无法解析的类型名（非 DTO 名册、非内置、且闭包收割救不动），整个
//   `{…}` 内联对象就落 `{ out: null, kind: 'loose' }`。一处坏成员拖垮全部好成员：契约上
//   表现为整条 action 无 out，端上拿 unknown，而其中大半字段本是可精确出网的。
//   裁决＝只摘除不可解析的**顶层成员**，其余成员保留进 out；被摘成员登记进待补清单
//   （`server/scripts/tmp/contract-todo.md`），不静默蒸发。
//
// 剪枝边界（宁保守勿猜形，判据不放宽）：
//   · 只对「单一顶层内联对象字面量」动手：文本必须是 `{ … }` 且右括号即串尾
//     （union／intersection／具名引用／裸标量等形态一律返回 null＝维持原整段弃投）；
//   · 成员粒度＝顶层：嵌套对象里的坏名字摘掉整个外层成员，不往层里钻——部分搬运嵌套
//     结构会产出与源形状不一致的损坏类型；
//   · 非「键: 类型」形态的顶层成员（索引签名 `[k: string]: X`、调用签名 `(): void`）
//     一律拒剪返回 null——摘它们会改变整个对象的含义而非收窄一个位；
//   · 摘完不剩成员 ⇒ 返回 null（空对象 `{}` 当 out 是撒谎，不如原样无 out）。

/** 内置类型白名单：消费端（纯 TS d.ts）无需 import 即可用的类型 */
export const BUILTIN_TYPES = new Set([
  'Record', 'Array', 'Date', 'Promise', 'Partial', 'Omit', 'Pick',
  'Readonly', 'Required', 'Map', 'Set', 'Object', 'String', 'Number',
  'Boolean', 'unknown', 'any', 'never', 'void', 'Function',
])

/** 检查类型文本引用的类型名是否全部可解析（DTO 白名单 ∪ 内置）。返回第一个未声明名 */
export function hasUnresolvedRefs(typeText: string, dtoNames: Set<string>): string | null {
  for (const m of typeText.matchAll(/\b[A-Z][A-Za-z0-9_]*\b/g)) {
    const name = m[0]
    if (dtoNames.has(name) || BUILTIN_TYPES.has(name)) continue
    return name
  }
  return null
}

/** 顶层成员切分：按深度 0 的 `;`／`,`／换行切开 `{ … }` 的成员表（引号感知，括号配平） */
function splitTopLevelMembers(body: string): string[] | null {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  let quote = ''
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (quote) {
      cur += c
      if (c === '\\') { cur += body[++i] ?? ''; continue }
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; cur += c; continue }
    if (c === '{' || c === '[' || c === '(') { depth++; cur += c; continue }
    if (c === '}' || c === ']' || c === ')') { depth--; cur += c; continue }
    if (depth === 0 && (c === ';' || c === ',' || c === '\n')) {
      if (cur.trim()) parts.push(cur.trim())
      cur = ''
      continue
    }
    cur += c
  }
  if (quote || depth !== 0) return null // 引号未闭合／括号不配平 ⇒ 形态不可信，拒剪
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

/** 顶层是否为「键: 类型」成员；返回键名，非该形态返回 null（索引签名／调用签名等拒剪） */
function memberName(member: string): string | null {
  const m = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:/.exec(member)
  return m ? (m[1] ?? null) : null
}

export type PruneResult = { kept: string; dropped: string[] }

/**
 * R5 按成员剪枝：`data` 为单一顶层内联对象、且摘除不可解析成员后**仍剩至少一个可解析
 * 成员**时，返回重组后的 `{ kept, dropped }`；任何不满足剪枝边界的情形返回 null。
 * `kept` 内已无未解析引用（由构造保证），调用方可直接续跑 R3／R2／形状规则链。
 */
export function pruneUnresolvedMembers(data: string, dtoNames: Set<string>): PruneResult | null {
  const t = data.trim()
  if (!t.startsWith('{')) return null
  // 外层花括号必须恰配平于串尾：`{a} | {b}`、`{a} & {b}`、`{…}[]` 之类一律不剪
  let depth = 0
  let quote = ''
  let closeAt = -1
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (quote) {
      if (c === '\\') { i++; continue }
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '{' || c === '[' || c === '(') depth++
    else if (c === '}' || c === ']' || c === ')') {
      depth--
      if (depth === 0) { closeAt = i; break }
    }
  }
  if (quote || closeAt !== t.length - 1) return null
  const body = t.slice(1, closeAt)
  const members = splitTopLevelMembers(body)
  if (!members || members.length === 0) return null
  const keptParts: string[] = []
  const dropped: string[] = []
  for (const mem of members) {
    const name = memberName(mem)
    if (name === null) return null // 含非「键: 类型」顶层成员 ⇒ 整枚拒剪
    if (hasUnresolvedRefs(mem, dtoNames)) dropped.push(name)
    else keptParts.push(mem)
  }
  if (dropped.length === 0 || keptParts.length === 0) return null
  return { kept: `{ ${keptParts.join('; ')} }`, dropped }
}
