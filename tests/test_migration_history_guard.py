# tests/test_migration_history_guard.py
"""「改已应用迁移即红」硬守卫（A8①：清重复编号 + 硬守卫，历史不动）。

事故形状（第二期技术债务审计 §3 + reflog 前科）：`100_init_mysql_schema.ts` 已在生产执行过、
不会重跑，有人**就地加列**（只改基线、不补增量迁移）⇒ fresh 建库正常、线上永远缺那一列 = P0。
本守卫钉的是这条链路，不是「迁移文件不能碰」。

判定口径与前提写进 `tools/check_migration_history.py` 头注（单一实现，本文件只喂用例）。
链的现役形态＝`server/database/migrations/` 只有 `100_init_mysql_schema.ts` 一枚，本档因此分两面：
  · 构造面＝规则逻辑全部由构造的 diff 元组与合成正文自证（不依赖工作区当下有没有改动）；
  · 真面＝`test_applied_baseline_is_not_degenerate`（基线含 100_init 且非退化）＋
    `test_worktree_state_is_clean`（这一笔的改动没踩 B1/B2）＋ B4 的「工作树产物 ↔ 台账」零漂移。
反「假守卫」：基线取空集会让全部规则恒绿，所以先把「已应用集」本身钉住。

B1 的两条极窄例外通道（只插幂等探测／混合形态收敛改造）登记的是一次性债，已随迁移收敛清零
⇒ 两本名册现役为空集。例外**判据本体**（`probe_only_insertion`／`hybrid_convergence_form`）仍由
合成样本双向自证：正形认得出、七形与十二形越界各红一条——名册一旦被重新点名，判据照旧逐字生效。
"""
import hashlib
import os
import pathlib
import sys

from _arch_util import ROOT

sys.path.insert(0, os.path.join(ROOT, "tools"))
import check_migration_history as m  # noqa: E402

MIG = "server/database/migrations/"
INIT = MIG + "100_init_mysql_schema.ts"
APPLIED = {INIT, MIG + "131_seed_business_form_mounts.ts", MIG + "115_drop_deleted_boolean.ts",
           MIG + "163_add_punch_side_status_to_shift_punches.ts"}
PROBED = "async up() { if (!(await this.schema.hasTable('t'))) return }"
UNPROBED = "async up() { await this.schema.alterTable('t', {}) }"


def texts(**pairs):
    """构造「文件正文」查表（可调用）；未登记的读为空文本（新文件由调用方给正文）。"""
    defaults = {INIT: "// generated baseline", MIG + "131_seed_business_form_mounts.ts": PROBED,
                MIG + "115_drop_deleted_boolean.ts": PROBED,
                MIG + "163_add_punch_side_status_to_shift_punches.ts": PROBED}
    defaults.update(pairs)
    return lambda path: defaults.get(path, "")


# ── B1：已应用迁移内容禁改 ──────────────────────────────────────────────
def test_b1_modifying_an_applied_migration_is_red():
    v = m.find_violations([("M", MIG + "115_drop_deleted_boolean.ts")], APPLIED, texts())
    assert len(v) == 1, v
    assert "已应用" in v[0] and "115" in v[0]


def test_b1_init_baseline_edit_needs_a_companion_new_migration():
    """只改基线 = 线上永远拿不到那一列；补一个新增量迁移即放行。"""
    alone = m.find_violations([("M", INIT)], APPLIED, texts())
    assert len(alone) == 1, alone
    assert "100_init" in alone[0] and "增量" in alone[0]
    with_increment = m.find_violations(
        [("M", INIT), ("A", MIG + "167_add_x.ts")], APPLIED, texts(**{MIG + "167_add_x.ts": PROBED}))
    assert with_increment == []


def test_b1_new_migration_must_outrank_the_baseline_it_amends():
    """把增量「插回」历史号（≤100）不算补账——fresh 与已跑环境的差异恰恰在此。"""
    v = m.find_violations([("M", INIT), ("A", MIG + "098_backfill_x.ts")], APPLIED,
                          texts(**{MIG + "098_backfill_x.ts": PROBED}))
    assert any("插回历史号" in x for x in v), v
    assert any("100_init" in x for x in v), v  # 插回的号不计入补账 ⇒ 基线改动仍缺增量


# ── B2：已应用迁移改名/删除受控 ────────────────────────────────────────
def test_b2_unregistered_rename_of_an_applied_migration_is_red():
    v = m.find_violations([("R", MIG + "115_drop_deleted_boolean.ts", MIG + "164_drop_deleted_boolean.ts")],
                          APPLIED, texts(), {})
    assert len(v) == 1, v
    assert "未登记" in v[0]


