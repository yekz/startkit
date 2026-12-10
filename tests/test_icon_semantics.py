# -*- coding: utf-8 -*-
"""s-icon 图标形状关键帧守卫（G-ICON，2026-09-30 建）。

背景：s-icon 图标以 `data:image/svg+xml` 内联渲染（base64 data URI），形状语义全落在
`ICON_PATHS` 的 path `d` 串里。这类内联图标是既有守卫的盲区——
`tests/test_components.py` 只查宿主 display 与结构、`tools/validate_design.py` 只查 token
与尺度、`tools/check_ghost_tokens.py` 只查 `var()` 定义，均**不解析 SVG path 内容**；
渲染用例（如空态）只断数据态、不断视觉形状。2026-09-12 老板即在此翻车：workbench 今日空态
图标注释声称「对勾圆」，实际 path 是 Material warning 警告三角，线上长期渲染成感叹号、
语义与「今日暂无待办」正相反。

本闸 = 「形状关键帧」静态断言：把每个图标名的 path（空白规整后）摘要钉进 KEYFRAMES，
一旦 path 被改动（手抖、重绘、误用他形）即失配报错，逼迫改动者显式重新 bless——
把「人眼核对形状」变成机器闸，防同类「形状与语义不符」静默复发。

口径与 test_s_icon_colors.py 同源：直接静态解析 ts 源文本，禁引入组件渲染。
新增/删除图标名必须同步 KEYFRAMES（缺登记或登记项已不存在均 fail-closed）。

摘要口径：SHA-1 of `re.sub(r"\\s+", " ", d).strip()` 前 12 hex（path 内空白折叠为单空格）。
"""
import hashlib
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S_ICON_TS = os.path.join(ROOT, "miniprogram", "components", "s-icon", "index.ts")

ICON_BLOCK_RE = re.compile(r"const ICON_PATHS:.*?=\s*\{(.*?)\n\};", re.S)
# 顶层图标条目：name: '单 path'  或  name: { d: '...', rule: '...' }（对象无嵌套花括号）。
# 非贪婪 + [^{}]*? 保证对象整体被消费，其内 rule:/d: 子键不会被当作独立图标名再匹配一次。
ICON_ENTRY_RE = re.compile(
    r"(['\"]?[\w-]+['\"]?)\s*:\s*(?:'([^']+)'|\{[^{}]*?\bd:\s*'([^']+)'[^{}]*?\})"
)

# 形状关键帧（图标名 → path 摘要）。改动 path 即失配；重新 bless 时同步刷新此表。
KEYFRAMES = {
    "team": "e4b302f35dee",
    "back": "70d7162e529b",
    "usergroup": "730186c7ad1c",
    "calendar": "3571dd1dde1f",
    "check-circle": "919bd0dcca50",
    "check": "6d5af954dd66",
    "wechat": "743a86f1e769",
    # 逐字核对过 path＝Material alert-circle／error_outline 标准形（外圆环＋内圆相消成孔＋「!」两枚矩形），
    # 与图标名和组件头注声明的语义一致（细圆环感叹号，非  那枚「注释说对勾圆、实为警告三角」的翻车形）。
    "alert-circle": "1873c82c9701",
}


def _norm(d):
    return re.sub(r"\s+", " ", d).strip()


def _digest(d):
    return hashlib.sha1(_norm(d).encode("utf-8")).hexdigest()[:12]


def icon_keyframes(src):
    """从 s-icon 源文本解析 {图标名: path 摘要}。"""
    block = ICON_BLOCK_RE.search(src)
    assert block, "s-icon/index.ts 应含 ICON_PATHS 块（守卫面失效，须同步更新本正则）"
    out = {}
    for key, s, o in ICON_ENTRY_RE.findall(block.group(1)):
        name = key.strip("'\"")
        out[name] = _digest(s or o)
    return out


def check_icon_semantics(src, registry):
    """返回 (说明) 列表；空 = 全部图标形状与关键帧一致。新增/删除/改形均在此暴露。"""
    current = icon_keyframes(src)
    problems = []
    for name, digest in sorted(current.items()):
        if name not in registry:
            problems.append(f"图标 {name} 未登记关键帧（新形状须显式 bless 进 KEYFRAMES）")
        elif registry[name] != digest:
            problems.append(
                f"图标 {name} path 摘要 {digest} ≠ 关键帧 {registry[name]}"
                "（形状被改动——确认语义正确后刷新 KEYFRAMES）"
            )
    for name in sorted(set(registry) - set(current)):
        problems.append(f"关键帧登记的图标 {name} 在 ICON_PATHS 中已不存在（同步删除 KEYFRAMES 项）")
    return problems


def test_s_icon_shape_keyframes_hold():
    """真仓硬零：s-icon 每个图标 path 形状须与 KEYFRAMES 关键帧一致（防形状静默漂移）。"""
    with open(S_ICON_TS, encoding="utf-8") as f:
        src = f.read()
    problems = check_icon_semantics(src, KEYFRAMES)
    assert not problems, (
        "s-icon 内联 SVG 图标形状与关键帧失配（内联图标是渲染/token 守卫盲区，"
        "形状语义只能靠本闸钉死）——" + "; ".join(problems)
    )


def test_s_icon_shape_keyframe_catches_violation():
    """G-ICON 守卫的守卫：改一个图标 path、加一个未登记图标，必须都被抓到。"""
    src = (
        "const ICON_PATHS: Record<string, string | { d: string; rule?: string }> = {\n"
        "  team: 'M20 4H4v2h16V4zm1 10v-2l-1-5H4l-1 5v2h1v6h10v-6h4v6h2v-6h1zm-9 4H6v-4h6v4z',\n"
        "  bell: 'M12 2a6 6 0 0 0-6 6v4l-2 2h16l-2-2V8a6 6 0 0 0-6-6z',\n"
        "};\n"
    )
    # team path 逐字未改 → 关键帧一致；bell 新图标未登记 + team 保持原摘要
    reg = dict(KEYFRAMES)
    reg["team"] = _digest(
        "M20 4H4v2h16V4zm1 10v-2l-1-5H4l-1 5v2h1v6h10v-6h4v6h2v-6h1zm-9 4H6v-4h6v4z"
    )
    problems = check_icon_semantics(src, reg)
    texts = ";".join(problems)
    assert "bell 未登记关键帧" in texts, problems
    assert all(f"图标 {n} path" not in texts for n in reg if n != "team"), problems
    # 改形即失配：把 team path 末尾改一个字符
    reg_bad = dict(reg)
    reg_bad["team"] = "000000000000"
    assert any("team path 摘要" in p for p in check_icon_semantics(src, reg_bad))
