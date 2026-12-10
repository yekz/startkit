// tests/ai_conversation_transformer.spec.ts — ai 域会话两腿的出网契约验收（批 L-50 ③ 接线第五片）
//
// 被测（app/transformers/base.ts 硬约束 3「配套测试断言字段集合」）：
//   1. 三枚键集合各由白名单单源决定：list 行 4 枚／detail 档 3 枚／messages 行 5 枚；
//      取材对象多带的列（`team_id`／`user_id`／消息 `id`／`conversation_id` 列）一律不出网。
//   2. 值语义＝接线前逐字相同：除 `conversation_id`←`id` 的别名与标题空位兜底外全部原样透传，
//      无 Number 强转、无 String() 归一；`content` 的可空位须保持 null。
//   3. 消息行的 `entities`／`blocks` 是调用方解析与派生后的列，本层逐引用透出且**不裁行内键**。
//   4. 标题兜底条件是 `||` 不是 `??`＝空串标题同样落兜底（照接线前两腿写法）。
//   5. 生成器侧红线：两枚 ai 出参必须引用 DTO 符号，禁回退内联形状。
//   6. 接线腿红线：AiController.ts 两条读腿各调用对应 Transformer，禁再手拼键。
//   7. 编译期对账：`ai_conversations` 模型行必须满足本层取材形态 `AiConversationRowSrc`。
//
// 【为什么本档没有真实 HTTP 腿】
//   `ai.conversationList`／`ai.conversationDetail` 的 action 面已由 MP 权威契约层
//   `tests/miniprogram/coverage-ai.test.js` 钉住（该轨经新后端桥进程内直调同一枚 handler）。
//   本档若再走 `api(token,'ai.conversation…')` 即给同一枚 action 面在第二轨插腿，会把
//   「跨轨双钉 174（上限只降不升）」顶成 176——`docs/testing/跨轨双钉对账单.md` 在册的出路只有两条
//   （写清理由并老板批准上调上限，或把新用例只写在一轨）。本批取后者：**线级键名册断言加在
//   MP 轨那两枚既有 stest 内**（该轨过去只断言「含本人会话／含提问消息」，键集合本身无断言），
//   Japa 轨负责投影层单测与两条静态红线。两档合起来＝改投影必红、改接线必红。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type AiConversations from '../app/models/AiConversations.js'
import {
  AiConversationDetailTransformer,
  AiMessageRowTransformer,
  AiConversationRowTransformer,
  type AiConversationDetailSrc,
  type AiConversationRowSrc,
  type AiMessageRowSrc,
} from '../app/transformers/ai-conversation.js'

let _seq = 0
const uniq = () => `${Date.now().toString(36)}${(_seq++).toString(36)}`

/** `ai.conversationList` 行白名单（4 枚） */
const CONV_KEYS: ReadonlySet<string> = new Set(['conversation_id', 'title', 'created_at', 'updated_at'])

/** `ai.conversationDetail` 档面白名单（3 枚） */
const DETAIL_KEYS: ReadonlySet<string> = new Set(['conversation_id', 'title', 'messages'])

/** `ai.conversationDetail` 的 `messages` 行白名单（5 枚） */
const MSG_KEYS: ReadonlySet<string> = new Set(['role', 'content', 'entities', 'blocks', 'created_at'])

/**
 * 本档自造的标题与提问＝测试 seed 数据，不是产品文案。
 * 按 `docs/方案/-中文文案断言-分域分拣表.md` §5.30 批 2 C 类的姿势留本文件内具名常量：
 * 断言被比较侧内联中文面值会被 `tests/test_assert_copy_triage.py` 的 ⑩ `label其他` 桶判成
 * 「spec 新抄产品文案」（顶破该桶只降不升的棘轮）⇒正解是具名常量，不是把它塞进 `error-copy.ts`。
 */
const SEED_TITLE = `接线会话-${uniq()}`
const SEED_QUESTION = '库存有哪些'

