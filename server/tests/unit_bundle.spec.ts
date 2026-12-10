// 纯单元 spec 合并包（无 DB / 无 HTTP / 无 bootstrap 夹具）。
// 目的：减少每文件 0.34 s 的模块装载开销。各段来源见横幅。

import { test } from '@japa/runner';
import assert from 'node:assert/strict';
import { assertProductionSecrets, DEV_FALLBACK_C_SESSION_SECRET } from '../app/services/lib/startup-guard.js';
import appConfig from '#config/app';
import RateLimitMiddleware from '#middleware/rate_limit_middleware';
import { HttpContext } from '@adonisjs/core/http';
import { maskId, fingerprint } from '../app/services/lib/mask.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotifyRecordTransformer } from '../app/transformers/notify-record.js';
import { DESC } from '../app/canon-enums.generated.js';

// ══════════════ 并入自 upload_uploads_prefix.spec.ts ══════════════
// server/tests/upload_uploads_prefix.spec.ts
// 钉 `/uploads/` 对外形态 → 站内相对路径的归一口径（单源 = services/upload.ts::stripUploadsPrefix）。
//
// 为什么这条口径必须有独立断言：客户端回传的图片路径是 uploadUrl() 的**对外形态**
// （`/uploads/<rel>`），而下游 isSafeRelPath 对「以 / 开头」判否。归一函数把两者接上，
// 归一失手会让核验面静默拿到 null（降级人工）而非报错，所以判据要单独钉住。
//
// 红线：只剥一层。二次嵌套（`/uploads//uploads/x`）剥后仍以 `/` 开头 → 下游照样拒绝，
// 杜绝「加前缀洗白」绕过；剥完仍走 isSafeRelPath，穿越项（`..`）行为不变。

const { stripUploadsPrefix } = await import('../app/services/upload.js')

test.group('上传路径 /uploads/ 前缀归一（纯函数口径）', () => {
  test('剥前缀：只剥一层且须整段匹配 /uploads/', () => {
    assert.equal(stripUploadsPrefix('/uploads/photos/a.jpg'), 'photos/a.jpg')
    assert.equal(stripUploadsPrefix('  /uploads/photos/a.jpg  '), 'photos/a.jpg')
    assert.equal(stripUploadsPrefix('photos/a.jpg'), 'photos/a.jpg')
    // 只剥一层：二次嵌套仍以 / 开头 → 下游 isSafeRelPath 拒（防「前缀洗白」绕过）
    assert.equal(stripUploadsPrefix('/uploads//uploads/a.jpg'), '/uploads/a.jpg')
    // 无尾斜杠 / 大小写偏差不误剥
    assert.equal(stripUploadsPrefix('/uploads'), '/uploads')
    assert.equal(stripUploadsPrefix('/UPLOADS/a.jpg'), '/UPLOADS/a.jpg')
    assert.equal(stripUploadsPrefix('/uploadsx/a.jpg'), '/uploadsx/a.jpg')
    assert.equal(stripUploadsPrefix(''), '')
    assert.equal(stripUploadsPrefix(null as any), '')
  })
})

// ══════════════ 并入自 startup-guard.spec.ts ══════════════
// server/tests/startup-guard.spec.ts — 启动期配置守卫
//
// 钉一件事：生产环境缺 C_SESSION_SECRET（或仍在用 dev 缺省值）必须拒绝启动。
// 缺省会静默回落到同一把签名密钥，等于任何人都能伪造 C 端 token。
// 反向也钉：dev/test 不受影响，否则本地与 CI 起不来。

