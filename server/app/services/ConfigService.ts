// ConfigService.ts — 系统配置统一入口
//
// 数据源优先级：进程内缓存 → DB global_config 表 → canon.d/config.yaml 默认值
// 运行时注册表来自 canon-config.generated.ts（canon 重编自动刷新）。
//
// 用法：
//   import { configGet } from './ConfigService.js'
//   const projectName = await configGet('system.project_name')
//
//   // Admin 写入（校验 key 注册 + 类型 + 更新 DB + 清缓存）
//
// 设计原则：
//   - 进程内缓存 5 分钟（配置低频变更足够；写入立即失效）
//   - DB 读取容错（异常降级为 canon 默认值，不阻断主流程）
//   - 类型安全便捷函数按 category 分组导出（IDE 友好）
//   - 未注册 key 打 warn 但返回 undefined（开发期约束）

import { EventEmitter } from 'node:events'
import GlobalConfig from '../models/GlobalConfig.js'
import TenantConfigs from '../models/TenantConfigs.js'
import AdminSessions from '../models/AdminSessions.js'
import logger from '@adonisjs/core/services/logger'
import { now } from './util.js'
import { CONFIG_CATEGORIES, CONFIG_KEYS, CONFIG_KEYS_MAP, type CanonConfigKey } from './lib/canon-config.generated.js'
import type { WriteResult } from './lib/query-rows.js'

// ── 配置变更事件总线（发布-订阅，解耦配置副作用）──
// ConfigService.configSet 成功后 emit，订阅者注册各自的副作用：
//   e.g. 'system.invite_code' 变更 → 踢掉邀请登录 token
//   e.g. 'ai.qwen_api_key' 变更 → 清千问 client 单例
//   e.g. 'feishu.app_secret' 变更 → 重连飞书
export type ConfigUpdateEvent = { key: string; oldValue: unknown; newValue: unknown; actorId: number | null; teamId?: number | null }
const _emitter = new EventEmitter()
_emitter.setMaxListeners(50)
export function onConfigUpdate(keys: string[], handler: (e: ConfigUpdateEvent) => void | Promise<void>): void {
  for (const k of keys) _emitter.on(`config:updated:${k}`, handler)
}
export function offConfigUpdate(keys: string[], handler: (e: ConfigUpdateEvent) => void): void {
  for (const k of keys) _emitter.off(`config:updated:${k}`, handler)
}

// ── 进程内缓存 ──
interface CacheEntry { value: unknown; expireAt: number }
const _cache = new Map<string, CacheEntry>()
const CACHE_TTL_MS = 5 * 60 * 1000 // 5 分钟

// ── 内部：解析 DB 里的 JSON value ──
function parseValue(raw: string | null, type: string): unknown {
  if (raw == null || raw === '') return undefined
  if (type === 'string') return raw
  try {
    const v = JSON.parse(raw)
    if (type === 'number') return Number(v)
    if (type === 'boolean') return v !== false && v !== 0 && v !== 'false'
    return v // json
  } catch {
    logger.warn({ raw, type }, '[ConfigService] JSON parse failed, returning raw string')
    return raw
  }
}

// ── 数值域约束（单一事实源 = canon.d/config.yaml 的 min / max / multiple_of）──
// 三处范围副本收敛至此（铁律 2.6 SSOT 收归）。新键只要在 canon 声明约束，
// 即自动获得 configSet 校验 + 配置中心输入框上下限，无需改任何代码。

/** 组装约束提示文案（错误消息措辞单源） */
function _constraintHint(reg: CanonConfigKey): string {
  const parts: string[] = []
  if (reg.min != null && reg.max != null) parts.push(`取值 ${reg.min}-${reg.max}`)
  else if (reg.min != null) parts.push(`取值 ≥ ${reg.min}`)
  else if (reg.max != null) parts.push(`取值 ≤ ${reg.max}`)
  if (reg.multiple_of != null && reg.multiple_of > 0) parts.push(`须为 ${reg.multiple_of} 的整数倍`)
  return parts.join('，')
}

