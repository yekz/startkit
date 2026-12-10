/**
 * batch-fragment-report.mjs — 批次碎片只读体检（血缘锚口径，两种形态分开报，禁混判）
 *
 * 现模型（方案 docs/方案/-批次自动合并与调拨单语义方案.md §二之二 订正块）：
 *     现行写入合并判据（单源 `server/app/services/lib/batch-row.ts::upsertBatchRow`：同店 ∧
 *     自动并成一行；库里仍存的即漏网存量/漂移行，是「并回」的真实对象。
 *     合并判据永不吞并，需人工裁是否收拢。
 * 只读纪律：全文只有 SELECT，不开事务、不开多语句。
 *
 * 用法（cwd = 仓库根；生产需先 `bash scripts/tunnel-prod-db.sh --bg`）：
 *   node server/scripts/batch-fragment-report.mjs                       # 本地 dev 库（读 server/.env）
 *   node server/scripts/batch-fragment-report.mjs --env=<隧道凭据文件>   # 生产只读
 *   node server/scripts/batch-fragment-report.mjs --limit=40            # 明细展示条数
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import mysql from 'mysql2/promise'

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

/** 解析 dotenv 格式文件到对象（不污染 process.env，避免误用本机默认凭据连生产） */
function parseEnv(file) {
  const out = {}
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/)
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  return out
}

const envFile = resolve(import.meta.dirname, '..', arg('env', '.env'))
if (!existsSync(envFile)) {
  console.error(`!! 连接参数文件不存在：${envFile}`)
  process.exit(1)
}
const cfg = parseEnv(envFile)
const detailLimit = Number(arg('limit', '20'))

const conn = await mysql.createConnection({
  host: cfg.DB_HOST || '127.0.0.1',
  port: Number(cfg.DB_PORT || 3306),
  user: cfg.DB_USER,
  password: cfg.DB_PASSWORD,
  database: cfg.DB_DATABASE,
  multipleStatements: false,
})

const q = async (sql, params = []) => (await conn.query(sql, params))[0]
const num = (v) => (v === null ? null : Number(v))
const show = (list, tag, line) => {
  if (!list.length) {
    console.log(`\n=== ${tag}：0 组 ===`)
    return
  }
  console.log(`\n=== ${tag}（${list.length} 组，展示前 ${Math.min(detailLimit, list.length)}）===`)
  for (const g of list.slice(0, detailLimit)) console.log(line(g))
}

const scale = await q(
  `SELECT
     (SELECT COUNT(*) FROM items WHERE deleted_at IS NULL) live_rows,
     (SELECT COUNT(DISTINCT CONCAT(team_id,'|',IFNULL(master_id,'-'),'|',IFNULL(name,'-'))) FROM items WHERE deleted_at IS NULL) products,
     (SELECT COUNT(*) FROM items i JOIN box_items bi ON bi.item_id = i.id WHERE i.deleted_at IS NULL) boxed_rows,
     (SELECT COUNT(*) FROM items WHERE deleted_at IS NULL AND (lineage_id IS NULL OR lineage_id <= 0)) no_anchor_rows`,
)
console.log(`库：${cfg.DB_DATABASE}@${cfg.DB_HOST || '127.0.0.1'}:${cfg.DB_PORT || 3306}`)
console.log(
  `\n=== 规模 ===\n未删除行 ${num(scale[0].live_rows)} ｜ 按（店×档案×行名）去重的「物品」${num(scale[0].products)} 个 ｜ 在箱行（经 box_items 关联）${num(scale[0].boxed_rows)} ｜ 无锚行（血缘前存量，锚不成组）${num(scale[0].no_anchor_rows)}`,
)

