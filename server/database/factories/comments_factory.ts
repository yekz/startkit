// database/factories/comments_factory.ts — 评论（多态）factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：team_id / user_id
//
// 多态关联：module_type + module_id（**不是** commentable_type / commentable_id）。
//   四个取值与 morphMap 一一对应（Comments.ts:48，canon.d/data.collections.yaml:1717-1722）：
//     task    → task_instances（TaskService.ts:1126-1134）
//     leave   → leaves        （LeaveService.ts:1315-1323）
//     expense → expenses      （ExpensesController.ts:383-391）
//     swap    → shift_swaps   （ScheduleShiftService.ts:1339-1347）
//
// ⚠️ reply_to **只有 task 域会写**（TaskService.ts:1132 `replyTo ? String(replyTo) : null`）；
//   leave / expense / swap 三域在代码里恒传 null —— 只有 task 评论应带 reply_to。
// ⚠️ content 落库列是 varchar(255)（migration `table.string('content')` 未给长度），
//   但服务端 slice(500)（LeaveService:1306）/ slice(1000)（TaskService:1131）——
//   造数文本必须 ≤255 字符，否则真实链路会溢出。
// 评论权限：仅「申请人本人」或「该单审批人」可评（LeaveService:1311-1313 / ExpensesController:379-381）。
import Comments from '../../app/models/Comments.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/** 任务评论（module_type='task'，唯一会写 reply_to 的域）——全部 ≤255 字符 */
const TASK_CONTENTS = [
  '冷藏柜温度已复核，18:00 记录正常',
  '货架 B 层补货完成，缺的 2 箱还没到货',
  '今日闭店检查已做，门窗电源都已确认',
  '地面油污已清理，已放置防滑警示牌',
  '保质期标签重新打印并粘贴完毕',
  '这个任务我明天早班继续跟进',
  '任务量有点大，申请加一个人手帮忙',
  '已完成，拍照留档在群里了',
]

/** 请假评论（module_type='leave'） */
const LEAVE_CONTENTS = [
  '已与本人确认，年假余额充足，同意',
  '这段时间店里人手紧张，能否改到下周一',
  '请补充说明一下具体事由',
  '已安排同事顶班，不影响营业',
  '病假请补一下医院证明',
  '同意，休假期间注意安全',
]

/** 报销评论（module_type='expense'） */
const EXPENSE_CONTENTS = [
  '发票已核验，金额与单据一致',
  '请补充超市小票照片',
  '这笔属于个人消费，不予报销',
  '金额偏高，请说明采购明细',
  '已核对银行流水，可以走账',
  '同意报销，本周内打款',
]

/** 换班评论（module_type='swap'） */
const SWAP_CONTENTS = [
  '双方已沟通，同意换班',
  '换班后早班连续三天，确认没问题吗',
  '同意，记得在系统里确认班次',
  '我这周已有安排，这次换不了',
  '已和店长报备过，可以换',
  '换班当天请提前 15 分钟到岗交接',
]

export const CommentsFactory = factory.define(Comments, () => {
  return {
    // —— NOT NULL（factory 必须填）——
    team_id: 0,      // 占位；由 seeder merge 注入
    user_id: 0,       // 占位；由 seeder merge 注入
    // —— 多态关联 ——
    module_type: 'task',   // morph_map：task / leave / expense / swap
    module_id: undefined,          // 占位；由 seeder merge 注入（与 module_type 配对指向对应表）
    // —— nullable ——
    content: faker.helpers.arrayElement(TASK_CONTENTS),
    reply_to: undefined,        // 仅 task 域写（TaskService.ts:1132）；其余三域恒 null
    created_at: east8(-faker.number.int({ min: 0, max: 14 * 24 * 60 * 60 * 1000 })),
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  // 四个多态域：切换 module_type 的同时换成该域的真实话术池
  .state('onTask', (row) => {
    row.module_type = 'task'
    row.content = faker.helpers.arrayElement(TASK_CONTENTS)
  })
  .state('onLeave', (row) => {
    row.module_type = 'leave'
    row.content = faker.helpers.arrayElement(LEAVE_CONTENTS)
    row.reply_to = null
  })
  .state('onExpense', (row) => {
    row.module_type = 'expense'
    row.content = faker.helpers.arrayElement(EXPENSE_CONTENTS)
    row.reply_to = null
  })
  .state('onSwap', (row) => {
    row.module_type = 'swap'
    row.content = faker.helpers.arrayElement(SWAP_CONTENTS)
    row.reply_to = null
  })
  // 回复态：仅 task 域允许（reply_to 存目标评论 id 的**字符串**形式）
  .state('withReply', (row) => {
    row.module_type = 'task'
    row.content = faker.helpers.arrayElement(TASK_CONTENTS)
    row.reply_to = String(faker.number.int({ min: 1, max: 5000 }))
  })
  .build()
