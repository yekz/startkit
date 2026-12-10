// database/seeders/database_seeder.ts
// 文档：docs/方案/-测试数据全量重构方案.md
//
// 设计原则=**授权驱动**：先从基准表派生身份矩阵，再由矩阵驱动每个实体的生成。
// 禁自建随机 users/teams——那类造数不理解角色权限与团队归属，会造出
//
// 【执行】node ace db:seed
// 【生产】NODE_ENV=production 时直接跳过
import { BaseSeeder } from '@adonisjs/lucid/seeders'
import db from '@adonisjs/lucid/services/db'
import { loadBaseline, addDays, startOfDay } from '../seeder_lib/baseline.js'
import type { SeedCtx } from '../seeder_lib/context.js'
import { seedTask } from '../seeder_lib/seed_task.js'
import { seedSystem } from '../seeder_lib/seed_system.js'
import { KEEP_TABLES } from '../seeder_lib/baseline_tables.js'

/** 确定性随机（mulberry32）——同一 seed 产出同一套数据，便于回归对比 */
function makeRng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export default class extends BaseSeeder {
  override async run() {
    const isProd = process.env.NODE_ENV === 'production'
    if (isProd) {
      console.warn('[seeder] 检测到生产环境，跳过造数')
      return
    }

    const t0 = Date.now()
    console.log('[seeder] 开始造数（基准锚定模式）...')

    // ── 0. 清空非基准表（幂等）──
    await this.wipe()
    console.log('[seeder] 已清空非基准表')

    // ── 1. 载入基准 ──
    const base = await loadBaseline()
    console.log(
      `[seeder] 基准：teams=${base.teamIds.length} users=${base.userIds.length}`
    )
    for (const s of base.teamIds) {
      console.log(
        `   · 店${s} ${base.teamById.get(s)?.name ?? ''}｜申请人=[${(base.applicantsByTeam.get(s) ?? [])
          .map((a) => a.userId)
          .join(',')}] 可排班=[${(base.schedulableByTeam.get(s) ?? []).join(',')}] owner=[${(
          base.ownersByTeam.get(s) ?? []
        ).join(',')}]`
      )
    }

    // ── 2. 上下文 ──
    const today = startOfDay(new Date())
    const ctx: SeedCtx = {
      base,
      rnd: makeRng(20260902),
      today,
      pastStart: addDays(today, -30),
      futureEnd: addDays(today, 14),
      taskListIdsByTeam: new Map(),
      taskTemplateIdsByTeam: new Map(),
      taskInstances: [],
      log: (m: string) => console.log(m),
    }

    // ── 3. 分层生成 ──
    // 造数期间暂关闭外键校验：Factory 的外键列为占位 0，由分层 seeder 按 L1→L9
    // 拓扑序替换为真实 ID。开启校验会让「先建子表后回填」的合法中间态被拒。
    // 生成结束后由 scripts/tmp/verify_data.py 全量校验 106 条 FK 无孤儿（V-FK）。
    await db.rawQuery('SET FOREIGN_KEY_CHECKS = 0')
    await db.transaction(async () => {
      await seedTask(ctx)
      await seedSystem(ctx)
    })
    await db.rawQuery('SET FOREIGN_KEY_CHECKS = 1')

    const secs = ((Date.now() - t0) / 1000).toFixed(1)
    console.log(`[seeder] 造数完成 ✅ 耗时 ${secs}s`)
  }

  /** 清空除基准表与框架表外的全部表 */
  private async wipe() {
    const rows = await db.rawQuery(
      "SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()"
    )
    const all: string[] = (rows[0] ?? []).map((r: any) => r.t as string)
    const targets = all.filter((t) => !KEEP_TABLES.has(t))
    await db.rawQuery('SET FOREIGN_KEY_CHECKS = 0')
    for (const t of targets) {
      await db.rawQuery('DELETE FROM `' + t + '`')
      await db.rawQuery('ALTER TABLE `' + t + '` AUTO_INCREMENT = 1')
    }
    await db.rawQuery('SET FOREIGN_KEY_CHECKS = 1')
  }
}
