#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""守卫层测试统一入口（2026-08-23 建，P0-A 统一触发面 B 项）。

用途：让「手动跑守卫」与「pre-commit 门禁」永远是同一组文件——读同一份 staged、
复用同一份 select_tests，杜绝「自己跑测试就混乱」的维护负担。

行为：
  直接运行：解析 staged → 判定 SCOPE → 执行对应 pytest
    - FULL     → 全量 pytest tests/（json/输出含 scope=FULL）
    - 守卫列表  → 只跑守卫套件/裁剪文件（json/输出含 scope=<files>）
    - ""（跳过）→ 打印跳过，不执行
    - 含 SERVER 令牌（P0-03 server/ 域）→ 自动剥离，仅跑 pytest 侧
      （Node 侧门禁 tsc+Japa 由 pre-commit 的 server/ 段按 staged 独立执行）
  选项：
    --resolve     只输出 SCOPE 原始串（含可选 SERVER 令牌，空格分隔 / FULL / 空），
                  不执行 pytest（供 pre-commit 复用并自行剥离）
    --full        强制全量 pytest tests/（绕过 staged 判定，等价顶层 `pytest tests/`）
    --dry-run     只打印将执行的命令，不实际运行（配合 --resolve 看 JSON）

可注入环境变量（测试用）：
    STAGED_STATUS="A\tpath1 M\tpath2 ..."   —— 覆盖 git diff --name-status（tab 分隔）
    （未设置时读真实 staged）

退出码：0 = 通过/跳过；1 = pytest 失败 / 解析失败（fail-closed，供 pre-commit 使用）。
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pytest_scope as ps  # noqa: E402

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = ps.ROOT


def _staged_files():
    """staged 文件列表。STAGED_STATUS 注入优先（测试用），否则读真实 staged。"""
    injected = os.environ.get("STAGED_STATUS", "").strip()
    if not injected:
        return ps.staged_files()
    files = []
    for tok in injected.split(","):
        tok = tok.strip()
        if not tok:
            continue
        # 形如 "A\tpath"（含 tab）→ (status, path)；否则按 M 处理
        if "\t" in tok:
            st, _, p = tok.partition("\t")
            files.append((st.strip()[:1] or "M", p.strip()))
        else:
            files.append(("M", tok))
    return files


def _resolve_scope():
    """返回 (scope, is_full, is_skip)。scope 为空格分隔文件列表 / 'FULL' / ''。"""
    scope = ps.select_tests(_staged_files())
    return scope, scope == "FULL", scope == ""


def _split_server(scope):
    """scope 可能含 SERVER 令牌（P0-03 server/ 域）。剥离返回 (server_hit, py_scope)。

    SERVER 只触发 Node 侧门禁（pre-commit server/ 段按 staged 独立执行），
    本脚本仅负责 pytest 侧（FULL / 文件列表 / 空=跳过）。
    """
    tokens = scope.split()
    server_hit = "SERVER" in tokens
    py_tokens = [t for t in tokens if t != "SERVER"]
    return server_hit, " ".join(py_tokens)


def _pytest_cmd(scope_files):
    """返回 pytest 命令 argv（守卫层/裁剪文件追加 tests/ 前缀）。"""
    argv = [sys.executable, "-m", "pytest", "-q"]
    for f in scope_files.split():
        argv.append(os.path.join("tests", f))
    return argv


def _report_unclassified(files):
    """FULL 时点名「未归类」肇因文件（打到 stderr，进 pre-commit 日志）。

    为什么要点名：`unknown → FULL` 是 fail-closed 兜底，但它静默——提交者只看到
    「跑了全量」，看不出是谁顶上去的，于是既无法优化、也察觉不到某个高频改动面
    一直没被收录（实测 400 笔历史提交 54.5% 落全量，多数由少数几个未收录路径造成）。
    """
    try:
        unclassified = ps.unclassified_files(files)
    except Exception:
        return
    if not unclassified:
        return
    print("[guard-tests] ⚠️ 以下 %d 个文件未收录裁剪映射 → 本次落全量 pytest（fail-closed）："
          % len(unclassified), file=sys.stderr)
    for f in unclassified[:20]:
        print("[guard-tests]     %s" % f, file=sys.stderr)
    if len(unclassified) > 20:
        print("[guard-tests]     …（其余 %d 个省略）" % (len(unclassified) - 20), file=sys.stderr)
    print("[guard-tests]   收敛办法：在 scripts/git-hooks/pytest_scope.py 的 PRECISE_TESTS / "
          "CANON_DOMAIN_TESTS / TOOLS_TESTS 中补映射（须先读过守卫源码确认它真的解析该文件）。",
          file=sys.stderr)


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    resolve_only = "--resolve" in argv
    force_full = "--full" in argv
    dry_run = "--dry-run" in argv

    if force_full:
        scope = "FULL"
        server_hit = False
        py_scope = "FULL"
    else:
        _files = _staged_files()
        scope = ps.select_tests(_files)
        if "FULL" in scope.split():
            _report_unclassified(_files)
        server_hit, py_scope = _split_server(scope)
    is_full = py_scope == "FULL"
    is_skip = py_scope == ""

    if resolve_only:
        # 原样输出（含 SERVER 令牌），由 pre-commit 端剥离后跑 pytest 侧
        print(scope)
        return 0

    # 默认也输出可解析 JSON（方便脚本消费），人类可读信息走 stderr
    info = {"scope": scope, "full": is_full, "skip": is_skip}
    if dry_run:
        if is_full:
            cmd = [sys.executable, "-m", "pytest", "tests/", "-q"]
        elif is_skip:
            cmd = []
        else:
            cmd = _pytest_cmd(py_scope)
        info["cmd"] = cmd
        print(json.dumps(info, ensure_ascii=False))
        return 0

    if is_skip:
        print("[guard-tests] 变更不涉及守卫覆盖面（前端/临时产物）→ 跳过", file=sys.stderr)
        return 0
    if is_full:
        print("[guard-tests] 变更涉及核心模块/无法裁剪 → 全量 pytest", file=sys.stderr)
        cmd = [sys.executable, "-m", "pytest", "tests/", "-q"]
    else:
        print("[guard-tests] 守卫层/裁剪测试: %s" % py_scope, file=sys.stderr)
        cmd = _pytest_cmd(py_scope)
    if server_hit:
        print("[guard-tests] SERVER 令牌：Node 侧门禁（tsc+Japa）由 pre-commit server/ 段执行，此处仅 pytest 侧。", file=sys.stderr)
    print(json.dumps(info, ensure_ascii=False))
    r = subprocess.run(cmd, cwd=ROOT)
    return r.returncode


if __name__ == "__main__":
    sys.exit(main())