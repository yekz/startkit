// admin-backup.ts — 备份导入导出 + 主档迁移 + 种子模板域（从 AdminController.ts 拆分）
import type { HttpContext } from '@adonisjs/core/http'

import { qBackupLogs, qTaskTemplates } from '../services/lib/model-access.js'
import { applyOffset } from '../services/lib/pagination.js'

import { err, now, Actor } from '../services/util.js'
import { audit } from '../services/audit.js'
import { normalizePagination } from '../utils/pagination.js'
import { exportAllCollections, importAllCollections } from '../services/admin-backup.js'
import { actionBody } from '../api/action-body.js'
import { isAnyTeamOwner } from '../services/lib/owner-guard.js'
import { ensurePresetInspectionTemplates } from '../services/team-service.js'
import type { AggregateRow } from '../services/lib/query-rows.js'

// ── 5. backupList（owner 专属）───────────────────────────
export async function backupList({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  if (!(await isAnyTeamOwner(auth_user))) throw err.forbidden('仅老板可查看备份记录')

  const body = actionBody(request)
  const { page, pageSize, skip, limit } = normalizePagination(body.page, body.page_size)

  const total = await qBackupLogs().count('* as total')
  const totalN = Number((total as unknown as AggregateRow[])[0]?.total ?? 0)

  const backups = await applyOffset(qBackupLogs()
    .orderBy('created_at', 'desc'), skip)
    .limit(limit)
    .exec()

  response.status(200).json({ code: 0, msg: 'ok', data: { backups, total: totalN, page, page_size: pageSize } })
}

export async function seedPresetTemplates({ response, auth_user }: HttpContext & { auth_user: Actor }) {
  if (!(await isAnyTeamOwner(auth_user))) throw err.forbidden('仅老板可播种模板')

  const existing = await qTaskTemplates()
    .where('scope', 'global')
    .where('origin', 'preset')
    .first()
  if (existing) {
    await audit({ user_id: auth_user.id }, 'admin.seedPresetTemplates', 'task_templates', '*', null, { seeded: 0, note: '已存在预置模板，跳过' })
    response.status(200).json({ code: 0, msg: 'ok', data: { ok: true, seeded: 0, note: '已存在预置模板，跳过' } })
    return
  }

  // 播种走单源 service（建店路径同源）：本函数曾自存一份常量并显式写 mode/priority=null，
  // 两列 canon 均 NOT NULL（列默认 2 / 'P2'）⇒ 需要真播种时必 500。
  const { seeded, templates } = await ensurePresetInspectionTemplates()

  await audit({ user_id: auth_user.id }, 'admin.seedPresetTemplates', 'task_templates', '*', null, { seeded })
  response.status(200).json({
    code: 0,
    msg: 'ok',
    data: { ok: true, seeded, templates },
  })
}

// ── 12. exportAll（恢复旧 JSON 契约：{ collections, generated_at }）──
export async function exportAll({ response, auth_user }: HttpContext & { auth_user: Actor }) {
  if (!(await isAnyTeamOwner(auth_user))) throw err.forbidden('仅老板可执行全量导出')

  const collections = await exportAllCollections()
  const generated_at = now()

  await audit({ user_id: auth_user.id }, 'admin.exportAll', 'teams', '*', null, { collections: Object.keys(collections).length })
  response.status(200).json({
    code: 0,
    msg: 'ok',
    data: { collections, generated_at },
  })
}

// ── 13. importData（恢复旧语义：白名单 + SEC-3 禁导 + 跨租户校验 + 预快照 + 事务回滚）──
export async function importData({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  if (!(await isAnyTeamOwner(auth_user))) throw err.forbidden('仅老板可执行导入恢复')
  const body = actionBody(request)
  const collections = (body.collections && typeof body.collections === 'object'
    ? body.collections
    : {}) as Record<string, unknown[]>

  const result = await importAllCollections(auth_user.id, collections)
  await audit({ user_id: auth_user.id }, 'admin.importData', 'teams', '*', null, { counts: result.counts, pre_snapshot: result.pre_snapshot })
  response.status(200).json({ code: 0, msg: 'ok', data: { ok: true, ...result } })
}
