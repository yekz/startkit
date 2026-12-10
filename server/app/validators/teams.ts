// validators/teams.ts — 店铺域入参 schema（P2-22 全量接入）
// 对齐 TeamsController.create/update/reorder 手写校验：
//   create.name: string trim 必填 ≤40（'店铺名称必填' / '店铺名称过长'）
//   update.version: 整数 ≥1（'缺少 version'）——乐观锁硬校验
//   reorder.team_ids: 数组 1..200 项（'缺少店铺排序列表' / '店铺数量过多'）
// address/description/update.name/update.settings 于  批 L-29 越键收敛做**类型落籍**
//   （一律 `vine.any().optional()`）：旧代码 typeof 守卫宽容依旧在 Controller 原样执行，
//   落籍只补契约 `in` 键名、不加类型规则——带类型规则（string/object）才会把「宽松透传」
//   收紧成 400，不在授权内。logo_url 仍不入表（两端调用方均不发送，留空即棘轮哨位）。
//   update.settings 尤其只能取 **any**：它是多域共用的逻辑对象（审核规则 / WiFi 白名单 /
//    业绩考核三键（perf_review_enabled / perf_review_min / perf_review_reward，方案 §7／R15）
//   同理留在 Controller 的逐键白名单里：只动点名的这三枚列，R20 的阈值倒置拒收（min>0 ∧ reward>0
//   ∧ reward<min ⇒ 400「奖励标准不得低于最低标准」）是跨键业务判据，Vine 单键 schema 表达不了。
// 业务校验（封闭系统门禁/状态流转/乐观锁 409/成员变化）留 Controller。
import vine from '@vinejs/vine'

const NAME_MAX = 40
const REORDER_MAX = 200

export const createTeamSchema = vine.object({
  name: vine.string().trim().minLength(1).maxLength(NAME_MAX),
  // 批 L-29 越键收敛：四键读点＝`TeamsController.ts:79-84`
  //   address／description／logo_url 全部从原始 body 读
  //   （validateSchema 结果仅 name 在运，余者 typeof 守卫后落库）。端上真送＝
  //   `admin-web/src/pages/TeamView.vue` 新建店铺表单。基线位点越键四枚＝
  //   address／description（logo_url 无调用方发送，不入表）。
  //   运行期语义＝「任意值、由 controller 归一」，取 any；本 schema 在运（:61）零收紧。
  address: vine.any().optional(),
  description: vine.any().optional(),
})

export const createTeamMessages = {
  'name.required': '店铺名称必填',
  'name.string': '店铺名称必填', // 非 string（数字/对象）→ 旧代码同口径视为缺失
  'name.minLength': '店铺名称必填',
  'name.maxLength': '店铺名称过长',
} as const

// update 仅校验 version（硬结构）；name 可选更新由 Controller typeof 守卫处理
export const updateTeamSchema = vine.object({
  version: vine.number().withoutDecimals().range([1, 2147483647]),
  // 批 L-29 越键收敛：六键读点＝`TeamsController.ts:194-213`
  //   name／address／description／logo_url／settings
  //   全部从原始 body 读（validateSchema 仅 version 在运、结果未用）。端上真送＝
  //   `admin-web/src/pages/TeamView.vue` 店铺编辑（settings 四个调用点＝各域展平列）。
  //   业绩考核三键各写自己那枚列），故取 **any**——嵌套 object 声明会剥离未列键＝把别的域打掉
  //   （文件头注同因），any 全放行才零收紧。运行期语义＝「任意值、由 controller 归一」。
  name: vine.any().optional(),
  address: vine.any().optional(),
  description: vine.any().optional(),
  settings: vine.any().optional(),
})

export const updateTeamMessages = {
  'version.required': '缺少 version',
  'version.number': '缺少 version',
  'version.withoutDecimals': '缺少 version',
  'version.range': '缺少 version',
} as const

export const reorderTeamsSchema = vine.object({
  team_ids: vine.array(vine.any()).minLength(1).maxLength(REORDER_MAX),
})

export const reorderTeamsMessages = {
  'team_ids.required': '缺少店铺排序列表',
  'team_ids.array': '缺少店铺排序列表',
  // Vine 数组校验的 rule 带 `array.` 前缀（实测 rule=array.minLength / array.maxLength）
  'team_ids.array.minLength': '缺少店铺排序列表',
  'team_ids.array.maxLength': '店铺数量过多',
} as const

// ── P2-3 类型契约扩展（，对齐 TeamsController 全部 handler）──
//   list:     无入参（可见店解析在 service/middleware）
//   detail/disable/enable/delete/restore: params.id ← data.id / data.team_id
export const listTeamsSchema = vine.object({})
export const listTeamsMessages = {} as const

const teamTargetFields = { id: vine.any().optional(), team_id: vine.any().optional() }

export const teamDetailSchema = vine.object({ ...teamTargetFields })
export const teamDetailMessages = {} as const
export const teamDisableSchema = vine.object({ ...teamTargetFields })
export const teamDisableMessages = {} as const
export const teamEnableSchema = vine.object({ ...teamTargetFields })
export const teamEnableMessages = {} as const
export const teamDeleteSchema = vine.object({ ...teamTargetFields })
export const teamDeleteMessages = {} as const
export const teamRestoreSchema = vine.object({ ...teamTargetFields })
export const teamRestoreMessages = {} as const

export const TEAMS_ACTIONS = {
  'team.list': listTeamsSchema,
} as const
