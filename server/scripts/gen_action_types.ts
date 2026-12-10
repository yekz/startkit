// server/scripts/gen_action_types.ts — Phase 2 入参精确类型化
// 在 server 目录运行：node --import tsx scripts/gen_action_types.ts
// 原理：加载所有 validator _ACTIONS 映射 → TS compiler typeChecker → typeToString → 纯 TS interface

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
// 入参键集退化闸（判据与为何在此执法见该档头注）：schema 写法一变、typeToString 落穿底层，
// 产物里的 `in` 会变成 `{ [x: string]: any }`——越键闸随即对该 action 静默放行。生成前拦停。
import { FALLBACK_IN_TYPE, findDegenerateInTypes } from './lib/in_type_guard.js'
// R5 按成员剪枝（「甲」，待办 行50 子项①）：未解析名册／内置类型判据与
// 剪枝本体见该档头注——坏成员摘掉、好成员留 out，不再整段弃投。
import { BUILTIN_TYPES, hasUnresolvedRefs, pruneUnresolvedMembers } from './lib/out_member_prune.js'

//  修复：new URL(import.meta.url).pathname 会把中文路径 URL 编码成
// %E6%98%8E%E5%A4%A9%E8%A6%8B，后续 readFileSync 对编码路径 ENOENT（orchestrator --all 的
// action_contract 段必经此坑）。改用 node:url 的 fileURLToPath（自动解码，正确处理中文路径）。
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..', '..')
const SERVER = path.resolve(ROOT, 'server')
const VAL_DIR = path.resolve(SERVER, 'app', 'validators')
const TRANSFORMER_DIR = path.resolve(SERVER, 'app', 'transformers')
const CONTROLLER_DIR = path.resolve(SERVER, 'app', 'controllers')
const PKG_COMMON_DEFAULT = path.resolve(ROOT, 'packages', 'common')
const API_REGISTRY = path.resolve(SERVER, 'app', 'api', 'registry.ts')

// 内容漂移闸通道：`--out-dir <目录>` 把两份产物改写到指定目录，工作树零副作用（守卫在临时目录
// 重生成后与磁盘件逐字节比对）。缺省仍落 `packages/common`，并连带写 out 待补清单；
// 走 `--out-dir` 时不写该清单——它带 `new Date()` 时间戳，本就不是可比对的内容面。
// 未知参数一律 fail-closed：判错口径若静默回落缺省路径，漂移闸会拿到假的「一致」。
const _argv = process.argv.slice(2)
const _outDirIdx = _argv.indexOf('--out-dir')
const OUT_DIR: string | null = _outDirIdx >= 0 ? path.resolve(_argv[_outDirIdx + 1] || '.') : null
for (const _a of _argv) {
  if (_a === '--out-dir' || (_outDirIdx >= 0 && _argv[_outDirIdx + 1] === _a)) continue
  console.error(`[gen_action_types] 未知参数：${_a}（仅支持 --out-dir <目录>）`)
  process.exit(2)
}
const OUT_BASE = OUT_DIR ?? PKG_COMMON_DEFAULT
const OUT_FILE = path.resolve(OUT_BASE, 'action-contract.d.ts')
const OUT_DTOS_FILE = path.resolve(OUT_BASE, 'dtos.d.ts')

// P0自动推导 out 的开关：false 时保持旧行为（仅 EXACT_OUT_TYPES 手工表）；
// true 时叠加「controller response.json(...) 实参」自动推导 + 收敛规则 + 待补清单。
const ENABLE_AUTO_OUT = true
// 待补清单输出文件（P0 产物：out 推导质量不足的 action，供 P1 补 transformer 用）
const TODO_LIST_FILE = path.resolve(ROOT, 'server', 'scripts', 'tmp', 'contract-todo.md')

// ---- Step 1: 从 api/registry.ts ACTION_META 拿所有 action ----
function parseActionMeta(): Set<string> {
  const content = fs.readFileSync(API_REGISTRY, 'utf-8')
  const actions = new Set<string>()
  const m = content.match(/const ACTION_META[\s\S]*?\{([\s\S]*?)\n\}/)
  if (m) {
    for (const am of (m[1] ?? '').matchAll(/'([^']+)'\s*:\s*\{/g)) {
      actions.add(am[1] ?? '')
    }
  }
  return actions
}

// ---- Step 2: 动态 import 所有 _ACTIONS 绑定 ----
// 扫描 validator 文件，找到所有 *_ACTIONS export，收集 { action: schemaVarName }
function parseActionBindings(): Record<string, { file: string; schema: string }> {
  const bindings: Record<string, { file: string; schema: string }> = {}
  const files = fs.readdirSync(VAL_DIR).filter(f => f.endsWith('.ts') && f !== 'validate.ts')
  
  for (const f of files) {
    const content = fs.readFileSync(path.join(VAL_DIR, f), 'utf-8')
    // 找 _ACTIONS 常量块
    for (const cm of content.matchAll(/export const (\w+_ACTIONS)\s*=\s*\{([^}]+)\}/g)) {
      for (const am of (cm[2] ?? '').matchAll(/'([^']+)'\s*:\s*(\w+)/g)) {
        bindings[am[1] ?? ''] = { file: f, schema: am[2] ?? '' }
      }
    }
  }
  return bindings
}

// ---- Step 3: 用 TS compiler API 提取类型 ----
function extractTypeStrings(bindings: Record<string, { file: string; schema: string }>): Record<string, string> {
  const typeMap: Record<string, string> = {}
  
  // 创建包含所有 validator 文件的 Program
  const validatorFiles = Object.values(bindings).map(b => path.join(VAL_DIR, b.file))
  const uniqueFiles = [...new Set(validatorFiles)]
  
  const program = ts.createProgram({
    rootNames: uniqueFiles,
    options: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      esModuleInterop: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
    },
  })
  
  const checker = program.getTypeChecker()
  
  for (const [action, { file, schema }] of Object.entries(bindings)) {
    const filePath = path.join(VAL_DIR, file)
    const sourceFile = program.getSourceFile(filePath)
    if (!sourceFile) {
      console.warn(`⚠️  找不到 sourceFile: ${filePath}`)
      continue
    }
    
    // 找 schema 变量声明
    let schemaType: ts.Type | undefined
    ts.forEachChild(sourceFile, function visit(node) {
      if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === schema && decl.initializer) {
            schemaType = checker.getTypeAtLocation(decl.initializer)
            return
          }
        }
      }
      if (!schemaType) ts.forEachChild(node, visit)
    })
    
    if (!schemaType) {
      console.warn(`⚠️  ${action}: 找不到 schema ${schema} in ${file}`)
      continue
    }
    
    // 提取输入类型：从 Vine schema 的 typeArguments 取第 2 个（Input 泛型参数）
    let inputType: ts.Type | undefined
    
    // Vine schema 实例的类型通常是 VineObject<Props, Input, Output, CamelInput>
    // 或者直接是一个 branded type alias，其 target 有 typeArguments
    const typeArgs = (schemaType as any).typeArguments as ts.Type[] | undefined
    const targetArgs = (schemaType as any).target?.typeArguments as ts.Type[] | undefined
    
    if (typeArgs && typeArgs.length >= 2) {
      inputType = typeArgs[1]
    } else if (targetArgs && targetArgs.length >= 2) {
      inputType = targetArgs[1]
    }
    
    if (inputType) {
      // 展开 alias 到底层
      let resolved = inputType
      for (let i = 0; i < 10; i++) {
        const base = checker.getBaseConstraintOfType(resolved)
        if (!base || base === resolved) break
        resolved = base
      }
      // NoTruncation 必传：printer 对超宽 union 会截断为 `string | ... 1 more ... | boolean`，
      // 该省略语法在 .d.ts 中非法（tsc 全量 607 错，行号漂移连带 ratchet 误报，实证）
      typeMap[action] = checker.typeToString(resolved, undefined, ts.TypeFormatFlags.NoTruncation)
    } else {
      typeMap[action] = FALLBACK_IN_TYPE
    }
  }
  
  return typeMap
}

