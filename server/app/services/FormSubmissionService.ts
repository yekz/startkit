import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import type lucidDb from '@adonisjs/lucid/services/db'
import FormSubmissions from '../models/FormSubmissions.js'
import FormMounts from '../models/FormMounts.js'
import FormSchemas from '../models/FormSchemas.js'
import { teamRowsByIds } from './lib/team-snapshot.js'
import Members from '../models/Members.js'
import { resolveRefInfo } from './lib/form-ref-title.js'
import { err } from './util.js'
import { normalizePagination } from '../utils/pagination.js'
import { validateContent, parseRules, type FormRule } from './FormSchemaValidator.js'
import { getVersionSnapshot } from './FormSchemaService.js'
import { resolveEffectiveMounts, approvalFlowRefBySlot } from './FormMountService.js'
import { inspectImages, aiBudgetTruncatedFallback } from './ai-shared.js'
import { aiInspectRequestBudgetMs } from './ConfigService.js'
import { recordServerException } from './lib/error-log-record.js'
import { getMessage } from './lib/safe-error.js'
import { applyOffset } from './lib/pagination.js'

type DbTrx = Awaited<ReturnType<typeof lucidDb.transaction>>

export interface ResolvedMountWithRules {
  mount: FormMounts
  formRules: FormRule[]
}

export async function resolveMounts(
  slot: string,
  options: { teamId?: number; refType?: string; refId?: number; shiftEndTime?: string | null } = {},
): Promise<ResolvedMountWithRules[]> {
  // OR 条件链：global → approval_form（旧形态兼容）→ team → 精确 ref 匹配（approval_flow / task_template）→ auto 映射
  const conds: Array<Record<string, unknown>> = [
    { ref_type: 'global' },
    { ref_type: 'approval_form' },
  ]
  if (options.teamId) conds.push({ ref_type: 'store', ref_id: options.teamId })
  if (options.refType === 'task_template' && options.refId) conds.push({ ref_type: 'task_template', ref_id: options.refId })
  if (options.refType === 'approval_flow' && options.refId) conds.push({ ref_type: 'approval_flow', ref_id: options.refId })

  // task_instance 回退：task_complete 挂载定义在模板级（task_template），提交数据落实例级。
  // attach/resolve 经实例 template_id 补模板条件，否则模板级挂载查不到 → 提交 400、回显空。
  if (options.refType === 'task_instance' && options.refId) {
    const { default: TaskInstances } = await import('../models/TaskInstances.js')
    const inst = await TaskInstances.query().select('template_id').where('id', options.refId).first()
    if (inst && inst.template_id) conds.push({ ref_type: 'task_template', ref_id: inst.template_id })
  }

  // 审批 slot 挂载以 approval_flow + ref_id=全局审批流 id 播种（seed 口径）。
  // 调用方未显式传 approval_flow 时按 slot → business_type 反查全局流——反查单源
  // approvalFlowRefBySlot（读侧 resolveMount 共用，禁两套匹配口径）。
  if (slot.startsWith('approval_') && !(options.refType === 'approval_flow' && options.refId)) {
    const flowRef = await approvalFlowRefBySlot(slot)
    if (flowRef) conds.push(flowRef)
  }

  // slot → task_template 自动映射（前端 form-mount-panel 只传 slot+team，不传 ref_type/ref_id）
  if (!options.refType || !options.refId) {
    let autoTplCode: string | null = null
    let allTaskTpls = false
    if (slot === 'punch_on') autoTplCode = 'PUNCH_ON'
    else if (slot === 'task_complete') autoTplCode = null // task_complete 模板无 code，用 ref_id=14 硬编
    else if (slot === 'handover_checklist' || slot === 'handover_content') {
      // 精确定位（与提交侧 attachHandoverContents → resolveActiveMounts 同口径 variantTemplateByEnd）；
      // 无 shiftEndTime 才退而求其次查所有 task_template 级挂载（老协议兼容，双槽位场景前端逐条渲染）。
      allTaskTpls = true
    }

    if (autoTplCode) {
      const { default: TaskTemplates } = await import('../models/TaskTemplates.js')
      const tpl = await TaskTemplates.query().where('code', autoTplCode).first()
      if (tpl) conds.push({ ref_type: 'task_template', ref_id: tpl.id })
    } else if (allTaskTpls) {
      conds.push({ ref_type: 'task_template' })
    } else if (slot === 'task_complete') {
      conds.push({ ref_type: 'task_template', ref_id: 14 })
    }
  }

  const mounts = await FormMounts.query()
    .where('slot', slot)
    .where('enabled', true)
    .where((qq) => {
      for (const [i, c] of conds.entries()) {
        if (i === 0) qq.where(c)
        else qq.orWhere(c)
      }
    })
    .orderBy('ordinal', 'asc')
    .orderBy('ref_type', 'asc')
    .preload('formSchema', (sq) => sq.select('id', 'name'))

  // 层级单源：生效集 = 最高层全集、层内 ordinal asc，与读侧 resolveMount 同函数保证读写一致
  const effective = resolveEffectiveMounts(mounts)

  const result: ResolvedMountWithRules[] = []
  for (const m of effective) {
    const snap = await getVersionSnapshot(m.schema_id, m.version)
    if (!snap) continue
    const rules = parseRules(snap.form_rules, `表单 v${m.version} 快照`)
    result.push({ mount: m, formRules: rules })
  }

  return result
}

