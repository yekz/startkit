# -*- coding: utf-8 -*-
"""gitignored 指针闸（D7）——指引面文档正文里的 `scripts/tmp/...` 工件路径判红。

判据**不在此文件实现**：importlib 加载 `scripts/check_scratch_pointer.py`，本文件只钉
回归面与「守卫的守卫」。理由同闭环守卫（判据留两处必各漂各的）。

钉的缺陷（本表治理族条目 ⑤ 号子项，2026-09-24 实证）：
  坑档 §7.2 一度把「锚点脚本范式」写成 `scripts/tmp/shoumian_*.py`，而 `scripts/tmp/`
  按铁律 3.3 正是 gitignored 一次性产物目录——换机／新 worktree 克隆后指针必落空，
  下一个会话照提示找不到东西，只能自行另发明一套（与同日 D4 修的「已修未删」同构，
  那次是状态漂移，这次是指向不存在的东西）。
  当时的处置只有「就地改写那一条」——**没有任何机器闸防它复发**：`scripts/docs_lint.py`
  的死链检查显式放行仓库代码／产物目录（存在性不归文档一致性管），
  `scripts/check_test_citation_liveness.py` 只扫测试用例引用面。本闸补这一层。

三条判据（防误伤，也防放宽成永真）：
  ① 扫描面＝**指引／台账／行动面**显式清单（手册、联动清单、坑档、待办表、E2E 映射、ops/*）；
     `docs/方案/*` 与归档／取证档是**历史叙述面**（当时的实采记录，指针按 2026-09-24
     收面批口径原文留档），圈进来会让日常文档提交集体被连坐。
  ② 只判**带文件名的工件路径**（`scripts/tmp/x.py`），裸目录叙述（「临时产物进 scripts/tmp/」）
     是铁律 3.3 本身，不判。
  ③ 同行自述其不可得（含 gitignored／脚手架／死链／禁／勿／不得 等描述词）即豁免——
     这类行在**讲这条规则本身**；判据若不含该豁免，本表 ⑤ 号子项这条缺陷描述自己会红。
"""
import importlib.util
import os

import pytest

from _arch_util import ROOT

_PTR_SCRIPT = os.path.join(ROOT, "scripts", "check_scratch_pointer.py")
_DOCS_LINT = os.path.join(ROOT, "scripts", "docs_lint.py")

assert os.path.exists(_PTR_SCRIPT), "gitignored 指针闸脚本缺失：%s" % _PTR_SCRIPT


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_ptr = _load("check_scratch_pointer", _PTR_SCRIPT)


# ======================================================================
# 主判据与三条收窄
# ======================================================================

def test_d7_catches_bare_scratch_pointer():
    """主判据（防空壳）：指引行给下一个会话一个 gitignored 工件路径 → 判红。"""
    text = "复跑范式见 `scripts/tmp/anchor_patch.py`，改完即跑。\n"
    hits = _ptr.find_scratch_pointers(text)
    assert hits == [(1, "scripts/tmp/anchor_patch.py")], "未抓到裸指针：%s" % hits


def test_d7_ignores_bare_directory_mention():
    """收窄②：裸目录是铁律 3.3 的正文（「临时产物进 scripts/tmp/」），无文件名不判。"""
    assert _ptr.find_scratch_pointers("临时产物一律放 `scripts/tmp/`，用后即删。\n") == []


def test_d7_catches_server_side_scratch_dir_too():
    """`server/scripts/tmp/` 同样 gitignored（.gitignore 两条并列），不得只判根目录形。"""
    hits = _ptr.find_scratch_pointers("探针：`server/scripts/tmp/probe.mjs`\n")
    assert hits and hits[0][1].startswith("server/scripts/tmp/"), hits