// ---- Step 5: 从 Transformer 提取 DTO interface（正则提取源码，比 typeToString 更完整） ----
function extractDtos(): Record<string, string> {
  const dtos: Record<string, string> = {}
  const files = fs.readdirSync(TRANSFORMER_DIR).filter(f => 
    f.endsWith('.ts') && !f.startsWith('base') && f !== 'index.ts'
  )
  
  for (const f of files) {
    const content = fs.readFileSync(path.join(TRANSFORMER_DIR, f), 'utf-8')
    // 匹配 `export interface Name [extends ...] {`：
    //  - 不再限定 `*DTO` 后缀：wire.ts 的 ApprovalCapabilityDTO/ApprovalKindConfigDTO 等
    //    类型别名也需进入 dtos.d.ts（消费端 import 后解析真实结构）。
    //  - 保留 `extends` 子句（如 BoxListItemDTO extends BoxRowDTO）：旧正则丢 extends 导致
    //    生成后 BoxListItemDTO 缺 id/team_id 等继承字段，前端取 box.id 报属性不存在。
    // 后用花括号配平找闭合——正则无法可靠处理内联对象类型字段（如
    // fields?: { label: string; value: string }[] | null，实测旧正则在
    // 第一个内联 } 处提前截断，产出语法损坏的 dtos.d.ts）。
    const re = /export interface (\w+(?:DTO)?)(\s+extends\s+[\w<>,\s]+)?\s*\{/g
    let m: RegExpExecArray | null
    while ((m = re.exec(content)) !== null) {
      const name = m[1] ?? ''
      const extendsClause = (m[2] ?? '').trim()
      let depth = 1
      let i = re.lastIndex
      const start = i
      while (i < content.length && depth > 0) {
        const ch = content[i]
        if (ch === '{') depth++
        else if (ch === '}') depth--
        i++
      }
      const body = content.slice(start, i - 1)
      const head = extendsClause ? `${name} ${extendsClause}` : name
      dtos[name] = `export interface ${head} {${body}}`
    }
  }
  
  return dtos
}

function generateDtosDts(dtos: Record<string, string>, serviceTypes: Record<string, string>): string {
  const lines: string[] = [
    '// ───────────────────────────────────────────────────────────────',
    '// dtos.d.ts — 自动生成，勿手动修改',
    '// Source: server/app/transformers/*.ts 的 XxxDTO interface',
    '// 　＋ 推导 out 引用到的 server/app/** 服务层类型闭包（收割器与 fail-closed 判据见',
    '//   server/scripts/gen_action_types.ts::harvestTypeClosure）',
    '// Generator: server/scripts/gen_action_types.ts',
    `// Toolchain: typescript ${ts.version}（产物随编译器版本渲染，跨版本重生成＝口径漂移；判据见 tests/test_action_contract_freshness.py 段 4）`,
    '// ⚠️ 纯 TS 类型，无外部依赖；Transformer 改了 DTO 重跑 generator 即同步',
    '// ───────────────────────────────────────────────────────────────',
    '',
  ]

  for (const [, def] of Object.entries(dtos).sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(def)
    lines.push('')
  }

  if (Object.keys(serviceTypes).length > 0) {
    lines.push('// ── 服务层类型闭包（按引用面收割，非 transformers 产出；名字与服务层声明逐字一致）──')
    lines.push('')
    for (const [, def] of Object.entries(serviceTypes).sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(def)
      lines.push('')
    }
  }

  return lines.join('\n')
}

// ---- 精确出参类型映射（Transformer → action）----
// ⚠️ 此表由 Step 3b 自动扫描 controller Transformer 调用 + 手动补全
// 扫描逻辑：ACTION_META → controller handler 函数体 → 搜 Transformer.Xxx 调用
// 手动补全：扫描无法推断返回结构（有的用 data.wrapper），需人写 out 类型
// 闸门：扫描到但未登记的 action 会 warning
// ⚠️ P1wire 核实铁律：此处 out 必须等于 controller/service **实际返回**，
//    不可写「理想 DTO 结构」——实测前版把 box.detail/task.stats/item.masterDetail 等
//    写成了猜的结构，与 wire 不符（契约撒谎比 unknown 更糟）。裸返模型全列 → 引用
//    wire.ts 的 XxxRowDTO（真实 serialize 形态含 version/deleted_at）。
const EXACT_OUT_TYPES: Record<string, string> = {
  // InvitationTransformer（2026-11-09 邀请链路恢复批落籍）
  'invitation.create': '{ invitation: InvitationDTO; reused: boolean }',
  'invitation.list': '{ invitations: InvitationDTO[] }',
  'invitation.revoke': '{ id: number; status: string; invitation: InvitationDTO }',
  'invitation.accept': '{ team_id: number; member_id: number; role: string; already_member: boolean }',
  // ApprovalCenterTransformer
  'approval.center': '{ items: ApprovalCenterItemDTO[]; counts: { todo: number; all: number; initiated: number }; is_admin: boolean }',
  // CategoryTransformer
  'category.list': 'CategoryDTO[]',
  'category.create': '{ category_id: number; category: CategoryDTO }',
  // ExpenseTransformer
  'expense.list': '{ expenses: ExpenseDTO[] }',
  // LocationTransformer
  // list（批⑧ 真修）：wire 实际出网＝信封 `{ list, tree:{roots,all} }`
  //   （LocationsController.list 两处 return 同形：空集分支回 `{ list: [], tree: { roots: [], all: [] } }`，
  //    正常分支回 `data:{ list, tree }`；旧登记值 `LocationDTO[]` 系与 team.list 同族的「手工 override 漏信封」）。
  //   `roots` 元素运行期还带递归 `children`（buildTree 注入），该层未在本契约面建模——
  //   零枚递归走 roots，故不为此手改生成产物 `dtos.d.ts`；将来确有递归消费者时，
  //   应在 `server/app/transformers/LocationTransformer.ts` 补 `LocationTreeNodeDTO` 再重生成 dtos。
  'location.list': '{ list: LocationDTO[]; tree: { roots: LocationDTO[]; all: LocationDTO[] } }',
  'location.create': '{ location_id: number; location: LocationDTO }',
  // PurposeTransformer
  // ④甲 收口落籍：`PurposesController` 的 list／create 两腿走
  //   `PurposeTransformer.collection/item`（buildTree 注入 roots/all 树形），推导面本已如实印出
  //   `PurposeDTO`／`PurposeTreeNodeDTO`，唯手工表漏登记 ⇒ 生成器 Step 3b 常报「有 DTO 未登记」。
  //   本两条按推导现值逐字登记（值不变、产物零漂移），专为消解该 warn 与 ④甲 棘轮那 1 面。
  'purpose.list': '{ tree: { roots: PurposeTreeNodeDTO[]; all: PurposeTreeNodeDTO[]; }; list: PurposeDTO[]; }',
  'purpose.create': '{ purpose_id: number; purpose: PurposeDTO; }',
  // RoleTransformer
  // list（批⑳ 真修）：wire 实际出网＝信封 `{ roles }`（`RolesController.list` 末行
  //   `json({ code, msg, data: { roles: rolesWithCount } })`，`unwrapData` 剥壳后仍是这层信封）；
  //   旧登记值 `RoleDTO[]`＝与 team.list/location.list 同族的「手工 override 漏信封」。
  //   消费侧一律读 `.roles`（`RoleView.vue:179`／`RegionView.vue:364`／`RegionDashboardView.vue:1059`／
  //   `TaskView.vue:1570` 四枚同形），从未按裸数组读，故本次订正零运行时改动。
  //   `grant_count` 由 controller 注入 model 临时属性后经 `RoleTransformer.collection` 落列，
  //   已在 `RoleDTO` 上登记为可选键。
  'role.list': '{ roles: RoleDTO[] }',
  'role.create': '{ role_id: number; role: RoleDTO }',
  // ShoppingTransformer
  'shopping.add': '{ shopping_id: number; entry: ShoppingDTO }',
  'shopping.list': '{ items: ShoppingDTO[]; total: number; page: number; page_size: number }',
  // `purpose_fallback`（静默落兜底「其他」= 'other'，显式选档／命中档案 = null）。
  // 该键的可空位现在推导面已能如实印出（`getProgram()` 以 `strict: false` ＋
  // `strictNullChecks: true` 取程序，见本文件），本条继续手工登记的唯一理由＝
  // 把「三态语义」钉在契约面上，controller 的 return 分支重写时不被静默改窄。
  'shopping.done': '{ shopping_id: number; item_id: number; purpose_fallback: "other" | null }',
  // ── report 域（手工登记：单店/全店两档出参，自动推导只会留最后一个 return 分支＝契约撒谎）──
  //   单店档（传 team_id）＝ { report: 全键（含 team_id/per_location/trend）, source }；
  //   全店档（不传）＝ { report: 跨店合并（**只并可精确求和的键**：无 team_id/per_location/trend，
  //   trend 含比率、per_location 属店内字典），source（可 'mixed'）, teams: 逐店计数 }。
  //   两档共用一个可选键形态：缺席的键标 ?，禁给空数组冒充「没有数据」。
  //  批 L-47（③ 未接线域收口第二片）：两档的 report 与逐店 teams[] 行各立 DTO，
  //   投影单源＝transformers/report.ts（缓存路＋live 路同过 ReportSummaryTransformer.item()，
  //   「两路出参同形」由注释升级为判据）。嵌套三枚数组（per_purpose／per_location／trend）的行内键
  'report.get': '{ report: ReportSummaryDTO; source: string; teams?: ReportTeamCountDTO[] }',
  // StockReasonTransformer
  'stock.reason.list': 'StockReasonDTO[]',
  'stock.reason.upsert': '{ reason_id: number; reason: StockReasonDTO }',
  // TeamTransformer
  'team.create': '{ team_id: number; team: TeamDTO }',
  // detail（批⑳ 真修）：wire 实际出网＝`{ team, member_count, item_count }`
  //   （`TeamsController.detail` 末行 `data:{ team: TeamTransformer.item(team,{my_role}), member_count, item_count }`，
  //    其上方注释逐字写明「契约对齐旧 team.js:396 → { team: {...team, my_role}, member_count, item_count }」）；
  //   旧登记值裸 `TeamDTO` 漏了整层信封 ⇒ 端上被迫写运行时垫片：
  //   MP `pages/team/edit.ts:8-10`／`pages/team/join.ts:13-15` 各有一份 `TeamDetailOut = out & { team: out }`、
  //   admin-web `TeamView.vue:596-611` 一份 `TeamDetailRow` 手抄，本批一并撤除（三处读面都是 `r.team`）。
  'team.detail': '{ team: TeamDTO; member_count: number; item_count: number }',
  // team.list 的 out **带信封**：实现 `TeamsController.list()` 出网 `data: { teams }`，
  // 消费面（MP 6 页 ＋ Japa）一律读 `.teams`，与同表 `'tag.list': '{ tags: TagDTO[] }'` 同形。
  'team.list': '{ teams: TeamDTO[] }',
  // TagTransformer
  'tag.list': '{ tags: TagDTO[] }',
  'tag.create': '{ tag_id: number; tag: TagDTO }',
  // UserRoleController（间接用 RoleTransformer）
  // byUser（批⑳ 真修）：wire 实际出网＝`{ grants: 授权行[] }`，旧登记值
  //   `{ roles: RoleDTO[] }` 整根键名都是错的（端上没有任何一处按 `.roles` 读，全按 `.grants`），
  //   系 M5「openid → 整型主键」迁移后 `user_role_teams` 行型换骨、手工表未跟。逐键据
  //   `UserRoleController.byUser`（L42-50 的 `urs.map`）与 canon `data.collections.yaml::user_role_teams`：
  //   `id/user_id/role_id` 整型（canon `nullable: false`）、`granted_by` 可空整型、
  //   `created_at/updated_at` 由模型 `normalizeDateTime` 落东八区字符串（非 DateTime 对象），
  //   `team_ids` 是 `JSON.parse(列值)` 的数组、元素型取唯一写口 `grant()`（L84-91 `map(id => Number(id))`）＝number；
  //   消费侧三处（`RegionDashboardView.vue`／`MemberView.vue`）原本各带手抄行型，本批改指契约型。
  'userRole.byUser': '{ grants: { id: number; user_id: number; role_id: number; team_ids: number[]; granted_by: number | null; created_at: string; updated_at: string; role: RoleDTO | null }[] }',
  // ── item 域（wire 核实 ；dropped_tags/truncated 补于 -17／批H）──
  // create: ItemService.createItem → toItemPayload（全列 + tags/photo_urls 数组化）
  //   dropped_tags = 本次被池过滤剔掉的池外词（入库仍只落池内，剔了哪些必须回传，禁静默丢）
  'item.create': '{ item_id: number; item: ItemsRowDTO; dropped_tags: string[] }',
  // detail: controller 返 Items serialize 全列 + 归零终态派生（deleted/zero_label）+ my_role
  //   + can_manage（R-P4：写闸现场实测的能力位，端上 fail-closed 藏编辑/操作/撤销入口）
  'item.detail': '{ item: ItemsDetailRowDTO; my_role: string; can_manage: boolean }',
  // list: controller 逐键枚举 Service 返回；truncated = tags 筛选分支拉候选撞 limit(5000) 安全上限
  //   行型（批⑧ 真修）＝`ItemListFullRowDTO`，非 `ItemsRowDTO`：
  //   另带三枚合批总量列 `batch_total`／`batch_mixed_unit`／`batch_qty_by_unit`（§二-3 混单位口径的界面读数源）。
  //   旧登记值少这三列 ⇒ 端上「合批总量」全在契约外手抄，且 `pages/transfer/create` 那句
  //   `.filter((it) => !it.deleted)` 因契约无键而恒真通过（该过滤的语义问题另计，本头不动行为）。
  'item.list': '{ items: ItemListFullRowDTO[]; total: number; page: number; page_size: number; truncated: boolean }',
  //   （自动推导会因 Lucid 模型名被 R2 降级，手工登记精确型）
  'item.export': '{ items: ItemsRowDTO[]; count: number; truncated: boolean; csv: string }',
  // logs: ItemService.listLogs → StockLog.toJSON() 全列（item_id/master_id/user_id 转 number）
  'item.logs': '{ logs: StockLogDTO[]; total: number; page: number; page_size: number }',
  // masterDetail: ItemService.masterDetail 手拼投影（master 简档 + rows 批次行 + 恒回在库/归零双计数）
  'item.masterDetail': '{ master: ItemMasterBriefDTO; rows: ItemMasterDetailRowDTO[]; stock_count: number; zero_count: number }',
  // masterList: ItemsController.masterList 手拼投影（分类下拉数据源，仅 id/name）
  'item.masterList': '{ masters: { id: number; name: string }[] }',
  //    首页用途分组数据源：顶层 purpose_* 只是「档案自带默认用途」，分组禁读）
  'item.summary': '{ masters: { master_id: number; name: string; purpose_id: number | null; purpose_name: string | null; purpose_sort: number; unit: string; master_photo_url: string; total_qty: number; qty_by_unit: { unit: string; qty: number }[]; mixed_unit: boolean; out_of_stock: boolean; hasLow: boolean; archived: boolean; teams: { team_id: number; team_name: string; qty: number; photo_count: number; batch_count: number; qty_by_unit: { unit: string; qty: number }[]; mixed_unit: boolean }[]; purposes: { purpose_id: number | null; purpose_name: string | null; purpose_sort: number; total_qty: number; qty_by_unit: { unit: string; qty: number }[]; mixed_unit: boolean; out_of_stock: boolean; teams: { team_id: number; team_name: string; qty: number; qty_by_unit: { unit: string; qty: number }[]; mixed_unit: boolean }[] }[] }[]; total: number; low_stock_count?: number; page: number; page_size: number }',
  // undo: ItemService.undoBooking → { undone: true, log: StockLog.toJSON() + undone=true }
  'item.undo': '{ undone: boolean; log: StockLogDTO }',
  // ── leave 域（wire 核实：list 走 LeaveTransformer 显式白名单＝12 列＋member_name/team_name 两枚
  //   可选注入位（list 出口不注入），commentAdd 返回 Comments model 全列）──
  'leave.list': '{ leaves: LeaveDTO[] }',
  'leave.commentAdd': '{ comment_id: number; comment: { id: number; team_id: number; module_type: string; module_id: number; user_id: number; content: string; images: string[]; reply_to: string | null; created_at: string } }',
  'leave.commentList': '{ comments: { id: number; team_id: number; module_type: string; module_id: number; user_id: number; content: string; images: string[]; reply_to: string | null; created_at: string; user_name: string }[] }',
  // ── expense 域（commentAdd 返回 Comments model 全列；detail 返回 ExpenseTransformer.item + tasks + form_content）──
  'expense.commentAdd': '{ comment_id: number; comment: { id: number; team_id: number; module_type: string; module_id: number; user_id: number; content: string; images: string[]; reply_to: string | null; created_at: string } }',
  'expense.detail': '{ expense: ExpenseDTO; tasks: { id: number; team_id: number; expense_id: number; node_id: number | null; node_name: string; approver_id: number | null; status: string; comment: string | null; review_at: string | null; transferred_to: number | null; kind: string | null; created_at: string | null; updated_at: string | null; approver_name: string }[]; form_content: Record<string, unknown> | null }',
  // ── auth 域（批 L-49·③ 接线：三腿的会话 user 块单源＝transformers/auth-session-user.ts AuthSessionUserDTO；
  //   teams 位单源＝transformers/admin-console-team.ts AdminConsoleTeamDTO（collectTeams 实际产出 22 键，
  //   此处原内联串只抄了 15 键＝契约撒谎，换引用后一并修正）。
  //   DTO 里已声明。三腿其余顶层键（token/is_new/has_team/…）非投影面，仍按 wire 内联。──
  'auth.login': '{ token: string; user_id: number; openid: number; is_new: boolean; profile_complete: boolean; has_team: boolean; authorized: boolean; primary_team_id: number | null; theme: string; teams: AdminConsoleTeamDTO[]; user: AuthSessionUserDTO }',
  'auth.inviteLogin': '{ token: string; user_id: number; openid: number; is_new: boolean; profile_complete: boolean; has_team: boolean; authorized: boolean; primary_team_id: number | null; theme: string; teams: AdminConsoleTeamDTO[]; user: AuthSessionUserDTO }',
  'auth.me': '{ user: AuthSessionUserDTO; teams: AdminConsoleTeamDTO[]; primary_team_id: number | null }',
  // ── box 域（wire 核实：四条腿的箱行本体统一过 transformers/box.ts BoxTransformer 列白名单，
  //    派生键在投影之外按动作挂载。批L-9 顺带补报三处漏declare：list 顶层 status_counts/分页三键、
  //    detail 的 can_manage/can_delete/delete_blockers 与 history 数组）──
  'box.create': '{ box_id: number; box: BoxRowDTO }',
  'box.detail': '{ box: BoxListItemDTO & { pending_move_req: BoxPendingMoveReqDTO | null; can_manage: boolean; can_delete: boolean; delete_blockers: string }; items: ItemsRowDTO[]; history: { item_id: number; name: string; quantity: number; packed_at: string | null; unpacked_at: string | null; in_box: boolean; master_id: number | null; photo_url: string | null; purpose_id: number | null; purpose_name: string | null }[] }',
  'box.list': '{ boxes: BoxListItemDTO[]; status_counts: Record<string, number>; total?: number; page?: number; page_size?: number }',
  // ── member 域（add 只回新行 id，list 返回 assembleMembers 手拼）──
  'member.add': '{ member_id: number }',
  'member.list': '{ members: TeamMemberListRowDTO[]; groups: TeamMemberGroupDTO[] }',
  'points.summaryAll': '{ month: string; groups: PointsSummaryGroupDTO[] }',
  'points.logsAll': '{ items: PointsLedgerAllDTO[]; total: number; page: number; page_size: number }',
  //    stats 无 completed/overdue，有 complete_rate/escalate_rate/rejected）──
  //   形单源 = services/lib/task-cards.ts；文案全在服务端预格式化，`link` 仅报告卡给（异常条目零跳转）。
  'task.detail': '{ instance: TaskInstanceWireDTO; comments: CommentDTO[]; handovers: { user_id: number; user_name: string; created_at: string | null; slot: string; remark: string | null; items: { field: string; label: string; type: string; text: string; images?: string[] }[] }[]; cards: { title: string; link?: string; items: { main: string; sub: string; metric: string; goods: { code: string; name: string; qty: string; images: string[] }[] }[] }[] }',
  'task.list': '{ instances: TaskInstanceWireDTO[]; total: number; page: number; page_size: number; overdue_count: number; today_count: number }',
  'task.stats': '{ date: string; total: number; verified: number; pending: number; submitted: number; escalated: number; rejected: number; complete_rate: number; escalate_rate: number }',
// today 补 verify_count（待核验计数，管理角色口径；非管理恒 0）——
  //   来源 TaskService.listTodayInstances（TasksController.today 经 resolveTeamScope 传 isAdmin）。
  'task.today': '{ date: string; pending: TaskInstanceWireDTO[]; today_list: TaskInstanceWireDTO[]; overdue_count: number; verify_count: number }',
  //  AUD2-P0-3：自动推导在 submitInstance 上收敛失败——其双模返回值在外部事务分支带
  //   `emit?: TaskCompletedPayload`（服务内类型，非 DTO），收敛规则 R5 判整段 out 不可解析即弃。
  //   wire 核实（TasksController.submit 不传 trx ⇒ emit 永不上线）：simple 分支返回 { instance_id, status }，
  //   form 分支恒带 escalated_reason（未升级为 null）。
  'task.submit': '{ instance_id: number; status: string; escalated_reason?: string | null }',
  // 批K·②b「出参无型」三面落籍（取证＝磁盘行号，三处均不改运行期形状）：
  //   task.complete —— TasksController.ts:189-198 → TaskService.ts:1199 `completeInstance`。HTTP 路径 trx 缺省
  //     ⇒ 唯一在线返回点是 :1355；:1331 的 `{ signed, completedAt, status }` 是事务内中间值（被 :1336 解构消费、
  //     不出网），`emit` 键在 trx 缺省时常量 undefined ⇒ JSON 落键为零。:323 注「同形状的 task.complete 仍待补」随本笔闭。
  'task.complete': '{ instance_id: number; status: string; completed: boolean; completed_at: string | null }',
  //   task.list.tasks —— TasksController.ts:127-141 → TaskService.ts:617 `listTasksByList`，返回
  //     `{ instances, total, page, page_size }`，instances = decorateInstance(:150) + attachFollowers 覆盖 follower_ids。
  //     取与在册 `task.list`／`task.today` 同一 TaskInstanceWireDTO 口径。批L-2 起该 DTO 就是 wire 实际形状：
  //     `decorateInstance` 改走 `TaskInstanceTransformer.item` 白名单（41 列 + follower_ids 占位 + 派生键），
  //     client_token／ai_result 两列自此不出网，verify_history 已入约（备忘见 transformers/task-row.ts:215 起）。
  'task.list.tasks': '{ instances: TaskInstanceWireDTO[]; total: number; page: number; page_size: number }',
  //   task.list.update —— TasksController.ts:110-114 → TaskService.ts:546 `updateList`。本批把 :563 的 `list.toJSON()`
  //     收口为 TaskListTransformer.item ⇒ 出网 `{ list_id, list }`，list = TaskListDTO 10 键
  //     （== models/TaskLists.ts 20-54 的 10 列；该模型 booleanColumns 空、datetime 列为 `@column({consume: v=>v})`
  //     直出字符串、members/custom_fields 两侧同用 toJsonArray ⇒ 键集与值形态逐字等价，wire 零变化）。
  'task.list.update': '{ list_id: number; list: TaskListDTO }',
  //    team_name（经 ctx）+ follow_deadline + activity_feed（调用点后挂）+ 顶层 sla）──
  'aftersale.list': 'AfterSaleListResultDTO',
  'aftersale.detail': 'AfterSaleDetailDTO',
  'aftersale.create': 'AfterSaleOrderRowDTO',
  'aftersale.close': 'AfterSaleOrderRowDTO',
  'aftersale.reopen': 'AfterSaleOrderRowDTO',
  // 独立评论流（，统一 CommentsService 出 DTO：add → { comment_id, comment }；list → { comments }）
  'aftersale.comment.add': '{ comment_id: number; comment: CommentDTO }',
  'aftersale.comment.list': '{ comments: CommentDTO[] }',
  // ── wifi 域（wire 核实：add/remove 白名单是 { ssid, bssid }[]；list 是 { whitelist, requests, role }）──
  'wifi.add': '{ added: boolean; whitelist: { ssid: string; bssid: string }[] }',
  'wifi.remove': '{ removed: boolean; whitelist: { ssid: string; bssid: string }[] }',
  'wifi.list': '{ whitelist: { ssid: string; bssid: string }[]; requests: WifiRequestDTO[]; role: string }',
  'punch.verify_location': '{ ticket: string; punch_id: number; punch_task_id: number; early_hint: string | null; shift_end_time: string | null; handover_content_done: boolean }',
  // WarrantyTransformer
  'warranty.list': '{ warranties: WarrantyDTO[] }',
  'warranty.create': '{ warranty_id: number; expire_at: string | null; warranty: { id: number; team_id: number; item_id: number; item_name: string; purchase_date: string | null; warranty_years: number | null; expire_at: string | null; invoice_url: string | null; notes: string | null; created_by: number; created_at: string } }',
  // ── audit 域（audit.list 返回 AuditLogs model 全列 + 分页）──
  'audit.list': '{ logs: AuditLogRowDTO[]; total: number; page: number; page_size: number }',
  // audit.schedule_flow 手工在册（步骤② 收口本行步骤① 登记的残余假类型）：
  //   `AuditLogsController.scheduleFlow` 有两个 `response.json` 分支——无可见店时的空态早返回
  //   （:141 `{ batches: [], next_cursor: null, has_more: false }`）与正常路径（:155 整包返回
  //   `ScheduleFlowService.scheduleFlow` 的 `ScheduleFlowResult`）。`extractBraceBlock` 取到的是
  //   **前一个空态字面量** ⇒ 推导只印得出 `{ batches: never[]; next_cursor: null }`（步骤② 前是
  //   `undefined[]`，两者都是「契约由选错分支而撒谎」，说批次恒空）。故按服务层权威返回类型
  //   `ScheduleFlowResult`（server/app/transformers/schedule-flow.ts:76）手工订正为全列 DTO。
  //   `ScheduleFlowBatchDTO`／`ScheduleFlowCursor` 已在 dtos.d.ts（extractDtos 自动收割），只写顶层名。
  'audit.schedule_flow': '{ batches: ScheduleFlowBatchDTO[]; next_cursor: ScheduleFlowCursor | null; has_more: boolean }',
  // ── approval_flow 域（controller response.json(res) 整包返回服务层 res；前端 normalize 取 res.data，
  //    故 out = data 内层：list → ApprovalFlows[]；history → versions[]；update/show/create_custom → 单条含 parsedDefinition）──
  'approval_flow.list': 'ApprovalFlowRowDTO[]',
  'approval_flow.show': 'ApprovalFlowRowDTO',
  'approval_flow.create_custom': 'ApprovalFlowRowDTO',
  'approval_flow.history': 'ApprovalFlowVersionRowDTO[]',
  'approval_flow.update': 'ApprovalFlowRowDTO',
  'approval_flow.rollback': 'ApprovalFlowRowDTO',
  // ── form_schema / form_mount / form_submission / notify_channel 域（全列 serialize）──
  'form_schema.list': 'FormSchemaRowDTO[]',
  'form_schema.show': 'FormSchemaRowDTO',
  'form_schema.save': 'FormSchemaRowDTO',
  'form_schema.publish': 'FormSchemaRowDTO',
  'form_schema.disable': 'FormSchemaRowDTO',
  'form_schema.revertDraft': 'FormSchemaRowDTO',
  'form_schema.versions': 'FormSchemaVersionRowDTO[]',
  'form_mount.list': 'FormMountRowDTO[]',
  'form_mount.resolve': '{ slot: string; schema_id: number; schema_version: number; form_rules: unknown }[]',
  'form_mount.save': 'FormMountRowDTO',
  'form_submission.list': '{ records: FormSubmissionRowDTO[]; total: number; page: number; page_size: number }',
  'form_submission.listForRef': 'FormSubmissionRowDTO[]',
  'form_submission.submit': 'FormSubmissionRowDTO',
  'notify_channel.list': 'NotifyChannelRowDTO[]',
  'notify_channel.toggle': 'NotifyChannelRowDTO',
  'notify_channel.testSend': '{ sent: boolean }',
  // ── ai 域（会话两腿；批 L-50 ③ 接线第五片·出网键集单源＝transformers/ai-conversation.ts）──
  // list 行四键／detail 档三键＋消息行五键均由该层白名单决定，本表只引用 DTO 符号（内联＝白名单在契约产物里不可见）。
  // `content` 声明可空＝照 `ai_messages.content`（canon 可空列）与 handler 逐字透传的真实 wire 写，
  //   旧内联串写成 `string` 是假非空；`entities`／`blocks` 是调用方解析与派生的产物，无 schema 的两层 JSON
  //   投影 → `unknown`／`unknown[]`（与 ai.ask 的 blocks 同口径）。 批G-1 随 wire 新增同步。
  'ai.conversationList': '{ conversations: AiConversationRowDTO[] }',
  'ai.conversationDetail': 'AiConversationDetailDTO',
  // ── approval.registry / remind / transfer（wire 核实 ）──
  // registry: ApprovalCenterController.registry → response.json({ code, msg, data: REGISTRY_PUBLIC })，
  //   REGISTRY_PUBLIC = Object.values(APPROVAL_REGISTRY) = ApprovalKindConfig[]（含 visible_in_center；
  //   旧表只写 kind/label/capabilities 三字段，漏了 visible_in_center —— 已核实补全）
  'approval.registry': 'ApprovalKindConfigDTO[]',
  // remind: ApprovalRemind.remindApproval → RemindResult（含 throttled）
  'approval.remind': 'ApprovalRemindResultDTO',
  // transfer: ApprovalTransfer.transferApproval → TransferResult
  'approval.transfer': 'ApprovalTransferResultDTO',
  // ── P1contract-todo 待补清单收口（12 条，全部 wire 核实：controller/service 实际返回）──
  // approval.detail：三 kind 异构 union（header/tasks/timeline/actions 同构，extra 按 kind 分型；
  //   formContent 是 FormSubmission.content JSON.parse，无 schema → Record<string, unknown> | null）。
  //   直连 API 会拿到空壳响应）→ 按实际形态登记空壳分支。
  'approval.detail': "{ kind: 'leave'; header: ApprovalDetailHeaderDTO; tasks: ApprovalDetailTaskDTO[]; timeline: ApprovalTimelineEntryDTO[]; formContent: Record<string, unknown> | null; extra: ApprovalDetailLeaveExtraDTO; actions: ApprovalDetailActionsDTO } | { kind: 'expense'; header: ApprovalDetailHeaderDTO; tasks: ApprovalDetailTaskDTO[]; timeline: ApprovalTimelineEntryDTO[]; formContent: Record<string, unknown> | null; extra: ApprovalDetailExpenseExtraDTO; actions: ApprovalDetailActionsDTO } | { kind: 'swap'; header: ApprovalDetailHeaderDTO; tasks: ApprovalDetailTaskDTO[]; timeline: ApprovalTimelineEntryDTO[]; formContent: Record<string, unknown> | null; extra: ApprovalDetailSwapExtraDTO; actions: ApprovalDetailActionsDTO } | { kind: 'stock'; header: Record<string, never>; tasks: never[]; timeline: never[]; formContent: null; extra: Record<string, never>; actions: ApprovalDetailActionsDTO }",
  'points.balance': '{ month: string; categories: PointsCategoryBalanceDTO[] }',
  'points.summary': '{ month: string; items: { user_id: number; nickname: string; month: string; categories: PointsCategoryBalanceDTO[] }[] }',
  // form_submission.resolveForRef：resolveMounts 元素（挂载行 + 版本快照规则）+ listForRef 关联提交
  'form_submission.resolveForRef': '{ mounts: FormMountResolvedDTO[]; submissions: FormSubmissionRowDTO[] }',
  // notify_channel.save：NotifyChannels 模型实例（与 toggle 同形态；400/404 分支 data=null）
  'notify_channel.save': 'NotifyChannelRowDTO',
  // notify_channel.del：成功与 404 分支均为 data=null
  'notify_channel.del': 'null',
  // notification.list：services/notification.ts NotifyListResult（未读优先分页 + 未读数）
  'notification.list': '{ items: NotifyListItemDTO[]; total: number; unread: number; page: number; page_size: number }',
  // notification.wechat_auth：services/wechat.ts wechatAuthInfo（用工关系授权条数据源）
  'notification.wechat_auth': '{ enabled: boolean; tpl_ids: string[] }',
  // notify_point.save：NotificationPointConfigs 模型 serialize 全列（cc_user_ids 是 JSON 串）
  'notify_point.save': 'NotificationPointConfigRowDTO',
  // notify_record.list：ctrl NotifyRecordController.list（老板专属审核页分页列表）。
  //    ③ 域接线：原内联 rows.map 投影移交 NotifyRecordTransformer
  //   （transformers/notify-record.ts，控制器直用 ⇒ 按 purpose 先例入表，防 ④甲 棘轮回弹）；
  //   键集与可空位和原内联逐字一致（label 取 DESC 标签表、channels 坏 JSON 降级 []、
  //   retry_count 归一 Number），sent_channels 等未入白名单列恒不出网。
  'notify_record.list': '{ items: NotifyRecordDTO[]; total: number; page: number; page_size: number }',
  // request.detail（行级读，批②）：出参收口 RequestDetailDTO（transformers/request.ts，
  // 生成器只从 transformers 收 DTO）；棘轮闸口径「只随收口收敛」，推导面出参仍需条目在册方可计数收敛。
  'request.detail': 'RequestDetailDTO',
  // ── 批次 I②b 真裸模型面收口·schedule 域 9 条 ──
  // 口径「乙·改口径＋双数入册」：只登记产物 out 落到基底 unknown 的 action
  // （该域其余 22 条生成器已推导精确，手工再登记＝手工表覆盖率表演、不产生消费端约束，禁）。
  // 各过一张 Transformer 投影（ScheduleTransformer / ShiftTemplateTransformer / LeaveTransformer），
  // ctrl SchedulesController.ts:117 直返该组装体。
  'schedule.calendar': '{ month: string; schedules: ScheduleDTO[]; shifts: ShiftTemplateDTO[]; leaves: LeaveDTO[]; role: string }',
  // schedule.my：ctrl:226 组装（read:40 走 ScheduleTransformer.collection，template 侧走 ShiftTemplateTransformer.collection）；
  'schedule.my': '{ schedules: ScheduleDTO[]; shifts: ShiftTemplateDTO[]; offDuty: Record<string, string> }',
  // schedule.shift.list：ctrl:48 ＋ template listShiftTemplates（ShiftTemplateTransformer.collection 显式白名单）
  'schedule.shift.list': '{ shifts: ShiftTemplateDTO[] }',
  // schedule.rule.list：read listShiftRules（ShiftRuleTransformer.collection 显式白名单；
  //   condition/restrict 库里是 TEXT JSON 串，批 L-9 G① 起由投影 parseRuleJsonObjectLoose **解成对象**
  //   出网（解不动落 null），故形状＝ShiftRuleConditionDTO／ShiftRuleRestrictDTO，不再是原串）；ctrl:262
  'schedule.rule.list': '{ rules: ShiftRuleDTO[] }',
  // schedule.weekTemplate.list：ctrl:196 ＋ template listWeekTemplates（scheduleWeekTemplateOf 白名单 4 键，
  'schedule.weekTemplate.list': '{ templates: ScheduleWeekTemplateRowDTO[] }',
  // schedule.weekTemplate.save：ctrl weekTplSave（批 L-9 G② 裁「甲＝保存响应补 template 对象腿」）＝
  //   service saveWeekTemplate 的 `{ template_id }` ＋ 复用 listWeekTemplates 行投影找出的刚创建行
  //   （与 .list 同源 ScheduleWeekTemplateRowDTO，禁第二份镜像）；find 失配 ⇒ `template: null`
  'schedule.weekTemplate.save': '{ template_id: number; template: ScheduleWeekTemplateRowDTO | null }',
  // schedule.matrix：read:195-205（users/days/shifts 走 transformers/schedule-matrix.ts 白名单投影，cells 等手拼）；ctrl:376
  'schedule.matrix': '{ users: ScheduleMatrixUserDTO[]; days: ScheduleMatrixDayDTO[]; cells: Record<string, number>; publishedCells: Record<string, boolean>; leaves: Record<string, string>; offDuty: Record<string, string>; shifts: ShiftTemplateDTO[]; alerts: Record<string, string[]>; week_start: string | null; month: string | null }',
  // schedule.matrix.all：read:306-318；ctrl:390
  'schedule.matrix.all': '{ month: string; days: ScheduleMatrixDayDTO[]; groups: ScheduleMatrixGroupDTO[] }',
  // 注：service 侧 applied 声明为 `Array<Record<string, any>>`，conflicts 键值直读未净化 body——本条按实际 push 键集登记。
  'schedule.assign.batch': '{ applied: ({ user_id: number; date: string; shift_id: number; schedule_id: number; updated: boolean } | { user_id: number; date: string; shift_id: null; schedule_id: number | null; updated: false; removed: boolean })[]; conflicts: { user_id: number | null; date: string | null; shift_id: number | null; reason: string }[] }',
  'schedule.punch.clock': 'null',
  // ── 批次 I②b 真裸模型面收口·admin 域 27 条（该域此前 0 落籍）──
  // admin.me：admin-auth.ts me（data 体 user＝openid/nickname/display_name/avatar_url/phone 或 null；
  //   project_name＝canon system.project_name，供后台顶栏/登录页显示品牌）
  'admin.me': '{ user: AdminSessionUserDTO | null; teams: AdminConsoleTeamDTO[]; permissions: string[]; project_name: string }',
  // admin.devQuickLogin：admin-auth.ts devQuickLogin；openid 腿走 issueRoutedSession（多 source/team 键），
  //   旧 user_id 腿走 issueSession（只有 token/user/teams/permissions）⇒ 会话附加键必可选
  'admin.devQuickLogin': '{ token: string; user: AdminSessionUserDTO; teams: AdminConsoleTeamDTO[]; permissions: string[]; source?: string; team_id?: number | null; readonly?: boolean; scope?: string; expires_at?: string }',
  // admin.loginQr：admin-auth.ts loginQr；project_name 供登录页标题，dev_users 仅 development/test 下发
  'admin.loginQr': '{ code: string; qr_text: string; expires_at: string; project_name: string; dev_users?: { openid: string; name: string; kind: "platform" | "tenant"; role: string; team_name?: string }[] }',
  // admin.checkLoginQr：非 ok 七支只出 status（:143,152,155,158,161,165,168）⇒ 其余键必可选；ok 支 :174,181 透传 issueSession
  // status 值域＝canon.d/data.enums.yaml:1-10（pending/confirmed/rejected/expired）＋写侧 grep（admin-auth.ts:150、AuthController.ts:337,344,358）
  'admin.checkLoginQr': '{ status: "invalid" | "expired" | "rejected" | "pending" | "confirmed" | "other_device" | "forbidden" | "ok"; token?: string; user?: AdminSessionUserDTO; teams?: AdminConsoleTeamDTO[]; permissions?: string[] }',
  // admin.logout：admin-auth.ts:262
  'admin.logout': '{ ok: boolean }',
  // admin.backupList：admin-backup.ts:71（backups 为裸模型数组 ⇒ 新档 AdminBackupLogDTO 镜像 BackupLogs.serialize() 14 键）
  'admin.backupList': '{ backups: AdminBackupLogDTO[]; total: number; page: number; page_size: number }',
  // admin.migrateMasters：admin-backup.ts:84（含 note）与 :137-141（无 note）⇒ note 可选
  'admin.migrateMasters': '{ migrated: number; masters: number; failed: number; skipped: number; note?: string }',
  // admin.reconcileMasterTotals：admin-backup.ts:176-180
  'admin.reconcileMasterTotals': '{ scanned: number; fixed: number; skipped: number }',
  // admin.seedPresetTemplates：admin-backup.ts:193（note 支）与 :218-222（templates 支）
  'admin.seedPresetTemplates': '{ ok: boolean; seeded: number; note?: string; templates?: string[] }',
  // admin.exportAll：admin-backup.ts:233-237 ＋ services/admin-backup.ts:97-104
  // collections 键集＝canon business_export 派生的运行时集合，穷举进契约即随 canon 腐化 ⇒ 只能宽类型（不撒谎档）
  'admin.exportAll': '{ collections: Record<string, unknown[]>; generated_at: string }',
  // admin.importData：admin-backup.ts:250 ＋ services/admin-backup.ts:147-150,203
  'admin.importData': '{ ok: boolean; counts: Record<string, number>; pre_snapshot: string }',
  // admin.regionList：admin-region.ts:45-60（data 本身是裸数组，非 wrapper）
  'admin.regionList': '{ id: number; name: string; desc: string | null; created_at: string; updated_at: string; team_count: number; grant_count: number }[]',
  // admin.regionCreate：admin-region.ts:83-87
  'admin.regionCreate': '{ id: number; name: string; desc: string | null; created_at: string; updated_at: string }',
  // admin.regionUpdate：admin-region.ts:112-116（无 created_at ⇒ 与 Create 不可共用一条）
  'admin.regionUpdate': '{ id: number; name: string; desc: string | null; updated_at: string }',
  // admin.regionDelete：admin-region.ts:156
  'admin.regionDelete': '{ ok: boolean; unbound_teams: number }',
  // admin.regionSetTeam：admin-region.ts:184（team.region_id 模型为 number | null）
  'admin.regionSetTeam': '{ ok: boolean; region_id: number | null }',
  // admin.regionGrant：admin-region.ts:252
  'admin.regionGrant': '{ ok: boolean; created: boolean }',
  // admin.regionRevoke：admin-region.ts:274
  'admin.regionRevoke': '{ ok: boolean }',
  // admin.regionGrants：admin-region.ts:296-311（user_id/role_id 非空由 canon.d/data.collections.yaml:3391-3395 nullable:false ＋ models/UserRegionRoles.ts:25,29 双证）
  'admin.regionGrants': '{ grants: { user_id: number; user_name: string; role_id: number; role_name: string; region_ids: number[]; region_all: boolean }[] }',
  'admin.regionOverview': '{ regions: { id: number; name: string; desc: string | null; team_count: number; member_count: number; duty_today: number; pending_leaves: number; teams: { id: number; name: string; member_count: number; duty_today: number; pending_leaves: number }[] }[] }',
  // admin.errorLogList：admin-config.ts:59（在册 ErrorLogDTO，transformers/error-log.ts:6 15 键；preload('store') 只喂 team_name 不吐嵌套）
  'admin.errorLogList': '{ logs: ErrorLogDTO[]; total: number; page: number; page_size: number }',
  // admin.userList：admin-config.ts:80（在册 AdminUserListDTO，transformers/admin-user-list.ts:8 15 键）
  'admin.userList': '{ users: AdminUserListDTO[]; total: number; page: number; page_size: number }',
  // admin.updateFeatureFlags：admin-config.ts:130（after = { ...before, ...flags }，before 读自 DB JSON，同上宽类型档）
  // admin.configList：admin-config.ts:167-172 ＋ ConfigService.ts:212-218（函数返回类型显式标注）＋ :105-107
  'admin.configList': '{ configs: AdminConfigItemDTO[]; total: number; categories: Record<string, string> }',
  // admin.configUpdate：admin-config.ts:193-196
  'admin.configUpdate': '{ ok: boolean; key: string }',
  // admin.configDelete：admin-config.ts:215-218
  'admin.configDelete': '{ ok: boolean; key: string }',
  // report.attendance_daily：ctrl ReportsController.ts:173 → AttendanceReportService.getAttendanceDaily:144
  //   （返回注记 :144-147；行元素逐键字面构造 :266-278 == 行 interface AttendanceDailyRow :40-52；
  //    无可见店早返回 :152 与终返回 :287 同键集 ⇒ 单形态非 union）
  'report.attendance_daily': '{ date: string; rows: { user_id: number; name: string; role: string; shift_name: string | null; shift_color: string | null; shift_time: string | null; on_time: string | null; off_time: string | null; on_abnormal: "" | "late" | "early" | "lack"; off_abnormal: "" | "late" | "early" | "lack"; leave_name: string | null }[] }',
  // report.attendance_monthly：ctrl ReportsController.ts:190 → getAttendanceMonthly:296
  //   （早返回 :313 与终返回 :469 同键集；rows 元素 :435-444 == AttendanceMonthlyRow :54-63，
  'report.attendance_monthly': '{ month: string; days: string[]; shifts: { name: string; color: string }[]; rows: { user_id: number; name: string; leave_days: number; shift_days: number[]; late_days: number; early_days: number; leave_type_days: { monthly: number; annual: number; personal: number }; daily: { date: string; on: string | null; off: string | null }[] }[] }',
  // audit.monthly：ctrl AuditController.ts:27（:52-53 data: report）→ AuditMonthlyService.monthlyReport:722
  //   （终返回 :753-764 == interface MonthlyReport :171-186；四段键恒在、未请求段 :728-732 出 null
  //    ⇒ 选「带 null 的单形态」；段 interface :33-169 为服务内类型，生成器不收割该面 ⇒ 按 auth.login /
  //    item.summary 既有先例整串内联，不另建 transformers 副本（避免两份型漂移））
  'audit.monthly': '{ month: string; team_id: number; team_scope: "single" | "all"; generated_at: string; truncated: boolean; warnings: string[]; operations: { member_count: number; scheduled_member_count: number; member_schedule_coverage: number | null; date_schedule_coverage: number | null; schedule_man_days: number; schedule_density: number | null; anomaly_total: number; points_reconcile_mismatch_count: number; void_punch_by_reason: { reason: string; count: number }[]; task_rejected_count: number; task_escalated_count: number; truncated: boolean } | null; attendance: { month: string; totals: { user_id: number | null; user_name: string; required_days: number; actual_days: number; attendance_rate: number | null; late_count: number; early_count: number; lack_count: number; pending_count: number; no_need_check_count: number; system_check_count: number; void_count: number; late_rate: number | null; anomaly_rate: number | null }; by_user: { user_id: number | null; user_name: string; required_days: number; actual_days: number; attendance_rate: number | null; late_count: number; early_count: number; lack_count: number; pending_count: number; no_need_check_count: number; system_check_count: number; void_count: number; late_rate: number | null; anomaly_rate: number | null }[]; by_shift: { shift_id: number | null; shift_name: string; shift_kind: string | null; count: number; ratio: number | null }[]; truncated: boolean } | null; points: { month: string; month_grants: { category_id: number; code: string; name: string; amount: number }[]; balances: { user_id: number; user_name: string; category_id: number; category_name: string; opening_balance: number; earned: number; deducted: number; balance: number; ledger_computed: number; diff: number }[]; by_source: { source: string; source_label: string; count: number; total_delta: number }[]; by_reason: { reason_text: string; count: number; total_delta: number }[]; reconcile_mismatch_count: number; truncated: boolean } | null; tasks: { month: string; by_user: { user_id: number; user_name: string; assigned: number; completed: number; completion_rate: number | null; pending_verify: number; overdue_completed: number; overdue_rate: number | null; rejected_times: number; early_completed: number; countersign_assigned: number }[]; team: { total: number; completed: number; completion_rate: number | null; pending_verify: number; escalated: number; early_completed: number; rejected_tasks: number; avg_overdue_hours: number | null; by_mode: { mode: 1 | 2; mode_label: string; total: number; completed: number; completion_rate: number | null }[]; by_priority: { priority: string; total: number; completed: number }[]; no_due_at: number }; cross_check: { completed_in_month: number }; truncated: boolean } | null }',
  'stock.reason.globalUpsert': '{ reason_id: number; reason: StockReasonDTO }',
  // item.consume：ctrl ItemsController.ts:123 → ItemService.consumeItem:1243（返回注记 Promise<any> ⇒ 只能读分支）
  //   五支键集互斥且恒出现 ⇒ 按 approval.detail 先例落 union（压可选键会把「必存在」降格「可能存在」）：
  //   lend·建单 :1376｜transfer_out·owner 直通 :1412-1419（显式列键，注释明言不把 landed_item_id 混进契约，
  //   quantity_after 由 transferItemCrossTeam 返回注记 :929-946 担保）｜transfer_out·建单 :1511。其余路径全 throw。
  'item.consume': '{ item_id: number; status: "applied"; reason_key: string } | { item_id: number; status: "lent"; lending_id: number; reason_key: "lend" } | { item_id: number; status: "pending"; reason_key: "lend"; request_id: number } | { item_id: number; target_team_id: number; quantity: number; quantity_after: number; status: "applied"; reason_key: "transfer_out" } | { item_id: number; status: "pending"; reason_key: "transfer_out"; request_id: number }',
  // box.export：ctrl BoxesController.ts:156（:164 data: result）→ BoxService.exportBox:1257，终返回 :1298-1308
  //   box = BoxTransformer.item(box)（批L-9 起与 create/list/detail 同一条列白名单，13 键，
  //   判据见 transformers/box.ts 头注）⇒ 直接引用在册 BoxRowDTO，不再内联全列。
  'box.export': '{ box: BoxRowDTO; count: number; items: (ItemsRowDTO & { box_id: number })[]; csv: string }',
  // leave.detail：ctrl LeavesController.ts:58-61（唯一出口 data: r）→ LeaveService.getLeaveDetail，
  //   out 单点字面 :1289-1304 四键。leave 位 = LeaveDetailTransformer.item(:1293)
  //   == transformers/leave.ts:121 LeaveDetailDTO（批L-9 真裁剪后 13 键＝列值 10 ＋ 派生 3，
  //   剔 13 列的逐列零读点判据见该文件头注）；
  //   tasks 位 = :1242-1264 逐键手拼 15 键（node_id 三出口 :124-128 恒数字 ⇒ 取 number 不撒谎）；
  //   balance 位 = computeBalanceRows push 行 :1378-1385 == 在册 LeaveBalanceRowDTO(wire.ts) 逐键相等；
  //   form_content :1276 显式标注。推导面永远拿不到（out: any ⇒ data: r 解 any，撞 R3 弃）⇒ 必须手工。
  'leave.detail': '{ leave: LeaveDetailDTO; tasks: { id: number; team_id: number; leave_id: number; node_seq: number; node_id: number; node_name: string; approver_id: number | null; status: string; comment: string | null; review_at: string | null; transferred_to: number | null; kind: string | null; created_at: string | null; updated_at: string | null; approver_name: string }[]; balance: LeaveBalanceRowDTO[]; form_content: Record<string, unknown> | null }',
  // leave.balance.list：ctrl :65-72（data: { balances: r }）→ listBalances:1397-1411 → computeBalanceRows
  //   （返回 rows: any[] ⇒ 推导出 { balances: any[] } 撞 R3 弱类型刀被弃，须手工）；行六键 :1384-1391
  'leave.balance.list': '{ balances: LeaveBalanceRowDTO[] }',
  //   （事务内 `return written.payload`）。批 O 收口双轨：该腿出网走 transformers/after-sale.ts 的
  //   AfterSaleFollowupTransformer.item(fu)＝10 键白名单，与 detail／followup.list 三条腿共用同一个
  //   投影点 ⇒ 落籍直接引在册 AfterSaleFollowupRowDTO（逐键同型）。事务内审计快照仍是全列
  //   serialize()，那不是出网面。`images` 由投影过 toJsonArray 还原（模型 :16 jsonArrayColumns）
  //   ⇒ string[] | null（无图 = null）
  'aftersale.followup.create': 'AfterSaleFollowupRowDTO',
  //   AfterSaleFollowupTransformer（10 键白名单，剔 `deleted_at` 判据见 wire.ts 该 DTO 注）
  //   ⇒ 与母通道 AfterSaleDetailDTO.followups 同型，双轨只剩一处投影
  'aftersale.followup.list': '{ followups: AfterSaleFollowupRowDTO[] }',
  // task.escalate.list：ctrl TasksController.ts::escalateList（唯一出口 data: { escalated: ... }）→
  //   TaskService.listEscalations:1873-1882 = alive(TaskInstances.query()...).orderBy.limit(100)
  //   ⇒ **未经 decorateInstance/attachTaskFeed**（那套是 task.list 家族 TaskService.ts:885-889，两套形状）。
  //   批I 取证时出网＝Lucid 裸模型 serialize() 全 43 列面；**批L-5起出口改走
  //   transformers/task-row.ts::TaskInstanceRowTransformer.collection（④「接生产＋剔敏感列同批一起做」）
  //   ＝已接线（"接生产"）＋ TaskInstanceRowDTO 40 键（43 列剔 client_token／ai_result／verify_history，
  //   三列前端零消费、本 action 两端更零调用点，剔列为真实 wire 变化）。
  //   注：批I 那句「剔列＝改 wire，属待裁项」到此结案；禁再据旧注读成三列仍在网。
  'task.escalate.list': '{ escalated: TaskInstanceRowDTO[] }',
  //    13 列 + 派生 overdue；被剔的 team_id／target_item_id／lender_user_id／created_by 四列
  'lending.list': '{ lendings: LendingRowDTO[]; total: number; page: number; page_size: number }',
  // ── 批 I·审批中心多路复用面（8 条）──
  // approval.{approve,reject,rollback,cancel,withdraw,resubmit,commentAdd,commentList} 全部经
  //   ApprovalCenterController.dispatchOp:1219-1237 → OP_DISPATCH:1149-1184（op → business_type → 域 handler），
  //   出网形状 = 各支域 handler 的 data，而**各支 own action 已在册**⇒ 本批不新造判据，逐字复用在册 out 落 union：
  //   approve/reject = leave.review(LeavesCtrl.review，approve 由 bodyMutate:1241/1246 注入) |
  //                    expense.approve|reject | schedule.swap.review；
  //   rollback = leave.rollback | schedule.swap.rollback；cancel = leave.cancel | expense.cancel；
  //   withdraw = leave.withdraw（OP_DISPATCH 只注册 leave 一支，registry.ts:184 → withdrawApproved）；
  //   resubmit = leave.resubmit（同上单支）。
  // 非 0 code 支（:1222、:1234 的 `response.json({code:400,msg})`）**不入 out**：out 口径 = 成功支 data，
  //   而 admin-web/src/api/client.ts:131-133 对 code!==0 一律 throw ⇒ 消费端永不可见该 data；
  //   与全表其余 action 的 throw 口径同构（此为本批立约前提，非本批新裁）。
  // commentAdd 三支的 comment 体：leave(:1169)/expense(:1170) 同形，均 = 在册 CommentDTO 六键
  //   （批L-4＝内部锚键 team_id／module_type／module_id 不再出网；
  //   CommentDTO 另带 user_name?: string，此路实际不出该键 ⇒ 可选键取宽不取窄，只放不禁、不撒谎）；
  //   swap(:1171) 多带 swap_id ⇒ 用交叉型如实标出。commentList 两档：leave 行带必填 user_name，
  //   expense/swap 行 = CommentDTO（user_name 选填）。
  'approval.approve': '{ approval_id: number; leave_id: number; status: string; withdrawing: boolean } | { expense_id: number; status: "approved" | "rejected" } | { swap_id: number; status: string; current_node_id?: undefined }',
  'approval.reject': '{ approval_id: number; leave_id: number; status: string; withdrawing: boolean } | { expense_id: number; status: "approved" | "rejected" } | { swap_id: number; status: string; current_node_id?: undefined }',
  'approval.rollback': '{ leave_id: number; rebuilt: number; new_approval_ids: number[] } | { swap_id: number; rebuilt: number; current_node_id: number | null }',
  'approval.cancel': '{ leave_id: number; status: string } | { expense_id: number; status: "cancelled" }',
  'approval.withdraw': '{ leave_id: number; withdraw_status: string }',
  'approval.resubmit': '{ leave_id: number; serial_number: string; modified_from: number }',
  'approval.commentAdd': '{ comment_id: number; comment: CommentDTO } | { comment_id: number; comment: CommentDTO & { swap_id: number } }',
  'approval.commentList': '{ comments: (CommentDTO & { user_name: string })[] } | { comments: CommentDTO[] }',
  // follow.list：ctrl FollowController.ts:46-50（唯一出口 data）→ FollowService.listFollowers:185-207
  //   行五键 = FollowTransformer（transformers/follow.ts）投影：用户展示名/头像经 ctx.followProfiles
  //   注入（建表时按 actorNameOf 口径算好），使用者缺失回 `用户#<id>`／''，名为空串而使用者存在
  //   则留空（与原 service 内联逐字等价）；followed_at 取 created_at ?? null。外层三键字面 return。
  //   用 Transformer 的域靠推导出 DTO 引用即可真接线，入表只会给 ④乙 添一枚「间接用」噪声）。
  //   推导结果须为 `{ followers: FollowerItemDTO[]; count: number; followed: boolean }`，
  //   若退化成内联字面或 unknown＝投影没走 transformer，按契约撒谎比 unknown 更劣判红。
  // notification.conversations：ctrl NotificationsController.ts:35-39（data 直接是数组）
  //   → services/notification.ts:458-488 getNotificationConversations，返回类型注记 NotifyConversation[]
  //   （interface :89-99），构造点 :477-486 八键逐键字面且全非空（String()/Number() 兜底）；
  //   NotifyConversation 属服务内类型、生成器不收割该面 ⇒ 内联（同 auth.login/item.summary 先例）
  'notification.conversations': '{ notify_type: string; total: number; unread: number; last_id: number; last_title: string; last_content: string; last_time: string; last_page: string }[]',
  // team.auditRules（待办 P2「审核规则回显腿」·甲）：ctrl TeamsController.auditRules
  //   唯一出口 data = { team_id, audit_rules }；audit_rules 就是 RequestService.getAuditRules 的返回原样，
  //   五键逐字（sensitive_types / owner_direct / manager_direct / lend_need_review / qty_threshold），
  //   三层回退保出「不可能缺键」，故这里不写任何可选号。推导器把它判成「out 弱类型」而弃投的正是
  //   `Required<AuditRules>` 这枚服务内 interface 引用（生成器只收割 transformers/*DTO 面）⇒ 按
  //   notification.conversations 先例内联真实 wire 形状，禁回退成 unknown（unknown 会逼前端再抄一份默认值）。
  'team.auditRules': '{ team_id: number; audit_rules: { sensitive_types: string[]; owner_direct: boolean; manager_direct: boolean; lend_need_review: boolean; qty_threshold: number } }',
  // 5 枚出参全经 HotitemController 文件内 `ok(response, data)` 包封（handler 体无 `response.json(...)`
  //   实参 ⇒ 自动推导不可达）⇒ 按 team.auditRules / notification.conversations 先例手工登记真实
  //   wire 形状，禁回退 unknown（unknown 会逼前端再抄一份形状）。
  //   引用自己的 DTO；`trend` 仍是 query.ts 内 `dailySeries` 行的手拼拼装（未过序列化层 ⇒ 如实内联，
  //   禁为点亮整域把它一并写成 DTO 名＝契约撒谎）。share_*／recompute 三面同理维持内联。
  // MP 腿（team_signals）比 admin 腿少 `status` 一枚（店端不下发过期存档态）；reason 五键＝reason.ts
  //   ReasonJson { v, rule, facts[{k,v}], text, actions[] }，读侧坏 JSON 回 null ⇒ 容器位如实带 `| null`。
  'hotitem.admin_signals': '{ items: HotitemAdminSignalDTO[]; total: number; page_no: number; page_size: number; trend: { xprj_shop_id: number; tenant_spu_id: number; biz_date: string; sales_num: number; return_num: number; sales_bills: number; pur_num: number; pur_times: number; pur_max: number; move_in_num: number; move_in_times: number; shop_name: string }[] | null }',
  'hotitem.team_signals': '{ items: HotitemTeamSignalDTO[]; shops: { shop_id: number; shop_name: string }[] }',
  'hotitem.share_get': '{ shops: { shop_id: number; shop_name: string }[]; edges: { id: number; from_shop_id: number; from_shop_name: string; to_shop_id: number; to_shop_name: string; created_at: string }[] }',
  'hotitem.share_set': '{ op: "add" | "remove"; from_shop_id: number; to_shop_id: number; recomputed: { upserted: number; reset: number } }',
  'hotitem.recompute': '{ run_id: number; kind: string; watermark_from: string; pairs: number; upserted: number; reset: number; settled: number; expired: number }',
  // ── SaaS 阶段 2 第 2 片：新增 action 的精确 out（真实 wire 形状，禁写理想 DTO）──
  //  5 枚平台域（PlatformController.ts 显式白名单投影；配置值／审计 before-after 不回显）。
  'platform.tenant.list': '{ tenants: { id: number; name: string; status: string; plan: string; created_at: string }[]; total: number }',
  'platform.account.list': '{ accounts: { id: number; openid: string; role_id: number; nickname: string; status: string }[]; total: number }',
  'platform.config.list': '{ configs: { key: string; value_set: boolean }[]; total: number }',
  'platform.audit.list': '{ logs: { id: number; team_id: number; user_id: number; action: string; target_type: string; target_id: number; created_at: string }[]; total: number }',
  'platform.impersonate.start': '{ token: string; impersonation_session_id: number; team_id: number; member_id: number; readonly: true; expires_at: string }',
  //  多租户选择＝issueRoutedSession 出参（admin-auth.ts）；切换＝重签会话的精简出参。
  'admin.selectTenant': '{ token: string; source: string; team_id: number | null; readonly: boolean; scope: string; expires_at: string; user: Record<string, unknown>; teams: Record<string, unknown>[]; permissions: string[] }',
  'admin.switchTenant': '{ token: string; source: string; team_id: number | null; readonly: boolean; scope: string; expires_at: string }',
  //  C 端独立登录（AuthController.cLogin）：c_ HMAC token + 最小 user 投影，不写 admin_sessions。
  'auth.cLogin': '{ token: string; user: { id: number; nickname: string; display_name: string; avatar_url: string } }',
  // ── 可空位（`| null`）不再手工登记 ──
  // `getProgram()` 开了 `strictNullChecks: true`（步骤②），`| null` 在推导类型里
  // 存活，原来为绕开该盲区而入表的 6 条（`user.prefs.get` 与 schedule 域 5 条）已交回推导器。
  // 禁回潮守卫＝`tests/test_contract_nullable_guard.py`（撒谎台账硬零＋该选项行的恒等锚点）。
}

// ---- Step 3b: 闸门检查——controller Transformer 调用 vs EXACT_OUT_TYPES ----
// 全量扫 controllers 目录，找所有 XxxTransformer.item/collection 调用
// 对比 EXACT_OUT_TYPES 里涉及的 DTO 名——有 Transformer 被用但 DTO 未登记 → warning
// 简化粒度：Transformer 级而非 action 级（action→out 结构仍需人填）
function scanAllTransformerUsage(): { usedTransformers: Set<string>; usedDtos: Set<string> } {
  const controllersDir = path.resolve(SERVER, 'app', 'controllers')
  const usedTransformers = new Set<string>()
  const files = fs.readdirSync(controllersDir).filter(f => f.endsWith('.ts') && !f.startsWith('Api'))
  
  for (const f of files) {
    const content = fs.readFileSync(path.join(controllersDir, f), 'utf-8')
    for (const m of content.matchAll(/(\w+Transformer)\.(item|collection)/g)) {
      usedTransformers.add(m[1] ?? '')
    }
  }
  
  // EXACT_OUT_TYPES 里涉及的 DTO 名
  const usedDtos = new Set<string>()
  for (const outType of Object.values(EXACT_OUT_TYPES)) {
    for (const m of outType.matchAll(/(\w+DTO)/g)) {
      usedDtos.add(m[1] ?? '')
    }
  }
  
  return { usedTransformers, usedDtos }
}

// Transformer 名 → DTO 名
function transformerToDto(tfName: string): string {
  return tfName.replace('Transformer', 'DTO')
}

// ================= P0out 自动推导 =================

// 已知的 Lucid 模型名白名单（收敛规则 R2 用：推导出这些等于返回了裸模型）
const LUCID_MODEL_RE = /(?<![A-Za-z_])((?:AfterSale|Approval|Stock|Punch|Shift|Wifi|Form|Notify|Task|Item|Box|Lending|Location|Category|Tag|Warranty|Schedule|Leave|Expense|Role|User|Team|Shopping|Request|Audit|Point|Comment|Error)[A-Za-z]*)(?![A-Za-z])/g

// BUILTIN_TYPES／hasUnresolvedRefs 已迁至 `./lib/out_member_prune.ts`（R5 按成员剪枝单源，
// 「甲」）；本文件经顶部 import 取用，referencedTypeNames 共用同一内置名册。

/** 剥离统一外壳 { code, msg, data }，返回内层 data 类型（收敛规则 R4） */
function unwrapData(typeText: string): string | null {
  // 无统一外壳（无 data 键）→ 整体当 data
  const m = typeText.match(/\bdata\s*:\s*/)
  if (!m) return typeText.trim()

  // data 值用括号配平法截取（正则 `[^;}]` 会把嵌套对象的内层 } 误当结束，产出损坏类型）
  let i = (m.index ?? 0) + m[0].length
  const start = i
  let depth = 0
  for (; i < typeText.length; i++) {
    const c = typeText[i]
    if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') {
      depth--
      if (depth === 0) return typeText.slice(start, i + 1).trim()
    } else if (depth === 0 && c === '|') {
      // union 分支外壳（如 { data?: undefined } | { data: X }）→ 无法单一剥离，降级
      return null
    } else if (depth === 0 && (c === ';' || c === ',')) {
      return typeText.slice(start, i).trim()
    }
  }
  return typeText.slice(start).trim()
}

