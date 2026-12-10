# -*- coding: utf-8 -*-
"""矩阵文档新鲜度守卫（S-fresh）。

背景：docs/testing/RBAC-矩阵总览.md 是「模块×角色×US×权限×测试」大矩阵的
**唯一权威视图**（权限点 ② 层），由 tools/gen_rbac_matrix.py 机械生成（禁手改）。
SSOT 守卫 S1 ②层 / S5 判据读本矩阵表2（见 test_ssot_coverage.py），
故矩阵必须与生成器渲染完全一致，否则守卫把错误/过期的矩阵当权威视图。

缓存键口径（2026-09-24 修，防恒绿假守卫）= 生成器源 + 两处 canon 输入（data.rbac.yaml /
data.us.yaml）+ 产物内容指纹；漏任一输入即「改事实源忘重跑」时命中缓存恒绿。
（矩阵不再解析另一份 markdown ⇒ 输入面只剩 canon，见 tools/gen_rbac_matrix.py 头注「取数口径」）

本守卫与 G-R7（tests/test_rules_registry.py）同款：
    - importlib 加载 tools/gen_rbac_matrix.py 的 render()
    - 与仓内 docs/testing/RBAC-矩阵总览.md 逐行 diff，有差异即红（禁手改生成物 / 禁忘重生成）
    - 守卫的守卫：临时篡改一行渲染结果必须被拦下（防「守卫是空壳」）

复用 tests/_arch_util.py 的 ROOT / read_text（读取口径唯一来源）。
"""
import functools
import importlib.util
import os
import sys

from _arch_util import ROOT, read_text, fresh_cache_hit, fresh_cache_key, fresh_cache_write

MATRIX_DOC = os.path.join(ROOT, "docs", "testing", "RBAC-矩阵总览.md")
_TOOLS = os.path.join(ROOT, "tools")
GEN_SCRIPT = os.path.join(_TOOLS, "gen_rbac_matrix.py")
# 生成器声明的全部事实源（口径 = tools/gen_rbac_matrix.py 文档字符串「输入」段，改此处须同步该段）
FACT_SOURCES = [
    os.path.join(ROOT, "canon.d", "data.rbac.yaml"),
    os.path.join(ROOT, "canon.d", "data.us.yaml"),
]


@functools.lru_cache(maxsize=1)
def _gen_matrix():
    """importlib 加载 tools/gen_rbac_matrix.py（省 subprocess 开销，仿 G-R7）。"""
    script = os.path.join(_TOOLS, "gen_rbac_matrix.py")
    spec = importlib.util.spec_from_file_location("gen_rbac_matrix", script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _cache_key():
    """守卫取缓存键的唯一入口（= 依赖集指纹：生成器源 + 事实源 + 产物）。"""
    return fresh_cache_key([GEN_SCRIPT] + FACT_SOURCES + [MATRIX_DOC])


def test_cache_key_covers_fact_source():
    """缓存键必须纳入事实源内容：只改两处 canon 输入（rbac.yaml / us.yaml）也必须换键。

    否则「改事实源忘跑生成器」时键不变 → 守卫命中缓存直接 return → 恒绿假守卫。
    实证（2026-09-24 同族用例 tests/test_us_list_fresh.py）：US canon 造 3 行真漂移后，
    热缓存下 fresh 守卫 0.02s 判绿，清缓存重跑才红。
    """
    assert FACT_SOURCES == [
        os.path.join(ROOT, "canon.d", "data.rbac.yaml"),
        os.path.join(ROOT, "canon.d", "data.us.yaml"),
    ], "FACT_SOURCES 漂移（gen_rbac_matrix.py 的输入集变更须同步本清单，否则守卫再次失明）"
    before = _cache_key()
    for fact in FACT_SOURCES:
        src = read_text(fact)
        assert src, "事实源读空 —— 本用例会退化成恒等比较（fail-loud）"
        try:
            with open(fact, "a", encoding="utf-8") as f:
                f.write("\n# 缓存键自证：内容变更必须换键\n")
            assert _cache_key() != before, (
                "只改事实源 %s 缓存键未变 —— 守卫会在漂移态命中缓存跳过 render+diff"
                % os.path.relpath(fact, ROOT))
        finally:
            with open(fact, "w", encoding="utf-8", newline="\n") as f:
                f.write(src)
    assert _cache_key() == before, "还原事实源后键未复原 —— 键不是纯内容函数"


def test_matrix_doc_is_fresh():
    """矩阵文档 == 生成器渲染（逐行一致）：改事实源/常量须重跑 python tools/gen_rbac_matrix.py。"""
    key = _cache_key()
    if fresh_cache_hit("rbac_matrix", key):
        return  # 依赖集（生成器源 + 事实源 + 产物）均未变，跳过昂贵的 render+diff
    fresh = _gen_matrix().render()
    assert os.path.isfile(MATRIX_DOC), "找不到 %s —— 跑 `python tools/gen_rbac_matrix.py`" % MATRIX_DOC
    committed = read_text(MATRIX_DOC)
    assert committed == fresh, (
        "矩阵文档与事实源漂移：跑 `python tools/gen_rbac_matrix.py` 后重新提交"
        "（禁手改生成物；人工列改生成器常量再重生成）"
    )
    fresh_cache_write("rbac_matrix", key)


def test_matrix_doc_has_required_sections():
    """矩阵文档结构断言：三表齐全 + 文件头标注 + 表2 首/末权限点仍在（S1 ②层解析依赖）。

    〔2026-11-04 平台化删团队组＋排班组〕`region.manage` 随区域面退役，末枚改钉现查末位
    `approval.view`；判据形状（首/末各一枚防解析漂移）不变。
    """
    src = read_text(MATRIX_DOC)
    assert "机器生成 · 禁止手改 · 唯一权威视图" in src, "矩阵文件头缺少「机器生成·禁手改」标注"
    for marker in ("## 表1：", "## 表2：", "## 表3：", "## 维护规则"):
        assert marker in src, "矩阵缺少 %s 小节" % marker
    # 表2 第一列锁定（S1 ②层解析依赖；首权限点/末权限点必须在，防解析漂移）
    assert "| team.view |" in src and "| approval.view |" in src, (
        "矩阵表2 既无 team.view 也无 approval.view —— 权限点表结构变更需同步守卫口径")


def test_matrix_freshness_guard_not_shell(tmp_path):
    """守卫的守卫：临时篡改矩阵文档（追加一行手改）必须被 fresh 判据拦下。

    篡改落点＝tmp_path 副本，判据本体（产物文本 == render()）不变：本用例对仓库跟踪文件只读。
    """
    src = read_text(MATRIX_DOC)
    assert src, "矩阵文档为空 —— 守卫失去测试对象（fail-loud）"
    copy = tmp_path / "RBAC-矩阵总览.md"
    copy.write_text(src + "\n// 手改：不应被接受\n", encoding="utf-8")
    fresh = _gen_matrix().render()
    assert fresh != read_text(copy), "fresh 判据未能识别手改矩阵 —— 守卫是空壳"


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])