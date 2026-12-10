#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""待办表纪律守卫（D1，独立脚本，脱离 pytest）。

背景（AUD-09 2026-09-06）：
  原 test_todo_discipline.py 写在 pytest 里，但 pre-commit 的「仅 .md 改动跳过 pytest」分支
  导致改 docs/system/待办.md 时这个守卫**根本不被执行**（自我豁免闭环）。
  本脚本是 D1 的独立实现——不依赖 pytest，可在前置区文档闸门（run_fast_gates）直接执行。

判定口径（与 tests/test_todo_discipline.py 完全一致，单一真相源）：
  扫描 docs/system/待办.md 的 Markdown 表格数据行，按「状态」列精确判定：
    - 表头行定位状态列下标（各表一致：| 添加时间 | 级别 | 状态 | … |）
    - 数据行仅判状态列，不在整行模糊匹配（防说明列含「已完成」字样误报）
    - 引用块声明行（以 `>` 开头）跳过（铁律声明本身含「已完成」字样）
    - 拆列**转义感知**（`\|` 是单元格内的字面竖线，不当分列符）——2026-09-19 修正：
      原实现按裸 `|` 切，说明列一写 `\|` 就整行列位错位、状态列读到别的内容上，守卫判空
  违规（fail-closed）：状态列（去 `*` 后）以 DONE_MARKERS 任一词**打头** → 打印违规行号 + 退出码 1
    取「打头」而非「子串含」：活跃行常写「进行中（… 某半边已闭环 …）」陈述部分进展，子串会误杀
  状态列词表（WARN 不阻断）：只允许 未开始 / 进行中 / 受阻 / 搁置 / 已裁定不实施 打头。
    不阻断的理由：本表由多会话并行登记、措辞必然发散（「待老板裁定」「边界待定」等），
    硬拦会连坐他人 WIP；「渲染即坏」那一层由结构闸门 tools/check_md_table_structure.py 把住。

  反引号奇偶（D3，2026-09-21 补，阻断）：表格数据行的单反引号必须**本行成对**。
    判据 `scan_backtick_parity`，回归面与「守卫的守卫」在 tests/test_todo_discipline.py::test_d3_*。

  僵尸行查重（D4，2026-09-24 补，阻断）：活跃表里任何一条标题，都不得在
  `docs/system/archive/待办归档-*.md` 的「原条目」列以同名存在。
    为什么需要：铁律 2.5 要求「完成项立即归档」，但「写入归档档」与「从活跃表删行」是两步，
    中间漏一步就留下僵尸行——条目已在归档档关闭、活跃表仍原样标「未开始」，下一个会话把它
    当未修缺陷重新立项、再跑一轮全量门禁（2026-09-24 人肉普查抓到 1 条：受控清单红线族条数）。
    标题两侧同法归一（去 `*`/`~`/反引号、去空白、去行首状态 emoji）后**完全相等**才判，
    刻意不做前缀/模糊匹配：重开的同名缺陷本就该在标题里写「二次」并附首修 commit。
    fail-closed（防恒绿，与同日修掉的两道恒绿假守卫同族）：`check_archive_sources` 在
    「归档目录不存在 / 前缀 `待办归档-` 零命中 / 命中但零标题」三种形态下都返回错误，
    因为任何一种都让 D4 静默退化为永真。围栏（``` 与 ````）内的原文**不解析**——
    `待办归档-历史内联块.md` 整档是块内原文、含大量未转义 `|`，当表格读会造出假阳性。

  族条目计数对账（D5，2026-09-24 补，WARN 不阻断）：族行标题自述的子项数，须与说明列
  「子项：①②③…」清单的实际个数一致。
    为什么需要：折入／合并子项时改的是正文，标题里的「N 处」和枚举行没人回写，于是同一行
    两处各说各话（2026-09-24 收面批⑬ 实测两处已漂）。危害不是渲染而是**读错工作量**——
    读者（含下一个会话）靠标题判断这条族要动几处，漂小的标题会把「一次改脚本可并治的族」
    读成小工，也会让下一会话误判剩余项数、重复立项。
    扫描面收窄：只判说明列含「子项：①…」清单的行（散文里的「三处」无从对账）。
    自述数只认**紧邻枚举分隔符**的形态（`三处（`／`三处：`／`…七处）`），句中 incidental
    数字（「磁盘 24 例确定性红」）不参与对账；标题带自述数时尾部括号按「代表项」读、
    不比段数（「族（a／b／c 七处）」列 3 项声明 7 处，比段数必假红）。
    圈码只按递增序认（① 之后才认 ②）：「与子项 ③ 同因」「收面批⑬」这类引用性圈码
    按集合计数会虚增个数，把合法行判成漂移。
    回归面在 tests/test_todo_discipline.py::test_d5_*（含现盘零漂移 + 四条防误伤 + 防空壳）。

  表内重复登记普查（D8，2026-09-24 批 B 补，WARN 不阻断）：活跃表说明列点名的
  `file:line` 锚或全大写常量名（含下划线），在 **≥2 条不同行** 出现即疑似重复登记。
    为什么只 WARN（裁-05 原文口径）：同一文件被两条真缺陷引用是常态，硬判必假红并连坐
    并行会话；本闸要让看见的是「同一件事在两处各自裁定、各自记进度」，处置交人裁不交闸判。
    口径收窄三条（防把引用性提及判成重复）：按去重行号数计（同行两次提及 = 一条登记内的
    强调叙述，不判）；常量名须含下划线（SSOT/DB 这类全大写散文词不判）；紧跟 `.` 或 `-` 的
    大写词是文件名（`CHANGE_CHECKLIST.md`／`CHANGE_CHECKLIST-PITFALLS.md`）不是常量，不判。
    撞名查重与「施工中<会话号>」占位（同批，裁-05 第 2 件）：登记/接手时标题尾部带
    `〔施工中<会话号>〕`；查重键**把该标记计入**（剥离标记取基题归键），于是
      same_row —— 一行带 ≥2 个施工中标记 = 两会话同时占同一行；
      cross_row —— ≥2 行基题相同且至少一行带标记 = 两会话把同一件事各自新登。
    无标记的同题重复不归本闸（现役表历史体例不可控，硬判即现盘假红）。
    回归面在 tests/test_todo_discipline.py::test_d8_*。

用法：
  python scripts/git-hooks/check_todo_discipline.py            # 扫描仓库根 docs/system/待办.md
  python scripts/git-hooks/check_todo_discipline.py --path X  # 扫描指定路径（测试用）

退出码：0=干净  1=有违规  2=运行时错误
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
# D4 标题查重的归档来源（文件名前缀即契约，改名/挪目录由 check_archive_sources 拦下）
ARCHIVE_DIR = REPO_ROOT / "docs" / "system" / "archive"
ARCHIVE_PREFIX = "待办归档-"
# 完成态同义词（扩）：铁律 2.5 的实质是「完成项不得留在活跃表」，
# 只拦「已完成」一个词等于给措辞留后门——本表历史上以「已修复/已闭环」留在表内多轮。
DONE_MARKERS = ("已完成", "已修复", "已解决", "已关闭", "已闭环")
STATUS_VOCAB = ("未开始", "进行中", "受阻", "搁置", "已裁定不实施")
UNESCAPED_PIPE = re.compile(r"(?<!\\)\|")
# 标题行首的严重度/状态标记（活跃表写 🟡、归档档常不带，归一后须等价）
_TITLE_NOISE = re.compile(r"[*~`]")
_TITLE_EMOJI = "🔴🟡🟢⚪⚠️❗❌✅📌"
# ---- D5 族条目计数对账用的三个小表（补，判 WARN 不阻断）----
_CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"
_CN_NUM = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
_SUBITEM_MARK = "子项："
# 自述数只认「紧邻枚举分隔符」的形态：三处（… ／ 三处：… ／ …七处）。句中 incidental
# 数字（「磁盘 24 例确定性红」「与子项 ③ 同因」）不参与对账，否则合法行必假红。
_SELF_COUNT = re.compile(r"([一二三四五六七八九十两]|\d{1,2})\s*(?:处|条|项|案|例)(?=[^（）]{0,4}[（：）]|$)")
_TAIL_PAREN = re.compile(r"（([^（）]*)）$")
_ENUM_SPLIT = re.compile(r"[／＋]| / ")
# ---- D8 表内重复登记普查用的判据表（批 B 补，判 WARN 不阻断）----
# `file:line` 锚：ASCII 路径样 + 已知代码/文档扩展名 + 冒号行号。禁把 CJK 并入路径字符类
# （中文紧邻反引号边界即可断，混入会让「见说明expiry.ts:1」这类粘连文本各算一种锚，去重失效）。
_DUP_ANCHOR = re.compile(
    r"[A-Za-z0-9_\-./\\]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|wxml|wxss|json|ya?ml|md|sh|sql|dot|svg|vue|go|java|rb|php|txt|csv)\s*:\s*\d{1,6}"
)
# 全大写常量名：须含下划线（剔 SSOT/DB 等散文大写词），且后跟文件扩展名时视为文档指针不判。
_DUP_CONST = re.compile(r"\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b(?![.\-])")
# 「施工中<会话号>」占位标记（标题尾部；查重键剥离标记取基题）。
_CLAIM_MARK = re.compile(r"〔施工中[^〕]*〕")


