# -*- coding: utf-8 -*-
"""弹层底部主按钮上方间距守卫（tools/validate_sheet_action_gap.py）测试。

对应规范：`docs/design/小程序端/组件库设计-V3.1.md` §七 14
（老板 2026-09-12 裁定：弹层底部主按钮贴住内容区 → 全仓收口 + 立规范 + 加守卫）。

守卫内容：`<s-sheet>` 内容区最后一个 `<s-button>` 的上方垂直间距须 ≥ `--sp-md`（24rpx）。
合规来源三态（任一满足）：① 按钮 class `mtN`（N≥24）；② 父容器 gap / 横向 footer
margin-top / 首个子元素时的容器 padding-top；③ 前兄弟 margin-bottom（s-* 组件查根类）。

守卫的守卫（本文件）：已知违规探针必须被抓（防守卫空壳）+ 三种合规来源正例不误报
（防误杀逼人绕过）+ 真实仓库零误报 + 路由接入自证。
"""
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from pathlib import Path

from validate_sheet_action_gap import (  # noqa: E402
    MIN_GAP_RPX,
    check_wxml,
)

MP = os.path.join(ROOT, "miniprogram")


def _scan(tmp_path, wxml, wxss=None):
    """把探针 wxml（可选 wxss）写入临时目录并扫描，返回问题列表。

    探针不写真实 miniprogram/，避免残留污染（教训见 G-D7c 探针迁移）。
    """
    probe = tmp_path / "probe.wxml"
    probe.write_text(wxml, encoding="utf-8")
    if wxss is not None:
        (tmp_path / "probe.wxss").write_text(wxss, encoding="utf-8")
    problems = []
    check_wxml(probe, problems)
    return problems


# ── ① 全量通过（守卫在工作，不是空跑） ─────────────────────

def test_sheet_action_gap_full_scan_passes():
    """全量扫 miniprogram/ 必须 0 违规（本轮收口完成后基线）。"""
    problems = []
    for base, _dirs, files in os.walk(MP):
        for fn in files:
            if fn.endswith(".wxml"):
                check_wxml(Path(os.path.join(base, fn)), problems)
    assert not problems, "弹层按钮间距全量基线违规：\n%s" % "\n".join(problems)


# ── ② 探针：违规必须被抓（守卫不是空壳） ────────────────────
# 注： 规则②（内容层 sheet-content）上线后，间距探针的内容根统一挂
# sheet-content，保持「每个探针只有目标变量违规」，避免间距/内容层双报混淆。

def test_no_gap_caught(tmp_path):
    """按钮前是表单、无任何间距来源 → 必须被抓。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="sheet-content">'
        '<view class="probe-form">内容</view>'
        '<s-button block text="保存"></s-button>'
        "</view>"
        "</s-sheet>",
    )
    assert any("弹层按钮间距" in p for p in problems), (
        f"无间距弹层未被抓——守卫是空壳: {problems}"
    )


def test_mt16_insufficient_caught(tmp_path):
    """class="mt16"（< 24rpx）不得算合规。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="sheet-content">'
        '<view class="probe-form">内容</view>'
        '<s-button class="mt16" block text="保存"></s-button>'
        "</view>"
        "</s-sheet>",
    )
    assert any("弹层按钮间距" in p for p in problems), (
        f"mt16 低于阈值却未被抓: {problems}"
    )


def test_container_gap_below_threshold_caught(tmp_path):
    """容器 gap=16rpx（< 24rpx）不得算合规。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="probe-body sheet-content">'
        '<view class="probe-form">内容</view>'
        '<s-button block text="保存"></s-button>'
        "</view>"
        "</s-sheet>",
        '.probe-body { display: flex; flex-direction: column; gap: 16rpx; }\n',
    )
    assert any("弹层按钮间距" in p for p in problems), (
        f"gap=16rpx 低于阈值却未被抓: {problems}"
    )


# ── ③ 探针：三种合规来源正例不得误报 ───────────────────────

def test_mt24_ok(tmp_path):
    """按钮自身 class="mt24" 合规。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="sheet-content">'
        '<view class="probe-form">内容</view>'
        '<s-button class="mt24" block text="保存"></s-button>'
        "</view>"
        "</s-sheet>",
    )
    assert not problems, f"mt24 正例被误报: {problems}"


def test_container_gap_ok(tmp_path):
    """容器（按钮非首个子元素）gap = 24rpx 合规。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="probe-body sheet-content">'
        '<view class="probe-form">内容</view>'
        '<s-button block text="保存"></s-button>'
        "</view>"
        "</s-sheet>",
        ".probe-body { display: flex; flex-direction: column; gap: var(--sp-md); }\n",
    )
    assert not problems, f"容器 gap=var(--sp-md) 正例被误报: {problems}"


def test_prev_sibling_margin_bottom_ok(tmp_path):
    """前兄弟静态类 margin-bottom = 24rpx 合规。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="sheet-content">'
        '<view class="probe-form">内容</view>'
        '<s-button block text="保存"></s-button>'
        "</view>"
        "</s-sheet>",
        ".probe-form { margin-bottom: var(--sp-md); }\n",
    )
    assert not problems, f"前兄弟 margin-bottom 正例被误报: {problems}"


