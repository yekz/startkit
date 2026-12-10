"""钩子面 gitdir 解析守卫（linked worktree / Windows 盘符绝对路径两形）。

为什么单独一支文件、且**不**并入 tests/test_install_git_hooks_atomic.py：那支整文件
`skipif(os.name != "posix")`（它钉的是 inode 原子替换、fd 按偏移续读这类 POSIX 才成立的语义），
而本支钉的缺陷恰恰只在「非 POSIX 的 shell 环境」咬人——主仓绝对路径被当相对路径二次拼到工作树根
后面。守卫必须在出问题的平台上也能跑，所以不能挂进那支 POSIX-only 文件。

缺陷形状（现网实录）：`git merge` 收口时 pre-merge-commit 委托安装态 pre-commit，落点算成
`<工作树根>\\E:\\projects\\app\\scripts\\git-lock.py` 这类「根 + 主仓绝对路径」拼接串——python 报
No such file 后，钩子按 fail-closed 打「无法获取 git-agent 锁：另一会话正在提交」，门禁一个用例
未跑就把合并提交拦停，而报错把人指向「等一会儿重试」这个根本不存在的占用者。
根因＝`case` 只按首字符 `/` 判绝对路径。linked worktree 下 `git rev-parse --git-common-dir`
返回的是**主仓** gitdir，Git for Windows 给的是 `X:/…` 盘符形（非 `/` 开头）→ 落进「相对」分支被二次拼接。

三块判据：
① 形状单测（差分实测）：把真实 `scripts/git-hooks/pre-merge-commit` 实跑起来，PATH 上垫一枚假
   `git` 喂出五种 common-dir 形状（POSIX 绝对／盘符正斜杠／盘符反斜杠／相对 `.git`／空），
   断言算出的被委托件路径＝「绝对原样、只有相对才拼根」，且报错里不得出现「根+绝对」拼接串。
   绝对三形带「必不存在」叶段并加缺位前提——判据押的是安装态缺位，夹具若在位就成了替别的仓库跑门禁。
   子进程环境块必须剔掉继承来的 bash 导出函数（`_arch_util.env_without_shell_functions`）：
   safe-commit 包装层为拦截 `git add` 而 `export -f git`，函数优先于 PATH 会把垫片顶掉，
   门禁内于是解析到真实主仓的安装态 pre-commit（门禁内红、直调绿）；前提由
   `test_pmc_output_scrubs_inherited_shell_functions` 自证。
② 真实 linked worktree 端到端：临时主仓 + `git worktree add`，把源件装进公共 gitdir、放一枚
   桩 pre-commit，跑一次真 divergent merge，断言派发真的落到**公共** hooks（不是 worktree 私有
   gitdir）、桩的退出码原样上抛、合并提交被拦（MERGE_HEAD 保留）。
③ 同口径绊线：`pre-merge-commit`／`self-refresh.sh`／`scripts/git-lock`／`scripts/install-git-hooks.sh`
   四处 gitdir 解析必须都认盘符形——同一条解析只允许一个形状，谁把某一处退回 `/*)` 独档，本块即红。
④ `$0` 推导面绊线：`pre-commit` 的锁原语落点与门禁日志根必须先取 `$_REPO_ROOT_SR`（rev-parse 优先），
   且「锁原语脚本不在位」与「锁未取到」两条报错必须分型——否则一次合并被拦成「伪锁占用」、
   而日志写到另一棵树里，本树翻不到。
⑤ 求根单源绊线：`pre-commit` 注释以外的行零命中裸 `$REPO_ROOT`——该变量在本文件从未定义，
   `set -u` 命中即当场终止，崩点之后的全部腿（R2／SSOT／docs／pytest／Japa／两端 tsc）一概不跑。
⑥ fail-open 绊线：崩溃不得被当成「门禁通过」——EXIT trap 释放锁后须以「跑完旗标」自证终态，
   且脚本最后一条可执行语句就是置旗标（三条合法提前收尾各自置位）。
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from _arch_util import env_without_shell_functions, posix_path, resolve_bash

REPO_ROOT = Path(__file__).resolve().parent.parent
PMCSRC = REPO_ROOT / "scripts" / "git-hooks" / "pre-merge-commit"

# 裸 "bash" 在 Windows 上解析到 WSL 桩（不做 MSYS 路径换算，反斜杠被当转义符吃掉），
# 本支恰要在 Windows 上真跑 shell 件，故钉到自报非 Linux 内核的那枚（见 _arch_util.resolve_bash）。
BASH = resolve_bash()

# (喂给假 git 的 common-dir, 期望的被委托件路径模板, 是否绝对形)。`<ROOT>` 用临时工作树根代入。
# 绝对三形都带「必不存在」叶段：本块判据＝安装态缺位必 fail-closed，而现成路径可能在位
# （本机主仓恰在 `E:/projects/app`，MSYS 又把 `/e/…` 认成同一目录）——那样被委托件真的存在，
# 判据会漂成「替主仓真跑一遍门禁」。形状类别（POSIX 绝对／盘符正斜杠／盘符反斜杠）不变。
# 叶段一律取常量、禁掺 os.getpid() 一类进程随机值：它进了 parametrize 的 id，而 `pytest -n auto`
# 下每个 worker 各自 import 一次，id 就各自不同 → xdist 判「Different tests were collected
# between gw0 and gwN」，整个并行段连一个用例都不跑（缺位前提本就由 _bash_path_absent 现查硬保证）。
_ABSENT = "app-hook-guard-absent-probe"
_SHAPES = [
    ("/e/projects/%s/.git" % _ABSENT, "/e/projects/%s/.git" % _ABSENT, True),
    ("E:/projects/%s/.git" % _ABSENT, "E:/projects/%s/.git" % _ABSENT, True),
    ("E:\\projects\\%s\\.git" % _ABSENT, "E:\\projects\\%s\\.git" % _ABSENT, True),
    (".git", "<ROOT>/.git", False),
    ("", "<ROOT>/.git", False),
]


def _pmc_output(tmp_path: Path, root: str, common: str) -> tuple[int, str]:
    """PATH 垫片把 git 的两个 rev-parse 换成给定形状，实跑真实 pre-merge-commit 源件。

    临时「仓库根」里刻意不放 scripts/git-hooks/self-refresh.sh：源件对它的检查是 `[ -f ]`，
    缺位即跳过自刷新段——本块只观测解析段，不带装机副作用。被委托件也刻意不放：让它走到
    fail-closed 分支，把算出来的路径逐字打印出来（那正是本块的观测面）。

    垫片必须在**最终执行源件的那枚 bash 内**导出，且源件用 `. `（source）而非 `exec "$BASH" 源件`：
    新起的 bash 会按 Windows 环境块重建 PATH，把自己 `/mingw64/bin` 排到最前，先前导出的垫片被降到
    第 4 位，真 git 抢在垫片之前命中，喂进去的形状变成主仓实测值（守卫于是替主仓真跑一遍全量门禁）。
    本机四形实测（Git Bash，垫片回显 SHIM）＝外层 export＋`exec bash 件` ❌／外层 export＋`. 件` ✅／
    `exec bash -c` 内 export＋`. 件` ✅／`exec bash -c` 内 export＋`exec bash 件` ❌。
    POSIX 下两种写法等价（无 PATH 重建这一步）。

    环境块必须过 `env_without_shell_functions()`：bash 解析命令时函数优先于 PATH，
    `scripts/git-lock` 的 safe-commit 包装层 `export -f git`（拦截 pre-commit 内的 `git add`）
    会随环境进 pytest 子进程 → PATH 垫片被那枚函数抢位 → 本块在门禁内解析到真实主仓的
    安装态 pre-commit，等于守卫替主仓再跑 1 次全量门禁（门禁内红、直调绿）。故这里连
    ambient 的导出函数一起剔掉，只留可执行文件解析。
    """
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    shim = bin_dir / "git"
    shim.write_text(
        "#!/bin/sh\n"
        "case \"$*\" in\n"
        f"  *--show-toplevel*) printf '%s\\n' '{root}' ;;\n"
        f"  *--git-common-dir*) printf '%s\\n' '{common}' ;;\n"
        "  *) exit 0 ;;\n"
        "esac\n",
        encoding="utf-8",
    )
    shim.chmod(0o755)
    # 源件由同一枚 bash `. `（source）执行：仓库里的源件按设计是 644（+x 由 scripts/install-git-hooks.sh
    # 在拷进 .git/hooks 的那份副本上补），`exec` 会拿到 rc 126「Permission denied」；判据（fail-closed
    # 且报错逐字给出被委托件路径）与执行位无关。`exec "$BASH" 源件` 同样能绕开执行位，但它会另起一枚
    # bash 重建 PATH 并把垫片降位（见上方四形实测），故此处只能是「导出垫片」与「跑源件」同进程。
    inner = 'export PATH="%s:$PATH"; . "%s"' % (posix_path(bin_dir), posix_path(PMCSRC))
    proc = subprocess.run(
        [BASH, "-c", inner],
        cwd=root,
        env=env_without_shell_functions(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.returncode, proc.stdout + proc.stderr


def _bash_path_absent(path: str) -> bool:
    """按被测 shell 的口径判「该路径不存在」——夹具的缺位性必须是硬前提，不能靠运气。"""
    r = subprocess.run([BASH, "-c", '[ ! -e "%s" ]' % path.replace("\\", "/")],
                       capture_output=True, text=True, timeout=30)
    return r.returncode == 0


@pytest.mark.parametrize(
    "common, template, is_abs", _SHAPES, ids=[s[0].replace("\\", "_") or "<empty>" for s in _SHAPES]
)
def test_shape1_delegate_path_recognizes_absolute_forms(tmp_path, common, template, is_abs):
    root = str(tmp_path / "wt")
    Path(root).mkdir(parents=True, exist_ok=True)

    rc, out = _pmc_output(tmp_path, root, common)

    # fail-closed：被委托件不在位必须拦停（静默跳门禁比提交失败危险）。
    assert rc == 1, f"应 fail-closed 退出 1，实得 rc={rc}\n{out}"
    expected = f"{template.replace('<ROOT>', root)}/hooks/pre-commit"
    assert f"（{expected}）" in out, f"报错里没有出现逐字被委托件路径 {expected!r}：\n{out}"
    if is_abs:
        assert _bash_path_absent(expected), (
            "夹具的被委托件在本机竟然存在（%s）——本块判据（缺位必拦）不成立，"
            "须换 _ABSENT 叶段 naming，禁让守卫替真实仓库跑门禁" % expected
        )
    if is_abs and not common.startswith("/"):
        # 坏形必抓：盘符绝对形被当相对路径二次拼到工作树根后面（原缺陷逐字形状）。
        joined = f"{root}/{common}"
        assert joined not in out, f"主仓绝对路径被二次拼到工作树根：{joined}\n{out}"


def test_pmc_output_scrubs_inherited_shell_functions(tmp_path):
    """块① 的前提自证：bash 解析命令时函数优先于 PATH，剔除导出函数后 PATH 垫片才赢。

    毒形状取自 `scripts/git-lock` 的 safe-commit 包装层（`export -f git` 拦截 `git add`）。
    不剔则本文件的夹具形状在主仓里被真 git 顶掉，守卫从「判解析」漂成「替别的仓库跑门禁」。
    本机实测（bash 3.2.57）＝裸调用形注入的函数赢、`exec` 形垫片赢，故对照组按裸调用写；
    剔除导出函数后两种形都拿到垫片。
    """
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    shim = bin_dir / "git"
    shim.write_text('#!/bin/sh\necho SHIM_WINS\n', encoding="utf-8")
    shim.chmod(0o755)
    # 裸调用 `git`，不写 `exec git`：bash 3.2.57 实测 `exec` 直接走 PATH、不经函数，
    # 写成 exec 会让对照组永远拿到垫片 → 判据空转。被测件里 `git rev-parse` 正是裸调用形。
    inner = 'export PATH="%s:$PATH"; git status' % posix_path(bin_dir)

    poisoned = dict(os.environ)
    poisoned["BASH_FUNC_git%%"] = "() { echo EXPORTED_FUNC_WINS ; }\n"
    with_func = subprocess.run([BASH, "-c", inner], env=poisoned,
                               capture_output=True, text=True, encoding="utf-8")
    without = subprocess.run([BASH, "-c", inner], env=env_without_shell_functions(poisoned),
                             capture_output=True, text=True, encoding="utf-8")

    assert "EXPORTED_FUNC_WINS" in with_func.stdout, (
        "对照组不成立：本机 bash 未把环境里的导出函数抢在 PATH 之前，"
        "本块前提（必须剔函数）无法取证：%r" % (with_func.stdout + with_func.stderr))
    assert "SHIM_WINS" in without.stdout, (
        "剔除导出函数后垫片仍未赢（判据本体失效）：%r"
        % (without.stdout + without.stderr))


def test_shape2_linked_worktree_dispatch_lands_on_common_hooks(tmp_path):
    """真实 linked worktree：合并提交经 pre-merge-commit 派发到公共 gitdir 的安装态 pre-commit。"""
    main = tmp_path / "main"
    main.mkdir()
    wt = tmp_path / "wt"

    def run(args, cwd, check=True):
        proc = subprocess.run(
            ["git", *args], cwd=str(cwd), capture_output=True, text=True, encoding="utf-8"
        )
        if check and proc.returncode != 0:
            pytest.fail(f"git {' '.join(args)} rc={proc.returncode}\n{proc.stdout}\n{proc.stderr}")
        return proc

    def git(args, cwd=main, check=True):
        return run(args, cwd, check)

    git(["init", "-q", "."])
    git(["config", "user.email", "guard@example.invalid"])
    git(["config", "user.name", "guard"])
    # 分支名不假设 master/main：init.defaultBranch 因机而异，取实际 HEAD。
    base_branch = git(["symbolic-ref", "--short", "HEAD"]).stdout.strip()
    (main / "f.txt").write_text("base\n", encoding="utf-8")
    git(["add", "f.txt"])
    git(["commit", "-q", "-m", "base"])

    # 两侧分叉 ⇒ merge 必建合并提交（fast-forward 不建提交、零钩子，钉不住派发面）。
    # 两侧改**不同文件**：内容冲突会让 git merge 在建合并提交之前就中止，钩子根本不派发。
    (main / "f.txt").write_text("base\nlocal\n", encoding="utf-8")
    git(["commit", "-q", "-am", "local"])
    git(["checkout", "-q", "-b", "other", "HEAD~1"])
    (main / "other.txt").write_text("remote\n", encoding="utf-8")
    git(["add", "other.txt"])
    git(["commit", "-q", "-m", "remote"])
    git(["checkout", "-q", base_branch])

    # 装真实源件 + 桩 pre-commit（桩只自证被以哪个路径调用，并回一个可识别的退出码）。
    hooks = Path(git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.strip())
    hooks = hooks / "hooks"
    hooks.mkdir(exist_ok=True)
    (hooks / "pre-merge-commit").write_text(PMCSRC.read_text(encoding="utf-8"), encoding="utf-8")
    (hooks / "pre-merge-commit").chmod(0o755)
    stub = hooks / "pre-commit"
    stub.write_text('#!/usr/bin/env bash\necho "STUB-RAN $0"\nexit 42\n', encoding="utf-8")
    stub.chmod(0o755)

    git(["worktree", "add", "-q", str(wt), "-b", "wt-guard"])
    proc = git(["merge", "--no-ff", "-m", "guard merge", "other"], cwd=wt, check=False)

    out = proc.stdout + proc.stderr
    # 桩非 0 ⇒ 合并提交被拦；钩子侧的 fail-closed 文案必须出现在派发链路上。
    assert proc.returncode != 0, f"桩 pre-commit 回 42 却没拦住合并提交：\n{out}"
    assert "STUB-RAN" in out, f"pre-merge-commit 未派发到安装态 pre-commit：\n{out}"
    assert "合并门禁未通过" in out, f"未走 pre-merge-commit 的拦停分支：\n{out}"
    delegate = out.split("STUB-RAN", 1)[1].splitlines()[0].strip()
    # 比的是「同一个文件」而非「同一串字面量」：Windows 下 git 交出的钩子路径是正斜杠形
    # （`C:/…`），Path 造出来是反斜杠形（`C:\…`）；POSIX 下 normcase/normpath 恒等，判据不变。
    assert os.path.normcase(os.path.normpath(delegate)) == os.path.normcase(
        os.path.normpath(str(stub))
    ), f"派发落点不是公共 gitdir 的钩子（得到 {delegate}）"
    merge_head = subprocess.run(
        ["git", "-C", str(wt), "rev-parse", "--git-path", "MERGE_HEAD"],
        capture_output=True, text=True,
    ).stdout.strip()
    assert Path(merge_head).is_file(), f"拦停后未保留 MERGE_HEAD（合并状态被吞）：{merge_head}"


@pytest.mark.parametrize(
    "rel",
    [
        "scripts/git-hooks/pre-merge-commit",
        "scripts/git-hooks/self-refresh.sh",
        "scripts/git-lock",
        "scripts/install-git-hooks.sh",
    ],
)
def test_shape3_all_gitdir_resolvers_recognize_drive_absolute(rel):
    """同口径绊线：四处 gitdir 解析都得认盘符绝对形，禁退回「首字符是 / 才算绝对」的独档。"""
    text = (REPO_ROOT / rel).read_text(encoding="utf-8")
    assert "--git-common-dir" in text, f"{rel} 已不再用 git-common-dir 定位钩子／锁落点"
    assert "[A-Za-z]:" in text, (
        f"{rel} 的 gitdir 绝对性判据退回 POSIX 独档：Windows 盘符绝对路径（X:/… 或 X:\\…）会被"
        "当相对路径二次拼到工作树根后，合并提交将被 fail-closed 误拦成「另一会话持锁」"
    )


def test_shape4_pre_commit_lock_and_log_roots_not_derived_from_argv0():
    """`$0` 推导只许当兜底：钩子装在公共 gitdir，linked worktree 下 $0 推导＝主仓工作树根。

    锁原语与门禁日志两处落点若按 `$0` 单独求根，一个会把合并提交拦成「伪锁占用」，另一个把日志
    写到另一棵树里（出事时在本树翻不到）。两处都必须先取 `$_REPO_ROOT_SR`（rev-parse 优先）。
    """
    text = (REPO_ROOT / "scripts" / "git-hooks" / "pre-commit").read_text(encoding="utf-8")
    assert '_HOOK_LOCK_DIR="$_REPO_ROOT_SR"' in text, "锁原语落点退回按 $0 单独求根"
    assert '_HOOK_LOG_ROOT="$_REPO_ROOT_SR"' in text, "门禁日志根退回按 $0 单独求根"
    # 报错分型：脚本不在位 ≠ 锁被占（原文案把两者混成一句，实测把人往「等一会儿重试」引）。
    assert "这不是「另一会话正在提交」" in text, "锁原语不在位的报错未与「锁被占」分型"


def test_shape5_pre_commit_has_no_undefined_repo_root_reference():
    """求根单源绊线：`pre-commit` 里求仓库根只许用 `$_REPO_ROOT_SR`，禁裸 `$REPO_ROOT`。

    该变量在本文件从未定义 ⇒ `set -u` 命中当场终止：崩点之后的 R2／SSOT／docs／pytest／Japa／
    两端 tsc 腿一概不跑，而 trap 又把退出码吞成 0（见 shape6），提交于是带着「门禁静默失效」落库。
    判据取注释以外的行零命中——注释里点名该变量做说明是合法的（头注就是这么写的）。
    """
    text = (REPO_ROOT / "scripts" / "git-hooks" / "pre-commit").read_text(encoding="utf-8")
    hits = [
        f"{no}:{line.strip()[:70]}"
        for no, line in enumerate(text.splitlines(), 1)
        if "$REPO_ROOT" in line and not line.lstrip().startswith("#")
    ]
    assert not hits, "pre-commit 直引了未定义的 $REPO_ROOT（应取 $_REPO_ROOT_SR）：" + "；".join(hits)


def test_shape6_pre_commit_crash_cannot_report_green():
    """fail-open 绊线：本机 bash 把「装了 EXIT trap 后中途 fatal error」的退出码报成 0。

    实测（darwin bash 3.2.57）：同一崩点无 trap 时 rc=1，装 trap 后 trap 里的 `$?` 与最终码都是 0
    ——git 读到「钩子成功」，崩点之后的门禁腿全部静默不跑。故终态改由「跑完旗标」自证：
    trap 见 rc=0 且旗标未置位即强制改判失败；三条合法提前收尾（自检口／纯 .md／已验证标记一致）
    与脚本末尾各自置位，显式 exit 1 的失败腿照原码回写、语义不变。
    """
    text = (REPO_ROOT / "scripts" / "git-hooks" / "pre-commit").read_text(encoding="utf-8")
    assert "_GATE_COMPLETED=0" in text, "跑完旗标初始化缺失"
    assert '_gate_done() { _GATE_COMPLETED=1; }' in text, "置旗标函数缺失"
    assert 'if [ "$_rc" -eq 0 ] && [ "${_GATE_COMPLETED:-0}" != "1" ]; then' in text, (
        "EXIT trap 不再以「rc=0 而旗标未置位」判中途崩溃＝fail-open 防线撤除"
    )
    assert "门禁未跑到底" in text, "崩溃改判失败的报错文案缺失"
    executable = [line.strip() for line in text.splitlines()
                  if line.strip() and not line.lstrip().startswith("#")]
    assert executable[-1] == "_gate_done", (
        "脚本最后一条可执行语句不是置旗标＝「跑到底」自证锚点漂移，崩溃可能被误判成成功"
    )
    assert len([line for line in executable if line == "_gate_done"]) >= 4, (
        "合法提前收尾处（自检口／纯 .md／已验证标记／末尾）的置旗标少于 4 处＝某条放行路径未自证"
    )
