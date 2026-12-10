# -*- coding: utf-8 -*-
"""⑮ token 裸值棘轮守卫测试（2026-09-19 前端债务三项收口，UI 审计 §二/§五-5）。

- 真实基线一致：仓库现状必须与 guards.yaml debt_value_ratchet / debt_near_color_ledger 对齐（绿）
- 变异自证（防守卫空壳）：新增裸值 / 基线下压未同步 / 近亲色新增 / 台账空转 必须被抓
- 口径自证：var() 段整体剥离不计债；pages/demo 整页豁免
- 接线自证：validate_design --pages 必须路由到 ⑮（撤线即红）

⑱ 主题色字面量泄漏守卫（2026-09-23 主题色收口第六批）：与 ⑮ 互补——⑮ 是「裸值计数」
棘轮（新增 1 处同时别处少 1 处即判绿，抓不住本缺陷类），⑱ 走语义反查：跨主题可变 token
的 RGB 三通道反查裸字面量（忽略 alpha），扫描面补上 ⑮ 不扫的 components/**。
"""
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _disp(path):
    """与 check_design_debt/_disp 同口径的挂账键——必须一致，否则探针 ledger 行对不上命中键。

    Windows 上 pytest tmp_path 在 C:、本仓在 E:，`os.path.relpath` 跨盘直接抛 ValueError；
    跨盘退回 POSIX 绝对路径（先例 gen_db_schema.py::_disp_path）。
    """
    try:
        return os.path.relpath(path, ROOT).replace(os.sep, "/")
    except ValueError:
        return os.path.abspath(path).replace(os.sep, "/")


sys.path.insert(0, os.path.join(ROOT, "tools"))

from canon_schema import load_guards  # noqa: E402
from check_design_debt import (  # noqa: E402
    ALL_METRICS,
    METRIC_RES,
    check_design_debt,
    check_theme_literal_leak,
    iter_theme_literal_wxss,
    load_variable_theme_tokens,
    norm_color,
    parse_theme_literal_ledger,
    parse_value_ratchet,
    rgb_triple,
    scan_debt,
    scan_theme_literal_hits,
    strip_var_calls,
)

MP_DIR = os.path.join(ROOT, "miniprogram")


def _real_guards():
    return load_guards()["design"]


# ---------- 真实基线 ----------

def test_debt_guard_real_repo_green():
    """真实仓库 + 真实 guards 必须零问题（基线 = 实测，起闸即对账）。"""
    probs = check_design_debt(_real_guards(), MP_DIR)
    assert probs == [], "⑮ 起闸即红：\n" + "\n".join(probs)


def test_debt_value_ratchet_metric_complete():
    """全部 metric（含 spacing 第四维）必须登记，缺一项即守卫空转（禁静默失守）。"""
    base = parse_value_ratchet(_real_guards()["debt_value_ratchet"]["values"])
    assert set(base) == ALL_METRICS == set(METRIC_RES) | {"spacing"}


def test_debt_baseline_matches_scan():
    """guards 基线数字必须与 scan_debt 实测逐 metric 相等（改了必见的账面自证）。"""
    counts, _near = scan_debt(MP_DIR)
    base = parse_value_ratchet(_real_guards()["debt_value_ratchet"]["values"])
    for metric, decl in base.items():
        assert counts.get(metric, 0) == decl, f"{metric}: 实测 {counts.get(metric, 0)} ≠ 基线 {decl}"


# ---------- 口径自证 ----------

def test_strip_var_calls_semantics():
    """剥 var(…) 段：token 引用 + 死回退不计债；括号外裸值仍计。"""
    assert strip_var_calls("color: var(--danger, #e5484d);") == "color: ;"
    assert strip_var_calls("color: var(--x, var(--y, rgba(0,0,0,.2)));") == "color: ;"
    assert "#e5484d" in strip_var_calls("color: #e5484d; border-color: var(--b)")


def test_demo_pages_exempt(tmp_path):
    """pages/demo 整页豁免（⑩/⑪ 同口径先例）：demo 内裸值不计数。"""
    demo = tmp_path / "pages" / "demo"
    demo.mkdir(parents=True)
    (demo / "index.wxss").write_text(".a{color:#fff;font-size:23rpx;background:rgba(0,0,0,.5)}", encoding="utf-8")
    counts, near = scan_debt(str(tmp_path))
    assert dict(counts) == {}
    assert not near


