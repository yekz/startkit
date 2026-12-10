import { BaseModel, SnakeCaseNamingStrategy } from '@adonisjs/lucid/orm'
import type { CherryPick, HooksHandler, LucidModel, LucidRow, ModelObject, ModelPaginatorContract, ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'

/** P2-13：软删旁路标记。挂在 query builder 实例上（WeakMap 不泄漏）；
 *  注意：builder.clone() 会产生新实例、标记丢失——本项目软删模型上无 clone+取数依赖，可接受。 */
const SOFT_DELETE_BYPASS = new WeakMap<object, boolean>()

/** 发布状态过滤旁路标记（与软删同构）：withDrafts() 置位后跳过 published_at 非空过滤。 */
const PUBLISHED_BYPASS = new WeakMap<object, boolean>()

/**
 * 把 JSON 字符串数组列（库里 TEXT 存 "[1,3,5]"）还原成 JS 数组。
 * 保守策略：已是数组原样返回；非字符串/无法解析为数组的字符串原样保留，绝不静默丢数。
 * 导出供 transformer 层（$attributes 直读绕过 serialize 钩子）复用。
 */
export function toJsonArray(v: unknown): unknown {
  if (Array.isArray(v)) return v
  if (typeof v !== 'string' || v === '') return v
  try {
    const p = JSON.parse(v)
    return Array.isArray(p) ? p : v
  } catch {
    return v
  }
}

/**
 * 把 JSON 对象列（库里 TEXT 存 `{"weekday":[1,3]}`）还原成 JS 对象。
 * 与 toJsonArray 的差别是刻意的：这里非对象（null／空串／非法串／数组）一律折成 null，
 * 出网类型因此是单一的 `Record | null`——若照「非法串原样保留」吐字符串，消费端 `?.` 取值
 * 导出供 transformer 层（$attributes 直读绕过 serialize 钩子）复用。
 */
export function toJsonObject(v: unknown): Record<string, unknown> | null {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  if (typeof v !== 'string' || v === '') return null
  try {
    const p = JSON.parse(v)
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * 全模型基类。
 *
 * 【命名策略 = snake_case（P-1 功能等价铁律）】
 * 响应体键名一律 snake_case（`team_id` / `min_qty` / `expiry_date`）。
 * 小程序与管理端前端按 snake_case 取字段，若后端改吐 camelCase，
 * 前端会静默取到 undefined——这不是「风格差异」，是 P-1 定义的等价性破坏。
 * Lucid 默认 CamelCaseNamingStrategy 的 serializedName 输出 camelCase，故显式改 snake_case。
 *
 * 【约束：必须在任何 Model 首次查询之前生效】
 * Lucid 的列元数据（serializedName / columnName）在模型首次 boot() 时计算并缓存。
 * 实测「先查询再设置」→ 仍是 camelCase；「先设 static 字段再查询」→ snake_case 生效。
 * 放在基类 static 字段上，import 顺序即保证早于任何查询。
 *
 * 【不解决表名问题】
 * 两种命名策略的 tableName() 实现相同（pluralize + snakeCase），
 * 故与 migration 表名不一致的模型仍须各自声明 static tableName。
 */
export default class AppBaseModel extends BaseModel {
  static override namingStrategy = new SnakeCaseNamingStrategy()

  /**
   * 【表限定列别名带 `$` 分隔（列名冲突闸）】
   * Lucid 水合结果行时按「列别名 → 真实列名」的顺序反查属性名
   * （`BaseModel.$consumeAdapterResult` 里 `columnAliasesToAttributes.get(key) || columnsToAttributes.get(key)`），
   * 别名表由 `$getColumnAlias` 生成、缺省形态是 `${table}_${column}`。该缺省形态与真实列名**同形**时，
   * 别名查找会吞掉真实列：表 `T` 的 `id` 列别名恰为 `T_id`，一旦该表另有真实列 `T_id`，于是
   *   · 业务 id 列的值被灌进 `id` 属性（真实自增主键在实例上不可见）；
   *   · `T_id` 属性恒 undefined ⇒ belongsTo 的配对判据
   *     `related[localKey] !== undefined` 永假 ⇒ 关系静默为空、不报错
   *     （症状＝列表里靠该关系贴出的名称列整片空）。
   * 本覆写在表名与列名之间插 `$`：MySQL 允许标识符含 `$`，而本项目列名一律小写下划线，
   *   因此别名不可能等于任何真实列名，两条查找路径各归其位。
   * 消费面：全仓读路径的 select 只用裸列名（`Model.query().select([...])`），
   *   不消费 `columnsForSelect()` 的别名串 ⇒ 覆写只改键名解析、不改任何 SQL。
   */
  static override $getColumnAlias(columnName: string): string {
    return `${this.table}$${columnName}`
  }

  /**
   * 【软删统一 scope（统一用 deleted_at）】
   *
   * 语义：`deleted_at` 非空 = 已软删，默认查询自动排除；`.withTrashed()` 显式包含；
   * `.onlyTrashed()` 只看已删。与 Laravel SoftDeletes 同心智（本项目统一收口到 deleted_at，
   * 不用 `deleted` 布尔列过滤——布尔列保留为写入侧遗留字段）。
   *
   * 【Lucid 无全局 scope 的事实与对策（实证，勿再重复调研）】
   * Lucid v22.4.2 既无 Eloquent 的 addGlobalScope，也无 SoftDeletes mixin
   * （`grep addGlobalScope/SoftDeletes node_modules/@adonisjs/lucid/build/` 均 0 命中）。
   * 可行的注入点是「模型查询钩子」——Lucid 三条读取终端统一触发 before:* 钩子
   * （query_builder/index.js：first()→before:find@361、exec()→before:fetch@625、
   * paginate()→before:paginate@655+before:fetch@656），钩子内按列补 whereNull。
   * `count()` 不走钩子（仅 select 类 fetch 触发），计数的调用点须显式补 deleted_at 过滤条件。
   *
   * 【子类开启方式】
   * 由 tools/gen_db_schema.py 生成：canon 集合含 `deleted_at` 字段时自动产出
   * `static softDeletes = true`（同 P2-18 关系进 canon 的既定模式）。
   *
    * 【回滚开关】SOFT_DELETE_SCOPE=0 环境变量可整域关闭。
   */
  static softDeletes = false
  static softDeleteColumn = 'deleted_at'

  /**
   * 【发布状态统一 scope（未发布 = 不存在，默认过滤）】
   *
   * 语义：`published_at` 非空 = 已发布，默认查询只返回已发布记录；
   * `.withDrafts()` 显式包含未发布草稿；`.onlyDrafts()` 只看未发布。
   * 与 Laravel scopePublished 同心智，但默认方向相反（Laravel 需显式调 scope，
   * 本项目为防漏默认过滤，需要草稿时显式 withDrafts）。
   *
   * 【子类开启方式】
   * 由 tools/gen_db_schema.py 生成：canon 集合含 `published_at` 字段时自动产出
   * `static publishedScope = true`。
   *
   * 【回滚开关】PUBLISHED_SCOPE=0 环境变量可整域关闭。
   */
  static publishedScope = false
  static publishedAtColumn = 'published_at'

  /**
   * 注册查询钩子注入（软删 + 发布状态过滤，合并）。
   *
   * 【Lucid 无全局 scope 的事实与对策】
   * Lucid 既无 Eloquent 的 addGlobalScope，也无 SoftDeletes mixin。
   * 注入点 = 模型查询钩子：Lucid 三条读取终端统一触发 before:* 钩子
   * （first()→before:find、exec()→before:fetch、paginate()→before:paginate+before:fetch），
   * 钩子内按列补 where 条件。
   * `count()` 不走钩子（仅 select 类 fetch 触发），需计数的调用点显式补条件。
   *
   * 注意：Lucid 的 `booted` 是布尔状态而非生命周期方法，
   * 且 `BaseModel.boot()` 的幂等守卫在**函数内部**——覆写者必须在最前自守，
   * 否则每次 query() 都会重复注册钩子（实测一条 SQL 累积 40+ 个重复条件）。
   */
  static override boot() {
    // Lucid 的类侧能力（booted / boot / before / after）全部声明在 LucidModel 接口上（BaseModel
    // 表达式的类型），但 TS 不把基类表达式类型的这批成员透传到派生类的静态侧 —— 逐处做真实声明
     // 形状断言（LucidModel＝运行时类侧的声明形状），避免使用 `(this as any)` 绕行。
     // 断言纯类型层，不改变编译产物，故不引入 `const model = this` 这类别名语句（那会多一行）。
    if ((this as unknown as LucidModel).booted === true) return
    BaseModel.boot.call(this)

     // boolean 列统一 cast 钩子（所有模型可用，不依赖软删/发布过滤）
    if (this.booleanColumns.length) {
      const castOne = (inst: LucidRow) => this.castBoolean(inst)
      const castMany = (results: LucidRow[]) => results.forEach((r) => this.castBoolean(r))
      ;(this as unknown as LucidModel).after('find', castOne)
      ;(this as unknown as LucidModel).after('fetch', castMany)
      // 运行时 paginate 钩子实参是 Array 形分页器（SimplePaginatorContract extends Array），
      // Lucid 声明面不含 `data` 成员；`p.data` 运行时为 undefined → `|| []` 落空数组（原语义不变），
      // 真正的 cast 由 after:fetch 钩子补做，交叉型只是补上声明面缺失的可选读取。
      ;(this as unknown as LucidModel).after('paginate', (p: ModelPaginatorContract<LucidRow> & { data?: LucidRow[] }) => castMany(p.data || []))
    }

    // JSON 数组列写侧统一 serialize（before:save 覆盖 insert/update 双路，见 jsonArrayColumns 注释）
    if (this.jsonArrayColumns.length) {
      ;(this as unknown as LucidModel).before('save', (inst: LucidRow) => this.stringifyJsonArrayColumns(inst))
    }

    // 软删：deleted_at 为空才返回
    if (this.softDeletes && process.env.SOFT_DELETE_SCOPE !== '0') {
      const col = this.softDeleteColumn
      const apply = (qb: ModelQueryBuilderContract<LucidModel>) => {
        if (!SOFT_DELETE_BYPASS.get(qb)) qb.whereNull(col)
      }
      ;(this as unknown as LucidModel).before('find', apply)
      ;(this as unknown as LucidModel).before('fetch', apply)
      // Lucid 声明 before:paginate 实参为 [countQuery, mainQuery] 元组（query_builder/index.js:655），
      // 与 find/fetch 共用一个 handler 是原代码既有形状；断言仅满足重载解析，运行时一字未改。
      ;(this as unknown as LucidModel).before('paginate', apply as unknown as HooksHandler<[ModelQueryBuilderContract<LucidModel>, ModelQueryBuilderContract<LucidModel>], 'paginate'>)
    }

    // 发布状态过滤：published_at 非空才返回（未发布 = 不存在）
    if (this.publishedScope && process.env.PUBLISHED_SCOPE !== '0') {
      const col = this.publishedAtColumn
      const apply = (qb: ModelQueryBuilderContract<LucidModel>) => {
        if (!PUBLISHED_BYPASS.get(qb)) qb.whereNotNull(col)
      }
      ;(this as unknown as LucidModel).before('find', apply)
      ;(this as unknown as LucidModel).before('fetch', apply)
      // 同软删块：before:paginate 的元组声明形状断言，仅为重载解析，运行时不变。
      ;(this as unknown as LucidModel).before('paginate', apply as unknown as HooksHandler<[ModelQueryBuilderContract<LucidModel>, ModelQueryBuilderContract<LucidModel>], 'paginate'>)
    }
  }

  /** 显式包含已软删记录（Laravel withTrashed 同款）。类型安全：不改 query 链的类型推断。 */
  static withTrashed<M extends LucidModel, R = unknown>(
    query: ModelQueryBuilderContract<M, R>
  ): ModelQueryBuilderContract<M, R> {
    SOFT_DELETE_BYPASS.set(query as unknown as object, true)
    return query
  }

  /** 只看已软删记录 */
  static onlyTrashed<M extends LucidModel, R = unknown>(
    query: ModelQueryBuilderContract<M, R>
  ): ModelQueryBuilderContract<M, R> {
    SOFT_DELETE_BYPASS.set(query as unknown as object, true)
    ;query.whereNotNull(this.softDeleteColumn)
    return query
  }

  /** 显式包含未发布草稿（未发布 = published_at 为空）。默认查询只返回已发布。 */
  static withDrafts<M extends LucidModel, R = unknown>(
    query: ModelQueryBuilderContract<M, R>
  ): ModelQueryBuilderContract<M, R> {
    PUBLISHED_BYPASS.set(query as unknown as object, true)
    return query
  }

  /** 只看未发布草稿 */
  static onlyDrafts<M extends LucidModel, R = unknown>(
    query: ModelQueryBuilderContract<M, R>
  ): ModelQueryBuilderContract<M, R> {
    PUBLISHED_BYPASS.set(query as unknown as object, true)
    ;query.whereNull(this.publishedAtColumn)
    return query
  }

  /**
   * 【P2-15 · boolean 列统一 cast】
   *
   * canon 的 `bool` 列生成迁移为 table.boolean → MySQL tinyint(1)；mysql2 未开 typeCast，
   * 读回为 number（0/1）。Lucid @column() 默认不做类型 cast，读取后 model 实例属性 = number，
   * 导致严格比较 `=== true`/`=== false` 静默失败（如 ScheduleShiftService `enabled === false` 停用判定）。
   *
   * 方案：AppBaseModel 注册 after:find / after:fetch 钩子，统一把 `$attributes` 中声明为 boolean 列的值
   * 转成 true/false。每模型通过 `static booleanColumns: string[]` 列出该模型的 boolean 列。
   *
   * 写入方向：mysql2 把 JS boolean 绑为 1/0，tinyint(1) 列按值存储，无需 prepare 钩子。
   */
  static booleanColumns: string[] = []

  /**
   * 【JSON 数组列写侧统一 serialize】
   *
   * 机制：`static jsonArrayColumns`（由 tools/gen_db_schema.py 按 canon 派生，多数模型为空数组）
   * 必须读写对称——只有读侧 serialize() 还原、写侧缺 prepare 时，Lucid save 直传 JS 数组会被 knex 展开成
   * 多值绑定（INSERT INTO t (col) VALUES (?, ?) 列数与值数不匹配 → "Column count doesn't match"）。
   *
   * 方案：boot() 注册 before:save 钩子（Lucid base_model.js:1525/1540 实证：before:create /
   * before:update 之后、payload 构建之前触发，insert/update 双路统一覆盖），把 $attributes 中
   * jsonArrayColumns 声明列的数组值原地 JSON.stringify。字符串（服务层已序列化）原样透传，
   * null/undefined 跳过。
   *
   * 【in-memory 形态约定】保存后 $attributes 持久为 JSON 字符串（与查询加载形态一致），
   * HTTP 输出经 serialize() 统一还原成数组。服务层保存后需继续以数组语义消费时，
   * 应使用局部变量而非回读实例属性。
   *
   * 【不覆盖的路径】query builder 级 `Model.query().update({ col: [...] })` 不走实例钩子，
   * 直传数组同样会被 knex 展开炸列——新增此类写路径时须自行 stringify（或改走实例 save）。
   */
  static jsonArrayColumns: string[] = []

  /** 把实例 $attributes 中 jsonArrayColumns 声明列的数组值原地 stringify（字符串/null 透传） */
  private static stringifyJsonArrayColumns(inst: LucidRow) {
    const cols = this.jsonArrayColumns
    const attrs = inst.$attributes
    if (!attrs) return
    for (const col of cols) {
      if (Array.isArray(attrs[col])) attrs[col] = JSON.stringify(attrs[col])
    }
  }

  /** 把 model 实例声明的 boolean 列从 0/1 number cast 成 true/false boolean */
  private static castBoolean(inst: LucidRow) {
    const cols = this.booleanColumns
    if (!cols || !cols.length) return
    const attrs = inst.$attributes
    if (!attrs) return
    for (const col of cols) {
      const v = attrs[col]
      if (v === null || v === undefined) continue
      if (typeof v === 'boolean') continue // 已 cast 过，跳过
      attrs[col] = Boolean(v)
    }
  }

  override serialize(cherryPick?: CherryPick): ModelObject {
    const result = super.serialize(cherryPick)
    // JSON 数组列（`static jsonArrayColumns` 由 canon 派生）：HTTP 序列化时还原成数组，
    // 对象列（`object`）不在此列，属真正的单对象，不得当数组展开。
    // ModelObject＝Lucid 对 serialize 出参的声明形状（键为列名、值任意），与旧标注 Record<string, any> 等价。
    const arrayCols = (this.constructor as typeof AppBaseModel).jsonArrayColumns || []
    for (const col of arrayCols) {
      if (result[col] !== undefined && result[col] !== null) {
        result[col] = toJsonArray(result[col])
      }
    }
    return result
  }
}