def test_b2_registered_rename_still_requires_an_idempotency_probe():
    """改名 ⇒ 已跑环境台账对不上、必然重放；重放安全靠幂等，登记了也不许裸奔。

    合成改号对（旧名/新名都不在真链里）⇒ 本条只判「登记行在位 + 正文有无探测」这一道。
    唯一免探测通道＝`B2_IDEMPOTENT_BY_CONSTRUCTION_SANCTIONED`（幂等由构造给出），现役为空集。
    """
    old, new = MIG + "115_drop_deleted_boolean.ts", MIG + "164_drop_deleted_boolean.ts"
    entries = [("R", old, new)]
    ledger = {old: new}
    ok = m.find_violations(entries, APPLIED, texts(**{new: PROBED}), ledger)
    assert ok == [], ok
    bare = m.find_violations(entries, APPLIED, texts(**{new: UNPROBED}), ledger)
    assert len(bare) == 1 and "幂等探测" in bare[0], bare


def test_b2_construction_idempotency_roster_is_retired_empty():
    """名册现役为空 ⇒ 登记过的改号也一律须正文带探测；判据没有第二条免探测口子。"""
    assert m.B2_IDEMPOTENT_BY_CONSTRUCTION_SANCTIONED == frozenset()
    assert m.SANCTIONED_RENUMBERS == {}
    old, new = MIG + "900_reconcile_thing.ts", MIG + "901_reconcile_thing.ts"
    applied = APPLIED | {old}
    ledger = {old: new}
    # 无探测 ⇒ 红（名册不再免这一道）
    v = m.find_violations([("R", old, new)], applied, texts(**{new: UNPROBED}), ledger)
    assert len(v) == 1 and "幂等探测" in v[0], v
    # 带探测 ⇒ 绿（红来自缺探测，不来自「改号」这件事本身被禁死）
    assert m.find_violations([("R", old, new)], applied, texts(**{new: PROBED}), ledger) == []
    # 摘掉登记行照红：名册与台账是两道独立的闸，谁也不顶谁的位
    assert any("未登记" in x for x in
               m.find_violations([("R", old, new)], applied, texts(**{new: PROBED}), {}))


def test_b2_delete_of_an_applied_migration_is_red():
    v = m.find_violations([("D", MIG + "131_seed_business_form_mounts.ts")], APPLIED, texts())
    assert len(v) == 1 and "删" in v[0]


def test_missing_applied_migration_exemption_is_narrow():
    """「已应用集 ⊆ 磁盘」的改名例外只有这一条形：登记过 **且** 落点在盘。三种越界形态各红一条。

    没有例外的话，任何按 B2 走完登记的改号都会在「改号那一笔」当场红（旧名还在 HEAD 的 ls-tree 里、
    磁盘上已无）。名册现役为空 ⇒ 判据体收显式台账，逐形自证不靠真链。
    """
    old, new = MIG + "900_drop_thing.ts", MIG + "901_drop_thing.ts"
    sanctioned = {old: new}
    applied = {INIT, old}
    # ① 登记＋落点在盘 ⇒ 放行
    assert m.missing_migration_files(applied, {INIT.rsplit("/", 1)[-1],
                                               new.rsplit("/", 1)[-1]}, sanctioned) == []
    # ② 登记了、落点也不在盘 ⇒ 真删除，照红
    assert m.missing_migration_files(applied, {INIT.rsplit("/", 1)[-1]}, sanctioned) == [old]
    # ③ 没登记的旧名消失 ⇒ 照红（例外不是通用通道）
    assert m.missing_migration_files(applied, {INIT.rsplit("/", 1)[-1]}, {}) == [old]
    # ④ 全路径 vs 简名两种喂法同判（本函数按简名比，两头都得认）
    assert m.missing_migration_files(applied, {INIT, new}, sanctioned) == []


def test_name_status_parser_carries_rename_score():
    """rename 相似度必须随元组带出：`git diff -M` 的「移动＋改内容」形态要留得下读数。"""
    old, new = MIG + "900_a.ts", MIG + "901_a.ts"
    parsed = m._parse_name_status("R100\t%s\t%s\nD\t%s\n" % (old, new, MIG + "902_b.ts"))
    assert parsed[0] == ("R", old, new, 100), parsed
    assert parsed[1][0] == "D", parsed


