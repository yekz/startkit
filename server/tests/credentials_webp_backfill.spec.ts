// tests/credentials_webp_backfill.spec.ts — 凭证族存量回填作业（`scripts/lib/credentials-webp-backfill.ts`）判据验收
//
// 口径单源 = docs/方案/-凭证原图WebP转码压缩方案.md §4（逐字裁「甲 生产写」）。
// 本 spec 直测 lib（CLI 入口只做 boot／打印／退出码）。
//
//   而必须证明的正确性面是**步骤顺序**（备份→写新件→刷列→复核→删源）与**失败即停该件**。
//   顺序判据只有在「发 UPDATE 的那一刻」回看磁盘才测得准，假库能在 UPDATE 钩子里精确取盘态；
//   真库给不出这个观察点。SQL 文本与绑定形态由 B8 逐字对账钉住；运行腿（转码闸本体／签名正交）
//   已在 tests/credential_webp_encode.spec.ts 用真图真盘验过。
//
// 用例面（十三枚）：
//   B1 归一与计划：refToRel 多形态／四类动作判定／坏 JSON 与外链只计数、缺件读数
//   B2 dry-run：真转码取实产字节，零写盘、零 UPDATE、不建备份目录
//   B3 apply：终态 + 字节收益 + 顺序自证（每次 UPDATE 那一刻旧源仍在盘、新件已落盘）
//   B4 有则不覆／B5 幂等／B6 失败隔离（旧源绝不删）／B6b 判定之外的抛错同样只停该件／B7 跳过集与回落
//   B8 SQL 契约（三条文逐字 + 参数化到底 + 写侧序列化形态）
//   B9 隐私出口（结果面不出现文件名与路径）／B10 CLI 五档
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import {
  backfillCredentialsWebp,
  buildPlan,
  countMissing,
  listCredentialFiles,
  loadRefLedger,
  parseInvocation,
  readStatus,
  refToRel,
  type DiskFile,
  type RawClient,
  type RefEntry,
  type RefLedger,
} from '../scripts/lib/credentials-webp-backfill.js'

// ───────────────────────────── 假库 ─────────────────────────────

class FakeDb implements RawClient {
  calls: Array<{ sql: string; bindings: readonly unknown[] }> = []

  /** 发 UPDATE 时回调，入参＝该次 UPDATE 的绑定（用于在写库那一刻回看磁盘） */
  onUpdate: ((bindings: readonly unknown[]) => void) | null = null

  /** 令这些行的 UPDATE 返回零命中（模拟「行不在／并发已删」） */
  failUpdateFor = new Set<number>()

  /** 令这些行的 UPDATE 直接抛错（模拟「连接断／驱动炸」——判定之外的异常） */
  throwUpdateFor = new Set<number>()

  constructor(readonly rows: Map<number, string | null>) {}

  get updates(): Array<{ sql: string; bindings: readonly unknown[] }> {
    return this.calls.filter((c) => /^UPDATE\b/i.test(c.sql.trim()))
  }

  async rawQuery(sql: string, bindings: readonly unknown[] = []): Promise<unknown> {
    this.calls.push({ sql, bindings })
    const text = sql.trim()
    if (/^UPDATE\b/i.test(text)) {
      const id = Number(bindings[1])
      this.onUpdate?.(bindings)
      if (this.failUpdateFor.has(id)) return [{ affectedRows: 0 }]
      if (this.throwUpdateFor.has(id)) throw new Error('fake: connection lost')
      this.rows.set(id, String(bindings[0]))
      return [{ affectedRows: 1 }]
    }
    if (/^SELECT\s+id,\s*attachments\b/i.test(text)) {
      const out = [...this.rows.entries()]
        .filter(([, t]) => t !== null && String(t).includes('credentials/'))
        .map(([id, t]) => ({ id, attachments: t }))
      return [out, []]
    }
    if (/^SELECT\s+attachments\b/i.test(text)) {
      const id = Number(bindings[0])
      return [[{ attachments: this.rows.get(id) ?? null }], []]
    }
    throw new Error(`假库收到未登记的 SQL：${text}`)
  }
}

// ───────────────────────────── 盘上样本 ─────────────────────────────

const roots: string[] = []
type Observation = { oldExists: boolean; newExists: boolean }
const observations: Observation[] = []

function newRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'app_cred_bf_'))
  roots.push(root)
  mkdirSync(join(root, 'credentials'), { recursive: true })
  return root
}

