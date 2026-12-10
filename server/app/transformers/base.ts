// server/app/transformers/base.ts — Transformer 序列化层基类
//
// 职责边界（文件头约束，强制执行）：
//   AppBaseModel.serialize()  → 列名 → snake_case 键 + id 处理（已存在，不动）
//   Transformer               → 字段裁剪白名单 + 派生字段 + 关联名解析 + 敏感字段剔除
//
// 三条硬约束（违反即 PR 拦截）：
//   1. 纯函数：不得发 DB 查询、不得读 HttpContext；关联名一律由 ctx 注入
//   2. 白名单显式声明：输出字段逐个手写，禁止 ...rest 展开
//   3. 配套测试：每个 Transformer 一个 <domain>.spec.ts，断言字段集合

/** 模型 → API 视图的单一转换点 */
export interface Transformer<TIn, TOut> {
  item(src: TIn, ctx?: TransformCtx): TOut
  collection(src: TIn[], ctx?: TransformCtx): TOut[]
}

/** 转换上下文 — 关联名解析表由调用方一次性批量查好注入，禁止 Transformer 内 N+1 */
export interface TransformCtx {
  /** team_id → team_name 映射（批量查好传入） */
  teamNames?: Map<number | string, string>
  /** user_id → user_name 映射 */
  userNames?: Map<number | string, string>
  /** 自定义扩展槽：各 Transformer 按需声明自己需要的关联解析表 */
  [key: string]: unknown
}

/** 便捷基类实现 — 提供默认 collection()（调 item() map） */
export abstract class BaseTransformer<TIn, TOut> implements Transformer<TIn, TOut> {
  abstract item(src: TIn, ctx?: TransformCtx): TOut

  collection(src: TIn[], ctx?: TransformCtx): TOut[] {
    return src.map(s => this.item(s, ctx))
  }
}
