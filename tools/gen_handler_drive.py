#!/usr/bin/env python3
"""生成「页面 → 事件 handler → 方法体 call action」三级映射 + 前端 handler 驱动率（第二层判据修正核心）。

从 miniprogram 源码机器反推（自动发现，改代码重跑即更新）：
  1. 每页 WXML 的 bind*/catch* 事件 handler —— 用户手指能碰的交互点全集（广度轴）。
  2. 每页 TS 的 methods 块，方法名 → 方法体内 call('action') 列表 + wx.* 真机依赖白名单命中。
  3. 测试源码里 handler 是否被「方法调用」驱动（`.handler(` / `page.handler(`）。

用途：供 tools/gen_coverage_matrix.py 消费，把 L2 覆盖判据从「字符串存在性」
（测试代码出现过 call('action') 字符串）改为「路径性」（前端 handler 被真实调用）。

判据口径（诚实、无猜测）：
  - handler 驱动判定用「方法调用形式」：测试源码里出现 `.<handler>(` 即视为被调用 0 次=确定未驱动（下界）；
    >0 次=被驱动（上界，跨页同名时无法静态证归属，矩阵汇总如实标注）。
  - 三级映射按「(页面, handler)」二元组解析，绝不用全局 unique handler 名
    （同名 handler 在多页语义不同，全局去重会错算归属）。

用法：
  python tools/gen_handler_drive.py            # 打印 JSON（供调试/联调矩阵生成器）
  python tools/gen_handler_drive.py --check    # fresh 守卫用：与上次落盘一致校验（预留）
"""
import json
import os
import re
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MP = os.path.join(ROOT, "miniprogram")
TESTS = os.path.join(ROOT, "tests", "miniprogram")
#  效率批：去注释归口到单一实现（块扫描版，实测 6.36×、省 84.3%，
# 对全仓 5775 个 js/ts/wxml/vue 文件逐字节等价，验证件 scripts/tmp/verify_js_comment_strip.py）。
sys.path.insert(0, os.path.join(ROOT, "tools"))
from js_comment_strip import strip_comments  # noqa: E402

# 真机依赖白名单：需前置初始化 / 权限 / 能力，simulate（纯 JS）无法真实验证的系统 API。
# 考勤 WiFi bug（wx.startWifi 缺前置初始化）即此类——不触发 call('action')，旧广度源完全漏掉。
WX_DEVICE_WHITELIST = {
    "startWifi", "chooseImage", "chooseMedia", "chooseLocation", "getLocation",
    "startLocationUpdate", "openLocation", "scanCode", "getFuzzyLocation",
    "authorize", "openSetting", "getSetting",
}

# 方法定义签名（对象方法简写[含 async 前缀] / function 赋值 / 箭头函数赋值），排除控制流关键字。
# async 前缀可选：`async applyFix(e) {`（batch/index.ts:128）这类带 async 的方法此前被漏匹配，
# 导致其方法体内 call('action') 无法反推 → 广度源与驱动映射双双失真。
_METHOD_RE = re.compile(
    r"(?:^|\n)\s*(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*"
    r"(?:\(\s*[^)]*\)\s*\{|:\s*function\s*\(\s*[^)]*\)\s*\{"
    r"|=\s*function\s*\(\s*[^)]*\)\s*\{|=\s*\([^)]*\)\s*=>\s*\{)"
)
_METHOD_KEYWORDS = {
    "if", "for", "while", "switch", "catch", "function", "try", "return",
    "new", "typeof", "else", "do", "delete", "in", "of", "case", "default",
}
_CALL_RE = re.compile(r"\bcall(?:OrToast)?\s*\(\s*['\"]([a-z][a-z0-9_.]*)['\"]")
_WX_RE = re.compile(r"\bwx\.([a-zA-Z0-9_]+)")
_WXML_HANDLER_RE = re.compile(r"\b(?:bind|catch):?[a-z]+\s*=\s*\"([a-zA-Z_$][a-zA-Z0-9_$]*)\"")
_DRIVE_RE = re.compile(r"\.([A-Za-z_$][A-Za-z0-9_$]*)\s*\(")


# 括号配平的扫描字符集：三种引号（进入字符串）、斜杠（可能起注释）、六类括号（计数）。
_BAL_SPECIAL_RE = re.compile(r'["\'`]|/|[()\[\]{}]')


