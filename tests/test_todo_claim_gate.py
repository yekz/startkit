# -*- coding: utf-8 -*-
"""待办闭环守卫（claim↔diff 防「假闭环」）——判据回归面与「守卫的守卫」。

判据**不在此文件实现**：importlib 加载 `scripts/git-hooks/check_todo_claim.py`。
理由与 D1 同构（2026-09-19 收口双源教训）：判据一旦在此复制一份，脚本侧与本文件就会
各自演化、口径漂移——而本守卫历史上正是这么坏的（关键词集与 D1 不一致，见下）。

为什么必须是独立脚本（2026-09-24 抽，收面批⑭／子项 ⑥）：
  原实现是 `scripts/git-hooks/pre-commit` 里的一段内联 shell（整行 `grep -iE
  '已解决|已关闭|\\bresolved\\b|\\bdone\\b'`），无回归面可挂——**改判据等于改门禁自身**，
  而门禁自身没有测试。三次实测误伤（2026-09-11／09-15／09-17）当时的处置都是「把待办行的
  措辞改掉」，即为了让守卫变绿而改文档，守卫的判据缺陷从此没人再碰（本表 ⑥ 号子项）。
  抽成纯函数 + CLI 后：判据可测、可接线到 `run_fast_gates`，pre-commit 只留一行调用。

三条本批钉死的收窄／豁免（都不是放宽成永真）：
  ① 只判**状态列**（与 D1 同一把转义感知拆列尺）：说明列散文里的「已解决／已闭环」叙述
     不是闭环声明，多半句在陈述同族某半边进度；
  ② 关键词集单源复用 D1 的 `DONE_MARKERS`（五个完成态词），不再各写一份四词表；
  ③ docs-only 治理批的合法承载位豁免：本批若同时 stage 了 `待办取证.md` 或
     `archive/待办归档-*.md`（铁律 2.5 要求的关闭依据落点）或任意代码／测试文件即放行；
     只改待办.md 标闭环、又无任何依据落点，照旧 fail-closed。
"""
import importlib.util
import os

import pytest

from _arch_util import ROOT

_CLAIM_SCRIPT = os.path.join(ROOT, "scripts", "git-hooks", "check_todo_claim.py")
_DISC_SCRIPT = os.path.join(ROOT, "scripts", "git-hooks", "check_todo_discipline.py")
_PRECOMMIT = os.path.join(ROOT, "scripts", "git-hooks", "pre-commit")


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


assert os.path.exists(_CLAIM_SCRIPT), "闭环守卫脚本缺失：%s" % _CLAIM_SCRIPT
_claim = _load("check_todo_claim", _CLAIM_SCRIPT)
_disc = _load("check_todo_discipline_for_claim", _DISC_SCRIPT)

_HDR = (
    "| 添加时间 | 级别 | 状态 | 待办/已知问题 | 说明（含阻塞方） |\n"
    "|---|---|---|---|---|\n"
)
_TODO = "docs/system/待办.md"
_ADDED = _HDR + "| 2026-09-24 | P2 | 已解决（口径已并主实现） | 某项 | 说明 |\n"
_CODE_STAGED = ["docs/system/待办.md", "server/app/services/ReportAggregateService.ts"]


def _ok(added, staged, text=None):
    """跑一遍纯函数判据，返回 (是否放行, 合并后的提示信息)。"""
    ok, msgs = _claim.check(added, staged, text if text is not None else "".join(added))
    return ok, "\n".join(msgs)


# ======================================================================
# 口径单源：与 D1 用同一把尺
# ======================================================================

def test_claim_markers_are_single_sourced_with_d1():
    """关键词集必须复用 D1 的 DONE_MARKERS，不得再各写一份。

    原内联 shell 只列 `已解决|已关闭|resolved|done` 四词，而 D1 拦五个完成态同义词——
    「已修复／已闭环」打头的状态列能过闭环守卫（它不在自己词表里），措辞稍变即漏判，
    两闸对同一形状给出矛盾裁定。
    """
    assert _claim.CLAIM_MARKERS == _disc.DONE_MARKERS, (
        "闭环守卫词表与 D1 漂移：%s vs %s" % (_claim.CLAIM_MARKERS, _disc.DONE_MARKERS)
    )


