# -*- coding: utf-8 -*-
"""coverage 族守卫（同域合一档：ratchet 欠账下界腿 + coverage.yaml 新鲜度腿）。

本档两腿同属覆盖率治理域（Q12 甲，2026-11-08 老板裁并入命名清零批；先例＝
dedup／time 两族并档 385af5262），故并档；并档不改任何一条判据的实现与断言强度，
用例数守恒（ratchet 4 + fresh 5 = 9）。两腿对仓库跟踪文件均只读（探针落 tmp_path
副本 + monkeypatch），故本文件进 xdist 并行组、不入串行篡改清单。

段 A｜覆盖 ratchet 闸（第 4 层，2026-08-21 建）
  判据失真治理的最后一环：fresh 守卫只保证「一致」，本闸保证「充分」的下界——
  「加功能必须配测试」。欠账（未覆盖/未驱动数）只减不增，新增源点但零测试拉低
  覆盖率 → ratchet 突破 → 测试 FAIL，强迫配测试；确需豁免时显式上调上限 = 人工承认欠账。
  含「守卫的守卫」探针：在 guards.yaml 的**临时副本**上调低上限伪造突破，必须被拦下（防空壳）。
  P2 甲试点（2026-10-02）：探针篡改面从真实 canon.d/guards.yaml 移到 pytest tmp_path 副本
  ⇒ 本腿不再写仓库跟踪文件（判据见 tests/conftest.py 登记判据）。

段 B｜canon.d/data.coverage.yaml 新鲜度（机器派生，防漂移）
  - test_coverage_yaml_fresh：canon 清单与 miniprogram 源码一致（--check 返回 0）。
  - test_coverage_guard_not_shell：篡改 canon 清单必被 --check 拦（守卫的守卫，防空壳）。
  - test_source_side_call_patterns_see_call_or_toast：源码侧动作正则须认 callOrToast
    （2026-09-30 盲区根因——页面用 callOrToast 调的 action 对广度源不可见，L2b/L2f 双双虚高）。
  - test_narrow_call_pattern_misses_call_or_toast：同一批样本喂窄正则须判红（D7 自证，防空断言）。
  - test_matrix_evidence_side_stays_narrow：测试侧证据正则保持窄口径（call( 才算证据），禁顺手放宽。
"""
import importlib.util
import os
import re
import shutil
import subprocess
import sys

from _arch_util import ROOT

# ：coverage_ratchet 是纯 Python（compute_coverage + load_ratchet），
# 进程内 import 复用免 subprocess fork（2 用例各省 ~0.6s fork 成本）。
sys.path.insert(0, os.path.join(ROOT, "tools"))
import canon_schema  # noqa: E402  仅为把探针的 guards 读取点指向副本
import coverage_ratchet  # noqa: E402
import gen_coverage_matrix as g  # noqa: E402


# ======================================================================
# 段 A｜覆盖 ratchet 闸（欠账下界 + 守卫的守卫 + 篡改值边界表）
# ======================================================================

_GUARDS = os.path.join(ROOT, "canon.d", "guards.yaml")


def _violations(caps, debt):
    """上限 ↔ 欠账比对（_check 与探针共用，保证「复绿自证」走同一判据）。"""
    return [
        f"{coverage_ratchet._DEBT_LABEL[k[4:]]}: 当前 {debt[k[4:]]} > 上限 {caps[k]}"
        for k in coverage_ratchet.MAX_KEYS
        if debt[k[4:]] > caps[k]
    ]


def _check():
    """进程内执行 ratchet 校验（等价 tools/coverage_ratchet.py 退出码）。"""
    caps = coverage_ratchet.load_ratchet()
    cur = coverage_ratchet.current_debt()
    violations = _violations(caps, cur["debt"])
    return (1, "\n".join(violations)) if violations else (0, "")


def test_coverage_ratchet_pass():
    """当前欠账不得突破 guards.yaml coverage.ratchet 上限（加功能必配测试）。"""
    code, out = _check()
    assert code == 0, "覆盖率 ratchet 被突破（有新增源点未配测试）：\n" + out


