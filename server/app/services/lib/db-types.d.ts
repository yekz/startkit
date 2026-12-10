// 云数据库最小类型声明（编码规范 A）：供 checkJs 推断查询链回调参数
// 覆盖 api 使用的方法子集；mock-db（tests/）与 wx-server-sdk 均满足该接口形状

/** 查询链（where → limit/skip/orderBy → get/count）。 */
export interface DbQuery {
  where(cond: Record<string, unknown>): DbQuery;
  limit(n: number): DbQuery;
  skip(n: number): DbQuery;
  orderBy(field: string, dir?: 'asc' | 'desc'): DbQuery;
  field(fields: Record<string, unknown>): DbQuery;
  get(): Promise<{ data: unknown[] }>;
  count(): Promise<{ total: number }>;
  update(options: { data: Record<string, unknown> }): Promise<unknown>;
  remove(): Promise<unknown>;
}

/** 单文档引用。 */
export interface DbDoc {
  get(): Promise<{ data: unknown }>;
  set(options: { data: Record<string, unknown> }): Promise<unknown>;
  update(options: { data: Record<string, unknown> }): Promise<unknown>;
  remove(): Promise<unknown>;
}

/** 集合。 */
export interface DbCollection {
  doc(id: string): DbDoc;
  where(cond: Record<string, unknown>): DbQuery;
  add(options: { data: Record<string, unknown> }): Promise<{ id: number }>;
  limit(n: number): DbQuery;
  skip(n: number): DbQuery;
  orderBy(field: string, dir?: 'asc' | 'desc'): DbQuery;
  count(): Promise<{ total: number }>;
  aggregate(pipeline: unknown[]): { end(): Promise<{ list: unknown[] }> };
}

/** 比较操作符结果（支持链式 and/or，对齐 wx-server-sdk db.command.gte(x).and(lte(y))）。 */
export interface DbCommandOp {
  and(...ops: unknown[]): unknown;
  or(...ops: unknown[]): unknown;
}

/** 命令操作符（_.in / _.neq 等）。 */
export interface DbCommand {
  in(v: unknown[]): unknown;
  nin(v: unknown[]): unknown;
  all(v: unknown[]): unknown;
  neq(v: unknown): unknown;
  lt(v: string | number | Date): DbCommandOp;
  lte(v: string | number | Date): DbCommandOp;
  gt(v: string | number | Date): DbCommandOp;
  gte(v: string | number | Date): DbCommandOp;
  exists(v: boolean): unknown;
  and(...ops: unknown[]): unknown;
  or(...ops: unknown[]): Record<string, unknown>;
  /** 原子自增（LOG-1/LOG-11，审计修复：额度扣减/单号计数器用）。 */
  inc(v: number): unknown;
}

/** 正则匹配条件（db.RegExp 构造，对齐云 SDK）。 */
export interface DbRegExp {
  regexp: string;
  options?: string;
}

/** 云数据库实例。 */
export interface Db {
  collection(name: string): DbCollection;
  command: DbCommand;
  /** 正则匹配查询（对齐云 SDK db.RegExp；mock 与真实 SDK 均实现）。 */
  RegExp(opts: { regexp: string; options?: string }): DbRegExp;
  /** 创建集合（后台扫码登录容错用；mock 与真实 SDK 均实现）。 */
  createCollection?(name: string): Promise<unknown>;
}
