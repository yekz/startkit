// tests/time-freeze.d.ts —— 纯 JS 时钟设施的对外类型声明（与 time-freeze.js 同目录、同模块名）。
//
// 存在理由：server/tests/helpers.ts 以 ES 语法导入仓库根 tests/time-freeze.js。该文件是纯 JS，
// 原先无 .d.ts，且不在 server/tsconfig 的 include 面里，TypeScript 只能报 TS7016（隐式 any 模块）。
// 这里只描述 JS 实际导出面，不改运行期行为，也不放宽任何严格度开关。
//
// 维护口径：改 time-freeze.js 的导出签名时必须同批改本文件，否则类型面与运行期分家。

/** 冻结全局时钟到指定时刻（接受任意 Date 可解析的入参）。返回冻结后的毫秒时间戳。禁嵌套冻结。 */
export declare function freezeClock(at: string | number | Date): number

/** 还原真实时钟。幂等，可重复调用。 */
export declare function restoreClock(): void

/** 在冻结时钟下执行 fn（同步/异步皆可），无论成败都还原。 */
export declare function withFrozenClock<T>(at: string | number | Date, fn: () => T | Promise<T>): Promise<T>

/** 当前冻结时刻（毫秒）；未冻结＝null。 */
export declare function frozenClockAt(): number | null

/** 从环境变量取冻结时刻并冻结。未设＝不冻结并返回 null；设了但解析不出＝抛错（fail-closed）。 */
export declare function freezeClockFromEnv(envName?: string): number | null
