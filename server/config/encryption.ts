import { defineConfig, drivers } from '@adonisjs/core/encryption'

/**
 * Encryption config — adonisjs/core/app_provider 强制要求。
 * 生产环境从 APP_KEY 环境变量读取，开发环境用硬编码占位。
 */
// 生产环境缺 APP_KEY 必须显式报错（fail-fast），禁止静默回退弱密钥；
// 非生产环境保持弱密钥占位以便本地开发与测试。
function resolveAppKey(): string {
  const key = process.env.APP_KEY
  if (key) return key
  if (process.env.NODE_ENV === 'production') {
    throw new Error('生产环境必须配置 APP_KEY，禁止回退弱密钥')
  }
  return 'local-dev-key-not-for-production'
}

export default defineConfig({
  default: 'default',

  list: {
    default: drivers.aes256gcm({
      id: 'app',
      keys: [resolveAppKey()],
    }),
  },
})