/** 越界 / 非整数倍 / 非数字则抛中文错误（admin.configUpdate 捕获后转 400）。 */
function assertConfigConstraint(reg: CanonConfigKey, value: unknown): void {
  if (reg.type !== 'number') return
  const v = Number(value)
  if (!Number.isFinite(v)) throw new Error(`配置 ${reg.key} 须为数字`)
  const hint = _constraintHint(reg)
  const bad = (reg.min != null && v < reg.min)
    || (reg.max != null && v > reg.max)
    || (reg.multiple_of != null && reg.multiple_of > 0
      && Math.abs(v / reg.multiple_of - Math.round(v / reg.multiple_of)) > 1e-9)
  if (bad) throw new Error(`配置 ${reg.key} ${hint}`)
}

/**
 * 读侧防御：按 canon 约束夹取数值（DB 存量脏值不阻断主流程）。
 * 范围字面量只存在于 canon，此处不再写第二份；raw 非有限数时回退 fallback。
 */
export function clampToConstraint(key: string, raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback
  const reg = CONFIG_KEYS_MAP.get(key)
  if (!reg) return raw
  let v = raw
  if (reg.min != null && v < reg.min) v = reg.min
  if (reg.max != null && v > reg.max) v = reg.max
  if (reg.multiple_of != null && reg.multiple_of > 0) v = Math.floor(v / reg.multiple_of) * reg.multiple_of
  return Number(v.toFixed(6)) // 抹掉 0.5 步长的二进制残差
}

/** 分类显示名（canon.d/config.yaml 的 categories）——admin-web 配置中心分组标题单源。 */
export function configCategories(): Record<string, string> {
  return CONFIG_CATEGORIES
}

// ── 内部：读某数值键并按 canon 约束夹取（fallback = canon default）──
async function _numClamped(key: string, teamId?: number | null): Promise<number> {
  const reg = CONFIG_KEYS_MAP.get(key)
  const fallback = Number(reg?.default ?? 0)
  const read = teamId != null ? configGetFor(key, teamId) : configGet(key)
  return clampToConstraint(key, Number(await read ?? fallback), fallback)
}

// ── 核心 API ──

/** 统一读取入口。返回类型取决于注册表里的 type。 */
export async function configGet(key: string): Promise<unknown> {
  return _configGetLayer(key, null)
}

/**
 * 三层读取：租户覆盖 → 平台值（DB/env/canon 默认）。
 *
 * - scope=tenant 且 teamId 有效：先查 tenant_configs，命中即返回租户值；未命中继承平台值。
 * - scope=platform 或 teamId 为空：恒读平台值（租户无法也无需覆盖）。
 *
 * 缓存按「key + 租户」分键，避免租户 A 的值污染租户 B。
 */
export async function configGetFor(key: string, teamId: number | null | undefined): Promise<unknown> {
  const tid = Number(teamId)
  if (!Number.isFinite(tid) || tid <= 0) return configGet(key)
  const reg = CONFIG_KEYS_MAP.get(key)
  if (!reg) {
    logger.warn({ key }, '[ConfigService] key not registered in canon.d/config.yaml')
    return undefined
  }
  if (reg.scope !== 'tenant') return configGet(key)

  const cacheKey = _cacheKey(key, tid)
  const cached = _cache.get(cacheKey)
  if (cached && cached.expireAt > Date.now()) return cached.value

  let value: unknown
  try {
    const row = await TenantConfigs.query().where('team_id', tid).where('config_key', key).first()
    if (row?.value != null) {
      const parsed = parseValue(String(row.value), reg.type)
      value = parsed !== undefined ? parsed : reg.default
    } else {
      value = await configGet(key)
    }
  } catch (e) {
    logger.error({ key, teamId: tid, err: String(e) }, '[ConfigService] tenant read failed, using platform value')
    value = await configGet(key)
  }

  _cache.set(cacheKey, { value, expireAt: Date.now() + CACHE_TTL_MS })
  return value
}

