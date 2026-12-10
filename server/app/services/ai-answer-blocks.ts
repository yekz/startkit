// ai-answer-blocks.ts — AI 回答的「markdown → 受限块树」服务端派生
//
// 为什么在服务端做：AI 回答带轻 markdown（`- **线上**：…`、有序列表、表格、代码块），
// 小程序端**无解析器也不该有**——解析是服务端职责，前端只做两层 wx:for 渲染。
// 复用 lib/markdown.parseMarkdown（同一 SSOT）→ 块结构天然与 components/s-md-view 对齐。
//
// 可点 run `{t:'ref', ref_type, ref_id}`。服务端在**块树的行内层**做实体匹配，
// 避免前端纯文本 indexOf 在实体名落在 `**加粗**` 里时匹配不到。
import { parseMarkdown, type MdBlock, type MdRun } from './lib/markdown.js'

/** 行内可点实体 run（s-md-view 渲染成主题色可点文本，tap → reftap 事件带 type/id） */
export interface AiRefRun {
  t: 'ref'
  text: string
  ref_type: string
  ref_id: string
}

/** AI 回答的行内 run = Markdown 行内 run 并集 + ref */
export type AiRun = MdRun | AiRefRun

/** AI 回答的块 = Markdown 块（runs/head/rows 换成本文件的并集 run） */
export type AiBlock = Omit<MdBlock, 'runs' | 'head' | 'rows'> & {
  runs?: AiRun[]
  head?: AiRun[]
  rows?: AiRun[][]
}

/** 实体：ai-shared.collectEntities 出参形态（id 跨店聚合时为 `teamId::id`） */
export interface AiEntity {
  type: string
  id: string
  name: string
}

/**
 * 单段文本 → runs：按实体名切分，命中处出 ref。
 *
  * 匹配口径：
  *   · 遍历**全部出现位置**（同名实体的每一处都要可点）；
 *   · 同起点取最长匹配（实体名互为前缀时不切碎，如「牛奶」vs「纯牛奶」）；
 *   · 去重叠（左优先），保证输出 run 序列严格覆盖原文且不重不漏。
 */
function splitText(text: string, entities: AiEntity[]): AiRun[] {
  const hits: Array<{ idx: number; len: number; e: AiEntity }> = []
  for (const e of entities) {
    let from = 0
    for (;;) {
      const idx = text.indexOf(e.name, from)
      if (idx < 0) break
      hits.push({ idx, len: e.name.length, e })
      from = idx + e.name.length
    }
  }
  if (!hits.length) return [{ t: 'text', text }]
  hits.sort((a, b) => a.idx - b.idx || b.len - a.len)

  const out: AiRun[] = []
  let pos = 0
  for (const h of hits) {
    if (h.idx < pos) continue // 与已选区间重叠（左优先）
    if (h.idx > pos) out.push({ t: 'text', text: text.slice(pos, h.idx) })
    out.push({ t: 'ref', text: h.e.name, ref_type: h.e.type, ref_id: h.e.id })
    pos = h.idx + h.len
  }
  if (pos < text.length) out.push({ t: 'text', text: text.slice(pos) })
  return out
}

/** 行内 runs → 注入实体 ref。只切文本类 run（text/b/i）；link/img/code 原样保留
 *  （链接已有自己的 href 语义，代码块内的名字不是实体引用）。 */
function injectRuns(runs: MdRun[] | undefined, entities: AiEntity[]): AiRun[] | undefined {
  if (!runs || !runs.length) return runs as AiRun[] | undefined
  const out: AiRun[] = []
  for (const r of runs) {
    if ((r.t === 'text' || r.t === 'b' || r.t === 'i') && r.text) {
      for (const piece of splitText(r.text, entities)) out.push(piece)
    } else {
      out.push(r)
    }
  }
  return out
}

/**
 * AI 回答 markdown → 受限块树（含实体行内可点 run）。
 *
 * @param answer AI 回答原文（可能含轻 markdown）
 * @param entities 本次回答的实体集（ai-shared.collectEntities 出参）；空集则纯解析、零注入
 */
export function answerToBlocks(answer: string, entities?: AiEntity[] | null): AiBlock[] {
  const { blocks } = parseMarkdown(answer || '')
  const list = (entities || []).filter((e) => e && typeof e.name === 'string' && e.name)
  if (!list.length) return blocks as AiBlock[]
  return blocks.map((b) => {
    const out: AiBlock = { ...b }
    if (b.runs) out.runs = injectRuns(b.runs, list)
    if (b.head) out.head = injectRuns(b.head, list)
    if (b.rows) out.rows = b.rows.map((row) => injectRuns(row, list) || [])
    return out
  })
}
