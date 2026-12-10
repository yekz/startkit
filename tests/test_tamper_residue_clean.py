# -*- coding: utf-8 -*-
"""篡改残留金丝雀：篡改型测试崩溃/被中断后残留的「指名」守卫（2026-09-15，Q2 后续）。

背景：tests/ 下的篡改型测试（现 8 个，清单单源见 tests/conftest.py::TAMPERING_TEST_FILES
与 scripts/git-hooks/pytest_serial_files.txt）各自
try/finally 还原仓库文件；用例被 Ctrl-C / 超时杀死时 finally 不执行，残留会让**其它**
新鲜度闸确定性假红，而报错信息指向「SSOT 漂移 / 生成物不新鲜」—— 排查方向被误导。

conftest 的 `_arch07_snapshot_restore` 兜底在用例 **setup 时**快照，因此**无法自愈
「跑批前就已存在」的残留**（快照捕获到的就是污染态，teardown 把污染写回）。本守卫补
这一盲区，把「迷惑性假红」换成**指名 + 一行清理**。

门禁位序：pre-commit 把本守卫**前置到 SSOT／文档闸之前**（步骤 2.7）并跑两轮——残留会让
`tools/build_docs.py --compile` 起手就以「canon 漂移 / ValidationError」红，报错把人带去查
canon 本身；两轮都红才拦（单轮红判为并发会话的篡改窗瞬态）。

本文件**只读**：不写、不删任何仓库文件（零篡改面，故不在 TAMPERING_TEST_FILES 内）。

两类残留：
- Class-1 未跟踪探针：路径在任何时刻都不该存在 → 断言不存在。
- Class-2 已跟踪目标：篡改注入的是**合成探针串**（`__ghost__` / `probe-ssot-gd*` /
  `// 手改` / `test_zombie_coll` …），合法内容永不出现 → 断言不出现。

**有意不覆盖**（无法与合法编辑区分，见 docs/CHANGE_CHECKLIST-PITFALLS.md §7.7）：
- `canon.d/guards.yaml` 的 `max_undriven_handlers` 值篡改（test_coverage_family 的 ratchet 腿）
  —— 属**值替换**，与「合法收紧 ratchet」在文件系统上不可区分。
- `server/database/migrations/100_init_mysql_schema.ts` 的索引名替换（G-2④）
  —— 篡改后的名字是**合法形态**，未来正当改名会误报。
覆盖这两项需在 setup 时与 HEAD 比对，属受控层（tests/conftest.py）改动，待 owner 裁定。
"""
import os

from _arch_util import ROOT


def _read(rel):
    """读仓库内文件文本；不存在/不可读 → None（存在性由各自的新鲜度闸负责）。"""
    path = os.path.join(ROOT, rel)
    if not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return None


# ── Class-1：未跟踪探针（路径在任何时刻都不该存在） ─────────────────────────
CLASS1_UNTRACKED = [
    "_drift-自证.md",
    "_drift-版本自证-ghost.md",
    "_drift-版本自证-history.md",
    "_drift-code-自证.ts",

]
CLASS1_CLEANUP = "rm -f _drift-*"

# ── Class-2：已跟踪目标上的合成探针串（合法内容永不出现） ────────────────────
# (相对路径, 特征串, 残留会让哪个闸假红)
CLASS2_SIGNATURES = [
    ("canon.d/design.yaml", "probe-ssot-gd",
     "G-D5a canon 漂移扫描（test_design_canon）"),
    ("canon.d/data.coverage.yaml", "pages/__ghost__",
     "覆盖率新鲜度闸（test_coverage_family）"),
    (os.path.join("docs", "prd", "US-清单.md"), "手改：不应被接受",
     "US 清单新鲜度闸（test_us_list_fresh）"),
    (os.path.join("docs", "testing", "RBAC-矩阵总览.md"), "手改：不应被接受",
     "RBAC 矩阵新鲜度闸（test_rbac_matrix_fresh）"),
    (os.path.join("miniprogram", "pages", "splash", "splash.wxml"), "__ghost_handler__",
     "A 类 WXML handler 守卫（test_wxml_handlers）"),
    (os.path.join("miniprogram", "pages", "store", "join.wxml"), "__ghost_handler__",
     "A 类 WXML handler 守卫（test_wxml_handlers，fallback victim）"),
    (os.path.join("tests", "miniprogram", "page-driven-expense.test.js"), "test_zombie_coll",
     "S2 seed 契约守卫（test_seed_canon_contract）"),
    (os.path.join("tests", "miniprogram", "page-driven-expense.test.js"), "__seed_guard_probe",
     "S2 seed 契约守卫（test_seed_canon_contract）"),
    # G-2① 六个生成物新鲜度域（test_structural_governance）
    ("server/app/canon-enums.generated.ts", "// 手改", "G-2① 生成物新鲜度闸"),
    ("server/app/utils/canon-collections.generated.cjs", "// 手改", "G-2① 生成物新鲜度闸"),
    ("server/app/utils/canon-rbac.ts", "// 手改", "G-2① 生成物新鲜度闸"),
    ("miniprogram/utils/canon-error-codes.generated.ts", "// 手改", "G-2① 生成物新鲜度闸"),
    ("server/app/services/lib/canon-schema.generated.json", "// 手改", "G-2① 生成物新鲜度闸"),
    ("server/app/services/lib/canon-notify.generated.js", "// 手改", "G-2① 生成物新鲜度闸"),
]

_COMMON_HINT = (
    "这不是真缺陷（勿去查 canon 漂移 / 生成物回写），而是**上次篡改型测试被中断/杀死**、"
    "finally 未执行留下的残留。\n"
    "另：若此刻有**另一会话**正在跑 pytest，其篡改窗口内也可能被本守卫撞见，属并发抖动"
    "—— 同命令重跑一次即消（判据见 docs/CHANGE_CHECKLIST-PITFALLS.md §7.6）。"
)


def test_no_untracked_tamper_residue():
    """Class-1：仓库内不得残留未跟踪的篡改探针。"""
    found = [rel for rel in CLASS1_UNTRACKED if os.path.exists(os.path.join(ROOT, rel))]
    assert not found, (
        "检测到篡改残留（未跟踪探针，上次篡改型测试被中断）：\n  %s\n"
        "清理：\n  %s\n%s" % ("\n  ".join(found), CLASS1_CLEANUP, _COMMON_HINT)
    )


def test_no_tracked_tamper_residue():
    """Class-2：已跟踪的篡改目标不得残留合成探针串（残留 → 下游新鲜度闸假红）。"""
    hits = []
    for rel, sig, downstream in CLASS2_SIGNATURES:
        text = _read(rel)
        if text is not None and sig in text:
            hits.append("  %s  ← 含 %r（会让「%s」假红）" % (rel, sig, downstream))
    assert not hits, (
        "检测到篡改残留（已跟踪目标被注入合成探针串，上次篡改型测试被中断）：\n%s\n"
        "清理（任选其一）：\n"
        "  git checkout -- canon.d docs miniprogram server tests\n"
        "  # 或按报错文件单独还原\n%s" % ("\n".join(hits), _COMMON_HINT)
    )