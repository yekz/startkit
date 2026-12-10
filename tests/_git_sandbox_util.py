# -*- coding: utf-8 -*-
"""git 沙箱的「模板 ＋ 快照」加速器（2026-10-11 第六效率批）。

背景（实测依据）：`tests/test_git_lock.py` 的 `sandbox` 夹具每个用例都要从零建一套
「bare origin + 主仓 + 3 条 config + seed 提交 + remote add + push -u + stub 钩子」，
即 ~10 次 git 子进程；本批现查 setup 段 0.15–0.20s／例，19 例合计 **3.2s of 13.1s**
（该文件是全仓单跑榜首）。同一形状被逐例重复构建 = 纯浪费。

做法：同一套沙箱形状**只构建一次**（session 级模板），逐例把 `<tpl>/repo` 与 `<tpl>/origin.git`
整份内容复制到该例自己的 `tmp_path`，再把 `.git` 下文本件里指向模板落点的绝对路径改写到新落点
（唯一的绝对路径落点就是 remote url）。

为什么安全：git 仓库是自包含目录，`.git/objects` 存内容哈希、refs 存 sha、reflog 存消息，
均不含工作目录绝对路径；换目录不改变仓库状态。等价性由
`tests/test_git_lock.py::test_snapshot_sandbox_is_git_state_identical_to_scratch_build`
逐条对拍钉死（status／log 形态／ls-tree／remote -v／local config／钩子件字节）。

为什么禁硬链接：`shutil.copytree(copy_function=os.link)` 更快，但测试里 `write_text` 是
**原地截断写**（`open(...,"w")`），一旦与模板共享 inode 就会把模板的 seed 文件写穿，
污染后续所有用例——跨用例串味的排查成本远高于省下的一二十毫秒，故只许内容复制。
"""
from __future__ import annotations

import os
from pathlib import Path
from shutil import copytree

# 快照时跳过的子目录：git 对象库是 zlib 压缩的内容哈希，既不可能含模板绝对路径，
# 逐文件扫描纯属浪费（复制仍照做，只是不做路径改写扫描）。
_SKIP_REWRITE_DIRS = frozenset({"objects"})
# 单件改写上限：超过即视为二进制/对象类文件，不读（防误伤）。
_MAX_REWRITE_BYTES = 1 << 20


def _retarget(root: Path, old: str, new: str) -> int:
    """把 `root` 下 `.git` 文本件里的旧落点绝对路径改写为新落点，返回改写处数。"""
    git_dirs = [root / ".git"] if (root / ".git").is_dir() else [root]  # bare 库自身即 gitdir
    hits = 0
    for gd in git_dirs:
        for dirpath, dirnames, filenames in os.walk(gd):
            dirnames[:] = [d for d in dirnames if d not in _SKIP_REWRITE_DIRS]
            for fn in filenames:
                p = Path(dirpath) / fn
                try:
                    if p.stat().st_size > _MAX_REWRITE_BYTES:
                        continue
                    data = p.read_bytes()
                except OSError:
                    continue
                if old.encode() not in data:
                    continue
                p.write_bytes(data.replace(old.encode(), new.encode()))
                hits += 1
    return hits


def snapshot(template_root: Path, dest_root: Path,
             *, repo_name: str = "repo", origin_name: str = "origin.git") -> tuple[Path, Path]:
    """从 session 模板整份复制出一例独立沙箱，返回 `(repo, origin)`。

    `template_root` 下须有 `repo_name`／`origin_name` 两个目录（由 `_build_sandbox` 一类构建器产出）；
    复制到 `dest_root` 后把模板绝对路径改写为 `dest_root` 绝对路径。
    改写处数为 0 时直接抛错——那意味着模板里根本没有待改写的 remote url（形态变了），
    静默返回会让后续 `git push` 打到模板的 origin 上（跨用例串味，比慢更糟）。
    """
    old = str(template_root)
    new = str(dest_root)
    repo = dest_root / repo_name
    origin = dest_root / origin_name
    dest_root.mkdir(parents=True, exist_ok=True)
    copytree(template_root / origin_name, origin)
    copytree(template_root / repo_name, repo)
    n = _retarget(repo, old, new)
    if n == 0:
        raise RuntimeError(
            f"快照未改写任何绝对路径（模板 {old} → 落点 {new}）——"
            "沙箱形态或 remote url 落点已变，禁用本加速器，退回从零构建"
        )
    return repo, origin
