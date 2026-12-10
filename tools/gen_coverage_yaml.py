#!/usr/bin/env python3
"""生成 canon.d/data.coverage.yaml（测试覆盖广度枚举源，SSOT）。

功能点（features）：miniprogram 各页面 .ts 里 call('action') 的去重 action 列表 ——「该测什么」。
流程（flows）：.ts 里 navTo/navigateTo/redirectTo/reLaunch/switchTab 的跳转边 ——「该测什么路径」。
交互点（handlers）：各页面 WXML bind*/catch* 事件 handler + 其方法体内 call('action')/wx.* 白名单命中 ——
    「用户手指能碰的交互点全集」（补纯前端交互 / 真机依赖这类不触发 call 却极易「点一下就崩」的盲区）。

机器派生自 miniprogram 源码；tests/test_coverage_family.py 守卫 canon 清单与代码一致。

用法：
  python tools/gen_coverage_yaml.py            # 生成 canon.d/data.coverage.yaml
  python tools/gen_coverage_yaml.py --check    # 对比现有（fresh 守卫用），退出码 0=一致 1=漂移
"""
import re, os, glob, sys
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MP = os.path.join(ROOT, "miniprogram")
OUT = os.path.join(ROOT, "canon.d", "data.coverage.yaml")

# 真机依赖白名单（与 tools/gen_handler_drive.py 同口径）：需前置初始化/权限/能力，simulate 无法真实验证。
WX_DEVICE_WHITELIST = {
    "startWifi", "chooseImage", "chooseMedia", "chooseLocation", "getLocation",
    "startLocationUpdate", "openLocation", "scanCode", "getFuzzyLocation",
    "authorize", "openSetting", "getSetting",
}


def _strip_comments(text):
    """剥离 JS 注释（// 与 /* */），保留字符串/模板串内容（与 gen_handler_drive.py 同口径）。

    目的：被注释掉的 call('action')（如 workbench.ts:915 `// call('chat.history', ...)`）
    是未接线的 TODO，不得进入「该测什么」的枚举源。
    """
    out = []
    i = 0
    n = len(text)
    in_str = None
    in_line = False
    in_block = False
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if in_str:
            out.append(c)
            if c == "\\":
                if i + 1 < n:
                    out.append(text[i + 1])
                    i += 1
            elif c == in_str:
                in_str = None
        elif in_line:
            if c == "\n":
                in_line = False
                out.append(c)
        elif in_block:
            if c == "*" and nxt == "/":
                in_block = False
                i += 1
        else:
            if c in ('"', "'", "`"):
                in_str = c
                out.append(c)
            elif c == "/" and nxt == "/":
                in_line = True
                i += 1
            elif c == "/" and nxt == "*":
                in_block = True
                i += 1
            else:
                out.append(c)
        i += 1
    return "".join(out)


# call/callOrToast 的 action 名提取（功能点与交互点两段共用，单源）。
# 泛型实参可选：`call<ItemListOut>('item.list', …)` 与 `call('item.list', …)` 必须同账
# —— 视图层类型化后调用点常写成显式泛型形态，旧正则对它静默漏抽（整条 action 从账上消失）。
# `<.*?>` 非贪婪 + 默认不跨行：靠回溯吃下嵌套尖括号（`<Map<string, number>>`），
# 同时把误配半径限在同一行内。
_CALL_ACTION_RE = re.compile(r"\bcall(?:OrToast)?\s*(?:<.*?>)?\s*\(\s*['\"]([a-zA-Z][a-zA-Z0-9_.]*)['\"]")


# ---- 1. 功能点：页面 → call action 列表 ----
features = []
for ts in glob.glob(os.path.join(MP, "pages", "**", "*.ts"), recursive=True):
    rel = os.path.relpath(ts, MP).replace(os.sep, "/")
    page = rel[:-3]  # 去 .ts
    text = _strip_comments(open(ts, encoding="utf-8").read())
    actions = sorted(set(_CALL_ACTION_RE.findall(text)))
    if actions:
        features.append({"page": page, "actions": actions})

features.sort(key=lambda f: f["page"])