@pytest.mark.parametrize("marker", list(_disc.DONE_MARKERS))
def test_guard_catches_status_column_claim_without_evidence(marker):
    """主判据（防空壳）：状态列以完成态词打头、且本批无任何闭环依据落点 → 拦。"""
    added = _HDR + "| 2026-09-24 | P2 | %s（已并入 main） | 某项 | 说明 |\n" % marker
    ok, msg = _ok(added.splitlines(), [_TODO])
    assert not ok, "守卫空壳：状态列「%s」打头的无依据闭环未被拦下" % marker
    assert "假闭环" in msg or "闭环" in msg, "失败提示未说明处置方向：%s" % msg


def test_resolve_status_index_follows_header():
    """状态列下标由表头自身声明（列位一改即错位，与 D1 同族缺陷）。"""
    assert _claim.resolve_status_index(_HDR) == 2
    shifted = "| 添加时间 | 级别 | 待办/已知问题 | 状态 | 说明 |\n|---|---|---|---|---|\n"
    assert _claim.resolve_status_index(shifted) == 3
    assert _claim.resolve_status_index("没有表格的文档。\n") is None


def test_guard_judges_status_column_only_with_escaped_pipes():
    r"""说明列含转义 `\|` 时不得错位——错位会把说明列的散文当状态列判，误伤＋漏判同时发生。"""
    added = _HDR + "| 2026-09-24 | P2 | 进行中 | 某项 | 端口 `a \\| b` 已闭环 \\| 剩余待裁定 |\n"
    ok, _msg = _ok(added.splitlines(), [_TODO])
    assert ok, "错位误伤：转义竖线行被劈列后读到说明列：%s" % added


# ======================================================================
# 收窄①：只判状态列，说明列散文不算闭环声明
# ======================================================================

def test_guard_ignores_closure_words_in_desc_column():
    """三次实测误伤形态（2026-09-11／09-15／09-17）：族行说明列叙述别处已闭环，不得判违规。

    历史处置是「改文档措辞让守卫变绿」——那是为了让守卫变绿而牺牲文档信息，判据缺陷从此
    无人再修（本表 ⑥ 号子项的由来）。本用例钉住「说明列不判」，散文得以如实写进度。
    """
    added = (
        _HDR
        + "| 2026-09-24 | P2 | 进行中（**端口半边已闭环；剩余待老板裁定**） | 部分进展族 | 说明：\n"
        + "| 2026-09-24 | P2 | 未开始 | 另一项 | 上一批把某项标记为已解决，本项仍待处理 |\n"
    )
    ok, _msg = _ok(added.splitlines(), [_TODO])
    assert ok, "误伤：状态列非完成态时不得因说明列／括号内叙述判假闭环"


def test_guard_ignores_non_table_added_lines():
    """维护铁律声明行（引用块）本身含「已完成」字样，不是任何一条待办的闭环声明。"""
    added = (
        "> 维护铁律：本表只保留未闭环项。已完成项必须清理归档，禁止留在表里。\n"
        + _HDR
        + "| 2026-09-24 | P2 | 未开始 | 某项 | 说明 |\n"
    )
    ok, _msg = _ok(added.splitlines(), [_TODO])
    assert ok, "误伤：引用块声明行被当成闭环声明"


def test_diff_parsing_keeps_only_added_content_lines():
    """删除行不参与判定（把完成态行删掉正是归档动作本身）；`+++` 文件头也不是内容。"""
    diff = (
        "--- a/docs/system/待办.md\n"
        "+++ b/docs/system/待办.md\n"
        " | 2026-08-30 | P2 | 未开始 | 上下文行 | 说明 |\n"
        "-| 2026-08-31 | P2 | 已解决 | 被归档的项 | 说明 |\n"
        "+| 2026-09-24 | P2 | 未开始 | 新登记的项 | 说明 |\n"
    )
    got = _claim.added_lines_from_diff(diff)
    assert got == ["| 2026-09-24 | P2 | 未开始 | 新登记的项 | 说明 |"], "diff 解析面错位：%s" % (got,)