/**
 *
 * 成因：handler 的出参注记写在**服务层**（`XprjGoodsResult = XprjListResult<XprjGoodsRow>` 等），
 * 而 `dtoNames` 原先只从 `app/transformers/*.ts` 收割 ⇒ 收敛规则 R5 把这类名字判成
 * 的处理是**手工把 wire 形状内联进 EXACT_OUT_TYPES**，代价＝同一形状两处维护、服务层改一列就得
 * 记得改表。本收割器把那条路做成机械的：凡推导文本里出现、且能在 `server/app/**` 找到**唯一**
 * 顶层类型声明的名字，连它的引用闭包一起搬进 dtos.d.ts，契约里按真名引用＝单一来源。
 *
 * fail-closed（判不出就什么都不搬）：
 *  · 同名多形态（如 Sales／Purchase 两域各写一枚 `XprjBillDetailResult`）⇒ 规范化文本必须逐字相同
 *    才认作一枚；不同则整条闭包判失败 ⇒ 该 action 仍走 R5 → 待补，绝不猜哪一份是真。
 *  · 闭包里任一名字找不到声明（含 `typeof 常量`、跨到 node_modules 的类型、注释外的动态引用）
 *    ⇒ 整条失败；禁止「搬一半」留下 dtos.d.ts 内部悬空引用（G-IMP 闸只查 action-contract 一侧，
 *    且 skipLibCheck 不查 .d.ts——悬空位会静默变 any＝契约撒谎，比 unknown 更隐蔽）。
 *  · 只在「R5 因未解析名字而弃投」时才尝试收割；R2（裸模型）／R3（any 族）弃投者不借此洗白，
 *    且救场失败时把已登记的声明与名字**逐枚撤回**，dtos.d.ts 不留未被任何 out 引用的私货。
 */