# ---------- 变异自证 ----------

def _fake_mp(tmp_path, css):
    page = tmp_path / "pages" / "probe"
    page.mkdir(parents=True)
    (page / "index.wxss").write_text(css, encoding="utf-8")
    return page


@pytest.fixture
def _zero_baseline():
    return {"debt_value_ratchet": {"values": ["hex::0", "rgba::0", "font_size::0", "spacing::0"]},
            "debt_near_color_ledger": {"values": []}}


def test_mutation_new_bare_hex_fails(tmp_path, _zero_baseline):
    """基线 0 时新增 1 个裸 hex → 必须 FAIL（禁新增）。"""
    _fake_mp(tmp_path, ".a{color:#ffffff}")
    probs = "\n".join(check_design_debt(_zero_baseline, str(tmp_path)))
    assert "hex 新增" in probs


def test_mutation_unlowered_baseline_fails(tmp_path, _zero_baseline):
    """整改清零但基线未同步下压（decl>real）→ 必须 FAIL（改了必见，同⑫空转语义）。"""
    _fake_mp(tmp_path, ".a{color: var(--x)}")
    guards = {"debt_value_ratchet": {"values": ["hex::5", "rgba::0", "font_size::0", "spacing::0"]},
              "debt_near_color_ledger": {"values": []}}
    probs = "\n".join(check_design_debt(guards, str(tmp_path)))
    assert "hex 已下压" in probs


def test_mutation_spacing_offladder_fails(tmp_path, _zero_baseline):
    """裸间距离阶梯（6rpx 非 4 倍数档）→ spacing 必须 FAIL；阶梯等值/999rpx pill/0/auto 不计债。"""
    _fake_mp(tmp_path, ".a{padding:6rpx} .b{margin:16rpx; border-radius:999rpx} .c{margin:0 auto}")
    probs = "\n".join(check_design_debt(_zero_baseline, str(tmp_path)))
    assert "spacing 新增" in probs


def test_spacing_ladder_equalvalue_exempt(tmp_path, _zero_baseline):
    """老板裁定「只纳离阶梯」：等值绕行（裸 16rpx=sp-sm）不入 spacing 计数。"""
    _fake_mp(tmp_path, ".b{padding:16rpx 32rpx; border-top-left-radius:24rpx; border-radius:999rpx; margin:0 auto}")
    counts, _ = scan_debt(str(tmp_path))
    assert counts.get("spacing", 0) == 0


def test_mutation_near_color_new_fails(tmp_path, _zero_baseline):
    """近亲色 #e53935 裸值新增、台账为空 → 必须 FAIL（功能性色彩铁律）。"""
    _fake_mp(tmp_path, ".a{color:#E53935}")
    probs = "\n".join(check_design_debt(_zero_baseline, str(tmp_path)))
    assert "近亲色 #e53935" in probs


def test_mutation_near_ledger_idle_fails(tmp_path, _zero_baseline):
    """台账挂账的文件已无命中（空转）→ 必须 FAIL（防僵尸条目）。"""
    _fake_mp(tmp_path, ".a{color: var(--danger)}")
    idle_rel = _disp(str(tmp_path / "pages" / "probe" / "index.wxss"))
    guards = {"debt_value_ratchet": {"values": ["hex::0", "rgba::0", "font_size::0", "spacing::0"]},
              "debt_near_color_ledger": {"values": [f"{idle_rel}::#e5484d::已整改未删行"]}}
    probs = "\n".join(check_design_debt(guards, str(tmp_path)))
    assert "空转" in probs


def test_missing_guards_keys_fail_closed():
    """guards 缺 debt_* 键 → 报「将空转」而非静默绿（与⑩标尺派生同族语义）。"""
    probs = check_design_debt({}, MP_DIR)
    assert len(probs) == 1 and "空转" in probs[0]


# ---------- ⑱ 主题色字面量泄漏守卫 ----------

def _var_token_names():
    names = set()
    for v in load_variable_theme_tokens().values():
        names.update(v)
    return names


