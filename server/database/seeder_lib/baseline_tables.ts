// database/seeder_lib/baseline_tables.ts
// 基准表 / 框架表 / 全局配置表 / KEEP 白名单 —— 全仓库统一来源。
//
// 为什么在这里：BaselineSeeder wipe、database_seeder wipe、adonis-bridge truncateAll
// 三个地方都需要「哪些表不该清」的语义，之前各写各的容易漂移。
// 改表名/加新基准表时，只改本文件一处即可。

/** 基准表（唯一数据源，BaselineSeeder 初始化时显式清空并重建）。
 *  顺序有意义：子表先清，再清主表（外键依赖）。 */
export const BASELINE_TABLES: readonly string[] = [
  // 子表先清 → 主表后清（外键依赖，虽 FK_CHECKS=0 但顺序可读）
  'form_schema_versions', 'form_mounts',
  'invitations', 'members', 'platform_admins',
  'teams', 'form_schemas',
  'users', 'roles',
]

/** 框架表（Lucid 迁移状态 / adonisjs 锁 / knex 迁移元数据）。任何时候都不应被业务 seed/truncate 碰到。 */
export const FRAMEWORK_TABLES: readonly string[] = [
  'adonis_schema', 'adonis_schema_versions', 'locks',
  'knex_migrations', 'knex_migrations_lock',
]

/**
 * 全局配置 / 参考数据表（**非 BaselineSeeder 产物**，由 migrations 或后台配置维护）。
 *
 * 为什么不并入 BASELINE_TABLES：BASELINE_TABLES 会被 BaselineSeeder 清空并按其常量数组重建，
 * 而本类表的真相在 migrations（幂等播种）与线上后台配置里，清掉即丢配置。
 *
 * 为什么必须进 KEEP_TABLES：
 *   测试引导用**模板库结构克隆**（`CREATE TABLE LIKE`）替代 `migration:fresh + seed`
 *   （server/database/seeder_lib/template_schema.ts）。结构克隆不带数据，只有 KEEP 表随模板带数据。
 *   漏登记 → 测试库该表存在但 0 行 → 依赖该配置的业务链路静默降级（前 points_categories
 *   即此类实例，已随积分域下线；本类实例现只剩 approval_flows）。
 */
export const CONFIG_TABLES: readonly string[] = [
  // team_id=NULL 的全局默认审批流程（配置，不随造数清空）
  'approval_flows',
  //  缺行会让 PointsService.systemDefaultCategoryId() 返回 null 致自动扣分静默跳过）已随域下线。
]

/** database_seeder wipe() 的 KEEP 白名单 —— 不清这些表：基准表 + 框架表 + 全局配置表。 */
export const KEEP_TABLES: ReadonlySet<string> = new Set([
  ...BASELINE_TABLES,
  ...FRAMEWORK_TABLES,
  ...CONFIG_TABLES,
])