def _balanced(text, open_idx):
    """从 open_idx（'(' 或 '{'）做括号配平（容忍字符串/模板串/行注释/块注释），
    返回 (内部文本, 闭合后索引)。

    注释跳过是关键：`// ... 中文括号（ 或 )` 这类行注释里出现的圆括号曾使 methods 块
    提前闭合（workbench.ts:610 `// 2) 一次拉 17 周...` 的 `)`），导致其后 24 个 handler
    方法体整体漏解析。故必须识别 `//`（行）与 `/* */`（块）注释，括号不参与配平。

    2026-10-11 效率批：原逐字符循环改块扫描（与 js_comment_strip.strip_comments 同手法），
    语义逐字节等价（验证件 scripts/tmp/verify_js_comment_strip.py 的 `_balanced` 对拍）。
    """
    depth = 0
    i = open_idx
    n = len(text)
    while i < n:
        m = _BAL_SPECIAL_RE.search(text, i)
        if m is None:
            break
        j = m.start()
        c = text[j]
        if c == "/":
            nxt = text[j + 1] if j + 1 < n else ""
            if nxt == "/":
                e = text.find("\n", j)
                i = n if e < 0 else e + 1
            elif nxt == "*":
                e = text.find("*/", j + 2)
                i = n if e < 0 else e + 2
            else:
                i = j + 1
            continue
        if c in '"\'`':
            k = j + 1
            while k < n:
                d = text[k]
                if d == "\\":
                    k += 2
                    continue
                if d == c:
                    k += 1
                    break
                k += 1
            i = k
            continue
        if c in "({[":
            depth += 1
            i = j + 1
            continue
        depth -= 1
        if depth == 0:
            return text[open_idx + 1:j], j + 1
        i = j + 1
    return text[open_idx + 1:], n


def _parse_method_body(body_text):
    """解析 methods 块文本 → { 方法名: 方法体文本 }（按签名定位 + 括号配平，精确到方法边界）。"""
    out = {}
    for m in _METHOD_RE.finditer(body_text):
        name = m.group(1)
        if name in _METHOD_KEYWORDS:
            continue
        open_idx = m.end() - 1  # 正则以 '{' 结尾
        inner, _ = _balanced(body_text, open_idx)
        out[name] = inner
    return out


def _page_methods(ts_path):
    """读页面 TS → dict(handler -> {'actions': [...], 'wx': [...]})，方法体来自 methods 块。"""
    text = open(ts_path, encoding="utf-8").read()
    methods = {}
    for m in re.finditer(r"\bmethods\s*:\s*\{", text):
        open_idx = m.end() - 1
        body, _ = _balanced(text, open_idx)
        methods.update(_parse_method_body(body))
    result = {}
    for name, body in methods.items():
        # 动作提取前剥离注释：被注释掉的 call/wx（如 workbench.ts:915 `// call('chat.history',...)`）
        # 不得当作真实动作；字符串/模板串内容保留。
        clean = strip_comments(body)
        result[name] = {
            "actions": sorted(set(_CALL_RE.findall(clean))),
            "wx": sorted(set(_WX_RE.findall(clean)) & WX_DEVICE_WHITELIST),
        }
    return result


def collect_wxml_handlers():
    """每页 WXML 的 bind*/catch* handler 集合。返回 { page: [handler,...] }（per-page 去重）。"""
    out = {}
    for root, _dirs, files in os.walk(os.path.join(MP, "pages")):
        for fn in files:
            if not fn.endswith(".wxml"):
                continue
            fp = os.path.join(root, fn)
            page = os.path.relpath(fp, MP)[:-5].replace(os.sep, "/")
            text = open(fp, encoding="utf-8").read()
            hs = sorted(set(_WXML_HANDLER_RE.findall(text)))
            if hs:
                out[page] = hs
    return out


def _iter_test_files():
    """遍历测试源码文件（仅 *.test.js，排除编译产物 .build 与共享设施 page-driven-helpers.js）。"""
    for root, _dirs, files in os.walk(TESTS):
        if ".build" in root.replace(os.sep, "/"):
            continue
        for fn in files:
            if not fn.endswith(".test.js"):
                continue
            yield os.path.join(root, fn)


_LOAD_RE = re.compile(r"loadPage\(\s*['\"](pages/[a-zA-Z0-9_/:-]+)['\"]")
_RENDER_RE = re.compile(r"renderPage\(\s*['\"](pages/[a-zA-Z0-9_/:-]+)['\"]")
# 归因源：loadPage('pages/X') 或 renderPage('pages/X') —— 两者都会返回页面实例
_PAGE_LOADER_RE = re.compile(
    r"(?:loadPage|renderPage)\(\s*['\"](pages/[a-zA-Z0-9_/:-]+)['\"]"
)
_PAGE_HANDLER_RE = re.compile(r"page\.([A-Za-z_$][A-Za-z0-9_$]*)\s*\(")
# 任意变量驱动：<identifier>.<handler>( —— 覆盖 inst.xxx() / comp.xxx() / page.xxx()
_ANY_VAR_HANDLER_RE = re.compile(
    r"(?<![.\w])([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Za-z_$][A-Za-z0-9_$]*)\s*\("
)