test.group('startup-guard · C_SESSION_SECRET', () => {
  test('生产缺配置 → 拒启', ({ assert: a }) => {
    a.throws(
      () => assertProductionSecrets({ NODE_ENV: 'production' } as NodeJS.ProcessEnv),
      /C_SESSION_SECRET/
    )
  })

  test('生产仍在用 dev 缺省值 → 拒启', ({ assert: a }) => {
    a.throws(
      () =>
        assertProductionSecrets({
          NODE_ENV: 'production',
          C_SESSION_SECRET: DEV_FALLBACK_C_SESSION_SECRET,
        } as NodeJS.ProcessEnv),
      /C_SESSION_SECRET/
    )
  })

  test('生产配置了真值 → 放行', ({ assert: a }) => {
    a.doesNotThrow(() =>
      assertProductionSecrets({
        NODE_ENV: 'production',
        C_SESSION_SECRET: 'f'.repeat(64),
      } as NodeJS.ProcessEnv)
    )
  })

  test('开发环境缺配置 → 放行（本地与 CI 不受影响）', ({ assert: a }) => {
    a.doesNotThrow(() => assertProductionSecrets({ NODE_ENV: 'development' } as NodeJS.ProcessEnv))
    a.doesNotThrow(() => assertProductionSecrets({ NODE_ENV: 'test' } as NodeJS.ProcessEnv))
    a.doesNotThrow(() => assertProductionSecrets({} as NodeJS.ProcessEnv))
  })

  test('缺省值常量与签发侧一致（防两处各写一份）', () => {
    assert.equal(DEV_FALLBACK_C_SESSION_SECRET, 'dev-only-c-session-key')
  })
})

// ══════════════ 并入自 config_app.spec.ts ══════════════
// server/tests/config_app.spec.ts — config/app.ts 交出口守卫（纯单元，不依赖 HTTP/DB）
// 钉三件事：
// ① http 段必经 @adonisjs/http-server 的 defineConfig 归一化。框架侧 app_provider 是
//    `app.config.get('app.http')` 原样消费、不做默认合并，未归一化 → config.qs 为 undefined
//    → Server 构造时 new Qs(undefined) 不报错、**首次解析查询串才抛 TypeError 并崩掉整个进程**
//    （生产 P0：任何带 `?` 的请求 = 服务不可用 + 反复重启）。http_smoke 的查询串组
//    要起服务与库，本组把它锁在模块边界，秒级、无外部依赖。
// ② 顶层段白名单：本文件导出的是 ConfigManager 的 `app.*` 命名空间（不是 RC 文件），
//    新增段必须同时在这里登记——`config/app.ts` 用 satisfies  constrain 顶层键，漏登记即编译红。
// ③ trustProxy 口径：生产只信任 nginx 本地反代（127.0.0.1），非生产宽松。回归判据用谓词实调，
//    不用值形态——归一化后 string/boolean 都会被 http-server 包成 proxy-addr 谓词函数。

type TrustProxyPredicate = (addr: string, i: number) => boolean

/** 生产分支要在 NODE_ENV=test 的进程内取：置回 production 后按独立 URL 再导入一次（绕开模块缓存）。 */
async function importProdBranch() {
  const prev = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  try {
    const spec = '../config/app.ts?probe=production'
    return (await import(spec)).default as typeof appConfig
  } finally {
    process.env.NODE_ENV = prev
  }
}

test.group('config/app.ts 交出口守卫', () => {
  test('http 段已归一化：框架消费的默认键全部在位', () => {
    const http = appConfig.http as unknown as Record<string, unknown>
    for (const key of ['qs', 'cookie', 'etag', 'redirect', 'onBadUrl']) {
      assert.ok(http[key] !== undefined && http[key] !== null, `http.${key} 缺失＝未走 defineConfig 归一化（2026-09-10 进程崩溃同型）`)
    }
  })

  test('顶层只交出已登记的段', () => {
    assert.deepEqual(Object.keys(appConfig), ['http'], '新增段须同时在 config/app.ts 的 AppConfigFile 与本断言登记')
  })

  test('非生产：信任全部代理（本地无 nginx）', () => {
    const predicate = appConfig.http.trustProxy as TrustProxyPredicate
    assert.equal(typeof predicate, 'function', 'trustProxy 应经归一化落为 proxy-addr 谓词')
    assert.equal(predicate('8.8.8.8', 0), true)
    assert.equal(predicate('127.0.0.1', 0), true)
  })

  test('生产：仅信任 127.0.0.1 传来的 XFF，公网地址与第二跳一律拒', async () => {
    const prod = await importProdBranch()
    const predicate = prod.http.trustProxy as TrustProxyPredicate
    assert.equal(predicate('127.0.0.1', 0), true, 'nginx 同机反代地址必须受信（否则 request.ip() 退化成 127.0.0.1、限流桶全员共享）')
    assert.equal(predicate('8.8.8.8', 0), false, '公网来源当代理＝XFF 可被客户端伪造（登录限流绕过同族）')
    assert.equal(predicate('203.0.113.9', 1), false, 'XFF 链第二跳不得自动继承信任')
    assert.equal(predicate('::1', 0), false, 'IPv6 环回不在信任集：生产 HOST 须保持 127.0.0.1（改 localhost/[::1] 即静默失信）')
  })
})

