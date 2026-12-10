#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""待办表两条「本批改了什么 vs 本批还 stage 了什么」对账闸（独立脚本，纯 stdlib）。

D5 的姊妹闸，同脚本两条判据：
  ① 闭环声明闸（claim↔diff，防「假闭环」）——见下方原判据；
  ② 减行依据闸（D6，防「删行即归档」）——待办表净减行时，本批必须同批 stage 依据落点。


① 闭环声明闸（claim↔diff）的原判据（2026-09-24 之前）：`docs/system/待办.md` 被 stage 且**新增行整行**含
`已解决|已关闭|\bresolved\b|\bdone\b`、而本批未 stage 任何非 docs/ 代码或测试文件 → 拦。
它想防的形状是真的（把待办标成闭环却不带修复），但三条实现缺陷让它在治理批上稳定误伤：

  ① 整行子串匹配 → 说明列散文里的「某处已解决／已闭环」叙述（族行陈述同族某半边进度）
     被当成闭环声明。三次实测误伤（2026-09-11／09-15／09-17）当时的处置都是**改文档措辞
     让守卫变绿**——为了让门禁变绿而牺牲文档信息，判据缺陷从此没人再修（待办 ⑥ 号子项）。
  ② 关键词集与 D1（check_todo_discipline.DONE_MARKERS）不一致：D1 拦五个完成态同义词，
     本守卫只列四个，「已修复／已闭环」打头的状态列反而漏判——两闸对同一形状互相矛盾。
  ③ 判据内联在 `scripts/git-hooks/pre-commit` 里 → **无回归面可挂**（门禁自身没有测试），
     且收面／归档批**本就不该含代码**（它做的是「换承载位」：把说明列原文逐字迁到取证节、
     把关闭依据落归档档），旧判据把这类合法治理批一律当假闭环。

本脚本的三条收窄／豁免（都不是放宽成永真）：
  ① 只判**状态列**且以完成态词**打头**（与 D1 同一把转义感知拆列尺、同一套判定形状）；
  ② 关键词集 `CLAIM_MARKERS` 直接复用 D1 的 `DONE_MARKERS`，单源不再各写一份；
  ③ 闭环依据落点豁免：本批含任意代码／测试变更，**或** stage 了 `docs/system/待办取证.md`
     ／ `docs/system/archive/待办归档-*.md`（铁律 2.5、5.4 要求的依据落点）即放行；
     只改待办.md 标闭环、既无代码也无依据落点，照旧 fail-closed。
     残余面（状态列写完成态）另有 D1 阻断兜底，故本闸不因豁免而失守。

② 减行依据闸（D6，2026-09-24 收面批⑮ 补，fail-closed）：铁律 2.5 的「完成项立即归档」是
   **两步**（写入归档表 ＋ 从活跃表删行），只做后一步就等于把条目蒸发掉。实测两案：
   U-5 收尾按「删除」理解整行删掉 2 条完成项（事后补 `732ea0d9` 逐字回插）、对端 `8aa35d24`
   回滚批次连带删没待办行（本表 L74 族条目）。本仓近 60 笔非 merge 的待办改动里，净减行
   共 12 笔，其中 10 笔带了依据落点、2 笔（`457bf2a0`／`23539b52`）删掉的行的正文在归档档与
   取证节**都查不到**——即该判据零误伤历史、能抓到真事故，故取 fail-closed 而非 WARN。
   三条口径：
     · 尺子＝D1 文件的 `_title_rows`（与 D4 僵尸行、D5 计数对账同一把），禁在本脚本另写行走法；
     · 依据落点**只认文档**（`待办取证.md` ／ `archive/待办归档-*.md`）：闭环闸①可以认代码，
       本闸不行——代码改了不等于条目已关闭留痕，而历史上那两案恰恰都是带代码的设计批；
     · merge 态豁免：合并提交的行数差来自对端那一笔（对端提交时已被自己的 D6 把过），
       不豁免会让本地 merge 收尾稳定连坐。

用法：
  python scripts/git-hooks/check_todo_claim.py            # 从暂存区取证（pre-commit 调用）
  python scripts/git-hooks/check_todo_claim.py --self-test  # 自证：无 git 环境时跑内置正反例

