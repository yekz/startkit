# -*- coding: utf-8 -*-
"""canon 重编安全守卫（2026-09-10 P0 事故回归闸）。

事故（P0，2026-09-10）
--------------------
两个独立缺陷叠加，导致 git 跟踪的生成物被**静默覆写成废弃内容**：

  ① canon 缓存不新鲜：`tools/canon_schema.py` 原用纯 `functools.lru_cache`，隐含假设
     「canon 源文件在进程生命周期内不变」——只对短驻进程成立。长驻进程
     （`scripts/serve_docs.py` 本地文档 dev server）在 canon 改写后仍返回启动瞬间的快照。
  ② 长驻进程写代码资产：dev server watcher 在自进程内 `import canon_orchestrator` 并调
     `orchestrate()`，于是「生成器模块代码」也被进程级缓存冻结在启动瞬间，且它会跑
     theme_code / db_schema_check 这类**写 miniprogram、server 代码资产**的动作。

实测后果：dev server 将 `miniprogram/utils/theme.generated.ts` 的主题资源路径从
`/mp/themes/` 回退成已废弃的 `/assets/themes/`（旧路径 ×20、零 `?v=` hash）。又因
`tests/test_design_canon.py` 的篡改型用例会**物理改写** `canon.d/design.yaml`（正落在
dev server 的 watch 列表内），表现为「跑完完整 pytest，生成物就变旧」——测试结果依赖
「是否有 dev server 在跑」，即测试基座被外部长驻进程污染。

修复
----
  B（本文件 C 组）canon 缓存改按源文件指纹（mtime_ns + size）自动失效。
  C（本文件 W 组）`canon_orchestrator.CODE_ASSET_ACTIONS` + `exclude_actions`：
                 长驻调用方（dev server）一律禁跑写代码资产的动作；
                 `theme_code` 另改 subprocess 隔离，杜绝「调用方缓存旧生成器代码」。

守卫口径
--------
C 组为 **hermetic**（不改动任何真实文件 mtime，避免误触 dev server watcher）；
W 组为**契约锚定**（钉住「排除清单」与「调用方确实传了排除参数」，防改了编排器忘改调用方）。
"""
import os
import re
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

import canon_schema  # noqa: E402
from canon_schema import (  # noqa: E402
    _canon_fingerprint,
    _canon_source_paths,
    load_canon,
    load_canon_dict,
)
from canon_orchestrator import (  # noqa: E402
    CODE_ASSET_ACTIONS,
    orchestrate,
)


@pytest.fixture(autouse=True)
def _clean_caches():
    """用例前后清空 canon 缓存：避免跨用例的缓存条目让 C3/C5 断言失真。"""
    canon_schema._CANON_DICT_CACHE.clear()
    canon_schema._CANON_MODEL_CACHE.clear()
    yield
    canon_schema._CANON_DICT_CACHE.clear()
    canon_schema._CANON_MODEL_CACHE.clear()


# ======================================================================
# C 组：canon 缓存新鲜度（缺陷 ①）
# ======================================================================
def test_c1_fingerprint_covers_all_canon_sources():
    """C1：指纹必须覆盖装配壳 + canon.d 全域 + 机密文件（漏一域 = 漏一类变更）。"""
    paths = _canon_source_paths()
    rels = {os.path.relpath(p, ROOT).replace(os.sep, "/") for p in paths}
    assert "canon.yaml" in rels, "指纹漏掉装配壳 canon.yaml"
    assert "canon.d/design.yaml" in rels, "指纹漏掉 canon.d/design.yaml（事故现场文件）"
    assert "canon.secrets.yaml" in rels, "指纹漏掉 canon.secrets.yaml"

    on_disk = {
        "canon.d/" + n
        for n in os.listdir(os.path.join(ROOT, "canon.d"))
        if n.endswith((".yaml", ".yml"))
    }
    missing = on_disk - rels
    assert not missing, f"canon.d 下以下源文件未纳入指纹（改它们不会让缓存失效）：{sorted(missing)}"


def test_c2_fingerprint_is_derived_from_real_stat():
    """C2：指纹必须由真实 os.stat 派生（mtime_ns + size），不是常量或路径清单。"""
    fp = _canon_fingerprint()
    assert len(fp) == len(_canon_source_paths()), "指纹条目数与源文件数不符"
    by_name = {entry[0]: entry for entry in fp}
    for p in _canon_source_paths():
        name = os.path.basename(p)
        st = os.stat(p)
        assert by_name[name] == (name, st.st_mtime_ns, st.st_size), (
            f"{name} 的指纹与独立 os.stat 结果不符 —— 指纹未真实反映磁盘状态"
        )


def test_c3_source_change_invalidates_cache(monkeypatch):
    """C3（事故根因回归闸）：canon 源一变，缓存必须失效重读。

    长驻进程（dev server）此前因缓存冻结在启动快照，把旧值写回跟踪文件。
    """
    first = load_canon_dict()
    assert load_canon_dict() is first, "前置条件不成立：源未变时本应命中缓存"

    real_fp = _canon_fingerprint()
    monkeypatch.setattr(canon_schema, "_canon_fingerprint", lambda: real_fp + (("__probe__", 1, 1),))
    second = load_canon_dict()
    assert second is not first, (
        "canon 源指纹变化后仍返回旧缓存 —— 长驻进程会拿旧 canon 覆写产物（P0 回归！）"
    )


