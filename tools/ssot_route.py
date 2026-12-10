#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ssot_route.py — pre-commit SSOT 守卫路由（纯决策，可 pytest 自证）。

把 pre-commit 的「staged 文件 → 守卫命令序列」路由从 bash 抽成纯 Python 函数：
- bash 只做执行（读本脚本输出的命令序列逐条跑）
- pytest 直接测 route_staged()——「守卫的守卫」：证明路由决策正确（哪个文件变
  触发哪个守卫组合、顺序、范围），而不是靠手工模拟。

精确路由原则（2026-08-20 v4，用户三连追问收敛）：
- 只圈「变更的定义源 + 直接对账对象」，不把所有定义源圈上
- 「全量」只在 _base（共同契约基座）变时必要（规则⑥「主题差异块 ⊆ _base 契约」
  是每个主题都依赖的不变量）；canon.d 变只对账其直接消费方
- 顺序执行：canon.d 与 themes/X 可能同时变，都要验（不能 if/elif 短路）

用法：printf 'path1\npath2\n' | python tools/ssot_route.py
输出：每行一个守卫命令（相对仓库根），空输出 = 无需扫描
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from canon_schema import load_guards  # noqa: E402

_ROUTE = load_guards()["route"]
THEMES_DIR = _ROUTE["themes_dir"]
# 业务扫描扩展名（与 pre-commit 的 _DRIFT_FILES 口径一致）
DRIFT_EXTS = tuple(_ROUTE["drift_exts"])
SKIP_FRAG = tuple(_ROUTE["skip_frag"])


def is_canon_change(f):
    return f == "canon.yaml" or f.startswith("canon.d/")


def is_base_change(f):
    return f == f"{THEMES_DIR}/_base.wxss"


def theme_of(f):
    """themes/X.wxss → X；非主题文件 → None。"""
    if f.startswith(THEMES_DIR + "/") and f.endswith(".wxss"):
        name = f[len(THEMES_DIR) + 1:-5]
        if name and name != "_base" and name != "index":
            return name
    return None


def is_drift_file(f):
    if not f.endswith(DRIFT_EXTS):
        return False
    return not any(s in f for s in SKIP_FRAG)


