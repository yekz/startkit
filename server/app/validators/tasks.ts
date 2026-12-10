// validators/tasks.ts — 任务域入参 schema（P2-22 全量接入）
// 对齐 TasksController 手写校验：
//   team_id: 整数≥1（'无效店铺 ID'）—— getTeam 共用（20+ 个 handler）
//   tplDisable: template_id 整数≥1（'无效模板 ID'）
//   assigneeAdd/Remove: user_id 整数≥1（'无效用户 ID'）
//   submit/escalateHandle/manualVerify: instance_id 整数≥1（'无效任务实例 ID'）
//   escalateHandle: action trim 必填（'缺少处理动作 action（reassign / forceDone / reopen）'）
// 宽容守卫留 Controller：getTeamOrNull（team_id 空回落→全店模式）、resolveTeams 跨店聚合、
//   instanceIdOf 具名回落、listCustomField 双源兜底（body.field || body）。
//
// 批 L-12 越键落籍体例（，「甲 沿用同一手法，按族推进」）：
//   本文件里 submit／escalateHandle／manualVerify／tplDisable 四枚 schema **有** wired 消费点
//   （TasksController 的 tplDisable()／submit()／escalateHandle()／manualVerify() 走 validateSchema），新落籍键一律 `vine.any().optional()`——
//   给它们加类型规则（string/boolean/number）会把「宽松透传」收紧成 400，属运行期行为变更，
//   不在落籍授权内。其余 P2-3 段 schema 是纯类型契约通道（TASKS_ACTIONS 零运行期消费者，
//    已证），按既有体例择型（name 类用 string().trim()，宽松透传用 any()）。
//   判据本体＝`tools/survey_contract_in_blast.js` 的越键闸；乙档（端上死键）见各键行内注释。
import vine from '@vinejs/vine'

const strictPosInt = vine.number().withoutDecimals().range([1, 2147483647])

const teamIdMessages = {
  'team_id.required': '无效店铺 ID',
  'team_id.number': '无效店铺 ID',
  'team_id.withoutDecimals': '无效店铺 ID',
  'team_id.range': '无效店铺 ID',
} as const

const userIdMessages = {
  'user_id.required': '无效用户 ID',
  'user_id.number': '无效用户 ID',
  'user_id.withoutDecimals': '无效用户 ID',
  'user_id.range': '无效用户 ID',
} as const

const instanceIdMessages = {
  'instance_id.required': '无效任务实例 ID',
  'instance_id.number': '无效任务实例 ID',
  'instance_id.withoutDecimals': '无效任务实例 ID',
  'instance_id.range': '无效任务实例 ID',
} as const

// 仅 team_id（getTeam 公共形态）
export const taskTeamSchema = vine.object({ team_id: strictPosInt })
export const taskTeamMessages = teamIdMessages

// tplDisable：template_id 必填；team_id 可空（：空 = 全局模板路径，权限在 service 分支判定）
export const tplDisableSchema = vine.object({
  team_id: vine.any().optional(),
  template_id: strictPosInt,
  // 甲（批 L-12 落籍）：tplDisable() 真读——`const enabled = body.enabled !== false`
  // （缺省/非 false ⇒ 按 true 走，显式 false 才禁用）。本 schema wired，故只补键名不补类型规则
  // （加 boolean() 会把 `enabled: 'true'` 这类宽松入参从「按真值走」收紧成 400）。
  enabled: vine.any().optional(),
})
export const tplDisableMessages = {
  ...teamIdMessages,
  'template_id.required': '无效模板 ID',
  'template_id.number': '无效模板 ID',
  'template_id.withoutDecimals': '无效模板 ID',
  'template_id.range': '无效模板 ID',
} as const

export const memberUserSchema = vine.object({ team_id: strictPosInt, user_id: strictPosInt })
export const memberUserMessages = { ...teamIdMessages, ...userIdMessages } as const

// submit：team_id + instance_id
// 批 L-12 甲：form_content 真读——submit() 把整个 body 透传进 Svc.submitInstance，
//   服务层 TaskService.ts:1573 `data.form_content && typeof === 'object'` 取表单附件。
//   本 schema wired ⇒ 只补键名（any），不加类型规则以免收紧 400 口径。
export const submitTaskSchema = vine.object({
  team_id: strictPosInt,
  instance_id: strictPosInt,
  form_content: vine.any().optional(),
})
export const submitTaskMessages = { ...teamIdMessages, ...instanceIdMessages } as const

