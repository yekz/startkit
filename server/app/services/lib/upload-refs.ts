// server/app/services/lib/upload-refs.ts — 「图片/附件引用入库前置闸」单源（全系统收口批）
//
// 判据本体不在这里：跨端唯一权威 = `@app/common::isUploadRef`（小程序渲染侧、服务端写侧同一份）。
// 本模块只做一件事：把「客户端回传的图片引用」在**入库前**判形态，不合格即 4xx 报错。
//
// 为什么必须是闸而不是清洗：
//   客户端在上传没成功时回传的是**设备本地临时路径**（`wxfile://tmp_*.png`、`http://tmp/*`、`blob:`），
//   即此形态。写侧「静默收下坏引用」的代价由**看单的人**付（店长审批时以为没附图，员工以为已交），
//   而拒收的代价由**提交的人**当场付：一条带字段名的报错，删掉重传即可。故一律 reject 而非 strip-to-empty。
//
// 为什么收在 lib 单源：同一判据在 `ExpenseService` 里只内联过一份，其余每个带图写面各自 trim/slice
// 判据站点清点与「每个图片列要么过闸、要么显式登记豁免」由 `tests/test_upload_ref_guards.py` 执法。
//
// 兼容形态（现网实测，禁在闸里再收窄）：
//   - `/uploads/credentials/<file>?e=&s=`：凭证类带临时签名，签名是每次投影的派生量 → 本模块剥掉再入库
//   - `https://…`：外链头像/存量图
import { err } from '../util.js'
import { stripUploadSignature } from '../upload.js'
import { isUploadRef } from '@app/common'

/**
 * 列表版闸门：逐条判「是不是指向服务器上真实文件的引用」，全量通过后返回剥签名后的字符串数组。
 *
 * - 非数组入参按空列表处理（与消费它的 `Array.isArray(x) ? … : null` 写面同语义：没附图不是错）
 * - 任一条不合格即抛 4xx，文案带**字段名**＋ offending 值前 60 字符（员工能定位是哪张图）
 *
 * @param label 字段中文名（进报错文案，如 '附件' / '商品图片' / '整改图片'）
 * @param raw   客户端回传的原始值（期望 string[]）
 *              **先按上限截断再逐条判**：与装闸前的落库范围逐字一致，闸只负责「存进去的每一张都是真引用」，
 *              不改变「超限的尾巴不落库」这条既有口径。
 */
export function assertUploadRefs(label: string, raw: unknown, max?: number): string[] {
  const all = Array.isArray(raw) ? raw : []
  const list = Number.isInteger(max) && max && max > 0 ? all.slice(0, max as number) : all
  return list.map((a) => {
    if (typeof a !== 'string' || !isUploadRef(a)) {
      const shown = String(a ?? '').slice(0, 60)
      throw err.badRequest(`${label}未成功上传${shown ? `（${shown}）` : ''}，请删除该${label}后重新上传`)
    }
    // 凭证类对外 URL 带 `?e=&s=` 临时签名，签名是每次投影的派生量、禁入库
    return stripUploadSignature(a)
  })
}

/**
 * 单值版闸门（一个字段只存一张图的写面：`boxes.photo_url` 这类）。
 * 空值（缺省 / null / 纯空白）返回 null＝「这格没图」，与清空语义一致，不当错拒；
 * 非空则必须过列表版判据，返回剥签名后的引用。
 */
export function assertUploadRef(label: string, raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'string' && !raw.trim()) return null
  const [one] = assertUploadRefs(label, [raw])
  return one ?? null
}