# 探针的篡改面：键名 + 任意空白 + 数字。用正则而非「键名＋恰好一个空格」的字面量拼接，
# 否则 guards.yaml 一旦把值对齐（多空格）就静默 no-op——与下面  那处同一缺陷族。
_CAP_RE = re.compile(r"(max_undriven_handlers:\s*)(\d+)")


def _tamper_cap(text, cur_debt):
    """把 `max_undriven_handlers` 改成「必然 < 当前欠账、且必然 ≠ 原值」的一档。

    返回 (篡改文本, 新上限)；键不存在或原上限为 0（无下调空间）时返回 (text, None)，
    由调用方判「基线异常」而不是让探针空转。

    2026-10-11 第六效率批修边界缺陷（原口径 `cur_debt - 1` 在**欠账恰＝上限＋1** 时失效）：
      对账 241 > 240 这一格——`cur_debt - 1` ＝ 240 ＝ 现上限 ⇒ 替换串与原文逐字相同 ⇒
      探针写出的是原文，于是「伪造后的 guards.yaml 应与原文不同」判红，
      红的是**探针**而不是闸（且同一笔改动会连带把 test_coverage_ratchet_pass 也判红，
      两枚红同源，容易被误读成一枚）。
      现口径：`target = min(现上限, 欠账-1)`，若仍 ≥ 现上限则再下移 1 ⇒
      **target 恒 < 现上限**（字面量必变，替换必生效）且 target ≤ 欠账-1（**判据必红**）。
      对任意欠账/上限组合成立，不再依赖「欠账距上限有余量」这种隐式前提。
    """
    m = _CAP_RE.search(text)
    if not m:
        return text, None
    cap = int(m.group(2))
    if cap <= 0:
        return text, None
    target = min(cap, cur_debt - 1)
    if target >= cap:
        target = cap - 1
    tampered = _CAP_RE.sub(lambda mm: mm.group(1) + str(target), text, count=1)
    return tampered, target


def test_coverage_ratchet_guard_not_shell(tmp_path, monkeypatch):
    """守卫的守卫：五项欠账与上限均已硬零，探针改为注入 1 个未驱动 handler 伪造突破。

    上限为 0 时无法再下调，原「下调上限」探针失去空间。现口径在临时副本上把
    current_debt() 换成合成读数（undriven_handlers=1），验证闸仍拦新增欠账；
    还原后必须复绿。真实 canon.d/guards.yaml 全程只读。
    """
    real_before = open(_GUARDS, "rb").read()
    guards_copy_dir = tmp_path / "canon.d"
    shutil.copytree(os.path.dirname(_GUARDS), str(guards_copy_dir))
    monkeypatch.setattr(canon_schema, "GUARDS_PATH", str(guards_copy_dir / "guards.yaml"))

    cur = coverage_ratchet.current_debt()
    assert cur["debt"]["undriven_handlers"] == 0, "欠账未归零，探针起点漂移"
    synthetic = dict(cur)
    synthetic["debt"] = dict(cur["debt"], undriven_handlers=1)
    monkeypatch.setattr(coverage_ratchet, "current_debt", lambda: synthetic)

    code, out = _check()
    assert code != 0, "新增 1 个未驱动 handler 未被拦下，闸是空壳"
    monkeypatch.undo()
    monkeypatch.setattr(canon_schema, "GUARDS_PATH", str(guards_copy_dir / "guards.yaml"))
    assert not _violations(coverage_ratchet.load_ratchet(), cur["debt"]), (
        "还原真实读数后仍判突破 —— 红不来自注入的欠账"
    )
    assert open(_GUARDS, "rb").read() == real_before, (
        "探针写到了真实 canon.d/guards.yaml，本文件不再具备进并行组的只读前提"
    )