# ── 不许过宽：正常批次必须放行 ─────────────────────────────────────────
def test_normal_batches_stay_green():
    entries = [("A", MIG + "168_new_thing.ts"), ("M", "server/app/services/schedule-utils.ts"),
               ("M", "docs/system/待办.md")]
    assert m.find_violations(entries, APPLIED, texts(**{MIG + "168_new_thing.ts": PROBED})) == []


def test_applied_baseline_is_not_degenerate():
    """基线取空 = 本文件所有规则恒绿。钉住它真的从显式清单读到了已应用迁移。

    链的现役形态＝单枚 fresh 基线（增量落进主干后逐枚进这一集），故下限是「含 100_init 且非空」，
    不是历史条数——历史条数随收敛清零，拿它当下限会让闸在正解上判红。
    """
    applied = m.applied_migrations(ROOT)
    assert INIT in applied, "100_init 不在已应用集 ⇒ 基线失效"
    assert len(applied) >= 1, f"已应用集为空 ⇒ 全部规则恒绿（{applied}）"
    # 真面完整性：已应用集必须逐枚落在磁盘上（失踪＝台账那一行找不到文件）
    on_disk = {MIG + n for n in os.listdir(os.path.join(ROOT, MIG)) if n.endswith(".ts")}
    assert m.missing_migration_files(applied, on_disk) == []


def test_worktree_state_is_clean():
    """真实面：本文件所在提交若改了已应用迁移，必须已被 B1/B2 放行。"""
    entries, source = m.current_diff(ROOT)
    bad = m.find_violations(entries, m.applied_migrations(ROOT), m.read_text_at, m.SANCTIONED_RENUMBERS)
    assert not bad, f"[{source}] 迁移历史违规：\n  " + "\n  ".join(bad)


# ── B1 极窄例外①：只加幂等探测（判据本体由合成正文自证）──────────────────────
#   形状＝`new` ＝ `old` 逐字保留 ＋ 只在 `async up() {`／`async down() {` 之后插入 `hasTable` 早退。
#   名册现役为空 ⇒ 这条通道在位而不放行任何一枚；判据本体保留并逐形自证，
#   因为「名册被重新点名」时吃的就是同一套逐字判形（名册外一枚、名册内另一种形都得红）。
CREATE_BODY = """// 900_create_demo_table.ts
// 由 tools/gen_db_schema.py 自动生成 — 勿手动编辑
import { BaseSchema } from '@adonisjs/lucid/schema'

export default class XprjShopsTable extends BaseSchema {
  async up() {
    this.schema.createTable('xprj_shops', (table) => {
    table.increments('id')
    table.string('name').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('xprj_shops')
  }
}
"""
PROBED_BODY = CREATE_BODY.replace(
    "  async up() {\n",
    "  async up() {\n    if (await this.schema.hasTable('xprj_shops')) return\n",
).replace(
    "  async down() {\n",
    "  async down() {\n    if (!(await this.schema.hasTable('xprj_shops'))) return\n",
)
DEAD_ROSTER_FILE = MIG + "120_create_xprj_shops_table.ts"


def _b1(path=DEAD_ROSTER_FILE, head=CREATE_BODY, disk=PROBED_BODY, **kw):
    applied = APPLIED | {path}
    return m.find_violations([("M", path)], applied,
                             texts(**{path: disk}), head_text=lambda p: head, **kw)


def test_b1_probe_only_form_is_recognised_by_the_pure_judgment():
    """正形：只插两行 hasTable 早退 ⇒ 判据本体认得出（名册点名时放的就是这一形）。"""
    assert m.probe_only_insertion(CREATE_BODY, PROBED_BODY) is True


def test_b1_probe_channel_is_closed_so_even_the_probe_shape_is_red():
    """现役：两本名册皆空 ⇒ 即便改动恰是「只插探测」那一形，B1 照红（通道在位、不放行）。"""
    assert m.B1_PROBE_ONLY_SANCTIONED == frozenset()
    assert m.b1_drift_is_sanctioned(DEAD_ROSTER_FILE, CREATE_BODY, PROBED_BODY) is False
    for path in (DEAD_ROSTER_FILE, MIG + "199_add_something_else.ts"):
        v = _b1(path=path)
        assert len(v) == 1 and "已应用" in v[0], (path, v)