# ---- 2. 流程：navTo 跳转边 ----
flows = []
for ts in glob.glob(os.path.join(MP, "pages", "**", "*.ts"), recursive=True):
    rel = os.path.relpath(ts, MP).replace(os.sep, "/")
    from_page = rel[:-3]
    text = open(ts, encoding="utf-8").read()
    for m in re.finditer(r"(?:navTo|navigateTo|redirectTo|reLaunch|switchTab)\(\s*[`'\"](/pages/[^`'\"]+?)[`'\"]", text):
        target = m.group(1)
        # 模板串插值（如 workbench.ts:868 `` `/pages/qa/qa${convId ? '?conversation_id=' + convId : ''}` ``）：
        # 正则会在 `${` 处截断，需取静态前缀为路径、全串按 `xxx=` 提取参数，避免生成 `qa${convId` 脏边。
        if "${" in target:
            to_page = target.split("${")[0].split("?")[0].lstrip("/")
            params = sorted(set(re.findall(r"([a-z_]+)=", target)))
        else:
            to_page = target.split("?")[0].lstrip("/")
            params = sorted(set(re.findall(r"([a-z_]+)=", target.split("?")[-1]))) if "?" in target else []
        if not to_page:
            continue
        flows.append({"from_page": from_page, "to_page": to_page, "params": params})

# 三元组去重：同一 (from, to, params) 只留一条（如 workbench→qa 条件跳转与无条件跳转都命中时合并）。
flows = sorted({(f["from_page"], f["to_page"], tuple(f["params"])) for f in flows})
flows = [{"from_page": f, "to_page": t, "params": list(p)} for f, t, p in flows]


# ---- 3. 交互点：WXML handler + 方法体 call/wx.* 命中 ----
_WXML_HANDLER_RE = re.compile(r"\b(?:bind|catch):?[a-z]+\s*=\s*\"([a-zA-Z_$][a-zA-Z0-9_$]*)\"")
# 与功能点段同一正则（单源）：泛型实参形态在交互点账上同样不得漏抽。
_CALL_RE = _CALL_ACTION_RE
_WX_RE = re.compile(r"\bwx\.([a-zA-Z0-9_]+)")
# async 前缀可选（`async applyFix(e) {`），排除控制流关键字。
_METHOD_RE = re.compile(
    r"(?:^|\n)\s*(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*"
    r"(?:\(\s*[^)]*\)\s*\{|:\s*function\s*\(\s*[^)]*\)\s*\{"
    r"|=\s*function\s*\(\s*[^)]*\)\s*\{|=\s*\([^)]*\)\s*=>\s*\{)"
)
_METHOD_KEYWORDS = {
    "if", "for", "while", "switch", "catch", "function", "try", "return",
    "new", "typeof", "else", "do", "delete", "in", "of", "case", "default",
}


def _balanced(text, open_idx):
    """括号配平，容忍字符串/模板串/行注释/块注释（注释里的括号不参与配平）。

    关键：`// ... 中文括号（ 或 )` 这类行注释里的圆括号曾使 workbench.ts:610 的
    methods 块提前闭合，导致其后 handler 方法体整体漏解析，故须跳过注释。
    """
    depth = 0
    i = open_idx
    n = len(text)
    in_str = None
    in_line_comment = False
    in_block_comment = False
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if in_str:
            if c == "\\":
                i += 1
            elif c == in_str:
                in_str = None
        elif in_line_comment:
            if c == "\n":
                in_line_comment = False
        elif in_block_comment:
            if c == "*" and nxt == "/":
                in_block_comment = False
                i += 1
        else:
            if c in ('"', "'", "`"):
                in_str = c
            elif c == "/" and nxt == "/":
                in_line_comment = True
                i += 1
            elif c == "/" and nxt == "*":
                in_block_comment = True
                i += 1
            elif c in "({[":
                depth += 1
            elif c in ")}]":
                depth -= 1
                if depth == 0:
                    return text[open_idx + 1:i], i + 1
        i += 1
    return text[open_idx + 1:], n


