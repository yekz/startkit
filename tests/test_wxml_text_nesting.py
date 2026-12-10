# -*- coding: utf-8 -*-
"""WXML 结构守卫：`<text>` 内不得嵌套自定义组件（2026-09-11 建，基线 0，无豁免）。

背景（真实 bug，非假想）：
  微信官方文档 text 组件 Bug & Tip 明确——「text 组件内只支持 text 嵌套。如果嵌套
  其它的组件，无法展示。」自定义组件写在 <text> 里会被**静默忽略**：不报错、不警告、
  编译通过，只有肉眼能看出内容缺失。

  2026-09-11 任务详情卡重设计时实锤两处（此前长期潜伏）：
    - pages/task-detail/index.wxml  <s-time> 写在 <text> 内 → 「创建人：曾玲 ·」后面的
      创建时间一直不渲染（分隔符 · 是纯文本节点、照常渲染，所以页面上只看到一个孤立的点）。
    - pages/demo/index.wxml         <s-badge> 写在 <text> 内 → 徽标一直不可见。

判据：扫描全仓（miniprogram 下）所有 .wxml，`<text>` 未闭合区间内出现自定义组件起始标签即违规。
"""
import os
import re

from _arch_util import ROOT

WXML_ROOT = os.path.join(ROOT, "miniprogram")

_SKIP_DIRS = {"node_modules", "miniprogram_npm", ".git", "dist"}

_COMMENT = re.compile(r"<!--.*?-->", re.S)
_TAG = re.compile(r"<(/?)([A-Za-z][\w-]*)((?:\"[^\"]*\"|'[^']*'|[^>\"'])*?)(/?)>", re.S)

# 文本容器：微信规定其内部只支持 text / span 嵌套
_TEXT_CONTAINERS = {"text", "span"}
# 违规元素：自定义组件（s- 前缀 + 显式列出的业务组件）
_COMPONENT_PREFIX = "s-"
_EXTRA_COMPONENTS = {"form-mount-panel"}


def _strip_comments(src):
    """剥离注释，但保留原有换行数——否则行号会因多行注释被删而整体偏移。"""
    return _COMMENT.sub(lambda m: "\n" * m.group(0).count("\n"), src)


def scan_source(src):
    """返回违规行号列表（1-based）。src 应为已剥离注释的 wxml 源码。"""
    hits = []
    depth = 0
    for m in _TAG.finditer(src):
        closing, name, _attrs, self_close = m.group(1), m.group(2).lower(), m.group(3), m.group(4)
        if closing:
            if name in _TEXT_CONTAINERS and depth > 0:
                depth -= 1
            continue
        if name in _TEXT_CONTAINERS:
            if not self_close:
                depth += 1
            continue
        if depth > 0 and (name.startswith(_COMPONENT_PREFIX) or name in _EXTRA_COMPONENTS):
            hits.append(src.count("\n", 0, m.start()) + 1)
    return hits


def iter_wxml():
    for dirpath, dirnames, filenames in os.walk(WXML_ROOT):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS]
        for fn in sorted(filenames):
            if fn.endswith(".wxml"):
                yield os.path.join(dirpath, fn)


def test_no_custom_component_inside_text():
    """全仓基线 = 0：任何 `<text>` 内嵌自定义组件都是静默不渲染的结构性缺陷。"""
    offenders = []
    for path in iter_wxml():
        with open(path, encoding="utf-8") as f:
            src = _strip_comments(f.read())
        for line in scan_source(src):
            offenders.append(f"{os.path.relpath(path, ROOT)}:{line}")
    assert not offenders, (
        "<text> 内嵌自定义组件不会被渲染（微信仅渲染文本节点，组件被静默忽略）：\n  "
        + "\n  ".join(offenders)
        + "\n修复：改用 <view> 承载（参考 2026-09-11 任务详情卡重设计）。"
    )


def test_guard_catches_violation():
    """变异检测：守卫必须能抓到真实违规，否则是被架空的假门禁。"""
    bad = '<view class="a">创建人：曾玲<text wx:if="{{x}}"> · <s-time value="{{y}}" /></text></view>'
    assert scan_source(bad), "守卫未能识别 <text> 内嵌 <s-time>"

    bad2 = '<text class="t">待我审批 <s-badge count="3"></s-badge></text>'
    assert scan_source(bad2), "守卫未能识别 <text> 内嵌 <s-badge>"

    good = '<view class="row"><text class="t">待我审批</text><s-badge count="3"></s-badge></view>'
    assert not scan_source(good), "守卫误报：<view> 内并列 text 与组件是合法写法"

    good2 = '<text class="a">纯文本 <text class="b">内联</text></text>'
    assert not scan_source(good2), "守卫误报：text 内嵌 text 是官方支持的写法"

    commented = _strip_comments('<!-- <text>a <s-time /></text> --><view>ok</view>')
    assert not scan_source(commented), "守卫误报：注释内的示例标签不应计入"
