# -*- coding: utf-8 -*-
"""node 解释器接线守卫（2026-10-02 测试用例实现深度审计，老板裁 **R5 甲**）。

一句话：`$NODE_EXE` 必须由 pre-commit 导出、只由 `tests/_node_util.py` 读，且需要跑 node 的
守卫**不得用 skip 退让**——三条都是静态对账，另加一枚真差分证明 fail-closed 不是空话。

为什么需要这档（本轮实测的假绿形态）：6 枚守卫各写 `which("node") or os.environ.get("NODE_EXE")`，
而全仓零处给 `NODE_EXE` 赋值 ⇒ 兜底恒空；GUI 提交／cron 的精简 PATH 下 `which` 也落空，
6 处运行时探针集体 skip ⇒ 门禁「全部通过」＝「探针一行没跑」。上一行由 pre-commit 补 export 解决，
后一行由 `tests/_node_util.py::require_node` 改成红解决。本档钉的是**别让它退回原样**。
"""
import ast
import os
import re
import sys

import pytest

from _arch_util import ROOT, read_text
from _node_util import find_node, require_node

HOOK = os.path.join(ROOT, "scripts", "git-hooks", "pre-commit")
TESTS_DIR = os.path.join(ROOT, "tests")


def _pytest_files():
    return sorted(f for f in os.listdir(TESTS_DIR)
                  if f.startswith("test_") and f.endswith(".py"))


def test_hook_exports_node_exe_after_fail_check():
    """pre-commit 必须在「$NODE 为空即 exit 1」之后 export NODE_EXE="$NODE"（顺序错了＝导出空串）。"""
    src = read_text(HOOK)
    m = re.search(r'^\s*export NODE_EXE="\$NODE"\s*$', src, re.M)
    assert m, "pre-commit 未导出 NODE_EXE ⇒ 6 枚守卫的 node 兜底重新变回死代码"
    fail = src.find('if [ -z "$NODE" ]; then')
    assert 0 <= fail < m.start(), "export NODE_EXE 写在 node 空判之前（node 缺失时会导出空串，探针集体假跑）"


def _reads_node_exe_literal(text):
    """AST 判定「代码里真的把 NODE_EXE 当环境变量读」——文档/正则字面量不算（避免自指误伤）。"""
    tree = ast.parse(text)
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) \
                and node.func.attr == "get" and node.args \
                and isinstance(node.args[0], ast.Constant) and node.args[0].value == "NODE_EXE":
            return True
        if isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Constant) \
                and node.slice.value == "NODE_EXE":
            return True
    return False


def test_node_exe_reader_is_single_source():
    """`NODE_EXE` 只能被 tests/_node_util.py 读；守卫侧再抄一遍＝第二口径，会漂。"""
    offenders = [name for name in _pytest_files()
                 if _reads_node_exe_literal(read_text(os.path.join(TESTS_DIR, name)))]
    assert not offenders, "守卫里直读 NODE_EXE（应改走 _node_util.require_node）：%s" % offenders


def _interpreter_skip_calls(text):
    """AST 找出「因为取不到 node 解释器而 skip」的真调用（文档字符串里的同形句不算）。

    口径边界（如实登记）：只盯**解释器缺失**这一类退让。`server/node_modules 缺失` 那类
    skip 属「依赖没 bootstrap」，形状相同但本轮 R5 甲未裁它，已作为疑点记进审计档 §10。
    """
    tree = ast.parse(text)
    hits = []
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and node.func.attr == "skip"
                and isinstance(node.func.value, ast.Name) and node.func.value.id == "pytest"):
            continue
        if not node.args or not isinstance(node.args[0], ast.Constant):
            continue
        msg = str(node.args[0].value)
        if re.search(r"node 不可用|node 缺失|未找到 node|找不到 node", msg, re.I):
            hits.append(msg)
    return hits


def test_no_skip_fallback_for_node_probes():
    """需要 node 的守卫不得因取不到解释器而 `pytest.skip`——退让派＝假绿的入口。"""
    offenders = ["%s: %s" % (name, _interpreter_skip_calls(read_text(os.path.join(TESTS_DIR, name))))
                 for name in _pytest_files()]
    offenders = [o for o in offenders if not o.endswith(": []")]
    assert not offenders, "仍在 node 解释器缺失时静默 skip（必须红）：%s" % offenders


def test_require_node_fails_loud_without_interpreter(monkeypatch):
    """真差分：PATH 清空且无 NODE_EXE ⇒ require_node 抛（不是返回 None 让调用方各凭自觉）。"""
    monkeypatch.setenv("PATH", "")
    monkeypatch.delenv("NODE_EXE", raising=False)
    assert find_node() is None, "PATH 已空仍能定位 node——find_node 口径漏了别的来源"
    with pytest.raises(AssertionError) as ei:
        require_node("差分探针")
    msg = str(ei.value)
    assert "差分探针" in msg and "NODE_EXE" in msg, "失败消息没点名探针、也没给出路：%s" % msg


def test_require_node_prefers_path_then_falls_back_to_hook(monkeypatch):
    """真差分：PATH 有 node 时用它；PATH 空而 NODE_EXE 有值时走 hook 兜底（＝本轮复活的半句）。"""
    real = find_node()
    assert real, "测试前提：本机应能定位 node（否则本档失去对象）"
    monkeypatch.setenv("PATH", "")
    monkeypatch.setenv("NODE_EXE", real)
    assert require_node("兜底差分") == real, "NODE_EXE 兜底没生效——hook 那行 export 等于白加"
