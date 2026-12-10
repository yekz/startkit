// server/tests/form_submission_400_trace.spec.ts
// 待办 P2｜｜表单业务性 400 的服务端留痕（L46 收口批的残余面）。
// 被测＝`FormSubmissionsController.submit` 的 catch 分支：`e instanceof ApiError && e.code === 400`
//   时落一条低噪声 `logger.warn`（六键定位），随后**原样 throw 不吞**。
// 立案原症状＝校验拒绝只回端上一句文案，服务端既不 log 也不入 error_log ⇒ 员工报障
//   「提示 X 但实际没 X」只能数据面现查。收口批把留痕写上了却零自动断言腿＝把 `=== 400`
//   改成 `=== 500`、删掉某一键、或整段挪出 catch，全仓不红。本规格补的就是这条腿。
//
// 取证姿势（两条前提，动这块代码前先读）：
//   ① **直调 controller，不走 HTTP**——`tests/bootstrap.ts:511` 的 server 是 spawn 出的独立进程，
//      在测试进程里替换 logger 属性拦不到子进程的日志，故留痕面只能在同进程内断言。
//      HTTP 信封侧（`ApiController` 把 ApiError 落成 `{code,msg}` 响应体）由既有集成用例覆盖，本规格不重复钉。
//   ② logger 桩＝属性替换法（`@adonisjs/core/services/logger` 是单例对象，controller 与本规格取到
//      同一枚引用；同族先例 `ai_inspect_failure_trace.spec.ts::installLoggerSpy`），
//      每例 `finally` 还原，否则污染同进程后续 spec。
//   ③ ctx 壳只需 `request.body_` 一槽——`actionBody()` 只读 `body_`（`api/action-body.ts:20`），
//      漏填即取到空对象、正例恒红在「缺少 team_id」这种前置 400 上。
//
// 400 出口＝`FormSchemaValidator.validateContent`（text 超 200 字），**不经 Vine**，正是 L46
//   立案 case 的真出口；`validate.ts` 那条全仓唯一 Vine 出口与本面无关，勿按那条排查。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import logger from '@adonisjs/core/services/logger'
import './factory_helper.js'
import { login } from './helpers'
import { COPY_RE } from './fixtures/error-copy.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const { ApiError, ERROR_CODES } = await import('../app/services/util.js')
const { submit } = await import('../app/controllers/FormSubmissionsController.js')
const { borrowSlotMounts } = await import('./form_mount_seed.js')
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()
/** 正／反例共用的挂载槽位（本 spec 借出后自建唯一挂载，保证 resolved[0] 就是我这张表）。 */
const SLOT = 'handover_content'
/** 第三个出口用的空槽位：同样借出清空 ⇒ 必然走「未挂载任何表单」那枚 400。 */
const EMPTY_SLOT = 'handover_checklist'
/** 单个必填文本字段：越界（>200 字）即走 `validateContent` 的 400。 */
const RULES = JSON.stringify([
  { field: 'note', title: '现场备注', type: 'text', required: true },
])
/** 端上与服务端必须看到同一句话术（逐字相等是本规格主断言）。 */
const OVER_LEN_MSG = '「现场备注」过长（最多 200 字）'
/** 越界样本：长度 250 的原文，同时充当「日志不得吞 body」红线的探针串。 */
const OVER_LEN_NOTE = '长'.repeat(250)

interface WarnLine {
  obj: Record<string, unknown>
  msg: string
}

/**
 * logger.warn 桩：只收 warn——本面按「低噪声」口径刻意不写 error、不入 error_log
 * （≥500 才归 ApiController 的 ApiError 分支与 error_log 单源）。
 */
function installWarnSpy(): { lines: WarnLine[]; restore: () => void } {
  const lines: WarnLine[] = []
  const origWarn = logger.warn
  logger.warn = ((obj: unknown, msg?: string) => {
    lines.push({ obj: (obj ?? {}) as Record<string, unknown>, msg: String(msg ?? '') })
  }) as typeof logger.warn
  return { lines, restore: () => { logger.warn = origWarn } }
}