// ══════════════ 并入自 rate_limit_xff.spec.ts ══════════════
// server/tests/rate_limit_xff.spec.ts — 限流 XFF 伪造绕过守卫（P1 安全修复回归）
// 缺陷本尊（定案）：rate_limit_middleware 取 IP 优先读裸 x-forwarded-for 头，
//   生产 nginx 用 $proxy_add_x_forwarded_for 会把「客户端自带值」置于列表首位 →
//   split(',')[0] 即攻击者可控。每请求换一个 XFF 头即每次新建限流桶、count 恒为 1 →
//   登录端点（10 次/分钟）与上传端点（20 次/分钟）均可无限绕过，且唯一 XFF 值使
//   buckets Map 在窗口内无界增长（内存放大）。
// 修复：IP 口径一律走 ctx.request.ip()（trustProxy 已在生产仅信任 127.0.0.1 传来的 XFF，
//   proxy-addr 由右向左取首个不可信地址 = nginx 追加的真实客户端 IP），删掉裸头读取。
//
// 守卫策略（纯单元，不依赖 HTTP/DB）：mock ctx 令 ip() 恒定、header('x-forwarded-for')
//   每次不同——
//   · 修复后（读 ip()）：同一真实 IP 共享一桶，超 max 必触发 429（next 不被调用）。
//   · 若回潮（优先读裸头）：每请求换 XFF → 每请求新建桶 → 永不 429 → 本用例转红。

/** 构造最小 ctx：ip() 恒返回 realIp；x-forwarded-for 头恒返回 spoofedXff（攻击者可控值）。 */
function fakeCtx(realIp: string, xff: string): HttpContext {
  return {
    request: {
      ip: () => realIp,
      header: (k: string) => (k.toLowerCase() === 'x-forwarded-for' ? xff : undefined),
    },
    response: {
      status(_c: number) { return this },
      json(_b: unknown) { return this },
      header(_k: string, _v: string) { return this },
    },
    state: {},
  } as unknown as HttpContext
}

test.group('限流 XFF 伪造绕过守卫', () => {
  test('攻击者逐请求伪造不同 XFF，但真实 IP 恒定 → 仍共享同一桶、超 max 必触发 429', async () => {
    const mw = new RateLimitMiddleware({ windowMs: 60_000, max: 3 })
    let blockedCount = 0
    for (let i = 0; i < 10; i++) {
      const ctx = fakeCtx('203.0.113.9', `9.9.9.${i}, 8.8.8.8`)
      let reached = false
      await mw.handle(ctx, async () => { reached = true })
      if (!reached) blockedCount++ // 命中 429 分支 → next 未被调用
    }
    // max=3：前 3 次放行，第 4 次起拦截 → 至少 7 次被 429。
    assert.ok(blockedCount >= 7,
      `伪造 XFF 应无效（同 IP 超限拦截）；实际拦截 ${blockedCount} 次，若远小于 7 说明中间件又在读裸 XFF 头建独立桶`)
  })

  test('不同真实 IP 各享独立桶（限流不误伤共享出口的正常用户）', async () => {
    const mw = new RateLimitMiddleware({ windowMs: 60_000, max: 2 })
    const hit = async (ip: string) => {
      let reached = false
      await mw.handle(fakeCtx(ip, 'same-spoof'), async () => { reached = true })
      return reached
    }
    assert.ok(await hit('198.51.100.1'))
    assert.ok(await hit('198.51.100.1'))
    assert.ok(await hit('198.51.100.2'))
    assert.ok(await hit('198.51.100.2'))
    assert.equal(await hit('198.51.100.1'), false, '同真实 IP 第 3 次应被限流')
    assert.equal(await hit('198.51.100.2'), false)
  })
})