// ts.Program 的 SourceFile.fileName 恒用正斜杠（Windows 上 path.resolve 给反斜杠），
// 二者直接 startsWith 比较在 Windows 恒 false ⇒ 闭包收割静默全拒（实测命中 0／归一后 344）。
const APP_DIR = path.resolve(SERVER, 'app').split(path.sep).join('/')

/** 收割拒收名册（诊断面）：名字 → 拒收原因。跑一次生成器就能看到闭包卡在哪个类型上 */
const _harvestRefusals: Record<string, string> = {}
function refuse(name: string, why: string): null {
  if (!_harvestRefusals[name]) _harvestRefusals[name] = why
  return null
}

type ServiceTypeDecl = { file: string; text: string; norm: string; params: string[] }
let _serviceTypeIndex: Record<string, ServiceTypeDecl[]> | null = null

/** 该源文件里 `import * as NS from …` 的命名空间别名集（用来剥 `NS.Type` 的限定符） */
function namespaceAliases(sf: ts.SourceFile): Set<string> {
  const set = new Set<string>()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings) continue
    const nb = st.importClause.namedBindings
    if (ts.isNamespaceImport(nb)) set.add(nb.name.text)
  }
  return set
}

/**
 * 顶层类型声明名册：`server/app/**` 里所有 `type`／`interface`／`enum` 声明，按名字归组。
 *
 * 两形处理是搬运到扁平 dtos.d.ts 的前提：
 *  · 剥命名空间限定符——服务层按 `import * as SyncRepo` 写作 `SyncRepo.XprjSyncDomainStat[]`，
 *    落到无 import 的 d.ts 里必须写成 `XprjSyncDomainStat[]`。只剥**该文件确实是命名空间导入**
 *    的限定符（不猜任意 `A.B`），被剥出的右名照旧进闭包核对，找不到声明仍整条拒收。
 *  · 记声明自身的类型参（`<T>`）——它们是局部绑定，不是对外的引用；不当局部名会把
 *    `XprjListResult<T>` 这种泛型信封永远判成闭包不完整（实测首跑拒收名＝`T`）。
 */