const sameProduct = await q(
  `SELECT i.team_id, s.name team_name, i.master_id, m.name master_name, i.name, i.unit,
          i.purpose_id, pu.name purpose_name, i.expiry_date,
          COUNT(*) rows_n, SUM(i.quantity) total_qty,
          GROUP_CONCAT(i.id ORDER BY i.id) ids,
          GROUP_CONCAT(DISTINCT IF(i.lineage_id > 0, i.lineage_id, '-') ORDER BY i.id SEPARATOR ',') anchors
     FROM items i
     LEFT JOIN teams s ON s.id = i.team_id
     LEFT JOIN item_masters m ON m.id = i.master_id
     LEFT JOIN purposes pu ON pu.id = i.purpose_id
     LEFT JOIN box_items bi ON bi.item_id = i.id
    WHERE i.deleted_at IS NULL AND bi.id IS NULL
    GROUP BY i.team_id, i.master_id, i.name, i.purpose_id, i.unit, i.expiry_date
   HAVING COUNT(*) > 1
    ORDER BY rows_n DESC, i.team_id`,
)
show(
  sameProduct,
  'A 类・同（店×档案×行名×用途×单位×效期）未装箱多行（＝upsertBatchRow 判据下该并未并的并回对象）',
  (g) =>
    `店${g.team_id}「${g.team_name}」/ ${g.master_name ?? '无档案'} /「${g.name}」用途=${g.purpose_name ?? 'NULL'} / 效期=${g.expiry_date ?? 'NULL'} → ${g.rows_n} 行合计 ${num(g.total_qty)}${g.unit ?? ''}，锚 [${g.anchors}]，行号 [${g.ids}]`,
)

const driftedAnchor = await q(
  `SELECT i.team_id, s.name team_name, i.lineage_id,
          COUNT(*) rows_n, COUNT(DISTINCT i.name) names_n,
          GROUP_CONCAT(CONCAT(i.name,'=',i.quantity) ORDER BY i.id SEPARATOR '，') detail,
          GROUP_CONCAT(i.id ORDER BY i.id) ids
     FROM items i
     LEFT JOIN teams s ON s.id = i.team_id
     LEFT JOIN box_items bi ON bi.item_id = i.id
    WHERE i.deleted_at IS NULL AND bi.id IS NULL AND i.lineage_id > 0
    GROUP BY i.team_id, i.lineage_id
   HAVING COUNT(*) > 1
      AND (COUNT(DISTINCT i.name) > 1 OR COUNT(DISTINCT i.purpose_id) > 1
           OR COUNT(DISTINCT i.unit) > 1 OR COUNT(DISTINCT i.expiry_date) > 1)
    ORDER BY rows_n DESC, i.team_id`,
)
show(
  driftedAnchor,
  'B 类・同锚未装箱多行但身份不一致（行名/用途/单位/效期任一不同 ⇒ 永不自动并回，人工裁定）',
  (g) =>
    `店${g.team_id}「${g.team_name}」/ 锚 ${g.lineage_id} → ${g.rows_n} 行：${g.detail}，行号 [${g.ids}]`,
)

const aRowIds = [...new Set(sameProduct.flatMap((g) => String(g.ids).split(',').map(Number)))]
let openLendingOnMultiRow = 0
if (aRowIds.length) {
  const rows = await q(
    `SELECT COUNT(*) n FROM lendings l
      JOIN items i ON i.id = l.target_item_id AND i.deleted_at IS NULL
     WHERE l.returned_at IS NULL AND l.target_item_id IN (${aRowIds.map(() => '?').join(',')})`,
    aRowIds,
  )
  openLendingOnMultiRow = num(rows[0].n)
}
const drift = await q(
  `SELECT
     (SELECT COUNT(*) FROM box_items bi JOIN items i ON i.id = bi.item_id WHERE i.deleted_at IS NOT NULL) boxed_soft_deleted_rows,
     (SELECT COUNT(*) FROM box_items bi LEFT JOIN boxes b ON b.id = bi.box_id WHERE b.id IS NULL OR b.deleted_at IS NOT NULL) box_items_orphan_legs,
     (SELECT COUNT(*) FROM box_items bi JOIN items i ON i.id = bi.item_id WHERE bi.quantity > i.quantity AND i.deleted_at IS NULL) over_recorded_qty`,
)
console.log(
  `\n=== 合并连带风险与账实漂移 ===\n在借单据落在 A 类组行上（并回须保被引用行存活）：${openLendingOnMultiRow} 条\nbox_items 挂软删行的腿：${num(drift[0].boxed_soft_deleted_rows)} ｜ box_items 指向缺失/已删箱的腿：${num(drift[0].box_items_orphan_legs)} ｜ 记账量超行现有量的腿（quantity > items.quantity）：${num(drift[0].over_recorded_qty)}`,
)

await conn.end()
