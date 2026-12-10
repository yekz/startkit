#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""新文件显式 any 熔断闸（server + miniprogram + admin-web · TS strict 渐进，待办「TypeScript strict:false 渐进开启」）。

为什么是 Python 自研而不是 eslint / tsc：
  · server 域没有 eslint（`server/package.json` 的 `lint` = `tsc --noEmit`），无现成规则载体；
  · eslint 端（miniprogram 与 admin-web 均已把 `no-explicit-any` 翻成 `error`）只能整文件判，
     没有「只硬拦本次新增文件、存量文件的新增行降级为计数」的载体——那需要 git 状态与 diff 行号；
  · tsc 没有「仅新文件禁 any」的开关，strict 全开属子项②（存量渐进消除）之后的事；
  · pre-commit 里跑 node 需收敛解释器且冷启动贵，本闸与 6.5/6.6 同族（纯 stdlib python，秒级）。

判据（逐条）：
  1) 扫描集 = staged 中 `SCAN_TARGETS` 各端的 `**/*.ts`（见下方端表；git 状态 A=新增 / 其余=存量），
     端内再剔除依赖与构建产物目录（`EXCLUDE_DIR_PARTS`，如 node_modules / miniprogram_npm / dist）
     与生成物 `*.generated.*`（铁律禁手改，命中也只能回 `canon.d/` 改源，判作者无意义）；
  2) 先剥注释与字符串再匹配（行注释 / 块注释 / 单双引号串 / 模板字面量——`${}` 内代码保留继续扫），
     否则 `// any 说明` 这类第一周就误报磨掉信任；
  3) 显式 any 形态（逐行正则，词边界防 `anything` 误伤）：
     `as any` / `: any`（含 `?: any`）/ `any[]` / `<...any...>` 泛型实参与尖角断言 /
     `keyof any` / 联合与交叉里的 `| any`、`& any`；
  4) **硬拦（exit 1）= 状态 A 的新文件**命中（新增文件代码由本次作者全权书写，无历史包袱）；
     报错逐条打印 `文件:行号: 行内容`。执法档位**三端一致＝零容忍、无端级豁免**：
     server / miniprogram / admin-web 的新文件命中任何显式 any 形态（含 `(this as any).成员`）一律判红。
     MP 侧曾有的 `(this as any).成员` 端级豁免（老板 2026-10-02 裁「丙」）已于 2026-10-05 批⑳
     按老板逐字「③ 撤 MP this 豁免……开干」撤除；撤除前置判据＝该端 `raw 命中数` 与「剥豁免后命中数」
     逐字相等（现查 0＝0，豁免面为空），故摘除机制对现存代码零爆破。
  5) 附加可见性（不阻断）= 存量文件的**本次新增行**命中 → WARN 计数（棘轮可见；
     存量整片 any 不在本批范围，由子项②渐进消除——本闸对存量文件永不判红）。

已知盲区（测试未覆盖处的书面化）：
  · 跨行泛型实参（`Record<\\n string,\\n any>`）按行扫描会漏——存量风格几乎不出现；
  · 正则字面量含引号（如 `/["']/`）可能让剥串状态机错位——全仓此类形态极少，宁可漏报不误拦；
  · 名为 `any` 的普通标识符出现在 `: ` / `<` / `|` 之后会误报——TS 代码里标识符就叫 `any`
    且落在这些上下文，视为等价违规，不豁免。

用法：
  python3 tools/check_explicit_any.py --staged            # pre-commit 接线模式（读 git index）
  python3 tools/check_explicit_any.py --check-file <p>    # 把单个文件按「新文件」口径预检
  python3 tools/check_explicit_any.py --inventory [--root <dir>]  # 存量统计（只报数，恒 exit 0）

退出码：0 = 无新增文件命中（WARN 不影响）  1 = 新文件检出显式 any  2 = 用法/读取错误
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
SCAN_SUFFIX = ".ts"

