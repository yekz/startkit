# -*- coding: utf-8 -*-
"""生成器注释与登记表的路径真实性闸门（2026-09-20 建，闭环 U-6）。

它守的是什么：
  生成器头部注释与登记表写的路径必须是当前真实存在的输出目标。注释没人跑、没人对账，
  读它的人会以为存在一条不存在的生成链——与「生成器解析路径失效导致产物静默冻结」
  是同一类病，差别只在注释连跑都没有。

闸门：
  A  生成器自述的每条仓库相对路径（注释 + docstring）必须在磁盘上真实存在。
  A3 `docs/checklist/01-canon-ssot.md` 生成链表登记的路径必须存在（文档侧同账）。
  B  `build_docs.GENERATED_DOCS` 的生产者脚本必须存在；产物口径＝gitignored 或存在且 tracked
     （U-6：登记表指向坏生产者；产物出 git 后忽略登记与 git 跟踪二选一，判据不因此放宽）。
  C  `build_docs.GEN_TPL` 的整篇模板源必须存在。
  D  反向对照：劫持扫描入参（注入一条不存在路径）必须报红——防 A 恒真空转。
  D2 扫描面有效性：生成器集合非空 + 注释采集真取到内容，防 A 因空集恒真。

占位/示例路径的豁免见 `_PLACEHOLDER_MARKS`：模板日期、通配、变量插值等本就不是字面路径。
"""
import importlib.util
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

# 扫描范围：生成器脚本自身（头部注释是它们的「说明书」）
GEN_GLOBS = ("tools", "scripts")
GEN_NAME_RE = re.compile(r"^gen_.*\.py$")

TOP_DIRS = (
    "server/", "docs/", "scripts/", "tools/", "canon.d/",
    "miniprogram/", "admin-web/", "tests/", "common/", "skills/", "packages/",
    "canon.yaml",
)
EXT = r"(?:py|ts|js|jsx|tsx|cjs|mjs|md|mdx|yaml|yml|json|sh|html|htm|css|sql|wxml|wxss|txt|pem|csv)"
PATH_RE = re.compile(r"[A-Za-z0-9_.\-\u4e00-\u9fff/]+\." + EXT + r"(?![A-Za-z0-9])")
# 明显不是字面路径的写法：日期/序号/名称占位、通配、变量插值
_PLACEHOLDER_MARKS = ("<", ">", "*", "$", "{", "...", "%",
                      "YYYY", "MM", "DD", "NNN", "XXX", "YYY", "Xxx", "xxx")


def _load_build_docs():
    import build_docs
    return build_docs


def _gen_scripts():
    out = []
    for base in GEN_GLOBS:
        for dirpath, dirnames, names in os.walk(os.path.join(ROOT, base)):
            dirnames[:] = [d for d in dirnames if d not in ("__pycache__", "tmp", "node_modules")]
            for n in names:
                if GEN_NAME_RE.match(n):
                    out.append(os.path.relpath(os.path.join(dirpath, n), ROOT))
    return sorted(out)


def _comment_and_docstring_lines(text):
    """产出 (行号, 文本) —— 覆盖 `#` 注释与三引号 docstring 正文。"""
    lines = text.split("\n")
    in_doc, delim = False, None
    out = []
    for i, line in enumerate(lines, 1):
        stripped = line.strip()
        if in_doc:
            out.append((i, stripped))
            if delim in line:
                in_doc, delim = False, None
            continue
        if stripped.startswith("#"):
            out.append((i, stripped))
            continue
        if stripped[:3] in ('"""', "'''"):
            delim = stripped[:3]
            out.append((i, stripped))
            # 单行 docstring（成对）不进入块态
            if len(stripped) > 3 and stripped.count(delim) >= 2:
                in_doc, delim = False, None
            else:
                in_doc = True
            continue
    return out


_IGNORE_CACHE = {}


def _is_gitignored(abs_path):
    """gitignored 路径不构成仓库事实（临时产物 / 机器报告），不参与存在性判定。"""
    rel = os.path.relpath(abs_path, ROOT)
    if rel not in _IGNORE_CACHE:
        _IGNORE_CACHE[rel] = subprocess.run(
            ["git", "check-ignore", "-q", rel], cwd=ROOT).returncode == 0
    return _IGNORE_CACHE[rel]


def _missing_paths_in(text):
    """文本里出现、但磁盘上不存在的仓库相对路径 → [路径]。"""
    bad = []
    for path in PATH_RE.findall(text):
        if not path.startswith(TOP_DIRS):
            continue
        if any(mark in path for mark in _PLACEHOLDER_MARKS):
            continue
        if os.path.exists(os.path.join(ROOT, path)) or _is_gitignored(os.path.join(ROOT, path)):
            continue
        bad.append(path)
    return bad


def _file_comment_violations(rel):
    src = open(os.path.join(ROOT, rel), encoding="utf-8").read()
    bad = []
    for no, line in _comment_and_docstring_lines(src):
        for path in _missing_paths_in(line):
            bad.append((rel, no, path))
    return bad


# --------------------------------------------------------------------------
# A. 生成器注释里的路径必须真实存在


