// tools/survey_contract_in_blast.js — 契约层「键名定型」前置盘点：量测剥掉 `ActionContract` 的 `in` 基底后谁会被 TS 拦下
// 四组输出＝① 契约面自身（action 全集 / `in` 精确声明 / 无 `in` override 的基底条数，按域分布）
//          ② server 侧 handler 读键与契约 `in` 声明的三分类（整表缺 / 读了未声明键 / 安全）
//          ③ 两端调用壳（admin-web `post()` 与 miniprogram `call()`）实参键对契约的越界站点
//          ④ 生成器侧剥基底需动的位置（只点名 `server/scripts/gen_action_types.ts` 行号，本工具零修改）
// 判据单源＝本头注；取数全为现查静态解析（handler ↔ action 对应取 `server/app/api/registry.ts` 显式表＋前缀默认规则，
// 并跟进 barrel `export { } from` 再导出链；按域拆分且以目录 index 聚合出口的 controller 同轨解析）。明细落 gitignored 的 `scripts/tmp/`，工作树不留产物。
// 用法：node tools/survey_contract_in_blast.js [--check|--gate|--emit-keys <目录>] [--root <目录>]    （依赖 server/node_modules 的 typescript，只读不写库）
// --root 覆盖树根（默认仓库根），供守卫喂样本树；不带参数＝照旧打印全量盘点并写产物。
// --emit-keys <目录>＝把两端运行时白名单断言用的 `action-keys.generated.ts` 写到指定目录（产物只有这一份，
//   两端按字节同步）。白名单口径＝legalKeysOf()（契约 `in` ∪ defaults ∪ 实体 id 键）；裸基底 action 记 null 表示跳过。
//   另附 `ACTION_KNOWN_EXCESS`＝tests/caller_key_excess_baseline.json 按 action 聚合的既有越键键名（历史欠账，
//   运行时放行但单列，便于收敛时一眼看出还差哪几枚）。该模式与 --check／--gate 互斥。
// --check＝只跑「契约侧 *_ACTIONS 绑定 ↔ 运行时 validateSchema」对账（判据见 PART C 头注）：
//          全绿打印一行结论 exit 0；违规则逐条点名 exit 1；不读契约文件、不写产物文件。
// --gate＝两端「越键位点」防增量闸（判据见 PART G 头注，与 PART 3 同一份 legalKeysOf() 三路并集；
//          调用壳侧「实参键怎么取到」的静态可见性口径＝五路，见 Part 3 头注，批 X2 扩面后之判据单源）：
//          新增越键位点 exit 1 并逐条点名；基线位点已收敛判绿并提示重钉；不写产物文件。
// --gate --write＝按现查重钉基线件 tests/caller_key_excess_baseline.json（禁手填站点）。
const fs = require('fs')
const path = require('path')

const argv = process.argv.slice(2)
let CHECK = false
let GATE = false
let GATE_WRITE = false
let baselineArg = null
let rootArg = null
let emitKeysArg = null
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--check') { CHECK = true; continue }
  if (argv[i] === '--gate') { GATE = true; continue }
  if (argv[i] === '--emit-keys') {
    emitKeysArg = argv[++i]
    if (!emitKeysArg) { console.error('[survey] --emit-keys 需要一个输出目录参数'); process.exit(2) }
    continue
  }
  if (argv[i] === '--write') {
    if (!GATE) { console.error('[survey] --write 只与 --gate 联用（重钉两端越键位点基线件）'); process.exit(2) }
    GATE_WRITE = true
    continue
  }
  if (argv[i] === '--root') {
    rootArg = argv[++i]
    if (!rootArg) { console.error('[survey] --root 需要一个目录参数'); process.exit(2) }
    continue
  }
  if (argv[i] === '--baseline') {
    if (!GATE) { console.error('[survey] --baseline 只与 --gate 联用（喂替代基线件，供守卫做反证）'); process.exit(2) }
    baselineArg = argv[++i]
    if (!baselineArg) { console.error('[survey] --baseline 需要一个文件参数'); process.exit(2) }
    continue
  }
  console.error(`[survey] 未知参数：${argv[i]}（支持 --check / --gate [--write] [--baseline <文件>] / --emit-keys <目录> / --root <目录>）`)
  process.exit(2)
}
if (CHECK && GATE) { console.error('[survey] --check 与 --gate 互斥（两条闸各判各的面）'); process.exit(2) }
if (emitKeysArg && (CHECK || GATE)) { console.error('[survey] --emit-keys 与 --check／--gate 互斥（生成与判定各走各的通道）'); process.exit(2) }
const ROOT = rootArg ? path.resolve(rootArg) : path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'server', 'node_modules', 'typescript'))

// 站点身份键与明细行一律用 POSIX 相对路径。path.relative 在 Windows 上给反斜杠，而
// tests/** 的解析正则与 caller_key_excess_baseline.json（历史在 POSIX 机上钉）按 `/` 写
// ⇒ 活树站点会被整片判成「基线外新增」、越键明细同时解析成空集（本机实测）。
const relPosix = (p) => path.relative(ROOT, p).split(path.sep).join('/')

const CONTRACT = path.join(ROOT, 'packages', 'common', 'action-contract.d.ts')
const REGISTRY = path.join(ROOT, 'server', 'app', 'api', 'registry.ts')
const CTRL_DIR = path.join(ROOT, 'server', 'app', 'controllers')
const OUT_TXT = path.join(ROOT, 'scripts', 'tmp', 'contract-in-blast.txt')
// --gate 的基线件（git 跟踪，数值/站点禁手填，只允许 `--gate --write` 产出）
// --baseline <文件> 只给守卫做「假绿/假红」反证用（喂临时副本，禁碰仓库件）。
const CALLER_KEY_BASELINE = baselineArg
  ? path.resolve(baselineArg)
  : path.join(ROOT, 'tests', 'caller_key_excess_baseline.json')

const detail = []
function say(s) { detail.push(s) }

// ─────────────────────────────────────────────────────────────
// 工具：从「TS 对象类型字面量文本」取顶层键名
// ─────────────────────────────────────────────────────────────
function topLevelKeysOfObjectType(text) {
  // text 形如 `{ a?: string; b: { c: number }; }`；返回顶层键名数组
  const keys = []
  let depth = 0
  let i = 0
  const n = text.length
  while (i < n) {
    const ch = text[i]
    if (ch === '{' || ch === '(' || ch === '[' || ch === '<') { depth++; i++; continue }
    if (ch === '}' || ch === ')' || ch === ']' || ch === '>') { depth--; i++; continue }
    if (depth === 1 || (depth === 0 && ch !== '{' && i === 0)) {
      const m = /^([A-Za-z_$][\w$]*)\??\s*:/.exec(text.slice(i))
      if (m) { keys.push(m[1]); i += m[0].length; continue }
    }
    i++
  }
  return keys
}

