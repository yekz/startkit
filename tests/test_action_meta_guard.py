# -*- coding: utf-8 -*-
"""action 鉴权登记守卫（2026-09-15 建）。

背景：server/app/api/registry.ts 的 checkActionAuth() 对取不到 ACTION_META 的 action
直接 return（fail-open），语义是「漏登记即完全无鉴权的公开接口」。member.leave 曾有
此类先例——未登记 ACTION_META 时任何人都能跨店把成员改成离职。

本守卫把「已显式登记可执行」与「已登记鉴权」两张表的差集钉为零：
  1. 新增 action 进 ACTION_TO_HANDLER 却忘了登记 ACTION_META → 测试 FAIL；
  2. registry.ts 结构变化导致两张表解析不出内容 → 测试 FAIL，
     避免解析失效被误当成「无漏登」而让守卫静默失守。
"""
import os
import re

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REGISTRY_TS = os.path.join(ROOT, "server", "app", "api", "registry.ts")

HANDLER_START = "export const ACTION_TO_HANDLER"
META_START = "export const ACTION_META"


def _object_keys(lines, start_prefix):
    """抽取 `export const X = { ... }` 对象字面量的顶层字符串键。"""
    start = None
    for i, line in enumerate(lines):
        if line.startswith(start_prefix):
            start = i
            break
    if start is None:
        pytest.fail(f"registry.ts 里找不到 {start_prefix}，本守卫的解析前提已失效")
    end = start + 1
    while end < len(lines):
        stripped = lines[end].strip()
        if stripped.startswith(("export ", "/**", "* ", "*/")):
            break
        end += 1
    return set(re.findall(r"'([a-z][a-zA-Z0-9_.]*)'\s*:", "\n".join(lines[start:end])))


def test_handler_actions_all_have_auth_meta():
    """显式登记可执行的 action 必须全部登记鉴权，差集为空。"""
    with open(REGISTRY_TS, encoding="utf-8") as f:
        lines = f.read().split("\n")

    handler_keys = _object_keys(lines, HANDLER_START)
    meta_keys = _object_keys(lines, META_START)

    assert handler_keys, "ACTION_TO_HANDLER 解析为空，守卫疑似与 registry.ts 结构脱节"
    assert meta_keys, "ACTION_META 解析为空，守卫疑似与 registry.ts 结构脱节"

    missing = sorted(handler_keys - meta_keys)
    assert not missing, (
        "以下 action 已登记可执行但未登记 ACTION_META，鉴权链会对它们跳过："
        + ", ".join(missing)
    )
