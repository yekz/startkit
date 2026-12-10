#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""gitignored 脚手架指针闸（D7，独立脚本，纯 stdlib）。

判什么：指引／台账／行动面文档的正文里，出现 `scripts/tmp/<某工件>`（或
`server/scripts/tmp/<某工件>`）这类**指向不入库产物**的具体路径 → 判红。

为什么需要（本表治理族条目 ⑤ 号子项，2026-09-24 实证）：
  坑档 §7.2 曾把「锚点脚本范式」写成 `scripts/tmp/shoumian_*.py`，而 `scripts/tmp/` 按
  铁律 3.3 正是 gitignored 的一次性产物目录——换机／新 worktree 克隆后指针必落空，下一个
  会话照提示找不到东西，只能自行另发明一套（与同日 D4 修的「已修未删」同构：那次是状态
  漂移，这次是**指引指向不存在的东西**）。当时的处置只有「就地改写那一条」，无任何机器闸
  防复发：`scripts/docs_lint.py` 的死链检查显式放行仓库代码／产物目录（存在性不归文档
  一致性管），`scripts/check_test_citation_liveness.py` 只扫测试用例引用面。本闸补这层。

三条口径（收窄误伤面，但不放宽成永真）：
  ① 扫描面＝**指引面**显式清单（手册／联动清单／坑档／待办表／E2E 映射／ops 板块）。
     `docs/方案/*`、`docs/system/archive/*`、`docs/system/待办取证.md` 是**历史叙述面**——
     那里的脚本名是当时的实采记录（2026-09-24 收面批口径：原文逐字留档），圈进来会让
     日常文档提交集体连坐（实测全仓 docs/ 一级二级命中 90+ 处，绝大多数属叙述面）。
  ② 只判**带文件名的工件路径**：裸目录（「临时产物进 `scripts/tmp/`」）是铁律 3.3 的正文本身。
  ③ 同行自述其不可得（含 gitignored／脚手架／死链／禁／勿／不得）即豁免：这类行在**讲这条
     规则本身**；没有该豁免，本条缺陷描述自己会红（本表 ⑤ 号子项即此形状）。

修法二选一（判据故意不含「补个词就过」的第三条路，见 tests/test_scratch_pointer_gate.py）：
  · 工件仍有复用价值 → 真入库（移到 `scripts/` 可跟踪位置并改指针）；
  · 确为一次性产物 → 把结论写进正文、指针降级为「（gitignored 一次性产物，仓库内不可得）」
    或直接删掉路径，让下一个会话不必去找。

用法：
  python3 scripts/check_scratch_pointer.py                 # 扫指引面清单
  python3 scripts/check_scratch_pointer.py --files a.md .. # 只扫指定文件（docs_lint 同口径）
  python3 scripts/check_scratch_pointer.py --self-test     # 恒绿自证（防空壳）