/** 缓存键：平台层用裸 key，租户层追加 `#t<teamId>`。 */
function _cacheKey(key: string, teamId: number | null): string {
  return teamId == null ? key : `${key}#t${teamId}`
}

/** 抹掉某 key 的全部租户层缓存（写入/删除后必须清，否则旧值活 5 分钟）。 */
function _dropTenantCache(key: string): void {
  const prefix = `${key}#t`
  for (const k of _cache.keys()) {
    if (k.startsWith(prefix)) _cache.delete(k)
  }
}

async function _configGetLayer(key: string, teamId: number | null): Promise<unknown> {
  // 1. 查缓存
  const cached = _cache.get(_cacheKey(key, teamId))
  if (cached && cached.expireAt > Date.now()) return cached.value

  const reg = CONFIG_KEYS_MAP.get(key)
  if (!reg) {
    logger.warn({ key }, '[ConfigService] key not registered in canon.d/config.yaml')
    return undefined
  }

  // 2. 查 DB
  let value: unknown = reg.default
  try {
    const row = await GlobalConfig.query().where('key', key).first()
    if (row?.value != null) {
      const parsed = parseValue(String(row.value), reg.type)
      if (parsed !== undefined) value = parsed
    }
  } catch (e) {
    logger.error({ key, err: String(e) }, '[ConfigService] DB read failed, using default')
  }

  // 3. 写缓存
  _cache.set(_cacheKey(key, teamId), { value, expireAt: Date.now() + CACHE_TTL_MS })
  return value
}

/** 后台写入：校验 key 注册 + 类型转换 + upsert DB + 清缓存 + 发布变更事件。
 * 订阅者用 onConfigUpdate([key], handler) 注册副作用（invite token 清理、client 重连等）。
 *  @throws Error 若 key 未注册或值类型不匹配 */
export async function configSet(
  key: string,
  rawValue: string,
  actorId: number | null,
  teamId?: number | null,
): Promise<void> {
  const reg = CONFIG_KEYS_MAP.get(key)
  if (!reg) throw new Error(`配置 key 未在 canon 注册: ${key}`)

  const tid = Number(teamId)
  const isTenantWrite = reg.scope === 'tenant' && Number.isFinite(tid) && tid > 0
  // 平台级键不接受租户层写入：租户页写平台键会静默改掉所有租户的值，必须显式拒绝。
  if (Number.isFinite(tid) && tid > 0 && reg.scope !== 'tenant') {
    throw new Error(`配置 ${key} 为平台级，租户不可覆盖`)
  }

  let dbValue: string
  try {
    if (reg.type === 'string') dbValue = rawValue
    else if (reg.type === 'number') dbValue = JSON.stringify(Number(rawValue))
    else if (reg.type === 'boolean') dbValue = JSON.stringify(rawValue === 'true' || rawValue === '1')
    else dbValue = JSON.stringify(JSON.parse(rawValue)) // json
  } catch {
    throw new Error(`值类型不匹配，期望 ${reg.type}`)
  }

  // 数值域约束（canon 声明）——越界即拒，不落库、不污染缓存
  assertConfigConstraint(reg, reg.type === 'number' ? Number(rawValue) : undefined)

  // 读旧值（用于 emit 事件的 oldValue；emit 仅在值变更时触发）
  // 租户写入的 oldValue 取「写入前生效值」（租户覆盖值或平台值），便于订阅方比较。
  let oldValue: unknown = reg.default
  try {
    if (isTenantWrite) {
      await TenantConfigs.transaction(async (trx) => {
        oldValue = await configGetFor(key, tid)
        const existing = await TenantConfigs.query({ client: trx }).where('team_id', tid).where('config_key', key).first()
        if (existing) {
          existing.value = dbValue
          existing.updated_by = actorId
          existing.updated_at = now()
          await existing.useTransaction(trx).save()
        } else {
          await TenantConfigs.create({
            team_id: tid, config_key: key, value: dbValue, updated_by: actorId, updated_at: now(),
          }, { client: trx })
        }
      })
    } else {
      await GlobalConfig.transaction(async (trx) => {
        const existing = await GlobalConfig.query({ client: trx }).where('key', key).first()
        if (existing?.value != null) oldValue = parseValue(String(existing.value), reg.type) ?? reg.default
        if (existing) {
          existing.value = dbValue
          existing.updated_by = actorId
          existing.updated_at = now()
          await existing.useTransaction(trx).save()
        } else {
          await GlobalConfig.create({
            key, value: dbValue, updated_by: actorId, updated_at: now(),
          }, { client: trx })
        }
      })
    }
  } catch (e) {
    throw new Error(`DB upsert failed: ${String(e)}`, { cause: e })
  }

  if (isTenantWrite) {
    _cache.delete(_cacheKey(key, tid))
    _dropTenantCache(key)
  } else {
    // 平台值变了，所有租户的继承结果都变——整层租户缓存一起失效
    _cache.delete(key)
    _dropTenantCache(key)
  }
  const newValue = parseValue(dbValue, reg.type) ?? (reg.type === 'string' ? rawValue : undefined)

  // 值变更才 emit（避免同值重复触发副作用）
  if (oldValue !== newValue) {
    const evt: ConfigUpdateEvent = { key, oldValue, newValue, actorId, teamId: isTenantWrite ? tid : null }
    _emitter.emit(`config:updated:${key}`, evt)
    _emitter.emit('config:updated:*', evt)
  }
  logger.info({ key, actorId, teamId: isTenantWrite ? tid : null, oldValue, newValue }, '[ConfigService] config updated')
}