退出码：0=放行  1=拦下（无依据的闭环声明 ／ 无落点的净减行）  2=运行时错误
"""

from __future__ import annotations

import fnmatch
import os
import re
import subprocess
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

_HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(os.path.dirname(_HERE))
sys.path.insert(0, _HERE)

from check_todo_discipline import (  # noqa: E402  （D1 单源：词表、拆列尺与行走尺）
    DONE_MARKERS,
    _cells,
    _title_rows,
)

TODO_DOC = "docs/system/待办.md"
# ② 关键词集与 D1 同源：本守卫不得再维护第二份完成态词表
CLAIM_MARKERS = DONE_MARKERS
# ③ 合法闭环依据落点（按名精确／前缀匹配，无关 .md 不算依据）
EVIDENCE_EXACT = ("docs/system/待办取证.md",)
EVIDENCE_GLOBS = ("docs/system/archive/待办归档-*.md",)
# 代码／测试变更的识别（沿用原判据的面：非 docs/ 且是代码文件或测试目录／后缀）
CODE_OR_TEST = re.compile(
    r"\.(js|ts|tsx|jsx|py|go|java|rb|php|c|cpp|h|cs|swift|kt|rs|vue)$|/tests?/|/specs?/|\.test\.|\.spec\."
)


def added_lines_from_diff(diff_text: str) -> list[str]:
    """取 diff 里的**新增内容行**（去掉前导 `+`；`+++` 文件头、上下文行、删除行都不算）。

    删除行必须排除：把完成态行从活跃表删掉正是铁律 2.5 要求的归档动作，不是闭环声明。
    """
    out: list[str] = []
    for line in diff_text.splitlines():
        if line.startswith("+++") or not line.startswith("+"):
            continue
        out.append(line[1:])
    return out


def resolve_status_index(staged_text: str) -> int | None:
    """状态列下标由**暂存版全文**的表头自身声明（diff 分片里常常没有表头行）。"""
    for line in staged_text.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = _cells(stripped)
        if "状态" in cells:
            return cells.index("状态")
    return None


def find_closure_claims(added_lines: list[str], status_idx: int | None) -> list[tuple[str, str]]:
    """新增行里「状态列以完成态词打头」的闭环声明 → (状态列内容, 原始行)。

    收窄点：只判状态列（① 说明列散文不判）＋ 打头而非子串（`进行中（…已闭环…）` 不判）
    ＋ 只判表格行（引用块里的铁律声明本身含「已完成」）。status_idx 取不到时不猜列位，
    直接不判——错位会把说明列的散文当状态列读，误伤与漏判同时发生。
    """
    if status_idx is None:
        return []
    claims: list[tuple[str, str]] = []
    for line in added_lines:
        stripped = line.strip()
        if not stripped.startswith("|"):  # 散文／引用块声明行（铁律本身含「已完成」）不判
            continue
        if set(stripped) <= set("|-: "):
            continue
        cells = _cells(stripped)
        if "状态" in cells:  # 表头行本身
            continue
        if status_idx >= len(cells):
            continue
        status = cells[status_idx].replace("*", "").strip()
        if status.startswith(CLAIM_MARKERS):
            claims.append((status, stripped))
    return claims


def closure_evidence(staged_paths: list[str]) -> str | None:
    """本批是否带了闭环依据落点；返回命中的路径（作提示信息用），无则 None。"""
    for p in staged_paths:
        if p.startswith("docs/"):
            continue
        if CODE_OR_TEST.search(p):
            return f"{p}（代码／测试变更）"
    for p in staged_paths:
        if p in EVIDENCE_EXACT:
            return f"{p}（说明列原文迁至取证节）"
        if any(fnmatch.fnmatch(p, g) for g in EVIDENCE_GLOBS):
            return f"{p}（关闭依据已落归档档）"
    return None


def check(
    added_lines: list[str], staged_paths: list[str], staged_text: str
) -> tuple[bool, list[str]]:
    """纯判据入口（回归面挂这里，pre-commit 只负责从 git 取证）。"""
    claims = find_closure_claims(added_lines, resolve_status_index(staged_text))
    if not claims:
        return True, []
    evidence = closure_evidence(staged_paths)
    if evidence:
        return True, [
            f"[check_todo_claim] ✅ 闭环声明 {len(claims)} 处，本批有依据落点：{evidence}"
        ]
    msgs = [
        "[check_todo_claim] ❌ 待办闭环守卫：状态列声明了完成态（%s），但本批既无代码／测试变更，"
        "也未把关闭依据落到取证节／归档档（疑似假闭环）。" % "、".join(c for c, _ in claims[:3])
    ]
    for status, line in claims[:5]:
        msgs.append(f"  {line[:160]}")
    msgs.append(
        "处理：同批纳入对应修复或测试；若本批确为治理批（收面／归档／状态订正），"
        "把关闭依据逐字写进 docs/system/待办取证.md 或 docs/system/archive/待办归档-*.md 后一并 stage；"
        "确需绕过请显式 git commit --no-verify 并在 message 写明依据。"
    )
    return False, msgs


def _git(*args: str) -> str:
    return subprocess.run(
        ["git", "-C", REPO_ROOT, "-c", "core.quotePath=false", *args],
        capture_output=True, text=True, check=False, encoding="utf-8", errors="replace",
    ).stdout


# ======================================================================
# ② 减行依据闸（D6）
# ======================================================================

def row_count(text: str) -> int:
    """待办表行数＝D4/D5 的同一把尺（`_title_rows`），本脚本不得另写行走法。"""
    return len(_title_rows(text))


def deletion_carrier(staged_paths: list[str]) -> str | None:
    """删行的合法去向只有文档承载位；**代码／测试不算**（与闭环闸①的关键差异）。"""
    for p in staged_paths:
        if p in EVIDENCE_EXACT:
            return f"{p}（说明列原文迁至取证节）"
        if any(fnmatch.fnmatch(p, g) for g in EVIDENCE_GLOBS):
            return f"{p}（整行已移入归档表）"
    return None


def check_row_deletion(
    head_text: str | None,
    staged_text: str,
    staged_paths: list[str],
    in_merge: bool = False,
) -> tuple[bool, list[str]]:
    """净减行而无文档落点 → 拦。行数不变（改写行）与增加（新登记）都不判。"""
    if in_merge:
        return True, [
            "[check_todo_claim] ℹ️ D6 减行依据闸：merge 态跳过（行数差来自对端那一笔，"
            "对端提交时已被自己的 D6 把过）"
        ]
    if head_text is None:
        return True, [
            "[check_todo_claim] ℹ️ D6 减行依据闸：HEAD 无待办表（首次建档），不猜差值"
        ]
    head_rows, staged_rows = row_count(head_text), row_count(staged_text)
    if staged_rows >= head_rows:
        return True, []
    carrier = deletion_carrier(staged_paths)
    if carrier:
        return True, [
            f"[check_todo_claim] ✅ D6 减行 {head_rows - staged_rows} 行，依据落点在位：{carrier}"
        ]
    msgs = [
        f"[check_todo_claim] ❌ D6 减行依据闸：待办表净减 {head_rows - staged_rows} 行"
        f"（HEAD {head_rows} → 暂存 {staged_rows}），本批却没 stage 任何归档／取证落点。"
        "铁律 2.5 的「归档」＝整行**移入**归档表，不是从活跃表删掉。"
    ]
    msgs.append(
        "处理：把被关闭条目的整行原文（含添加时间／级别／状态／说明）逐字写入 "
        "docs/system/archive/待办归档-<今日>.md，或把说明列原文迁至 docs/system/待办取证.md "
        "同名节，与本次删行同一笔提交；确需绕过请显式 git commit --no-verify 并在 message 写明依据。"
    )
    return False, msgs


def _in_merge() -> bool:
    """是否处于 merge 中（worktree 下 MERGE_HEAD 落在 .git/worktrees/<名>/，故走 git 问路径）。"""
    rel = _git("rev-parse", "--git-path", "MERGE_HEAD").strip()
    if not rel:
        return False
    return os.path.exists(rel if os.path.isabs(rel) else os.path.join(REPO_ROOT, rel))


def main() -> int:
    staged = [p for p in _git("diff", "--cached", "--name-only").splitlines() if p.strip()]
    if TODO_DOC not in staged:
        return 0
    staged_text = _git("show", f":{TODO_DOC}")
    rc = subprocess.run(
        ["git", "-C", REPO_ROOT, "cat-file", "-e", f"HEAD:{TODO_DOC}"],
        capture_output=True, text=True, check=False, encoding="utf-8", errors="replace",
    )
    head_text = _git("show", f"HEAD:{TODO_DOC}") if rc.returncode == 0 else None

    added = added_lines_from_diff(_git("diff", "--cached", "--", TODO_DOC))
    ok1, msgs1 = check(added, staged, staged_text)
    ok2, msgs2 = check_row_deletion(head_text, staged_text, staged, in_merge=_in_merge())
    for m in msgs1 + msgs2:
        print(m)
    return 0 if (ok1 and ok2) else 1


_SELF_FIXTURES = (
    # (说明, 新增行, staged 路径, 期望放行)
    (
        "状态列标完成态且无任何依据落点 → 拦",
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-24 | P2 | 已解决 | 某项 | 说明 |\n",
        [TODO_DOC],
        False,
    ),
    (
        "同一条闭环声明，本批带取证节 → 放行",
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-24 | P2 | 已解决 | 某项 | 说明 |\n",
        [TODO_DOC, "docs/system/待办取证.md"],
        True,
    ),
)


_HDR_D6 = (
    "| 添加时间 | 级别 | 状态 | 待办/已知问题 | 说明（含阻塞方） |\n"
    "|---|---|---|---|---|\n"
)

_SELF_FIXTURES_D6 = (
    # (说明, HEAD 表, 暂存表, staged 路径, 期望放行)
    (
        "减行／删行无落点 → 拦（D6 主判据）",
        _HDR_D6 + "| 2026-09-24 | P2 | 未开始 | 甲 | 说明 |\n| 2026-09-24 | P2 | 未开始 | 乙 | 说明 |\n",
        _HDR_D6 + "| 2026-09-24 | P2 | 未开始 | 甲 | 说明 |\n",
        [TODO_DOC],
        False,
    ),
    (
        "同一条净减行，本批带归档表落点 → 放行",
        _HDR_D6 + "| 2026-09-24 | P2 | 未开始 | 甲 | 说明 |\n| 2026-09-24 | P2 | 未开始 | 乙 | 说明 |\n",
        _HDR_D6 + "| 2026-09-24 | P2 | 未开始 | 甲 | 说明 |\n",
        [TODO_DOC, "docs/system/archive/待办归档-20260924.md"],
        True,
    ),
    (
        "减行且只带代码 → 仍拦（代码不是删行的去向）",
        _HDR_D6 + "| 2026-09-24 | P2 | 未开始 | 甲 | 说明 |\n| 2026-09-24 | P2 | 未开始 | 乙 | 说明 |\n",
        _HDR_D6 + "| 2026-09-24 | P2 | 未开始 | 甲 | 说明 |\n",
        [TODO_DOC, "server/app/services/X.ts"],
        False,
    ),
)


def self_test_fixtures():
    """两条闸的自证用例合集（回归面 tests/test_todo_claim_gate.py 由此确认兜底非空壳）。"""
    return _SELF_FIXTURES + _SELF_FIXTURES_D6


def self_test() -> int:
    """恒绿自证（防「守卫写成空壳」）：无 git 环境也能验证判据真的会拦、且豁免精确到位。

    与 tests/test_todo_claim_gate.py::test_guard_catches_* 同一形状，本处是脚本侧兜底
    （pre-commit 里脚本先于 pytest 跑，纯 .md 提交时 pytest 那面被跳过）。
    """
    failed = 0
    for desc, doc, staged, want_ok in _SELF_FIXTURES:
        ok, _msgs = check(doc.splitlines(), staged, doc)
        if ok != want_ok:
            print(f"[check_todo_claim] ❌ 自证失败：{desc}（期望放行={want_ok} 实际={ok}）")
            failed += 1
    for desc, head, staged_text, staged, want_ok in _SELF_FIXTURES_D6:
        ok, _msgs = check_row_deletion(head, staged_text, staged)
        if ok != want_ok:
            print(f"[check_todo_claim] ❌ 自证失败：{desc}（期望放行={want_ok} 实际={ok}）")
            failed += 1
    total = len(_SELF_FIXTURES) + len(_SELF_FIXTURES_D6)
    if failed:
        return 1
    print(f"[check_todo_claim] ✅ 自证通过（{total} 组正反例，含闭环声明与减行依据两条闸）")
    return 0


if __name__ == "__main__":
    if "--self-test" in sys.argv[1:]:
        sys.exit(self_test())
    sys.exit(main())
