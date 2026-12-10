# -*- coding: utf-8 -*-
"""戊＝迁移链完成度硬对账守卫（老板 2026-10-07 裁「解决」，实现见 `tools/check_migration_chain.py`）。

钉的本体不是「有没有红」，而是**runner 非 fail-closed**（在册逐字＝批㉑ D 段：`error 120_…` 的下一行
即 `migrating 121_…`，报错后一路跑到链尾）⇒ 「这趟跑过 `migration:run`」这句话不能证明整链落完。
候选甲（改 runner 首错即停）动的是框架侧执行体、且在生产＝中断发布，故落候选乙＋甲的可观测面＝
「链内支数 ≡ 台账行数」硬对账＋未应用清单逐枚点名。

三条纪律写在这里（禁后来者顺手放松）：
  ① 本档**零库零网络**＝与 `tests/test_migration_history_guard.py` 同一条纪律（门禁不绑本地数据库）。
     连库读数只是人工验收面的显式 opt-in（`--from-dsn`），不进门禁；真面用例一律喂合成台账，
     但**用真链目录**（链为空时用例必炸，防空壳守卫）。
  ② 「支数 ≡ 行数」是计数维：集合相等不够，重复登记（重放痕迹）必须单独判红。
  ③ 台账为空／链目录为空＝输入退化，判红而非「全绿」——否则本闸会在最该响的场景静默。
"""
import ast
import importlib
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import check_migration_chain as mc  # noqa: E402


def _tsv(tmp_path, names):
    p = tmp_path / "applied.tsv"
    p.write_text("\n".join(names) + "\n", encoding="utf-8")
    return str(p)


# 合成链（≥3 支）：真链只剩 `100_init_mysql_schema.ts` 一枚，切不出「尾支／中段」形状，
# 切片类判据因此一律喂这座合成链——真链只核「存在性」（见 test_real_chain_is_non_degenerate）。
SYNTH_CHAIN = ["100_init_mysql_schema.ts", "101_add_a.ts", "102_add_b.ts", "103_add_c.ts"]


# ── 真面：链目录非退化，且对账函数在真实数据形状上工作 ─────────────────────
def test_real_chain_is_non_degenerate():
    """链为空会让下面所有真面用例恒绿——先把地基钉住（同 `test_ledger_is_non_degenerate` 的口径）。

    链的现役形态＝单枚 fresh 基线，故下限是「≥1 支且全是迁移件」，不是历史支数。
    """
    chain = mc.chain_files()
    assert len(chain) >= 1, f"链内支数异常偏少（{len(chain)}）：目录读空会让本闸退化"
    assert all(re.match(r"^\d+_.*\.ts$", n) for n in chain), f"链目录混进非迁移件：{chain[:5]}"
    # 目录里的 README.md / 编译 .js 不参与对账（判据按 `\d+_*.ts`），这里复核一遍没被吃进来
    assert all(n.endswith(".ts") and not n.startswith("README") for n in chain)


def test_reconcile_full_chain_is_green_on_real_shape():
    chain = mc.chain_files()
    res = mc.reconcile(chain, chain)
    assert res["unapplied"] == [] and res["orphans"] == [] and res["duplicated_rows"] == []
    assert res["applied"] == len(chain), res
    assert not res["degenerate"]
    assert mc.evaluate(res) == []


def test_missing_tail_branches_are_named_on_a_synthetic_chain():
    """未应用必须**逐枚点名**（＝甲候选「退出信息带未应用清单」的落地），不是只报一个总数。"""
    chain = list(SYNTH_CHAIN)
    dropped = chain[-3:]
    res = mc.reconcile(chain, [n for n in chain if n not in dropped])
    #  WB34 甲案：对账双侧统一归一到基名，点名清单亦以基名形给出
    assert res["unapplied"] == [mc._base_name(n) for n in dropped], (res["unapplied"], dropped)
    violations = mc.evaluate(res, expect_full=True)
    assert len(violations) == 1
    for n in dropped:
        assert mc._base_name(n) in violations[0], violations
    assert "--expect-full" in violations[0]


def test_prefixed_and_bare_row_forms_judge_identically():
    """C4：dev／prod 台账存「带前缀无 .ts」形，内容台账存基名形，合成用例喂 .ts 形——三形必须走同一条归一化。"""
    chain = mc.chain_files()
    prefixed = ["database/migrations/%s" % n for n in chain]
    res = mc.reconcile(chain, prefixed)
    assert res["unapplied"] == [] and not res["degenerate"], res
    assert mc.normalize_rows(["./database/migrations/1_a.ts", "'database/migrations/2_b.ts'", "", None]) \
        == ["1_a", "2_b"]


