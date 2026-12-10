#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""check_ssot_completeness.py — SSOT 完备性检查（「该收归未收归」的反向收归发现）。

方案：docs/方案/2026-08-21-SSOT完备性检查-反向收归发现.md（2026-08-21 定稿）。
补齐 SSOT 守卫的完备性缺口（P0-2「枚举即完备」前提未验证）——现有守卫全是
「已收归值的不漂移」正向防线，本工具新增「该收归的都收归」的反向发现。

六项能力（A1/A2/B1/B2/B3/C1，B3 由 tests/test_rules_registry.py G-R11 承担，本工具输出统计）：
  A1 代码魔法值未收归检测：扫业务代码硬编码 canon 事实值（版本号/模型名/host），
     且文件未 require 对应 canon-*.generated.js → WARN。
  A2 canon 叶子引用率指标化：canon 公开叶子值中「被 docs 引用」的比例 M/N。
  B1 形态发现→收归提示：文档/代码命中「易变事实形态」（guards.yaml completeness.forms）
     但 facts 未登记覆盖 → 提示「疑似该收归未收归」。
  B2 生成物消费方检查：canon-*.generated.js 每个常量在业务代码是否有消费方。
  B3 规则登记册完备性：implemented_* 规则必须有 backend_loc（G-R11 收紧），本工具读 yaml 输出统计。

用法：
  python tools/check_ssot_completeness.py            # 全量报告（stdout）
  python tools/check_ssot_completeness.py --quiet    # 仅指标总览（报告用）
