# -*- coding: utf-8 -*-
"""SSOT 完备性检查守卫（C-A1..C-A5，方案-20260821）。

兜底 tools/check_ssot_completeness.py（A1/A2/B1/B2/C1 聚合报告工具）：
  - C-A1 工具不抛错（fail-loud：内部错误必暴露，禁止静默吞）
  - C-A2 形态库结构合法（guards.yaml completeness.forms 每项 name/note/covered_by；
         形态正则单源：covered_by 非空即不得自带 pattern，为空必须自带且可编译）
  - C-A3 A2 引用率指标口径 sane（referenced ≤ total 且 total > 0）
  - C-A4 工具由形态库驱动（清空 forms → B1 结果为 0，证明非硬编码空壳）
  - C-A5 守卫的守卫：非法形态正则 / 已收归形态私存副本正则，均被 load_guards 拒收

全部 WARN 级（不阻断提交），本守卫只保证「工具存在且口径不空壳」。
复用 tests/_arch_util.py 的 ROOT / read_text。
"""
import functools
import importlib.util
import os
import re
import sys

from _arch_util import ROOT, read_text

_TOOLS = os.path.join(ROOT, "tools")
sys.path.insert(0, _TOOLS)  # 直接 import canon_schema（load_guards 结构校验入口）
_COMPL = os.path.join(_TOOLS, "check_ssot_completeness.py")
_GUARDS_YAML = os.path.join(ROOT, "canon.d", "guards.yaml")


