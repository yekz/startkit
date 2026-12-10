#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""check_ssot.py — SSOT 全量兜底守卫（三合一编排器）。

把三个 SSOT 守卫聚合为一个入口，保证「canon 里有什么，就全量兜底查什么」：
  1. validate_canon.py     — 漂移扫描（AppID/体验版号/设计版本/openid，文档+代码）
  2. check_ghost_tokens.py — 幽灵 token（var() 引用必须有定义）
  3. validate_design.py    — 设计契约反查（coreTokens/主题白名单/组件对账/chrome）

用法：
  python tools/check_ssot.py            # 全量：三守卫全仓跑（CI / pytest G-D5a 兜底）
  python tools/check_ssot.py --files …  # 增量：只跑 validate_canon 比对类检查

为什么 ghost/design 不能增量（--files 无效）：
  - check_ghost_tokens：新文件 var(--x) 引用的定义可能在旧文件——单文件无法判定「无定义」
  - validate_design：组件清单/主题白名单是全局双向对账——单文件无法验证
→ 结论：新增文件（历史上没有的）必须触发全量模式；只有「纯修改」才可走 validate_canon 增量。

退出码：0=全过，1=任一守卫 FAIL。
"""
import os
import subprocess
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(REPO_ROOT, "tools")

GUARDS = [
    ("canon 漂移扫描", os.path.join(TOOLS, "validate_canon.py")),
    ("幽灵 token 引用", os.path.join(TOOLS, "check_ghost_tokens.py")),
    ("设计契约反查", os.path.join(TOOLS, "validate_design.py")),
]

FILES_FLAG = "--files"


def run_guard(name, script, extra_args, inproc=False):
    """执行单个守卫。inproc=True（2026-08-23 加）：进程内 import 并调用工具主函数，
    免 subprocess fork——pytest 复用路径。普通 CLI 调用仍走 subprocess（行为不变）。
    注意：进程内 import 会触发工具的模块级 load_guards / 定义收集，与 CLI 等价。"""
    if inproc:
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            os.path.splitext(os.path.basename(script))[0], script)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        old_argv = list(sys.argv)
        sys.argv = [script] + list(extra_args)
        try:
            return mod.main()
        finally:
            sys.argv = old_argv
    r = subprocess.run(
        [sys.executable, script] + extra_args,
        capture_output=True, text=True, cwd=REPO_ROOT,
        encoding="utf-8", errors="replace",
    )
    for line in (r.stdout or "").splitlines() + (r.stderr or "").splitlines():
        if line.strip():
            print(f"[{name}] {line}")
    return r.returncode


# 进程内可编程入口（加）：pytest 复用免 fork。
# run_ssot_guards(force=True) 跳过缓存强制重跑（自证篡改探针用）。
# 缓存失效（改，P2 登记项）：原 _cache_full 无失效语义——隐含假设
# 「进程生命周期内输入不变」，与  canon_schema P0（dev server 旧快照写回）
# 同族。篡改型测试窗口内首次调用会把当时的 FAIL/PASS 钉进整个进程，后续调用读到
# 陈旧结果（顺序敏感抖动诱因）。修法同款：按「canon 源 + 被扫文档集」指纹失效——
# 输入未变则命中（性能等同旧缓存），任一文件一变即重跑，无需 cache_clear。
_cache_full = None  # (fingerprint, (exit_code, text))


def _guard_inputs_fingerprint() -> tuple:
    """三守卫的输入面指纹（口径 = 进程内 pytest 场景实际可变的输入）：
    canon.yaml + canon.d/*.yaml + canon.secrets.yaml（事实源）
    + docs/**（md/css/html，被扫文档面）
    + 仓库根级 .md / 自证探针代码文件（validate_canon 的根 md 采集 + 各自证用例写根目录
      `_drift-*` 探针——篡改窗口正是发生在这一层）。
    代码树（miniprogram/server/admin-web/src 的「设计版本声明」扫描面）不入指纹：
    pytest 进程内没有会篡改业务代码文件的用例（G-D5a 唯一消费方只依赖 canon+文档态），
    且篡改型用例全部走物理文件（canon.d / 根探针），已被上面三类罩住。
    元素 = (相对路径, mtime_ns, size)；mtime_ns 防同秒连续改写漏判（canon_schema 同款）。
    stat 成本 << 守卫实跑（秒级），未变时命中缓存仍免三次工具执行。"""
    import glob as _glob
    paths = [os.path.join(REPO_ROOT, "canon.yaml"),
             os.path.join(REPO_ROOT, "canon.secrets.yaml")]
    paths += sorted(_glob.glob(os.path.join(REPO_ROOT, "canon.d", "*.y*ml")))
    for pat in ("docs/**/*.md", "docs/**/*.css", "docs/**/*.html"):
        paths += sorted(_glob.glob(os.path.join(REPO_ROOT, pat), recursive=True))
    # 根级：全部 .md（README/AGENTS/被删恢复的 _drift-* 自证探针都在这一层）
    paths += sorted(p for p in _glob.glob(os.path.join(REPO_ROOT, "*.md")) if os.path.isfile(p))
    # 根级自证探针代码文件（_drift-code-* 等下划线前缀探针，避免全根目录遍历）
    paths += sorted(_glob.glob(os.path.join(REPO_ROOT, "_drift-*")))
    fp = []
    for p in paths:
        try:
            st = os.stat(p)
            fp.append((os.path.relpath(p, REPO_ROOT), st.st_mtime_ns, st.st_size))
        except OSError:
            fp.append((os.path.relpath(p, REPO_ROOT), None, None))
    return tuple(fp)


