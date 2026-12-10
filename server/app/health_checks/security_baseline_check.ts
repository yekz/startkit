// app/health_checks/security_baseline_check.ts
// 运行时安全基线检查——验证审计加固项是否生效
import { BaseCheck, Result } from '@adonisjs/core/health'

/**
 * 安全基线检查项——prod 环境下全部必须通过
 * 每个 check 返回一个 Result（ok 或 failed），最终 report 聚合
 */
export class SecurityBaselineCheck extends BaseCheck {
  name = 'security-baseline'
  identifier = 'security_baseline'

  async run(): Promise<Result> {
    const checks: { label: string; ok: boolean; detail?: string }[] = []

    // 1. HOST 不应绑定 0.0.0.0（公网暴露）
    const host = process.env.HOST || '0.0.0.0'
    checks.push({
      label: 'HOST not 0.0.0.0',
      ok: host !== '0.0.0.0',
      detail: `HOST=${host}`,
    })

    // 2. NODE_ENV 应为 production（非 dev）
    const isProd = process.env.NODE_ENV === 'production'
    checks.push({
      label: 'NODE_ENV=production',
      ok: isProd,
      detail: `NODE_ENV=${process.env.NODE_ENV}`,
    })

    // 3. HEALTH_CHECK_TOKEN 应在 prod 配好（L1 health 端点 token 认证）
    const healthToken = process.env.HEALTH_CHECK_TOKEN
    checks.push({
      label: 'HEALTH_CHECK_TOKEN configured',
      ok: !!healthToken && healthToken.length >= 16,
      detail: healthToken ? '✓ set' : '✗ missing',
    })

    // 4. APP_KEY 不应是默认值
    const appKey = process.env.APP_KEY
    checks.push({
      label: 'APP_KEY not default',
      ok: !!appKey && appKey !== 'you-will-change-this-in-production',
      detail: appKey ? `length=${appKey.length}` : '✗ missing',
    })

    // 5. MySQL 连接参数应配置完整（D-13 单 mysql 连接，无 SQLite）
    const dbHost = process.env.DB_HOST || ''
    const dbUser = process.env.DB_USER || ''
    const dbPassword = process.env.DB_PASSWORD || ''
    const dbDatabase = process.env.DB_DATABASE || ''
    checks.push({
      label: 'MySQL 连接参数完整',
      ok: !!dbHost && !!dbUser && !!dbPassword && !!dbDatabase,
      detail: dbHost
        ? `host=${dbHost} user=${dbUser} db=${dbDatabase} password=${dbPassword ? '✓ set' : '✗ missing'}`
        : '✗ DB_HOST not set',
    })

    const failed = checks.filter((c) => !c.ok)
    const passed = checks.filter((c) => c.ok)

    const message =
      failed.length === 0
        ? `All ${checks.length} baseline checks passed`
        : `${failed.length}/${checks.length} failed: ${failed.map((f) => f.label).join(', ')}`

    const result = failed.length === 0
      ? Result.ok(message)
      : Result.failed(message, new Error(message))

    ;result.setMetaData({
      total: checks.length,
      passed: passed.length,
      failed: failed.length,
      checks,
    })

    return result
  }
}