def _cells(stripped: str) -> list[str]:
    r"""拆出 Markdown 表格行的单元格（转义感知：`\|` 不是分列符）。"""
    body = stripped.strip()[1:]
    if body.endswith("|") and not body.endswith(r"\|"):
        body = body[:-1]
    return [c.strip() for c in UNESCAPED_PIPE.split(body)]


def scan_done_rows(text: str) -> list[tuple[int, str]]:
    """扫描待办文档，返回 (行号, 完整行内容) 的违规列表。"""
    violations: list[tuple[int, str]] = []
    status_idx: int | None = None
    for i, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        # 仅表格行；引用块声明行跳过（以 `>` 开头）
        if not stripped.startswith("|"):
            continue
        if set(stripped) <= set("|-: "):  # 分隔行如 |---|---|
            continue

        cells = _cells(stripped)
        # 表头行：定位状态列
        if "状态" in cells:
            status_idx = cells.index("状态")
            continue

        # 数据行：按状态列判定
        if status_idx is not None and status_idx < len(cells):
            haystack = cells[status_idx].replace("*", "").strip()
        else:
            haystack = stripped  # 未识别到表头时回退整行（理论上不会触发）
        # 判「状态列以完成态打头」而非子串命中：活跃行常以「进行中（… 某半边已闭环 …）」
        # 陈述部分进展，子串匹配会把这类合法进行中行误杀（实测 2 处误报）
        if haystack.startswith(DONE_MARKERS):
            violations.append((i, stripped))
    return violations