function serviceTypeIndex(): Record<string, ServiceTypeDecl[]> {
  if (_serviceTypeIndex) return _serviceTypeIndex
  const index: Record<string, ServiceTypeDecl[]> = {}
  for (const sf of getProgram().getSourceFiles()) {
    if (sf.isDeclarationFile) continue
    if (!sf.fileName.startsWith(APP_DIR)) continue
    const nsAliases = namespaceAliases(sf)
    for (const node of sf.statements) {
      if (
        !ts.isTypeAliasDeclaration(node) &&
        !ts.isInterfaceDeclaration(node) &&
        !ts.isEnumDeclaration(node)
      ) continue
      const name = node.name.text
      // 显式带 `sf` 取文本：program 里 source file 的**父链是惰性补齐的**（只有被 checker 访问过的
      // 文件才挂上 `parent`），而无参 `node.getText()` 靠父链回溯找文本 ⇒ 未访问过的顶层声明直接抛
      // `Cannot read properties of undefined (reading 'text')`（实测 `server/app/services/util.ts::Actor`）。
      // 闭包收割允许在 checker 预热之前跑（见 Step 3c 的 dtos.d.ts 自证闭合腿），故文本按所属文件取。
      const raw = node.getText(sf)
      let text = raw.startsWith('export ') || raw.startsWith('export{') ? raw : `export ${raw}`
      if (nsAliases.size > 0) {
        text = text.replace(/\b([A-Z][A-Za-z0-9_]*)\.(?=[A-Z])/g, (all, q: string) =>
          nsAliases.has(q) ? '' : all,
        )
      }
      const params = 'typeParameters' in node && node.typeParameters
        ? node.typeParameters.map((p) => p.name.text)
        : []
      const norm = stripComments(text).replace(/export\s+/, '').replace(/\s+/g, '')
      ;(index[name] ||= []).push({ file: sf.fileName, text, norm, params })
    }
  }
  _serviceTypeIndex = index
  return index
}

