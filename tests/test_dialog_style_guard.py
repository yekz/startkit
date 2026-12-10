# -*- coding: utf-8 -*-
"""弹层样式规范守卫（tools/validate_dialog_style.py）测试。

对应方案：`docs/方案/2026-09-12-弹层边距与样式规范收口实施.md`
（老板 2026-09-12 裁定决策三 A：加三道守卫——弹层边距规范集 / z-index 档位白名单 /
新增自造弹层须走原语或登记豁免）。

守卫内容（规范源 = docs/design/小程序端/组件库设计-V3.1.md §七 7/8）：
  ① 底部弹层 padding = var(--sp-card-pad-y) var(--sp-lg)（40×32）+ safe-bottom；
     对话框 = var(--sp-xl) var(--sp-card-pad-y)（48×40）
  ② fixed 全局层 z-index ≥ 60 只许用档位 {60,70,72,80,90}（豁免水印/调试徽章）
  ③ 页面自造弹层（.xxx-mask/.xxx-panel/.xxx-sheet/.xxx-modal-*）须登记 SHEET_EXEMPT
     或走 s-sheet/s-dialog/s-modal padded 原语；-card 结尾是卡片容器不触发

守卫的守卫（本文件）：探针 feed 已知违规必须被抓（防守卫空壳）+ 真实仓库零误报 +
豁免选择器不误报（防守卫滥杀逼人绕过）。
"""
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from pathlib import Path

from validate_dialog_style import (  # noqa: E402
    LANDSCAPE_GEOMETRY_VARS,
    SHEET_EXEMPT,
    scan_landscape_overlays,
    scan_wxss,
)

MP = os.path.join(ROOT, "miniprogram")


def _scan_text(tmp_path, text, rel="pages/probe/probe.wxss"):
    """把 CSS 文本写进探针文件并扫描，返回问题列表。

    rel_override 使探针文件按 pages/ 页面口经判定（规则①③只对页面生效），
    探针不写真实 pages/，避免残留污染主题白名单/清单对账（教训见 G-D7c 探针迁移）。
    """
    probe = tmp_path / "probe.wxss"
    probe.write_text(text, encoding="utf-8")
    problems = []
    scan_wxss(probe, problems, rel_override=rel)
    return problems


# ── ① 全量通过（守卫在工作，不是空跑） ─────────────────────

def test_dialog_style_full_scan_passes():
    """全量扫 miniprogram/ 必须 0 违规（本轮收口完成后基线）。"""
    problems = []
    for base, _dirs, files in os.walk(MP):
        for fn in files:
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(base, fn)
            if "/themes/" in path.replace(os.sep, "/"):
                continue
            scan_wxss(Path(path), problems)
    assert not problems, "弹层样式规范全量基线违规：\n%s" % "\n".join(problems)


# ── ② 探针：三类违规必须被抓（守卫不是空壳） ────────────────

def test_bottom_sheet_padding_violation_caught(tmp_path):
    """底部弹层 padding 非 40×32 必须被抓（规则①）。"""
    problems = _scan_text(
        tmp_path,
        ".probe-panel { padding: 24rpx 32rpx; position: fixed; z-index: 80; }\n",
    )
    assert any("[边距]" in p and ".probe-panel" in p for p in problems), (
        f"底部弹层边距违规未被抓——规则①是空壳: {problems}"
    )


def test_bottom_sheet_padding_standard_ok(tmp_path):
    """规范写法（40×32 + safe-bottom calc）不得误报（规则①正例）。"""
    problems = _scan_text(
        tmp_path,
        ".probe-panel { padding: var(--sp-card-pad-y) var(--sp-lg) "
        "calc(var(--sp-card-pad-y) + env(safe-area-inset-bottom)); }\n",
    )
    # 规则①不误报规范边距（[自造弹层]是规则③预期报错：探针未登记豁免，与此断言无关）
    assert not any("[边距]" in p for p in problems), f"规范弹层边距被误报: {problems}"


def test_zindex_out_of_whitelist_caught(tmp_path):
    """fixed 全局层 z-index 越档（如 999/71）必须被抓（规则②）。"""
    problems = _scan_text(
        tmp_path,
        ".probe-modal { position: fixed; z-index: 999; }\n",
    )
    assert any("[z-index]" in p and "999" in p for p in problems), (
        f"z-index 越档未被抓——规则②是空壳: {problems}"
    )


def test_zindex_whitelist_level_ok(tmp_path):
    """白名单档位（80 等）不得误报（规则②正例）。"""
    problems = _scan_text(
        tmp_path,
        ".probe-modal { position: fixed; z-index: 80; }\n",
    )
    # 规则③可能报自造弹层，但绝不允许报 z-index 越档
    assert not any("[z-index]" in p for p in problems), f"白名单档位被误报: {problems}"