// 更稳的实现：先去掉最外层大括号，再按 depth==0 的 `ident?:` 扫描
function objectLiteralTypeKeys(block) {
  const inner = block.trim()
  if (!inner.startsWith('{') || !inner.endsWith('}')) return { keys: null, note: 'non-object shape' }
  const body = inner.slice(1, -1)
  const keys = []
  let depth = 0
  const notes = []
  for (let i = 0; i < body.length; ) {
    const ch = body[i]
    if (ch === '{' || ch === '[' || ch === '(' || ch === '<') { depth++; i++; continue }
    if (ch === '}' || ch === ']' || ch === ')' || ch === '>') { depth--; i++; continue }
    if (depth === 0) {
      // 索引签名 [k: string]: ... → 动态
      const idx = /^\[\s*[A-Za-z_$][\w$]*\s*\??\s*:/.exec(body.slice(i))
      if (idx) { notes.push('index-signature'); i += idx[0].length; continue }
      const m = /^([A-Za-z_$][\w$]*|'[^']*'|"[^"]*")\s*\??\s*:/.exec(body.slice(i))
      if (m) {
        keys.push(m[1].replace(/^['"]|['"]$/g, ''))
        i += m[0].length
        continue
      }
      // 函数签名 / 交叉联合等：整体标为不可静态判定
      const fn = /^\(\s*\)/.exec(body.slice(i))
      if (fn) { i += fn[0].length; continue }
    }
    i++
  }
  return { keys, notes }
}

// 在行文本里做花括号配对，取 override 块**首个成员**为 `in:` 的 `{...}`。
// 判据改「首个成员」而不是 `rest.indexOf('in:')`（批 L-13 登记 L④，本批落码）：
//   旧写法会撞 out 段里名为 `in` 的出参成员——反例＝`ai.ask` 的 out 里有
//   同名冲突时那枚出参成员会被当成入参段（切到的值以 `"` 起头
//   ⇒ {nonObject} ⇒ keys=null 侥幸跳过了越键判定，但该 action 在 PART 1 被误计入「in 精确」）。
// 与批 L-12 落地的守卫 `server/tests/gen_action_types_in_guard.spec.ts:74-78` 同款口径；
// 生成器发射次序恒为 `in` 前 `out` 后，故「首成员＝in」与「override 块声明了入参」等价。
function extractInBlock(rest) {
  const amp = rest.indexOf('&')
  if (amp < 0) return null
  let i = amp + 1
  while (i < rest.length && /\s/.test(rest[i])) i++
  if (rest[i] !== '{') return null
  let depth = 0
  let end = -1
  for (let j = i; j < rest.length; j++) {
    if (rest[j] === '{') depth++
    else if (rest[j] === '}') { depth--; if (depth === 0) { end = j; break } }
  }
  if (end < 0) return null
  const first = rest.slice(i + 1, end).replace(/^\s*/, '')
  if (!first.startsWith('in:')) return null // 首成员不是 in ⇒ 该 override 只声明出参（outOnly）
  let j = i + 1 + (rest.slice(i + 1, end).length - first.length) + 'in:'.length
  while (j < rest.length && /\s/.test(rest[j])) j++
  // 片 2 乙档（批 L-30）：生成器给「推导不出精确 in」的 action **显式**落下
  //   等价基底 `Record<string, unknown>`。它与「out 段里名为 in 的出参成员被误当入参段」是
  //   两种语义：前者＝如实声明「入参无约束」，后者＝解析错位（旧 `indexOf('in:')` 的病灶）。
  //   故此处先识别显式基底并返回 `explicitBase`；其它非 `{` 起头的值仍照旧判 `nonObject`
  //   ⇒ 原检测能力一字未动，只是不再被本批的显式化误伤。
  if (/^Record<\s*string\s*,\s*(?:unknown|any)\s*>/.test(rest.slice(j))) {
    return { explicitBase: true }
  }
  if (rest[j] !== '{') return { nonObject: rest.slice(j, j + 60) }
  depth = 0
  const start = j
  for (; j < rest.length; j++) {
    if (rest[j] === '{') depth++
    else if (rest[j] === '}') { depth--; if (depth === 0) return { block: rest.slice(start, j + 1) } }
  }
  return { unbalanced: true }
}

// ─────────────────────────────────────────────────────────────
// 共享地基：registry → controller handler 静态索引（PART C 对账与 PART 2 盘点共用）
// ─────────────────────────────────────────────────────────────
function braceBlock(text, startIdx) {
  // startIdx 指向 '{'
  let depth = 0
  for (let i = startIdx; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') { depth--; if (depth === 0) return text.slice(startIdx, i + 1) }
  }
  return text.slice(startIdx)
}
function findBlockHeader(text, headerRe) {
  const m = headerRe.exec(text)
  if (!m) return null
  const bi = text.indexOf('{', m.index + m[0].length - 1)
  if (bi < 0) return null
  return braceBlock(text, bi)
}
// 剥掉 // 行注释与 /* */ 块注释（注册表块内注释会打断「`,` 紧跟下一个键」的正则配对）
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/^\s*\/\/.*$/, ''))
    .join('\n')
}

function buildRegistryIndex() {
  const reg = fs.readFileSync(REGISTRY, 'utf8')

  // imports：变量名 -> controller 文件（相对 CTRL_DIR、POSIX 分隔）。既认 `controllers/X.js`
  const moduleToFile = new Map()
  for (const m of reg.matchAll(/import\s+\*\s+as\s+(\w+)\s+from\s+'[^']*controllers\/([\w/-]+)\.js'/g)) {
    moduleToFile.set(m[1], m[2])
  }

  // ACTION_TO_MODULE：前缀 -> 变量名
  const modBlock = stripComments(findBlockHeader(reg, /export const ACTION_TO_MODULE\s*:\s*Record<[\s\S]*?=\s*\{/) || '')
  const prefixToModuleVar = new Map()
  if (modBlock) {
    // 逐行解析（一行一条 `前缀: 模块变量,`）——避免正则消费掉分隔逗号导致隔条漏读
    for (const line of modBlock.split('\n')) {
      const m = /^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:\s*([A-Za-z_$][\w$]*)\s*,?\s*$/.exec(line)
      if (!m) continue
      const key = m[1] || m[2] || m[3]
      if (moduleToFile.has(m[4])) prefixToModuleVar.set(key, m[4])
    }
  }

  // ACTION_ID_PARAM：action → dispatch 从 data 取的实体 id 键名（供给 `params.id`）
  // 该键的合法来源是这张表而非 body schema，故 PART 2／PART 3 判「已声明」时并集计入。
  const idBlock = stripComments(findBlockHeader(reg, /export const ACTION_ID_PARAM\s*:\s*Record<[\s\S]*?=\s*\{/) || '')
  const idParams = new Map()
  for (const m of (idBlock || '').matchAll(/'([^']+)'\s*:\s*'([^']+)'/g)) idParams.set(m[1], m[2])

  // ACTION_TO_HANDLER：action -> { moduleVar, method, defaultsKeys }
  const handlerBlock = stripComments(findBlockHeader(reg, /export const ACTION_TO_HANDLER\s*:\s*Record<string,[\s\S]*?=\s*\{/) || '')
  const explicitMap = new Map()
  if (handlerBlock) {
    for (const m of handlerBlock.matchAll(/'([^']+)'\s*:\s*\{\s*module\s*:\s*([A-Za-z_$][\w$]*)\s*,\s*method\s*:\s*'([^']+)'\s*(,\s*defaults\s*:\s*(\{[\s\S]*?\}))?\s*\}/g)) {
      const defaultsKeys = m[5] ? objectLiteralTypeKeys(m[5]).keys || [] : []
      explicitMap.set(m[1], { moduleVar: m[2], method: m[3], defaultsKeys })
    }
  }

  // 每个 controller 的导出 handler（含 barrel 再导出 export { x as y } from './z.js'）。
  // 递归收集子目录：按域拆分的 controller 住 `controllers/<域>/`，其聚合出口是该目录的 index.ts。
  const ctrlFiles = []
  const walkCtrl = (dir, rel) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (ent.isDirectory()) walkCtrl(path.join(dir, ent.name), rel ? `${rel}/${ent.name}` : ent.name)
      else if (ent.name.endsWith('.ts')) ctrlFiles.push(rel ? `${rel}/${ent.name}` : ent.name)
    }
  }
  walkCtrl(CTRL_DIR, '')
  const ctrlSF = new Map()
  /** file -> { local: Map(name->node), reexport: Map(name -> {file, localName}) } */
  const ctrlIndex = new Map()
  for (const f of ctrlFiles) {
    const src = fs.readFileSync(path.join(CTRL_DIR, f), 'utf8')
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
    ctrlSF.set(f, sf)
    const local = new Map()
    const reexport = new Map()
    for (const st of sf.statements) {
      const hasExport = ts.canHaveModifiers(st) && (ts.getModifiers(st) || []).some((mo) => mo.kind === ts.SyntaxKind.ExportKeyword)
      if (hasExport && ts.isFunctionDeclaration(st) && st.name) local.set(st.name.text, st)
      else if (hasExport && ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) local.set(d.name.text, d.initializer || d)
      } else if (ts.isExportDeclaration(st)) {
        // 再导出目标按「本文件所在目录」解析（POSIX）：顶层 `./z.js` → `z.ts`，
        // 子目录 barrel `./z.js` → `<域>/z.ts`。只剥 `./` 会让子目录 handler 解析成空文件。
        const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)
          ? path.posix.join(path.posix.dirname(f), st.moduleSpecifier.text.replace(/^\.\//, '').replace(/\.js$/, '')) + '.ts'
          : null
        if (st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const e of st.exportClause.elements) {
            const target = e.propertyName ? e.propertyName.text : e.name.text
            if (spec) reexport.set(e.name.text, { file: spec, localName: target })
            else if (local.has(target)) local.set(e.name.text, local.get(target))
          }
        } else if (!st.exportClause && spec) {
          // export * from './x.js'
          reexport.set('*', { file: spec, localName: '*' })
        }
      }
    }
    ctrlIndex.set(f, { local, reexport })
  }
  function resolveHandlerNode(file, name, depth = 0) {
    if (depth > 4) return null
    const idx = ctrlIndex.get(file)
    if (!idx) return null
    if (idx.local.has(name)) return { file, node: idx.local.get(name) }
    const r = idx.reexport.get(name)
    if (r) return resolveHandlerNode(r.file, r.localName, depth + 1)
    const star = idx.reexport.get('*')
    if (star) return resolveHandlerNode(star.file, name, depth + 1)
    return null
  }

  // action -> handler：显式表优先，回落 ACTION_TO_MODULE 前缀默认规则
  // 成功 = { file, node, sf, method, how, defaultsKeys }；失败 = { why, method }
  function resolveHandler(action) {
    const dot = action.indexOf('.')
    const prefix = dot < 0 ? action : action.slice(0, dot)
    let moduleVar, method, defaultsKeys = [], how
    const ex = explicitMap.get(action)
    if (ex) { moduleVar = ex.moduleVar; method = ex.method; defaultsKeys = ex.defaultsKeys; how = 'explicit' }
    else {
      method = dot < 0 ? '' : action.slice(dot + 1)
      moduleVar = prefixToModuleVar.get(prefix)
      how = 'default-rule'
    }
    if (!moduleVar || !moduleToFile.has(moduleVar)) return { method, why: `模块前缀未解析 (prefix=${prefix} moduleVar=${moduleVar || '-'})` }
    const file = moduleToFile.get(moduleVar) + '.ts'
    const hit = resolveHandlerNode(file, method)
    if (!hit) return { method, why: `导出 handler 未找到 ${file}#${method}` }
    const sf = ctrlSF.get(hit.file) || ctrlSF.get(file)
    return { file: hit.file, node: hit.node, sf, method, how, defaultsKeys }
  }

  return { moduleToFile, prefixToModuleVar, explicitMap, ctrlSF, resolveHandlerNode, resolveHandler, idParams }
}