// ══════════════ 并入自 mask_util.spec.ts ══════════════
// tests/mask_util.spec.ts — U-P2-15 脱敏工具单一事实源 红线
// 缺陷本尊：services/wechat.ts 的发送失败日志裸打 `p.openid`（全仓唯一漏网点），
//   而 notify.ts 另有两处各自内联 `slice(0,6)+'***'` —— 无统一判据，新增日志点必漏。
// 修法：收敛到 services/lib/mask.ts（maskId / fingerprint），三处日志改为复用。
// 本用例锁死掩码语义：**保留前 6 位、绝不保留后缀**（后缀一旦保留，短凭据只剩个位数未知位）。

test.group('脱敏工具（services/lib/mask）', () => {
  test('标准微信 openid（28 位）→ 保留前 6 位 + ***，且不泄漏任何后缀字符', () => {
    const openid = 'o_fake_openid_28chars_000000'
    assert.equal(openid.length, 28, '前置事实：微信 openid 恒 28 位')
    const masked = maskId(openid)
    assert.equal(masked, 'o_fake***')
    // 红线：不得保留后缀（「前 4 + 后 4」形态会让 12 位短凭据只剩 4 位未知 → 10^4 可枚举）
    assert.ok(!masked.includes('000000'), '掩码不得包含原文后缀')
  })

  test('短标识 / 空值 / 非字符串一律全掩为 ***（不外泄任何字符）', () => {
    assert.equal(maskId(''), '***')
    assert.equal(maskId(null), '***')
    assert.equal(maskId(undefined), '***')
    assert.equal(maskId(12345), '***')
    // 长度 <= keep：保留前 N 位等于泄漏全部 → 必须全掩
    assert.equal(maskId('123456'), '***', '长度等于 keep 时应全掩')
    assert.equal(maskId('12345'), '***')
    assert.equal(maskId('ABCDEF'), '***', '6 位短口令（如旧绑定码形态）必须全掩')
  })

  test('keep 参数：手机号按前 3 位脱敏（notify.ts 原有口径）', () => {
    assert.equal(maskId('13800138000', 3), '138***')
    // 非法 keep 全掩，避免 keep=0 时 slice(0,0)+'***' 反而暴露长度以外的信息
    assert.equal(maskId('13800138000', 0), '***')
    assert.equal(maskId('13800138000', -1), '***')
    assert.equal(maskId('13800138000', NaN), '***')
  })

  test('fingerprint：确定性、定长 8 位十六进制、不可还原、不同输入不同值', () => {
    const fp = fingerprint('BINDCODE1')
    assert.equal(fp.length, 8)
    assert.match(fp, /^[0-9a-f]{8}$/)
    assert.equal(fingerprint('BINDCODE1'), fp, '同输入必须同指纹（供日志关联）')
    assert.notEqual(fingerprint('BINDCODE2'), fp, '不同输入应产生不同指纹')
    // 不可还原：指纹不含原文任何连续片段
    assert.ok(!fp.includes('BIND'), '指纹不得包含原文片段')
    assert.equal(fingerprint(''), '-')
    assert.equal(fingerprint(null), '-')
  })

  test('全仓日志不得再裸打 openid（回潮守卫）：maskId 已覆盖的三处调用点仍在', async () => {
    const { readFile } = await import('node:fs/promises')
    const { fileURLToPath } = await import('node:url')
    const root = fileURLToPath(new URL('..', import.meta.url))
    const targets = [
      'app/services/wechat.ts',
      'app/services/notify.ts',
    ]
    let total = 0
    for (const rel of targets) {
      const src = await readFile(`${root}${rel}`, 'utf8')
      const hits = src.match(/maskId\s*\(/g)
      total += hits ? hits.length : 0
    }
    // wechat.ts 1 处（用工关系消息发送失败）+ notify.ts 2 处（feishu 发送失败 / 自动匹配回写）
    assert.ok(total >= 3, `三处日志应复用 maskId，实际命中 ${total} 处`)
  })
})

// ══════════════ 并入自 daily_backup_retention.spec.ts ══════════════
/**
 * tests/daily_backup_retention.spec.ts — 主面（data／uploads）保留窗形状
 *   ＝逐字裁「3」（把  那一档 7 天再下调）的执法面
 *
 * 钉住五件事：
 *  ① 档位＝3，且单源在场（`BACKUP_RETENTION_DAYS`）——档位是的数字，测把它钉死，改动必须过人的眼。
 *  ② 截止日算术＝+08:00 墙钟口径，跨月／跨年不漂；缺省参数取档位单源，显式 days 只作覆盖入口。
 *  ③ 执法面不许有第二份算术：`daily_backup.task.ts` 必须调 `retainCutoffDate(t)`，
 *     禁再出现 `addDays(t, -N)` 这种就地硬编码（档位一改一处，文档与实际裁剪窗就分叉）。
 *  ④ 边界语义＝严格小于截止日才删（等于截止日的那枚目录保留）。判据取自源码比较式本身，
 *     不另写一份等价逻辑——等价逻辑测的是测自己，测不到被校方。
 *  ⑤ 文档同口径：`docs/ops/定时任务.md` 与 `docs/architecture/系统架构.md` 的 L2 保留行必须写 3 天，
 *     且两份档不得残留「7 天保留／7 天前」这种旧档叙述（binlog 的 7 天 rotate 是另一回事，不在判据面内）。
 *
 * 号位：独立文件，不沿用 raw 拆分家族号位。
 *
 * ⚠️ 引导面（同 tests/daily_backup_raw.spec.ts）：本文件名首字母 `d` 排在 `tests/ignitor-boot.ts` 的 `i` 之前，
 *   JAPA_FILES 单文件模式下 FilesManager 按文件名排序会把被测模块排在引导之前 ⇒ 必须条件动态 import。
 *   本测自身不碰 DB（纯日期算术＋源码/文档文本判据），引导只是为规避顶层
 *   `@adonisjs/lucid/services/db` 与模型元数据在 app 未就绪时求值。
 */

if (process.env.JAPA_FILES) await import('./ignitor-boot.js')
const { BACKUP_RETENTION_DAYS, retainCutoffDate } = await import('../app/tasks/backup-dump.js')

// 仓库根＝本文件上溯两级（server/tests → server → 仓根）；Windows 反斜杠口径同 tests/helpers.ts 的 _repoRoot
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\\/g, '/')
const TASK_SRC = path.join(REPO_ROOT, 'server', 'app', 'tasks', 'daily_backup.task.ts')
const DOC_CRON = path.join(REPO_ROOT, 'docs', 'ops', '定时任务.md')
const DOC_ARCH = path.join(REPO_ROOT, 'docs', 'architecture', '系统架构.md')
/** 文档叙述串＝本支断的是「在册两档的口径行与档位同形」，服务端从不产出它＝非产品契约，禁进文案单源 */
const DOC_RETAIN_PHRASE = '3 天保留'