退出码：0=干净  1=有违规  2=运行时错误
"""
from __future__ import annotations

import fnmatch
import glob
import os
import re
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 指向 gitignored 草稿区的具体工件（含通配名，如 shoumian_*.py）
SCRATCH_PTR = re.compile(
    r"(?:server/)?scripts/tmp/[^\s`）)，。、；\"']*\.[A-Za-z][A-Za-z0-9]{0,5}"
)
# 收窄③：同行自述不可得／在讲规则本身 → 不判
EXEMPT_WORDS = ("gitignored", "脚手架", "死链", "禁", "勿", "不得")

# 收窄①：指引面清单（改这里等于改执法面，须同批更新 tests/test_scratch_pointer_gate.py）
SCAN_FILES = (
    "docs/system/工程纪律手册.md",
    "docs/CHANGE_CHECKLIST.md",
    "docs/CHANGE_CHECKLIST-PITFALLS.md",
    "docs/system/待办.md",
    "docs/testing/E2E-用户故事映射.md",
)
SCAN_GLOBS = ("docs/ops/*.md",)


def find_scratch_pointers(text: str) -> list[tuple[int, str]]:
    """正文里未豁免的 gitignored 工件指针 → (行号, 路径)。"""
    hits: list[tuple[int, str]] = []
    for ln, line in enumerate(text.splitlines(), start=1):
        if any(w in line for w in EXEMPT_WORDS):
            continue
        for m in SCRATCH_PTR.finditer(line):
            hits.append((ln, m.group(0)))
    return hits


def is_scanned(rel_path: str) -> bool:
    """该仓库相对路径是否在本闸执法面内（docs_lint 接线用同一把尺，禁两处各写清单）。"""
    p = rel_path.replace(os.sep, "/")
    if p in SCAN_FILES:
        return True
    return any(fnmatch.fnmatch(p, g) for g in SCAN_GLOBS)


def iter_targets(root: str | None = None) -> list[str]:
    """执法面清单里**真实存在**的文件（清单点名不存在的文件由测试判红，防面塌成空集）。"""
    base = root or REPO_ROOT
    out: list[str] = []
    for rel in list(SCAN_FILES) + [
        os.path.relpath(m, base).replace(os.sep, "/")
        for g in SCAN_GLOBS
        for m in glob.glob(os.path.join(base, g))
    ]:
        if os.path.isfile(os.path.join(base, rel)) and rel not in out:
            out.append(rel)
    return out


def scan_repo(root: str | None = None) -> list[tuple[str, int, str]]:
    """全量对账 → (相对路径, 行号, 指针)。"""
    base = root or REPO_ROOT
    drift: list[tuple[str, int, str]] = []
    for rel in iter_targets(base):
        with open(os.path.join(base, rel), encoding="utf-8") as f:
            drift.extend((rel, ln, p) for ln, p in find_scratch_pointers(f.read()))
    return drift


_SELF_FIXTURES = (
    # (说明, 正文, 期望命中)
    ("指引行给下一个会话一个草稿区工件 → 命中", "复跑范式见 `scripts/tmp/anchor.py`。\n", True),
    ("裸目录叙述（铁律 3.3 本身）→ 不判", "临时产物放 `scripts/tmp/`，用后即删。\n", False),
    ("同行自述 gitignored → 豁免", "见 `scripts/tmp/x.py`（gitignored 一次性产物）。\n", False),
    ("server 前缀同判（worktree 内相对写法）", "重跑 server/scripts/tmp/probe.sh 即可。\n", True),
    ("围栏外的散文同样判（指引面不限表格）", "要复跑就执行 scripts/tmp/replay.py。\n", True),
)


def self_test_fixtures():
    return _SELF_FIXTURES


def self_test() -> int:
    failed = 0
    for desc, text, want in _SELF_FIXTURES:
        got = bool(find_scratch_pointers(text))
        if got != want:
            print(f"[check_scratch_pointer] ❌ 自证失败：{desc}（期望命中={want} 实际={got}）")
            failed += 1
    if failed:
        return 1
    print(f"[check_scratch_pointer] ✅ 自证通过（{len(_SELF_FIXTURES)} 组正反例）")
    return 0


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return self_test()
    if "--files" in argv:
        targets = [a for a in argv[argv.index("--files") + 1:] if not a.startswith("-")]
        drift = []
        for rel in targets:
            path = rel if os.path.isabs(rel) else os.path.join(REPO_ROOT, rel)
            if not os.path.isfile(path):
                print(f"[check_scratch_pointer] ❌ 文件不存在：{rel}")
                return 2
            with open(path, encoding="utf-8") as f:
                key = os.path.relpath(path, REPO_ROOT).replace(os.sep, "/")
                drift.extend((key, ln, p) for ln, p in find_scratch_pointers(f.read()))
    else:
        drift = scan_repo()
    if not drift:
        print(f"[check_scratch_pointer] ✅ 指引面零 gitignored 死指针（扫 {len(iter_targets())} 份）")
        return 0
    print(f"[check_scratch_pointer] ❌ 指引面有 {len(drift)} 处指向 gitignored 草稿区的工件路径（D7）：")
    for rel, ln, ptr in drift[:10]:
        print(f"  {rel}:{ln} :: {ptr}")
    print("处理：工件仍有复用价值就把它**入库**（移到 scripts/ 可跟踪处并改指针）；确为一次性产物"
          "就把结论写进正文、删掉或降级该指针（注明 gitignored 不可得）。新 worktree／换机克隆后"
          " scripts/tmp/ 是空的，照指针找不到东西。")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