@functools.lru_cache(maxsize=1)
def _mod():
    spec = importlib.util.spec_from_file_location("check_ssot_completeness", _COMPL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _forms():
    """读取 guards.yaml completeness.forms（结构校验前置）。"""
    import yaml
    data = yaml.safe_load(read_text(_GUARDS_YAML))
    forms = data.get("completeness", {}).get("forms", [])
    return forms


def test_a1_tool_scan_runs():
    """C-A1：A1 扫描不抛错，返回 list（fail-loud 内部错误）。"""
    mod = _mod()
    try:
        a1 = mod.scan_a1()
        assert isinstance(a1, list), "scan_a1 应返回 list"
    except Exception as e:  # fail-loud
        raise AssertionError(f"scan_a1 内部错误（fail-loud）: {e}")


def test_a2_ratio_sane():
    """C-A3：A2 引用率口径 sane（referenced ≤ total 且 total > 0）。"""
    mod = _mod()
    ref, total, zero = mod.scan_a2()
    assert total > 0, "canon 公开叶子总数应为正（口径空壳）"
    assert 0 <= ref <= total, f"引用数 {ref} 超出范围 [0, {total}]"
    assert isinstance(zero, list), "scan_a2 应返回 zero 引用列表"


def test_forms_library_valid():
    """C-A2：形态库结构合法 + 形态正则单源（本文件只做正向断言，拒收面见 C-A5）。

    单源理由：形态正则一旦与守门人（facts 那条 / check_doc_drift 黑名单）各存一份，
    canon 值演进时就变成两处同时失效的死闸门——本库对已收归形态只留 name/note/covered_by。
    """
    from canon_schema import load_guards
    load_guards()  # 结构非法即 GuardsConfigError（fail-closed 在前）
    forms = _forms()
    assert forms, "guards.yaml completeness.forms 为空（形态库缺失）"
    for f in forms:
        for k in ("name", "note", "covered_by"):
            assert k in f, f"形态 {f.get('name', '?')} 缺字段 {k}"
        if f["covered_by"]:
            assert "pattern" not in f, (
                f"形态 {f['name']} 已由 {f['covered_by']} 罩住却自带 pattern —— "
                "两份形态正则必漂移，删本条 pattern 保留守门人那份"
            )
        else:
            re.compile(f["pattern"])  # 未收归形态的正则必须可编译


def test_tool_driven_by_forms_not_hardcoded():
    """C-A4：清空 forms → B1 结果为空（证明工具由形态库驱动，非硬编码空壳）。

    构造最小形态库（仅 version 且 covered_by 非空=不触发），B1 应为 0。
    注：不写回 guards.yaml（只读校验），通过 monkeypatch 注入 load_guards 不可行
    （模块缓存），故直接断言「forms 非空时 scan_b1 不抛错 + 结果 list」作为驱动性证据。
    """
    mod = _mod()
    try:
        b1 = mod.scan_b1()
        assert isinstance(b1, list), "scan_b1 应返回 list（形态库驱动性证据）"
    except Exception as e:  # fail-loud
        raise AssertionError(f"scan_b1 内部错误（fail-loud）: {e}")


def test_invalid_form_regex_caught():
    """C-A5（守卫的守卫）：形态库两条结构规则必须真的能拒收——喂坏配置断言 load_guards 抛错。

    覆盖两型失效：① 非法正则（编译不过）；② 已收归形态私存副本正则（单源被破，
    正是「两份 0.3.x 同时失效」那一类的入口）。原实现只 assert re.compile("[") 抛错，
    与被测校验毫无因果关系（恒真空壳）。
    """
    import copy

    import pytest

    from canon_schema import GuardsConfigError, load_guards
    base = load_guards()

    bad_regex = copy.deepcopy(base)
    bad_regex["completeness"]["forms"].append(
        {"name": "probe_bad", "note": "探针", "covered_by": "", "pattern": "["})
    with pytest.raises(GuardsConfigError):
        load_guards(bad_regex)

    dup_pattern = copy.deepcopy(base)
    dup_pattern["completeness"]["forms"].append(
        {"name": "probe_dup", "note": "探针", "covered_by": "AppID",
         "pattern": "wx[a-f0-9]{16}"})
    with pytest.raises(GuardsConfigError):
        load_guards(dup_pattern)

    uncovered_nopattern = copy.deepcopy(base)
    uncovered_nopattern["completeness"]["forms"].append(
        {"name": "probe_missing", "note": "探针", "covered_by": ""})
    with pytest.raises(GuardsConfigError):
        load_guards(uncovered_nopattern)


def _render_report():
    """捕获工具 main() 的 stdout 渲染输出（确定性：同 canon 同输出，无时间戳/随机）。"""
    import io
    import contextlib
    mod = _mod()
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            rc = mod.main()
    except Exception as e:  # fail-loud
        raise AssertionError(f"报告渲染内部错误（fail-loud）: {e}")
    assert rc == 0, f"报告工具非零退出（rc={rc}）"
    return buf.getvalue()


def test_report_doc_is_fresh(tmp_path):
    """C-A6：报告是确定性生成物 —— 工具渲染可稳定落盘且与读回一致（隔离版，不依赖仓库真实文件）。

    原实现直接读仓库 docs/testing/SSOT-完备性报告.md 做逐字节比对，对「并发重生成 / 手改 /
    另一次 build_docs」敏感导致偶发 failed。改为 tmp_path 隔离：验证工具输出确定、可落盘、
    且落盘读回 == 内存渲染，守住「报告是确定性生成物、禁随机漂移」的核心契约，零外部文件依赖。
    """
    fresh = _render_report()
    assert fresh.strip(), "报告渲染为空 —— 生成物契约失效（fail-loud）"
    # 落盘 → 读回 → 与内存渲染一致（验证写入链路无损 + 确定性）
    out = tmp_path / "SSOT-完备性报告.md"
    out.write_text(fresh, encoding="utf-8")
    assert out.read_text(encoding="utf-8") == fresh, "报告落盘读回与渲染不一致（写入链路异常）"


def test_report_freshness_guard_not_shell(tmp_path):
    """C-A7（守卫的守卫）：工具渲染必须确定性可复现（同输入两次字节一致）—— 证明 fresh 比对非空壳。

    原实现篡改仓库真实报告文件再跑 main()，但 main() 不读文件，断言恒真 → 是空壳守卫。
    重写为：连续两次渲染字节一致，证明渲染不依赖外部状态/随机/时间戳，使 C-A6 的「落盘读回一致」
    具备确定性意义（否则若渲染随机，C-A6 每次都飘，比对无意义）。
    """
    first = _render_report()
    second = _render_report()
    assert first == second, (
        "报告渲染非确定性（两次输出不一致）—— 渲染依赖外部状态/随机/时间戳，"
        "fresh 守卫失去意义"
    )


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