test.group('daily_backup · 主面保留窗形状', () => {
  test('① 档位＝老板裁的 3 天，且档位常量在场', () => {
    assert.equal(BACKUP_RETENTION_DAYS, 3, '保留天数＝老板 2026-10-15 逐字裁「3」；要改档得先有裁定')
    assert.ok(Number.isInteger(BACKUP_RETENTION_DAYS) && BACKUP_RETENTION_DAYS >= 1, '档位须是正整数（0 天＝每夜把自己删掉）')
  })

  test('② 截止日算术：跨月跨年不漂，缺省取单源、显式参数才覆盖', () => {
    assert.equal(retainCutoffDate('2026-10-15'), '2026-10-12', '2026-10-15 那夜起，10-12 之前的目录才该删')
    assert.equal(retainCutoffDate('2026-10-03'), '2026-09-30', '跨月：10-03 往前 3 天落回 9 月末')
    assert.equal(retainCutoffDate('2026-01-02'), '2025-12-30', '跨年：不得算出 2026-00-30 这类非法日')
    assert.equal(retainCutoffDate('2026-10-15', 7), '2026-10-08', '显式 days＝覆盖入口，缺省才跟档位单源')
  })

  test('③ 被校方只调单源函数，禁就地硬编码第二份算术', () => {
    const src = fs.readFileSync(TASK_SRC, 'utf8')
    assert.ok(src.includes('retainCutoffDate(t)'), 'retainBackups 必须经 retainCutoffDate 取截止日')
    const hardcoded = src.match(/addDays\(\s*t\s*,\s*-\d+\s*\)/u)
    assert.ok(!hardcoded, `任务里出现就地算术＝档位改一处漏一处：${hardcoded?.[0] ?? ''}`)
  })

  test('④ 边界语义＝严格小于截止日才删（等于截止日的那枚保留）', () => {
    const src = fs.readFileSync(TASK_SRC, 'utf8')
    assert.ok(
      src.includes('ent.name < cutoff'),
      '裁剪比较式必须是「目录名 < 截止日」；写成 <= 会多删一天（截止日当天正是老板要留的最新一枚之一）',
    )
    assert.ok(src.includes("ent.isDirectory()"), '只碰日期目录，禁把目录下的散件当过期备份删')
  })

  test('⑤ 两份在册档同口径写 3 天，旧档叙述归零', () => {
    const cron = fs.readFileSync(DOC_CRON, 'utf8')
    const arch = fs.readFileSync(DOC_ARCH, 'utf8')
    assert.ok(cron.includes('保留策略：主面 3 天'), 'docs/ops/定时任务.md 的「保留策略」行须与档位同口径')
    assert.ok(cron.includes(DOC_RETAIN_PHRASE), 'docs/ops/定时任务.md 的 daily_backup 行须与档位同口径')
    assert.ok(arch.includes('3 天，含 uploads 目录副本'), '系统架构.md 三层备份表 L2 行须与档位同口径')
    for (const [name, text] of [['定时任务.md', cron], ['系统架构.md', arch]] as const) {
      for (const stale of ['7 天保留', '7 天前']) {
        assert.ok(!text.includes(stale), `${name} 残留旧档叙述「${stale}」＝文档与代码裁剪窗分叉`)
      }
    }
  })
})

