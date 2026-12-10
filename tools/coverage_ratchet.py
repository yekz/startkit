#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""覆盖率 ratchet 闸（第 4 层守卫）——拦截「加功能但零测试」悄悄合入。

背景：fresh 守卫（gen_coverage_yaml --check / gen_coverage_matrix --check）只保证
「一致」（canon↔源码↔报告同步、防手改），不保证「充分」。开发者新增一个 WXML 事件
+ handler 或后端 action 但不写测试，重跑生成器后 canon 多一个源点、矩阵多一行 ✗，
却没有任何机制强制「必须配测试」——低覆盖可悄悄合入。

本闸钉住「覆盖欠账上限」（只减不增）：
  - 「欠账」= 源点总数 − 已覆盖数，是「我还没测到的东西」的绝对值。
  - 加源点 + 配测试 → 欠账不涨 → PASS；加源点 + 不配测试 → 欠账 +1 超上限 → FAIL。
  - 删源点 → 欠账自然下降 → PASS（删功能不需要测试）。
  - 补测 → 欠账下降 → 仍 <= 上限 → PASS（随后可按 --snapshot 下压上限，让 ratchet 真正收紧）。

基线存 guards.yaml 的 coverage.ratchet 段（SSOT，note 强制 + expires 到期 fail-closed）。
计算口径与 gen_coverage_matrix.compute_coverage() 共用，杜绝两套计算漂移。

用法：
  python tools/coverage_ratchet.py            # 校验，欠账未超上限 → 退出码 0
  python tools/coverage_ratchet.py --snapshot # 打印当前欠账与建议基线（补测下压/合法上调用）
