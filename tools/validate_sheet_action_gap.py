#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""validate_sheet_action_gap.py — 弹层结构守卫（2026-09-12 建规则①；2026-09-16 增规则②）。

规则②（2026-09-16 收口，方案 docs/方案/2026-09-16-弹窗内容水平边距统一.md）：
  每个 <s-sheet> 的 slot 内容根节点（穿透 <block> 后直接挂在 s-sheet 下的元素）
  必须挂全局类 `sheet-content`（唯一定义 miniprogram/styles/sheet-content.wxss）。
  当前口径（老板体验版复核拍板）：内容与标题/关闭按钮同线——面板 .s-sheet-body
  左右 --sp-lg(32) 既是标题线也是内容线，内容层水平 padding = 0。
  类是全仓内容层的唯一收口点（口径再变只改这一个值）；白名单 = <slot>（派生
  组件的内容投射位）。防「内容层边距各弹窗自写、宽窄漂移」复发。

规范源 = docs/design/小程序端/组件库设计-V3.1.md §七 14：
  「弹层内容区与底部主按钮的垂直间距 ≥ `--sp-md`（24rpx）」

为什么需要这条：弹层底部主按钮的上方间距此前没有契约——member 页靠 `.invite-form`
的 `margin-bottom: 8rpx` 顺带撑（全仓最小），而它显式写的 `class="mt16"` 又因
`s-button` 宿主节点当时是 `inline`（垂直 margin 对该 display 无效）而静默失效，
实测只有约 4px。其余弹层各靠自己的容器（`s-form-item` 下边距 / 容器 gap /
`form-mount-panel` 外边距）撑，值域不统一。

规则：`<s-sheet>` 内容区里最后一个 `<s-button>` 的上方垂直间距须 ≥ 24rpx。
判据（按顺序，任一满足即合规）：
  a) 按钮自身 class 含 `mtN`，且 N ≥ 24
  b) 按钮所在直接父容器（跳过 `<block>`；`s-sheet` 本身不算容器）的 wxss 规则：
       - `gap` ≥ 24rpx（flex/grid 间距覆盖所有子元素）；或
       - 容器为横向 flex（footer 形态）→ 其 `margin-top` ≥ 24rpx；或
       - 按钮是容器首个子元素 → 其 `padding-top` ≥ 24rpx
  c) 按钮的前一个兄弟元素：其 `margin-bottom` ≥ 24rpx
       - 内置标签 → 查同页面/组件 wxss 的该类规则
       - `s-*` 组件 → 查 `components/<name>/index.wxss` 的首条非 `:host` 规则
         （项目惯例：组件 wxss 先 `:host` 再根类，根类的 `margin-bottom` 即组件外下间距）

token 值从 `miniprogram/styles/themes/_base.wxss` 派生（不手抄），故 `--sp-*` 改名/调值
本守卫自动跟随。

用法：
    python tools/validate_sheet_action_gap.py                       # 全量扫 miniprogram/
    python tools/validate_sheet_action_gap.py --files A.wxml B.wxml # 增量（pre-commit 用）
