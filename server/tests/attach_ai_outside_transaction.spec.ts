// server/tests/attach_ai_outside_transaction.spec.ts
// AUD2-P0-3 批 3c（A7）—— AI 核验延迟**不得**在写事务内。
//
// 〔沿革·载体三换〕
//   · 初版钉 `DefectService.createOrder`：在**自身建单事务内**调 FormSubmissionService.attach()，
//     而 attach 先做 inspectImages()（外部 AI HTTP，超时上限 30s）再写库 ⇒ 整段网络延迟期间事务
//     与已改行全部持有（TaskService 侧批 1 已把 attach 挪到事务外，这两处是残留同族）。
//     其 `task_complete` 挂载路径的 attach 明确留在 runForm 事务之外（`TaskService.ts:1628` 注释逐字
//     写明「attach 必须留在事务外……裹进事务＝整段 AI 网络延迟期间持有 task_instances 行锁」），
//     是同族里仍在服役、且「AI 出事务」与「表单失败不得被吞」两条判据都能表达的唯一面。
//
// 探针口径（可观测、非 mock 行为）：AI 请求发出的那一刻，从**另一条连接**查
// information_schema.INNODB_TRX 里「本库 + RUNNING + 已改行 > 0 + 锁在任务单据表上」的事务数
// （限库限表是并行门禁不假红的前提，理由见 DIRTY_TASK_TRX_SQL 注释；探针自身可见性由末例
//  「探针自校验」守住——它数不出来时，本文件其余用例的绿一律不算证据）。
//   · 修复前 = ≥1（提交事务已改 task_instances，正被 AI 延迟挂着）
//   · 修复后 = 0（inspect 在无事务处跑完，事务只在 runForm 纯写阶段开）
// 反证红线（防「把 attach 整体挪到 commit 后并吞掉异常」这种假修法）：表单校验失败必须**上抛**且
// 任务不得被推进——为了把 AI 挪出事务而牺牲「无表单必无状态推进」，等于把员工的提交静默丢进日志。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
// 引导腿必须排在读 `app.booted` 的 service 之前（同目录口径见 `box_detail_can_review.spec.ts:24`）：
// 本 spec 顶层静态读 `@adonisjs/lucid/services/db`（探针 SQL 走它），该模块体在求值瞬间就取
// `app.booted`；`JAPA_FILES` 隔离单跑时若它先于 factory_helper 求值即
// `TypeError: Cannot read properties of undefined (reading 'booted')`（全量跑靠字母序在它之前的
// 副作用导入把 app 带起来，掩盖这一面）。
import './factory_helper.js'
import lucidDb from '@adonisjs/lucid/services/db'

const Users = (await import('../app/models/Users.js')).default
const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const ErrorLog = (await import('../app/models/ErrorLog.js')).default
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const { submitInstance } = await import('../app/services/TaskService.js')

const nowISO = () => new Date().toISOString()

/**
 * 探针喂的现场图必须是**磁盘上真实存在**的图（fixture 现场造）：AI 出口在发请求前把站内相对路径
 * 归一为可解析形态（读字节转 Data URL），读不到字节的假路径会在出口收口 → 探针永不触发 → 本文件
 * 的「AI 调用时刻事务数」判定全部失效。故 setup 落一张真 JPEG，用例引用其 `/uploads/<rel>` 形态。
 */
const JPEG_FIXTURE = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
)
const { saveUploadBuffer, uploadDir } = await import('../app/services/upload.js')
let sceneRelKey = ''
const sceneImage = () => `/uploads/${sceneRelKey}`

/** 带 aiCheck 的图片字段：attach 走 inspectImages → qwenVl → chatCompletions（fetch）。 */
const AI_RULES = JSON.stringify([
  {
    field: 'scene', title: '现场照片', type: 'image', required: true, maxCount: 3,
    aiCheck: { enabled: true, ruleText: '照片须为团队现场', threshold: 0.5 },
  },
])

/**
 * 用户直接建行（不走 `/api/auth/login`）：登录会顺带写 `admin_sessions`，
 * 之后 teardown 删 users 会被那条 FK 挡住（`admin_sessions_user_id_foreign`）——
 * 本档只需要一个能当 assignee／submitted_by 的 id，不需要会话。
 */
