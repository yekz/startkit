"""git 钩子面守卫：装机原子替换 + 合并提交派发面 + `--no-verify` 跳账可见性（2026-09-24 建，
2026-09-30 收待办 L98 与 L63 子项①②时并入后四块）。

为什么五块挂一支文件：判据对象都是「`.git/hooks/` 这一层到底派发了什么」——装机怎么写（原子
替换）、写完 git 在哪些时刻真会调它（派发面）、仓库必须带着哪些源件（坏形必抓）、跳过后剩下
什么可见（跳账账本）、跳过建议什么时候不许说（文案单点）。拆开会让同一条 `HOOK_NAMES` 清单
被多处各自断言、漂移时互相看不见。

① 原子替换契约（2026-09-24）：`git worktree` 下全仓库只有**一份** `.git/hooks/pre-commit`（公共 gitdir），
而钩子的自刷新机制（`scripts/git-hooks/self-refresh.sh`）会在每次提交前按需重装它。
旧实现是 `cp 源码 目标` = **就地截断重写、复用同一 inode**；Bash 执行脚本是「边跑边按偏移量读」，
一条分钟级门禁正读到一半时被重写，读者就从错位处继续 —— 实测造出
`line N: <中文注释半截>: command not found` + 退出码 127 的假红（判据见
`docs/CHANGE_CHECKLIST-PITFALLS.md` 7.6）。本块钉住：**重装只允许换掉路径指向的 inode，
不得改动正被读者持有的那份 inode 的字节。**

② 合并提交派发面（2026-09-30，待办 L98）：git 在 `git merge`／`git pull` 建合并提交前只派发
`pre-merge-commit`，**缺该钩子时不回退跑 `pre-commit`**（fast-forward 更不建提交）。
夹具姿势＝临时 `core.hooksPath` 指向只含桩钩子的目录（桩只 echo 自己被调过），跑一次真实
divergent merge 比对派发面：装了 → 桩有输出；不装 → `pre-commit` 整段缺席。
「不装则零门禁」那条是**对照断言**（钉 git 语义）、「仓库必须带着这个钩子源件并被装机脚本部署」
那条是**坏形必抓**（谁删掉 `scripts/git-hooks/pre-merge-commit`，本块即红）。

③ 源件与委托链（2026-09-30，待办 L98 的「坏形必抓」半）：装机清单（install-git-hooks.sh 的
HOOK_NAMES）与源件目录必须同步存在，且 `pre-merge-commit` 真的委托到安装态 `pre-commit`
——谁删源件、谁把委托改哑，本块即红。自刷新（self-refresh.sh）清单覆盖四条钩子也钉在这里。

④ `--no-verify` 跳账账本（2026-09-30，待办 L63 子项①）：`--no-verify` 一次性跳过
pre-commit / pre-merge-commit / commit-msg（实测），commit-msg 的 `[FROZEN-APPROVED:<理由>]` /
`[STABLE-CORE]` 强制随之静默失效——跳过这件事在拦截位上不可观测，故由 post-commit 把它变成
**可见的欠账**（`scripts/git-hooks/no_verify_ledger.py` 记进 gitignored 账本）：进内容命中
冻结/受控层而标记缺席的提交必须入账（按 sha 去重），且 post-commit 任何情形都不拦提交。

⑤ 绕过提示文案单点（2026-09-30，待办 L63 子项②）：命中冻结/受控层时 pre-commit **不得**再输出
「确需绕过请显式 git commit --no-verify」（该文案本身是风险放大器，实测 18adae16 即被采纳后
冻结标记失守）；零命中时保留这条出路。建议语在全钩子里只允许一个出处（`_bypass_hint`）。
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

# 本文件整支依赖 POSIX 语义：bash 装机脚本、fd 按偏移续读、inode rename 原子替换、
# st_mode 可执行位、root 只读目录写拦——Windows 下全部不成立（且 os.geteuid 在 Windows 不存在，
# 会在收集期直接抛错拖垮整套件）。故非 POSIX 平台整支跳过。
pytestmark = pytest.mark.skipif(
    os.name != "posix", reason="POSIX-only：bash 装机 / inode / 文件权限可执行位语义"
)

REPO_ROOT = Path(__file__).resolve().parent.parent
INSTALLER = REPO_ROOT / "scripts" / "install-git-hooks.sh"
SELF_REFRESH = REPO_ROOT / "scripts" / "git-hooks" / "self-refresh.sh"

HOOK_NAMES = ("pre-commit", "commit-msg", "pre-merge-commit", "post-commit")

# 内容必须多行且两版长度不同：就地重写时「按偏移续读」会读到另一版的中段，
# 长度相同则截断窗口不明显，故 B 明显长于 A。
_A_BODY = "#!/usr/bin/env bash\n" + "".join(
    f"# 安装态 A 第 {i} 行：这一行必须被完整读到，否则说明读者被就地重写错位\n" for i in range(12)
)
_B_BODY = "#!/usr/bin/env bash\n" + "".join(
    f"# 安装态 B 第 {i} 行：源码变更后的新版内容，长度与 A 不同\n" for i in range(20)
)


def _hook_text(body: str, name: str) -> str:
    return f"# hook={name}\n" + body


# 子进程环境须离线：本套件会在 pre-commit 门禁内被调用，父进程已注入 GIT_DIR /
# GIT_INDEX_FILE 等变量，会把夹具里的 `git rev-parse` 指回真实仓库。
_DROP_ENV_EXACT = {
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX",
    "GIT_CONFIG_PARAMETERS", "GIT_EDITOR", "GIT_SEQUENCE_EDITOR",
    # Host 沙箱注入项（实测致本档 2 枚假红）：BASH_ENV 让每个非交互 bash 先把
    # broker 垫片目录插回 PATH 队首，把下方「PATH 精确可控」的用例全部架空。
    "BASH_ENV",
}


def _env() -> dict:
    #  实测：safe-commit 包装层会 `export -f git` 注入 shell 函数（env 键
    # `BASH_FUNC_git%%`），子进程 /bin/bash 会把它当 git 命令执行 ⇒ 装机脚本里的 git 变成
    # 包装层函数，cmp／哈希两条通道结论分叉（包装层内恒红、直调恒绿）。本套件要求离线夹具
    # 仓库完全独立，故一律剥掉**所有** BASH_FUNC_ 环境项（不只 git）。
    return {k: v for k, v in os.environ.items()
            if k not in _DROP_ENV_EXACT and not k.startswith("BASH_FUNC_")}


@pytest.fixture()
def fake_repo(tmp_path: Path) -> Path:
    """独立 git 仓库：scripts/git-hooks/ 两版钩子源码 + 被复制进来的装机脚本。"""
    repo = tmp_path / "repo"
    hooks_src = repo / "scripts" / "git-hooks"
    hooks_src.mkdir(parents=True)
    for name in HOOK_NAMES:
        (hooks_src / name).write_text(_hook_text(_A_BODY, name), encoding="utf-8")
    shutil.copy(INSTALLER, repo / "scripts" / "install-git-hooks.sh")
    subprocess.run(["git", "init", "-q", "."], cwd=str(repo), check=True,
                   capture_output=True, env=_env())
    return repo


def _run_installer(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["bash", str(repo / "scripts" / "install-git-hooks.sh"), *args],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8", env=_env(),
    )


def _installed(repo: Path, name: str) -> Path:
    return repo / ".git" / "hooks" / name


def test_installer_lands_hook_content(fake_repo: Path) -> None:
    """基座非退化锚：装机确实把源码落到 .git/hooks/ 且可执行，否则后面的 inode 断言全是空转。"""
    proc = _run_installer(fake_repo)
    assert proc.returncode == 0, proc.stderr
    for name in HOOK_NAMES:
        dest = _installed(fake_repo, name)
        assert dest.read_text(encoding="utf-8") == _hook_text(_A_BODY, name)
        assert dest.stat().st_mode & 0o111, f"{name} 装完不可执行，git 会静默跳过钩子"


def test_reinstall_does_not_mutate_bytes_a_reader_is_holding(fake_repo: Path) -> None:
    """核心契约：重装期间，已打开旧钩子的读者按偏移续读必须仍拿到自己那份完整内容。

    姿势＝先读前 200 字节（模拟 Bash 已消费的部分），换源码为 B 后 `--force` 重装，
    再用**同一个 fd** 续读。就地重写（旧实现）会让续读落到 B 的中段或直接短一截。
    """
    assert _run_installer(fake_repo).returncode == 0
    dest = _installed(fake_repo, "pre-commit")
    a_bytes = dest.read_bytes()
    assert len(a_bytes) > 200, "夹具内容过短，偏移续读无区分度"

    fd = os.open(dest, os.O_RDONLY)
    try:
        head = os.read(fd, 200)
        for name in HOOK_NAMES:
            (fake_repo / "scripts" / "git-hooks" / name).write_text(
                _hook_text(_B_BODY, name), encoding="utf-8")
        proc = _run_installer(fake_repo, "--force")
        assert proc.returncode == 0, proc.stderr
        tail = os.read(fd, len(a_bytes))
        assert head + tail == a_bytes, (
            "重装改动了读者正持有的那份 inode 的字节 = 就地重写；"
            "并发门禁会读到错位内容（实测 exit 127 假红），必须原子替换"
        )
    finally:
        os.close(fd)


def test_reinstall_swaps_path_to_a_new_inode(fake_repo: Path) -> None:
    """路径侧证据：重装后路径指向新 inode，且新内容确实生效（防「永不写」的假修法）。"""
    assert _run_installer(fake_repo).returncode == 0
    dest = _installed(fake_repo, "pre-commit")
    ino_before = dest.stat().st_ino
    for name in HOOK_NAMES:
        (fake_repo / "scripts" / "git-hooks" / name).write_text(
            _hook_text(_B_BODY, name), encoding="utf-8")
    assert _run_installer(fake_repo, "--force").returncode == 0
    assert dest.read_text(encoding="utf-8") == _hook_text(_B_BODY, "pre-commit")
    assert dest.stat().st_ino != ino_before, "inode 未换 = 就地截断重写而非 rename"
    assert dest.stat().st_mode & 0o111, "换 inode 后丢了可执行位，钩子会静默失效"


def test_inplace_rewrite_would_actually_corrupt_the_reader(fake_repo: Path) -> None:
    """守卫的守卫：同一夹具下手工「就地截断重写」必须真能打断读者，
    否则上面那条 inode 断言是恒真的空判据。"""
    assert _run_installer(fake_repo).returncode == 0
    dest = _installed(fake_repo, "pre-commit")
    a_bytes = dest.read_bytes()
    fd = os.open(dest, os.O_RDONLY)
    try:
        with open(dest, "w", encoding="utf-8") as fh:  # 旧实现的等价形态
            fh.write(_hook_text(_B_BODY, "pre-commit"))
        assert os.read(fd, len(a_bytes)) != a_bytes
    finally:
        os.close(fd)


# hasattr 守卫：os.geteuid 仅 POSIX 有，Windows 收集期不得调用（本文件整体已 POSIX-skip）。
@pytest.mark.skipif(
    not hasattr(os, "geteuid") or os.geteuid() == 0,
    reason="root 下只读目录不拦写入，该判据无意义",
)
def test_failed_write_leaves_previous_hook_intact(fake_repo: Path) -> None:
    """写失败不得伤及已装好的钩子：目标目录只读 → 装机非 0 退出，旧安装态逐字节不变、
    且不留 <hook>.tmp.* 残渣。就地 cp 的形态在这里会被截断成半截（门禁从此静默失效），
    原子替换则 rename 根本没发生。"""
    assert _run_installer(fake_repo).returncode == 0
    dest = _installed(fake_repo, "pre-commit")
    before = dest.read_bytes()
    before_mode = dest.stat().st_mode
    for name in HOOK_NAMES:
        (fake_repo / "scripts" / "git-hooks" / name).write_text(
            _hook_text(_B_BODY, name), encoding="utf-8")

    hooks_dir = fake_repo / ".git" / "hooks"
    hooks_dir.chmod(0o500)
    try:
        proc = _run_installer(fake_repo, "--force")
    finally:
        hooks_dir.chmod(0o755)

    assert proc.returncode != 0, f"写入被拒却仍报成功：{proc.stdout}"
    assert dest.read_bytes() == before, "安装失败把已生效的钩子写坏了"
    assert dest.stat().st_mode == before_mode
    leftovers = [p.name for p in hooks_dir.glob("*.tmp*")]
    assert leftovers == [], f"失败路径未清理临时文件：{leftovers}"


# ========== --check 三态 / 两模式差异 / worktree 落点（简单批⑨ 补覆盖） ==========
# 上面五例钉的是「怎么写不伤人」；这一组钉「怎么写」之外的另一半契约：
# `--check` 是 bootstrap-dev 与运维自查的判据入口（只报告、绝不改动安装态），
# 而 `install` 与 `--force` 的差异（一致即不写 / 恒重写）正是并发窗口的宽度来源。


def _git(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", *args],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8", env=_env(),
    )


def _install_a(repo: Path) -> None:
    assert _run_installer(repo).returncode == 0


def _write_source_b(repo: Path) -> None:
    for name in HOOK_NAMES:
        (repo / "scripts" / "git-hooks" / name).write_text(
            _hook_text(_B_BODY, name), encoding="utf-8")


def test_check_reports_missing_hooks_and_installs_nothing(fake_repo: Path) -> None:
    """未装态：`--check` 非 0 + 逐条点名「未安装」，且**不得顺手安装**——
    体检语义若带自愈，`bootstrap-dev.sh --check` 就会在只读体检时改本地态。"""
    proc = _run_installer(fake_repo, "--check")
    assert proc.returncode != 0, "钩子一条都没装，--check 却报绿"
    for name in HOOK_NAMES:
        assert f"{name} 未安装" in proc.stderr, f"未点名 {name}：{proc.stderr}"
    # git init 自带 *.sample，故只断言两条真钩子没被顺手装上（不是断目录为空）
    hooks_dir = fake_repo / ".git" / "hooks"
    assert [p.name for p in hooks_dir.iterdir() if p.name in HOOK_NAMES] == []


def test_check_passes_when_installed_content_matches_source(fake_repo: Path) -> None:
    """一致态：`--check` 退出 0 且无告警文案（这是干净环境的常态判据）。"""
    _install_a(fake_repo)
    proc = _run_installer(fake_repo, "--check")
    assert proc.returncode == 0, proc.stderr
    for name in HOOK_NAMES:
        assert f"{name} 已安装且与源码一致" in proc.stdout
    assert "⚠️" not in proc.stdout + proc.stderr
    assert "❌" not in proc.stdout + proc.stderr


def test_check_flags_drift_without_self_healing(fake_repo: Path) -> None:
    """漂移态：源码变了而安装态没变 → 非 0 + 指路 --force，且安装态字节一字不改。"""
    _install_a(fake_repo)
    dest = _installed(fake_repo, "pre-commit")
    drift = dest.read_bytes()
    _write_source_b(fake_repo)

    proc = _run_installer(fake_repo, "--check")
    assert proc.returncode != 0, "源码与安装态已不一致，--check 却报绿"
    assert "不一致" in proc.stderr
    assert "--force" in proc.stderr, "漂移却不给出刷新命令 = 让运维自己猜"
    assert dest.read_bytes() == drift, "--check 把安装态改了：体检不再是只读操作"


def test_check_fails_even_if_only_one_hook_drifts(fake_repo: Path) -> None:
    """两条钩子必须全绿才算绿（all-or-nothing）：只坏一条时好那条照常报一致，
    但整体退出码非 0 —— commit-msg 漂移等于标记强制闸静默失效。"""
    _install_a(fake_repo)
    (fake_repo / "scripts" / "git-hooks" / "commit-msg").write_text(
        _hook_text(_B_BODY, "commit-msg"), encoding="utf-8")

    proc = _run_installer(fake_repo, "--check")
    assert proc.returncode != 0, "只坏一条钩子就整体报绿"
    assert "pre-commit 已安装且与源码一致" in proc.stdout
    assert "commit-msg" in proc.stderr


def test_install_mode_skips_write_but_force_always_rewrites(fake_repo: Path) -> None:
    """两模式差异：install 见一致即跳过（不换 inode，少开一次并发窗口），
    --force 不看内容恒重写（self-refresh 靠这条将源码推到安装态）。"""
    _install_a(fake_repo)
    dest = _installed(fake_repo, "pre-commit")
    ino = dest.stat().st_ino

    proc = _run_installer(fake_repo)
    assert proc.returncode == 0, proc.stderr
    assert "幂等跳过" in proc.stdout
    assert dest.stat().st_ino == ino, "内容一致仍重写 = 白白让并发读者冒错位风险"

    proc = _run_installer(fake_repo, "--force")
    assert proc.returncode == 0, proc.stderr
    assert dest.stat().st_ino != ino, "--force 未重写 = 自刷新机制形同虚设"


def test_worktree_installs_only_into_common_gitdir(fake_repo: Path) -> None:
    """worktree 落点：钩子只认公共 gitdir（主仓 .git/hooks）。2026-09-14 旧版按
    「.git 是目录」判仓库，worktree 下 .git 是指针文件 → 自检恒判未装、门禁全线不可用。
    装进 worktree 私有 gitdir 更糟：git 提交时根本不去那里找，看起来装了其实没装。"""
    _git(fake_repo, "add", "-A")
    assert _git(fake_repo, "commit", "-q", "-m", "init").returncode == 0
    wt = fake_repo.parent / "wt"
    added = _git(fake_repo, "worktree", "add", "--detach", str(wt), "HEAD")
    assert added.returncode == 0, added.stderr

    proc = subprocess.run(
        ["bash", str(wt / "scripts" / "install-git-hooks.sh")],
        cwd=str(wt), capture_output=True, text=True, encoding="utf-8", env=_env(),
    )
    assert proc.returncode == 0, proc.stderr
    for name in HOOK_NAMES:
        assert _installed(fake_repo, name).read_text(encoding="utf-8") == _hook_text(_A_BODY, name)
    private = fake_repo / ".git" / "worktrees" / "wt"
    assert not (private / "hooks").exists(), "钩子被装进 worktree 私有 gitdir（git 不去那里找）"
    # 从 worktree 复查也必须认公共 gitdir，否则每次提交都触发一次重装
    assert _run_installer(wt, "--check").returncode == 0


# ========== 同内容判据的通道矩阵（第六效率批） ==========
# 装机脚本自本批起把「目标与源码是否同内容」的首选判据由 sha256 换成 `cmp -s`
# （一次 exec、无 `| awk` 管道链；本批实测 --check 42ms→25ms、install 87ms→58ms，
# 且 self-refresh 在每次提交的钩子里都调它 ⇒ 每次真实提交同享）。判据换了通道就得钉两件事：
#   ① 三态（未装／一致／漂移）在「有 cmp」与「无 cmp 走哈希回落」两条通道下报告逐字节相同
#      ——快路上线不许把回落档变成死码（否则 test_installer_works_when_hash_tool_is_off_path
#      那类环境防线会静默空心化）；
#   ② 两条通道都不存在时仍旧 fail-closed，绝不许把「判不了」当成「判过且一致」。

_CHANNEL_TOOLS = ("git", "mkdir", "cp", "chmod", "mv", "rm", "sed", "awk", "cmp",
                  "sha256sum", "shasum", "openssl", "dirname", "cat", "date", "grep", "tr")

# 工具解析基准：只认系统目录，不认调用方 PATH。Host 沙箱往 PATH 队首塞 broker 垫片目录，
# 把 PATH 收窄成 fake bin ⇒ 垫片必死（`env: sh: No such file or directory`，rc=127）
# ⇒  实测 2 枚假红。按固定系统目录解析即得真二进制，与用例意图（真工具、集合
# 精确）一致。macOS 上 sha256sum 落 /sbin、不在此列，本就取不到——与 _MINIMAL_PATH 同口径。
_REAL_TOOL_PATH = "/usr/bin:/bin"


def _bin_dir(base: Path, *, drop: tuple[str, ...]) -> Path:
    """只含白名单工具的 fake bin：PATH 精确可控（比借宿主目录更可靠）。"""
    base.mkdir(parents=True, exist_ok=True)
    for t in _CHANNEL_TOOLS:
        if t in drop:
            continue
        src = shutil.which(t, path=_REAL_TOOL_PATH)
        if src:
            os.symlink(src, base / t)
    return base


def _chan_env(bin_dir: Path) -> dict:
    e = _env()
    e["PATH"] = str(bin_dir)
    return e


def _run_in_env(repo: Path, env: dict, *args: str) -> subprocess.CompletedProcess:
    # 绝对 /bin/bash：PATH 被本组用例换成 fake bin，里面没有 bash（与既有最小 PATH 用例同姿势）
    return subprocess.run(
        ["/bin/bash", str(repo / "scripts" / "install-git-hooks.sh"), *args],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8", env=env,
    )


def _walk_three_states(repo: Path, env: dict) -> list[tuple[str, int, str, str]]:
    """按「未装 → 装机 → 自检 → 造漂移 → 自检 → 覆盖刷新」走一遍，逐步记录 rc 与两路输出。"""
    steps: list[tuple[str, int, str, str]] = []

    def norm(s: str) -> str:
        # 路径三种形态都涂：伪路径（str）／realpath（installer 可能 `pwd -P`）／as_posix。
        #  实测：只涂 str(repo) 时门禁内偶见「repo vs repo_slow 未归一」的假 DIFF。
        out = s
        for cand in (str(repo), os.path.realpath(repo), repo.as_posix()):
            out = out.replace(cand, "<REPO>")
        # 末道兜底：夹具目录名只会是 repo / repo_slow，按 `<名>/.git/` 形态归一，
        # 不受调用方 cwd／路径前缀形态影响（门禁内实测两种前缀形态都出现过）。
        return re.sub(r"/[^/\s']*repo(?:_slow)?(?=/\.git/)", "/<REPO>", out)

    def rec(tag: str, *args: str) -> subprocess.CompletedProcess:
        p = _run_in_env(repo, env, *args)
        # 两通道各用一棵假仓库，装机行里带绝对落点；先把「本例仓库路径」涂成 <REPO> 再比，
        # 否则对拍会被夹具目录名（repo vs repo_slow）这种无关差异咬成假 DIFF。
        steps.append((tag, p.returncode, norm(p.stdout), norm(p.stderr)))
        return p

    p = rec("clean --check", "--check")
    assert p.returncode == 1, "未装态 --check 必须判红"
    assert "未安装" in p.stderr, f"未装态须点名『未安装』：{p.stderr}"
    p = rec("install")
    assert p.returncode == 0, p.stderr
    p = rec("installed --check", "--check")
    assert p.returncode == 0, p.stderr
    assert "已安装且与源码一致" in p.stdout
    _installed(repo, "commit-msg").write_text("# 漂移版\n", encoding="utf-8")
    p = rec("drift --check", "--check")
    assert p.returncode == 1, "漂移态 --check 必须判红"
    assert "与源码不一致" in p.stderr, f"漂移态须点名『不一致』：{p.stderr}"
    p = rec("drift install")
    assert p.returncode == 0, p.stderr
    assert _installed(repo, "commit-msg").read_text(encoding="utf-8") == _hook_text(_A_BODY, "commit-msg"), (
        "覆盖刷新后安装态必须回到源码")
    return steps


def test_content_check_conclusions_are_channel_invariant(fake_repo: Path, tmp_path: Path) -> None:
    """有 cmp（快路）与无 cmp（哈希回落）两条通道下，三态六步的 rc/stdout/stderr 逐步相同。"""
    fast = _bin_dir(tmp_path / "bin_fast", drop=())
    slow = _bin_dir(tmp_path / "bin_slow", drop=("cmp",))
    assert shutil.which("cmp", path=str(fast)), "fake bin 里取不到 cmp，快路通道未真正开启"
    assert shutil.which("cmp", path=str(slow)) is None, "fake bin 里居然有 cmp，回落通道用例空心化"
    assert any(shutil.which(t, path=str(slow)) for t in ("sha256sum", "shasum", "openssl")), (
        "回落通道必须至少留一枚哈希工具，否则本用例两路都缺、判据不成立"
    )
    # 两通道各走一遍（同一 fixture 会在第一遍后被改写，故各用一棵独立假仓库）
    other = tmp_path / "repo_slow"
    shutil.copytree(fake_repo, other)
    a = _walk_three_states(fake_repo, _chan_env(fast))
    b = _walk_three_states(other, _chan_env(slow))
    assert [s[0] for s in a] == [s[0] for s in b]
    for (tag, rc_a, so_a, se_a), (_tag, rc_b, so_b, se_b) in zip(a, b):
        assert (rc_a, so_a, se_a) == (rc_b, so_b, se_b), (
            f"步骤「{tag}」两条判据通道结论不同：cmp 侧 rc={rc_a}／哈希侧 rc={rc_b}\n"
            f"cmp : {so_a!r}{se_a!r}\nhash: {so_b!r}{se_b!r}")


def test_installer_still_works_without_any_hash_tool(fake_repo: Path, tmp_path: Path) -> None:
    """只缺哈希工具（cmp 在）时装机与自检都必须成功——本批把「判不了才失败」收紧为
    「两条通道都缺才失败」，2026-09-24 那类 sha256sum 缺位环境从此连回落都不需要。"""
    bin_dir = _bin_dir(tmp_path / "bin_no_hash", drop=("sha256sum", "shasum", "openssl"))
    assert shutil.which("cmp", path=str(bin_dir)), "无 cmp 则本用例判据对象变了"
    env = _chan_env(bin_dir)
    p = _run_in_env(fake_repo, env)
    assert p.returncode == 0, f"无哈希工具时装机失败：{p.stdout}{p.stderr}"
    assert "无可用内容比较通道" not in p.stderr
    p = _run_in_env(fake_repo, env, "--check")
    assert p.returncode == 0, f"无哈希工具时自检失败：{p.stdout}{p.stderr}"
    # 漂移仍须被抓出（判据没被简化成「存在即一致」）
    _installed(fake_repo, "pre-commit").write_text("# 漂移\n", encoding="utf-8")
    p = _run_in_env(fake_repo, env, "--check")
    assert p.returncode == 1 and "与源码不一致" in p.stderr, f"漂移漏抓：{p.stdout}{p.stderr}"


def test_installer_fails_closed_when_both_channels_missing(fake_repo: Path, tmp_path: Path) -> None:
    """cmp 与哈希工具两路都缺 → 必须 fail-closed 并点名两条通道，绝不许静默判「已安装」。"""
    bin_dir = _bin_dir(tmp_path / "bin_none",
                       drop=("cmp", "sha256sum", "shasum", "openssl"))
    assert shutil.which("cmp", path=str(bin_dir)) is None
    assert not any(shutil.which(t, path=str(bin_dir)) for t in ("sha256sum", "shasum", "openssl"))
    for args in ([], ["--check"], ["--force"]):
        p = _run_in_env(fake_repo, _chan_env(bin_dir), *args)
        assert p.returncode == 1, f"两路皆缺却未失败（args={args}）：rc={p.returncode} {p.stdout}{p.stderr}"
        assert "无可用内容比较通道" in p.stderr, f"失败必须点名两条通道都已试过：{p.stderr}"
    # 装机面也不许留下半成品钩子（判据不可用即一钩不写）
    for name in HOOK_NAMES:
        assert not _installed(fake_repo, name).exists(), f"{name} 在判据不可用时被写出——fail-open"


# ========== 最小 PATH 可用性（简单批⑩） ==========
# 装机脚本不只是人手动跑：`self-refresh.sh` 在**每次提交的钩子里**调它，而钩子的 PATH
# 由提交方环境决定（cron / GUI 客户端 / CI runner 常常只有 /usr/bin:/bin）。
# macOS 的 `sha256sum` 落在 /sbin，这类 PATH 下取不到 → 旧实现在 `_src_sha` 处
# `set -e` 直接死，退出码 127 且只留一行 `sha256sum: command not found`。

_MINIMAL_PATH = "/usr/bin:/bin"
_MINIMAL_PATH_TOOLS = ("/bin/bash", "/usr/bin/git", "/usr/bin/awk")


def _minimal_env() -> dict:
    return {
        "PATH": _MINIMAL_PATH,
        "HOME": str(os.environ.get("HOME", "/")),
        "LANG": "en_US.UTF-8",
        "TMPDIR": str(os.environ.get("TMPDIR", "/tmp")),
    }


@pytest.mark.skipif(
    not all(os.access(p, os.X_OK) for p in _MINIMAL_PATH_TOOLS),
    reason=f"最小 PATH 下缺 {' '.join(_MINIMAL_PATH_TOOLS)} 之一，该环境判据不成立",
)
def test_installer_works_when_hash_tool_is_off_path(fake_repo: Path) -> None:
    """最小 PATH（无 sha256sum）下装机与自检都必须成功，而不是拿一行 command not found 退出。"""
    assert shutil.which("sha256sum", path=_MINIMAL_PATH) is None, (
        "本机最小 PATH 里居然有 sha256sum，该用例退化为空判据（改判据前先确认环境）"
    )
    proc = subprocess.run(
        ["/bin/bash", str(fake_repo / "scripts" / "install-git-hooks.sh")],
        cwd=str(fake_repo), capture_output=True, text=True, encoding="utf-8",
        env=_minimal_env(),
    )
    assert proc.returncode == 0, f"最小 PATH 下装机失败：{proc.stdout}{proc.stderr}"
    for name in HOOK_NAMES:
        dest = _installed(fake_repo, name)
        assert dest.read_text(encoding="utf-8") == _hook_text(_A_BODY, name)
        assert dest.stat().st_mode & 0o111

    check = subprocess.run(
        ["/bin/bash", str(fake_repo / "scripts" / "install-git-hooks.sh"), "--check"],
        cwd=str(fake_repo), capture_output=True, text=True, encoding="utf-8",
        env=_minimal_env(),
    )
    assert check.returncode == 0, f"最小 PATH 下自检失败：{check.stdout}{check.stderr}"


# ==========================================================================
# ② 合并自动提交的钩子派发面（待办 L98）
# ==========================================================================
# 夹具姿势：临时 `core.hooksPath` 指向一套**只含桩钩子**的目录，桩只 echo 自己的被调标记，
# 于是「git 在这笔 merge 里到底派发了哪些钩子」变成可逐字读取的输出，而不是靠文档叙述。


def _stub_hooks(tmp_path: Path, names) -> Path:
    """生成一套桩钩子：每个只打印 `[PROBE <name>]` + 当时的 staged 集（供口径断言）。"""
    d = tmp_path / "stub-hooks"
    d.mkdir(parents=True, exist_ok=True)
    for name in names:
        p = d / name
        p.write_text(
            "#!/bin/sh\n"
            'echo "[PROBE %s] staged=$(git -c core.quotePath=false diff --cached --name-only | tr \'\\n\' \',\')"\n'
            % name,
            encoding="utf-8",
        )
        p.chmod(0o755)
    return d


@pytest.fixture()
def divergent_repo(tmp_path: Path) -> Path:
    """两分支各有独立提交（divergent），merge 必建合并提交；仓库本身不装任何真钩子。"""
    repo = tmp_path / "merge-repo"
    repo.mkdir()
    _git(repo, "init", "-q", "--initial-branch=main")
    _git(repo, "commit", "-q", "--allow-empty", "-m", "base")
    _git(repo, "checkout", "-q", "-b", "feat")
    (repo / "feat.txt").write_text("feat 侧改动\n", encoding="utf-8")
    _git(repo, "add", "feat.txt")
    _git(repo, "commit", "-q", "-m", "feat1")
    _git(repo, "checkout", "-q", "main")
    (repo / "main.txt").write_text("main 侧改动\n", encoding="utf-8")
    _git(repo, "add", "main.txt")
    _git(repo, "commit", "-q", "-m", "main1")
    return repo


def _head(repo: Path) -> str:
    return _git(repo, "rev-parse", "--short", "HEAD").stdout.strip()


def _merge(repo: Path, hooks: Path, *extra: str) -> subprocess.CompletedProcess:
    return _git(repo, "-c", f"core.hooksPath={hooks}", "merge", *extra, "-m", "fixture merge", "feat")


def test_merge_without_pre_merge_commit_skips_pre_commit_entirely(divergent_repo: Path, tmp_path: Path) -> None:
    """对照断言（钉 git 语义）：桩集只含 pre-commit + commit-msg 时，divergent merge 的派发面里
    `pre-commit` **整段缺席**——git 缺 pre-merge-commit 时不回退跑 pre-commit。
    本条若转绿（即 pre-commit 被派发），说明上游 git 改了缺省行为，届时须重估 §一 1.4.1 规程。"""
    hooks = _stub_hooks(tmp_path, ("pre-commit", "commit-msg"))
    proc = _merge(divergent_repo, hooks)
    assert proc.returncode == 0, proc.stderr
    out = proc.stdout + proc.stderr
    assert "[PROBE commit-msg]" in out, f"merge 提交连 commit-msg 都不派发（判据需重估）：{out}"
    assert "[PROBE pre-commit]" not in out, (
        "git 已在缺 pre-merge-commit 时回退派发 pre-commit——本对照断言的前提变了，"
        "须重估『仓库必须自带 pre-merge-commit』这条守卫是否仍必要（不要直接删断言）"
    )


def test_merge_dispatches_pre_merge_commit_when_present(divergent_repo: Path, tmp_path: Path) -> None:
    """装了 pre-merge-commit → 派发面覆盖到它（桩有输出），且 commit-msg 照旧。"""
    hooks = _stub_hooks(tmp_path, ("pre-commit", "commit-msg", "pre-merge-commit"))
    proc = _merge(divergent_repo, hooks)
    assert proc.returncode == 0, proc.stderr
    out = proc.stdout + proc.stderr
    assert "[PROBE pre-merge-commit]" in out, f"装了 pre-merge-commit 却没派发：{out}"
    assert "[PROBE commit-msg]" in out


def test_merge_staged_set_equals_incoming_content(divergent_repo: Path, tmp_path: Path) -> None:
    """merge 场景的 staged 取集口径：index 已是合并结果、HEAD 仍是本方分支 →
    `git diff --cached` 恰为「相对本方 HEAD 的进内容」（只列带入侧 feat.txt，不含本方 main.txt）。
    这条成立才允许 pre-merge-commit 直接委托 pre-commit，不另开 merge 专用口径。"""
    hooks = _stub_hooks(tmp_path, ("pre-merge-commit",))
    proc = _merge(divergent_repo, hooks)
    assert proc.returncode == 0, proc.stderr
    assert "staged=feat.txt," in proc.stdout + proc.stderr, (
        "进内容口径变了（多列/少列文件），委托 pre-commit 的取集假设不再成立："
        f"{proc.stdout}"
    )


def test_failing_pre_merge_commit_leaves_merge_uncommitted(divergent_repo: Path, tmp_path: Path) -> None:
    """拦停语义：pre-merge-commit 非 0 → 不建合并提交、HEAD 不变，但 MERGE_HEAD 与合并后的 index
    都保留（修完 `git commit` 即按正常链路重跑门禁）。本件委托的 pre-commit 红时走的就是这条路。"""
    hooks = tmp_path / "fail-hooks"
    hooks.mkdir()
    (hooks / "pre-merge-commit").write_text(
        "#!/bin/sh\necho '[PROBE pre-merge-commit] FAIL'\nexit 1\n", encoding="utf-8")
    (hooks / "pre-merge-commit").chmod(0o755)
    before = _head(divergent_repo)
    proc = _merge(divergent_repo, hooks)
    assert proc.returncode != 0, "门禁红的合并仍建了提交 = 零守卫态入库"
    assert _head(divergent_repo) == before, "HEAD 前进了（合并提交被创建）"
    merge_head = divergent_repo / ".git" / "MERGE_HEAD"
    assert merge_head.exists(), "MERGE_HEAD 未保留：会话失去『修完再 commit』的续跑点"
    assert "feat.txt" in _git(divergent_repo, "diff", "--cached", "--name-only").stdout


def test_fast_forward_merge_runs_no_hooks_at_all(tmp_path: Path) -> None:
    """如实钉住残余面：fast-forward 不建合并提交 → 一个钩子都不派发（连 pre-merge-commit 也不跑），
    这一面本件管不到，由手册 §一 1.4.1 的人工规程兜。将来 git 若在 ff 也派发钩子，本条转红即提示
    「残余面已收敛，可把手工规程降级」——不许直接删断言。"""
    repo = tmp_path / "ff-repo"
    repo.mkdir()
    _git(repo, "init", "-q", "--initial-branch=main")
    _git(repo, "commit", "-q", "--allow-empty", "-m", "base")
    _git(repo, "checkout", "-q", "-b", "feat")
    (repo / "feat.txt").write_text("线性后继\n", encoding="utf-8")
    _git(repo, "add", "feat.txt")
    _git(repo, "commit", "-q", "-m", "feat1")
    _git(repo, "checkout", "-q", "main")
    hooks = _stub_hooks(tmp_path, ("pre-commit", "commit-msg", "pre-merge-commit", "post-commit"))
    proc = _git(repo, "-c", f"core.hooksPath={hooks}", "merge", "--ff-only", "feat")
    assert proc.returncode == 0, proc.stderr
    assert "[PROBE" not in proc.stdout + proc.stderr, (
        f"fast-forward 竟派发了钩子（派发面语义变了，须重估残余面归属）：{proc.stdout}")


def test_no_verify_skips_pre_and_commit_msg_but_post_commit_still_runs(divergent_repo: Path,
                                                                       tmp_path: Path) -> None:
    """`--no-verify` 的跳过范围（差分实测，钉住「为什么登记位只能是 post-commit」）：
    pre-commit / commit-msg 全被跳过 → 标记闸在钩子位上不可观测；post-commit 照旧派发
    → 它是唯一还能看见「这笔已落地且缺标记」的位置。"""
    hooks = _stub_hooks(tmp_path, ("pre-commit", "commit-msg", "post-commit"))
    (divergent_repo / "skip.txt").write_text("跳过验证的一笔\n", encoding="utf-8")
    _git(divergent_repo, "add", "skip.txt")
    proc = _git(divergent_repo, "-c", f"core.hooksPath={hooks}",
                "commit", "--no-verify", "-m", "随手改动")
    assert proc.returncode == 0, proc.stderr
    out = proc.stdout + proc.stderr
    assert "[PROBE post-commit]" in out, f"post-commit 也被 --no-verify 跳过（登记位需重选）：{out}"
    assert "[PROBE pre-commit]" not in out, "pre-commit 未被跳过——--no-verify 语义变了"
    assert "[PROBE commit-msg]" not in out, "commit-msg 未被跳过——标记闸仍被派发，本件前提不成立"


# ==========================================================================
# ③ 源码侧必须真的带着这套钩子（坏形必抓）+ 委托关系可执行
# ==========================================================================


def test_repo_ships_source_for_every_deployed_hook() -> None:
    """装机清单（install-git-hooks.sh 的 HOOK_NAMES）与本文件的 HOOK_NAMES 必须同集，
    且每条都在 scripts/git-hooks/ 有源件：谁删了 `pre-merge-commit` 源件，合并派发面即归零。
    两条清单各写一份 = 漂移时互相看不见，故此处直接解析装机脚本那份。"""
    listed = _installer_hook_names()
    assert listed == list(HOOK_NAMES), (
        f"install-git-hooks.sh 的 HOOK_NAMES={listed} 与守卫清单={list(HOOK_NAMES)} 不同集")
    for name in HOOK_NAMES:
        src = REPO_ROOT / "scripts" / "git-hooks" / name
        assert src.is_file(), f"缺少钩子源件 scripts/git-hooks/{name}（装机脚本会 fail-closed）"
        head = src.read_text(encoding="utf-8").splitlines()[0]
        assert head.startswith("#!"), f"{name} 源件无 shebang，装完 git 不会执行"


def test_no_unlisted_hook_shaped_file_in_sources() -> None:
    """反幽灵向：`scripts/git-hooks/` 里凡是 git 钩子名的文件必须在 HOOK_NAMES 在册。

    源件写了却没进装机清单＝该门禁在装机态根本不存在（`git` 只认 `.git/hooks/<名>`），
    且 `self-refresh.sh` 也永不会自愈它——本条把「写了但没装」这类静默失效钉死。
    """
    listed = set(_installer_hook_names())
    git_hook_names = {
        "applypatch-msg", "commit-msg", "fsmonitor-watchman", "post-checkout",
        "post-commit", "post-merge", "post-receive", "post-rewrite", "post-update",
        "pre-commit", "pre-merge-commit", "pre-push", "pre-rebase", "pre-receive",
        "prepare-commit-msg",
    }
    on_disk = {p.name for p in (REPO_ROOT / "scripts" / "git-hooks").iterdir() if p.is_file()}
    orphans = (on_disk & git_hook_names) - listed
    assert not orphans, f"钩子源件未进装机清单（写了等于没装）：{sorted(orphans)}"


def _installer_hook_names() -> list:
    """从 install-git-hooks.sh 里读出 HOOK_NAMES=("a" "b" …) 的实际清单（源码是权威）。"""
    m = re.search(r'^HOOK_NAMES=\(([^)]*)\)', INSTALLER.read_text(encoding="utf-8"), re.M)
    assert m, "install-git-hooks.sh 里找不到 HOOK_NAMES 定义"
    return re.findall(r'"([^"]+)"', m.group(1))


def test_installer_deploys_all_four_hooks_from_real_sources(tmp_path: Path) -> None:
    """装机功能面（不是 grep）：把真实源件放进夹具仓库跑一次装机，四条钩子必须全部落到
    .git/hooks/ 且带可执行位——git 对不可执行的钩子静默跳过，装了等于没装。"""
    repo = _repo_with_real_hooks(tmp_path)
    proc = _run_installer(repo)
    assert proc.returncode == 0, proc.stderr
    for name in HOOK_NAMES:
        dest = _installed(repo, name)
        assert dest.read_bytes() == (REPO_ROOT / "scripts" / "git-hooks" / name).read_bytes()
        assert dest.stat().st_mode & 0o111, f"{name} 装完不可执行"


def test_self_refresh_heals_drifted_hook_on_the_widened_list(tmp_path: Path) -> None:
    """自愈清单必须覆盖四条钩子：只把安装态 `post-commit` 改坏，然后调 `_hook_self_refresh`
    ——它必须发现漂移、重装并置 _HOOK_JUST_REFRESHED=1。清单若还停在 {pre-commit,commit-msg}
    （本条夹具故意只改 post-commit）就永远不会自愈，合并门禁与跳账登记会静默落后于源码。"""
    repo = _repo_with_real_hooks(tmp_path, include_self_refresh=True)
    assert _run_installer(repo).returncode == 0
    dest = _installed(repo, "post-commit")
    dest.write_bytes(b"#!/usr/bin/env bash\n# \xe8\xa3\x8b\xe7\x89\x88\xe9\x92\xa9\xe5\xad\x90\n")
    proc = subprocess.run(
        ["/bin/bash", "-c",
         'source "$1"; if _hook_self_refresh; then echo "RC=0 JUST=${_HOOK_JUST_REFRESHED}"; '
         'else echo "RC=1 JUST=${_HOOK_JUST_REFRESHED}"; fi',
         "_", str(SELF_REFRESH)],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8", env=_env(),
    )
    assert "JUST=1" in proc.stdout, (
        f"post-commit 漂移未被自愈（清单漏条？）：out={proc.stdout} err={proc.stderr}")
    assert dest.read_bytes() == (REPO_ROOT / "scripts" / "git-hooks" / "post-commit").read_bytes()


def _repo_with_real_hooks(tmp_path: Path, include_self_refresh: bool = False) -> Path:
    """夹具仓库：scripts/git-hooks/ 放**真实源件** + 装机脚本，并已完成一次初始提交。

    默认不带 self-refresh.sh：带了则钩子会先自愈一遍，把下面几条测试刻意改坏的安装态
    立刻刷回源码版本，委托/漂移判据就测不到了（需要自愈行为的用例显式 include）。
    """
    repo = tmp_path / "hooks-repo"
    src = repo / "scripts" / "git-hooks"
    src.mkdir(parents=True)
    for name in HOOK_NAMES:
        shutil.copy(REPO_ROOT / "scripts" / "git-hooks" / name, src / name)
    if include_self_refresh:
        shutil.copy(SELF_REFRESH, src / "self-refresh.sh")
    shutil.copy(INSTALLER, repo / "scripts" / "install-git-hooks.sh")
    _git(repo, "init", "-q", "--initial-branch=main")
    _git(repo, "add", "-A")
    assert _git(repo, "commit", "-q", "--no-verify", "-m", "init").returncode == 0
    _git(repo, "checkout", "-q", "-b", "feat")
    (repo / "incoming.txt").write_text("带入侧改动\n", encoding="utf-8")
    _git(repo, "add", "incoming.txt")
    assert _git(repo, "commit", "-q", "--no-verify", "-m", "feat1").returncode == 0
    _git(repo, "checkout", "-q", "main")
    (repo / "local.txt").write_text("本方改动\n", encoding="utf-8")
    _git(repo, "add", "local.txt")
    assert _git(repo, "commit", "-q", "--no-verify", "-m", "main1").returncode == 0
    return repo


def test_pre_merge_commit_delegates_to_installed_pre_commit(tmp_path: Path) -> None:
    """委托链路可执行（真件参与，不是桩）：合并派发时安装态 pre-commit 必须真被跑到。
    姿势=把安装态 pre-commit 换成退出码 3 的桩，跑真实 divergent merge：
    ① 桩有输出 → 委托确实落到 pre-commit；② 合并被拦停、HEAD 不动 → 委托的否决权有效。"""
    repo = _repo_with_real_hooks(tmp_path)
    assert _run_installer(repo).returncode == 0
    _installed(repo, "pre-commit").write_text(
        "#!/usr/bin/env bash\necho '[PROBE installed-pre-commit]'\nexit 3\n", encoding="utf-8")
    before = _head(repo)
    proc = _git(repo, "-c", f"core.hooksPath={repo / '.git' / 'hooks'}",
                "merge", "-m", "真实夹具合并", "feat")
    out = proc.stdout + proc.stderr
    assert proc.returncode != 0, "被委托的 pre-commit 红了，合并却仍建了提交"
    assert "[PROBE installed-pre-commit]" in out, f"pre-commit 未被委托执行：{out}"
    assert _head(repo) == before, "门禁红的合并仍推进了 HEAD"
    assert "MERGE_HEAD" in out, "未告知 MERGE_HEAD 保留 = 会话不知道修完直接 git commit 续跑"


# ==========================================================================
# ④ 跳账账本（待办 L63 子项①，post-commit 侧最小闭环）
# ==========================================================================
# 夹具用注入的分层清单（--stability-config），只有一条例外：post-commit 端到端那条走真实清单，
# 因为它测的正是「真实钩子位 + 真实 canon.d/stability.yaml」这条链路能否落地记账。

LEDGER_SCRIPT = REPO_ROOT / "scripts" / "git-hooks" / "no_verify_ledger.py"
POST_COMMIT_SRC = REPO_ROOT / "scripts" / "git-hooks" / "post-commit"
PRE_COMMIT_SRC = REPO_ROOT / "scripts" / "git-hooks" / "pre-commit"

_LEDGER_CFG = """version: 1
frozen:
  note: 夹具冻结层
  values:
    - src/frozen.ts
