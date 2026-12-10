#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""R2 联动守卫：改测试必须同步用户故事落点（canon.d/data.us.yaml::test_loc）。

触发面（EXPECTED_TEST_PATTERN 为显式常量，改动须同步 docs/checklist/07-testing.md 的 R2 条目）：
    - `tests/**/*.test.js`                       （node:test 实测文件）
    - `tests/miniprogram/page-driven-helpers.js` （测试体系共享设施）
    - `admin-web/tests/**/*.test.js`             （历史触发面保留）
不触发：tests/helpers/**、tests/miniprogram/_shims/**、*.py / *.md 等非测试文件。

号位防撞的第二道（原 R3 条目注册表）已退役：US 编号唯一性改由
tools/canon_schema.py::Data._us_ids_unique 在 canon 校验面执法（validate_canon.py 与
canon_orchestrator 的 validate 步同时拦住撞号），故本脚本不再读文档分配号位。

用法：
    python scripts/check_e2e_mapping_sync.py           # exit 0 = 通过；exit 1 = fail-closed
    STAGED_FILES="a b c" python scripts/check_e2e_mapping_sync.py   # 注入 staged 列表（测试用）
"""
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 方案 §2.3 显式常量：测试触发面（改动须同步 docs/方案/-SSOT一致性守卫.md）
# ：docs/archive/** 为归档冻结区，显式排除（归档测试不再触发 R2 联动）
EXPECTED_TEST_PATTERN = re.compile(
    r"(^|/)(tests|admin-web/tests)/.*\.test\.js$|(^|/)tests/miniprogram/page-driven-helpers\.js$"
)

# 归档区显式排除：docs/archive/**（admin-web/tests 归档于此）
ARCHIVE_PREFIX = "docs/archive/"

# 改测试必须同步的用户故事落点事实源（人读视图 docs/prd/US-清单.md 由 gen_us_list.py 渲染，禁手改）
SYNC_TARGET = "canon.d/data.us.yaml"

# 供测试注入 staged 列表的环境变量（避免依赖真实 git 状态）
_STAGED_ENV = "STAGED_FILES"

def _staged_files():
    """读取 staged 变更集：优先 STAGED_FILES 环境注入（测试用），否则跑 git diff --cached。

    返回 (files, error)：files 为相对仓库根路径列表；git 不可用时 error 非空（fail-closed）。
    """
    injected = os.environ.get(_STAGED_ENV, "").strip()
    if injected:
        return [f for f in injected.split() if f], ""
    try:
        # -c core.quotePath=false：非 ASCII 路径默认会被 git 转义成 `"..."八进制` 形式，
        # 与 staged 集里的字面路径对不上（联动判定会恒误拦），故显式关闭转义。
        out = subprocess.run(
            ["git", "-c", "core.quotePath=false", "diff", "--cached", "--name-only"],
            cwd=ROOT, capture_output=True, text=True, timeout=30,
            encoding="utf-8", errors="replace",
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return [], f"读取 git staged 列表失败（fail-closed）：{exc}"
    if out.returncode != 0:
        return [], f"git diff --cached 非零退出（fail-closed）：{out.stderr.strip()}"
    return [ln.strip() for ln in out.stdout.splitlines() if ln.strip()], ""


def check(files):
    """R2 联动判定（纯逻辑，供 pytest 直接调用）。

    Args:
        files: 本次 staged 相对路径列表。

    Returns:
        (ok, violations)：ok=False 时 violations 为人类可读的违规说明列表。
    """
    staged = set(files)
    # 归档区（docs/archive/**）不触发 R2：历史冻结，无活跃测试语义
    touched_tests = [f for f in files
                     if not f.startswith(ARCHIVE_PREFIX) and EXPECTED_TEST_PATTERN.search(f)]
    if not touched_tests:
        return True, []
    if SYNC_TARGET not in staged:
        return False, [
            "改测试必须同步用户故事落点（R2 联动）：",
            "  本次触碰测试文件（触发面 *.test.js / page-driven-helpers.js）：",
        ] + ["    - %s" % f for f in sorted(touched_tests)] + [
            "  但 staged 变更集缺少：%s" % SYNC_TARGET,
            "  请把新增/改名的用例落点登记进 canon.d/data.us.yaml 对应 US 的 test_loc，再重新 stage。",
        ]
    return True, []


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    files, err = _staged_files()
    if err:
        print(err, file=sys.stderr)
        return 1
    ok, violations = check(files)
    if not ok:
        print("\n".join(violations), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())