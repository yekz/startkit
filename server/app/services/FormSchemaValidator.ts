// FormSchemaValidator.ts — 表单引擎校验器（Phase 1）
// 两类校验，入参均为 form_rules（form-create rule 子集 JSON 数组或其字符串形态）：
//   ① validateRules：结构校验（保存草稿 / 发布快照时）——类型白名单、field 必填且唯一、
//      必填 / 类型 / 选项值 / maxCount / checklist 项全覆盖。
// 一期字段类型白名单：text / textarea / number / single_select /
//   multi_select / datetime / image / checklist； 增补 person_select
//   （下拉选择人员，值为 user_id 正整数，options 由端上动态注入，不进规则静态 options）。
// 校验失败统一抛 err.badRequest(中文文案)；返回归一化后的值供调用方落库。

import { err } from './util.js'
import { VALUES } from '../canon-enums.generated.js'

/** 一期字段类型白名单 */
export const FIELD_TYPES = ['text', 'textarea', 'number', 'single_select', 'multi_select', 'datetime', 'image', 'checklist', 'person_select'] as const
export type FieldType = (typeof FIELD_TYPES)[number]

/** 需要非空 options 的选项型字段 */
const OPTION_TYPES: FieldType[] = ['single_select', 'multi_select']
/** title 必填的最大长度（与渲染端截断口径一致） */
const TITLE_MAX = 60

/** 挂载点合法值（canon 枚举派生，禁手写副本） */
export const MOUNT_SLOTS: string[] = VALUES.form_mount_slot ?? []

/** checklist 项（form-create rule.items 子集；_autoKey 为校验过程中的临时标记，落库前删除） */
interface ChecklistItem {
  key: string
  title: string
  _autoKey?: boolean
}
/** 选项型字段的 options 元素 */
interface RuleOption {
  label?: string
  value?: unknown
}
/** image 字段的 AI 核验配置 */
interface RuleAiCheck {
  enabled?: boolean
  ruleText?: string
  threshold?: number
}
/** 条件可见配置（批：「非 HIC 隐藏手工字段」）：条件字段值 ∈ values 时字段才可见 */
export interface RuleVisibleWhen {
  field?: string
  values?: Array<string | number>
}
/**
 * 单条 form-create 规则（本校验器读取的字段面）。
 * 注意：入参来自未校验 JSON —— 必填标注描述的是「校验通过后的归一形态」，
 * 各字段在遍历时仍先做 typeof 运行时检查，类型不改变任何校验行为。
 */
// type 别名（非 interface）：对象字面量型自带隐式索引签名，
// 下游以 `Record<string, unknown>[]` 形态消费本规则数组的调用点（TaskService.buildLegacyContent）可直接承接
export type FormRule = {
  field: string
  title: string
  type: FieldType
  required?: boolean
  export_key?: string | null
  options?: RuleOption[]
  items: ChecklistItem[]
  allRequired?: boolean
  maxCount?: number
  aiCheck?: RuleAiCheck
  /** 条件可见：不给＝恒可见（老规则形态逐字节不变） */
  visible_when?: RuleVisibleWhen
}

/**
 * 规则可见性判据（批）：服务端提交校验与端上渲染/出参共用同一语义
 * （端上副本＝`miniprogram/utils/form-rules.ts::isRuleVisible`，两处禁单改一处）。
 * 语义：
 *   ① 无 visible_when ＝恒可见；
 *   ② 有则按「content[visible_when.field] ∈ visible_when.values（String 归一比较）」判定——
 *      条件字段缺值按空串参与比较（缺省即走「非 HIC」分支，与建单页默认口径同向）；
 *   ③ 结构非法（缺 field / values 空数组）＝ fail-open 恒可见——保持必填校验在场，
 *      禁静默把字段藏掉导致「看不见也不校验」。
 */
export function isRuleVisible(rule: { visible_when?: RuleVisibleWhen } | null | undefined, content: Record<string, unknown>): boolean {
  const cond = rule && rule.visible_when
  if (!cond || typeof cond !== 'object') return true
  const dep = cond.field
  const vals = Array.isArray(cond.values) ? cond.values : []
  if (typeof dep !== 'string' || !dep || !vals.length) return true
  const cur = content && content[dep] !== undefined && content[dep] !== null ? String(content[dep]) : ''
  return vals.some((v) => String(v) === cur)
}

/** 解析 form_rules：接受数组或 JSON 字符串，非法即 400 */
export function parseRules(raw: unknown, label = 'form_rules'): FormRule[] {
  let rules = raw
  if (typeof rules === 'string') {
    try { rules = JSON.parse(rules) } catch {
      throw err.badRequest(`${label} 不是合法 JSON`)
    }
  }
  if (!Array.isArray(rules)) throw err.badRequest(`${label} 必须是数组`)
  return rules
}

