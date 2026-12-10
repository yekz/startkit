#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""validate_dialog_style.py — 弹层样式规范守卫（2026-09-12 建）。

五条规则（①②③＝决策三 A，老板 2026-09-12 裁定，规范源 = docs/design/小程序端/组件库设计-V3.1.md §七 7/8；④ 2026-09-16 内容层单源；⑤ 2026-09-29 横屏几何注入）：

  ① 弹层边距 ∈ 规范集：底部弹层（s-sheet 及其子类、页面自造底面板）padding =
     `--sp-card-pad-y × --sp-lg`（40×32）；对话框（s-dialog）48×40。防「谁写弹层谁定边距」复发。
  ② z-index 档位白名单：fixed 定位 + z-index ≥ 60 的全局层（弹层/抽屉/悬浮）∈ {60,70,72,80,90}。
     豁免：s-watermark(999 水印层)、s-debug-badge(99999 调试徽章)。局部上下文 z-index（<60
     或非 fixed 定位的 sticky 表头等）不判——考勤矩阵的 7/8/9 属表格 sticky 上下文。
  ③ 页面自造弹层须登记豁免：页面出现 `.xxx-mask` / `.xxx-panel` / `.xxx-sheet` / `.xxx-modal-*`
     类的自造弹层特征选择器时，须在 SHEET_EXEMPT 登记（前缀级豁免），否则禁新增自造弹层——
     引导走 s-sheet/s-dialog 原语或 s-modal padded 底座。存量自造弹层全部登记（含 punch-modal 等）。
     注：`-card` 结尾属卡片容器非弹层，不触发本条；豁免键路径相对 miniprogram/（页面级 wxss 定位）。
  ④ 内容层类单一定义（2026-09-16）：`.sheet-content`（s-sheet 内容层收口类，当前水平
     padding 0 = 内容与标题同线 32）只允许定义在 miniprogram/styles/sheet-content.wxss；
     页面/组件 wxss 经 @import 消费，禁写第二份。配套结构检查（s-sheet 内容根必须挂该类）
     在 validate_sheet_action_gap.py 规则②。
  ⑤ 横屏页门面几何注入（2026-09-29）：`index.json` 声明 `pageOrientation: landscape` 的页面，
     其 `index.wxml` 里渲染的每个弹层门面（`LANDSCAPE_GEOMETRY_VARS` 登记集）必须在宿主节点
     `style` 内联注入该组件的全部几何变量。判据根因＝横屏 rpx 基准随屏宽放大（竖屏 375px →
     横屏 ~844px ≈ ×2.25），组件内以 rpx 写的几何会物理放大成巨块（「横屏 px 例外」，与页面
     自造 `.ls-sheet` 同口径）。本钉的是**换门面组件时忘带横屏覆写**这一类回归。

用法：
    python tools/validate_dialog_style.py            # 全量扫 miniprogram/（components + pages + app.wxss）
    python tools/validate_dialog_style.py --files A.wxss B.wxml   # 增量（pre-commit 用；wxml/json 走规则⑤）

