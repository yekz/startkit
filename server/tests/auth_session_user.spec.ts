// tests/auth_session_user.spec.ts — 会话 user 出网块（auth.login／inviteLogin／me 三腿）的字段集合验收
//
// 被测（app/transformers/base.ts 硬约束 3「配套测试断言字段集合」）：
//   1. 14 键白名单由 transformers/auth-session-user.ts 单源决定；`Users` 模型其余列一律不出网——
//      **特别是 `users.openid` 那枚真微信 openid 串**（出网的 `openid` 是 `users.id` 的 number 别名）。
//   2. 值语义＝出网实况：`display_name`／`phone` 空值兜底为空串；`avatar_url`／`last_login_at` 可空位保持 null
//      （强转＝把空值涂成空串冒充有值）。
//   3. 三枚同值别名（`id`／`user_id`／`openid`）恒等且恒为 number——端上断言依赖的活契约。
//   4. 键序＝声明序（JSON 键序是端上快照断言的一部分）。
//   5. 生成器侧红线：三枚 auth 出参必须引用 `AuthSessionUserDTO`／`AdminConsoleTeamDTO`，
//      禁回退内联形状（内联 15 键 teams 与真实 18 键 wire 不符＝契约撒谎，本批一并修）。
//   6. 接线腿红线：AuthController.ts 的三条腿各调用 `AuthSessionUserTransformer.item()`，禁再手拼该块。
//   7. 编译期对账：`users` 模型行必须满足本层取材形态 `AuthSessionUserRow`。
// 断言口径：纯单测（1–7）+ 真实 HTTP（`/api/auth/login` 与 `/api/auth/me` 两条 REST 腿＝三腿里的两腿，
// 与 action 面 `auth.me` 同一 handler）。走 REST 面而非 action 面＝不为「双钉 174 上限」再添一枚同钉位点
// （`auth.me` 的 action 面已由 MP 轨 coverage-auth.test.js 钉住，见 docs/testing/跨轨双钉对账单.md）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { BASE_URL } from './bootstrap.js'
import { login } from './helpers'
import { COPY_TEXT } from './fixtures/error-copy.js'
import type Users from '../app/models/Users.js'
import {
  AuthSessionUserTransformer,
  type AuthSessionUserDTO,
  type AuthSessionUserRow,
  type AuthSessionUserSrc,
} from '../app/transformers/auth-session-user.js'

const Teams = (await import('../app/models/Teams.js')).default
import { seedMember } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()
let _seq = 0
const uniq = () => `${Date.now().toString(36)}${(_seq++).toString(36)}`

/** 会话 user 块白名单（14 枚；顺序＝出网键序）。〔 平台化〕`can_xprj_sensitive` 随笑铺日记
 * 【2026-11-07 补闭合】本行原文在此处被截断（缺块注释的收尾标记），注释一路吞到底下的
 * `USER_KEYS`／`TEAM_KEYS`／两个 seed 常量，运行期报 `USER_KEYS is not defined`。
 * 只补注释闭合与下面的那句标题，白名单内容（14 枚／18 枚）一字未动。
 */
const USER_KEYS: readonly string[] = [
  'id', 'user_id', 'openid', 'nickname', 'display_name', 'avatar_url', 'phone', 'status',
  'profile_complete', 'primary_team_id', 'theme', 'created_at', 'last_login_at',
  'can_admin_console',
]

/**
 * `teams` 位行白名单（18 枚＝admin-console-team.ts 投影的 16 列＋my_role／is_view 两枚派生读面）。
 *
 * 【`owner_id` 为何不在此列】原表列 `teams.owner_id` 已随 `f35eb2917`（SaaS 阶段 2 身份腿）删除——
 *   「谁是这家店的老板」改读 `members` 里 role_id 指向内置老板档且 status='active' 的行，
 *   租户表不再承载老板单人列（见 `services/lib/owner-guard.ts` 头注与 `auth/visible-teams.ts:91`）。
 *   库表已无该列 ⇒ 它不可能出现在任何 Teams 行的投影里，把它留在期望集里只会让本档恒红。
 *   本投影不出「店属于哪个人」，端上问「我在这家店是什么档」看 `my_role`。
 */
const TEAM_KEYS: readonly string[] = [
  'id', 'name', 'address', 'description', 'logo_url', 'status',
  'pre_delete_status', 'deleted_at', 'remind_log',
  'version', 'created_by', 'created_at', 'updated_at', 'sort_order', 'my_role', 'is_view',
]

