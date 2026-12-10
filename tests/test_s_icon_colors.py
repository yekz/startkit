# -*- coding: utf-8 -*-
"""s-icon 语义色名守卫（2026-09-12 建）。

背景：s-icon 图标走 ``<image>`` 渲染 base64 data URI SVG——**独立文档**。组件的
color 属性最终拼进 ``fill="..."``，而 CSS 变量（``var(--success)``）在独立图片文档里
不解析（与组件顶部注释 currentColor「不继承父样式」同理），传 var() 会静默落黑。
故 s-icon 支持**语义色名**（如 ``color="success"``），在组件内 resolve 为实际色值。

SSOT 锚定：语义色值必须与 ``miniprogram/styles/themes/_base.wxss`` 的
``--{name}`` 定义一致（主题系统的单一定义源）。本守卫防两处漂移：
  1. ``components/s-icon/index.ts`` 的 ``SEMANTIC_COLORS`` 与 ``_base.wxss`` 定义不一致；
  2. ``SEMANTIC_COLORS`` 里的名字在 ``_base.wxss`` 里没有对应 ``--{name}``（幽灵语义色）。

另外守卫 ``color`` 不落 var()——调用方若传 ``var(--success)`` 到 data URI 独立文档里
一样会落黑，属契约违例（demo 页 2026-09-12 已从 var() 改为语义名 success）。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE_WXSS = os.path.join(ROOT, "miniprogram", "styles", "themes", "_base.wxss")
S_ICON_TS = os.path.join(ROOT, "miniprogram", "components", "s-icon", "index.ts")

# 组件内 SEMANTIC_COLORS 块：success: '#22c55e'
SEMANTIC_BLOCK_RE = re.compile(
    r"const SEMANTIC_COLORS:\s*Record<string,\s*string>\s*=\s*\{(.*?)\}", re.S
)
ENTRY_RE = re.compile(r"([A-Za-z0-9_-]+)\s*:\s*'([^']+)'")


def _read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def _wxss_decl(name):
    """_base.wxss 中 --{name}: <value> 的值（含 var() 链，返回原文）。"""
    text = _read(BASE_WXSS)
    m = re.search(rf"--{name}\s*:\s*([^;]+);", text)
    return m.group(1).strip() if m else None


def _component_entries():
    text = _read(S_ICON_TS)
    block = SEMANTIC_BLOCK_RE.search(text)
    assert block, "s-icon/index.ts 应含 SEMANTIC_COLORS 块"
    return dict(ENTRY_RE.findall(block.group(1)))


def test_semantic_colors_anchor_to_base_wxss():
    """语义色名必须锚定 _base.wxss 的 --{name}，且值严格一致（防漂移）。"""
    entries = _component_entries()
    assert entries, "SEMANTIC_COLORS 不应为空"
    for name, value in entries.items():
        declared = _wxss_decl(name)
        assert declared, f"语义色名 {name} 在 _base.wxss 无对应 --{name} 定义（幽灵语义色）"
        # 允许主题侧是纯 hex；若是 var() 链（如 --success: var(--td-success)）则提示但以声明为准，
        # 当前 _base.wxss --success 是字面值。严格判字面相等，任何格式漂移都显式暴露。
        literal = re.sub(r"\s+", "", declared)
        assert literal == value, (
            f"s-icon SEMANTIC_COLORS.{name}={value} 与 _base.wxss --{name}={declared} 不一致，"
            "语义色值必须与主题单一定义源同步"
        )


def test_no_var_color_in_semantic_colors():
    """语义色值必须是字面色（hex），禁止把 var() 写进独立文档的 fill。"""
    for name, value in _component_entries().items():
        assert re.fullmatch(r"#[0-9a-fA-F]{3,8}", value), (
            f"SEMANTIC_COLORS.{name}={value} 应为字面 hex（var() 在 data URI 独立文档不解析）"
        )