/**
 * 删除配置覆盖（恢复继承）。
 * - 传 teamId 且键为租户级：删该租户的覆盖行 → 回落到平台值。
 * - 否则删平台层 DB 值 → 回落到 env / canon 默认。
 */
export async function configDelete(key: string, actorId: number, teamId?: number | null): Promise<void> {
  // 校验 key 注册
  const reg = CONFIG_KEYS_MAP.get(key)
  if (!reg) throw new Error(`未注册的配置 key: ${key}`)

  const tid = Number(teamId)
  const isTenantDelete = reg.scope === 'tenant' && Number.isFinite(tid) && tid > 0
  if (Number.isFinite(tid) && tid > 0 && reg.scope !== 'tenant') {
    throw new Error(`配置 ${key} 为平台级，租户没有覆盖层可恢复`)
  }

  if (isTenantDelete) {
    await TenantConfigs.query().where('team_id', tid).where('config_key', key).delete()
    _dropTenantCache(key)
    logger.info({ key, actorId, teamId: tid }, '[ConfigService] tenant config override removed')
    return
  }

  await GlobalConfig.query().where('key', key).delete()
  _cache.delete(key)
  _dropTenantCache(key)
  logger.info({ key, actorId }, '[ConfigService] config reset to default')
}

/**
 * 列出全部注册 key + 当前生效值。
 *
  * 三层口径：
 *   平台层（scope=platform）＝ global_config / env / canon 默认，单一值，租户不可覆盖；
 *   租户层（scope=tenant）＝ tenant_configs 覆盖 global_config / canon 默认，未覆盖即继承。
 *
 * 返回元素带 `scope` 与 `source`：'tenant' | 'db' | 'env' | 'default'。
 * 传 teamId 时 tenant 级键的 current 取「该租户生效值」，并附 platform_value / tenant_value /
 * tenant_overridden 供 UI 显示「已覆盖 / 继承」与「恢复继承」按钮。
 */
