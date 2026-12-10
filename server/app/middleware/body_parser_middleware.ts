// body_parser_middleware.ts — 官方 bodyparser 适配垫片
//
// 背景：框架全局 middleware 的懒加载绑定要求模块 **default export class**（fold 的
// parseBindingReference 会取 module.exports.default 实例化，缺失抛 "Missing export default"），
// 而 @adonisjs/bodyparser 只提供 **命名导出** BodyParserMiddleware、且该包没有 provider 可注入
// config（exports 仅 . / ./factories / ./bodyparser_middleware / ./types）。
// 因此本文件做适配：default export 一个转发类，构造时读取官方 config（bodyparser.ts）
// 实例化官方 BodyParserMiddleware，handle 原样转发。
//
// 注意：本文件的模块级 import 官方类，会让框架绑定解析器拿到 default export（本 class）。
// 官方类只在构造阶段 new，运行时零额外开销。
import { BodyParserMiddleware as OfficialBodyParserMiddleware } from '@adonisjs/bodyparser/bodyparser_middleware'
import bodyParserConfig from '#config/bodyparser'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

export default class BodyParserMiddleware {
  #official: OfficialBodyParserMiddleware

  constructor() {
    // defineConfig 已把默认值合并进 config（BodyParserConfig），直接实例化官方中间件
    this.#official = new OfficialBodyParserMiddleware(bodyParserConfig)
  }

  async handle(ctx: HttpContext, next: NextFn) {
    return this.#official.handle(ctx, next)
  }
}
