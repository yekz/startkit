"""收面批①③ 守卫：`scripts/git-lock` safe-commit 的 detached 自动 merge 失败诊断须按实况三分。

为什么必须有：detached HEAD（多会话 worktree 常态）下脚本自持的自动 merge 只能用 git
默认合并消息，而默认消息不带稳定性标记 → 对侧带入受控层/冻结层内容时，合并已完成、
合并提交被 commit-msg 标记闸拦停。旧诊断只有两型（有 unmerged＝冲突 / 无 unmerged＝
merge 没跑、脏工作树挡的），把「标记闸拦停」误报成后者：人照提示去清脏工作树，永远
碰不到真正差的那一步（带 [STABLE-CORE] 的合并提交消息）。本文件锁死三条判据：
① 真冲突仍点名「自动 merge 冲突」并逐个列出 `--diff-filter=U` 的文件；
② 标记闸拦停报「拦停」，且点名进内容里的受控层/冻结层（分层取自沙箱自造的
   canon.d/stability.yaml，经脚本内 stability_common 通道——脚本里不许有分层副本）；
③ 拦停叙述里绝不出现 --no-verify（用 --no-verify 收跳账 = 把欠账推给下一次 merge 的一方）。

夹具姿势：临时仓库 + bare origin + 把 scripts/git-lock、scripts/git-lock.py、
scripts/lib/stability_common.py、tools/canon_schema.py **只读复制**进沙箱（跑的就是真脚本），
钩子全用 stub（禁调真 pre-commit/commit-msg：分钟级且会碰真实仓库）。
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

# 与 tests/test_git_lock.py 同口径：bash 驱动 scripts/git-lock，非 POSIX 平台整支不适用。
pytestmark = pytest.mark.skipif(
    os.name != "posix", reason="POSIX-only：bash 驱动 scripts/git-lock（文件锁与函数导出语义）"
)

REPO_ROOT = Path(__file__).resolve().parent.parent

# 复用既有夹具姿势（同一份「子进程离线环境」清单，副本＝漂移源，故直接 import）
from test_git_lock import _env, _git, _head, _remote_main, _tree  # noqa: E402
from _git_sandbox_util import snapshot  # noqa: E402

# 沙箱自造分层清单：只覆盖 load_stability() 的结构强制（version + 三节 note/values），
# 不镜像真实分层数据——真实清单由仓根 canon.d/stability.yaml 单源持有。
FIXTURE_STABILITY_YAML = """version: 1

frozen:
  note: 沙箱自造冻结层条目（仅供分层通道测试）
  values:
    - app/core.ts

controlled:
  note: 沙箱自造受控层目录（仅供分层通道测试）
  values:
    - scripts/git-hooks/

volatile_skip_dirs:
  note: 沙箱无跳过目录
  values:
    - tmp-skip/
"""

# commit-msg 标记闸的沙箱复刻：进 index 的受控层文件存在而消息缺 [STABLE-CORE] → 拒。
# 真实闸（scripts/check_stability_change.py --mode=commitmsg）判定同一件事，此处只取最小可
# 观测形态，禁在测试里调真闸（真闸要读 canon.d 与 tools/canon_schema，且会指向真实仓库）。
COMMIT_MSG_STUB = """#!/usr/bin/env bash
set -euo pipefail
msg="$(cat "${1:?}")"
if git -c core.quotePath=false diff --cached --name-only | grep -q '^scripts/git-hooks/'; then
  case "$msg" in
    *"[STABLE-CORE]"*) exit 0 ;;
    *) echo "[commit-msg-stub] 受控层改动缺 [STABLE-CORE]，提交已阻止" >&2; exit 1 ;;
  esac