/** inspect 产物：挂载定位 + 内容校验 + AI 核验结论（全只读，可在事务外产生） */
export interface PreparedAttachment {
  teamId: number
  slot: string
  refType: string
  submittedBy: number | null
  schemaId: number
  schemaVersion: number
  content: string
  aiResult: string | null
  aiStatus: string | null
}

/**
 * 附加表单的「读 + 算」半程：解析挂载 → 校验内容 → AI 核验（inspectImages 走外部 HTTP，单次超时＝canon `ai.qwen_timeout_ms`，后台可覆盖）。
 * 禁在写事务内调用（AUD2-P0-3 批 3c）——网络延迟整段挂在事务里 = 行锁与池连接被外部服务绑架。
 *
 * refId 仅当 refType 需按目标行定位挂载时参与解析（task_instance → 模板回退）；
 * 保留可选仅为签名兼容（现存调用方全部落在 task_instance 型）。
 */
export async function inspect(params: {
  teamId: number
  slot: string
  refType: string
  refId?: number
  content: Record<string, unknown>
  submittedBy?: number
}): Promise<PreparedAttachment> {
  const { teamId, slot, refType, refId, content, submittedBy } = params

  const resolved = await resolveMounts(slot, { teamId, refType, refId })
  const first = resolved[0]
  if (!first) {
    throw err.badRequest(`slot=${slot} 未挂载任何表单`)
  }
  const { mount, formRules } = first

  const normalized = validateContent(formRules, content)

  let aiResultJson: string | null = null
  let aiStatus: string | null = null

  const aiFields = formRules.filter((r) => r.type === 'image' && r.aiCheck?.enabled)
  if (aiFields.length) {
    const byField: Record<string, unknown> = {}
    let hasFallback = false
    let hasReject = false

    // PD-05-A：逐字段串行外呼改并发（原形状＝N 个字段 × 每次最长 `ai.qwen_timeout_ms`
    // 串行叠加；三图表单最坏 3×超时才返回，端上表现为提交转圈）。
    // 语义守恒三条：① 每支路各自的 try/catch 与留痕原样保留（不吞异常、不改 logger 档位）；
    // ② 结果按 aiFields 原顺序归约 ⇒ `by_field` 的键序与落库 JSON 逐字不变；
    // ③ 整请求上界＝单字段上界（超时上限仍单源 canon `ai.qwen_timeout_ms`），
    //    再叠一层「整请求预算」deadline（下方 `ai.inspect_request_budget_ms`，默认与单腿超时同值
    //    ⇒ 默认不额外截断，不会把原本成功的核验截成降级；调小＝拿收全率换等待上限）。
    const traceFor = (fieldName: string) => ({
      teamId,
      slot,
      refType,
      schemaId: mount.schema_id,
      schemaVersion: mount.version,
      field: fieldName,
    })

    const checkOne = async (fieldRule: (typeof aiFields)[number]): Promise<{
      fieldName: string
      entry: Record<string, unknown>
      fallback: boolean
      passed: boolean
    }> => {
      const fieldName = fieldRule.field
      const images = normalized[fieldName] as string[] | undefined
      if (!images || !images.length) {
        return { fieldName, entry: { score: 0, passed: true, issues: [], summary: '无图片', fallback: false }, fallback: false, passed: true }
      }

      // 降级留痕分两档（对外 msg 一律「请人工核验」，服务端按真因分）：
      //   · 外呼失败／超时＝`inspectImages` 内已落 logger.error ＋ error_log 行（意外错误，后台要查得到）；
      //   · 未配置／图片不可读／结果不可解析＝设计内兜底，只 logger.warn，**故意不进 error_log**
      //     （每次提交都可能触发，入表即把真故障淹掉——判据见 lib/error-log-record.ts 头注）。
      // 下面这个 catch 收的是「出口之外」的意外（如取配置这一步自己就抛），按第一档处理。
      const trace = traceFor(fieldName)
      try {
      // aiCheck 的必填性由上面 `r.aiCheck?.enabled` 过滤保证（aiFields 只会收带 aiCheck 的规则）；
      // ruleText 的非空由 FormSchemaValidator 的「enabled 即必填」校验保证（单源判据见该文件）。
      // 可选链 + 默认值显式收窄（命中项必带 aiCheck 且 ruleText 必有值，值面与改前一致）。
      const aiCheck = fieldRule.aiCheck
      const result = await inspectImages(images[0] ?? '', aiCheck?.ruleText ?? '', aiCheck?.threshold ?? 0.5,
        { teamId, userId: submittedBy ?? null, field: fieldName })
        if (result.fallback) {
          logger.warn({ reason: result.reason ?? 'call_failed', detail: result.detail, ...trace }, '[form-ai] AI 核验降级，该字段转人工核验')
        }
        return {
          fieldName,
          entry: {
            score: result.score,
            passed: result.passed,
            issues: result.issues,
            summary: result.summary,
            fallback: result.fallback,
            // 降级时把可判别原因（外呼失败／未配置／图片不可读…）随行落库，端上据此回显；
            // 非降级恒空串——成功判定的话术仍走 summary，不给员工看无意义的原因段
            msg: result.fallback ? String(result.msg ?? '') : '',
          },
          fallback: result.fallback,
          passed: result.passed,
        }
      } catch (e: unknown) {
        // inspectImages 内部已收口并留痕；此支路只兜「出口之外」的意外（如取配置这一步自己就抛），同样不得无痕
        logger.error({ err: e, reason: 'throw', ...trace }, '[form-ai] AI 核验抛异常，该字段转人工核验')
        recordServerException({ action: `ai.check.${fieldName}`, error: e, teamId, userId: submittedBy ?? null })
        return {
          fieldName,
          entry: {
            score: 0,
            passed: false,
            issues: [{ desc: getMessage(e) || 'AI 调用失败' }],
            summary: '',
            fallback: true,
            msg: getMessage(e) || 'AI 调用失败',
          },
          fallback: true,
          passed: false,
        }
      }
    }

    // 整请求预算 deadline：到点仍未收口的字段按降级转人工核验，不再等它。
    //   · 默认值与 `ai.qwen_timeout_ms` 同值 ⇒ 默认形状下没有任何一条腿会走到截断分支（预算到点必不早于单腿超时），
    //     本段只对「后台把预算调小」这一种配置生效；判据见 server/tests/ai_inspect_concurrency.spec.ts 预算档。
    //   · 在途外呼**不撤回**：race 只决定本次落库用什么，慢腿随后 resolve 的结果丢弃。
    //     不主动 abort 的理由：撤回要把 signal 穿透 `inspectImages` 签名，收益（省一点服务商额度）不抵改动面。
    //   · 截断腿按「设计内兜底」留痕＝只 logger.warn、**不入 error_log**（每次提交都可能触发，入表会淹掉真故障，
    //     判据同 lib/error-log-record.ts 头注）；原因归类复用五值里的 `timeout`，禁另开第六枚。
    const budgetMs = await aiInspectRequestBudgetMs()
    let budgetTimer: ReturnType<typeof setTimeout> | undefined
    const budgetHit = new Promise<'truncated'>((resolve) => {
      budgetTimer = setTimeout(() => resolve('truncated'), Math.max(0, budgetMs))
    })
    let settled: Awaited<ReturnType<typeof checkOne>>[]
    try {
      settled = await Promise.all(aiFields.map(async (f) => {
        const raced = await Promise.race([checkOne(f), budgetHit])
        if (raced !== 'truncated') return raced
        const t = aiBudgetTruncatedFallback()
        logger.warn({
          reason: t.reason,
          detail: `整请求预算 ${budgetMs}ms 到点该字段仍未收口（在途外呼不撤回，其结论本次不落库）`,
          ...traceFor(f.field),
        }, '[form-ai] AI 核验超出整请求预算，该字段转人工核验')
        return {
          fieldName: f.field,
          entry: {
            score: t.score,
            passed: t.passed,
            issues: t.issues,
            summary: t.summary,
            fallback: t.fallback,
            msg: t.msg,
          },
          fallback: t.fallback,
          passed: t.passed,
        }
      }))
    } finally {
      // 必须清表：全成功路径下 budgetHit 永不 resolve，留着 30s 定时器会拖住事件循环（测试里表现为收尾多等满预算）
      if (budgetTimer) clearTimeout(budgetTimer)
    }

    for (const one of settled) {
      byField[one.fieldName] = one.entry
      if (one.fallback) hasFallback = true
      if (!one.passed) hasReject = true
    }

    aiStatus = hasFallback ? 'skipped' : (hasReject ? 'rejected' : 'passed')
    aiResultJson = JSON.stringify({
      by_field: byField,
      passed: aiStatus === 'passed',
      // 降级字段没有 summary，用原因段顶上：端上只读 summary 也能看见「为什么转人工」
      summary: Object.values(byField)
        .map((f) => {
          const v = f as { summary?: string; msg?: string }
          return v.summary || v.msg || ''
        })
        .filter(Boolean)
        .join('；'),
      fallback: hasFallback,
    })
  }

  return {
    teamId,
    slot,
    refType,
    submittedBy: submittedBy ?? null,
    schemaId: mount.schema_id,
    schemaVersion: mount.version,
    content: JSON.stringify(normalized),
    aiResult: aiResultJson,
    aiStatus,
  }
}