/** 实色 JPEG（尺寸够大 ⇒ q85e6 WebP 必然更小，避开「未变小」那条回落腿） */
async function makeJpeg(width = 1200, height = 900): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 214, g: 206, b: 190 } } })
    .jpeg({ quality: 95 })
    .toBuffer()
}

async function putJpeg(root: string, name: string): Promise<Buffer> {
  const bytes = await makeJpeg()
  writeFileSync(join(root, 'credentials', name), bytes)
  return bytes
}

function putRaw(root: string, name: string, bytes: Buffer | string): void {
  writeFileSync(join(root, 'credentials', name), bytes)
}

/** 盘态指纹（rel → md5），dry-run／幂等用例用它证「没动过」 */
function fingerprint(root: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (absDir: string): void => {
    for (const ent of readdirSync(absDir, { withFileTypes: true })) {
      const abs = join(absDir, ent.name)
      if (ent.isDirectory()) walk(abs)
      else out.set(relative(root, abs), createHash('md5').update(readFileSync(abs)).digest('hex'))
    }
  }
  walk(join(root, 'credentials'))
  return out
}

/** 库内引用文本（与 AppBaseModel 写侧同形＝JSON.stringify(带 /uploads/ 前缀的字符串数组)） */
function refs(...rel: string[]): string {
  return JSON.stringify(rel.map((r) => `/uploads/${r}`))
}

// ───────────────────────────── 用例 ─────────────────────────────

