# -*- coding: utf-8 -*-
"""飞书卡片头映射守卫（2026-09-15 真实 bug 修复后新增）。

背景：canon `notification_type` 枚举新增通知点（points_grant/points_deduct）时，
notify.ts 的 EVENT_HEADERS（eventKey → 飞书卡片标题/配色）未同步补键，
buildCard 的 `?? EVENT_HEADERS.approval_remind` fallback 静默冒充——
积分扣减通知在飞书显示成「示例应用 · 审批催办」（老板 2026-09-15 报障，
生产 notifications id 273/276 实锤：抄送副本卡片标题 = 审批催办，正文仅一行）。

本守卫：
  - 正：canon NOTIFICATION_TYPE 枚举的每个通知点 ∈ notify.ts EVENT_HEADERS 键集
    （新增通知点 = canon 枚举 + EVENT_HEADERS 两侧必须同批补，缺一侧即拦截）。
  - 反：模拟「枚举有通知点但映射漏补」的源码 → 检出缺失（守卫未失效）。

维护约定：EVENT_HEADERS 的 `?? fallback` 仅作「未知 eventKey 兜底」（新通知点
未进 canon 枚举前的过渡）；凡已进 canon 枚举的通知点必须配专属卡片头。
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
from _arch_util import ROOT

_NOTIFY_TS = os.path.join(ROOT, "server", "app", "services", "notify.ts")
_ENUM_TS = os.path.join(ROOT, "server", "app", "canon-enums.generated.ts")


def _extract_enum_types():
    """canon NOTIFICATION_TYPE 枚举（generated 生成物，通知点集合唯一权威）。"""
    with open(_ENUM_TS, encoding="utf-8") as f:
        src = f.read()
    m = re.search(r"NOTIFICATION_TYPE = \[([^\]]*)\]", src)
    assert m, "canon-enums.generated.ts 应含 NOTIFICATION_TYPE 导出数组"
    types = re.findall(r'"([^"]+)"', m.group(1))
    assert types, "NOTIFICATION_TYPE 枚举不应为空（环境异常）"
    return types


def _extract_header_keys(src: str):
    """从 notify.ts 源码提取 EVENT_HEADERS 键集（可对模拟源码自证）。"""
    m = re.search(r"const EVENT_HEADERS[^=]*=\s*\{(.*?)\n\}", src, re.S)
    assert m, "notify.ts 应含 EVENT_HEADERS 定义"
    return set(re.findall(r"(\w+):\s*\{\s*title:", m.group(1)))


def test_canon枚举通知点全部有飞书卡片专属头():
    with open(_NOTIFY_TS, encoding="utf-8") as f:
        keys = _extract_header_keys(f.read())
    missing = sorted(t for t in _extract_enum_types() if t not in keys)
    assert not missing, (
        f"通知点未配 EVENT_HEADERS 飞书卡片头（外发将静默使用兜底标题）: {missing}；"
        f"修复：notify.ts EVENT_HEADERS 补键 + fallback 只作未知 eventKey 兜底"
    )


def test_守卫未失效_漏补映射仍拦截():
    mock = (
        "const EVENT_HEADERS: Record<string, { title: string; template: string }> = {\n"
        "  approval_remind: { title: '审批催办', template: 'orange' },\n"
        "}\n"
    )
    keys = _extract_header_keys(mock)
    missing = sorted(t for t in _extract_enum_types() if t not in keys)
    assert missing, "模拟漏补映射应检出缺失项，守卫不应失效"
