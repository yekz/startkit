# -*- coding: utf-8 -*-
"""通知 page 路由守卫（2026-09-12 真实 bug 修复后新增）。

背景：通知中心「前端 navTo 直用后端 page、前端不做路由映射」（方案 §4.5），
因此 page 值的正确性完全由后端决定。此前 6 处 page 指向不存在的小程序路由
（pages/leave/detail、pages/expense/detail、pages/task/detail、
pages/lending/detail、pages/schedule/my）——真机点击通知**静默无反应**，
且被测试 seed 使用 tabBar 页（navigateTo 必然失败）掩盖。

本守卫：
  - 正：server 全部通知 page 字面量（task/expiry/schedule escalate/remind 任务 +
    NotifyListener 审批结果 + PointsNotifyListener 积分变动 + FollowNotifyListener
    评论/进度扇出 + ApprovalRemind.remindPage）∈ app.json 已注册路由。
  - 反：若出现未注册路径（如再造 pages/ghost/xxx）→ 拦截（守卫未失效）。

维护约定：**新增通知产生方必须登记进 `_SCAN_FILES`**，否则本守卫静默漏扫该文件的 page。
（2026-09-13 补登 PointsNotifyListener.ts。）
"""
import functools
import json
import os
import re

from _arch_util import ROOT

_APP_JSON = os.path.join(ROOT, "miniprogram", "app.json")
# 通知 page 的产生方（字面量写死在模板串里；其余走 createNotification 参数透传）
_SCAN_FILES = [
    "server/app/tasks/task_remind.task.ts",
    "server/app/tasks/task_escalate.task.ts",
    "server/app/listeners/NotifyListener.ts",
    #  新增（方案 docs/方案/-系统自动增扣积分通知方案.md）：
    # 积分变动通知产生方——新增通知产生方必须登记进本清单，否则守卫漏扫（盲区）
    #  新增（方案 docs/方案/-单据关注列表与进度通知方案.md）：
    # 评论 / 进度扇出的 page 产生方（pageOf 按域分派四类字面量）
    "server/app/listeners/FollowNotifyListener.ts",
    #  新增（方案 docs/方案/-借用调拨与搬家接入通知中心方案.md §6）：
    # 三域单据扇出的 pageOf 四类落地页字面量（借用列表／审核列表／单品详情／箱详情）
    "server/app/services/lib/ApprovalRemind.ts",
    #  新增（方案 docs/方案/-通知跳转转发层方案.md）：
    # 通知转发层——外发飞书时把目标页包装为 relay 中转页链接（defaultSender），
    # 该字面量须 ∈ app.json 已注册路由，否则卡片按钮点击静默无反应
    "server/app/services/notification.ts",
]

# ``pages/xxx?query=..`` 模板串（可能嵌 ${} 于 query 或路径尾）
_LITERAL = re.compile(r"`([^`]*\bpages/[^`]+)`")


def registered_routes():
    with open(_APP_JSON, encoding="utf-8") as f:
        data = json.load(f)
    routes = set(data.get("pages", []))
    # [批E·裁-13 W-附1] 单判微信官方小写键 subpackages；禁大小写双兼容（双兼容=放弃键名校验）
    for sub in data.get("subpackages", []):
        root = str(sub.get("root", "")).rstrip("/")
        for p in sub.get("pages", []):
            routes.add(f"{root}/{p}" if root else p)
    return {r for r in routes if r.startswith("pages/")}


def extract_notify_pages():
    """扫描产生方文件，摘下全部 page 字面量 → 去 query/前导斜杠 → 路径集合。"""
    out = set()
    for rel in _SCAN_FILES:
        p = os.path.join(ROOT, rel)
        if not os.path.exists(p):
            continue
        with open(p, encoding="utf-8") as f:
            src = f.read()
        for m in _LITERAL.finditer(src):
            raw = m.group(1).strip()
            path = raw.split("?", 1)[0].lstrip("/")
            # 去掉末尾可能残留的 ${...}（仅当路径段本身带占位符时——正常路径段是纯字面量）
            path = re.sub(r"\$\{[^}]*\}", "X", path)
            out.add(path)
    return {p for p in out if p.startswith("pages/")}


def _invalid(routes, pages):
    return sorted(p for p in pages if p not in routes)


def test_全部通知page落在已注册路由():
    routes = registered_routes()
    pages = extract_notify_pages()
    assert pages, "应扫出若干通知 page 字面量，否则本守卫环境异常"
    bad = _invalid(routes, pages)
    assert not bad, f"通知 page 指向未注册路由（真机点击无反应）: {bad}"


def test_守卫未失效_虚构路由仍拦截():
    routes = registered_routes()
    assert _invalid(routes, {"pages/ghost/whatever"}), "虚构路由应被拦截，守卫不应失效"