def test_theme_literal_leak_real_repo_green():
    """真实仓库 + 真实 theme_literal_ledger 必须零问题（起闸即对账）。"""
    probs = check_theme_literal_leak(_real_guards(), MP_DIR)
    assert probs == [], "⑱ 起闸即红：\n" + "\n".join(probs)


def test_theme_literal_variable_token_scope():
    """口径自证：跨主题可变 token 入表（--brand/--bg-surface/--danger-weak），
    恒值 token 不入表（--white/--danger 全主题单一取值），否则纯白族命中会淹没信号。"""
    names = _var_token_names()
    assert {"--brand", "--bg-surface", "--danger-weak"} <= names
    assert "--white" not in names and "--danger" not in names


def test_theme_literal_scan_covers_components():
    """扫描面自证：⑱ 必须覆盖 components/**（⑮ 完全不扫的面，首批 5 处泄漏正落在此）。"""
    rels = [rel for _p, rel in iter_theme_literal_wxss(MP_DIR)]
    assert any(r.startswith("miniprogram/components/") for r in rels)
    assert any(r.startswith("miniprogram/pages/") for r in rels)
    assert not any("/pages/demo/" in r for r in rels)


def test_theme_literal_ignores_alpha(tmp_path):
    """忽略 alpha 自证：alpha 与任何档位都不同的裸值仍须命中（首批缺陷形态）。"""
    themes = tmp_path / "styles" / "themes"
    themes.mkdir(parents=True)
    (themes / "_base.wxss").write_text("page{--brand:#EF3340;}", encoding="utf-8")
    (themes / "t1.wxss").write_text(".theme-olive{--brand:#525C3B;}", encoding="utf-8")
    mp = tmp_path / "miniprogram"
    comp = mp / "components" / "probe"
    comp.mkdir(parents=True)
    (comp / "index.wxss").write_text(".a{box-shadow:0 0 6rpx rgba(239,51,64,0.99)}", encoding="utf-8")
    hits, _detail = scan_theme_literal_hits(str(mp), themes_dir=str(themes))
    assert hits, "alpha=0.99 与两档 alpha（1 / 1）均不同，忽略 alpha 的判据仍必须命中"


def test_theme_literal_norm_and_triple():
    """归一自证：#FFF/#ffffff 同键；rgba 去空格且 alpha 归一；非色值返回 None。"""
    assert norm_color("#FFF") == norm_color("#ffffff") == "#ffffff"
    assert norm_color("rgba(255, 255, 255, .85)") == "rgba(255,255,255,0.85)"
    assert rgb_triple("rgba(239,51,64,0.99)") == (239, 51, 64)
    assert norm_color("12px") is None and rgb_triple("transparent") is None


def test_theme_literal_strips_var_fallback(tmp_path):
    """var() 回退自证：`var(--x, #ef3340)` 不计命中（同 ⑮「已用 token + 死回退」口径）。"""
    themes = tmp_path / "styles" / "themes"
    themes.mkdir(parents=True)
    (themes / "_base.wxss").write_text("page{--brand:#EF3340;}", encoding="utf-8")
    (themes / "t1.wxss").write_text(".theme-olive{--brand:#525C3B;}", encoding="utf-8")
    mp = tmp_path / "miniprogram"
    comp = mp / "components" / "probe"
    comp.mkdir(parents=True)
    (comp / "index.wxss").write_text(".a{background:var(--brand,#ef3340)} .b{color:#ef3340}", encoding="utf-8")
    hits, detail = scan_theme_literal_hits(str(mp), themes_dir=str(themes))
    assert sum(hits.values()) == 1, f"仅 .b 的裸值应计入，实际 {dict(hits)}"


def test_theme_literal_leak_catches_new():
    """变异自证：台账清空 → 真实仓库存量必须被抓（防守卫空壳）。"""
    guards = dict(_real_guards())
    guards["theme_literal_ledger"] = {"values": []}
    guards["theme_literal_exempt"] = {"values": []}
    probs = check_theme_literal_leak(guards, MP_DIR)
    # ⑮ 裸值清零后 5 键随 token 化退出 ⑱ 命中面，存量 17→12 组（余 12 组全在 components/**，
    # 属永久误报并由 theme_literal_exempt 收编）。两表清空后这 12 组必须全被抓。
    assert len(probs) >= 12, f"存量 12 组应全被抓，实际 {len(probs)}"
    assert any("s-button" in p and "rgba(255,255,255,0.14)" in p for p in probs), probs[:3]
    assert not any("rgba(227,77,89" in p for p in probs), \
        "裁-16 后 --danger 族三处应已 token 化，台账清空也不该再命中"