def test_b1_probe_judgment_rejects_seven_overreach_forms():
    """守卫的守卫：七种「借着加探测顺手改」的形态各红一条，外加旧侧取不到时 fail-closed。

    全绿＝例外是万能后门：这条判据能吃下「改列／删列／探错表／探在中间／反逻辑／变形／夹带注释」
    中的任意一种，名册一旦被重新点名，B1 就再也不是「历史不动」了。
    """
    wrong_table = CREATE_BODY.replace(
        "  async up() {\n",
        "  async up() {\n    if (await this.schema.hasTable('xprj_shops_other')) return\n",
    ).replace(
        "  async down() {\n",
        "  async down() {\n    if (!(await this.schema.hasTable('xprj_shops_other'))) return\n",
    )
    mid_file = CREATE_BODY.replace(
        "    table.increments('id')\n",
        "    table.increments('id')\n    if (await this.schema.hasTable('xprj_shops')) return\n",
    )
    up_uses_down_form = CREATE_BODY.replace(
        "  async up() {\n",
        "  async up() {\n    if (!(await this.schema.hasTable('xprj_shops'))) return\n",
    ).replace(
        "  async down() {\n",
        "  async down() {\n    if (!(await this.schema.hasTable('xprj_shops'))) return\n",
    )
    cases = [
        # ① 顺手改一列（replace）
        PROBED_BODY.replace("table.string('name').notNullable()",
                            "table.string('name').notNullable().defaultTo('')"),
        # ② 顺手删一行（delete）
        PROBED_BODY.replace("    table.increments('id')\n", ""),
        # ③ 探测对象写成不相干的表（能把建表整支跳过去还不报错）
        wrong_table,
        # ④ 探测不在入口第一行（插在语句中间＝不是防线）
        mid_file,
        # ⑤ up 侧用反逻辑（表不在才建＝fresh 场景照样撞 1050）
        up_uses_down_form,
        # ⑥ 缩进／形态不逐字（多一个空格、少一层括号都算另一种语句）
        PROBED_BODY.replace("    if (await this.schema.hasTable('xprj_shops')) return\n",
                            "     if (await this.schema.hasTable('xprj_shops')) return\n"),
        # ⑦ 借例外加注释行（多插一行不是探测）
        PROBED_BODY.replace("  async up() {\n", "  async up() {\n    // 顺手记一笔\n", 1),
    ]
    for disk in cases:
        assert m.probe_only_insertion(CREATE_BODY, disk) is False, disk[:80]
    # ⑧ 旧侧正文取不到 ⇒ fail-closed（HEAD 里没有这一枚时例外通道必须关）
    assert m.probe_only_insertion("", PROBED_BODY) is False
    assert m.probe_only_insertion(CREATE_BODY, CREATE_BODY) is False


def test_b1_roster_is_level_with_disk_and_probe_forms():
    """反腐化棘轮：名册必须与磁盘上「带生成器探测形态的建表迁移」逐枚对齐。

    任一枚被改名／删除／探测被抹掉，或名册外又多出一枚带同款探测的建表迁移 ⇒ 本用例红。
    名册现役为空 ⇒ 判到的形状＝「链里若出现带探测形态的建表件而名册没跟着点名，即红」。
    """
    chain = sorted(n for n in os.listdir(os.path.join(ROOT, MIG)) if n.endswith("_table.ts"))
    on_disk = set()
    for name in chain:
        body = pathlib.Path(os.path.join(ROOT, MIG, name)).read_text(encoding="utf-8")
        up_line = body.split("  async up() {\n", 1)[1].split("\n", 1)[0] if "  async up() {\n" in body else ""
        down_line = body.split("  async down() {\n", 1)[1].split("\n", 1)[0] if "  async down() {\n" in body else ""
        if m.PROBE_UP_RE.match(up_line) and m.PROBE_DOWN_RE.match(down_line):
            on_disk.add(MIG + name)
    assert on_disk == set(m.B1_PROBE_ONLY_SANCTIONED), (
        "B1 例外名册与磁盘探测形态不齐：只在名册 %s ／ 只在磁盘 %s"
        % (sorted(set(m.B1_PROBE_ONLY_SANCTIONED) - on_disk), sorted(on_disk - set(m.B1_PROBE_ONLY_SANCTIONED))))
    gone = [p for p in m.B1_PROBE_ONLY_SANCTIONED if not os.path.isfile(os.path.join(ROOT, p))]
    assert not gone, "名册点名了磁盘上不存在的迁移：%s" % gone


