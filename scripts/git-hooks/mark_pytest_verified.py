# -*- coding: utf-8 -*-
"""跑 pytest（全量）并写「已验证」标记（2026-08-16 初版 · 2026-08-19 完善）。

背景：AI/开发者提交前已手工跑 pytest 验证 → pre-commit 钩子又全量跑一遍纯属重复。
机制移植自通达信自选深度报告项目 scripts/git-hooks/mark_pytest_verified.py（2026-08-11）。

2026-08-19 完善（堵三处信任漏洞）：
  1. 「没跑 pytest 就写标记」——本脚本先跑 `pytest tests/ -q`（fail-closed：失败不写标记、非零退出），
     不再依赖调用方自觉先跑；
  2. 「pytest 判定边界文件」——staged 命中 pytest.ini / requirements.txt / conftest.py / tests/ / tools/ / scripts/
     时钩子禁用标记强制重跑（配置/依赖/测试体系/生成脚本变化会使旧验证失效）。

  注（2026-08-23 放宽）：本脚本不再记录工作区未暂存改动哈希（worktree_hash），
  钩子也不再比对它。原因：用户工作流长期保留未暂存改动，严格 worktree 比对会导致
  标记在本地环境恒不跳过。放宽后信任边界收窄为「验证时 staged == 提交时 staged」。
  代价：若验证后改了未暂存文件但未 stage，标记仍会跳过——属可接受权衡（用户已拍板）。

安全边界（防标记滥用）：
- 哈希 = staged 各文件 blob hash 拼接再 sha256——只要 staged 内容与验证时有任何不同，哈希即变，钩子照常守门
- 标记只存在 .git/（不入库），且随每次成功验证刷新

用法（一步到位：跑 pytest 全量 + 通过后写标记）：
    python scripts/git-hooks/mark_pytest_verified.py

契约（2026-08-23 固化，D7）：
    本脚本写标记前强制跑 `pytest tests/ -q` 全量（fail-closed：失败不写标记）。
    pre-commit 的标记跳过分支依赖「标记 == 全量验证」这一隐含契约——跳过分支会直接
    exit 0 且不再跑 pytest_scope 裁剪。**禁止为提速把本脚本改成跑裁剪测试**，否则
    跳过语义失效（裁剪未覆盖的用例回归将漏检）。若未来确需裁剪验证，必须同步改造
    pre-commit 跳过分支的语义（记录验证范围并只在同范围时跳过）。
"""
import hashlib
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MARK = os.path.join(ROOT, ".git", "pytest-verified.json")
# pytest tmp_path 统一指到 scripts/tmp 内（与 pre-commit 钩子同口径，避免系统 temp 干扰）
TMPDIR = os.path.join(ROOT, "scripts", "tmp", "pytest-tmp")


def _blob_sha(f: str, h: "hashlib._Hash") -> None:
    #  优化（P0-A D1/D5）：不再逐文件 git hash-object 工作区文件。
    # 旧实现算的是「工作区内容」而非 index blob——用户存在未暂存改动时（项目工作流常态），
    # staged 内容没变但哈希必变，导致  的放宽（去掉 worktree_hash 比对）实际未生效、
    # 标记恒失效、每次提交重跑全量 pytest。现改为从 `git ls-files -s` 批量读 index blob
    # （单子进程），严格反映「staged 内容」，未暂存改动不再干扰哈希。
    blob = subprocess.run(
        ["git", "ls-files", "-s", "--", os.path.join(ROOT, f)],
        capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if blob.returncode == 0 and blob.stdout.strip():
        # ls-files -s 输出格式: <mode> <blob> <stage> <path>（staged 删除文件不在 index，无输出）
        parts = blob.stdout.split()
        if len(parts) >= 4:
            h.update(parts[1].encode())


def staged_hash() -> str:
    """staged 内容哈希：git diff --cached 的 blob 列表 → sha256。

    2026-08-23 修复（P0-A D1）：严格基于 index blob（`git ls-files -s`），
    与「staged 内容」语义一致。代价说明：若验证后只改了未暂存文件（未 add），
    哈希不变、标记仍会跳过——提交内容 = 验证内容（staged 未变），属设计内权衡；
    BOUNDARY 边界（含 canon.d/）已补齐兜底「验证时工作区 ≠ staged」的 canon 盲区。
    """
    # core.quotePath=false：让非 ASCII 文件名以原始 UTF-8 输出，
    # 否则默认会被八进制转义（如 \345\245...），os.path.join 拼出的路径
    # git hash-object 找不到 → staged 哈希退化成 SHA256("")（中文文件名 bug）。
    r = subprocess.run(
        ["git", "-c", "core.quotePath=false", "diff", "--cached", "--name-only"],
        capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        return ""
    h = hashlib.sha256()
    for f in r.stdout.splitlines():
        _blob_sha(f, h)
    return h.hexdigest()


def main():
    # 1) 先跑 pytest 全量（fail-closed：未通过不写标记，杜绝「没跑就标记」）
    env = dict(os.environ)
    env["TMPDIR"] = TMPDIR
    env["TEMP"] = TMPDIR
    env["TMP"] = TMPDIR
    os.makedirs(TMPDIR, exist_ok=True)
    r = subprocess.run(
        [sys.executable, "-m", "pytest", "tests/", "-q"],
        cwd=ROOT, env=env)
    if r.returncode != 0:
        print("[mark] pytest 未通过（exit %d），不写标记" % r.returncode)
        return 1
    # 2) 通过后写标记（staged 哈希 + 时间戳）
    h = staged_hash()
    if not h:
        print("[mark] 无 staged 文件，不写标记")
        return 1
    with open(MARK, "w", encoding="utf-8") as f:
        json.dump({
            "staged_hash": h,
            "ts": __import__("time").time(),
        }, f)
    print("[mark] pytest 全量通过，已验证标记已写（staged %s…）" % h[:12])
    return 0


if __name__ == "__main__":
    sys.exit(main())
