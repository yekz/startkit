#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""标记闸跳账登记（post-commit 消费；非闸，任何情形都不阻止提交）。

为什么需要：`git commit --no-verify` 一次性跳过 pre-commit / pre-merge-commit / commit-msg
三个钩子位（git 2.54 实测），commit-msg 里的 `[FROZEN-APPROVED:<理由>]` / `[STABLE-CORE]`
强制随之失效——跳闸这件事本身在钩子位上不可观测。post-commit 不受 --no-verify 影响，
是唯一能看见「这笔提交已经落地且缺标记」的位置，故本件把跳过变成**可见的欠账**：
按 sha 去重追加进 gitignored 账本（默认 scripts/tmp/no-verify-ledger.log），并打印提示。

判据单源：分层清单读 canon.d/stability.yaml，判定复用 scripts/lib/stability_common.py
（classify / marker_hits），本件不写第二份路径清单。

用法：
  python scripts/git-hooks/no_verify_ledger.py [--repo 路径] [--commit 引用]
          [--ledger 路径] [--stability-config 路径] [--quiet]
  python scripts/git-hooks/no_verify_ledger.py --last 30 [--out table|json] [--dry-run]
          ——批量核销口：扫最近 N 笔（默认 50，必须有界）的「进内容命中分层而标记缺席」，
          账本照记（--dry-run 除外），并把台账打成可贴进治理文档的形态。钩子位只登记单笔，
          跨会话/跨工作树的欠账默认不可见（账本在 gitignored 路径），故核销靠本口现查 git 对象，
          不靠某个本地文件——账本默认落点须保持 gitignored（登记不该制造待提交脏改动，
          判据见 tests/test_install_git_hooks_atomic.py::test_ledger_default_path_is_gitignored）。

退出码：0 = 本笔无欠账（或已入账过）；3 = 检出欠账并已入账；2 = 用法/环境不可用（不阻断）。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

# 本件所在仓库根（源码权威侧）：夹具仓库缺 scripts/lib 时回退到这里取判定模块
_SELF_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

DEFAULT_LEDGER_REL = os.path.join("scripts", "tmp", "no-verify-ledger.log")
LEDGER_NOTE = "本笔跳过标记闸（--no-verify 或钩子缺位），已入账，下一笔须补"


