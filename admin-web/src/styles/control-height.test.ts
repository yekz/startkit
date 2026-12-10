// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * G-A1 · admin-web 控件高度守卫（立）
 *
 * 唯一口径（见 docs/design/管理后台/视觉规范.md §3.5）：控件盒高只能来自 --ctl-* 令牌
 * （src/styles/theme.css，随 --style-scale 风格因子缩放）。
 *
 * 为何放 vitest 而非 pytest：本仓既定架构是「admin-web 由 vitest 兜底，pytest 不守前端规则」
 * —— 见 scripts/git-hooks/pytest_scope.py 的前端裁剪段，以及 scripts/git-hooks/pre-commit 的
 * 「vitest 整批」闸门（staged 含 admin-web/src/ 即整批跑）。故前端守卫的落点就是本目录。
 *
 * 两条规则：
 *   R1 控件硬编码高度：页面/业务组件禁在控件组件上写 Tailwind 静态高度档 h-6/h-7/h-8/h-9。
 *      需要其它档位走组件的 size prop（Input/SelectTrigger 的 sm、Button 的 xs/sm/icon-xs/icon-sm）。
 *      两条理由：① 同一表单内须同档，静态档易与邻控件分叉；② 静态档不随 --style-scale 缩放。
 *   R2 裸控件：页面/业务组件禁直写原生 input / textarea / 复选框（src/components/ui/ 原语自身除外）。
 *      文本类走 Input / Textarea，勾选类走 Checkbox；组件库无对应原语的非文本型
 *      （radio/color/range/file…）由 NON_TEXT_INPUT_TYPES 放过，其余走豁免表。
 *
 * 豁免表在下方 ADMIN_CTL_EXEMPT / ADMIN_RAW_EXEMPT —— 与 miniprogram 端把豁免登记进
 * canon.d/guards.yaml 不同：vitest 侧不引入 YAML 解析依赖，故豁免随守卫同文件维护。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..') // admin-web/src
const UI_DIR = join(SRC, 'components', 'ui')

/** 精确 token 匹配：两侧设界，排除 SVG path 数据（h-7z）与 calc 表达式（100vh-8rem）。 */
const HEIGHT_TOKEN = /(?<![-\w])(?:[a-z0-9_-]+:)*h-[6789](?![0-9\w-])/
/** 控件组件名（高度必须走 --ctl-* 令牌）。 */
const CONTROL_COMPONENTS = new Set([
  'Input',
  'SelectTrigger',
  'NumberField',
  'NumberFieldInput',
  'Textarea',
  'Button',
  'TabsList',
  'TabsTrigger',
])
/**
 * 非文本型原生控件类型：组件库无对应原语，R2 放过。
 * 复选框不在其列——本仓已有 Checkbox 组件，裸复选框纳入 R2 拦截面。
 * 取色器（color）保留在列：原生取色面板无组件可承载，是唯一在册例外。
 */
const NON_TEXT_INPUT_TYPES = new Set([
  'radio', 'color', 'range', 'file', 'hidden',
  'submit', 'button', 'reset', 'image',
])
/** R1 豁免（`相对路径::行内容片段`）。当前为空——本批已把全部控件收口到令牌。 */
const ADMIN_CTL_EXEMPT: string[] = []
/**
 * R2 豁免：确需保留的原生控件（登记在册的债务，只减不增）。当前为空——零在册债务。
 * 新增条目须写明「组件 API 不能无损承载」的具体理由，且不得空转（见下方用例）。
 */
const ADMIN_RAW_EXEMPT: string[] = []

interface Hit {
  file: string
  line: number
  text: string
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (full === UI_DIR) continue // ui/ 原语自身不受 R1/R2 约束
      walk(full, out)
    } else if (/\.(vue|ts)$/.test(name) && !/\.test\.ts$/.test(name)) {
      out.push(full)
    }
  }
  return out
}

/** 取「本行或上文最近 8 行内」的宿主标签名（属性续行形态的控件也判得出）。 */
function hostTag(lines: string[], idx: number): string {
  const TAG = /<([A-Za-z][\w-]*)/
  const same = TAG.exec(lines[idx] ?? '')
  if (same) return same[1] ?? ''
  for (let k = idx - 1; k >= Math.max(0, idx - 8); k--) {
    const m = TAG.exec(lines[k] ?? '')
    if (m) return m[1] ?? ''
  }
  return ''
}

/** 扫出源码里所有原生 input / textarea 标签的 (行号, 标签文本)。 */
function rawTags(text: string): Array<{ line: number; body: string }> {
  const out: Array<{ line: number; body: string }> = []
  const re = /<(input|textarea)\b/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    // 从标签名后扫到第一个不在引号内的 '>'
    let i = m.index + m[0].length
    let quote = ''
    while (i < text.length) {
      const c = text[i]
      if (quote) {
        if (c === quote) quote = ''
      } else if (c === '"' || c === "'") {
        quote = c
      } else if (c === '>') {
        break
      }
      i++
    }
    const body = text.slice(m.index, i + 1)
    out.push({ line: text.slice(0, m.index).split('\n').length, body })
  }
  return out
}

