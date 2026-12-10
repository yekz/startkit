# -*- coding: utf-8 -*-
"""ARCH-09 渲染依赖守卫（tests/test_render_dependency_guard.py，2026-08-26 建）。

背景（审计 §2.5 ARCH-09）：`page-driven-helpers.js` 顶层 `compile()`（tsc 编译整个小程序）
拖累 43 个文件入编译——任一无关页面 .ts 编译错即全家族集体红。重构后：
  - stest 移入 harness（无编译）；pdh 删顶层 compile()，runSpec 在 loadPage 前 ensureCompiled()；
  - 纯后端契约文件（call 直连、无页面渲染）**零编译**；
  - 编译只发生在渲染入口：pdh runOps→loadPage、flow-runner runFlow→loadPage、simulate-harness renderPage。

本守卫把「契约文件 = 零编译」固化为不变量：
  - 契约清单（CONTRACT_FILES）：零编译文件，任一出现编译/渲染触发器 → FAIL；
  - 触发器 = compile() 调用 / loadPage / renderPage / runFlow / runPageFlow / runOps /
    import 渲染入口模块（flow-runner / page-e2e-runner / simulate-harness）；
  - 注释先剥离（复用 gen_coverage_matrix._strip_comments），防注释里的 compile() 冒充。
守卫的守卫：临时给契约文件喂 compile() 样本必须被拦下（防空壳）。
"""
import os
import re
import sys

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
import gen_coverage_matrix as g  # noqa: E402

SCAN_ROOT = os.path.join(ROOT, "tests", "miniprogram")

# 零编译契约文件清单（ARCH-09 判定，实测冷 .build 零编译通过）：
# 注：component-behavior 依赖 .build 编译产物（loadComponent 读 BUILD），故**不**在清单内（误判修正）。
#   leave／expense／wifi／approval 七档在册项 + schedule-flow 未在册）：宿主档不在了，
#   留在清单里就是死账。清单只收**存活**的契约档。
CONTRACT_FILES = [
    "coverage-task.test.js",
    "coverage-ai.test.js", "coverage-admin.test.js", "coverage-role.test.js",
    "coverage-auth.test.js",
    "ai-global.test.js", "domains.test.js",
    ]

# 渲染/编译触发器（契约文件出现任一即违规）
_RENDER_TRIGGER_RE = re.compile(
    r"compile\(\)"
    r"|loadPage\("
    r"|renderPage\("
    r"|runFlow\("
    r"|runPageFlow\("
    r"|runOps\("
    r"|require\(['\"]\.\/flow-runner"
    r"|require\(['\"]\.\/page-e2e-runner"
    r"|require\(['\"]\.\/simulate-harness"
)


def _scan_violations(root=None):
    """返回 [(file, lineno, snippet)] 违规清单（空 = 通过）。"""
    base = root or SCAN_ROOT
    out = []
    for rel in CONTRACT_FILES:
        p = os.path.join(base, rel)
        if not os.path.isfile(p):
            continue  # 清单内文件缺失由存在性用例兜底
        clean = g._strip_comments(read_text(p))
        for i, line in enumerate(clean.splitlines(), start=1):
            if _RENDER_TRIGGER_RE.search(line):
                out.append((rel, i, line.strip()))
    return out


def test_contract_files_have_no_render_triggers():
    """ARCH-09：契约文件零编译（不得出现 compile/loadPage/renderPage/runFlow/runOps 或 import 渲染入口）。"""
    violations = _scan_violations()
    assert not violations, (
        "ARCH-09 失守：以下契约文件出现编译/渲染触发器（应保持零编译）：\n%s\n"
        "处理：契约测试只应 call 直连后端；若确实需要渲染，移出 CONTRACT_FILES 清单并评估归类。"
        % "\n".join("  %s:%d %s" % v for v in violations)
    )


def test_contract_files_list_complete():
    """守卫的守卫①：清单完整性——每个契约文件真实存在且已被 fixture/行为验证（防清单漂移）。"""
    for rel in CONTRACT_FILES:
        assert os.path.isfile(os.path.join(SCAN_ROOT, rel)), "契约清单文件缺失: %s" % rel
    # 防清单悄悄缩水（移除文件=放行回编译）：
    #   地板随现查下压，判据形状（下限护栏）不变。
    assert len(CONTRACT_FILES) >= 7, "契约清单低于现查下限 7 —— 疑似清单被缩减"


def test_guard_catches_compile_in_contract(tmp_path):
    """守卫的守卫②：给契约文件喂 compile() 样本必须被拦下（防空壳）。"""
    d = tmp_path  # root 即 miniprogram 目录约定（见 _scan_violations(root=...)）
    (d / "coverage-task.test.js").write_text(
        "const { compile } = require('./harness');\ncompile();\nconst r = await call('item.list', {});\n",
        encoding="utf-8",
    )
    violations = _scan_violations(root=str(tmp_path))
    assert any("compile()" in v[2] for v in violations), "守卫未能识别契约文件里的 compile() —— 守卫是空壳"


def test_guard_ignores_render_files(tmp_path):
    """守卫的守卫③：渲染文件（page-driven-*）不在契约清单，不受本守卫约束。"""
    (tmp_path / "page-driven-team.test.js").write_text(
        "compile();\nconst page = loadPage('pages/team/index');\n",
        encoding="utf-8",
    )
    violations = _scan_violations(root=str(tmp_path))
    assert not violations, "渲染文件不应被契约守卫拦下: %s" % (violations,)


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
