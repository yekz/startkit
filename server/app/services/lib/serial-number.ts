// serial-number.ts — 单号生成单源（「店铺 × 当日」自增序号）
//
// 背景：单号必须是「店铺 × 当日」的**原子**自增。
//   毫秒精度方案（如 `EXP-${Date.now().toString(36)}`）在同店同毫秒两笔提交时必然撞
//   `uk_exp_store_serial` → 提交直接 500（生产必然触发）。
//   同族的 `LeaveService.nextLeaveSerial` 若按「读 seq → 内存 +1 → 写回」无锁三段式实现，
//
// 为何用「单语句」而非「事务内 INSERT … ON DUPLICATE KEY UPDATE seq = seq + 1 后回读」：
//   后者需事务固定连接（`LAST_INSERT_ID()` 是会话级），事务会**持有行锁到提交**；
//   序号分配本可在一条语句内完成，无需为此多占一次「持有到提交」的连接。
//   ⚠️ 注意：序号分配与 `FlowEngine.resolveFlow` 的 60s 并发超时无关——
//   后者真因是事务内用裸 `db` 取第二条连接。单语句写法仍保留：少一次连接占用、少一次会话依赖。
// 实现：单条语句完成「递增 + 取回」，**不开事务、不占额外连接**：
//   ① 行已存在（常态）：`UPDATE … SET seq = LAST_INSERT_ID(seq + 1) WHERE team_id=? AND day=?`
//      —— MySQL 把 `LAST_INSERT_ID(expr)` 写进 OK 包的 last_insert_id，mysql2 以
//      `result.insertId` 回传，故**一条语句原子地**拿到本次分配的 seq，无会话依赖。
//      该语句持行锁至语句结束（autocommit 即释放），并发分配自然串行且互不重复。
//   ② 行不存在：`INSERT … VALUES (?, ?, 1)` → 本次 seq 恒为 1。
//      ⚠️ 不可用该 INSERT 的 `insertId` 当 seq——实测它是 `serial_counters.id` 的
//      AUTO_INCREMENT 值（探针实测返回 12 而非 1）。
//   ③ ②与并发方竞态（对方先插）→ `ER_DUP_ENTRY` → 回到 ① 重试（有界）。
//
// 语义边界：
//   - 唯一性有保证（同一 (team_id, day) 下每次调用取到互不相同的 seq）；
//   - 连续性**不**保证（调用方后续落库失败会烧掉一个号，属单号正常留空）；
//   - 与 `genId`/`genSecureToken`（随机主键）语义不同，禁互相替代。
import lucidDb from '@adonisjs/lucid/services/db'
import { now } from '../util.js'
import { isDuplicateKey } from './safe-error.js'

/** 东八区当日 `YYYYMMDD`（`now()` 为东八墙钟串） */
export function serialDayPrefix(): string {
  return now().slice(0, 10).replace(/-/g, '')
}

/** 无行插入与并发插入竞态的有限重试次数（正常至多 1 次） */
const ALLOC_MAX_ATTEMPTS = 5

/** UPDATE 语句回传的 mysql2 OkPacket 关注字段（rawQuery 结果行侧无声明，消费处按语句形状收窄） */
type UpdateOkPacket = { affectedRows?: number | string; insertId?: number | string }

/** 分配「店铺 × 当日」下一序号；day 一并返回，避免跨零点二次取日 */
async function allocSeq(teamId: number): Promise<{ day: string; seq: number }> {
  const day = serialDayPrefix()
  for (let attempt = 0; attempt < ALLOC_MAX_ATTEMPTS; attempt++) {
    // ① 行已存在：单语句原子递增 + 取回本次分配值
    const [updRes] = (await lucidDb.rawQuery(
      'UPDATE serial_counters SET seq = LAST_INSERT_ID(seq + 1) WHERE team_id = ? AND day = ?',
      [teamId, day],
    )) as UpdateOkPacket[]
    if (Number(updRes?.affectedRows ?? 0) === 1) {
      const seq = Number(updRes?.insertId ?? 0)
      if (seq >= 1) return { day, seq }
    }
    // ② 行不存在：建初值。seq 恒为 1（不可读 insertId——它是自增主键）
    try {
      await lucidDb.rawQuery(
        'INSERT INTO serial_counters (team_id, day, seq) VALUES (?, ?, 1)',
        [teamId, day],
      )
      return { day, seq: 1 }
    } catch (e) {
      // ③ 并发方抢先建行 → 回到 ① 走 UPDATE 路径；其它错误照抛
      if (!isDuplicateKey(e)) throw e
    }
  }
  throw new Error(`[serial-number] 序号分配失败（重试 ${ALLOC_MAX_ATTEMPTS} 次，team=${teamId} day=${day}）`)
}

/**
 * 取「店铺 × 当日」的下一个自增序号（纯数字，未补零）。
 */
export async function nextTeamDaySeq(teamId: number): Promise<number> {
  return (await allocSeq(teamId)).seq
}

/**
 * 生成完整单号：`<prefix><YYYYMMDD><4 位补零序号>`。
 */
export async function nextTeamDaySerial(teamId: number, prefix = ''): Promise<string> {
  const { day, seq } = await allocSeq(teamId)
  return `${prefix}${day}${String(seq).padStart(4, '0')}`
}
