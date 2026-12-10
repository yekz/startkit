/**
 * credentials-webp-backfill.ts — 凭证族存量件 WebP 回填作业入口（CLI）
 *
 * 口径单源 = docs/方案/-凭证原图WebP转码压缩方案.md §4（逐字裁「甲 生产写」）。
 * 判据、计划、单件顺序、计数全部在 `./lib/credentials-webp-backfill.ts`（spec 直测那份，
 * 档位不可能漂移：那份 lib 直接 import 运行腿的 `credential-encode.ts::encodeCredentialForStorage`，
 * 存量件与新上传件走同一个函数。
 *
 * 用法（cwd 必须是 server；连库走 .env，uploads 根走 UPLOAD_DIR env，禁硬编码绝对路径）：
 *   cd server && npx tsx --env-file=.env scripts/credentials-webp-backfill.ts --status
 *   cd server && npx tsx --env-file=.env scripts/credentials-webp-backfill.ts --dry-run
 *   cd server && npx tsx --env-file=.env scripts/credentials-webp-backfill.ts --backup=/home/www/app-backup/credentials-$(date +%Y%m%d-%H%M%S)
 *
 * 三档语义：
 *   --status  只读数（盘上件数与字节／库内引用处数／缺件／无引用件／解析失败行／计划面）
 *   --dry-run 出计划：真转码一次取实产字节，**零写盘零写库**
 *   落地      必须显式给 --backup=<目录>（禁无备份写盘写库）；逐件串行：
 *
 * 收口判据：非 dry-run 跑完后**独立复读**盘与库，「计划会转码的件数」必须归零且 failures=0，
 *           否则退出码 1（结果对象里的 status 是落地前的计划面，拿它判收口会恒假红）。
 * 隐私：打印只出计数与字节，绝不出文件名、引用串、图片内容（凭证＝财务单据）。
 * 收尾必须 closeAll＋process.exit。
 */
import 'reflect-metadata'
import { Ignitor } from '@adonisjs/core'
// 值腿必须在 app boot 之后再取：lib → `credential-encode.ts` → `@adonisjs/core/services/logger`
// 属于「import 期就摸 app 容器」的服务，顶层静态 import 会在 Ignitor 起来前拿到 undefined app
// （实测 `TypeError: Cannot read properties of undefined (reading 'booted')`）。
// 类型腿走 `import type`，编译期擦除、不触发上述加载，可以留在顶层。
import type { BackfillResult, BackfillStatus } from './lib/credentials-webp-backfill.js'

function printStatus(s: BackfillStatus, label: string): void {
  const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(2)} MB`
  console.log(
    `[cred-webp] ${label}｜盘上件=${String(s.files)}（已 webp ${String(s.onDiskWebp)}）字节=${mb(s.fileBytes)}｜` +
      `库内引用处=${String(s.refs)}｜缺件引用=${String(s.missingOnDisk)}｜盘上无引用件=${String(s.unreferenced)}｜` +
      `attachments 解析失败行=${String(s.malformedRows)}`,
  )
  // `--status` 不转码 ⇒ 产物字节天然是 0，此处不许把它算成「省 100%」（假读数）；
  // 只有 dry-run／落地真编过一次，产物字节与省率才是有出处的读数。
  const saved =
    s.plannedBytes > 0 && s.plannedOutBytes > 0
      ? `省=${(((s.plannedBytes - s.plannedOutBytes) / s.plannedBytes) * 100).toFixed(1)}%`
      : '省=—（本档未转码，产物字节无出处）'
  console.log(
    `[cred-webp] 计划面｜会转码=${String(s.plannedFiles)} 件（源 ${mb(s.plannedBytes)} → 产 ${mb(s.plannedOutBytes)}）｜` + saved,
  )
}

function printResult(r: BackfillResult, dryRun: boolean, post?: BackfillStatus): void {
  printStatus(r.status, dryRun ? 'dry-run（零写盘零写库）' : '落地前计划面')
  console.log(
    `[cred-webp] ${dryRun ? '计划命中' : '实改'}：转码=${String(r.transcoded)}｜` +
      `跳过后缀=${String(r.skippedExt)}｜跳过无引用=${String(r.skippedUnreferenced)}｜` +
      `跳过目标已存在=${String(r.skippedTargetExists)}｜回落不压=${String(r.fellBack)}｜失败=${String(r.failed)}`,
  )
  if (!dryRun) {
    console.log(
      `[cred-webp] 字节：源=${String(r.bytesBefore)} → 产=${String(r.bytesAfter)}｜刷引用处=${String(r.refsUpdated)}｜改行数=${String(r.rowsUpdated)}`,
    )
  }
  for (const f of r.failures) {
    // 隐私口径：只报序号＋步骤＋原因码，禁报文件名与引用串
    console.log(`[cred-webp] !! 计划第 #${String(f.index)} 件停在 ${f.step}：${f.reason}`)
  }
  // 落地后的「还剩多少活」必须独立复读盘与库——r.status 是**落地前**算出的计划面，
  // 拿它当收口判据会恒假红（计划件数天然等于本批实改数）。
  if (post !== undefined) printStatus(post, '落地后复算（独立复读）')
}

/** 落地档收口判据：独立复读后「计划会转码的件数」归零且本批零失败。 */
function applyExitCode(r: BackfillResult, post: BackfillStatus): number {
  if (post.plannedFiles > 0 || r.failed > 0) {
    console.log(
      `!! 收口判据未达成：落地后仍剩计划件=${String(post.plannedFiles)}、失败=${String(r.failed)}（禁「跑完了但还有活的」当成功）`,
    )
    return 1
  }
  return 0
}

const ignitor = new Ignitor(new URL('../', import.meta.url))
await ignitor.testRunner().run(async () => {
  // boot 完成后才取值腿（见上方注释）；参数校验也随之在 boot 后做，坏参数只多花一次 boot。
  const { backfillCredentialsWebp, parseInvocation, readStatus } = await import(
    './lib/credentials-webp-backfill.js'
  )
  const { uploadDir } = await import('../app/services/upload.js')
  const invocation = parseInvocation(process.argv.slice(2))
  if (invocation.error !== null) {
    console.error(`!! 参数非法：${invocation.error}`)
    console.error('用法：npx tsx --env-file=.env scripts/credentials-webp-backfill.ts [--status|--dry-run|--backup=<目录>]')
    process.exit(2)
  }

  const uploadsRoot = uploadDir()
  const db = (await import('@adonisjs/lucid/services/db')).default
  let exitCode = 0
  try {
    if (invocation.status) {
      printStatus(await readStatus(db, uploadsRoot), 'status（只读）')
    } else {
      const r = await backfillCredentialsWebp(db, {
        dryRun: invocation.dryRun,
        backupRoot: invocation.backupRoot,
        uploadsRoot,
      })
      if (invocation.dryRun) {
        printResult(r, true)
        if (r.failed > 0) {
          console.log(`[cred-webp] !! dry-run 里有 ${String(r.failed)} 件预判失败，落地前先处置`)
          exitCode = 1
        }
      } else {
        const post = await readStatus(db, uploadsRoot)
        printResult(r, false, post)
        exitCode = applyExitCode(r, post)
      }
    }
  } catch (e) {
    console.error(`[cred-webp] 异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    exitCode = 1
  } finally {
    await db.manager.closeAll()
  }
  process.exit(exitCode)
})