// 符号 → 声明处溯源：文件模型（export const/function/class 声明 + 具名 import + 具名再导出），绝对路径缓存
const fileModelCache = new Map()
function fileModel(absFile) {
  if (fileModelCache.has(absFile)) return fileModelCache.get(absFile)
  const model = { decls: new Set(), imports: new Map(), exportFrom: new Map() }
  fileModelCache.set(absFile, model)
  if (!fs.existsSync(absFile)) return model
  const src = fs.readFileSync(absFile, 'utf8')
  for (const m of src.matchAll(/^export\s+(?:const|function|class)\s+([A-Za-z_$][\w$]*)/gm)) model.decls.add(m[1])
  const resolveSpec = (spec) => {
    let p = path.resolve(path.dirname(absFile), spec)
    if (p.endsWith('.js')) p = p.slice(0, -3) + '.ts'
    else if (!p.endsWith('.ts') && fs.existsSync(p + '.ts')) p += '.ts'
    return p
  }
  // `import { A, B as C } from './x.js'` → 本地名 C 绑定到 { 目标文件, 源侧别名 B }
  const addBindings = (clauseText, spec, target) => {
    const file = resolveSpec(spec)
    for (const raw of clauseText.split(',')) {
      const t = raw.trim().replace(/^type\s+/, '')
      if (!t) continue
      const as = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(t)
      if (!as) continue
      target.set(as[2] || as[1], { file, alias: as[1] })
    }
  }
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) addBindings(m[1], m[2], model.imports)
  for (const m of src.matchAll(/export\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) addBindings(m[1], m[2], model.exportFrom)
  return model
}
function resolveDeclFull(absFile, name, depth = 0) {
  if (depth > 8) return null
  const model = fileModel(absFile)
  if (model.decls.has(name)) return { file: absFile, name }
  const hop = model.imports.get(name) || model.exportFrom.get(name)
  if (hop) return resolveDeclFull(hop.file, hop.alias, depth + 1)
  return null
}

// ─────────────────────────────────────────────────────────────
// PART C｜--check：契约绑定 × 运行时 validateSchema 对账
// 判据单源：对每一张 `*_ACTIONS` 里的每个条目 `action → 符号S（声明于文件V）`，若该 action 经 registry
// 静态定到的 handler（controller 文件 C）体内存在 `validateSchema(X, ...)` 调用，则 X 溯源到的声明
// (文件, 符号名) 必须与 (V, S) 一致；不一致＝契约绑定与运行时校验 schema 不同源 → 判红（exit 1，逐条点名
// `action — 契约侧 文件:行 — 运行时侧 文件:行`）。handler 体内无 validateSchema 调用的条目不算违规、
// 单独计数；handler 无法静态定到的条目不判、单独计数。
// `*_ACTIONS` 扫描与生成器 server/scripts/gen_action_types.ts::parseActionBindings 用同一枚正则口径，
// 保证「闸看到的绑定」＝「生成器写进契约的绑定」。
// ─────────────────────────────────────────────────────────────
function runBindingCheck() {
  const idx = buildRegistryIndex()
  const VAL_DIR = path.join(ROOT, 'server', 'app', 'validators')
  const vfiles = fs.readdirSync(VAL_DIR).filter((f) => f.endsWith('.ts') && f !== 'validate.ts').sort()

  const entries = []
  for (const f of vfiles) {
    const abs = path.join(VAL_DIR, f)
    const content = fs.readFileSync(abs, 'utf8')
    for (const m of content.matchAll(/export const (\w+_ACTIONS)\s*=\s*\{([^}]+)\}/g)) {
      const bodyStart = content.indexOf('{', m.index) + 1
      for (const am of m[2].matchAll(/'([^']+)'\s*:\s*([A-Za-z_$][\w$]*)/g)) {
        const line = content.slice(0, bodyStart + am.index).split('\n').length
        entries.push({ table: m[1], action: am[1], symbol: am[2], file: abs, line })
      }
    }
  }

  function validateCallsIn(handler) {
    const src = handler.node.getText(handler.sf)
    const baseLine = handler.sf.getLineAndCharacterOfPosition(handler.node.getStart(handler.sf)).line + 1
    const ctrlAbs = path.join(CTRL_DIR, handler.file)
    const out = []
    for (const m of src.matchAll(/validateSchema\(\s*([A-Za-z_$][\w$]*)/g)) {
      const line = baseLine + src.slice(0, m.index).split('\n').length - 1
      out.push({ symbol: m[1], line, decl: resolveDeclFull(ctrlAbs, m[1]) })
    }
    return out
  }

  const rel = relPosix
  let consistent = 0
  const noSchema = []
  const noHandler = []
  const bad = []
  for (const e of entries) {
    const vInfo = resolveDeclFull(e.file, e.symbol)
    const h = idx.resolveHandler(e.action)
    if (h.why) { noHandler.push(`${rel(e.file)}:${e.line} — ${e.action} → ${e.symbol}（${h.why}）`); continue }
    const calls = validateCallsIn(h)
    if (calls.length === 0) { noSchema.push(`${rel(e.file)}:${e.line} — ${e.action} → ${e.symbol}（handler ${h.file}#${h.method} 无 validateSchema 调用）`); continue }
    if (!vInfo) { bad.push({ e, h, calls, vInfo: null }); continue }
    const ok = calls.some((c) => c.decl && c.decl.file === vInfo.file && c.decl.name === vInfo.name)
    if (ok) { consistent++; continue }
    bad.push({ e, h, calls, vInfo })
  }

  console.log(`—— --check｜契约绑定 × 运行时 validateSchema 对账（*_ACTIONS 条目共 ${entries.length}）——`)
  for (const b of bad) {
    const e = b.e
    const shown = b.calls.find((c) => c.decl) || b.calls[0]
    const rtAbs = path.join(CTRL_DIR, b.h.file)
    console.log(`[违规] ${e.action} — 契约侧 ${rel(e.file)}:${e.line} — 运行时侧 ${rel(rtAbs)}:${shown.line}`)
    console.log(`       表 ${b.e.table} 绑定 ${e.symbol}；契约侧声明：${b.vInfo ? `${rel(b.vInfo.file)}#${b.vInfo.name}` : `符号 ${e.symbol} 无法溯源到声明文件`}`)
    console.log(`       运行时侧 validateSchema(${shown.symbol}, …) 声明：${shown.decl ? `${rel(shown.decl.file)}#${shown.decl.name}` : `符号 ${shown.symbol} 无法溯源到声明文件`}`)
  }
  if (noSchema.length) {
    console.log(`—— 绑定无运行时消费方（handler 内无 validateSchema 调用，不计违规）= ${noSchema.length} 条 ——`)
    for (const s of noSchema) console.log('  ' + s)
  }
  if (noHandler.length) {
    console.log(`—— handler 无法静态定到的绑定（不判）= ${noHandler.length} 条 ——`)
    for (const s of noHandler) console.log('  ' + s)
  }
  const conclusion = `条目 ${entries.length}｜一致 ${consistent}｜违规 ${bad.length}｜无运行时 validateSchema ${noSchema.length}｜handler 不可静态定 ${noHandler.length}`
  if (bad.length === 0) {
    console.log(`✅ ${conclusion}`)
    return 0
  }
  console.log(`❌ ${conclusion}`)
  return 1
}

if (CHECK) process.exit(runBindingCheck())

// ─────────────────────────────────────────────────────────────
// Part 1：契约面自身
// ─────────────────────────────────────────────────────────────
const contractSrc = fs.readFileSync(CONTRACT, 'utf8')
const contractLines = contractSrc.split('\n')
/** action -> { line, preciseIn, keys:Set<string>|null, notes: string[] } */
const contract = new Map()
let baseHasIn = false
for (let i = 0; i < contractLines.length; i++) {
  const line = contractLines[i]
  if (/^\s*in:\s*Record<string, unknown>/.test(line) && i < 40) baseHasIn = true
  const m = /^  '([^']+)':\s*ActionContractEntry\b(.*)$/.exec(line)
  if (!m) continue
  const action = m[1]
  const rest = m[2]
  const entry = { action, line: i + 1, preciseIn: false, keys: null, notes: [], hasOverride: /&\s*\{/.test(rest), outOnly: false }
  if (entry.hasOverride) {
    const inb = extractInBlock(rest)
    // 片 2 乙档：显式基底＝如实声明「入参无约束」，与「只声明 out」等价（keys=null），
    //   不进「精确 in」计数 ⇒ 读数口径与删基底前逐字一致。
    if (inb && inb.explicitBase) {
      entry.keys = null
      entry.explicitBaseIn = true
    } else if (inb) {
      entry.preciseIn = true
      if (inb.block) {
        const r = objectLiteralTypeKeys(inb.block)
        if (r.keys) { entry.keys = new Set(r.keys); entry.notes = r.notes }
        else entry.notes = [r.note]
      } else if (inb.nonObject) {
        entry.keys = null
        entry.notes.push('in non-object: ' + inb.nonObject)
      } else entry.notes.push('in unbalanced')
    } else entry.outOnly = true
  }
  contract.set(action, entry)
}

const allActions = [...contract.keys()].sort()
const domainOf = (a) => a.split('.')[0]
const precise = allActions.filter((a) => contract.get(a).preciseIn)
const bare = allActions.filter((a) => !contract.get(a).preciseIn)
const outOnly = allActions.filter((a) => contract.get(a).outOnly)
const bareByDomain = new Map()
for (const a of bare) bareByDomain.set(domainOf(a), (bareByDomain.get(domainOf(a)) || 0) + 1)

const bareWithSchemaComment = bare.filter((a) => /\/\/ schema:/.test(contractLines[contract.get(a).line - 1])).length
say('════════ PART 1｜契约面自身 ════════')
say(`契约文件：${relPosix(CONTRACT)}（${contractLines.length} 行）`)
say(`ActionContractEntry 基底是否含 in: Record<string, unknown> = ${baseHasIn}`)
say(`action 总数 = ${allActions.length}`)
say(`in 精确声明（含 & { in: {...} }）= ${precise.length}`)
say(`裸基底（无 in override）= ${bare.length}（其中仅 out override 的 = ${outOnly.length}；行尾带 \`// schema:\` 标注＝已绑 validator 但 Input 类型没抽出来的 = ${bareWithSchemaComment}）`)
say(`裸基底且完全无 validator 绑定 = ${bare.length - bareWithSchemaComment}`)
say(`精确声明中键集不可静态判定（索引签名/非对象形状）= ${precise.filter((a) => !contract.get(a).keys || contract.get(a).notes.length > 0).length}`)
for (const a of precise.filter((x) => !contract.get(x).keys || contract.get(x).notes.length > 0)) {
  say(`  ⚠ ${a} — notes: ${contract.get(a).notes.join('|') || 'keys 解析为空'} — keys=${contract.get(a).keys ? [...contract.get(a).keys].join(',') : 'null'}`)
}
say('')
say('裸基底按域分布（数量降序）：')
for (const [d, c] of [...bareByDomain.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))) {
  say(`  ${d.padEnd(20)} ${c}`)
}
say('')