退出码：0=通过（全部 WARN 级，不阻断）；1=内部错误（fail-loud，防守卫空壳）。
"""
import functools
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from canon_schema import load_canon, load_guards  # noqa: E402

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS_DIR = os.path.join(REPO_ROOT, "docs")

# 与 validate_canon.py code 域一致（代码扫描面）
# 扫描面扩展到 server/ 新后端。（Phase 2 归档改造：）
CODE_ROOTS = ("miniprogram", "server", "admin-web/src")
CODE_EXTS = (".ts", ".wxml", ".js", ".vue", ".tsx", ".jsx")
CODE_SKIP_DIRS = {"node_modules", "miniprogram_npm", "dist", ".build", "outputs", "archive"}

# 生成物路径（B2 消费方检查）
GENERATED_GLOBS = (
    "miniprogram/utils/canon-*.generated.ts",
    "server/app/services/lib/canon-*.generated.ts",
    "server/app/canon-*.generated.ts",
)

# 排除目录（docs 扫描面，与 check_canon_refs/docs_lint 对齐）
EXCLUDE_FRAGS = ("/generated/", "/out/", "/archive/", "/品牌色探索/", "/prd/archive/")
# 生成物自身不参与形态扫描/引用判定（自我引用致 fresh 漂移，与 RBAC-矩阵总览同列）
REPORT_DOC = "docs/testing/SSOT-完备性报告.md"

# B2 豁免：测试目录不算消费方（测试断言生成物内容本身，如 G-2 新鲜度，非业务消费）
# ：admin-web/tests 已归档 docs/archive/admin-web-tests/tests/，
# 归档目录由上方 EXCLUDE_FRAGS 的 "/archive/" 兜底豁免，此列表不再需要旧路径
B2_CONSUME_SKIP = ("tests/",)
# B2 零消费稳定豁免：canon 生成物导出的「元信息/包装名」非业务消费目标，
# 业务代码通过具体枚举值（VALUES.BIZ_XXX）消费，这些聚合名本就不该被直接引用。
B2_ZERO_USE_ALLOW = {"DESC", "STATUS", "DOMAINS", "RULES", "VALUES"}
# A1 路径豁免：版本号由 scripts/deploy.sh 在 upload 前自动从 canon.d/deploy.yaml
# 同步写回 miniprogram/version.ts（SSOT=canon，非手改硬编码），扫描器写回后命中字面量属盲点。
A1_PATH_ALLOW = ("miniprogram/version.ts",)


@functools.lru_cache(maxsize=None)
def _read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


@functools.lru_cache(maxsize=1)
def _code_files():
    """收集业务代码文件（排除依赖/构建产物）。"""
    files = []
    for root in CODE_ROOTS:
        base = os.path.join(REPO_ROOT, root)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, fnames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in CODE_SKIP_DIRS]
            for fn in fnames:
                if fn.endswith(CODE_EXTS):
                    files.append(os.path.join(dirpath, fn))
    return tuple(files)


@functools.lru_cache(maxsize=1)
def _doc_files():
    """收集 docs 下散文 .md（排除生成物/归档/探索稿/本报告自身）。"""
    out = []
    for dp, _dn, fns in os.walk(DOCS_DIR):
        for fn in fns:
            if not fn.endswith(".md"):
                continue
            full = os.path.join(dp, fn)
            rel = os.path.relpath(full, REPO_ROOT).replace(os.sep, "/")
            if rel == REPORT_DOC:
                continue  # 生成物自身不参与扫描（自我引用漂移）
            if any(frag in rel for frag in EXCLUDE_FRAGS):
                continue
            out.append(full)
    return tuple(out)


# ======================================================================
# A1：代码魔法值未收归检测
# ======================================================================
# 口径：文件含 canon 事实值字面量（版本号/模型名/ai host）且未 require canon-*.generated → WARN。
# 不扫 envId/AppID（运行时合法消费，见 validate_canon code_mode 口径）。
_A1_PATTERNS = []  # [(name, regex)]


def _build_a1_patterns():
    if _A1_PATTERNS:
        return _A1_PATTERNS
    c = load_canon().model_dump()
    ai = c.get("ai", {})
    d = c.get("deploy", {})
    pats = []
    if d.get("currentExperienceVersion"):
        pats.append(("体验版号", re.compile(re.escape(str(d["currentExperienceVersion"])))))
    for k in ("vlModel", "turboModel"):
        if ai.get(k):
            pats.append(("ai." + k, re.compile(re.escape(str(ai[k])))))
    if ai.get("host"):
        pats.append(("ai.host", re.compile(re.escape(str(ai["host"])))))
    _A1_PATTERNS.extend(pats)
    return _A1_PATTERNS


def scan_a1():
    """A1：代码硬编码 canon 事实（未引用生成物）。返回 [(name, relfile, value)]。"""
    pats = _build_a1_patterns()
    if not pats:
        return []
    out = []
    for f in _code_files():
        rel = os.path.relpath(f, REPO_ROOT).replace(os.sep, "/")
        if rel in A1_PATH_ALLOW:
            continue
        text = _read(f)
        # 该文件是否已消费任一生成物
        consumed = bool(re.search(r"canon-[a-z]+\.generated", text))
        if consumed:
            continue
        for name, rx in pats:
            for m in rx.finditer(text):
                # 排除注释行（行首 // 或 块注释内）
                ln_start = text.rfind("\n", 0, m.start()) + 1
                line = text[ln_start:text.find("\n", m.start())]
                if line.lstrip().startswith(("//", "*", "#")):
                    continue
                out.append((name, rel, m.group(0)))
    # 去重（同文件同值多条只报一次）
    seen = set()
    uniq = []
    for name, rel, val in out:
        k = (name, rel, val)
        if k in seen:
            continue
        seen.add(k)
        uniq.append(k)
    return uniq


# ======================================================================
# A2：canon 叶子引用率
# ======================================================================
# 口径：与 check_canon_refs.py 反向审计一致——排除机密前缀 + 代码消费前缀，
# 公开叶子中「被 docs 引用」（{{path}} 或值出现）的比例。

_PRIVACY_PREFIX = ("secrets.", "env.ownerOpenids.", "conventions.notify.openId")
_CODE_CONSUMED_PREFIX = (
    "meta.", "deploy.", "ui.", "design.coreTokens.", "data.",
)


def _leaf_paths(d, prefix=""):
    out = []
    for k, v in d.items():
        p = f"{prefix}.{k}" if prefix else k
        if isinstance(v, dict):
            out.extend(_leaf_paths(v, p))
        else:
            out.append(p)
    return out


def _resolve(d, path):
    cur = d
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            raise KeyError(path)
    return cur


def scan_a2():
    """A2：返回 (referenced, total, zero_refs)。"""
    d = load_canon().model_dump()
    leaves = [p for p in _leaf_paths(d)
              if not p.startswith(_PRIVACY_PREFIX) and not p.startswith(_CODE_CONSUMED_PREFIX)]
    texts = {f: _read(f) for f in _doc_files()}
    raw_joined = "\n".join(texts.values())
    referenced = 0
    zero_refs = []
    for p in leaves:
        try:
            val = _resolve(d, p)
        except KeyError:
            continue
        if not isinstance(val, (str, int, float, bool)):
            continue
        if f"{{{{{p}}}}}" in raw_joined:
            referenced += 1
            continue
        if isinstance(val, str) and len(val) > 1 and val in raw_joined:
            referenced += 1
            continue
        zero_refs.append((p, str(val)))
    return referenced, len(leaves), zero_refs


# ======================================================================
# B1/C1：形态发现→收归提示（guards.yaml completeness.forms）
# ======================================================================
# 口径：docs + 代码命中形态 → 该形态 covered_by 为空（facts 未登记）→ 「疑似该收归未收归」；
# covered_by 非空 → 已由别的守门人罩住，不报（该守门人即该形态的正则唯一真相，本库不另存副本）。

def _scan_files_for_forms(files):
    """对给定文件集跑形态扫描。返回 [(form_name, relfile, value)]。"""
    guards = load_guards()
    forms = guards["completeness"]["forms"]
    out = []
    for form in forms:
        if form.get("covered_by"):
            continue  # facts / 黑名单已登记该形态，漂移由各自守门人负责（结构校验见 canon_schema）
        rx = re.compile(form["pattern"])
        fname = form["name"]
        for f in files:
            rel = os.path.relpath(f, REPO_ROOT).replace(os.sep, "/")
            try:
                text = _read(f)
            except Exception:
                continue
            for m in rx.finditer(text):
                # 排除注释/生成物自身（历史/代码示例噪音）
                if rel.startswith("tools/") or rel.startswith("tests/"):
                    continue
                out.append((fname, rel, m.group(0)))
    # 去重
    seen = set()
    uniq = []
    for name, rel, val in out:
        k = (name, rel, val)
        if k in seen:
            continue
        seen.add(k)
        uniq.append(k)
    return uniq


def scan_b1():
    """B1/C1：文档 + 代码形态命中且 facts 未登记。"""
    docs = _doc_files()
    code = _code_files()
    return _scan_files_for_forms(docs + code)


# ======================================================================
# B2：生成物消费方检查
# ======================================================================
# 口径：每个 canon-*.generated 文件的每个导出常量（const NAME = ...），
# 全仓业务代码是否出现 NAME 引用（require/解构/直接使用）。无消费 → 冗余 or 该用没用。

def _generated_entries():
    """返回 [(生成物相对路径, [(常量名, 导出内容预览)])]。"""
    out = []
    import glob
    for pattern in GENERATED_GLOBS:
        for f in sorted(glob.glob(os.path.join(REPO_ROOT, pattern))):
            rel = os.path.relpath(f, REPO_ROOT).replace(os.sep, "/")
            text = _read(f)
            names = re.findall(r"(?:const)\s+([A-Z_][A-Z0-9_]*)\s*[:=]", text)
            # module.exports = { NAME, NAME2 } 形式（含小写驼峰，如 expiryAlertDays）
            m_exp = re.search(r"module\.exports\s*=\s*\{([^}]*)\}", text, re.S)
            if m_exp:
                for nm in re.findall(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*:", m_exp.group(1)):
                    if nm not in names:
                        names.append(nm)
            out.append((rel, names))
    return out


def scan_b2():
    """B2：返回 [(生成物相对路径, 零消费常量名列表)]。"""
    entries = _generated_entries()
    # 业务代码标识符集合（排除测试/生成物自身——生成物文件含常量定义，纳入会恒「有消费」）。
    # 先一次性抽全量标识符再查集合成员：逐个常量在全文上跑 \b…\b 是
    # O(常量数 × 全文长度)。标识符恒为 [A-Za-z_][A-Za-z0-9_]*，\b 边界语义与 token 抽取一致。
    chunks = []
    for f in _code_files():
        rel = os.path.relpath(f, REPO_ROOT).replace(os.sep, "/")
        if rel.startswith(B2_CONSUME_SKIP) or "canon-" in os.path.basename(f):
            continue
        chunks.append(_read(f))
    idents = set(re.findall(r"[A-Za-z_][A-Za-z0-9_]*", "\n".join(chunks)))
    zero = []
    for rel, names in entries:
        no_use = [n for n in names if n and n not in B2_ZERO_USE_ALLOW and n not in idents]
        if no_use:
            zero.append((rel, no_use))
    return zero


# ======================================================================
# B3：规则登记册统计（G-R11 判定在 tests/test_rules_registry.py，此处输出统计）
# ======================================================================

def scan_b3():
    """B3：返回缺少 backend_loc 的 implemented_* 规则 id 列表（应与 G-R11 一致）。"""
    rb = load_canon().data.rules
    bad = []
    for r in rb:
        if r.status != "decision_only" and not (r.backend_loc or []):
            bad.append(r.id)
    return bad


# ======================================================================
# 报告聚合
# ======================================================================

def main():
    quiet = "--quiet" in sys.argv
    try:
        a1 = scan_a1()
        ref, total, zero = scan_a2()
        b1 = scan_b1()
        b2 = scan_b2()
        b3 = scan_b3()
    except Exception as e:  # fail-loud：内部错误必暴露（防守卫空壳）
        print(f"[check_ssot_completeness] ❌ 内部错误（fail-loud）: {e}", file=sys.stderr)
        return 1

    ratio = (ref / total * 100.0) if total else 100.0
    L = []
    L.append("# SSOT 完备性报告")
    L.append("")
    L.append("> 机器生成 · 由 tools/check_ssot_completeness.py 输出（方案：docs/方案/2026-08-21-SSOT完备性检查-反向收归发现.md）")
    L.append("> 全部 WARN 级（不阻断提交）；B3 收紧判定由 tests/test_rules_registry.py G-R11 fail-loud 承担。")
    L.append("")
    L.append("## 指标总览")
    L.append("")
    L.append("| 指标 | 数值 | 状态 |")
    L.append("|---|---|---|")
    L.append(f"| A2 canon 公开叶子引用率 | {ref}/{total} = {ratio:.1f}% | {'✅' if ratio >= 100 else '⚠️'} |")
    L.append(f"| A1 代码硬编码 canon 事实（未引用生成物） | {len(a1)} 处 | {'✅' if not a1 else '⚠️'} |")
    L.append(f"| B1/C1 疑似该收归未收归（形态命中未登记） | {len(b1)} 处 | {'✅' if not b1 else '⚠️'} |")
    L.append(f"| B2 生成物常量零消费 | {sum(len(v) for _r, v in b2)} 个（{len(b2)} 个生成物） | {'✅' if not b2 else '⚠️'} |")
    L.append(f"| B3 规则缺 backend_loc | {len(b3)} 条 | {'✅' if not b3 else '⚠️'} |")
    L.append("")
    L.append("## A1 明细：代码硬编码 canon 事实")
    if a1:
        for name, rel, val in a1[:40]:
            L.append(f"- [{name}] {rel}: `{val}`（建议 require canon-*.generated 或改引生成物）")
    else:
        L.append("- 无")
    L.append("")
    L.append("## B1/C1 明细：疑似该收归未收归")
    if b1:
        for name, rel, val in b1[:40]:
            L.append(f"- [{name}] {rel}: `{val}`（形态未登记 guards.facts，建议补收归）")
    else:
        L.append("- 无")
    L.append("")
    L.append("## B2 明细：生成物常量零消费")
    if b2:
        for rel, names in b2:
            L.append(f"- {rel}: {', '.join(names)}")
    else:
        L.append("- 无")
    L.append("")
    L.append("## B3 明细：规则缺 backend_loc")
    if b3:
        for rid in b3:
            L.append(f"- {rid}（implemented_* 须 backend_loc，见 G-R11）")
    else:
        L.append("- 无")
    L.append("")
    L.append("## A2 明细：canon 公开叶子零引用")
    if zero:
        for p, v in zero[:30]:
            L.append(f"- {p} = {v[:60]}")
    else:
        L.append("- 无")
    L.append("")

    text = "\n".join(L)
    if not quiet:
        sys.stdout.write(text)
    else:
        # quiet 模式只输出指标行（供报告文档嵌入）
        print(f"A2 {ref}/{total}={ratio:.1f}% | A1 {len(a1)} | B1 {len(b1)} | B2 {sum(len(v) for _r, v in b2)} | B3 {len(b3)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
