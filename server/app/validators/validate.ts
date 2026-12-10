// validators/validate.ts — Vine v4 统一验证入口（P2-22 引入 Vine validators）
// 设计目标（与全仓既有惯例对齐）：
//   1. 错误码走项目 400（err.badRequest），不暴露 Vine 的 422 —— 全仓测试断言 e.code === 400
//   2. 文案用中文定制，与旧手写校验逐字一致（看板验收②：与 canon 单一事实源一致率 100%）
//   3. vine.number() 自动 coerce 纯数字字符串（"1"→1）——与 to-int 宽容语义天然兼容，
//      不破坏既有容错（49 处 to-int 调用点冻结不动）
// 用法：
//   const data = await validateSchema(createCategorySchema, body, {
//     'name.required': '分类名称必填',
//     'name.maxLength': '分类名称过长（最多 20 字）',
//   })
import vine, { symbols } from '@vinejs/vine'
import { err } from '../services/util.js'
import { getMessages } from '../services/lib/safe-error.js'

/** Vine schema → 推导出的校验结果类型（用 ITYPE symbol，Vine 内部类型标记） */
type VineInfer<T> = T extends { [symbols.ITYPE]: infer U } ? U : never

/**
 * `lines.0.amount.required` → `lines.*.amount.required`
 * （数组元素错误路径带真实下标，自定义文案只能写通配形态；仅用于 messages 回退查找）
 */
function wildcardKey(key: string): string {
  return key.replace(/\.\d+\./g, '.*.')
}

/** vine.compile 的参数类型（从方法签名提取，避免依赖未导出的 SchemaTypes） */
type VineSchema = Parameters<typeof vine.compile>[0]

/**
 * 回调收到的错误上下文＝下方 catch 块里 `first` 的形状（Vine 首个错误条目），可能为 null
 * （错误列表非数组/为空时）。写成具体形状而非 `unknown`：调用方的窄参数回调（参数为可选属性
 * 对象）在函数参数逆变下照样能赋进来，而函数体 `custom(first)` 也照常可编译。
 */
type MessageField = { rule?: string; field?: string; message?: string } | null

/** 单条文案：静态字符串，或按错误上下文现算的回调 */
type MessageValue = string | ((field: MessageField) => string)

/**
 * messages 表单源类型。`Readonly` 是关键字面：validators 侧文案常量一律写作 `{ … } as const`
 * （只读 ＋ 字面量值类型），可变索引签名吃不下它，调用点就会被迫加宽化 `as` 断言绕过；
 * 改吃只读形状后 `as const` 表与既有可变对象字面量（隐式索引签名）都能直接赋值。
 */
type MessageTable = Readonly<Record<string, MessageValue>>

/**
 * 校验入参：Vine 编译 schema → 校验 → 失败抛 err.badRequest(首个错误文案)。
 * messages 键为 `field.rule`（如 'name.required'），值可为字符串或函数。
 *
 * 泛型 T 须兼容 vine.compile 入参，返回值自动推导出字段类型（如 name: string, parent_id?: number）。
 * 调用点无需改签名即可获得编译期类型检查。
 *
 * 产物形状（实测验平，探针 `scripts/tmp/l44_equiv.cjs`）：`.optional()` 的键在值为
 * `null` 或 `undefined` 时**不落进产物**（键不存在），不是「键存在且值为 null」。
 * 因此「读点由原始 body 换侧改吃本函数产物」的等价性判据＝**该读取位下游表达式的取值相等**，
 * 不能写成「产物值与原始 body 逐字相等」。下游只按 `typeof === 'string'／'number'`、`=== true`、
 * `Array.isArray`、`?? 链`、`toPositiveInt`／`toIntInclZero` 这类形态归一取值的位点两形同果。
 */
export async function validateSchema<T extends VineSchema>(
  schema: T,
  data: unknown,
  messages: MessageTable = {},
): Promise<VineInfer<T>> {
  const validator = vine.compile(schema)
  try {
    // 消息定制：Vine 4.x 的 compile/validate options.messages 实测不生效，
    // 采用兼容做法——先生成后 query 自定义 messagesProvider（见下方 resolveMessage）
    return await validator.validate(data as unknown as Parameters<typeof validator.validate>[0]) // VineJS 入参声明面（InferInput 泛型）边界：仅收敛形状，运行时不变
  } catch (e: unknown) {
    const msgs = getMessages(e)
    const first = Array.isArray(msgs)
      ? (msgs[0] as { rule?: string; field?: string; message?: string })
      : null
    const rule = first?.rule
    const field = first?.field
    const key = field && rule ? `${field}.${rule}` : rule || 'required'
    // U-P1-08：数组元素路径带**下标**（如 `lines.0.amount.required`），
    // 自定义文案无法按下标穷举 → 追加「下标通配」回退：把 `.0.` 这类纯数字段换成 `.*.`。
    // 于是 `'lines.*.amount.required'` 能命中任意下标的明细项。仅作回退，不改既有精确键语义。
    const custom = messages[key] ?? messages[wildcardKey(key)]
    let msg: string
    if (typeof custom === 'function') {
      msg = custom(first)
    } else if (typeof custom === 'string') {
      msg = custom
    } else {
      msg = first?.message || '参数校验失败'
    }
    throw err.badRequest(msg)
  }
}
