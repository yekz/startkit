#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""冲突标记入库守卫（G-CM）——合并残留的 `<<<<<<<` / `=======` / `>>>>>>>` 不得进提交。

为什么需要它（2026-09-25 实证）：merge 提交 aeb3ad32 把 `miniprogram/pages/item/edit.wxml`
尾部的**半副**标记（裸 `=======` + `>>>>>>> 321e4e8f…`，没有 `<<<<<<<`）连同正文一起入库并
随 v0.5.92 体验版打包。半副形状能过关的三个理由，逐条对应本守卫的判据：
  ① review 习惯找 `<<<<<<<` → CM-1 把 `>>>>>>> ` / `||||||| ` 也当硬标记，缺一边也红；
  ② 改动来自对端、合并者不读其它区块 → 守卫扫**整个 staged 文件**而非本次 diff 行；
  ③ 全链路无一支守卫看这个形状 → 挂 pre-commit 的 `run_fast_gates`（零依赖区），
     且必须挂这里而非 pytest：本缺陷的触发面是「纯 merge 提交」，pytest 面会被
     docs-only 分支跳过（同 AUD-09 自我豁免闭环教训）。

CM-2 为何给裸 `=======` 加「同文件另有硬标记」的前提：markdown 的 setext 一级标题下划线、
  分节线都长这一行，无条件判红等于给文档提交造假红。`<<<<<<< ` / `>>>>>>> ` / `||||||| `
  三者在正常文本里没有合法用途，故顶格出现即红（缩进的出现形式视为引用示例，见测试 CM-2）。
"""
import os
import re
import subprocess
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 顶格才算标记：行首缩进的多数是文档里的引用示例（判据出处见本文件头注 CM-2 段）
HARD_RE = re.compile(r"^(<<<<<<<|>>>>>>>|\|\|\|\|\|\|\|)(\s|$)")
SPLIT_RE = re.compile(r"^={7}$")


def find_markers(text):
    """返回 [(行号 1-based, 该行内容)]：硬标记 + 同文件内的裸 `=======`。"""
    hard, split = [], []
    for idx, line in enumerate(text.splitlines(), start=1):
        if HARD_RE.match(line):
            hard.append((idx, line))
        elif SPLIT_RE.match(line):
            split.append((idx, line))
    if not hard:
        return []
    return sorted(hard + split)


def _read(path):
    """读文本；二进制／非法编码返回 None（不当违规，也不炸门禁）。"""
    try:
        with open(path, "rb") as fh:
            raw = fh.read()
    except OSError:
        return None
    if b"\x00" in raw:
        return None
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return None


def _display_path(path):
    r"""报告用路径：同盘取仓库相对路径，跨盘（Windows 上 C: 与 E: 之间）退回原绝对路径。

    os.path.relpath 在 Windows 上跨盘会抛 ValueError（path is on mount 'C:', start on 'E:'），
    而守卫的夹具常落在系统临时目录（与仓库不同盘符）—— 不能因此让守卫自己崩掉。
    """
    if not os.path.isabs(path):
        return path
    try:
        return os.path.relpath(path, ROOT)
    except ValueError:
        return path


def check_paths(paths):
    """逐文件检查，返回报告行（`相对路径:行号: 内容`）。"""
    report = []
    for path in paths:
        text = _read(path)
        if text is None:
            continue
        for lineno, line in find_markers(text):
            rel = _display_path(path)
            report.append("%s:%d: %s" % (rel, lineno, line[:70]))
    return report


def staged_paths():
    """本次 staged 的新增/修改文件（绝对路径，跳过已删除与子模块）。"""
    out = subprocess.run(
        ["git", "-c", "core.quotePath=false", "diff", "--cached", "--name-only",
         "-z", "--diff-filter=ACM"],
        cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    )
    paths = []
    for rel in out.stdout.decode("utf-8", "replace").split("\0"):
        if not rel:
            continue
        abs_path = os.path.join(ROOT, rel)
        if os.path.isfile(abs_path):
            paths.append(abs_path)
    return paths


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--staged" in argv:
        paths = staged_paths()
        mode = "--staged（%d 个文件）" % len(paths)
    else:
        paths = [a for a in argv if not a.startswith("-")]
        mode = "显式路径（%d 个文件）" % len(paths)
    report = check_paths(paths)
    if report:
        print("[check_conflict_markers] ❌ 检出未清理的 Git 冲突标记（模式：%s）：" % mode)
        for line in report:
            print("  %s" % line)
        print("[check_conflict_markers]   判据：顶格 `<<<<<<< ` / `>>>>>>> ` / `||||||| ` 单独出现即红；"
              "裸 `=======` 在同文件另有硬标记时一并报（半副残留是真实入库形状）。")
        print("[check_conflict_markers]   处置：逐处解冲突后重新 git add；"
              "确认是文档示例（非顶格）才不受本闸约束。")
        return 1
    print("[check_conflict_markers] ✅ 无冲突标记残留（模式：%s）" % mode)
    return 0


if __name__ == "__main__":
    sys.exit(main())
