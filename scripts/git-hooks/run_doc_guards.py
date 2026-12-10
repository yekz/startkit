#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""文档面守卫闸门（丙①②，2026-09-22）：让「只改文档就能破」的守卫在纯 .md 提交里也执行。

单源登记表 = canon.d/guards.yaml 的 doc_guards.paths.values（pytest 路径，可带 ::用例名）。
pre-commit 的「仅文档改动（.md）→ 跳过 pytest」分支在 exit 0 之前调用本脚本，
把该清单跑一遍；其余慢速门禁仍按原逻辑跳过。

判据不写在别处：tests/test_structural_governance.py 的 丙①② 段 importlib 加载本文件，
禁复制副本（同 D1/D2 收口双源的先例）。

用法：
    python3 scripts/git-hooks/run_doc_guards.py            # 校验登记表 + 跑子集（pre-commit 用）
    python3 scripts/git-hooks/run_doc_guards.py --check    # 只校验登记表，不跑测试
"""
import os
import subprocess
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from canon_schema import load_guards  # noqa: E402

SECTION = "doc_guards"
LIST_KEY = "paths"


def load_paths():
    """读登记表；键缺失按空清单返回（由 validate 判红，禁静默放行）。"""
    node = (load_guards().get(SECTION) or {}).get(LIST_KEY) or {}
    return [str(v).strip() for v in (node.get("values") or []) if str(v).strip()]


def validate(paths):
    """登记表自证：空表即红；每条路径（含 ::用例名）必须在磁盘上可解析。"""
    if not paths:
        return ["%s.%s.values 为空——登记被清空，文档面守卫将零约束（防「扫空即绿」）"
                % (SECTION, LIST_KEY)]
    violations = []
    for entry in paths:
        file_part, _, test_name = entry.partition("::")
        abs_path = os.path.join(ROOT, file_part.replace("/", os.sep))
        if not os.path.isfile(abs_path):
            violations.append("%s：文件不存在" % entry)
            continue
        if not test_name:
            continue
        with open(abs_path, encoding="utf-8") as f:
            body = f.read()
        if ("def %s(" % test_name) not in body:
            violations.append("%s：该文件里没有这个用例函数（用例改名/删除后登记未同步）" % entry)
    return violations


def main(argv):
    paths = load_paths()
    violations = validate(paths)
    if violations:
        print("[run_doc_guards] ❌ 文档面守卫登记表不合法：", file=sys.stderr)
        for v in violations:
            print("  - %s" % v, file=sys.stderr)
        print("[run_doc_guards] 修复：改 canon.d/guards.yaml 的 %s.%s.values，"
              "使其与磁盘上的真实守卫路径一致。" % (SECTION, LIST_KEY), file=sys.stderr)
        return 1
    if "--check" in argv:
        print("[run_doc_guards] ✅ 登记表校验通过（%s 条）" % len(paths))
        return 0
    cmd = [sys.executable, "-m", "pytest", "-q", "--tb=short", "-p", "no:cacheprovider",
           "--basetemp=" + os.path.join("scripts", "tmp", "pytest-doc-guards")] + paths
    print("[run_doc_guards] 纯文档提交也必跑的文档面守卫：%s 条登记" % len(paths))
    return subprocess.run(cmd, cwd=ROOT).returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
