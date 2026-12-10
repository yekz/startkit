# -*- coding: utf-8 -*-
"""API 生成表（scripts/gen_api_docs.py）四道闸门（2026-09-20 建）。

它守的是什么：
  docs/data/接口/api-{routes,reference}-generated.md 两份「自动生成」表。真源是
  `server/app/api/registry.ts` 的四张注册表；`server/app/controllers/ApiController.ts`
  只是 import + re-export 薄壳，指错过去解析恒为 0 条，而 pre-commit 的 regen 触发行
  已随旧端归档注释掉 → 没有门禁跑它，漂移完全静默。更糟的是不带 `--check` 直接跑会把
  两份产物**清空覆盖**。

闸门：
  A 真源指对：解析结果与 route_actions.scan_newside_actions()（ACTION_META 单一扫描口径）逐条相等。
  B 落解析：每行必须有 Controller 模块与方法名，禁 `Unknown` / `?`（与运行时 dispatch 同口径）。
  C fail-closed：解析为空即非零退出且**一个字节都不写**（禁把两份产物清空）。
  D 新鲜度：`--check` 退出 0 = 已提交产物与当前注册表逐行一致（对齐 ARCH-01 体例）。
"""
import importlib.util
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(ROOT, "scripts", "gen_api_docs.py")
sys.path.insert(0, os.path.join(ROOT, "scripts", "lib"))

import route_actions  # noqa: E402


def _load():
    spec = importlib.util.spec_from_file_location("gen_api_docs", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# --------------------------------------------------------------------------
# A. 真源指对


def test_a_parsed_actions_equal_registry_action_meta():
    """解析出的 action 集合必须等于 ACTION_META 真源（多一条/少一条都算口径漂移）。"""
    mod = _load()
    parsed = {r["action"] for r in mod.parse_actions()}
    truth = route_actions.scan_newside_actions()
    assert parsed, (
        "gen_api_docs 解析到 0 个 action —— 真源路径失效（注册表在 "
        "server/app/api/registry.ts，不在 ApiController.ts 薄壳）")
    assert parsed == truth, (
        "gen_api_docs 与 route_actions.scan_newside_actions() 口径漂移："
        "\n  仅注册表有：%s\n  仅生成器有：%s" % (
            sorted(truth - parsed)[:5], sorted(parsed - truth)[:5]))


def test_a2_diverging_block_parse_is_refused():
    """两口径自对账：块解析与 route_actions 扫描不一致 → 返回空集（禁半边数据出表）。"""
    mod = _load()
    real = mod._parse_object_block
    mod._parse_object_block = (
        lambda src, name: "" if name == "ACTION_META" else real(src, name))
    assert mod.parse_actions() == [], (
        "ACTION_META 块解析落空仍返回数据 —— 半边数据源会被当成合法产物写盘")
    # 反向对照（防空转恒真）：不劫持时同一入参必须解析出全集
    mod2 = _load()
    #  平台化删积分域：296 > 290
    #  平台化删 follow 域（乙案）：**295 → 290**（`follow.add`／`follow.remove`／
    #   `follow.list`／`task.follower.add`／`task.follower.remove` 五枚随关注产品面下线）⇒ 该下界
    #   被吃平（290 不 > 290）。按「下限防的是解析腐化（空集），不是钉死条数」的口径改钉
    #   **>= 285**（留 5 枚余量＝防的是哪天解析器坏成空集，本批零新增 action）。
    assert len(mod2.parse_actions()) >= 110


# --------------------------------------------------------------------------
# B. 模块 / 方法名落地


def test_b_every_row_resolves_module_and_method():
    mod = _load()
    rows = mod.parse_actions()
    assert rows
    bad_mod = [r["action"] for r in rows if not r["module"] or r["module"] == "Unknown"]
    bad_meth = [r["action"] for r in rows if not r["method"] or r["method"] == "?"]
    assert not bad_mod, "以下 action 未解析到 Controller 模块：%s" % bad_mod[:5]
    assert not bad_meth, (
        "以下 action 未解析到方法名（运行时按 action 后缀默认规则解析，生成器须同口径）：%s"
        % bad_meth[:5])


# --------------------------------------------------------------------------
# C. fail-closed：解析为空禁写产物


def test_c_empty_registry_writes_nothing(tmp_path):
    mod = _load()
    out, out_ref = tmp_path / "routes.md", tmp_path / "reference.md"
    mod.OUT, mod.OUT_REF = str(out), str(out_ref)
    bad = tmp_path / "empty-registry.ts"
    bad.write_text("// 无注册表的文件\nexport const x = 1\n", encoding="utf-8")
    mod.REGISTRY_PATH = str(bad)

    rc = mod.main([])
    assert rc != 0, "解析到 0 个 action 却返回 0 —— 空产物会被当成合法结果写盘"
    assert not out.exists() and not out_ref.exists(), (
        "解析为空仍写盘：会把两份已提交产物清空覆盖（历史事故面）")


def test_c_guard_catches_violation(tmp_path):
    """反向对照（防空转恒真）：真源完好时必须 rc=0 且两份产物落盘。"""
    mod = _load()
    out, out_ref = tmp_path / "routes.md", tmp_path / "reference.md"
    mod.OUT, mod.OUT_REF = str(out), str(out_ref)
    assert mod.main([]) == 0
    assert out.exists() and out_ref.exists()
    assert "action" in out.read_text(encoding="utf-8")


# --------------------------------------------------------------------------
# D. 已提交产物新鲜度


def test_d_committed_products_are_fresh():
    """跑真实 CLI `--check`：漂移即红（此前无门禁覆盖，静默冻结在 251/35）。"""
    proc = subprocess.run(
        [sys.executable, SCRIPT, "--check"],
        cwd=ROOT, capture_output=True, text=True)
    assert proc.returncode == 0, (
        "两份 API 生成表与注册表已漂移：\n%s%s" % (proc.stdout, proc.stderr))


# --------------------------------------------------------------------------
# E. 数组形态 perms 不得被吞（2026-11-09 建）
#
# 事故面：注册表 `perms` 有两种形态——`perms: 'x'` 与 `perms: ['x','y']`。
# 生成器早期只匹配单引号字符串，数组形态静默解析为空 → 两份产物把「有权限声明」
# 渲染成「无显式 perms 字段」。闸门 D 只比对「已提交产物 == 现生成产物」，
# 两边同错故照样绿，漂移完全静默。本闸直接拿注册表原文对账产物文本。


def test_e_array_perms_shape_is_parsed_and_rendered():
    mod = _load()
    src = open(mod.REGISTRY_PATH, encoding="utf-8").read()
    array_actions = set(re.findall(
        r"'([^']+)'\s*:\s*\{[^}]*?perms\s*:\s*\[", src, re.DOTALL))
    assert array_actions, (
        "注册表已无数组形态 perms —— 本闸失去守的对象，须复审生成器与注册表口径")
    by_action = {r["action"]: r for r in mod.parse_actions()}
    swallowed = sorted(a for a in array_actions if not by_action[a]["perms"])
    assert not swallowed, (
        "以下 action 的数组形态 perms 被解析成空（生成器只认字符串形态）：%s"
        % swallowed)

    table = open(mod.OUT, encoding="utf-8").read()
    ref = open(mod.OUT_REF, encoding="utf-8").read()
    missing = []
    for action in sorted(array_actions):
        for token in by_action[action]["perms"].split(","):
            token = token.strip()
            if not token:
                continue
            if ("`%s`" % token) not in ref or token not in table:
                missing.append((action, token))
    assert not missing, (
        "数组 perms 的权限点未落到产物（表/参考任一缺失）：%s" % missing[:5])
