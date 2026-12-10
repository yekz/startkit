// tests/gen_action_types_in_guard.spec.ts — 契约生成器「入参键集退化」闸的三态自证（批 L-12，「乙 本批顺手修生成器」）
//
//   的 `dates` 若写成 `vine.array(vine.string()).required()`，`gen_action_types.ts` 取
//   `VineObject.typeArguments[1]` → `typeToString` 会落穿到底层约束，产出
//   `{ [x: string]: any; }` 并被原样写进 `packages/common/action-contract.d.ts`。
// 危害不是「类型不好看」，是**闸门无声变空壳**：
//   `tools/survey_contract_in_blast.js::objectLiteralTypeKeys()`（:86-114）把顶层 `[k: string]:`
//   记成 note=`index-signature`，`legalKeysOf()`（:468-476）取不到该 action 的合法键集，
//   越键检查在 :570 走 `keys-unknown` continue —— 于是「改校验器 → 重生成产物 → 重钉基线」
//   三步全绿，而 `tests/caller_key_excess_baseline.json` 里该 action 的越键条目已静默消失，
//   等价于把越键闸门口径一次撑大。本档把当时靠人工比对基线才抓出的洞固化成机器闸。
// 判据本体在 `server/scripts/lib/in_type_guard.ts`（单源），本档只做闸口自证：
//   退化必红／正常态不误伤／未绑定 schema 的存量不执法（那是待办 #23「剥 in 基底」的范围）。
// 纯单元测试，零 DB / 零 HTTP。写法照同目录 schedule_rule_transformer.spec.ts。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  FALLBACK_IN_TYPE,
  findDegenerateInTypes,
  isDegenerateInType,
} from '../scripts/lib/in_type_guard.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CONTRACT_DTS = path.resolve(__dirname, '../../packages/common/action-contract.d.ts')
const GENERATOR = path.resolve(__dirname, '../scripts/gen_action_types.ts')

