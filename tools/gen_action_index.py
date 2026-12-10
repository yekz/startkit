#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""action 权威覆盖索引生成器（ARCH-01，2026-08-26 建）。

解决「无法从文件名判断某 action 的权威覆盖在哪」：扫描 server/app/api/registry.ts 的
ACTION_META 注册表（经 scripts/lib/route_actions.py 声明式扫描，与运行时 dispatch 同口径）
+ tests/miniprogram/coverage-*.test.js + page-driven/us-e2e 家族，输出
docs/testing/action-权威覆盖索引.md（人读视图，供守卫校验与人工排查）。

口径与 ARCH-16 守卫 / gen_dedup_matrix.py 同源：注释剥离 + call/route/runOps 精确 token；
action 注册集合与 A7/ARCH-16/19/gen_api_docs 共用 scripts/lib/route_actions.py（单一扫描实现）。
"""
import os
import re
import sys
from collections import defaultdict

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))
sys.path.insert(0, os.path.join(ROOT, "scripts", "lib"))
import gen_coverage_matrix as g  # noqa: E402
import gen_dedup_matrix as dm  # noqa: E402
from route_actions import scan_registered_actions_union  # noqa: E402

OUT = os.path.join(ROOT, "docs", "testing", "action-权威覆盖索引.md")

ACTION_RE = re.compile(r"\b(?:call|route|runOps)\(\s*['\"]([a-zA-Z][a-zA-Z0-9_.]*)['\"]")


def registered_actions():
    """（T7 修复，2026-08-27）routes 声明式 action 全集（与 index.js 自动发现同口径）。

    （2026-09-01 迁移期修订）口径由纯旧侧升级为「旧侧 routes ∪ 新侧 ACTION_META」并集：
    新后端已是生产真相（api 反代 AdonisJS），只注册在新侧的 action 不应被判「⚠️ 未注册」。
    与 ARCH-16 守卫同口径（共用 route_actions.scan_registered_actions_union）。
    """
    return scan_registered_actions_union()


def expected_unregistered_actions():
    """刻意未注册的 action（单一事实源：canon.d/guards.yaml）。

    安全入口移除类需求（如 admin.login 直登已废弃）会被测试刻意调用以断言 404，
    它们出现在覆盖索引里但本就不该注册——标注须与「漏注册」区分开，否则
    ARCH-01 会把合法的负例当手改残留。
    """
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from canon_schema import load_guards
    node = ((load_guards().get("expected_unregistered_actions") or {}).get("actions") or {})
    return set(node.get("values") or [])


def scan_test_files():
    """{action: {file: count}} 覆盖全部 tests/miniprogram/*.test.js（含 page-driven/us-e2e）。"""
    action_files = defaultdict(lambda: defaultdict(int))
    for fn in sorted(os.listdir(dm.COVERAGE_DIR)):
        if not fn.endswith(".test.js"):
            continue
        text = g._strip_comments(open(os.path.join(dm.COVERAGE_DIR, fn), encoding="utf-8").read())
        for a in ACTION_RE.findall(text):
            action_files[a][fn] += 1
    return action_files


def render():
    entries = {e["key"]: e for e in (dm.load_yaml() or {}).get("dedup", {}).get("entries") or []}
    action_files = scan_test_files()
    registered = registered_actions()
    expected_unregistered = expected_unregistered_actions()
    lines = ["# action 权威覆盖索引（ARCH-01，机器生成 · 禁手改）", "",
             "> 由 `python tools/gen_action_index.py` 生成；authority = 去重矩阵契约权威文件。",
             "> 口径＝只量小程序轨（`tests/miniprogram/*.test.js`）的 action 调用面；Japa 轨（`server/tests/*.spec.ts`）位点见 `docs/testing/跨轨双钉对账单.md`。", "",
             "| action | 权威契约文件 | 全部覆盖文件（契约/page-driven/us-e2e） | 注册状态 |", "|---|---|---|---|"]
    for action in sorted(action_files):
        e = entries.get(action) or {}
        authority = e.get("contract", "—")
        files = ", ".join("%s(%d)" % (f, n) for f, n in sorted(action_files[action].items()))
        if action in registered:
            reg = "✅"
        elif action in expected_unregistered:
            # 负例：本就应未注册，测试刻意 call 以断言 404（guards.yaml 登记）
            reg = "✅ 刻意未注册（负例 404）"
        else:
            reg = "⚠️ 未注册"
        lines.append("| %s | %s | %s | %s |" % (action, authority, files, reg))
    # 已注册但测试零 call（ARCH-19 未覆盖清单同源）
    uncalled = sorted(registered - set(action_files))
    lines += ["", "## 已注册但测试零 call（未覆盖，见 ARCH-19 node_ratchet 基线）", ""]
    for a in uncalled:
        lines.append("- %s" % a)
    return "\n".join(lines) + "\n"


def main():
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(render())
    print("已生成 %s" % OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
