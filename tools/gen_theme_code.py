# -*- coding: utf-8 -*-
"""gen_theme_code.py - generate theme system artifacts from canon themeRegistry.

Single source of truth = canon.d/design.yaml themeRegistry (visual fields) + themeGroups (分组/顺序轴).
After editing canon, run this script to regenerate the theme code artifacts, tests and docs.
"""
import os
import sys
import re
import json
import hashlib

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ---------------------------------------------------------------------------
# 主题资源 URL 版本化（内容 hash）
# ---------------------------------------------------------------------------
# 契约：canon.d/design.yaml 的 img / tabIcons 只声明「server 静态逻辑路径」（形如
#   /mp/themes/tab/hello-kitty/1.png），真实文件在 server/public/<该路径>。
# 生成期把文件内容 sha256 前 8 位拼成 ?v=<hash> —— 图片内容一变 URL 即变，
# 绕开客户端（微信号召同 URL 吃本地缓存）的旧图问题。
# 文件缺失 fail-fast：canon 指向不存在的资源必须立刻炸，不许静默产出死链。
STATIC_ROOT = os.path.join(REPO_ROOT, "server", "public")

_hash_cache: dict[str, str] = {}


def asset_url(rel_path: str) -> str:
    """canon 逻辑路径 → 带内容 hash 的静态 URL（/mp/... ?v=<hash8>）。"""
    if not isinstance(rel_path, str) or not rel_path.startswith("/"):
        raise SystemExit(
            "FATAL: 主题资源路径必须以 / 开头（canon.d/design.yaml）：%r" % (rel_path,))
    abs_path = os.path.join(STATIC_ROOT, rel_path.lstrip("/"))
    if not os.path.isfile(abs_path):
        raise SystemExit(
            "FATAL: 主题资源文件不存在：%s\n  canon 声明路径=%r\n  → 把文件放进 server/public/ 或修正 canon.d/design.yaml"
            % (os.path.relpath(abs_path, REPO_ROOT), rel_path))
    digest = _hash_cache.get(abs_path)
    if digest is None:
        h = hashlib.sha256()
        with open(abs_path, "rb") as f:
            for chunk in iter(lambda: f.read(65536), b""):
                h.update(chunk)
        digest = h.hexdigest()[:8]
        _hash_cache[abs_path] = digest
    return "%s?v=%s" % (rel_path, digest)


def _js_str(s):
    # JSON string literal is also valid JS/TS string (handles CJK escaping).
    return json.dumps(s, ensure_ascii=False)