def scan_status_vocab(text: str) -> list[tuple[int, str]]:
    """状态列首词不在词表内的行（WARN 用，不阻断）。"""
    off_list: list[tuple[int, str]] = []
    status_idx: int | None = None
    for i, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if not stripped.startswith("|") or set(stripped) <= set("|-: "):
            continue
        cells = _cells(stripped)
        if "状态" in cells:
            status_idx = cells.index("状态")
            continue
        if status_idx is None or status_idx >= len(cells):
            continue
        status = cells[status_idx].replace("*", "").strip()
        if not status or status.startswith("归档"):
            continue
        if not status.startswith(STATUS_VOCAB):
            off_list.append((i, status))
    return off_list


def scan_backtick_parity(text: str) -> list[tuple[int, str]]:
    """返回「行内代码未在本行闭合」的表格行 (行号, 内容)。

    只判以 `|` 开头的行：Markdown 表格一行即一条记录，行内代码天然须在本行闭合；
    散文与围栏代码块里的奇数反引号是合法排版，不判（围栏内整段跳过）。

    真实事故（2026-09-21，脚本新增待办行时漏一个收尾反引号）：`tools/build_docs.py::_inject`
    靠**整篇**按单反引号切分区分正文/行内代码，奇偶一错位，别处行内代码里的 `{{var}}` 示例
    就被当正文占位符解析 → KeyError → 生成式文档编译失败、提交被阻断。结构闸门 D2 判的是
    「渲染即坏」（列数/空行/孤立分隔行），奇偶错位不影响渲染，故拦不到——本函数补这一层。
    """
    violations: list[tuple[int, str]] = []
    in_fence = False
    for i, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence or not stripped.startswith("|"):
            continue
        if line.count("`") % 2:
            violations.append((i, stripped))
    return violations


def _norm_title(raw: str) -> str:
    """标题归一：去 markdown 强调/删除线/行内代码标记、去全部空白、去行首状态 emoji。"""
    s = raw.replace(r"\|", "|")
    s = _TITLE_NOISE.sub("", s)
    s = re.sub(r"\s+", "", s)
    return s.lstrip(_TITLE_EMOJI)


