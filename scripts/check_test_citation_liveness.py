#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""「以不运行的用例充当覆盖证据」硬守卫（A12①，老板 2026-09-20 裁定 ①）。

判什么（口径见 docs/checklist/07-testing.md）：
  C1 引用存活 —— 被点名文档里每条**带锚点**的用例引用（如
      `coverage-task#task.approve`）解析到的文件必须 ① 存在 ② 落在自动运行集，
      人工冒烟例外须在 MANUAL_SUITES 登记（登记项被自动命中即要求摘除，防台账腐化）。
  C2 在册标级 —— §1「用例面盘点」表第 2 列点名的测试文件，不在自动运行集的行必须含
      【非自动 标级串；glob 命中却磁盘不存在的同样判红。

为什么不连库、不看 git 状态：本守卫只读两份文档 + 磁盘存在性，规则面全在 .md 上，
  故必须挂在 pre-commit 的**文档闸门区**（仅 .md 提交会跳过慢速 pytest，挂 pytest 等于不执法）。

「引用」为何只认带 `#` 锚点的形状：映射表里 coverage-full-* / pages / defects 这类裸词大量
  出现在**退役说明与文件路径叙述**中（实测 92 处裸 `pages` 全部来自路径），无锚点匹配会把
  「承认作废」的文字判成违规。带锚点才等于「拿某条具体用例当覆盖证据」，即本缺陷的姿势。

AUTO_RUNSETS 是**显式常量**（同族约定见 scripts/check_e2e_mapping_sync.py::EXPECTED_TEST_PATTERN）：
  四条 glob 逐条对码得来，改运行集口径必须同步本文件与方案档，否则守卫与门禁说的是两件事。