def route_staged(files, new_files=None):
    """输入 staged 文件列表，返回守卫命令序列（相对仓库根，顺序执行）。

    files: 变更文件路径列表（git 风格，如 "miniprogram/styles/themes/red-obsidian.wxss"）。
    new_files: 新增文件路径集合（git 状态 A）——新增定义源需全量清单对账
    （check_theme_whitelist 双向：目录有而 canon 无 → 未登记白名单，必须全量抓）。

    返回格式：[(cmd_str, desc), ...]；空列表 = 无需扫描。
    """
    files = [f.replace("\\", "/") for f in files if f]
    new_files = {f.replace("\\", "/") for f in (new_files or [])}
    cmds = []

    # ① canon.d 契约源变更 → 契约对账（validate_design --canon）+ 值漂移全仓
    #    （canon 全局事实值变了，需全仓找消费方旧值漂移；canon 不是渲染定义源，
    #     不跑 check_ghost）
    if any(is_canon_change(f) for f in files):
        cmds.append(("tools/validate_design.py --canon",
                     "canon 契约对账（coreTokens/白名单/组件/chrome ↔ 消费方）"))
        cmds.append(("tools/validate_canon.py",
                     "canon 值漂移全仓扫描（全局事实值变更后找旧值消费方）"))

    # ② _base 基层变更 → validate_design 全量（唯一「圈所有主题」场景：共同基座）
    if any(is_base_change(f) for f in files):
        cmds.append(("tools/validate_design.py",
                     "_base 基层变更，所有主题差异块 ⊆ 契约重验"))

    # ③ themes/X 变更：
    #    - 新增主题文件（A 状态）→ validate_design 全量（清单对账发现未登记白名单）
    #    - 修改 → 只圈变更的主题（差异块 ⊆ 契约 + 幽灵 + 漂移）
    themes = sorted({t for f in files if (t := theme_of(f))})
    new_themes = sorted({t for f in new_files if (t := theme_of(f))})
    if new_themes:
        cmds.append(("tools/validate_design.py",
                     f"新增主题 {new_themes} 全量清单对账（未登记白名单检测）"))
    for t in themes:
        tf = f"{THEMES_DIR}/{t}.wxss"
        cmds.append((f"tools/validate_design.py --theme {t}",
                     f"主题 {t} 差异块 ⊆ 契约"))
        cmds.append((f"tools/check_ghost_tokens.py --files {tf}",
                     f"主题 {t} 幽灵 token 引用"))
        cmds.append((f"tools/validate_canon.py --files {tf}",
                     f"主题 {t} canon 值漂移"))

    # ④ 其余业务文件（含 app.wxss / 组件 / 页面 / 文档）→ 双增量
    #    （排除 canon/_base/themes 已处理文件，避免重复扫描）
    handled = {"canon.yaml", "canon.d/"} | {f"{THEMES_DIR}/_base.wxss"}
    handled |= {f"{THEMES_DIR}/{t}.wxss" for t in themes}
    remain = [f for f in files if is_drift_file(f)
              and not is_canon_change(f) and f not in handled
              and not f.startswith(THEMES_DIR + "/")]
    if remain:
        cmds.append(("tools/validate_canon.py --files " + " ".join(remain),
                     "业务文件 canon 值漂移（增量）"))
        wxss = [f for f in remain if f.endswith(".wxss")]
        if wxss:
            cmds.append(("tools/check_ghost_tokens.py --files " + " ".join(wxss),
                         "业务 wxss 幽灵 token 引用（增量）"))
        # 页面 wxss → 页面扫描规则（⑦ 标题收口 / ⑨ 布局原语）。
        #  补：此前页面 wxss 只走 check_ghost_tokens，⑦ 只在 canon/_base/主题变更
        # 或 pytest 全量时才跑，页面侧长期无守卫；本次新增的 ⑨ 同属该盲区。
        page_wxss = [f for f in wxss if "/pages/" in f]
        if page_wxss:
            cmds.append(("tools/validate_design.py --pages",
                         "页面布局原语 / 标题收口（页面 wxss 变更）"))
        # 弹层底部主按钮间距守卫（建）：弹层 wxml 结构变更、或任一 wxss 变更
        # （判定跨「wxml 弹层结构 × 页面/组件 wxss 间距声明」——组件根类 margin-bottom 与
        # 前兄弟的页面类 margin-bottom 都是间距来源）→ 全量重扫。
        # 取全量而非增量的理由：105 个 wxml 纯正则解析 < 0.3s，而增量口径必漏——
        # 改一个组件的根间距要重验所有弹层，改一个页面 wxss 也要重验该页所有弹层。
        touched_structure = [f for f in remain if f.endswith((".wxml", ".wxss"))]
        if touched_structure:
            cmds.append(("tools/validate_sheet_action_gap.py",
                         "弹层底部按钮间距（弹层结构 / wxss 间距声明变更，全量）"))

    # ⑤ 弹层样式规范守卫（tools/validate_dialog_style.py，决策三 A 建）：
    #    页面/组件 wxss 变更判规则①②③④；页面 index.wxml 与 index.json 变更判规则⑤
    #    （横屏页门面几何注入）——判据跨「json 的 pageOrientation × wxml 宿主
    #    style 注入」两侧，任一侧变更都可能破坏该不变量。
    #    刻意从原始 files 列表取而非 remain：index.json 不在 DRIFT_EXTS（canon 值漂移不吃
    #    json），挂在 remain 下会让「只改页面配置」的提交完全绕过本守卫。
    dialog_files = [
        f for f in files
        if not any(s in f for s in SKIP_FRAG)
        and (
            (f.endswith(".wxss") and ("/pages/" in f or "/components/" in f))
            or (f.startswith("miniprogram/pages/")
                and f.endswith(("/index.wxml", "/index.json")))
        )
    ]
    if dialog_files:
        cmds.append(("tools/validate_dialog_style.py --files " + " ".join(dialog_files),
                     "弹层样式规范（边距 / z-index / 自造弹层豁免 / 横屏几何注入，增量）"))

    return cmds


def main():
    # stdin 每行：path 或 path<TAB>status（status 用于新增文件 A 判定）
    files = []
    new_files = set()
    for line in sys.stdin:
        line = line.rstrip("\n")
        if not line.strip():
            continue
        parts = line.split("\t")
        files.append(parts[0].strip())
        if len(parts) > 1 and parts[1].strip() == "A":
            new_files.add(parts[0].strip())
    if not files:
        return 0
    for cmd, desc in route_staged(files, new_files=new_files):
        print(f"{cmd}\t{desc}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