/**
 * 附加表单的「写」半程：按 (slot, ref, schema, submitted_by) upsert + 回读。
 * 传 trx 即并入调用方事务（「无单必无表单、有单必有表单」的原子性来源）；
 * 时间戳在此刻生成，不用 inspect 半程的时刻（AI 延迟可达单次外呼超时上限）。
 */
export async function persist(prepared: PreparedAttachment, refId: number, trx?: DbTrx): Promise<FormSubmissions> {
  const { teamId, slot, refType, submittedBy, schemaId, schemaVersion, content, aiResult, aiStatus } = prepared
  const nowIso = DateTime.now().toISO() ?? ''
  // upsert 匹配键含 submitted_by：会签任务每位负责人各存一份（同人重复提交更新自己的）；
  // 无提交人（系统写入）只匹配无主记录，不覆盖有主数据。
  const matchKeys = {
    team_id: teamId,
    slot,
    ref_type: refType,
    ref_id: refId,
    schema_id: schemaId,
    submitted_by: submittedBy,
  }
  const data: Record<string, unknown> = {
    ...matchKeys,
    schema_version: schemaVersion,
    content,
    ai_result: aiResult,
    ai_status: aiStatus,
    submitted_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  }

  if (trx) {
    await FormSubmissions.updateOrCreate(
      matchKeys,
      data,
      { client: trx },
    )
  } else {
    await FormSubmissions.updateOrCreate(
      matchKeys,
      data,
    )
  }

  const trxQ = trx ? FormSubmissions.query().useTransaction(trx) : FormSubmissions.query()
  // submitted_by 可空：Lucid where 不接受 null 值绑定，空值走 whereNull（修复）
  const bySubmitter = submittedBy == null
    ? trxQ.whereNull('submitted_by')
    : trxQ.where('submitted_by', submittedBy)
  return await bySubmitter
    .where('team_id', teamId)
    .where('slot', slot)
    .where('ref_type', refType)
    .where('ref_id', refId)
    .where('schema_id', schemaId)
    .firstOrFail()
}