controlled:
  note: 夹具受控层
  values:
    - src/controlled/
volatile_skip_dirs:
  note: 夹具豁免目录
  values:
    - node_modules/
"""


@pytest.fixture()
def ledger_repo(tmp_path: Path) -> Path:
    """三层各有一个文件的夹具仓库（不带钩子，提交一律 --no-verify 以还原「跳过」现场）。"""
    repo = tmp_path / "ledger-repo"
    (repo / "src" / "controlled").mkdir(parents=True)
    (repo / "src" / "frozen.ts").write_text("冻结层基线\n", encoding="utf-8")
    (repo / "src" / "controlled" / "core.ts").write_text("受控层基线\n", encoding="utf-8")
    (repo / "src" / "plain.ts").write_text("活跃层基线\n", encoding="utf-8")
    _git(repo, "init", "-q", "--initial-branch=main")
    _git(repo, "add", "-A")
    assert _git(repo, "commit", "-q", "--no-verify", "-m", "init").returncode == 0
    (repo / "stability-fixture.yaml").write_text(_LEDGER_CFG, encoding="utf-8")
    return repo


def _commit_file(repo: Path, rel: str, msg: str, *args: str) -> subprocess.CompletedProcess:
    (repo / rel).write_text("改动内容 %s\n" % rel, encoding="utf-8")
    assert _git(repo, "add", rel).returncode == 0
    return _git(repo, "commit", "-q", "--no-verify", *args, "-m", msg)


def _run_ledger(repo: Path, ledger: Path, cfg: Path = None, commit: str = "HEAD"):
    args = [sys.executable, str(LEDGER_SCRIPT), "--repo", str(repo), "--commit", commit,
            "--ledger", str(ledger), "--quiet"]
    if cfg is not None:
        args += ["--stability-config", str(cfg)]
    return subprocess.run(args, cwd=str(REPO_ROOT), capture_output=True, text=True,
                          encoding="utf-8", env=_env())


def _ledger_entries(ledger: Path) -> list:
    if not ledger.exists():
        return []
    return [json.loads(ln) for ln in ledger.read_text(encoding="utf-8").splitlines() if ln.strip()]


def test_ledger_records_controlled_change_that_lost_its_marker(ledger_repo: Path,
                                                              tmp_path: Path) -> None:
    """①(a) 最小闭环：受控层改动 + `--no-verify`（标记缺席）→ 必须入账，且记录足以复核的字段。
    实测原型 874f59d8（18 项受控 + 1 项冻结、零标记）就是这一形。"""
    ledger = tmp_path / "ledger.log"
    proc = _commit_file(ledger_repo, "src/controlled/core.ts", "随手改动受控层")
    assert proc.returncode == 0, proc.stderr
    run = _run_ledger(ledger_repo, ledger, ledger_repo / "stability-fixture.yaml")
    assert run.returncode == 3, f"应检出欠账并入账（3），实得 {run.returncode}：{run.stderr}"
    entries = _ledger_entries(ledger)
    assert len(entries) == 1, entries
    e = entries[0]
    sha = _git(ledger_repo, "rev-parse", "HEAD").stdout.strip()
    assert e["sha"] == sha
    assert e["controlled_hits"] == ["src/controlled/core.ts"], e
    assert e["missing_markers"] == ["[STABLE-CORE]"], e
    assert e["merge"] is False and e["parents"] == 1, e
    assert "下一笔须补" in e["note"], e


def test_ledger_stays_quiet_when_marker_present(ledger_repo: Path, tmp_path: Path) -> None:
    """带 [STABLE-CORE] 的受控层改动不是欠账：账本必须为空——否则账本很快被噪声淹没，
    「下一笔须补」失去可执行性。"""
    ledger = tmp_path / "ledger.log"
    assert _commit_file(ledger_repo, "src/controlled/core.ts",
                        "受控层改动 [STABLE-CORE]").returncode == 0
    run = _run_ledger(ledger_repo, ledger, ledger_repo / "stability-fixture.yaml")
    assert run.returncode == 0, f"{run.returncode} {run.stdout}{run.stderr}"
    assert _ledger_entries(ledger) == []


def test_ledger_records_frozen_gap_even_when_stable_core_present(ledger_repo: Path,
                                                                tmp_path: Path) -> None:
    """①(a) 的判据精度：冻结层命中只认 [FROZEN-APPROVED:<理由>]，带 [STABLE-CORE] 不算补上。
    实测原型 18adae16（冻结 server/database/schema.ts，钩子建议 --no-verify → 照做 → 冻结标记失守）。"""
    ledger = tmp_path / "ledger.log"
    assert _commit_file(ledger_repo, "src/frozen.ts",
                        "漂移误报故绕过 [STABLE-CORE]").returncode == 0
    run = _run_ledger(ledger_repo, ledger, ledger_repo / "stability-fixture.yaml")
    assert run.returncode == 3, run.stderr
    entries = _ledger_entries(ledger)
    assert entries[0]["frozen_hits"] == ["src/frozen.ts"], entries
    assert entries[0]["missing_markers"] == ["[FROZEN-APPROVED:<理由>]"], entries


def test_ledger_ignores_active_layer_change(ledger_repo: Path, tmp_path: Path) -> None:
    """活跃层零命中 → 不入账（账本记的是标记闸欠账，不是提交流水）。"""
    ledger = tmp_path / "ledger.log"
    assert _commit_file(ledger_repo, "src/plain.ts", "活跃层改动").returncode == 0
    run = _run_ledger(ledger_repo, ledger, ledger_repo / "stability-fixture.yaml")
    assert run.returncode == 0, f"{run.returncode} {run.stdout}{run.stderr}"
    assert _ledger_entries(ledger) == []


def test_ledger_reads_merge_commit_via_first_parent(ledger_repo: Path, tmp_path: Path) -> None:
    """合并提交的进内容口径：merge 提交按 `diff <父1> <sha>` 取「相对本方 HEAD 的进内容」——
    `git show` 对合并提交默认不列文件，据此记账会把合并带进来的受控改动整笔漏掉。"""
    assert _git(ledger_repo, "checkout", "-q", "-b", "feat").returncode == 0
    assert _commit_file(ledger_repo, "src/controlled/incoming.ts", "带入受控改动").returncode == 0
    assert _git(ledger_repo, "checkout", "-q", "main").returncode == 0
    assert _commit_file(ledger_repo, "src/plain.ts", "本方活跃改动").returncode == 0
    merged = _git(ledger_repo, "merge", "--no-verify", "--no-ff", "-m", "随手合并", "feat")
    assert merged.returncode == 0, merged.stderr

    ledger = tmp_path / "ledger.log"
    run = _run_ledger(ledger_repo, ledger, ledger_repo / "stability-fixture.yaml")
    assert run.returncode == 3, f"合并带进来的受控改动没入账：{run.returncode} {run.stdout}"
    e = _ledger_entries(ledger)[-1]
    assert e["merge"] is True and e["parents"] == 2, e
    assert "src/controlled/incoming.ts" in e["controlled_hits"], e
    assert "src/plain.ts" not in e["files"], f"本方既有内容被算进进内容：{e['files']}"


def test_ledger_is_idempotent_by_sha(ledger_repo: Path, tmp_path: Path) -> None:
    """同一 sha 只记一次：post-commit 之外还有人手工补跑登记（或 amend 后重跑钩子），
    重复入账会让「欠了几笔」这个数字失真。"""
    ledger = tmp_path / "ledger.log"
    assert _commit_file(ledger_repo, "src/controlled/core.ts", "随手改动受控层").returncode == 0
    cfg = ledger_repo / "stability-fixture.yaml"
    assert _run_ledger(ledger_repo, ledger, cfg).returncode == 3
    again = _run_ledger(ledger_repo, ledger, cfg)
    assert again.returncode == 0, f"重复登记未被去重：{again.returncode}"
    assert len(_ledger_entries(ledger)) == 1


def _run_sweep(repo: Path, ledger: Path, cfg: Path, last: str, *extra: str):
    args = [sys.executable, str(LEDGER_SCRIPT), "--repo", str(repo), "--ledger", str(ledger),
            "--stability-config", str(cfg), "--last", last] + list(extra)
    return subprocess.run(args, cwd=str(REPO_ROOT), capture_output=True, text=True,
                          encoding="utf-8", env=_env())


def test_ledger_sweep_lists_every_debt_in_window(ledger_repo: Path, tmp_path: Path) -> None:
    """批量核销口（§七 乙）：扫窗口内全部提交、逐笔判标记，欠账一笔不落且打成可贴文档的台账。
    钩子位只管「刚发生的那一笔」，跨会话/跨工作树攒下的欠账此前无人能一次看全。"""
    cfg = ledger_repo / "stability-fixture.yaml"
    assert _commit_file(ledger_repo, "src/controlled/core.ts", "受控层改动").returncode == 0
    controlled_sha = _git(ledger_repo, "rev-parse", "HEAD").stdout.strip()
    assert _commit_file(ledger_repo, "src/plain.ts", "活跃层改动").returncode == 0
    plain_sha = _git(ledger_repo, "rev-parse", "HEAD").stdout.strip()
    assert _commit_file(ledger_repo, "src/frozen.ts", "冻结层改动 [STABLE-CORE]").returncode == 0
    frozen_sha = _git(ledger_repo, "rev-parse", "HEAD").stdout.strip()
    ledger = tmp_path / "sweep.log"
    run = _run_sweep(ledger_repo, ledger, cfg, "10", "--out", "table")
    assert run.returncode == 3, f"{run.returncode} {run.stdout}{run.stderr}"
    by_sha = {e["sha"]: e for e in _ledger_entries(ledger)}
    # 夹具的根提交本身就把三层文件一次带进来且零标记，按判据它同样是一笔欠账
    assert len(by_sha) == 3, f"窗口内欠账笔数不符：{list(by_sha)}"
    assert controlled_sha in by_sha and frozen_sha in by_sha, list(by_sha)
    assert plain_sha not in by_sha, "活跃层提交不得计账"
    assert by_sha[controlled_sha]["missing_markers"] == ["[STABLE-CORE]"]
    assert by_sha[frozen_sha]["missing_markers"] == ["[FROZEN-APPROVED:<理由>]"]
    for sha in by_sha:
        assert f"`{sha[:8]}`" in run.stdout, f"台账须点名该笔：{run.stdout}"
    assert "| sha | 时间 | 形态 |" in run.stdout, run.stdout
    # 去重：重复核销不得把账本刷爆（与单笔登记同口径）
    again = _run_sweep(ledger_repo, ledger, cfg, "10")
    assert again.returncode == 3 and len(_ledger_entries(ledger)) == 3, again.stdout


def test_ledger_sweep_window_is_bounded_and_dry_run_touches_nothing(ledger_repo: Path,
                                                                   tmp_path: Path) -> None:
    """`-n`/`--last` 必须有界：窗口放宽才看见旧账；`--dry-run` 只报告不落账本（核销演练不该污染）。"""
    cfg = ledger_repo / "stability-fixture.yaml"
    assert _commit_file(ledger_repo, "src/controlled/core.ts", "早先一笔欠账").returncode == 0
    assert _commit_file(ledger_repo, "src/plain.ts", "HEAD 只动活跃层").returncode == 0
    ledger = tmp_path / "sweep.log"
    tight = _run_sweep(ledger_repo, ledger, cfg, "1")
    assert tight.returncode == 0, f"--last 1 只看 HEAD，旧账不得被翻出：{tight.stdout}"
    assert not ledger.exists(), f"--last 1 无欠账却建了账本：{ledger}"
    wide = _run_sweep(ledger_repo, ledger, cfg, "10", "--dry-run")
    assert wide.returncode == 3, f"放宽窗口应看见那笔旧账：{wide.stdout}"
    assert _ledger_entries(ledger) == [], "dry-run 落了账本"


def test_ledger_default_path_is_gitignored() -> None:
    """账本默认落点必须落在 gitignored 目录：登记本身不该成为待提交的脏改动。"""
    mod = _load_ledger_module()
    proc = _git(REPO_ROOT, "check-ignore", "-q", mod.DEFAULT_LEDGER_REL)
    assert proc.returncode == 0, (
        f"默认账本路径 {mod.DEFAULT_LEDGER_REL} 未被 gitignore，登记会污染工作树")


def _load_ledger_module():
    spec = importlib.util.spec_from_file_location("app_no_verify_ledger", LEDGER_SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_post_commit_records_debt_end_to_end(tmp_path: Path) -> None:
    """真实链路（不注入清单）：装上真 post-commit 源件 → `git commit --no-verify` 改一个
    canon.d/ 下的文件（真实稳定性清单的受控层）→ 账本必须落在该仓库的 scripts/tmp/ 下，
    且提交结果不受影响。这条是「--no-verify 不再静默」的现场证明：跳过之后账本留得下痕迹。
    夹具的 scripts/lib 与 tools 用符号链接指回真实仓库（分层判定单源在那边），canon.d 是
    夹具自己的目录 + 只读链接进来的真实清单。"""
    repo = tmp_path / "e2e-repo"
    (repo / "canon.d").mkdir(parents=True)
    (repo / "scripts" / "git-hooks").mkdir(parents=True)
    os.symlink(REPO_ROOT / "scripts" / "lib", repo / "scripts" / "lib")
    os.symlink(REPO_ROOT / "tools", repo / "tools")
    os.symlink(REPO_ROOT / "canon.d" / "stability.yaml", repo / "canon.d" / "stability.yaml")
    shutil.copy(LEDGER_SCRIPT, repo / "scripts" / "git-hooks" / "no_verify_ledger.py")
    (repo / "canon.d" / "notes.md").write_text("基线\n", encoding="utf-8")
    _git(repo, "init", "-q", "--initial-branch=main")
    _git(repo, "add", "canon.d/notes.md")
    assert _git(repo, "commit", "-q", "--no-verify", "-m", "init").returncode == 0
    hooks = repo / ".git" / "hooks"
    shutil.copy(POST_COMMIT_SRC, hooks / "post-commit")
    (hooks / "post-commit").chmod(0o755)

    (repo / "canon.d" / "notes.md").write_text("改动且不带标记\n", encoding="utf-8")
    _git(repo, "add", "canon.d/notes.md")
    proc = _git(repo, "-c", f"core.hooksPath={hooks}", "commit", "--no-verify", "-m", "随手改动")
    assert proc.returncode == 0, f"post-commit 影响了提交结果：{proc.stdout}{proc.stderr}"
    ledger = repo / "scripts" / "tmp" / "no-verify-ledger.log"
    assert ledger.exists(), f"跳过的标记闸未留下账：{proc.stdout}{proc.stderr}"
    entries = _ledger_entries(ledger)
    assert entries[-1]["missing_markers"] == ["[STABLE-CORE]"], entries
    assert "canon.d/notes.md" in entries[-1]["controlled_hits"], entries


def test_post_commit_never_blocks_when_ledger_unavailable(tmp_path: Path) -> None:
    """非闸契约（fail-open）：登记脚本缺位 / 环境不全时 post-commit 一律 exit 0——
    登记缺席只是欠账不可见，绝不能反过来把提交拦死（那才是新增的故障面）。"""
    repo = tmp_path / "no-ledger-repo"
    repo.mkdir()
    _git(repo, "init", "-q", "--initial-branch=main")
    hooks = repo / ".git" / "hooks"
    shutil.copy(POST_COMMIT_SRC, hooks / "post-commit")
    (hooks / "post-commit").chmod(0o755)
    (repo / "a.txt").write_text("a\n", encoding="utf-8")
    _git(repo, "add", "a.txt")
    proc = _git(repo, "-c", f"core.hooksPath={hooks}", "commit", "--no-verify", "-m", "init")
    assert proc.returncode == 0, f"登记不可用却拦住了提交：{proc.stdout}{proc.stderr}"


# ==========================================================================
# ⑤ 绕过提示文案收窄（待办 L63 子项②）
# ==========================================================================


def _bypass_hint(layer_hit: str = None) -> str:
    """跑 pre-commit 的自检口（在自刷新与全部门禁之前 exit 0，不改本地安装态）。"""
    env = _env()
    env["HOOK_SELFTEST"] = "bypass_hint"
    if layer_hit is not None:
        env["HOOK_LAYER_HIT"] = layer_hit
    proc = subprocess.run(["/bin/bash", str(PRE_COMMIT_SRC)], cwd=str(REPO_ROOT),
                          capture_output=True, text=True, encoding="utf-8", env=env)
    assert proc.returncode == 0, f"自检口应 exit 0：{proc.returncode} {proc.stderr}"
    return proc.stdout + proc.stderr


def test_hint_withholds_no_verify_suggestion_when_layer_hit() -> None:
    """①(b) 命中冻结/受控层时不得再给「确需绕过请显式 git commit --no-verify」——
    该文案实测被会话照做并直接造成冻结标记失守（风险放大器）。"""
    out = _bypass_hint("1")
    assert "确需绕过请显式" not in out, out
    assert "标记闸静默失守" in out, out
    assert "post-commit" in out, f"命中时须告知跳过会入账（欠账可见）：{out}"


def test_hint_still_offers_explicit_bypass_on_zero_hit() -> None:
    """零命中（纯活跃层改动）时保留显式绕过建议：这条出路本身合法，收窄只针对标记层。"""
    assert "确需绕过请显式 git commit --no-verify" in _bypass_hint("0")
    assert "确需绕过请显式 git commit --no-verify" in _bypass_hint()


def test_no_verify_suggestion_has_exactly_one_site_in_pre_commit() -> None:
    """单点：绕过建议只允许出现在 `_bypass_hint` 里（其余站点全部改口）。
    散落文案 = 下一次改漏一处，命中冻结层时又原样喊出 --no-verify。"""
    code = [ln for ln in PRE_COMMIT_SRC.read_text(encoding="utf-8").splitlines()
            if not ln.lstrip().startswith("#")]
    hits = [ln for ln in code if "确需绕过请显式" in ln]
    assert len(hits) == 1, f"绕过建议出现了 {len(hits)} 处：{hits}"
    assert "_bypass_hint" in PRE_COMMIT_SRC.read_text(encoding="utf-8")


def test_layer_hit_detection_reuses_stability_single_source() -> None:
    """命中检测的清单必须是 canon.d/stability.yaml + scripts/lib/stability_common.py：
    钩子里再抄一份路径清单 = 第二事实源（清单漂移时提示分支与门禁分支各说各话）。"""
    text = PRE_COMMIT_SRC.read_text(encoding="utf-8")
    scan_at = text.find("stability_common")
    hit_at = text.find("_LAYER_HIT=1")
    assert scan_at > 0, "pre-commit 里找不到 stability_common 判定复用"
    assert hit_at > scan_at, "分层命中态不是由 stability_common 扫描填充的"
    frozen_values = _stability_values_of("frozen")
    copied = [v for v in frozen_values if v in text]
    assert copied == [], f"pre-commit 里出现了冻结层路径清单副本（第二事实源）：{copied}"


def _stability_values_of(layer: str) -> list:
    import yaml
    with open(REPO_ROOT / "canon.d" / "stability.yaml", encoding="utf-8") as f:
        raw = yaml.safe_load(f)
    return list(raw[layer]["values"])

