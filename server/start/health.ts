// start/health.ts — 框架级健康检查配置（就绪面与观测面分开设）
// /health: 就绪面 —— 只判 DB 连通性 + 进程存活
// /health/resources: 观测面 —— 内存 + 磁盘水位
// /healthy: 安全基线检查（HOST/trustProxy/CORS/ENV 等审计加固项）
//
// 拆分口径：`scripts/deploy-ecs.sh` 的就绪探针打的是 `/health`
// （`curl -sf`，60×2s 内拿不到 2xx 即自动回滚）。内存与磁盘属**容量水位**——机器总内存只有
// 1.87G 时 RSS 常态贴着 fail 线，把它放进就绪判定，等于让「一次正常的内存波动」拥有
// 把健康实例踢出流量并触发回滚的权力。故：
//   - `/health` 只留 DB（DB 挂 = 真的不可服务，503 该杀）；
//   - 内存/磁盘进 `/health/resources`，越线只在响应体的 `code`/`checks[].status` 上反映，
//     HTTP 状态恒 200，任何自动化就绪判定都不消费它。
import {
  HealthChecks,
  MemoryHeapCheck,
  MemoryRSSCheck,
  DiskSpaceCheck,
} from '@adonisjs/core/health'
import { DbCheck } from '@adonisjs/lucid/database'
import db from '@adonisjs/lucid/services/db'
import { SecurityBaselineCheck } from '../app/health_checks/security_baseline_check.js'

/** 就绪面：`/health` 的唯一消费方是发布就绪探针，判据必须与容量水位无关。 */
export const healthChecks = new HealthChecks().register([
  new DbCheck(db.connection()),
])

/** 观测面：`/health/resources`，恒 200，越线只体现在报告里，不参与就绪判定。 */
export const resourceChecks = new HealthChecks().register([
  // 阈值一律写显式字面量，不靠框架默认档——这三个数决定观测报告判不判红，
  // 属于「看不见但会误杀」的配置，必须落在纸面上。
  // ⚠️ 单位必须是 `'N mb'` 字符串——`failWhenExceeds(350)` 会被当 350 **字节**，直接把检查钉死为 fail。
  new MemoryHeapCheck().failWhenExceeds('300 mb').warnWhenExceeds('250 mb'),
  new MemoryRSSCheck().failWhenExceeds('350 mb').warnWhenExceeds('320 mb'),
  // 失败阈值调到 95%：生产环境磁盘 90%+ 属常见（静态资源/日志累积）
  new DiskSpaceCheck().failWhenExceeds(95).warnWhenExceeds(90),
])

// 安全基线检查（独立于 healthChecks，供 /healthy 端点）
export const securityChecks = new HealthChecks().register([
  new SecurityBaselineCheck(),
])