async function makeUser(nickname: string): Promise<number> {
  const u = await Users.create({
    openid: `ai-tx-${nickname}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    nickname, display_name: nickname,
  } as any)
  return Number(u.id)
}

// ── AI 探针替身：拦 chat/completions，顺带测量「此刻有几个已改行的存活事务」 ──
let aiCalls: { openWriteTrx: number }[] = []
/**
 * 探针自身的失败（SQL 权限/语法/连接）。
 *
 * 必须与 aiCalls 分开记：探针跑在 fetch 桩里，抛出去会被 AI 出口当成 `call_failed` 吞掉并降级人工，
 * 于是「探针失明」会伪装成「AI 没通过」——判据红在完全无关的地方（本轮实测踩过）。
 * 现在桩内捕获、用例里断言为空集，探针一失明就指名道姓地红。
 */
let probeErrors: string[] = []

/**
 * 「本库内、已改行且存活、且锁在任务单据表上」的事务数。
 *
 * 【口径沿革】原实现 JOIN `information_schema.INNODB_TRX` 读 `trx_rows_modified > 0`。
 *   该视图**要求全局 PROCESS 权限**（MySQL 文档明示，非表级可授），而本项目测试账号
 *   `app` 的授权面只有 `*_db.* / test_% / performance_schema SELECT`，实测直接抛
 *   `ER_SPECIFIC_ACCESS_DENIED_ERROR: Access denied; you need (at least one of) the PROCESS privilege(s)`。
 *   更糟的是它抛在 fetch 桩里 → 被 AI 出口吞成 `call_failed` 降级人工 → 用例红成了「AI 没通过」，
 *   与真实判据完全无关（探针失明伪装成业务失败）。
 *   ⇒ 改为**纯 performance_schema 口径**（`SELECT ON performance_schema.*` 是已有授权，无需新增环境动作）：
 *     `data_locks` 里 `LOCK_TYPE='RECORD'` 且 `LOCK_MODE` 以 X 开头的行锁 ⇒ 该事务**改过这一行**，
 *     与 `trx_rows_modified > 0` 等价且更精确（直接落在目标表的目标行上）。只读事务在 RR 下走 MVCC
 *     快照不加行锁，故不会误计；探针自身的 SELECT 更是零锁。
 *
 * 三条限定缺一不可：
 *   · `OBJECT_SCHEMA = DATABASE()`：`data_locks` 是**全实例**视图。pre-commit 把 Japa 与 pytest 并行跑，
 *     `tools/check_wxml_handlers.py` 同时在 `test_wxml_<hex>` 库上迁库（DDL 写数据字典），不限库就会把
 *     对端迁移事务算进来 → 本用例在并行门禁下**假红**（单跑全绿）。
 *   · `OBJECT_NAME IN ('task_instances','form_submissions')`：只认任务提交路径的两张表
 *     （`task_instances` 提交时改、`form_submissions` 表单落库），同库内的其它写入不算。
 *   · `LOCK_TYPE='RECORD'` + `LOCK_MODE LIKE 'X%'`：排除表级 IX 意向锁与共享锁，只留「真改过行」。
 */
const DIRTY_TASK_TRX_SQL = `
  SELECT COUNT(DISTINCT l.ENGINE_TRANSACTION_ID) AS c
  FROM performance_schema.data_locks l
  WHERE l.OBJECT_SCHEMA = DATABASE()
    AND l.OBJECT_NAME IN ('task_instances','form_submissions')
    AND l.LOCK_TYPE = 'RECORD'
    AND l.LOCK_MODE LIKE 'X%'
`

async function countDirtyTaskTrx(): Promise<number> {
  // rawQuery 解析为 mysql2 原生 [rows, fields]（漏掉第二层下标会把计数读成 undefined → 探针恒 0 假绿）
  const [rows] = (await lucidDb.rawQuery(DIRTY_TASK_TRX_SQL)) as unknown as [Array<{ c: number | string }>, unknown]
  return Number(rows[0]?.c ?? 0)
}

function installAiProbe(): () => void {
  const orig = globalThis.fetch
  aiCalls = []
  probeErrors = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    if (!url.includes('/chat/completions')) {
      return orig(input as any, init)
    }
    // 探针失败不得连坐 AI 腿：单独留痕（-1 表示「这次没数出来」，不参与「>0 即脏事务」的判定）
    let openWriteTrx = -1
    try {
      openWriteTrx = await countDirtyTaskTrx()
    } catch (e: any) {
      probeErrors.push(`${e?.code ?? 'ERR'} ${String(e?.message ?? e).slice(0, 200)}`)
    }
    aiCalls.push({ openWriteTrx })
    // 模拟 AI 网络延迟（修复前 = 这段时间整段挂在事务里）
    await new Promise((r) => setTimeout(r, 120))
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ score: 90, passed: true, issues: [], summary: '现场合格' }) } }],
      }),
      { status: 200 },
    )
  }) as any
  return () => { globalThis.fetch = orig }
}

function assertAiRanOutsideWriteTx(label: string): void {
  assert.deepEqual(
    probeErrors,
    [],
    `${label}：探针自身报错，本次读数无效 ⇒ 盲探针数出来的 0 不算证据。首个错误：${probeErrors[0] ?? ''}`,
  )
  assert.ok(aiCalls.length >= 1, `${label}：AI 核验必须真的发出请求（探针未被触发=用例无效，别把「没调 AI」当「调对了」）`)
  const dirty = aiCalls.filter((c) => c.openWriteTrx > 0)
  assert.strictEqual(
    dirty.length,
    0,
    `${label}：${dirty.length}/${aiCalls.length} 次 AI 调用期间存在「已改行且存活」的事务（实测改行事务数 ${
      aiCalls.map((c) => c.openWriteTrx).join('/')
    }）——外部网络延迟持事务 = 连接池与行锁被 AI 响应时间绑架`,
  )
}

test.group('AI 核验不得在写事务内 · 任务提交 attach 拆分（批 3c A7）', (group) => {
  let ownerId = 0
  let staffId = 0
  let teamId = 0
  let tplId = 0
  let restoreFetch = () => {}
  /** 只作出证据留痕（用例内建了哪些单据）；清理面已改为按 team_id，不再依赖这份追踪（见 teardown 注释）。 */
  const instIds: number[] = []
  const mountIds: number[] = []
  const schemaIds: number[] = []
  const userIds: number[] = []

  /** 模板级挂载（ref 层最高，天然压过 global／team 层，不必借槽也不污染别的店）。 */
  async function mountTemplateForm() {
    const now = nowISO()
    const schema = await FormSchemas.create({
      name: `AI探针-task_complete-${Date.now()}`, description: null, form_rules: AI_RULES,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    schemaIds.push(schema.id)
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: schema.name, form_rules: AI_RULES,
      created_by: ownerId, created_at: now,
    })
    const mount = await FormMounts.create({
      slot: 'task_complete', ref_type: 'task_template', ref_id: tplId, ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    mountIds.push(mount.id)
  }

  group.setup(async () => {
    // inspectImages 无 key 即本地降级（不发请求）→ 探针永不触发、用例假绿
    process.env.QWEN_API_KEY = process.env.QWEN_API_KEY || 'test-qwen-key'
    restoreFetch = installAiProbe()
    sceneRelKey = await saveUploadBuffer(JPEG_FIXTURE, 'photos', '.jpg')
    const tag = `${process.pid}-${Date.now()}`
    ownerId = await makeUser(`探针老板${tag}`)
    userIds.push(ownerId)
    staffId = await makeUser(`探针员工${tag}`)
    userIds.push(staffId)
    const st = await Teams.create({
      name: `AI出事务探针店-${tag}`, address: '测试路24号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    await seedMember({ teamId: teamId, userId: staffId, role: 'staff', status: 'active', joinedAt: nowISO() })
    staffId = await memberIdOf(staffId, teamId)

    const tpl = await TaskTemplates.create({
      team_id: teamId, name: `AI探针模板-${tag}`, type: 'simple', cycle_type: 'daily',
      due_time: '17:00', target: 'fixed', scope: 'store', deadline_hours: 4, advance_days: 0,
      enabled: true, mode: 0, priority: 'P2', origin: 'template', created_by: ownerId,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    tplId = Number(tpl.id)
    await mountTemplateForm()
  })

  /**
   * `error_log` 清理面：两键并集。
   * `serverExceptionRow`（services/lib/error-log-record.ts）拼行时 `team_id: Number(seed.teamId) || null`
   * ⇒ AI 降级行（ai-shared.ts 的 `recordServerException`）只带 trace 里的 teamId，trace 缺失即为 NULL。
   * 而**挡住删成员行的外键是 `error_log.user_id → members`（RESTRICT）**，不是 team_id。
   * 只按 team_id 清会漏掉「team_id IS NULL、user_id 指向本档席位」的行 → 成员行被 RESTRICT 挡死，
   * 红在 teardown 钩子里，掩盖真实用例结论。
   */
  const wipeErrorLog = async () => {
    if (userIds.length) {
      await ErrorLog.query().where('team_id', teamId).orWhereIn('user_id', userIds).delete()
    } else {
      await ErrorLog.query().where('team_id', teamId).delete()
    }
  }

  /**
   * 删成员行：`recordServerException` 是 **fire-and-forget**（不 await，见其文件头注），
   * 所以上面那次 error_log 清理之后仍可能落进一条 team_id NULL、user_id 指向本档席位的行。
   * 命中 1451（ER_ROW_IS_REFERENCED_2）时重清一次 error_log 再删一次；第二次仍失败就照常抛出。
   * （这条重试腿只在真有降级行迟到时才走到，本档 green 运行不覆盖它。）
   */
  const wipeMembers = async () => {
    try {
      await Members.query().where('team_id', teamId).delete()
    } catch (e) {
      if ((e as { errno?: number })?.errno !== 1451) throw e
      await wipeErrorLog()
      await Members.query().where('team_id', teamId).delete()
    }
  }

  group.teardown(async () => {
    restoreFetch()
    // 〔清理面按 team_id，不按 instIds 追踪〕
    // · 用例内新建的单据全部带本档 team_id，按店清与逐 id 清等价，但多兜一层：校准行（第 3 例）
    //   的回滚若失败、或将来提交路径再派生单据（下一周期／编排），它们不在 instIds 里。
    // · 漏掉任一行的代价是 RESTRICT 外键串红：`task_instances.template_id → task_templates` 与
    //   `task_instances.creator_id → members` 都是 NO ACTION，会在「删模板／删成员」那一步抛 1451。
    if (teamId) {
      await FormSubmissions.query().where('team_id', teamId).delete()
      await TaskInstances.query().where('team_id', teamId).delete()
    }
    for (const id of mountIds) await FormMounts.query().where('id', id).delete()
    for (const id of schemaIds) {
      await FormSchemaVersions.query().where('schema_id', id).delete()
      await FormSchemas.query().where('id', id).delete()
    }
    if (tplId) await TaskTemplates.query().where('id', tplId).delete()
    await wipeErrorLog()
    await wipeMembers()
    await Teams.query().where('id', teamId).delete()
    if (userIds.length) await Users.query().whereIn('id', userIds).delete()
    if (sceneRelKey) {
      const abs = join(uploadDir(), sceneRelKey)
      if (existsSync(abs)) rmSync(abs)
      sceneRelKey = ''
    }
  })

  const actor = () => ({ id: staffId, openid: `ai-tx-${staffId}`, role: 'staff', name: '探针员工' })

  async function makeInstance(sku: string): Promise<number> {
    const inst = await TaskInstances.create({
      team_id: teamId, name: sku, status: 'pending', mode: 0, template_id: tplId,
      assignee_id: staffId, assignee_ids: JSON.stringify([staffId]), origin: 'manual',
      priority: 'P2', reject_count: 0, early_completed: false, notified: false,
      completed_by: JSON.stringify([]), verify_history: JSON.stringify([]), creator_id: ownerId,
      deleted_at: null, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    instIds.push(Number(inst.id))
    return Number(inst.id)
  }

  test('任务提交：AI 核验发生在写事务之外，且表单仍与任务状态同批落库', async () => {
    const instId = await makeInstance('AI-TX-001')
    aiCalls = []
    const r: any = await submitInstance(teamId, instId, {
      form_content: { scene: [sceneImage()] },
    }, actor() as any)
    assert.strictEqual(r.status, 'verified', 'AI 通过 ⇒ 或签任务提交即完成')

    assertAiRanOutsideWriteTx('任务提交')

    const subs = await FormSubmissions.query()
      .where('team_id', teamId).where('slot', 'task_complete')
      .where('ref_type', 'task_instance').where('ref_id', instId)
    assert.strictEqual(subs.length, 1, 'AI 挪出事务后，表单提交仍须落在任务实例上')
    assert.strictEqual(String(subs[0]!.ai_status), 'passed')
    const after = await TaskInstances.find(instId)
    assert.strictEqual(after!.status, 'verified', '有表单且有核验结论 ⇒ 任务必须推进到 verified（不得只落表单不推进）')
    assert.ok(after!.completed_at, '完成态须落 completed_at')
  })

  test('反证红线：表单校验失败必须上抛且任务不得被推进（禁吞异常换取「AI 出事务」）', async () => {
    const instId = await makeInstance('AI-TX-ROLLBACK')
    aiCalls = []
    let threw: any = null
    await submitInstance(teamId, instId, {
      // 必填的现场照片缺失 → validateContent 抛 400（attach 在事务外先校验，AI 一次都不该烧）
      form_content: {},
    }, actor() as any).catch((e) => { threw = e })

    assert.ok(threw, '表单校验失败应向调用方抛出（吞掉=静默丢提交数据）')
    assert.strictEqual(Number(threw.code ?? threw.status ?? 0), 400, `应为 400 校验错，实得 ${threw.code ?? threw.status}`)
    assert.strictEqual(aiCalls.length, 0, '非法提交应在 AI 之前被拦下，不得白烧一次外呼额度')

    const after = await TaskInstances.find(instId)
    assert.strictEqual(after!.status, 'pending', 'attach 失败后任务状态必须原地不动：出现「任务已推进但无表单」即原子性被拆分手法破坏')
    assert.strictEqual(after!.completed_at, null, 'attach 失败不得落 completed_at')
    const subs = await FormSubmissions.query()
      .where('ref_type', 'task_instance').where('ref_id', instId)
    assert.strictEqual(subs.length, 0, '校验失败不得留半份表单行')
  })

  test('探针自校验：任务提交事务开着时必须数得出来（数不出来＝上面各例的 0 全是假绿）', async () => {
    let saw = -1
    try {
      await lucidDb.transaction(async (trx) => {
        const calib = await TaskInstances.create({
          team_id: teamId, name: 'AI-TX-CALIB', status: 'pending', mode: 0, template_id: tplId,
          assignee_id: staffId, assignee_ids: JSON.stringify([staffId]), origin: 'manual',
          priority: 'P2', reject_count: 0, early_completed: false, notified: false,
          completed_by: JSON.stringify([]), verify_history: JSON.stringify([]), creator_id: ownerId,
          deleted_at: null, created_at: nowISO(), updated_at: nowISO(),
        } as any, { client: trx })
        // 必须**再改这一行**：实测（本机 MySQL 8）纯 INSERT 只留表级 IX 意向锁，行上是隐式锁，
        //   `performance_schema.data_locks` 里看不到 LOCK_TYPE='RECORD' 的行 ⇒ 探针会数 0 而误判「失明」。
        //   而生产路径改的正是 `task_instances` **已存在行**（UPDATE status/completed_at），会产生显式 X 行锁——
        //   校准必须照着被测量的那个动作来，否则校准的是另一件事。
        await TaskInstances.query({ client: trx }).where('id', calib.id).update({ status: 'verified' })
        saw = await countDirtyTaskTrx()
        throw new Error('rollback-after-probe')
      })
    } catch {
      /* 预期：探针取完数即回滚，不留脏行 */
    }
    assert.ok(saw >= 1, `已改 task_instances 行且事务存活时探针数到 ${saw}，必须 ≥1（探针失明会让本文件其余用例恒绿）`)

    const left = await TaskInstances.query().where('team_id', teamId).where('name', 'AI-TX-CALIB')
    assert.strictEqual(left.length, 0, '探针用例自身须回滚干净，禁留校准行')
  })
})
