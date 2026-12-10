#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""校验 Markdown 表格的**结构完整性**（转义 / 围栏 / 注释块感知）。

判定六类破损，全部为「渲染即坏」级：
  S1 表体内混入非表行（不以 `|` 开头的行）→ GFM 表格在该行终止，其后所有行退化为裸管道文本
  S2 单元格数 != 表头列数（`\|` 算字面量，可选的收尾 `|` 不计列）
  S3 表体内混入孤立分隔行（`|---|---|` 形态出现在第二行之后）
  S4 注释块插进表格中间（同 S1，GFM 遇之即断表）
  S5 表头行后缺 `|---|` 分隔行（整表列名错位 / 不渲染）
  S6 表体被空行切断（第二段失去表头，渲染成无列名裸表）

不算破损（合法写法，勿误报）：围栏代码块 ``` / ~~~ 内的全部内容；表后紧跟的 `---` 分隔线；
省略收尾 `|` 的行；`<!--` … `-->` 注释块内的表格残骸（本就不渲染）。

用法：
  python3 tools/check_md_table_structure.py docs/system/待办.md [...]
  python3 tools/check_md_table_structure.py            # 默认扫待办表与本仓归档表

退出码：0=干净（含「显式目标全被本批删除」）  1=有破损  2=用法错误（默认扫描集为空）
磁盘上不存在的目标一律剔除并打一行「跳过 N 枚」，不计破损——已删除的档不可能渲染破损，
把读不到当破损会让「含删除」的提交被无因阻断（详见 resolve_targets 头注）。
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = Path(__file__).resolve().parent.parent
# 默认扫描集 = 「全仓 Markdown 表格结构普查」收口时**逐文件实测零破损**的治理/高频文档集，
# **不含全仓 docs/**：历史方案档（docs/方案/2026-08-* 与一次性报告类）是一次性产物，圈进 fail-closed
# 闸门只会给后来人埋雷；生成物 docs/data/RELATIONS.md 与 docs/data/展示名.md 已于  在生成侧
# 修好收束（canon_orchestrator 的 _sub 在表体与 `<!-- /GEN:BLOCK -->` 之间留空行）后入集，把「生成表
# 结构」钉成常驻闸——生成器再改出贴边闭标记，下一次提交当场红。docs/data/COLLECTION_FIELDS.md 不入集：
# 它过 S 判据但过不了同族 D3 反引号奇偶（canon `data.collections` 的 desc 里 `[]`（…） 形态三行未闭合，
# 属登记面文案问题，收口后再入集）。扩集判据 = 当日
# `check(path)` 实跑 ✅（非推测），且同族 D3 反引号
# 奇偶守卫（tests/test_todo_discipline.py 复用本表）同步实测 ✅。一次性把未核文件圈进 fail-closed
# 闸门会让并行会话的日常文档提交集体被连坐——新增文件前必须先跑本工具取证。
#  普查收口现跑：全仓 `docs/*.md`＋`docs/*/*.md`（一级＋二级）**0 破损**——含本文件误报
# 修根（相邻两表只隔一个空行被连判 S6／S2／S3，见 `_starts_new_table`）与生成器回修
# （`tools/gen_coverage_matrix.py` 单元格内裸 `|` 未转义 4 处）。⇒ 存量已空，扩集只剩「是否愿为
# 历史方案档的后续改动连坐」这一权衡，未擅自扩（待裁）。
DEFAULT_TARGETS = (
    "docs/system/待办.md",
    "docs/方案/INDEX.md",
    "docs/system/工程纪律手册.md",
    "docs/system/STATE_CANON.md",
    "docs/data/RELATIONS.md",
    "docs/data/展示名.md",
    "docs/architecture/系统架构.md",
)

# 归档待办整批清档，归档扫描面恒为零命中（守卫仍保留 fail-closed 形状）。
ARCHIVE_GLOB = "docs/system/archive/__cleared__/*.md"

SEP_ROW = re.compile(r"^\|[\s:|-]+\|?$")
UNESCAPED_PIPE = re.compile(r"(?<!\\)\|")


def split_cells(line: str) -> list[str]:
    """按未转义 `|` 拆单元格，兼容省略收尾 `|` 的合法写法。"""
    body = line[1:] if line.startswith("|") else line
    if body.endswith("|"):
        body = body[:-1]
    return [c.strip() for c in UNESCAPED_PIPE.split(body)]


def _next_is_row(lines: list[str], at: int) -> bool:
    """空行之后（跳过连续空行）首行是否仍是表行——判定「表体被空行切断」。"""
    for nxt in lines[at:]:
        s = nxt.strip()
        if not s:
            continue
        return s.startswith("|") and not SEP_ROW.match(s)
    return False


def _starts_new_table(lines: list[str], at: int) -> bool:
    """空行后的首个表行是否自带**新表头＋分隔行**对（GFM 里即另一张表）。

    判据＝跳过连续空行后，第一非空行是表行、且它的下一非空行是 `|---|` 分隔行。
    不这么判会把「两张表中间只隔一个空行」的合法排版报成 S6／S2／S3 三连（2026-09-30
    判据来自 2026-09-30 实测的 8 处假破损样本（历史方案文档 L1010 段）。
    """
    seen: list[str] = []
    for nxt in lines[at:]:
        s = nxt.strip()
        if not s:
            continue
        seen.append(s)
        if len(seen) == 2:
            break
    return len(seen) == 2 and seen[0].startswith("|") and SEP_ROW.match(seen[1]) is not None



def check(path: Path) -> list[str]:
    problems: list[str] = []
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as e:
        return [f"[读取失败] {path}: {e}"]

    OUT, HEADER_SEEN, BODY = 0, 1, 2
    state = OUT
    in_comment = False
    fence: str | None = None
    header_cols = 0
    for i, raw in enumerate(lines, 1):
        line = raw.strip()

        if fence is not None:
            if line.startswith(fence):
                fence = None
            continue

        if in_comment:
            if "-->" in line:
                in_comment = False
            continue

        if line.startswith("```") or line.startswith("~~~"):
            marker = "`" * 3 if line.startswith("```") else "~" * 3
            if state != OUT:
                problems.append(
                    f"S1 L{i} 表体内混入非表行（代码围栏），表格在此终止：{line[:60]}"
                )
                state = OUT
            fence = marker
            continue

        if line.startswith("<!--"):
            if state != OUT:
                problems.append(f"S4 L{i} 表格未收束即进入注释块（GFM 断表）：{line[:60]}")
                state = OUT
            if "-->" not in line:
                in_comment = True
            continue

        if not line or line.startswith("#"):
            if state == HEADER_SEEN:
                problems.append("S5 L%d 表头行后直接跟空行（缺 `|---|` 分隔行，整表不渲染）" % i)
            elif state == BODY and line == "" and _next_is_row(lines, i):
                if _starts_new_table(lines, i):
                    state = OUT      # 空行后是「新表头＋分隔行」对＝另一张表，本表正常收束
                    continue
                problems.append(
                    f"S6 L{i} 表体被空行切断：L{i + 1} 起是第二段，失去表头（渲染即断）"
                )
                continue
            else:
                state = OUT
            continue

        if set(line) <= {"-"}:  # 表后的分隔线（---）是合法的段落边界，不算断表
            state = OUT
            continue

        if not line.startswith("|"):
            if state != OUT:
                problems.append(
                    f"S1 L{i} 表体内混入非表行，表格在此终止、其后各表行退化为裸文本：{line[:60]}"
                )
                state = OUT
            continue

        if SEP_ROW.match(line):
            if state == HEADER_SEEN:
                state = BODY
            elif state == BODY:
                problems.append(f"S3 L{i} 表体内混入孤立分隔行 `|---|`（多为注释块下移后的残骸）")
            else:
                problems.append(f"S3 L{i} 分隔行前无表头（孤立 `|---|`）")
            continue

        cols = len(split_cells(line))
        if state == OUT:
            header_cols, state = cols, HEADER_SEEN
        elif state == HEADER_SEEN:
            problems.append(
                f"S5 L{i} 表头行后缺 `|---|` 分隔行：该行被当作表头，整表列名错位（{line[:40]}…）"
            )
            state = BODY
        if state == BODY and cols != header_cols:
            problems.append(f"S2 L{i} 列数 {cols} != 表头 {header_cols}：{line[:60]}…")
    return problems


