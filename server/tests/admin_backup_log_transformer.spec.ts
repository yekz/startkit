// tests/admin_backup_log_transformer.spec.ts — AdminBackupLogTransformer 出网契约验收
//
// 契约单一事实源 = app/transformers/admin-backup-log.ts 文件头白名单（base.ts 硬约束 3）。
// 断言面：
//   1. item() 输出键集合 == 当前 wire 全集（14 键）——**本轮零删列**，故键集须等于
//      BackupLogs.serialize() 全列；将来主会话裁定剔除时，本档与 transformer 同批改。
//   2. 拟剔除候选列（file_id / file_ids / error / count / total / missing / checksum）
//      在「本轮仍出网」的前提下，值形态须与裸模型一致（禁投影层偷偷改值）。
//   3. file_ids 的 jsonArrayColumns 还原语义：合法 JSON 数组串 → 数组；非法/标量 → 原值回退；null → null。
//   4. 可空位恒为 null（非 undefined），否则出网 JSON 会整键消失、判空口径漂移。
//   5. collection() 顺序保留 + 空输入空数组。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { AdminBackupLogTransformer } from '../app/transformers/admin-backup-log.js'

/** AdminBackupLogDTO 固定键集合 —— 与 admin-backup-log.ts 文件头白名单一一对应，禁漂移 */
const BACKUP_LOG_DTO_KEYS: readonly string[] = [
  'id', 'type', 'file', 'size', 'doc_count', 'checksum', 'status',
  'file_id', 'file_ids', 'error', 'count', 'total', 'missing', 'created_at',
]

/** 交裁中的「拟剔除」候选列（本轮仍须出网；谁先删了本档即红，防未批先删） */
const PENDING_DROP_KEYS: readonly string[] = [
  'file_id', 'file_ids', 'error', 'count', 'total', 'missing', 'checksum',
]

function makeMockBackupLog(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 77,
    type: 'daily',
    file: 'backups/2026-10-02.json.gz',
    size: 1048576,
    doc_count: 42,
    checksum: 'd41d8cd98f00b204e9800998ecf8427e',
    status: 'success',
    file_id: 'https://cdn.example.com/backup-77',
    file_ids: '["https://cdn.example.com/a","https://cdn.example.com/b"]',
    error: null as string | null,
    count: 2,
    total: 2,
    missing: 0,
    created_at: '2026-10-02 03:00:00',
    ...overrides,
  }
}

test.group('AdminBackupLogTransformer 序列化', () => {
  test('item() 输出键集合 == 契约（14 键，与 BackupLogs serialize 全列同形）', () => {
    const dto = AdminBackupLogTransformer.item(makeMockBackupLog() as any)
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...BACKUP_LOG_DTO_KEYS].sort(),
      `键集合漂移！契约应为 ${[...BACKUP_LOG_DTO_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
  })

  test('拟剔除候选列本轮仍在网（未经裁定不得删除；已批剔除时本档随白名单同批改）', () => {
    const dto = AdminBackupLogTransformer.item(makeMockBackupLog() as any)
    for (const key of PENDING_DROP_KEYS) {
      assert.ok(key in dto, `键 ${key} 未批先删！剔除须经老板／主会话裁定后同步改契约与本档`)
    }
  })

  test('值形态与裸模型逐键一致（投影层禁改值）', () => {
    const row = makeMockBackupLog()
    const dto = AdminBackupLogTransformer.item(row as any)
    assert.equal(dto.id, 77)
    assert.equal(dto.type, 'daily')
    assert.equal(dto.file, 'backups/2026-10-02.json.gz')
    assert.equal(dto.size, 1048576)
    assert.equal(dto.doc_count, 42)
    assert.equal(dto.checksum, 'd41d8cd98f00b204e9800998ecf8427e')
    assert.equal(dto.status, 'success')
    assert.equal(dto.file_id, 'https://cdn.example.com/backup-77')
    assert.equal(dto.count, 2)
    assert.equal(dto.total, 2)
    assert.equal(dto.missing, 0)
    assert.equal(dto.created_at, '2026-10-02 03:00:00')
  })

  test('file_ids：JSON 数组串还原为数组，非法串/标量保守回退原值，null 仍 null', () => {
    assert.deepEqual(
      AdminBackupLogTransformer.item(makeMockBackupLog({ file_ids: '["https://cdn.example.com/a","https://cdn.example.com/b"]' }) as any).file_ids,
      ['https://cdn.example.com/a', 'https://cdn.example.com/b'],
    )
    assert.equal(
      AdminBackupLogTransformer.item(makeMockBackupLog({ file_ids: 'not-json' }) as any).file_ids,
      'not-json',
      '解析不出数组时不得静默丢数（与 AppBaseModel.toJsonArray 同判据）',
    )
    assert.equal(
      AdminBackupLogTransformer.item(makeMockBackupLog({ file_ids: '{"k":1}' }) as any).file_ids,
      '{"k":1}',
      '合法 JSON 但非数组：原样回退，禁当数组吐',
    )
    assert.equal(AdminBackupLogTransformer.item(makeMockBackupLog({ file_ids: null }) as any).file_ids, null)
  })

  test('可空位恒 null（checksum / file_id / file_ids / error），不得吐 undefined', () => {
    const dto = AdminBackupLogTransformer.item(makeMockBackupLog({
      checksum: null, file_id: null, file_ids: null, error: 'cron 超时',
    }) as any)
    for (const key of ['checksum', 'file_id', 'file_ids']) {
      assert.ok(key in dto, `${key} 键须恒存在`)
      assert.equal(dto[key as keyof typeof dto], null, `${key} 应归一为 null`)
    }
    assert.equal(dto.error, 'cron 超时')
    // 出网 JSON 会丢 undefined 键：整份序列化后键数仍须 == 14
    assert.equal(Object.keys(JSON.parse(JSON.stringify(dto))).length, 14)
  })

  test('失败行（status=failed）原样透出 error 原文，投影层不抹不改写', () => {
    const dto = AdminBackupLogTransformer.item(makeMockBackupLog({
      status: 'failed', error: 'ENOENT: no such file', count: 0, total: 3, missing: 3,
    }) as any)
    assert.equal(dto.status, 'failed')
    assert.equal(dto.error, 'ENOENT: no such file')
    assert.deepEqual([dto.count, dto.total, dto.missing], [0, 3, 3])
  })

  test('collection() 顺序保留 + 空输入空数组', () => {
    const rows = [makeMockBackupLog({ id: 3 }), makeMockBackupLog({ id: 1 }), makeMockBackupLog({ id: 2 })]
    assert.deepEqual(AdminBackupLogTransformer.collection(rows as any).map((d) => d.id), [3, 1, 2])
    assert.deepEqual(AdminBackupLogTransformer.collection([]), [])
  })
})