// database/factories/error_log_factory.ts — 错误日志 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：无（全列可空）
//
// 两个真实写入点：
//   ① server 侧 —— 行形状与取值单源在 app/services/lib/error-log-record.ts，两处调用：
//      · app/exceptions/handler.ts（框架冒泡路径，仅 code >= 500 的意外错误入库，
//        业务错误 ApiError / 4xx 不入库，否则认证失败、参数校验失败会把表淹没）
//        action = `${method} ${url}`。
//      · app/controllers/ApiController.ts（POST /api 兜底 catch：该处吞掉异常后 handler 不再
//        触发，故自行落库）action = 本请求的 action 名。
//      source='server'、kind='exception'、client_source/client_type/page 恒 null。
//   ② client 侧 —— app/controllers/ClientController.ts:14-35（公开路由，登录前也可上报）：
//      action='client.error.report'、source='client'、kind='js'、
//      client_source ∈ { mp, web }、client_type ∈ { error, unhandledrejection }、page = 小程序页面路径。
//      批量上限 20 条（:11），非法值静默回落默认（:17-18）。
// 后台筛选口径（app/controllers/admin-config.ts errorLogList）＝canon 生成枚举
//   （canon.d/data.enums.yaml 的 error_log_source／error_log_kind，OD-04-A 前此处曾手抄
//   ['exception','defense','js','warn']，改 canon 时该副本不会红）。读写词表漂移由
//   tests/test_error_log_kind_alignment.py 拦截。
//
// 长度：message / stack 列已升 LONGTEXT（migration 129 · 修 ER_DATA_TOO_LONG Bug），
//   造数无需再裁剪；controller 仍按 500 / 2000 截断入库，足以保留诊断价值。
// 测试清理口径：team_id 有 FK（error_log_team_id_foreign）→ 在隔离店内触发过 5xx 的 spec，
//   teardown 必须先删本表该店行再删 teams，否则 teams 硬删报 ER_ROW_IS_REFERENCED_2。
import ErrorLog from '../../app/models/ErrorLog.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/** 服务端 5xx 报文（实际可超 255 字符，列已 LONGTEXT，不再裁剪） */
const SERVER_MESSAGES = [
  "Cannot read properties of undefined (reading 'team_id')",
  'MySQL 连接超时 ETIMEDOUT，查询已中断',
  'insert into `items` 违反外键约束：team_id 不存在',
  'Deadlock found when trying to get lock; try restarting transaction',
  'connect ECONNREFUSED 127.0.0.1:3306',
  'qwen API 返回 429 Too Many Requests，识别失败',
  '序列化 JSON 失败：Converting circular structure to JSON',
]

/** 前端异常报文（实际可超 255 字符，列已 LONGTEXT，不再裁剪） */
const CLIENT_MESSAGES = [
  'MiniProgram 页面 onLoad 未捕获异常',
  'wx.request:fail url not in domain list',
  "Cannot read property 'length' of null",
  'setData 数据量过大，渲染耗时 1200ms',
  'wx.getStorageSync 读取失败，key 不存在',
  'Component is not found in path pages/items/list/index',
  'unhandledrejection: Promise rejected without catch',
]

/** 真实 API 路径（action = `${method} ${url}`） */
const API_ROUTES = [
  '/api/items/list', '/api/items/create', '/api/items/update', '/api/items/consume',
  '/api/expenses/submit', '/api/expenses/review', '/api/leaves/request',
  '/api/tasks/today', '/api/tasks/submit', '/api/schedules/publish',
  '/api/teams/list', '/api/members/list', '/api/reports/get',
]

/** 小程序页面路径 */
const PAGES = [
  'pages/items/list/index',
  'pages/items/detail/index',
  'pages/expenses/form/index',
  'pages/tasks/today/index',
  'pages/schedules/week/index',
  'pages/mine/index',
]

/** 服务端堆栈（真实形态，列已 LONGTEXT，无需裁剪） */
const serverStack = (message: string): string =>
  `Error: ${message}\n    at async ${faker.helpers.arrayElement(['ItemsController', 'ExpensesController', 'TaskService', 'LeaveService'])}.ts:${faker.number.int({ min: 20, max: 400 })}`

export const ErrorLogFactory = factory.define(ErrorLog, () => {
  const message = faker.helpers.arrayElement(SERVER_MESSAGES)
  return {
    // —— 外键（nullable：按全队裁决填 null，由 seeder merge 注入真实 ID）——
    team_id: null,     // nullable；由 seeder merge 注入（客户端上报无店铺时本就是 NULL）
    user_id: null,      // nullable；由 seeder merge 注入
    // —— 业务列（默认 = server 侧未预期异常）——
    openid: `o${faker.string.alphanumeric(27)}`,   // 微信 openid 形态
    action: `${faker.helpers.arrayElement(['GET', 'POST'])} ${faker.helpers.arrayElement(API_ROUTES)}`,
    req_id: null,
    message,
    stack: serverStack(message),
    source: 'server',
    client_source: null,   // server 侧固定为 null
    kind: 'exception',
    client_type: null,     // server 侧固定为 null
    page: null,            // server 侧固定为 null
    created_at: east8(-faker.number.int({ min: 0, max: 7 * 24 * 60 * 60 * 1000 })),
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('client', (row) => {
    row.action = 'client.error.report'
    row.source = 'client'
    row.client_source = faker.helpers.arrayElement(['mp', 'web'])
    row.kind = 'js'
    row.client_type = faker.helpers.arrayElement(['error', 'unhandledrejection'])
    row.message = faker.helpers.arrayElement(CLIENT_MESSAGES)
    row.stack = `at ${faker.helpers.arrayElement(PAGES)}:${faker.number.int({ min: 1, max: 200 })}`
    row.page = faker.helpers.arrayElement(PAGES)
    row.req_id = null
  })
  .state('server', (row) => {
    const message = faker.helpers.arrayElement(SERVER_MESSAGES)
    row.action = `${faker.helpers.arrayElement(['GET', 'POST'])} ${faker.helpers.arrayElement(API_ROUTES)}`
    row.source = 'server'
    row.client_source = null
    row.kind = 'exception'
    row.client_type = null
    row.page = null
    row.message = message
    row.stack = serverStack(message)
  })
  .build()
