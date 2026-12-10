# -*- coding: utf-8 -*-
"""冲突标记入库守卫（G-CM）——「合并残留的 `<<<<<<<` / `>>>>>>>` 不得进提交」。

立档实证（2026-09-25 merge 收口批）：`origin/main` 上的 merge 提交 aeb3ad32 把
`miniprogram/pages/item/edit.wxml` 的**尾部两行标记**（裸 `=======` + `>>>>>>> 321e4e8f…`）
连同正文一起提交并推送，随后 v0.5.92 体验版由该树打包。形状之所以能过关：

  ① 残留是**半副**标记——只有 `=======` 与 `>>>>>>>`，没有 `<<<<<<<`。人眼 review 时
     习惯找 `<<<<<<<`，找不到就当没有冲突；
  ② 该文件本次由**对端**改动，本会话的合并者不会去读它的其它区块；
  ③ 全链路无任何一支守卫扫「源码/文本里出现冲突标记」——密钥扫描、表格结构闸、
     docs_lint、mp eslint / tsc 全都不看这个形状（WXML 里的裸标记甚至不触发编译错误，
     它只是注释外的野文本）。

判据（`scripts/check_conflict_markers.py`）：
  CM-1 硬标记 `<<<<<<< ` / `>>>>>>> ` / `||||||| `（diff3 的 base 段）单独出现即红——
       它们在任何正常文本里都不该顶格出现。
  CM-2 裸 `=======` **只在同文件另有硬标记时**才算红：markdown 的 setext 标题下划线、
       分节线都长这样，无条件判红会把闸做成假红制造机。
  CM-3 自证：把一行硬标记写进临时文件，守卫必须点名该文件（防空转）。
"""
import importlib.util
import os

import pytest

from _arch_util import ROOT

_GUARD = os.path.join(ROOT, "scripts", "check_conflict_markers.py")
assert os.path.exists(_GUARD), "守卫脚本缺失：%s" % _GUARD


def _load():
    spec = importlib.util.spec_from_file_location("check_conflict_markers", _GUARD)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_cm = _load()


# ---------------------------------------------------------------- CM-1 硬标记

def test_catches_both_sided_conflict_block():
    text = "line1\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> origin/main\nline9\n"
    hits = _cm.find_markers(text)
    marked = [no for no, _ in hits]
    assert 2 in marked and 6 in marked, hits
    assert 4 in marked, "带硬标记上下文里的 ======= 必须一并报出"


def test_catches_stray_tail_marker_without_ours_side():
    """真实入库形状：只有 ======= 与 >>>>>>> 两行尾巴，没有 <<<<<<<。"""
    text = "  </s-sheet>\n\n=======\n>>>>>>> 321e4e8f7a94e37a1809d39be7125dc5ba20106d\n  <!-- next -->\n"
    hits = _cm.find_markers(text)
    assert [no for no, _ in hits] == [3, 4], hits


def test_catches_diff3_base_marker():
    text = "<<<<<<< HEAD\na\n||||||| merged common ancestors\nb\n=======\nc\n>>>>>>> x\n"
    hits = [no for no, _ in _cm.find_markers(text)]
    assert hits == [1, 3, 5, 7], hits


# ---------------------------------------------------------------- CM-2 不误伤

def test_bare_equals_line_without_markers_is_not_flagged():
    """markdown setext 一级标题下划线 / 分节线：无硬标记时不得判红。"""
    text = "标题\n======\n\n正文\n\n=======\n\n另一段\n"
    assert _cm.find_markers(text) == []


def test_marker_text_indented_is_not_flagged():
    """引用块／代码缩进里的示例标记不顶格，不当作真标记（判据＝顶格）。"""
    text = "> >>>>>>> origin/main\n    <<<<<<< HEAD\n"
    assert _cm.find_markers(text) == []


# ---------------------------------------------------------------- CM-3 自证

def test_check_paths_reports_violating_file(tmp_path):
    bad = tmp_path / "bad.wxml"
    bad.write_text("<view/>\n=======\n>>>>>>> deadbeef\n", encoding="utf-8")
    ok = tmp_path / "ok.wxml"
    ok.write_text("<view/>\n", encoding="utf-8")
    report = _cm.check_paths([str(bad), str(ok)])
    assert any("bad.wxml" in line for line in report), report
    assert not any("ok.wxml" in line for line in report), report


def test_guard_catches_violation(tmp_path):
    """守卫的守卫：真树里种一行硬标记 → main 必须非零退出（防恒绿空转）。"""
    victim = tmp_path / "victim.ts"
    victim.write_text("export const a = 1;\n<<<<<<< HEAD\nexport const a = 2;\n", encoding="utf-8")
    rc = _cm.main([str(victim)])
    assert rc == 1, "自证失败：守卫对真标记无反应，等于没闸"


def test_clean_tree_files_pass():
    """本次修复的现场文件必须干净（防「修了又漂回去」）。"""
    real = os.path.join(ROOT, "miniprogram", "pages", "task-detail", "index.wxml")
    assert _cm.check_paths([real]) == [], _cm.check_paths([real])


# ---------------------------------------------------------------- CM-4 接线

def test_wired_into_precommit_fast_gates():
    hook = os.path.join(ROOT, "scripts", "git-hooks", "pre-commit")
    body = open(hook, encoding="utf-8").read()
    assert "check_conflict_markers.py" in body, (
        "守卫未挂 pre-commit 即零执法：本缺陷的触发面正是「纯 merge 提交、不改任何代码」，"
        "挂在 pytest 面会被 docs-only 分支跳过（同 AUD-09 自我豁免闭环教训）"
    )


def test_scans_staged_set_not_whole_repo():
    """--staged 模式必须存在（全仓扫会让历史无关文件连坐，门禁推不动）。"""
    assert hasattr(_cm, "staged_paths"), "缺 staged_paths：--staged 模式未实现"


def test_binary_and_unreadable_files_are_skipped(tmp_path):
    binf = tmp_path / "blob.bin"
    binf.write_bytes(b"\x00\x01\xff\xfe<<<<<<< HEAD\x00")
    assert _cm.check_paths([str(binf)]) == []
