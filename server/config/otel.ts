// config/otel.ts — OpenTelemetry 配置
// ── exporter 切换 ──
//   ConsoleSpanExporter（开发无 collector）：debug: true
//   OTLP → Jaeger/Tempo/Collector：destinations.otlp() 配 endpoint（信号路径由 SDK 自动追加）
//   NODE_ENV=test 自动禁用（框架默认行为）
//
// signals 取 traces + metrics：metrics 是「服务端可算数的出口」（异常率、请求量、DB 耗时），
//   只开 traces 时 SDK 不注册 metric reader，自定义计数器（services/lib/server-metrics.ts）
//   与自动仪表全部落在无出口状态。logs 不开——留痕走 error_log 表与 pino，不在此出口重复记账。
// 出口目标 = OTEL_EXPORTER_OTLP_ENDPOINT（生产须在 shared/.env 配 + 一个 collector 接收端；
//   未配时本文件不创建 destination，指标调用退化为 no-op，不影响任何请求）。
import { defineConfig, destinations } from '@adonisjs/otel'

// 未设 NODE_ENV 时默认 development——本地直接 node bin/server.ts 启动最常见
const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase()
const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT

// 有 OTLP endpoint → 发到 collector；否则 development 用 ConsoleSpanExporter
const isDev = nodeEnv === 'development'
const debug = isDev && !otlpEndpoint

export default defineConfig({
  serviceName: 'see-you-tomorrow-server',
  serviceVersion: '1.0.0',
  environment: nodeEnv,

  debug,

  // 显式配置 OTLP destination（@adonisjs/otel 不会自动从 env 变量创建 exporter）
  ...(otlpEndpoint
    ? {
        destinations: {
          collector: destinations.otlp({
            endpoint: otlpEndpoint,
            headers: process.env.OTEL_EXPORTER_OTLP_HEADERS
              ? Object.fromEntries(
                  process.env.OTEL_EXPORTER_OTLP_HEADERS.split(',').map((kv) => {
                    const [k = '', v] = kv.trim().split('=')
                    return [k.trim(), v?.trim() ?? '']
                  }),
                )
              : undefined,
            signals: ['traces', 'metrics'],
          }),
        },
      }
    : {}),
})
