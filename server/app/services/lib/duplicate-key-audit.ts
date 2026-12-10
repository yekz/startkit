// server/app/services/lib/duplicate-key-audit.ts
// 重复键判据的**夜间巡检**——只检测、不改数据。
// 审批任务一枚（形状与「若日后落审批索引」的键面一致）。
//
//   （`migrations/270_add_conditional_unique_indexes.ts` ＋ canon `data.collections.yaml`
//   的 `indexes[].expr`，形态＝MySQL 函数依赖键，非活动行落 NULL 不占键）。
//   旧叙述「三枚唯一索引本批不上」的理由已被绕开：普通 UNIQUE 确实挡死「取消后重排」，
//   函数依赖键不挡；可见生成列确实被 `tools/gen_db_schema.py` 硬编码 NOT NULL 表达不了，
//   函数依赖键不经过生成列，且对 `SHOW COLUMNS` / `INFORMATION_SCHEMA.COLUMNS` 不可见，
//   故 `schema.ts`（冻结层）、模型 `$columns`、导出腿（ERROR 3105）三处全不受牵连。
//   **审批腿本批不落**（dev 库 A/B 实测：装上后并发审批的败方由 409 退化为 ER_LOCK_DEADLOCK；
//   键面首列取 business_type＝与读侧 idx_business 同前缀，非为绕开 1553）⇒ 那一面对本巡检而言
//   ① 索引落地**之前**写入的存量重复（270 的重复体检只在真库跑过才算放行，回滚过索引或
//     换库时那批行重新暴露）；② 键面被改动后的漏判（探针与本文件的 SQL 是两条独立表达，
//     任一侧漂移就会分歧）。故索引上线≠可摘本巡检，摘它等于把这两类形态重新变成静默。
//
// 判据与写侧逐字对齐（改一处必同步另一处，否则巡检与真实约束脱钩）：
//     为「已存在」判定键，但**刻意排除 cancelled 行**（允许取消后重排）→ 巡检同口径排 cancelled；
//     索引 `uk_sched_user_date_active` 的键＝(非取消→user_id, 非取消→date)，不含 team_id
//     ⇒ 蕴含上面两枚判据（同店重复必先是同人同日重复）。
//   · approval_tasks：无 DB 索引，判据靠写侧三层（`ApprovalTransfer.ts`／
//     `LeaveService.transferLeave`／`TeamMembersController` 离职级联 4 的「目标已在同节点
//     持 pending」前置判定）＋本探针。探针形状与「若日后落索引」的键面保持一致：
//     (business_type, business_id, approver_id, pending→node_seq)，并排除 `approver_id IS NULL`
//     （NULL 不占唯一键，算进重复是误报）。节点身份取 seq 不取 key 的理由＝
//     `node_key` 由流程定义作者填写，`ApprovalFlowService.ts:86` 只校验非空、不校验同一数组内重名，
//
// 探针姿势：`SELECT … FROM (GROUP BY <key> HAVING COUNT(*)>1) t` 只回**组数与行数**两个标量，
//   不回明细——三表在生产的量级下 GROUP BY 全表可接受，且返回值恒定 1 行，无内存风险。
//   SQL 全部为常量字符串（键名硬编码，无入参拼接），零注入面。
import db from '@adonisjs/lucid/services/db'

export interface DuplicateKeyFinding {
  /** 稳定标识（审计快照与告警文本用它定位，勿改） */
  key: string
  /** 人可读判据名（告警文本直接拼接） */
  label: string
  /** 命中重复的键组数 */
  dup_groups: number
  /** 这些组涉及的总行数（= 至少可清理的冗余行数 = dup_rows − dup_groups） */
  dup_rows: number
}

/** 探针的键定义单源（现查一枚：审批任务）。
 *  导出面只给测试用（`server/tests/duplicate_key_audit.spec.ts` 的键面对账据它比对在库索引形状），
 *  生产消费方一律走 `auditDuplicateKeys()`，禁绕过封装直读本数组改 SQL。 */
export const PROBES: Array<{ key: string; label: string; sql: string }> = [
  //   （它是审批节点重复的唯一 DB 侧检测器，审批索引至今未落）。
  {
    key: 'approval_tasks_pending_node',
    label: '审批同节点同人 pending 重复',
    // 形状＝「若日后落审批索引」的键面（含 approver_id、按 node_seq 分组、
    // 排除 NULL 审批人——NULL 不占唯一键，算进重复是误报）。本批审批索引未落，本探针即该面唯一 DB 侧检测器。
    sql: `SELECT COUNT(*) AS g, COALESCE(SUM(c),0) AS r FROM (
            SELECT \`business_type\`,\`business_id\`,\`approver_id\`,\`node_seq\`,COUNT(*) c
            FROM \`approval_tasks\`
            WHERE \`status\`='pending' AND \`approver_id\` IS NOT NULL
            GROUP BY 1,2,3,4 HAVING COUNT(*)>1
          ) t`,
  },
]

async function runProbe(sql: string): Promise<{ g: number; r: number }> {
  const [rows] = await db.rawQuery(sql)
  const first = (Array.isArray(rows) ? rows : [])[0] as { g?: unknown; r?: unknown } | undefined
  return { g: Number(first?.g ?? 0), r: Number(first?.r ?? 0) }
}

/**
 * 跑全部探针，返回**命中重复的**判据（无重复返回空数组）。
 * 单枚探针失败（表缺失/列改名等）不外抛：记 console 之外的最小面＝把该枚标记为不可用，
 * 让其余探针照常出结果——巡检自身绝不能把宿主 cron 拖崩。
 */
export async function auditDuplicateKeys(): Promise<DuplicateKeyFinding[]> {
  const findings: DuplicateKeyFinding[] = []
  for (const probe of PROBES) {
    try {
      const { g, r } = await runProbe(probe.sql)
      if (g > 0) findings.push({ key: probe.key, label: probe.label, dup_groups: g, dup_rows: r })
    } catch (e) {
      findings.push({
        key: `${probe.key}_PROBE_FAILED`,
        label: `${probe.label}：探针执行失败（${(e as Error).message}）`,
        dup_groups: -1,
        dup_rows: -1,
      })
    }
  }
  return findings
}

/** 告警正文（空数组＝全绿，调用方不发消息）。 */
export function formatDuplicateKeyAlert(findings: DuplicateKeyFinding[], date: string): string {
  const lines = findings.map((f) =>
    f.dup_groups < 0
      ? `· ${f.label}`
      : `· ${f.label}：${f.dup_groups} 组 / ${f.dup_rows} 行（冗余 ${f.dup_rows - f.dup_groups} 行）`,
  )
  return `【重复键巡检异常】${date}\n唯一索引缺口表出现重复键，写入路径串行化可能已失守：\n${lines.join('\n')}\n处置：核对并发写入口，确认后手工清理冗余行（本巡检只读，不改数据）。`
}