def test_horizontal_footer_margin_top_ok(tmp_path):
    """横向 footer 容器 margin-top = 24rpx 合规。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="sheet-content">'
        '<view class="probe-form">内容</view>'
        '<view class="probe-foot">'
        '<s-button block text="保存"></s-button>'
        "</view>"
        "</view>"
        "</s-sheet>",
        ".probe-foot { display: flex; margin-top: var(--sp-md); }\n",
    )
    assert not problems, f"横向 footer margin-top 正例被误报: {problems}"


# ── ③.5 规则② 探针：s-sheet 内容根必须挂 sheet-content（，内容与标题同线 32） ──

def test_content_layer_missing_caught(tmp_path):
    """s-sheet 内容根裸 view 未挂 sheet-content → 必须被抓。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针"><view class="probe-form">内容</view></s-sheet>',
    )
    assert any("弹层内容层" in p for p in problems), (
        f"内容根未挂 sheet-content 未被抓——规则②是空壳: {problems}"
    )


def test_content_layer_class_ok(tmp_path):
    """内容根挂 sheet-content 不得误报（无按钮时也不应有任何问题）。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针"><view class="sheet-content">内容</view></s-sheet>',
    )
    assert not problems, f"sheet-content 正例被误报: {problems}"


def test_content_layer_multiple_roots_each_classed_ok(tmp_path):
    """多个并列内容根各自挂类合规；漏挂一个须被抓。"""
    ok = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="sheet-content">a</view>'
        '<view class="sheet-content">b</view>'
        "</s-sheet>",
    )
    assert not [p for p in ok if "弹层内容层" in p], f"并列挂类正例被误报: {ok}"

    bad = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="sheet-content">a</view>'
        '<view class="probe-naked">b</view>'
        "</s-sheet>",
    )
    content_hits = [p for p in bad if "弹层内容层" in p]
    assert len(content_hits) == 1, f"并列根漏挂 1 个却报 {len(content_hits)}: {bad}"


def test_content_layer_block_transparent(tmp_path):
    """<block> 自身不查、穿透查内部元素：内挂类合规 / 内裸节点须被抓。"""
    ok = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<block wx:if="{{x}}"><view class="sheet-content">a</view></block>'
        "</s-sheet>",
    )
    assert not [p for p in ok if "弹层内容层" in p], f"block 内挂类正例被误报: {ok}"

    bad = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<block wx:if="{{x}}"><view class="probe-naked">a</view></block>'
        "</s-sheet>",
    )
    assert any("弹层内容层" in p for p in bad), f"block 内裸节点漏网: {bad}"


def test_content_layer_slot_whitelisted(tmp_path):
    """派生组件的 <slot> 投射位白名单，不得要求挂类。"""
    problems = _scan(
        tmp_path,
        '<s-sheet title="探针">'
        '<view class="sheet-content"><view class="probe-list"></view></view>'
        '<slot name="content" />'
        "</s-sheet>",
    )
    assert not [p for p in problems if "弹层内容层" in p], f"slot 白名单失效: {problems}"


# ── ④ 阈值单源：数值来自 _base.wxss 派生 ──────────────────

def test_threshold_is_sp_md():
    """MIN_GAP_RPX 应等于 --sp-md 的 rpx 值（token 单源，不手抄）。"""
    from validate_sheet_action_gap import SP
    assert "--sp-md" in SP, "token 派生集缺 --sp-md（_base.wxss 改名了？）"
    assert MIN_GAP_RPX == SP["--sp-md"], (
        f"阈值 {MIN_GAP_RPX} 与 --sp-md={SP['--sp-md']} 不一致"
    )


# ── ⑤ 守卫的守卫：路由接入（弹层结构 / wxss 间距声明变更 → 全量重扫） ──

@pytest.mark.parametrize("file", [
    "miniprogram/pages/member/index.wxml",
    "miniprogram/pages/member/index.wxss",
    "miniprogram/components/s-sheet/index.wxss",
])
def test_route_sheet_action_gap_fires(file):
    """弹层 wxml / 任一 wxss 变更必须触发弹层按钮间距守卫（全量）。"""
    from ssot_route import route_staged
    cmds = [c for c, _ in route_staged([file])]
    assert any("validate_sheet_action_gap.py" in c for c in cmds), (
        f"{file} 变更未触发弹层按钮间距守卫: {cmds}"
    )


def test_route_sheet_action_gap_not_fires_for_docs():
    """纯文档变更不得触发弹层按钮间距守卫（精确路由：不圈无关扫描域）。"""
    from ssot_route import route_staged
    cmds = [c for c, _ in route_staged(["docs/方案/some.md"])
            if "validate_sheet_action_gap" in c]
    assert not cmds, f"文档变更误触发弹层按钮间距守卫: {cmds}"
