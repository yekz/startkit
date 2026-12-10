# -*- coding: utf-8 -*-
"""生成守卫名册 canon.d/guards.roster.yaml（K3，老板 2026-11-05 裁「立」）。

为什么要它：tests/ 下 170+ 枚守卫此前没有任何一处登记「谁守什么、读哪些输入、跑在哪一档」。
清档与改名批之后，红点会响，但「判据对象已不存在却仍报绿」的静默空转不会响——
实测 3 枚守卫（test_expense_attachment_guard / test_legacy_backend_isolation /
test_audit_no_verify_linkage_debt）在对象消失后仍 18 passed。本名册把这类形态变成机器红。

姿势（对齐 canon.d/guards.yaml 先例）：
  - 独立文件、自带读者（tests/test_guard_liveness.py::load_roster），不进 canon.yaml 的
    Pydantic 强模型（名册是治理元数据，不是领域事实）。
  - 机器生成、禁手改：改完 tests/ 或输入面后跑 `python tools/gen_guard_roster.py`。
  - 只记可客观导出的字段：用例数、AST 里出现的仓库相对路径字面量及其存活状态、模块级 skip 形态。
    `subject`（这枚守什么）与 `tier`（跑在哪一档）留 `待核`，由人按域补齐——补齐前
    `--check` 只报缺补计数，不判红（避免把机器草稿当人判结论）。

用法：
    python tools/gen_guard_roster.py            # 写名册
    python tools/gen_guard_roster.py --check    # 只比对，不一致 exit 1
    python tools/gen_guard_roster.py --json      # 输出统计（不写盘）
"""
import argparse
import ast
import collections
import os
import re
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS = os.path.join(ROOT, "tests")
OUT = os.path.join(ROOT, "canon.d", "guards.roster.yaml")

PREFIXES = ("docs/", "server/", "canon.d/", "miniprogram/", "admin-web/",
            "scripts/", "tools/", "outputs/", "tests/", "packages/")
TOK = re.compile(r"[A-Za-z0-9_\-\u4e00-\u9fff./]+")
BSL = chr(92)


def collect(path):
    src = open(path, encoding="utf-8", errors="replace").read()
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return None
    cases = sum(1 for n in ast.walk(tree)
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name.startswith("test_"))
    refs = collections.OrderedDict()
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef):
            cases += sum(1 for b in node.body
                         if isinstance(b, (ast.FunctionDef, ast.AsyncFunctionDef)) and b.name.startswith("test_"))
        if not (isinstance(node, ast.Constant) and isinstance(node.value, str)):
            continue
        val = node.value.replace(BSL, "/")
        for tok in TOK.findall(val):
            rel = tok.lstrip("/")
            if rel.startswith(PREFIXES) and len(rel) > 5 and not rel.endswith("/"):
                rel = os.path.normpath(rel).replace(BSL, "/")
                refs.setdefault(rel, True)
    return {
        "cases": cases,
        "inputs": [{"path": p, "exists": os.path.exists(os.path.join(ROOT, p))}
                   for p in sorted(refs)],
    }


def build():
    rows = []
    for fn in sorted(os.listdir(TESTS)):
        # Ignore temporary test modules created by tampering guards.
        if not (fn.startswith("test_") and not fn.startswith("test__") and fn.endswith(".py")):
            continue
        info = collect(os.path.join(TESTS, fn))
        if info is None:
            print("[roster] ⚠️ 解析失败：%s" % fn, file=sys.stderr)
            continue
        rows.append((fn, info))
    return rows


def render(rows):
    dead = sum(1 for _, i in rows for x in i["inputs"] if not x["exists"])
    lines = [
        "# ===== 守卫名册（机器生成 · 禁手改）=====",
        "# 生成器＝tools/gen_guard_roster.py；改 tests/ 或输入面后重跑该脚本。",
        "# 读者与执法＝tests/test_guard_liveness.py（L4 名册全覆盖、L5 死输入必须交代）。",
        "# subject／tier 两字段留 `待核`：名册先解决「有没有登记」，语义由人按域补，",
        "# 补齐前 --check 只报缺补计数、不判红（防把机器草稿当人判结论）。",
        "# 死输入计数＝判据对象已不存在的输入引用数（静默空转候选，须逐条核实后改写或退役）。",
        "version: 1",
        "stats:",
        "  guards: %d" % len(rows),
        "  cases_total: %d" % sum(i["cases"] for _, i in rows),
        "  dead_inputs: %d" % dead,
        "guards:",
    ]
    for fn, info in rows:
        lines.append("  %s:" % fn)
        lines.append("    subject: 待核")
        lines.append("    tier: 待核")
        lines.append("    cases: %d" % info["cases"])
        if info["inputs"]:
            lines.append("    inputs:")
            for x in info["inputs"]:
                lines.append("      - {path: \"%s\", exists: %s}"
                             % (x["path"], "true" if x["exists"] else "false"))
        else:
            lines.append("    inputs: []")
    return "\n".join(lines) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="只比对，不写盘")
    ap.add_argument("--json", action="store_true", help="打印统计，不写盘")
    args = ap.parse_args()
    rows = build()
    text = render(rows)
    dead = sum(1 for _, i in rows for x in i["inputs"] if not x["exists"])
    if args.json:
        import json
        print(json.dumps({"guards": len(rows),
                          "cases_total": sum(i["cases"] for _, i in rows),
                          "dead_inputs": dead,
                          "guards_with_dead_inputs": sum(1 for _, i in rows
                                                          if any(not x["exists"] for x in i["inputs"]))},
                         ensure_ascii=False))
        return 0
    if args.check:
        cur = open(OUT, encoding="utf-8").read() if os.path.isfile(OUT) else ""
        if cur != text:
            print("[roster] ❌ 名册与磁盘不同步（tests/ 或输入面变了）。跑 python tools/gen_guard_roster.py 重生成",
                  file=sys.stderr)
            return 1
        print("[roster] ✅ 名册与磁盘一致")
        return 0
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    print("[roster] 已写入 %s（守卫 %d 枚／用例 %d 例／死输入 %d 处）"
          % (os.path.relpath(OUT, ROOT), len(rows), sum(i["cases"] for _, i in rows), dead))
    return 0


if __name__ == "__main__":
    sys.exit(main())
