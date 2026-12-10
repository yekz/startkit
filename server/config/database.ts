import { defineConfig } from '@adonisjs/lucid'

// 测试环境：放宽 MySQL strict 模式（恢复 SQLite 宽松 INSERT 语义）。
// MySQL strict（STRICT_TRANS_TABLES）下，NOT NULL 列无 DEFAULT 时 fixture 漏传直接报错
// （Field 'display_name' doesn't have a default value 等）。测试 fixture 的职责是覆盖被测字段，
// 其余靠 schema 默认/隐式补齐——这是 SQLite 时代的正常行为。
// 用 knex pool.afterCreate 钩子让每个新连接自动 SET，一次配置处处生效。
// 生产/开发库保持默认 STRICT_TRANS_TABLES（真正的数据约束不能因测试而放宽）。
const isTestEnv = process.env.NODE_ENV === 'test'
const TEST_SQL_MODE = "NO_ENGINE_SUBSTITUTION,NO_ZERO_IN_DATE,NO_ZERO_DATE"

export default defineConfig({
  connection: 'mysql',

  connections: {
    mysql: {
      client: 'mysql2',
      connection: {
        host: process.env.DB_HOST || '127.0.0.1',
        port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_DATABASE || 'app_dev',
        timezone: '+08:00',
        dateStrings: true,
        charset: 'utf8mb4',
// mysql2 默认 DECIMAL 返回 string（避免精度丢失），
        // 但业务代码普遍按 number 处理（加减乘除 + assert.strictEqual）。
        // 开启 decimalNumbers: true → DECIMAL 列自动读为 number。
        // mysql2 只保留 20 位精度（JS number 限制），DECIMAL(14,3) 等远低于此阈值，安全。
        decimalNumbers: true,
      },
      pool: {
        min: 2,
        max: 10,
        acquireTimeoutMillis: 60000,
        // afterCreate：每个新连接建立后自动执行的初始化 SQL。
        // 仅测试环境放宽 sql_mode（单轨 MySQL + miniprogram 测试套件用），
        // 生产/开发保留 strict 语义。foreign_key_checks 不全局设 0——那只是 seed 时才需要关，
        // 业务测试不能被静默 FK 违规。
        ...(isTestEnv
          ? {
              afterCreate: (conn: any, done: (err?: Error | null) => void) => {
                try {
                  conn.query(
                    `SET SESSION sql_mode = '${TEST_SQL_MODE}'`,
                    (err: Error | null) => done(err)
                  )
                } catch (e: any) {
                  done(e)
                }
              },
            }
          : {}),
      },
      migrations: { naturalSort: true },
      debug: process.env.NODE_ENV !== 'production',
    },
  },
})
