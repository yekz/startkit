// services/lib/grant-rows.ts — 角色权限点的「单请求一次读」
//
// 为什么单独成文件：角色权限点的两件读若各自实现会重复取数——
//   · `auth/rbac.ts` 的逐租户权限点解析
//   · `auth/visible-teams.ts` 的可见租户白名单（直接 `Roles.query()`）
// 各自 memo、键互不相认会让同一请求同一角色的同一批权限点被读两枚。收成单源后两处共用
// 同一枚缓存，同一请求同角色只剩首次那一枚查询。
//
// 【授权行的位置】角色长在成员行上（`members.role_id` → `roles.id`），没有单独的授权表。
//   「某人某租户是什么权限」＝取那一行的 role_id，再交给本件按角色取点；档位名换算见
//   services/lib/member-identity.ts。
//
// 三条安全边界（与 services/member-resolution.ts 的 1a 段单请求成员行预取同形）：
//   ① 按人两件带 memberId 校验，换人即重读，不跨账号复用；
//   ② 传了 trx（事务内）不读也不写袋——事务里未提交的授权写入必须被读到；
//   ③ 角色权限点的 JSON 解析只有本件一份实现（parse 失败 ⇒ `[]`），两侧判定同判据。
//
// 本件不依赖 auth/ 层（与 member-resolution 同侧），只读 Model ⇒ 无循环引用。

import Roles from '../../models/Roles.js'

type Tx = any // Lucid Transaction 或 connection client；用 any 避免类型依赖循环

/** 只用到 `state` 一枚槽，形参写成窄结构；`AuthCtx` 可直接传入。 */
export interface GrantRequestBag {
  state?: unknown
}

/** 袋键（值面见下方 interface；键的存在性由读写点的真值判定守卫） */
const ROLE_PERMS_BY_ROLE_KEY = '_cachedRolePermsByRole'

/** 角色权限点的袋值形状：`roleId → 该角色的权限点数组`（表里不存在的 id 落 `[]`）。 */
type RolePermsMemo = Record<string, string[]>

function stateOf(bag: GrantRequestBag): Record<string, unknown> {
  const holder = bag as { state?: Record<string, unknown> }
  if (!holder.state) holder.state = {}
  return holder.state
}

/**
 * 一组 role id 的权限点字典：只补查本请求尚未缓存的 id，同一角色一个请求只读一次。
 * 表里不存在的 id 落 `[]`——与旧形状「`whereIn` 查不到该行 ⇒ 不贡献并集／不命中 manager 语义」逐字等价。
 */
export async function rolePermsByRoleForRequest(
  bag: GrantRequestBag,
  roleIds: number[],
  trx?: Tx,
): Promise<Map<number, string[]>> {
  const state = stateOf(bag)
  // 事务内一律不读也不写袋 ⇒ 袋视图只在无事务时挂上
  let byRole: RolePermsMemo
  if (trx == null) {
    const stored = state[ROLE_PERMS_BY_ROLE_KEY] as RolePermsMemo | undefined
    if (stored) byRole = stored
    else {
      byRole = {}
      state[ROLE_PERMS_BY_ROLE_KEY] = byRole
    }
  } else {
    byRole = {}
  }

  const uniq = [...new Set(roleIds.map((n) => Number(n)))].filter((n) => Number.isInteger(n) && n > 0)
  const missing = trx != null
    ? uniq
    : uniq.filter((id) => byRole[String(id)] === undefined)
  // 事务内的现查结果只活在本次调用的局部字典里（禁落袋：袋口径＝单请求内的已提交态）
  const fresh = new Map<number, string[]>()
  if (missing.length) {
    const roles = await Roles.query({ client: trx }).whereIn('id', missing).exec()
    for (const role of roles) {
      let perms: string[]
      try { perms = JSON.parse(role.permissions || '[]') } catch { perms = [] }
      fresh.set(Number(role.id), perms)
    }
    for (const id of missing) {
      const perms = fresh.get(id) ?? []
      fresh.set(id, perms)
      if (trx == null) byRole[String(id)] = perms
    }
  }

  const out = new Map<number, string[]>()
  for (const id of uniq) {
    out.set(id, trx != null ? (fresh.get(id) ?? []) : (byRole[String(id)] ?? []))
  }
  return out
}

/**
 * 一组 role id 的权限点并集（判定 manager 语义／admin 点位命中用）。
 * 并序＝按 role id 升序（数组序由本件声明；消费面只有 `.some()`／`.includes()`，无比序判据）。
 */
export async function rolePermsUnionForRequest(
  bag: GrantRequestBag,
  roleIds: number[],
  trx?: Tx,
): Promise<string[]> {
  const byRole = await rolePermsByRoleForRequest(bag, roleIds, trx)
  const set = new Set<string>()
  for (const id of [...byRole.keys()].sort((a, b) => a - b)) {
    for (const p of byRole.get(id) ?? []) set.add(p)
  }
  return [...set]
}

/**
 * 「角色权限点清单含某点」的 SQL 谓词单源——供必须走 raw SQL 的判据腿消费（第二十批）。
 *
 * 为什么需要它：`roles.permissions` 落库是 **TEXT 列**（迁移 100 的 `table.text('permissions')`），
 * 而 `JSON_CONTAINS(<TEXT>, ...)` 在值不是合法 JSON 时**抛错**（MySQL 3141
 * `ER_INVALID_JSON_TEXT_IN_PARAM`），不是返回 0。写侧一条 `COALESCE(permissions, '[]')`
 * 只兜 NULL 兜不住非法 JSON ⇒ 库里躺着**一枚**脏行，全库每一笔权限查询一起变 500，
 * 且报错文本不指向 permissions 列（排查必绕远路）。
 *
 * 判据：脏行按「不含该权限点」处理。这与本文件边界③（`permissions` JSON 解析只有本件一份
 * 实现，parse 失败 ⇒ `[]`）**同一条语义**，只是那条走 ORM、本谓词走 raw SQL，两侧必须同判据。
 *
 * 形态选型现查（dev 库派生表喂五态：NULL／`'[]'`／合法数组／`'not json'`／JSON 对象）＝
 * `JSON_VALID` 前置 AND、CASE 内联、IF 内联三态都免疫且命中值一致；裸 COALESCE 腿在
 * `'not json'` 上直接抛 3141。取 CASE 内联：条件求值有文档保证，不依赖优化器的 AND 短路次序。
 *
 * @param candidateExpr 候选值的 SQL 表达式，如 `JSON_QUOTE(?)`（参数化）或
 *   `JSON_QUOTE('approval.flow_manage')`（常量）。
 */
export function permContainsPredicate(candidateExpr: string): string {
  return (
    'JSON_CONTAINS(' +
    "CASE WHEN JSON_VALID(COALESCE(permissions, '[]')) THEN COALESCE(permissions, '[]') ELSE '[]' END, " +
    `${candidateExpr})`
  )
}