fi
exit 0
"""


def _copy_into(repo: Path, rel: str) -> None:
    dst = repo / rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(str(REPO_ROOT / rel), str(dst))


def _build_stall_sandbox(base: Path) -> tuple[Path, Path]:
    """从零构建沙箱：可控层文件已入库、origin 就绪、钩子＝pre-commit 放行 + commit-msg 标记闸。
    落点由 `base` 给定（session 模板与逐例快照共用同一份构建）。"""
    origin = base / "origin.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(origin)], check=True,
                   capture_output=True, env=_env())
    repo = base / "repo"
    repo.mkdir()
    _git(["init", "-b", "main", str(repo)], repo)
    _git(["config", "user.email", "t@example.com"], repo)
    _git(["config", "user.name", "T"], repo)
    _git(["config", "commit.gpgsign", "false"], repo)

    # 跑真脚本：git-lock 及其分层通道依赖全部复制进沙箱（SCRIPT_DIR/lib 与 ROOT 都落在沙箱内）
    for rel in ("scripts/git-lock", "scripts/git-lock.py",
                "scripts/lib/stability_common.py", "tools/canon_schema.py"):
        _copy_into(repo, rel)
    (repo / "canon.d").mkdir(parents=True, exist_ok=True)
    (repo / "canon.d" / "stability.yaml").write_text(FIXTURE_STABILITY_YAML, encoding="utf-8")

    (repo / "README.md").write_text("seed\n", encoding="utf-8")
    hooks_dir = repo / "scripts" / "git-hooks"
    hooks_dir.mkdir(parents=True, exist_ok=True)
    # 受控层路径载体：内容不参与执行（钩子取 .git/hooks/pre-commit，先于仓库内源码候选）
    (hooks_dir / "pre-commit").write_text("# 沙箱受控层文件（非钩子执行体）\n", encoding="utf-8")
    _git(["add", "-A"], repo)
    _git(["commit", "-m", "seed: git-lock 沙箱"], repo)
    _git(["remote", "add", "origin", str(origin)], repo)
    _git(["push", "-u", "origin", "main"], repo)

    hooks = repo / ".git" / "hooks"
    (hooks / "pre-commit").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    os.chmod(hooks / "pre-commit", 0o755)
    (hooks / "commit-msg").write_text(COMMIT_MSG_STUB, encoding="utf-8")
    os.chmod(hooks / "commit-msg", 0o755)
    return repo, origin


@pytest.fixture(scope="session")
def _stall_template(tmp_path_factory) -> Path:
    """session 级模板：真脚本复制 ＋ seed 提交 ＋ remote/push 只做一次（第六效率批）。"""
    root = tmp_path_factory.mktemp("merge-diag-template")
    _build_stall_sandbox(root)
    return root


@pytest.fixture()
def stall_repo(_stall_template, tmp_path):
    """逐例＝模板整份快照（形态不变：一例一套，锁随 `.git` 走故互不互踩）。

    加速器与等价性证明见 `tests/_git_sandbox_util.py` 与
    `tests/test_git_lock.py::test_snapshot_sandbox_is_git_state_identical_to_scratch_build`
    ——本文件的沙箱只是多塞了真脚本与 commit-msg 闸，快照机制同一份。
    """
    return snapshot(_stall_template, tmp_path)


def _peer_pushes(repo: Path, origin: Path, extra: bool = True) -> None:
    """对端 clone 后改受控层文件（可选再加一个冻结层新文件）并推 origin/main 造 behind。"""
    other = origin.parent / "peer"
    _git(["clone", str(origin), str(other)], origin.parent)
    _git(["config", "user.email", "o@example.com"], other)
    _git(["config", "user.name", "O"], other)
    (other / "scripts" / "git-hooks" / "pre-commit").write_text("peer 改受控层\n", encoding="utf-8")
    if extra:
        (other / "app").mkdir(parents=True, exist_ok=True)
        (other / "app" / "core.ts").write_text("export const x = 1;\n", encoding="utf-8")
    _git(["add", "-A"], other)
    _git(["commit", "-m", "peer: 动受控层（外加冻结层）"], other)
    _git(["push", "origin", "main"], other)


def _run_lock(repo: Path, *args: str):
    return subprocess.run(
        ["bash", str(repo / "scripts" / "git-lock"), *args],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8",
        timeout=180, env=_env(),
    )


def _drive_to_stall(repo: Path, origin: Path) -> str:
    """本地提交 mine.txt → 落后对侧 → 自动 merge 被标记闸拦停，返回合并前 HEAD。"""
    _peer_pushes(repo, origin)
    _git(["checkout", "--detach"], repo)
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    r = _run_lock(repo, "safe-commit", "--files", "mine.txt", "--message", "feat: 本地新增")
    out = r.stdout + r.stderr
    assert r.returncode != 0, f"标记闸拦停却静默成功：{out}"
    return out


def test_marker_gate_stall_is_not_reported_as_conflict(stall_repo):
    """③ 主判据：无 unmerged 条目且 MERGE_HEAD 仍在＝标记闸拦停，不得报冲突、
    也不得报成「merge 没跑／工作树脏」，并须点名闸看到的受控层/冻结层文件。"""
    repo, origin = stall_repo
    out = _drive_to_stall(repo, origin)

    assert "自动 merge 冲突" not in out, f"标记闸拦停被误报成冲突：{out}"
    assert "标记闸拦停" in out, f"须二值化报成标记闸拦停：{out}"
    assert "非冲突" in out, f"拦停叙述须明确非冲突：{out}"
    assert "[受控层] scripts/git-hooks/pre-commit" in out, f"须点名受控层进内容（整行含标记要求）：{out}"
    assert "[冻结层] app/core.ts" in out, f"须点名冻结层进内容（整行含标记要求）：{out}"
    assert "[STABLE-CORE]" in out, f"须给出受控层所需标记：{out}"
    assert "[FROZEN-APPROVED" in out, f"须给出冻结层所需标记：{out}"
    # 实况核验：合并已完成（MERGE_HEAD 在）、合并提交未建、未推送
    assert (repo / ".git" / "MERGE_HEAD").exists(), f"拦停后须留在合并进行中态：{out}"
    assert _git(["ls-files", "-u"], repo).stdout.strip() == "", "标记闸拦停不是内容冲突，索引不得有 unmerged"
    assert _head(repo) != _remote_main(origin), "未收口禁推送"


def test_stall_guidance_never_offers_no_verify(stall_repo):
    """③ 的收口方向：差一条带标记的合并提交消息，脚本不得劝人 --no-verify 绕过标记闸
    （绕过即把跳账欠账推给下一次 merge 的一方——待办 ④ 的事后审计正是为此而设）。"""
    repo, origin = stall_repo
    out = _drive_to_stall(repo, origin)

    lock_lines = [ln for ln in out.splitlines() if "[git-lock safe-commit]" in ln]
    assert "--no-verify" not in "\n".join(lock_lines), f"拦停处置里出现绕过建议：{lock_lines}"
    assert "git commit -F" in out, f"须给出带标记消息的续跑姿势：{out}"


def test_stall_closure_completes_merge_and_pushes(stall_repo):
    """拦停叙述给的收口路径必须真能走通：带 [STABLE-CORE] 的消息文件 + `with` 子命令
    （自持锁窗完成合并提交）→ 合并提交两父、对侧内容与本地改动俱在、推送成功。"""
    repo, origin = stall_repo
    out = _drive_to_stall(repo, origin)
    assert "标记闸拦停" in out, out

    msg = origin.parent / "merge-msg.txt"
    msg.write_text("merge: 收对侧受控层改动 [STABLE-CORE] [FROZEN-APPROVED:沙箱守卫实测]\n",
                   encoding="utf-8")
    r = _run_lock(repo, "with", "--", "git", "commit", "-F", str(msg))
    out2 = r.stdout + r.stderr
    assert r.returncode == 0, f"按提示收口仍失败：{out2}"
    assert not (repo / ".git" / "MERGE_HEAD").exists(), f"合并提交未建成：{out2}"
    assert len(_git(["rev-list", "--parents", "-n", "1", "HEAD"], repo).stdout.split()) == 3, \
        f"收口提交须是两父合并：{out2}"
    tree = _tree(repo)
    assert {"mine.txt", "app/core.ts", "README.md"} <= tree, f"合并后树缺件：{tree}"
    assert "peer 改受控层" in (repo / "scripts" / "git-hooks" / "pre-commit").read_text(encoding="utf-8")

    r3 = _run_lock(repo, "with", "--", "git", "push", "origin", "HEAD:refs/heads/main")
    assert r3.returncode == 0, r3.stdout + r3.stderr
    assert _head(repo) == _remote_main(origin), "收口后推送须把本地与对侧一并落地"


def test_true_conflict_still_reported_as_conflict(stall_repo):
    """同一沙箱反向对照：两侧改 README.md 同一行 → 索引真有 unmerged 条目，
    必须照旧报「自动 merge 冲突」并列出冲突文件，且不得混进拦停叙述。"""
    repo, origin = stall_repo
    _peer_pushes(repo, origin, extra=False)
    other = origin.parent / "peer"
    (other / "README.md").write_text("peer 改同一行\n", encoding="utf-8")
    _git(["add", "README.md"], other)
    _git(["commit", "-m", "peer: 与本地同行冲突"], other)
    _git(["push", "origin", "main"], other)

    _git(["checkout", "--detach"], repo)
    (repo / "README.md").write_text("mine 改同一行\n", encoding="utf-8")
    r = _run_lock(repo, "safe-commit", "--files", "README.md", "--message", "feat: 本地改 README")
    out = r.stdout + r.stderr
    assert r.returncode != 0, f"真冲突竟静默通过：{out}"
    assert "自动 merge 冲突" in out and "真冲突" in out, f"真冲突须点名：{out}"
    assert "冲突文件 README.md" in out, f"须逐个列出 --diff-filter=U 的冲突文件：{out}"
    assert "标记闸拦停" not in out, f"真冲突不得混入拦停叙述：{out}"
    assert _head(repo) != _remote_main(origin), "冲突未收口禁推送"


def test_unavailable_layer_manifest_degrades_without_false_claim(stall_repo):
    """分层清单不可用（本例删掉 canon.d/stability.yaml）：仍须正确报「标记闸拦停」，
    并显式承认进内容未能点名——绝不因清单读不到就宣称不含受控层，也不改退出码语义。"""
    repo, origin = stall_repo
    os.remove(repo / "canon.d" / "stability.yaml")
    out = _drive_to_stall(repo, origin)

    assert "标记闸拦停" in out, f"清单缺失时诊断退化成误报：{out}"
    assert "自动 merge 冲突" not in out, out
    assert "分层清单不可用" in out, f"须显式承认未能点名：{out}"
