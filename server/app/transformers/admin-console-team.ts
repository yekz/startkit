// transformers/admin-console-team.ts — Teams 行 → 后台会话（me / 扫码登录）店铺条目出网视图
//
// 【取数】
//   `server/app/auth/admin-console.ts:80-83`（`collectTeams`）
//     `return { ...s.toJSON(), my_role: m.role, is_view: m.is_view }`
//   —— 裸模型 `toJSON()` 全列 ＋两个派生成员，落在三条 action 的 `data.teams` 上：
//     `admin.me`（controllers/admin-auth.ts:227）、`admin.checkLoginQr`（:181 `...result`）、
//     `admin.devQuickLogin`（:205）。取数集合是 `Teams.withTrashed(...)`（admin-console.ts:73），
//     故 `deleted_at` 可非空出网。
//
// 【白名单 = 当前出网全集（Teams serialize 全列 + my_role + is_view）】
//   命名对齐 transformers/wire.ts 的「裸返模型全列 → XxxRowDTO」约定；本投影属 admin 会话面，独立成件。
//
// 【当前白名单保留的列与剔除判据】
//   grep 口径：`grep -rn "<键名>" admin-web/src miniprogram`，并对 `\.键名` 成员访问级复核。
//   · `created_by` —— 名级 2 命中均在 `api/types.ts` 的**其它** interface（审计/工单行），非店行。
//   · `deleted_at` / `pre_delete_status` —— 双端 **0 命中**（软删内部状态列）。
//   · `remind_log` —— 双端 **0 命中**（内部提醒日志）。
//   · `logo_url` / `description` —— 双端 0 命中（`description` 名级 26 命中全为他域字段）。
//   · `created_at` / `updated_at` —— `TeamInfo` 未声明，本投影零消费（同名键在他域大量使用）。
//   保留列证据：`id`/`name`（`teams/auth.ts:100`、`layouts/AdminLayout.vue:252,436`、
//   `pages/ReportsView.vue:166,170`）、`my_role`（miniprogram/pages/entry/entry.ts:221,236 真消费）、
//   `is_view`（同上）、`version`/`status`/`address`
//   （`api/types.ts:2-22 TeamInfo` 声明面，与 team.list 同族行形态）。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
import { BaseTransformer } from './base.js'

/**
 * collectTeams 输入行的读取面：Teams serialize 全列（snake_case）＋两个派生成员。
 * 租户表没有承载老板的单人列，故本投影不出「店属于哪个人」——「我在这家店是什么档」看 `my_role`。
 * `remind_log` 在 Teams 模型上**不属于** `jsonArrayColumns`（`static jsonArrayColumns = []`），
 * 故 serialize 不还原，出网仍是 JSON 字符串原样。
 */
export type AdminConsoleTeamRow = {
  id: number
  name: string
  address: string | null
  description: string | null
  logo_url: string | null
  status: string
  pre_delete_status: string | null
  deleted_at: string | null
  remind_log: string | null
  version: number
  created_by: number
  created_at: string
  updated_at: string
  sort_order: number
  my_role: string
  is_view: boolean
}

/** 后台会话里的店铺条目出网视图（Teams serialize 全列 + 两枚派生成员） */
export interface AdminConsoleTeamDTO {
  id: number
  name: string
  address: string | null
  description: string | null
  logo_url: string | null
  status: string
  pre_delete_status: string | null
  deleted_at: string | null
  remind_log: string | null
  version: number
  created_by: number
  created_at: string
  updated_at: string
  sort_order: number
  /** 当前用户在该租户的成员行档位（owner/manager/staff），collectTeams 注入 */
  my_role: string
  /** 只读店标记（可见店条目 is_view），collectTeams 注入 */
  is_view: boolean
}

class _AdminConsoleTeamTransformer extends BaseTransformer<AdminConsoleTeamRow, AdminConsoleTeamDTO> {
  item(src: AdminConsoleTeamRow): AdminConsoleTeamDTO {
    return {
      id: src.id,
      name: src.name ?? '',
      address: src.address ?? null,
      description: src.description ?? null,
      logo_url: src.logo_url ?? null,
      status: src.status ?? '',
      pre_delete_status: src.pre_delete_status ?? null,
      // booleanColumns 成员：模型 after:fetch 已 cast，此处再兜一层 0/1（裸 SQL 路径）
      deleted_at: src.deleted_at ?? null,
      remind_log: src.remind_log ?? null,
      version: Number(src.version) || 0,
      created_by: src.created_by ?? 0,
      created_at: src.created_at ?? '',
      updated_at: src.updated_at ?? '',
      sort_order: Number(src.sort_order) || 0,
      my_role: src.my_role ?? '',
      is_view: Boolean(src.is_view),
    }
  }
}

export const AdminConsoleTeamTransformer = new _AdminConsoleTeamTransformer()
