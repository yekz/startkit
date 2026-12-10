# -*- coding: utf-8 -*-
"""check_mp_page_registration 分包解析守卫（2026-09-08 盲区修复）。

背景：脚本只解析 app.json 顶层 pages，分包（subpackages root+pages 拼接）页面
（pages/entry、pages/expense、pages/inventory、pages/item、pages/lending、
pages/task-detail 等）全部误报「页面未登记」，联动检查可信度下降。

修复：registered 集合 = 顶层 pages ∪ 各分包 root+pages 拼接。

本守卫：
  - 正：改任意分包页面 → 零 E.special（盲区修复后不再误报）
  - 反：改不存在的虚构页 ghost-page → 仍拦截（守卫未失效）

同文件第二组（02 清单 when 锚点回归面）：钉 `docs/checklist/02-server-action.md`
的 BLOCK 条目「纯 services 改动零误判 + 注册面改动仍被抓」双向判据（待办 L99）。
"""
import functools
import importlib.util
import os
import sys

from _arch_util import ROOT

_SCRIPT = os.path.join(ROOT, "scripts", "check_change_linkage.py")
_APP_JSON = os.path.join(ROOT, "miniprogram", "app.json")


@functools.lru_cache(maxsize=1)
def _mod():
    # 必须在 sys.modules 注册模块名，否则 dataclass 装饰器取不到 __module__ 的 __dict__
    name = "check_change_linkage"
    spec = importlib.util.spec_from_file_location(name, _SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def _run(files):
    mod = _mod()
    return mod.check_mp_page_registration(__import__("pathlib").Path(ROOT), files)


def test_分包子页面零误报():
    """改分包页面不应再报「页面未登记」（2026-09-08 盲区修复核心断言）。"""
    sp = _read_app_json_subpackages()
    assert sp, "miniprogram/app.json 应有 subpackages，否则本守卫环境异常"

    changed = [
        f"miniprogram/pages/{page}/index.ts"
        # 探测面改指存活分包（task-detail／qa）；判据「改分包页零误报」一字未动。
        for page in ("task-detail", "qa")
    ]
    problems = _run(changed)
    assert problems == [], f"分包页面不应误报，实际：{problems}"


def test_虚构未登记页仍拦截():
    """守卫未失效：真漏登记的页面必须仍被拦截。"""
    problems = _run(["miniprogram/pages/ghost-page/index.ts"])
    assert problems, "虚构页应被拦截，守卫不应失效"
    assert all("[E.special]" in p for p in problems), f"应含 E.special 标记：{problems}"


def _read_app_json_subpackages():
    import json

    with open(_APP_JSON, encoding="utf-8") as f:
        data = json.load(f)
    roots = []
    # [批E·裁-13 W-附1] 单判微信官方小写键 subpackages；禁大小写双兼容（双兼容=放弃键名校验）
    for sub in data.get("subpackages", []):
        root = str(sub.get("root", "")).rstrip("/")
        for _p in sub.get("pages", []):
            roots.append(f"{root}/{_p}" if root else _p)
    return roots


# ======================================================================
# 02 清单 when 锚点（待办 L99：纯路径触发误判 BLOCK 的收窄回归面）
# ======================================================================
# 背景：`docs/checklist/02-server-action.md` 的 BLOCK 条目原先无 `when:` 锚点，
# 只改 `server/app/services/*.ts` 内部逻辑（不动 action 注册／权限契约）也被判阻断。
# 收窄判据＝路径级相关性：条目只在改动集触及「注册面」（registry.ts／controllers／auth）
# 时才提示。本组用例双向钉死——误判消失 + 真欠账仍被抓（禁把闸拆成永真）。

import pathlib


def _rules_02():
    mod = _mod()
    rules = mod.load_rules(pathlib.Path(ROOT), "02")
    assert len(rules) == 1, f"02 清单解析异常：{[r.id for r in rules]}"
    return rules[0]


def _blocking_missing(changed):
    """跑 02 规则评估，返回「BLOCK 且未同步」条目 id 集合。"""
    mod = _mod()
    findings = mod.evaluate([_rules_02()], changed)
    return {
        f.require.id
        for f in findings
        if not f.done and f.require.severity == mod.BLOCK
    }


def test_02全部BLOCK条目必挂when锚点():
    """机制锁：02 清单里凡 BLOCK 级条目必须有 when 相关性锚点（纯路径全量触发即 L99 复发）。"""
    for req in _rules_02().requires:
        if req.severity == _mod().BLOCK:
            assert req.when, f"[{req.id}] BLOCK 条目缺 when 锚点（02 清单误判 BLOCK 族已复发）：{req.desc[:40]}"


def test_02纯services内部改动零误判():
    """正形：只改 services 内部逻辑（不触注册面）→ 02 清单不得产生任何阻断。"""
    got = _blocking_missing(["server/app/services/TaskService.ts"])
    assert got == set(), f"纯 services 改动仍被误判 BLOCK：{sorted(got)}（L99 形状复发）"


def test_02注册面改动仍抓RBAC与文档欠账():
    """反形一（闸没拆）：改 registry.ts 却没同步 rbac/接口文档/write-verbs → 仍逐项阻断。
    注：02.1 的同步目标就是 registry.ts 本身，改动含它即已同步，不在此断言面。
    """
    got = _blocking_missing(["server/app/api/registry.ts"])
    assert {"02.4", "02.6", "02.9"} <= got, f"注册面改动漏同步未被抓：{sorted(got)}"


def test_02新controller方法未注册仍抓registry同步():
    """反形二：新增/改 Controller（action 实现面）但没动 registry.ts → 02.1 阻断（线上 404 形状）。"""
    got = _blocking_missing(["server/app/controllers/Item.ts"])
    assert "02.1" in got, f"新 Controller 方法未注册未被 02.1 抓：{sorted(got)}"


def test_02auth口径改动仍抓RBAC():
    """反形三：改 auth/* 权限口径而没同步 rbac → 02.6 阻断仍生效。"""
    got = _blocking_missing(["server/app/auth/TeamScopeService.ts"])
    assert "02.6" in got, f"auth 口径改动漏 RBAC 未被抓：{sorted(got)}"