/** 构造一条 `ai_conversations` 形态的取材对象（含两枚本层不该出网的归属列） */
function convRow(overrides: Record<string, unknown> = {}): AiConversationRowSrc & Record<string, unknown> {
  return {
    id: 10001,
    title: SEED_TITLE,
    created_at: '2026-10-20 09:00:00',
    updated_at: '2026-10-20 09:05:00',
    team_id: 3,
    user_id: 6,
    ...overrides,
  }
}

/** 构造一条消息行取材对象（`entities`／`blocks` 已是调用方解析与派生后的产物） */
function msgRow(overrides: Record<string, unknown> = {}): AiMessageRowSrc & Record<string, unknown> {
  return {
    role: 'user',
    content: SEED_QUESTION,
    entities: { items: ['可乐'] },
    blocks: [],
    created_at: '2026-10-20 09:00:00',
    id: 10101,
    conversation_id: 10001,
    team_id: 3,
    user_id: 6,
    ...overrides,
  }
}

// ── 1：三枚键名册（纯单测）────────────────────────────────
test('list 行键集合＝4 枚白名单，归属列 team_id／user_id 一律不出网', () => {
  const dto = AiConversationRowTransformer.item(convRow())
  assert.deepEqual(new Set(Object.keys(dto)), CONV_KEYS)
  assert.equal(dto.conversation_id, 10001, 'conversation_id 是模型 id 的出网别名')
  assert.equal(typeof dto.conversation_id, 'number', '别名须保持 number（端上与 MP 轨按 id 比对）')
  assert.equal(dto.title, SEED_TITLE)
})

test('detail 档键集合＝3 枚白名单，messages 逐引用透出不重排', () => {
  const messages = [AiMessageRowTransformer.item(msgRow())]
  const src: AiConversationDetailSrc = { conversation_id: 10001, title: SEED_TITLE, messages }
  const dto = AiConversationDetailTransformer.item(src)
  assert.deepEqual(new Set(Object.keys(dto)), DETAIL_KEYS)
  assert.equal(dto.messages, messages, '已投影的消息行须逐引用透出（禁深拷贝或再裁）')
})

test('messages 行键集合＝5 枚白名单，模型主键与归属列不出网', () => {
  const dto = AiMessageRowTransformer.item(msgRow())
  assert.deepEqual(new Set(Object.keys(dto)), MSG_KEYS)
})

test('entities／blocks 是调用方注入的派生列，本层逐引用透出且不裁行内键', () => {
  const entities = { items: [{ code: 'a', extra: 1 }] }
  const blocks = [{ type: 'text', runs: [{ text: 'x' }] }]
  const dto = AiMessageRowTransformer.item(msgRow({ role: 'assistant', entities, blocks }))
  assert.equal(dto.entities, entities, 'entities 须是解析后的引用（本层禁 JSON.parse）')
  assert.equal(dto.blocks, blocks, 'blocks 须是派生后的引用（本层禁 answerToBlocks）')
})

test('可空位保持 null：消息 content 与 entities 禁被强转成空串', () => {
  const dto = AiMessageRowTransformer.item(msgRow({ content: null, entities: null }))
  assert.equal(dto.content, null, 'content 列 canon 可空，强转＝把空值涂成空串冒充有值')
  assert.equal(dto.entities, null)
})

test('标题兜底用 ||：空串与缺失都落兜底，非空照原值', () => {
  assert.notEqual(AiConversationRowTransformer.item(convRow({ title: '' })).title, '', '空串标题须落兜底')
  assert.notEqual(AiConversationDetailTransformer.item({ conversation_id: 1, title: '', messages: [] }).title, '')
  assert.equal(AiConversationDetailTransformer.item({ conversation_id: 1, title: SEED_TITLE, messages: [] }).title, SEED_TITLE)
})