def _run_git(repo: str, *args: str) -> str:
    """执行 git 只读命令并返回 stdout；失败返回空串（调用方据此判定「不可用」而非炸栈）。"""
    try:
        r = subprocess.run(
            ["git", "-C", repo, *args],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return r.stdout if r.returncode == 0 else ""


def resolve_repo(explicit: str = None) -> str:
    """仓库根：显式参数 > cwd 的 git 顶层 > 本件所在仓库根。"""
    if explicit:
        return os.path.abspath(explicit)
    out = _run_git(".", "rev-parse", "--show-toplevel").strip()
    if out:
        return out
    return _SELF_REPO_ROOT


def commit_sha(repo: str, rev: str) -> str:
    return _run_git(repo, "rev-parse", "--verify", rev + "^{commit}").strip()


def commit_parents(repo: str, sha: str) -> list:
    out = _run_git(repo, "cat-file", "-p", sha)
    if not out:
        return []
    return [ln.split(" ", 1)[1].strip() for ln in out.splitlines() if ln.startswith("parent ")]


def commit_files(repo: str, sha: str, parents: list) -> list:
    """本笔提交的进内容文件集。

    merge 提交（父 ≥2）按 `git diff --name-only <父1> <sha>` 取「相对本方 HEAD 的进内容」
    ——与 commit-msg 标记闸在合并场景下读到的 staged 集同口径（实测一致），带入侧改动即在此列。
    普通提交按 `<sha>^ <sha>`；根提交（无父）退回 `git show --name-only --format=`。
    """
    if parents:
        out = _run_git(
            repo, "-c", "core.quotePath=false", "diff", "--name-only", parents[0], sha, "--")
    else:
        out = _run_git(
            repo, "-c", "core.quotePath=false", "show", "--name-only", "--format=", sha)
    return [ln for ln in out.splitlines() if ln.strip()]


def commit_message(repo: str, sha: str) -> str:
    return _run_git(repo, "log", "-1", "--format=%B", sha)


def load_layer_module():
    """复用 scripts/lib/stability_common.py（判定单点，禁在本件里重写分层匹配）。"""
    scripts_dir = os.path.join(_SELF_REPO_ROOT, "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    from lib import stability_common  # noqa: E402
    return stability_common


def load_cfg(sc, repo: str, config_path: str = None) -> dict:
    """分层清单：默认读被审计仓库的 canon.d/stability.yaml，夹具可注入副本。"""
    import yaml
    path = config_path or os.path.join(repo, "canon.d", "stability.yaml")
    if not os.path.exists(path):
        path = os.path.join(_SELF_REPO_ROOT, "canon.d", "stability.yaml")
    with open(path, "r", encoding="utf-8") as f:
        raw = yaml.safe_load(f)
    return sc.load_stability(raw=raw)


def hits(files: list, cfg: dict, sc) -> tuple:
    """(冻结层命中, 受控层命中)——按 stability.yaml 清单逐文件判定。"""
    frozen, controlled = [], []
    for p in files:
        layer = sc.classify(p, cfg)
        if layer == sc.LAYER_FROZEN:
            frozen.append(p)
        elif layer == sc.LAYER_CONTROLLED:
            controlled.append(p)
    return frozen, controlled


def build_debt(repo: str, sha: str, cfg: dict, sc) -> dict:
    """本笔是否缺标记 → 缺则返回欠账记录 dict，不缺返回 None。"""
    parents = commit_parents(repo, sha)
    files = commit_files(repo, sha, parents)
    message = commit_message(repo, sha)
    frozen, controlled = hits(files, cfg, sc)
    has_frozen_marker, has_controlled_marker = sc.marker_hits(message)
    missing = []
    if frozen and not has_frozen_marker:
        missing.append("[FROZEN-APPROVED:<理由>]")
    if controlled and not has_controlled_marker:
        missing.append("[STABLE-CORE]")
    if not missing:
        return None
    return {
        "ts": datetime.now().astimezone().isoformat(timespec="seconds"),
        "commit_date": (_run_git(repo, "log", "-1", "--format=%ad", "--date=short", sha)
                        or "").strip(),
        "sha": sha,
        "parents": len(parents),
        "merge": len(parents) >= 2,
        "subject": (message.splitlines() or [""])[0][:120],
        "files": files,
        "frozen_hits": frozen,
        "controlled_hits": controlled,
        "missing_markers": missing,
        "note": LEDGER_NOTE,
    }


def already_recorded(ledger: str, sha: str) -> bool:
    if not os.path.exists(ledger):
        return False
    with open(ledger, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                if json.loads(line).get("sha") == sha:
                    return True
            except ValueError:
                continue
    return False


def append_ledger(ledger: str, debt: dict) -> None:
    os.makedirs(os.path.dirname(ledger) or ".", exist_ok=True)
    with open(ledger, "a", encoding="utf-8") as f:
        f.write(json.dumps(debt, ensure_ascii=False) + "\n")


def recent_shas(repo: str, n: int) -> list:
    out = _run_git(repo, "log", f"-{max(1, int(n))}", "--format=%H")
    return [ln.strip() for ln in out.splitlines() if ln.strip()]


def render_table(rows: list) -> str:
    """台账（markdown 表；空集也要出一行「无欠账」，禁打成空串让人误读成「没跑」）。"""
    lines = ["| sha | 时间 | 形态 | 缺标记 | 冻结层命中 | 受控层命中 | 标题 |",
             "|---|---|---|---|---|---|---|"]
    if not rows:
        lines.append("| — | — | — | 无 | 0 | 0 | 窗口内全部带标记（零欠账） |")
        return "\n".join(lines)
    for d in rows:
        lines.append("| `{sha8}` | {ts} | {form} | {missing} | {frozen} | {controlled} | {subject} |".format(
            sha8=d["sha"][:8],
            ts=d.get("commit_date") or d["ts"][:10],
            form="merge" if d["merge"] else "单笔",
            missing="、".join(d["missing_markers"]),
            frozen=len(d["frozen_hits"]),
            controlled=len(d["controlled_hits"]),
            subject=d["subject"].replace("|", "\\|"),
        ))
    return "\n".join(lines)


def sweep(repo: str, n: int, ledger: str, cfg: dict, sc, dry_run: bool) -> tuple:
    """扫最近 n 笔 → (欠账记录列表, 已入账笔数)。按 sha 去重，重复核销不会把账本刷爆。"""
    rows, appended = [], 0
    for sha in recent_shas(repo, n):
        try:
            debt = build_debt(repo, sha, cfg, sc)
        except Exception:  # 单笔不可读不影响整窗（与 post-commit 同款 fail-open）
            continue
        if not debt:
            continue
        rows.append(debt)
        if dry_run or already_recorded(ledger, sha):
            continue
        append_ledger(ledger, debt)
        appended += 1
    return rows, appended


def main(argv: list = None) -> int:
    ap = argparse.ArgumentParser(description="标记闸跳账登记（非闸）")
    ap.add_argument("--repo", help="被审计仓库根（默认当前 git 顶层）")
    ap.add_argument("--commit", default="HEAD", help="提交引用（默认 HEAD）")
    ap.add_argument("--ledger", help="账本路径（默认 <repo>/scripts/tmp/no-verify-ledger.log）")
    ap.add_argument("--stability-config", help="分层清单 yaml 路径（默认 <repo>/canon.d/stability.yaml）")
    ap.add_argument("--quiet", action="store_true", help="只入账不打印")
    ap.add_argument("--last", type=int, metavar="N",
                    help="批量核销口：扫最近 N 笔（默认 50）而不是单笔")
    ap.add_argument("--out", choices=["table", "json"], default=None,
                    help="配合 --last 打印台账（table=markdown 表，可直接贴治理文档）")
    ap.add_argument("--dry-run", action="store_true", help="配合 --last：只报告不落账本")
    args = ap.parse_args(argv)
    if args.dry_run and not args.last:
        ap.error("--dry-run 只对批量核销口（--last N）有意义，单笔登记本就不该跳过")

    repo = resolve_repo(args.repo)
    ledger = args.ledger or os.path.join(repo, DEFAULT_LEDGER_REL)

    if args.last:
        try:
            sc = load_layer_module()
            cfg = load_cfg(sc, repo, args.stability_config)
            rows, appended = sweep(repo, args.last, ledger, cfg, sc, args.dry_run)
        except Exception as e:
            if not args.quiet:
                print("[ledger] ⚠️ 批量核销不可用：%s" % e)
            return 2
        if args.out == "json":
            print(json.dumps(rows, ensure_ascii=False, indent=2))
        elif args.out == "table" or not args.quiet:
            if args.out == "table":
                print(render_table(rows))
            print("[ledger] 窗口 %d 笔｜缺标记 %d 笔｜本次新入账 %d 笔%s｜账本 %s" % (
                min(args.last, len(recent_shas(repo, args.last))), len(rows), appended,
                "（dry-run 不落账）" if args.dry_run else "", ledger))
        return 3 if rows else 0

    sha = commit_sha(repo, args.commit or "HEAD")
    if not sha:
        if not args.quiet:
            print("[post-commit] ⚠️ 取不到提交对象 %s，本次跳账登记跳过" % (args.commit or "HEAD",))
        return 2
    try:
        sc = load_layer_module()
        cfg = load_cfg(sc, repo, args.stability_config)
        debt = build_debt(repo, sha, cfg, sc)
    except Exception as e:  # 登记失败绝不影响提交结果（post-commit 语义）
        if not args.quiet:
            print("[post-commit] ⚠️ 跳账登记不可用：%s" % e)
        return 2

    if debt is None:
        return 0
    if already_recorded(ledger, sha):
        return 0
    append_ledger(ledger, debt)
    if not args.quiet:
        print("[post-commit] ⚠️ 本笔跳过标记闸（缺 %s），已入账，下一笔须补：%s" % (
            "、".join(debt["missing_markers"]), ledger))
        print("[post-commit]    提交 %s｜缺标记：%s" % (debt["sha"][:8], "、".join(debt["missing_markers"])))
        if debt["frozen_hits"]:
            print("[post-commit]    冻结层命中 %d 个：%s" % (
                len(debt["frozen_hits"]), " ".join(debt["frozen_hits"])))
        if debt["controlled_hits"]:
            print("[post-commit]    受控层命中 %d 个：%s" % (
                len(debt["controlled_hits"]), " ".join(debt["controlled_hits"][:8])
                + ("…" if len(debt["controlled_hits"]) > 8 else "")))
    return 3


if __name__ == "__main__":
    sys.exit(main())