// escalateHandle：team_id + instance_id + action
// 批 L-12 甲：form_content 真读——escalateHandle() 透传 body 进 Svc.handleEscalation，
//   服务层 TaskService.ts:1842 `const formContent = data.form_content`（改派/强制完成时落附件）。
export const escalateHandleSchema = vine.object({
  team_id: strictPosInt,
  instance_id: strictPosInt,
  action: vine.string().trim().minLength(1),
  form_content: vine.any().optional(),
})
export const escalateHandleMessages = {
  ...teamIdMessages,
  ...instanceIdMessages,
  'action.required': '缺少处理动作 action（reassign / forceDone / reopen）',
  'action.string': '缺少处理动作 action（reassign / forceDone / reopen）',
  'action.minLength': '缺少处理动作 action（reassign / forceDone / reopen）',
} as const

// manualVerify：team_id + instance_id
// 批 L-12 甲：两枚都真读——manualVerify() 里 `body.passed === true`、
//   `typeof body.note === 'string' ? body.note : null`（核验结论＋备注）。
//   同 submit：wired schema 只补键名，不给 passed/note 加类型规则（服务端本就是宽松守卫）。
export const manualVerifySchema = vine.object({
  team_id: strictPosInt,
  instance_id: strictPosInt,
  passed: vine.any().optional(),
  note: vine.any().optional(),
})
export const manualVerifyMessages = { ...teamIdMessages, ...instanceIdMessages } as const

// ── P2-3 类型契约扩展（，对齐 TasksController 全部 handler 消费键）──
// 统一形态：getTeam 的用 strictPosInt；getTeamOrNull/resolveTeams 的 team_id 可缺省（全店/跨店）
// instance_id 来源：instanceIdOf(params, body) —— params.id ← body.instance_id / body.id（宽松 any）

// task.template.list —— tplList：team_id 可缺省（getTeamOrNull）
export const taskTemplateListSchema = vine.object({
  team_id: vine.any().optional(),
})

// task.template.upsert —— tplUpsert：team_id 可缺省 + body 宽松（service upsertTemplate 归一化）
// 批 L-12 甲：其余 14 键逐枚对过服务层真读点（TaskService createTemplate/updateTemplate 内
//   `data.<键>`，含 advance_days／allow_early／assignee_ids／available_time／cycle_days／
//   cycle_type／deadline_hours／due_time／mode／priority／role_id／target／task_list_id／type）。
//   本 schema 不接 controller（TASKS_ACTIONS 纯类型通道），按既有体例择型：
//   文本类走 string().trim()，数值/数组/对象透传走 any。
export const taskTemplateUpsertSchema = vine.object({
  team_id: vine.any().optional(),
  id: vine.any().optional(),
  template_id: vine.any().optional(),
  name: vine.string().trim().optional(),
  advance_days: vine.any().optional(),
  allow_early: vine.any().optional(),
  assignee_ids: vine.any().optional(),
  available_time: vine.any().optional(),
  cycle_days: vine.any().optional(),
  cycle_type: vine.string().trim().optional(),
  deadline_hours: vine.any().optional(),
  due_time: vine.string().trim().optional(),
  mode: vine.string().trim().optional(),
  priority: vine.any().optional(),
  role_id: vine.any().optional(),
  target: vine.string().trim().optional(),
  task_list_id: vine.any().optional(),
  type: vine.string().trim().optional(),
})

// task.list.create —— listCreate：team_id + body 宽松（createList）
// 批 L-12 甲：三键服务层真读（task-lists.ts createList：icon `typeof === 'string'` 截 20、
//   members/custom_fields 走 `Array.isArray` 后 JSON.stringify 落库）。
export const taskListCreateSchema = vine.object({
  team_id: strictPosInt,
  name: vine.string().trim().optional(),
  icon: vine.string().trim().optional(),
  members: vine.any().optional(),
  custom_fields: vine.any().optional(),
})

// task.list.list —— listList：team_id
export const taskListListSchema = vine.object({ team_id: strictPosInt })

// task.list.update —— listUpdate：team_id + params.id + body 宽松
// 批 L-12：icon／members 甲（task-lists.ts updateList 内 `typeof data.icon === 'string'`、
//   `Array.isArray(data.members)` 两处真读）；**custom_fields 裁乙**——updateList 全文不读它
//   （只有 createList 读），端上是死键，已从 admin-web TaskView 的更新载荷里摘掉，故此处刻意
//   不声明该键：留空才是闸门，将来谁再往 update 载荷塞 custom_fields，越键闸会当场点名。
export const taskListUpdateSchema = vine.object({
  team_id: strictPosInt,
  id: vine.any().optional(),
  list_id: vine.any().optional(),
  name: vine.string().trim().optional(),
  icon: vine.string().trim().optional(),
  members: vine.any().optional(),
})