// ─────────────────────────────────────────────────────────────
// Part 2：server 侧 handler 读键爆炸半径
// ─────────────────────────────────────────────────────────────
// 2.0 两个共用判据（PART 2 与 PART 3 同一口径，禁各写一份）
//   · 合法键集 = 契约 `in` 声明键 ∪ ACTION_TO_HANDLER 的 defaults 注入键 ∪ ACTION_ID_PARAM 的实体 id 键
//     （后两者都不写进 body schema：defaults 由 dispatch 注入，实体 id 键改喂 `params.id`）
//   · 「handler 体内是否真的调用 validateSchema」决定补声明的语义：调用了＝schema 已在运行时生效；
//     没调用＝schema 目前只是文档，补声明等于首次让该 schema 参与运行时校验（行为变更，须另批测）
// 2.1–2.4 registry / controller 静态索引 ＝ buildRegistryIndex()（与 PART C 对账共用同一份地基）
const idx = buildRegistryIndex()
const schemaCallCache = new Map()
function handlerCallsValidateSchema(action) {
  if (schemaCallCache.has(action)) return schemaCallCache.get(action)
  const h = idx.resolveHandler(action)
  const yes = !h.why && /validateSchema\s*\(/.test(h.node.getText(h.sf))
  schemaCallCache.set(action, yes)
  return yes
}
function legalKeysOf(action, extraDefaults) {
  const e = contract.get(action)
  const s = new Set()
  if (e && e.keys) for (const k of e.keys) s.add(k)
  for (const k of extraDefaults || []) s.add(k)
  const idk = idx.idParams.get(action)
  if (idk) s.add(idk)
  return s
}

// ─────────────────────────────────────────────────────────────
// 2.4b `--emit-keys`：两端运行时断言用的白名单产物
// ─────────────────────────────────────────────────────────────
// 产物只此一份、两端按字节同步（生成器 tools/gen_action_contract.py --write 负责落两处），
// 故 header 不写目标端名。合法性口径复用 legalKeysOf()，禁另写一份三路并集。
//   ACTION_LEGAL_KEYS：action → 合法键升序；null＝裸基底 action（`in` 无精确声明，运行时跳过断言）。
//   ACTION_KNOWN_EXCESS：action → 既有越键键名升序（来自 --gate 基线件；运行时放行，单列以便收敛）。
// `team_id` 不进表——它是 auth 围栏键，两端调用壳恒可传，由断言函数无条件放行。
if (emitKeysArg) {
  const outDir = path.resolve(emitKeysArg)
  let excessBase
  try {
    excessBase = JSON.parse(fs.readFileSync(CALLER_KEY_BASELINE, 'utf8'))
  } catch (e) {
    console.error(`[survey] --emit-keys 读基线件失败：${relPosix(CALLER_KEY_BASELINE)}（${e.message}）`)
    process.exit(2)
  }
  if (!excessBase || !Array.isArray(excessBase.sites)) {
    console.error('[survey] --emit-keys 基线件缺 sites 数组（形态不符，禁当空基线放行）')
    process.exit(2)
  }
  const excess = new Map()
  for (const s of excessBase.sites) {
    if (!s || typeof s.action !== 'string' || !Array.isArray(s.keys)) continue
    if (!contract.has(s.action)) continue
    const set = excess.get(s.action) || new Set()
    for (const k of s.keys) if (typeof k === 'string') set.add(k)
    excess.set(s.action, set)
  }
  const lines = [
    '// ───────────────────────────────────────────────────────────────',
    '// action-keys.generated.ts — 自动生成，勿手动修改',
    '// Source: packages/common/action-contract.d.ts ∪ server/app/api/registry.ts 的',
    '//         ACTION_TO_HANDLER defaults ∪ ACTION_ID_PARAM 实体 id 键（判据单源＝legalKeysOf()）',
    '//         ＋ tests/caller_key_excess_baseline.json 的既有越键键名（单列欠账）',
    '// Generator: tools/gen_action_contract.py --write → tools/survey_contract_in_blast.js --emit-keys',
    '// null＝裸基底 action（契约 `in` 无精确声明，运行时跳过键名断言）',
    '// team_id 是 auth 围栏键，不在表内，由断言函数无条件放行',
    '// ───────────────────────────────────────────────────────────────',
    '',
    '/** action → 契约外键名白名单（升序）；null＝跳过运行时断言 */',
    'export const ACTION_LEGAL_KEYS: Record<string, string[] | null> = {',
  ]
  for (const action of allActions) {
    const e = contract.get(action)
    if (!e.preciseIn || !e.keys) {
      lines.push(`  '${action}': null,`)
      continue
    }
    const keys = [...legalKeysOf(action)].sort()
    lines.push(`  '${action}': [${keys.map((k) => `'${k}'`).join(', ')}],`)
  }
  lines.push('}', '')
  lines.push('/** action → 既有越键键名（历史欠账，运行时放行；单列便于收敛核对） */')
  lines.push('export const ACTION_KNOWN_EXCESS: Record<string, string[]> = {')
  for (const action of [...excess.keys()].sort()) {
    const keys = [...excess.get(action)].sort()
    lines.push(`  '${action}': [${keys.map((k) => `'${k}'`).join(', ')}],`)
  }
  lines.push('}', '')
  fs.mkdirSync(outDir, { recursive: true })
  const outFile = path.join(outDir, 'action-keys.generated.ts')
  fs.writeFileSync(outFile, lines.join('\n'), 'utf8')
  const preciseCount = allActions.filter((a) => contract.get(a).preciseIn && contract.get(a).keys).length
  console.log(`[survey] 已生成 ${relPosix(outFile)}｜action ${allActions.length}（精确 ${preciseCount}／裸基底 ${allActions.length - preciseCount}）｜既有越键 action ${excess.size}`)
  process.exit(0)
}

// 2.5 读键抽取
function collectReads(fnNode, sf) {
  const aliases = new Set()
  const keys = new Map() // key -> [line]
  const dynamic = []     // {line, why}
  const passthrough = [] // actionBody 结果被整体传给函数实参/对象（读键发生在别处）
  const recvCall = new Set()
  const rel = sf.fileName

  function isReceiver(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'actionBody') return true
    if (ts.isIdentifier(node) && aliases.has(node.text)) return true
    return false
  }
  function record(key, line) {
    if (!keys.has(key)) keys.set(key, [])
    keys.get(key).push(line)
  }
  function bindingKeys(pat, line) {
    for (const el of pat.elements) {
      if (ts.isOmittedExpression(el)) { dynamic.push({ line, why: 'omitted' }); continue }
      if (el.propertyName && ts.isStringLiteral(el.propertyName)) record(el.propertyName.text, line)
      else if (ts.isIdentifier(el.name)) {
        record(el.name.text, line)
        // 嵌套解构：const { data: { x } } = body → 顶层键是 data，已记录
      } else if (el.propertyName && ts.isIdentifier(el.propertyName)) record(el.propertyName.text, line)
      if (el.initializer) { /* 默认值不影响键名 */ }
    }
  }
  function walk(node) {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
    // const b = actionBody(...) / const b = alias
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (isReceiver(node.initializer)) {
        if (ts.isIdentifier(node.name)) aliases.add(node.name.text)
        else if (ts.isObjectBindingPattern(node.name)) { bindingKeys(node.name, line); if (node.name.elements.some((e) => e.dotDotDotToken)) dynamic.push({ line, why: 'rest destructuring' }) }
        else dynamic.push({ line, why: 'non-identifier binding' })
      } else if (ts.isObjectBindingPattern(node.name)) {
        // 直接解构 actionBody(...) 写在函数参数/for 中等：下面 ExpressionStatement 分支已覆盖 CallExpression
      }
    }
    // 函数参数解构：function h(ctx, body = actionBody(...)) 之类
    if (ts.isParameter(node) && node.initializer && isReceiver(node.initializer) && ts.isIdentifier(node.name)) aliases.add(node.name.text)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) && isReceiver(node.right)) {
      aliases.add(node.left.text)
    }
    if (ts.isPropertyAccessExpression(node) && isReceiver(node.expression)) record(node.name.text, line)
    if (ts.isElementAccessExpression(node) && isReceiver(node.expression)) {
      if (ts.isStringLiteral(node.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) record(node.argumentExpression.text, line)
      else dynamic.push({ line, why: 'computed key: ' + node.argumentExpression.getText(sf).slice(0, 40) })
    }
    // 整体传出去（helper 里读键）
    if (ts.isCallExpression(node)) {
      for (const a of node.arguments) {
        if (isReceiver(a)) passthrough.push({ line, callee: node.expression.getText(sf).slice(0, 40) })
      }
      if (ts.isPropertyAccessExpression(node.expression) && isReceiver(node.expression.expression)) {
        // body.foo(...) 之类：foo 已作为键记录，忽略
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        if (ts.isShorthandPropertyAssignment(p) && aliases.has(p.name.text)) record(p.name.text, line)
      }
    }
    if (ts.isSpreadElement(node) && isReceiver(node.expression)) dynamic.push({ line, why: 'spread of body' })
    ts.forEachChild(node, walk)
  }
  // 先收集 actionBody 调用点自身（避免漏 receiver）
  ts.forEachChild(fnNode, walk)
  return { keys, dynamic, passthrough, file: rel }
}