export async function configListWithValues(teamId?: number | null): Promise<Array<{
  key: string; default: unknown; current: unknown; type: string;
  description: string; category: string; is_custom: boolean;
  source: 'tenant' | 'db' | 'env' | 'default';
  /** 覆盖层级：platform = 平台级单一值；tenant = 租户可覆盖 */
  scope: 'platform' | 'tenant';
  /** 平台层生效值（租户页显示「继承值」用） */
  platform_value: unknown;
  /** 租户覆盖值；未覆盖为 null */
  tenant_value: unknown;
  /** 该租户是否已覆盖（仅 scope=tenant 且传了 teamId 时可能为 true） */
  tenant_overridden: boolean;
  /** 覆盖该键的租户数（平台页显示「N 个租户已覆盖」用；与 teamId 无关） */
  tenant_overrides: number;
  min?: number; max?: number; multiple_of?: number;
  /** 敏感标记（canon 显式声明）——true 时 current/default 均须脱敏，判定单一事实源见 canon.d/config.yaml */
  sensitive: boolean;
}>> {
  const tid = Number(teamId)
  const hasTeam = Number.isFinite(tid) && tid > 0

  const dbRows = await GlobalConfig.query()
    .whereIn('key', CONFIG_KEYS.map(k => k.key))
    .exec()
  const dbMap = new Map(dbRows.map(r => [r.key, r]))

  // 覆盖计数与 teamId 无关：平台页要显示「有几个租户覆盖了这个键」
  const overrideRows = await TenantConfigs.query()
    .select('config_key')
    .groupBy('config_key')
    .count('* as n')
    .exec()
  const overrideCounts = new Map<string, number>()
  for (const r of overrideRows as unknown as Array<{ config_key?: string; n?: number | string }>) {
    if (r.config_key) overrideCounts.set(String(r.config_key), Number(r.n ?? 0))
  }

  const tenantMap = new Map<string, string>()
  if (hasTeam) {
    const rows = await TenantConfigs.query().where('team_id', tid).exec()
    for (const r of rows) tenantMap.set(String(r.config_key), String(r.value))
  }

  // 元素型直接取自本函数显式声明的返回类型（单一真值源，禁另抄一份形状）
  type ConfigListEntry = Awaited<ReturnType<typeof configListWithValues>>[number]
  const results: ConfigListEntry[] = []
  for (const reg of CONFIG_KEYS) {
    const dbRow = dbMap.get(reg.key)
    let platformValue: unknown = reg.default
    let platformSource: 'db' | 'env' | 'default' = 'default'

    if (dbRow?.value != null) {
      platformValue = parseValue(String(dbRow.value), reg.type) ?? reg.default
      platformSource = 'db'
    } else {
      // DB 无覆盖 → 查 env fallback（env key 映射表）
      const envKey = _configToEnv(reg.key)
      const envVal = envKey ? process.env[envKey] : undefined
      if (envVal && envVal.trim()) {
        platformValue = parseValue(envVal.trim(), reg.type) ?? envVal.trim()
        platformSource = 'env'
      }
    }

    const scope: 'platform' | 'tenant' = reg.scope === 'tenant' ? 'tenant' : 'platform'
    let tenantValue: unknown = null
    let overridden = false
    if (scope === 'tenant' && hasTeam) {
      const raw = tenantMap.get(reg.key)
      if (raw != null) {
        const parsed = parseValue(raw, reg.type)
        tenantValue = parsed !== undefined ? parsed : null
        overridden = tenantValue !== null
      }
    }

    const current = overridden ? tenantValue : platformValue
    const source: 'tenant' | 'db' | 'env' | 'default' = overridden ? 'tenant' : platformSource

    results.push({
      key: reg.key,
      default: reg.default,
      current,
      type: reg.type,
      description: reg.description,
      category: reg.category,
      is_custom: source !== 'default',
      source,
      scope,
      platform_value: platformValue,
      tenant_value: tenantValue,
      tenant_overridden: overridden,
      tenant_overrides: overrideCounts.get(reg.key) ?? 0,
      // 数值域约束透传给 admin-web（渲染 input 的 min/max/step）；未声明则字段缺省
      ...(reg.min != null ? { min: reg.min } : {}),
      ...(reg.max != null ? { max: reg.max } : {}),
      ...(reg.multiple_of != null ? { multiple_of: reg.multiple_of } : {}),
      // 敏感标记透传给 admin.configList（脱敏判定唯一入口）；canon 缺省 = 非敏感
      sensitive: reg.sensitive === true,
    })
  }
  return results.sort((a, b) => {
    if (a.category !== b.category) return a.category.localeCompare(b.category)
    return a.key.localeCompare(b.key)
  })
}