// task.list.delete —— listDelete：team_id + params.id
export const taskListDeleteSchema = vine.object({
  team_id: strictPosInt,
  id: vine.any().optional(),
  list_id: vine.any().optional(),
})

// task.list.customField.upsert —— listCustomField：team_id 可缺省 + field 对象
// 批 L-29 越键收敛：读点＝`TasksController.ts:124`
//   `const field = (body.field as Record<string, unknown>) || body`——field 对象真读
//   （缺省时整个 body 兜底），`field.key` 必填由 handler 断言（:125）。端上真送＝
//   `admin-web/src/pages/TaskView.vue` 自定义字段编辑。本 action 无 validateSchema
//   调用（静默绑定），声明只落三端类型面。
// ⚠️ 刻意不与 submitTaskSchema 共用：该表同时绑 task.submit（wired，:291）与 task.delete，
//   把 field 塞进去＝给另两个 action 的 `in` 平添一枚死键（契约撒谎）。
export const taskCustomFieldUpsertSchema = vine.object({
  team_id: vine.any().optional(),
  field: vine.any().optional(),
})
export const taskCustomFieldUpsertMessages = {} as const

// task.list.tasks —— listTasks：team_id + params.id
// 批 L-12 甲：page／page_size 服务层真读（TasksController.listTasks 原样透传进
//   Svc.listTasksByList，数值归一收归 normalizePagination）。
// 「甲·统一到 page_size」：分页键名三端单轨——本 schema 只声明 `page_size`，
export const taskListTasksSchema = vine.object({
  team_id: strictPosInt,
  id: vine.any().optional(),
  list_id: vine.any().optional(),
  page: vine.any().optional(),
  page_size: vine.any().optional(),
})

// task.create —— instanceCreate：team_id + body 宽松（createInstance）
// 批 L-12 甲：四键服务层真读（TaskService.createInstance：assignee_ids 走
//   「甲·真幂等」：createInstance 按（team_id, creator_id, client_token）现查
//   比对，命中即返回既有实例、不新建（归一与比对单源＝`app/services/lib/task-create-input.ts`；
//   无唯一索引，并发窗口与软删面见该文件注记）。
export const taskCreateSchema = vine.object({
  team_id: strictPosInt,
  assignee_ids: vine.any().optional(),
  client_token: vine.any().optional(),
  // 批 L-29（越键闸变锐后新暴露）：两键服务端真读但从不声明——读点＝`TaskService.ts:588`
  //   `description: typeof data.description === 'string' ? slice(0,500) : ''` 与
  //   `:592 due_at: typeof data.due_at === 'string' ? slice(0,20) : null`（createInstance 落列），
  //   端上真送＝`miniprogram/pages/task/index/index.ts:810` 附近 payload 逐键赋值
  //   （`if (dueAt) payload.due_at = dueAt` / `if (…description) payload.description = …`）。
  //   本 action 属纯类型契约通道（`TASKS_ACTIONS` 零运行期消费者，见本文件头注 :15），
  //   故按既有体例择型为可选 string，不会把宽松透传收紧成 400。
  description: vine.string().trim().optional(),
  due_at: vine.string().trim().optional(),
  name: vine.string().trim().optional(),
  priority: vine.any().optional(),
})

// task.list —— instanceList：team_id 可缺省（resolveTeams）+ 筛选可选
// 批 L-12 甲：page／page_size／completed／relation／origin 等键逐枚对过 instanceList()
//   （`body.page` 走入参容错归一成正整数、分页单键 `body.page_size`、
//   completed/relation/origin 白名单归一）；origin 取值面＝canon task_instance_origin。
// 批 L-15 C6 乙补 `date`：端上 admin-web `TaskView.vue` 实例 tab 的日期框真送该键，服务端读点＝
//   instanceList 白名单归一后透传 listInstances，按 due_at 当日窗下沉 SQL。该键未声明期间端上填了
//   不生效＝静默失效，故声明必须与读点同批入册。择型 optional string 与 relation／time_scope 同
//   口径：可选查询参数不收紧成 400，非法形态由 controller 侧白名单降级为不过滤。
export const taskListSchema = vine.object({
  team_id: vine.any().optional(),
  assignee_id: vine.any().optional(),
  status: vine.string().trim().optional(),
  include_deleted: vine.any().optional(),
  time_scope: vine.string().trim().optional(),
  date: vine.string().trim().optional(),
  page: vine.any().optional(),
  page_size: vine.any().optional(),
  completed: vine.any().optional(),
  relation: vine.string().trim().optional(),
  origin: vine.string().trim().optional(),
})