test.group('契约生成器 入参键集退化闸', () => {
  // ── ① 退化必红 ──
  test('顶层索引签名 ⇒ 判退化（本批实证的那枚雷）', () => {
    assert.ok(isDegenerateInType('{ [x: string]: any; }'))
    assert.ok(isDegenerateInType('{ [key: string]: unknown; team_id: number; }'),
      '混合形态（索引签名＋具名键）同样不可静态判定键集')
    assert.ok(isDegenerateInType('{ [k: number]: string; }'))
  })

  test('取不到类型时的兜底文本 ⇒ 判退化', () => {
    assert.ok(isDegenerateInType(FALLBACK_IN_TYPE))
    assert.ok(isDegenerateInType('any'))
    assert.ok(isDegenerateInType('Record<string, unknown>'))
  })

  test('union／intersection 的任一顶层成员退化 ⇒ 判退化', () => {
    assert.ok(isDegenerateInType('{ team_id: number; } | { [x: string]: any; }'))
    assert.ok(isDegenerateInType('{ page?: number; } & Record<string, unknown>'))
  })

  test('多行／缩进原文（typeToString 未压平的形式）同样判退化', () => {
    assert.ok(isDegenerateInType('{\n    [x: string]: any;\n    team_id: number;\n}'))
  })

  // ── ② 正常态不误伤 ──
  test('具名键对象／嵌套索引签名／带标签元组 ⇒ 不判退化', () => {
    assert.ok(!isDegenerateInType('{ team_id: number; dates?: string[]; }'))
    // 嵌套：外层键集仍可判定，survey 侧只在 depth==0 记 index-signature
    assert.ok(!isDegenerateInType('{ meta: { [x: string]: number; }; team_id: number; }'))
    assert.ok(!isDegenerateInType('{ range: [first: string, last: string]; }'),
      '带标签元组成员的 `[first:` 不是索引签名，误判＝闸门拦住合法 schema')
    assert.ok(!isDegenerateInType('{ a: Array<{ b: string }>; }'))
    assert.ok(!isDegenerateInType(undefined), '类型文本缺失＝不是退化（由调用方决定是否登记）')
  })

  // 在册裸基底名册＝「无 validator 绑定、`in` 落兜底基底」那一批 action（＝片 2 甲档的欠账面，逐枚补 validator schema 后须同批从本名册摘掉）。
  // ⚠️ 本名册是**欠账台账**、不是豁免清单：双向钉＝现查多一枚（新落裸基底）红、少一枚（补了 schema 出册）也红，
  //   并同钉「名册不许被清空」（那等于把欠账账面抹掉，本判据失去对照物）。
  // 口径根据＝本文件头注那句「未绑定 schema 的存量不执法」＋生成器侧同源调用
  //   `server/scripts/gen_action_types.ts:1669` 的 `findDegenerateInTypes(typeMap, Object.keys(bindings))`
  //   ＝执法面恒等于「有 validator 绑定」那批，未绑定那批由本名册逐枚认领、不许静默跳过。
  // ⚠️ 为什么现在才露出真值（批 L-32 现查）＝批 L-30 片 2乙 把 `in` 从公共基底剥成逐条显式落笔后，这 75 枚第一次
  //   以 `in: Record<string, unknown>` 出现在产物里；旧整档扫靠「没有 `in:` 段 ⇒ 扫不到」蒙绿，剥基底后那条隐式豁免消失，
  const BARE_IN_BASELINE: string[] = [
    //  store → team 全仓改名：契约里 team.updatePerfReview 的 in 是
    // Record<string, unknown>，随 action 改名落为裸基底，按真值登记欠账 +1（禁上调上限消化）。
    'team.updatePerfReview',
    'admin.backupList',
    'admin.checkLoginQr',
    'admin.configDelete',
    'admin.configList',
    'admin.configUpdate',
    'admin.errorLogList',
    'admin.exportAll',
    'admin.importData',
    'admin.loginQr',
    'admin.seedPresetTemplates',
    'admin.userList',
    'ai.ask',
    'ai.conversationDelete',
    'ai.conversationDetail',
    'ai.conversationList',
    'auth.confirmLoginQr',
    'auth.inviteLogin',
    'auth.setTheme',
    'notification.conversations',
    'notification.list',
    'notification.read',
    'notification.unread_count',
    'notification.wechat_auth',
    'notification.wechat_subscription.report',
    'notify_channel.testSend',
    'notify_point.list',
    'notify_point.save',
    'notify_record.list',
    'userRole.byUser',
    'userRole.grant',
    'userRole.revoke',
    //   `member.list`（成员读侧保留腿）本轮现查为裸基底 ⇒ 入册。
    'member.list',
  ]

  test('真实产物现查：绑定面零退化＋未绑定面恰等于在册裸基底名册', () => {
    // 现读磁盘上的 action-contract.d.ts，逐条 action 的 `in` 段过判据，按「有没有 validator 绑定」分两面：
    //   ① 绑定面（行尾带 `// schema: <file>.<schema>` 溯源注）＝闸门执法面，任何非具名键对象形态（顶层索引签名／
    //      兜底基底）一律判红——本条绿的意义＝今天没有已落库的退化形态，一旦有人把雷再落进去，本条先红；
    //   ② 未绑定面＝片 2 甲档欠账，逐枚只许落 `FALLBACK_IN_TYPE` 那一枚文本，且必须被 BARE_IN_BASELINE 认领。
    const src = fs.readFileSync(CONTRACT_DTS, 'utf-8')
    const bad: string[] = []
    const bare: string[] = []
    const unpaired: string[] = []
    let scanned = 0
    let boundCount = 0
    for (const m of src.matchAll(/^\s*'([^']+)': ActionContractEntry & \{(.*)$/gm)) {
      const action = m[1]
      // 生成器 emit 顺序恒为 `in` 前 `out` 后（:1201-1207），故只有 override 块**以 `in:` 起头**
      // 才是入参声明。用 indexOf('in:') 会撞/out 里名为 `in` 的属性（ai.ask 的 out 就有：
      const rest = m[2]!.trimStart()
      if (!rest.startsWith('in:')) continue
      scanned++
      // 绑定判定只认行尾溯源注（生成器写 bindings 命中时才落这段），与 ① 的执法面同源
      const bound = /\/\/\s*schema:/.test(m[0])
      if (bound) boundCount++
      let j = 'in:'.length
      while (/\s/.test(rest[j]!)) j++
      if (rest[j] !== '{') {
        // 非对象字面量形态：绑定面直接判红；未绑定面只认兜底基底那一枚文本，其余形态（如 `{ [x: string]: any }`
        // 之外的新退化形）即便未绑定也判红＝欠账名册不替「形状变坏」背书
        const seg = rest.slice(j).split(';')[0]!.trim()
        if (bound || seg !== FALLBACK_IN_TYPE) {
          bad.push(`${action}${bound ? '' : '（未绑定却非兜底基底）'} => ${seg.slice(0, 60)}`)
        } else {
          bare.push(action!)
        }
        continue
      }
      let depth = 0
      let end = -1
      for (let i = j; i < rest.length; i++) {
        if (rest[i] === '{') depth++
        else if (rest[i] === '}') {
          depth--
          if (depth === 0) { end = i; break }
        }
      }
      if (!(end > j)) unpaired.push(action!) // 累积，不就地条件断言（见下方恒执行护栏）
      const body = rest.slice(j, end + 1)
      if (bound && isDegenerateInType(body)) bad.push(`${action} => ${body.slice(0, 80)}`)
      if (!bound && isDegenerateInType(body)) bare.push(action!) // 具名键形却整体判退化（索引签名）＝同属欠账面待比对
    }
    assert.ok(scanned > 110, `现查只扫到 ${scanned} 条 in 声明——取段口径失守，本条会恒绿变空壳`)
    // 「花括号配对」这条主张改为循环外恒执行断言：原先写在循环体里的 `assert.ok(end > j, …)`
    // 属 R7 甲口径的无护栏条件断言（循环体一次不跑也照样绿），本仓棘轮
    // `scripts/check-japa-assert-shape.js` 于批 L-12 落码后当场拦到（现查）。
    // 「甲：给对端 spec 补护栏」就地加强——基线文件与判据本体一字未动。
    assert.deepEqual(unpaired, [], `产物里 in 段花括号未配对的 action（解析面本身失守）：${unpaired.join(', ')}`)
    assert.deepEqual(bad, [], `产物绑定面存在键集不可静态判定的 in（执法面）：\n${bad.join('\n')}`)
    assert.deepEqual(bare.slice().sort(), BARE_IN_BASELINE.slice().sort(), (
      `未绑定面的裸基底与在册名册不符（现查 ${bare.length} 枚／名册 ${BARE_IN_BASELINE.length} 枚）：\n` +
      `  新落裸基底（须补 validator schema，或按片 2 甲档另立项）：${bare.filter((x) => !BARE_IN_BASELINE.includes(x)).join(', ') || '无'}\n` +
      `  已出册（补完 schema 就把该枚从本名册摘掉，禁留着当豁免）：${BARE_IN_BASELINE.filter((x) => !bare.includes(x)).join(', ') || '无'}\n` +
      `两面同源自证：绑定 ${boundCount} ＋ 未绑定 ${bare.length} ＝ 现查 ${scanned}`)
    )
    assert.ok(BARE_IN_BASELINE.length > 0, '裸基底名册被清空＝片 2 甲档欠账账面消失，本判据失去对照物')
    assert.equal(boundCount + bare.filter((x) => BARE_IN_BASELINE.includes(x)).length, scanned, (
      '两面加和 ≠ 现查条数＝扫描面有既不算绑定、也不算在册裸基底的漏网条目（判据被绕过）'))
  })

  // ── ③ 作用域：只对已绑定 validator schema 的 action 执法 ──
  test('boundActions 限定生效面：未绑定者即使退化也不列（防历史存量把闸门常红）', () => {
    const typeMap = {
      'a.bound': '{ [x: string]: any; }',
      'a.unbound': '{ [x: string]: any; }',
      'a.ok': '{ team_id: number; }',
    }
    assert.deepEqual(findDegenerateInTypes(typeMap, ['a.bound', 'a.ok']), ['a.bound'])
    // 缺省（不传 boundActions）＝全量扫，供守卫自证用
    assert.deepEqual(findDegenerateInTypes(typeMap), ['a.bound', 'a.unbound'])
  })

  test('退化清单升序＋只列 action 名（报错文本由生成器侧拼装）', () => {
    const got = findDegenerateInTypes({
      'z.one': '{ [x: string]: any; }',
      'a.two': FALLBACK_IN_TYPE,
      'm.three': '{ team_id: number; }',
    })
    assert.deepEqual(got, ['a.two', 'z.one'])
  })

  // ── ④ 判据真接线：不许做成孤岛 ──
  test('生成器确实调用该闸（判据不是无消费者的库文件）', () => {
    const src = fs.readFileSync(GENERATOR, 'utf-8')
    assert.ok(src.includes('findDegenerateInTypes'), 'gen_action_types.ts 未调用退化闸＝守卫空转')
    const callAt = src.indexOf('findDegenerateInTypes(typeMap')
    const writeAt = src.indexOf('fs.writeFileSync(OUT_FILE')
    assert.ok(callAt > 0 && writeAt > 0 && callAt < writeAt,
      '退化闸必须在写产物之前拦（写盘后再 exit 已污染工作树）')
  })
})
