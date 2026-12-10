# -*- coding: utf-8 -*-
"""test.config.json 读取模块（2026-09-06 建）。

为 pre-commit 门禁提供测试文件级开关配置。fail-safe 设计：
配置缺失 / 损坏时默认全部 enabled，不意外跳过测试。

API:
    load_config()       → dict（配置文件内容，缺失/损坏返回默认全 enabled）
    is_enabled(system, filename) → bool
    filter_files(system, filenames) → list（返回 enabled 的子集）
"""
import json
import os
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

# 配置文件路径：项目根目录 test.config.json
# 允许通过 TEST_CONFIG_JSON 环境变量覆盖（测试用/自定义路径）
CONFIG_FILE = os.environ.get(
    "TEST_CONFIG_JSON",
    os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "test.config.json"),
)

# 所有支持的测试系统
SYSTEMS = ("pytest", "japa", "node_test", "vitest")

# 默认配置：全系统全文件 enabled
_DEFAULT_CONFIG = {
    "version": 1,
    "description": (
        "Pre-commit 测试门禁开关配置。enabled=false 的测试文件在 pre-commit 中跳过，"
        "但手动 pytest/ace test 不受影响。"
    ),
    "pytest": {"enabled": True, "files": {}},
    "japa": {"enabled": True, "files": {}},
    "node_test": {"enabled": True, "files": {}},
    "vitest": {"enabled": True, "files": {}},
}


def load_config():
    """加载 test.config.json。

    Returns:
        dict: 配置字典。文件不存在或损坏时返回默认全 enabled 配置。
    """
    if not os.path.isfile(CONFIG_FILE):
        return _deep_copy(_DEFAULT_CONFIG)
    try:
        with open(CONFIG_FILE, "r", encoding="utf-8") as f:
            cfg = json.load(f)
        # 基本结构校验：顶层必须是 dict
        if not isinstance(cfg, dict):
            print(f"[test_config] ⚠️ {CONFIG_FILE} 顶层不是 dict，使用默认配置", file=sys.stderr)
            return _deep_copy(_DEFAULT_CONFIG)
        # 补齐缺失的 system key（向后兼容，新增系统时老配置自动继承）
        for sys_name in SYSTEMS:
            if sys_name not in cfg or not isinstance(cfg[sys_name], dict):
                cfg[sys_name] = {"enabled": True, "files": {}}
            # 补齐 files key
            if "files" not in cfg[sys_name] or not isinstance(cfg[sys_name]["files"], dict):
                cfg[sys_name]["files"] = {}
            if "enabled" not in cfg[sys_name]:
                cfg[sys_name]["enabled"] = True
        if "version" not in cfg:
            cfg["version"] = 1
        return cfg
    except (json.JSONDecodeError, OSError) as e:
        print(f"[test_config] ⚠️ 读取 {CONFIG_FILE} 失败（{e}），使用默认配置", file=sys.stderr)
        return _deep_copy(_DEFAULT_CONFIG)


def is_enabled(system, filename):
    """查询指定测试文件是否在 pre-commit 中启用。

    Args:
        system: 'pytest' | 'japa' | 'node_test' | 'vitest'
        filename: 文件名（pytest 不含 tests/ 前缀，japa 不含 server/tests/ 前缀）

    Returns:
        bool: True = 执行，False = 跳过。
        规则：suite.enabled=false → 跳过；files[filename]=false → 跳过；
        其他情况（含 files 中不存在该 key）→ 启用（fail-safe）。
    """
    cfg = load_config()
    sys_cfg = cfg.get(system, {"enabled": True, "files": {}})
    # suite 级开关优先
    if sys_cfg.get("enabled", True) is False:
        return False
    # 文件级开关
    files = sys_cfg.get("files", {})
    if filename in files and files[filename] is False:
        return False
    # 默认 enabled（fail-safe）
    return True


def filter_files(system, filenames):
    """过滤文件列表，返回 enabled 的子集。

    Args:
        system: 测试系统名
        filenames: 文件名字符串列表

    Returns:
        list: 仅包含 enabled 文件的列表，保持原顺序去重
    """
    seen = set()
    result = []
    for f in filenames:
        if f in seen:
            continue
        seen.add(f)
        if is_enabled(system, f):
            result.append(f)
    return result


def _deep_copy(d):
    """简单深拷贝（配置是简单 dict/list/bool/str/int，递归即可）。"""
    if isinstance(d, dict):
        return {k: _deep_copy(v) for k, v in d.items()}
    if isinstance(d, list):
        return [_deep_copy(v) for v in d]
    return d