def _find_object_brace(text, pos):
    """从 pos 往前找，找到包含该位置的对象字面体的 `{`，跳过箭头函数体/方法体内的 `{`。

    从 pos-1 往前逐字符扫描：
    - 遇到 `{` → 检查前面是否是函数/方法定义开头（`=>` / `)` / 标识符+`)`），
      如果是则跳过继续往前；否则直接返回（找到对象字面体的 `{`）。
    - 遇到 `}` → 往前找匹配的 `{`，整个 `{...}` 块被跳过（i 移到匹配的 `{` 前面继续）。
    - 其他字符 → 继续往前。

    函数/方法定义开头的判断：从 `{` 位置往前跳过空白后，若末尾是 `)` 或 `=>`，则为函数体。
    """
    i = pos - 1
    while i >= 0:
        c = text[i]
        if c == '{':
            # 检查前面是否是函数/方法定义
            before = text[:i].rstrip()
            if before.endswith(')') or before.endswith('=>'):
                # 方法定义如 `act(page) {` 或箭头函数 `() => {`，跳过
                i -= 1
                continue
            return i
        elif c == '}':
            # 往前找匹配的 {，跳过整个 {} 块
            j = i - 1
            depth = 1
            while j >= 0 and depth > 0:
                if text[j] == '}':
                    depth += 1
                elif text[j] == '{':
                    depth -= 1
                j -= 1
            # j+1 是匹配的 { 位置，j 是 { 前面一个字符
            i = j
            continue
        i -= 1
    return -1


def collect_driven_pairs():
    """按「(页面, handler)」二元组精确归因前端 handler 驱动（判据路径性的关键）。

    三个来源：
    1. spec 块（runOps / PAGE_SPECS / 流程）：`rel:` 为该 spec 对象首字段时，括号配平取出整块，
       块内所有 `page.<handler>(` 归到 rel 页面——跨页同名 handler（如 `_cfOk` 横跨 19 页）
       不再被全局名口径互相污染。
    2. 字面量 `loadPage('pages/X')` / `renderPage('pages/X')` 之后的 ``.(` 顺序归到 X（直到
       下一个归因源）。后者是 simulate-harness 的渲染级测试风格（inst.onDebugTap()）。
    3. spec 块内同时支持 ``.(` 任意变量驱动写法（不局限 `page.`），覆盖 renderPage 返回
       的实例被命名为 inst/comp/page 等多种情形。

    保守口径（宁漏勿错，杜绝假绿）：无法精确归因的调用（loadPage 传变量、函数定义体里的泛型
    page、注释里的调用）一律不计入「已驱动」。

    输入先 strip_comments：注释里的 `page.handler(` / `call('x')`（如 defects.test.js:62
    注释 `// → load() → call('expense.detail')`）不得冒充真实驱动。
    """
    pairs = set()
    for fp in _iter_test_files():
        clean = strip_comments(open(fp, encoding="utf-8").read())
        # 1) spec 块归因（支持 page.<h>( 与 <var>.<h>( 两种写法）
        #    rel 可出现在对象字面量任意位置（seed/role/label 等字段之前或之后均可）
        for m in re.finditer(r"rel:\s*['\"](pages/[a-zA-Z0-9_/:-]+)['\"]", clean):
            rel = m.group(1)
            brace = _find_object_brace(clean, m.start())
            if brace == -1:
                continue
            body, _ = _balanced(clean, brace)
            for hm in _PAGE_HANDLER_RE.finditer(body):
                pairs.add((rel, hm.group(1)))
            for hm in _ANY_VAR_HANDLER_RE.finditer(body):
                pairs.add((rel, hm.group(2)))
        # 2) 字面量 loadPage / renderPage 顺序归因
        pos = 0
        cur = None
        for m in _PAGE_LOADER_RE.finditer(clean):
            seg = clean[pos:m.start()]
            if cur:
                for hm in _ANY_VAR_HANDLER_RE.finditer(seg):
                    pairs.add((cur, hm.group(2)))
            cur = m.group(1)
            pos = m.end()
        if cur:
            for hm in _ANY_VAR_HANDLER_RE.finditer(clean[pos:]):
                pairs.add((cur, hm.group(2)))
    return pairs