def _page_method_actions(ts_path):
    """返回 { 方法名: (actions, wx_hits) }，只解析 methods 块内方法体。"""
    text = _strip_comments(open(ts_path, encoding="utf-8").read())
    methods = {}
    for m in re.finditer(r"\bmethods\s*:\s*\{", text):
        open_idx = m.end() - 1
        body, _ = _balanced(text, open_idx)
        for mm in _METHOD_RE.finditer(body):
            name = mm.group(1)
            if name in _METHOD_KEYWORDS:
                continue
            inner, _ = _balanced(body, mm.end() - 1)
            methods[name] = (
                sorted(set(_CALL_RE.findall(inner))),
                sorted(set(_WX_RE.findall(inner)) & WX_DEVICE_WHITELIST),
            )
    return methods


handlers = []
for wxml in glob.glob(os.path.join(MP, "pages", "**", "*.wxml"), recursive=True):
    page = os.path.relpath(wxml, MP)[:-5].replace(os.sep, "/")
    wtext = open(wxml, encoding="utf-8").read()
    hs = sorted(set(_WXML_HANDLER_RE.findall(wtext)))
    if not hs:
        continue
    ts_path = os.path.join(MP, page + ".ts")
    methods = _page_method_actions(ts_path) if os.path.exists(ts_path) else {}
    page_handlers = []
    for h in hs:
        acts, wx_hits = methods.get(h, ([], []))
        page_handlers.append({"page": page, "handler": h, "actions": acts, "wx": wx_hits})
    handlers.extend(page_handlers)

handlers.sort(key=lambda h: (h["page"], h["handler"]))


def render():
    lines = [
        "# 测试覆盖广度枚举源（功能点 + 交互点 + 流程）——「该测什么」的单一事实源（SSOT）。",
        "# 机器派生自 miniprogram 源码，由 tools/gen_coverage_yaml.py 生成；禁手改。",
        "# 改代码后跑：python tools/gen_coverage_yaml.py && python -m pytest tests/test_coverage_family.py",
        "features:",
    ]
    for f in features:
        lines.append(f'  - page: "{f["page"]}"')
        if f["actions"]:
            lines.append(f'    actions: [{", ".join(repr(a) for a in f["actions"])}]')
        else:
            lines.append("    actions: []")
    lines.append("handlers:")
    for h in handlers:
        lines.append(f'  - page: "{h["page"]}"')
        lines.append(f'    handler: "{h["handler"]}"')
        lines.append(f'    actions: [{", ".join(repr(a) for a in h["actions"])}]')
        lines.append(f'    wx: [{", ".join(repr(w) for w in h["wx"])}]')
    lines.append("flows:")
    for f in flows:
        lines.append(f'  - from_page: "{f["from_page"]}"')
        lines.append(f'    to_page: "{f["to_page"]}"')
        lines.append(f'    params: [{", ".join(repr(p) for p in f["params"])}]')
    return "\n".join(lines) + "\n"


def main():
    content = render()
    if "--check" in sys.argv:
        if not os.path.exists(OUT):
            print(f"❌ {OUT} 不存在")
            return 1
        existing = open(OUT, encoding="utf-8").read()
        if existing == content:
            print(f"✅ coverage.yaml 新鲜（{len(features)} 功能点 / {len(handlers)} 交互点 / {len(flows)} 流程边）")
            return 0
        print(f"❌ coverage.yaml 漂移（{len(features)} 功能点 / {len(handlers)} 交互点 / {len(flows)} 流程边），请重跑生成器")
        return 1
    # 幂等写（修复）：内容与现有相同则跳过 touch——否则每次生成
    # （serve_docs watcher 触发 compile 等）都更新 mtime，git 判工作区 M（stat 噪声污染）。
    try:
        existing = open(OUT, encoding="utf-8").read()
    except OSError:
        existing = None
    if existing == content:
        print(f"✅ coverage.yaml 新鲜（{len(features)} 功能点 / {len(handlers)} 交互点 / {len(flows)} 流程边），未 touch")
        return 0
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    print(f"✅ 生成 {OUT}：{len(features)} 功能点 / {len(handlers)} 交互点 / {len(flows)} 流程边")
    return 0


if __name__ == "__main__":
    sys.exit(main())
