// database/factories/ai_messages_factory.ts — AI 消息 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：无（全列可空）
//
// conversation_id **无物理外键**（高危关系，由 seeder merge 注入）；team_id 可空 = 全局归并会话。
// role 枚举 ai_message_role：user / assistant（canon.d/data.enums.yaml:12-18）。
// 一次 ask 固定写 **2 条**（AiController.ts:467-484）：
//   ① user      —— content = 提问原文，entities = **null**
//   ② assistant —— content = 模型回答，entities = **JSON 字符串**（无实体时也是 null）
// entities 是 text 列，统一存 JSON 串（数组形态，元素为识别出的实体）。
//
// ⚠️ content 落库列是 **varchar(255)**（migration `table.string('content')` 未给长度）——
//   造数文本必须 ≤255 字符，否则真实链路会溢出。
import AiMessages from '../../app/models/AiMessages.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/** 用户提问（≤255 字符） */
const USER_CONTENTS = [
  '冷藏柜还有多少牛奶？',
  '本月耗材总共花了多少钱？',
  '哪些物品下周会过期？',
  '帮我看看货架A还剩多少空间。',
  '最近一周新入库了哪些东西？',
  '咖啡豆还剩多少库存，够用几天？',
  '清洁用品是不是该补货了？',
  '这个月报废了多少东西，主要原因是什么？',
  '临期物品有哪些，建议怎么处理？',
  '帮我生成本周的采购清单。',
]

/** 助手回答（≤255 字符） */
const ASSISTANT_CONTENTS = [
  '当前库存中「巴氏鲜牛奶」共 12 盒，其中 4 盒将在 3 天后过期，建议优先使用。',
  '本月耗材支出 2,486 元，较上月上升约 12%，主要来自一次性纸杯与清洁剂的补货。',
  '未来 7 天内有 5 项物品到期：全麦面包 3 袋、鲜牛奶 4 盒、酸奶 6 杯，建议尽快促销或内部消化。',
  '货架A当前占用率约 68%，仍有余量；建议把周转率低的包装材料移到储物间。',
  '近一周共入库 23 项，其中食材 15 项、耗材 8 项，均已登记批次与保质期。',
  '咖啡豆剩余 2.4kg，按当前日均消耗 0.2kg 计算，约可用 12 天，建议本周内补货。',
  '清洁剂与垃圾袋已低于安全库存，建议各补 10 件，避免断货影响日常清洁。',
  '本月报废 7 项，合计约 320 元，主要原因是临期未及时处理与一次冷链断电。',
  '临期物品共 5 项，建议优先使用或做员工内购，避免过期造成浪费。',
  '已按近 30 天消耗速度生成采购清单，共 8 项，预计采购金额约 1,150 元。',
]

/** 识别出的实体（assistant 消息的 entities，数组形态落 JSON 串）；
 *  物品域实体类型词表＝item / purpose / location，purpose name 取全局用途池词 */
const ENTITY_POOL = [
  { type: 'item', name: '巴氏鲜牛奶', qty: 12, unit: '盒' },
  { type: 'item', name: '全麦面包', qty: 3, unit: '袋' },
  { type: 'purpose', name: '收银' },
  { type: 'location', name: '冷藏柜' },
  { type: 'location', name: '货架A' },
  { type: 'purpose', name: '维修' },
]

export const AiMessagesFactory = factory.define(AiMessages, () => {
  return {
    // —— 外键（全部 nullable：按全队裁决填 null，由 seeder merge 注入真实 ID）——
    conversation_id: null, // nullable；**无物理外键**，由 seeder merge 注入
    team_id: null,        // nullable；由 seeder merge 注入（不注入即 = 全局归并会话）
    user_id: null,         // nullable；由 seeder merge 注入
    // —— 业务列 ——
    role: 'user',
    content: faker.helpers.arrayElement(USER_CONTENTS),
    entities: null,        // user 消息的 entities 恒为 null（AiController.ts:473）
    // —— nullable ——
    created_at: east8(-faker.number.int({ min: 0, max: 14 * 24 * 60 * 60 * 1000 })),
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('user', (row) => {
    row.role = 'user'
    row.content = faker.helpers.arrayElement(USER_CONTENTS)
    row.entities = null
  })
  .state('assistant', (row) => {
    row.role = 'assistant'
    row.content = faker.helpers.arrayElement(ASSISTANT_CONTENTS)
    // 多数轮次带实体，偶尔为空（无实体时 AiController 写 null，:465）
    row.entities = faker.helpers.maybe(
      () => JSON.stringify(faker.helpers.arrayElements(ENTITY_POOL, { min: 1, max: 3 })),
      { probability: 0.8 },
    ) ?? null
  })
  .state('global', (row) => {
    // 全局归并会话：不带店铺上下文
    row.team_id = null
  })
  .build()
