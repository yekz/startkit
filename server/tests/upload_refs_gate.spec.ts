// server/tests/upload_refs_gate.spec.ts — 附件/图片引用入库闸的行为取证（全系统收口批）
//
// 钉死 `server/app/services/lib/upload-refs.ts` 这套判据的**真实行为**（静态守卫只能证明
// 「调用点写在源码里」，本文件证明「跑起来确实按口径放行/拒绝」）：
//   ① 设备本地临时路径（wxfile:// / blob:）→ ApiError 400，文案带**字段名**＋ offending 值
//      （员工据此知道是哪张图没传上，店长不会再看到空单）；
//   ② `/uploads/` 形态照放，且凭证类的 `?e=&s=` 临时签名**入库前剥掉**（签名是每次投影的派生量）；
//   ③ 存量形态照放：`https://`（微信外链头像）；
//   ④ 非数组入参 → 空数组（「没附图」不是错，别把可选图片位变成必填）；
//   ⑤ max 参数＝既有张数上限口径：先截断再判，与装闸前的落库范围逐字一致；
//   ⑥ 单值版：空串/缺省 → null（＝清空该图位），非法值 → 400。
//
// 判据本体单源在 `@app/common::isUploadRef`（三端共用），本文件只测闸的编排行为，
// 形态真值由 tests/test_expense_attachment_guard.py::G-ATT-1 的 node 行为探针钉住。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { assertUploadRef, assertUploadRefs } from '../app/services/lib/upload-refs.js'

/**
 * 本支自造的**字段名 label**＝测试喂给闸的入参（OD-12-C 批 2 的 C 类：测试自造语料，不进文案单源）。
 * 闸会把它原样回显进拒绝语（`upload-refs.ts` 的 `${field}未成功上传（…）`），故入参位与期望位共用同一枚＝全支一处定义。
 */
const FIELD_GOODS_IMAGE = '商品图片'
const FIELD_AVATAR = '头像'
const FIELD_ATTACHMENT = '附件'
const FIELD_COMMENT_IMAGE = '评论图片'
const FIELD_BOX_IMAGE = '箱子图片'

/** 取断言用错误摘要（类名|code|message），失败即返回哨兵字符串，让「没抛错」也判红 */
function rejectOf(fn: () => unknown): string {
  try {
    fn()
    return '__NOT_THROWN__'
  } catch (e: unknown) {
    const err = e as { name?: string; code?: number; message?: string }
    return `${err?.name}|${err?.code}|${err?.message}`
  }
}

test.group('upload refs gate 入库闸行为', () => {
  test('设备本地临时路径 → 400，文案带字段名与 offending 值', () => {
    const msg = rejectOf(() => assertUploadRefs(FIELD_GOODS_IMAGE, ['wxfile://tmp_1a2b3c.png']))
    assert.match(msg, /^ApiError\|400\|/, `期望 ApiError 400，实得 ${msg}`)
    assert.match(msg, /商品图片未成功上传/, '报错文案未带字段名（员工无法定位是哪个图片位）')
    assert.match(msg, /wxfile:\/\/tmp_1a2b3c\.png/, '报错文案未回显 offending 值（排障无从下手）')
    assert.equal(
      rejectOf(() => assertUploadRef(FIELD_AVATAR, 'blob:https://x/1')),
      'ApiError|400|头像未成功上传（blob:https://x/1），请删除该头像后重新上传',
    )
  })

  test('凭证类签名串入库前剥掉，其余形态原样放行', () => {
    const signed = '0'.repeat(64)
    assert.deepEqual(
      assertUploadRefs(FIELD_ATTACHMENT, [`/uploads/credentials/a.jpg?e=1790000000000&s=${signed}`]),
      ['/uploads/credentials/a.jpg'],
      '签名随库＝过期即死链（读侧会重新签发，库里只该存裸引用）',
    )
    const legacyScheme = 'cloud:' + '//env/f1'
    assert.throws(() => assertUploadRefs(FIELD_ATTACHMENT, [legacyScheme]), '废弃的云存储 fileID 形态必须拒收')
    assert.deepEqual(
      assertUploadRefs(FIELD_ATTACHMENT, ['/uploads/photos/a.jpg']),
      ['/uploads/photos/a.jpg'],
      '主形态（现网 items 98 行皆此形态）被拒',
    )
    assert.equal(assertUploadRef(FIELD_AVATAR, 'https://thirdwx.qlogo.cn/xx.jpg'), 'https://thirdwx.qlogo.cn/xx.jpg')
  })

  test('非数组入参按空列表处理（可选图片位不得变成必填）', () => {
    assert.deepEqual(assertUploadRefs(FIELD_COMMENT_IMAGE, undefined, 6), [])
    assert.deepEqual(assertUploadRefs(FIELD_COMMENT_IMAGE, null, 6), [])
    assert.deepEqual(assertUploadRefs(FIELD_COMMENT_IMAGE, 'not-an-array', 6), [])
  })

  test('max 先截断再判：与装闸前的落库范围逐字一致', () => {
    assert.deepEqual(
      assertUploadRefs(FIELD_GOODS_IMAGE, ['/uploads/photos/a.jpg', '/uploads/photos/b.jpg', '/uploads/photos/c.jpg'], 2),
      ['/uploads/photos/a.jpg', '/uploads/photos/b.jpg'],
    )
    // 截断尾巴里藏着坏引用时不该拦住本次提交——落库的那几张必须干净
    assert.deepEqual(
      assertUploadRefs(FIELD_GOODS_IMAGE, ['/uploads/photos/a.jpg', 'wxfile://tmp_x.png'], 1),
      ['/uploads/photos/a.jpg'],
    )
  })

  test('单值版：空＝清空（null），非法＝400', () => {
    assert.equal(assertUploadRef(FIELD_BOX_IMAGE, ''), null)
    assert.equal(assertUploadRef(FIELD_BOX_IMAGE, '   '), null)
    assert.equal(assertUploadRef(FIELD_BOX_IMAGE, null), null)
    assert.equal(assertUploadRef(FIELD_BOX_IMAGE, undefined), null)
    assert.equal(assertUploadRef(FIELD_BOX_IMAGE, '/uploads/photos/box-1.jpg'), '/uploads/photos/box-1.jpg')
  })
})
