// tests/ignitor-boot.ts — 只 boot Ignitor，不导入任何 Factory
//
// 为什么单独拆出来（，P2-02）：
//   spec 主进程里 `@adonisjs/lucid/services/db` 顶层会执行 `await app.booted(...)`，
//   而 app 单例要由 Ignitor boot 后 setApp() 才存在。全量跑时靠 spec 之间的副作用导入
//   （factory_helper.ts 顶层 boot）互相"带"起来：74 个 spec 里 61 个导入 factory_helper，
//   全量跑时被先加载的那个 boot 掉，剩下 13 个才能用 db。
//   一旦用 JAPA_FILES 只跑那 13 个中的一个（如 member-resolution.spec.ts），主进程无人
//   boot → TypeError: Cannot read properties of undefined (reading 'booted')。
//
// 为什么不直接 import factory_helper：
//   factory_helper 除 boot 外还动态导入 54 个 Factory 文件（每个都拉起模型与元数据），
//   在 runner 入口无条件执行会让 bootstrap 的 mysql2 注册表连接被挤掉
//   （实测：ETIMEDOUT / ER_NET_READ_INTERRUPTED at bootstrap.ts:51）。
//   只跑单个 spec 时通常不需要全部 Factory，按需在 spec 内自行 import 即可。
import 'reflect-metadata'
import { Ignitor } from '@adonisjs/core'

const ignitor = new Ignitor(new URL('../', import.meta.url))

// testRunner().run() 只 boot app 不 terminate（node 进程存活期间一直可用），
// 与 factory_helper.ts 的做法一致。
await ignitor.testRunner().run(async () => {})