/**
 * canon key → process.env key 映射（仅凭证类 key 需要 env fallback）。
 * 这个表和下方的便捷函数保持同步，单一来源。
 */
const CONFIG_KEY_TO_ENV: Record<string, string> = {
  'wechat.app_id': 'WECHAT_APPID',
  'wechat.app_secret': 'WECHAT_SECRET',
  'feishu.app_id': 'FEISHU_APP_ID',
  'feishu.app_secret': 'FEISHU_APP_SECRET',
  'feishu.alert_webhook': 'FEISHU_WEBHOOK',
  'ai.qwen_api_key': 'QWEN_API_KEY',
  'ai.qwen_host': 'QWEN_HOST',
  'ai.qwen_vl_model': 'QWEN_VL_MODEL',
  'ai.qwen_turbo_model': 'QWEN_TURBO_MODEL',
}
function _configToEnv(key: string): string | undefined {
  return CONFIG_KEY_TO_ENV[key]
}

/** 列出注册表（无 DB 值，seed 用） */
export function configRegistry(): CanonConfigKey[] {
  return CONFIG_KEYS
}

/** 清全部缓存（测试/手动刷新用） */
export function clearConfigCache(): void {
  _cache.clear()
}

// ── 类型安全便捷函数 ──
// 按 category 分组，IDE 自动补全友好。

// 下班清单变体判定按营业结束时间口径（原 BizHoursService 已随店铺营业时间整块删除）。

// ── 审批流程 ──
export async function approvalRemindThrottleMs(teamId?: number | null): Promise<number> {
  const v = teamId != null
    ? await configGetFor('approval.remind_throttle_ms', teamId)
    : await configGet('approval.remind_throttle_ms')
  return Number(v) || 3600000
}
export async function approvalFinanceOpenid(): Promise<string> {
  return String(await configGet('approval.finance_openid') ?? '')
}

// ── 任务系统 ──
//（唯一消费方 TaskService.createTemplate 不再写该列；核验阈值改由表单字段 aiCheck.threshold 表达）。
/** 任务自动升级总开关（task.escalate_enabled，暂不用升级 → 默认 false）。
 *  关闭时：cron task_escalate 不置 escalated/不发通知（但照常 emit task:overdue 扣分）；
 *  超拒路径恒为 rejected 退回重做。方案 docs/方案/archive/-任务关闭态与升级停用方案.md（归档件，仅溯源） */
export async function taskEscalateEnabled(teamId?: number | null): Promise<boolean> {
  const v = teamId != null
    ? await configGetFor('task.escalate_enabled', teamId)
    : await configGet('task.escalate_enabled')
  return v === true
}
export async function taskMaxReject(teamId?: number | null): Promise<number> {
  const v = teamId != null
    ? await configGetFor('task.max_reject', teamId)
    : await configGet('task.max_reject')
  return Number(v ?? 3)
}
export async function taskMaxVerifyHistory(teamId?: number | null): Promise<number> {
  const v = teamId != null
    ? await configGetFor('task.max_verify_history', teamId)
    : await configGet('task.max_verify_history')
  return Number(v ?? 50)
}
/**
 * 任务模板逾期阈值默认小时数（2026-11-09 接入读取）。
 * 只作「新建模板未显式指定」时的默认值来源；模板行 `TaskTemplates.deadline_hours`
 * 仍逐条覆盖（SSOT 仍是模板列），运行期逾期判定 `isOverdue()` 读模板列不变。
 */
export async function taskDeadlineHours(teamId?: number | null): Promise<number> {
  const v = teamId != null
    ? await configGetFor('task.deadline_hours', teamId)
    : await configGet('task.deadline_hours')
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 24 * 7) : 4
}

