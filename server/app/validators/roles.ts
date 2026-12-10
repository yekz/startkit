// validators/roles.ts — 角色域入参 schema（P2-22 全量接入）
// 对齐 RolesController.create/update 手写校验：
//   create.name: string trim 必填（'角色名必填'）——旧代码无长度上限，只查空值，此处不新增限长
//   update.version: 整数 ≥1（'缺少 version'）——乐观锁硬校验
// permissions 于  批 L-29 越键收敛做**类型落籍**（create/update 两表均补
//   `vine.any().optional()`）：旧代码 typeof 守卫宽容（非数组 permissions 回落 '[]'）与
//   assertPermValues 逐枚 canon 比对依旧在 Controller 原样执行，落籍只补键名不加类型规则
//   （带规则才收紧 400）。desc/builtin 仍不列 schema（无调用方发送，留空即棘轮哨位）。
// update 的 name 同批落籍（any）；desc 依旧留 Controller。
//
// 但**权限点的取值面不宽容**（第二十批）：`roles.permissions` 落 TEXT 列，读侧两条判据走
// `JSON_CONTAINS`（见 services/lib/grant-rows.ts::permContainsPredicate 的成因说明），一枚脏值
// 能让全库每一笔权限查询 500。权限点清单的权威源＝canon.d/data.rbac.yaml（经 utils/canon-rbac.ts
// 生成物落到 ALL_PERMS），落库前逐枚比对，未知值出中文 400 并**把原值带进报错**（报错带值＝排查不用猜）。
// admin-web 的勾选清单与端上读的都是同一份 canon 生成件，正常产品路径不会命中该闸。
import vine from '@vinejs/vine'
import { err } from '../services/util.js'
import { ALL_PERMS } from '../utils/canon-rbac.js'

const PERM_SET = new Set<string>(ALL_PERMS)

/**
 * 校验权限点数组并序列化成落库字符串（写侧唯一闸）。
 * 非数组由调用方按既有口径回落 `'[]'`，本函数只处理「确实是数组」的入参。
 * 空数组合法＝清空权限是正常动作。
 */
export function assertPermValues(perms: unknown): string {
  if (!Array.isArray(perms)) throw err.badRequest('权限点必须是数组')
  for (const p of perms) {
    if (typeof p !== 'string' || !PERM_SET.has(p)) {
      throw err.badRequest(`权限点取值非法（不在 canon 权限点清单内）：${JSON.stringify(p)}`)
    }
  }
  return JSON.stringify(perms)
}

export const createRoleSchema = vine.object({
  name: vine.string().trim().minLength(1),
  // 批 L-29 越键收敛：读点＝`RolesController.ts:51`
  //   从原始 body 读 permissions，过 `assertPermValues`（本文件 :25）逐枚比对 canon
  //   权限点清单后 JSON.stringify 落 TEXT 列。端上真送＝`admin-web/src/pages/RoleView.vue`
  //   新建角色权限勾选。运行期语义＝「任意值、由 controller 归一」，取 any；
  //   本 schema 在运（:43）但取值仍走原始 body，零收紧。
  permissions: vine.any().optional(),
})

export const createRoleMessages = {
  'name.required': '角色名必填',
  'name.string': '角色名必填', // 非 string（数字/对象）→ 旧代码同口径视为缺失
  'name.minLength': '角色名必填',
} as const

export const updateRoleSchema = vine.object({
  version: vine.number().withoutDecimals().range([1, 2147483647]),
  // 批 L-29 越键收敛：读点＝`RolesController.ts:91-92`
  //   name（typeof string 守卫）与 permissions（assertPermValues）均从原始 body 读。
  //   端上真送＝`admin-web/src/pages/RoleView.vue` 角色编辑。运行期语义＝
  //   「任意值、由 controller 归一」，取 any；本 schema 在运（:81）但结果未用，零收紧。
  name: vine.any().optional(),
  permissions: vine.any().optional(),
})

export const updateRoleMessages = {
  'version.required': '缺少 version',
  'version.number': '缺少 version',
  'version.withoutDecimals': '缺少 version',
  'version.range': '缺少 version',
} as const

// ── P2-3 类型契约扩展（，对齐 RolesController 全部 handler）──
//   list:     无入参（RolesController.list）
//   delete:   params.id
export const listRolesSchema = vine.object({})
export const listRolesMessages = {} as const

export const deleteRoleSchema = vine.object({
  id: vine.any().optional(),
  role_id: vine.any().optional(),
})
export const deleteRoleMessages = {} as const

export const ROLES_ACTIONS = {
  'role.create': createRoleSchema,
  'role.list': listRolesSchema,
  'role.delete': deleteRoleSchema,
  'role.update': updateRoleSchema,
} as const
