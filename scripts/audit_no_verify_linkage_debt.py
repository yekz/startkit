#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""`--no-verify` 跳闸提交 · 跨面联动欠账审计（2026-09-30 建，待办 L63 族子项④）。

【为什么是事后审计而不是新钩子】
并行会话为躲 `scope=FULL` 长门禁走 `git commit --no-verify` 时，被跳过的不只是 pre-commit
的测试段，还有 `docs/checklist/*.md` 描述的**跨面联动闸**（R2 那一类「改了 A 必须同批 staged
某份文档」的判据）。这类闸在跳过的钩子里根本没机会开口，欠账遂转嫁给下一位对齐 origin 做
merge 的会话（实证：对端 `77a3f10e` 改 `tests/miniprogram` 六套 +230/−38 却未带
`docs/testing/E2E-用户故事映射.md`，其 message 自述因 `scope=FULL` 超时而 `--no-verify`）。
钩子位的修法不成立——`--no-verify` 同时跳过 pre-commit / commit-msg / pre-merge-commit，
「只让某个钩子说话」这条路被同一个开关一起关掉。故本件走**可见化**：把已经入库的逃闸提交
连同它欠的同步件点名出来，供人和门禁调用（命中即 exit 非 0）。本件**不挂任何钩子**。

【单一权威源】
联动规则的唯一真相仍是 `docs/checklist/*.md`。触发面与需同步项的解析、比对全部复用
`scripts/check_change_linkage.py` 的 `load_rules()` / `evaluate()`（只 import、只调用，
本脚本不内置规则副本，也不改动被复用件）。

【判据】
一笔提交同时满足：
  ① message 含 `--no-verify`（显式声明跳过钩子）；
  ② 其文件集（相对第一父）命中某条 `docs/checklist` 触发面；
  ③ 该条目的「需同步修改项」（kind=file）不在同一文件集里 ⇒ 记为欠账。
kind=manual 的条目一律排除——它按设计永远无法由文件集满足，列进来即永久噪音。

【用法】
  python3 scripts/audit_no_verify_linkage_debt.py                 # 扫近 50 条
  python3 scripts/audit_no_verify_linkage_debt.py -n 200          # 扫近 200 条
  python3 scripts/audit_no_verify_linkage_debt.py --rev a1b2c3d4  # 只审单笔
  python3 scripts/audit_no_verify_linkage_debt.py --include-clean # 未跳闸的提交也一并核对
  python3 scripts/audit_no_verify_linkage_debt.py --severity BLOCK # 只看阻断档欠账
  python3 scripts/audit_no_verify_linkage_debt.py --json          # 机器可读
  python3 scripts/audit_no_verify_linkage_debt.py --repo <仓库根> # 默认按本文件位置推导

【退出码】（与 check_change_linkage.py 同口径）
  0 无欠账 · 1 存在欠账 · 2 运行环境错误（git 不可用 / 仓库根找不到 / 清单目录缺失）
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

REPO_MARKERS = ("canon.d", "docs")           # 仓库根特征（与 check_change_linkage 同判据）
IGNORE_PREFIXES = ("scripts/tmp/", "outputs/", "docs_dist/", ".pytest_cache/")
NO_VERIFY_TOKEN = "--no-verify"
# INFO 级条目属提示，不构成欠账；BLOCK/WARN 才算（WARN 正是 R2 那一类的现行档位）。
DEBT_SEVERITIES = ("BLOCK", "WARN")

# 「欠的同步件」必须是**文件形状**：联动清单里的反引号是启发式提取的，除了路径还会把
# `grep -rn "x" docs/` 这类命令、`/pages/workbench` 这类路由串、`.timeline-*` 这类 CSS
# 类名一并当成 pattern。这些东西永远不可能由「同批 staged 一个文件」满足，列进来即
# 永久噪音、exit 码也再不能被任何人信。判据只认「反转义后是一个带扩展名的相对路径」。
_EXT_RE = re.compile(r"\.[A-Za-z0-9][A-Za-z0-9]*$")


def file_shaped_expectations(patterns: Sequence[str]) -> List[str]:
    """从 Require.patterns（正则形态）里挑出「确实是待同步文件」的那些，还原成可读路径。"""
    out: List[str] = []
    for raw in patterns:
        node = raw.split("::", 1)[0]                  # tests/x.py::test_y → tests/x.py
        plain = re.sub(r"\\(.)", r"\1", node)         # 去掉 _glob_to_regex 的正则转义
        if " " in plain or "|" in plain or plain.startswith(("/", "*")):
            continue                                  # 命令 / 管道 / 绝对或通配开头 ≠ 文件
        if plain.startswith("^"):
            plain = plain[1:]
        if not _EXT_RE.search(plain):
            continue
        out.append(plain)
    return out