def test_a_generator_comments_reference_existing_paths_only():
    scripts = _gen_scripts()
    assert scripts, "未扫到任何生成器脚本（扫描口径失效，闸门空转）"
    violations = []
    for rel in scripts:
        violations.extend(_file_comment_violations(rel))
    assert not violations, (
        "生成器注释/docstring 引用了磁盘上不存在的路径（陈旧输出目标 / 已归档消费方 / 考古句）"
        "——注释是这些脚本唯一的说明书，写错即误导下一个改代码的人：\n%s" % "\n".join(
            "  %s:%d → %s" % v for v in violations))


# --------------------------------------------------------------------------




# --------------------------------------------------------------------------
# A3. 联动检查表（docs/checklist）里声明的生成物路径必须真实存在


def test_a3_checklist_canon_generation_paths_exist():
    rel = os.path.join("docs", "checklist", "01-canon-ssot.md")
    src = open(os.path.join(ROOT, rel), encoding="utf-8").read()
    table = [ln for ln in src.split("\n") if ln.startswith("|")]
    bad = []
    for line in table:
        for path in _missing_paths_in(line):
            bad.append((line.strip()[:60], path))
    assert not bad, (
        "docs/checklist/01-canon-ssot.md 的「生成物与消费方映射」表引用了不存在的路径"
        "（联动检查表是改 canon 时的行动依据，写错即误导同步）：\n%s" % "\n".join(
            "  %s → %s" % b for b in bad))


# --------------------------------------------------------------------------
# B/C. 生成登记表指向的脚本与产物必须存在


def test_b_generated_docs_registry_is_real():
    """登记表逐项对账：生产者存在；产物要么已登记 gitignore，要么存在且 tracked。

    产物移出 git 后「必须 tracked」会恒红，故把口径换成「忽略登记 ∨ 磁盘存在」。判据强度不降：
    ① 生产者必须在盘；② 未忽略的产物必须在盘；③ 未忽略且在盘的产物仍必须 tracked；
    ④ gitignored 必须由 `git check-ignore` 实证，不能靠「文件恰好不在」蒙混过关。
    """
    bd = _load_build_docs()
    assert len(bd.GENERATED_DOCS) >= bd.GENERATED_DOCS_MIN, (
        "生成登记表缩水（%d < %d）——产物删了连登记项一起摘会让本闸空转"
        % (len(bd.GENERATED_DOCS), bd.GENERATED_DOCS_MIN))
    bad = []
    for rel, producer in sorted(bd.GENERATED_DOCS.items()):
        if not os.path.exists(os.path.join(ROOT, producer)):
            bad.append("生产者不存在：docs/%s ← %s" % (rel, producer))
            continue
        disk = os.path.join(ROOT, "docs", rel)
        ignored = _is_gitignored(disk)
        exists = os.path.exists(disk)
        if ignored:
            continue  # 已登记忽略的生成物：缺件由 bootstrap 重编补，在位也不在此判 git 跟踪
        if not exists:
            bad.append("docs/%s 未登记 gitignore 且磁盘无件——要么补忽略规则，要么重生成" % rel)
            continue
        tracked = subprocess.run(
            ["git", "ls-files", "--error-unmatch", disk],
            cwd=ROOT, capture_output=True, text=True)
        if tracked.returncode != 0:
            bad.append("docs/%s 未被 gitignore，也未纳入 git —— 要么补跟踪，要么补忽略规则" % rel)
    assert not bad, "build_docs.GENERATED_DOCS 登记表失真：\n" + "\n".join("  " + b for b in bad)


def test_c_gen_tpl_template_sources_exist():
    bd = _load_build_docs()
    missing = [tpl for tpl, _out in bd.GEN_TPL if not os.path.exists(os.path.join(ROOT, tpl))]
    assert not missing, (
        "build_docs.GEN_TPL 登记的整篇模板源不存在（编译时会静默少一份产物）：\n"
        + "\n".join("  " + m for m in missing))


# --------------------------------------------------------------------------
# D. 反向对照（防空转恒真）


def test_d_guard_catches_violation():
    # 探针改用当前域下的伪路径：旧端已退役，不得再拿它当「不存在路径」样本。
    assert _missing_paths_in("见 docs/system/guard-probe-never-exists.md") == [
        "docs/system/guard-probe-never-exists.md"], "扫描器对已知不存在路径无反应 —— 闸门在空转"
    assert _missing_paths_in("见 docs/system/待办.md") == [], "扫描器把存在的路径判成缺失 —— 误报"
    assert _missing_paths_in("用法：--files docs/方案/YYYY-MM-DD-标题.md") == [], "占位路径被误报"


def test_d2_real_generator_is_scanned():
    """确认扫描确实覆盖到生成器集合（否则 A 会因集合为空而恒真）。"""
    rel = os.path.join("tools", "gen_rbac_js.py")
    assert rel in _gen_scripts()
    src = open(os.path.join(ROOT, rel), encoding="utf-8").read()
    doc = "\n".join(t for _n, t in _comment_and_docstring_lines(src))
    assert "canon-rbac" in doc, "docstring/注释采集失效（A 将扫不到内容）"
