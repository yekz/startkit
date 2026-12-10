// tests/pagination.spec.ts — normalizePagination 守卫
//
// 覆盖面：
//   1. 默认值回落（缺省参数 → default=20, max=200）
//   2. 非法输入回落（null/undefined/NaN/负数/零/非数字字符串 → page=1, pageSize=default）
//   3. pageSize 上限钳制（max 生效）
//   4. pageSize 下限钳制（min 生效）
//   5. 精确整数值透传（正常输入 skip/limit 计算正确）
//   6. skip/limit 计算公式（(page-1)*pageSize, limit=pageSize）
//   7. 各场景历史边界回归（Admin 默认20/max200, TaskService max100, AuditLogs default50/min10/max200）
//
// 设计原则：纯函数测试，零依赖，零 DB，零 server spawn
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { normalizePagination } from '../app/utils/pagination.js'

test.group('normalizePagination', () => {

  // ── 1. 默认值回落 ──
  test('缺省参数 → page=1, pageSize=20 (默认)', () => {
    const r = normalizePagination(undefined, undefined)
    assert.equal(r.page, 1)
    assert.equal(r.pageSize, 20)
    assert.equal(r.skip, 0)
    assert.equal(r.limit, 20)
  })

  test('空对象显式覆盖 default=50 → pageSize=50', () => {
    const r = normalizePagination(undefined, undefined, { default: 50 })
    assert.equal(r.pageSize, 50)
  })

  // ── 2. 非法输入回落 ──
  test('page=null/undefined/NaN/负数/零/非数字字符串 → page=1', () => {
    assert.equal(normalizePagination(null, 20).page, 1)
    assert.equal(normalizePagination(undefined, 20).page, 1)
    assert.equal(normalizePagination(NaN, 20).page, 1)
    assert.equal(normalizePagination(-5, 20).page, 1)
    assert.equal(normalizePagination(0, 20).page, 1)
    assert.equal(normalizePagination('abc', 20).page, 1)
    assert.equal(normalizePagination('', 20).page, 1)
  })

  test('pageSize=null/NaN/负数/零/非数字字符串 → default', () => {
    const r = normalizePagination(1, null)
    assert.equal(r.pageSize, 20)
    const r2 = normalizePagination(1, 'xxx', { default: 50 })
    assert.equal(r2.pageSize, 50)
  })

  // ── 3. pageSize 上限钳制 ──
  test('pageSize > max → 钳到 max', () => {
    const r = normalizePagination(1, 9999, { max: 100 })
    assert.equal(r.pageSize, 100)
  })

  test('pageSize 刚好等于 max → 不钳', () => {
    const r = normalizePagination(1, 200, { max: 200 })
    assert.equal(r.pageSize, 200)
  })

  // ── 4. pageSize 下限钳制 ──
  test('pageSize < min → 钳到 min', () => {
    const r = normalizePagination(1, 3, { min: 10, max: 200 })
    assert.equal(r.pageSize, 10)
  })

  test('pageSize 0 时 → default（不是 min）', () => {
    const r = normalizePagination(1, 0, { default: 50, min: 10, max: 200 })
    assert.equal(r.pageSize, 50)
  })

  // ── 5. 正常整数值透传 ──
  test('正常 page/pageSize → 精确透传', () => {
    const r = normalizePagination(3, 47)
    assert.equal(r.page, 3)
    assert.equal(r.pageSize, 47)
    assert.equal(r.skip, (3 - 1) * 47)
    assert.equal(r.limit, 47)
  })

  test('skip 计算公式正确', () => {
    // page=1 → skip=0
    assert.equal(normalizePagination(1, 20).skip, 0)
    // page=2 → skip=20
    assert.equal(normalizePagination(2, 20).skip, 20)
    // page=5 → skip=80
    assert.equal(normalizePagination(5, 20).skip, 80)
  })

  // ── 6. 历史边界回归 ──
  test('AdminController 场景：default=20, max=200', () => {
    // Admin 不传 options，吃默认
    assert.equal(normalizePagination(undefined, undefined).pageSize, 20)
    assert.equal(normalizePagination(1, 500).pageSize, 200)
    assert.equal(normalizePagination(1, 0).pageSize, 20) // 0 回落 default
  })

  test('TaskService 场景：default=20, max=100', () => {
    const opts = { max: 100 }
    assert.equal(normalizePagination(undefined, undefined, opts).pageSize, 20)
    assert.equal(normalizePagination(1, 150, opts).pageSize, 100)
  })

  test('AuditLogsController 场景：default=50, min=10, max=200', () => {
    const opts = { default: 50, min: 10, max: 200 }
    assert.equal(normalizePagination(undefined, undefined, opts).pageSize, 50)
    assert.equal(normalizePagination(1, 500, opts).pageSize, 200)
    assert.equal(normalizePagination(1, 5, opts).pageSize, 10)   // 小于 min → 钳
    assert.equal(normalizePagination(1, 30, opts).pageSize, 30)  // 正常
    assert.equal(normalizePagination(1, 0, opts).pageSize, 50)  // 0 → default
  })

  test('ItemService listItems 场景：default=20, max=100', () => {
    const opts = { max: 100 }
    assert.equal(normalizePagination(undefined, undefined, opts).pageSize, 20)
    assert.equal(normalizePagination(1, 200, opts).pageSize, 100)
  })

  test('ItemService listItemMasters 场景：默认 max=200', () => {
    // 不传 options → 默认
    assert.equal(normalizePagination(1, 150).pageSize, 150)
    assert.equal(normalizePagination(1, 500).pageSize, 200)
  })

  // ── 7. 浮点数安全（Math.floor 取整） ──
  test('pageSize 浮点数 → Math.floor 取整', () => {
    const r = normalizePagination(1, 199.9)
    assert.equal(r.pageSize, 199)
  })

  test('page 浮点数 → Number() 转后 Math.max', () => {
    // page 只做 Number() + Math.max(1, ...)，不 floor
    // 但 Math.max(1, Number(2.7)) = 2.7，page 理论上是浮点
    // 历史实现也没 floor page，保持行为一致
    const r = normalizePagination(2.7, 20)
    assert.ok(r.page >= 2) // 2.7 >= 2
    assert.equal(r.skip, (2.7 - 1) * 20)
  })

  // ── 8. 零/负数 pageSize → default（不是 min） ──
  test('pageSize=-1 → default，不是 min', () => {
    const r = normalizePagination(1, -1, { default: 50, min: 10, max: 200 })
    assert.equal(r.pageSize, 50)
  })
})