/** 一段类型文本里被引用的、既非内置也非在册 DTO 的名字（注释已在调用方剥离） */
function referencedTypeNames(text: string, known: Set<string>, local: string[] = []): string[] {
  const names: string[] = []
  for (const m of text.matchAll(/\b[A-Z][A-Za-z0-9_]*\b/g)) {
    const name = m[0]
    if (known.has(name) || BUILTIN_TYPES.has(name) || local.includes(name)) continue
    if (!names.includes(name)) names.push(name)
  }
  return names
}

/** 去掉声明文本里的注释（注释里的首字母大写词会被名字扫描误当成引用；发射原文仍带注释＝文档面） */
function stripComments(text: string): string {
  let out = ''
  let i = 0
  let quote = ''
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (quote) {
      out += c
      if (c === '\\') { out += n ?? ''; i += 2; continue }
      if (c === quote) quote = ''
      i++
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (c === '/' && n === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    out += c
    i++
  }
  return out
}

/**
 * 从 `roots` 出发做类型闭包收割。成功＝把闭包声明写进 `harvested`、名字写进 `added`；
 * 任一名字判失败即整条撤回（不产出半成品闭包）。返回 null＝本次不采纳。
 */
function harvestTypeClosure(
  roots: string[],
  dtoNames: Set<string>,
  harvested: Record<string, string>,
  added: Set<string>,
): string[] | null {
  const known = new Set<string>([...dtoNames, ...added, ...Object.keys(harvested)])
  const queue = [...roots]
  const pending: string[] = []
  const pendingTexts: Record<string, string> = {}
  while (queue.length > 0) {
    const name = queue.shift()
    if (name === undefined) break
    if (known.has(name) || pending.includes(name)) continue
    const cands = serviceTypeIndex()[name]
    if (!cands || cands.length === 0) return refuse(name, 'server/app 下无顶层类型声明（外部类型／嵌套声明／值侧 typeof）')
    if (new Set(cands.map((c) => c.norm)).size > 1) {
      return refuse(name, `同名 ${cands.length} 枚且形态不同（${cands.map((c) => c.file.split('/app/')[1]).join('｜')}）`)
    }
    // 上面已校验 cands.length > 0，首项必存在；异常缺项显式跳过
    const cand = cands[0]
    if (!cand) return refuse(name, 'server/app 下无顶层类型声明（外部类型／嵌套声明／值侧 typeof）')
    const text = cand.text
    pending.push(name)
    pendingTexts[name] = text
    for (const dep of referencedTypeNames(stripComments(text), known, cand.params)) {
      if (!pending.includes(dep)) queue.push(dep)
    }
  }
  for (const name of pending) {
    harvested[name] = pendingTexts[name] ?? ''
    dtoNames.add(name)
    added.add(name)
  }
  return pending
}

/** 收敛规则 R1-R5：推导类型 → 契约 out；R5 走按成员剪枝时附带摘除的顶层成员名 */
function refineOut(
  raw: string,
  dtoNames: Set<string>,
): { out: string | null; kind: 'exact' | 'loose' | 'drop' | 'none'; pruned?: string[] } {
  if (!raw || raw === 'unknown' || raw === 'any') return { out: null, kind: 'none' }
  const data = unwrapData(raw)
  if (!data || data === 'unknown' || data === 'any') return { out: null, kind: 'none' }
  // R1：含 DTO 引用 → 直接采用
  if (/\w+DTO\b/.test(data)) return { out: data, kind: 'exact' }
  // R5：引用未声明的类型（非 DTO、非内置）→ 消费端无法解析。
  // 服务层声明的类型不再算「未声明」：buildFinalOutTypes 在调用本函数前先跑一次闭包收割
  // （harvestTypeClosure），搬得进 dtos.d.ts 的名字已并入 dtoNames；搬不动的（同名多形态／
  // 外部类型／值侧 typeof）落到本分支——但不再整段弃投：
  // 「甲·R5 按成员剪枝」（待办 行50 子项①）——`data` 若是单一顶层内联
  // 对象，只摘除含未解析名的顶层成员，其余成员续跑 R3/R2/形状规则链出部分 out；被摘成员由
  // buildFinalOutTypes 登记待补清单。union／具名引用／索引签名等不可剪形态（判据见
  // `./lib/out_member_prune.ts` 头注）照旧整条 loose＝不收窄也不放宽。
  const unresolved = hasUnresolvedRefs(data, dtoNames)
  if (unresolved) {
    const prune = pruneUnresolvedMembers(data, dtoNames)
    if (prune) {
      const rest = refineResolvedData(prune.kept, dtoNames)
      if (rest.out) return { out: rest.out, kind: rest.kind, pruned: prune.dropped }
    }
    return { out: null, kind: 'loose' }
  }
  return refineResolvedData(data, dtoNames)
}

/** refineOut 的 R5 之后段（R3/R2/形状/标量/具名规则）：入参必须已无未解析引用 */
function refineResolvedData(data: string, dtoNames: Set<string>): { out: string | null; kind: 'exact' | 'loose' | 'drop' | 'none' } {
  // R3：含 any / Record<string, any> → 弱类型，降级 unknown 并登记。可空位不是弱类型
  // 信号，把它连整个内联对象一起弃掉只会让契约退化成 unknown。本刀只保证「推导面里
  // 活着的 `| null` 不被丢」；可空位能在推导面活着，前提是 `getProgram()` 打开了
  // `strictNullChecks`（见本文件 getProgram）。
  if (/Record<string,\s*any>|\bany\b/.test(data)) return { out: null, kind: 'loose' }
  // R2：含 Lucid 模型名（无 DTO 形态）→ 弱，降级并登记。
  // 例外（丁批追补）：命中的名字若**已在名册**（transformer DTO 或本批的服务层类型闭包
  // 收割）＝它是一枚有顶层声明、消费端可解析的具名类型，不是裸模型出网。旧判据按前缀词表裸匹配，
  // `Team`／`Item`／`Task`／`Point`… 这些前缀会把 `TeamSummary` 这类服务层类型名误判成 Lucid 模型
  // 其出参闭包里 `TeamSummary` 撞上 `Team` 前缀）。真 Lucid 模型名永远不会落进名册，
  // 故本条例外只摘掉假阳性，判据本体（裸模型面＝弱型）不放宽。
  LUCID_MODEL_RE.lastIndex = 0
  for (const m of data.matchAll(LUCID_MODEL_RE)) {
    if (!dtoNames.has(m[1] ?? '')) return { out: null, kind: 'loose' }
  }
  // 结构化的内联类型（非 any / 非裸模型）→ 可作松散 out
  if (data.startsWith('{') || data.startsWith('[')) return { out: data, kind: 'loose' }
  // 简单标量（number/string/boolean 等）→ 可用
  if (/^(?:number|string|boolean|any\[\]|\[\]|Record<string,[^>]+>)/.test(data)) return { out: data, kind: 'loose' }
  // 具名类型引用面（丁批新增）：走到这里说明 R5 已放行＝`data` 里每枚大写名都在
  // dtos.d.ts 落了声明（transformer DTO 或本批的服务层闭包收割），按真名出网就是精确契约。
  // 旧判据在末尾只认 `{…}`／`[…]`／标量三种形态，`XprjBillDetailResult` 这类裸名引用一律 'drop'
  // ——不是它不真，是生成器不认这种形状。
  if (/^[A-Z]/.test(data)) return { out: data, kind: 'exact' }
  return { out: null, kind: 'drop' }
}

/** 括号计数法提取 `export const NAME = { ... }` 的块文本（比正则闭包匹配更稳） */
function extractBraceBlock(content: string, name: string): string | null {
  const startMatch = content.search(new RegExp(`export const ${name}\\b`))
  if (startMatch < 0) return null
  // 起算点必须落在**赋值号之后**的左括号：声明带类型标注时（如
  // `ACTION_TO_HANDLER: Record<string, { module: any; method: string }> = { …`），
  // 声明名之后的第一个 `{` 在标注内部，从它计数取到的是标注文本而非对象字面量，
  // 下游按行匹配 `'x': { module: … }` 恒零命中 ⇒ 显式 handler 映射静默解析成空表。
  const assign = /=\s*\{/.exec(content.slice(startMatch))
  if (!assign) return null
  const openIdx = startMatch + assign.index + assign[0].length - 1
  let depth = 0
  for (let i = openIdx; i < content.length; i++) {
    const c = content[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return content.slice(openIdx + 1, i)
    }
  }
  return null
}

/** 解析 ACTION_TO_HANDLER：action → { module(Ctrl 变量名), method } */
function parseHandlerMap(): Record<string, { module: string; method: string }> {
  const regDestruct: Record<string, { module: string; method: string }> = {}
  let content: string
  try { content = fs.readFileSync(API_REGISTRY, 'utf-8') } catch { return regDestruct }
  const block = extractBraceBlock(content, 'ACTION_TO_HANDLER')
  if (!block) return regDestruct
  for (const line of block.split('\n')) {
    const m = line.match(/'([^']+)':\s*\{\s*module:\s*(\w+),\s*method:\s*'(\w+)'/)
    if (m) regDestruct[m[1] ?? ''] = { module: m[2] ?? '', method: m[3] ?? '' }
    else {
      const m2 = line.match(/'([^']+)':\s*\{\s*module:\s*(\w+),\s*method:\s*(\w+)/)
      if (m2) regDestruct[m2[1] ?? ''] = { module: m2[2] ?? '', method: m2[3] ?? '' }
    }
  }
  return regDestruct
}

/** 解析 ACTION_TO_MODULE：前缀 → 模块源文件绝对路径（经 registry 的 import 别名换算） */
function parseModuleMap(): Record<string, string> {
  const map: Record<string, string> = {}
  let content: string
  try { content = fs.readFileSync(API_REGISTRY, 'utf-8') } catch { return map }
  const block = extractBraceBlock(content, 'ACTION_TO_MODULE')
  if (!block) return map
  const imports = registryImports()
  for (const line of block.split('\n')) {
    // 值必须命中 registry 的 `import * as` 别名才收：旧判据靠 `*Ctrl` 尾缀认模块，
    // 注释行与未知形态因"别名不在册"自然跳过，不需再维护一份命名约定。
    const m = line.match(/(\w+):\s*(\w+)/)
    if (!m || !imports[m[2] ?? '']) continue
    map[m[1] ?? ''] = imports[m[2] ?? ''] ?? ''
  }
  return map
}

/**
 * ESM 说明符 → 磁盘源文件路径。源码里 import 一律写 `./GoodsController.js`（NodeNext 口径），
 * 文件不存在时仍返回 `.ts` 形，由调用方经 `program.getSourceFile()` 的空返回判不可达。
 */
function resolveModuleSpecifier(spec: string, fromFile: string): string {
  const base = path.resolve(path.dirname(fromFile), spec).replace(/\.js$/, '')
  if (fs.existsSync(`${base}.ts`)) return `${base}.ts`
  if (fs.existsSync(path.join(base, 'index.ts'))) return path.join(base, 'index.ts')
  return `${base}.ts`
}

/**
 * 去掉 Ctrl 尾 + `.ts`」在 `app/controllers/` **平铺目录**里找文件，于是
 *  · ACTION_TO_HANDLER 里 27 枚 `module: XprjDomain` 被换算成不存在的 `controllers/XprjDomain.ts`，
 * 两条路都拿不到 handler ⇒ 这些 action 从未获得过一次推导机会，产物里自然没有 out。
 * 按 registry 自己的 import 面换算＝别名与落点同源，域拆分／改名不再需要生成器跟着记一份表。
 */
function parseRegistryImports(): Record<string, string> {
  const map: Record<string, string> = {}
  let content: string
  try { content = fs.readFileSync(API_REGISTRY, 'utf-8') } catch { return map }
  for (const m of content.matchAll(/^import \* as (\w+) from '([^']+)'/gm)) {
    map[m[1] ?? ''] = resolveModuleSpecifier(m[2] ?? '', API_REGISTRY)
  }
  return map
}

/** registry import 面按进程缓存（每条 action 都要查一次，重复 readFileSync 纯属浪费） */
let _registryImports: Record<string, string> | null = null
function registryImports(): Record<string, string> {
  if (!_registryImports) _registryImports = parseRegistryImports()
  return _registryImports
}

/** 模块别名 → 源文件绝对路径；别名不在 registry import 面里时回落旧口径（controllers 平铺 Name.ts） */
function moduleVarToPath(moduleVar: string): string {
  const fromRegistry = registryImports()[moduleVar]
  if (fromRegistry) return fromRegistry
  return path.join(CONTROLLER_DIR, `${moduleVar.replace(/Ctrl$/, 'Controller')}.ts`)
}

/** 建立一个 TS Program，缓存（System 默认可增量） */
let _program: ts.Program | null = null
function getProgram(): ts.Program {
  if (_program) return _program
  const rootNames: string[] = []
  for (const f of fs.readdirSync(CONTROLLER_DIR)) {
    if (f.endsWith('.ts') && !f.startsWith('Api')) rootNames.push(path.join(CONTROLLER_DIR, f))
  }
  // 它的 SourceFile ⇒ 别名解析出来后仍会静默 continue。把 registry import 到的每个模块都设为根，
  // 落点集合＝registry 认定的模块集合（多设根只扩大 program，不影响 typeToString 的取型与打印）。
  for (const p of Object.values(registryImports())) {
    if (fs.existsSync(p)) rootNames.push(p)
  }
  _program = ts.createProgram({
    rootNames,
    options: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      esModuleInterop: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      // 步骤②（老板逐字「开 strictNullChecks」）：`strict: false` 单独会把 `'x' | null`
      // 塌成 `"x"`，令 out 里的可空位在推导面被吞掉（契约印成非空＝撒谎）。故在 `strict: false`
      // 之下单独打开 strictNullChecks 补回可空位，其余 strict 子项（noImplicitAny 等）仍关闭。
      // 下面两行须**保持相邻**——它们是 tests/test_contract_nullable_guard.py 的恒等锚点（禁回潮守卫）。
      strict: false,
      strictNullChecks: true,
    },
  })
  return _program
}

