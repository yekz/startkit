// tests/duplicate_key_audit.spec.ts — OD-03-A/C 条件唯一索引 ＋ 重复键巡检 红线
//
//   本用例据此分开断言——
//     ＋ canon `data.collections.yaml` 的 `indexes[].expr`，形态＝MySQL 函数依赖键，
//     非活动行落 NULL ⇒ 不占唯一键）。旧叙述「三枚唯一索引本批不上」依赖的两条理由已被绕开：
//     普通 UNIQUE 确实挡死「取消后重排」，函数依赖键不挡；可见生成列确实被 `gen_db_schema.py`
//     的硬编码 `TEAMD NOT NULL` 表达不了，函数依赖键不走生成列、且对 `SHOW COLUMNS` 不可见。
//   · approval_tasks：索引**本批不落**（dev 库 A/B 实测：装上后并发审批的败方由 409 退化为
//     ER_LOCK_DEADLOCK（副本表实测：键面首列与 FK 支撑索引的牵制只发生在删 FK 自身那枚索引时，
//     approver_id 打头的变体加/删都正常）。理由全文见 270 头注与 canon 声明旁注释）。
//     ⇒ 那一面的重复只能靠写侧三层前置判定拦，
//     DB 侧**唯一**的检测器就是本巡检，故对它必须用「插一对真重复行 ⇒ 探针必命中」反证，
//     禁降级成键面对账。
//
// 本用例锁死四件事：
//   ① 探针 SQL 本身跑得动（列名/表名对得上现网 schema——探针失败记成 _PROBE_FAILED，
//      据此把「写错列名」判红，而不是留到生产凌晨静默跳过）＋ 只产出登记的判据键；
//      提醒同步把并发败方语义归一回 409，别把已测的并发契约换掉）；
//      **探针执法**（审批）：合法形态不误报、真重复必命中、清掉即归零；
//   ④ 键面对账：探针分组列 == 索引键面／== 若日后落审批索引所需的键面（「判据与写侧逐字
//      对齐」这条纪律的机器执法面）＋告警正文形状。
//
// 造数据一律用 2099 年的隔离日期与 business_id=99xxxx：不与任何在跑 spec 的真实日期相撞，
//   teardown 按该日期/ID 精确清理。
// **① 的断言口径＝相对 baseline 增量，不是绝对值**：探针扫的是整库，同一次 Japa 运行里
//   前序 spec 的 fixture 可能合法地留下重复组（历史实证＝attendance_report 给同一人同日在
//   本用例回归；「全库此刻真干净」这个不变量属于生产夜间巡检本体，不属于单测的库状态假设。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { COPY } from './fixtures/error-copy.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Users = (await import('../app/models/Users.js')).default
const ApprovalTasks = (await import('../app/models/ApprovalTasks.js')).default
const { auditDuplicateKeys, formatDuplicateKeyAlert, PROBES } = await import(
  '../app/services/lib/duplicate-key-audit.js'
)

const nowISO = () => new Date().toISOString()
/** 三个互不相干的隔离日期，保证每枚判据只看见自己那组数据 */
const BIZ_ID = 990001
const BIZ_ID_SEQ = 990002
const BIZ_ID_DONE = 990003

/** 巡检登记的全部判据键（① 据此判「除三枚判据外不得产出别的键」） */
const JUDGE_KEYS: readonly string[] = [
  'approval_tasks_pending_node',
]


type DupFinding = { key: string; label: string; dup_groups: number; dup_rows: number }

const find = (list: DupFinding[], key: string) => list.find((f) => f.key === key)

/** 某判据相对 group.setup 基线的增量（组数／行数） */
function delta(list: DupFinding[], key: string) {
  const cur = find(list, key)
  const base = find(BASELINE, key)
  return {
    groups: (cur?.dup_groups ?? 0) - (base?.dup_groups ?? 0),
    rows: (cur?.dup_rows ?? 0) - (base?.dup_rows ?? 0),
  }
}

const noProbeFailure = (list: DupFinding[]) =>
  assert.ok(!list.some((f) => f.key.endsWith('_PROBE_FAILED')), `探针执行失败（列名/表名与现网 schema 对不上）：${JSON.stringify(list)}`)

/** group.setup 里快照一次；本套件全程只对自己的增量负责 */
let BASELINE: DupFinding[] = []

async function insertApproval(teamId: number, businessId: number, nodeSeq: number, nodeKey: string, approverId: number, status: string) {
  await ApprovalTasks.create({
    team_id: teamId, business_type: 'leave', business_id: businessId,
    node_seq: nodeSeq, node_key: nodeKey, node_name: '店长审批',
    approver_id: approverId, status, remind_count: 0,
    created_at: nowISO(), updated_at: nowISO(),
  } as any)
}



/** 判据探针的分组列名（从单源 PROBES 的 SQL 里取，禁在测试里另抄一份键面）。
 *  探针 SQL 是本仓常量字符串（无入参拼接），按 `GROUP BY 1,2,3,4` 的位置串回指内层 SELECT 的列清单。 */