def _srgb_lum(hex_color):
    """sRGB 相对亮度（0-1），与 tests/test_theme_contrast.py 深色档判定同口径。"""
    h = str(hex_color or "").lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) != 6:
        return 1.0
    lin = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255.0
        lin.append(c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


# ---------------------------------------------------------------------------
# 主题 token 构建期派生（JS/Canvas 取色）
# ---------------------------------------------------------------------------
# 背景：小程序 JS 无 getComputedStyle，canvas 绘制类组件（如 s-ai-fab 液态球）与
# data URI 渲染层（如 pages/reports 的图表 SVG——独立图片文档同样不解析 var()）运行时
# 读不到 CSS 变量。SSOT 仍是主题 wxss（token 色值）——此处解析各主题 .theme-X 块定义的
# 下列 token 槽（缺槽回落 _base.wxss page 默认值），按 ThemeDef 字段写进 theme.generated.ts。
# 禁止在 canon/JS 再抄第三份。
THEMES_DIR = os.path.join(REPO_ROOT, "miniprogram", "styles", "themes")

# ThemeDef 字段名 → 该字段按序对应的 wxss token 槽
#   brand: [base, strong, ink]  —— 品牌三色
#   text:  [primary, secondary] —— 正文两级（canvas/data URI 文字取色；可读性由
#                                  tests/test_theme_contrast.py G-C1 对 --bg-surface 的 AA 硬断覆盖）
_TOKEN_SLOTS = {
    "brand": ("brand", "brand-strong", "brand-ink"),
    "text": ("text", "text-secondary"),
}


def _token_hex(text, name):
    """解析 --<name>: #RRGGBB 取值（大写）；先剥 CSS 注释防注释内色值误命中，查无返回 None。"""
    stripped = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    m = re.search(r"--%s\s*:\s*(#[0-9A-Fa-f]{6})\s*;" % re.escape(name), stripped)
    return m.group(1).upper() if m else None


def load_token_slots(theme_ids, field):
    """{theme_id: [v1, v2, ...]}——按 _TOKEN_SLOTS[field] 顺序取主题 wxss 有效值（缺槽回 _base page 默认）。"""
    slots = _TOKEN_SLOTS[field]
    base_path = os.path.join(THEMES_DIR, "_base.wxss")
    with open(base_path, encoding="utf-8") as f:
        base_text = f.read()
    defaults = [_token_hex(base_text, tok) for tok in slots]
    if not all(defaults):
        raise SystemExit(
            "FATAL: _base.wxss 缺 %s 默认值，无法派生 %s 字段"
            % ("/".join("--" + t for t in slots), field))
    out = {}
    for tid in theme_ids:
        path = os.path.join(THEMES_DIR, "%s.wxss" % tid)
        if not os.path.isfile(path):
            raise SystemExit(
                "FATAL: 主题 token 源文件不存在：%s\n  → 补 miniprogram/styles/themes/%s.wxss 或在 canon 禁用该主题"
                % (os.path.relpath(path, REPO_ROOT), tid))
        with open(path, encoding="utf-8") as f:
            text = f.read()
        out[tid] = [(_token_hex(text, tok) or defaults[i]) for i, tok in enumerate(slots)]
    return out


def replace_block(text, name, body, comment="//", block_comment=False):
    # Wrap body between GEN:BLOCK markers; re-run replaces the whole block.
    # comment: line-comment prefix per file type ("//" for JS/TS, "#" for Python).
    # block_comment=True: emit whole-line CSS block comments ("/* >>> ... */"),
    if block_comment:
        start_marker = "/* >>> GEN:BLOCK %s */" % name
        end_marker = "/* <<< GEN:BLOCK %s */" % name
    else:
        start_marker = "%s >>> GEN:BLOCK %s" % (comment, name)
        end_marker = "%s <<< GEN:BLOCK %s" % (comment, name)
    pat = re.compile(re.escape(start_marker) + r".*?" + re.escape(end_marker) + r"\n?", re.S)
    block = "%s\n%s\n%s\n" % (start_marker, body.rstrip("\n"), end_marker)
    if pat.search(text):
        return pat.sub(lambda m: block, text)
    return text.rstrip("\n") + "\n\n" + block


def render_ts(themes, groups, default_theme, dark_follow=None):
    L = []
    L.append("// AUTO-GENERATED - DO NOT EDIT - from tools/gen_theme_code.py (canon themeRegistry)")
    L.append("// SSOT = canon.d/design.yaml themeRegistry. Edit canon, then run gen_theme_code.py.")
    L.append("// brand / text 字段例外：SSOT = miniprogram/styles/themes/*.wxss 的 --brand* 与 --text* token（构建期派生，见 §4.4 主题系统文档）")
    L.append("// Consumer (theme.ts): import { THEMES, THEME_GROUPS, DEFAULT_THEME } from './theme.generated';")
    L.append("")
    L.append("export interface ThemeDef {")
    L.append("  id: string;")
    L.append("  name: string;")
    L.append("  desc: string;")
    L.append("  swatches: string[];")
    L.append("  navBg: string;")
    L.append("  navFg: 'white' | 'black';")
    L.append("  tabActive?: string;")
    L.append("  tabInactive?: string;")
    L.append("  chart: string[];")
    L.append("  brand: string[]; // [base, strong, ink] = 主题 wxss --brand/--brand-strong/--brand-ink 有效值（缺槽回落 _base page 默认）；canvas/JS 取色唯一通道，禁写死色值")
    L.append("  text: string[]; // [primary, secondary] = 主题 wxss --text/--text-secondary 有效值（缺槽回落 _base page 默认）；data URI/canvas 文字取色通道，禁写死色值（可读性随 G-C1 的 --bg-surface AA 硬断）")
    L.append("  img?: string;")
    L.append("  tabIcons?: string[]; // 联名主题按位图标：index = navbar 槽位 0-4（12345 依次，与 tab 模块 key 解耦）")
    L.append("  selectorHidden?: boolean; // 选择器隐藏（能力保留）：选择器不展示，存量手选/登录恢复不受影响")
    L.append("}")
    L.append("")
    L.append("export const THEMES: ThemeDef[] = [")
    for t in themes:
        L.append("  {")
        L.append("    id: %s," % _js_str(t["id"]))
        L.append("    name: %s," % _js_str(t["name"]))
        L.append("    desc: %s," % _js_str(t["desc"]))
        L.append("    swatches: [%s]," % ", ".join(_js_str(x) for x in t["swatches"]))
        L.append("    navBg: %s," % _js_str(t["navBg"]))
        L.append("    navFg: %s," % _js_str(t["navFg"]))
        if t.get("tabActive"):
            L.append("    tabActive: %s," % _js_str(t["tabActive"]))
        if t.get("tabInactive"):
            L.append("    tabInactive: %s," % _js_str(t["tabInactive"]))
        L.append("    chart: [%s]," % ", ".join(_js_str(x) for x in t["chart"]))
        L.append("    brand: [%s]," % ", ".join(_js_str(x) for x in t["brand"]))
        L.append("    text: [%s]," % ", ".join(_js_str(x) for x in t["text"]))
        if t.get("img"):
            L.append("    img: %s," % _js_str(t["img"]))
        if t.get("tabIcons"):
            L.append("    tabIcons: [%s]," % ", ".join(_js_str(x) for x in t["tabIcons"]))
        if t.get("selectorHidden"):
            L.append("    selectorHidden: true,")
        L.append("  },")
    L.append("];")
    L.append("")
    L.append("export const THEME_GROUPS: { title: string; rec: string; ids: string[] }[] = [")
    for g in groups:
        L.append("  { title: %s, rec: %s, ids: [%s] }," % (
            _js_str(g["title"]), _js_str(g["rec"]), ", ".join(_js_str(i) for i in g["ids"])))
    L.append("];")
    L.append("")
    L.append("export const DEFAULT_THEME = %s;" % _js_str(default_theme))
    L.append("")
    L.append("// 跟随系统深浅映射（SSOT = canon themeSystemFollow；豁免 = 联名 ip 组 + 深色主题，手选已是深色/联名保持不动）。")
    L.append("// 消费（theme.ts）：系统深色且手选命中本表 → 生效目标主题；查无 → 保持手选。系统回浅色自动切回手选。")
    L.append("export const DARK_FOLLOW_MAP: Record<string, string> = {")
    for k in sorted(dark_follow or {}):
        L.append("  %s: %s," % (_js_str(k), _js_str(dark_follow[k])))
    L.append("};")
    L.append("")
    return "\n".join(L)


def render_expected(themes):
    ids = [t["id"] for t in themes]
    L = ["EXPECTED_THEMES = ["]
    for i in ids:
        L.append("    %r," % i)
    L.append("]")
    return "\n".join(L)


def render_wxss_imports(themes):
    ids = [t["id"] for t in themes]
    return "\n".join('@import "%s.wxss";' % i for i in ids)


def _render_theme_whitelist(themes):
    ids = [t["id"] for t in themes]
    L = [
        "/** 主题白名单（SSOT = canon.d/design.yaml themeRegistry，由 tools/gen_theme_code.py 发射，禁手改） */",
        "const THEME_WHITELIST = new Set([",
    ]
    for i in ids:
        L.append("  '%s'," % i)
    L.append("])")
    return "\n".join(L)


def render_theme_whitelist():
    """server 侧主题白名单块正文；无参包装供 G-2 新鲜度闸门重跑比对。"""
    themes, _, _, _ = load_data()
    return _render_theme_whitelist(themes)


def load_data():
    sys.path.insert(0, REPO_ROOT)
    from tools.canon_schema import load_canon_dict
    raw = load_canon_dict()
    design = raw["design"]
    reg = design["themeRegistry"]
    theme_groups_cfg = design["themeGroups"]
    default_theme = design["defaultTheme"]
    themes_order = []
    seen = set()
    for g, gcfg in theme_groups_cfg.items():
        for i in gcfg.get("list", []):
            if i in reg and i not in seen:
                seen.add(i)
                themes_order.append(i)
    # 兜底：themeRegistry 里有但 themeGroups.list 未覆盖的主题，按注册表顺序补在末尾（避免遗漏）。
    for i in reg:
        if i not in seen:
            seen.add(i)
            themes_order.append(i)
    # enabled 过滤（单一 SSOT 收口）：缺省视为启用；enabled is False 的主题从所有产物消失。
    # 但 defaultTheme 永远强制保留，避免 DEFAULT_THEME 落空导致前端崩溃。
    disabled = []
    for i in themes_order:
        e = reg[i]
        if e.get("enabled") is False and i != default_theme:
            disabled.append(i)
    if default_theme in reg and reg[default_theme].get("enabled") is False:
        sys.stderr.write(
            "WARN: defaultTheme %r 被标记为 enabled:false，已强制保留以避免 DEFAULT_THEME 落空；请复核。\n" % default_theme)
    themes_order = [i for i in themes_order if i not in set(disabled)]
    if disabled:
        sys.stderr.write("INFO: 以下主题已禁用（不输出到任何产物）：%s\n" % ", ".join(disabled))
    themes = []
    for i in themes_order:
        e = reg[i]
        d = {
            "id": i,
            "name": e["name"],
            "desc": e["desc"],
            "swatches": list(e["swatches"]),
            "navBg": e["navBg"],
            "navFg": e["navFg"],
            "chart": list(e["chart"]),
        }
        if e.get("tabActive"):
            d["tabActive"] = e["tabActive"]
        if e.get("tabInactive"):
            d["tabInactive"] = e["tabInactive"]
        # 主题资源：canon 只声明逻辑路径，此处拼内容 hash（见 asset_url 契约）
        if e.get("img"):
            d["img"] = asset_url(e["img"])
        if e.get("tabIcons"):
            d["tabIcons"] = [asset_url(x) for x in e["tabIcons"]]
        # 选择器隐藏：选择器不展示、
        # 存量手选/登录恢复不受影响（THEMES/THEME_GROUPS/白名单/EXPECTED 全量保留，仅展示层过滤）。
        if e.get("selectorHidden") is True:
            d["selectorHidden"] = True
        themes.append(d)
    # brand / text 字段：从主题 wxss（token SSOT）构建期派生，供 canvas/JS 取色（见文件头注释）
    ids = [t["id"] for t in themes]
    brand_map = load_token_slots(ids, "brand")
    text_map = load_token_slots(ids, "text")
    for t in themes:
        t["brand"] = brand_map[t["id"]]
        t["text"] = text_map[t["id"]]
    # THEME_GROUPS（前端分组展示）：顺序 = themeGroups 字典顺序；ids = 该组 list 内、已启用、且存在于 registry 的主题。
    groups = []
    for g, gcfg in theme_groups_cfg.items():
        ids = [i for i in gcfg.get("list", []) if i in reg and i not in set(disabled)]
        if not ids:
            continue
        title = gcfg.get("name")
        if not title:
            raise SystemExit("FATAL: themeGroups[%r].name 展示名为空，请在 canon.d/design.yaml 登记分组名" % g)
        # 推荐开关（SSOT）：优先取分组内显式 recommended:true 的主题（按 list 顺序首个）；
        # 推荐位/兜底首项若为选择器隐藏主题（selectorHidden）则顺延到首个可见主题（推荐位不可指向藏起来的卡）。
        vis_ids = [i for i in ids if reg[i].get("selectorHidden") is not True] or ids
        rec_id = next((i for i in vis_ids if reg[i].get("recommended") is True), vis_ids[0])
        groups.append({"title": title, "rec": rec_id, "ids": ids})
    # DARK_FOLLOW_MAP（跟随系统深浅，SSOT = canon themeSystemFollow）：
    # 豁免 = 联名 ip 组（联名主题不切）+ 深色主题（swatches[0] 亮度 <0.5，手选已是深色无需切）。
    # overrides 显式指定优先于 defaultTarget；defaultTarget 仅落到其余浅色非联名主题上。
    follow_cfg = design.get("themeSystemFollow") or {}
    default_target = follow_cfg.get("defaultTarget")
    overrides = follow_cfg.get("overrides") or {}
    for k in overrides:
        if k not in reg:
            raise SystemExit("FATAL: themeSystemFollow.overrides 引用未注册主题 %r" % k)
        if overrides[k] not in reg:
            raise SystemExit("FATAL: themeSystemFollow.overrides[%r] 目标 %r 未注册" % (k, overrides[k]))
    ip_ids = set(theme_groups_cfg.get("ip", {}).get("list", []))
    dark_follow = {}
    for i in themes_order:
        if i in ip_ids:
            continue
        if i in overrides:
            dark_follow[i] = overrides[i]
        elif default_target:
            if _srgb_lum(reg[i]["swatches"][0]) < 0.5:
                continue  # 深色主题豁免
            dark_follow[i] = default_target
    return themes, groups, default_theme, dark_follow


def main():
    themes, groups, default_theme, dark_follow = load_data()
    ts_text = render_ts(themes, groups, default_theme, dark_follow)
    if "--stdout" in sys.argv:
        sys.stdout.write(ts_text)
        return
    # server 侧白名单落点先校验标记再写任何产物：replace_block 找不到标记会把块追加到文件末尾
    # （= 白名单失效却无人知），故此处 fail-loud，禁盲目半量重生成。
    auth_path = os.path.join(REPO_ROOT, "server", "app", "controllers", "AuthController.ts")
    auth_text = open(auth_path, encoding="utf-8").read()
    if "// >>> GEN:BLOCK theme-whitelist" not in auth_text:
        sys.exit("FATAL: %s 缺 GEN:BLOCK theme-whitelist 标记" % os.path.relpath(auth_path, REPO_ROOT))
    ts_path = os.path.join(REPO_ROOT, "miniprogram", "utils", "theme.generated.ts")
    with open(ts_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(ts_text)
    print("written: %s (%d themes)" % (os.path.relpath(ts_path, REPO_ROOT), len(themes)))

    # server 侧主题白名单（登录/切主题校验用）：同一 SSOT 发射，禁在 AuthController.ts 手维护副本。
    auth_text = replace_block(auth_text, "theme-whitelist", _render_theme_whitelist(themes), comment="//")
    with open(auth_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(auth_text)
    print("patched: %s (THEME_WHITELIST)" % os.path.relpath(auth_path, REPO_ROOT))

    test_path = os.path.join(REPO_ROOT, "tests", "test_themes.py")
    test_text = open(test_path, encoding="utf-8").read()
    test_text = replace_block(test_text, "theme-expected", render_expected(themes), comment="#")
    with open(test_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(test_text)
    print("patched: %s (EXPECTED_THEMES)" % os.path.relpath(test_path, REPO_ROOT))

    wxss_path = os.path.join(REPO_ROOT, "miniprogram", "styles", "themes", "index.wxss")
    wxss_text = open(wxss_path, encoding="utf-8").read()
    wxss_text = replace_block(wxss_text, "theme-imports", render_wxss_imports(themes), block_comment=True)
    with open(wxss_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(wxss_text)
    print("patched: %s (@import list)" % os.path.relpath(wxss_path, REPO_ROOT))


if __name__ == "__main__":
    main()