def test_c4_unchanged_source_hits_cache():
    """C4：源未变时必须命中缓存（指纹的 os.stat 开销可忽略，但不得每次重读 237ms）。"""
    a = load_canon_dict()
    b = load_canon_dict()
    assert a is b, "源未变却重读 —— 缓存失效判定过于激进，性能回退"


def test_c5_force_read_does_not_pollute_regular_slot():
    """C5：force=True 强制重读且不写入常规槽位（保住篡改用例语义）。

    `tests/test_design_canon.py` 的 G-D6b/G-D7b 物理改写 canon.d/design.yaml 后走
    `force_canon=True` 重读；它们与「常规调用仍读到磁盘真实值」必须互不污染。
    """
    regular = load_canon_dict()
    forced_a = load_canon_dict(force=True)
    forced_b = load_canon_dict(force=True)
    assert forced_a is not regular and forced_a is not forced_b, (
        "force=True 未强制重读（篡改型用例会读到旧 canon）"
    )
    assert load_canon_dict() is regular, (
        "force=True 污染了常规槽位 —— 探针恢复后常规调用会拿到篡改态内容"
    )


def test_c6_model_cache_invalidates_with_source(monkeypatch):
    """C6：load_canon（强类型模型）须与 dict 层同步失效。

    否则长驻进程拿旧模型继续派生文档/产物（模型是 dict 的派生，源一变必须一并失效）。
    """
    m1 = load_canon()
    assert load_canon() is m1, "前置条件不成立：源未变时模型本应命中缓存"

    real_fp = _canon_fingerprint()
    monkeypatch.setattr(canon_schema, "_canon_fingerprint", lambda: real_fp + (("__probe__", 1, 1),))
    m2 = load_canon()
    assert m2 is not m1, "canon 源变化后模型层仍返回旧实例（旧模型会继续派生产物）"


# ======================================================================
# W 组：长驻进程写入边界（缺陷 ②）
# ======================================================================
def test_w1_code_asset_actions_cover_the_incident_action():
    """W1：事故现场动作 theme_code 必须在排除清单内。

    theme_code 写 miniprogram/utils/theme.generated.ts + tests/test_themes.py +
    styles/themes/index.wxss —— 既是事故受害者，也是最危险的动作（改测试文件）。
    """
    assert "theme_code" in CODE_ASSET_ACTIONS, (
        "theme_code 未列入 CODE_ASSET_ACTIONS —— dev server 会重新代写 miniprogram 代码资产（P0 回归）"
    )
    assert "db_schema_check" in CODE_ASSET_ACTIONS, (
        "db_schema_check 写 server/database/migrations + server/app/models，须列入排除清单"
    )


def test_w2_exclude_actions_actually_drops_and_reports():
    """W2：传入 exclude_actions 必须真的剔除对应动作，并在 excluded 字段回报。"""
    srcs = ["canon.d/design.yaml"]
    full = orchestrate(srcs, apply=False)
    scoped = orchestrate(srcs, apply=False, exclude_actions=CODE_ASSET_ACTIONS)

    assert set(scoped["actions"]).isdisjoint(CODE_ASSET_ACTIONS), (
        f"排除后仍含代码资产动作：{sorted(set(scoped['actions']) & CODE_ASSET_ACTIONS)}"
    )
    assert not set(full["actions"]).isdisjoint(CODE_ASSET_ACTIONS), (
        "前置条件不成立：canon.d/design.yaml 本应命中代码资产动作，否则本闸失去意义"
    )
    dropped = set(full["actions"]) - set(scoped["actions"])
    assert dropped == set(scoped["excluded"]), (
        f"excluded 回报与实际剔除不一致：实际剔除 {sorted(dropped)}，回报 {sorted(scoped['excluded'])}"
    )


def test_w3_exclude_is_scoped_not_blanket():
    """W3：排除必须**只**针对代码资产，不得误伤文档层（dev server 的本职要保留）。"""
    scoped = orchestrate(["canon.d/design.yaml"], apply=False, exclude_actions=CODE_ASSET_ACTIONS)
    assert "compile" in scoped["actions"], (
        "compile（文档层）被误排除 —— dev server 失去实时文档预览能力"
    )


def test_w4_serve_docs_passes_exclude_actions():
    """W4（契约锚定）：serve_docs watcher 的 orchestrate 调用必须传 exclude_actions。

    防「改了编排器但忘了改调用方」——dev server 是唯一的代码资产写入旁路，
    它一旦漏传排除参数，事故即原样复发。故直接锚定调用点的实参文本。
    """
    path = os.path.join(ROOT, "scripts", "serve_docs.py")
    with open(path, encoding="utf-8") as f:
        src = f.read()
    calls = re.findall(r"orchestrate\([^)]*\)", src)
    assert calls, "serve_docs.py 中找不到 orchestrate(...) 调用 —— 结构变了，本闸需重新校准"
    assert any("exclude_actions=CODE_ASSET_ACTIONS" in c for c in calls), (
        "serve_docs 的 orchestrate 调用未传 exclude_actions=CODE_ASSET_ACTIONS"
        " —— dev server 会重新代写代码资产（P0 回归）。实际调用：%s" % calls
    )