test.group('凭证存量回填作业', (group) => {
  group.each.teardown(() => {
    while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
    observations.length = 0
  })

  // ── B1 归一与计划 ────────────────────────────────────────────────
  test('B1-1 refToRel：剥 /uploads/ 与签名串，外链与空值判 null', () => {
    assert.equal(refToRel('/uploads/credentials/a.jpg'), 'credentials/a.jpg')
    assert.equal(
      refToRel(`/uploads/credentials/a.jpg?e=1728000000&s=${'0'.repeat(64)}`),
      'credentials/a.jpg',
      '签名串应剥掉（库存未签名相对路径，签名只在 URL 派生层）',
    )
    assert.equal(refToRel('credentials/a.jpg'), 'credentials/a.jpg', '无前缀形态同样认')
    assert.equal(refToRel('/uploads/photos/a.jpg'), null, '非凭证子目录不属本作业')
    assert.equal(refToRel('https://cdn.example.com/img.png'), null, '外链绝不触碰')
    assert.equal(refToRel('https://cdn.example.com/a.jpg'), null, 'https 外链绝不触碰')
    assert.equal(refToRel(''), null)
    assert.equal(refToRel(null), null)
  })

  test('B1-2 buildPlan：四类动作各归位，目标已在盘即判「有则不覆」', async () => {
    const root = newRoot()
    await putJpeg(root, 'a.jpg') // 有引用 ⇒ transcode
    await putJpeg(root, 'b.jpg') // 库内零引用 ⇒ skip_unreferenced
    putRaw(root, 'c.webp', 'sentinel') // 已是 webp ⇒ skip_ext
    putRaw(root, 'd.gif', 'sentinel') // 动图 ⇒ skip_ext
    await putJpeg(root, 'e.jpg') // 目标 e.webp 已在盘 ⇒ skip_target_exists
    putRaw(root, 'e.webp', 'sentinel')

    const byRel = new Map<string, RefEntry[]>([
      ['credentials/a.jpg', [{ expenseId: 11, ref: '/uploads/credentials/a.jpg' }]],
      ['credentials/c.webp', [{ expenseId: 12, ref: '/uploads/credentials/c.webp' }]],
      ['credentials/d.gif', [{ expenseId: 13, ref: '/uploads/credentials/d.gif' }]],
      ['credentials/e.jpg', [{ expenseId: 14, ref: '/uploads/credentials/e.jpg' }]],
    ])
    const ledger: RefLedger = { byRel, refs: byRel.size, malformedRows: 0 }
    const plan = buildPlan(listCredentialFiles(root), ledger, root)
    const action = (rel: string): string => String(plan.find((p) => p.rel === rel)?.action)
    assert.equal(action('credentials/a.jpg'), 'transcode')
    assert.equal(action('credentials/b.jpg'), 'skip_unreferenced')
    assert.equal(action('credentials/c.webp'), 'skip_ext')
    assert.equal(action('credentials/d.gif'), 'skip_ext')
    assert.equal(action('credentials/e.jpg'), 'skip_target_exists')
    assert.equal(plan.find((p) => p.rel === 'credentials/a.jpg')?.newRel, 'credentials/a.webp')
    assert.ok(plan.every((p) => p.action === 'transcode' || p.reason !== null), '非转码件须都带原因')
  })

  test('B1-3 坏 JSON 行只计数不写、外链不建引用、缺件读数点名「库有位上没有」', async () => {
    const root = newRoot()
    await putJpeg(root, 'ok.jpg')
    const db = new FakeDb(
      new Map<number, string | null>([
        [1, refs('credentials/ok.jpg')],
        [2, "['/uploads/credentials/loose.jpg'"], // 含 credentials/ 但非法 JSON ⇒ malformedRows（禁猜、禁写）
        [3, JSON.stringify(['https://cdn.example.com/x.jpg', 'https://cdn.example.com/y.jpg'])], // 外链 ⇒ 不计数
        [4, refs('credentials/ghost.jpg')], // 库里有引用、盘上缺件 ⇒ missing
      ]),
    )
    const ledger = await loadRefLedger(db)
    assert.equal(ledger.malformedRows, 1, '非法 JSON 行应计数（禁猜、禁写这些行）')
    assert.equal(ledger.refs, 2, 'ok 一处 + ghost 一处')
    const files: DiskFile[] = listCredentialFiles(root)
    assert.equal(countMissing(ledger, files), 1)

    const status = await readStatus(db, root)
    assert.equal(status.missingOnDisk, 1)
    assert.equal(status.refs, 2)
    assert.equal(status.malformedRows, 1)
    assert.equal(status.plannedFiles, 1, 'ghost 只在库里不在盘上 ⇒ 不进计划（本作业只处理盘上件）')
    assert.equal(status.unreferenced, 0)
    assert.equal(db.updates.length, 0, 'readStatus 零写库')
  })

  // ── B2 dry-run 零副作用 ─────────────────────────────────────────
  test('B2 dry-run：真转码取实产字节，但零写盘、零 UPDATE、不建备份目录', async () => {
    const root = newRoot()
    const backupRoot = join(root, 'backup')
    await putJpeg(root, 'a.jpg')
    await putJpeg(root, 'b.jpg')
    const db = new FakeDb(
      new Map<number, string | null>([
        [1, refs('credentials/a.jpg')],
        [2, refs('credentials/b.jpg', 'credentials/a.jpg')],
      ]),
    )
    const before = fingerprint(root)
    const r = await backfillCredentialsWebp(db, { dryRun: true, backupRoot, uploadsRoot: root })

    assert.equal(r.transcoded, 2, 'dry-run 计划照出')
    assert.equal(r.failed, 0)
    assert.ok(r.status.plannedOutBytes > 0, 'dry-run 应带回真实转码字节（与 apply 同口径）')
    assert.ok(r.bytesAfter < r.bytesBefore, `产物应更小：${r.bytesBefore} → ${r.bytesAfter}`)
    assert.deepEqual([...fingerprint(root)], [...before], 'dry-run 磁盘必须逐文件指纹不变')
    assert.equal(db.updates.length, 0, 'dry-run 零 UPDATE')
    assert.ok(!existsSync(backupRoot), 'dry-run 不该建备份目录')
    assert.ok(!existsSync(join(root, 'credentials', 'a.webp')), 'dry-run 不写新件')
  })

  // ── B3 apply：终态 + 顺序自证 ───────────────────────────────────
  test('B3 apply：备份→写新件→刷列→复核→删源；每次 UPDATE 那一刻旧件仍在盘、新件已落盘', async () => {
    const root = newRoot()
    const backupRoot = join(root, 'backup')
    const srcA = await putJpeg(root, 'a.jpg')
    const srcB = await putJpeg(root, 'b.jpg')
    const db = new FakeDb(
      new Map<number, string | null>([
        [1, refs('credentials/a.jpg')],
        [2, refs('credentials/b.jpg', 'credentials/a.jpg')],
        [3, refs('credentials/a.jpg')],
      ]),
    )
    // 顺序证据：写库的当刻回看磁盘。只统计「本次 UPDATE 真的把该枚旧引用换成了新引用」的那些件
    // （同一行会被批次里多枚件各写一次，不做这层过滤会把上一轮的产物误计成本轮的替换）。
    db.onUpdate = (bindings) => {
      const next = String(bindings[0])
      const id = Number(bindings[1])
      const prev = String(db.rows.get(id) ?? '')
      for (const base of ['a', 'b'] as const) {
        const replaced =
          prev.includes(`credentials/${base}.jpg`) && next.includes(`credentials/${base}.webp`)
        if (!replaced) continue
        observations.push({
          oldExists: existsSync(join(root, `credentials/${base}.jpg`)),
          newExists: existsSync(join(root, `credentials/${base}.webp`)),
        })
      }
    }
    const r = await backfillCredentialsWebp(db, { dryRun: false, backupRoot, uploadsRoot: root })

    assert.equal(r.failed, 0, JSON.stringify(r.failures))
    assert.equal(r.transcoded, 2)
    assert.equal(r.refsUpdated, 4, 'a 被三行引用 + b 被一行引用')
    assert.equal(r.rowsUpdated, 4, '刷列写盘次数＝各件去重行号之和（同一行可被两枚件各写一次）')
    assert.ok(r.bytesAfter < r.bytesBefore, `产物应更小：${r.bytesBefore} → ${r.bytesAfter}`)

    assert.equal(observations.length, 4, JSON.stringify(observations))
    assert.ok(observations.every((o) => o.oldExists), '刷列时旧源必须仍在盘（删源不得抢在前面）')
    assert.ok(observations.every((o) => o.newExists), '刷列时新件必须已落盘（引用不得指向空）')

    for (const [base, src] of [['a', srcA], ['b', srcB]] as const) {
      const absNew = join(root, 'credentials', `${base}.webp`)
      assert.equal((await sharp(readFileSync(absNew)).metadata()).format, 'webp')
      assert.ok(statSync(absNew).size < src.length, '产物应更小')
      assert.ok(!existsSync(join(root, 'credentials', `${base}.jpg`)), '旧源应已删')
      const absBackup = join(backupRoot, 'credentials', `${base}.jpg`)
      assert.ok(existsSync(absBackup), '旧件应已备份')
      assert.ok(readFileSync(absBackup).equals(src), '备份件应逐字等于源件')
    }
    for (const id of [1, 2, 3]) {
      const text = String(db.rows.get(id))
      assert.ok(!text.includes('.jpg'), `旧引用应清除：${text}`)
      assert.ok(Array.isArray(JSON.parse(text)))
    }
    assert.deepEqual(JSON.parse(String(db.rows.get(1))), ['/uploads/credentials/a.webp'])
    assert.deepEqual(JSON.parse(String(db.rows.get(2))), [
      '/uploads/credentials/b.webp',
      '/uploads/credentials/a.webp',
    ])
  })

  // ── B4 有则不覆 ─────────────────────────────────────────────────
  test('B4 目标件已在盘：判 skip_target_exists、既有产物字节逐字不动、零 UPDATE', async () => {
    const root = newRoot()
    await putJpeg(root, 'a.jpg')
    putRaw(root, 'a.webp', 'PRE-EXISTING')
    const db = new FakeDb(new Map<number, string | null>([[1, refs('credentials/a.jpg')]]))
    const r = await backfillCredentialsWebp(db, {
      dryRun: false,
      backupRoot: join(root, 'backup'),
      uploadsRoot: root,
    })
    assert.equal(r.skippedTargetExists, 1)
    assert.equal(r.transcoded, 0)
    assert.equal(r.failed, 0)
    assert.equal(readFileSync(join(root, 'credentials', 'a.webp'), 'utf-8'), 'PRE-EXISTING', '有则不覆')
    assert.ok(existsSync(join(root, 'credentials', 'a.jpg')), '旧源不该被删')
    assert.equal(db.updates.length, 0)
  })

  // ── B5 幂等 ─────────────────────────────────────────────────────
  test('B5 幂等：二次跑零计划、零 UPDATE、盘态不变', async () => {
    const root = newRoot()
    await putJpeg(root, 'a.jpg')
    await putJpeg(root, 'b.jpg')
    const db = new FakeDb(
      new Map<number, string | null>([
        [1, refs('credentials/a.jpg')],
        [2, refs('credentials/b.jpg')],
      ]),
    )
    const opts = { dryRun: false, backupRoot: join(root, 'backup'), uploadsRoot: root }
    const first = await backfillCredentialsWebp(db, opts)
    assert.equal(first.transcoded, 2)
    const after = fingerprint(root)
    const updatesAfterFirst = db.updates.length

    const second = await backfillCredentialsWebp(db, opts)
    assert.equal(second.status.plannedFiles, 0, '二次跑零计划')
    assert.equal(second.transcoded, 0)
    assert.equal(second.skippedExt, 2, '已全部是 .webp ⇒ 落进跳过集')
    assert.equal(db.updates.length - updatesAfterFirst, 0, '二次跑零 UPDATE')
    assert.deepEqual([...fingerprint(root)], [...after], '二次跑盘态不变')
  })

  // ── B6 失败隔离 ─────────────────────────────────────────────────
  test('B6 一枚 UPDATE 零命中：该件旧源绝不删、其余件照常完成、台账只带序号', async () => {
    const root = newRoot()
    await putJpeg(root, 'a.jpg') // 归属行的 UPDATE 判零命中
    await putJpeg(root, 'b.jpg') // 正常件
    const db = new FakeDb(
      new Map<number, string | null>([
        [1, refs('credentials/a.jpg')],
        [2, refs('credentials/b.jpg')],
      ]),
    )
    db.failUpdateFor.add(1)
    const backupRoot = join(root, 'backup')
    const r = await backfillCredentialsWebp(db, { dryRun: false, backupRoot, uploadsRoot: root })

    assert.equal(r.failed, 1)
    assert.equal(r.failures.length, 1)
    assert.equal(r.failures[0]!.step, 'db-write')
    assert.equal(r.failures[0]!.index, 0)
    assert.equal(r.transcoded, 1, 'b 照常完成')
    assert.ok(existsSync(join(root, 'credentials', 'a.jpg')), '刷列未成 ⇒ 旧源绝不删')
    assert.ok(existsSync(join(root, 'credentials', 'a.webp')), '已写的新件留着（无害多余件，禁反手删掉现场）')
    assert.ok(existsSync(join(backupRoot, 'credentials', 'a.jpg')), '失败件的备份也在场')
    assert.ok(!existsSync(join(root, 'credentials', 'b.jpg')), 'b 正常收口')
    assert.ok(String(db.rows.get(1)).includes('.jpg'), '失败行的引用文本保持原样')
  })

  // ── B6b 判定之外的抛错也只停该件 ────────────────────────────────
  test('B6b 单件抛错（连接断类）：整批不中止、该件旧源不删、落账 step=exception', async () => {
    const root = newRoot()
    await putJpeg(root, 'a.jpg')
    await putJpeg(root, 'b.jpg')
    const db = new FakeDb(
      new Map<number, string | null>([
        [1, refs('credentials/a.jpg')],
        [2, refs('credentials/b.jpg')],
      ]),
    )
    db.throwUpdateFor.add(1)
    const r = await backfillCredentialsWebp(db, {
      dryRun: false,
      backupRoot: join(root, 'backup'),
      uploadsRoot: root,
    })
    assert.equal(r.failed, 1, '抛错计失败，不许整批中止')
    assert.equal(r.failures[0]?.step, 'exception')
    assert.equal(r.transcoded, 1, '后续件照常完成')
    assert.ok(existsSync(join(root, 'credentials', 'a.jpg')), '抛错件旧源绝不删')
    assert.ok(!existsSync(join(root, 'credentials', 'b.jpg')), 'b 正常收口')
    assert.ok(!JSON.stringify(r.failures).includes('credentials'), '异常原因不得带出路径')
  })

  // ── B7 跳过集与回落 ─────────────────────────────────────────────
  test('B7 已是 webp 与转码不成的坏字节：原样不动、回落不算失败', async () => {
    const root = newRoot()
    putRaw(root, 'a.webp', 'SENTINEL-WEBP-BYTES')
    putRaw(root, 'junk.png', 'definitely-not-an-image')
    const db = new FakeDb(
      new Map<number, string | null>([
        [1, refs('credentials/a.webp')],
        [2, refs('credentials/junk.png')],
      ]),
    )
    const r = await backfillCredentialsWebp(db, {
      dryRun: false,
      backupRoot: join(root, 'backup'),
      uploadsRoot: root,
    })
    assert.equal(r.skippedExt, 1, '已是 webp ⇒ 跳过集')
    assert.equal(r.fellBack, 1, '坏字节 ⇒ 转码腿判不压，属回落不是失败')
    assert.equal(r.failed, 0)
    assert.equal(readFileSync(join(root, 'credentials', 'a.webp'), 'utf-8'), 'SENTINEL-WEBP-BYTES')
    assert.equal(readFileSync(join(root, 'credentials', 'junk.png'), 'utf-8'), 'definitely-not-an-image')
    assert.equal(db.updates.length, 0, '回落件与跳过件都不刷列')
    assert.ok(existsSync(join(root, 'credentials', 'junk.png')), '回落件保留原样')
  })

  // ── B8 SQL 契约 ─────────────────────────────────────────────────
  test('B8 SQL 三条文本逐字对账、参数化到底、写侧仍是 JSON.stringify(string[])', async () => {
    const root = newRoot()
    await putJpeg(root, 'a.jpg')
    const db = new FakeDb(new Map<number, string | null>([[7, refs('credentials/a.jpg')]]))
    await backfillCredentialsWebp(db, {
      dryRun: false,
      backupRoot: join(root, 'backup'),
      uploadsRoot: root,
    })
    const distinct = [...new Set(db.calls.map((c) => c.sql))].sort()
    assert.deepEqual(
      distinct,
      [
        'SELECT attachments AS attachments FROM expenses WHERE id = ?',
        'SELECT id, attachments AS attachments FROM expenses WHERE attachments LIKE ?',
        'UPDATE expenses SET attachments = ? WHERE id = ?',
      ],
      '本作业只许发这三条语句（表名列名钉死，禁隐式扩面）',
    )
    for (const c of db.calls) {
      assert.ok(!/credentials\/|\.(jpg|webp|png)/.test(c.sql), `SQL 文本里不得出现文件名：${c.sql}`)
      assert.ok(!/\d/.test(c.sql.split('WHERE')[1] ?? ''), `WHERE 段不得拼字面值：${c.sql}`)
    }
    const scan = db.calls.find((c) => /LIKE \?/.test(c.sql))!
    assert.deepEqual(scan.bindings, ['%credentials/%'])
    const upd = db.updates[0]!
    assert.equal(upd.bindings.length, 2)
    assert.equal(typeof upd.bindings[1], 'number')
    const arr = JSON.parse(String(upd.bindings[0])) as unknown
    assert.ok(Array.isArray(arr), '写侧形态＝字符串数组的 JSON 文本（与 AppBaseModel 同形）')
    assert.deepEqual(arr, ['/uploads/credentials/a.webp'])
  })

  // ── B9 隐私出口 ─────────────────────────────────────────────────
  test('B9 失败台账只带序号／步骤／原因，不出现文件名与路径（凭证＝财务单据）', async () => {
    const root = newRoot()
    await putJpeg(root, 'secret-doc-name.jpg')
    const db = new FakeDb(new Map<number, string | null>([[1, refs('credentials/secret-doc-name.jpg')]]))
    db.failUpdateFor.add(1)
    const r = await backfillCredentialsWebp(db, {
      dryRun: false,
      backupRoot: join(root, 'backup'),
      uploadsRoot: root,
    })
    assert.equal(r.failed, 1)
    assert.deepEqual(Object.keys(r.failures[0]!).sort(), ['index', 'reason', 'step'])
    const dump = JSON.stringify(r.failures)
    assert.ok(!dump.includes('secret-doc-name'), '失败台账禁带文件名')
    assert.ok(!dump.includes('credentials'), '失败台账禁带路径')
    for (const f of r.failures) assert.ok(!f.reason.includes('/'), `原因码不含路径：${f.reason}`)
  })

  // ── B10 CLI 参数 ────────────────────────────────────────────────
  test('B10 parseInvocation 五档：只读／干跑／落地必带 --backup／互斥／未知旗标', () => {
    assert.deepEqual(parseInvocation(['--status']), { status: true, dryRun: false, backupRoot: '', error: null })
    assert.deepEqual(parseInvocation(['--dry-run']), { status: false, dryRun: true, backupRoot: '', error: null })
    assert.deepEqual(parseInvocation(['--backup=/home/www/bak']), {
      status: false,
      dryRun: false,
      backupRoot: '/home/www/bak',
      error: null,
    })
    assert.ok(parseInvocation([]).error?.includes('--backup'), '无参＝落地档，禁无备份写盘写库')
    assert.ok(parseInvocation(['--status', '--dry-run']).error)
    assert.ok(parseInvocation(['--status', '--backup=/x']).error)
    assert.ok(parseInvocation(['--backup=/x', '--backup=/y']).error)
    assert.ok(parseInvocation(['--force']).error?.includes('未知参数'))
  })
})