"""
import os
import re
import subprocess
import sys
from collections import namedtuple

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 自动运行集：(glob, 由谁跑)。判据 = 「提交/发布链路上真有人会跑它」。
AUTO_RUNSETS = (
    ("tests/miniprogram/*.test.js", "scripts/run-miniprogram-tests.sh L50 glob；pre-commit 显式整批调用"),
    ("server/tests/**/*.spec.ts", "server/tests/run_japa.ts L44 glob（cd server && npm run test）"),
    ("admin-web/src/**/*.test.ts", "admin-web vitest；pre-commit L735 只认 admin-web/src/"),
    ("tests/packages/*.test.js", "pre-commit L1032 node --test（staged 含 packages/ 触发）"),
)

# 人工冒烟台账：文件真实、链路真能跑，但**不进自动门禁**。每项须写理由；
# 被自动 glob 命中后不摘即红（反白名单腐化棘轮，形态同 tests/test_migration_number_guard.py）。
ManualSuite = namedtuple("ManualSuite", "token path reason")
MANUAL_SUITES = (
    ManualSuite("admin.spec", "tests/e2e/admin.spec.ts",
                "Playwright 发布前人工冒烟，不纳入自动门禁（见 tests/e2e/README.md，CI 已整体删除）"),
)

# 固定套件 token → 文件（coverage-* / us-e2e-* 按前缀规则解析，见 resolve）
FIXED_SUITES = {
    "closed-loop": "tests/miniprogram/closed-loop.test.js",
    "domains": "tests/miniprogram/domains.test.js",
    "defects": "tests/miniprogram/defects.test.js",
    "pages": "tests/miniprogram/pages.test.js",
    "page-render-smoke": "tests/miniprogram/page-render-smoke.test.js",
    "s-debug-mode": "tests/miniprogram/s-debug-mode.test.js",
    "admin.spec": "tests/e2e/admin.spec.ts",
    # 让违规落到「指向不存在的用例文件」这条最准确的诊断上（而不是笼统的「未登记」）。
    "e2e-relay": "admin-web/tests/e2e-relay.test.js",
    "supervisor-island": "tests/security/supervisor-island.test.js",
}

# 带锚点的用例级引用。**识别口径故意放宽**（小写字母起头、含 `-` 或 `.` 的 slug + `#`），
# 未登记的套件名才能落进「解析不出」分支被判红——否则「换个套件名继续吹」对守卫隐形。
# 放宽的代价由实测兜着：真实映射表全文按此形状只多命中 4 处，全部是可归一的合法引用或叙述
# （见 tests/test_test_citation_guard.py::test_bare_words_without_anchor_are_not_citations 与
#   test_real_doc_is_green；docs/方案/-A12测试引用存活守卫方案.md §二）。
CITATION_RE = re.compile(r"\b([a-z][a-z0-9]*(?:[.\-][a-z0-9.\-]+)*)#")

# 引用里也允许直接写文件名（实测 `coverage-schedule.test.js#17`、`domains.test.js#D5`）
FILE_SUFFIXES = (".test.js", ".test.ts", ".spec.ts")

INVENTORY_HEAD = re.compile(r"^## 1\.")
SECTION_HEAD = re.compile(r"^#{1,3} ")
TABLE_PATH_RE = re.compile(r"`([^`]+\.(?:test\.js|spec\.ts|test\.ts))`")
# 结构性扫不到—— 批E 的两处映射表死引用正是靠人工读码才发现（本常量即其回补）。
BARE_PATH_RE = re.compile(r"`([A-Za-z0-9_./\-]+\.(?:test|spec)\.(?:js|ts))`")

#   而不是「拿不存在的用例当覆盖证据」。判据窄到动词本身，避免整行任意位置提一句就免检。
RETIRED_MARK_RE = re.compile(r"(已|于|随|按)[^。；;]{0,24}?(删除|移除|迁档|迁出|下线|停跑|退役|作废|清理)")
_SENT_SPLIT_RE = re.compile(r"[。；;！!？?|]")


def _glob_to_re(glob: str):
    """最小 glob 翻译：** 跨目录、* 不跨 /。用于把 AUTO_RUNSETS 变成可判定谓词。"""
    out = []
    i = 0
    while i < len(glob):
        ch = glob[i]
        if ch == "*":
            if glob[i:i + 2] == "**":
                i += 2
                if i < len(glob) and glob[i] == "/":
                    i += 1
                out.append(".*")
            else:
                out.append("[^/]*")
                i += 1
            continue
        out.append(re.escape(ch))
        i += 1
    return re.compile("^" + "".join(out) + "$")


AUTO_RUNSET_RES = tuple((_glob_to_re(g), g, src) for g, src in AUTO_RUNSETS)


def auto_glob_of(path: str):
    for rx, glob, _src in AUTO_RUNSET_RES:
        if rx.match(path):
            return glob
    return None


def in_auto_runset(path: str) -> bool:
    return auto_glob_of(path) is not None


def resolve(token: str):
    """引用 token → 测试文件路径（相对仓库根）；解析不出返回 None。"""
    for suffix in FILE_SUFFIXES:
        if token.endswith(suffix):
            token = token[: -len(suffix)]
            break
    if token.startswith("coverage-full-"):
        return None  # ARCH-01 已按域重组，编号家族文件不存在——引它当证据即本缺陷的原形
    if token.startswith(("coverage-", "us-e2e-", "page-driven-")):
        return "tests/miniprogram/{}.test.js".format(token)
    return FIXED_SUITES.get(token)


def find_citations(text):
    """返回 [(token, 行号)]——**逐行**扫描，行号供报错定位（同行重复 token 由调用方去重）。"""
    hits = []
    for no, line in enumerate(text.splitlines(), 1):
        hits.extend((m.group(1), no) for m in CITATION_RE.finditer(line))
    return hits


def find_inventory_rows(text):
    """解析 §1「用例面盘点」表：返回 [(行标识, [第 2 列点名的路径], 是否已标【非自动】)]。"""
    lines = text.splitlines()
    try:
        start = next(i for i, l in enumerate(lines) if INVENTORY_HEAD.match(l))
    except StopIteration:
        return []
    rows = []
    for i in range(start + 1, len(lines)):
        line = lines[i]
        if SECTION_HEAD.match(line):
            break
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 2 or set(cells[0]) <= set("-: ") or cells[0] in ("层", ""):
            continue
        paths = [p for p in TABLE_PATH_RE.findall(cells[1]) if "<" not in p and "*" not in p]
        if paths:
            rows.append((cells[0], paths, "【非自动" in line))
    return rows


def find_bare_paths(text, with_pos=False):
    """反引号裸路径形状的用例文件引用（批L·T11③）。

    with_pos=False → [(path, 行号)]；True → [(path, 行号, 行内起始列, 整行)]，
    供「退役叙述豁免」定位所在句子。
    """
    hits = []
    for no, line in enumerate(text.splitlines(), 1):
        for m in BARE_PATH_RE.finditer(line):
            if with_pos:
                hits.append((m.group(1), no, m.start(), line))
            else:
                hits.append((m.group(1), no))
    return hits


def sentence_of(line, start):
    """包含第 start 列的那句（按句读切）。豁免判定单元取句子而非固定窗口：
    映射表的退役叙述常是「列举三个路径 + 句尾才说一并移除」，固定窗口会漏。"""
    s = 0
    for m in _SENT_SPLIT_RE.finditer(line):
        if m.start() >= start:
            return line[s:m.start()]
        s = m.end()
    return line[s:]


def check(text, exists, manual=MANUAL_SUITES, archived=None, warns=None, live=None):
    """规则单一实现（纯函数，喂文本 + 存在性谓词即可自证）。返回违规描述列表。

    `archived` 为可选的「归档树反查」谓词（批L·T11③ 裸路径分级判据用）；不给即跳过该面，
    既有自证用例逐字不受影响。WARN 级不落进返回值，经 `warns` 出参带回（只打印不阻断）。
    """
    bad = []
    if warns is None:
        warns = []
    manual_by_token = {e.token: e for e in manual}

    for e in manual:
        if in_auto_runset(e.path):
            bad.append("人工冒烟台账项 {}（{}）如今已被自动 glob 命中，须从 MANUAL_SUITES 摘除收紧"
                       .format(e.token, e.path))

    lines_by_token = {}
    for token, no in find_citations(text):
        lines_by_token.setdefault(token, []).append(no)

    for token, nos in lines_by_token.items():
        where = "/".join("L{}".format(n) for n in sorted(set(nos)))
        path = resolve(token)
        if path is None:
            bad.append("{}：引用 `{}#…` 无法解析到任何测试文件——未登记的套件不许充当覆盖证据"
                       .format(where, token))
            continue
        if not exists(path):
            bad.append("{}：引用 `{}#…` 指向不存在的用例文件 {}（已迁档/已删除即不再是证据）"
                       .format(where, token, path))
        elif not in_auto_runset(path) and token not in manual_by_token:
            bad.append("{}：引用 `{}#…` 的 {} 存在但不在自动运行集，且未登记为人工冒烟台账"
                       .format(where, token, path))

    for row_id, paths, marked in find_inventory_rows(text):
        for p in paths:
            glob = auto_glob_of(p)
            if glob is None:
                if not marked:
                    bad.append("§1 行「{}」点名的 {} 不在自动运行集，须在该行标注【非自动：<理由>】"
                               .format(row_id, p))
            elif not exists(p):
                bad.append("§1 行「{}」点名的 {} 落在运行集 glob（{}）内但磁盘上不存在"
                           .format(row_id, p, glob))

    # 批L·T11③：反引号裸路径分级判据（归档命中=WARN 不阻断；磁盘与归档都查无=红）。
    # 人删史；但「查无此文件」无论如何不该再充当覆盖证据。
    # 判据按 **basename 兜底**而非整串路径：文档里既写全路径也写裸文件名
    # （`page-driven-schedule.test.js` 实际在 tests/miniprogram/ 下），整串比对会把
    # 活文件判死（实测首版即误报 187 处）。
    if archived is not None:
        live_idx = live_basenames() if live is None else live
        live_get = getattr(live_idx, "get", None) or (lambda b: [b] if b in live_idx else None)
        for p, no, start, line in find_bare_paths(text, with_pos=True):
            if exists(p) or live_get(os.path.basename(p)):
                continue
            where = "L{}".format(no)
            if RETIRED_MARK_RE.search(sentence_of(line, start)):
                continue
            hits = archived(p)
            if hits:
                warns.append("{}：裸路径 `{}` 已迁档（{}），行文须标『已迁档』后再充当证据"
                             .format(where, p, hits[0]))
            else:
                bad.append("{}：裸路径 `{}` 磁盘与归档均查无此文件，不许充当覆盖证据"
                           .format(where, p))
    return bad


def _basename_index(git_cmd):
    """按 git 列文件建 basename → 仓库根相对路径索引（避免整树 os.walk 踩 node_modules）。"""
    idx = {}
    r = subprocess.run(git_cmd, cwd=ROOT, capture_output=True, text=True)
    if r.returncode != 0:
        return idx
    for line in r.stdout.splitlines():
        base = os.path.basename(line)
        if base.endswith(FILE_SUFFIXES):
            idx.setdefault(base, []).append(line)
    return idx


def live_basenames():
    """在册（git 跟踪、未归档）用例文件的 basename 索引。"""
    return _basename_index(["git", "ls-files", "--", "*.test.js", "*.test.ts", "*.spec.ts"])


def archived_basenames():
    """归档树（docs/archive/**）里用例文件的 basename 索引，供裸路径分级判据反查。"""
    idx = {}
    root = os.path.join(ROOT, "docs", "archive")
    for dirpath, _dirs, files in os.walk(root):
        for fn in files:
            if fn.endswith(FILE_SUFFIXES):
                idx.setdefault(fn, []).append(os.path.relpath(os.path.join(dirpath, fn), ROOT))
    return idx


def main(argv=None) -> int:
    """CLI：接受显式文档路径（一到多枚），无默认目标。

    默认目标原是手写台账「E2E 用户故事映射」，该台账已随 2026-11-05 清档退役（老板裁 K8 甲）；
    判据本体（`check()`）不变，改由调用方点名要查的文档——不给目标即报错，不做「无对象＝通过」。
    """
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv:
        print("usage: python scripts/check_test_citation_liveness.py <doc.md> [doc.md ...]",
              file=sys.stderr)
        print("[test-citation] ❌ 未指定被扫文档：现无带测试引用锚的在册文档（禁默认全扫以防静默空扫）",
              file=sys.stderr)
        return 2
    arc = archived_basenames()
    total_bad, total_rows, warns = [], 0, []
    for rel in argv:
        abspath = rel if os.path.isabs(rel) else os.path.join(ROOT, rel)
        if not os.path.exists(abspath):
            print("[test-citation] ❌ 找不到 {}".format(rel), file=sys.stderr)
            return 1
        with open(abspath, encoding="utf-8") as f:
            text = f.read()
        total_rows += len(find_inventory_rows(text))
        total_bad += check(text, os.path.exists,
                           archived=lambda p: arc.get(os.path.basename(p), []), warns=warns)
    for w in warns:
        print("[test-citation] ⚠️ " + w, file=sys.stderr)
    if total_bad:
        print("[test-citation] ❌ {} 处测试引用违规（口径见 docs/checklist/07-testing.md）："
              .format(len(total_bad)), file=sys.stderr)
        for b in total_bad:
            print("  - " + b, file=sys.stderr)
        return 1
    print("[test-citation] ✅ 测试引用全部存活（{} 条在册路径 / 自动运行集 {} 条 glob）"
          .format(total_rows, len(AUTO_RUNSETS)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