# ======================================================================
# 收窄③：docs-only 治理批的合法承载位豁免（不是整体豁免）
# ======================================================================

def test_guard_passes_when_code_or_test_staged():
    """原判据保留面：同批带代码／测试变更即视为闭环有实物。"""
    ok, _msg = _ok(_ADDED.splitlines(), _CODE_STAGED)
    assert ok, "回归：带代码变更的闭环提交被拦"


def test_guard_passes_when_evidence_doc_staged():
    """治理批合法形态：闭环依据逐字迁到 `待办取证.md`（铁律 5.4 的承载位）即放行。

    收面／归档批**本就不该含代码**：它做的是「换承载位」，把说明列原文迁到取证节。
    """
    ok, msg = _ok(_ADDED.splitlines(), [_TODO, "docs/system/待办取证.md"])
    assert ok, "豁免缺失：有取证节承载的治理批仍被拦：%s" % msg


def test_guard_passes_when_archive_staged():
    """归档批合法形态：关闭依据落 `archive/待办归档-*.md` 即放行（铁律 2.5 的收尾动作）。"""
    ok, _msg = _ok(_ADDED.splitlines(), [_TODO, "docs/system/archive/待办归档-20260924.md"])
    assert ok, "豁免缺失：有归档档关闭依据的批次仍被拦"


def test_docs_only_claim_without_any_carrier_still_fails():
    """豁免不得放宽成永真：只改待办.md、既无代码也无依据落点，照旧拦。"""
    ok, msg = _ok(_ADDED.splitlines(), [_TODO, "docs/design/README.md"])
    assert not ok, "豁免过宽：无关文档充当了闭环依据仍被放行"
    assert "待办取证" in msg and "待办归档" in msg, "失败提示未给出可用承载位：%s" % msg


def test_evidence_carrier_must_be_the_documented_ones():
    """依据落点按名匹配，不得随便一个 docs/ 下的 .md 就算（防豁免面扩散成永真）。"""
    for p in (
        "docs/system/待办取证.md.bak",
        "docs/system/archive/别的归档.md",
        "docs/system/待办.md",
    ):
        ok, _msg = _ok(_ADDED.splitlines(), [_TODO, p])
        assert not ok, "豁免面扩散：%s 不是登记在册的闭环依据落点" % p


# ======================================================================
# 接线：判据单实现点（pre-commit 只调用，不再内联一份）
# ======================================================================

def test_precommit_calls_the_script_without_inline_judgement():
    """防双源：pre-commit 里不得再留内联关键词判据，否则脚本与本测试都在守一个空位。"""
    with open(_PRECOMMIT, encoding="utf-8") as f:
        body = f.read()
    assert "check_todo_claim.py" in body, "闭环守卫未接线到 pre-commit（改回内联＝无回归面）"
    assert "已解决|已关闭" not in body, "pre-commit 仍内联一份关键词判据（双源，脚本改动不生效）"


# ======================================================================
# D6 减行依据闸（同一脚本的第二条判据：删行必须同批落依据）
# ======================================================================
# 为什么与闭环声明同脚本：两条判据都是「本批对 待办.md 做了什么 vs 本批还 stage 了什么」
# 的差比对账，接线点相同（pre-commit 已在 待办.md 被 stage 时调用本脚本），零新接线。

def _row(status, title, desc="说明"):
    return "| 2026-09-24 | P2 | %s | %s | %s |\n" % (status, title, desc)


def _table(*rows):
    return _HDR + "".join(rows)


_HEAD3 = _table(_row("未开始", "甲"), _row("未开始", "乙"), _row("未开始", "丙"))
_STAGED2 = _table(_row("未开始", "甲"), _row("未开始", "乙"))