function scan() {
  const ctl: Hit[] = []
  const raw: Hit[] = []
  for (const file of walk(SRC)) {
    const rel = relative(SRC, file).split(/[\\/]/).join('/')
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n')

    // R1：控件上的静态高度档
    lines.forEach((line, i) => {
      if (!HEIGHT_TOKEN.test(line)) return
      const host = hostTag(lines, i)
      if (!CONTROL_COMPONENTS.has(host)) return
      ctl.push({ file: rel, line: i + 1, text: line.trim() })
    })

    // R2：裸文本控件
    for (const t of rawTags(text)) {
      const typeMatch = /type="([^"]*)"/.exec(t.body)
      const type = typeMatch?.[1] ?? 'text'
      if (NON_TEXT_INPUT_TYPES.has(type)) continue
      // text 保留全文（豁免匹配用）；渲染时再截断（截断过的串会让长标签的豁免永远匹配不上）
      raw.push({ file: rel, line: t.line, text: t.body.replace(/\s+/g, ' ') })
    }
  }
  return { ctl, raw }
}

function unmatched(hits: Hit[], exempt: string[]) {
  return hits.filter((h) => !exempt.some((e) => e.startsWith(`${h.file}::`) && h.text.includes(e.split('::')[1] ?? '')))
}

describe('G-A1 admin-web 控件高度守卫', () => {
  const { ctl, raw } = scan()

  it('R1 页面/业务组件不得在控件上硬编码静态高度档', () => {
    const bad = unmatched(ctl, ADMIN_CTL_EXEMPT)
    expect(
      bad.map((h) => `${h.file}:${h.line} → ${h.text.slice(0, 120)}`),
      '控件高度必须走 --ctl-* 令牌；需其它档位请用组件的 size prop（见视觉规范 §3.5）',
    ).toEqual([])
  })

  it('R2 页面/业务组件不得直写原生控件（文本类 / 多行 / 复选框）', () => {
    const bad = unmatched(raw, ADMIN_RAW_EXEMPT)
    expect(
      bad.map((h) => `${h.file}:${h.line} → ${h.text.slice(0, 120)}`),
      '请改用 Input / Textarea / Checkbox 组件（src/components/ui/）；确需原生须登记 ADMIN_RAW_EXEMPT 并写明理由',
    ).toEqual([])
  })

  it('豁免表条目不得空转（登记了却扫不到 = 债务已清，须删条目）', () => {
    const stale = [
      ...ADMIN_CTL_EXEMPT.filter((e) => !ctl.some((h) => e.startsWith(`${h.file}::`) && h.text.includes(e.split('::')[1] ?? ''))),
      ...ADMIN_RAW_EXEMPT.filter((e) => !raw.some((h) => e.startsWith(`${h.file}::`) && h.text.includes(e.split('::')[1] ?? ''))),
    ]
    expect(stale, '空转豁免条目会让守卫假绿，须同步删除').toEqual([])
  })

  it('守卫的守卫：R1/R2 对构造样本确实能命中（防守卫空转）', () => {
    // R1 正例：控件 + 静态档（含属性续行形态）
    expect(HEIGHT_TOKEN.test('class="h-7 w-[120px] text-xs"')).toBe(true)
    expect(hostTag(['      <Input', '        class="h-6 w-[80px]"'], 1)).toBe('Input')
    expect(CONTROL_COMPONENTS.has(hostTag(['<SelectTrigger class="h-7">'], 0))).toBe(true)
    // R1 反例：非控件宿主不得命中（头像 / 色块 / SVG path / calc）
    expect(CONTROL_COMPONENTS.has(hostTag(['<div class="h-6 w-6 rounded-full">'], 0))).toBe(false)
    expect(HEIGHT_TOKEN.test('M3.5 3.5h7v7h-7z')).toBe(false)
    expect(HEIGHT_TOKEN.test('max-h-[calc(100vh-8rem)]')).toBe(false)
    expect(HEIGHT_TOKEN.test('h-(--ctl-h)')).toBe(false)
    // R2 正例 / 反例
    expect(rawTags('<input v-model="a" />').length).toBe(1)
    expect(/type="([^"]*)"/.exec('<input type="checkbox" />')?.[1]).toBe('checkbox')
    // 复选框不在放过集（有 Checkbox 组件，须拦）；取色器在放过集（无组件可承载）
    expect(NON_TEXT_INPUT_TYPES.has('checkbox')).toBe(false)
    expect(NON_TEXT_INPUT_TYPES.has('color')).toBe(true)
    expect(NON_TEXT_INPUT_TYPES.has('month')).toBe(false)
  })

  it('守卫的守卫：ui/ 原语目录必须被排除', () => {
    expect(walk(SRC).some((f) => f.startsWith(UI_DIR))).toBe(false)
    expect(walk(SRC).length).toBeGreaterThan(10)
  })
})
