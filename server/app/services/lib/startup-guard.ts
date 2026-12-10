// startup-guard.ts — 启动期配置守卫
//
// 只做「缺了就拒绝启动」的硬检查。不读数据库、不依赖 AdonisJS 服务，
// 因此可以在 Ignitor 之前 import（见 bin/server.ts）。
//
// 判据只放这里：同一件事不要在业务代码里再抄第二份默认值。

/** dev/test 专用缺省值；生产沿用等同没配置。 */
export const DEV_FALLBACK_C_SESSION_SECRET = 'dev-only-c-session-key'

/**
 * 生产环境必须显式配置 C_SESSION_SECRET。
 *
 * 缺省值只服务 dev/test。生产沿用会让所有实例共用同一把 C 端签名密钥，
 * 任何人都能伪造任意用户的 `c_` token。发现即拒绝启动，不带病上线。
 */
export function assertProductionSecrets(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return

  const secret = (env.C_SESSION_SECRET ?? '').trim()
  if (secret.length > 0 && secret !== DEV_FALLBACK_C_SESSION_SECRET) return

  throw new Error(
    '生产环境必须显式配置 C_SESSION_SECRET（当前为空或仍在用 dev 缺省值 ' +
      `"${DEV_FALLBACK_C_SESSION_SECRET}"）。` +
      ' 生成：openssl rand -hex 32；写入 ECS shared/.env 后重启。'
  )
}
