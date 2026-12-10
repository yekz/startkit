// database/factories/user_prefs_factory.ts — 用户偏好 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：无（全列可空）
//
// 每用户 1 条（按 user_id 查询，UserPrefsController.ts:12 / :41）。
// ⚠️ prefs 是**白名单过滤**的（UserPrefsController.ts:6 ALLOWED_KEYS）：
//      style / theme / baseColor / mode / font / fontHeading / radius / menuColor / menuAccent
//   白名单外的键会被**静默丢弃**（:34-37），写成 notify / lang 等一律无效。
//   set 是**整体覆盖**语义（:47），不是增量 merge。
// openid 与 user_id 双写（:47-52）：openid 为冗余查询列，user_id 为 INTEGER 化后的隔离键。
import UserPrefs from '../../app/models/UserPrefs.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/** 主体色（白名单 baseColor / menuColor / menuAccent） */
const COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#0EA5E9']
/** 主题（白名单 theme） */
const THEMES = ['light', 'dark', 'auto']
/** 显示模式（白名单 mode） */
const MODES = ['comfortable', 'compact']
/** 字号（白名单 font / fontHeading） */
const FONTS = ['system', 'sans', 'serif']
/** 圆角（白名单 radius） */
const RADIUS = ['0', '4', '8', '12']

/** 生成一份仅含白名单键的偏好对象 */
const genPrefs = (): Record<string, unknown> => ({
  theme: faker.helpers.arrayElement(THEMES),
  mode: faker.helpers.arrayElement(MODES),
  baseColor: faker.helpers.arrayElement(COLORS),
  menuColor: faker.helpers.arrayElement(COLORS),
  menuAccent: faker.helpers.arrayElement(COLORS),
  font: faker.helpers.arrayElement(FONTS),
  fontHeading: faker.helpers.arrayElement(FONTS),
  radius: faker.helpers.arrayElement(RADIUS),
  style: faker.helpers.arrayElement(['default', 'rounded', 'outlined']),
})

export const UserPrefsFactory = factory.define(UserPrefs, () => {
  return {
    // —— 外键（nullable：按全队裁决填 null，由 seeder merge 注入真实 ID）——
    user_id: undefined,     // nullable；由 seeder merge 注入
    // —— 业务列 ——
    openid: `o${faker.string.alphanumeric(27)}`,   // 微信 openid 形态（与 user_id 双写）
    prefs: JSON.stringify(genPrefs()),
    updated_at: east8(-faker.number.int({ min: 0, max: 90 * 24 * 60 * 60 * 1000 })),
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('dark', (row) => {
    row.prefs = JSON.stringify({ ...genPrefs(), theme: 'dark' })
  })
  .state('light', (row) => {
    row.prefs = JSON.stringify({ ...genPrefs(), theme: 'light' })
  })
  .state('minimal', (row) => {
    // 仅设置了主题一项（其余键缺失，读取时就是 undefined）
    row.prefs = JSON.stringify({ theme: 'light' })
  })
  .build()
