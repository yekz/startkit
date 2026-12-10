"""route_actions.py —— action 注册真源扫描（旧端已退役，口径＝新端 ACTION_META 单一真源）。

旧端声明式 routes 树已物理删除。scan_route_actions() 保留兼容签名与 dict 返回类型，
默认恒返回空 dict；scan_registered_actions_union() 因此退化为纯新侧口径。

新侧（AdonisJS）注册表（2026-09-01 起为生产真相）：
   server/app/api/registry.ts 的 ACTION_META 字面量键。小程序 apiBase 与后台 /api
   均已反代到 AdonisJS，旧端已退出生产链路。只注册在新侧的 action（如 admin.userList /
   admin.devQuickLogin）由 scan_newside_actions() 扫出，不再依赖旧侧冻结表。
   scan_registered_actions_union() 供 ARCH-16 / gen_action_index / ARCH-19 / A7 动词归类闸取数
   （2026-09-20 A18③：A7 亦改接本口径）。

供以下消费方共用，避免各扫一遍导致口径漂移：
   - A7 动词归类闸（tests/test_architecture.py）
   - ARCH-16/19 action↔routes 一致性守卫（tests/test_action_routes_guard.py）
   - ARCH-01 索引文档一致性守卫（tests/test_structural_governance.py）
   - API 文档生成（scripts/gen_api_docs.py）—— 新侧口径（scan_newside_actions）
   - action 权威覆盖索引生成（tools/gen_action_index.py）
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ROUTES_DIR = None  # 旧端已退役，并集退化为纯新侧

# const handlerName = defineHandler(\n  { action: 'X', ... }
_DEFINE_HANDLER_RE = re.compile(
    r"const\s+([A-Za-z0-9_]+)\s*=\s*defineHandler\(\s*\{\s*action:\s*'([^']+)'"
)
# 存量裸 handler 手动挂载：fn.__action = 'X'
_MANUAL_ACTION_RE = re.compile(r"([A-Za-z0-9_]+)\.__action\s*=\s*'([^']+)'")

# 新侧（AdonisJS）：registry.ts 的 ACTION_META 键。
# ⚠️ 口径必须与 tools/gen_action_contract.py:parse_action_meta() 完全一致
#    （同一定位方式：'const ACTION_META' 起、首个顶格 '}' 止、行首 'action': {）。
#  修复：ACTION_META 不在 ApiController.ts（那里只是 import re-export），
# 真正定义在 server/app/api/registry.ts。此前扫描 ApiController.ts 永远返回空集，
# 导致 action 注册表全体守卫（ARCH-16/19/01）失效。
NEW_SIDE_REGISTRY = os.path.join(
    ROOT, "server", "app", "api", "registry.ts"
)
_META_ENTRY_RE = re.compile(r"\s*'([^']+)'\s*:\s*\{")


def scan_newside_actions(registry_path=None):
    """新侧 ACTION_META 声明的 action 集合（AdonisJS，M6 迁移的生产真相）。

    缺失文件/解析为空 → 返回空集（不 fail-loud：旧侧独立可跑的场景仍要能出结果，
    是否为空由消费方按自身需要断言，ARCH-16 侧已有「清单为空即守卫失数据源」的断言）。
    """
    path = registry_path or NEW_SIDE_REGISTRY
    if not os.path.isfile(path):
        return set()
    src = open(path, encoding="utf-8").read()
    actions, in_block = set(), False
    for line in src.split("\n"):
        if "const ACTION_META" in line:
            in_block = True
            continue
        if in_block:
            if line.strip().startswith("}"):
                break
            m = _META_ENTRY_RE.match(line)
            if m:
                actions.add(m.group(1))
    return actions


def scan_registered_actions_union(routes_dir=None, controller_path=None):
    """「已注册」集合：旧侧兼容口径 ∪ 新侧 ACTION_META（旧侧退役后＝纯新侧）。

    旧侧 routes 树已物理删除，scan_route_actions() 默认返回空 dict；本函数与全部
    消费方（ARCH-16/19/01、A7、gen_action_index）同口径，不再依赖旧侧冻结表。
    """
    return set(scan_route_actions(routes_dir).keys()) | scan_newside_actions(controller_path)


def scan_route_actions(routes_dir=None):
    """旧侧声明式 action 清单 → {action: (file, handler)}（兼容签名与 dict 返回类型）。

    旧侧已退役：默认无数据源，恒返回空 dict，调用方不再对 None 做路径运算。
    显式传入 routes_dir 时仍按原口径扫描离线样本；需要并集的消费方请用
    scan_registered_actions_union()。
    """
    result = {}
    base = routes_dir or ROUTES_DIR
    if not base:
        return result
    if os.path.isdir(base):
        for fn in sorted(os.listdir(base)):
            if not fn.endswith(".js"):
                continue
            try:
                src = open(os.path.join(base, fn), encoding="utf-8").read()
            except OSError:
                continue
            for handler, action in _DEFINE_HANDLER_RE.findall(src):
                result[action] = (fn[:-3], handler)
            for handler, action in _MANUAL_ACTION_RE.findall(src):
                result[action] = (fn[:-3], handler)
    return result
