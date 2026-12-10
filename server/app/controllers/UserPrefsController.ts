// UserPrefsController.ts — 用户偏好（主题等 per-user 设置）
import type { HttpContext } from '@adonisjs/core/http'
import { UserPrefs, qUserPrefs } from '../services/lib/model-access.js'
import { now } from '../services/util.js'
import { isDuplicateKey } from '../services/lib/safe-error.js'
import { actionBody } from '../api/action-body.js'
import { validateSchema } from '../validators/validate.js'
import { userPrefsSetMessages, userPrefsSetSchema } from '../validators/users.js'

const ALLOWED_KEYS = ['style', 'theme', 'baseColor', 'mode', 'font', 'fontHeading', 'radius', 'menuColor', 'menuAccent']

// 【隔离键口径】`user_prefs.user_id` 的取值域＝**`members.id`**：
//   canon `data.relations.yaml:198`（`user_prefs: belongsTo members, foreign_key: user_id`）
//   与库内实存外键 `user_prefs_user_id_foreign → members(id)` 都这么定，`Members.userPref`
//   （hasOne, foreignKey 'user_id'）同源。故本控制器直接用 `auth_user.id`（身份域归一后恒为席位主键）。
//   canon `data.collections.yaml::user_prefs.user_id` 的 `desc`、关系定义与库内外键均为 members.id。

// ── get ─────────────────────────────────────────────────
/** 读当前用户偏好 */
export async function get({ response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const prefs = await qUserPrefs().where('user_id', auth_user.id).first()
  // UserPrefs 模型 prefs 列是 JSON 字符串，无 prefsObject getter，手动 parse。
  let prefsObj: Record<string, unknown> | null = null
  if (prefs && prefs.prefs) {
    try {
      prefsObj = JSON.parse(prefs.prefs)
    } catch {
      prefsObj = {}
    }
  }
  return response.status(200).json({
    code: 0, msg: 'ok',
    data: { prefs: prefsObj },
  })
}

// ── set ─────────────────────────────────────────────────
/** 保存当前用户偏好（整体覆盖，白名单字段过滤） */
export async function set({ request, response, auth_user }: HttpContext & { auth_user: { id: number; openid: string } }) {
  const body = actionBody(request)
  // 契约接线：本 action 的 schema 在此有运行期消费方（对象载荷下全放行，非对象载荷 400）
  await validateSchema(userPrefsSetSchema, body, userPrefsSetMessages)
  const inputPrefs = body.prefs && typeof body.prefs === 'object' ? (body.prefs as Record<string, unknown>) : {}

  // 白名单过滤
  const clean: Record<string, unknown> = {}
  for (const k of ALLOWED_KEYS) {
    if (k in inputPrefs) clean[k] = inputPrefs[k]
  }

  const existing = await qUserPrefs().where('user_id', auth_user.id).first()
  if (existing) {
    existing.prefs = JSON.stringify(clean)
    existing.updated_at = now()
    await existing.save()
  } else {
    try {
      await UserPrefs.create({
        user_id: auth_user.id,
        openid: auth_user.openid || undefined,
        prefs: JSON.stringify(clean),
        updated_at: now(),
      })
    } catch (e) {
      // U-P2-13：`user_prefs` 已加 `uk_user_prefs_user` 唯一索引（迁移 160）。
      // 并发首建（两请求同时查到「无行」）时，后落库者会撞唯一索引——若直接抛出，
      // 即把「check-then-insert 并发穿透」从「产生重复行」变成「用户改偏好报 500」。
      // 唯一索引兜底 + 冲突回落为覆写：语义等价于后写者胜，幂等且不 500。
      if (!isDuplicateKey(e)) throw e
      await qUserPrefs().where('user_id', auth_user.id).update({
        prefs: JSON.stringify(clean),
        updated_at: now(),
      })
    }
  }

  return response.status(200).json({ code: 0, msg: 'ok', data: { ok: true } })
}