返回码：0 通过；1 有违规（打印明细）。
"""
import argparse
import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
MP = ROOT / "miniprogram"
BASE_WXSS = MP / "styles" / "themes" / "_base.wxss"

MIN_GAP_RPX = 24.0

# 锚点标签：弹层原语与其内容元素
SHEET_TAG = "s-sheet"
BUTTON_TAG = "s-button"
TRANSPARENT_TAGS = ("block",)

# 规则② 内容层：s-sheet slot 内容根节点必须挂的全局类；<slot> 为投射位白名单
CONTENT_CLASS = "sheet-content"
CONTENT_WHITELIST_TAGS = ("slot",)

TAG_RE = re.compile(r"<(/?)([a-zA-Z][\w-]*)((?:\"[^\"]*\"|'[^']*'|[^<>])*?)(/?)>", re.S)


# ── token 派生 ─────────────────────────────────────────────

def load_sp_tokens():
    """从 _base.wxss 派生 --sp-* → rpx 数值（单源，不手抄）。"""
    if not BASE_WXSS.is_file():
        raise SystemExit(f"FATAL: 找不到 token 基座 {BASE_WXSS}")
    text = BASE_WXSS.read_text(encoding="utf-8")
    tokens = {}
    for m in re.finditer(r"(--sp-[\w-]+)\s*:\s*(\d+(?:\.\d+)?)rpx", text):
        tokens[m.group(1)] = float(m.group(2))
    if not tokens:
        raise SystemExit(f"FATAL: 从 {BASE_WXSS} 未解析到任何 --sp-* token（派生集为空须报错）")
    return tokens


SP = load_sp_tokens()


def to_rpx(value, tokens=None):
    """CSS 长度 → rpx 数值。非 rpx 单位 / 无法解析 / calc 多项运算 → None。"""
    tokens = SP if tokens is None else tokens
    if value is None:
        return None
    v = value.strip()
    m = re.fullmatch(r"(\d+(?:\.\d+)?)rpx", v)
    if m:
        return float(m.group(1))
    m = re.fullmatch(r"var\(\s*(--sp-[\w-]+)\s*(?:,\s*(.+))?\)", v, re.S)
    if m:
        name, fallback = m.group(1), m.group(2)
        if name in tokens:
            return tokens[name]
        return to_rpx(fallback, tokens) if fallback else None
    m = re.fullmatch(r"calc\((.+)\)", v, re.S)
    if m:
        inner = m.group(1).strip()
        if "+" in inner or "-" in inner.lstrip("-"):
            return None
        return to_rpx(inner, tokens)
    return None


# ── CSS 解析 ───────────────────────────────────────────────

def strip_comments(text):
    return re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)


def split_values(value):
    """按「括号深度 0 的空格」切分简写值（calc/var 内部空格不裂）。"""
    parts, cur, depth = [], [], 0
    for ch in value:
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


def box_shorthand(value, side):
    """margin/padding 简写取某边（top/right/bottom/left）。"""
    if value is None:
        return None
    parts = split_values(value.strip())
    if not parts:
        return None
    if len(parts) == 1:
        return parts[0]
    if len(parts) == 2:
        return parts[0] if side in ("top", "bottom") else parts[1]
    if len(parts) == 3:
        if side == "top":
            return parts[0]
        return parts[2] if side == "bottom" else parts[1]
    return parts[{"top": 0, "right": 1, "bottom": 2, "left": 3}[side]]


def collect_rules(path):
    """{选择器: 合并后的声明体}；同选择器多次出现按合并（后写不覆盖属性级，取并集）。"""
    if path is None or not Path(path).is_file():
        return {}
    text = strip_comments(Path(path).read_text(encoding="utf-8"))
    rules = {}
    for m in re.finditer(r"([^{}]+)\{([^{}]*)\}", text):
        sel = m.group(1).strip()
        if not sel or sel.startswith("@"):
            continue
        rules[sel] = rules.get(sel, "") + " ; " + m.group(2)
    return rules


def find_decl(rules, selector, prop):
    """在选择器（支持逗号分组）里找 prop 的最后一个取值。"""
    if not selector:
        return None
    val = None
    for sel, body in rules.items():
        if selector not in [p.strip() for p in sel.split(",")]:
            continue
        for m in re.finditer(rf"(?:^|;)\s*{re.escape(prop)}\s*:\s*([^;]+)", body):
            val = m.group(1).strip()
    return val


def first_static_class(class_attr):
    """class 属性里第一个静态类名（跳过 {{...}} 动态片段）。"""
    for tok in class_attr.split():
        if "{{" in tok or "}}" in tok:
            continue
        if re.fullmatch(r"[A-Za-z][\w-]*", tok):
            return tok
    return None


def component_root_decls(tag):
    """s-* 组件的根类规则（首条非 :host 规则）声明体。"""
    path = MP / "components" / tag / "index.wxss"
    if not path.is_file():
        return None
    for sel, body in collect_rules(path).items():
        if sel.strip() == ":host":
            continue
        return body
    return None


def component_root_margin_bottom(tag):
    """s-* 组件的根类下边距（rpx）；解析不到 → None。"""
    body = component_root_decls(tag)
    if body is None:
        return None
    v = None
    for m in re.finditer(r"(?:^|;)\s*margin-bottom\s*:\s*([^;]+)", body):
        v = m.group(1).strip()
    if v is None:
        for m in re.finditer(r"(?:^|;)\s*margin\s*:\s*([^;]+)", body):
            v = box_shorthand(m.group(1).strip(), "bottom")
    if v is None:
        return None
    return to_rpx(v)


# ── wxml 解析 ──────────────────────────────────────────────

def parse_wxml(text):
    """栈式解析，返回元素节点列表；每个节点带 tag/attrs/parent/start/end/inner。

    注释按原长度替换为空格（保持偏移量），故节点 start/end 与原文一致。
    """
    text = re.sub(r"<!--.*?-->", lambda m: " " * len(m.group(0)), text, flags=re.S)
    nodes, stack = [], []
    for m in TAG_RE.finditer(text):
        closing, tag, attrs, self_closing = m.group(1), m.group(2), m.group(3), m.group(4)
        if closing:
            for i in range(len(stack) - 1, -1, -1):
                if stack[i]["tag"] == tag:
                    node = stack.pop(i)
                    node["end"] = m.start()
                    node["inner"] = text[node["content_start"]:m.start()]
                    break
            continue
        node = {
            "tag": tag, "attrs": attrs, "start": m.start(),
            "content_start": m.end(), "end": None, "inner": "",
            "parent": stack[-1] if stack else None,
        }
        nodes.append(node)
        if self_closing:
            node["end"] = m.end()
        else:
            stack.append(node)
    return nodes


def get_class(attrs):
    m = re.search(r"\bclass\s*=\s*\"([^\"]*)\"", attrs)
    return m.group(1) if m else ""


def get_title(attrs):
    m = re.search(r"\btitle\s*=\s*\"([^\"]*)\"", attrs)
    return m.group(1) if m else ""


def real_parent(node):
    """跳过 block 等透明容器后的直接父容器。"""
    p = node["parent"]
    while p is not None and p["tag"] in TRANSPARENT_TAGS:
        p = p["parent"]
    return p


def is_horizontal_flex(rules, selector):
    disp = (find_decl(rules, selector, "display") or "")
    if "flex" not in disp and "grid" not in disp:
        return False
    fdir = (find_decl(rules, selector, "flex-direction") or "")
    return "column" not in fdir


# ── 判定 ───────────────────────────────────────────────────

def gap_ok(btn, nodes, rules):
    """返回 (合规?, 来源说明)。"""
    cls = get_class(btn["attrs"])
    for m in re.finditer(r"\bmt(\d+)\b", cls):
        if float(m.group(1)) >= MIN_GAP_RPX:
            return True, f"按钮 class mt{m.group(1)}"

    parent = real_parent(btn)
    if parent is not None and parent["tag"] != SHEET_TAG:
        pcls = first_static_class(get_class(parent["attrs"]))
        if pcls:
            psel = "." + pcls
            sibs = [n for n in nodes if n["parent"] is parent]
            is_first = bool(sibs) and sibs[0] is btn
            if is_horizontal_flex(rules, psel):
                # 横向 footer（左文案 + 右按钮）：垂直间距与子元素无关，来自容器与上方内容的间距
                mt = to_rpx(find_decl(rules, psel, "margin-top"))
                if mt is not None and mt >= MIN_GAP_RPX:
                    return True, f"{psel}（横向 footer）margin-top"
                pt = to_rpx(box_shorthand(find_decl(rules, psel, "padding"), "top")
                            or find_decl(rules, psel, "padding-top"))
                if pt is not None and pt >= MIN_GAP_RPX:
                    return True, f"{psel}（横向 footer）padding-top"
            elif is_first:
                # 按钮是容器首个子元素：容器 padding-top 即其上间距（gap 对首个子元素不生效）
                pt = to_rpx(box_shorthand(find_decl(rules, psel, "padding"), "top")
                            or find_decl(rules, psel, "padding-top"))
                if pt is not None and pt >= MIN_GAP_RPX:
                    return True, f"{psel} padding-top（按钮为首个子元素）"
            else:
                # 非首个子元素：纵向 flex/grid 的 gap 覆盖其上方间距
                gap = find_decl(rules, psel, "gap") or find_decl(rules, psel, "column-gap")
                gap_rpx = to_rpx(gap)
                if gap_rpx is not None and gap_rpx >= MIN_GAP_RPX:
                    return True, f"{psel} gap={gap.strip()}"

    parent = btn["parent"]
    sibs = [n for n in nodes if n["parent"] is parent]
    if btn in sibs:
        idx = sibs.index(btn)
        prev = sibs[idx - 1] if idx > 0 else None
        if prev is not None:
            if re.fullmatch(r"s-[a-z][\w-]*", prev["tag"]):
                mb = component_root_margin_bottom(prev["tag"])
                if mb is not None and mb >= MIN_GAP_RPX:
                    return True, f"前兄弟 {prev['tag']} 根类 margin-bottom {mb:g}rpx"
            else:
                pcls = first_static_class(get_class(prev["attrs"]))
                if pcls:
                    psel = "." + pcls
                    mb = to_rpx(find_decl(rules, psel, "margin-bottom")
                                or box_shorthand(find_decl(rules, psel, "margin"), "bottom"))
                    if mb is not None and mb >= MIN_GAP_RPX:
                        return True, f"前兄弟 {psel} margin-bottom {mb:g}rpx"
    return False, ""


def has_static_class(attrs, name):
    """class 属性是否含静态类 token（跳过 {{...}} 动态片段）。"""
    cls = get_class(attrs)
    return any(tok == name for tok in cls.split() if "{{" not in tok and "}}" not in tok)


def check_content_layer(sheet, nodes, rel, problems):
    """规则②：s-sheet 的内容根节点（穿透 block 后）须挂 sheet-content，或为 <slot>。"""
    title = get_title(sheet["attrs"]) or "(无标题)"
    for n in nodes:
        if n is sheet or n["end"] is None:
            continue
        if not (n["start"] >= sheet["content_start"] and n["end"] <= sheet["end"]):
            continue
        if real_parent(n) is not sheet:
            continue
        # <block> 不产生节点：跳过自身，其内元素经 real_parent 穿透后在本循环受查
        if n["tag"] in TRANSPARENT_TAGS:
            continue
        if n["tag"] in CONTENT_WHITELIST_TAGS or has_static_class(n["attrs"], CONTENT_CLASS):
            continue
        problems.append(
            f"[弹层内容层] {rel} 弹层「{title}」的内容根节点 <{n['tag']}> 未挂 {CONTENT_CLASS}"
            f"——弹窗内容左右与标题/关闭按钮同线（32）：s-sheet 的 slot 内容根节点统一挂 "
            f"{CONTENT_CLASS}（内容层唯一收口类，唯一定义 styles/sheet-content.wxss，"
            f"当前水平 padding 0）；多个并列内容根须各自挂类，<block> 不产生节点须挂在其内元素上"
        )


def check_wxml(path, problems):
    """扫单个 wxml：每个 s-sheet 弹层判内容层类（规则②）+ 最后一个 s-button 间距（规则①）。"""
    path = Path(path)
    if not path.is_file():
        return
    nodes = parse_wxml(path.read_text(encoding="utf-8"))
    rules = collect_rules(path.with_suffix(".wxss"))
    rel = path.relative_to(ROOT).as_posix() if ROOT in path.parents else path.name

    for sheet in nodes:
        if sheet["tag"] != SHEET_TAG or sheet["end"] is None:
            continue
        check_content_layer(sheet, nodes, rel, problems)
        btns = [n for n in nodes
                if n["tag"] == BUTTON_TAG
                and n["start"] > sheet["content_start"] and n["end"] <= sheet["end"]]
        if not btns:
            continue
        btn = btns[-1]
        ok, why = gap_ok(btn, nodes, rules)
        if ok:
            continue
        title = get_title(sheet["attrs"]) or "(无标题)"
        problems.append(
            f"[弹层按钮间距] {rel} 弹层「{title}」最后一个 s-button 上方间距 < {MIN_GAP_RPX:g}rpx"
            f"（未识别到合规间距来源）——规范：弹层内容区与底部主按钮 ≥ --sp-md（24rpx），"
            f"补 mt24 / 容器 gap ≥ 24rpx / 前兄弟 margin-bottom ≥ 24rpx"
        )


def scan_all(problems, files=None):
    if files:
        targets = [ROOT / f if not str(f).startswith(str(ROOT)) else Path(f) for f in files]
        targets = [t for t in targets if t.suffix == ".wxml"]
    else:
        targets = sorted(MP.rglob("*.wxml"))
    for t in targets:
        check_wxml(t, problems)


def main():
    ap = argparse.ArgumentParser(description="弹层底部主按钮上方间距守卫（≥ --sp-md / 24rpx）")
    ap.add_argument("--files", nargs="*", default=None, help="增量扫描指定 wxml（相对仓库根）")
    args = ap.parse_args()

    problems = []
    scan_all(problems, args.files)

    if problems:
        print(f"❌ 弹层底部按钮间距 {len(problems)} 处违规：")
        for p in problems:
            print(f"  · {p}")
        return 1
    print("✅ 弹层底部按钮间距通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
