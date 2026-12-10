// database/factories/admin_login_qrs_factory.ts — 后台登录二维码 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：status、device_id、created_at
// status 枚举 admin_login_qr_status：pending / confirmed / rejected / expired（canon.d/data.enums.yaml:1-11）
//
// 登录码口径（AdminController.ts:36,47-52 genQrCode）：从 QR_CODE_CHARS 随机取 8 位，
//   字符集 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' 刻意剔除易混的 0/O/1/I。
//   ⚠️ 不是 6 位数字——util.genCode(6) 只服务 UserController 的 bind_code（UserController.ts:84），与本表无关。
//   前端二维码文本 = `SYT-LOGIN:${code}`（AdminController.ts:173），5 分钟有效（:157），
//   同设备新建时先删旧 pending（:151-154）。
//
// ⚠️ 所有 datetime 列一律落**东八区裸串** `YYYY-MM-DD HH:mm:ss`：
//   config/database.ts 开了 `dateStrings: true` + `timezone: '+08:00'`，DB 读回的就是这个形态；
//   模型 prepare 钩子 normalizeDateTime 也会把任意输入归一成它。
//   裸串同时保证「factory 产出 == 落库值 == 代码读到值」三者一致。
//   ⚠️ 不要塞 Date 对象或 `new Date().toISOString()`（…Z 结尾）：
//   过期判定是**字符串比较**（AdminController.ts:192 `rec.expires_at < nowStr`），
//   'Z'(0x5A) > '+'(0x2B) > ' '(0x20)，非裸串会让过期分支永远跑不到。
import AdminLoginQrs from '../../app/models/AdminLoginQrs.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 登录码字符表（逐字对齐 AdminController.ts:36 QR_CODE_CHARS，去 0/O/1/I） */
const QR_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 后台登录设备标识 */
const DEVICE_IDS = ['web-7f3a91c2', 'web-2b8e04d1', 'pc-a1c3e5f7', 'mac-9d2b4f60']

const MINUTE_MS = 60 * 1000

/** 8 位登录码（与 genQrCode 同字符集、同长度） */
const genQrCode = (): string =>
  Array.from(
    { length: 8 },
    () => QR_CODE_CHARS[faker.number.int({ min: 0, max: QR_CODE_CHARS.length - 1 })],
  ).join('')

/** 东八区裸串 `YYYY-MM-DD HH:mm:ss`（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

export const AdminLoginQrsFactory = factory.define(AdminLoginQrs, () => {
  return {
    // —— NOT NULL ——
    status: 'pending',
    device_id: faker.helpers.arrayElement(DEVICE_IDS),
    created_at: east8(),
    // —— 外键（nullable：按全队裁决填 null，由 seeder merge 注入真实 ID）——
    user_id: null,     // nullable；由 seeder merge 注入（pending 未消费，本就无用户）
    // —— nullable ——
    code: genQrCode(),
    expires_at: east8(5 * MINUTE_MS),   // 5 分钟有效（AdminController.ts:157）
    consumed_at: null,                     // 未消费
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('pending', (row) => {
    row.status = 'pending'
    row.user_id = null          // 未消费时无用户
    row.expires_at = east8(5 * MINUTE_MS)
    row.consumed_at = null
  })
  .state('confirmed', (row) => {
    // 小程序端扫码确认，扫码者须通过 canAccessAdminConsole（AuthController.ts:305-318）
    row.status = 'confirmed'
    row.expires_at = east8(5 * MINUTE_MS)
    row.consumed_at = east8()   // checkLoginQr 据此判「已被其他设备领取」
  })
  .state('rejected', (row) => {
    // 扫码者无后台登录资格 → 置 rejected（AuthController.ts:306-313）
    row.status = 'rejected'
    row.consumed_at = null
  })
  .state('expired', (row) => {
    row.status = 'expired'
    row.user_id = null
    row.expires_at = east8(-5 * MINUTE_MS)
    row.consumed_at = null
  })
  .build()