/**
 * 解析 action → controller 文件/方法名（显式 ACTION_TO_HANDLER 优先；否则前缀+尾段）。
 * 返回 { file, method }；方法名做了一次「小驼峰化」尝试（access 一个不存在的 key 会在运行时
 * 404，所以这里保守：找不匹配函数就直接返回，由上层判定无 handler）。
 * 注意：tokenize 小驼峰化仅对「纯小写尾段」进行（如 schedule.assign → scheduleAssign）；
 * 若尾段本身含大写（如 userRole.byUser → byUser），保持原样即可命中导出。
 */
function resolveHandlerFile(action: string): { file: string; method: string } | null {
  const dotIdx = action.indexOf('.')
  if (dotIdx < 0) return null
  const prefix = action.slice(0, dotIdx)
  const tail = action.slice(dotIdx + 1)

  // 显式映射优先（module 是 registry 的 import 别名，落点由 moduleVarToPath 换算）
  const explicit = parseHandlerMap()[action]
  if (explicit) return { file: moduleVarToPath(explicit.module), method: explicit.method }

  // 前缀 → 模块（已是绝对路径）
  const moduleFile = parseModuleMap()[prefix]
  if (!moduleFile) return null

  // 尾段小驼峰化（纯小写时）：schedule.assign → scheduleAssign
  let method = tail
  if (/^[a-z0-9_]+$/.test(tail) && !tail.includes('_')) {
    method = tail.split('.').map((s) => (s[0] ?? '').toUpperCase() + s.slice(1)).join('')
    // 首字母小写（保持驼峰手写习惯）：scheduleAssign（schedule 首字小写）
    method = (method[0] ?? '').toLowerCase() + method.slice(1)
  }
  return { file: moduleFile, method }
}

/**
 * 在源文件里找名为 `name` 的导出函数声明；命不中时沿 `export { … } from` 递归到定义文件。
 *
 *  的拆域裁定做成**纯 re-export 聚合面**（23 行 `export { goods, … } from './GoodsController.js'`，
 * 零逻辑），旧解析器只在文件里 `ts.forEachChild` 找 FunctionDeclaration ⇒ 聚合面恒空手。
 * 沿说明符追到定义文件后，取型与打印都发生在**真实 handler** 上，契约面不因拆分而退化。
 * 只认具名 re-export（`export { a as b } from` 按导出名命中、取本地名 `a`）；`export * from`
 * 在本仓聚合面里不存在，真出现了就是找不到 handler ⇒ 判无型（fail-closed，不猜）。
 */
function findHandlerFunction(
  sf: ts.SourceFile,
  name: string,
  seen: Set<string> = new Set(),
  depth = 0,
): ts.FunctionDeclaration | null {
  if (depth > 4 || seen.has(sf.fileName)) return null
  seen.add(sf.fileName)
  const program = getProgram()
  for (const node of sf.statements) {
    if (ts.isFunctionDeclaration(node) && node.name && node.name.text === name) return node
  }
  for (const node of sf.statements) {
    if (!ts.isExportDeclaration(node) || !node.moduleSpecifier) continue
    if (!ts.isStringLiteral(node.moduleSpecifier) || !node.exportClause) continue
    if (!ts.isNamedExports(node.exportClause)) continue
    for (const e of node.exportClause.elements) {
      if (e.name.text !== name) continue
      const local = e.propertyName ? e.propertyName.text : e.name.text
      const target = program.getSourceFile(
        resolveModuleSpecifier(node.moduleSpecifier.text, sf.fileName),
      )
      if (!target) return null
      const fn = findHandlerFunction(target, local, seen, depth + 1)
      if (fn) return fn
    }
  }
  return null
}

/**
 * 提取 handler 里的 response.json(...) 实参类型（P0 Step 3c 核心）。
 * 用 TS compiler 定位具名导出函数（聚合面经 re-export 追到定义文件，见 findHandlerFunction），
 * 函数体内找 CallExpression `response.json(...)`，取其第一个实参的类型字符串。
 */
function extractHandlerOutTypes(handlerMap: Record<string, { file: string; method: string }>): Record<string, string> {
  const out: Record<string, string> = {}
  if (!ENABLE_AUTO_OUT) return out
  const program = getProgram()
  const checker = program.getTypeChecker()

  const byFile: Record<string, string[]> = {}
  for (const [action, h] of Object.entries(handlerMap)) {
    if (!h || h.method.includes('.')) continue
    ;(byFile[h.file] ||= []).push(action)
  }

  for (const [file, actions] of Object.entries(byFile)) {
    const sf = program.getSourceFile(file)
    if (!sf) continue
    const fnOf: Record<string, ts.FunctionDeclaration | null> = {}
    const handlerOf = (name: string): ts.FunctionDeclaration | null =>
      name in fnOf ? (fnOf[name] ?? null) : (fnOf[name] = findHandlerFunction(sf, name))
    for (const action of actions) {
      const fn = handlerOf(handlerMap[action]?.method ?? '')
      if (!fn) continue
      const ranged: string[] = []
      // visit 内 node.arguments[i] 的 ! 由各自 length 条件保证索引在界内
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
          const callee = node.expression
          const arg0 = node.arguments[0]
          const arg1 = node.arguments[1]
          if (
            ts.isPropertyAccessExpression(callee) &&
            callee.name.text === 'json' &&
            arg0
          ) {
            const t = checker.getTypeAtLocation(arg0)
            const text = checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation)
            ranged.push(text)
          }
          //   `controllers/XprjController.ts::ok` 两份同形态；Warranties 域同源）。
          //   这类 handler 体里根本没有 `response.json(...)` 实参，旧判据看不见出参面 ⇒ 该 action 落成
          //   显式返回类型注记，只是包封那一层把出口藏了）。
          //   只认「具名 `ok` ＋恰好两枚实参＋首参是 `.response` 属性访问」：放宽成「任意两参调用取
          //   第二参」会把 `Object.assign(a, b)`／`eq(x, y)` 之类当出口＝往契约里写假型。
          if (
            ts.isIdentifier(callee) &&
            callee.text === 'ok' &&
            node.arguments.length === 2 &&
            arg0 && ts.isPropertyAccessExpression(arg0) &&
            arg0.name.text === 'response' &&
            arg1
          ) {
            const t = checker.getTypeAtLocation(arg1)
            ranged.push(checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation))
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(fn)
      // 取第一个 json 实参（单个 handler 通常只有一个响应出口；多出口时取最长者）
      if (ranged.length === 0) continue
      out[action] = ranged.sort((a, b) => b.length - a.length)[0] ?? ''
    }
  }
  return out
}

/** P0：合并手工表 + 自动推导 → 最终 out 映射；并产出待补清单与服务层类型收割面 */
function buildFinalOutTypes(
  manual: Record<string, string>,
  allActions: Set<string>,
  dtoNames: Set<string>,
): { merged: Record<string, string>; harvested: Record<string, string> } {
  // 对所有 action 做 handler 解析（能解析到的才有推导机会），手工表外自动补推导
  const handlerMap: Record<string, { file: string; method: string }> = {}
  for (const action of [...Object.keys(manual), ...allActions]) {
    const h = resolveHandlerFile(action)
    if (h) handlerMap[action] = h
  }
  const autoRaw = extractHandlerOutTypes(handlerMap)

  const merged: Record<string, string> = { ...manual }
  const todo: Array<{ action: string; reason: string; derived: string }> = []
  const harvested: Record<string, string> = {}
  for (const [action, raw] of Object.entries(autoRaw)) {
    if (merged[action]) continue // 手工表优先，不覆盖
    // 服务层类型闭包收割：仅在「R5 因未解析名字弃投」时尝试，救场失败逐枚撤回（判据见 harvestTypeClosure）
    const dataForHarvest = unwrapData(raw)
    const added = new Set<string>()
    if (dataForHarvest) {
      const roots = referencedTypeNames(stripComments(dataForHarvest), dtoNames)
      if (roots.length > 0) harvestTypeClosure(roots, dtoNames, harvested, added)
    }
    const refined = refineOut(raw, dtoNames)
    if (refined.out) {
      merged[action] = refined.out
      // R5 按成员剪枝：部分 out 被采纳时，被摘的顶层成员仍须登记
      // 待补清单＝不静默蒸发；P1 补 transformer／收割通后本行随整条 out 一并消解。
      if (refined.pruned && refined.pruned.length > 0) {
        todo.push({ action, reason: `R5 按成员剪枝：摘除 ${refined.pruned.join('｜')}`, derived: raw.slice(0, 120) })
      }
      continue
    }
    if (added.size > 0) {
      for (const name of added) {
        delete harvested[name]
        dtoNames.delete(name)
      }
    }
    if (refined.kind === 'loose') todo.push({ action, reason: 'out 弱类型', derived: raw.slice(0, 120) })
    else if (refined.kind === 'drop') todo.push({ action, reason: '无法收敛', derived: raw.slice(0, 120) })
  }
  // 待补清单落盘（`--out-dir` 漂移闸模式跳过：带时间戳、非可比对内容面，且禁对仓库侧写副作用）
  if (!OUT_DIR) try {
    fs.mkdirSync(path.dirname(TODO_LIST_FILE), { recursive: true })
    const lines = ['# 契约 out 待补清单（P0 生成，供 P1 补 transformer 用）', '', `> 生成时间：${new Date().toISOString()} ｜ out 总数：${Object.keys(merged).length} ｜ 手工：${Object.keys(manual).length} ｜ 推导：${Object.keys(autoRaw).length}`, '', '| action | 原因 | 推导出 |', '|---|---|---|']
    for (const t of todo) lines.push(`| ${t.action} | ${t.reason} | \`${t.derived}\` |`)
    fs.writeFileSync(TODO_LIST_FILE, lines.join('\n'), 'utf-8')
  } catch { /* 待补清单非关键路径 */ }
  return { merged, harvested }
}

// ---- Step 4: 组装 d.ts ----
/**
 * union 发射次序归一。
 *
 * TS checker 打印 union 时按成员的内部 typeId 排序，而 typeId 取决于该类型在本轮编译里
 * 被创建的先后 ⇒ 改动一个无关的 validator 文件，另一条 action 的 `"a" | "b"` 会整体换位
 * （实测于 `request.create` 的 `type`）。契约文件是三端共读的字节面，内容漂移闸
 * （`tests/test_action_contract_freshness.py`）要可信，前提＝同输入必同字节、无关输入
 * 不产生无关差异，故发射前按「成员字典序，`null`／`undefined` 置末」重排。
 *
 * 切分只在括号深度 0 生效：`{}`／`[]`／`()`／`<>` 内部递归处理（对象逐属性、元组与泛型
 * 实参逐逗号段），属性键序保持源序。函数类型（顶层 `=>`）与条件类型（顶层 `? … :`）
 * 形态一律**不重排并打警告**——宁缺毋滥，把这类形态按 `|` 切开重排会产出损坏类型。
 */
function splitAtDepth0(text: string, sep: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      cur += c
      i++
      for (; i < text.length; i++) {
        cur += text[i]
        if (text[i] === '\\') { cur += text[++i]; continue }
        if (text[i] === q) break
      }
      continue
    }
    if (c === '{' || c === '[' || c === '(' || c === '<') { depth++; cur += c; continue }
    if (c === '}' || c === ']' || c === ')' || c === '>') { depth--; cur += c; continue }
    if (c === '=' && text[i + 1] === '>') { cur += '=>'; i++; continue }
    if (depth === 0 && c === sep) { out.push(cur); cur = ''; continue }
    cur += c
  }
  out.push(cur)
  return out
}

/** 找到与 text[openIdx]（必须为开括号）配对的闭括号下标；找不到返 -1 */
function matchingClose(text: string, openIdx: number): number {
  const pairs: Record<string, string> = { '{': '}', '[': ']', '(': ')', '<': '>' }
  const close = pairs[text[openIdx] ?? '']
  if (!close) return -1
  let depth = 0
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      i++
      for (; i < text.length; i++) { if (text[i] === '\\') { i++; continue }; if (text[i] === q) break }
      continue
    }
    if (c === text[openIdx]) depth++
    else if (c === close) { depth--; if (depth === 0) return i }
    else if (c === '=' && text[i + 1] === '>') i++
  }
  return -1
}

/** 重排禁忌形态：成员里出现顶层 `=>` 或顶层 `? … :`（条件类型）即不重排 */
function hasUnsafeTopShape(member: string): boolean {
  if (splitAtDepth0(member, '=').length > 1) return true
  let depth = 0
  let seenQ = false
  for (let i = 0; i < member.length; i++) {
    const c = member[i]
    if (c === '{' || c === '[' || c === '(' || c === '<') depth++
    else if (c === '}' || c === ']' || c === ')' || c === '>') depth--
    else if (c === '=' && member[i + 1] === '>') i++
    else if (depth === 0 && c === '?') seenQ = true
    else if (depth === 0 && c === ':' && seenQ) return true
  }
  return false
}

const _unionSkipWarned = new Set<string>()

function unionMemberRank(m: string): number {
  if (m === 'null') return 2
  if (m === 'undefined') return 3
  return 0
}

function compareUnionMembers(a: string, b: string): number {
  const ra = unionMemberRank(a), rb = unionMemberRank(b)
  if (ra !== rb) return ra - rb
  return a < b ? -1 : a > b ? 1 : 0
}

/** 保序归一：只改类型串本体，前后空白原样留着（重建容器时不吞分隔符两侧的空格） */
function normKeepWs(s: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s)
  if (!m) return s
  return (m[1] ?? '') + normalizeUnionOrder(m[2] ?? '') + (m[3] ?? '')
}

/** 第一个「括号深度 0」处的冒号下标（索引签名 `[key: string]: T` 的键内冒号不得当类型分界）；无则 -1 */
function indexOfColonAtDepth0(text: string): number {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      i++
      for (; i < text.length; i++) { if (text[i] === '\\') { i++; continue }; if (text[i] === q) break }
      continue
    }
    if (c === '{' || c === '[' || c === '(' || c === '<') depth++
    else if (c === '}' || c === ']' || c === ')' || c === '>') depth--
    else if (c === '=' && text[i + 1] === '>') i++
    else if (depth === 0 && c === ':') return i
  }
  return -1
}

/** 处理一个「无顶层 `|`」片段里的嵌套容器 */
function normalizeNested(member: string): string {
  let out = ''
  for (let i = 0; i < member.length; i++) {
    const c = member[i]
    if (c === '{') {
      const end = matchingClose(member, i)
      if (end < 0) { out += member.slice(i); return out }
      const props = splitAtDepth0(member.slice(i + 1, end), ';')
      const normProps = props.map((p) => {
        const idx = indexOfColonAtDepth0(p)
        if (idx < 0) return normKeepWs(p)
        return p.slice(0, idx + 1) + normKeepWs(p.slice(idx + 1))
      })
      out += '{' + normProps.join(';') + '}'
      i = end
      continue
    }
    if (c === '[' || c === '(' || c === '<') {
      const end = matchingClose(member, i)
      if (end < 0) { out += member.slice(i); return out }
      const inner = member.slice(i + 1, end)
      const parts = splitAtDepth0(inner, ',')
      out += c + parts.map((p) => normKeepWs(p)).join(',') + member[end]
      i = end
      continue
    }
    out += c
  }
  return out
}

/** 入口：把一个类型串的所有 union 归一为确定次序（不可安全重排者原样保留并告警一次） */
function normalizeUnionOrder(raw: string): string {
  const text = raw.trim()
  if (!text) return raw
  const members = splitAtDepth0(text, '|')
  const normalized = members.map((m) => normalizeNested(m.trim()))
  if (members.length > 1) {
    if (normalized.some(hasUnsafeTopShape)) {
      if (!_unionSkipWarned.has(text)) {
        _unionSkipWarned.add(text)
        console.warn(`   ⚠️ union 含函数／条件类型形态，跳过次序归一：${text.slice(0, 100)}`)
      }
      return raw
    }
    normalized.sort(compareUnionMembers)
  }
  return normalized.join(' | ')
}