def test_d6_catches_net_row_reduction_without_carrier():
    """主判据（防空壳）：待办表净减行、本批只 stage 了待办.md → 拦。

    钉的是历史两案：U-5 收尾把「归档」理解成「删除」整行删掉 2 条完成项（事后补
    `732ea0d9` 逐字回插）、对端 `8aa35d24` 回滚批次把待办行连带删没（本表 L74 族条目）。
    """
    ok, msgs = _claim.check_row_deletion(_HEAD3, _STAGED2, [_TODO])
    msg = "\n".join(msgs)
    assert not ok, "减行无依据仍被放行：D6 是空壳"
    assert "待办取证" in msg and "待办归档" in msg, "失败提示未给出可用承载位：%s" % msg


def test_d6_passes_when_archive_or_evidence_staged():
    """合法治理批形态：整行移入归档表／说明列原文迁至取证节，同批 stage 即放行。"""
    for carrier in ("docs/system/archive/待办归档-20260924.md", "docs/system/待办取证.md"):
        ok, msgs = _claim.check_row_deletion(_HEAD3, _STAGED2, [_TODO, carrier])
        assert ok, "承载位豁免缺失（%s）：%s" % (carrier, "\n".join(msgs))


def test_d6_code_change_is_not_a_carrier_for_row_deletion():
    """与闭环声明闸的关键差异：代码／测试变更**不能**充当删行依据。

    理由：删行的合法去向只有「换承载位」（归档表／取证节），代码改了不等于条目已关闭留痕；
    历史两案里删行的都是带代码的设计批（`457bf2a0`／`23539b52`），若代码算依据本闸即永真。
    """
    ok, _msg = _claim.check_row_deletion(
        _HEAD3, _STAGED2, [_TODO, "admin-web/src/pages/ItemForm.vue"]
    )
    assert not ok, "豁免过宽：代码变更被当成了删行依据"


def test_d6_row_count_shares_the_ruler_with_d4_d5():
    """计数必须复用 D1 文件的 _title_rows（与 D4/D5 同一把尺），禁在脚本里再写一套行走法。"""
    real = open(os.path.join(ROOT, "docs", "system", "待办.md"), encoding="utf-8").read()
    assert _claim.row_count(real) == len(_disc._title_rows(real)), (
        "减行计数与 D4/D5 口径漂移：同一份表两把尺，净减行会算错"
    )


def test_d6_ignores_flat_and_growth():
    """只在净减行时判：行数不变（改写行）与增加（新登记）都不该被拦。"""
    assert _claim.check_row_deletion(_HEAD3, _HEAD3, [_TODO])[0]
    assert _claim.check_row_deletion(_STAGED2, _HEAD3, [_TODO])[0]


def test_d6_skipped_during_merge():
    """merge 态豁免：合并提交的行数差来自对端那一笔，对端提交时已被自己的 D6 把过。

    不豁免会让「本地无落点的 merge 收尾」稳定被连坐（本会话实测：merge 自动提交时
    staged 面只有冲突解决文件）。
    """
    ok, msgs = _claim.check_row_deletion(_HEAD3, _STAGED2, [_TODO], in_merge=True)
    assert ok, "merge 态仍被 D6 连坐：%s" % "\n".join(msgs)


def test_d6_failclosed_only_when_head_table_unreadable():
    """HEAD 版取不到（首次建档／无提交）时放行并说明，禁猜列位把新表判成减行。"""
    ok, msgs = _claim.check_row_deletion(None, _STAGED2, [_TODO])
    assert ok and msgs, "HEAD 缺表时未放行或未留痕"


def test_d6_self_test_covers_reduction():
    """脚本 --self-test 必须含减行正反例：纯 .md 提交时 pytest 面被跳过，兜底不能是空壳。"""
    assert any("减行" in f[0] or "删行" in f[0] for f in _claim.self_test_fixtures()), (
        "--self-test 无减行用例：D6 只有 pytest 面，md-only 提交时无人执法"
    )