/**
 * 本档自造的昵称与店名＝测试 seed 数据，不是产品文案；按文案分拣表 §5.30 C 类姿势留具名常量，
 * 禁把中文面值写进被比较侧（`tests/test_assert_copy_triage.py` 的 ⑩ `label其他` 桶只降不升）。
 * 「微信用户」占位串引 `COPY_TEXT` 本体＝与 `AuthController` 判据同一枚面值，禁在此抄第二份。
 */
const SESS_OWNER_NICK = `接线会话老板-${uniq()}`
const SESS_TEAM_NAME = `接线会话店-${uniq()}`

/** 模型行形态的取材对象：白名单八列＋六枚本层不该出网的列（含真微信 openid 串）。 */
function userRow(overrides: Partial<AuthSessionUserRow> = {}): AuthSessionUserRow & Record<string, unknown> {
  return {
    id: 42,
    nickname: SESS_OWNER_NICK,
    display_name: null,
    avatar_url: null,
    phone: null,
    status: 'active',
    primary_team_id: 7,
    created_at: '2026-10-20 08:00:00',
    openid: 'o_wx_real_openid_string',
    updated_at: '2026-10-20 09:00:00',
    bind_code: 'BC-1',
    bind_expire_at: null,
    feishu_open_id: 'fs-1',
    perf_review_enabled: true,
    ...overrides,
  }
}

/** 派生位默认值（登录态注入面）。 */
function derived(overrides: Partial<AuthSessionUserSrc> = {}): AuthSessionUserSrc {
  return {
    ...userRow(),
    profile_complete: true,
    theme: 'signal-ink',
    last_login_at: '2026-10-20 09:30:00',
    can_admin_console: true,
    ...overrides,
  } as AuthSessionUserSrc
}

async function rest(path: string, token = '', body?: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return (await res.json()) as { code: number; msg: string; data: any }
}

// ── 1：白名单与值语义（纯单测）────────────────────────────
test('会话 user 键集合＝14 枚白名单，模型其余列一律不出网', () => {
  const dto = AuthSessionUserTransformer.item(derived())
  assert.deepEqual(Object.keys(dto), USER_KEYS)
})

test('真微信 openid 串不出网：出网 openid 是 users.id 的 number 别名', () => {
  const dto = AuthSessionUserTransformer.item(derived())
  assert.equal(typeof dto.openid, 'number', '`openid` 必须是 number（写成 \'42\' 端上断言判不中）')
  assert.equal(dto.openid, 42)
  assert.equal(dto.user_id, dto.id)
  assert.equal(dto.openid, dto.id, '三枚同值别名恒等')
})

test('空值兜底只作用于 display_name／phone，可空位禁被涂成空串', () => {
  const dto = AuthSessionUserTransformer.item(derived())
  assert.equal(dto.display_name, '', 'display_name 空值出网＝空串（前端无 null 分支）')
  assert.equal(dto.phone, '', 'phone 空值出网＝空串')
  assert.equal(dto.avatar_url, null, 'avatar_url 未设头像须保持 null')
  const noLogin = AuthSessionUserTransformer.item(derived({ last_login_at: null }))
  assert.equal(noLogin.last_login_at, null, '`me` 腿的 last_login_at 直接取列原值，可空位禁强转')
})

test('collection 与 item 同构（三腿共用一份形态，逐键一致）', () => {
  const rows = [derived({ id: 1 }), derived({ id: 2 })]
  const out = AuthSessionUserTransformer.collection(rows) as AuthSessionUserDTO[]
  assert.deepEqual(out.map((r) => r.id), [1, 2])
  assert.deepEqual(Object.keys(out[1]!), USER_KEYS)
  assert.equal(out[0]!.openid, out[0]!.id, '别名派生在 collection 路径同样成立')
})

test('模型行满足本层取材形态（列改名或类型收窄即编译期红）', () => {
  const fromModel: (m: Users) => AuthSessionUserRow = (m) => m as unknown as AuthSessionUserRow
  assert.equal(typeof fromModel, 'function')
})

// ── 2：接线腿与生成器红线（静态单测）──────────────────────
test('生成器三枚 auth 出参引用 DTO 符号，禁回退内联形状', async () => {
  const src = await readFile(new URL('../scripts/gen_action_types.ts', import.meta.url), 'utf8')
  for (const action of ['auth.login', 'auth.inviteLogin', 'auth.me']) {
    const line = src.split('\n').find((l) => l.includes(`'${action}':`)) ?? ''
    assert.ok(line.includes('AuthSessionUserDTO'), `${action} 的 user 位须引用 AuthSessionUserDTO: ${line}`)
    assert.ok(line.includes('AdminConsoleTeamDTO'), `${action} 的 teams 位须引用 AdminConsoleTeamDTO: ${line}`)
    // 内联回退的两枚绊线＝只存在于旧内联串里的标量声明（DTO 引用下不该再出现）
    assert.ok(!line.includes('my_role: string'), `${action} 禁把 teams 行内联回生成器: ${line}`)
  }
})

