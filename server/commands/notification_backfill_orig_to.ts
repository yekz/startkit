// commands/notification_backfill_orig_to.ts
// 回填抄送副本的「原收件人」姓名快照（通知姓名单源批的生产数据面残余①）。
//
// 背景：`notification.ts` 的抄送副本把原收件人姓名以**文本快照**落进 `content` 后缀
// `（原收件人：X）` 和 `data_json.orig_to.value`。X 取的是当时 `actorNameOf(原收件人行)` 的结果，
// 而那时原收件人还没有 display_name，只有占位 nickname「微信用户」⇒ 现网这些副本照旧显示占位。
// 新代码只影响新通知，历史行须回填。
//
// ⚠️ 姓名取哪一行的 user_id：副本行的 `user_id` 是**抄送人**，不是原收件人。原收件人 id 不落在
// 副本行上，只能由同一次 `createNotification` 的**主行**配对找回。按副本自身 user_id 取名会把抄送人
// 写成原收件人（实测会全批错成抄送人名），故本命令一律走配对，且配对不唯一即跳过。
//
// 配对判据（两级收窄，与行的先后位置无关）：候选主行 = 同 notify_type/team/actor ＋ created_at
// 相差 ≤3 秒 ＋ content 不带「原收件人」后缀；① 正文逐字等值（副本去掉「（原收件人：X）」后缀
// 即主行正文）；② 在①的候选里再按 `data_json` 剥掉 `orig_to` 后的**规范化 JSON 逐字等值**收窄。
// ②无命中时退回①（主行可能不带负载；退回不放宽「唯一性」这一条）；两级收窄后仍是多个不同收件人
// 则跳过并判「禁猜」。
//
// 用法：
//   node ace notify:backfill-orig-to            # dry-run，只打改前/改后对照，零写入
//   node ace notify:backfill-orig-to --apply    # 真正写库（不可逆生产写，须老板逐批授权）
//
// 幂等：谓词是「快照仍等于占位」，写完后该行不再命中；重复执行 0 写入。
//
// 判据面由 `server/tests/notification_backfill_orig_to.spec.ts` 七例钉住（复刻生产真实行形态）。
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import db from '@adonisjs/lucid/services/db'

/** 副本快照里的占位形态：content 后缀与 orig_to.value 同值 */
const PLACEHOLDER = '微信用户'
const SUFFIX = `（原收件人：${PLACEHOLDER}）`
/** 主行配对窗口（秒）——同一次 createNotification 内主行与副本相隔毫秒级，留 3s 冗余 */
const PAIR_WINDOW_SECONDS = 3

/** 命令用到的查询出口（生产传 `db`，测试传同一枚 Lucid db 服务） */
export interface BackfillDb {
  rawQuery(sql: string, bindings?: unknown[]): Promise<unknown>
}

export interface BackfillResult {
  /** 命中占位谓词的副本行 id */
  matchedIds: number[]
  /** 实际改写（dry-run 下为「将要改写」）条数 */
  changed: number
  /** 跳过明细与理由 */
  skipped: Array<{ id: number; why: string }>
}

/** mysql2 下 rawQuery 解析为 [rows, fields]，整包当行数组用会取到字段元数据 */
async function rowsOf(client: BackfillDb, sql: string, bindings?: unknown[]): Promise<any[]> {
  const res = await client.rawQuery(sql, bindings)
  return (Array.isArray(res) ? res[0] : res) as any[]
}

/** 解析 `data_json`：空／非法一律 undefined（undefined 与 undefined 视为等值） */
function parsePayload(raw: unknown): Record<string, unknown> | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined
  try {
    const parsed = JSON.parse(String(raw))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

/** 剥掉抄送快照键后的规范化 JSON 串：键序无关，数组序保留；无负载为空串 */
function payloadFingerprint(data: Record<string, unknown> | undefined): string {
  if (!data) return ''
  const { orig_to: _origTo, ...rest } = data
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical)
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, canonical(v)]),
      )
    }
    return value
  }
  return JSON.stringify(canonical(rest))
}

/** 副本正文去掉占位后缀＝主行正文（后缀可能出现在任意位置，一律剔除） */
const mainContentOf = (copyContent: string): string => copyContent.replaceAll(SUFFIX, '')

