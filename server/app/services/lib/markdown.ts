// lib/markdown.ts — 平台通用 markdown → 块树解析（原 kb-markdown.ts，平台化时迁出）
//
// 职责：把 markdown 正文解析为「两层受限节点树」，供渲染层零解析直接下发：
//   blocks  — 两层扁平化的顶层块（块级 × 行内 runs），微信 WXML 两层 wx:for 即可渲染（不支持递归模板）；
//             仅白名单节点出参，raw HTML 直接丢弃（安全边界）。
//   outline — heading 目录树 [{level,text,anchor,pos}]，anchor=blk-{块序} 供 scroll-into-view。
//   chunks  — 检索切片（~chunkSize 字按 heading 边界二分；图片块不计入正文）。
//
// 解析器：marked lexer（纯 token 解析，零渲染依赖）。
import { marked, type Tokens } from 'marked'

// ── 出参契约 ──

/** 行内 run：一段带样式的内联文本（或行内图片） */
export interface MdRun {
  t: 'text' | 'b' | 'i' | 'code' | 'link' | 'img'
  text?: string
  href?: string
}

/** 块级节点：两层扁平化的顶层块 */
export interface MdBlock {
  t: 'h1' | 'h2' | 'p' | 'li' | 'img' | 'table' | 'code' | 'quote'
  /** heading 层级（h1/h2）或列表嵌套深度（li，1 起） */
  level?: number
  /** 文本类块的行内 runs */
  runs?: MdRun[]
  /** 图片块（t=img） */
  src?: string
  alt?: string
  /** 表格（t=table）：表头拍平 runs + 数据行（每行拍平为一条 runs，WXML 一行一渲染） */
  head?: MdRun[]
  rows?: MdRun[][]
  /** 代码块（t=code）纯文本 */
  text?: string
  /** heading 块锚点（blk-{pos}），与 outline.pos 对齐 */
  anchor?: string
}

/** 目录节点 */
export interface OutlineNode {
  level: number
  text: string
  anchor: string
  /** blocks 中的块序（scroll-into-view 目标） */
  pos: number
}

/** 检索切片草稿 */
export interface ChunkDraft {
  position: number
  heading_path: string
  content: string
}

// ── 安全白名单 ──

/** link href 只放行 http/https/相对路径（禁 javascript:/data:/vbscript: 等协议注入） */
function safeHref(href: string | undefined): string | null {
  if (!href) return null
  const h = href.trim()
  if (!h) return null
  const lower = h.toLowerCase()
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) return null
  if (/^(https?:)?\/\//i.test(h)) return h
  if (h.startsWith('/')) return h
  if (h.startsWith('#')) return h
  // 纯相对路径（./xxx、xxx/yyy）
  if (!h.includes(':')) return h
  return null
}

/** 图片 src 只放行站内 /uploads/ 前缀（导入管线负责把外链转存进 uploads 后再解析） */
function safeSrc(src: string | undefined): string | null {
  if (!src) return null
  const s = src.trim()
  if (s.startsWith('/uploads/')) return s
  return null
}

// ── 行内 token → runs ──

/** marked 行内 Token 的最小视图面：本文件只读 type/text/href/tokens（Token 联合面大，含 Generic 兜底形态） */
interface InlineToken {
  type?: string
  text?: string
  href?: string
  tokens?: InlineToken[]
}

/** ListItem.tokens 子元素视图面（list/space/段落等混合形态，只读 type/text/tokens） */
interface ListItemChildToken {
  type?: string
  text?: string
  tokens?: InlineToken[]
}

