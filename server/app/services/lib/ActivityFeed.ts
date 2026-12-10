// app/services/lib/ActivityFeed.ts — 列表卡内「最近进展 + 评论」混合时间线
// `system.list_activity_count` 配置（服务端裁剪，客户端不感知条数上限）。
//
// 事件口径与关注扇出完全同名（start/events.ts 的 EntityProgressPayload.kind + comment:added）：
// 「你被通知的那些事」= 「列表卡上看到的这些事」，两套视图不分叉。
// 零新表、零新列——评论读 comments 事实表，任务核验读 task_instances.verify_history。
import { DESC } from '../../canon-enums.generated.js'
import Comments from '../../models/Comments.js'
import Members from '../../models/Members.js'
import { CommentTransformer, type CommentDTO } from '../../transformers/comment.js'
import { listActivityCount } from '../ConfigService.js'

export type ActivityFeedKind = 'followup' | 'status' | 'verify' | 'comment'

/** 出网单条：字段即小程序 s-activity-feed 的入参形状 */
export interface ActivityFeedItem {
  kind: ActivityFeedKind
  /** 单行文案，服务端已按 TEXT_MAX 截断，前端直出 */
  text: string
  author_name: string
  /** 作者用户 id（批：卡内时间线作者走带头像的 s-user；四源各自补位见下，
   *  历史数据缺位（如核验 h.by 缺省）＝null，端上退纯名） */
  author_id: number | null
  /** 东八区裸串 YYYY-MM-DD HH:mm:ss（与 created_at 同形态），交 s-time 人性化渲染 */
  at: string
}

/** 正整数 id 原样，其余（缺失／非数／0）→ null（历史行缺位不为难渲染层） */
function idOrNull(v: unknown): number | null {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : null
}

/** 卡内一行装不下长文，与通知摘要同量级截断 */
const TEXT_MAX = 60

type Bucket = Map<string, ActivityFeedItem[]>

function cut(v: unknown): string {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim()
  return s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX)}…` : s
}

function push(bucket: Bucket, teamId: number | null, id: number, item: ActivityFeedItem): void {
  if (!Number.isInteger(id) || id <= 0) return
  const key = feedKey(teamId, id)
  const list = bucket.get(key) ?? []
  list.push(item)
  bucket.set(key, list)
}

/** 行所属租户（正整数），缺失／非数／0 ⇒ null（历史行缺位不参与租户配置查找） */
function teamIdOf(row: Record<string, unknown>): number | null {
  const n = Number(row.team_id)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * 分桶键 = 租户 + 单据 id。
 *
  * 只按 `module_id` 入桶会让「全部店铺」/ 平台跨租户列表里 A 店第 5 号单与 B 店第 5 号单
  * 共用一桶（评论互相挂错）。加租户前缀后单店路径输出不变，混合视图才真正隔离。
 */
function feedKey(teamId: number | null, id: number): string {
  return `${teamId ?? 0}:${id}`
}

/**
 * 「每组只取最新 n 行」的 SQL 谓词。
 *
 * 全仓零窗口函数、Lucid preload 也不支持 per-row limit，故用经典相关子查询
 * 「同组内比我新的行数 < n」。两种省事写法都不对：
 *   · whereIn 全量拉回再内存裁 —— 单量不变但历史条数无界，热单会拖垮整页；
 *   · 整条查询 limit(行数 × n) —— 一条热单吃满窗口，把邻单的动静挤没（跨行饥饿）。
 * 子查询按 (created_at, id) 定序，同秒并发也能稳定取前 n。
 */
function topPerGroupSql(table: string, groupCols: string[], softDeleted: boolean): string {
  const sameGroup = groupCols.map((c) => `x.\`${c}\` = \`${table}\`.\`${c}\``).join(' AND ')
  const newer =
    `(x.created_at > \`${table}\`.created_at` +
    ` OR (x.created_at = \`${table}\`.created_at AND x.id > \`${table}\`.id))`
  const alive = softDeleted ? ' AND x.deleted_at IS NULL' : ''
  return `(SELECT COUNT(*) FROM \`${table}\` x WHERE ${sameGroup}${alive} AND ${newer}) < ?`
}

/** 出网裁剪 + 正序：取时间倒序前 n 条，再翻回「旧→新」读作时间线 */
function trimAsc(items: ActivityFeedItem[] | undefined, n: number): ActivityFeedItem[] {
  return (items ?? [])
    .sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? 1 : -1))
    .slice(0, n)
    .reverse()
}

function uniqueIds(rows: Array<Record<string, unknown>>): number[] {
  return [...new Set(rows.map((r) => Number(r.id)).filter((x) => Number.isInteger(x) && x > 0))]
}

/** 评论事实 → 时间线条目（三域共用；user_name 走 CommentTransformer 单源，不在此重定义取名口径） */
function commentItem(dto: { content: string; user_id?: number; user_name?: string; created_at: string }): ActivityFeedItem {
  return {
    kind: 'comment',
    text: cut(dto.content) || '上传了图片',
    author_name: dto.user_name || '同事',
    author_id: idOrNull(dto.user_id),
    at: String(dto.created_at ?? ''),
  }
}