def test_real_db_row_shape_no_ts_suffix_judges_green():
    """C4（WB33 实证缺陷的钉子）：真库 `adonis_schema.name` 是「带前缀、无 .ts」形——
    修复前本形状恒报「已应用 0 支／全链未应用」，修复后必须判绿且 applied＝链内支数。"""
    chain = mc.chain_files()
    rows = ["database/migrations/%s" % n[:-3] for n in chain]
    res = mc.reconcile(chain, rows)
    assert res["applied"] == len(chain) and res["unapplied"] == [] and res["orphans"] == [], res
    assert mc.evaluate(res, expect_full=True) == []


# ── 计数维：集合相等≠对账通过（本闸本体）──────────────────────────────────
def test_duplicated_registration_is_red_even_when_sets_match():
    """C1：同支登记两行＝「支数 ≡ 行数」失守。这类静默正是 runner 重跑／重放留下的痕迹。"""
    chain = ["1_a.ts", "2_b.ts"]
    res = mc.reconcile(chain, ["1_a.ts", "2_b.ts", "2_b.ts"])
    assert res["duplicated_rows"] == ["2_b"], res
    assert res["unapplied"] == []                     # 集合维看不出问题
    assert any("重复登记" in v for v in mc.evaluate(res)), mc.evaluate(res)


# ── 孤儿面：只有两类在册例外，其余照红 ────────────────────────────────────
def test_orphan_without_ledger_is_red():
    res = mc.reconcile(["1_a.ts"], ["1_a.ts", "500_zz_orphan.ts"], sanctioned_old=set())
    assert res["orphans"] == ["500_zz_orphan"], res
    assert any("未在册" in v for v in mc.evaluate(res)), mc.evaluate(res)


def test_sanctioned_renumber_old_name_and_legacy_archived_rows_are_exempt():
    """C3：改号旧名（在册台账）与 `001–099` 归档件留孤儿＝设计意图，放行但要计进 `exempted_orphans`。"""
    res = mc.reconcile(["1_a.ts", "500_new.ts"],
                       ["1_a.ts", "500_new.ts", "217_old_renamed.ts", "042_legacy.ts"],
                       sanctioned_old={"217_old_renamed.ts"})
    assert res["orphans"] == [] and sorted(res["exempted_orphans"]) == ["042_legacy", "217_old_renamed"]
    assert mc.evaluate(res) == []
    # 反证一：旧名不在册即红（例外是逐枚批准的，不是按形态放行）
    assert mc.reconcile(["1_a.ts"], ["1_a.ts", "217_old_renamed.ts"],
                        sanctioned_old=set())["orphans"] == ["217_old_renamed"]
    # 反证二：`001–099` 只豁免 B3 归档那一族；号段外的未登记孤儿不许从这道口子溜走
    assert mc.reconcile(["1_a.ts"], ["1_a.ts", "100_out_of_range.ts"],
                        sanctioned_old=set())["orphans"] == ["100_out_of_range"]
    # 反证三（WB34）：豁免名册喂「带前缀带 .ts」形、账行喂真库「带前缀无 .ts」形，豁免仍须命中
    res2 = mc.reconcile(["1_a.ts"], ["database/migrations/1_a", "database/migrations/217_old_renamed"],
                        sanctioned_old={"database/migrations/217_old_renamed.ts"})
    assert res2["orphans"] == [] and res2["exempted_orphans"] == ["217_old_renamed"], res2


def test_renumber_ledger_is_retired_empty_so_orphans_are_all_named():
    """真面：改号台账现役为空 ⇒ 对账侧不再有「在册旧名」这道豁免口子。

    合成面同时钉住反方向：一个未登记的旧名行喂进对账必须显形成「未在册孤儿」（rc 2 那一档），
    谁要是悄悄往 `SANCTIONED_RENUMBERS` 里补一行，本用例立刻红——豁免面扩回去必须是可见的一步。
    """
    hist = importlib.import_module("check_migration_history")
    assert hist.SANCTIONED_RENUMBERS == {}, "改号台账非空＝又开了一道孤儿豁免口子，须逐枚点名并改本用例"
    chain = mc.chain_files()
    assert chain, "真链为空会让下面的对账读数全部失真"
    res = mc.reconcile(chain, sorted(set(chain) | {"217_old_renamed.ts"}))
    assert res["orphans"] == ["217_old_renamed"], res
    assert res["exempted_orphans"] == [], res
    assert any("未在册" in v for v in mc.evaluate(res)), mc.evaluate(res)


# ── 退化防空壳（C5）───────────────────────────────────────────────────────
def test_empty_readings_are_not_green():
    assert mc.reconcile(["1_a.ts"], [], sanctioned_old=set())["degenerate"] is True
    assert mc.reconcile([], ["1_a.ts"], sanctioned_old=set())["degenerate"] is True
    for res in (mc.reconcile(["1_a.ts"], []), mc.reconcile([], ["1_a.ts"])):
        assert any("退化" in v for v in mc.evaluate(res)), mc.evaluate(res)