# 扫描端（端名 → 仓内路径前缀）——单源在此，新增一端只加一行。
# · server/app：AdonisJS 后端源码（子项①，闭环）
# · miniprogram：原生小程序 TS 工程（子项② MP 侧熔断；typings/*.d.ts 声明垫片同口径受拦）
# · admin-web/src：后台前端 `.ts`（子项② AW 侧，存量削尽后入端表）。
#   **`.vue` 不在本闸覆盖面**（`SCAN_SUFFIX` 只 `.ts`）：SFC 的 template 段是 HTML，
#   `<[^<>]*\bany\b[^<>]*>` 这类形态会撞 `<td align="any">`／`<input placeholder="any">`
#   之类标签假阳性，剥注释/字符串的状态机也不认 HTML。该面由 eslint
#   `@typescript-eslint/no-explicit-any: error`（admin-web/eslint.config.js，同日子项② 翻档）
#   整文件硬拦——它原生懂 SFC 的 script 段，两条通道各管各的形态。
SCAN_TARGETS: tuple[tuple[str, str], ...] = (
    ("server", "server/app/"),
    ("miniprogram", "miniprogram/"),
    ("admin-web", "admin-web/src/"),
)
# 端内剔除的目录片段（依赖 / 构建产物：不是本批作者手写的代码，判了也无法处置）
EXCLUDE_DIR_PARTS: tuple[str, ...] = (
    "node_modules", "miniprogram_npm", "dist", "coverage", ".build",
)
# 向后兼容别名：单端时代（子项①）的常量名，仍指 server 段前缀
SCAN_PREFIX = SCAN_TARGETS[0][1]

# 显式 any 形态（作用在「已剥注释/字符串」的文本上；\b 词边界天然放过 anything/anyThing）
ANY_PATTERNS: tuple[tuple[str, re.Pattern], ...] = (
    ("as any", re.compile(r"\bas\s+any\b")),
    (": any 类型注解", re.compile(r":\s*any\b")),
    ("any[]", re.compile(r"\bany\s*\[\s*\]")),
    ("<any> 泛型实参/尖角断言", re.compile(r"<[^<>]*\bany\b[^<>]*>")),
    ("keyof any", re.compile(r"\bkeyof\s+any\b")),
    ("| any / & any 联合交叉", re.compile(r"[|&]\s*any\b")),
)

_WARN_LIST_CAP = 30  # WARN 明细最多打印条数（计数恒全量，防刷屏）


def _excluded(path: str) -> bool:
    """路径是否落在依赖/产物目录内（以 `/` 分段精确匹配，禁子串误伤 `dist_x` 之类）。"""
    parts = path.split("/")
    return any(part in EXCLUDE_DIR_PARTS for part in parts)


def _generated(path: str) -> bool:
    """生成物（`.generated.` 中段）不判：本仓铁律「生成物禁手改」，命中了也只能回 `canon.d/` 改源，
    对作者的熔断既拦不住正确动作、又会在每次重排生成表时白咬一口归口会话。"""
    return ".generated." in Path(path).name


def _side_of(path: str) -> str:
    """路径归属端名（用于输出可读性；未命中任何端返回 'other'）。"""
    for name, prefix in SCAN_TARGETS:
        if path.startswith(prefix):
            return name
    return "other"


_NEXT_SPECIAL = re.compile("[/'\"`]")   # 只有这四种字符能开启「涂白区」；其余一律整段透传


