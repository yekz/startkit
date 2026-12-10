"""scripts/git-lock 提交链行为守卫（批次甲，2026-09-22）。

为什么必须有：本文件是 `scripts/git-lock` 的**第一份**测试——此前该脚本零覆盖。
它的两条核心假设（「共享 index 里只有我的文件」「HEAD 恒在某分支上」）与本仓事实
（多会话共享工作区 + 会话跑在 detached worktree）相反，两处都靠人手工绕行；
绕行忘做一次就是静默卷入他人工作，或「已 commit 但未 push」的半成功。

夹具姿势：`tmp_path` 起独立 git 仓库 + 一个 bare origin，钩子用 stub
（禁调真 pre-commit——本仓门禁在子进程里跑分钟级）。锁落点由
`git-lock.py::_git_common_dir()` 按**子进程 cwd** 解析，故每个 fixture 自带一把锁，
不与真实仓库互踩。仓库本体自 2026-10-11 第六效率批起为「session 模板 ＋ 逐例快照」
（形态仍是一例一套，构建次数从 19 次降到 1 次；等价性对拍见
`test_snapshot_sandbox_is_git_state_identical_to_scratch_build`）。

2026-10-03 遗项④ 同批并入（孤儿锁的两半防线）：前一程被 kill 或 `set -e` 中途失败会把锁
留在原地（owner token 是已死的 `$$`，没人能 release），而默认 `--ttl` 与 `--block` 同为 60s
让下一程「等满预算 → 那一刻恰好还没判死 → 按他人持有报错」每程重演，报错还指向不存在的持有者。
防线两半：`git-lock.py`（判死时刻落在预算内才把预算加长 ≤0.5s，按既有 TTL 语义抢占；活锁不加长）
＋ `git-lock`（EXIT/INT/TERM trap 自清自己那枚锁）。两半各钉确定性用例，不依赖真实并发。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from _git_sandbox_util import snapshot

# scripts/git-lock 是 bash 脚本，本套件经 `subprocess.run(["bash", <path>, ...])` 驱动它。
# Windows 下 Git Bash 不解析反斜杠的 Windows 绝对路径（`bash E:\...\git-lock` → `E:projects...`
# No such file），且脚本依赖 export -f / POSIX 文件锁 / 进程语义——整支非 POSIX 平台不适用。
# 真实门禁在 macOS/Linux CI 覆盖；Windows 本地开发经 git-lock 实跑不受此守卫约束（守卫测的是脚本行为契约）。
pytestmark = pytest.mark.skipif(
    os.name != "posix", reason="POSIX-only：bash 驱动 scripts/git-lock（路径与 export -f / 文件锁语义）"
)

REPO_ROOT = Path(__file__).resolve().parent.parent
GIT_LOCK = REPO_ROOT / "scripts" / "git-lock"

# 子进程环境必须「离线」：本套件会在 pre-commit 门禁内被调用，那时父进程已注入
# GIT_INDEX_FILE / GIT_DIR 等钩子变量（会把沙箱仓库指回真实 index），并且 safe-commit
# 的拦截器以 `export -f git` 落进环境（BASH_FUNC_git%%）——子 bash 重新解析后
# `git` 变成自引用函数，真身 `_REAL_GIT` 丢失 → 无限递归直接 SIGSEGV（exit 139）。
_DROP_ENV_PREFIX = ("BASH_FUNC_", "GIT_LOCK_")
_DROP_ENV_EXACT = {
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX",
    "GIT_STASH", "GIT_REDIRECTED_WORKING_DIR", "GIT_CONFIG_PARAMETERS",
    "GIT_EDITOR", "GIT_SEQUENCE_EDITOR", "_INTERCEPT_FILE", "GIT_INDEX_VERSION",
}


def _env() -> dict:
    return {
        k: v for k, v in os.environ.items()
        if k not in _DROP_ENV_EXACT and not k.startswith(_DROP_ENV_PREFIX)
    }


def _git(args, cwd, check=True):
    return subprocess.run(
        ["git", *args], cwd=str(cwd), check=check,
        capture_output=True, text=True, encoding="utf-8", env=_env(),
    )


def _head(repo: Path) -> str:
    return _git(["rev-parse", "HEAD"], repo).stdout.strip()


def _name_status(repo: Path, rev: str = "HEAD"):
    """commit 明细，禁用 rename 检测（R 会把两条路径折成一条，正是要测的坑）。"""
    out = _git(["show", "--name-status", "--no-renames", "--pretty=format:", rev], repo).stdout
    acc: dict[str, set[str]] = {}
    for line in out.splitlines():
        line = line.strip()
        if not line:
            continue
        state, _, path = line.partition("\t")
        acc.setdefault(state[0], set()).add(path.strip())
    return acc


def _tree(repo: Path, rev: str = "HEAD"):
    return set(_git(["ls-tree", "-r", "--name-only", rev], repo).stdout.splitlines())


def _staged(repo: Path, name: str) -> bool:
    """name 是否处于**已暂存新增**态（porcelain 第一列 A/D）。"""
    for line in _git(["status", "--porcelain"], repo).stdout.splitlines():
        if line[3:] == name and line[0] in "AD":
            return True
    return False


def _build_sandbox(base: Path) -> tuple[Path, Path]:
    """从零构建一套沙箱：bare origin + 主仓 + 3 条 config + seed 提交 + remote/push -u + no-op 钩子。

    落点由 `base` 给定——session 模板、逐例快照、以及两者的对拍用例都走这同一份构建
    （夹具形态禁有第二份副本，副本＝漂移源）。
    """
    origin = base / "origin.git"
    subprocess.run(["git", "init", "--bare", str(origin)], check=True,
                   capture_output=True, env=_env())
    repo = base / "repo"
    repo.mkdir()
    _git(["init", "-b", "main", str(repo)], repo)
    _git(["config", "user.email", "t@example.com"], repo)
    _git(["config", "user.name", "T"], repo)
    _git(["config", "commit.gpgsign", "false"], repo)
    (repo / "README.md").write_text("seed\n", encoding="utf-8")
    _git(["add", "README.md"], repo)
    _git(["commit", "-m", "seed"], repo)
    _git(["remote", "add", "origin", str(origin)], repo)
    _git(["push", "-u", "origin", "main"], repo)

    hooks = repo / ".git" / "hooks"
    hooks.mkdir(parents=True, exist_ok=True)
    (hooks / "pre-commit").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    os.chmod(hooks / "pre-commit", 0o755)
    return repo, origin


@pytest.fixture(scope="session")
def _sandbox_template(tmp_path_factory) -> Path:
    """session 级模板根目录：整套「init×2 ＋ config×3 ＋ seed 提交 ＋ remote ＋ push」只做一次。"""
    root = tmp_path_factory.mktemp("git-lock-sandbox-template")
    _build_sandbox(root)
    return root


@pytest.fixture()
def sandbox(_sandbox_template, tmp_path):
    """独立仓库 + bare origin + no-op pre-commit stub（逐例＝session 模板的整份快照）。

    2026-10-11 效率批（第六批）：原实现每例从零 `git init … git push`（~10 次 git 子进程），
    本批现查 setup 段 0.15–0.20s／例、本文件 19 例合计 **3.2s of 13.1s**（全仓单跑榜首）。
    现改为把模板整份内容复制进本例 `tmp_path` 并改写 `.git/config` 里的 remote url，
    手法／为何禁硬链接／等价性对拍见 `tests/_git_sandbox_util.py`；
    状态等价由 `test_snapshot_sandbox_is_git_state_identical_to_scratch_build` 钉死。
    """
    return snapshot(_sandbox_template, tmp_path)


def _set_hook(repo: Path, body: str) -> None:
    (repo / ".git" / "hooks" / "pre-commit").write_text(
        f"#!/usr/bin/env bash\n{body}\n", encoding="utf-8"
    )


def _safe_commit_files(repo: Path, files_file: Path, message: str = "feat: t"):
    return subprocess.run(
        ["bash", str(GIT_LOCK), "safe-commit", "--files-file", str(files_file),
         "--message", message],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8",
        timeout=180, env=_env(),
    )


def _safe_commit(repo: Path, files: str, message: str = "feat: t", env=None):
    return subprocess.run(
        ["bash", str(GIT_LOCK), "safe-commit", "--files", files, "--message", message],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8",
        timeout=180, env=env or _env(),
    )


def _remote_main(origin: Path) -> str:
    return _git(["rev-parse", "refs/heads/main"], origin).stdout.strip()


# ---------- 夹具加速器自证：模板快照 ≡ 从零构建 ----------

def _state_probe(repo: Path, base: Path) -> list[str]:
    """沙箱的 git 可见状态，取「与落点无关」的形态量：绝对路径一律涂成 `<ROOT>`，
    提交 sha 一律不进对拍（时间戳决定，天生不等），但 HEAD sha 必须等于自己 origin/main 的 sha
    （内部一致性单独一条断言，见用例末）。"""
    lines: list[str] = []

    def cap(*args: str) -> None:
        lines.append(f"{' '.join(args)} => " + _git(list(args), repo).stdout.strip())

    cap("symbolic-ref", "HEAD")
    cap("status", "--porcelain")
    # 只取提交形态量（消息/作者），禁取 %ad/%ae 时间戳与 sha：那两项由构建时刻决定，天生不等
    cap("log", "--format=%s|%an")
    cap("rev-list", "--count", "HEAD")
    cap("ls-tree", "-r", "--name-only", "HEAD")
    cap("ls-files", "--stage")
    cap("remote", "-v")
    cap("config", "--local", "--list")
    # show-ref 输出带 sha → 只取「ref 名 ＋ 对象类型」这一确定性形态
    cap("for-each-ref", "--format=%(refname) %(objecttype)")

    for rel in ("refs/remotes/origin/main", "refs/heads/main"):
        lines.append(f"show-ref {rel} => " + str(
            subprocess.run(["git", "show-ref", "--verify", "--quiet", rel], cwd=str(repo),
                           env=_env()).returncode))
    hook = repo / ".git" / "hooks" / "pre-commit"
    lines.append("hook => " + hook.read_text(encoding="utf-8"))
    lines.append("hook_mode => " + oct(hook.stat().st_mode & 0o777))
    lines.append("seed_content => " + (repo / "README.md").read_text(encoding="utf-8"))
    return [ln.replace(str(base), "<ROOT>") for ln in lines]


def test_snapshot_sandbox_is_git_state_identical_to_scratch_build(tmp_path, _sandbox_template):
    """本批加速器的**等价性证明**：同一份 `_build_sandbox` 逻辑，从零建 vs 模板快照，
    git 可见状态（分支／脏度／提交形态／树内容／索引阶段表／remote／local config／show-ref／
    钩子件内容与权限／seed 正文）逐行相同；且两侧都满足 HEAD == 自己的 origin/main。
    任何一行漂移＝快照改变了沙箱语义，必须停用加速器而不是改判据。"""
    scratch_root = tmp_path / "scratch"
    snap_root = tmp_path / "snap"
    scratch_root.mkdir()
    s_repo, s_origin = _build_sandbox(scratch_root)
    k_repo, k_origin = snapshot(_sandbox_template, snap_root)

    # 两侧各按**自己的落点**涂成 <ROOT>：从零侧 url 指向 scratch_root，快照侧 url 已改写到 snap_root
    assert _state_probe(s_repo, scratch_root) == _state_probe(k_repo, snap_root), (
        "模板快照与从零构建的沙箱状态不同——逐行 diff 见上；夹具语义已被加速器改变")
    # 两侧都必须「本地 == 已推送」，否则 remote url 改写没生效（快照会打到别人的 origin 上）
    assert _head(s_repo) == _remote_main(s_origin), "从零侧 HEAD≠origin/main（夹具本体坏了）"
    assert _head(k_repo) == _remote_main(k_origin), "快照侧 HEAD≠origin/main（url 改写失效＝串味）"
    # 且快照的 origin 必须是本次落点那枚，不是模板那枚
    assert k_origin != _sandbox_template / "origin.git"
    assert _git(["config", "--get", "remote.origin.url"], k_repo).stdout.strip() == str(k_origin), (
        "remote url 未改写到新落点")
    # 残留扫描：`.git` 下（对象库除外）任何文件都不许还指着模板落点——那等于本例把提交推到模板 origin
    tpl = str(_sandbox_template).encode()
    residue = []
    for p in (k_repo / ".git").rglob("*"):
        if not p.is_file() or "objects" in p.parts:
            continue
        if tpl in p.read_bytes():
            residue.append(p.relative_to(k_repo).as_posix())
    assert not residue, f"快照内残留指向模板落点的引用（跨用例串味）：{residue}"


# ---------- 基线两例：夹具可用 + 禁被新 fail-closed 误伤 ----------

def test_baseline_declared_files_committed_and_pushed(sandbox):
    repo, origin = sandbox
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    r = _safe_commit(repo, "mine.txt")
    out = r.stdout + r.stderr
    assert r.returncode == 0, out
    assert "mine.txt" in _name_status(repo).get("A", set()), out
    assert _head(repo) == _remote_main(origin), "commit 未推送即等于没交付"


def test_precommit_generated_file_still_committed(sandbox):
    """防过度收紧：门禁自己 `git add` 的生成文件必须照旧入库（它属生成物，不属对端 WIP）。

    2026-11-04：门禁默认停用，本例显式开 GIT_LOCK_WITH_GATE=1 验证保留的历史契约。
    """
    repo, _origin = sandbox
    _set_hook(repo, "echo g > gen.txt\n git add gen.txt")
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    r = _safe_commit(repo, "mine.txt", env={**_env(), "GIT_LOCK_WITH_GATE": "1"})
    out = r.stdout + r.stderr
    assert r.returncode == 0, out
    assert "gen.txt" in _name_status(repo).get("A", set()), out


# ---------- 甲①：非本次声明的已 staged 路径必须被拒 ----------

def test_foreign_staged_path_is_refused(sandbox):
    """红在 `_ORIG_FILES` 取的是整个暂存区（git-lock:171）：对端 staged 的 peer.txt
    现被静默提交进我的 message 下。须改为 fail-closed。"""
    repo, _origin = sandbox
    before = _head(repo)
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    (repo / "peer.txt").write_text("别人半成品\n", encoding="utf-8")
    _git(["add", "peer.txt"], repo)

    r = _safe_commit(repo, "mine.txt")
    out = r.stdout + r.stderr
    assert r.returncode != 0, f"非本次声明的 staged 文件被静默卷入：{out}"
    assert "peer.txt" in out, f"报错须点名卷入者，否则无从排查：{out}"
    assert _head(repo) == before, "拒绝即不得建 commit"
    assert _staged(repo, "peer.txt"), "停手须保留现场：对端 staged 态不得被动"


# ---------- 甲②：detached HEAD 须自动 merge + push，禁半成功 ----------

def test_detached_head_advances_origin_main(sandbox):
    """本会话实测复现 2 次：detached 下 `git pull`（git-lock:341）恒失败 →
    只打印「已 commit 但未 push」就退出，push 仍需人手工三步。"""
    repo, origin = sandbox
    _git(["checkout", "--detach"], repo)
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")

    r = _safe_commit(repo, "mine.txt")
    out = r.stdout + r.stderr
    assert r.returncode == 0, f"detached 下提交链半成功：{out}"
    assert _head(repo) == _remote_main(origin), f"detached 须直推 origin/main：{out}"


def test_detached_head_merges_ahead_origin(sandbox):
    """对端先推一笔 → 我 behind：detached 无 upstream，pull 更不可能；
    须 fetch + merge 再推，且把对端那笔留在历史里。"""
    repo, origin = sandbox
    other = origin.parent / "other"
    _git(["clone", str(origin), str(other)], origin.parent)
    _git(["config", "user.email", "o@example.com"], other)
    _git(["config", "user.name", "O"], other)
    (other / "peer.txt").write_text("对端\n", encoding="utf-8")
    _git(["add", "peer.txt"], other)
    _git(["commit", "-m", "peer"], other)
    _git(["push", "origin", "main"], other)

    _git(["checkout", "--detach"], repo)
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    r = _safe_commit(repo, "mine.txt")
    out = r.stdout + r.stderr
    assert r.returncode == 0, f"behind 时须先 merge 再推：{out}"
    assert "peer.txt" in _tree(repo), out
    assert _head(repo) == _remote_main(origin), out


# ---------- 甲③：rename 源不得从提交里丢失 ----------

def test_rename_source_and_target_both_land(sandbox):
    """`--name-only` 默认开 rename 检测（git-lock:171）只吐新路径，Phase 2
    `git reset HEAD`（:310）后旧路径的删除态再也恢复不出来 → 提交静默变成「只加了新文件」。"""
    repo, _origin = sandbox
    (repo / "old.txt").write_text("v1\n", encoding="utf-8")
    _git(["add", "old.txt"], repo)
    _git(["commit", "-m", "add old"], repo)
    _git(["mv", "old.txt", "new.txt"], repo)

    r = _safe_commit(repo, "old.txt new.txt")
    out = r.stdout + r.stderr
    assert r.returncode == 0, out
    ns = _name_status(repo)
    assert "new.txt" in ns.get("A", set()), f"rename 目标未入库：{ns}"
    assert "old.txt" in ns.get("D", set()), f"rename 源未随提交删除：{ns}"
    assert "old.txt" not in _tree(repo), "HEAD 树里仍留着 rename 源"
    assert _git(["status", "--porcelain"], repo).stdout.strip() == "", "停手后工作区须干净"


def test_rename_source_must_be_declared(sandbox):
    """契约②的代价面：`git mv` 之后**只声明目标路径**必须被拒（源路径的删除态属另一条
    改动，禁替调用方决定它进不进本次提交）。报错须点出源路径，人才知道要补声明。"""
    repo, _origin = sandbox
    (repo / "old.txt").write_text("v1\n", encoding="utf-8")
    _git(["add", "old.txt"], repo)
    _git(["commit", "-m", "add old"], repo)
    _git(["mv", "old.txt", "new.txt"], repo)

    r = _safe_commit(repo, "new.txt")
    out = r.stdout + r.stderr
    assert r.returncode != 0, f"只声明目标就把 rename 静默做成「只加新文件」：{out}"
    assert "old.txt" in out, f"须点出未声明的 rename 源：{out}"


def test_gitignored_tracked_deletion_lands(sandbox):
    """批次甲③ 第二半（待办 2026-09-20 P3 行的另一半）：**gitignored 目录内已跟踪文件**
    被删——`git add -A -- <path>` 会被 ignore 规则挡下（须 `-f`，但 -f 又会把别的被忽略
    产物一并拉进来），旧版当场 add 失败却不退出 → 删除静默丢失。正确姿势 = `git rm --cached`
    （不受 ignore 规则约束、且不碰工作树）。"""
    repo, _origin = sandbox
    (repo / "gen").mkdir()
    (repo / "gen" / "artifact.txt").write_text("1\n", encoding="utf-8")
    _git(["add", "-f", "gen/artifact.txt"], repo)
    (repo / ".gitignore").write_text("gen/\n", encoding="utf-8")
    _git(["add", ".gitignore"], repo)
    _git(["commit", "-m", "track file under an ignored dir"], repo)
    os.remove(repo / "gen" / "artifact.txt")

    r = _safe_commit(repo, "gen/artifact.txt")
    out = r.stdout + r.stderr
    assert r.returncode == 0, f"被 ignore 规则挡下即整批失败：{out}"
    assert "gen/artifact.txt" in _name_status(repo).get("D", set()), f"删除未入提交：{out}"
    assert "gen/artifact.txt" not in _tree(repo), out
    assert _git(["status", "--porcelain"], repo).stdout.strip() == "", out


# ---------- 甲④：Phase 2 reset 前 index 被第三方改过必须停手 ----------

def test_index_change_during_gate_stops_before_reset(sandbox):
    """无锁门禁期间第三方改 index：现行为＝Phase 2 的 `git reset HEAD` 把对端 staged 态
    打回工作区（对端自己也无法原样恢复）。用 `update-index` 模拟「不经 git add 包装的
    index 变更」，以区别上例的生成文件路径。

    2026-11-04：门禁默认停用，本例显式开 GIT_LOCK_WITH_GATE=1 验证保留的历史契约。
    """
    repo, _origin = sandbox
    before = _head(repo)
    _set_hook(
        repo,
        "echo p > peer2.txt\n git add peer2.txt\n"
        "echo q > peer3.txt\n git update-index --add peer3.txt",
    )
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")

    r = _safe_commit(repo, "mine.txt", env={**_env(), "GIT_LOCK_WITH_GATE": "1"})
    out = r.stdout + r.stderr
    assert r.returncode != 0, f"index 被第三方改动后仍继续 reset+提交：{out}"
    assert "peer3.txt" in out, f"报错须点出串扰者：{out}"
    assert _head(repo) == before, "停手即不得建 commit"
    assert _staged(repo, "peer3.txt"), "对端 staged 态须留在原处（不得被 reset 打回）"


# ---------- 甲⑤：Phase 2 的路径切分须与 Phase 1 同一条 NUL 通道 ----------

def test_path_with_space_survives_phase2(sandbox):
    """清单若在某一段退化成「空格拼接串 + read -r -a」，含空格路径就被重新
    切成两个 pathspec（Bug 7 的 NUL 通道必须 Phase 1 与 Phase 2 两侧都走）。
    入参走 `--files-file`（一行一路径，本就是这个场景的正规入口；`--files` 是空格
    拼接串，语义上无法承载带空格路径）。"""
    repo, _origin = sandbox
    (repo / "note one.txt").write_text("1\n", encoding="utf-8")
    manifest = repo.parent / "manifest.txt"
    manifest.write_text("note one.txt\n", encoding="utf-8")
    r = _safe_commit_files(repo, manifest)
    out = r.stdout + r.stderr
    assert r.returncode == 0, f"含空格路径在 Phase 2 被切碎：{out}"
    assert "note one.txt" in _tree(repo), out
    assert _git(["status", "--porcelain"], repo).stdout.strip() == "", out


# ---------- 批L·T17②：detached 自动 merge 失败须按实况分型，禁一律报「冲突」 ----------

def _peer_pushes(repo: Path, origin: Path, name: str, content: str) -> None:
    """对端 clone 一份、改 name 为 content 后推 origin/main（造 behind）。"""
    other = origin.parent / f"peer-{name}"
    _git(["clone", str(origin), str(other)], origin.parent)
    _git(["config", "user.email", "o@example.com"], other)
    _git(["config", "user.name", "O"], other)
    (other / name).write_text(content, encoding="utf-8")
    _git(["add", name], other)
    _git(["commit", "-m", f"peer {name}"], other)
    _git(["push", "origin", "main"], other)


def test_detached_merge_conflict_reports_conflict(sandbox):
    """真冲突（两侧改同一行）→ 必须点名「冲突」，且不得推送。"""
    repo, origin = sandbox
    _peer_pushes(repo, origin, "README.md", "peer\n")
    _git(["checkout", "--detach"], repo)
    (repo / "README.md").write_text("mine\n", encoding="utf-8")

    r = _safe_commit(repo, "README.md")
    out = r.stdout + r.stderr
    assert r.returncode != 0, f"真冲突竟静默通过：{out}"
    assert "自动 merge 冲突" in out, f"真冲突须点名冲突：{out}"
    assert _head(repo) != _remote_main(origin), "冲突未收口时禁推送"


def test_detached_merge_blocked_by_dirty_worktree_is_not_a_conflict(sandbox):
    """对端改的那文件在我工作树里是**未提交改动**（本仓 worktree 常驻脏）→ git 在
    真正合并前就拒绝（`local changes … would be overwritten by merge`），索引里没有
    任何 unmerged 条目。原实现只看退出码就报「自动 merge 冲突（…）须手工收口」，
    把人送去解一个根本不存在的冲突（2026-09-27 实测被这条误报文带偏一次）。"""
    repo, origin = sandbox
    _peer_pushes(repo, origin, "README.md", "peer\n")
    _git(["checkout", "--detach"], repo)
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    (repo / "README.md").write_text("本地未提交的脏改动\n", encoding="utf-8")

    r = _safe_commit(repo, "mine.txt")
    out = r.stdout + r.stderr
    assert r.returncode != 0, "merge 被脏工作树挡住，本就不该静默成功"
    assert "自动 merge 冲突" not in out, f"无 unmerged 条目却报冲突：{out}"
    assert "非冲突" in out, f"须报成『非冲突性 merge 失败』：{out}"
    assert _staged(repo, "mine.txt") or "mine.txt" in _tree(repo), "commit 应已建（失败在推送腿）"


# ---------- 批L·T17③：长 message 须经文件通道，禁把正文当命令行参数 ----------

def test_message_file_carries_multiline_backtick_body(sandbox):
    """治理批的 message 动辄数十行、满篇反引号与 `|`。`--message "$MSG"` 走
    `git commit -m` 时， shell 侧一旦有二次插值就把反引号当命令替换执行（本仓
    message 里 `git status` 这类字面会被**静默执行并吞掉**）。--message-file 直接把
    文件喂给 `git commit -F`，正文原样落库。"""
    repo, _origin = sandbox
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    msg = repo.parent / "msg.txt"
    msg.write_text(
        "feat: 标题\n\n正文带 `git rev-parse --show-toplevel` 反引号与 | 竖线\n第二行\n",
        encoding="utf-8",
    )
    r = subprocess.run(
        ["bash", str(GIT_LOCK), "safe-commit", "--files", "mine.txt",
         "--message-file", str(msg)],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8",
        timeout=180, env=_env(),
    )
    out = r.stdout + r.stderr
    assert r.returncode == 0, f"--message-file 未生效：{out}"
    got = _git(["log", "-1", "--pretty=%B"], repo).stdout
    assert "正文带 `git rev-parse --show-toplevel` 反引号与 | 竖线" in got, got
    assert got.startswith("feat: 标题"), got


def test_message_and_message_file_are_mutually_exclusive(sandbox):
    repo, _origin = sandbox
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    msg = repo.parent / "msg2.txt"
    msg.write_text("feat: b\n", encoding="utf-8")
    r = subprocess.run(
        ["bash", str(GIT_LOCK), "safe-commit", "--files", "mine.txt",
         "--message", "inline", "--message-file", str(msg)],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8",
        timeout=180, env=_env(),
    )
    out = r.stdout + r.stderr
    assert r.returncode != 0, "两者同时给必须停手（歧义优先报错）"
    assert "二选一" in out, out
    assert _git(["status", "--porcelain"], repo).stdout.strip() != "", "报错须发生在建 commit 之前"


# ---------- 嵌套调用：外层已 export -f git 时不得把函数当真实 git ----------


def test_nested_run_under_inherited_git_function_survives(sandbox):
    """真实场景 = 本套件跑在 pre-commit 门禁内：外层 safe-commit 为拦截 `git add`
    而 `export -f git`，子进程环境因此带着一个名为 `git` 的函数。脚本若用
    `command -v git` 取真身，拿回的是**函数自身** → 拦截函数内 `"$_REAL_GIT"` 调
    自己 → 无限递归 → 子 bash 栈溢出，退出码 139（本用例首跑即此症状）。
    真身一律 `type -P git`（只回 PATH 上的可执行文件）。"""
    repo, origin = sandbox
    (repo / "mine.txt").write_text("1\n", encoding="utf-8")
    poisoned = _env()
    # 外层拦截器的原样继承物：函数 + 它引用的真身变量（两者成对出现，缺一即不是真实场景）
    poisoned["BASH_FUNC_git%%"] = '() { "${_REAL_GIT:?}" "$@"; }'
    poisoned["_REAL_GIT"] = shutil.which("git")
    r = _safe_commit(repo, "mine.txt", env=poisoned)
    out = r.stdout + r.stderr
    assert r.returncode == 0, f"继承环境里的 git 函数被当成真身：{out}"
    assert _head(repo) != _git(["rev-parse", "HEAD~1"], repo).stdout.strip()
    assert _remote_main(origin) == _head(repo), out


# ---------- 遗项④：孤儿锁的两半防线 ----------

LOCK_PY = REPO_ROOT / "scripts" / "git-lock.py"
_ORPHAN_OWNER = "999999"   # 已死那一程留下的 owner token（永不与本案 `$$` 相等）
_MINE = "111111"           # 本案 acquire 显式传的 owner


def _lock_file(repo: Path) -> Path:
    return repo / ".git" / "git-agent.lock"


def _write_lock(repo: Path, ts: float) -> None:
    _lock_file(repo).write_text(
        json.dumps({"owner": _ORPHAN_OWNER, "pid": 424242, "ts": ts, "desc": "dead run"}),
        encoding="utf-8",
    )


def _acquire(repo: Path, ttl: int, block: int) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(LOCK_PY), "acquire", "--ttl", str(ttl), "--block", str(block),
         "--owner", _MINE, "--desc", "t"],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8",
        timeout=120, env=_env(),
    )


def test_orphan_lock_is_preempted_at_ttl_not_failed(sandbox):
    """A｜判死时刻落在等待预算内 → 多等 ≤0.5s 后按 TTL 抢占，而不是报错退出。

    ttl=2 / block=1 是把线上「ttl==block」的临界关系缩小复现：预算终点 < 判死时刻，
    旧实现在 now+1 就判「他人持有」→ 永远抢不到孤儿锁。
    """
    repo, _origin = sandbox
    _write_lock(repo, ts=time.time())
    r = _acquire(repo, ttl=2, block=1)
    assert r.returncode == 0, f"孤儿锁未被抢占：rc={r.returncode} stderr={r.stderr}"
    assert json.loads(_lock_file(repo).read_text(encoding="utf-8"))["owner"] == _MINE


def test_live_lock_still_fails_at_block_budget(sandbox):
    """B｜活锁（判死时刻远在预算外）不得被加长预算——--block 的「最多等 N 秒」仍然成立。

    没有这条约束，A 的修法会退化成「等满他人 ttl」，把一次争用变成一分钟阻塞。
    """
    repo, _origin = sandbox
    _write_lock(repo, ts=time.time())
    t0 = time.time()
    r = _acquire(repo, ttl=60, block=1)
    elapsed = time.time() - t0
    assert r.returncode == 1, f"活锁竟被抢占（rc=0）——TTL 语义被放宽了：{r.stdout}"
    assert elapsed < 10, f"等待预算被加长到 {elapsed:.1f}s（应≈block=1s）"
    assert json.loads(_lock_file(repo).read_text(encoding="utf-8"))["owner"] == _ORPHAN_OWNER, (
        "抢不到也不许删他人的锁"
    )


def test_run_aborted_midway_leaves_no_lock(sandbox):
    """C｜`set -e` 中途失败（加锁之后、显式 _release 之前）必须不留孤儿锁。

    入口选 `--files-file` 指向不存在的清单：Phase 1 已 acquire，随后 `done < $FILES_FILE`
    的定向失败被 `set -e` 直接终止——旧实现这条路径上没有任何 _release，锁要等 TTL 才解。
    """
    repo, _origin = sandbox
    (repo / "a.txt").write_text("a\n", encoding="utf-8")
    r = _safe_commit_files(repo, repo / "no-such-list.txt", message="feat: t")
    assert r.returncode != 0, r.stdout
    assert not _lock_file(repo).exists(), (
        "孤儿锁残留：下一程要等 TTL 才抢得到（EXIT trap 自清防线失效）\n"
        f"stdout={r.stdout}\nstderr={r.stderr}"
    )


def _func_body(src: str, name: str) -> str:
    m = re.search(rf"^{re.escape(name)}\(\) \{{\n(.*?)^\}}\n", src, re.M | re.S)
    assert m, f"未能从 scripts/git-lock 提取函数 {name}()——结构变了须同步本守卫"
    return m.group(1)


def test_cleanup_trap_wired_before_first_acquire():
    """D｜孤儿锁防线的静态接线：自清 trap 必须在第一次 _acquire **之前**装好。

    运行时用例（C）只覆盖一条失败路径；本例钉的是「接线本身」——写在 acquire 之后的
    trap 救不了 Phase 1 加锁后立刻失败的情形，后设的 EXIT trap 还会整条覆盖前者。
    """
    src = GIT_LOCK.read_text(encoding="utf-8")
    body = _func_body(src, "_safe_commit")

    cleanup = re.search(r"_gl_cleanup\(\)\s*\{(.*?)\n\s*\}", body, re.S)
    assert cleanup, "safe-commit 里没有 _gl_cleanup 定义"
    assert "_release" in cleanup.group(1), "_gl_cleanup 未释放锁"

    exit_traps = [m for m in re.finditer(r"^\s*trap\s+'([^']*)'\s+EXIT\b.*$", body, re.M)]
    assert exit_traps, "safe-commit 未设 EXIT trap（孤儿锁防线已消失）"
    for m in exit_traps:
        assert "_gl_cleanup" in m.group(1) or "_release" in m.group(1), (
            f"EXIT trap 动作不含释放锁：{m.group(1)!r}"
        )
    sig_traps = [m for m in re.finditer(r"^\s*trap\s+'([^']*)'\s+INT\b.*$", body, re.M)]
    assert sig_traps, "未设 INT/TERM trap：被 Ctrl-C 杀掉照样留孤儿锁"
    for m in sig_traps:
        assert "_gl_cleanup" in m.group(1) or "_release" in m.group(1), m.group(1)

    first_acquire = re.search(r'^\s*_acquire "phase1', body, re.M)
    assert first_acquire, "Phase 1 的 _acquire 不见了"
    assert min(m.start() for m in exit_traps) < first_acquire.start(), (
        "EXIT trap 装在 Phase 1 加锁之后——加锁后立即失败的路径无人释放锁"
    )

    # 自证：抽掉 trap 行后本守卫必须判红（防空壳）
    degraded = body[: exit_traps[0].start()] + body[exit_traps[0].end():]
    assert not re.search(r"^\s*trap\s+'[^']*'\s+EXIT\b.*$", degraded, re.M)
