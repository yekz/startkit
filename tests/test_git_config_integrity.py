# -*- coding: utf-8 -*-
r"""共享 `.git/config` 完整性守卫（2026-10-02 建，老板裁「入册 P0＋当场加守卫」）。

守的是什么（事故原文，非推测）：
  2026-10-02 上午，主树 `.git/config` 被写成 `core.worktree=<scripts/tmp/pytest-tmp 夹具目录>`
  （同族前半程还有 `core.bare = true`）。成因＝有人跑全量 pytest 前 `export GIT_DIR/GIT_WORK_TREE`
  绕行，而 `tests/test_bootstrap_dev.py::_git_init_repo` 用 `dict(os.environ, ...)` 起 `git init`
  ⇒ 夹具的 git 子进程继承了指向**主仓**的这两个变量，`git init` 便把「工作树＝夹具临时目录」
  写进共享 config。后果量化＝主树裸跑 `git status` 当时假报 **3194 条变更**，谁在这窗口
  `git add -A` ＋提交，就可能把整库当「已删除」入库；同日另一枚夹具的 `git add/commit` 直接把
  主树索引污染成 85 条假删除＋3 条假新增。

两层：
  1) 现状层（检测）：共享 config 必须是「普通非裸仓库」——`core.worktree` 不得存在、
     `core.bare` 不得为 true。命中即红，且把「怎么修」写在断言消息里。
  2) 成因层（防回归）：`tests/conftest.py` 必须在导入期抹掉 ambient `GIT_DIR/GIT_WORK_TREE`
     等指向性变量（测试进程一律靠 `__file__` 认仓库根，不需要它们）；该语句被删即红。

防恒绿：现状层判据是纯函数 `_config_violations(text)`，第 3 例往里喂合成违规样本，
  断言它仍能计出违例（否则「把已批过滤整段删掉也能做没账」那类伪收敛在此同样成立）。
"""

import os
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 会被夹具 git 子进程继承、从而把写操作打到别处的指向性变量。
GIT_POINTER_ENV_KEYS = ("GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE")


def _shared_git_dir():
    """本仓的**共享** git 目录（linked worktree 也回到主 `.git`）。

    取 `--git-common-dir` 而非 `--absolute-git-dir`：后者在链接工作树里返回
    `.git/worktrees/<名>`，那份 config 天生带 `core.worktree`（合法），照它判必假红。
    """
    r = subprocess.run(
        ["git", "rev-parse", "--git-common-dir"],
        cwd=ROOT, capture_output=True, text=True, timeout=30,
    )
    assert r.returncode == 0, "git rev-parse --git-common-dir 失败（rc=%d）：%s" % (
        r.returncode, r.stderr.strip(),
    )
    path = r.stdout.strip()
    if not os.path.isabs(path):
        path = os.path.join(ROOT, path)
    return os.path.realpath(path)


def _config_violations(text):
    """扫共享 config 文本，返回违例描述列表（空＝干净）。

    解析口径刻意保守：只认 `[core]` 段下的 `worktree` / `bare` 两键，值按 git 的布尔近似
    （true/yes/on/1 视为真）。不引入 configparser 的写回副作用，也不管他人合法的 remote 段。
    """
    out = []
    section = ""
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith(("#", ";")):
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1].strip().lower()
            continue
        if section != "core" or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip().lower(), value.strip()
        if key == "worktree":
            out.append("core.worktree 被写进了共享 .git/config（值＝%r）⇒ 主树 git 会指到别的工作树" % value)
        elif key == "bare" and value.lower() in ("true", "yes", "on", "1"):
            out.append("core.bare = true（值＝%r）⇒ 主树不是工作树，git status / check-ignore 全线失真" % value)
    return out


def test_shared_git_config_is_a_normal_work_tree():
    """现状层：共享 `.git/config` 既不得带 `core.worktree`，也不得是裸仓库。"""
    git_dir = _shared_git_dir()
    cfg_path = os.path.join(git_dir, "config")
    assert os.path.isfile(cfg_path), "找不到共享 config：%s（判据失效即红，不许静默跳过）" % cfg_path
    with open(cfg_path, encoding="utf-8") as f:
        violations = _config_violations(f.read())
    assert not violations, (
        "%s\n修复＝先备份（cp %s /tmp/gitconfig.bak），再逐键撤订："
        "`git config --unset core.worktree` / `git config core.bare false`；"
        "成因见本档头注（夹具 git 子进程继承了 ambient GIT_DIR）。" % ("\n".join(violations), cfg_path)
    )


def test_violation_detector_still_catches_planted_config():
    """防恒绿：同一判据函数喂合成违规样本必须仍计出违例。"""
    planted = [
        ("[core]\n\tworktree = /tmp/fixture-tree\n\tbare = false\n", 1),
        ("[core]\n\tbare = true\n", 1),
        ("[core]\n\trepositoryformatversion = 0\n\tbare = Yes\n", 1),
        ("[core]\n\tbare = false\n[remote \"origin\"]\n\turl = x\n", 0),
        ("[core]\n\tworktree = \n", 1),
    ]
    for text, expected in planted:
        got = len(_config_violations(text))
        assert got == expected, "判据漂移：样本 %r 应计 %d 条违例，实得 %d" % (text, expected, got)


def test_conftest_scrubs_ambient_git_pointer_env():
    """成因层：tests/conftest.py 须在导入期抹掉 GIT_DIR／GIT_WORK_TREE 等指向性变量。

    静态判据而非运行时判据——运行时「环境里正好没有」既可能是修好了，也可能只是这次没人
    export，绿得没有信息量；钉住 conftest 那句 pop 才拦得住「把 scrub 删掉」的回归。
    """
    conftest = os.path.join(ROOT, "tests", "conftest.py")
    assert os.path.isfile(conftest), "tests/conftest.py 不存在（本守卫判据失效）"
    with open(conftest, encoding="utf-8") as f:
        text = f.read()
    for key in GIT_POINTER_ENV_KEYS:
        assert ('"%s"' % key) in text, (
            "tests/conftest.py 未清理 ambient %s ⇒ 夹具里 `git init`/`git add` 会继承它并打到"
            "主仓（2026-10-02 事故成因，见本档头注）" % key
        )
    assert not ("GIT_DIR" in os.environ), (
        "conftest 的 scrub 没生效：本测试进程仍带着 ambient GIT_DIR=%r" % os.environ.get("GIT_DIR")
    )