def strip_comments_and_strings(src: str) -> str:
    """把注释与字符串字面量涂白为空格，**保持长度与换行位置不变**（行号对齐是硬约束）。

    覆盖：`//` 行注释、`/* */` 块注释、单/双引号串（不跨行；行内未闭合则视为普通字符，
    天然放过正则字面量里的孤立引号）、反引号模板（可跨行；`${...}` 内代码递归涂白后保留，
    使 `` `${x as any}` `` 这类真命中不被吞）。

    2026-10-11 效率批（第六批）：主循环由「逐字符 append」改成「普通段整块透传」——
    每轮先用 `_NEXT_SPECIAL` 定位下一个可能开启注释/串/模板的字符，把它之前的整段原样
    append，再按原分支处理该字符。**判据分支一字未动**，涂白结果逐字节相同（对拍见
    `tests/test_explicit_any_gate.py` 的金标表 ＋ 本批新增的全仓语料对拍用例）；
    收益来自 CPython 侧少掉 2.6M 次 `list.append`／单字符索引（手法同 §11.1／§11.2 的
    「逐字符改块扫描」，本函数是该手法的第四处落点）。
    """
    out: list[str] = []
    i, n = 0, len(src)
    while i < n:
        m = _NEXT_SPECIAL.search(src, i)
        start = n if m is None else m.start()
        if start > i:
            out.append(src[i:start])
            i = start
            if i >= n:
                break
        c = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            j = src.find("\n", i)
            j = n if j == -1 else j
            out.append(" " * (j - i))
            i = j
        elif c == "/" and nxt == "*":
            j = src.find("*/", i + 2)
            end = n if j == -1 else j + 2
            out.append(re.sub(r"[^\n]", " ", src[i:end]))
            i = end
        elif c in ("'", '"'):
            j = i + 1
            closed = False
            while j < n:
                ch = src[j]
                if ch == "\\":
                    j += 2
                    continue
                if ch == "\n":
                    break
                if ch == c:
                    j += 1
                    closed = True
                    break
                j += 1
            if closed:
                out.append(" " * (j - i))
                i = j
            else:
                # 行内未闭合 = 不是字符串字面量（正则/撇号形态），原样输出该字符继续
                out.append(c)
                i += 1
        elif c == "`":
            seg = _strip_template(src, i)
            if seg is None:
                out.append(c)
                i += 1
            else:
                out.append(seg)
                i += len(seg)
        else:
            out.append(c)
            i += 1
    return "".join(out)


def _strip_template(src: str, start: int) -> str | None:
    """涂白一个反引号模板字面量（start 指向 `）。未闭合返回 None（视为普通字符）。"""
    n = len(src)
    buf: list[str] = [" "]  # 起始反引号本身涂白
    i = start + 1
    while i < n:
        ch = src[i]
        if ch == "\\":
            buf.append(" " * min(2, n - i))
            i += 2
            continue
        if ch == "`":
            buf.append(" ")
            return "".join(buf)
        if ch == "$" and i + 1 < n and src[i + 1] == "{":
            depth, k = 1, i + 2
            while k < n and depth:
                if src[k] == "{":
                    depth += 1
                elif src[k] == "}":
                    depth -= 1
                k += 1
            if depth:  # `${` 未闭合 → 整个模板非法
                return None
            inner = src[i + 2:k - 1]
            # `${` 两字符 + 涂白后的表达式 + `}`，长度与原片段一致
            buf.append("${" + strip_comments_and_strings(inner) + "}")
            i = k
            continue
        buf.append("\n" if ch == "\n" else " ")
        i += 1
    return None  # 反引号未闭合


def find_explicit_any(src: str) -> list[tuple[int, str]]:
    """对源码文本返回命中 [(行号 1-based, 原始行内容 rstrip)]，每行至多一条。"""
    stripped = strip_comments_and_strings(src)
    original = src.splitlines()
    hits: list[tuple[int, str]] = []
    for ln, line in enumerate(stripped.splitlines(), 1):
        for _name, pat in ANY_PATTERNS:
            if pat.search(line):
                raw = original[ln - 1] if ln - 1 < len(original) else line
                hits.append((ln, raw.rstrip()))
                break
    return hits


def evaluate(entries: list[dict]) -> tuple[list[tuple[str, int, str]], list[tuple[str, int, str]]]:
    """核心判定（纯函数）：entries = [{path, status, content, added_lines?}]。

    返回 (hard, warn)：status=="A"（新文件）的命中进 hard（判红）；其余状态的命中仅当其
    行号落在 added_lines（本次新增行）时进 warn（不判红）——存量面永远是「统计」不是失败。
    """
    hard: list[tuple[str, int, str]] = []
    warn: list[tuple[str, int, str]] = []
    for e in entries:
        hits = find_explicit_any(e["content"])
        if e["status"] == "A":
            hard.extend((e["path"], ln, txt) for ln, txt in hits)
        else:
            added = e.get("added_lines") or set()
            warn.extend((e["path"], ln, txt) for ln, txt in hits if ln in added)
    return hard, warn


# ---------- staged 取证（只读 git） ----------