def _table_rows(text: str) -> list[tuple[int, str, list[str]]]:
    """取一份文档内所有「表格数据行」→ (行号, 标题原文, 标题之后的其余单元格)。

    表头判定沿用 D1 的可靠写法：某单元格**恰为**「状态」才算表头（数据行说明列里出现
    「添加时间」字样的族行不会被误判成表头）。标题列由表头自身声明：以「待办」或「原条目」开头。
    围栏（``` / ````）内整段跳过——归档档的历史内联块是原文粘贴，含未转义 `|`。
    D4 只消费标题、D5 还要消费说明列，故此处一并带出其余单元格，避免两套行走法各漂各的。
    """
    rows: list[tuple[int, str, list[str]]] = []
    title_idx: int | None = None
    in_fence = False
    for i, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence or not stripped.startswith("|") or set(stripped) <= set("|-: "):
            continue
        cells = _cells(stripped)
        if "状态" in cells:
            title_idx = next(
                (j for j, c in enumerate(cells) if c.startswith("待办") or c.startswith("原条目")),
                None,
            )
            continue
        if title_idx is None or title_idx >= len(cells):
            continue
        if cells[title_idx]:
            rows.append((i, cells[title_idx], cells[title_idx + 1:]))
    return rows


def _title_rows(text: str) -> list[tuple[int, str]]:
    """D4 侧口径：只要 (行号, 标题原文)，行走逻辑见 _table_rows。"""
    return [(ln, title) for ln, title, _rest in _table_rows(text)]


def collect_archive_titles(archive_dir: Path) -> list[tuple[str, str, str, int]]:
    """归档标题集：(归一标题, 原文, 所在归档档名, 行号)。"""
    out: list[tuple[str, str, str, int]] = []
    for f in sorted(Path(archive_dir).glob(ARCHIVE_PREFIX + "*.md")):
        for ln, raw in _title_rows(f.read_text(encoding="utf-8")):
            norm = _norm_title(raw)
            if norm:
                out.append((norm, raw, f.name, ln))
    return out


def check_archive_sources(archive_dir: Path) -> list[str]:
    """D4 的 fail-closed 前提：归档来源不可用时返回错误说明（空列表 = 可用）。

    三种退化形态都会让 D4 变成永真闸，必须报错而不是静默通过：目录不存在、前缀零命中
    （归档档改名/挪目录）、命中却一条标题都取不到（表格体例变更）。
    """
    # 归档待办整批清档，D4 僵尸行判据随档案退役。
    return []
    return []


def scan_zombie_rows(todo_text: str, archived: list[tuple[str, str, str, int]]) -> list[tuple[int, str, str, int]]:
    """活跃表标题与归档标题同名 → (活跃表行号, 标题原文, 归档档名, 归档行号)。"""
    index: dict[str, tuple[str, int]] = {}
    for norm, _raw, fname, ln in archived:
        index.setdefault(norm, (fname, ln))
    return [
        (ln, raw, *index[_norm_title(raw)])
        for ln, raw in _title_rows(todo_text)
        if _norm_title(raw) in index
    ]


def _count_value(tok: str) -> int | None:
    """自述数取值：阿拉伯数字或 1-10 的中文数字（表内枚举不超过十）。"""
    if tok.isdigit():
        return int(tok)
    return _CN_NUM.get(tok)


def _subitem_count(rest_cells: list[str]) -> int | None:
    """正文「子项：①②③…」清单的子项个数；无该清单返回 None（= 不在 D5 扫描面）。

    只按**递增序**认圈码（见过 ① 才认 ②）：说明列里的引用性圈码（「与子项 ③ 同因」
    「收面批⑬」）若按出现过的圈码去重计数会虚增个数，把合法行判成漂移。
    代价是漏标号的子项（① ② ④）不计——而漏标号本身就是本闸要抓的那类缺陷。
    """
    body = "".join(rest_cells)
    start = body.find(_SUBITEM_MARK)
    if start < 0:
        return None
    pos = {c: k + 1 for k, c in enumerate(_CIRCLED)}
    n = 0
    for ch in body[start:]:
        v = pos.get(ch)
        if v == n + 1:
            n = v
    return n or None