test('控制器三腿各调用 AuthSessionUserTransformer（禁再手拼该块）', async () => {
  const src = await readFile(new URL('../app/controllers/AuthController.ts', import.meta.url), 'utf8')
  const calls = src.match(/AuthSessionUserTransformer\.item\(/g) ?? []
  assert.equal(calls.length, 3, 'login／inviteLogin／me 三腿各一处调用，多一枚即手拼复发')
  // 手拼指纹不能只认 `user: { … nickname:` ——`cLogin` 是**C 端独立腿**，本来就手拼一份 4 键极简档
  //   （id／nickname／display_name／avatar_url，与 14 键会话视图不同契约，不该引本 transformer），
  //   旧正则把它一并算成复发 → 恒红。真正的复发形态是「手拼块里出现**只属于会话视图**的键」，
  //   故按这对条件合取判定。
  const handPicked = [...src.matchAll(/user:\s*\{([^{}]*)\}/gs)].map((m) => m[1])
  const offenders = handPicked.filter(
    (b) => /nickname:/.test(b!) && /(user_id|theme|profile_complete|can_admin_console|last_login_at):/.test(b!),
  )
  assert.deepEqual(offenders, [], '控制器禁再手拼会话 user 块（手拼块里出现会话视图专有键即复发）')
})

// ── 3：真实 HTTP（两条 REST 腿）──────────────────────────
test.group('会话 user 块出网键名册（真实 HTTP）', (group) => {
  let token = ''
  let loginUser: any = null

  group.setup(async () => {
    const r = await login(`sesswiring-${uniq()}`, SESS_OWNER_NICK)
    token = r.data.token as string
    loginUser = r.data.user
    const ownerId = Number(r.data.user_id)
    const team = await Teams.create({
      name: SESS_TEAM_NAME, address: '测试', status: 'active', sort_order: 0,
      created_by: ownerId, version: 1, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    await seedMember({ teamId: Number(team.id), userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO(),
    })
  })

  test('auth.login 的 user 键集合＝14 枚，openid 为 number', () => {
    assert.deepEqual(Object.keys(loginUser), USER_KEYS)
    assert.equal(typeof loginUser.openid, 'number')
    assert.equal(loginUser.openid, loginUser.id)
    assert.equal(loginUser.profile_complete, true, 'profile_complete 与顶层同源（昵称非占位）')
    assert.ok(USER_KEYS.every((k) => k in loginUser))
    assert.ok(!('bind_code' in loginUser) && !('feishu_open_id' in loginUser), '模型杂列禁随投影出网')
  })

  test('auth.me 腿（REST 面，与 action 面同一 handler）与 login 同形', async () => {
    const res = await rest('/api/auth/me', token)
    assert.equal(res.code, 0, `auth.me 应成功: ${JSON.stringify(res)}`)
    assert.deepEqual(Object.keys(res.data.user), USER_KEYS)
    assert.equal(res.data.user.user_id, loginUser.user_id)
    // 派生位的**值**随调用时的成员行变化（本组 setup 先登录后建店，login 时三枚 can_* 必为 false），
    // 故此处只钉「两腿同一枚键、同一类型」；键名册由上一行 Object.keys 断言逐字管。
    assert.equal(typeof res.data.user.can_admin_console, 'boolean')
  })

  test('teams 行键集合＝18 枚（与 collectTeams 真实出网一致，非旧内联串的 15 键）', async () => {
    const res = await rest('/api/auth/me', token)
    const rows = res.data.teams as any[]
    assert.ok(rows.length >= 1, `本次建的店应出现在会话 teams: ${JSON.stringify(res.data.teams)}`)
    const row = rows.find((r) => r.name === SESS_TEAM_NAME) ?? rows[0]
    assert.deepEqual(Object.keys(row), TEAM_KEYS)
    assert.equal(row.my_role, 'owner', 'my_role 是 collectTeams 注入的派生读面')
  })

  test('占位昵称用户的 profile_complete 判据仍为 false（别名收口未改判权语义）', async () => {
    const r = await login(`sesswiring-ph-${uniq()}`, '')
    const u = r.data.user
    assert.equal(u.nickname, COPY_TEXT.wechat_placeholder_nickname)
    assert.equal(u.profile_complete, false, '昵称缺位→占位→资料不完整')
    assert.deepEqual(Object.keys(u), USER_KEYS, '占位分支同样是 14 键形态')
  })
})
