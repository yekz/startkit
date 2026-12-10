#!/usr/bin/env python3
"""WXML 模板变量声明守卫：模板引用的顶层标识符必须已声明。

判据：wxml 的 {{...}} 表达式中的**顶层标识符**（去成员访问与字符串字面量后的首段标识符），
必须能从下列来源解析到：
  1. index.ts 的 properties 块键（组件）
  2. index.ts 的 data 块键
  3. index.ts 的 setData({...}) 写入键（含 `['a.b']` 模板键首段与 **ES6 简写** `{ groups, }`）
  4. 组件 behaviors / 页面 require 的 behavior 文件的 data 块键与 setData 键
  5. wxml 局部变量：wx:for 默认 item/index，及自定义 wx:for-item / wx:for-index
  6. 方法名：组件 methods 块键、页面 Page({...}) 顶层键（s-upload 的
     requestMethod="{{fn}}" 属**方法名经属性透传**，本非数据变量——2026-09-15 试扫 45 页
     误报四类之一，见 docs/方案/2026-09-12-小程序组件宿主布局与模板变量声明收口.md §七）
  7. `<wxs module="X" />` 注册的 wxs 模块名（表达式里 `X.fmt(...)` 的首段）
  表达式侧配套收窄：内联对象字面量的**键**（`lines="{{[{ avatar: true, rows: [...] }]}}"`）
  不是标识符引用，判缺前先剔除；键后值位上的标识符仍要判（自证见 tests/test_wxml_vars.py）。

附加规则（别名遮蔽）：wxml 出现 `wx:for` 且其**生效别名**（未声明 wx:for-item /
wx:for-index 时为默认 `item` / `index`，声明了则为该别名）命中同名脚本 `data` 块顶层键 ⇒
循环体内 `{{item.xxx}}` 恒解析为循环项、页面 data 同名键在该子树不可达——静默渲染缺陷
（整枝不渲染且零报错），判违规。判据是「要求显式命名消歧」：命中即报，不论循环体是否
真的引用了该键。覆盖形态：任意嵌套深度的 wx:for；默认别名与显式别名同报。
有意不覆盖：① 循环别名之间（内层遮蔽外层自定义别名）——现盘嵌套循环普遍复用默认
item/index，属常规写法，判真伪需变量引用作用域跟踪，守卫不做；② setData / properties
写入的同名键不参与冲突源（判据锁定 Page/Component 的 data 块顶层键，放宽会误伤现盘
「循环变量恰与 setData 键重名」的合法写法）。

背景：模板引用未声明属性时表达式恒为 undefined 且运行时无任何报错——表现为样式类名
变成 xxx-undefined、只读/禁用开关恒不生效等静默缺陷，肉眼与常规测试都难发现。

用法：
  python tools/check_wxml_vars.py               # 默认面 = 组件 + 页面（pages/**，2026-09-24 裁-06 扩面）
  python tools/check_wxml_vars.py --components  # 只扫组件
  python tools/check_wxml_vars.py --pages       # 只扫页面
  python tools/check_wxml_vars.py --root DIR    # 组件式目录覆盖（测试用）
  python tools/check_wxml_vars.py --json        # 机器可读输出
退出码：0 无违规 / 1 发现未声明标识符或 wx:for 别名遮蔽 data 键
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMP_DIR = os.path.join(ROOT, "miniprogram", "components")
PAGES_DIR = os.path.join(ROOT, "miniprogram", "pages")
# 默认扫描面（裁-06 扩面判据 = 45 页复扫 0 命中，取证见 scripts/tmp/wxml-refix-b.txt）
DEFAULT_TARGETS = (COMP_DIR, PAGES_DIR)

# WXML 表达式里的字面量与内置对象（不参与声明校验）
KEYWORDS = {"true", "false", "null", "undefined", "Math", "String", "Number", "Boolean", "Date", "JSON"}
EXPR_RE = re.compile(r"\{\{(.*?)\}\}", re.S)
IDENT_RE = re.compile(r"[A-Za-z_$][\w$]*")
STR_RE = re.compile(r"'[^']*'|\"[^\"]*\"")
MEMBER_RE = re.compile(r"\.\s*[A-Za-z_$][\w$]*")
FOR_ALIAS_RE = re.compile(r"wx:for-(?:item|index)=\"(\w+)\"")
WXS_MODULE_RE = re.compile(r"<wxs\b[^>]*?\bmodule\s*=\s*[\"']([A-Za-z_$][\w$]*)[\"']")
# 内联对象字面量键（类 C）：花括号深度 >0 时的 `ident:` 是键不是引用，判缺前剔除。
# 冒号后紧跟 `=` 的（三元 `cond ? a : b` 的 `a :`）不剔——宁可多判不漏放声明检查。
_LIT_KEY_RE = re.compile(r"[A-Za-z_$][\w$]*\s*:(?!=)")
# ES6 简写属性（类 D）／方法简写：块体深度 0 处 `ident` 后跟 `,`、`(` 或到结尾
# （`setData({ groups, })` 与 `Page({ uploadMethod(files) {...} })` 两种形态）。
_SHORTHAND_RE = re.compile(r"([A-Za-z_$][\w$]*)\s*(?=,|\(|$)")
# 别名遮蔽规则的标签切分：属性区按「引号段」整体吞掉，引号内 `>`（如 `{{a > b}}`）
# 不截断标签；无引号段禁含 `<`/`>`/引号，保证匹配止于成对引号包裹的属性区。
_TAG_RE = re.compile(r"<([A-Za-z][\w:-]*)((?:[^<>\"]*|\"[^\"]*\"|'[^']*')*)>")
_FOR_ATTR_RE = re.compile(r"\bwx:for\s*=")
_FOR_ITEM_ATTR_RE = re.compile(r"\bwx:for-item\s*=\s*\"(\w+)\"")
_FOR_INDEX_ATTR_RE = re.compile(r"\bwx:for-index\s*=\s*\"(\w+)\"")


def _top_level_keys(body):
    """块体内深度 0 处的键（不抓嵌套对象的键；多行与单行内联两种写法通吃）。

    两种键形态：`ident:` 常规键 ＋ ES6 简写 `ident,`／`ident`（类 D 修正——
    `setData({ groups, })` 曾是守卫本体真缺陷，组件面与页面面同修）。
    简写判据宁松勿紧：值位上残留的裸标识符（`{a: b,}` 的 b）会被多算一个键，
    方向 = 多声明不误报，与整守卫的保守取向一致。
    """
    keys = set()
    depth, i = 0, 0
    while i < len(body):
        c = body[i]
        if c in "{[(":
            depth += 1
        elif c in "}])":
            depth -= 1
        elif depth == 0:
            m = re.match(r"([A-Za-z_$][\w$]*)\s*:", body[i:])
            if m:
                keys.add(m.group(1))
                i += m.end()
                continue
            m = _SHORTHAND_RE.match(body[i:])
            if m:
                keys.add(m.group(1))
                i += m.end()
                continue
        i += 1
    return keys


def _block_keys(src, name):
    """抓**全部** `name: {` 同名块的顶层键并取并集（括号计数逐块定位块尾）。

    为什么不能只取第一处：页面／组件脚本的真 `data` 块之前，常先出现一枚 TS 类型声明里的
    `data: { x?: T };` 片段（实测：pages/expense/submit.ts 第 38 行为 type 别名成员、第 58 行
    才是真块；swap/index/index.ts 与 leave/apply/index.ts 同形）。旧实现用 `re.search` 只读第一处
    ⇒ 真块永不被读到，模板里**已声明**的键被误判为未声明（2026-10-04 批 V-c 现查：页面复扫 9 枚
    命中里 8 枚属这一类假红）。
    并集不会把「只在类型声明里出现的成员」当成已声明：带可选修饰的型注解成员（`slotForms?: unknown[]`）
    在 `_top_level_keys` 眼里不是键，故该形状自身贡献 0 枚键；反例自证见 tests/test_wxml_vars.py
    的 s-ghost 样本（test_ghost_type_annotation_data_block_does_not_declare＝真块缺席、仅类型声明
    ⇒ 仍必拦）与 test_keys_from_later_same_name_data_block_counted＝假红回归基准（真块在后须读到）。
    """
    keys = set()
    for m in re.finditer(r"\b%s\s*:\s*\{" % name, src):
        i, depth = m.end(), 1
        while i < len(src) and depth:
            if src[i] == "{":
                depth += 1
            elif src[i] == "}":
                depth -= 1
            i += 1
        keys |= _top_level_keys(src[m.end():i - 1])
    return keys


def _setdata_keys(src):
    """setData({...}) 的顶层键 + 模板键 `['a.b']` 的首段。"""
    keys = set()
    for m in re.finditer(r"setData\(\s*\{", src):
        i, depth = m.end(), 1
        while i < len(src) and depth:
            if src[i] == "{":
                depth += 1
            elif src[i] == "}":
                depth -= 1
            i += 1
        body = src[m.end():i - 1]
        keys |= _top_level_keys(body)
        keys |= set(re.findall(r"\[\s*[`'\"](\w+)", body))
    return keys


def _behavior_keys(ts_src, comp_dir):
    """组件 behaviors 引用的 behavior 文件里的 data / setData 键。"""
    keys = set()
    for rel in re.findall(r"require\(['\"]([^'\"]+)['\"]\)", ts_src):
        p = os.path.normpath(os.path.join(comp_dir, rel))
        if not p.endswith(".ts"):
            p = p + ".ts"
        if not os.path.isfile(p):
            continue
        src = open(p, encoding="utf-8").read()
        keys |= _block_keys(src, "data") | _setdata_keys(src)
    return keys


def _page_top_keys(src):
    """页面 `Page({ ... })` 调用对象的顶层键（类 B：方法名经属性透传的声明源）。

    页面的「方法」不藏在 methods 块里而是 Page 对象顶层（生命周期与事件处理同层同级），
    `requestMethod="{{uploadMethod}}"` 把方法名当数据传进子组件属性——本非数据变量，
    方法名计入声明源。顶层键与 data 块键混排无妨：全部是「模板可引用的名字」。
    """
    keys = set()
    for m in re.finditer(r"\bPage\s*\(\s*\{", src):
        i, depth = m.end(), 1
        while i < len(src) and depth:
            if src[i] == "{":
                depth += 1
            elif src[i] == "}":
                depth -= 1
            i += 1
        keys |= _top_level_keys(src[m.end():i - 1])
    return keys


def _strip_literal_keys(expr):
    """剔除内联对象字面量的键（类 C）：花括号深度 >0 处的 `ident:` 是键名不是标识符引用。

    只剔「键 + 冒号」本身，冒号后的**值**仍是引用、照常参与判定
    （`{ label: legitName }` 判 legitName，`{ label: ghostKey }` 仍抓 ghostKey）。
    已知代价：值位上的三元 `{ ok: a ? b : c }` 里 `b :` 会被当键剔掉 b——漏判方向是
    少报不误报，与守卫整体保守取向一致，页面现盘无此形状。
    """
    out = []
    depth, i = 0, 0
    while i < len(expr):
        c = expr[i]
        if c == "{":
            depth += 1
            out.append(c)
            i += 1
            continue
        if c == "}":
            depth = max(0, depth - 1)
            out.append(c)
            i += 1
            continue
        if depth > 0:
            m = _LIT_KEY_RE.match(expr, i)
            if m:
                out.append(" " * (m.end() - i))
                i = m.end()
                continue
        out.append(c)
        i += 1
    return "".join(out)


def _top_level_idents(expr):
    """表达式中的顶层标识符（先去字符串字面量、内联字面量键与成员访问）。"""
    expr = STR_RE.sub(" ", expr)
    expr = _strip_literal_keys(expr)
    expr = MEMBER_RE.sub(" ", expr)
    return {i for i in IDENT_RE.findall(expr) if i not in KEYWORDS}


def _shadow_conflicts(wxml, ts_src):
    """wx:for 生效别名遮蔽 data 块顶层同名键 ⇒ 违规描述串列表。

    判据：逐个标签取 wx:for-item / wx:for-index 别名（缺省即默认 item / index），
    别名 ∈ data 顶层键（含显式声明成同名键的写法）即报——循环子树内页面 data
    同名键不可达，属静默渲染缺陷，要求显式命名消歧。行号取 wx:for 属性所在行。
    """
    data_keys = _block_keys(ts_src, "data")
    if not data_keys:
        return []
    out = []
    for m in _TAG_RE.finditer(wxml):
        attrs = m.group(2)
        fm = _FOR_ATTR_RE.search(attrs)
        if not fm:
            continue
        for label, am, default in (("item", _FOR_ITEM_ATTR_RE, "item"),
                                   ("index", _FOR_INDEX_ATTR_RE, "index")):
            mm = am.search(attrs)
            alias = mm.group(1) if mm else default
            if alias not in data_keys:
                continue
            line = wxml.count("\n", 0, m.start(2) + fm.start()) + 1
            kind = 'wx:for-%s="%s"' % (label, alias) if mm else "默认别名 %s" % alias
            out.append('wx:for L%d %s 遮蔽 data.%s' % (line, kind, alias))
    return out


def _miss_for(wxml_path, ts_path, is_page):
    """单文件对判据：返回该 wxml 引用而未声明的顶层标识符列表＋别名遮蔽违规描述。"""
    wxml = open(wxml_path, encoding="utf-8").read()
    ts = open(ts_path, encoding="utf-8").read() if os.path.isfile(ts_path) else ""
    comp_dir = os.path.dirname(wxml_path)
    declared = _block_keys(ts, "properties") | _block_keys(ts, "data") | _block_keys(ts, "methods")
    declared |= _setdata_keys(ts) | _behavior_keys(ts, comp_dir)
    if is_page:
        declared |= _page_top_keys(ts)
    # wxml 局部声明源：wx:for 别名（保守放行，局部作用域跟踪不参与判定）＋ wxs 模块名（类 A）
    declared |= {"item", "index"}
    declared |= set(FOR_ALIAS_RE.findall(wxml))
    declared |= set(WXS_MODULE_RE.findall(wxml))

    used = set()
    for expr in EXPR_RE.findall(wxml):
        used |= _top_level_idents(expr)
    return sorted(used - declared) + _shadow_conflicts(wxml, ts)


def scan(root=None):
    """组件面：返回 {组件名: [未声明标识符]}（仅含违规组件）。"""
    base = root or COMP_DIR
    out = {}
    if not os.path.isdir(base):
        return out
    for name in sorted(os.listdir(base)):
        d = os.path.join(base, name)
        wxml_p = os.path.join(d, "index.wxml")
        if not (os.path.isdir(d) and os.path.isfile(wxml_p)):
            continue
        miss = _miss_for(wxml_p, os.path.join(d, "index.ts"), is_page=False)
        if miss:
            out[name] = miss
    return out


def scan_pages(root=None):
    """页面面：树扫 `miniprogram/pages/**/*.wxml`，同名 `.ts` 为声明源。

    返回 {页面相对路径(去 .wxml): [未声明标识符]}。2026-09-24 裁-06 扩面：四类误判判据
    （wxs 模块名／方法名属性透传／内联字面量键／setData 简写）补齐后复扫要求 0 命中。
    """
    base = root or PAGES_DIR
    out = {}
    if not os.path.isdir(base):
        return out
    for dirpath, _dirs, files in os.walk(base):
        for fn in sorted(files):
            if not fn.endswith(".wxml"):
                continue
            wxml_p = os.path.join(dirpath, fn)
            rel = os.path.relpath(wxml_p[: -len(".wxml")], base).replace(os.sep, "/")
            miss = _miss_for(wxml_p, os.path.join(dirpath, fn[: -len(".wxml")] + ".ts"), is_page=True)
            if miss:
                out[rel] = miss
    return out


def scan_all():
    """默认合并面（DEFAULT_TARGETS 两目录），键为相对仓库根路径。"""
    out = {}
    for name, miss in scan().items():
        out["%s/%s" % (os.path.relpath(COMP_DIR, ROOT).replace(os.sep, "/"), name)] = miss
    for rel, miss in scan_pages().items():
        out["%s/%s" % (os.path.relpath(PAGES_DIR, ROOT).replace(os.sep, "/"), rel)] = miss
    return out


def main(argv):
    as_json = "--json" in argv
    only = None
    if "--components" in argv:
        only = "components"
    if "--pages" in argv:
        only = "pages"
    root = None
    if "--root" in argv:
        root = argv[argv.index("--root") + 1]
    if root or only == "components":
        bad = scan(root)
    elif only == "pages":
        bad = scan_pages()
    else:
        bad = scan_all()
    if as_json:
        print(json.dumps(bad, ensure_ascii=False, indent=2))
    elif bad:
        for name, miss in bad.items():
            print("%s: %s" % (name, ", ".join(miss)))
    else:
        print("[OK] 模板变量全部已声明且 wx:for 别名未遮蔽 data 键（properties / data /"
              " setData(含简写) / behavior / methods / Page 顶层 / for 局部 / wxs 模块）")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