def _git(*args: str) -> str:
    r = subprocess.run(
        ["git", "-c", "core.quotePath=false", *args],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if r.returncode != 0:
        print(f"[explicit-any] 错误：git {' '.join(args)} 失败：{r.stderr.strip()}", file=sys.stderr)
        sys.exit(2)
    return r.stdout


def _staged_entries() -> list[dict]:
    """staged 中各扫描端 `**/*.ts` 的 {path, status, content, added_lines}。

    -z + --no-renames 保证字段流恒为「状态\\0路径」成对（重命名被拆成 D+A，A 即按新文件
    口径熔断——移文件不改内容时 staged blob 与旧文件一致，命中面与存量一致属可讨论形态，
    宁严勿松，故不做改名豁免）。
    """
    raw = _git("diff", "--cached", "--name-status", "--diff-filter=ACMRTUXB",
               "--no-renames", "-z", "--", *[prefix for _name, prefix in SCAN_TARGETS])
    fields = [f for f in raw.split("\0") if f != ""]
    entries: list[dict] = []
    # -z + --name-status 恒为「状态\0路径」成对；防御性截偶数，尾字段异常不炸门禁
    for idx in range(0, len(fields) - 1, 2):
        status, path = fields[idx], fields[idx + 1]
        if not path.endswith(SCAN_SUFFIX) or _excluded(path) or _generated(path):
            continue
        if not any(path.startswith(prefix) for _n, prefix in SCAN_TARGETS):
            continue
        code = status[0]
        content = _git("show", f":{path}")
        e = {"path": path, "status": code, "content": content}
        if code != "A":
            e["added_lines"] = _added_lines(path)
        entries.append(e)
    return entries


def parse_added_lines(diff_text: str) -> dict[str, set[int]]:
    """统一 diff → {新文件路径: 本次新增行号集合}（纯函数，可单测）。

    行号坐标 = 新文件侧（@@ + 段起点）；加号行计数并推进，减号行与反斜杠开头行不占新行号，
    其余（context / `---` / `diff` 头）推进。`-U0` 下无 context，等价于只认 hunk 头与 + 行。
    """
    added: dict[str, set[int]] = {}
    cur: str | None = None
    new_ln = 0
    for line in diff_text.splitlines():
        if line.startswith("+++ b/"):
            cur = line[6:]
            added.setdefault(cur, set())
        elif line.startswith("@@"):
            m = re.match(r"@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@", line)
            new_ln = int(m.group(1)) if m else 0
        elif cur is not None:
            if line.startswith("+"):
                added[cur].add(new_ln)
                new_ln += 1
            elif not (line.startswith("-") or line.startswith("\\")):
                new_ln += 1
    return added


def _added_lines(path: str) -> set[int]:
    """本次 staged 中该文件的新增行号（新文件侧坐标），来自 `git diff --cached -U0`。"""
    return parse_added_lines(_git("diff", "--cached", "-U0", "--", path)).get(path, set())


# ---------- 输出 ----------

def render(hard: list[tuple[str, int, str]], warn: list[tuple[str, int, str]]) -> list[str]:
    lines: list[str] = []

    def by_side(hits: list[tuple[str, int, str]]) -> str:
        counts: dict[str, int] = {}
        for path, _ln, _txt in hits:
            side = _side_of(path)
            counts[side] = counts.get(side, 0) + 1
        known = [name for name, _p in SCAN_TARGETS if counts.get(name)]
        # 未知端（如 --check-file 指到仓外路径）也要点名，否则抬头出现「按端：」空值＝隐身
        rest = [s for s in counts if s not in known]
        return " · ".join(f"{s} {counts[s]}" for s in known + rest)

    if hard:
        files = len({h[0] for h in hard})
        lines.append(f"[explicit-any] ❌ 新增文件禁用显式 any（命中 {len(hard)} 处 / {files} 个新文件；"
                     f"按端：{by_side(hard)}）：")
        for path, ln, txt in hard[:80]:
            lines.append(f"  {path}:{ln}: {txt.strip()}")
        if len(hard) > 80:
            lines.append(f"  …其余 {len(hard) - 80} 处略")
        lines.append("[explicit-any]   处置：改用确切类型或 unknown + 类型守卫；")
        lines.append("[explicit-any]   确属第三方边界无类型可写的，写 `as unknown as X` 并在同行为什么，禁止裸 any。")
    if warn:
        lines.append(f"[explicit-any] ⚠️ 存量文件本次新增行含显式 any {len(warn)} 处"
                     f"（按端：{by_side(warn)}；不阻断，子项②渐进消除）：")
        for path, ln, txt in warn[:_WARN_LIST_CAP]:
            lines.append(f"  {path}:{ln}: {txt.strip()}")
        if len(warn) > _WARN_LIST_CAP:
            lines.append(f"  …其余 {len(warn) - _WARN_LIST_CAP} 处略")
    if not hard and not warn:
        ends = " ＋ ".join(prefix for _n, prefix in SCAN_TARGETS)
        lines.append(f"[explicit-any] ✅ staged 新文件无显式 any（扫描端 {ends}，存量新增行亦干净）")
    return lines


def cmd_staged() -> int:
    entries = _staged_entries()
    if not entries:
        print("[explicit-any] ✅ staged 无扫描端 `.ts`，跳过")
        return 0
    hard, warn = evaluate(entries)
    for line in render(hard, warn):
        print(line)
    return 1 if hard else 0


def cmd_check_file(path: str) -> int:
    p = Path(path)
    try:
        content = p.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as e:
        print(f"[explicit-any] 错误：读取 {path} 失败: {e}", file=sys.stderr)
        return 2
    rel = p.as_posix()
    hard, _ = evaluate([{"path": rel, "status": "A", "content": content}])
    for line in render(hard, []):
        print(line)
    return 1 if hard else 0


def cmd_inventory(root: Path) -> int:
    """存量全量统计（只报数不判红）——本闸「只作用新文件」的棘轮自证入口，按端分列。

    待办行明写「存量数禁手写进表，现查一律跑 `tools/check_explicit_any.py --inventory`」，
    所以这一出口是治理面的取数手段：每端一行、末尾给合计，端表加一行即自动多一列。

    统计面与执法面同口径（批⑳ 撤端级豁免后二者已无差异）：`(this as any).成员` 既判红也计入存量，
    这类写法仍是待消除的显式 any（P3 关掉 `noImplicitThis` 后须逐处改真类型）。
    """
    grand_hits = grand_files = 0
    for name, prefix in SCAN_TARGETS:
        base = root / prefix.rstrip("/")
        if not base.is_dir():
            print(f"[explicit-any] ⚠️ 端 {name}：{base} 不存在（--root 指错？该端按 0 计）", file=sys.stderr)
            continue
        total, files_hit = 0, 0
        for f in sorted(base.rglob("*" + SCAN_SUFFIX)):
            rel = f.relative_to(root).as_posix()
            if _excluded(rel) or _generated(rel):
                continue
            try:
                content = f.read_text(encoding="utf-8", errors="replace")
            except OSError as e:
                print(f"[explicit-any] 错误：读取 {f} 失败: {e}", file=sys.stderr)
                return 2
            hits = find_explicit_any(content)
            if hits:
                total += len(hits)
                files_hit += 1
        grand_hits += total
        grand_files += files_hit
        print(f"[explicit-any] 存量统计（非门禁判定，恒 exit 0）· 端 {name}：{prefix}**/{SCAN_SUFFIX} "
              f"共 {total} 处显式 any / {files_hit} 个文件")
    print(f"[explicit-any] 存量合计：{grand_hits} 处 / {grand_files} 个文件（渐进消除 = 子项②；"
          f"熔断只作用状态 A 的新文件）")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="新文件显式 any 熔断闸（扫描端见 SCAN_TARGETS，判据见模块头注）")
    g = parser.add_mutually_exclusive_group(required=True)
    g.add_argument("--staged", action="store_true", help="pre-commit 接线模式：staged 新文件硬拦 + 存量新增行 WARN")
    g.add_argument("--check-file", metavar="PATH", help="把单个文件按新文件口径预检")
    g.add_argument("--inventory", action="store_true", help="存量全量统计（只报数，恒 exit 0）")
    parser.add_argument("--root", default=None, help="仓根目录（仅 --inventory 使用，默认工具所在仓）")
    args = parser.parse_args(argv)
    if args.staged:
        return cmd_staged()
    if args.check_file:
        return cmd_check_file(args.check_file)
    return cmd_inventory(Path(args.root).resolve() if args.root else ROOT)


if __name__ == "__main__":
    sys.exit(main())
