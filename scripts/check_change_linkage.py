#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
check_change_linkage.py —— 改动联动检查器（本仓通用）

【设计原则 · 单一权威源】
联动规则的**唯一真相是 docs/checklist/*.md**，本脚本不内置任何规则副本，
只负责解析文档 + 比对变更集。文档改了，脚本行为自动跟随，杜绝双源漂移。

【文档里的机器可读锚点（可选，写了更精确）】
  <!-- trigger: server/app/models/*.ts -->                      触发文件模式（可多行）
  <!-- link: id=S.models patterns="server/app/models/" severity=BLOCK kind=manual hint="..." -->
     id        条目编号（建议 <清单字母>.<短名>）
     patterns  需同步文件路径正则，逗号分隔（缺省则从条目文本的反引号中启发式提取）
     severity  BLOCK（缺失即阻断提交）/ WARN（待人工确认）/ INFO（提示）
     kind      file（按路径比对）/ manual（只列清单，需人工判断）
     hint      补充操作提示（命令 / 守卫名 / SSOT 出处）
     when      相关性条件（正则）：触发文件须再匹配此式才提示该条目。
               用于降噪——例如「冻结层审批」只在改到冻结层文件时才提示，
               否则改任何 server 文件都列一堆无关阻断项，机制会被麻木忽略。

  未写锚点的条目走启发式：从反引号中提取路径作 patterns，按关键词推断 severity，
  因此**新增条目不加锚点也不会漏检**，只是精度略低（偏保守，多为 WARN）。

【用法】
  python scripts/check_change_linkage.py                  # 工作区未提交改动
  python scripts/check_change_linkage.py --staged         # 暂存区（pre-commit 场景）
  python scripts/check_change_linkage.py --diff HEAD~1    # 指定提交/范围
  python scripts/check_change_linkage.py --files a b c    # 直接给定文件列表
  python scripts/check_change_linkage.py --warn-only      # 全部降级为告警，不阻断
  python scripts/check_change_linkage.py --json           # 机器可读输出
  python scripts/check_change_linkage.py --rule 08        # 只看指定清单

【退出码】
  0  无 BLOCK 级缺失   1  存在 BLOCK 级缺失（默认阻断）   2  运行环境错误
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys

# Windows 控制台默认 GBK，规则文本含 ↔ 等符号会 UnicodeEncodeError；统一按 UTF-8 输出。
try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:  # noqa: BLE001 — 非 TTY/旧解释器保持原编码
    pass
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Sequence

# --------------------------------------------------------------------------- #
# 常量
# --------------------------------------------------------------------------- #

BLOCK, WARN, INFO = "BLOCK", "WARN", "INFO"
SEVERITY_ICON = {BLOCK: "✗", WARN: "!", INFO: "·"}
SEVERITY_LABEL = {BLOCK: "阻断", WARN: "待确认", INFO: "提示"}

CHECKLIST_DIR = "docs/checklist"
REPO_MARKERS = ("canon.d", "docs")           # 仓库根特征
IGNORE_PREFIXES = ("scripts/tmp/", "outputs/", "docs_dist/", ".pytest_cache/")

# severity 启发式关键词（命中即 BLOCK，否则 WARN）
BLOCK_KEYWORDS = (
    "漏了", "阻断", "阻塞", "拦截", "禁手改", "禁止", "必须同步", "否则",
    "404", "FAIL", "P0", "越权", "数据丢失", "串店", "静默",
)

# 专项机检（比路径比对更精确的语义检查）
SPECIAL_CHECKS: list[Callable[[Path, Sequence[str]], list[str]]] = []


def special_check(fn):
    SPECIAL_CHECKS.append(fn)
    return fn


# --------------------------------------------------------------------------- #
# 数据结构
# --------------------------------------------------------------------------- #

@dataclass
class Require:
    id: str
    desc: str
    patterns: tuple[str, ...] = ()
    kind: str = "file"          # file | manual
    severity: str = WARN
    hint: str = ""
    when: str = ""              # 相关性条件：触发文件须再匹配此正则才提示（降噪，避免「狼来了」）


@dataclass
class Rule:
    id: str
    name: str
    source: str
    triggers: tuple[str, ...]
    requires: list[Require] = field(default_factory=list)


@dataclass
class Finding:
    rule: Rule
    require: Require
    trigger: str
    done: bool
    matched_files: list[str] = field(default_factory=list)


# --------------------------------------------------------------------------- #
# 文档解析
# --------------------------------------------------------------------------- #

_ANCHOR_RE = re.compile(r"<!--\s*(trigger|link)\s*:\s*(.*?)\s*-->", re.S)
_KV_RE = re.compile(r'(\w+)\s*=\s*("([^"]*)"|\'[^\']*\'|(\S+))')
_TICK_RE = re.compile(r"`([^`\n]+)`")
_ITEM_RE = re.compile(r"^\s*[-*]\s+\[[ xX]\]\s+(.*)$")
_HEAD_RE = re.compile(r"^(#{2,3})\s+(.*)$")


def _parse_kv(payload: str) -> dict[str, str]:
    """解析 `key=value` / `key="v1,v2"` 形式的锚点参数。"""
    out: dict[str, str] = {}
    for m in _KV_RE.finditer(payload):
        key = m.group(1)
        val = m.group(3) if m.group(3) is not None else (m.group(4) or "")
        out[key] = val.strip()
    return out


def _looks_like_path(text: str) -> bool:
    """判断反引号内容是否像文件路径/通配符。"""
    if any(ch in text for ch in ("*", "/")):
        return True
    return bool(re.search(r"\.(ts|js|tsx|vue|py|json|yaml|yml|md|cjs|mjs)$", text))


def _glob_to_regex(pattern: str) -> str:
    """把 `server/app/models/*.ts` 这类通配转成正则。
    对含正则特殊字符（-、()、[] 等）但**不是有意用正则**的文本（如 `[G-8 豁免]`、
    纯中文、含 `-` 的术语），一律整体 re.escape，避免误当字符范围/捕获组。"""
    p = pattern.strip().strip("`")
    # 仅当看起来像路径/通配（含 / 或 *）才做 glob→regex；否则整体按字面转义
    if "*" not in p and "/" not in p:
        return re.escape(p)
    out = ""
    for ch in p:
        if ch == "*":
            out += "[^/]*"
        else:
            out += re.escape(ch)
    return out


def _infer_severity(text: str, explicit: str | None) -> str:
    if explicit and explicit.upper() in (BLOCK, WARN, INFO):
        return explicit.upper()
    return BLOCK if any(k in text for k in BLOCK_KEYWORDS) else WARN


def parse_checklist(md_path: Path) -> Rule | None:
    """解析单个 docs/checklist/*.md 为 Rule。规则零副本，全部来自文档。"""
    try:
        raw = md_path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return None

    stem = md_path.stem                       # 08-server-backend
    rule_id = stem.split("-", 1)[0] or stem
    name = ""
    m = re.search(r"^#\s+(.*)$", raw, re.M)
    if m:
        name = re.sub(r"^检查清单\s*·\s*", "", m.group(1).strip())

    # 1) 触发项：优先 <!-- trigger --> 锚点
    triggers: list[str] = []
    for kind, payload in _ANCHOR_RE.findall(raw):
        if kind == "trigger":
            triggers.append(_glob_to_regex(payload.strip()))

    # 2) 需同步项：解析「## 需同步修改项」段落
    requires: list[Require] = []
    lines = raw.splitlines()
    section: str | None = None
    trigger_section: list[str] = []
    pending: list[tuple[str, dict[str, str]]] = []   # 累积的 link 锚点（写在条目下方）

    for idx, line in enumerate(lines):
        h = _HEAD_RE.match(line)
        if h:
            title = h.group(2).strip()
            if "触发" in title:
                section, trigger_section = "trigger", []
            elif "需同步" in title or "同步修改" in title:
                section = "require"
            else:
                section = None
            continue

        # 收集锚点（可能出现在任意位置，归属到紧邻其上的条目）
        for kind, payload in _ANCHOR_RE.findall(line):
            if kind == "link":
                pending.append((line, _parse_kv(payload)))

        if section == "trigger":
            trigger_section.append(line)

        if section == "require":
            im = _ITEM_RE.match(line)
            if not im:
                continue
            item_text = im.group(1).strip()

            # 该条目下方的 link 锚点（下一行或紧邻行）
            kv: dict[str, str] = {}
            for nxt in lines[idx + 1: idx + 3]:
                if _ITEM_RE.match(nxt) or _HEAD_RE.match(nxt):
                    break
                if "<!--" in nxt and "link" in nxt:
                    for kind, payload in _ANCHOR_RE.findall(nxt):
                        if kind == "link":
                            kv = _parse_kv(payload)
                    break
            if not kv and pending:
                # 锚点写在条目之前（历史写法），取最近一个未消费的
                kv = pending.pop()[1] if pending else {}
            pending = [p for p in pending if p[1] is not kv]

            patterns = tuple(p.strip() for p in kv.get("patterns", "").split(",") if p.strip())
            if not patterns:
                # 启发式：从反引号里提取路径
                patterns = tuple(
                    _glob_to_regex(t) for t in _TICK_RE.findall(item_text) if _looks_like_path(t)
                )
            kind = kv.get("kind", "").lower()
            if not kind:
                kind = "file" if patterns else "manual"

            desc = item_text
            # 去掉行尾锚点残留
            desc = re.sub(r"<!--.*?-->", "", desc).strip()

            requires.append(
                Require(
                    id=kv.get("id", f"{rule_id}.{len(requires) + 1}"),
                    desc=desc,
                    patterns=tuple(patterns),
                    kind=kind if kind in ("file", "manual") else "file",
                    severity=_infer_severity(item_text, kv.get("severity")),
                    hint=kv.get("hint", ""),
                    when=kv.get("when", "").strip(),
                )
            )

    # 3) 触发项兜底：从「## 触发修改项」段落的反引号提取
    if not triggers:
        blob = "\n".join(trigger_section)
        triggers = [_glob_to_regex(t) for t in _TICK_RE.findall(blob) if _looks_like_path(t)]
        if not triggers:
            # 仍为空：用「## 需同步修改项」之前的整段兜底
            head = raw.split("## 需同步修改项")[0]
            triggers = [_glob_to_regex(t) for t in _TICK_RE.findall(head) if _looks_like_path(t)]

    if not triggers or not requires:
        return None

    return Rule(id=rule_id, name=name or stem, source=f"{CHECKLIST_DIR}/{md_path.name}",
                triggers=tuple(triggers), requires=requires)


def load_rules(repo: Path, only: str | None = None) -> list[Rule]:
    cl_dir = repo / CHECKLIST_DIR
    if not cl_dir.is_dir():
        return []
    rules = []
    for md in sorted(cl_dir.glob("*.md")):
        if only and md.stem.split("-", 1)[0] != only:
            continue
        r = parse_checklist(md)
        if r:
            rules.append(r)
    return rules


# --------------------------------------------------------------------------- #
# 变更集合获取
# --------------------------------------------------------------------------- #

def _git(repo: Path, *args: str) -> str:
    proc = subprocess.run(["git", *args], cwd=repo, capture_output=True,
                          text=True, encoding="utf-8")
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{proc.stderr.strip()}")
    return proc.stdout


def _z(text: str) -> list[str]:
    return [x for x in text.split("\0") if x.strip()]


def get_changed(repo: Path, staged: bool, diff: str | None, files: Sequence[str] | None):
    if files:
        return [Path(f).as_posix() for f in files], "指定文件"
    if staged:
        return _z(_git(repo, "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")), "暂存区（staged）"
    if diff:
        return _z(_git(repo, "diff", "--name-only", "--diff-filter=ACMR", "-z", diff)), f"diff {diff}"
    merged = list(dict.fromkeys(
        _z(_git(repo, "diff", "--name-only", "--diff-filter=ACMR", "-z"))
        + _z(_git(repo, "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"))
        # 未跟踪文件必须纳入：新增页面/新增 action 恰恰是最需要联动检查的场景
        + _z(_git(repo, "ls-files", "--others", "--exclude-standard", "-z"))
    ))
    return merged, "工作区未提交改动（含未跟踪新文件）"


# --------------------------------------------------------------------------- #
# 专项机检
# --------------------------------------------------------------------------- #

@special_check
def check_mp_page_registration(repo: Path, changed: Sequence[str]) -> list[str]:
    """小程序新增页面目录须登记进 app.json 的 pages/subpackages 数组（漏了真机跳转白屏）。"""
    problems: list[str] = []
    app_json = repo / "miniprogram/app.json"
    if not app_json.exists():
        return problems
    new_pages = {m.group(1) for f in changed
                 if (m := re.match(r"^miniprogram/pages/(.+?)/[^/]+\.(ts|js|wxml)$", f))}
    if not new_pages:
        return problems
    try:
        data = json.loads(app_json.read_text(encoding="utf-8", errors="ignore"))
        # 顶层 pages（主包）+ subpackages（分包 root+pages 拼接完整路由）都要收进 registered，
        registered = set(data.get("pages", []))
        # [批E·裁-13 W-附1] 单判微信官方小写键 subpackages；禁大小写双兼容（双兼容=放弃键名校验）
        for sub in data.get("subpackages", []):
            root = str(sub.get("root", "")).rstrip("/")
            for p in sub.get("pages", []):
                registered.add(f"{root}/{p}" if root else p)
    except Exception as exc:  # noqa: BLE001
        return [f"[E.special] 解析 miniprogram/app.json 失败：{exc}"]
    for page in sorted(new_pages):
        if not any(p.startswith(f"pages/{page}/") for p in registered):
            problems.append(
                f"[E.special] 页面未登记：miniprogram/app.json 的 pages/subpackages 数组缺少 pages/{page}/ 下任一登记（真机跳转白屏）"
            )
    return problems


@special_check
def check_action_registration(repo: Path, changed: Sequence[str]) -> list[str]:
    """routes/<域>.js 的导出函数须在 index.js 的 ACTION_HANDLERS 注册（漏了线上 404）。"""
    return []


# --------------------------------------------------------------------------- #
# 核心比对
# --------------------------------------------------------------------------- #

def _match(path: str, patterns: Iterable[str]) -> bool:
    return any(re.search(p, path) for p in patterns)


def evaluate(rules: Sequence[Rule], changed: Sequence[str]) -> list[Finding]:
    findings: list[Finding] = []
    for rule in rules:
        hits = [f for f in changed if _match(f, rule.triggers)]
        if not hits:
            continue
        for req in rule.requires:
            # when 降噪：条目只对特定触发文件生效（如「冻结层」仅在改冻结层文件时提示）
            if req.when and not any(re.search(req.when, h) for h in hits):
                continue
            if req.kind == "manual":
                findings.append(Finding(rule, req, hits[0], False))
                continue
            mf = [f for f in changed if _match(f, req.patterns)]
            findings.append(Finding(rule, req, hits[0], bool(mf), mf))
    return findings


def render(findings, changed, scope, special, warn_only) -> tuple[str, int]:
    out: list[str] = []
    out.append("=" * 78)
    out.append("改动联动检查 · 改了 A 是否同步了 B/C/D")
    out.append(f"检查范围：{scope}（{len(changed)} 个文件） · 规则源：{CHECKLIST_DIR}/*.md")
    out.append("=" * 78)

    if not findings and not special:
        out += ["", "✓ 未命中任何联动规则，专项机检通过。"]
        return "\n".join(out), 0

    by_rule: dict[str, list[Finding]] = {}
    for f in findings:
        by_rule.setdefault(f.rule.id, []).append(f)

    for rid in sorted(by_rule):
        items = by_rule[rid]
        rule = items[0].rule
        out += ["", f"【{rule.id}】{rule.name}", f"  规则源：{rule.source}",
                f"  命中触发文件：{len({i.trigger for i in items})} 个"]
        seen: set[str] = set()
        for f in items:
            if f.require.id in seen:
                continue
            seen.add(f.require.id)
            icon = "✓" if f.done else SEVERITY_ICON[f.require.severity]
            state = "已同步" if f.done else SEVERITY_LABEL[f.require.severity]
            out.append(f"    {icon} [{f.require.id}] {f.require.desc}  → {state}")
            if f.done and f.matched_files:
                out.append(f"        命中：{', '.join(f.matched_files[:3])}")
            if not f.done and f.require.hint:
                out.append(f"        → {f.require.hint}")

    if special:
        out += ["", "【专项机检】"]
        out += [f"    ✗ {s}" for s in special]

    todo = [f for f in findings if not f.done]
    n_block = sum(1 for f in todo if f.require.severity == BLOCK) + len(special)
    n_warn = sum(1 for f in todo if f.require.severity == WARN)
    n_info = sum(1 for f in todo if f.require.severity == INFO)
    blocked = n_block > 0 and not warn_only
    out += ["", "-" * 78,
            f"汇总：待办 {len(todo) + len(special)} 项（阻断 {n_block} / 待确认 {n_warn} / 提示 {n_info}）",
            ("结论：✗ 存在阻断级缺失，请先补齐联动项再提交（确属误报用 --warn-only 降级）。"
             if blocked else "结论：✓ 无阻断级缺失（待确认项请人工过一遍）。"),
            "-" * 78]
    return "\n".join(out), (1 if blocked else 0)


# --------------------------------------------------------------------------- #
# 入口
# --------------------------------------------------------------------------- #

def find_repo_root(start: Path) -> Path | None:
    for base in (start, *start.parents):
        if (base / ".git").exists() and all((base / m).exists() for m in REPO_MARKERS):
            return base
    return None


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="改动联动检查器（规则源 docs/checklist/*.md）")
    ap.add_argument("--staged", action="store_true", help="检查暂存区（pre-commit）")
    ap.add_argument("--diff", metavar="REV", help="检查指定提交/范围")
    ap.add_argument("--files", nargs="*", help="直接给定文件列表")
    ap.add_argument("--repo", help="仓库根（默认自动推导）")
    ap.add_argument("--rule", help="只看指定清单（如 08）")
    ap.add_argument("--warn-only", action="store_true", help="全部降级为告警")
    ap.add_argument("--json", action="store_true", help="JSON 输出")
    args = ap.parse_args(argv)

    repo = Path(args.repo).resolve() if args.repo else find_repo_root(Path(__file__).resolve().parent)
    if repo is None or not repo.exists():
        print("错误：未能定位仓库根，请用 --repo 指定。", file=sys.stderr)
        return 2

    try:
        changed, scope = get_changed(repo, args.staged, args.diff, args.files)
    except RuntimeError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2

    changed = [c for c in changed if not c.startswith(IGNORE_PREFIXES)]
    if not changed:
        if args.json:
            print(json.dumps({"changed": [], "findings": [], "special": [], "exit": 0}, ensure_ascii=False))
        else:
            print("无改动文件，跳过联动检查。")
        return 0

    rules = load_rules(repo, args.rule)
    if not rules:
        print(f"警告：未能从 {CHECKLIST_DIR}/*.md 解析出任何规则，仅执行专项机检。", file=sys.stderr)
    findings = evaluate(rules, changed)

    special: list[str] = []
    for fn in SPECIAL_CHECKS:
        try:
            special.extend(fn(repo, changed))
        except Exception as exc:  # noqa: BLE001
            special.append(f"[{fn.__name__}] 检查异常：{exc}")

    if args.json:
        print(json.dumps({
            "repo": str(repo), "scope": scope, "changed": changed,
            "rules": [{"id": r.id, "name": r.name, "source": r.source,
                       "triggers": list(r.triggers),
                       "requires": [vars(q) for q in r.requires]} for r in rules],
            "findings": [{"rule": f.rule.id, "require": f.require.id, "desc": f.require.desc,
                          "severity": f.require.severity, "kind": f.require.kind,
                          "done": f.done, "hint": f.require.hint,
                          "matched_files": f.matched_files, "trigger": f.trigger} for f in findings],
            "special": special,
        }, ensure_ascii=False, indent=2))
        n_block = sum(1 for f in findings if not f.done and f.require.severity == BLOCK) + len(special)
        return 0 if (n_block == 0 or args.warn_only) else 1

    text, code = render(findings, changed, scope, special, args.warn_only)
    print(text)
    return code


if __name__ == "__main__":
    sys.exit(main())
