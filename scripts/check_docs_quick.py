#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""check_docs_quick.py — 方案文档产出即快检（门禁前置化，P3）。

设计意图（主理人专章）：AI 改不全 / 改越多漂移越多，靠机器在改动后拦下，
而不是指望 AI 自己查全。此前方案文档在制期间只能等 commit 被 pre-commit
全仓扫卡（2026-08-20 已两次踩坑：syncMemberGrant 方案文档禁词 + envId 硬值）。
本脚本把「方案文档产出时即时过闸」变成一条命令，三步全绿再 commit，避免
commit 时全仓门禁的反复卡顿。

用法：
    python scripts/check_docs_quick.py docs/方案/YYYY-MM-DD-标题.md [docs/...更多]

三步（与 pre-commit 全仓闸门同口径，仅收敛到给定文件）：
    1. scripts/docs_lint.py --files <paths>    死链 / 死链-html / 死链-md / 术语漂移 / 版本断言漂移
    2. tools/validate_canon.py --files <paths> AppID / 版本号 / owner openid 漂移
    3. 内联术语守卫                              逐行扫术语单源的禁用词清单（§9.2，豁免定义文件）

退出码：0=全绿通过；非 0=存在 errors（任一闸门拦截）。
pre-commit 仍保留全仓 docs_lint + doc_drift 兜底；本脚本是**产出时刻**的前置快检。
"""
import os
import re
import subprocess
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(REPO, "docs")

# §9.2 术语守卫豁免文件（定义规范词与别称的文件不扫）
_TERM_EXEMPT = {
    "docs/system/工程纪律手册.md",  # 规则定义文件，正文引用规范词与别称
    "docs/system/术语与版本.md",    # 单源文件自身定义规范词与别称
}


def _load_forbidden():
    """从术语单源读禁用词清单。清单为空时术语守卫不产生错误。"""
    try:
        txt = open(os.path.join(REPO, "docs/system/术语与版本.md"),
                   encoding="utf-8").read()
    except OSError:
        return []
    return re.findall(r"lint:forbidden\s+(\S+)", txt)


def _run(cmd):
    """运行子命令，返回 (exit_code, stdout)。捕获输出避免污染主进程。"""
    r = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    return r.returncode, (r.stdout or "") + (r.stderr or "")


def _inline_term_guard(paths):
    """第三步：内联术语守卫（不调 pytest，逐行扫术语单源里的禁用词）。"""
    forbidden = _load_forbidden()
    if not forbidden:
        return []
    errors = []
    for p in paths:
        rel = os.path.relpath(p, REPO).replace(os.sep, "/")
        if rel in _TERM_EXEMPT:
            continue
        try:
            lines = open(p, encoding="utf-8").read().splitlines()
        except OSError as e:
            errors.append("[术语] 无法读取 %s：%s" % (rel, e))
            continue
        for i, line in enumerate(lines, 1):
            for term in forbidden:
                if term in line:
                    errors.append(
                        "[术语] %s:%d 含禁用词「%s」（违反 §9.2）"
                        % (rel, i, term)
                    )
    return errors


def main(argv):
    paths = [a for a in argv if not a.startswith("-")]
    if not paths:
        sys.stderr.write("用法：python scripts/check_docs_quick.py <docs/...路径> [更多]\n")
        return 2
    # 统一转为仓库绝对路径，传给下游两脚本
    abs_paths = [p if os.path.isabs(p) else os.path.join(REPO, p) for p in paths]
    for p in abs_paths:
        if not os.path.isfile(p):
            sys.stderr.write("check_docs_quick：文件不存在 %s\n" % p)
            return 2

    all_errors = []
    print("=" * 60)
    print("方案文档快检（门禁前置化）  ·  %d 个文件" % len(paths))
    for p in paths:
        print("  - %s" % p)
    print("=" * 60)

    # 步骤 1：docs_lint --files（死链/术语/版本）
    print("\n[1/3] docs_lint（死链 / 术语 / 版本）…")
    code, out = _run([sys.executable, "scripts/docs_lint.py", "--files"] + abs_paths)
    if out.strip():
        print(out.rstrip())
    if code != 0:
        all_errors.append("docs_lint 拦截")

    # 步骤 2：validate_canon --files（envId / AppID / 版本 / openid 漂移）
    print("\n[2/3] validate_canon（envId / AppID / 版本 / openid 漂移）…")
    code, out = _run([sys.executable, "tools/validate_canon.py", "--files"] + abs_paths)
    if out.strip():
        print(out.rstrip())
    if code != 0:
        all_errors.append("validate_canon 拦截")

    # 步骤 3：内联术语守卫（术语单源的禁用词清单）
    print("\n[3/3] 术语守卫（§9.2 禁用词清单）…")
    term_errors = _inline_term_guard(abs_paths)
    for e in term_errors:
        print("   " + e)
    if term_errors:
        all_errors.append("术语守卫拦截")

    print("=" * 60)
    if all_errors:
        print("❌ 方案文档快检未通过（%s）。修复后重跑；确有历史/豁免语境请参照各闸门豁免口径。" % "、".join(all_errors))
        print("=" * 60)
        return 1
    print("✅ 方案文档快检通过（docs_lint / validate_canon / 术语守卫 三闸门全绿）。")
    print("=" * 60)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))