/** 最小 HttpContext 壳（同族范式：form_submission_shift_variant / member_leave）。 */
function ctxFor(body: Record<string, unknown>, actorId: number) {
  const ctx = {
    request: { body_: body },
    response: { json: (p: unknown) => p },
    auth_user: { id: actorId, openid: String(actorId) },
  }
  return { ctx: ctx as never }
}

/** 调 submit 并把「抛回来的东西」与「响应体」一起收口，成功路径 thrown＝null。 */
async function callSubmit(body: Record<string, unknown>, actorId: number) {
  const { ctx } = ctxFor(body, actorId)
  try {
    const payload = await submit(ctx)
    return { thrown: null as unknown, payload: payload as unknown as { code: number; msg: string; data?: any } }
  } catch (e) {
    return { thrown: e, payload: null as any }
  }
}

test.group('表单业务性 400 的服务端留痕（L46 残余面）', (group) => {
  let teamId = 0
  let ownerId = 0
  let schemaId = 0
  const giveBacks: Array<() => Promise<void>> = []

  group.setup(async () => {
    const owner = await login(`f400-owner-${process.pid}-${Date.now()}`, '留痕探针老板')
    ownerId = owner.data.user_id
    const team = await Teams.create({
      name: `400留痕测试店-${process.pid}`, address: '测试路9号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)

    // 话术断言随 spec 文件顺序漂移＝顺序耦合型假红。
    giveBacks.push(await borrowSlotMounts(SLOT))
    giveBacks.push(await borrowSlotMounts(EMPTY_SLOT))

    const ts = nowISO()
    const schema = await FormSchemas.create({
      name: `400留痕-${process.pid}`, description: null, form_rules: RULES,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: ts, updated_at: ts,
    } as any)
    schemaId = schema.id
    await FormSchemaVersions.create({
      schema_id: schemaId, version: 1, name: schema.name, form_rules: RULES,
      created_by: ownerId, created_at: ts,
    } as any)
    await FormMounts.create({
      slot: SLOT, ref_type: 'global', ref_id: null, ordinal: 0,
      schema_id: schemaId, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: ts, updated_at: ts,
    } as any)
  })

  group.teardown(async () => {
    // 先收回自有行，再归还借来的种子挂载（反序会把本 spec 自建挂载留在表里连坐后续 spec）
    await FormSubmissions.query().where('team_id', teamId).delete()
    if (schemaId) {
      await FormMounts.query().where('schema_id', schemaId).delete()
      await FormSchemaVersions.query().where('schema_id', schemaId).delete()
      await FormSchemas.query().where('id', schemaId).delete()
    }
    while (giveBacks.length) await (giveBacks.shift()!)()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  test('越界值 → 恰好 1 条 warn、六键齐全且值与请求一致、msg 逐字等于端上文案', async () => {
    const spy = installWarnSpy()
    try {
      const { thrown, payload } = await callSubmit({
        team_id: teamId, slot: SLOT, ref_type: 'shift_handover', ref_id: 9971,
        content: { note: OVER_LEN_NOTE },
      }, ownerId)

      // 原样 throw 不吞＝留痕不得把 400 变成静默成功；响应体也不得被写成 code 0
      assert.ok(thrown instanceof ApiError, `400 必须原样抛回调用方；实测 ${JSON.stringify(thrown)}`)
      assert.equal((thrown as unknown as { code: number }).code, 400)
      assert.equal(payload, null, 'catch 分支只记不吞，成功响应体不得产出')

      assert.equal(spy.lines.length, 1,
        `业务性 400 必须恰好落一条留痕（零留痕＝立案原症状、双写＝噪音）；实测 ${JSON.stringify(spy.lines)}`)
      const obj = spy.lines[0]!.obj
      assert.deepEqual(
        {
          team_id: obj.team_id, slot: obj.slot, ref_type: obj.ref_type,
          ref_id: obj.ref_id, submitted_by: obj.submitted_by, msg: obj.msg,
        },
        {
          team_id: teamId, slot: SLOT, ref_type: 'shift_handover',
          ref_id: 9971, submitted_by: ownerId, msg: OVER_LEN_MSG,
        },
        `六键须齐全且值与请求一致（少任一键＝员工报障时定位不到）；实测 ${JSON.stringify(obj)}`,
      )
      assert.match(spy.lines[0]!.msg, /form_submission\.submit/,
        `留痕文案须点名来源腿，供后台按前缀筛；实测「${spy.lines[0]!.msg}」`)
    } finally {
      spy.restore()
    }
  })

  test('红线：warn 载荷不落整只 body（越界原文绝不得进日志通道）', async () => {
    const spy = installWarnSpy()
    try {
      await callSubmit({
        team_id: teamId, slot: SLOT, ref_type: 'shift_handover', ref_id: 9972,
        content: { note: OVER_LEN_NOTE },
      }, ownerId)

      assert.equal(spy.lines.length, 1, '前置自证：留痕确已发生（桩失效时本例不得空转）')
      const dump = JSON.stringify(spy.lines.map((l) => ({ ...l.obj, m: l.msg })))
      assert.ok(!dump.includes(OVER_LEN_NOTE),
        'warn 禁携带 content 原文（图片字段整只 body 是 MB 级 base64，淹掉日志通道）')
      assert.ok(!('content' in spy.lines[0]!.obj),
        `warn 禁整体透传 body 的 content 键；实测 ${dump.slice(0, 300)}`)
    } finally {
      spy.restore()
    }
  })

  test('第二个 400 出口（slot 无挂载）同样落 1 条 warn＝留痕不绑单一校验器', async () => {
    const spy = installWarnSpy()
    try {
      const { thrown } = await callSubmit({
        team_id: teamId, slot: EMPTY_SLOT, ref_type: 'shift_handover', ref_id: 9973,
        content: { note: '正常文本' },
      }, ownerId)

      assert.ok(thrown instanceof ApiError && (thrown as unknown as { code: number }).code === ERROR_CODES.badRequest,
        `slot 无挂载应回业务性 400；实测 ${JSON.stringify(thrown)}`)
      assert.equal(spy.lines.length, 1,
        `该出口同样必须留痕（写成只认校验器那一支＝换个 400 原因即静默）；实测 ${JSON.stringify(spy.lines)}`)
      assert.equal(spy.lines[0]!.obj.slot, EMPTY_SLOT)
      assert.match(String(spy.lines[0]!.obj.msg), COPY_RE.loose_mount_unmounted,
        `msg 须是端上同一句话术；实测「${spy.lines[0]!.obj.msg}」`)
    } finally {
      spy.restore()
    }
  })

  test('反例：合法提交不多记一行（「低噪声」口径＝成功路径零留痕）', async () => {
    const spy = installWarnSpy()
    try {
      const { thrown, payload } = await callSubmit({
        team_id: teamId, slot: SLOT, ref_type: 'shift_handover', ref_id: 9974,
        content: { note: '交接正常' },
      }, ownerId)

      assert.equal(thrown, null, `合法提交不得抛错；实测 ${JSON.stringify(thrown)}`)
      assert.equal(payload?.code, 0, `须真走完成功腿；实测 ${JSON.stringify(payload)}`)
      assert.equal(spy.lines.length, 0,
        `合法提交禁产生任何 warn（写成成功也记＝把 L46 的敞口换成淹日志）；实测 ${JSON.stringify(spy.lines)}`)

      const rows = await FormSubmissions.query()
        .where('team_id', teamId)
        .where('slot', SLOT)
        .where('ref_id', 9974)
      assert.equal(rows.length, 1, `反例必须是「真落库」而非静默失败；实测 ${rows.length} 行`)
      assert.ok(rows[0]!.content.includes('交接正常'))
    } finally {
      spy.restore()
    }
  })
})