# 探针篡改值的边界表（第六效率批）：把「欠账恰＝上限＋1」这一格钉成用例，
# 而不是留在注释里。地板防自证空转：表少于一档／某档没真判出差异，本用例当场红。
_TAMPER_TABLE = [
    # (原文片段, 当前欠账, 期望新上限) —— 第 1 档就是本批踩中的那一格
    ("max_undriven_handlers: 240", 241, 239),
    ("max_undriven_handlers: 240", 240, 239),    # 欠账贴线未破：仍可伪造出突破
    ("max_undriven_handlers: 260", 258, 257),    # 欠账在上限下方有余量（2026-08-24 那两格）
    ("max_undriven_handlers:   240", 241, 239),  # 值被对齐（多空格）：字面量拼接式在此静默 no-op
    ("max_undriven_handlers: 1", 1, 0),          # 最小正上限：下移到 0 仍「< 现上限且 < 欠账」
    ("max_undriven_handlers: 0", 5, None),       # 无下调空间 → 交调用方判基线异常
    ("max_other_key: 240", 241, None),           # 键漂移 → 同上
]

# 防「表被裁空」的地板（不是性能基线，是反空壳）
assert len(_TAMPER_TABLE) >= 7, "篡改值边界表少于 7 档，本守卫已失去防边界回归的能力"
assert sum(1 for *_x, want in _TAMPER_TABLE if want is None) >= 2, (
    "边界表须至少含两档「无篡改空间」的负形，否则 None 分支无人执法"
)


def _mask_cap_value(text):
    """把上限数字换成占位符——用来证明篡改只动了数字，没波及键名与空白形态。"""
    return _CAP_RE.sub(lambda mm: mm.group(1) + "#", text, count=1)


def test_tamper_cap_boundary_table():
    """`_tamper_cap` 在任意（上限, 欠账）组合下：要么给出「< 现上限且 < 欠账」的一档，
    要么显式给 None（无篡改空间）。逐档真判文本差异，不接受「大概会变」。"""
    for text, debt, want in _TAMPER_TABLE:
        tampered, got = _tamper_cap(text, debt)
        assert got == want, f"{text!r} debt={debt} 期望新上限 {want}，实际 {got}"
        if want is None:
            assert tampered == text, f"{text!r} 无篡改空间却改了文本（判据越界）"
            continue
        cap = int(_CAP_RE.search(text).group(2))
        assert want < cap, f"{text!r} 篡改值未低于现上限 {cap}"
        assert want < debt, f"{text!r} 篡改值未低于欠账 {debt}（伪造不出突破）"
        assert tampered != text, f"{text!r} 篡改后文本未变（探针空转）"
        assert _mask_cap_value(tampered) == _mask_cap_value(text), (
            f"{text!r} 篡改波及到数字以外的字节")


def test_old_formula_noops_at_boundary():
    """证伪对照（本批红③的根因留档）：旧口径「替换成 欠账−1」在欠账＝上限＋1 这一格
    写出的串与原文逐字相同 ⇒ 探针根本没篡改任何东西；同一笔改动还会连带把
    `test_coverage_ratchet_pass` 判红，两枚红同源、容易被误读成一枚。新口径同一格必须真变。"""
    text = "max_undriven_handlers: 240"
    cap, debt = 240, 241
    old = text.replace(f"max_undriven_handlers: {cap}", f"max_undriven_handlers: {debt - 1}")
    assert old == text, "旧口径本应在此格 no-op（该对照失效＝边界格已不存在，须改判据而非删用例）"
    tampered, got = _tamper_cap(text, debt)
    assert got == 239 and tampered != text, "新口径在边界格仍不出差异 ⇒ 修回空壳"


# ======================================================================
# 段 B｜canon.d/data.coverage.yaml 新鲜度（canon 清单 ↔ miniprogram 源码一致）
# ======================================================================

_GEN = os.path.join(ROOT, "tools", "gen_coverage_yaml.py")
_COVERAGE = os.path.join(ROOT, "canon.d", "data.coverage.yaml")
# 三级映射/交互点两源 + 页面功能点一源：三处源码侧正则全在此二文件内
_SOURCE_SIDE = ["tools/gen_coverage_yaml.py", "tools/gen_handler_drive.py"]
_MATRIX = "tools/gen_coverage_matrix.py"

_SAMPLE_PLAIN = "const r = await call('item.list', { team_id: 1 });"
_SAMPLE_OR_TOAST = "const r = await callOrToast('item.list', { team_id: 1 }, '加载失败');"