// ══════════════ 并入自 notify_record_transformer.spec.ts ══════════════
// tests/notify_record_transformer.spec.ts — NotifyRecordTransformer 出网契约验收
//
// 覆盖面（对齐 app/transformers/base.ts 硬约束 3「配套测试断言字段集合」）：
//   1. item() 输出键集合 == NotifyRecordDTO 白名单（十四键，禁漂移）
//   2. label 取 DESC.notification_type 标签表；未知 notify_type 回落原值（不撒谎不抛错）
//   3. channels：合法 JSON → string[]；坏 JSON／空串 → []（禁抛错、禁漏原串）
//   4. retry_count 可空位归一 Number(?? 0)
//   5. 敏感列恒不出网：sent_channels（发送侧信道记录）等未入白名单列
//
// 设计原则：纯单元测试，无需 DB / HTTP，mock 同 shape 的 plain object 替代 Lucid 模型实例

/** NotifyRecordDTO 固定字段集合 —— 与 transformers/notify-record.ts 白名单一一对应，禁漂移 */
const DTO_KEYS: ReadonlySet<string> = new Set([
  'id', 'created_at', 'notify_type', 'label', 'user_id', 'dispatch_status',
  'sent_at', 'retry_count', 'last_error', 'title', 'content', 'read_at',
  'channels', 'page',
])