def _git_env() -> dict:
    # 被 git 钩子调起时（pre-commit 派生子进程）环境里带 GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE，
    # 会盖过 `cwd=repo` 的仓库发现 ⇒ 对 `--repo` 指定的仓库读写成主仓（夹具串仓）。
    return {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}


def _git(repo: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-c", "core.quotePath=false", *args],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8",
        env=_git_env(),
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{proc.stderr.strip()}")
    return proc.stdout


def load_linkage(repo: Path):
    """按文件路径加载 scripts/check_change_linkage.py（同 tests/test_mp_page_registration.py 姿势）。

    只读复用其解析产物（load_rules / evaluate / BLOCK / WARN / INFO），禁在此改它。
    """
    script = repo / "scripts" / "check_change_linkage.py"
    if not script.is_file():
        raise RuntimeError(f"找不到联动件解析器：{script}")
    spec = importlib.util.spec_from_file_location("check_change_linkage", script)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载联动件解析器：{script}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["check_change_linkage"] = mod
    spec.loader.exec_module(mod)
    return mod


def find_repo_root(start: Path) -> Optional[Path]:
    for base in (start, *start.parents):
        if (base / ".git").exists() and all((base / m).exists() for m in REPO_MARKERS):
            return base
    return None


def list_commits(repo: Path, n: int) -> List[str]:
    out = _git(repo, "rev-list", "-n", str(n), "HEAD")
    return [line for line in out.splitlines() if line.strip()]


def commit_message_parts(repo: Path, sha: str) -> Dict[str, str]:
    """一次取回 {sha, subject, body}（`\x1f` 分隔，避免标题/正文里的空格与换行干扰切分）。"""
    raw = _git(repo, "log", "-1", "--format=%H\x1f%s\x1f%B", sha)
    head_sha, _, rest = raw.partition("\x1f")
    subject, _, body = rest.partition("\x1f")
    return {"sha": head_sha.strip(), "subject": subject.strip(), "body": body}


def commit_files(repo: Path, sha: str) -> List[str]:
    """提交相对**第一父**的文件集（merge 提交即「带入的进内容」）。无父（根提交）退化为整笔。"""
    parents = _git(repo, "log", "-1", "--format=%P", sha).split()
    if parents:
        raw = _git(repo, "diff", "--name-only", "--no-renames", "--diff-filter=ACMRD",
                   f"{parents[0]}", sha)
    else:
        raw = _git(repo, "show", "--name-only", "--no-renames", "--format=", sha)
    return [f for f in raw.splitlines() if f.strip() and not f.startswith(IGNORE_PREFIXES)]


def audit_commit(linkage, rules: Sequence[Any], repo: Path, sha: str,
                 severities: Sequence[str] = DEBT_SEVERITIES) -> List[Dict[str, Any]]:
    """单笔提交的欠账列表（已按 kind/severity/文件形状三重收窄到「同批补一个文件就能还」的账）。"""
    files = commit_files(repo, sha)
    if not files:
        return []
    rows: List[Dict[str, Any]] = []
    seen = set()
    for f in linkage.evaluate(rules, files):
        req = f.require
        if req.kind != "file" or f.done:
            continue
        if req.severity not in severities:
            continue
        expect = file_shaped_expectations(req.patterns)
        if not expect:
            continue            # 同步目标不是文件（命令/路由/CSS 类名）→ 不可核对，不入欠账
        key = (f.rule.id, req.id)
        if key in seen:
            continue
        seen.add(key)
        rows.append({
            "rule": f.rule.id,
            "rule_name": f.rule.name,
            "require": req.id,
            "desc": req.desc,
            "severity": req.severity,
            "expect": expect,
            "hint": req.hint,
            "trigger": f.trigger,
        })
    return rows


def render(rows: Sequence[Dict[str, Any]], scanned: int, flagged: int, include_clean: bool) -> str:
    out: List[str] = []
    out.append("=" * 78)
    out.append("`--no-verify` 跳闸提交 · 跨面联动欠账审计")
    out.append(f"扫描范围：近 {scanned} 条提交 · 规则源：docs/checklist/*.md（复用 check_change_linkage 解析产物）")
    out.append(f"核对姿势：{'含未跳闸提交（--include-clean）' if include_clean else '仅 message 含 --no-verify 的提交'}")
    out.append("=" * 78)
    if not rows:
        out += ["", f"✓ 未发现欠账（跳闸提交 {flagged} 笔，联动判据全部满足或没命中触发面）。"]
        return "\n".join(out)
    by_sha: Dict[str, List[Dict[str, Any]]] = {}
    for r in rows:
        by_sha.setdefault(r["sha"], []).append(r)
    for sha, items in by_sha.items():
        head = items[0]
        out += ["", f"【{sha[:12]}】{head['subject']}"]
        if head["no_verify"]:
            out.append(f"  跳闸声明：{head['no_verify_quote']}")
        else:
            out.append("  钩子未跳闸（--include-clean 附带核对，仅供对照）")
        for it in items:
            expect = "、".join(it["expect"])
            # Require.id 有两种形态：启发式生成的「<清单号>.<序数>」（自带清单前缀）与
            # 文档显式声明的锚点 id（如 S.fieldsdoc）——后者才需要补清单前缀，禁拼出 01.01.1。
            tag = it["require"] if it["require"].startswith(it["rule"] + ".") else f"{it['rule']}.{it['require']}"
            out.append(f"  ✗ [{tag}] {it['desc']}（{it['severity']}）")
            out.append(f"      触发面：{it['trigger']}  →  欠的同步件：{expect}")
            if it["hint"]:
                out.append(f"      → {it['hint']}")
    n = len(rows)
    n_bad = sum(1 for v in by_sha.values() if v[0]["no_verify"])
    out += ["", "-" * 78,
            f"汇总：欠账 {n} 项，涉及 {len(by_sha)} 笔提交（其中 {n_bad} 笔自述 --no-verify）",
            "结论：✗ 存在被跳过的跨面联动欠账，请补登或随下一笔同面提交带上。",
            "-" * 78]
    return "\n".join(out)


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = argparse.ArgumentParser(
        description="`--no-verify` 跳闸提交的跨面联动欠账审计（规则源 docs/checklist/*.md）")
    ap.add_argument("-n", "--commits", type=int, default=50, help="扫描最近 N 条提交（默认 50）")
    ap.add_argument("--rev", help="只审计指定提交（sha / 引用）")
    ap.add_argument("--include-clean", action="store_true",
                    help="未声明 --no-verify 的提交也一并核对（默认只审计跳闸提交）")
    ap.add_argument("--repo", help="仓库根（默认按本文件位置推导）")
    ap.add_argument("--severity", choices=("BLOCK", "WARN", "ALL"), default="ALL",
                    help="只报该档位的欠账（默认 ALL＝BLOCK+WARN；WARN 档含 R2 一类真实账）")
    ap.add_argument("--json", action="store_true", help="JSON 输出")
    args = ap.parse_args(argv)

    repo = Path(args.repo).resolve() if args.repo else find_repo_root(Path(__file__).resolve().parent)
    if repo is None or not repo.is_dir():
        print("错误：未能定位仓库根，请用 --repo 指定。", file=sys.stderr)
        return 2
    if not (repo / "docs" / "checklist").is_dir():
        print(f"错误：{repo} 下找不到 docs/checklist/，无联动规则可审计。", file=sys.stderr)
        return 2

    try:
        linkage = load_linkage(repo)
        # 规则读自**当前工作树**的 docs/checklist/*.md（单一权威源），整轮只解析一次；
        # 审计历史提交时用的也是今天的判据——与联动闸「先 docs 后代码」的口径一致。
        rules = linkage.load_rules(repo)
        shas = [args.rev.strip()] if args.rev else list_commits(repo, max(args.commits, 1))
    except (RuntimeError, subprocess.SubprocessError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2

    rows: List[Dict[str, Any]] = []
    flagged = 0
    sevs = DEBT_SEVERITIES if args.severity == "ALL" else (args.severity,)
    for sha in shas:
        try:
            parts = commit_message_parts(repo, sha)
        except (RuntimeError, subprocess.SubprocessError) as exc:
            print(f"错误：读取提交 {sha} 失败：{exc}", file=sys.stderr)
            return 2
        message = parts["body"]
        no_verify = NO_VERIFY_TOKEN in message
        if not no_verify and not args.include_clean:
            continue
        if no_verify:
            flagged += 1
        debt = audit_commit(linkage, rules, repo, sha, sevs)
        for d in debt:
            d["sha"] = parts["sha"]
            d["subject"] = parts["subject"]
            d["no_verify"] = no_verify
            d["no_verify_quote"] = next(
                (ln.strip() for ln in message.splitlines() if NO_VERIFY_TOKEN in ln), "")
            rows.append(d)

    if args.json:
        print(json.dumps({
            "repo": str(repo), "scanned": len(shas), "skipped_gate_commits": flagged,
            "include_clean": args.include_clean, "debts": rows,
        }, ensure_ascii=False, indent=2))
    else:
        print(render(rows, len(shas), flagged, args.include_clean))
    return 1 if rows else 0


if __name__ == "__main__":
    sys.exit(main())
