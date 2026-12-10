//
// 多个 spec 为控制 resolved[0] 唯一，在 group.setup 里按 slot 整删同槽挂载，但**不归还**——
// 排在其后的 spec 因此拿不到挂载，报「XX 建单表单未配置」。症状是单文件跑绿、全量跑红
// （顺序耦合），且红点随文件顺序漂移，极易误判成后者引入回归。
//
// 用法：group.setup 里 `giveBack = await borrowSlotMounts(slot)`（快照 + 清空），
// group.teardown 里 `await giveBack()`（清掉本组自有行 + 按原 id 插回快照）。
//
// 快照走原生 SQL 而非 Lucid：模型钩子会对 datetime / boolean 列再加工，逐字段原样还原须绕开。
import { q, qSafe } from './helpers.js'

type MountRow = Record<string, any>

const MOUNT_COLUMNS = [
  'id', 'slot', 'ref_type', 'ref_id', 'ordinal', 'schema_id', 'version',
  'enabled', 'created_by', 'updated_by', 'created_at', 'updated_at',
] as const

/** 快照 slot 现有挂载行并清空，返回还原闭包（teardown 调用）。 */
export async function borrowSlotMounts(slot: string): Promise<() => Promise<void>> {
  const cols = MOUNT_COLUMNS.join(', ')
  const marks = MOUNT_COLUMNS.map(() => '?').join(', ')
  const rows = await q<MountRow>(`SELECT ${cols} FROM form_mounts WHERE slot = ?`, slot)
  await q('DELETE FROM form_mounts WHERE slot = ?', slot)
  return async () => {
    await q('DELETE FROM form_mounts WHERE slot = ?', slot)
    for (const row of rows) {
      await qSafe(
        `INSERT INTO form_mounts (${cols}) VALUES (${marks})`,
        ...MOUNT_COLUMNS.map((c) => (row as any)[c]),
      )
    }
  }
}