// ── 假期额度（AUD-05 遗留） ──
// `leave.monthly_grant_days` 已由迁移 285 从 global_config 删除，取值函数同步摘除。
// 配置键已由迁移 285 从 global_config 删除，取值函数同步摘除（全仓零调用方）。

/** 交接班会签时限偏移（分钟）——次日会签任务 due_at = 次日营业开始 + 本值 */
export async function handoverCountersignOffsetMinutes(): Promise<number> {
  return _numClamped('task.handover_countersign_offset_minutes')
}


// ── 系统级 ──
export async function systemBackupMaxFiles(): Promise<number> {
  return Number(await configGet('system.backup_max_files') ?? 200)
}
export async function systemBackupMaxFileBytes(): Promise<number> {
  return Number(await configGet('system.backup_max_file_bytes') ?? 10485760)
}
/** uploads 夜快照里「未变件」的硬链接源＝现役原件（true）还是前一夜快照（false＝缺省，的接力形）。 */
export async function systemBackupSnapshotLinkLive(): Promise<boolean> {
  const v = await configGet('system.backup_snapshot_link_live')
  return v === true // 缺省关（canon default=false），开＝「乙」后在后台系统配置页翻开关
}
export async function systemUploadMaxBytes(): Promise<number> {
  return Number(await configGet('system.upload_max_bytes') ?? 5242880)
}
export async function systemBindMaxFail(): Promise<number> {
  return Number(await configGet('system.bind_max_fail') ?? 5)
}
export async function systemDefaultTheme(teamId?: number | null): Promise<string> {
  const v = teamId != null
    ? await configGetFor('system.default_theme', teamId) ?? 'signal-ink'
    : await configGet('system.default_theme') ?? 'signal-ink'
  return String(v)
}
export async function systemInviteCode(): Promise<string> {
  return String(await configGet('system.invite_code') ?? '')
}
/** 列表卡内混合时间线条数上限（system.list_activity_count）。夹取与缺省全走 canon，
 *  落地板只消费本函数——客户端不感知 N（条数在服务端裁）。 */
export async function listActivityCount(teamId?: number | null): Promise<number> {
  return Math.floor(await _numClamped('system.list_activity_count', teamId))
}
/**
 * 限流阈值统一读取：回落值取自 canon 的 `default`（不在代码里写第二份字面量，铁律 2.6/2.13）。
 * 非有限数/非正数一律回落——阈值若为 NaN，`count > NaN` 恒 false → 限流静默失效。
 */
async function _rateLimitPerMin(key: string): Promise<number> {
  const fallback = Number(CONFIG_KEYS_MAP.get(key)?.default ?? 0)
  const n = Number(await configGet(key))
  return Number.isFinite(n) && n > 0 ? n : fallback
}
/** POST /api 主入口 IP 粗粒度限流阈值（次/分钟）——消费方 start/routes.ts。 */
export async function systemApiRateLimitPerMin(): Promise<number> {
  return _rateLimitPerMin('system.api_rate_limit_per_min')
}
/** 登录类 action IP 严桶阈值（次/分钟）——消费方 start/routes.ts。 */
export async function systemLoginRateLimitPerMin(): Promise<number> {
  return _rateLimitPerMin('system.login_rate_limit_per_min')
}
/** AI 计费类 action 桶阈值（次/分钟，按 IP+userId）——消费方 start/routes.ts。 */
export async function systemAiRateLimitPerMin(): Promise<number> {
  return _rateLimitPerMin('system.ai_rate_limit_per_min')
}

// ── 凭证类便捷函数（DB → env fallback → canon 默认空串）──
// env key 映射保持与 deploy.sh/canon.secrets.yaml 一致，兼容现有部署。
// 敏感字段（secret/api_key）在 admin-config.ts 的 configList 返回时做 mask。

/** 通用 helper：DB 值为空时回退 env，再空则返回默认 */
async function _configOrEnv(key: string, envKey: string, defaultVal: string = ''): Promise<string> {
  const v = await configGet(key)
  if (v != null && String(v).trim()) return String(v)
  const envV = process.env[envKey]
  if (envV && envV.trim()) return envV.trim()
  return defaultVal
}

