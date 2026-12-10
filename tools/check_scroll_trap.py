#!/usr/bin/env python3
"""WXML 滚动陷阱守卫：拦截型节点（catchtouchmove / touch-action:none）子树禁含 css 滚动容器。

背景（2026-09-13 生产事故 · workbench 打卡弹窗「交接班内容不渲染」）：
  弹层遮罩（面板祖先）挂 catchtouchmove="noop" 防滚动穿透，把 touchmove 一并吃掉 →
  其子树内 overflow-y:auto 的弹层体原生滚动静默失效，交接班内容被顶在可视区外，
  表现为「表单没挂载」。harness 无布局/真实手势能力，此类缺陷测试测不出，只能靠
  本守卫做结构级断言。
机制：拦截沿祖先链生效——catchtouchmove 是事件层拦截；css touch-action 沿祖先链
  求交（祖先 none → 子树滚动全废）。安全范式 = 遮罩与内容「兄弟化」（s-modal 范式，
  2026-09-14 全仓收口）：拦截只归遮罩自身节点，不进内容子树。

规则（两类同型陷阱，仅当「陷阱节点子树内存在 css 滚动容器」时报红）：
  T1 事件拦截：节点带 catchtouchmove 属性
  T2 样式拦截：节点 class（或内联 style）声明 touch-action: none
css 滚动容器：子树节点的 class / 内联 style 声明 overflow-y: auto|scroll 或
  overflow: auto|scroll（overflow-x 单独出现不算——竖向不可达才是「内容永远看不到」
  的致命形态）。
适配 wxss（组件样式隔离，全仓无 styleIsolation 覆写 / externalClasses 实际使用）：
  页面 wxml → 同基名 .wxss + app.wxss；组件 wxml → 仅同目录同名 .wxss。
不在范围（防误报/已知边界）：scroll-view/textarea 等原生滚动组件（原生手势不经
  touchmove 拦截）；@import 链（现仅 custom-tab-bar 主题变量，无选择器规则）；
  bindtouchmove（不阻止滚动）；class 动态拼接仅取字面量（漏报方向）。

用法：
  python tools/check_scroll_trap.py          # 扫描 miniprogram 全部 wxml
  python tools/check_scroll_trap.py --json   # 机器可读输出
退出码：0 无违规 / 1 发现滚动陷阱
"""
import json
import os
import re
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MP_ROOT = os.path.join(ROOT, "miniprogram")

WXML_COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
WXSS_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
# 属性值区用引号串优先匹配，避免 {{a > b}} 内的 > 截断标签
TAG_RE = re.compile(r"<(/?)([a-zA-Z][\w-]*)((?:\"[^\"]*\"|'[^']*'|[^>\"'])*?)(/?)>")
ATTR_RE = re.compile(r"([\w:-]+)\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s\"'>]+)")
INNER_STR_RE = re.compile(r"'([^']*)'|\"([^\"]*)\"")
INTERP_RE = re.compile(r"\{\{(.*?)\}\}", re.S)
# 竖向滚动容器：overflow 或 overflow-y 取 auto/scroll（overflow-x 单独出现不算）
OVERFLOW_RE = re.compile(r"(?:^|;)\s*overflow(?:-y)?\s*:\s*(?:auto|scroll)\b")
TOUCH_NONE_RE = re.compile(r"touch-action\s*:\s*none\b")
WXSS_RULE_RE = re.compile(r"([^{}]+)\{([^{}]*)\}")
WXSS_CLASS_RE = re.compile(r"\.([A-Za-z_][\w-]*)")
WORD_RE = re.compile(r"[A-Za-z_][\w-]*\Z")
# 原生滚动组件：手势由原生层处理，不依赖 css overflow，不在本守卫判定范围
NATIVE_SCROLLER_TAGS = {"scroll-view", "textarea", "editor", "movable-view"}


def _line(src, pos):
    return src.count("\n", 0, pos) + 1


def _static_words(seg):
    """空白拆词，仅保留合法 class 词（拼接类名如 x-{{n}} 的字面前缀不含全名，漏报方向）。"""
    return {w for w in re.split(r"\s+", seg) if WORD_RE.fullmatch(w)}


def _classes_from_value(value):
    """class 值 → 字面量类名集合（含 {{...}} 插值内的引号字符串）。"""
    out = set()
    pos = 0
    for m in INTERP_RE.finditer(value):
        out |= _static_words(value[pos:m.start()])
        for q in INNER_STR_RE.finditer(m.group(1)):
            s = q.group(1) if q.group(1) is not None else q.group(2)
            out |= _static_words(s or "")
        pos = m.end()
    out |= _static_words(value[pos:])
    return out


def _attr_value(raw):
    """属性原始值（含引号）→ 去引号内容。"""
    raw = raw.strip()
    if len(raw) >= 2 and raw[0] in "\"'" and raw[-1] == raw[0]:
        return raw[1:-1]
    return raw


def _parse_attrs(attr_src):
    attrs = {}
    for m in ATTR_RE.finditer(attr_src):
        attrs[m.group(1)] = _attr_value(m.group(2))
    return attrs


def _parse_wxss(src, file_label):
    """wxss 文本 → (滚动类: class -> (file, line), touch-action-none 类: 同构)。"""
    src = WXSS_COMMENT_RE.sub("", src)
    scroll, tnone = {}, {}
    for m in WXSS_RULE_RE.finditer(src):
        classes = WXSS_CLASS_RE.findall(m.group(1))
        if not classes:
            continue
        target = classes[-1]  # 声明作用于选择器最右 compound
        line = _line(src, m.start())
        if OVERFLOW_RE.search(m.group(2)):
            scroll[target] = (file_label, line)
        if TOUCH_NONE_RE.search(m.group(2)):
            tnone[target] = (file_label, line)
    return scroll, tnone


