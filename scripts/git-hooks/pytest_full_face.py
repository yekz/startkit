#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""门禁 FULL 跑面的单源构造器（2026-10-11 第六效率批·落地 4，老板令「做」）。

为什么存在（原状是一笔**已经付了但没拿到的账**）：
  钩子 FULL 分支把 `test.config.json` 的 disabled 名单翻成一串 `--ignore=`，却又把其余档
  **逐件显式**传给 pytest。而 pytest 的 `--ignore` 只在目录/递归口径下生效，
  **显式文件参数压过 --ignore**（实测：`--ignore=tests/test_git_lock.py tests/test_git_lock.py
  --collect-only` 仍收 20 例；`--ignore=… tests/` 才把 2547 收成 2527）。
  ⇒ 阶段 1／阶段 2 都是显式列表 ⇒ disabled 名单在 FULL 模式全程是装饰：
    · 账面说这两档不跑，实际每次提交都跑（本批实测 11.15s＋5.11s≈16s 白付）；
    · 更糟的是「配置意图」与「执法事实」长期背离，后来人按 config 读门禁面必然读错。
  本模块把「仓库面／串行组／disabled 剔除」一次算清，钩子只消费输出，
  顺带把原先两次内联 python（拼 --ignore ＋ 打印禁用清单）压成一次 fork。

判据（与钩子原行为等价，只多「真剔除」这一步）：
  - 仓库面＝`tests/test_*.py`（原钩子同形 glob，不递归、不含 conftest／非 test_ 前缀件）；
  - 串行组＝`scripts/git-hooks/pytest_serial_files.txt`（# 注释与空行剔除，路径原样保留）；
  - disabled＝`scripts/test_config.filter_files` 的语义（文件名不含 `tests/` 前缀；
    读不到 config ＝ 全启用，与原钩子 `2>/dev/null` 的 fail-safe 一致）；
  - **禁用档不得从串行组回落到并行组**（否则「禁用」变成「换条腿照样跑」——
    原钩子正是这个形状：`_PARALLEL` 只减串行清单、不减 disabled）。

用法：
  python scripts/git-hooks/pytest_full_face.py        # 三行 KEY:值（空格分隔路径）
输出：
  DISABLED:tests/x.py tests/y.py
  SERIAL:tests/test_design_canon.py
  PARALLEL:tests/test_a.py tests/test_b.py …
  末行 `TOTALS:<仓库面> <串行> <并行> <禁用>`（供钩子打印与对账）。
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_SERIAL_LIST_FILE = os.path.join(ROOT, "scripts", "git-hooks", "pytest_serial_files.txt")

sys.path.insert(0, os.path.join(ROOT, "scripts"))


def repo_test_files(root=ROOT):
    """门禁 FULL 的仓库面：``tests/test_*.py``，相对路径、排序（与钩子原 glob 同形）。"""
    tests_dir = os.path.join(root, "tests")
    try:
        names = [n for n in os.listdir(tests_dir)
                 if n.startswith("test_") and n.endswith(".py")]
    except OSError:
        return []
    return sorted("tests/" + n for n in names)


def serial_files(path=_SERIAL_LIST_FILE):
    """篡改型串行组清单（# 注释与空行剔除，条目原样保留）。"""
    try:
        with open(path, encoding="utf-8") as f:
            return [ln.strip() for ln in f
                    if ln.strip() and not ln.strip().startswith("#")]
    except OSError:
        return []


def disabled_paths(root=ROOT):
    """`test.config.json` 里 pytest 的 disabled 名单，还原成 `tests/<文件名>` 相对路径。

    fail-safe：配置读不到／形态不认识 ＝ 返回空（＝全启用），与原钩子吞掉 stderr 的行为一致；
    宁可多跑也不静默少跑，这是门禁面，不是性能面。
    """
    try:
        from test_config import load_config  # noqa: PLC0415
        files = load_config().get("pytest", {}).get("files", {})
    except Exception:  # 配置缺失/损坏：全启用（fail-safe，非 fail-open 的少跑）
        return []
    return sorted("tests/" + name for name, enabled in files.items() if enabled is False)


def build_face(all_files, serial, disabled):
    """按三条判据算出（串行组, 并行组）。纯函数，供 tests/test_scope_guard.py 表驱动钉死。

    关键不变量（本模块存在的理由）：
      1. 返回的两组与 ``disabled`` **交集为空**——名单真执法；
      2. 串行组∪并行组∪disabled ＝ 仓库面（当 serial ⊆ 仓库面时）——除名单外零丢失；
      3. 串行组∩并行组＝空——不会出现「串行跑一遍又并行跑一遍」的双算。
    """
    dset = set(disabled)
    sset = set(serial)
    kept_serial = [f for f in serial if f not in dset]
    parallel = [f for f in all_files if f not in sset and f not in dset]
    return kept_serial, parallel


def main():
    all_files = repo_test_files()
    serial = serial_files()
    disabled = disabled_paths()
    kept_serial, parallel = build_face(all_files, serial, disabled)
    print("DISABLED:" + " ".join(disabled))
    print("SERIAL:" + " ".join(kept_serial))
    print("PARALLEL:" + " ".join(parallel))
    print("TOTALS:%d %d %d %d" % (len(all_files), len(kept_serial), len(parallel), len(disabled)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