# ── B1 极窄例外②：混合形态「收敛改造枚」（判据本体由合成骨架自证）──────────
#   构造件＝收敛改造枚的骨架（段 0 判定块＋文案单源函数＋新函数块＋段 1/2/3 本体＋down()＋护栏＋表名常量），
#   反例逐枚点名「是哪一处动的手」，与探测例外的七枚反例同规格（守卫的守卫）。
CONV_FILE = MIG + "231_collapse_xprj_goods_to_spu.ts"

CONV_OLD_BODY = r"""// 231_collapse_xprj_goods_to_spu.ts — 主档塌键（段 0 探测 → 段 1 归并 → 段 2 行数守卫 → 段 3 改 uk 删列）
import type { Db } from './collapse_types.js'

export const TARGET_TABLE = 'xprj_goods'
export const UK_AFTER = 'uk_xpg_spu'

export function assertCollapseTarget(role: string, table: string, expected: string): string {
  if (table !== expected && !table.startsWith('zz_')) {
    throw new Error(`${role}＝表名不在允许清单（R-28 禁对真表跑）`)
  }
  return table
}

// 混合形态成因说明（文案单源）
export function hybridErrorMessage(table: string, residual: { indexes: string[] }): string {
  return `[231] 混合形态成因说明：${table} 旧索引 [${residual.indexes.join('／')}]`
}

export async function detectHybridResidual(db: Db, opts: { table: string }) {
  return { indexes: [] as string[], shopCols: [] as string[] }
}

export async function runCollapse(db: Db, opts: { table: string }) {
  const table = assertCollapseTarget('段 0 落点表', opts.table, TARGET_TABLE)
  const shape = await detectUkShape(db, { table })
    if (shape === 'collapsed') {
      const residual = await detectHybridResidual(db, { table })
      if (residual.indexes.length > 0 || residual.shopCols.length > 0) {
        throw new Error(hybridErrorMessage(table, residual))
      }
      console.log(`[231] ⏭ ${table} 已是款键形态——整段跳过，幂等位`)
      return 'skipped'
    }
  await collapseArchiveRows(db, { table })
  await alterUkAndDropCols(db, { table })
  return 'done'
}

export async function down(db: Db) {
  await reverseUkAndRestoreCols(db, { table: TARGET_TABLE })
}
"""

CONV_ANCHOR = "export async function detectHybridResidual(db: Db, opts: { table: string }) {"

CONV_FUNC = r"""/**
 * 段 0 混合形态收敛：只 DROP 探针点名项——uk_xpg_spu 已在位，本腿禁 ADD（裁令原文）。
 */
export async function retireHybridResidual(
  db: Db,
  opts: { table: string; residual: { indexes: string[]; shopCols: string[] } },
): Promise<void> {
  const table = assertCollapseTarget('段 0 混合形态收敛落点表', opts.table, TARGET_TABLE)
  const indexes = [...opts.residual.indexes].sort()
  const shopCols = [...opts.residual.shopCols].sort()
  if (indexes.length === 0 && shopCols.length === 0) {
    throw new Error(`[231] retireHybridResidual＝${table} 收到空残留清单——fail-closed，禁发没有动作的 ALTER`)
  }
  const actions = [...indexes.map((n) => `DROP INDEX \`${n}\``), ...shopCols.map((n) => `DROP COLUMN \`${n}\``)]
  await db.rawQuery(`ALTER TABLE \`${table}\` ${actions.join(', ')}`)
}"""

CONV_THROW = """      if (residual.indexes.length > 0 || residual.shopCols.length > 0) {
        throw new Error(hybridErrorMessage(table, residual))
      }
"""
CONV_CONVERGE = """      if (residual.indexes.length > 0 || residual.shopCols.length > 0) {
        await retireHybridResidual(db, { table, residual })
        console.log(`[231] ✓ 已退役残留＝${table}：${hybridErrorMessage(table, residual)}`)
        return 'skipped'
      }
"""

# 收敛改造形＝三处改写（头注/文案体按当前状态改写＋collapsed 块改收敛）＋一处新函数块，别的逐字不动。
CONV_NEW_BODY = (
    CONV_OLD_BODY.replace(
        "// 混合形态成因说明（文案单源）\n",
        "// 混合形态成因说明（文案单源·收敛日志行接线，禁造第二份）\n",
    )
    .replace(
        "  return `[231] 混合形态成因说明：${table} 旧索引 [${residual.indexes.join('／')}]`\n",
        "  return `[231] 混合形态成因说明：${table} 旧索引 [${residual.indexes.join('／')}]——处置＝段 0 就地退役`\n",
    )
    .replace(CONV_THROW, CONV_CONVERGE)
    .replace(CONV_ANCHOR, CONV_FUNC + "\n\n" + CONV_ANCHOR)
)