function generateDts(
  allActions: Set<string>,
  bindings: Record<string, any>,
  typeMap: Record<string, string>,
  outTypes: Record<string, string>,
  dtoNames: Set<string>
): string {
  const lines: string[] = [
    '// ───────────────────────────────────────────────────────────────',
    '// action-contract.d.ts — 自动生成，勿手动修改',
    '// Source: server/app/validators/*_ACTIONS + ApiController ACTION_META',
    '// + server/app/transformers/*.ts 的 DTO interface → out 精确映射',
    '// Generator: server/scripts/gen_action_types.ts (TS compiler API)',
    `// Toolchain: typescript ${ts.version}（值位 union 的成员集与可选位的 null／undefined 由编译器打印，`,
    '//    跨版本重生成会整档重排并翻转必填／可空渲染＝口径漂移。改 toolchain 必须与重生成同批，',
    '//    对账判据见 tests/test_action_contract_freshness.py 段 4）',
    '// ⚠️ 纯 TS 类型，无外部依赖；未映射 action 的 out 保持 unknown',
    '// ───────────────────────────────────────────────────────────────',
    '',
  ]

  // P1：out 引用的 DTO 必须 import，否则三端 tsc 靠 skipLibCheck 把
  // XxxRowDTO 等全部静默降级为 any——精确类型根本没到达前端（契约撒谎不如 unknown）。
  // 从 out 文本收集所有 `XxxDTO` 名 → `import { type XxxDTO, ... } from './dtos'`。
  // 若某 out 引用了 dtos.d.ts 里不存在的 DTO，import 会让 tsc 显式报错（fail-fast），
  // 而非静默 any —— 这正是待补清单之外的最后一道闸。
  // 第二类同闸收口（实测于 `audit.schedule_flow`）：收割进 dtos.d.ts 但**不以
  // `DTO` 结尾**的 interface 名（`ScheduleFlowCursor` 同族）原先匹配不到 `\w+DTO`，于是
  // 该名字在 action-contract.d.ts 里既没声明也没 import——skipLibCheck 不查 .d.ts，
  // 于是 out 的这一位静默成 any，手工登记反而继续撒谎。判据＝凡 `dtoNames` 里的名字出现在
  // 任一 out 中即落 import；`*DTO` 形态仍照旧**无条件**落 import（保留缺名时的 fail-fast）。
  // 但「无条件」的范围＝**已发射的 action**：手工表里留着批C-2 更名前的 `category.*` 两行
  // （指向早不存在的 `CategoryDTO`，该域 action key 已全量切到 `purpose.*`），旧收集器把整张表都
  // 扫一遍 ⇒ 产物 import 了一枚 dtos.d.ts 查无此型的名字（实测 `tsc --skipLibCheck false` 报
  // TS2305，HEAD 版产物同现＝既存缺陷、非本批引入）。未发射的条目不该进 import＝少一枚假名；
  // 已发射条目仍照旧无条件落 import，缺名时的 fail-fast 语义一字未动。
  // 片 2（乙档）：共享基底的 `in` 形状。基底行已从 ActionContractEntry 摘掉，此常量只用于
  //   给「推导不出精确 in」的 action 逐条显式打印等价形状，使其类型面与删基底前逐字一致。
  //   ⚠ 它与「逐 action 精确 override」是**互斥**的：凡生成器推导出精确 in 的 action 都走
  //   override 分支、不再落这枚基底，从而让键名防 typo 在那批 action 上第一次真正生效。
  const BASE_IN = 'Record<string, unknown>'
  const referencedDtos = new Set<string>()
  for (const [action, out] of Object.entries(outTypes)) {
    if (!allActions.has(action)) continue
    for (const m of out.matchAll(/\b(\w+)\b/g)) {
      const name = m[1] ?? ''
      if (name.endsWith('DTO') || dtoNames.has(name)) referencedDtos.add(name)
    }
  }
  if (referencedDtos.size > 0) {
    lines.push(`import type { ${[...referencedDtos].sort().join(', ')} } from './dtos'`)
    lines.push('')
  }

  lines.push('/** 单个 action 的契约 */')
  //   成因＝基底 `in: Record<string, unknown>` 与逐 action override 是**交叉（&）非替换**，
  //   索引签名兜住任意键 ⇒ 读一个不存在的键静默得 `unknown`，三端键名防 typo 全是假的
  //   （片 0 探针实证＝`approval_idiots` 不报错）。删掉基底那行后，有 override 的 action
  //   其 `in` 才第一次真正产生编译期约束；无 override 的 action 由生成器逐条显式印出
  //   等价基底形状，行为与删前逐字一致（宽松面不动＝不为降数而把未 derivation 的面
  //   一起判红，那会一次性炸出几百处噪音红并掩盖真缺陷）。
  lines.push('export interface ActionContractEntry {')
  lines.push('  /** action 出参（Transformer 返回类型；未精确映射时为 unknown） */')
  lines.push('  out: unknown')
  lines.push('}')
  lines.push('')
  lines.push('/** 全局 ActionContract 接口 */')
  lines.push('export interface ActionContract {')

  const sorted = [...allActions].sort()
  
  for (const action of sorted) {
    const bound = bindings[action]
    const preciseIn = typeMap[action]
    const preciseOut = outTypes[action]
    
    // 组合 override（片 2 乙档＝显式化）：
    //   基底的 `in` 已摘掉，故**每个 action 都必须显式落一枚 `in`**——推导出精确形状者落精确
    //   形状（第一次真正产生编译期键名约束），推导不出者显式落等价基底 `Record<string, unknown>`
    //   （宽松面与删前逐字一致 ⇒ 不为收敛读数而把这批一起判红，那只会造噪音掩盖真缺陷）。
    const overrides: string[] = []
    if (preciseIn && preciseIn !== 'Record<string, unknown>') {
      overrides.push(`in: ${normalizeUnionOrder(preciseIn.replace(/\n\s*/g, ' '))}`)
    } else {
      overrides.push(`in: ${BASE_IN}`)
    }
    if (preciseOut) {
      overrides.push(`out: ${normalizeUnionOrder(preciseOut)}`)
    }
    
    // schema 溯源注记（沿用原有形态，供对账闸 `--check` 与人工复核）：无论走精确 in 还是
    //   显式基底，都把该 action 绑定的 validator schema 标在行尾。
    const schemaNote = bound ? `  // schema: ${bound.file.replace('.ts', '')}.${bound.schema}` : ''
    lines.push(`  '${action}': ActionContractEntry & { ${overrides.join('; ')} }${schemaNote}`)
  }
  
  lines.push('}')
  lines.push('')
  lines.push('/** 所有 action 名的联合类型 */')
  lines.push('export type ActionName = keyof ActionContract')
  lines.push('')
  
  return lines.join('\n')
}

// ---- Main ----
console.log('📋 Step 1: 扫描 ACTION_META...')
const allActions = parseActionMeta()
console.log(`   ${allActions.size} actions`)

console.log('📋 Step 2: 扫描 validator _ACTIONS 绑定...')
const bindings = parseActionBindings()
console.log(`   ${Object.keys(bindings).length} bindings`)

console.log('📋 Step 3: 尝试 TS compiler API 提取...')
let typeMap: Record<string, string> = {}
try {
  typeMap = extractTypeStrings(bindings)
  console.log(`   提取了 ${Object.keys(typeMap).length} 个类型`)
  // 打印前 5 个看看质量
  let i = 0
  for (const [k, v] of Object.entries(typeMap)) {
    if (i++ >= 5) break
    console.log(`   ${k}: ${v.slice(0, 120)}`)
  }
} catch (e) {
  console.warn(`   TS API 提取失败（${(e as Error).message}），走保守模式`)
}

console.log('📋 Step 3a: 闸门检查——入参类型是否退化成「键集不可静态判定」...')
// 拦在写盘之前：一旦某个已绑定 schema 的 action 的 `in` 落成顶层索引签名／无键集 Record，
// 写进产物的就是「什么键都合法」的类型，而 `tools/survey_contract_in_blast.js` 的越键闸会
// 对该 action 整族跳过（`objectLiteralTypeKeys` 记 index-signature → `keys-unknown` continue），
// `tests/caller_key_excess_baseline.json` 里它的条目静默消失——闸门无声变空壳。故 exit 1。
{
  const degenerate = findDegenerateInTypes(typeMap, Object.keys(bindings))
  if (degenerate.length > 0) {
    console.error(`\n✋ [gen_action_types] fail-closed：${degenerate.length} 个已绑定 schema 的 action，入参类型退化＝契约键集不可静态判定`)
    for (const a of degenerate) {
      const b = bindings[a]
      const t = (typeMap[a] || '').replace(/\s+/g, ' ')
      console.error(
        `   · ${a} — schema: ${b ? `${b.file}.${b.schema}` : '(无绑定)'} — in: ${t.slice(0, 160)}${t.length > 160 ? '…' : ''}`,
      )
    }
    console.error(
      `   兜底文本 \`${FALLBACK_IN_TYPE}\` 也算退化：它等于「声明了 schema 却没取到键集」，` +
        `下游一律放行。`,
    )
    console.error('   出路（勿在此放宽判据）：把 validator 里的 schema 写成显式具名键的 vine.object({...})，')
    console.error('     可选键用 .optional()；2026-10-03 实证过一次——`dates` 用 vine.array(vine.string()).required()')
    console.error('     会让 typeToString 落穿到底层约束，产出 `{ [x: string]: any; }`。')
    console.error('   守卫：server/tests/gen_action_types_in_guard.spec.ts（三态自证：退化必红／正常态不误伤）。\n')
    process.exit(1)
  }
  console.log(`   ✅ 0 个退化（已绑定 ${Object.keys(bindings).length} 个 action 的 in 键集均可静态判定）`)
}

console.log('📋 Step 3b: 闸门检查——controller Transformer 覆盖 vs EXACT_OUT_TYPES...')
const { usedTransformers, usedDtos } = scanAllTransformerUsage()
console.log(`   controllers 里用了 ${usedTransformers.size} 个 Transformer`)
for (const tf of [...usedTransformers].sort()) {
  const dto = transformerToDto(tf)
  const hasOutMapping = [...usedDtos].some(d => d === dto)
  const hasDtoFile = fs.existsSync(path.resolve(TRANSFORMER_DIR, tf.replace('Transformer', '') + '.ts'))
  if (hasOutMapping) {
    console.log(`   ✅ ${tf} → ${dto}（EXACT_OUT_TYPES 已登记）`)
  } else if (hasDtoFile) {
    console.warn(`   ⚠️  ${tf} → ${dto}（有 DTO 但 EXACT_OUT_TYPES 未登记）`)
  } else {
    console.log(`   ⚪ ${tf}（无独立 DTO，跳过）`)
  }
}
// 反向：EXACT_OUT_TYPES 里登记了但 controller 没用到
for (const dtoName of usedDtos) {
  const tfName = dtoName.replace('DTO', 'Transformer')
  if (!usedTransformers.has(tfName)) {
    console.warn(`   🟡 ${dtoName}: EXACT_OUT_TYPES 登记了，但 controller 没发现 ${tfName} 调用（可能是间接用）`)
  }
}

console.log('📋 Step 3c: P0 自动推导 out（response.json 实参 + 收敛规则）...')
const _dtosForRefine = extractDtos()
const _dtoNames = new Set(Object.keys(_dtosForRefine))
/**
 * dtos.d.ts 自证闭合腿（批 L-52 立）：`extractDtos` 只认 `export interface`，而 transformer 里的
 * interface 可以引用一枚 `export type` 别名（联合词表／枚举）。那枚别名既不在 DTO 名册、又不出现在
 * 任何 out 文本里 ⇒ 闭包收割的根里没有它 ⇒ 产物落一枚**悬空引用**＝消费端 `skipLibCheck` 下静默 any。
 *   把别名留在产物名册外（接线时由 `tests/test_contract_type_resolution.py` ① 抓到，非事后补论；
 * 判据＝对每枚 DTO 声明文本再走一次**同一枚** fail-closed 收割器（`harvestTypeClosure`：
 *   同名多形态／找不到声明＝整条不搬，绝不猜），把 interface 的依赖闭包补齐。
 * 逐枚 roots＝一枚坏名字不牵连其余面；补不进的那枚照旧由 ① 拦成红，不静默放行。
 */
const _dtoClosure: Record<string, string> = {}
{
  const _closureAdded = new Set<string>()
  for (const [name, def] of Object.entries(_dtosForRefine)) {
    const roots = referencedTypeNames(stripComments(def), new Set([..._dtoNames, ..._closureAdded]))
    if (roots.length === 0) continue
    if (harvestTypeClosure(roots, _dtoNames, _dtoClosure, _closureAdded) === null) {
      console.warn(`   🟡 DTO ${name} 的依赖闭包收割失败（拒收名册见下）→ 产物可能悬空，由 test_contract_type_resolution ① 拦`)
    }
  }
  if (Object.keys(_dtoClosure).length > 0) {
    console.log(`   DTO 依赖闭包补齐: ${Object.keys(_dtoClosure).length} 枚别名（interface 引用到、但不在 DTO 名册里）`)
  }
}
const { merged: finalOutTypes, harvested: _harvestedByOut } = buildFinalOutTypes(EXACT_OUT_TYPES, allActions, _dtoNames)
// 两段收割同源不重复：`harvestTypeClosure` 把已搬名字并入 `dtoNames`，out 侧再引用到时不会再搬第二份
const _serviceTypes = { ..._dtoClosure, ..._harvestedByOut }
console.log(`   合并后 out 映射: ${Object.keys(finalOutTypes).length} 个 action（手工 ${Object.keys(EXACT_OUT_TYPES).length} + 推导 ${Object.keys(finalOutTypes).length - Object.keys(EXACT_OUT_TYPES).length}）`)
console.log(`   服务层类型闭包收割: ${Object.keys(_serviceTypes).length} 枚（搬进 dtos.d.ts，契约按真名引用）`)
{
  const refusals = Object.entries(_harvestRefusals)
  if (refusals.length > 0) {
    console.log(`   收割拒收（闭包不完整，整条不搬）: ${refusals.length} 枚`)
    for (const [name, why] of refusals.slice(0, 12)) console.log(`     · ${name} — ${why}`)
  }
}

console.log('📋 Step 4: 生成 action-contract.d.ts...')
console.log(`   精确 out 映射: ${Object.keys(finalOutTypes).length} 个 action`)
const dts = generateDts(allActions, bindings, typeMap, finalOutTypes, _dtoNames)
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true })
fs.writeFileSync(OUT_FILE, dts, 'utf-8')
console.log(`✅ 写入 ${OUT_FILE} (${dts.length} bytes)`)

console.log('📋 Step 5: 提取 Transformer DTO...')
let dtos: Record<string, string> = _dtosForRefine
if (Object.keys(dtos).length === 0) {
  try {
    dtos = extractDtos()
    console.log(`   提取了 ${Object.keys(dtos).length} 个 DTO`)
  } catch (e) {
    console.warn(`   DTO 提取失败（${(e as Error).message}）`)
  }
} else {
  console.log(`   复用 Step 3c 已提取的 ${Object.keys(dtos).length} 个 DTO`)
}

console.log('📋 Step 6: 生成 dtos.d.ts...')
const dtosDts = generateDtosDts(dtos, _serviceTypes)
fs.writeFileSync(OUT_DTOS_FILE, dtosDts, 'utf-8')
console.log(`✅ 写入 ${OUT_DTOS_FILE} (${dtosDts.length} bytes)`)
