// commands/thumbnails_backfill.ts
// 历史存量回填：为 uploads 目录里的既有原图预生成两档缩略图（「服务端图片缩略图方案」§5.4）。
//
// 使用背景：缩略图是  新引入的派生物，仅对「此后新上传」的图片顺手生成；
// 存量原图的缩略图 URL 在端上会 404 回退原图（语义安全），但为拿满带宽收益，
// 需在发布窗口执行本命令一次性补齐。
//
// 用法（ace 必须用 tsx 跑，勿写 `node ace`——见 deploy-ecs.sh:366 同族说明）：
//   cd server && npx tsx ace.ts thumbnails:backfill [--dry-run] [--concurrency=N] [--force]
//
// 幂等保证：目标 .thumbs/<档>/... 已存在即跳过；--force 强制重建（改档位几何后清重建用）。
// 可续跑：逐张落盘、无状态，中断后重跑自动只补缺失张。坏图（解不开的格式变体）跳过并计数。
// 直读 fs：回填在部署机本地执行（UPLOAD_DIR 即本机目录），不经 Drive 抽象层。
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import fs from 'node:fs'
import path from 'node:path'
import { thumbRelPath, type ThumbTier } from '@app/common'
import { THUMB_TIERS, renderTier } from '../app/services/thumbnails.js'
import { UPLOAD_DIR } from '../app/tasks/_utils.js'

type Job = { rel: string; tier: ThumbTier; abs: string; targetRel: string; targetAbs: string }

/** 递归列出目录内全部文件（相对路径以 / 分隔），跳过缩略图输出目录自身。 */
function walkFiles(dir: string): Array<{ rel: string; abs: string }> {
  const out: Array<{ rel: string; abs: string }> = []
  const walk = (cur: string, prefix: string) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === 'thumbs') continue // 派生物，重建即可，非回填输入
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name
      const abs = path.join(cur, ent.name)
      if (ent.isDirectory()) walk(abs, rel)
      else out.push({ rel, abs })
    }
  }
  walk(dir, '')
  return out
}

export default class ThumbnailsBackfill extends BaseCommand {
  static override commandName = 'thumbnails:backfill'
  static override description = '为存量原图回填两档缩略图（幂等可续跑；--dry-run 只统计）'

  static override options: CommandOptions = {
    // startApp: true —— thumbnails.ts 顶层 import `@adonisjs/core/services/logger`，需 app 已 boot（先例：backfill_schedule_flow）
    startApp: true,
    staysAlive: false,
  }

  @flags.boolean({ description: '只统计缺失量，不渲染不写入' })
  declare dryRun: boolean

  @flags.number({ description: '渲染并发数（默认 2，ECS 2 核）' })
  declare concurrency: number | undefined

  @flags.boolean({ description: '强制重建（忽略已存在的缩略图）' })
  declare force: boolean

  override async run() {
    const dryRun = this.dryRun === true
    const force = this.force === true
    const concurrency = Number.isInteger(this.concurrency) && (this.concurrency as number) > 0
      ? Math.min(this.concurrency as number, 8)
      : 2

    if (!fs.existsSync(UPLOAD_DIR)) {
      this.logger.error(`UPLOAD_DIR 不存在：${UPLOAD_DIR}`)
      process.exitCode = 1
      return
    }

    const started = Date.now()
    const files = walkFiles(UPLOAD_DIR)
    const tiers = Object.keys(THUMB_TIERS) as ThumbTier[]

    const jobs: Job[] = []
    let skipped = 0
    for (const f of files) {
      for (const tier of tiers) {
        const targetRel = thumbRelPath(f.rel, tier)
        const targetAbs = path.join(UPLOAD_DIR, targetRel)
        if (!force && fs.existsSync(targetAbs)) {
          skipped++
          continue
        }
        jobs.push({ rel: f.rel, tier, abs: f.abs, targetRel, targetAbs })
      }
    }
    this.logger.info(
      `扫描 ${files.length} 个文件：缺失 ${jobs.length} 张缩略图，已存在跳过 ${skipped} 张${dryRun ? '（dry-run，不渲染）' : ''}`
    )
    if (dryRun || !jobs.length) {
      this.logger.success(`回填完成：生成 0 / 缺失 ${jobs.length} / 跳过 ${skipped} / 失败 0（${Date.now() - started}ms）`)
      return
    }

    let generated = 0
    let failed = 0
    const failedSample: string[] = []
    let cursor = 0
    const worker = async () => {
      while (cursor < jobs.length) {
        const job = jobs[cursor++]
        if (!job) continue
        try {
          const buf = await renderTier(job.abs, THUMB_TIERS[job.tier])
          if (!dryRun) {
            fs.mkdirSync(path.dirname(job.targetAbs), { recursive: true })
            fs.writeFileSync(job.targetAbs, buf)
          }
          generated++
          if (generated % 200 === 0) this.logger.info(`已生成 ${generated}/${jobs.length}…`)
        } catch (e) {
          failed++
          if (failedSample.length < 20) failedSample.push(`${job.rel} [${job.tier}]`)
          this.logger.warning(`缩略图渲染失败，跳过：${job.rel} [${job.tier}] — ${e instanceof Error ? e.message : String(e)}`)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker))

    const secs = ((Date.now() - started) / 1000).toFixed(1)
    this.logger.success(
      `回填完成：生成 ${generated} / 缺失 ${jobs.length} / 跳过 ${skipped} / 失败 ${failed}，耗时 ${secs}s`
    )
    if (failedSample.length) this.logger.warning(`失败样例：${failedSample.join('；')}`)
  }
}