// task.update —— instanceUpdate：team_id + instance_id + body 宽松
export const taskUpdateSchema = vine.object({
  team_id: strictPosInt,
  instance_id: vine.any().optional(),
  id: vine.any().optional(),
  status: vine.string().trim().optional(),
})

// task.complete —— instanceComplete：team_id + instance_id（early_* 为提前完成二次确认透传）
export const taskCompleteSchema = vine.object({
  team_id: strictPosInt,
  instance_id: vine.any().optional(),
  id: vine.any().optional(),
  early_confirm: vine.boolean().optional(),
  early_reason: vine.string().trim().optional(),
})

// task.restart —— instanceRestart：team_id + instance_id
export const taskRestartSchema = vine.object({
  team_id: strictPosInt,
  instance_id: vine.any().optional(),
  id: vine.any().optional(),
})

// task.today —— today：team_id 可缺省（resolveTeams）+ date
export const taskTodaySchema = vine.object({
  team_id: vine.any().optional(),
  date: vine.string().trim().optional(),
})

// task.detail —— detail：team_id + instance_id
export const taskDetailSchema = vine.object({
  team_id: strictPosInt,
  instance_id: vine.any().optional(),
  id: vine.any().optional(),
})

// task.comment.add —— commentAdd：team_id + instance_id + content/reply_to/images
export const taskCommentAddSchema = vine.object({
  team_id: strictPosInt,
  instance_id: vine.any().optional(),
  id: vine.any().optional(),
  content: vine.string().trim().optional(),
  reply_to: vine.any().optional(),
  images: vine.array(vine.any()).optional(),
})

// task.comment.list —— commentList：team_id + instance_id
export const taskCommentListSchema = vine.object({
  team_id: strictPosInt,
  instance_id: vine.any().optional(),
  id: vine.any().optional(),
})

// task.escalate.list —— escalateList：team_id
export const taskEscalateListSchema = vine.object({ team_id: strictPosInt })

// task.stats —— stats：team_id + date
export const taskStatsSchema = vine.object({
  team_id: strictPosInt,
  date: vine.string().trim().optional(),
})

// task.batchClose —— batchClose：team_id + instance_ids（1..100）+ note?
export const batchCloseSchema = vine.object({
  team_id: strictPosInt,
  instance_ids: vine.array(strictPosInt).minLength(1).maxLength(100),
  note: vine.string().trim().maxLength(200).optional(),
})
export const batchCloseMessages = {
  ...teamIdMessages,
  'instance_ids.required': '缺少任务实例 ID 列表 instance_ids',
  'instance_ids.array': 'instance_ids 必须是数组',
  'instance_ids.minLength': '至少选择 1 条任务',
  'instance_ids.maxLength': '单次最多关闭 100 条任务',
  'note.maxLength': '关闭原因最长 200 字',
} as const

export const TASKS_ACTIONS = {
  'task.assignee.add': memberUserSchema,
  'task.assignee.remove': memberUserSchema,
  'task.batchClose': batchCloseSchema,
  'task.comment.add': taskCommentAddSchema,
  'task.comment.list': taskCommentListSchema,
  'task.complete': taskCompleteSchema,
  'task.create': taskCreateSchema,
  'task.delete': submitTaskSchema,
  'task.detail': taskDetailSchema,
  'task.escalate.handle': escalateHandleSchema,
  'task.escalate.list': taskEscalateListSchema,
  'task.list': taskListSchema,
  'task.list.create': taskListCreateSchema,
  'task.list.customField.upsert': taskCustomFieldUpsertSchema,
  'task.list.delete': taskListDeleteSchema,
  'task.list.list': taskListListSchema,
  'task.list.tasks': taskListTasksSchema,
  'task.list.update': taskListUpdateSchema,
  'task.manualVerify': manualVerifySchema,
  'task.restart': taskRestartSchema,
  'task.stats': taskStatsSchema,
  'task.submit': submitTaskSchema,
  'task.template.disable': tplDisableSchema,
  'task.template.list': taskTemplateListSchema,
  'task.template.upsert': taskTemplateUpsertSchema,
  'task.today': taskTodaySchema,
  'task.update': taskUpdateSchema,
} as const