def test_self_made_dialog_unregistered_caught(tmp_path):
    """页面自造弹层（.xxx-mask/.xxx-panel 对）未登记豁免必须被抓（规则③）。"""
    problems = _scan_text(
        tmp_path,
        ".probe-mask { position: fixed; z-index: 80; }\n"
        ".probe-panel { padding: var(--sp-card-pad-y) var(--sp-lg); }\n",
    )
    assert any("[自造弹层]" in p and ".probe-mask" in p for p in problems), (
        f"未登记自造弹层未被抓——规则③是空壳: {problems}"
    )


# ── ③ 真实仓库零误报（守卫滥杀会逼人绕过守卫） ──────────────

def _scan_real_wxss(rel_pref):
    problems = []
    base = os.path.join(MP, *rel_pref.split("/"))
    for _base, _dirs, files in os.walk(base):
        for fn in files:
            if not fn.endswith(".wxss"):
                continue
            scan_wxss(Path(os.path.join(_base, fn)), problems)
    return problems


def test_card_container_not_flagged_as_dialog():
    """-card 结尾是卡片容器非弹层，不得被规则③报为自造弹层。"""
    problems = _scan_real_wxss("pages")
    card_hits = [p for p in problems if "-card" in p]
    assert not card_hits, f"卡片容器被误报为自造弹层: {card_hits}"


def test_registered_exempt_dialogs_not_flagged():
    """SHEET_EXEMPT 已登记的自造弹层（punch-modal / ask-card / ls-sheet 等）不得误报。"""
    problems = []
    seen_paths = set()
    for key in SHEET_EXEMPT:
        rel_path = key.split("#", 1)[0]
        if rel_path in seen_paths:
            continue
        seen_paths.add(rel_path)
        full = os.path.join(MP, *rel_path.split("/")) + ".wxss"
        if not os.path.isfile(full):
            continue
        scan_wxss(Path(full), problems)
    assert not problems, f"已登记豁免的自造弹层被误报（豁免失效?）: {problems}"


# ── ③.5 规则④ 探针：.sheet-content 只许定义在 styles/sheet-content.wxss ──

def test_sheet_content_duplicate_definition_caught(tmp_path):
    """页面/组件 wxss 里第二份 .sheet-content 定义必须被抓（含复合选择器）。"""
    problems = _scan_text(
        tmp_path,
        ".sheet-content { padding-left: 24rpx; }\n"
        ".probe-body.sheet-content { padding-right: 24rpx; }\n",
    )
    hits = [p for p in problems if "[内容层]" in p]
    assert len(hits) >= 2, f"重复定义 .sheet-content 未被全抓——规则④是空壳: {problems}"


def test_sheet_content_source_not_flagged(tmp_path):
    """唯一定义源 styles/sheet-content.wxss 不得误报。"""
    probe = tmp_path / "sheet-content.wxss"
    probe.write_text(".sheet-content { padding-left: var(--sp-md); padding-right: var(--sp-md); }\n",
                     encoding="utf-8")
    problems = []
    scan_wxss(probe, problems, rel_override="styles/sheet-content.wxss")
    assert not [p for p in problems if "[内容层]" in p], f"唯一定义源被误报: {problems}"


# ── ⑤ 横屏页门面几何注入（pageOrientation: landscape，立项） ──
#   根因面：横屏页 rpx 基准随屏宽放大（竖屏 375px → 横屏 ~844px ≈ ×2.25），组件内以 rpx
#   写的几何会物理放大成巨块，故横屏页必须在门面宿主节点内联注入 px 几何变量——
#   `s-toast` 四变量与页面自造 `.ls-sheet` 早已按此「横屏 px 例外」处理。
#   `c71fcb6a`（09-27 C1-12 原生 showModal 归零）把 matrix_landscape 的确认弹窗换成
#   `<s-dialog>`，原生系统弹窗不吃 rpx，换成组件后 width:600rpx → ≈675px（占满 844px 屏宽）。
#   本规则钉的就是这一类回归：**换门面组件时忘带横屏覆写**。

import json  # noqa: E402  （规则⑤ 需读页面 index.json）

DIALOG_VARS = LANDSCAPE_GEOMETRY_VARS["s-dialog"]
TOAST_VARS = LANDSCAPE_GEOMETRY_VARS["s-toast"]


def _probe_page(tmp_path, wxml, orientation="landscape"):
    """造一个探针页目录（index.json + index.wxml）并按规则⑤扫描，返回问题列表。"""
    page = tmp_path / "probe"
    page.mkdir(exist_ok=True)
    cfg = {"navigationBarTitleText": "探针"}
    if orientation:
        cfg["pageOrientation"] = orientation
    (page / "index.json").write_text(json.dumps(cfg), encoding="utf-8")
    (page / "index.wxml").write_text(wxml, encoding="utf-8")
    problems = []
    scan_landscape_overlays(page, "pages/probe/probe", problems)
    return problems