// 2.6 action -> handler 解析（显式表优先，回退 ACTION_TO_MODULE 前缀默认规则；barrel 再导出沿链追）
const serverRows = []       // 可静态定handler的
const unresolvedHandler = [] // 映射不确定
for (const action of allActions) {
  const entry = contract.get(action)
  const h = idx.resolveHandler(action)
  if (h.why) { unresolvedHandler.push({ action, why: h.why, method: h.method }); continue }
  const r = collectReads(h.node, h.sf)
  serverRows.push({ action, file: h.file, method: h.method, how: h.how, keys: r.keys, dynamic: r.dynamic, passthrough: r.passthrough, entry, defaultsKeys: h.defaultsKeys })
}

const A = [], B = [], C = [], A0 = [], withDefaultsFixed = []
for (const row of serverRows) {
  const declared = row.entry.keys
  row.hasSchema = handlerCallsValidateSchema(row.action)
  if (!row.entry.preciseIn) {
    if (row.keys.size === 0) A0.push(row); else A.push(row)
    continue
  }
  if (!declared) { row.entry.notes.push('keys-unknown'); continue }
  const declaredAll = legalKeysOf(row.action, row.defaultsKeys)
  const undeclared = [...row.keys.keys()].filter((k) => !declaredAll.has(k))
  if (undeclared.length === 0) C.push(row)
  else B.push({ row, undeclared })
}

say('════════ PART 2｜server 侧读键爆炸半径 ════════')
say(`契约 action 总数 = ${allActions.length}｜可静态定到 handler = ${serverRows.length}｜映射不确定 = ${unresolvedHandler.length}`)
say(`  ├ 显式表命中 = ${serverRows.filter((r) => r.how === 'explicit').length}｜前缀默认规则 = ${serverRows.filter((r) => r.how === 'default-rule').length}`)
say(`(a) 裸基底 + handler 有读键（剥基底前须补声明）= ${A.length} 条 action，读键合计 ${A.reduce((s, r) => s + r.keys.size, 0)} 个（去重前按 action 计）`)
say(`(a0) 裸基底 + handler 无 actionBody 读键（不受影响 / 或读键在别处）= ${A0.length}`)
say(`  (a) 里 handler 未调用 validateSchema 的（补声明＝首次让 schema 进运行时，属行为变更）= ${A.filter((r) => !r.hasSchema).length} 条`)
say(`  (b) 里同族的 = ${B.filter((x) => !x.row.hasSchema).length} 条`)
say(`  判「已声明」并集含 ACTION_ID_PARAM 实体 id 键（该表覆盖 ${idx.idParams.size} 条 action）`)
say(`(b) in 精确但读了未声明键（剥基底后立刻报错的真连坐）= ${B.length} 条 action， undeclared 键位点合计 ${B.reduce((s, x) => s + x.undeclared.length, 0)}`)
say(`(c) in 精确且读键全在声明内（安全）= ${C.length}`)
say(`  口径说明：判「已声明」的合法键集＝契约 \`in\` ∪ ACTION_TO_HANDLER 的 defaults 注入键（如 leave.approve 的 approve:true）∪ ACTION_ID_PARAM 的实体 id 键；带 defaults 的 action = ${serverRows.filter((r) => r.defaultsKeys && r.defaultsKeys.length).length}`)
const bDom = new Map()
for (const x of B) bDom.set(domainOf(x.row.action), (bDom.get(domainOf(x.row.action)) || 0) + x.undeclared.length)
say('  (b) 按域未声明键位点分布：' + [...bDom.entries()].sort((x, y) => y[1] - x[1]).map(([d, c]) => `${d}=${c}`).join(' '))
const aDom = new Map()
for (const r of A) aDom.set(domainOf(r.action), (aDom.get(domainOf(r.action)) || 0) + 1)
say('  (a) 按域 action 条数：' + [...aDom.entries()].sort((x, y) => y[1] - x[1]).map(([d, c]) => `${d}=${c}`).join(' '))
const dynTotal = serverRows.reduce((s, r) => s + r.dynamic.length, 0)
const passTotal = serverRows.reduce((s, r) => s + r.passthrough.length, 0)
say(`动态/不可静态键位点（计算键、rest、spread）= ${dynTotal}｜actionBody 整体传给 helper 的位点（读键在别的函数里）= ${passTotal}`)
say('')
say('—— (b) 逐条明细：文件:行 — action — 键名 ——')
for (const x of B.sort((a, b) => a.row.action.localeCompare(b.row.action))) {
  const declared = [...legalKeysOf(x.row.action, x.row.defaultsKeys)].join(',')
  say(`  ${x.row.file}:${[...x.row.keys.values()].flat().sort((a, b) => a - b)[0]} — ${x.row.action} — 未声明键: ${x.undeclared.join(', ')}${x.row.hasSchema ? '' : ' [handler 无 validateSchema]'}`)
  for (const k of x.undeclared) say(`      · ${k} @ ${x.row.file}:${x.row.keys.get(k).join(',')}${k.startsWith('_') ? ' [下划线键]' : ''}`)
  say(`      （契约已声明: ${declared || '无'}）`)
}
say('')
say('—— (a) 裸基底 handler 读键明细（每条须整表补声明）——')
for (const r of A.sort((a, b) => a.action.localeCompare(b.action))) {
  say(`  ${r.action} [${r.how}] ${r.file}#${r.method} — 读键 ${r.keys.size}: ${[...r.keys.keys()].sort().join(', ')}`)
}
say('')
say('—— 映射不确定清单 ——')
for (const u of unresolvedHandler) say(`  ${u.action} — ${u.why}`)
say('')
say('—— 动态键位点（无法静态判定，剥基底后仍需人工）——')
for (const r of serverRows) for (const d of r.dynamic) say(`  ${r.file}:${d.line} — ${r.action} — ${d.why}`)
say('')
say('—— actionBody 整体外传位点（读键发生在 helper/工具函数内，不计入 a/b/c）——')
for (const r of serverRows) for (const p of r.passthrough) say(`  ${r.file}:${p.line} — ${r.action} — 传给 ${p.callee}`)
say('')