def _conv(disk, path=CONV_FILE, head=CONV_OLD_BODY):
    return _b1(path=path, head=head, disk=disk)


def test_b1_convergence_form_is_recognised_by_the_pure_judgment():
    """正形：段 0 抛错改退役＋新函数块 ⇒ 判据本体认得出（名册点名时放的就是这一形）。"""
    assert m.hybrid_convergence_form(CONV_OLD_BODY, CONV_NEW_BODY) is True
    assert m.hybrid_convergence_violation_reason(CONV_OLD_BODY, CONV_NEW_BODY) is None


def test_b1_convergence_channel_is_closed_so_the_converged_shape_is_red():
    """现役：收敛名册为空 ⇒ 即便喂的就是收敛改造形，B1 也回到通用红（不得出现「越界点名」文案）。"""
    assert m.B1_CONVERGENCE_SANCTIONED == frozenset()
    assert m.b1_drift_is_sanctioned(CONV_FILE, CONV_OLD_BODY, CONV_NEW_BODY) is False
    for path in (CONV_FILE, MIG + "232_something_else.ts"):
        v = _conv(CONV_NEW_BODY, path=path)
        assert len(v) == 1 and "已应用迁移内容禁改" in v[0], (path, v)
        assert "收敛改造枚越界" not in v[0], (path, v)


def test_b1_convergence_judgment_rejects_twelve_overreach_forms():
    """守卫的守卫：越界十二形各红一条并点名破防的那道判据（绿＝例外成了万能后门）。"""
    cases = [
        # ① 摘掉新函数本体
        (CONV_NEW_BODY.replace(CONV_FUNC + "\n\n", ""), "缺 `export async function retireHybridResidual("),
        # ② 新函数不过表名护栏（R-28 的入口被绕过）
        (CONV_NEW_BODY.replace(
            "  const table = assertCollapseTarget('段 0 混合形态收敛落点表', opts.table, TARGET_TABLE)\n",
            "  const table = opts.table\n",
        ), "没先过 assertCollapseTarget"),
        # ③ 空残留清单不再抛（fail-closed 被弱化＝发一条没有动作的 ALTER）
        (CONV_NEW_BODY.replace("收到空残留清单——fail-closed，禁发没有动作的 ALTER", "静默返回"),
         "对空残留清单不抛"),
        # ④ 顺手 ADD 款键（裁令明令禁 ADD：uk_xpg_spu 已在位）
        (CONV_NEW_BODY.replace("  const actions = [", "  const actions = ['ADD UNIQUE (`uk_xpg_spu` (`tenant_spu_id`))', "),
         "出现 ADD UNIQUE"),
        # ⑤ 带 ALGORITHM clause（裁令明令本腿无 ALGORITHM=INPLACE, LOCK=NONE）
        (CONV_NEW_BODY.replace("${actions.join(', ')}`)", "${actions.join(', ')}, ALGORITHM=INPLACE`"),
         "ALGORITHM clause"),
        # ⑥ 带 LOCK clause（同上，另一枚关键字各自要能挡）
        (CONV_NEW_BODY.replace("${actions.join(', ')}`)", "${actions.join(', ')}, LOCK=NONE`"),
         "LOCK clause"),
        # ⑦ 段 0 不再调探针（收敛动作失去依据）
        (CONV_NEW_BODY.replace(
            "      const residual = await detectHybridResidual(db, { table })\n",
            "      const residual = { indexes: ['uk_xpg_shop_spu'], shopCols: [] }\n",
        ), "段 0 丢了混合形态探针"),
        # ⑧ 日志不接成因说明单源（第二份文案就是这么造出来的）
        (CONV_NEW_BODY.replace("${hybridErrorMessage(table, residual)}", "${table}"),
         "未接线到成因说明文案单源"),
        # ⑨ 收敛动作不打日志（退役了什么必须可读）
        (CONV_NEW_BODY.replace("console.log(`[231] ✓ 已退役残留＝", "verbose(`[231] ✓ 已退役残留＝"),
         "未打日志"),
        # ⑩ 借例外动段 1／段 2 本体（四处落点之外一字都动不得）
        (CONV_NEW_BODY.replace("  await collapseArchiveRows(db, { table })\n",
                               "  await collapseArchiveRows(db, { table, softDelete: true })\n"),
         "四处允许落点之外"),
        # ⑪ 借例外动 down()（回滚腿是裁令明令不动的那一处）
        (CONV_NEW_BODY.replace("  await reverseUkAndRestoreCols(db, { table: TARGET_TABLE })\n",
                              "  await reverseUkAndRestoreCols(db, { table: TARGET_TABLE, keepCols: true })\n"),
         "四处允许落点之外"),
        # ⑫ 借例外动表名常量／护栏本体（收敛 leg 的作用域就这么被放大）
        (CONV_NEW_BODY.replace("export const TARGET_TABLE = 'xprj_goods'",
                               "export const TARGET_TABLE = 'xprj_goods_v2'"),
         "四处允许落点之外"),
        (CONV_NEW_BODY.replace("  if (table !== expected && !table.startsWith('zz_')) {",
                               "  if (false) {"),
         "四处允许落点之外"),
    ]
    for disk, keyword in cases:
        assert m.hybrid_convergence_form(CONV_OLD_BODY, disk) is False, keyword
        why = m.hybrid_convergence_violation_reason(CONV_OLD_BODY, disk)
        assert why and keyword in why, "收敛判据越界未点名（期望「%s」）：%s" % (keyword, why)


