# -*- coding: utf-8 -*-
"""展示文案单源守卫的自证与兜底（判据与豁免口径单源在 tools/check_display_names.py 头注，此处不复制规则）。

G-DNM1 全量：真实仓库跑 main() 须为 0（A 新鲜度 + B 基线 + C 退役串）。
G-DNM2/3/4 变异自证：改一个字面量／写一条内联副本／让退役串复活，三种形态各必须被抓到——
  禁「只落词典不做校验」（本律的 1.8 禁项），故这三条是守卫存在的根据，不是装饰。
  探针一律在 tmp_path 造树 + monkeypatch REPO_ROOT，**不碰仓库跟踪文件**（非篡改型测试，不入 conftest 清单）。
G-DNM5 基线只减不增：实测分布不得超出 INLINE_BASELINE，且登记了不存在的文件也要红。
G-DNM6 字面量缓存透明性（第五效率批 2026-10-11 加缓存同批必加的反证）：开／关缓存同结论，
  且缓存按**内容**寻址——同一文件改写后必须重扫，不许吃旧解析（台账 §2.3 的恒绿假守卫形态）。
"""
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

import check_display_names as guard  # noqa: E402
import gen_display_names as gen  # noqa: E402


@pytest.fixture(scope="module")
def entries():
    real = gen.load_entries()
    if real:
        return real
    return [{
        "key": "probe.slot",
        "zh": "探针文案",
        "surface": "server",
        "retired": ["旧探针文案"],
        "note": "空表自证探针",
    }]


def test_dnm1_full_run_passes():
    assert guard.main([]) == 0, "展示文案单源守卫在真实仓库即红（看上方输出定位是哪条判据）"


def _probe_tree(tmp_path, rel, content):
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return rel


def test_dnm2_canon_wording_change_ages_products(tmp_path, entries, monkeypatch):
    """A 判据变异自证：canon 里改一个字面量 → 三份产物当场判陈旧。"""
    changed = [dict(e) for e in entries]
    changed[0]["zh"] = changed[0]["zh"] + "（探针改写）"
    issues = guard.check_freshness(changed)
    assert issues, "改了登记文案，产物新鲜度对账却判通过——守卫是空转"
    assert len(issues) == 3, f"应三份产物全判陈旧，实得 {issues}"


def test_dnm3_inline_copy_of_registered_string_is_caught(tmp_path, entries, monkeypatch):
    """B 判据变异自证：新文件内联手写一条已登记文案 → 命中计数非空。"""
    monkeypatch.setattr(guard, "REPO_ROOT", str(tmp_path))
    sample = next(e for e in entries if e["surface"] == "server")
    rel = _probe_tree(
        tmp_path,
        "server/app/controllers/ProbeController.ts",
        f"throw err.badRequest('{sample['zh']}')\n",
    )
    hits = guard.scan_inline(rel, entries)
    assert hits == [sample["key"]], f"内联副本未被认出（实得 {hits}）"
    rel2 = _probe_tree(
        tmp_path,
        "server/app/controllers/Probe2Controller.ts",
        f"throw err.badRequest('{sample['zh']}啦')\n",
    )
    assert guard.scan_inline(rel2, entries) == [], "非整串等值被误计，判据过宽"


def test_dnm4_retired_alias_resurrection_is_caught(tmp_path, entries, monkeypatch):
    """C 判据变异自证：退役叫法在活代码或测试断言里复活 → 零容忍抓红。"""
    monkeypatch.setattr(guard, "REPO_ROOT", str(tmp_path))
    sample = next((e for e in entries if e["retired"]), None)
    assert sample, "登记面里没有任何 retired，C 判据失去对象（须补登记而非删判据）"
    alias = sample["retired"][0]
    rel = _probe_tree(tmp_path, "miniprogram/pages/probe/probe.ts", f"const m = '{alias}';\n")
    hits = guard.scan_retired(rel, entries)
    assert [k for k, _ in hits] == [sample["key"]], f"退役串复活未被抓到（实得 {hits}）"
    rel2 = _probe_tree(tmp_path, "server/tests/probe.spec.ts", f"assert(v === '{alias}')\n")
    assert guard.scan_retired(rel2, entries), "测试断言里的退役串被判通过（C 判据扫测面）"


def test_dnm5_baseline_is_shrink_only(entries, monkeypatch, capsys):
    """B 判据棘轮：基线高于实测（收编后没压）也要红——基线不是登记完就一劳永逸。"""
    dist = guard.measure_inline(entries)
    for rel, n in dist.items():
        assert n <= guard.INLINE_BASELINE.get(rel, 0), f"{rel} 内联命中 {n} > 基线，守卫此刻就该红"
    ghost = "server/app/controllers/NotThere.ts"
    assert ghost not in dist
    monkeypatch.setattr(guard, "INLINE_BASELINE", {**guard.INLINE_BASELINE, ghost: 1})
    assert guard.main([]) == 1, "基线登记了已清零的文件却仍判通过——棘轮退让未被拦"
    capsys.readouterr()


def test_dnm6_literal_cache_is_transparent(tmp_path, entries, monkeypatch):
    """缓存的透明性自证：加缓存只许省时间，不许改判据（第五效率批 2026-10-11 同批反证）。

    ① 开／关 `_LITERAL_CACHE_ENABLED` 两条路径必须同结论；
    ② 缓存按**内容**寻址 ⇒ 同一 rel 改写文件后必须重扫。② 是本条存在的根据：
      若按路径寻址，「扫过一次就永远吃第一次的解析」会让 B/C 两判据在长驻进程里恒绿。
    """
    monkeypatch.setattr(guard, "REPO_ROOT", str(tmp_path))
    sample = next(e for e in entries if e["surface"] == "server")
    rel = _probe_tree(
        tmp_path,
        "server/app/controllers/Probe6Controller.ts",
        f"throw err.badRequest('{sample['zh']}')\n",
    )
    with_cache = guard.scan_inline(rel, entries)
    monkeypatch.setattr(guard, "_LITERAL_CACHE_ENABLED", False)
    without_cache = guard.scan_inline(rel, entries)
    assert with_cache == without_cache == [sample["key"]], (
        f"开／关缓存结论不同（{with_cache} vs {without_cache}）：缓存污染了 B 判据"
    )
    monkeypatch.setattr(guard, "_LITERAL_CACHE_ENABLED", True)
    # ② 同一进程内改写同一文件（走的是缓存已热的路径）⇒ 必须看到新内容
    _probe_tree(tmp_path, rel, "export const x = DISPLAY_NAMES['%s'];\n" % sample["key"])
    assert guard.scan_inline(rel, entries) == [], (
        "改写后的文件仍复用旧解析＝缓存按路径而非内容寻址，B 判据会在长驻进程里恒绿"
    )
    other = next((e for e in entries if e["retired"]), None)
    assert other, "登记面里没有任何 retired，本条反证失去对象（须补登记而非删判据）"
    _probe_tree(tmp_path, rel, f"const m = '{other['retired'][0]}';\n")
    assert [k for k, _ in guard.scan_retired(rel, entries)] == [other["key"]], (
        "C 判据吃旧解析：改写后的退役串复活未被抓到"
    )