// ─────────────────────────────────────────────────────────────
// Part 3：两端调用壳
// 静态取键可见性口径（单源＝本段；批 X2 扩面，待办行 55 的 ①②③ 三族失明在此落码）：
//   调用壳 data 实参的键集一律先走 unwrapStatic() 剥纯静态包装（`as`／`satisfies`／括号／`!`／`<T>`），
//   再交 keysOfExpr() 按形态取键，五路：
//     ① 对象字面量 → literalKeys()（spread／计算键 ⇒ dyn，仍保留已见静态键）；
//     ② 三元 `a ? X : Y` 与 `X || Y`／`X ?? Y` → 两支键集并集（unionBranches），
//        任一支不可判 ⇒ dyn=true（并集只保证「少报越键」不发生，多余键至多让闸多看一眼）；
//     ③ 标识符 → resolveVarKeys()：同作用域链内、位置在调用点之前的最后一次初值，
//        并叠加其间 `obj.k = …`／`obj['k'] = …` 的逐键赋值（旧实现只打 dyn 旗标、从不取键名）；
//     ④ 本文件内函数调用 `f(…)` → keysFromCalleeFn()：回溯 f 的 ReturnStatement 键集
//        （不下钻嵌套函数，避免把内层局部对象当返回值）；
//     ⑤ 标识符是所在函数形参 → keysFromParamPass()：回看本文件内对该函数的全部调用点实参并集。
//   保守规则＝同名多枚（fnDecls 里一条名对应 >1 节点）或本文件零调用点 ⇒ 判不可静态判定，绝不猜；
//   解析单元＝单文件（跨文件传入的载荷取不到键集，须如实点名形态，禁静默跳过）。
//   递归深度上限 KEY_DEPTH_MAX=4，超限按不可判处理（防自指/超长链卡死）。
// ─────────────────────────────────────────────────────────────
const SKIP_DIR = new Set(['node_modules', 'miniprogram_npm', '.build', 'dist', 'typings', 'coverage', 'tmp'])
function walkFiles(dir, exts, acc) {
  if (!fs.existsSync(dir)) return acc
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walkFiles(path.join(dir, e.name), exts, acc) }
    else if (exts.some((x) => e.name.endsWith(x))) acc.push(path.join(dir, e.name))
  }
  return acc
}
function scriptBlocksOf(file, src) {
  if (!file.endsWith('.vue')) return [{ code: src, startLine: 0 }]
  const out = []
  for (const m of src.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
    const contentStart = m.index + m[0].indexOf('>') + 1
    out.push({ code: m[1], startLine: src.slice(0, contentStart).split('\n').length - 1 })
  }
  return out
}
// 剥掉「不影响运行时键集」的纯静态包装：`x as T` / `x satisfies T` / `(x)` / `x!` / `<T>x`。
// 旧实现在此直接判「data 非字面量」⇒ 给载荷加一枚类型断言就能把真越键从闸的可见性里抹掉
//   `box.create` 载荷加 `as BoxCreateIn`，该格当场无声退出基线）。
function unwrapStatic(node) {
  let cur = node
  for (;;) {
    if (!cur) return cur
    const isTypeAssert = typeof ts.isTypeAssertionExpression === 'function' && ts.isTypeAssertionExpression(cur)
    if (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isNonNullExpression(cur)
      || isTypeAssert || cur.kind === ts.SyntaxKind.SatisfiesExpression) { cur = cur.expression; continue }
    break
  }
  return cur
}
function analyzeClientSide(label, dir, exts, calleeNames, excludeFiles) {
  const files = walkFiles(dir, exts, []).filter((f) => !excludeFiles.some((x) => f.endsWith(x)))
  const rows = []
  const nonLiteralActionSites = []
  const nonLiteralDataSites = []
  let nonLiteralAction = 0
  let nonLiteralData = 0
  let noDataArg = 0
  for (const f of files) {
    const src0 = fs.readFileSync(f, 'utf8')
    for (const blk of scriptBlocksOf(f, src0)) {
      const sf = ts.createSourceFile(f, blk.code, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
      const offset = blk.startLine // .vue 取 script 块内容前的行数，行号落回真实文件行
      // 变量初值对象字面量的键集按「作用域 + 位置」解析：同名变量在两个函数里各自独立，
      // 调用点只回看「同作用域内、位置在前」的最后一次声明（内层作用域优先，再向外找）。
      // 判据来源＝本工具产物的人工复核：按变量名做整文件并集会把不同函数的同名 payload 交叉污染。
      const varDecls = [] // { name, pos, scope, init }（init＝任意形态的初值节点，形态判定交 keysOfExpr）
      // `obj.foo = …` / `obj['foo'] = …` 记**键名**（可静态恢复的增键），`obj = …` 整体重新赋值记 key=null（不可穷尽）。
      // 旧实现只把「被改过」当一个 dyn 旗标、从不取键名 ⇒ 逐键赋值形态能把真越键静音（批 L-13 登记 L②）。
      const varMutations = [] // { name, key|null, pos, scope }
      // 批 X2 扩面（待办行 55 的 ①②③ 三族失明）：本文件内的函数声明与调用点索引，
      // 供「载荷由函数调用得来」与「标识符是所在函数的形参」两族回看实参／返回值的键集。
      // 同名多枚＝歧义，一律不判（宁留失明也不虚报，虚报会让下一位误删真在发的键）。
      const fnDecls = new Map() // name -> function-like 节点数组
      const fnCallSites = [] // { name, node }
      const KEY_DEPTH_MAX = 4
      function innerScopeOf(node) {
        for (let cur = node; cur; cur = cur.parent) {
          if (cur.kind === ts.SyntaxKind.SourceFile || ts.isFunctionLike(cur)) return cur
        }
        return sf
      }
      function scopeChainOf(node) {
        const chain = []
        for (let cur = node; cur; cur = cur.parent) {
          if (cur.kind === ts.SyntaxKind.SourceFile || ts.isFunctionLike(cur)) chain.push(cur)
        }
        if (chain[chain.length - 1] !== sf) chain.push(sf)
        return chain // 内层在前
      }
      function literalKeys(obj) {
        const ks = new Set()
        let dyn = false
        for (const p of obj.properties) {
          if (ts.isSpreadAssignment(p)) dyn = true
          else if (p.name && ts.isIdentifier(p.name)) ks.add(p.name.text)
          else if (p.name && ts.isStringLiteral(p.name)) ks.add(p.name.text)
          else dyn = true
        }
        return { ks, dyn }
      }
      function isFnLike(node) {
        return !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)
          || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
      }
      function addFnDecl(name, node) {
        if (!name) return
        const arr = fnDecls.get(name) || []
        arr.push(node)
        fnDecls.set(name, arr)
      }
      function nameOfPropertyName(n) {
        if (!n) return null
        if (ts.isIdentifier(n) || ts.isStringLiteral(n)) return n.text
        return null
      }
      function scanVars(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
          if (node.initializer) {
            if (isFnLike(node.initializer)) addFnDecl(node.name.text, node.initializer)
            varDecls.push({ name: node.name.text, pos: node.getStart(sf), scope: innerScopeOf(node), init: node.initializer })
          }
        }
        if (ts.isFunctionDeclaration(node) && node.name) addFnDecl(node.name.text, node)
        if (ts.isMethodDeclaration(node)) addFnDecl(nameOfPropertyName(node.name), node)
        if (ts.isPropertyAssignment(node) && isFnLike(node.initializer)) addFnDecl(nameOfPropertyName(node.name), node.initializer)
        if (ts.isCallExpression(node)) {
          const c = node.expression
          const nm = ts.isIdentifier(c) ? c.text : (ts.isPropertyAccessExpression(c) ? c.name.text : null)
          if (nm) fnCallSites.push({ name: nm, node })
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const t = node.left
          if (ts.isPropertyAccessExpression(t) && ts.isIdentifier(t.expression)) {
            varMutations.push({ name: t.expression.text, key: t.name.text, pos: node.getStart(sf), scope: innerScopeOf(node) })
          } else if (ts.isElementAccessExpression(t) && ts.isIdentifier(t.expression) && t.argumentExpression && ts.isStringLiteral(t.argumentExpression)) {
            varMutations.push({ name: t.expression.text, key: t.argumentExpression.text, pos: node.getStart(sf), scope: innerScopeOf(node) })
          } else if (ts.isIdentifier(t)) {
            // 整体重新赋值：新键集不可知（初值可能被整个换掉）→ key=null 交回 dyn 语义
            varMutations.push({ name: t.text, key: null, pos: node.getStart(sf), scope: innerScopeOf(node) })
          }
        }
        ts.forEachChild(node, scanVars)
      }
      ts.forEachChild(sf, scanVars)
      // 统一取键入口：对象字面量／三元／`||`·`??` 兜底／标识符（回看初值）／本文件内函数调用（回看返回值）。
      // 返回 null＝该形态确实取不到静态键集（交回调用方按「不可静态判定」如实点名），绝不当成空键集。
      function keysOfExpr(expr, atNode, depth = 0) {
        const e = unwrapStatic(expr)
        if (!e) return null
        if (ts.isObjectLiteralExpression(e)) return literalKeys(e)
        if (ts.isConditionalExpression(e)) {
          return unionBranches([keysOfExpr(e.whenTrue, e.whenTrue, depth + 1), keysOfExpr(e.whenFalse, e.whenFalse, depth + 1)])
        }
        if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.BarBarToken || e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
          return unionBranches([keysOfExpr(e.left, e.left, depth + 1), keysOfExpr(e.right, e.right, depth + 1)])
        }
        if (ts.isIdentifier(e)) return resolveVarKeys(e, e, depth)
        if (ts.isCallExpression(e)) return keysFromCalleeFn(e, depth)
        return null
      }
      // 两支并集：任一支不可判 ⇒ 键集不完整（dyn），但可判那支的键照常进闸（静音＝不判＝旧失明的根）
      function unionBranches(parts) {
        const ks = new Set()
        let dyn = false
        let any = false
        for (const r of parts) {
          if (!r) { dyn = true; continue }
          any = true
          for (const k of r.ks) ks.add(k)
          if (r.dyn) dyn = true
        }
        if (!any) return null
        return { ks, dyn }
      }
      // 载荷由函数调用得来（待办行 55 的 ①）＝沿本文件内该名的函数声明取各 `return` 的键集并集。
      // 不下钻进嵌套函数（其 return 属内层）；表达式体箭头函数直接把函数体当返回值解析。
      function keysFromCalleeFn(callNode, depth) {
        if (depth > KEY_DEPTH_MAX) return null
        const c = callNode.expression
        const nm = ts.isIdentifier(c) ? c.text : (ts.isPropertyAccessExpression(c) ? c.name.text : null)
        if (!nm) return null
        const nodes = fnDecls.get(nm) || []
        if (nodes.length !== 1) return null
        const fn = nodes[0]
        if (!fn.body) return null
        if (!ts.isBlock(fn.body)) {
          const r = keysOfExpr(fn.body, fn.body, depth + 1)
          return r ? { ks: r.ks, dyn: true } : null
        }
        const parts = []
        ;(function walkReturns(n) {
          if (ts.isReturnStatement(n)) {
            parts.push(n.expression ? keysOfExpr(n.expression, n.expression, depth + 1) : null)
            return
          }
          if (ts.isFunctionLike(n) && n !== fn) return
          ts.forEachChild(n, walkReturns)
        })(fn.body)
        if (parts.length === 0) return null
        const u = unionBranches(parts)
        return u ? { ks: u.ks, dyn: true } : null
      }
      function enclosingFnOf(node) {
        for (let cur = node.parent; cur; cur = cur.parent) if (ts.isFunctionLike(cur)) return cur
        return null
      }
      function nameOfFn(fn) {
        if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text
        if (ts.isMethodDeclaration(fn)) return nameOfPropertyName(fn.name)
        for (const d of varDecls) if (d.init === fn) return d.name
        for (const [n, nodes] of fnDecls) if (nodes.some((x) => x === fn)) return n
        return null
      }
      // 标识符是所在函数的形参（待办行 55 的 ③）＝回看该函数在本文件内的调用点，取同位次实参键集并集。
      // 本文件零调用点（跨文件传入）或同名歧义 ⇒ 判不可静态判定，不猜。
      function keysFromParamPass(ident, atNode, depth) {
        if (depth > KEY_DEPTH_MAX) return null
        const fn = enclosingFnOf(atNode)
        if (!fn) return null
        const idx = fn.parameters.findIndex((p) => p.name && ts.isIdentifier(p.name) && p.name.text === ident.text)
        if (idx < 0) return null
        const nm = nameOfFn(fn)
        if (!nm) return null
        if ((fnDecls.get(nm) || []).length !== 1) return null
        const parts = []
        for (const cs of fnCallSites) {
          if (cs.name !== nm) continue
          parts.push(cs.node.arguments[idx] ? keysOfExpr(cs.node.arguments[idx], cs.node.arguments[idx], depth + 1) : null)
        }
        if (parts.length === 0) return null
        const u = unionBranches(parts)
        return u ? { ks: u.ks, dyn: true } : null
      }
      function resolveVarKeys(ident, atNode, depth = 0) {
        const callPos = atNode.getStart(sf)
        for (const scope of scopeChainOf(atNode)) {
          let best = null
          for (const d of varDecls) {
            if (d.name !== ident.text || d.scope !== scope || d.pos >= callPos) continue
            if (!best || d.pos > best.pos) best = d
          }
          if (best) {
            const init = depth > KEY_DEPTH_MAX ? null : keysOfExpr(best.init, best.init, depth + 1)
            const muts = varMutations.filter((m) => m.name === ident.text && m.scope === scope && m.pos > best.pos && m.pos < callPos)
            if (!init && muts.length === 0) return null // 初值取不到键集且无可见增键＝保持「未回看到」语义
            const ks = new Set(init ? init.ks : [])
            let dyn = init ? init.dyn : true
            for (const m of muts) {
              if (m.key) ks.add(m.key) // 逐键赋值＝可静态恢复的增键
              else dyn = true // 整体重新赋值＝键集不可穷尽
            }
            return { ks, dyn }
          }
        }
        return keysFromParamPass(ident, atNode, depth)
      }
      function isDynamicObj(node) {
        return node && ts.isObjectLiteralExpression(node) && node.properties.some((p) => ts.isSpreadAssignment(p))
      }
      function visit(node) {
        if (ts.isCallExpression(node)) {
          const callee = node.expression
          let fname = null
          if (ts.isIdentifier(callee)) fname = callee.text
          else if (ts.isPropertyAccessExpression(callee)) fname = callee.name.text
          if (fname && calleeNames.has(fname) && node.arguments.length >= 1) {
            const a0 = node.arguments[0]
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 + offset
            const action = ts.isStringLiteral(a0) ? a0.text : null
            if (!action) { nonLiteralAction++; nonLiteralActionSites.push(`${relPosix(f)}:${line} — ${fname}(action 名为变量/拼接)`); }
            else {
              // 先剥静态包装（`as` / `satisfies` / 括号 / `!` / `<T>`），再判 data 实参形态。
              // 断言包裹运行时不改变对象本身，剥掉后仍按字面量/变量取键＝加断言不再能静音（批 L-13 登记 L②）。
              const a1raw = node.arguments[1]
              const a1 = unwrapStatic(a1raw)
              let keys = null
              let dyn = false
              if (!a1raw) noDataArg++
              else if (ts.isObjectLiteralExpression(a1)) {
                const r0 = literalKeys(a1)
                keys = r0.ks
                dyn = r0.dyn
              } else {
                // 其余形态一律先交 keysOfExpr 试过（三元／`||`·`??` 兜底／标识符／本文件内函数调用），
                // 确实取不到才落「不可静态判定」并点名形态＝失明面必须可查验，禁静默跳过。
                const r = keysOfExpr(a1, a1)
                if (r) {
                  keys = r.ks
                  dyn = r.dyn
                } else {
                  nonLiteralData++
                  // 点名须带可复核的标识符／被调名：只写 SyntaxKind 的话下一位无从判断该去哪个文件找定义。
                  const shape = !a1 ? '无'
                    : a1.kind === ts.SyntaxKind.Identifier ? '标识符 ' + a1.getText(sf) + '（同作用域与本文件调用点皆回不到键集）'
                      : ts.isCallExpression(a1) ? `函数调用 ${a1.expression.getText(sf)}()（本文件无该定义＝解析单元为单文件，跨文件构造不猜）`
                        : ts.SyntaxKind[a1.kind]
                  nonLiteralDataSites.push(`${relPosix(f)}:${line} — ${action} (${fname}) — data 实参形态 ${shape}${a1 !== a1raw ? '（已剥 as/括号/! 等静态包装后仍非字面量）' : ''}`)
                  keys = null
                  dyn = true
                }
              }
              if (keys) rows.push({ file: relPosix(f), line, action, keys, dyn, call: fname })
            }
          }
          ts.forEachChild(node, visit)
          return
        }
        ts.forEachChild(node, visit)
      }
      ts.forEachChild(sf, visit)
    }
  }
  // 分类
  const onBare = [], undeclared = [], safe = []
  const unknownRows = []
  let unknownContract = 0
  for (const r of rows) {
    const e = contract.get(r.action)
    if (!e) { unknownContract++; unknownRows.push(r); continue }
    if (!e.preciseIn) { onBare.push(r); continue }
    if (!e.keys) { onBare.push(r); continue }
    const legal = legalKeysOf(r.action)
    r.hasSchema = handlerCallsValidateSchema(r.action)
    const bad = [...r.keys].filter((k) => !legal.has(k))
    if (bad.length === 0) safe.push(r)
    else undeclared.push({ r, bad })
  }
  say(`════════ PART 3｜${label} 调用壳 ════════`)
  say(`扫描文件 = ${files.length}｜抽到调用点（action 名 + 字面量 data）= ${rows.length}`)
  say(`  action 名非常量（不可静态判定）= ${nonLiteralAction}｜data 非字面量/未回看到 = ${nonLiteralData}｜无 data 实参 = ${noDataArg}`)
  say(`  契约里查无此 action = ${unknownContract}`)
  say(`  站点落在裸基底 action 上（剥基底后签名 ActionContract[A]['in'] 直接不存在）= ${onBare.length}`)
  say(`  in 精确但传了未声明键（立刻 TS 报错）= ${undeclared.length} 站点，键位点合计 ${undeclared.reduce((s, x) => s + x.bad.length, 0)}`)
  say(`  安全（传键全在声明内）= ${safe.length}`)
  say(`  未声明键站点里 handler 无 validateSchema 的（补声明＝首次让该 schema 进运行时，属行为变更）= ${undeclared.filter((x) => !x.r.hasSchema).length}`)
  say(`  裸基底站点涉及的 action 里 handler 无 validateSchema 的 = ${new Set(onBare.filter((r) => !handlerCallsValidateSchema(r.action)).map((r) => r.action)).size} 条`)
  const d1 = new Map()
  for (const x of undeclared) d1.set(domainOf(x.r.action), (d1.get(domainOf(x.r.action)) || 0) + 1)
  const d2 = new Map()
  for (const x of onBare) d2.set(domainOf(x.action), (d2.get(domainOf(x.action)) || 0) + 1)
  say('  未声明键站点按域：' + [...d1.entries()].sort((a, b) => b[1] - a[1]).map(([d, c]) => `${d}=${c}`).join(' '))
  say('  裸基底站点按域：' + [...d2.entries()].sort((a, b) => b[1] - a[1]).map(([d, c]) => `${d}=${c}`).join(' '))
  say('')
  say(`—— ${label}：传了未声明键的站点明细 ——`)
  for (const x of undeclared.sort((a, b) => a.r.file.localeCompare(b.r.file) || a.r.line - b.r.line)) {
    say(`  ${x.r.file}:${x.r.line} — ${x.r.action} (${x.r.call}) — 未声明键: ${x.bad.join(', ')}${x.r.dyn ? ' [含展开，键集不完整]' : ''}${x.r.hasSchema ? '' : ' [handler 无 validateSchema]'}`)
  }
  say('')
  say(`—— ${label}：落在裸基底 action 上的站点（前 400 行明细截断）——`)
  for (const x of onBare.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) {
    say(`  ${x.file}:${x.line} — ${x.action} — 传键: ${[...x.keys].sort().join(', ') || '（空对象）'}${x.dyn ? ' [含展开，键集不完整]' : ''}`)
  }
  say('')
  say(`—— ${label}：契约里查无此 action 的调用点（剥基底与本项无关，但属注册表漂移）——`)
  for (const r of unknownRows) say(`  ${r.file}:${r.line} — ${r.action} — 传键: ${[...r.keys].sort().join(', ')}`)
  say('')
  say(`—— ${label}：不可静态判定的站点 ——`)
  for (const s of nonLiteralActionSites) say('  ' + s)
  for (const s of nonLiteralDataSites) say('  ' + s)
  say('')
  return { rows, onBare, undeclared, safe, nonLiteralAction, nonLiteralData, unknownContract }
}

