// database/factories/serial_counters_factory.ts — 流水号计数器 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：team_id
//
// 语义（唯一权威实现 LeaveService.ts:137-153 nextLeaveSerial）：
//   day = 东八区当天 `YYYYMMDD`（now().slice(0,10).replace(/-/g,'')）
//   seq = 当天已用序号，**每店每天一行**，原子 inc 递增。
//   单号 = `${day}${String(seq).padStart(4,'0')}` → 形如 `202609020007`。
//   无行时首次创建 seq=1（nextSeq = row ? row.seq+1 : 1），
//   故**落库行的 seq 恒 ≥ 1**（seq=0 只可能来自外部手写，非本服务产出）。
import SerialCounters from '../../app/models/SerialCounters.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/** 东八区 YYYYMMDD（对齐 LeaveService.nextLeaveSerial 的 todayPrefix） */
const east8Day = (offsetDays = 0): string =>
  new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000 + 8 * 60 * 60 * 1000)
    .toISOString().slice(0, 10).replace(/-/g, '')

export const SerialCountersFactory = factory.define(SerialCounters, () => {
  return {
    // —— NOT NULL / 外键（占位；由 seeder merge 注入）——
    team_id: 0,       // 占位；由 seeder merge 注入
    // —— 业务列 ——
    day: east8Day(),
    seq: faker.number.int({ min: 1, max: 40 }),   // 当天已用序号，恒 ≥1
    // —— nullable ——
    updated_at: east8(),
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('today', (row) => { row.day = east8Day() })
  .state('yesterday', (row) => { row.day = east8Day(-1) })
  .state('justStarted', (row) => {
    // 当天刚发出第 1 个单号
    row.day = east8Day()
    row.seq = 1
  })
  .state('highTraffic', (row) => {
    // 当天单量较大，用于验证 4 位补零边界（seq 接近 9999 时单号会超 12 位）
    row.day = east8Day()
    row.seq = faker.number.int({ min: 100, max: 999 })
  })
  .build()