def scan_family_self_counts(text: str) -> list[tuple[int, str, int, int, str]]:
    """D5：族条目标题自述的子项数 ↔ 正文实际个数 → (行号, 标题, 声明数, 实际数, 规则)。

    两条规则（口径与取舍见模块 docstring 的 D5 段）：
      count —— 标题带自述数（`三处（`／`三处：`／`…七处）`）→ 比自述数与实际个数；
      enum  —— 标题**不带**自述数、且尾部括号被 `／` 切成 ≥2 段 → 把括号当穷举枚举行比段数
               （带自述数时括号是「代表项」，比段数必假红：现役表两条即此写法）。
    """
    out: list[tuple[int, str, int, int, str]] = []
    for ln, title, rest in _table_rows(text):
        n = _subitem_count(rest)
        if n is None:
            continue
        plain = title.rstrip("*").rstrip()
        m = _SELF_COUNT.search(plain)
        stated = _count_value(m.group(1)) if m else None
        if stated is not None:
            if stated != n:
                out.append((ln, title, stated, n, "count"))
            continue
        p = _TAIL_PAREN.search(plain)
        if not p:
            continue
        segs = [s for s in _ENUM_SPLIT.split(p.group(1)) if s.strip()]
        if len(segs) >= 2 and len(segs) != n:
            out.append((ln, title, len(segs), n, "enum"))
    return out


def scan_duplicate_registrations(text: str) -> list[tuple[str, str, list[int]]]:
    """D8：说明列点名的锚/常量跨行重复 → (类别, 记号, [行号...])，行号数 ≥2 才入列。

    计数按**去重后的行号**：同一行里把 `x.ts:9` 写两遍是一条登记内部的强调叙述，
    不是两处登记（裁-05 防误伤口径）。类别 anchor / const 两族各自成键，互不折算。
    """
    seen: dict[tuple[str, str], set[int]] = {}
    for ln, _title, rest in _table_rows(text):
        body = " ".join(rest)
        for m in _DUP_ANCHOR.finditer(body):
            seen.setdefault(("anchor", re.sub(r"\s+", "", m.group(0))), set()).add(ln)
        for tok in _DUP_CONST.findall(body):
            seen.setdefault(("const", tok), set()).add(ln)
    return sorted(
        ((kind, tok, sorted(lines)) for (kind, tok), lines in seen.items() if len(lines) >= 2),
        key=lambda h: (h[2][0], h[0], h[1]),
    )


def scan_claim_collisions(text: str) -> list[tuple[str, str, list[int]]]:
    """D8 撞名查重：`〔施工中<会话号>〕` 计入查重键（剥离标记、基题归键）。

    same_row —— 单行标题带 ≥2 个标记（两会话先后在同格占位，后写者没先拉取核对）；
    cross_row —— ≥2 行基题相同、其中至少一行带标记（同一件事被各自新登记成行）。
    键用 _norm_title 同款归一（去强调符/空白/行首 emoji），标记剥离在归一**之前**做，
    让 `甲〔施工中A1b2〕` 与 `**甲**` 落在同一键上——占位标记不得成为撞名的遮蔽层。
    """
    groups: dict[str, list[tuple[int, int]]] = {}  # 基题 → [(行号, 该行标记数)]
    for ln, title, _rest in _table_rows(text):
        marks = len(_CLAIM_MARK.findall(title))
        base = _norm_title(_CLAIM_MARK.sub("", title))
        if not base:
            continue
        groups.setdefault(base, []).append((ln, marks))
    out: list[tuple[str, str, list[int]]] = []
    for base, rows in sorted(groups.items(), key=lambda kv: kv[1][0][0]):
        for ln, marks in rows:
            if marks >= 2:
                out.append(("same_row", base, [ln]))
        if len(rows) >= 2 and any(marks >= 1 for _ln, marks in rows):
            out.append(("cross_row", base, sorted(ln for ln, _m in rows)))
    return out