const aw = analyzeClientSide('admin-web', path.join(ROOT, 'admin-web', 'src'), ['.ts', '.vue'], new Set(['post', 'postOrThrow']), [])
const mp = analyzeClientSide('miniprogram', path.join(ROOT, 'miniprogram'), ['.ts', '.js'], new Set(['call', 'callOrToast', 'doCall']), ['utils/request.ts', 'utils/request.js', 'node_modules'])

// ─────────────────────────────────────────────────────────────
// Part 4：生成器侧（只读代码，不改）
// ─────────────────────────────────────────────────────────────
const gen = fs.readFileSync(path.join(ROOT, 'server', 'scripts', 'gen_action_types.ts'), 'utf8').split('\n')
const gfind = (re) => gen.map((l, i) => [i + 1, l]).filter(([ , l]) => re.test(l)).map(([n]) => n)
say('════════ PART 4｜生成器侧前提（现查）════════')
say(`in 精确形状来源：extractTypeStrings() 用 TS typeChecker 取 validator schema 变量类型的 typeArguments[1]（Vine Input 泛型），typeToString 打印`)
say(`  相关行：bindings 解析 parseActionBindings() @ ${gfind(/function parseActionBindings/)[0]}｜类型提取 extractTypeStrings @ ${gfind(/function extractTypeStrings/)[0]}｜兜底 typeMap[action]='Record<string, unknown>' @ ${gfind(/typeMap\[action\] = 'Record<string, unknown>'/)[0]}`)
say(`  ActionContract 条目列表来源 = parseActionMeta()（registry.ts ACTION_META 正则）@ ${gfind(/function parseActionMeta/)[0]}`)
say(`  基底 in 发射 @ ${gfind(/in: Record<string, unknown>/).join(',')}`)
say(`  override 发射（preciseIn !== 'Record<string, unknown>' 才写 in）@ ${gfind(/if \(preciseIn && preciseIn !==/)[0]}-${gfind(/overrides.push\(.in: /)[0]}`)
say(`  裸基底写法（无 override / 仅 out override）@ ${gfind(/'\$\{action\}': ActionContractEntry/).join(',')}`)
say('')
say('剥基底须改的具体位置（仅点名，未修改）：')
say('  1) ActionContractEntry 定义发射行：删 `in: Record<string, unknown>` 并改为 `in: TIn` 泛型参数或直接要求每 action 自带 in')
say('  2) generateDts 循环：无 preciseIn 的分支目前输出裸 `ActionContractEntry`，须改为输出 `ActionContractEntry & { in: {} }`（否则 keyof/in 取值编译失败）')
say('  3) extractTypeStrings 兜底（typeMap[action] = Record<string, unknown>）与 generateDts 的 `!== "Record<string, unknown>"` 判据需统一，否则兜底动作会退化成裸基底')