返回码：0 通过；1 有违规（打印明细）。
"""
import argparse
import json
import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
MP = ROOT / "miniprogram"

# ── 规则② z-index 档位白名单（fixed 全局层） ──
Z_WHITELIST = {60, 70, 72, 80, 90}
# 豁免（选择器子串 → 理由；值不在白名单但为既定层）
Z_EXEMPT = {
    "s-watermark": "水印层 z-index 999（防截图外泄覆盖一切 UI，既定设计）",
    "s-debug-badge": "调试徽章 z-index 99999（仅 s-debug-on 时叠加，开发专用）",
}

# ── 规则③ 页面自造弹层豁免登记（前缀级：路径#选择器前缀） ──
# 结构：{ "相对 miniprogram/ 的路径#.选择器前缀" : "形态 / 为何不套原语" }；匹配 = 该文件某选择器以该前缀开头。
SHEET_EXEMPT = {
    "pages/workbench/workbench.wxss#.punch-modal": "打卡弹窗（页面自造半屏弹层：嵌套表单+键盘抬升+body 滚动，套 s-sheet 双滚动；遮罩 .punch-modal-scrim 是面板兄弟节点、取 --glass-mask；panel 边距已对齐 40×32）",
    "pages/workbench/workbench.wxss#.ask-mask": "AI 提问浮窗遮罩（s-ai-fab 发光球展开态，非底部弹层；归 .ov-mask 档位）",
    "pages/workbench/workbench.wxss#.ask-wrap": "AI 提问浮窗容器（悬浮定位，非底部弹层）",
    "pages/workbench/workbench.wxss#.ask-card": "AI 提问悬浮卡片（品牌红投影特例，非底部弹层）",
    "pages/attendance/matrix_landscape/index.wxss#.ls-sheet": "横屏排班右抽屉（px 单位横屏例外，z-index 80 归档）",
    "pages/demo/index.wxss#.demo-view-panel": "demo 页视图切换面板（非弹层，demo 专用结构）",
}
# 组件层属「容器」非「弹层面板」的类（禁当自造弹层报）：
COMPONENT_CONTAINER_SUFFIXES = ("-panel", "-card")  # form-mount-panel 等容器组件

# 弹层容器后缀（规则③ 只查真正是「弹层容器」的选择器）。
# 刻意不含 `-card`：`-card` 结尾是卡片容器（info-card/item-card/balance-card…）非弹层，会误报。
# 只认容器本体（-panel/-sheet/-modal[-panel/-sheet/-wrap]），内部部件（-modal-body/-head/
# -bar/-footer/-confirm/-close 等）是内容区/后代类，套原语后可残留页面级样式类，不判自造弹层。
SHEET_SUFFIXES = ("-panel", "-sheet", "-modal", "-modal-panel", "-modal-sheet", "-modal-wrap")
# 底部弹层容器后缀（规则① 只查这些「容器本体」的 padding）
BOTTOM_SHEET_SUFFIXES = ("-sheet", "-panel", "-modal-panel", "-modal-sheet")
# 组件原语（走 s- 前缀，规则③ 不拦）
COMPONENT_PREFIXES = ("s-", "custom-tab-bar", ".s-")

# 规则① 规范 padding（token 化后匹配）：
# 底部弹层 = var(--sp-card-pad-y) var(--sp-lg) [calc(safe + pad-y)]；对话框 = var(--sp-xl) var(--sp-card-pad-y)
PAD_BOTTOM_TOP = "var(--sp-card-pad-y)"
PAD_BOTTOM_RIGHT = "var(--sp-lg)"
PAD_DIALOG_TOP = "var(--sp-xl)"
PAD_DIALOG_RIGHT = "var(--sp-card-pad-y)"

# 规则④ 内容层类唯一允许的定义位置（相对 miniprogram/）
SHEET_CONTENT_CLASS = ".sheet-content"
SHEET_CONTENT_SOURCE = "styles/sheet-content.wxss"
# 独立类 token：.sheet-content 且后不接 [\w-]（覆盖独立/复合 .a.sheet-content/
# 后代 .x .sheet-content/链式 .sheet-content.x；.sheet-content-foo 不匹配）
SHEET_CONTENT_RE = re.compile(r"\.sheet-content(?![\w-])")

# ── 规则⑤ 横屏页门面几何注入 ──
# 登记集 = 「组件侧已开出几何变量口子」的门面：键 = wxml 标签名，值 = 宿主 style 必须全量出现的变量。
# 新增横屏页用到新门面 → 先给组件补变量口子再把变量名登记到此表，否则本规则红（禁静默放大）。
LANDSCAPE_GEOMETRY_VARS = {
    "s-toast": ("--toast-bottom", "--toast-font-size", "--toast-pad-y", "--toast-pad-x"),
    "s-dialog": ("--dialog-w", "--dialog-pad-y", "--dialog-pad-x",
                 "--dialog-title-font", "--dialog-body-font",
                 "--btn-min-h", "--btn-pad-x", "--btn-font-size"),
}


def strip_wxml_comments(text: str) -> str:
    """注释掉的组件不参与判定（注释里的 <s-dialog> 不会被渲染）。"""
    return re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)


def extract_tag(text: str, start: int) -> str:
    """从 text[start]（必为 '<'）截到标签结束的 '>'——引号感知，属性值里的 '>' 不截断。"""
    quote = None
    i = start
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == quote:
                quote = None
        elif ch in ('"', "'"):
            quote = ch
        elif ch == ">":
            return text[start:i + 1]
        i += 1
    return text[start:]


def scan_landscape_overlays(page_dir: Path, rel_prefix: str, problems: list):
    """规则⑤：横屏页（index.json 的 pageOrientation=landscape）渲染的门面必须注入几何变量。

    rel_prefix：相对 miniprogram/ 的页目录路径（如 pages/attendance/matrix_landscape），
    探针与全量共用同一判据（探针不在仓库树内，relpath 还原不出页路径，故显式传入）。
    """
    cfg_path = page_dir / "index.json"
    wxml_path = page_dir / "index.wxml"
    if not cfg_path.is_file() or not wxml_path.is_file():
        return
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return
    if not isinstance(cfg, dict) or cfg.get("pageOrientation") != "landscape":
        return

    text = strip_wxml_comments(wxml_path.read_text(encoding="utf-8"))
    for comp, required in LANDSCAPE_GEOMETRY_VARS.items():
        for m in re.finditer(rf"<{comp}(?![\w-])", text):
            tag = extract_tag(text, m.start())
            sm = re.search(r"""\bstyle\s*=\s*["']([^"']*)["']""", tag)
            style = sm.group(1) if sm else ""
            missing = [v for v in required if v not in style]
            if missing:
                problems.append(
                    f"[横屏几何] {rel_prefix}/index.wxml 的 <{comp}> 未注入横屏 px 几何变量 "
                    f"{missing}（横屏 rpx 基准随屏宽 ×2.25 放大，须在宿主节点内联注入 px 档，"
                    f"同本页 .ls-sheet 与 <s-toast> 横屏例外口径）"
                )


def strip_comments(text: str) -> str:
    return re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)


def parse_blocks(text: str):
    """把 CSS 切成 (selector, body) 块列表；去注释、跳过 @keyframes。"""
    text = strip_comments(text)
    blocks = []
    i = 0
    while True:
        m = re.search(r"([^{}]+)\{", text[i:])
        if not m:
            break
        sel_raw = m.group(1).strip()
        # 跳过 keyframes/@ 块
        if not sel_raw or sel_raw.startswith("@"):
            # 仍需跳过该块的 body（跳到大括号对结束）
            depth, k = 1, i + m.end()
            while k < len(text) and depth > 0:
                if text[k] == "{":
                    depth += 1
                elif text[k] == "}":
                    depth -= 1
                k += 1
            i = k
            continue
        depth, j, k = 1, i + m.end() - 1, i + m.end()
        while k < len(text) and depth > 0:
            if text[k] == "{":
                depth += 1
            elif text[k] == "}":
                depth -= 1
            k += 1
        body = text[j:k]
        blocks.append((sel_raw, body))
        i = k
    return blocks


def norm_calc(s: str) -> str:
    """calc( A + B ) 的加法项按字典序排序成确定性形式（加法可交换）。"""
    s = s.strip()
    m = re.match(r"^calc\((.+)\)$", s, flags=re.DOTALL)
    if m:
        parts = sorted(p.strip() for p in m.group(1).split("+") if p.strip())
        return "calc(" + " + ".join(parts) + ")"
    return s


def split_padding_tokens(pad_str: str) -> list:
    """padding 值按「括号深度 0 的空格」切分为 token 列表。

    calc(env(safe-area-inset-bottom) + var(--sp-card-pad-y)) 内部含括号+空格，
    裸 str.split() 会按 calc 内部空格拆裂。本函数把整个 calc(...) 当一个 token。
    """
    parts, cur, depth = [], [], 0
    for ch in pad_str:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch.isspace() and depth == 0:
            if cur:
                parts.append("".join(cur))
                cur = []
        else:
            cur.append(ch)
    if cur:
        parts.append("".join(cur))
    return parts


def norm_padding(pad_str: str) -> str:
    """padding 多值规范化：括号深度切分后 calc 整体排序重组（见 split_padding_tokens）。"""
    return " ".join(norm_calc(x) for x in split_padding_tokens(pad_str))


def parse_prop(body: str, prop: str):
    m = re.search(rf"{prop}\s*:\s*([^;]+);?", body)
    return m.group(1).strip() if m else None


def selector_is_component(sel: str) -> bool:
    return any(sel.startswith(p) for p in COMPONENT_PREFIXES) or any(
        c in sel for c in ("s-sheet", "s-dialog", "s-modal", "s-picker", "s-action-sheet")
    )


def ends_with_sheet_suffix(sel: str) -> bool:
    """选择器末尾是否弹层容器后缀（取最后一个类 token）。"""
    # 取最后一个选择器token（多选择器取最后一个），去掉伪类
    last = sel.split(",")[-1].strip()
    return last.endswith(SHEET_SUFFIXES)


def ends_with_bottom_sheet(sel: str) -> bool:
    last = sel.split(",")[-1].strip()
    return last.endswith(BOTTOM_SHEET_SUFFIXES)


def scan_wxss(path: Path, problems: list, rel_override: str | None = None):
    """扫描单个 wxss 文件，违规追加进 problems。

    rel_override：测试探针专用——探针文件不在 miniprogram/ 下（如 scripts/tmp/），
    relpath 无法还原页路径，由测试显式给「模拟页面相对路径」（如 pages/probe/probe.wxss），
    使规则①③的 /pages/ 判定与 SHEET_EXEMPT 豁免匹配对探针同样生效。
    """
    text = path.read_text(encoding="utf-8")
    # 相对 miniprogram/ 定位（与 SHEET_EXEMPT 键一致，避免 "miniprogram/" 前缀错位导致豁免失效）
    rel = rel_override
    if rel is None:
        try:
            rel = path.relative_to(MP).as_posix()
        except ValueError:
            try:
                rel = path.relative_to(ROOT).as_posix()
            except ValueError:
                rel = path.name

    for sel, body in parse_blocks(text):
        # ── 规则④ 内容层类单一定义 ──
        if SHEET_CONTENT_RE.search(" " + sel) and rel != SHEET_CONTENT_SOURCE:
            problems.append(
                f"[内容层] {rel} 选择器 {sel[:60]} 重复定义 {SHEET_CONTENT_CLASS}"
                f"（该类只允许定义在 {SHEET_CONTENT_SOURCE}，本文件经 @import 消费，"
                f"禁写第二份内容层水平边距——内容与标题同线口径由唯一源统一收口）"
            )

        # ── 规则② z-index 档位（fixed 全局层） ──
        zi_raw = parse_prop(body, "z-index")
        if zi_raw is not None and zi_raw.isdigit():
            zi = int(zi_raw)
            is_global = "position: fixed" in body or "position: sticky" in body
            if is_global and zi >= 60 and zi not in Z_WHITELIST:
                exempt = any(name in sel for name in Z_EXEMPT)
                if not exempt:
                    problems.append(
                        f"[z-index] {rel} 选择器 {sel[:60]} 用 z-index:{zi} "
                        f"越档（白名单 {sorted(Z_WHITELIST)}）：应归位或登记豁免"
                    )

        # ── 规则③ 页面自造弹层（仅 pages/，选择器是弹层容器或 mask） ──
        # 注1：rel 为「相对 miniprogram/」路径（如 pages/workbench/workbench.wxss），无前导斜杠，
        #      用 rel.split("/")[0] == "pages" 判断页目录——"/pages/ in rel" 对无前导斜杠路径恒 False，
        #      曾致本规则静默空转假绿（实测修复）。
        # 注2：容器触发用 sel.endswith("-modal") 而非子串 "-modal" in sel——后者会误伤
        if rel.split("/")[0] == "pages" and (
                ends_with_sheet_suffix(sel) or "-mask" in sel or sel.endswith("-modal")):
            if not selector_is_component(sel):
                # 前缀豁免匹配：相对路径#选择器前缀
                key_base = rel + "#"
                exempt_flag = False
                for k in SHEET_EXEMPT:
                    k_path, k_sel = k.split("#", 1)
                    if k_path == rel and sel.startswith(k_sel):
                        exempt_flag = True
                        break
                if not exempt_flag:
                    problems.append(
                        f"[自造弹层] {rel} 选择器 {sel[:60]} 未登记豁免且未走弹层原语"
                        f"（新增弹层须用 s-sheet/s-dialog/s-modal padded，或登记 SHEET_EXEMPT）"
                    )

        # ── 规则① 弹层边距（弹层面板容器；仅页面层） ──
        # 同规则③：rel 无前导斜杠，用首段 == "pages" 判定页目录。
        if ends_with_bottom_sheet(sel) and not selector_is_component(sel) and rel.split("/")[0] == "pages":
            pad = parse_prop(body, "padding")
            if pad:
                # 用括号感知切分，勿对 norm_padding(pad).split()——str.split 会把
                tokens = split_padding_tokens(pad)
                if len(tokens) == 3:
                    top, right, rest = tokens
                    # calc(env(safe) + pad-y) 与 calc(pad-y + env(safe)) 都是规范 safe-bottom
                    # 写法；按「calc 内同时含 env(safe) 与 pad-y」判定，不钉死顺序。
                    if rest.startswith("calc("):
                        rest_ok = ("env(safe-area-inset-bottom)" in rest
                                   and "var(--sp-card-pad-y)" in rest)
                    else:
                        rest_ok = rest == PAD_BOTTOM_TOP
                elif len(tokens) == 2:
                    top, right, rest, rest_ok = tokens[0], tokens[1], None, True
                else:
                    top = right = rest = None
                    rest_ok = False
                ok = (top == PAD_BOTTOM_TOP and right == PAD_BOTTOM_RIGHT and rest_ok)
                if not ok:
                    problems.append(
                        f"[边距] {rel} 选择器 {sel[:60]} padding 为 '{pad}'"
                        f"（底部弹层规范：{PAD_BOTTOM_TOP} {PAD_BOTTOM_RIGHT} + safe-bottom）"
                    )


def _page_dir_from(path: Path):
    """wxml/json 文件 → 其所在页目录（仅 miniprogram/pages/ 下有效），返回 (目录, 相对路径) 或 None。"""
    try:
        rel = path.relative_to(MP)
    except ValueError:
        return None
    parts = rel.parts
    if not parts or parts[0] != "pages":
        return None
    return path.parent, path.parent.relative_to(MP).as_posix()


def main():
    ap = argparse.ArgumentParser(description="弹层样式规范守卫（边距/z-index/自造弹层/内容层单源/横屏几何）")
    ap.add_argument("--files", nargs="*", default=None,
                    help="增量扫描（相对仓库根）：.wxss 走规则①②③④，pages/**/*.wxml|json 走规则⑤")
    args = ap.parse_args()

    problems = []
    if args.files:
        files = [f for f in args.files if f and f.strip()]
        for f in files:
            p = ROOT / f
            if not p.is_file():
                continue
            if f.endswith(".wxss"):
                scan_wxss(p, problems)
                continue
            hit = _page_dir_from(p)
            if hit and (f.endswith(".wxml") or f.endswith(".json")):
                page_dir, rel_prefix = hit
                scan_landscape_overlays(page_dir, rel_prefix, problems)
    else:
        paths = sorted(MP.rglob("*.wxss"))
        # 排除主题差异文件（弹层规范只关注业务层 + 组件；主题 token 定义不去判边距）
        paths = [p for p in paths if "/themes/" not in p.as_posix()]
        for p in paths:
            scan_wxss(p, problems)
        pages_root = MP / "pages"
        if pages_root.is_dir():
            for cfg in sorted(pages_root.rglob("index.json")):
                hit = _page_dir_from(cfg)
                if hit:
                    scan_landscape_overlays(hit[0], hit[1], problems)

    if problems:
        print(f"❌ 弹层样式规范 {len(problems)} 处违规：")
        for pr in problems:
            print(f"  · {pr}")
        return 1
    print("✅ 弹层样式规范通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())