async function fetchComments(
  moduleType: 'task',
  ids: number[],
  teamIds: number[],
  n: number,
): Promise<Array<{ team_id: number; module_id: number; dto: CommentDTO }>> {
  const rows = await Comments.query()
    .whereIn('team_id', teamIds)
    .where('module_type', moduleType)
    .whereIn('module_id', ids)
    .preload('member')
    .whereRaw(topPerGroupSql('comments', ['team_id', 'module_type', 'module_id'], false), [n])
    .select('id', 'team_id', 'module_type', 'module_id', 'user_id', 'content', 'created_at')
  // user_name 口径收在 transformer，本模块不另立一套取名规则。
  // module_id 只用于把评论归到所属行（分桶键）；该锚键不出网，故与 DTO 并行返回，
  // 禁为凑分桶键把内部列加回出网面。team_id 同理：只做跨租户分桶键，不进 DTO。
  return rows.map((r) => ({
    team_id: Number(r.team_id),
    module_id: Number(r.module_id),
    dto: CommentTransformer.item(r),
  }))
}

/** 人员列（members.id）→ 展示名（口径 display_name → nickname → String(id)，同 TaskService.namesOfUserIds） */
async function userNames(ids: Iterable<unknown>): Promise<Map<number, string>> {
  const uniq = [...new Set([...ids].map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))]
  if (!uniq.length) return new Map()
  const rows = await Members.query().whereIn('id', uniq).select('id', 'display_name', 'nickname')
  return new Map(rows.map((m) => [Number(m.id), String(m.display_name || m.nickname || m.id)]))
}

function parseHistory(raw: unknown): Array<Record<string, unknown>> {
  const v = typeof raw === 'string' ? (() => { try { return JSON.parse(raw) } catch { return [] } })() : raw
  return Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>) : []
}

/**
 * 任务列表：核验记录（verify_history，出网已是数组）+ 评论两源合流。
  * 任务域没有独立跟进表，进展事实全在那列 JSON 里（不为此建 task_followups）。
 *
 * 【租户级 N】`system.list_activity_count` 是租户可覆盖键（scope=tenant）。
  *   不能只认「整页同一租户」：混合列表（全部店铺视图、平台跨租户列表）传 null 统一回落平台值，
  *   各店自己的覆盖被忽略——租户 A 配 3、B 配 8，混合视图却按平台值裁。
  *   按 `rows[i].team_id` 分桶，逐桶读该租户的 N（ConfigService 缓存键本就是 `key#t<teamId>`，
  *   同租户多行只读一次）。单店路径桶只有一个，N 取该租户。
 *   评论也按桶查（每店一条查询），避免不同店同号单的评论互相串桶。
 */
export async function attachTaskFeed(rows: Array<Record<string, unknown>>): Promise<void> {
  if (!rows.length) return

  // 行按租户分桶；无有效 team_id 的行单独成组，N 回落平台值
  const rowsByTeam = new Map<number, Array<Record<string, unknown>>>()
  const orphanRows: Array<Record<string, unknown>> = []
  for (const r of rows) {
    const tid = teamIdOf(r)
    if (tid == null) {
      orphanRows.push(r)
      continue
    }
    const list = rowsByTeam.get(tid) ?? []
    list.push(r)
    rowsByTeam.set(tid, list)
  }

  const nByTeam = new Map<number, number>()
  await Promise.all(
    [...rowsByTeam.keys()].map(async (tid) => {
      nByTeam.set(tid, await listActivityCount(tid))
    }),
  )
  const orphanN = orphanRows.length ? await listActivityCount(null) : 0
  const countOf = (row: Record<string, unknown>): number => {
    const tid = teamIdOf(row)
    return tid == null ? orphanN : (nByTeam.get(tid) ?? 0)
  }

  // 只为核心验记录读评论的租户才付出查询代价（某店配 0 = 该店行整个字段不出网）
  const activeTeams = [...rowsByTeam.entries()].filter(([tid]) => (nByTeam.get(tid) ?? 0) > 0)

  // 核验历史按「租户 + 单据 id」收敛：混合视图里不同店的同号单不得共用一条时间线
  const histories = new Map<string, { teamId: number | null; id: number; list: Array<Record<string, unknown>> }>()
  for (const r of rows) {
    if (countOf(r) <= 0) continue
    const id = Number(r.id)
    if (!Number.isInteger(id) || id <= 0) continue
    const list = parseHistory(r.verify_history)
    if (list.length) histories.set(feedKey(teamIdOf(r), id), { teamId: teamIdOf(r), id, list })
  }

  const [commentChunks, nameMap] = await Promise.all([
    Promise.all(activeTeams.map(([tid, teamRows]) => {
      const ids = uniqueIds(teamRows)
      const n = nByTeam.get(tid) ?? 0
      return ids.length ? fetchComments('task', ids, [tid], n) : []
    })),
    userNames([...histories.values()].flatMap((h) => h.list.map((x) => x.by))),
  ])

  const bucket: Bucket = new Map()
  for (const { teamId, id: instanceId, list } of histories.values()) {
    for (const h of list) {
      const at = String(h.at ?? '')
      if (!at) continue
      push(bucket, teamId, instanceId, {
        kind: 'verify',
        text: cut(h.summary) || DESC.task_instance_status?.[String(h.status)] || '核验',
        author_name: nameMap.get(Number(h.by)) ?? '',
        author_id: idOrNull(h.by),
        at,
      })
    }
  }
  for (const cms of commentChunks) {
    for (const c of cms) push(bucket, c.team_id, c.module_id, commentItem(c.dto))
  }
  for (const r of rows) {
    const n = countOf(r)
    if (n <= 0) continue
    r.activity_feed = trimAsc(bucket.get(feedKey(teamIdOf(r), Number(r.id))), n)
  }
}
