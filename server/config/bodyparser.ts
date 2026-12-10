import { defineConfig } from '@adonisjs/bodyparser'

// P0-01：官方 BodyParserMiddleware 配置（@adonisjs/bodyparser v11）。
// 旧文件是「自定义 json_body_middleware 自解析」时的手写 schema（files 键），
// 官方 middleware 只认 allowedMethods + json/form/raw/multipart 四段——直接按官方类型收敛。
//
// 官方默认值（defineConfig 合并，见 node_modules/@adonisjs/bodyparser/build/define_config-*.js）：
//   allowedMethods 默认 POST/PUT/PATCH/DELETE
//   json.strict 默认 true（坏 JSON 拒绝，非 {/[ 开头 → Exception 422；语法坏 → SyntaxError 400）
//   multipart.maxFields 默认 1000、autoProcess 默认 true、limit 默认 20mb
// 这里只覆盖量级与文件名策略；strict 维持默认（不显式写 false）。
export default defineConfig({
  allowedMethods: ['POST', 'PUT', 'PATCH', 'DELETE'],

  raw: {
    encoding: 'utf-8',
    limit: '10mb',
    types: ['application/json', 'text/plain'],
  },

  json: {
    encoding: 'utf-8',
    limit: '10mb',
    types: ['application/json'],
  },

  form: {
    encoding: 'utf-8',
    limit: '10mb',
    convertEmptyStringsToNull: true,
    trimWhitespaces: true,
  },

  // 官方 multipart 配置（P0-01 附件上传用的临时目录落盘）
  multipart: {
    types: ['multipart/form-data'],
    limit: '50mb',
    autoProcess: true,
    maxFields: 1000,
    convertEmptyStringsToNull: true,
    trimWhitespaces: false,
    processManually: [],
    tmpFileName: () => `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  },
})