test('collection 顺序保留、逐行同构', () => {
  const rows = [convRow({ id: 1 }), convRow({ id: 2 }), convRow({ id: 3 })]
  const list = AiConversationRowTransformer.collection(rows)
  assert.deepEqual(list.map((r) => r.conversation_id), [1, 2, 3])
  assert.deepEqual(new Set(Object.keys(list[1]!)), CONV_KEYS)
  const msgs = AiMessageRowTransformer.collection([msgRow({ role: 'user' }), msgRow({ role: 'assistant' })])
  // 按位点名断言，禁把两枚角色值写成一枚数组——那等于复制 canon 枚举 `ai_message_role`
  // 的全值集，会被 `tests/test_structural_governance.py` 的 G-2 判红（该判据要求消费
  // canon-enums 生成物的 VALUES）。本条只需验顺序保留，按位断已足。
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0]!.role, 'user', 'collection 须保留入参顺序（第 0 位）')
  assert.equal(msgs[1]!.role, 'assistant', 'collection 须保留入参顺序（第 1 位）')
  assert.deepEqual(new Set(Object.keys(msgs[0]!)), MSG_KEYS)
})

test('模型行满足 list 腿取材形态（列改名或类型收窄即编译期红）', () => {
  const fromModel: (m: AiConversations) => AiConversationRowSrc = (m) => m
  assert.equal(typeof fromModel, 'function')
})

// ── 2：接线腿与生成器红线（静态单测）──────────────────────
test('生成器两枚 ai 出参引用 DTO 符号，禁回退内联形状', async () => {
  const src = await readFile(new URL('../scripts/gen_action_types.ts', import.meta.url), 'utf8')
  const listLine = src.split('\n').find((l) => l.includes(`'ai.conversationList':`)) ?? ''
  const detailLine = src.split('\n').find((l) => l.includes(`'ai.conversationDetail':`)) ?? ''
  assert.ok(listLine.includes('AiConversationRowDTO'), `ai.conversationList 出参须引用 AiConversationRowDTO: ${listLine}`)
  assert.ok(!/conversation_id:\s*number/.test(listLine), `ai.conversationList 禁把标量键内联回生成器: ${listLine}`)
  assert.ok(detailLine.includes('AiConversationDetailDTO'), `ai.conversationDetail 出参须引用 AiConversationDetailDTO: ${detailLine}`)
  assert.ok(!/role:\s*string/.test(detailLine), `ai.conversationDetail 禁把消息行内联回生成器: ${detailLine}`)
})

test('控制器两条读腿各调用对应 Transformer（禁再手拼键）', async () => {
  const src = await readFile(new URL('../app/controllers/AiController.ts', import.meta.url), 'utf8')
  for (const tf of ['AiConversationRowTransformer', 'AiMessageRowTransformer', 'AiConversationDetailTransformer']) {
    assert.ok(src.includes(`${tf}.`), `${tf} 必须被 AiController 消费（未消费＝③ 接线判据失效）`)
  }
  assert.ok(!/conversations:\s*list\.map\(/.test(src), 'ai.conversationList 禁回到手拼投影')
  assert.ok(!/messages:\s*sliced\.map\(/.test(src), 'ai.conversationDetail 的 messages 禁回到手拼投影')
  assert.ok(!/title:\s*conv\.title\s*\|\|/.test(src), '标题兜底文案单源＝transformers/ai-conversation.ts，禁在控制器再抄一份')
})

test('投影层零副作用（base.ts 约束①②：禁 import 模型／服务、禁 ...rest 展开）', async () => {
  const raw = await readFile(new URL('../app/transformers/ai-conversation.ts', import.meta.url), 'utf8')
  // 注释里会写「禁 `...rest`」这枚字样，故判据只看代码行（整行为 `//` 注释或 JSDoc 续行的先剔除）
  const code = raw.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  assert.ok(!/\.\.\.[A-Za-z_$]/.test(code), '白名单须逐枚显式声明，禁 ...rest 展开')
  assert.ok(!/from '\.\.\/(models|services)\//.test(code), '投影层禁 import 模型或服务层（发查询即破纯函数约束）')
})