@pytest.mark.parametrize(
    "line",
    [
        "锚点脚本 `scripts/tmp/shoumian_*.py`（gitignored 一次性产物，仓库内不可得）\n",
        "反例：把范式写成 `scripts/tmp/x.py` 这类脚手架指针——禁止\n",
        "该行本身在讲死链：`scripts/tmp/y.log`\n",
    ],
)
def test_d7_exempts_lines_that_declare_the_pointer_dead(line):
    """收窄③：同行自述不可得／讲规则本身 → 放行。判据无此豁免会把本缺陷条目自己判红。"""
    assert _ptr.find_scratch_pointers(line) == [], "自述不可得的行被误伤：%s" % line


def test_d7_scan_set_is_explicit_and_files_exist():
    """扫描面塌成空集＝本闸静默恒绿（同日已修掉两道同型假守卫，禁再犯）。"""
    targets = _ptr.iter_targets()
    assert len(targets) >= 5, "扫描面过小（%s），闸会静默恒绿" % targets
    for rel in targets:
        assert os.path.isfile(os.path.join(ROOT, rel)), "扫描面点名了不存在的文件：%s" % rel


def test_d7_narrative_docs_stay_out_of_scan_set():
    """历史叙述面（方案档／归档／取证）不入扫描面：那里的一次性脚本名是实采记录。"""
    for banned in ("docs/方案", "docs/system/archive", "docs/system/待办取证.md"):
        assert not any(banned in t for t in _ptr.iter_targets()), (
            "叙述面被圈进执法面：%s（会让日常文档提交集体连坐）" % banned
        )


def test_no_scratch_pointer_drift_in_current_repo():
    """现盘对账：真实仓库的指引面须零未豁免命中（本批同时清掉实测存量）。"""
    drift = _ptr.scan_repo(ROOT)
    assert not drift, "存量死指针未清：%s" % ["%s:%s %s" % (r, ln, p) for r, ln, p in drift[:10]]


# ======================================================================
# 接线与单源
# ======================================================================

def test_docs_lint_consumes_the_shared_judgement():
    """docs_lint 只接线不内联：报告面单一（同一份漂移不在两处各报各的）。"""
    with open(_DOCS_LINT, encoding="utf-8") as f:
        body = f.read()
    assert "check_scratch_pointer" in body, "docs_lint 未接本闸（改判据不会反映到提交门禁）"
    assert 'scripts/tmp/[' not in body, "docs_lint 内又抄了一份指针正则（双源必漂）"


def test_d7_self_test_covers_positive_and_negative():
    """--self-test 兜底：无 pytest 面时（纯文档提交）脚本自带正反例，防空壳。"""
    fx = _ptr.self_test_fixtures()
    assert len(fx) >= 2, "自证面只有 %d 组，不足以证明判据真会拦" % len(fx)
    assert any(hit for _d, _t, hit in fx), "自证无正例：闸可能写成永真"
    assert any(not hit for _d, _t, hit in fx), "自证无反例：收窄条件失效会误伤日常文档"


# ======================================================================
# 铁律 3.3 的另一半：跟踪文件不得落在草稿区（本表 P3 行 ③④ 两子项）
# ======================================================================

def test_no_tracked_files_under_scratch_dir():
    """`git ls-files scripts/tmp` 必须为空。

    与 D7 是同一枚硬币的两面：D7 管「指引指向草稿区工件」（读者找不到），本条管
    「工件被跟踪在草稿区」（清理者当垃圾删）。铁律 3.3 已写明处置 = `git rm --cached`
    或 `git mv` 迁往 `scripts/archive/`，但口径落到 2026-09-19 只被人工执行过一次
    （摘掉 id_literal_int.py），余 9 份 `mig_backup_20260829/*.ts` 仍被跟踪 ——
    没有机器闸时「补了口径」与「没补」在门禁上看不出区别。
    """
    import subprocess

    out = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "scripts/tmp"],
        capture_output=True, text=True, check=True,
    ).stdout.split()
    assert not out, (
        "scripts/tmp/ 下有被跟踪文件（铁律 3.3：该目录不是归档区，清理时会误删）：\n  %s\n"
        "处置：git rm --cached（留在本地草稿区）或 git mv 迁往 scripts/archive/ 并同步改引用。"
        % "\n  ".join(out)
    )
