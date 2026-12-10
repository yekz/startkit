// tests/shared_baseline.ts — 跨 spec 共享表「原始基线」快照/还原
//
// 背景：多个 form 相关 spec 的 group.setup/teardown 会**全表** delete 共享的
//   form_schemas / form_schema_versions / form_mounts（为自己测试清场），但跑完不还原。
//   测试库由模板克隆而来、每组共享同一实例；Japa 文件按文件名序在同一进程内顺序执行。
//   macOS 文件名大小写敏感序把 PunchService（大写 P）排在 form_* 之前，全量绿；
//   Windows 不区分大小写序把 form_* 排在前，抹掉基线后 PunchService 的依赖挂载/表单全塌 → 假红。
// 处置：bootstrap 克隆完成后（此刻表内容 = 原始基线）一次性捕获入本模块单例；
//   破坏者 group.teardown 调 restoreFormBaseline 把这几张表灌回原始态（既清自身垃圾又还下游以清）。
//   与「执行序」无关：快照只在最初捕获一次，restore 永远写回同一份原始基线。
// 注：@adonisjs/lucid/services/db 延迟到 restore 内 import——bootstrap 捕获快照时
//   app 尚未 boot，顶层 import 会触发未 booted 的 service 代理报错。

export const SHARED_FORM_TABLES = ['form_schemas', 'form_schema_versions', 'form_mounts'] as const

type Row = Record<string, unknown>
let SNAP: Record<string, Row[]> | null = null

/** bootstrap 在克隆完成后调用：仅在首次真正存快照（多进程/多次 import 幂等）。 */
export function teamSnapshot(snap: Record<string, Row[]>): void {
  if (!SNAP) SNAP = snap
}

export function hasSnapshot(): boolean {
  return SNAP !== null
}

async function insertRow(db: any, table: string, row: Row): Promise<void> {
  const cols = Object.keys(row)
  const placeholders = cols.map(() => '?').join(', ')
  const colList = cols.map((c) => `\`${c}\``).join(', ')
  await db.rawQuery(
    `INSERT INTO \`${table}\` (${colList}) VALUES (${placeholders})`,
    cols.map((c) => row[c]),
  )
}

/**
 * 把指定共享表灌回原始基线快照。tables 默认三张 form 表；调用方按自己抹掉的表传入。
 * FK 关闭下先全清再按父序（schemas→versions→mounts）插入，保 FK 与显式 id 不被破坏。
 */
export async function restoreFormBaseline(
  tables: readonly string[] = SHARED_FORM_TABLES,
): Promise<void> {
  if (!SNAP) return
  const { default: db } = await import('@adonisjs/lucid/services/db')
  const parentFirst = ['form_schemas', 'form_schema_versions', 'form_mounts'].filter((t) => tables.includes(t))
  await db.rawQuery('SET FOREIGN_KEY_CHECKS = 0')
  try {
    for (const t of parentFirst) await db.rawQuery(`DELETE FROM \`${t}\``)
    for (const t of parentFirst) {
      for (const row of SNAP[t] ?? []) await insertRow(db, t, row)
    }
  } finally {
    await db.rawQuery('SET FOREIGN_KEY_CHECKS = 1')
  }
}
