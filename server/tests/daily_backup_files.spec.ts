/**
 * tests/daily_backup_files.spec.ts — L2-files（uploads 备份腿）形状
 *   ＝逐字裁「3 丙」的执法面（「不另立 P2 登记，直接查因改脚本」）
 *
 * 钉住九件事：
 *  ① 病灶不复发＝**没有截断分支**：文件数远超名单入册上限时，落库行仍须 `count==total`、`status='success'`
 *     （旧形此处是 `count=200 / total=24,817 / status=partial / error=NULL`，覆盖率 ≈0.8%）。
 *  ② 接力面＝第二夜未变的文件走 hard link（inode 与前夜相同＝不占新块），只有变更/新增才真复制。
 *  ③ 失败面必须自带理由＝`status='partial'` 时 `error` 非空并写明是哪一类（超体积/延后/复制失败）。
 *  ④ 磁盘预算闸＝放不下时把尾部踢成 `missing`＋写 `error`，且恒等式 `count + missing == total` 成立
 *     （宁可报不完整，禁静默少备——这条恒等式就是旧脚本缺的那面镜子）。
 *  ⑤ 名单（`.manifest.tsv`）往返＝渲染/解析双射，坏行跳过不抛；接力源只认「日期形态＋早于本夜＋带名单」的最新目录；
 *     v1 四列名单（无 `ino`）照样读＝升级那晚不许把备份腿顶死。
 *  ⑥ `listUploadFiles`＝跳 `thumbs`、深层目录 rel 用 `/` 分隔（rel 形态是名单与还原的对账键）。
 *  ⑦ 假守卫自证＝`buildLedgerRoster` 上限 0 即零入册、上限充足即全入册且不越 TEXT 字节线。
 *  ⑧ `system.backup_snapshot_link_live` 开关两形各自成立：关＝链前一夜（基线被最新一夜长期钉住），
 *     开＝链**现役原件**（快照对未变件零新块，那份基线能随保留窗轮转释放）。
 *  ⑨ inode 绊线＝size＋mtime 与前夜名单逐字相同、却已是另一枚 inode（rename 顶替）⇒ 一律真复制，
 *     并把枚数记进 `rewritten`（不判 partial：复制走的就是新内容，一枚没少备）。
 *
 * 号位：独立文件，不沿用 raw 拆分家族号位。
 *
 * ⚠️ 引导面（同 tests/daily_backup_raw.spec.ts）：本文件名首字母 `d` 排在 `tests/ignitor-boot.ts` 的 `i` 之前，
 *   JAPA_FILES 单文件模式下 FilesManager 按文件名排序会把被测模块排在引导之前 ⇒ 必须条件动态 import。
 *   本测自身不碰 DB（`writeLedger`／`writeAudit` 全部注假件），引导只是为规避顶层 `@adonisjs/core/services/logger`
 *   与模型元数据在 app 未就绪时求值。
 */
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (process.env.JAPA_FILES) await import('./ignitor-boot.js')
const {
  FILES_SUBDIR,
  MANIFEST_NAME,
  LEDGER_ROSTER_BYTES,
  backupUploads,
  buildLedgerRoster,
  listUploadFiles,
  parseManifest,
  previousSnapshot,
  renderManifest,
} = await import('../app/tasks/backup-files.js')

/** 一次 `backupUploads` 的假件收口：落库行与审计参数各留一份，断言只读内存、不落 DB。 */
function fakeLeg({
  uploadsDir,
  backupRoot,
  rosterCap,
  maxFileBytes,
  availBytes,
  diskMarginBytes,
  linkLive = false,
}: {
  uploadsDir: string
  backupRoot: string
  rosterCap?: number
  maxFileBytes?: number
  availBytes?: number
  diskMarginBytes?: number
  linkLive?: boolean
}) {
  const rows: Array<Record<string, unknown>> = []
  const audits: Array<Record<string, unknown>> = []
  const run = (t: string, destRoot: string) =>
    backupUploads('test', t, destRoot, {
      uploadsDir,
      backupRoot,
      rosterCap,
      maxFileBytes,
      linkLive, // 必传：缺省值走 ConfigService ⇒ 会去碰库，本测一条 DB 都不碰
      diskMarginBytes,
      availBytes: () => availBytes ?? Number.POSITIVE_INFINITY,
      writeLedger: async (row) => {
        rows.push(row as unknown as Record<string, unknown>)
      },
      writeAudit: async (params) => {
        audits.push(params)
      },
    })
  return { rows, audits, run }
}