/** 构造最小合法 mock 通知行（同 Notifications 形状的 plain object，含未入白名单列） */
function makeMockNotification(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 101,
    user_id: 7,
    notify_type: 'approval_pending',
    dispatch_status: 'sent',
    title: '请假审批结果',
    content: '你的请假已通过',
    page: 'pages/approval/detail?kind=leave&id=1&team_id=2',
    channels: '["wechat","feishu"]',
    sent_channels: '["wechat"]',
    retry_count: 0,
    last_error: null,
    sent_at: '2026-10-01 09:00:00',
    read_at: null,
    created_at: '2026-10-01 08:59:00',
    ...overrides,
  }
}

test('item 输出键集合等于 DTO 白名单，敏感列 sent_channels 不出网', () => {
  const dto = NotifyRecordTransformer.item(makeMockNotification() as any)
  assert.deepEqual(new Set(Object.keys(dto)), DTO_KEYS)
  assert.ok(!('sent_channels' in dto), 'sent_channels 恒不得出网')
})

test('label 取 DESC 标签表，未知类型回落原值', () => {
  const known = NotifyRecordTransformer.item(makeMockNotification() as any)
  assert.equal(known.label, DESC.notification_type?.approval_pending)
  const unknown = NotifyRecordTransformer.item(makeMockNotification({ notify_type: 'no_such_type' }) as any)
  assert.equal(unknown.label, 'no_such_type')
})

test('channels 合法 JSON 解析为数组，坏 JSON 与空串降级 []', () => {
  const ok = NotifyRecordTransformer.item(makeMockNotification() as any)
  assert.deepEqual(ok.channels, ['wechat', 'feishu'])
  const broken = NotifyRecordTransformer.item(makeMockNotification({ channels: '{not-json' }) as any)
  assert.deepEqual(broken.channels, [])
  const empty = NotifyRecordTransformer.item(makeMockNotification({ channels: '' }) as any)
  assert.deepEqual(empty.channels, [])
})

test('retry_count 可空位归一，失败态原样透出', () => {
  const normalized = NotifyRecordTransformer.item(makeMockNotification({ retry_count: null }) as any)
  assert.equal(normalized.retry_count, 0)
  const failed = NotifyRecordTransformer.item(makeMockNotification({
    dispatch_status: 'failed', retry_count: 3, last_error: 'timeout', sent_at: null, read_at: null,
  }) as any)
  assert.equal(failed.retry_count, 3)
  assert.equal(failed.last_error, 'timeout')
  assert.equal(failed.sent_at, null)
})

test('collection 顺序保留且逐行同构', () => {
  const rows = [makeMockNotification({ id: 1 }), makeMockNotification({ id: 2 })] as any[]
  const out = NotifyRecordTransformer.collection(rows)
  assert.equal(out.length, 2)
  assert.deepEqual(out.map((d) => d.id), [1, 2])
  assert.deepEqual(new Set(Object.keys(out[0]!)), DTO_KEYS)
})

// ══════════════ 并入自 platform_actions.spec.ts ══════════════
// tests/platform_actions.spec.ts — SaaS 阶段 2 · 平台域/登录腿 action 注册契约
//
// ARCH-19 node ratchet 覆盖证据：本文件逐个以字符串字面量引用新增 action 名，并做真实断言
// （ACTION_META 鉴权链、权限点一一对应、ACTION_TO_HANDLER/MODULE 的 handler 可解析），非空壳登记。

const { ACTION_META, ACTION_TO_MODULE, ACTION_TO_HANDLER } = await import('../app/api/registry.js')