export async function runBackfill(
  client: BackfillDb,
  opts: { write: boolean; limit?: number; log: (message: string) => void },
): Promise<BackfillResult> {
  const write = opts.write === true
  const limit = Number.isInteger(opts.limit) && (opts.limit as number) > 0 ? (opts.limit as number) : 500

  const copies = await rowsOf(
    client,
    `SELECT \`id\`, \`user_id\`, \`actor_user_id\`, \`team_id\`, \`notify_type\`, \`created_at\`,
            \`content\`, \`data_json\`
       FROM \`notifications\`
      WHERE \`content\` LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(\`data_json\`, '$.orig_to.value')) = ?
      ORDER BY \`id\` ASC
      LIMIT ?`,
    [`%${SUFFIX}%`, PLACEHOLDER, limit],
  )
  opts.log(`命中副本：${copies.length} 条${write ? '（--apply：将写库）' : '（dry-run：零写入）'}`)

  let changed = 0
  const skipped: Array<{ id: number; why: string }> = []
  const matchedIds: number[] = []

  for (const c of copies) {
    const id = Number(c.id)
    matchedIds.push(id)

    // ① 配回主行（原收件人所在行）：SQL 只按「同批」粗筛，正文与两级判据在 JS 侧逐字比
    const candidates = await rowsOf(
      client,
      `SELECT \`id\`, \`user_id\`, \`content\`, \`data_json\`,
              ABS(TIMESTAMPDIFF(SECOND, \`created_at\`, ?)) AS \`gap\`
         FROM \`notifications\`
        WHERE \`id\` <> ?
          AND \`notify_type\` = ?
          AND (\`team_id\` = ? OR (\`team_id\` IS NULL AND ? IS NULL))
          AND (\`actor_user_id\` = ? OR (\`actor_user_id\` IS NULL AND ? IS NULL))
          AND \`content\` NOT LIKE '%原收件人%'
          AND ABS(TIMESTAMPDIFF(SECOND, \`created_at\`, ?)) <= ?
        ORDER BY \`gap\` ASC, \`id\` ASC
        LIMIT 50`,
      [c.created_at, id, c.notify_type, c.team_id, c.team_id, c.actor_user_id, c.actor_user_id,
        c.created_at, PAIR_WINDOW_SECONDS],
    )
    const expectedContent = mainContentOf(String(c.content ?? ''))
    const byContent = candidates.filter((m) => String(m.content ?? '') === expectedContent)
    if (byContent.length === 0) {
      skipped.push({ id, why: '窗口内无正文逐字等值的主行（原收件人 id 不可考）' })
      continue
    }
    const copyFp = payloadFingerprint(parsePayload(c.data_json))
    const byPayload = byContent.filter((m) => payloadFingerprint(parsePayload(m.data_json)) === copyFp)
    const matched = byPayload.length > 0 ? byPayload : byContent
    const recipientIds = new Set(matched.map((m) => Number(m.user_id)))
    if (recipientIds.size > 1) {
      skipped.push({ id, why: `主行不唯一且收件人不同（${[...recipientIds].join('/')}），禁猜` })
      continue
    }
    const origUserId = Number(matched[0].user_id)

    // ② 取原收件人现名（display_name → nickname，与 actorNameOf 同口径）
    const users = await rowsOf(
      client,
      'SELECT `display_name`, `nickname` FROM `users` WHERE `id` = ? LIMIT 1',
      [origUserId],
    )
    const u = users[0]
    const name = String((typeof u?.display_name === 'string' && u.display_name)
      || (typeof u?.nickname === 'string' && u.nickname)
      || '')
    if (!name || name === PLACEHOLDER) {
      skipped.push({ id, why: `原收件人 user#${origUserId} 现名仍为空/占位，无可回填值` })
      continue
    }

    // ③ 组装修复后的两列
    const newContent = String(c.content ?? '').replaceAll(SUFFIX, `（原收件人：${name}）`)
    let data: Record<string, unknown> | undefined
    try {
      data = c.data_json ? JSON.parse(String(c.data_json)) : undefined
    } catch {
      data = undefined
    }
    const origTo = (data as any)?.orig_to
    const dataChanged = !!(data && origTo && typeof origTo === 'object' && origTo.value !== name)
    if (origTo && typeof origTo === 'object') origTo.value = name
    const newDataJson = data ? JSON.stringify(data) : undefined

    if (newContent === String(c.content ?? '') && !dataChanged) {
      skipped.push({ id, why: `已是现名（${name}），无需写` })
      continue
    }

    changed++
    opts.log(
      `#${id} 抄送人 user#${c.user_id} ← 原收件人 user#${origUserId}（主行 #${matched[0].id}）\n` +
      `   content 改前：${String(c.content ?? '').slice(0, 80)}\n` +
      `   content 改后：${newContent.slice(0, 80)}` +
      (newDataJson ? `\n   data_json.orig_to → ${name}` : ''),
    )

    if (write) {
      const sets: string[] = []
      const binds: unknown[] = []
      if (newContent !== String(c.content ?? '')) {
        sets.push('`content` = ?')
        binds.push(newContent)
      }
      if (newDataJson !== undefined && dataChanged) {
        sets.push('`data_json` = ?')
        binds.push(newDataJson)
      }
      if (!sets.length) continue
      binds.push(id)
      await client.rawQuery(`UPDATE \`notifications\` SET ${sets.join(', ')} WHERE \`id\` = ?`, binds)
    }
  }

  opts.log(
    `${write ? '已写入' : '待写入'}：${changed} 条 · 跳过 ${skipped.length} 条` +
    (write ? '' : '（dry-run，加 --apply 才写库）'),
  )
  for (const s of skipped) opts.log(`⏭️  跳过 #${s.id}：${s.why}`)

  return { matchedIds, changed, skipped }
}

export default class NotificationBackfillOrigTo extends BaseCommand {
  static override commandName = 'notify:backfill-orig-to'
  static override description = '回填通知抄送副本的「原收件人」姓名快照（默认 dry-run，--apply 才写库）'

  static override options: CommandOptions = {
    startApp: true,
    staysAlive: false,
  }

  @flags.boolean({ description: '真正写库（缺省只打对照）' })
  declare apply: boolean

  @flags.number({ description: '单次最多处理条数（默认 500）' })
  declare limit: number | undefined

  override async run() {
    await runBackfill(db, {
      write: this.apply === true,
      limit: this.limit,
      log: (message) => this.logger.info(message),
    })
  }
}
