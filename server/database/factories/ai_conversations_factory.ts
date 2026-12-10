// database/factories/ai_conversations_factory.ts — AI 会话 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：user_id
//
// team_id 可空：**null = 全局 AI 对话模式**（canon.d/data.collections.yaml；空串不承载该语义）。
// title 口径（AiController.ts:447,457）：取**首条提问的前 24 个字** `question.slice(0, 24)`，
//   不是随机句子——造数应是可读的中文短问句且 ≤24 字。
// 会话归属按 (id, user_id) 定位（AiController.ts:432-438）；
//   对话时若传入的 conversation_id 不存在或 team_id 不符，会**新建**会话（:440-452）。
// 删除会话会级联删其下 ai_messages（:629-630）。
import AiConversations from '../../app/models/AiConversations.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/** 会话标题池：真实提问句式，全部 ≤24 字（对齐 question.slice(0,24)） */
const TITLES = [
  '冷藏柜还有多少牛奶',
  '本月耗材花了多少钱',
  '哪些物品下周过期',
  '帮我看看货架A的空间',
  '最近一周入库了什么',
  '盘点差异怎么产生的',
  '咖啡豆还剩多少库存',
  '清洁用品需要补货吗',
  '这个月报废了多少东西',
  '临期物品该怎么处理',
  '各团队库存对比一下',
  '帮我生成本周采购清单',
]

export const AiConversationsFactory = factory.define(AiConversations, () => {
  const now = east8(-faker.number.int({ min: 0, max: 14 * 24 * 60 * 60 * 1000 }))
  return {
    // —— NOT NULL（占位 0，由 seeder merge 注入）——
    user_id: 0,        // NOT NULL 占位；由 seeder merge 注入（归属用户）
    // —— nullable 外键（按全队裁决填 null）——
    team_id: null,    // nullable；由 seeder merge 注入（不注入即 = 全局对话模式）
    // —— 业务列 ——
    title: faker.helpers.arrayElement(TITLES),
    // —— nullable ——
    created_at: now,
    updated_at: now,   // 每轮对话都会刷新（AiController.ts:442）
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('global', (row) => {
    // 全局 AI 对话模式：不带店铺上下文
    row.team_id = null
  })
  .build()
