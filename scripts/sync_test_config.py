# -*- coding: utf-8 -*-
"""test.config.json 自动维护脚本（2026-09-06 建）。

扫描仓库中的测试文件，自动把新文件补入 test.config.json 的 files map
（默认 enabled=true）。本脚本由人工执行，commit 门禁于 2026-11-04 停用、本项目不接 CI；登记表与磁盘的
漂移改由 pytest 守卫兜住（`tests/test_sync_test_config.py::TestRealRepoRegistry`，
等价于本脚本的 --check），漂移即由 agent 自觉回归发现并修正。

用法：
    python scripts/sync_test_config.py          # 实际更新配置
    python scripts/sync_test_config.py --dry-run  # 仅打印 diff，不修改
    python scripts/sync_test_config.py --prune    # 同时删除已不存在的旧条目
    python scripts/sync_test_config.py --check     # 只读体检：有新增/缺失时退出码 1
"""
import glob
import json
import os
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_FILE = os.path.join(ROOT, "test.config.json")

# 需要从 pytest 扫描结果中排除的文件（非测试用例）
PYTEST_EXCLUDE = {"conftest.py", "_arch_util.py"}


def scan_pytest(root):
    """扫描 tests/test_*.py，排除 conftest.py 和 _arch_util.py。"""
    files = set()
    pattern = os.path.join(root, "tests", "test_*.py")
    for path in glob.glob(pattern):
        fname = os.path.basename(path)
        if fname not in PYTEST_EXCLUDE:
            files.add(fname)
    return files


def scan_japa(root):
    """扫描 server/tests/*.spec.ts。"""
    files = set()
    pattern = os.path.join(root, "server", "tests", "*.spec.ts")
    for path in glob.glob(pattern):
        files.add(os.path.basename(path))
    return files


def scan_node_test(root):
    """扫描 tests/miniprogram/**/*.test.js（返回相对项目根路径）。"""
    files = set()
    pattern = os.path.join(root, "tests", "miniprogram", "**", "*.test.js")
    for path in glob.glob(pattern, recursive=True):
        files.add(os.path.relpath(path, root).replace(os.sep, "/"))
    return files


def scan_vitest(root):
    """扫描 admin-web/src/**/*.test.ts。"""
    files = set()
    pattern = os.path.join(root, "admin-web", "src", "**", "*.test.ts")
    for path in glob.glob(pattern, recursive=True):
        files.add(os.path.relpath(path, root).replace(os.sep, "/"))
    return files


# 每个系统对应一个扫描函数
_SCANNERS = {
    "pytest": scan_pytest,
    "japa": scan_japa,
    "node_test": scan_node_test,
    "vitest": scan_vitest,
}


def _default_config():
    return {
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


def sync_config(dry_run=False, prune=False):
    """扫描测试文件并同步到 test.config.json。

    Args:
        dry_run: True 时不写文件，仅返回变更摘要
        prune: True 时同时删除配置中存在但磁盘上不存在的条目

    Returns:
        dict: {"added": 总新增数, "removed": {system: [files]}, "updated": bool}
    """
    # 读现有配置或创建默认
    if os.path.isfile(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                cfg = json.load(f)
        except (json.JSONDecodeError, OSError):
            cfg = _default_config()
    else:
        cfg = _default_config()

    # 确保所有系统 key 存在
    for sys_name in _SCANNERS:
        if sys_name not in cfg or not isinstance(cfg[sys_name], dict):
            cfg[sys_name] = {"enabled": True, "files": {}}
        if "files" not in cfg[sys_name] or not isinstance(cfg[sys_name]["files"], dict):
            cfg[sys_name]["files"] = {}
        if "enabled" not in cfg[sys_name]:
            cfg[sys_name]["enabled"] = True

    added_total = 0
    removed = {}

    for sys_name, scanner in _SCANNERS.items():
        disk_files = scanner(ROOT)
        existing = cfg[sys_name]["files"]

        # 新增：磁盘有但配置无
        for fname in sorted(disk_files):
            if fname not in existing:
                existing[fname] = True
                added_total += 1

        # 删除（可选）：配置有但磁盘无
        if prune:
            to_remove = [f for f in existing if f not in disk_files]
            for f in to_remove:
                del existing[f]
            if to_remove:
                removed[sys_name] = to_remove

    changed = added_total > 0 or bool(removed)

    if not dry_run and changed:
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
            f.write("\n")

    return {"added": added_total, "removed": removed, "updated": changed}


def main():
    argv = sys.argv[1:]
    dry_run = "--dry-run" in argv
    prune = "--prune" in argv
    check_mode = "--check" in argv
    # --check 是只读的 CI 体检（见模块 docstring），必须与 --dry-run 同样不落盘：
    # 否则「查一下漂移」会把磁盘上的测试文件批量写进注册表（实测 --check
    # 一次即 +286 条目）。
    dry_run = dry_run or check_mode

    result = sync_config(dry_run=dry_run, prune=prune)

    if dry_run or check_mode:
        print(f"[sync_test_config] 新增 {result['added']} 个条目")
        for sys_name, files in result["removed"].items():
            print(f"[sync_test_config] 删除 {sys_name}: {', '.join(files)}")
        if dry_run:
            print("[sync_test_config] --dry-run 模式，未修改文件")
        if check_mode and result["updated"]:
            print("[sync_test_config] ❌ 配置文件落后于磁盘（--check 模式 fail-closed）")
            return 1
        return 0

    if result["updated"]:
        print(f"[sync_test_config] ✅ 已更新 {CONFIG_FILE}（+{result['added']} 新增）")
    else:
        print(f"[sync_test_config] ✅ {CONFIG_FILE} 已是最新")
    return 0


if __name__ == "__main__":
    sys.exit(main())
