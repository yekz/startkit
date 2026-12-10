// tests/freeze_time.spec.ts — OD-12-A「统一时间入口」的存在性证明 ＋ 误用边界反证（批 G1b）
//
// 这枚 spec 的存在理由不是「多几个用例」，而是把三件此前只能靠注释的事情变成可执行判据：
//   ① 入口真的能冻住**生产侧**读数（`app/services/util.ts` 的 `today()`／`now()` 与三端共享
//      `east8Today()` 都走 `new Date(Date.now()+偏移)`，所以冻 JS 时钟确实冻得到它们）；
//   ② 冻结必须成对还原（Japa 是**单进程跑全部 spec**，漏还原＝污染后面所有用例，
//      那种污染会以「别人随机红」的形态出现在别的会话里，本机极难归因）；
//   ③ 边界反证——**MySQL 侧的 `NOW()` 不受本设施控制**。这一条必须用真库跑出来，
//      因为它决定「哪些用例禁止冻结」：凡断言同时依赖 JS 时间与 DB 时间（默认值
//      `CURRENT_TIMESTAMP`、`ON UPDATE CURRENT_TIMESTAMP`、SQL 里的 `CURDATE()`／`NOW()` 比较），
//      冻了不会变稳，只会把两侧时钟人为错开＝稳定地错，比原来的 flaky 更糟。
//
// 设施本体＝`tests/time-freeze.js`（仓库级，小程序轨经 `tests/miniprogram/harness.js` 共用）；
// TS 侧唯一入口＝`server/tests/helpers.ts` §C4 的 `freezeTime`／`withFrozenTime`／`restoreFrozenTime`。
// 静态判据（单点改写／入口统一／成对还原／禁无参冻结）见 `tests/test_time_family.py §OD-12A`。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'
import { freezeTime, restoreFrozenTime, withFrozenTime, frozenTimeAt, q } from './helpers.js'

const { today, now } = await import('../app/services/util.js')
const { east8Today } = await import('@app/common')

/** 冻结锚点故意用「远古日期」：任何依赖真实当前日期的断言都会当场暴露。 */
const FROZEN = '2019-03-04T05:06:07+08:00'
const FROZEN_MS = Date.parse(FROZEN)

test.group('OD-12-A 时间冻结统一入口（helpers.freezeTime）', () => {

  test('冻结只改无参读数：Date.now()／new Date() 落在冻结时刻，带参构造与 Date.UTC 透传真实实现', () => {
    const h = freezeTime(FROZEN)
    try {
      assert.equal(Date.now(), FROZEN_MS, 'Date.now() 应等于冻结时刻')
      assert.equal(new Date().getTime(), FROZEN_MS, '无参 new Date() 应等于冻结时刻')
      assert.ok(new Date() instanceof Date, 'instanceof Date 语义必须保持')
      // 无 new 直接调用 Date() 返回字符串（引擎语义），且反映冻结时刻
      assert.equal(typeof (Date as unknown as () => string)(), 'string')
      // 带参构造一律透传：显式日期不受冻结影响
      const explicit = new Date('2001-02-03T04:05:06Z')
      assert.equal(explicit.getTime(), Date.parse('2001-02-03T04:05:06Z'), '带参构造必须透传')
      assert.equal(Date.UTC(2001, 1, 3), Date.parse('2001-02-03T00:00:00Z'), 'Date.UTC 必须走真实实现')
      assert.equal(frozenTimeAt(), FROZEN_MS, 'frozenTimeAt() 应报告当前冻结时刻')
    } finally {
      h.restore()
    }
    assert.equal(frozenTimeAt(), null, '还原后应报告未冻结')
    assert.ok(Date.now() > FROZEN_MS, '还原后应回到真实时钟（真实 now 晚于 2019 锚点）')
  })

  test('冻得住生产侧读数：util.today()/util.now() 与三端共享 east8Today() 同源跟随', () => {
    const h = freezeTime(FROZEN)
    try {
      assert.equal(today(), '2019-03-04', 'util.today() 必须读冻结时钟')
      assert.equal(east8Today(), '2019-03-04', '共享 east8Today() 必须读冻结时钟')
      assert.ok(now().startsWith('2019-03-04T05:06:07'), `util.now() 应为冻结时刻，实得 ${now()}`)
    } finally {
      h.restore()
    }
  })

  test('withFrozenTime 抛错也必须还原（异常路径不留污染时钟）', async () => {
    let seenInside = 0
    await assert.rejects(
      withFrozenTime(FROZEN, async () => {
        seenInside = Date.now()
        throw new Error('boom')
      }),
      /boom/,
    )
    assert.equal(seenInside, FROZEN_MS, 'fn 执行期间确实处于冻结')
    assert.equal(frozenTimeAt(), null, '异常后必须已还原')
    assert.ok(Date.now() > FROZEN_MS, '还原后回到真实时钟')
  })

  test('禁止嵌套冻结：第二次冻结直接抛，且外层冻结不被内层抹掉', () => {
    const outer = '2018-01-01T00:00:00+08:00'
    const h = freezeTime(outer)
    try {
      assert.throws(() => freezeTime(FROZEN), /禁止嵌套冻结/, '内层冻结必须 fail-fast')
      // 关键：抛错发生在替换 globalThis.Date 之前，所以外层冻结原样还在
      assert.equal(Date.now(), Date.parse(outer), '内层抛错后外层冻结必须仍然生效')
      assert.equal(frozenTimeAt(), Date.parse(outer), 'frozenTimeAt() 仍应报告外层时刻')
    } finally {
      h.restore()
    }
    assert.equal(frozenTimeAt(), null)
  })

  test('禁止无参冻结（冻到“真实 now”＝没冻，跨零点炸弹照旧）', () => {
    for (const bad of [undefined, null, ''] as unknown as [number]) {
      assert.throws(() => freezeTime(bad), /必须显式给出冻结时刻/, `无参冻结必须拒：${String(bad)}`)
    }
    assert.equal(frozenTimeAt(), null, '拒冻后不得留下半冻结状态')
    assert.equal(typeof today(), 'string', '拒冻后真实时钟仍可用')
  })

  test('restore 幂等：重复还原安全（teardown 被跑两次不应改变结论）', () => {
    freezeTime(FROZEN)
    restoreFrozenTime()
    const afterFirst = Date.now()
    restoreFrozenTime()
    assert.equal(frozenTimeAt(), null)
    assert.ok(Date.now() >= afterFirst, '二次 restore 不得把时钟改回冻结态')
  })

  test('边界反证（真库）：MySQL 侧 NOW() 不受 JS 冻结影响＝跨侧时钟断言禁用冻结', async () => {
    // JS 侧确实冻住了……
    const dbRows = await withFrozenTime(FROZEN, async () => {
      assert.equal(today(), '2019-03-04', '用例内 JS 侧应处于冻结')
      return await q('SELECT NOW() AS db_now, @@session.time_zone AS tz')
    })
    const dbNow = String(dbRows[0].db_now)
    assert.notEqual(dbNow.slice(0, 4), '2019', `DB 侧 NOW() 竟跟着 JS 时钟走了：${dbNow}`)
    // 还原后 DB 读数与冻结期间一致（同一台库，不受本设施任何影响）
    const afterRows = await q('SELECT NOW() AS db_now')
    assert.equal(String(afterRows[0].db_now).slice(0, 4), dbNow.slice(0, 4), '两次 DB 年份应同为真实年份')
    assert.ok(dbRows[0].tz, '会话时区留档：DB 侧时钟口径由它决定，与 JS 冻结无关')
  })
})