"""
import os
import re
import sys
from collections import defaultdict
from datetime import date

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from canon_schema import load_guards, GuardsConfigError  # noqa: E402
import gen_coverage_matrix as g  # noqa: E402


# ratchet 上限键 → 欠账键（剥离 max_ 前缀）
MAX_KEYS = (
    "max_l1_unbooted_pages",
    "max_l2_backend_uncovered",
    "max_l2_frontend_uncovered",
    "max_l3_uncovered_flows",
    "max_undriven_handlers",
)

_DEBT_LABEL = {
    "l1_unbooted_pages": "L1 未 boot 页面数",
    "l2_backend_uncovered": "L2 后端未覆盖 action 数",
    "l2_frontend_uncovered": "L2 前端未驱动 action 数",
    "l3_uncovered_flows": "L3 未覆盖流程边数",
    "undriven_handlers": "未驱动 WXML handler 数",
}


def current_debt():
    """计算当前覆盖欠账（与 gen_coverage_matrix.compute_coverage 共用计算口径）。

    返回 { 'pages', 'actions', 'handlers', 'driven', 'undriven_handlers', 'flows',
            'debt': { 'l1_unbooted_pages', 'l2_backend_uncovered',
                      'l2_frontend_uncovered', 'undriven_handlers' } }
    """
    c = g.compute_coverage()
    boot_pages, call_actions, _onload = g._scan_test_coverage()
    features = c["features"]
    handlers = c["handlers"]
    flows = c["flows"]
    hscan = c["hscan"]
    driven_pairs = c["driven_pairs"]

    action_handlers = defaultdict(list)
    for h in handlers:
        for a in h["actions"]:
            action_handlers[(h["page"], a)].append(h["handler"])

    pages = {f["page"] for f in features}
    actions = [(f["page"], a) for f in features for a in f["actions"]]

    l1_unbooted = len(pages - boot_pages)
    l2b_uncovered = sum(1 for _, a in actions if a not in call_actions)
    l2f_uncovered = 0
    for pg, a in actions:
        hs = action_handlers.get((pg, a), [])
        if hs and not any((pg, h) in driven_pairs for h in hs):
            l2f_uncovered += 1

    return {
        "pages": len(pages),
        "actions": len(actions),
        "handlers": hscan["summary"]["handlers"],
        "driven": hscan["summary"]["driven"],
        "undriven_handlers": hscan["summary"]["undriven"],
        "flows": len(flows),
        "debt": {
            "l1_unbooted_pages": l1_unbooted,
            "l2_backend_uncovered": l2b_uncovered,
            "l2_frontend_uncovered": l2f_uncovered,
            "l3_uncovered_flows": c["totals"]["l3_flows_total"] - c["totals"]["l3_flows_covered"],
            "undriven_handlers": hscan["summary"]["undriven"],
        },
    }


def load_ratchet():
    """读取 guards.yaml coverage.ratchet 段，返回 dict(上限键 -> 非负整数)。

    治理：note 强制；expires 可选但存在时到期（今天 > expires）fail-closed。
    """
    raw = load_guards()
    node = raw.get("coverage", {}).get("ratchet")
    if node is None:
        raise GuardsConfigError("guards.yaml 缺 coverage.ratchet 基线（覆盖率 ratchet 闸）")
    if not isinstance(node, dict) or not node.get("note"):
        raise GuardsConfigError("guards.yaml coverage.ratchet 必须含 note（说明下界如何定）")

    exp = node.get("expires")
    if exp is not None:
        if not isinstance(exp, str) or not re.match(r"^\d{4}-\d{2}-\d{2}$", exp):
            raise GuardsConfigError(f"coverage.ratchet.expires 必须是 YYYY-MM-DD，当前 {exp!r}")
        if date.today() > date.fromisoformat(exp):
            today = date.today()
            raise GuardsConfigError(
                f"coverage.ratchet.expires={exp} 已到期（今天 {today}）。请重新审视覆盖率下界："
                f"补测后按 --snapshot 下压上限，或说明为何欠账仍需保留并续期。"
            )

    caps = {}
    for k in MAX_KEYS:
        v = node.get(k)
        if not isinstance(v, int) or isinstance(v, bool) or v < 0:
            raise GuardsConfigError(
                f"guards.yaml coverage.ratchet.{k} 必须是非负整数，当前 {v!r}"
            )
        caps[k] = v
    return caps


def _snapshot_text(cur, caps):
    debt = cur["debt"]
    lines = ["  ratchet:",
             '    note: "覆盖率欠账上限（只减不增）：加功能必须配测试，未覆盖/未驱动数不得突破上限。'
             '减少欠账=补测（期望）；增加欠账=加功能未配测试（拦截）。'
             '确需豁免时显式上调上限并附理由（人工承认欠账，可审计）"',
             '    expires: "2026-09-21"']
    for k in MAX_KEYS:
        dkey = k[4:]  # strip max_
        cur_v = debt[dkey]
        cap_v = caps.get(k, cur_v)
        flag = "  <-- 已超上限，需配测试或上调" if cur_v > cap_v else ""
        lines.append(f"    {k}: {cur_v}    # 当前欠账 {cur_v}（上限 {cap_v}）{flag}")
    return "\n".join(lines)


def main():
    caps = load_ratchet()
    cur = current_debt()
    debt = cur["debt"]

    if "--snapshot" in sys.argv:
        print("当前覆盖率快照：")
        print(f"  页面 {cur['pages']} / action {cur['actions']} / handler {cur['handlers']} "
              f"(驱动 {cur['driven']}) / flows {cur['flows']}")
        print("当前欠账（>= 上限者需审视）：")
        for k in MAX_KEYS:
            dkey = k[4:]
            print(f"  {_DEBT_LABEL[dkey]:24s} {debt[dkey]}  (上限 {caps[k]})")
        print("\n建议 guards.yaml 的 coverage 段：")
        print(_snapshot_text(cur, caps))
        return 0

    violations = []
    for k in MAX_KEYS:
        dkey = k[4:]
        if debt[dkey] > caps[k]:
            violations.append(
                f"{_DEBT_LABEL[dkey]}: 当前 {debt[dkey]} > 上限 {caps[k]}"
            )

    if violations:
        print("❌ 覆盖率 ratchet 被突破（究竟是欠账增加 = 加功能未配测试）：")
        for v in violations:
            print("  - " + v)
        print("\n处理：为新增源点补测试（推荐）；或确需豁免时上调 guards.yaml "
              "coverage.ratchet 的对应上限并附理由（人工承认欠账，可审计）。")
        return 1

    print("✅ 覆盖率 ratchet 通过：欠账未超上限")
    for k in MAX_KEYS:
        dkey = k[4:]
        print(f"  {_DEBT_LABEL[dkey]:24s} {debt[dkey]} <= 上限 {caps[k]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())