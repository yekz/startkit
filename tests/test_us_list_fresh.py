# -*- coding: utf-8 -*-
"""US 清单新鲜度守卫（U-fresh）。

背景：docs/prd/US-清单.md 是 US 故事/状态的**唯一状态事实视图**
（机器生成 · 禁止手改），事实源 = canon.d/data.us.yaml（SSOT），由 tools/gen_us_list.py 渲染。
docs/testing/RBAC-矩阵总览.md 表1 与本视图**同源不同渲染**（各自直读 canon.d/data.us.yaml），
故本生成物必须与生成器渲染完全一致，否则人读视图会呈现过期/手改的 US 事实。

缓存键口径（2026-09-24 修，防恒绿假守卫）= 生成器源 + 事实源 + 产物三者内容指纹。
只哈希「生成器源 + 产物」时，改 canon 忘跑生成器会命中缓存直接 return，守卫恒绿
（实证：US canon 造 1 行 status 漂移 → 热缓存 0.02s 判绿、清缓存即红）。

与 test_rbac_matrix_fresh.py（S-fresh）/ G-R7 同款：
    - importlib 加载 tools/gen_us_list.py 的 render()
    - 与仓内 docs/prd/US-清单.md 逐行 diff，有差异即红
    - 守卫的守卫：临时篡改一行渲染结果必须被拦下（防「守卫是空壳」）
    - 结构断言：A.1 表头与文件头标注（人读视图的表形状契约）
"""
import functools
import importlib.util
import os

from _arch_util import ROOT, read_text, fresh_cache_hit, fresh_cache_key, fresh_cache_write

US_DOC = os.path.join(ROOT, "docs", "prd", "US-清单.md")
_TOOLS = os.path.join(ROOT, "tools")
GEN_SCRIPT = os.path.join(_TOOLS, "gen_us_list.py")
# 生成器声明的全部事实源（口径 = tools/gen_us_list.py 文档字符串「输入」段，改此处须同步该段）
FACT_SOURCES = [os.path.join(ROOT, "canon.d", "data.us.yaml")]


@functools.lru_cache(maxsize=1)
def _gen_us_list():
    """importlib 加载 tools/gen_us_list.py（省 subprocess 开销，仿 G-R7）。"""
    script = os.path.join(_TOOLS, "gen_us_list.py")
    spec = importlib.util.spec_from_file_location("gen_us_list", script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _cache_key():
    """守卫取缓存键的唯一入口（= 依赖集指纹：生成器源 + 事实源 + 产物）。"""
    return fresh_cache_key([GEN_SCRIPT] + FACT_SOURCES + [US_DOC])


def test_cache_key_covers_fact_source():
    """缓存键必须纳入事实源内容：只改 canon.d/data.us.yaml 也必须换键。

    否则「改事实源忘跑生成器」时键不变 → 守卫命中缓存直接 return → 恒绿假守卫。
    实证：把 US-A1 的 status 由 ✅ 改成 ⚠️ 造成产物 3 行真漂移，
    热缓存下 test_us_doc_is_fresh 0.02s 判绿，清缓存重跑才红。
    """
    assert FACT_SOURCES == [os.path.join(ROOT, "canon.d", "data.us.yaml")], (
        "FACT_SOURCES 漂移（gen_us_list.py 的输入集变更须同步本清单，否则守卫再次失明）")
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


def test_us_doc_is_fresh():
    """US 清单文档 == 生成器渲染（逐行一致）：改 canon.d/data.us.yaml 须重跑 python tools/gen_us_list.py。"""
    key = _cache_key()
    if fresh_cache_hit("us_list", key):
        return  # 依赖集（生成器源 + 事实源 + 产物）均未变，跳过昂贵的 render+diff
    fresh = _gen_us_list().render()
    assert os.path.isfile(US_DOC), "找不到 %s —— 跑 `python tools/gen_us_list.py`" % US_DOC
    committed = read_text(US_DOC)
    assert committed == fresh, (
        "US 清单文档与事实源漂移：跑 `python tools/gen_us_list.py` 后重新提交"
        "（禁手改生成物；改故事/状态只改 canon.d/data.us.yaml）"
    )
    fresh_cache_write("us_list", key)


def test_us_doc_has_required_sections():
    """US 清单文档结构断言：文件头标注 + A.1 表头 + 统计行（人读视图的表形状契约）。"""
    src = read_text(US_DOC)
    assert "机器生成 · 禁止手改" in src, "US 清单文件头缺少「机器生成·禁手改」标注"
    # A.1 表头三列 + 统计收尾行是本视图的对外形状（矩阵/文档站按此形状消费）
    assert "| 编号 | 标题 | 测试落点" in src, "A.1 表头缺失/漂移（视图形状契约）"
    assert "**统计**" in src, "A.1 表缺少「**统计**」结束行（视图形状契约）"
    # 编号条目总数断言（防数据意外增删；条目全集 = canon.d/data.us.yaml 的 US 条数）
    import re
    table = src[src.find("| 编号 | 标题 | 测试落点"):src.find("**统计**")]
    rows = [ln for ln in table.splitlines()
            if re.match(r"^\|\s*[^\s|]+\s*\|", ln)
            and not ln.startswith("| 编号 |") and not ln.startswith("|---|---|---")]
    assert len(rows) == 23, "A.1 编号条目数 = %d ≠ 23（盘点基线）—— 数据增删需同步更新本守卫" % len(rows)


def test_us_freshness_guard_not_shell(tmp_path):
    """守卫的守卫：临时篡改 US 清单文档（追加一行手改）必须被 fresh 判据拦下。

    篡改落点＝tmp_path 副本，判据本体（产物文本 == render()）不变：本用例对仓库跟踪文件只读。
    """
    src = read_text(US_DOC)
    assert src, "US 清单文档为空 —— 守卫失去测试对象（fail-loud）"
    copy = tmp_path / "US-清单.md"
    copy.write_text(src + "\n// 手改：不应被接受\n", encoding="utf-8")
    fresh = _gen_us_list().render()
    assert fresh != read_text(copy), "fresh 判据未能识别手改 US 清单 —— 守卫是空壳"


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