def test_landscape_dialog_without_geometry_injection_caught(tmp_path):
    """横屏页渲染 <s-dialog> 但未注入几何变量必须被抓（规则⑤＝本次报障形态）。"""
    problems = _probe_page(
        tmp_path,
        '<view class="page-landscape">\n'
        '  <s-dialog visible="{{_cf.visible}}" title="发布排班" content="确定发布？" />\n'
        "</view>\n",
    )
    hits = [p for p in problems if "[横屏几何]" in p]
    assert len(hits) == 1, f"横屏页 s-dialog 未注入几何未被抓——规则⑤是空壳: {problems}"
    assert "--dialog-w" in hits[0], f"违规明细未点名缺失变量: {hits[0]}"


def test_landscape_dialog_injection_complete_ok(tmp_path):
    """注入齐全（宿主 style 含该门面全部几何变量）不得误报（规则⑤正例）。"""
    style = ";".join(f"{v}:20px" for v in DIALOG_VARS)
    problems = _probe_page(tmp_path, f'<s-dialog visible="{{{{_cf.visible}}}}" style="{style}"/>')
    assert not problems, f"已按横屏 px 例外注入的 s-dialog 被误报: {problems}"


def test_landscape_toast_partial_injection_caught(tmp_path):
    """横屏页 <s-toast> 只注入部分变量（缺 --toast-pad-x）必须被抓并点名缺哪个。"""
    missing = TOAST_VARS[-1]
    style = ";".join(f"{v}:12px" for v in TOAST_VARS[:-1])
    problems = _probe_page(tmp_path, f'<s-toast id="s-toast" style="{style}"/>')
    hits = [p for p in problems if "[横屏几何]" in p]
    assert len(hits) == 1, f"横屏 toast 漏注入变量未被抓: {problems}"
    assert missing in hits[0], f"违规明细未点名缺失变量 {missing}: {hits[0]}"


def test_portrait_page_not_flagged(tmp_path):
    """竖屏页（无 pageOrientation）渲染 s-dialog 不注入几何属正常，禁误报（滥杀会逼人绕过守卫）。"""
    problems = _probe_page(tmp_path, '<s-dialog visible="{{_cf.visible}}" title="报废"/>',
                           orientation=None)
    assert not problems, f"竖屏页被横屏几何规则误报: {problems}"


def test_landscape_geometry_multiline_tag_and_split_attrs_caught(tmp_path):
    """跨行属性标签同样要判（本次报障的 <s-dialog> 就是 8 行写法）。"""
    problems = _probe_page(
        tmp_path,
        "<s-dialog\n"
        "  visible=\"{{_cf.visible}}\"\n"
        "  title=\"{{_cf.title}}\"\n"
        "  bind:confirm=\"_cfOk\"\n"
        "/>\n",
    )
    assert any("[横屏几何]" in p for p in problems), f"跨行标签未被扫到: {problems}"


def test_landscape_geometry_real_repo_baseline_passes():
    """现盘全量：每个 pageOrientation=landscape 页渲染的 s-dialog/s-toast 均已注入几何（本次修复的落地证明）。"""
    problems = []
    for cfg in sorted((Path(MP) / "pages").rglob("index.json")):
        try:
            data = json.loads(cfg.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            continue
        if data.get("pageOrientation") != "landscape":
            continue
        scan_landscape_overlays(cfg.parent, cfg.parent.relative_to(MP).as_posix(), problems)
    assert not problems, "横屏页门面几何注入基线违规：\n%s" % "\n".join(problems)


# ── ④ 守卫的守卫：路由接入（页面/组件 wxss 变更 → 弹层守卫增量） ──

@pytest.mark.parametrize("file", [
    "miniprogram/pages/workbench/workbench.wxss",
    "miniprogram/components/s-sheet/index.wxss",
    # 规则⑤：横屏几何判据读的是页面 index.wxml 与 index.json，二者变更同样必须触发本守卫
    "miniprogram/pages/attendance/matrix_landscape/index.wxml",
    "miniprogram/pages/attendance/matrix_landscape/index.json",
])
def test_route_dialog_guard_fires(file):
    """页面/组件 wxss 与横屏页 wxml/json 变更必须触发 validate_dialog_style --files 增量。"""
    from ssot_route import route_staged
    cmds = [c for c, _ in route_staged([file])]
    assert any("validate_dialog_style.py --files" in c for c in cmds), (
        f"{file} 变更未触发弹层守卫增量: {cmds}"
    )


def test_route_dialog_guard_not_fires_for_docs():
    """纯文档变更不得触发弹层守卫（精确路由：不圈无关扫描域）。"""
    from ssot_route import route_staged
    cmds = [c for c, _ in route_staged(["docs/设计/some.md"]) if "validate_dialog_style" in c]
    assert not cmds, f"文档变更误触发弹层守卫: {cmds}"