function inlineRuns(tokens: InlineToken[] | undefined): MdRun[] {
  const runs: MdRun[] = []
  for (const tok of tokens || []) {
    switch (tok.type) {
      case 'text':
      case 'escape': {
        // text token 可能携带内层 tokens（marked 对含样式的 text 会二次拆分）
        if (tok.tokens?.length) runs.push(...inlineRuns(tok.tokens))
        else if (tok.text) runs.push({ t: 'text', text: tok.text })
        break
      }
      case 'strong':
        runs.push({ t: 'b', text: rawText(tok.tokens) })
        break
      case 'em':
        runs.push({ t: 'i', text: rawText(tok.tokens) })
        break
      case 'codespan':
        runs.push({ t: 'code', text: tok.text })
        break
      case 'link': {
        const href = safeHref(tok.href)
        if (href) runs.push({ t: 'link', text: rawText(tok.tokens) || href, href })
        else runs.push({ t: 'text', text: rawText(tok.tokens) })
        break
      }
      case 'image': {
        const src = safeSrc(tok.href)
        if (src) runs.push({ t: 'img', text: tok.text || '', href: src })
        break
      }
      case 'br':
        runs.push({ t: 'text', text: '\n' })
        break
      case 'html':
        // raw HTML：安全边界，直接丢弃
        break
      case 'del':
        runs.push({ t: 'text', text: rawText(tok.tokens) })
        break
      default:
        if (tok.tokens?.length) runs.push(...inlineRuns(tok.tokens))
        else if (typeof tok.text === 'string') runs.push({ t: 'text', text: tok.text })
    }
  }
  return runs
}

/** 取内联 token 序列的纯文本（strong/em/link 等直接拍平） */
function rawText(tokens: InlineToken[] | undefined): string {
  if (!tokens?.length) return ''
  return inlineRuns(tokens)
    .map((r) => r.text ?? '')
    .join('')
}

/** 表格 cell → runs（内联样式保留） */
function cellRuns(cell: Tokens.TableCell): MdRun[] {
  return inlineRuns(cell.tokens)
}

// ── 列表递归拍平（WXML 无递归模板，嵌套列表 → level 属性） ──

function flattenListItems(list: Tokens.List, level: number, blocks: MdBlock[]) {
  for (const item of list.items) {
    // item.tokens：首个 text/paragraph + 可能嵌套的子 list
    for (const child of item.tokens || []) {
      if ((child as ListItemChildToken).type === 'list') {
        flattenListItems(child as Tokens.List, level + 1, blocks)
      } else if ((child as ListItemChildToken).type === 'space') {
        continue
      } else {
        const runs = inlineRuns((child as ListItemChildToken).tokens || [{ type: 'text', text: (child as ListItemChildToken).text }])
        // 任务勾选框语义并入文本前缀
        const prefix = item.task ? (item.checked ? '[x] ' : '[ ] ') : ''
        blocks.push({ t: 'li', level, runs: prefix ? [{ t: 'text', text: prefix }, ...runs] : runs })
      }
    }
  }
}

// ── 切片 ──

interface ChunkAcc {
  headingPath: string
  parts: string[]
  len: number
}

/** 块 → 纯文本（切片正文；img 块返回空=不计入） */
function blockText(b: MdBlock): string {
  switch (b.t) {
    case 'p':
    case 'li':
    case 'quote':
      return (b.runs || []).map((r) => (r.t === 'img' ? '' : r.text ?? '')).join('')
    case 'code':
      return b.text ?? ''
    case 'table': {
      // 表格序列化为竖线行（可读）；head=表头单行 runs，rows=每行一条 runs
      const runText = (runs?: MdRun[]) => (runs || []).map((r) => (r.t === 'img' ? '' : r.text ?? '')).join('')
      const head = runText(b.head)
      const rows = (b.rows || []).map((row) => runText(row))
      return [head, ...rows].join('\n')
    }
    case 'img':
    case 'h1':
    case 'h2':
    default:
      return ''
  }
}

function closeChunk(acc: ChunkAcc | null, out: ChunkDraft[]): void {
  if (!acc || !acc.parts.length) return
  const content = acc.parts.join('\n').trim()
  if (content) out.push({ position: out.length, heading_path: acc.headingPath, content })
}

/**
 * 解析 markdown → { blocks, outline, chunks }。
 * @param md markdown 正文
 * @param chunkSize 切片字数上限
 */