function probeGroupColumns(probeKey: string): string[] {
  const probe = PROBES.find((p) => p.key === probeKey)
  assert.ok(probe, `巡检单源 PROBES 里没有判据 ${probeKey}`)
  const positions = probe.sql.match(/GROUP BY\s+([\d,]+)/)
  assert.ok(positions, `判据 ${probeKey} 的探针 SQL 里没解析出 GROUP BY 位置串`)
  const inner = probe.sql.match(/SELECT\s+(`[^)]+?`)\s*,\s*COUNT\(\*\)/)
  assert.ok(inner, `判据 ${probeKey} 的探针 SQL 内层列清单形状变了（测试取数姿势需同步）`)
  const cols = inner[1]!.split(',').map((c) => c.trim().replace(/`/g, ''))
  return positions[1]!.split(",").map((p) => cols[Number(p) - 1]!)
}

test.group('条件唯一索引与重复键巡检（OD-03-A/C）', (group) => {
  let teamA = 0
  let userId = 0

  group.setup(async () => {
    const teams = await Teams.query().orderBy('id', 'asc').limit(2)
    teamA = teams[0]!.id
    void ((teams[1] ?? teams[0])!.id)
    const user = await Users.query().where('status', 'active').orderBy('id', 'asc').first()
    userId = user!.id
    BASELINE = await auditDuplicateKeys()
  })

  group.teardown(async () => {
    await ApprovalTasks.query().whereIn('business_id', [BIZ_ID, BIZ_ID_SEQ, BIZ_ID_DONE]).del()
  })

  test('① 探针跑得动、只产出已登记判据键、且本套件零新增重复组', async () => {
    const findings = await auditDuplicateKeys()
    noProbeFailure(findings)
    const unknown = findings.map((f) => f.key).filter((k) => !JUDGE_KEYS.includes(k))
    assert.deepEqual(unknown, [], `巡检只应产出登记的判据键，实际多出：${JSON.stringify(unknown)}`)
    for (const key of JUDGE_KEYS) {
      assert.deepEqual(delta(findings, key), { groups: 0, rows: 0 },
        `造数据之前本套件不该让判据 ${key} 长出任何组`)
    }
  })
  test('⑤ 审批：DB 层无索引 ⇒ 巡检是那一面唯一检测器（合法形态不误报、真重复必命中）', async () => {
    // a) 同名节点、不同 seq：流程定义允许 key 重名 ⇒ 合法
    for (const seq of [1, 2]) await insertApproval(teamA, BIZ_ID_SEQ, seq, 'n1', userId, 'pending')
    // b) 终态行 + 新 pending：先审完再派同一人同一节点 ⇒ 合法
    await insertApproval(teamA, BIZ_ID_DONE, 1, 'manager', userId, 'pending')
    await ApprovalTasks.query().where('business_id', BIZ_ID_DONE).update({ status: 'approved' })
    await insertApproval(teamA, BIZ_ID_DONE, 1, 'manager', userId, 'pending')
    assert.deepEqual(delta(await auditDuplicateKeys(), 'approval_tasks_pending_node'), { groups: 0, rows: 0 },
      '两枚合法形态都不该进重复名单（误报会让夜间告警失去可信度）')

    // c) 真重复：同一人同节点第二枚 pending。DB 不拒（索引未落）⇒ 只有巡检能发现这一枚。
    await insertApproval(teamA, BIZ_ID, 1, 'manager', userId, 'pending')
    await insertApproval(teamA, BIZ_ID, 1, 'manager', userId, 'pending')
    assert.deepEqual(delta(await auditDuplicateKeys(), 'approval_tasks_pending_node'), { groups: 1, rows: 2 },
      '同节点双 pending 必须被巡检抓出（写侧三层前置判定之外的 DB 侧唯一检测面）')

    await ApprovalTasks.query().whereIn('business_id', [BIZ_ID, BIZ_ID_SEQ, BIZ_ID_DONE]).del()
    assert.deepEqual(delta(await auditDuplicateKeys(), 'approval_tasks_pending_node'), { groups: 0, rows: 0 },
      '清掉本用例造的数据后判据必须归零（探针不是恒红）')
  })

  test('⑥ 键面对账：探针分组列与「若日后落索引」的键面同源（禁两侧各写一套）', async () => {
    // 审批：索引不在库 ⇒ 探针的分组列就是「若日后落索引」所需的键面，形状须钉死
    const at = probeGroupColumns('approval_tasks_pending_node')
    assert.deepEqual(at, ['business_type', 'business_id', 'approver_id', 'node_seq'],
      `审批探针键面漂移（实际 ${JSON.stringify(at)}）：节点身份已裁定为 node_seq，禁回退到 node_key；` +
      '首列取 business_type 与读侧 idx_business 同前缀；approver_id 打头的变体实测可加可删，但会多一枚冗余索引')
    assert.ok(!at.includes('node_key'), '探针不得按 node_key 分组（流程定义作者可重名，会把配置瑕疵算成重复）')
  })

  test('⑦ 告警正文含判域名与冗余行数（老板据此定位，不该只有一串 key）', async () => {
    // 判域名＝本测试自 seed 的数据（不是产品文案）⇒ 按单源边界留具名常量，同处两处同源
    const schedLabel = '审批同节点同人 pending 重复'
    const text = formatDuplicateKeyAlert([
      { key: 'approval_tasks_pending_node', label: schedLabel, dup_groups: 2, dup_rows: 5 },
    ], '2099-11-09')
    assert.match(text, COPY.dup_key_alert_title)
    assert.ok(text.includes(schedLabel), '告警正文须含判域名')
    assert.match(text, /2 组 \/ 5 行/)
    assert.match(text, /冗余 3 行/, '冗余行数＝可清理行数，必须直接给出来')
  })
})