def test_b1_convergence_judgment_is_a_one_way_valve():
    """单向阀：旧侧已是收敛形（那句抛错不在旧侧了）⇒ 本条例外自己关掉，再改即回 B1 红。"""
    later = CONV_NEW_BODY.replace("// 混合形态成因说明（文案单源·收敛日志行接线，禁造第二份）",
                                  "// 混合形态成因说明（落史后再改一次注释）")
    assert m.hybrid_convergence_form(CONV_NEW_BODY, later) is False
    why = m.hybrid_convergence_violation_reason(CONV_NEW_BODY, later)
    assert why and "单向阀" in why, why


def test_b1_convergence_judgment_fails_closed_without_old_body():
    """旧侧正文取不到（HEAD 里没有这一枚／git 读失败）⇒ 例外通道必须关，回到通用红。"""
    assert m.hybrid_convergence_form("", CONV_NEW_BODY) is False
    v = _conv(CONV_NEW_BODY, head="")
    assert len(v) == 1 and "已应用迁移内容禁改" in v[0], v


def test_b1_exception_rosters_are_retired_empty_and_disjoint():
    """两本名册都现役为空且互不重叠（重叠＝两条通道互相顶包）。"""
    assert m.B1_PROBE_ONLY_SANCTIONED == frozenset()
    assert m.B1_CONVERGENCE_SANCTIONED == frozenset()
    assert m.B1_PROBE_ONLY_SANCTIONED.isdisjoint(m.B1_CONVERGENCE_SANCTIONED)


# ── B4：工作树产物 sha256 ↔ 台账钉值交叉核对 ──────────────────────────────────
#   钉的盲点＝B1/B2 只比「工作树／暂存 vs HEAD」⇒ **已经落进主干的那一笔改史**恒不命中。
#   B4 不看 diff，只看「工作树产物哈希」与「台账钉值」这两份互独立的产物（产物出 git 后
#   工作树是唯一正文，台账由 gen_migration_ledger.py 独立生成，不再依赖 git 副本）。
#   判据体是纯函数（吃「钉值表 + 产物哈希探针」），真面只负责喂数据 ⇒ 用例不依赖工作区状态。
DRIFT_NAME = "115_drop_deleted_boolean.ts"


def _sha(tag: str) -> str:
    """构造用哈希（64 位十六进制，与真 sha256 同形，免得判据被长度/字符集蒙混）。"""
    return hashlib.sha256(tag.encode()).hexdigest()


def _b4(pins, head_map, **kw):
    return m.head_ledger_drift(pins, lambda name: head_map.get(name), **kw)


def test_b4_stale_pin_with_edited_history_is_red():
    """形状①：台账钉的是旧正文，主干里那枚已是新正文 ⇒ 改史已落主干（B1 看不见的那一维）。"""
    v = _b4({DRIFT_NAME: _sha("old")}, {DRIFT_NAME: _sha("new")})
    assert len(v) == 1, v
    assert "已应用迁移被就地改写" in v[0] and "另起编号更大的增量迁移" in v[0], v
    assert _sha("old") in v[0] and _sha("new") in v[0], "文案要同时给出两个值，否则人工无法判方向"