// 微信
export async function wechatAppId(): Promise<string> {
  return _configOrEnv('wechat.app_id', 'WECHAT_APPID')
}
export async function wechatAppSecret(): Promise<string> {
  return _configOrEnv('wechat.app_secret', 'WECHAT_SECRET')
}

// 飞书
export async function feishuAppId(): Promise<string> {
  return _configOrEnv('feishu.app_id', 'FEISHU_APP_ID')
}
export async function feishuAppSecret(): Promise<string> {
  return _configOrEnv('feishu.app_secret', 'FEISHU_APP_SECRET')
}
export async function feishuAlertWebhook(): Promise<string> {
  return _configOrEnv('feishu.alert_webhook', 'FEISHU_WEBHOOK')
}

// 千问 AI
export async function aiQwenApiKey(): Promise<string> {
  return _configOrEnv('ai.qwen_api_key', 'QWEN_API_KEY')
}
export async function aiQwenHost(): Promise<string> {
  return _configOrEnv('ai.qwen_host', 'QWEN_HOST', 'https://dashscope.aliyuncs.com/compatible-mode/v1')
}
export async function aiQwenVlModel(): Promise<string> {
  return _configOrEnv('ai.qwen_vl_model', 'QWEN_VL_MODEL', 'qwen-vl-plus')
}
export async function aiQwenTurboModel(): Promise<string> {
  return _configOrEnv('ai.qwen_turbo_model', 'QWEN_TURBO_MODEL', 'qwen-turbo')
}
/**
 * 单次 AI 外呼超时（毫秒）。数值域夹取＝canon 的 min/max/multiple_of。
 * 与上面四项凭据不同，本键**不查 env**（读侧是 `_numClamped` 而非 `_configOrEnv`），
 * 原因见 `canon.d/config.yaml` 的 `ai.qwen_timeout_ms` 注释。
 */
export async function aiQwenTimeoutMs(): Promise<number> {
  return _numClamped('ai.qwen_timeout_ms')
}
/**
 * 一次提交内全部 image 字段 AI 核验的整请求预算（毫秒）＝PD-05-A 的「预算」半面。
 * 与上面那枚的区别＝作用域：`ai.qwen_timeout_ms` 掐单条外呼，本键掐整请求——到点未收口的字段
 * 直接按降级转人工（`FormSubmissionService.inspect` 消费），在途外呼不撤回。
 * 取值域夹取同走 canon 的 min/max/multiple_of，读侧同样**不查 env**（原因见 `aiQwenTimeoutMs` 注释）。
 */
export async function aiInspectRequestBudgetMs(): Promise<number> {
  return _numClamped('ai.inspect_request_budget_ms')
}

// ── 副作用订阅注册（server 启动时 events.ts 调用一次；幂等）──
// ConfigService 本身只管存取 + emit，副作用由订阅者注册，避免硬编码 key 条件分支。
// 未来千问凭证/飞书 key 等也在此文件内追加订阅（不污染 ConfigService.configSet 主逻辑）。
let _listenersRegistered = false
export function registerConfigListeners(): void {
  if (_listenersRegistered) return
  _listenersRegistered = true

  // system.invite_code 变更 → 清理所有邀请登录 token（下次请求 401 自动踢下线）
  onConfigUpdate(['system.invite_code'], async () => {
    try {
      // Lucid delete() 在类型面落回 knex 的 any[]（驱动实际回 ResultSetHeader），需经 unknown 中转断言
      const { affectedRows } = (await AdminSessions.query().where('source', 'invite').delete()) as unknown as WriteResult
      if (affectedRows > 0) {
        logger.info({ swept: affectedRows }, '[ConfigListeners] invite_code changed → swept invite sessions')
      }
    } catch (e) {
      logger.error({ err: String(e) }, '[ConfigListeners] sweep invite sessions failed (non-fatal)')
    }
  })
}
