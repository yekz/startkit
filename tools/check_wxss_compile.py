# -*- coding: utf-8 -*-
"""小程序 .wxss 语法闸：用微信官方 wcsc 编译器对源码做一次全量编译校验。

**为什么需要它**（本仓此前的五面静默盲区）：页级 .wxss 的**语法错**（不是风格、不是
token 有没有定义，而是「编译器读不下去」）在 `miniprogram` typecheck／lint／MP 桥／
Japa／根 pytest 五面全部静默——桥渲染刻意用 `compiler:'simulate'` 纯 JS 编译器，根侧
守卫只做正则取规则体，全链没有任何一处跑官方编译器。实测中招形态＝页面档头注释里写
`var(--sp-*/--font-*/--radius-*)`，其中 `*/` 正是 CSS 块注释的终止符，注释被提前闭合、
其后中文落进 CSS 记流，只有微信开发者工具会报 `unexpected`。判据与复现见
`docs/CHANGE_CHECKLIST-PITFALLS.md` §7.5（2026-10-05 wxss 注释 `*/` 条）。

**口径＝全量一次编译，禁逐件单跑**：wcsc 解析 `@import` 依赖「整表文件列表」，逐件
单跑会把 `app.wxss`（`@import "styles/themes/index.wxss"`）误判成语法错——实测逐件
单跑 rc=1 报 `path styles/themes/index.wxss not found`，全量口径 rc=0。本工具因此
只暴露全量入口（`--root` 给一个目录、一次把该目录下全部 .wxss 交给编译器）。

**文件顺序与 `-pc` 计数是官方封装的契约**（`miniprogram-compiler/src/wcsc.js`）：
同名 `.json` 存在的 .wxss 视为组件样式，必须排在列表头部，且 `-pc` 等于其件数——
微信开发者工具就是这么喂编译器的，照抄才不会把「编译器实际看到的形态」换掉。

用法：
  python tools/check_wxss_compile.py                 # 全量（默认 miniprogram/ 源码）
  python tools/check_wxss_compile.py --root <dir>    # 指定根（守卫的自证探针用）
退出码 0=通过 1=语法错／编译器不可用／扫描域为空／rc=0 但 stderr 非空
（四条一律红，禁静默放行；现盘 miniprogram 全量实测 stderr 为空 ⇒ 基线退 0）"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MP_DEFAULT = os.path.join(REPO_ROOT, "miniprogram")

# 三方产物／缓存目录不参与扫描：它们的 .wxss 不是本仓可修缺陷面（同 tools/check_ghost_tokens.py
# 排除 node_modules / miniprogram_npm 的口径）。`.build` 是测试编译缓存，当前不在 miniprogram/
# 下，列出仅为防御（将来若落进来，源码闸扫产物会把缓存抖动当成回归）。
SKIP_DIRS = {"node_modules", "miniprogram_npm", ".build"}

# 平台 → (官方件内的目录名, 可执行文件名)。路径全部相对仓库根拼，禁硬编码绝对路径；
# 运行时探测平台（范式同 scripts/deploy.sh 的 uname 分支、miniprogram-compiler/src/wcsc.js）。
_BIN_LAYOUT = {"win32": ("windows", "wcsc.exe"), "darwin": ("mac", "wcsc"), "linux": ("linux", "wcsc")}

# 编译器报错行形态（实测两种：首行带 `ERR: ` 前缀、后续行不带）：
#   ERR: pages/bad/index.wxss(1:36): unexpected `?` at pos 36
#   pages/bad2.wxss(1:39): unexpected token `*`
_POSITION_RE = re.compile(r"(?P<file>[^\s()]+)\((?P<line>\d+):(?P<col>\d+)\):\s*(?P<msg>.*)")


def _force_utf8_streams():
    """Windows cp936 控制台下打中文会抛 UnicodeEncodeError（成功路径也能假红，同
    scripts/secret_scan.py 的处置）；导入即生效，好让 pytest 断言消息里的中文也不炸。"""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


_force_utf8_streams()


def compiler_binary(root: str = MP_DEFAULT) -> str:
    """定位仓内已装的官方 wcsc 二进制（按 sys.platform 运行时探测，非硬编码）。

    默认锚在 `miniprogram/`——`miniprogram-compiler` 只装在那儿；`--root` 指到探针目录时
    仍用它，故探针根无需自带 node_modules（编译的工作目录仍是各自 root，相对路径语义不变）。
    """
    seg, name = _BIN_LAYOUT.get(sys.platform, ("linux", "wcsc"))
    return os.path.join(root, "node_modules", "miniprogram-compiler", "bin", seg, name)


def collect_wxss(root: str):
    """返回 (组件 .wxss 相对路径列表, 其余 .wxss 相对路径列表)，相对 root 且用 `/` 分隔。

    组件判定＝同目录同名 .json 存在（与官方封装 `getAllFiles` 逐字一致）。
    """
    comp, other = [], []
    for base, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for fn in sorted(files):
            if not fn.endswith(".wxss"):
                continue
            full = os.path.join(base, fn)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            side = os.path.join(base, fn[: -len(".wxss")] + ".json")
            (comp if os.path.isfile(side) else other).append(rel)
    return comp, other


def parse_positions(stderr_text: str):
    """从编译器 stderr 抽 (file, line, col, message)；抽不到返回空列表（调用方负责兜底）。"""
    out = []
    for m in _POSITION_RE.finditer(stderr_text):
        out.append({
            "file": m.group("file"),
            "line": int(m.group("line")),
            "col": int(m.group("col")),
            "message": m.group("msg").strip(),
        })
    return out


def compile_tree(root: str = MP_DEFAULT, binary: str | None = None):
    """对 root 下全部 .wxss 跑一次官方编译，返回 dict。

    键：`files`（件数）／`problems`（`文件:行:列 消息` 列表）／`raw_stderr`／`rc`／
    `note`（编译器不可用等硬失败原因，非空即代表本轮没跑成，调用方必须当失败处理）。
    """
    binary = binary or compiler_binary()
    comp, other = collect_wxss(root)
    files = comp + other
    if not files:
        return {"files": 0, "problems": [], "raw_stderr": "", "rc": None,
                "note": "扫描域为空：%s 下没找到任何 .wxss（根路径或排除目录写错＝防线裸奔，"
                        "本工具按失败处理，不返回『通过』）" % root}
    if not os.path.isfile(binary):
        return {"files": len(files), "problems": [], "raw_stderr": "", "rc": None,
                "note": "官方编译器二进制缺失：%s。它是 `miniprogram-compiler` 包内件，"
                        "装法＝`cd miniprogram && npm install --install-links=true`"
                        "（或 `bash scripts/bootstrap-dev.sh` 一次性补齐）。" % binary}

    # -db：输出编译产物（本工具不看内容，只看 rc/报错）；-pc：列表头部的组件件数
    args = [binary, "-db", "-pc", str(len(comp))] + files
    try:
        proc = subprocess.run(args, cwd=root, capture_output=True)
    except OSError as e:  # 不可执行／权限位丢失等：红，绝不静默
        return {"files": len(files), "problems": [], "raw_stderr": str(e), "rc": None,
                "note": "wcsc 无法执行：%s（%s）。macOS/Linux 克隆偶发丢可执行位，"
                        "`chmod +x %s` 后复跑。" % (e, binary, binary)}

    # 二进制 stderr 的字节不保证 UTF-8（Windows 会把消息里的多字节字符吐成替代符），
    # 一律 replace 解码；报错定位本身（文件名/行/列）是 ASCII，不受影响。
    err = proc.stderr.decode("utf-8", "replace")
    out = {"files": len(files), "problems": [], "raw_stderr": err, "rc": proc.returncode, "note": ""}
    positions = parse_positions(err)
    out["problems"] = ["%s:%d:%d %s" % (p["file"], p["line"], p["col"], p["message"]) for p in positions]
    if proc.returncode != 0 and not out["problems"]:
        # 编译器非 0 却没给出可定位的行：把原文整段端出来，禁「解析不到就当通过」。
        out["problems"] = ["<编译器未给出行列定位> rc=%s stderr=%s" % (proc.returncode, err.strip() or "<空>")]
    if proc.returncode == 0 and err.strip():
        # rc=0 但编译器开口：它说的话我们无法判定无害 ⇒ 一律当失败（现盘 miniprogram 全量
        # 实测 stderr 为空，故这条不影响基线；有噪声就是有人在喂编译器错误的表，别放行）。
        out["problems"] = ["<rc=0 但编译器 stderr 非空> %s" % err.strip()]
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="小程序 .wxss 官方编译器语法闸（全量口径）")
    ap.add_argument("--root", default=MP_DEFAULT, help="待编译目录（默认 miniprogram/）")
    args = ap.parse_args(argv)

    res = compile_tree(args.root)
    if res["note"]:
        print("[FAIL] wxss 编译校验未能运行：%s" % res["note"], file=sys.stderr)
        return 1
    if res["problems"]:
        print("[FAIL] wxss 语法错 %d 处（编译器 rc=%s，扫描 %d 件）：" % (
            len(res["problems"]), res["rc"], res["files"]), file=sys.stderr)
        for p in res["problems"][:50]:
            print("  " + p, file=sys.stderr)
        if len(res["problems"]) > 50:
            print("  …其余 %d 处略" % (len(res["problems"]) - 50), file=sys.stderr)
        return 1
    print("[OK] wxss 全量编译通过：%d 件，编译器 rc=0" % res["files"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