def run_ssot_guards(force=False, inproc=False):
    """全量模式可编程入口，返回 (exit_code, text)。带指纹缓存（2026-09-14 改）：
    同进程内对「canon 源 + 被扫文档集」同一状态重复调用只跑一次三工具；输入任一文件
    一变（篡改型测试物理改 canon.d/docs）自动重跑——不再需要调用方自觉传 force
    才能看新鲜态（force=True 语义保留 = 无条件重跑且不落缓存）。
    inproc=True（2026-08-23 加）：进程内调用三工具主函数（免 fork），pytest 复用。
    """
    global _cache_full
    fp = _guard_inputs_fingerprint()
    if _cache_full is not None and _cache_full[0] == fp and not force:
        return _cache_full[1]
    out = []
    failures = []
    print(f"[check_ssot] 全量模式：{len(GUARDS)} 个 SSOT 守卫全仓兜底")
    for name, script in GUARDS:
        print(f"\n── {name} ──")
        code = run_guard(name, script, [], inproc=inproc)
        if code != 0:
            failures.append(name)
    if failures:
        text = f"\n[check_ssot] ❌ FAIL（{len(failures)}/{len(GUARDS)} 守卫）：{', '.join(failures)}"
        print(text)
        out.append(text)
        result = (1, "\n".join(out))
    else:
        print("\n[check_ssot] ✅ 全部守卫通过（canon 漂移 / 幽灵 token / 设计契约）")
        result = (0, "")
    if not force:
        _cache_full = (fp, result)
    return result


def main():
    # --files 增量：仅 validate_canon 比对类检查（ghost/design 全局语义无法增量）
    files_mode = FILES_FLAG in sys.argv
    if files_mode:
        idx = sys.argv.index(FILES_FLAG)
        file_args = sys.argv[idx:]
        print("[check_ssot] 增量模式：只扫变更文件的 canon 比对类漂移")
        code = run_guard("canon 漂移(增量)", GUARDS[0][1], file_args)
        print("[check_ssot] ✅ 增量扫描通过" if code == 0 else "[check_ssot] ❌ 增量扫描 FAIL")
        return code

    code, text = run_ssot_guards()
    if text:
        print(text, end="")
    return code


if __name__ == "__main__":
    sys.exit(main())
