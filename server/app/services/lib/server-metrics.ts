// app/services/lib/server-metrics.ts — 服务端自定义指标的单源出口
//
// 【为什么存在】OD-01「服务端异常发现链路断裂」的第三条症状是全仓零指标出口：`error_log`
// 表能回答「出过什么错」，回答不了「出错率多少、哪个动作在恶化、有没有变多」——仓内
// `Counter(` / `Histogram(` 与 `/metrics` 在后端命中数为 0，等于任何趋势判断都没有数据源。
// 选型按「甲」：复用树内已装并已接线的 OpenTelemetry
// （`bin/server.ts` → `bin/otel.ts` → `config/otel.ts`），既不新增指标库，也不开 `/metrics`
// 路由（新增路由命中 `routes` 冻结层）。出口目标为 `OTEL_EXPORTER_OTLP_ENDPOINT`，
// 未配时 OTel 全局 API 退化为 no-op，本文件的调用点对请求零影响。
//
// 【铁律】指标名只在本文件出现一次，消费方一律调下方具名函数——不在业务代码里
// `getMeter()` 自建。理由与词表漂移同源：名字散在各处就无法在 collector 侧建看板与告警，
// 两个同名不同义的计数器没人会发现。机器守卫 = `tests/test_server_metrics_outlet.py`。
import { metrics, type Counter } from '@opentelemetry/api'
import logger from '@adonisjs/core/services/logger'

/** meter 名（collector 侧的来源标识）。 */
const METER_NAME = 'app.server'

/** 异常落库计数（每次写入 error_log 服务端行 +1）。 */
const EXCEPTION_RECORDED = 'server.exception.recorded'
/** error_log 写库自身失败计数——这条腿一红就意味着「异常发生了但没人知道」。 */
const EXCEPTION_WRITE_FAILED = 'server.exception.write_failed'

const _counters: Record<string, Counter> = {}

/** 惰性取计数器（首次使用时 SDK 已注册；取不到就返回 null，绝不外抛）。 */
function counter(name: string): Counter | null {
  const cached = _counters[name]
  if (cached) return cached
  try {
    const created = metrics.getMeter(METER_NAME).createCounter(name)
    _counters[name] = created
    return created
  } catch (e: unknown) {
    // 指标是旁路能力，建不出计数器不影响业务；留痕级别用 debug，免得自身变成新的告警源
    logger.debug({ err: e, name }, '[metrics] 计数器创建失败（旁路，不影响请求）')
    return null
  }
}

/**
 * 把动作名归一成低基数维度：`item.create` → `item`，`POST /api` → `api`。
 * 直接拿全动作名当属性会让时间序列条数随动作数线性膨胀，看板与告警都没法写。
 */
export function metricDomainOf(action: string): string {
  const head = action.split('.')[0]?.trim() || ''
  if (head && head !== action) return head
  const slash = action.split('/').filter(Boolean).pop() || ''
  return (slash || 'other').toLowerCase().replace(/[^a-z0-9_]/g, '_')
}

/** 异常已写入 error_log（handler 与 `POST /api` 兜底 catch 两条腿共用）。 */
export function incExceptionRecorded(action: string): void {
  counter(EXCEPTION_RECORDED)?.add(1, { domain: metricDomainOf(action) })
}

/** error_log 落库失败（与 error_log 表本身互斥：这条计数涨了，表里却没有对应行）。 */
export function incExceptionWriteFailed(): void {
  counter(EXCEPTION_WRITE_FAILED)?.add(1)
}