/** 方案 §三 5 个平台权限点 → 6 枚 action；member.list 复用 platform.impersonate。 */
const PLATFORM_ACTIONS: readonly string[] = [
  'platform.tenant.list',
  'platform.account.list',
  'platform.config.list',
  'platform.audit.list',
  'platform.member.list',
  'platform.impersonate.start',
]
const PLATFORM_PERMS: Record<string, string> = {
  'platform.tenant.list': 'platform.tenant.manage',
  'platform.account.list': 'platform.account.manage',
  'platform.config.list': 'platform.config.manage',
  'platform.audit.list': 'platform.audit.view',
  'platform.member.list': 'platform.impersonate',
  'platform.impersonate.start': 'platform.impersonate',
}

test.group('平台域 action 注册契约（§三 5 权限点 / 6 枚 action）', () => {
  test('6 枚平台 action 恰好在册，且权限点与 §三 对齐', () => {
    const registered = Object.keys(ACTION_META).filter((a) => a.startsWith('platform.')).sort()
    assert.deepEqual(registered, [...PLATFORM_ACTIONS].sort(), '平台域 action 面不得多/少/漂移')
  })

  for (const action of PLATFORM_ACTIONS) {
    test(`${action} → auth:['user','platform'] + 对应权限点 + handler 可解析`, () => {
      const meta = ACTION_META[action]
      assert.ok(meta, `ACTION_META 缺 ${action}`)
      assert.deepEqual(meta.auth, ['user', 'platform'], '平台域须先登录后校验平台会话')
      const wantPerm = PLATFORM_PERMS[action]
      assert.ok(wantPerm, `权限点表缺 ${action}`)
      assert.equal(meta.perms, wantPerm)

      const mapped = ACTION_TO_HANDLER[action]
      assert.ok(mapped, `ACTION_TO_HANDLER 缺 ${action} 的显式映射`)
      assert.equal(
        typeof mapped.module[mapped.method], 'function',
        `${action} 映射的 handler ${mapped.method} 必须真实存在`,
      )
    })
  }
})

test.group('登录/多租户腿注册契约', () => {
  test('auth.cLogin 是独立公开腿，auth.login 现役 B 端入口零改动', () => {
    const cLogin = ACTION_META['auth.cLogin']
    assert.ok(cLogin, '缺 C 端独立登录 action')
    assert.deepEqual(cLogin.auth, [], 'C 端登录腿为公开腿')
    assert.equal(cLogin.gated_in_handler, 'public')
    const bLogin = ACTION_META['auth.login']
    assert.deepEqual(bLogin?.auth, [], 'auth.login 必须保持原有公开腿口径（B 端 17 页不受影响）')
    assert.equal(
      typeof ACTION_TO_MODULE['auth']?.['cLogin'], 'function',
      'auth.cLogin 须能经 auth 前缀解析到 AuthController.cLogin',
    )
  })

  test('admin.selectTenant → auth:[] + row 行级凭证门禁 + handler 可解析', () => {
    const meta = ACTION_META['admin.selectTenant']
    assert.ok(meta, '缺多租户选择 action')
    assert.deepEqual(meta.auth, [])
    assert.equal(meta.gated_in_handler, 'row', '一次性选择凭证的越权面由 handler 行级判定承担')
    assert.equal(
      typeof ACTION_TO_MODULE['admin']?.['selectTenant'], 'function',
      'admin.selectTenant 须经 AdminController 聚合 re-export 解析到 admin-auth.selectTenant',
    )
  })

  test('admin.switchTenant → auth:[] + row 门禁 + handler 可解析', () => {
    const meta = ACTION_META['admin.switchTenant']
    assert.ok(meta, '缺切租户 action')
    assert.deepEqual(meta.auth, [])
    assert.equal(meta.gated_in_handler, 'row')
    assert.equal(typeof ACTION_TO_MODULE['admin']?.['switchTenant'], 'function')
  })
})