def _load_style(mp_root, wxml_path):
    """wxml → (滚动类索引, touch-action-none 类索引)。组件隔离：页面并 app.wxss，组件不并。"""
    base, _ = os.path.splitext(wxml_path)
    label = os.path.relpath(base + ".wxss", mp_root)
    scroll, tnone = {}, {}
    if os.path.isfile(base + ".wxss"):
        with open(base + ".wxss", encoding="utf-8") as f:
            s, t = _parse_wxss(f.read(), label)
            scroll.update(s)
            tnone.update(t)
    is_component = os.sep + "components" + os.sep in wxml_path
    if not is_component:
        app = os.path.join(mp_root, "app.wxss")
        if os.path.isfile(app):
            with open(app, encoding="utf-8") as f:
                s, t = _parse_wxss(f.read(), "app.wxss")
                scroll.update(s)
                tnone.update(t)
    return scroll, tnone


def _trap_desc(kind, attrs, classes, touch_src):
    if kind == "T1":
        return "catchtouchmove=\"%s\"" % attrs.get("catchtouchmove", "")
    return "touch-action:none(%s)" % touch_src


def _scan_wxml(mp_root, wxml_path, rel, scroll_cls, tnone_cls, findings):
    with open(wxml_path, encoding="utf-8") as f:
        src = WXML_COMMENT_RE.sub("", f.read())
    stack = []          # [(tag, classes, attrs)]
    traps = []          # [{"depth", "kind", "desc", "line"}] 拦截节点 depth = 入栈前栈长
    for m in TAG_RE.finditer(src):
        closing, tag, attr_src, self_close = m.group(1), m.group(2), m.group(3), m.group(4)
        line = _line(src, m.start())
        if closing:
            stack.pop()
            traps = [t for t in traps if t["depth"] != len(stack)]
            continue
        attrs = _parse_attrs(attr_src)
        classes = _classes_from_value(attrs.get("class", ""))
        style = attrs.get("style", "")
        depth = len(stack)
        is_native = tag in NATIVE_SCROLLER_TAGS

        # 子树滚动容器判定（陷阱域内、严格后代、非原生滚动组件）
        if traps and not is_native:
            inline_scroll = OVERFLOW_RE.search(style)
            hit = sorted(classes & set(scroll_cls))
            if inline_scroll or hit:
                t = traps[-1]
                where = ("style 内联" if inline_scroll else
                         "%s (%s:%s)" % (hit[0], scroll_cls[hit[0]][0], scroll_cls[hit[0]][1]))
                findings.append({
                    "file": rel, "line": line, "kind": t["kind"],
                    "trap": t["desc"] + " @" + str(t["line"]),
                    "scroller": ("style 内联 overflow" if inline_scroll else "." + hit[0]),
                    "detail": "拦截域来源 wxss: %s" % where,
                })

        if self_close:
            continue
        # 陷阱节点判定：T1 catchtouchmove；T2 touch-action:none（class 索引或内联 style）
        kind = None
        src_desc = ""
        if "catchtouchmove" in attrs:
            kind = "T1"
        elif classes & set(tnone_cls):
            kind = "T2"
            src_desc = "." + sorted(classes & set(tnone_cls))[0]
        elif TOUCH_NONE_RE.search(style):
            kind = "T2"
            src_desc = "style 内联"
        if kind:
            traps.append({
                "depth": depth, "kind": kind,
                "desc": _trap_desc(kind, attrs, classes, src_desc), "line": line,
            })
        stack.append((tag, classes, attrs))


def scan(mp_root=MP_ROOT):
    """扫描 miniprogram 全部 wxml → 违规列表（空 = 通过）。"""
    findings = []
    wxss_cache = {}
    for dirpath, dirnames, filenames in os.walk(mp_root):
        if "node_modules" in dirnames:
            dirnames.remove("node_modules")
        for fn in sorted(filenames):
            if not fn.endswith(".wxml"):
                continue
            wxml_path = os.path.join(dirpath, fn)
            rel = os.path.relpath(wxml_path, mp_root)
            scroll_cls, tnone_cls = _load_style(mp_root, wxml_path)
            _scan_wxml(mp_root, wxml_path, rel, scroll_cls, tnone_cls, findings)
    return findings


def main():
    findings = scan()
    if "--json" in sys.argv:
        print(json.dumps(findings, ensure_ascii=False, indent=2))
    elif findings:
        print("❌ 滚动陷阱 %d 处（拦截节点子树含 css 滚动容器 → 内容顶出可视区且无法滚动，"
              "harness 测不出）：\n" % len(findings))
        for f in findings:
            print("  [%s] %s:%s" % (f["kind"], f["file"], f["line"]))
            print("      拦截节点: %s" % f["trap"])
            print("      子树滚动容器: %s" % f["scroller"])
            print("      %s" % f["detail"])
        print("\n修法：遮罩与内容「兄弟化」（s-modal 范式）——拦截只归遮罩自身节点，"
              "不进内容子树；或滚动容器改原生组件（scroll-view）。")
    else:
        print("✅ 全部 wxml 无滚动陷阱（拦截节点子树均无 css 滚动容器）")
    sys.exit(1 if findings else 0)


if __name__ == "__main__":
    main()