def _abs(t: Path) -> Path:
    """与 `main()` 同一解析口径：相对路径一律锚 REPO_ROOT（不随调用方 cwd 漂）。"""
    return t if t.is_absolute() else REPO_ROOT / t


def resolve_targets(argv: list[str]) -> list[Path]:
    """返回**磁盘上存在**的校验目标；不存在的目标打一行跳过说明后剔除。

    为什么剔除而不是当破损：`check()` 对读不到的文件返回 `[读取失败] …` 并计 1 处，
    于是「本批删除了归档档」的提交会被判成 N 处结构破损——2026-10-14 实测：对端把 25 个
    日档并入月档（`f2588b5a6`）后，含这批删除的合并暂存集让闸门报 25 处「读取失败」、
    S1~S6 真判据命中 0 处，提交被无因阻断。已删除的档不可能有渲染破损。
    旧写法 `if t.exists() or argv` 里的 `or argv` 恒真 ⇒ 显式传参那条分支等于没有过滤，
    现两条分支同一口径。
    """
    if argv:
        targets = [Path(a) for a in argv]
    else:
        targets = [REPO_ROOT / t for t in DEFAULT_TARGETS]
        targets += sorted((REPO_ROOT).glob(ARCHIVE_GLOB))
    present, missing = [], []
    for t in targets:
        (present if _abs(t).exists() else missing).append(t)
    if missing:
        shown = "、".join(str(m) for m in missing[:3])
        more = " 等" if len(missing) > 3 else ""
        print(
            "[check_md_table_structure] 跳过 %d 枚磁盘上不存在的目标（本批已删除）：%s%s"
            % (len(missing), shown, more),
            file=sys.stderr,
        )
    return present


def main(argv: list[str]) -> int:
    targets = resolve_targets(argv)
    if not targets:
        if argv:
            # 显式目标全被本批删除 ⇒ 无可校验对象，判干净（不是用法错误）。
            print("[check_md_table_structure] 显式目标全部不存在（本批已删除），无可校验 ⇒ 干净", file=sys.stderr)
            return 0
        print("[check_md_table_structure] 无可校验目标", file=sys.stderr)
        return 2
    total = 0
    for t in targets:
        abs_t = _abs(t)
        problems = check(abs_t)
        try:
            rel = abs_t.relative_to(REPO_ROOT)
        except ValueError:
            rel = abs_t
        if problems:
            total += len(problems)
            print(f"❌ {rel}：{len(problems)} 处结构破损")
            for p in problems:
                print(f"   {p}")
        else:
            print(f"✅ {rel}")
    if total:
        print(f"\n合计 {total} 处。处理：转义裸 `|` 为 `\\|`、把跨行内容并回同一行、删表体内孤立 `|---|`。")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