def test_b4_premature_repinned_ledger_is_red_too():
    """形状②（反向）：主干还是旧正文，台账却被提前刷成新钉值 ⇒ 同红。

    只判「主干被改」的话，「在无改史的情况下先把台账刷成新值」这一手就能把守卫提前关掉
    （下一次真改史时钉值已经跟着新正文了）——两向都不放行才是交叉核对。
    """
    v = _b4({DRIFT_NAME: _sha("new")}, {DRIFT_NAME: _sha("old")})
    assert len(v) == 1 and "台账被提前重钉" in v[0], v


def test_b4_level_ledger_is_green():
    """恒绿退化绊线：两边逐字相同 ⇒ 零违规。判据体若写反（比如恒红/恒绿）都在这里露。"""
    assert _b4({DRIFT_NAME: _sha("same")}, {DRIFT_NAME: _sha("same")}) == []


def test_b4_exceptions_are_exactly_three():
    """三条例外各钉一条，且**只在各自那一形**成立——多一条就是给改史开后门。"""
    # 例外①：100_init 是 canon 驱动整包再生的 fresh 基线，本枚不核哈希（改它由 B1 判「须同批带新增量」）
    assert _b4({m.REGEN_ALLOWED: _sha("a")}, {m.REGEN_ALLOWED: _sha("b")}) == []
    # 但例外只吃这一枚：同名族别的件照样红
    assert len(_b4({"101_init_other.ts": _sha("a")}, {"101_init_other.ts": _sha("b")})) == 1
    # 例外②：台账有行而主干没有该件＝本批新起的迁移，无「已落史」可言
    assert _b4({"238_new_thing.ts": _sha("a")}, {}) == []
    # 例外③：B1 已批准的漂移（唯一分派处＝`b1_drift_is_sanctioned`）——名册现役为空 ⇒ 当前不放行，
    # 探测形与收敛形两种「曾经合法的漂移」在这里都必须照红（判据本体另有合成样本双向自证）
    for path, old_body, new_body in ((DEAD_ROSTER_FILE, CREATE_BODY, PROBED_BODY),
                                     (CONV_FILE, CONV_OLD_BODY, CONV_NEW_BODY)):
        name = path.rsplit("/", 1)[-1]
        assert len(_b4({name: _sha("new")}, {name: _sha("old")},
                       disk_text=lambda p: new_body, head_text=lambda p: old_body)) == 1, path
        assert m.b1_drift_is_sanctioned(path, old_body, new_body) is False, path


def test_b4_convergence_exception_shares_the_dispatch_channel():
    """放行口只有一条＝`drift_is_sanctioned` 分派处：关掉它必红，放开它必绿（别的形态一律不认）。"""
    name = DEAD_ROSTER_FILE.rsplit("/", 1)[-1]
    pins = {name: _sha("probed")}
    heads = {name: _sha("created")}
    kw = dict(disk_text=lambda p: PROBED_BODY, head_text=lambda p: CREATE_BODY)
    # 名册空 ⇒ 分派处回 False ⇒ 红
    assert len(_b4(pins, heads, **kw)) == 1
    # 显式放开分派处 ⇒ 绿：证明「放行」只可能来自那条通道，而不是 B4 本身瞎了
    assert _b4(pins, heads, drift_is_sanctioned=lambda *_a: True, **kw) == []
    # 显式关掉分派处仍红 ⇒ 判据与分派处同源，B1 与 B4 不会各写一份例外
    assert len(_b4(pins, heads, drift_is_sanctioned=lambda *_a: False, **kw)) == 1


def test_b4_head_and_ledger_are_level_in_this_repo():
    """真面：当前树上「工作树产物 ↔ 台账」零漂移。

    红了只有两种可能，都必须当笔处理：① 主干里确有未登记的改史（回退 + 另起增量迁移）；
    ② 台账在无改史的情况下被刷过（查那一笔，重跑生成器不算修复姿势）。
    """
    bad = m.drift_violations(ROOT)
    assert not bad, "B4 主干↔台账漂移：\n  " + "\n  ".join(bad)


def test_b4_parser_ignores_comments_and_malformed_lines():
    """台账头几行是说明、不是数据；不带两空格分隔的脏行不进表（宁可不判，也不猜格式造出假红）。"""
    parsed = m.parse_ledger("# 说明行\n%s  %s\n孤立一行\n" % (_sha("h"), DRIFT_NAME))
    assert parsed == {DRIFT_NAME: _sha("h")}, parsed