/**
 * ① 结构校验（保存 / 发布前）。通过则返回规范化 JSON 字符串（落库形态）。
 * 规则：非空数组；每项 field/title/type 合法且 field 全局唯一；
 *       required 缺省视为 false；选项型必须带非空 options（label/value 均非空字符串）；
 *       image 可选 maxCount（1~9 整数）与 aiCheck（enabled 时 ruleText 必填）。
 */
/** title → 安全标识符（字母开头、字母/数字/下划线；≤50）。全非字母时用 fallback。 */
function _slugTitle(title: string, fallback: string): string {
  const base = (title || '')
    .replace(/[^\p{L}\p{N}]+/gu, '_')   // 非字母数字 → _
    .replace(/^_+/, '')                  // 去开头 _
    .replace(/_+$/, '')                  // 去结尾 _
    .slice(0, 50)
  if (!base) return fallback
  // 确保字母开头
  if (!/^[A-Za-z]/.test(base)) return fallback
  return base
}

/** 归一化后的规则（自动补 field / key / allRequired→required） */
export function validateRules(raw: unknown): string {
  const rules = parseRules(raw)
  if (!rules.length) throw err.badRequest('表单至少需要一个字段')
  const seen = new Set<string>()
  // 先跑一遍收集 title（用于自动生成 field 的 slug 去冲突），第二遍才生成
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i]
    const p = `字段[${i}]`
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw err.badRequest(`${p}：必须是对象`)
    if (typeof r.title !== 'string' || !r.title.trim()) throw err.badRequest(`${p}：title（显示名）必填`)
    if (r.title.length > TITLE_MAX) throw err.badRequest(`${p}：title 过长（最多 ${TITLE_MAX} 字）`)
    if (!FIELD_TYPES.includes(r.type)) {
      throw err.badRequest(`${p}：type 非法（${String(r.type)}），允许：${FIELD_TYPES.join('/')}`)
    }
    if (r.required !== undefined && typeof r.required !== 'boolean') {
      throw err.badRequest(`${p}：required 必须是布尔`)
    }
    if (r.export_key !== undefined && r.export_key !== null && r.export_key !== '') {
      if (typeof r.export_key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(r.export_key)) {
        throw err.badRequest(`${p}（${r.title}）：export_key 必须是合法列名（字母开头，仅字母/数字/下划线，≤50）`)
      }
    }
    if (r.type === 'checklist') {
      if (r.allRequired !== undefined && typeof r.allRequired !== 'boolean') {
        throw err.badRequest(`${p}（${r.title}）：allRequired 必须是布尔`)
      }
    }
    if (OPTION_TYPES.includes(r.type)) {
      if (!Array.isArray(r.options) || !r.options.length) {
        throw err.badRequest(`${p}（${r.title}）：${r.type} 必须配置非空 options`)
      }
      const optValues = new Set<string>()
      for (let j = 0; j < r.options.length; j++) {
        const o = r.options[j]
        if (!o || typeof o !== 'object') throw err.badRequest(`${p}（${r.title}）：options[${j}] 必须是对象`)
        if (typeof o.label !== 'string' || !o.label.trim()) throw err.badRequest(`${p}（${r.title}）：options[${j}].label 必填`)
        const v = o.value
        if ((typeof v !== 'string' && typeof v !== 'number') || String(v) === '') {
          throw err.badRequest(`${p}（${r.title}）：options[${j}].value 必填`)
        }
        if (optValues.has(String(v))) throw err.badRequest(`${p}（${r.title}）：options[${j}].value「${String(v)}」重复`)
        optValues.add(String(v))
      }
    }
    if (r.type === 'checklist') {
      if (!Array.isArray(r.items) || !r.items.length) {
        throw err.badRequest(`${p}（${r.title}）：checklist 必须配置非空 items`)
      }
      for (let j = 0; j < r.items.length; j++) {
        const it = r.items[j]
        if (!it || typeof it !== 'object') throw err.badRequest(`${p}（${r.title}）：items[${j}] 必须是对象`)
        if (typeof it.title !== 'string' || !it.title.trim()) throw err.badRequest(`${p}（${r.title}）：items[${j}].title 必填`)
        // key 缺省/非法 → 自动生成（后面统一处理冲突）
        const rawKey = it.key
        if (typeof rawKey !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(rawKey)) {
          it._autoKey = true
        }
      }
    }
    if (r.type === 'image') {
      if (r.maxCount !== undefined) {
        if (!Number.isInteger(r.maxCount) || r.maxCount < 1 || r.maxCount > 9) {
          throw err.badRequest(`${p}（${r.title}）：maxCount 必须是 1~9 的整数`)
        }
      }
      if (r.aiCheck !== undefined) {
        const a = r.aiCheck
        if (!a || typeof a !== 'object') throw err.badRequest(`${p}（${r.title}）：aiCheck 必须是对象`)
        if (typeof a.enabled !== 'boolean') throw err.badRequest(`${p}（${r.title}）：aiCheck.enabled 必须是布尔`)
        if (a.enabled && (typeof a.ruleText !== 'string' || !a.ruleText.trim())) {
          throw err.badRequest(`${p}（${r.title}）：启用 AI 审核时必须填写 ruleText（审核规则）`)
        }
        if (a.threshold !== undefined && (typeof a.threshold !== 'number' || a.threshold < 0 || a.threshold > 1)) {
          throw err.badRequest(`${p}（${r.title}）：aiCheck.threshold 必须是 0~1 的数`)
        }
      }
    }
    // 条件可见结构校验（发布时 fail-fast；运行期 isRuleVisible 对脏形态 fail-open）
    if (r.visible_when !== undefined) {
      const w = r.visible_when as RuleVisibleWhen | null
      if (!w || typeof w !== 'object' || Array.isArray(w)) throw err.badRequest(`${p}（${r.title}）：visible_when 必须是对象`)
      if (typeof w.field !== 'string' || !w.field.trim()) throw err.badRequest(`${p}（${r.title}）：visible_when.field 必填（条件字段）`)
      if (!Array.isArray(w.values) || !w.values.length) throw err.badRequest(`${p}（${r.title}）：visible_when.values 必须是非空数组`)
      for (const v of w.values) {
        if (typeof v !== 'string' && typeof v !== 'number') throw err.badRequest(`${p}（${r.title}）：visible_when.values 元素必须是字符串或数字`)
      }
    }
  }

  // 第二遍：自动补 field / key / 归一化 allRequired → required
  const exportSeen = new Set<string>()
  for (const [i, r] of rules.entries()) {
    const p = `字段[${i}]`
    // field 缺省/非法 → 自动生成
    if (typeof r.field !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(r.field)) {
      const slug = _slugTitle(r.title, `field_${i + 1}`)
      let field = slug
      let k = 2
      while (seen.has(field)) { field = `${slug}_${k++}` }
      r.field = field
    }
    if (seen.has(r.field)) throw err.badRequest(`${p}：field「${r.field}」重复`)
    seen.add(r.field)

    // export_key 全表单唯一（多字段导出同一列会互相覆盖 → 400）
    if (typeof r.export_key === 'string' && r.export_key) {
      if (exportSeen.has(r.export_key)) {
        throw err.badRequest(`${p}（${r.title}）：export_key「${r.export_key}」重复（多个字段导出同一列会互相覆盖）`)
      }
      exportSeen.add(r.export_key)
    }

    // allRequired=true → 隐式 required=true（避免"必须全选但非必填"自相矛盾）
    if (r.type === 'checklist' && r.allRequired) {
      r.required = true
    }

    if (r.type === 'checklist') {
      const keys = new Set<string>()
      for (const [j, it] of r.items.entries()) {
        // key 自动生成
        if (it._autoKey || typeof it.key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(it.key)) {
          const slug = _slugTitle(it.title, `item_${j + 1}`)
          let key = slug
          let k = 2
          while (keys.has(key)) { key = `${slug}_${k++}` }
          it.key = key
          delete it._autoKey
        } else {
          delete it._autoKey
        }
        if (keys.has(it.key)) throw err.badRequest(`${p}（${r.field}）：items[${j}].key「${it.key}」重复`)
        keys.add(it.key)
      }
    }
  }
  return JSON.stringify(rules)
}

