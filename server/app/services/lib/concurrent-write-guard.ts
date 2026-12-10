import { err } from '../util.js'

/**
 * 并发写入护栏：乐观锁条件 + 受影响行数校验。
 *
 * 用途：所有「读出快照 → 计算 → 写回」的更新路径都必须在 UPDATE 上带当时的 version
 * 条件，并校验 affectedRows 恰为 1。缺了这两步，并发的两笔写入会各自基于同一份旧快照
 *
 * 用法范式：
 *   const affected = await optimisticLock(
 *     Items.query({ client: trx }).where('id', itemId), item.version
 *   ).update(itemPatch)
 */

/** Lucid 查询构造器上本工具用到的最小方法面（避开具名泛型，便于跨模型复用）。 */
type VersionLockableQuery = {
  where(...args: unknown[]): VersionLockableQuery
  whereNull(...args: unknown[]): VersionLockableQuery
  update(payload: unknown): Promise<unknown>
}

/**
 * 给查询补「version 必须仍是快照值」条件。
 * version 为 NULL 的行（历史数据或从未写入过 version 的表）用 whereNull 匹配，
 * 避免 `version = NULL` 恒不成立导致正常写入被拒。
 */
export function optimisticLock(
  query: VersionLockableQuery,
  snapshotVersion: unknown,
  column = 'version'
): VersionLockableQuery {
  if (snapshotVersion === null || snapshotVersion === undefined) {
    return query.whereNull(column)
  }
  return query.where(column, snapshotVersion)
}

/**
 * 校验 UPDATE 命中且仅命中一行。
 * Lucid 的 Model.query().update() 返回 number[]（每项为该语句影响的行数），
 * 非 builder 路径也可能直接返回 number，两种形态都要认。
 */
export function affectedRows(result: unknown): number {
  if (Array.isArray(result)) return Number(result[0] ?? 0)
  return Number(result ?? 0)
}

/** 命中行数不为 1 即抛 409 冲突错误（语义：该行已被并发写入，本次快照过期）。 */
export function assertUpdated(result: unknown, message: string): void {
  if (affectedRows(result) !== 1) throw err.conflict(message)
}