/** 一次性附加（读算写连做）。调用方已持写事务且无需外部网络时可用；否则一律 inspect（事务外）+ persist（事务内）。 */
export async function attach(params: {
  teamId: number
  slot: string
  refType: string
  refId: number
  content: Record<string, unknown>
  submittedBy?: number
  trx?: DbTrx
}): Promise<FormSubmissions> {
  return await persist(await inspect(params), params.refId, params.trx)
}

export async function listForRef(options: {
  teamId: number
  refType: string
  refIds: number[]
  slot?: string
}): Promise<FormSubmissions[]> {
  const { teamId, refType, refIds, slot } = options
  const q = FormSubmissions.query()
    .where('team_id', teamId)
    .where('ref_type', refType)
    .whereIn('ref_id', refIds)

  if (slot) q.where('slot', slot)

  return await q.orderBy('ref_id', 'asc').orderBy('slot', 'asc')
}

/** 老板全局数据视图分页读取（表单库「数据」tab）：六枚过滤位 + clone 计数，形态照 admin-config 先例 */
export async function listPaged(options: {
  teamId?: number
  refType?: string
  schemaId?: number
  schemaIds?: number[]
  slot?: string
  submittedFrom?: string
  submittedTo?: string
  page?: number
  pageSize?: number
} = {}): Promise<{ rows: FormSubmissions[]; total: number; page: number; pageSize: number }> {
  const { page, pageSize, skip, limit } = normalizePagination(options.page, options.pageSize)
  const q = FormSubmissions.query()
  if (options.teamId) q.where('team_id', options.teamId)
  if (options.refType) q.where('ref_type', options.refType)
  // 表单过滤两枚键同指一个维度：数组位（多选）胜出，单值位（后台单选）兜底
  if (options.schemaIds?.length) q.whereIn('schema_id', options.schemaIds)
  else if (options.schemaId) q.where('schema_id', options.schemaId)
  if (options.slot) q.where('slot', options.slot)
  // submitted_at 落库为东八区裸串 YYYY-MM-DD HH:mm:ss（AppBaseModel datetime 归一），闭区间日串拼时缝照抄 ErrorLog 列表口径
  if (options.submittedFrom) q.where('submitted_at', '>=', `${options.submittedFrom}T00:00:00`)
  if (options.submittedTo) q.where('submitted_at', '<=', `${options.submittedTo}T23:59:59`)

  const totalRes = await q.clone().count('* as total')
  const total = Number((totalRes as unknown as Array<{ $extras?: { total?: string | number } }>)[0]?.$extras?.total ?? 0)

  const rows = await applyOffset(q.orderBy('submitted_at', 'desc').orderBy('id', 'desc'), skip).limit(limit)
  return { rows, total, page, pageSize }
}