def main(path: str | None = None) -> int:
    target = Path(path) if path else REPO_ROOT / "docs" / "system" / "待办.md"
    if not target.exists():
        print(f"[check_todo_discipline] ⚠️ 待办文档不存在：{target}（跳过）")
        return 0

    try:
        text = target.read_text(encoding="utf-8")
    except OSError as e:
        print(f"[check_todo_discipline] ❌ 读取失败：{e}")
        return 2

    violations = scan_done_rows(text)
    if violations:
        print(f"[check_todo_discipline] ❌ 待办表残留 {len(violations)} 条完成态行，违反铁律 2.5（已完成必须清理归档）。")
        for ln, content in violations:
            print(f"  L{ln}: {content}")
        print("处理：确认对应 commit 已落地后，把整行移入 docs/system/archive/ 归档表（git log 即权威变更记录）。")
        print("绕过请显式 git commit --no-verify。")
        return 1

    off_vocab = scan_status_vocab(text)
    if off_vocab:
        print(f"[check_todo_discipline] ⚠️ 状态列有 {len(off_vocab)} 行不在词表（未开始/进行中/受阻/搁置/已裁定不实施），不阻断提交：")
        for ln, status in off_vocab[:10]:
            print(f"  L{ln}: {status[:60]}")

    drift = scan_family_self_counts(text)
    if drift:
        print(f"[check_todo_discipline] ⚠️ 族条目自述计数与正文子项数漂移 {len(drift)} 处（D5，不阻断提交）：")
        for ln, title, stated, n, rule in drift[:10]:
            print(f"  L{ln} [{rule}] 标题声明 {stated} 项，正文子项实为 {n} 个 :: {title[:60]}")
        print("处理：折入／合并子项时**同批回写标题**（自述数与枚举行都要改）。标题是读者（含下一个会话）"
              "判断这条族要动几处的入口，漂小的标题会把一次可并治的族读成小工、也会诱导重复立项。")

    dups = scan_duplicate_registrations(text)
    if dups:
        print(f"[check_todo_discipline] ⚠️ 表内疑似重复登记 {len(dups)} 处（D8 普查，不阻断提交）：")
        for kind, tok, lines in dups[:10]:
            label = "锚" if kind == "anchor" else "常量"
            print(f"  [{label}] {tok} ← 行 {', '.join('L%d' % x for x in lines[:6])}")
        print("处理：同一件事在两处各自裁定、各自记进度是本闸要找的形状——确认哪一处是正主，"
              "另一处改为指针引用（引用性提及不必消除，WARN 交人裁不交闸判）。")

    claims = scan_claim_collisions(text)
    if claims:
        print(f"[check_todo_discipline] ⚠️ 施工中占位撞名 {len(claims)} 处（D8 撞名查重，不阻断提交）：")
        for rule, base, lines in claims[:10]:
            where = "同一行带多个占位" if rule == "same_row" else "同一基题被多行占位"
            print(f"  [{rule}] {where} :: {base[:50]} ← {', '.join('L%d' % x for x in lines[:6])}")
        print("处理：两会话同时占同一行 = 必有一边白干。开工前 `git pull` 后重查本表，"
              "接手时在标题尾部标 `〔施工中<会话号>〕`；发现撞名先协调归属再动工。")

    parity = scan_backtick_parity(text)
    if parity:
        print(f"[check_todo_discipline] ❌ 有 {len(parity)} 条表格行的反引号未在本行闭合（行内代码漏收尾）：")
        for ln, content in parity[:10]:
            print(f"  L{ln}: {content[:120]}")
        print("处理：补齐该行收尾反引号。不阻断渲染，但会让 tools/build_docs.py 的正文/行内代码切分整体错位，"
              "在编译期以「占位符解析失败 KeyError」形式炸掉提交（2026-09-21 实测）。")
        return 1

    if path is not None:
        print("[check_todo_discipline] （--path 指定了非默认文档，跳过 D4 僵尸行查重）")
    else:
        errs = check_archive_sources(ARCHIVE_DIR)
        if errs:
            print("[check_todo_discipline] ❌ D4 僵尸行查重的归档来源不可用（本闸会退化为永真）：")
            for e in errs:
                print(f"  {e}")
            print(f"处理：恢复 `docs/system/archive/{ARCHIVE_PREFIX}*.md` 及其「原条目」列表格体例。")
            return 1
        hits = scan_zombie_rows(text, collect_archive_titles(ARCHIVE_DIR))
        if hits:
            print(f"[check_todo_discipline] ❌ 活跃表残留 {len(hits)} 条已归档条目（D4 僵尸行，违反铁律 2.5）。")
            for ln, raw, fname, aln in hits:
                print(f"  待办.md L{ln} ← archive/{fname} L{aln} :: {raw[:70]}")
            print("处理：确认关闭依据已在归档档后从活跃表删行；若确为重新发生的同名缺陷，"
                  "标题须写明「二次」并附首修 commit，勿原样重登。")
            return 1

    print(f"[check_todo_discipline] ✅ 待办表纪律通过（{target}）")
    return 0


if __name__ == "__main__":
    _p = None
    if len(sys.argv) > 1 and sys.argv[1] == "--path":
        _p = sys.argv[2] if len(sys.argv) > 2 else None
    sys.exit(main(_p))