function touch(file: string, content: string, mtimeMs?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  if (mtimeMs !== undefined) {
    const t = mtimeMs / 1000
    fs.utimesSync(file, t, t)
  }
}

test.group('daily_backup · L2-files 快照接力形状', () => {
  test('① 无截断：文件数压过名单上限时仍须 count==total 且 success（旧形此处 partial／200/24,817）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'l2files-1-'))
    try {
      const uploads = path.join(root, 'uploads')
      for (let i = 0; i < 7; i++) touch(path.join(uploads, `a${i}.png`), `x${i}`, 1_700_000_000_000)
      const leg = fakeLeg({ uploadsDir: uploads, backupRoot: path.join(root, 'backups'), rosterCap: 2, maxFileBytes: 1024 })
      const r = await leg.run('2026-10-11', path.join(root, 'backups', 'test', '2026-10-11'))
      assert.equal(r.status, 'success', `旧病灶＝按上限截断即 partial；现形必须全量收口，实际 error=${r.error}`)
      assert.equal(r.total, 7)
      assert.equal(r.ok, 7, 'count 面＝真落地的件数，禁再等于名单上限')
      assert.equal(r.missing, 0)
      const row = leg.rows[0]
      assert.equal(row!.count, 7)
      assert.equal(row!.total, 7)
      assert.equal(row!.status, 'success')
      assert.equal(row!.error, null, 'success 行禁留理由')
      assert.equal(row!.file, `test/2026-10-11/${FILES_SUBDIR}`, 'file 位形态与在册三晚（id 59/62/65）逐字同形')
      const roster = JSON.parse(String(row!.file_ids)) as string[]
      assert.equal(roster.length, 2, '名单入册上限只压名单、不压备份面')
      assert.ok(roster.every((r) => /^a\d\.png$/.test(r)), `入册的必须是真备份了的件，实际=${roster.join(',')}`)
      assert.equal(r.listed, 2)
      assert.equal(r.rosterTruncated, true, '24,881 枚级场景必然截名单＝如实上报，别让它假装全在库里')
      assert.equal(r.linked, 0, '第一夜无接力源＝件件真复制')
      assert.equal(r.copied, 7)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('② 接力＝hard link 未变件（同 inode、不占新块），只有变更/新增才复制', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'l2files-2-'))
    try {
      const uploads = path.join(root, 'uploads')
      const backups = path.join(root, 'backups')
      touch(path.join(uploads, 'keep.png'), 'same-content', 1_700_000_000_000)
      touch(path.join(uploads, 'sub/keep2.png'), 'same-2', 1_700_000_000_000)
      touch(path.join(uploads, 'will-change.png'), 'v1', 1_700_000_000_000)
      const leg = fakeLeg({ uploadsDir: uploads, backupRoot: backups, rosterCap: 100, maxFileBytes: 1024 * 1024 })

      const d1 = path.join(backups, 'test', '2026-10-10')
      const first = await leg.run('2026-10-10', d1)
      assert.equal(first.status, 'success')
      assert.equal(first.copied, 3)
      assert.equal(first.linked, 0)

      // 第二夜：改一枚（size＋mtime 都变）、新增一枚，其余不动
      touch(path.join(uploads, 'will-change.png'), 'v2-longer', 1_700_000_005_000)
      touch(path.join(uploads, 'brand-new.png'), 'new', 1_700_000_005_000)
      const d2 = path.join(backups, 'test', '2026-10-11')
      const second = await leg.run('2026-10-11', d2)
      assert.equal(second.status, 'success')
      assert.equal(second.total, 4)
      assert.equal(second.ok, 4)
      assert.equal(second.linked, 2, '未变的两枚（含深层目录一枚）必须走接力')
      assert.equal(second.copied, 2, '变更一枚＋新增一枚＝本夜真实新写')
      assert.equal(second.bytesNew, fs.statSync(path.join(uploads, 'will-change.png')).size + fs.statSync(path.join(uploads, 'brand-new.png')).size)

      // 接力＝同 inode（不占新块）是本修法成立的物理前提
      const inoOld = fs.statSync(path.join(d1, FILES_SUBDIR, 'keep.png')).ino
      const inoNew = fs.statSync(path.join(d2, FILES_SUBDIR, 'keep.png')).ino
      assert.equal(inoNew, inoOld, '未变件的 inode 必须与前夜相同＝hard link 接力，不是又复制了一份')
      assert.equal(fs.statSync(path.join(d1, FILES_SUBDIR, 'sub/keep2.png')).ino, fs.statSync(path.join(d2, FILES_SUBDIR, 'sub/keep2.png')).ino)
      // 变更的那枚禁与前夜同 inode（否则改过的内容根本没进备份面）
      assert.notEqual(
        fs.statSync(path.join(d1, FILES_SUBDIR, 'will-change.png')).ino,
        fs.statSync(path.join(d2, FILES_SUBDIR, 'will-change.png')).ino,
      )
      assert.equal(fs.readFileSync(path.join(d2, FILES_SUBDIR, 'will-change.png'), 'utf8'), 'v2-longer')
      assert.equal(leg.rows.length, 2, '一夜一行，别把两夜并成一条')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('③ partial 必带理由＝超体积的件写进 error（旧形 status=partial 而 error=NULL 从此绝迹）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'l2files-3-'))
    try {
      const uploads = path.join(root, 'uploads')
      touch(path.join(uploads, 'small.png'), 'ok', 1_700_000_000_000)
      touch(path.join(uploads, 'huge.png'), 'x'.repeat(4096), 1_700_000_000_000)
      const leg = fakeLeg({
        uploadsDir: uploads,
        backupRoot: path.join(root, 'backups'),
        rosterCap: 100,
        maxFileBytes: 1024,
      })
      const r = await leg.run('2026-10-11', path.join(root, 'backups', 'test', '2026-10-11'))
      assert.equal(r.status, 'partial')
      assert.equal(r.missing, 1)
      assert.equal(r.oversize, 1)
      assert.match(String(r.error), /^oversize=1$/, `error 必须点名是哪一类，实际=${r.error}`)
      assert.equal(leg.rows[0]!.error, r.error, '落库行与返回值同源，禁只在审计里留理由')
      assert.ok(!fs.existsSync(path.join(root, 'backups', 'test', '2026-10-11', FILES_SUBDIR, 'huge.png')), '超体积的件不进备份面（与前夜名单口径一致）')
      // 名单里也不得有它＝下一夜才会重试别的件，而不是把它当「已备份」
      const manifest = fs.readFileSync(path.join(root, 'backups', 'test', '2026-10-11', FILES_SUBDIR, MANIFEST_NAME), 'utf8')
      assert.ok(manifest.includes('small.png') && !manifest.includes('huge.png'))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('④ 磁盘闸：预算不够时尾部踢成 missing，恒等式 count+missing==total 成立', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'l2files-4-'))
    try {
      const uploads = path.join(root, 'uploads')
      for (let i = 0; i < 6; i++) touch(path.join(uploads, `f${i}.bin`), 'x'.repeat(1000), 1_700_000_000_000)
      // 可用 3,000 B、余量置 0（生产默认 1 GB）⇒ 只放得下前三枚，其余三枚必须显式缺失
      const leg = fakeLeg({
        uploadsDir: uploads,
        backupRoot: path.join(root, 'backups'),
        rosterCap: 100,
        maxFileBytes: 4096,
        availBytes: 3000,
        diskMarginBytes: 0,
      })
      const r = await leg.run('2026-10-11', path.join(root, 'backups', 'test', '2026-10-11'))
      assert.equal(r.deferred, 3)
      assert.equal(r.ok, 3)
      assert.equal(r.ok + r.missing, r.total, '旧脚本缺的正是这面镜子：截断时 count+missing != total')
      assert.equal(r.status, 'partial')
      assert.match(String(r.error), /deferred-for-space=3/, `延后必须写进理由，实际=${r.error}`)
      assert.equal(r.bytesNew, 3000, '新写字节＝真放下的那三枚')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('⑤ 名单往返＋接力源选取（只认日期形态／早于本夜／带名单的最新目录）', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'l2files-5-'))
    try {
      const rows = [
        { rel: 'a.png', size: 3, mtimeMs: 1700000000000, kind: 'copy' as const, ino: 44 },
        { rel: 'sub/b.png', size: 0, mtimeMs: 1, kind: 'link' as const, ino: 45 },
      ]
      const text = renderManifest(rows)
      assert.ok(text.startsWith('#'), '表头行必须存在＝解析面靠它跳过注释')
      const back = parseManifest(text)
      assert.deepEqual(back.get('a.png'), { size: 3, mtimeMs: 1700000000000, ino: 44 })
      assert.deepEqual(back.get('sub/b.png'), { size: 0, mtimeMs: 1, ino: 45 })
      assert.equal(parseManifest(`${text}坏行没有列\n\t\t\n# 注释\n`).size, 2, '坏行跳过不抛＝名单是观测面，禁反过来顶死备份腿')
      // v1 名单（四列，无 ino）＝升级前那一夜留下的真产物，必须照读且 ino=0＝不设绊线
      const v1 = parseManifest('# app-uploads-manifest v1\na.png\t3\t1700000000000\tcopy\n')
      assert.deepEqual(v1.get('a.png'), { size: 3, mtimeMs: 1700000000000, ino: 0 }, '旧名单读成缺 ino＝当晚宁可不绊，禁报「全被改写过」')

      const envRoot = path.join(root, 'backups', 'test')
      // 非日期目录／当天目录／无名单目录＝都不得当接力源
      for (const d of ['2026-09-30', '2026-10-08', '2026-10-09', 'latest', '2026-10-11']) {
        fs.mkdirSync(path.join(envRoot, d, FILES_SUBDIR), { recursive: true })
      }
      touch(path.join(envRoot, '2026-09-30', FILES_SUBDIR, MANIFEST_NAME), renderManifest([]))
      touch(path.join(envRoot, '2026-10-08', FILES_SUBDIR, MANIFEST_NAME), renderManifest(rows))
      //  有 uploads 目录但没名单＝那一夜没收过口，禁拿半截快照当基准
      const prev = previousSnapshot(envRoot, '2026-10-11')
      assert.equal(prev?.date, '2026-10-08', '必须取「早于本夜且带名单」的最新一枚，跳过当天与半截')
      assert.equal(prev?.uploadDir, path.join(envRoot, '2026-10-08', FILES_SUBDIR))
      assert.equal(previousSnapshot(path.join(root, 'nope'), '2026-10-11'), null, '根目录不存在＝无接力源（首夜全量复制的合法形态）')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('⑥ listUploadFiles＝跳 thumbs、深层 rel 用 / 分隔', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'l2files-6-'))
    try {
      touch(path.join(root, 'uploads', 'goods', '2026', 'a.png'), 'a', 1_700_000_000_000)
      touch(path.join(root, 'uploads', 'thumbs', 'a_thumb.png'), 't', 1_700_000_000_000)
      touch(path.join(root, 'uploads', 'root.png'), 'r', 1_700_000_000_000)
      const listed = listUploadFiles(path.join(root, 'uploads')).map((f) => f.rel).sort()
      assert.deepEqual(listed, ['goods/2026/a.png', 'root.png'], 'thumbs 是派生物（thumbnails:backfill 可重建）＝不进备份语义')
      assert.ok(listed.every((r) => !r.startsWith('/') && !r.includes(root)), 'rel 必须是相对 uploads 根的 / 分隔路径＝名单与还原的对账键')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('⑦ 假守卫自证：名单上限 0＝零入册；上限充足＝全入册；体量越线＝截且不越 TEXT 字节线', () => {
    const rels = ['a.png', 'b.png', 'c.png']
    assert.deepEqual(buildLedgerRoster(rels, 0), { json: '[]', listed: 0, truncated: true })
    const all = buildLedgerRoster(rels, 100)
    assert.equal(all.listed, 3)
    assert.equal(all.truncated, false)
    assert.equal(all.json, JSON.stringify(rels))
    const many = Array.from({ length: 5000 }, (_, i) => `goods/2026/${'x'.repeat(40)}-${i}.png`)
    const cut = buildLedgerRoster(many, 100_000)
    assert.ok(cut.json.length <= LEDGER_ROSTER_BYTES, `file_ids 是 TEXT(65,535)，入册串必须留余量，实际=${cut.json.length}`)
    assert.ok(cut.listed > 0 && cut.listed < many.length, '字节线先于条数上限生效＝两把闸都在位')
    assert.equal(cut.truncated, true)
  })

  test('⑧ link-live 两形各自成立：关＝链前一夜，开＝链现役原件', async () => {
    for (const linkLive of [false, true]) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), `l2files-live-${linkLive}-`))
      try {
        const uploads = path.join(root, 'uploads')
        const backups = path.join(root, 'backups')
        touch(path.join(uploads, 'keep.png'), 'same-content', 1_700_000_000_000)
        const liveIno = fs.statSync(path.join(uploads, 'keep.png')).ino
        const leg = fakeLeg({
          uploadsDir: uploads,
          backupRoot: backups,
          rosterCap: 100,
          maxFileBytes: 1024 * 1024,
          linkLive,
        })
        const d1 = path.join(backups, 'test', '2026-10-10')
        await leg.run('2026-10-10', d1)
        const night1Ino = fs.statSync(path.join(d1, FILES_SUBDIR, 'keep.png')).ino
        const d2 = path.join(backups, 'test', '2026-10-11')
        const second = await leg.run('2026-10-11', d2)
        const night2Ino = fs.statSync(path.join(d2, FILES_SUBDIR, 'keep.png')).ino
        assert.equal(second.linked, 1, `两种形态都该走硬链接（linkLive=${linkLive}）`)
        assert.equal(second.copied, 0)
        if (linkLive) {
          assert.equal(night2Ino, liveIno, '开＝快照件与现役原件同一 inode，那份基线不再被长期钉住')
          assert.equal(second.bytesNew, 0, '未变件一律 0 新块')
          // 名单里的 ino 记的是**原件**的号，否则下一夜每晚都误报「被改写」
          const mf = parseManifest(fs.readFileSync(path.join(d2, FILES_SUBDIR, MANIFEST_NAME), 'utf8'))
          assert.equal(mf.get('keep.png')?.ino, liveIno)
        } else {
          assert.notEqual(night2Ino, liveIno, '关（旧接力形）＝快照另立一份 inode 并代代相传，基线永不释放')
          assert.equal(night2Ino, night1Ino, '关＝链的是前一夜那一枚')
        }
        // 现役原件被删（业务侧清理）时，快照仍持有内容＝两种形态都不丢数据
        fs.rmSync(path.join(uploads, 'keep.png'))
        assert.equal(fs.readFileSync(path.join(d2, FILES_SUBDIR, 'keep.png'), 'utf8'), 'same-content')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    }
  })

  test('⑨ inode 绊线：size＋mtime 全同却换了 inode（rename 顶替）⇒ 真复制并记 rewritten', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'l2files-9-'))
    try {
      const uploads = path.join(root, 'uploads')
      const backups = path.join(root, 'backups')
      touch(path.join(uploads, 'keep.png'), 'AAAA', 1_700_000_000_000)
      const leg = fakeLeg({
        uploadsDir: uploads,
        backupRoot: backups,
        rosterCap: 100,
        maxFileBytes: 1024 * 1024,
        linkLive: true,
      })
      const d1 = path.join(backups, 'test', '2026-10-10')
      await leg.run('2026-10-10', d1)

      // 换内容再改回原字节数与原 mtime＝「看起来没变」，只有 inode 会出卖它
      const st = fs.statSync(path.join(uploads, 'keep.png'))
      touch(path.join(uploads, 'keep.png.tmp'), 'BBBB', 1_700_000_000_000)
      fs.renameSync(path.join(uploads, 'keep.png.tmp'), path.join(uploads, 'keep.png'))
      const replaced = fs.statSync(path.join(uploads, 'keep.png'))
      assert.equal(replaced.size, st.size, '夹具前提＝字节数相同')
      assert.equal(Math.round(replaced.mtimeMs), Math.round(st.mtimeMs), '夹具前提＝mtime 相同')
      assert.notEqual(replaced.ino, st.ino, '夹具前提＝inode 已换（rename 顶替）')

      const d2 = path.join(backups, 'test', '2026-10-11')
      const second = await leg.run('2026-10-11', d2)
      assert.equal(second.rewritten, 1, '绊线必须抓到这一枚')
      assert.equal(second.linked, 0, '抓到即禁链接——否则备份面会把「换过的内容」当成从没动过')
      assert.equal(second.copied, 1)
      assert.equal(second.status, 'success', '复制走的就是新内容＝一枚没少备，不该判 partial')
      assert.equal(second.error, null)
      assert.equal(fs.readFileSync(path.join(d2, FILES_SUBDIR, 'keep.png'), 'utf8'), 'BBBB')
      assert.equal(leg.audits[1]?.rewritten, 1, 'rewritten 必须进审计，否则绊线抓到了也没人看得见')
      assert.equal(leg.audits[1]?.link_live, true, '审计要记下本夜用的是哪一形')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