// validator 质量：vine.any() 占比（前提性障碍取证）
const valDir = path.join(ROOT, 'server', 'app', 'validators')
let anyTotal = 0, requiredTotal = 0, filesScanned = 0
for (const f of fs.readdirSync(valDir).filter((x) => x.endsWith('.ts') && x !== 'validate.ts')) {
  const c = fs.readFileSync(path.join(valDir, f), 'utf8')
  const anyN = (c.match(/vine\.any\(\)/g) || []).length
  const typedN = (c.match(/vine\.(string|number|boolean|enum|literal|array|object|dates?\.any|date)\(/g) || []).length
  anyTotal += anyN; requiredTotal += typedN; filesScanned++
}
say('')
say(`validator 侧 in 类型质量参考：vine.any() 出现 ${anyTotal} 次 vs 具类型 vine.x() ${requiredTotal} 次（${filesScanned} 文件，含非 action schema 常量，仅作量级参考）`)

// ─────────────────────────────────────────────────────────────
// 汇总：剥基底真实成本
// ─────────────────────────────────────────────────────────────
say('════════ 汇总｜剥 in 基底的真实成本 ════════')
const needDeclare = new Set([...A.map((r) => r.action), ...B.map((x) => x.row.action)])
say(`须补 in 声明的 action（(a) 裸基底有读键 + (b) 精确但读了未声明键）= ${needDeclare.size} 条`)
say(`  其中 (a) 裸基底整表缺 = ${A.length}｜(b) 半表缺 = ${B.length}`)
say('关键前提（现查代码）：server handler 的读键类型来自 actionBody() 的返回值 ActionBody = Record<string, unknown>')
say('  （server/app/api/action-body.ts:16,19-21），并未经 ActionContract[A]["in"] 取值 ⇒ 单剥契约基底，')
say('  server 侧今天不会新增 TS 报错；报错发生在「actionBody 改按 action 泛型取契约 in」这一步（该文件头注释已写明此为终态）。')
say('  两端调用壳相反：admin-web/src/api/client.ts:94-97 与 miniprogram/utils/request.ts:123,270 的签名直接写')
say('  data: ActionContract[A]["in"] ⇒ 基底一剥，落在裸基底 action 上的调用点立刻失去 in 类型（报错面 = 下面的 onBare 计数）。')
say('')
say(`server：(a)=${A.length} 条 action / 读键 ${A.reduce((s, r) => s + r.keys.size, 0)} 个｜(b)=${B.length} 条 action / 未声明键位点 ${B.reduce((s, x) => s + x.undeclared.length, 0)} 个`)
say(`admin-web：裸基底站点=${aw.onBare.length}｜未声明键站点=${aw.undeclared.length}（键位点 ${aw.undeclared.reduce((s, x) => s + x.bad.length, 0)}）`)
say(`miniprogram：裸基底站点=${mp.onBare.length}｜未声明键站点=${mp.undeclared.length}（键位点 ${mp.undeclared.reduce((s, x) => s + x.bad.length, 0)}）`)

// ─────────────────────────────────────────────────────────────
// PART G｜--gate：两端「越键位点」防增量闸
// ─────────────────────────────────────────────────────────────
// 判据单源＝PART 3 的 `legalKeysOf()`（契约 `in` ∪ registry `defaults` ∪ `ACTION_ID_PARAM` 实体 id 键），
//   本闸零另写判据（「生成器并入合法键集」＝量测与闸同一口径，
//   否则会出现「前端确实要传、闸判不能传」的误杀，切片包 §3.1／§3.2）。
// 站点身份＝文件 + action + 越键键名升序；**行号不入身份**——别处插一行不该让既有站点判成「新增」。
// 同一身份可有多个调用点（同文件同 action 同键集两处调用），故带重数 `n`：
//   少了 n 判「已收敛」，多了 n（含基线里整条不存在）判红——没有 n 的话第三处同形态站点会被静默去重溜过。
// 语义＝棘轮：基线外的新位点判红并点名；基线内位点消失（前端删了多传键／契约补了声明）判绿并提示重钉。
// 基线件 `tests/caller_key_excess_baseline.json` 禁手填，只由 `--gate --write` 产出。
// 「键看得见吗」的前置口径＝Part 3 头注的静态取键五路（批 X2 扩面：三元／本文件函数返回值／形参回看调用点）。
//   位点消失有两种成因——前端真删了多传键（改进向，判绿重钉）与闸自身对该形态失明（假绿，须反证）；
//   失明面必须可查验：取不到键集的实参一律逐枚点名形态（产物「不可静态判定的站点」段），禁静默跳过。
function gateSitesOf(side) {
  return side.undeclared.map((x) => ({ file: x.r.file, action: x.r.action, keys: [...x.bad].sort() }))
}
const gateKeyOf = (s) => `${s.file}|${s.action}|${s.keys.join(',')}`
/** 按身份聚合重数，输出稳定序（身份串字典序） */
function gateTally(sites) {
  const m = new Map()
  for (const s of sites) {
    const k = gateKeyOf(s)
    const hit = m.get(k)
    if (hit) hit.n += 1
    else m.set(k, { file: s.file, action: s.action, keys: s.keys, n: 1 })
  }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, v]) => v)
}
if (GATE) {
  const awSites = gateSitesOf(aw)
  const mpSites = gateSitesOf(mp)
  const current = gateTally([...awSites, ...mpSites])
  const curTotal = current.reduce((s, x) => s + x.n, 0)
  if (GATE_WRITE) {
    const payload = {
      version: 1,
      note: '两端调用壳「越键位点」防增量基线（现查重钉，禁手填）。判据单源 = tools/survey_contract_in_blast.js 的 legalKeysOf() 三路并集；站点身份 = 文件|action|越键键名升序（行号不入身份），n = 该身份的调用点重数。',
      asOf: new Date().toISOString().slice(0, 10),
      tool: 'node tools/survey_contract_in_blast.js --gate --write',
      sites: current,
    }
    fs.writeFileSync(CALLER_KEY_BASELINE, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    console.log(`[caller-key-gate] 已重钉基线：${curTotal} 个越键位点（${current.length} 个身份）→ ${relPosix(CALLER_KEY_BASELINE)}`)
    process.exit(0)
  }
  if (!fs.existsSync(CALLER_KEY_BASELINE)) {
    console.error(`[caller-key-gate] 🔴 基线件缺失：${relPosix(CALLER_KEY_BASELINE)}（跑 --gate --write 现查重钉）`)
    process.exit(2)
  }
  let base
  try {
    base = JSON.parse(fs.readFileSync(CALLER_KEY_BASELINE, 'utf8'))
  } catch (e) {
    console.error(`[caller-key-gate] 🔴 基线件不是合法 JSON：${e.message}`)
    process.exit(2)
  }
  if (!base || !Array.isArray(base.sites)) {
    console.error('[caller-key-gate] 🔴 基线件缺 sites 数组（形态不符，禁当空基线放行）')
    process.exit(2)
  }
  const baseTally = new Map(base.sites.map((s) => [gateKeyOf(s), Number(s.n) || 0]))
  const baseTotal = base.sites.reduce((s, x) => s + (Number(x.n) || 0), 0)
  const curMap = new Map(current.map((s) => [gateKeyOf(s), s]))
  const grown = current.filter((s) => (baseTally.get(gateKeyOf(s)) || 0) < s.n)
  const gone = base.sites.filter((s) => (curMap.get(gateKeyOf(s))?.n || 0) < (Number(s.n) || 0))
  console.log(`[caller-key-gate] 现查越键位点 ${curTotal}（admin-web ${awSites.length}｜miniprogram ${mpSites.length}）｜基线 ${baseTotal}｜新增 ${grown.reduce((s, x) => s + x.n - (baseTally.get(gateKeyOf(x)) || 0), 0)}｜已收敛 ${gone.reduce((s, x) => s + ((Number(x.n) || 0) - (curMap.get(gateKeyOf(x))?.n || 0)), 0)}`)
  if (grown.length) {
    console.log('🔴 新增越键位点（传入键不在「契约 in ∪ defaults ∪ 实体 id 键」内，剥基底当日必成 TS 硬错）：')
    for (const s of grown) {
      const was = baseTally.get(gateKeyOf(s)) || 0
      console.log(`  ${s.file} — ${s.action} — ${s.keys.join(', ')} — 现 ${s.n} 处｜基线 ${was} 处`)
    }
    console.log('  正确动作：① 确属前端多传 → 删实参（先逐条读 handler 判有无读点，禁只按注释判）；② server 侧确有读点 → 补 validator 声明，或按切片包 §3.1／§3.2 走实体 id／auth 围栏并入口径。')
    process.exit(1)
  }
  if (gone.length) {
    const n = gone.reduce((s, x) => s + ((Number(x.n) || 0) - (curMap.get(gateKeyOf(x))?.n || 0)), 0)
    console.log(`✅ 零新增；基线内 ${n} 个位点已收敛（改进向），重钉：node tools/survey_contract_in_blast.js --gate --write`)
    for (const s of gone) console.log(`  ${gateKeyOf(s)} — 基线 ${Number(s.n) || 0} 处｜现 ${(curMap.get(gateKeyOf(s))?.n) || 0} 处`)
    process.exit(0)
  }
  console.log('✅ 越键位点与基线逐条一致（含重数），零新增')
  process.exit(0)
}

// ─────────────────────────────────────────────────────────────
// 汇总打印
// ─────────────────────────────────────────────────────────────
console.log(detail.join('\n'))
fs.writeFileSync(OUT_TXT, detail.join('\n') + '\n', 'utf8')
console.log(`\n[written] ${OUT_TXT}`)