/** 老板全局数据视图的关联展示名批量注名（表单库「数据」tab）。
 *  DB 访问归本 service：controller 直连 model 触 DP-05-A／CP-06-A 结构债棘轮（修法见报告 §5/§6）。
 *  返回的五张表原样进 FormSubmissionTransformer 的 TransformCtx，键缺省＝该列出 null。
 *  业务行回读先行＝归属人 id 要并进用户名表的查询集，否则 `submitter_name` 回落取不到名。 */
export async function hydrateListNames(
  rows: FormSubmissions[],
): Promise<{
  teamNames: Map<number, string>
  schemaNames: Map<number, string>
  userNames: Map<number, string>
  refTitles: Map<string, Map<number, string>>
  refActors: Map<string, Map<number, number>>
}> {
  const { titles: refTitles, actors: refActors } = await resolveRefInfo(rows)
  const teamIds = [...new Set(rows.map((r) => Number(r.team_id)).filter((n) => n > 0))]
  const schemaIds = [...new Set(rows.map((r) => Number(r.schema_id)).filter((n) => n > 0))]
  const actorIds = [...new Set([...refActors.values()].flatMap((m) => [...m.values()]))]
  const userIds = [...new Set(
    rows.map((r) => Number(r.submitted_by)).concat(actorIds).filter((n) => n > 0),
  )]
  const [teamRows, schemaRows, userRows] = await Promise.all([
    teamIds.length ? teamRowsByIds(teamIds) : Promise.resolve([]),
    schemaIds.length ? FormSchemas.query().whereIn('id', schemaIds).select('id', 'name') : Promise.resolve([]),
    // 人员列（submitted_by／归属人 id）取值域＝**members.id**（身份归一后），
    // 查 users 表只会拿到空名（users.id 是 persona 域）→ 提交人恒回落「系统」。
    userIds.length ? Members.query().whereIn('id', userIds).select('id', 'display_name', 'nickname', 'phone') : Promise.resolve([]),
  ])
  const teamNames = new Map<number, string>(teamRows.map((s): [number, string] => [Number(s.id), s.name]))
  const schemaNames = new Map<number, string>(schemaRows.map((s) => [Number(s.id), s.name]))
  // 展示名口径＝display_name→nickname→phone 首非空（notify-channel 同族）；皆空不入表，UI 兜底文案归渲染侧
  const userNames = new Map<number, string>(
    userRows
      .map((u) => [Number(u.id), u.display_name || u.nickname || u.phone || ''] as [number, string])
      .filter(([, name]) => name !== ''),
  )
  return { teamNames, schemaNames, userNames, refTitles, refActors }
}

export async function del(id: number): Promise<void> {
  const row = await FormSubmissions.find(id)
  if (!row) throw err.notFound('表单填写记录不存在')
  await row.delete()
}
