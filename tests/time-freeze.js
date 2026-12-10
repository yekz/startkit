// tests/time-freeze.js —— 测试用可控时钟（墙钟时间炸弹专用设施）
//
// 存在理由：两条用例以真实墙钟构造时间，跨「日界/打烊界」必红，且历史上两次被误判为
// 「基线存量红」（详见 docs/system/待办.md 归档块 + CHANGE_CHECKLIST-PITFALLS）：
//   ① server/tests/task_remind.spec.ts —— dueInMinutes() 取 Date.now()+N；本地 23:42~24:00
//      （起点由 ⑧ 的 18min 偏移决定，实测）时 due_at 跨零点，与 task_remind.task.ts:74
//      的 `due_at.startsWith(today())` 日窗失配
//      本地 ≥20:30 时死线 = now+1h 超出打烊 21:30 → AfterSaleService.ts:591 打烊裁剪返回 null。
// 两条的共同解法 = 把「now」钉在营业时段内的固定时刻，使断言与运行时刻无关（业务行为本就正确）。
//
// 实现要点：**只覆写 Date.now 不够** —— `new Date()`（无参）走引擎内部时钟，不经过 Date.now()，
//   故必须替换 globalThis.Date 本身。此处用普通函数 + 复用 RealDate.prototype，使
//   `instanceof Date`、`Date()`（无 new 调用返回字符串）两种语义都保持。
//   带参构造 `new Date(ms)` / `new Date('...')` 一律透传真实实现，不受冻结影响。
//
// 用法（必须成对，推荐 withFrozenClock；Japa 侧可用 group.each.setup/teardown）：
//   const { withFrozenClock } = require('../time-freeze')
//   await withFrozenClock(`${today}T10:30:00+08:00`, async () => { ... })
//
// 污染风险：Japa 单进程跑全部 spec（server/tests/run_japa.ts files=['tests/**/*.spec.ts']），
//   未还原会污染后续 spec；小程序侧由 --test-isolation=process 天然隔离。
//   restoreClock() 幂等，可安全重复调用。
// 边界（决定要不要冻之前必须知道）：本设施只换 **JS 侧** 的 Date，MySQL 侧的 `NOW()`／
//   `CURRENT_TIMESTAMP`／`ON UPDATE CURRENT_TIMESTAMP`／`CURDATE()` 一律不受控——它们由数据库
//   自己的时钟决定。⇒ 凡「同一断言里既有 JS 算出的时间、又有 DB 生成或按 DB 时钟比较的时间」
//   的用例**禁止冻结**：冻了只是把两侧时钟人为错开，比 flaky 更糟（稳定地错）。
//   这条边界不是口头承诺，有一枚真库反证在 server/tests/freeze_time.spec.ts（「DB 侧时钟不受控」）。
// 禁止嵌套冻结：内层 restore 会连带抹掉外层冻结 ⇒ freezeClock 第二次进直接抛（fail-fast）。
'use strict'

const RealDate = Date

/** 当前冻结时刻（毫秒）；未冻结＝null。供判据与探针读，不要让调用方靠「有没有抛」来推断状态。 */
let _frozenAt = null

/** 冻结全局时钟到指定时刻（接受任意 Date 可解析的时间串）。返回冻结后的毫秒时间戳。
 *  禁止嵌套冻结：内层 restoreClock() 会把外层的冻结一起抹掉（还原成真实时钟），
 *  而外层自己以为还在冻结里——这是最坏的一种假绿，故 fail-fast。需要换时刻就先 restore。 */
function freezeClock(at) {
  if (at === undefined || at === null || at === '') {
    throw new Error('freezeClock: 必须显式给出冻结时刻（冻到“真实 now”等于没冻，跨零点炸弹照旧）')
  }
  if (_frozenAt !== null) {
    throw new Error(`freezeClock: 时钟已冻结在 ${_frozenAt}，禁止嵌套冻结（内层还原会连带丢掉外层冻结）；先 restoreClock() 再冻`)
  }
  const frozenMs = new RealDate(at).getTime()
  if (!Number.isFinite(frozenMs)) throw new Error(`freezeClock: 无法解析的时间 ${String(at)}`)

  function FrozenDate(...args) {
    if (!new.target) return new RealDate(frozenMs).toString()
    return args.length === 0 ? new RealDate(frozenMs) : new RealDate(...args)
  }
  FrozenDate.prototype = RealDate.prototype
  FrozenDate.now = () => frozenMs
  FrozenDate.parse = RealDate.parse
  FrozenDate.UTC = RealDate.UTC
  globalThis.Date = FrozenDate
  _frozenAt = frozenMs
  return frozenMs
}

/** 还原真实时钟（幂等）。 */
function restoreClock() {
  _frozenAt = null
  globalThis.Date = RealDate
}

/** 当前是否处于冻结中（还原后为 null）。 */
function frozenClockAt() {
  return _frozenAt
}

/** 在冻结时钟下执行 fn（同步/异步皆可），无论成败都还原。 */
async function withFrozenClock(at, fn) {
  freezeClock(at)
  try {
    return await fn()
  } finally {
    restoreClock()
  }
}

/**
 * 从环境变量取冻结时刻并冻结（跨进程时钟旋钮的服务端腿，批 U3 甲）。
 *
 * 存在理由：`server/tests/bootstrap.ts:2` 的 server 是**独立进程**（`spawn` 出去、全局只启一次、
 * 所有 spec 共享），spec 侧的 `freezeClock()` 换不到它的 `globalThis.Date` ⇒ 凡「断言拿 spec 侧
 * 算出的日/时刻去比 server 侧算出的日/时刻」（`task_list_filter_pushdown.spec.ts` 的今日时间轴、
 * `TaskService.ts:111/746 localWallDay()`）在本地跨零点跑批时两侧分家。本函数把同一个时刻交给
 * server 进程自己冻结，两侧才第一次同源。
 *
 * 三条不可省的口径：
 *   ① 只认显式环境变量（默认 `TEST_FIXED_TIME`），**未设＝完全不冻结**＝生产路径零行为变化；
 *   ② 设了但解析不出＝直接抛（fail-closed）。静默当成没设＝两侧仍走真实墙钟却自以为钉过，
 *      比不冻更糟（同 `freezeClock` 拒绝无参的同一条理由）；
 *   ③ 冻结面只有 JS 侧 `Date`，DB 侧 `NOW()`／`CURRENT_TIMESTAMP` 照旧不受控（见文件头边界段）。
 *
 * 粒度＝**整轮套件**：server 进程一次起、共享用，所以这个旋钮不能按单枚 spec 开关；
 * 用它跑全量＝把所有 HTTP spec 的 server 侧时钟一起钉住，凡与 DB 时钟比较的面都须先审（分拣表 §5 后续批）。
 * 返回冻结后的毫秒；未启用返回 null。
 */
function freezeClockFromEnv(envName = 'TEST_FIXED_TIME') {
  const raw = process.env[envName]
  if (raw === undefined || raw === null || String(raw).trim() === '') return null
  const at = String(raw).trim()
  if (!Number.isFinite(new RealDate(at).getTime())) {
    throw new Error(
      `freezeClockFromEnv: ${envName}=${JSON.stringify(at)} 解析不出时刻，拒绝启动（当没设＝两侧各走真实墙钟＝稳定地错）`,
    )
  }
  return freezeClock(at)
}

module.exports = { freezeClock, restoreClock, withFrozenClock, frozenClockAt, freezeClockFromEnv }