def collect_driven_handlers():
    """扫描测试源码，返回「被方法调用驱动」的 handler 名集合（全局口径，上界——已废弃主用，仅供对比）。

    仅统计「方法调用形式」`.<handler>(`，与「字符串存在」严格区分——这是判据修正的关键：
    一个 handler 名在测试里以 call('xxx') 字符串或注释出现，不算驱动。

    注意：此全局口径会因跨页同名 handler 而错算归属，矩阵生成器应改用 collect_driven_pairs()。
    """
    driven = set()
    for fp in _iter_test_files():
        text = strip_comments(open(fp, encoding="utf-8").read())
        for m in _DRIVE_RE.finditer(text):
            driven.add(m.group(1))
    return driven


def _load_drive_exempt_pages():
    """读 canon.d/guards.yaml 的 drive_exempt_pages（驱动率分母豁免页）。

    独立解析 YAML，不依赖 canon_schema（避免与守卫工具耦合 / 循环导入）。
    文件缺失或字段不存在时返回空集合（降级为「不豁免」），不影响既有扫描。
    """
    try:
        import yaml  # PyYAML 已在项目依赖中
    except Exception:
        return set()
    guards_path = os.path.join(ROOT, "canon.d", "guards.yaml")
    if not os.path.exists(guards_path):
        return set()
    try:
        with open(guards_path, encoding="utf-8") as f:
            cfg = yaml.safe_load(f) or {}
    except Exception:
        return set()
    vals = (cfg.get("drive_exempt_pages") or {}).get("values") or []
    return set(vals)


def scan():
    """主扫描：返回完整三级映射 + (页面, handler) 二元组精确驱动判定。

    返回的 pages/summary 始终含全量（含 drive_exempt_pages 豁免页），保证既有消费方
    （gen_coverage_matrix 总表、ratchet 基线）行为不变；豁免信息通过 summary.exempt_*
    与每页 rows 的 page 级标记暴露，由消费方按需扣减。
    """
    exempt_pages = _load_drive_exempt_pages()
    wxml_handlers = collect_wxml_handlers()
    driven_pairs = collect_driven_pairs()

    pages = {}
    for page, handlers in sorted(wxml_handlers.items()):
        ts_path = os.path.join(MP, page + ".ts")
        methods = _page_methods(ts_path) if os.path.exists(ts_path) else {}
        rows = []
        for h in handlers:
            info = methods.get(h, {})
            rows.append({
                "handler": h,
                "actions": info.get("actions", []),
                "wx": info.get("wx", []),
                "in_page_methods": h in methods,
                "driven": (page, h) in driven_pairs,
            })
        pages[page] = rows

    total = sum(len(v) for v in pages.values())
    driven_count = sum(1 for v in pages.values() for r in v if r["driven"])
    # 业务口径（剔除豁免页）派生字段——消费方按需使用，不改动全量口径
    biz_handlers = sum(len(v) for p, v in pages.items() if p not in exempt_pages)
    biz_driven = sum(1 for p, v in pages.items() if p not in exempt_pages
                     for r in v if r["driven"])
    exempt_handlers = sum(len(v) for p, v in pages.items() if p in exempt_pages)
    exempt_driven = sum(1 for p, v in pages.items() if p in exempt_pages
                        for r in v if r["driven"])
    return {
        "pages": pages,
        "exempt_pages": sorted(exempt_pages),
        "summary": {
            "pages": len(pages),
            "handlers": total,
            "driven": driven_count,
            "undriven": total - driven_count,
            # 业务口径派生（剔除 exempt_pages）
            "biz_handlers": biz_handlers,
            "biz_driven": biz_driven,
            "biz_undriven": biz_handlers - biz_driven,
            "exempt_handlers": exempt_handlers,
            "exempt_driven": exempt_driven,
            "exempt_undriven": exempt_handlers - exempt_driven,
        },
    }


def main():
    data = scan()
    if "--check" in sys.argv:
        # 预留：后续若落盘供 fresh 守卫，在此比对；当前矩阵生成器直接内存消费 scan()。
        print("✅ handler 驱动映射扫描完成：%d 页 / %d handler / 驱动 %d / 未驱动 %d"
              % (data["summary"]["pages"], data["summary"]["handlers"],
                 data["summary"]["driven"], data["summary"]["undriven"]))
        return 0
    print(json.dumps(data, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())