/** YYYY-MM-DD HH:mm 或 YYYY-MM-DD（datetime 字段值口径，前端渲染器产出格式） */
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null) return true
  if (typeof v === 'string' && !v.trim()) return true
  if (Array.isArray(v) && v.length === 0) return true
  if (typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>
    const flags = Object.keys(o).filter((k) => k !== '_note')
    return flags.length === 0
  }
  return false
}

/**
 * ② 内容校验（业务提交时，入参为版本快照 form_rules）。
 * 返回归一化后的 content 对象（调用方 JSON.stringify 落库）。
 * 未声明字段静默丢弃（防注入）；必填缺失 / 类型不符 / 选项越界 / 超 maxCount → 400。
 */
export function validateContent(rulesRaw: unknown, contentRaw: unknown): Record<string, unknown> {
  const rules = parseRules(rulesRaw, '表单规则')
  if (!contentRaw || typeof contentRaw !== 'object' || Array.isArray(contentRaw)) {
    throw err.badRequest('表单内容必须是对象')
  }
  const content = contentRaw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const r of rules) {
    // 条件不可见字段：不校验（含必填）也不出参——与端上 getPayload 的剔除判据同一语义
    //（isRuleVisible 单源见其头注）；可见性按 **原始 content** 判定，先于任何归一化。
    if (!isRuleVisible(r, content)) continue
    const label = r.title || r.field
    const v = content[r.field]
    if (r.required && isEmpty(v)) throw err.badRequest(`「${label}」必填`)
    if (isEmpty(v)) continue
    switch (r.type as FieldType) {
      case 'text':
      case 'textarea': {
        if (typeof v !== 'string') throw err.badRequest(`「${label}」必须是文本`)
        const max = r.type === 'text' ? 200 : 2000
        if (v.length > max) throw err.badRequest(`「${label}」过长（最多 ${max} 字）`)
        out[r.field] = v.trim()
        break
      }
      case 'number': {
        const n = typeof v === 'number' ? v : Number(v)
        if (typeof v !== 'number' && typeof v !== 'string') throw err.badRequest(`「${label}」必须是数字`)
        if (!Number.isFinite(n)) throw err.badRequest(`「${label}」必须是数字`)
        out[r.field] = n
        break
      }
      case 'single_select': {
        const allowed = new Set((r.options || []).map((o: unknown) => String((o as {value: unknown}).value)))
        if (!allowed.has(String(v))) throw err.badRequest(`「${label}」选项非法`)
        out[r.field] = v
        break
      }
      case 'person_select': {
        const n = typeof v === 'number' ? v : (typeof v === 'string' ? Number(v) : NaN)
        if (!Number.isInteger(n) || n <= 0) throw err.badRequest(`「${label}」必须是有效的人员`)
        out[r.field] = n
        break
      }
      case 'multi_select': {
        if (!Array.isArray(v)) throw err.badRequest(`「${label}」必须是数组`)
        const allowed = new Set((r.options || []).map((o: unknown) => String((o as {value: unknown}).value)))
        const seen = new Set<string>()
        for (const item of v) {
          if (!allowed.has(String(item))) throw err.badRequest(`「${label}」含非法选项（${String(item)}）`)
          if (seen.has(String(item))) throw err.badRequest(`「${label}」选项重复`)
          seen.add(String(item))
        }
        out[r.field] = v
        break
      }
      case 'datetime': {
        if (typeof v !== 'string' || !DATETIME_RE.test(v)) throw err.badRequest(`「${label}」时间格式非法`)
        out[r.field] = v
        break
      }
      case 'image': {
        if (!Array.isArray(v)) throw err.badRequest(`「${label}」必须是图片数组`)
        const max = Number.isInteger(r.maxCount) ? (r.maxCount as number) : 9
        if (v.length > max) throw err.badRequest(`「${label}」最多 ${max} 张图片`)
        for (const p of v) {
          if (typeof p !== 'string' || !p.startsWith('/uploads/')) {
            throw err.badRequest(`「${label}」图片路径非法（须为 /uploads/ 开头）`)
          }
        }
        out[r.field] = v
        break
      }
      case 'checklist': {
        if (typeof v !== 'object' || Array.isArray(v)) throw err.badRequest(`「${label}」必须是勾选对象`)
        const vv = v as Record<string, unknown>
        const items = r.items || []
        const keys = new Set(items.map((it: unknown) => (it as {key: string}).key))
        for (const k of Object.keys(vv)) {
          if (k === '_note') continue
          if (!keys.has(k)) throw err.badRequest(`「${label}」含未知勾选项（${k}）`)
          if (typeof vv[k] !== 'boolean') throw err.badRequest(`「${label}」勾选项 ${k} 必须是布尔`)
        }
        // allRequired=true：隐式 required 升级——每个 item 必须显式勾选 true
        if (r.type === 'checklist' && r.allRequired) {
          for (const it of items) {
            if (vv[it.key] !== true) throw err.badRequest(`「${label}」必须全勾选（「${it.title}」未勾选）`)
          }
        } else if (r.required) {
          // required 语义：所有点位必须显式表态（true/false 均算表态）
          for (const it of items) {
            if (typeof vv[it.key] !== 'boolean') throw err.badRequest(`「${label}」须对「${it.title}」表态`)
          }
        }
        out[r.field] = v
        break
      }
    }
  }
  return out
}

/**
 * 规则配置 export_key 且提交值非空 → 收集 { export_key: value }；空值跳过（业务列保留默认值）。
 * 纯函数不做业务校验——调用方（业务域）拿结果后按自己的白名单过滤落列。
 */
export function mapExportFields(formRules: unknown, content: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const rules = Array.isArray(formRules) ? formRules : []
  for (const raw of rules) {
    const r = raw as { field?: unknown; export_key?: unknown }
    const key = r?.export_key
    if (typeof key !== 'string' || !key || typeof r.field !== 'string') continue
    const v = content[r.field]
    if (v === undefined || v === null || v === '') continue
    if (Array.isArray(v) && v.length === 0) continue
    out[key] = v
  }
  return out
}