# r"..." 原始串字面量（允许 \" 转义，正文字节即正则本体）
_RE_LITERAL = re.compile(r're\.(?:findall|compile|finditer)\(\s*r"((?:[^"\\]|\\.)*)"')


def _call_patterns(rel_path):
    """取该生成器源码里所有涉及 `call` 的正则字面量（新增一处而没写宽，同样落入本守卫）。"""
    text = open(os.path.join(ROOT, rel_path), encoding="utf-8").read()
    hits = [m for m in _RE_LITERAL.findall(text) if "call" in m]
    assert hits, f"{rel_path} 已无 call 相关正则——广度源被改写，本守卫需同步重写"
    return hits


def _run_check():
    r = subprocess.run(
        [sys.executable, _GEN, "--check"],
        cwd=ROOT, capture_output=True, text=True, timeout=60,
    )
    return r.returncode, r.stdout + r.stderr


def test_coverage_yaml_fresh():
    """canon.d/data.coverage.yaml 与 miniprogram 源码一致（防手改/防忘重生成）。"""
    code, out = _run_check()
    assert code == 0, "coverage.yaml 漂移：\n" + out


def _load_gen():
    """按文件路径加载生成器模块（不经 sys.path，不触发其 __main__ 分支）。"""
    spec = importlib.util.spec_from_file_location("_gen_coverage_yaml", _GEN)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_coverage_guard_not_shell(tmp_path, monkeypatch):
    """守卫的守卫：篡改 canon 清单一行必被 --check 拦下（证明 fresh 守卫非空壳）。

    篡改落点＝tmp_path 副本，--check 的读取点经 monkeypatch 指向该副本：
    本用例对仓库跟踪文件只读。
    """
    original = open(_COVERAGE, encoding="utf-8").read()
    # 篡改：追加一个不存在的功能点
    copy = tmp_path / "data.coverage.yaml"
    copy.write_text(original + '  - page: "pages/__ghost__"\n    actions: []\n', encoding="utf-8")
    mod = _load_gen()
    monkeypatch.setattr(mod, "OUT", str(copy))
    monkeypatch.setattr(sys, "argv", [_GEN, "--check"])
    assert mod.main() != 0, "篡改 canon 清单未被 --check 拦下，fresh 守卫是空壳"


def test_source_side_call_patterns_see_call_or_toast():
    """源码侧三处动作正则须同时命中 call( 与 callOrToast(（盲区修复的落码自证）。"""
    for rel in _SOURCE_SIDE:
        for pat in _call_patterns(rel):
            rx = re.compile(pat)
            assert rx.search(_SAMPLE_PLAIN), f"{rel} 正则不再命中 call( 样本：{pat}"
            assert rx.search(_SAMPLE_OR_TOAST), (
                f"{rel} 正则漏认 callOrToast( —— 页面经 callOrToast 调的 action 会对广度源不可见"
                f"（L2b/L2f 虚高，2026-09-30 盲区复发）：{pat}"
            )


def test_narrow_call_pattern_misses_call_or_toast():
    """D7 自证：窄正则在同一批样本上必须判红——否则上面的宽断言是空断言。"""
    narrow = re.compile(r"\bcall\s*\(\s*['\"]([a-z][a-z0-9_.]*)['\"]")
    assert narrow.search(_SAMPLE_PLAIN), "窄正则样本自身不成立（样本写坏了）"
    assert not narrow.search(_SAMPLE_OR_TOAST), "窄正则竟命中 callOrToast(，样本失去区分力"


def test_matrix_evidence_side_stays_narrow():
    """测试侧证据正则保持窄口径：只有 harness 的 call('action') 算契约证据，
    callOrToast 属端上封装、出现在页面而非测试，禁把证据侧顺手放宽（放宽即失真）。"""
    text = open(os.path.join(ROOT, _MATRIX), encoding="utf-8").read()
    assert "OrToast" not in text, f"{_MATRIX} 出现 callOrToast——测试证据侧正则被放宽，须回退"


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