def test_theme_literal_leak_ledger_idle_fails():
    """空转自证：台账条目已无命中 → 必须 FAIL（防僵尸条目）。"""
    guards = dict(_real_guards())
    guards["theme_literal_ledger"] = {
        "values": ["miniprogram/pages/notification/index.wxss::#abcdef::1::已整改未删行"]}
    probs = "\n".join(check_theme_literal_leak(guards, MP_DIR))
    assert "空转" in probs


def test_theme_literal_leak_missing_key_fail_closed():
    """guards 缺 theme_literal_ledger 键 → 报「将空转」而非静默绿（同⑮语义）。"""
    probs = check_theme_literal_leak({}, MP_DIR)
    assert len(probs) == 1 and "空转" in probs[0]


def test_theme_literal_ledger_parse():
    """台账解析自证：`文件::色值::条数::理由` → Counter，条数非整数行跳过。"""
    c = parse_theme_literal_ledger(["a.wxss::#ffffff::3::理由含::双冒号", "b.wxss::#fff::x::坏行"])
    assert c[("a.wxss", "#ffffff")] == 3
    assert ("b.wxss", "#fff") not in c


# ---------- 接线自证 ----------

def test_pages_mode_routes_rule_15(tmp_path, monkeypatch):
    """validate_design(pages_mode) 必须消费 ⑮：假树含 1 裸 hex + 基线 0 → 明细须含⑮。

    撤掉 validate_design 中 check_design_debt 挂载行，本测即红（接线防空壳）。
    """
    import validate_design

    mp = tmp_path / "miniprogram"
    _fake_mp(mp, ".a{color:#ffffff}")
    real = dict(_real_guards())
    real["debt_value_ratchet"] = {"values": ["hex::0", "rgba::0", "font_size::0", "spacing::0"]}
    real["debt_near_color_ledger"] = {"values": []}
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", real)
    monkeypatch.setattr(validate_design, "MINIPROGRAM_DIR", str(mp))
    monkeypatch.setattr(validate_design, "PAGES_DIR", str(mp / "pages"))
    ok, probs = validate_design.validate_design(pages_mode=True)
    assert not ok
    assert any("⑮裸值棘轮" in p and "hex 新增" in p for p in probs), probs


def test_pages_mode_routes_rule_18(tmp_path, monkeypatch):
    """validate_design(pages_mode) 必须消费 ⑱：假树 components/ 内写品牌红裸值 → 明细须含⑱。

    同时证互补性：该裸值落在 components/**，⑮ 不扫此面故不报，只有 ⑱ 报。
    撤掉 validate_design 中 check_theme_literal_leak 挂载行，本测即红（接线防空壳）。
    """
    import validate_design

    mp = tmp_path / "miniprogram"
    comp = mp / "components" / "probe"
    comp.mkdir(parents=True)
    (comp / "index.wxss").write_text(".a{box-shadow:0 0 6rpx rgba(239,51,64,0.35)}", encoding="utf-8")
    (mp / "pages").mkdir()
    real = dict(_real_guards())
    real["debt_value_ratchet"] = {"values": ["hex::0", "rgba::0", "font_size::0", "spacing::0"]}
    real["debt_near_color_ledger"] = {"values": []}
    real["theme_literal_ledger"] = {"values": []}
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", real)
    monkeypatch.setattr(validate_design, "MINIPROGRAM_DIR", str(mp))
    monkeypatch.setattr(validate_design, "PAGES_DIR", str(mp / "pages"))
    ok, probs = validate_design.validate_design(pages_mode=True)
    assert not ok
    assert any("⑱主题色泄漏" in p for p in probs), probs
    assert not any("⑮裸值棘轮" in p for p in probs), "components/ 不在 ⑮ 面，⑮ 不应报"