# ── 零写面自证：对账器绝不当成写库器用 ────────────────────────────────────
def test_the_tool_never_writes():
    """本闸只读。判据＝模块里除 docstring／注释外的字符串常量不得含写语句；READ_ONLY_SQL 只含 SELECT。"""
    src = (Path(__file__).resolve().parents[1] / "tools" / "check_migration_chain.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    doc_ids = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) \
                and isinstance(node.value.value, str):
            doc_ids.add(id(node.value))
    write_rx = re.compile(r"\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|REPLACE|GRANT)\b", re.I)
    # `errors="replace"` 是编解码器错误处理名（stdout 自护那行的 kwarg），不是 SQL 动词；
    # 按关键字位置剔除，写语句本体仍照常命中（`cur.execute("REPLACE INTO …")` 的常量不挂在 errors= 上）。
    handler_ids = set()
    for node in ast.walk(tree):
        for kw in getattr(node, "keywords", []) or []:
            if kw.arg == "errors" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                handler_ids.add(id(kw.value))
    strings = [n.value for n in ast.walk(tree)
               if isinstance(n, ast.Constant) and isinstance(n.value, str)
               and id(n) not in doc_ids and id(n) not in handler_ids]
    offenders = [s for s in strings if write_rx.search(s)]
    assert not offenders, f"对账器里出现写语句字样（本闸只许读）：{offenders}"
    for sql in mc.READ_ONLY_SQL:
        assert re.match(r"^\s*(SELECT|SHOW)\b", sql), sql
    assert mc.SCHEMA_TABLE == "adonis_schema"


# ── 命令行与 pytest 同源（禁两份口径）────────────────────────────────────
def test_cli_exit_codes_match_the_pure_function(tmp_path, capsys, monkeypatch):
    """退出码四档（0 绿／1 未应用／2 重复登记或未在册孤儿／3 输入退化）逐档验，链侧喂合成链。

    链侧用 `SYNTH_CHAIN`（≥3 支）而非真链——真链只剩基线一枚，`chain[:-1]` 会退化成空读数，
    那条腿判到的是「退化」（rc 3）而不是「未应用」（rc 1），档位对账就测不到了。
    台账侧仍走真 CLI 的 `--rows-tsv` 读入（读文件、归一化、退出码全是真代码路径）。
    """
    chain = list(SYNTH_CHAIN)
    monkeypatch.setattr(mc, "chain_files", lambda *a, **k: list(chain))

    def run(args):
        capsys.readouterr()
        monkeypatch.setattr(sys, "argv", ["check_migration_chain.py"] + args)
        rc = mc.main()
        return rc, capsys.readouterr().out

    rc, out = run(["--rows-tsv", _tsv(tmp_path, ["database/migrations/" + n for n in chain])])
    assert rc == 0 and "✅" in out, (rc, out)

    rc, out = run(["--rows-tsv", _tsv(tmp_path, [n[:-3] for n in chain]), "--expect-full"])
    assert rc == 0 and "✅" in out, (rc, out)   # WB34：真库无 .ts 形同判绿

    rc, out = run(["--rows-tsv", _tsv(tmp_path, chain[:-1]), "--expect-full"])
    assert rc == 1 and mc._base_name(chain[-1]) in out and "未应用" in out, (rc, out)

    rc, out = run(["--rows-tsv", _tsv(tmp_path, chain + [chain[-1]])])
    assert rc == 2 and "重复登记" in out, (rc, out)

    rc, out = run(["--rows-tsv", _tsv(tmp_path, [])])
    assert rc == 3 and "退化" in out, (rc, out)


def test_emit_sql_is_the_only_query_surface(capsys, monkeypatch):
    """取数语句的唯一人读出口：`--emit_sql` 打印的那条必须等于模块常量，且零连接（不读 DSN）。"""
    monkeypatch.setattr(sys, "argv", ["check_migration_chain.py", "--emit-sql"])
    assert mc.main() == 0
    out = capsys.readouterr().out
    assert out.strip() == mc.READ_ONLY_SQL[0]
    assert "adonis_schema" in out


def test_dsn_requires_a_select_only_call():
    """`--from-dsn` 的调用面必须走 READ_ONLY_SQL[0]；DSN 解析本身可离线证（禁真连接）。"""
    with pytest.raises(ValueError):
        mc.rows_from_dsn("not-a-dsn")
    assert "SELECT" in mc.READ_ONLY_SQL[0].upper()
    assert not re.search(r"\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b", mc.READ_ONLY_SQL[0], re.I)
