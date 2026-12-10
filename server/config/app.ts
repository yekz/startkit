// http 段必须经 @adonisjs/http-server 的 defineConfig 归一化后再交出。
//
// 契约（框架侧，定位）：@adonisjs/core 的 app_provider 直接
//   const config = app.config.get('app.http')
//   new Server(app, encryption, emitter, logger, config)
// ——**原样消费、不做任何默认合并**。而默认值（qs / cookie / etag / redirect /
// onBadUrl / generateRequestId / useAsyncLocalStorage / allowMethodSpoofing /
// subdomainOffset / jsonpCallbackName）只存在于 @adonisjs/http-server 的
// defineConfig 里。少了归一化 → config.qs 为 undefined → Server 构造时
// `new Qs(undefined)` 不报错，**首次解析查询串才抛 TypeError 并崩掉整个进程**
// （实测：任何带 `?` 的请求都会 500 + 进程退出重启）。
//
// @adonisjs/core/http 再导出 @adonisjs/http-server 全部内容，故用 core 的子路径导入，
// 不引入新的直接依赖。
//
// 本文件导出的是 ConfigManager 的 `app.*` 命名空间，**不是 RC 文件**：
// `@adonisjs/core/app` 的 defineConfig 只认 RcFileInput（无 http 键），用它就必须把
// 整份对象 cast 掉才能过编译，类型校验随之全丢。故各段自行经本段框架的归一化函数
// 交出、顶层直接导出字面量——新增段同样受检。
import { defineConfig as defineHttpConfig } from '@adonisjs/core/http'

/**
 * trustProxy：信任反向代理传递的 X-Forwarded-* 头。
 * prod 只信任 nginx 本地反代（127.0.0.1），防止外部攻击者伪造 IP。
 * dev 保留宽松（本地无 nginx）。
 *
 * ⚠️ 值形态必须符合 AdonisJS v7 / proxy-addr 契约：`string | boolean | (addr, i) => boolean`。
 * 教训（经 tsc 门禁暴露并修正）：`() => ['127.0.0.1']` 是 **v5 语义**写法，
 * v7 会把该函数直接当 proxy-addr 谓词调用，返回非空数组恒为真 → 实际「信任所有代理」，
 * 与声明的意图相反（X-Forwarded-For/Host 可被任意客户端伪造，request.ip() 会取到伪造值）。
 */
const isProd = process.env.NODE_ENV === 'production'

/** 本文件（`app.*` 命名空间）当前向框架交出的段；新增段须在此登记，否则编译不过。 */
type AppConfigFile = {
  http: ReturnType<typeof defineHttpConfig>
}

export default {
  http: defineHttpConfig({
    trustProxy: isProd ? '127.0.0.1' : true,
    serializeJSON: (value: unknown) => JSON.stringify(value),
  }),
} satisfies AppConfigFile