export function parseMarkdown(md: string, chunkSize = 500): { blocks: MdBlock[]; outline: OutlineNode[]; chunks: ChunkDraft[] } {
  const tokens = marked.lexer(md || '')
  const blocks: MdBlock[] = []
  const outline: OutlineNode[] = []
  const chunks: ChunkDraft[] = []
  let acc: ChunkAcc | null = null

  /** 关闭当前切片；超限的尾段由 flushSplit 二分 */
  const flush = () => {
    closeChunk(acc, chunks)
    acc = null
  }

  const appendText = (text: string, headingPath: string) => {
    const t = text.trim()
    if (!t) return
    if (!acc || acc.headingPath !== headingPath) {
      flush()
      acc = { headingPath, parts: [], len: 0 }
    }
    // 单段超限 → 二分切多片；未超限则累积
    if ((acc as ChunkAcc).len + t.length > chunkSize && (acc as ChunkAcc).parts.length) {
      flush()
      acc = { headingPath, parts: [], len: 0 }
    }
    if (t.length > chunkSize) {
      // 段内二分（保内容完整拼接）
      for (let i = 0; i < t.length; i += chunkSize) {
        const piece = t.slice(i, i + chunkSize)
        chunks.push({ position: chunks.length, heading_path: headingPath, content: piece })
      }
      return
    }
    ;(acc as ChunkAcc).parts.push(t)
    ;(acc as ChunkAcc).len += t.length
  }

  let headingPath = ''
  let h1Text = ''

  for (const tok of tokens) {
    switch (tok.type) {
      case 'heading': {
        const h = tok as Tokens.Heading
        const text = rawText(h.tokens).trim()
        const pos = blocks.length
        const anchor = `blk-${pos}`
        if (h.depth <= 1) {
          blocks.push({ t: 'h1', level: 1, runs: [{ t: 'text', text }], anchor })
          outline.push({ level: 1, text, anchor, pos })
          // 新 H1：重置标题路径（文档可能多 H1，后者覆盖）
          h1Text = text
          headingPath = text
          flush()
        } else {
          blocks.push({ t: 'h2', level: 2, runs: [{ t: 'text', text }], anchor })
          outline.push({ level: 2, text, anchor, pos })
          headingPath = h1Text ? `${h1Text} > ${text}` : text
          flush()
        }
        break
      }
      case 'paragraph': {
        const p = tok as Tokens.Paragraph
        // 段内独立图片拉出为 img 块（位置保持在段内出现处）
        const runs = inlineRuns(p.tokens)
        let buffer: MdRun[] = []
        const flushBuffer = () => {
          const trimmed = buffer.filter((r) => r.t !== 'img' || r.text)
          if (trimmed.some((r) => (r.text ?? '').trim())) blocks.push({ t: 'p', runs: buffer })
          else if (buffer.length && buffer.every((r) => r.t !== 'img')) blocks.push({ t: 'p', runs: buffer })
          buffer = []
        }
        for (const r of runs) {
          if (r.t === 'img' && r.href) {
            flushBuffer()
            blocks.push({ t: 'img', src: r.href, alt: r.text || '' })
          } else {
            buffer.push(r)
          }
        }
        flushBuffer()
        appendText(blockText({ t: 'p', runs }), headingPath)
        break
      }
      case 'list': {
        const before = blocks.length
        flattenListItems(tok as Tokens.List, 1, blocks)
        for (const block of blocks.slice(before)) {
          appendText(blockText(block), headingPath)
        }
        break
      }
      case 'table': {
        const tb = tok as unknown as Tokens.Table
        // 行内拍平契约：一行 = 单条 runs（cell 边界在渲染层用列距/边线表达，检索按竖线行读）
        const head: MdRun[] = (tb.header as unknown as Tokens.TableCell[]).flatMap((c) => cellRuns(c))
        const rows: MdRun[][] = (tb.rows as unknown as Tokens.TableCell[][]).map((row) =>
          row.flatMap((c) => cellRuns(c)),
        )
        const block: MdBlock = { t: 'table', head, rows }
        blocks.push(block)
        appendText(blockText(block), headingPath)
        break
      }
      case 'code': {
        const c = tok as Tokens.Code
        const block: MdBlock = { t: 'code', text: c.text }
        blocks.push(block)
        appendText(c.text, headingPath)
        break
      }
      case 'blockquote': {
        const q = tok as Tokens.Blockquote
        const runs = inlineRuns(q.tokens || [])
        const block: MdBlock = { t: 'quote', runs }
        blocks.push(block)
        appendText(blockText(block), headingPath)
        break
      }
      case 'image': {
        const img = tok as Tokens.Image
        const src = safeSrc(img.href)
        if (src) blocks.push({ t: 'img', src, alt: img.text || '' })
        break
      }
      case 'html':
      case 'space':
      case 'hr':
      default:
        // raw HTML / 空行 / 分隔线：不入 blocks（安全 + 渲染简化）
        break
    }
  }
  flush()

  return { blocks, outline, chunks }
}
