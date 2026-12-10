# -*- coding: utf-8 -*-
"""跑 node 测试（miniprogram 逻辑 E2E 整批 + admin-web node:test + vitest）并写「已验证」标记。

背景：pre-commit 钩子里 node 测试（尤其 miniprogram 整批 ~40s）每次提交无条件全跑，
与 pytest 标记机制同源痛点。本脚本仿 mark_pytest_verified.py 提供去重：
  - 提交前已手工跑过 node 测试 → 钩子用标记跳过重复运行（fail-closed 守门仍保留）。

2026-08-23 初版（与 pytest 标记同机制，分维度哈希）：
  - miniprogram 整批：tests/miniprogram/*.test.js
  - vitest：admin-web 前端单测（admin-web/src）
2026-08-31 更新：vitest 仅认 admin-web/src。

安全边界（与 pytest 标记一致，防标记滥用）：
  1. 先跑测试（fail-closed：任一非零退出不写标记）；
  2. 标记记录 staged 各维度内容哈希；
     提交时钩子逐一比对：staged 维度哈希变 → 该维度重跑；
  3. 哈希 = 各维度 staged 文件 blob hash 拼接再 sha256，内容任一不同即变；
  4. 标记只存 .git/（不入库），随每次成功验证刷新。

  注（2026-08-23 放宽）：本脚本不再记录工作区未暂存改动哈希（worktree_hash），
  钩子也不再比对它。原因：用户工作流长期保留未暂存改动，严格 worktree 比对会导致
  标记在本地环境恒不跳过。放宽后信任边界收窄为「验证时 staged == 提交时 staged」。
  代价：若验证后改了未暂存文件但未 stage，标记仍会跳过——属可接受权衡（用户已拍板）。

用法（一步到位：跑 node 全量测试 + 通过后写标记）：
    python scripts/git-hooks/mark_node_verified.py
"""
import glob
import hashlib
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MARK = os.path.join(ROOT, ".git", "node-verified.json")

# node 解释器候选：一律从用户家目录派生（禁写死用户名，违铁律 3.1）。
# 口径与 pre-commit 钩子同源（system node 24 优先、managed 兜底）——同一次提交里两处必须
# 选到同一个解释器，否则「标记」与「门禁复跑」跑在两条 runtime 上。
def _node_candidates() -> list:
    home = os.path.expanduser("~")
    pf = os.environ.get("PROGRAMFILES")
    cands = []
    if pf:
        cands += [os.path.join(pf, "nodejs", "node.exe"), os.path.join(pf, "nodejs", "node")]
    cands += sorted(glob.glob(os.path.join(home, ".nvm/versions/node/v24*/bin/node")), reverse=True)
    cands += [
        os.path.join(home, ".workbuddy/binaries/node/versions/22.22.2-2/bin/node"),
        os.path.join(home, ".workbuddy/binaries/node/versions/22.22.2/bin/node"),
        os.path.join(home, ".workbuddy/binaries/node/versions/22.22.2-2/node.exe"),
        os.path.join(home, ".workbuddy/binaries/node/versions/22.22.2/node.exe"),
        os.path.join(home, ".workbuddy/binaries/node/versions/22.22.2-2/node"),
        os.path.join(home, ".workbuddy/binaries/node/versions/22.22.2/node"),
        "node",
    ]
    return cands


def _node() -> str:
    """逐个候选探测「存在且可执行」者。探测只走 shutil.which + try/except：
    禁 shell 探针——`["command", "-v", x]` 配 shell=True 在 POSIX 下等价 `sh -c command`
    再挂参数，`command` 无参即成功返回 0，于是不存在的候选被判「命中」，紧接的
    `--version` 抛 FileNotFoundError 让整脚本退出（macOS 上恒崩的成因）。"""
    for nc in _node_candidates():
        path = nc if os.path.isfile(nc) else shutil.which(nc)
        if not path:
            continue
        try:
            if subprocess.run([path, "--version"], capture_output=True).returncode == 0:
                return path
        except OSError:
            continue
    return "node"


def _blob_sha(f: str, h: "hashlib._Hash") -> None:
    blob = subprocess.run(
        ["git", "hash-object", os.path.join(ROOT, f)],
        capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if blob.returncode == 0 and blob.stdout.strip():
        h.update(blob.stdout.strip().encode())


def _staged_files() -> list:
    r = subprocess.run(
        ["git", "-c", "core.quotePath=false", "diff", "--cached", "--name-only"],
        capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        return []
    return [l for l in r.stdout.splitlines() if l.strip()]


def dim_hash(files: list) -> str:
    """给定文件列表的内容哈希（按路径排序后拼接 blob）。"""
    h = hashlib.sha256()
    for f in sorted(files):
        _blob_sha(f, h)
    return h.hexdigest()


def _run(cmd, cwd=None) -> int:
    print("[mark-node] 运行: %s" % " ".join(cmd))
    r = subprocess.run(cmd, cwd=cwd or ROOT)
    return r.returncode


def main():
    node = _node()
    staged = _staged_files()

    # 触发维度判定（与 pre-commit 钩子同口径）
    has_cf = False
    has_mp_test = any(f.startswith("tests/miniprogram/") for f in staged)
    #  补：页面源码改动现在会触发该域的小程序业务测试（按域定向回归的「反真空」腿），
    # 故必须纳入 miniprogram 维度的哈希边界——否则改了页面再跑标记，钩子会按旧哈希误跳过。
    has_mp_page = any(f.startswith("miniprogram/pages/") for f in staged)
    # ：admin-web/tests 已归档 docs/archive/admin-web-tests/，不再作为维度
    has_admin_src = any(f.startswith("admin-web/src/") for f in staged)
    has_canon_gen = any(
        f in ("canon.yaml",) or f.startswith("canon.d/")
        or f.startswith("tools/gen_")
        for f in staged)

    dims = {}
    rc = 0

    # —— miniprogram 整批 ——
    if has_mp_test or has_cf or has_mp_page:
        files = [f for f in staged if f.startswith("tests/miniprogram/")
                 or f.startswith("miniprogram/pages/")
                 ]
        dims["miniprogram"] = dim_hash(files)
        rc = _run([node, "--test", "tests/miniprogram/*.test.js"]) or rc
    else:
        dims["miniprogram"] = "__na__"  # 未触发维度标记为空，提交时该维度不强制重跑

    # ：admin-web node:test 维度已随 tests 归档移除（不再跑 unit/security/e2e-relay）

    # —— vitest ——
    if has_admin_src:
        files = [f for f in staged if f.startswith("admin-web/src/")]
        dims["vitest"] = dim_hash(files)
        rc = _run(["npx", "vitest", "run"], cwd=os.path.join(ROOT, "admin-web")) or rc
    else:
        dims["vitest"] = "__na__"

    if rc != 0:
        print("[mark-node] node 测试未通过（exit %d），不写标记" % rc)
        return 1

    if not any(v not in ("__na__",) for v in dims.values()):
        print("[mark-node] 无触发维度，不写标记")
        return 1
    with open(MARK, "w", encoding="utf-8") as f:
        json.dump({"dims": dims, "ts": __import__("time").time()}, f)
    print("[mark-node] node 测试全部通过，已验证标记已写（dims=%s）"
          % {k: (v[:12] if v != "__na__" else v) for k, v in dims.items()})
    return 0


if __name__ == "__main__":
    sys.exit(main())