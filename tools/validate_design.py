#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
validate_design.py — 设计体系「契约 ↔ 渲染」机器反查守卫（2026-08-20 建）。

治理架构：canon.d/design.yaml = 契约 SSOT（决策+关键值+白名单+组件清单）；
miniprogram/styles/themes/_base.wxss = 渲染 SSOT（token 全量，代码事实源）。
本脚本反解析 wxss 与 canon 交叉比对，漂移即 FAIL——让 P1 收归的契约成为可执行守卫。

比对规则：
  ① canon.coreTokens 每项必须存在于 _base.wxss page 块且值一致（不一致 → FAIL 列差异）
  ② 主题白名单双向一致：canon.themeGroups（唯一分组 SSOT）全量 list ↔ themes/ 目录 *.wxss（排除 _base/index）
  ③ page 块唯一性：仅 _base.wxss 允许 page 块（防「隐式基座」反模式）
  ④ 组件清单对账：canon.components.list 45 项 ↔ miniprogram/components/s-* 目录双向一致
  ⑤ 平台 chrome：canon.platformChrome ↔ app.json window/tabBar 色值一致
  ⑥ 主题差异块变量必须在基层契约内（防 typo/孤立变量，与 test_themes 呼应）
  ⑦ 页面标题收口：页面 wxss 禁止新增自定义标题类（.xxx-title/.xxx-head）—— 卡片容器标题
     必须走组件（s-card title）或全局 .section-title（2026-08-20 收口）
  ⑧ 默认主题三方一致：canon.design.defaultTheme == 生成物 theme.generated.ts DEFAULT_THEME
     == server 默认主题实现链（AuthController 委托 ConfigService.systemDefaultTheme()，2026-09-06
     修订：旧字面量守卫滞后于 Phase 1 重构 —— AuthController 已改读 system.default_theme 配置，
     校验改为「读 canon 实现」：禁硬编码字面量 + ConfigService fallback == canon（防双源漂移；
     2026-08-22 新增，2026-09-06 改口径）
  ⑨ 页面布局原语收口：页面 wxss 禁止重定义全局页面布局原语 .page / .page--*（原语集合从
     app.wxss 派生）——重复定义以「同特异性、页面样式后加载」压掉全局，实测会同时打断
     s-navbar 负边距贴顶与 .page--safe 的 tabBar 留白（2026-09-11 新增）
  ⑩ 页面尺度裸值收口：页面 wxss 的 font-size / border-radius / gap 禁直写裸 rpx，须落尺度 token
     （合法值从 _base.wxss 的 --font-* / --radius* / --sp-* 派生）。豁免见 SCALE_RAW_EXEMPT，
     只减不增、每条须写理由（2026-09-11 新增：立 13px 档 --font-xs2 并收敛 42 处）
  ⑫ 页面层 WXML 组件对齐收口：页面 wxml 禁新增裸 <input> / 原生 <picker> / 全局 .card /
     自造 empty* 类名——存量挂账见 canon.d/guards.yaml design.wxml_*（UI 审计 §五-5，2026-09-17 建）
  ⑬ Toast 统一收口（批C，2026-09-17 老板裁定「封装层+s-toast 落地」）：
     ⑬a ts 层禁直调 wx.showToast——唯一入口 utils/toast.ts，豁免登记 design.toast_direct_exempt
        （只减不增，空转即 FAIL）；⑬b 每页（app.json pages+subpackages）必须挂载
        <s-toast id="s-toast"> 且注册组件（页内或 app.json 全局注册均可）

用法：python tools/validate_design.py          # 退出码 0=通过 1=FAIL（含 -v 明细）
      python tools/validate_design.py --canon  # 仅 canon 契约对账（canon.d/ 变更时）
      python tools/validate_design.py --pages  # 仅页面扫描（⑦ + ⑨ + ⑩ + ⑪ + ⑫ + ⑬，页面 wxss/wxml 变更时）
集成：tests/test_design_canon.py 调用本脚本（退出码非 0 → pytest FAIL）
      pre-commit 经 tools/ssot_route.py 按 staged 路由（--canon / --theme X / --pages）
"""
import json
import os
import re
import sys
from collections import Counter

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _disp(path, root=None):
    """守卫用的仓库相对路径（报告标签 / 挂账键，POSIX 形）。

    Windows 上 pytest 的 tmp_path 在 C:、本仓在 E:，`os.path.relpath` 跨盘直接抛
    `ValueError: path is on mount ...`——自证探针会崩在展示层而非判据上。同
    gen_db_schema.py::_disp_path 口径：跨盘退回 POSIX 化绝对路径；相对路径
    只用于报告与挂账键，探针本就不在仓库内挂账/豁免表里，判据不受影响。
    """
    try:
        return (os.path.relpath(path, root) if root else os.path.relpath(path)).replace(os.sep, "/")
    except ValueError:
        return os.path.abspath(path).replace(os.sep, "/")


sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))

from canon_schema import load_canon, load_guards  # noqa: E402
from check_design_debt import check_design_debt, check_theme_literal_leak  # noqa: E402  ⑮ token 裸值棘轮 + ⑱ 主题色字面量泄漏（规则正文见该文件）

THEMES_DIR = os.path.join(REPO_ROOT, "miniprogram", "styles", "themes")
MINIPROGRAM_DIR = os.path.join(REPO_ROOT, "miniprogram")
COMPONENTS_DIR = os.path.join(REPO_ROOT, "miniprogram", "components")
APP_JSON = os.path.join(REPO_ROOT, "miniprogram", "app.json")
BASE_FILE = os.path.join(THEMES_DIR, "_base.wxss")
APP_WXSS = os.path.join(REPO_ROOT, "miniprogram", "app.wxss")
PAGES_DIR = os.path.join(REPO_ROOT, "miniprogram", "pages")

# 守卫配置单一事实源（canon.d/guards.yaml）：页面标题类收口豁免清单 + 后缀。
# 原散落硬编码 PAGE_TITLE_EXEMPT / PAGE_TITLE_SUFFIXES 已收口。
_DESIGN_GUARDS = load_guards()["design"]
PAGE_TITLE_SUFFIXES = tuple(_DESIGN_GUARDS["page_title_suffixes"])
PAGE_TITLE_EXEMPT = set(_DESIGN_GUARDS["page_title_exempt"]["values"])

# 解析：--name: value;（容忍行内尾注释 /* ... */，值可能含 var()/rgba/逗号）
TOKEN_RE = re.compile(r"^\s*(--[\w-]+)\s*:\s*(.+?)\s*;", re.M)
TAIL_COMMENT_RE = re.compile(r"\s*/\*.*?\*/\s*$")
VAR_REF_RE = re.compile(r"^var\(\s*(--[\w-]+)\s*\)$")


def read_text(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def norm_value(v):
    """规范化 token 值用于比对：去尾注释、去外层空白、hex 小写。"""
    v = TAIL_COMMENT_RE.sub("", v).strip()
    v = re.sub(r"\s+", " ", v)
    # hex 色值大小写不敏感（#EF3340 == #ef3340）
    v = re.sub(r"#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b", lambda m: m.group(0).lower(), v)
    return v


def parse_wxss_tokens(text, only_block=None):
    """解析 wxss 中的 --token: value; 定义。only_block='page' 时只取 page 块内。"""
    if only_block == "page":
        m = re.search(r"page\s*\{", text)
        if not m:
            return {}
        text = text[m.start():]
        # 截到第一个与之配对的 }（本文件 page 块为单层，无嵌套）
        depth = 0
        for i, ch in enumerate(text):
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    text = text[:i + 1]
                    break
    toks = {}
    for m in TOKEN_RE.finditer(text):
        toks[m.group(1)] = norm_value(m.group(2))
    return toks


def resolve_var(v, base_tokens):
    """解析一层 var(--x) 引用；非引用原样返回。"""
    m = VAR_REF_RE.match(v)
    if m:
        return base_tokens.get(m.group(1), v)
    return v


def check_core_tokens(core_tokens, base_tokens):
    """规则①：canon.coreTokens 每项必须存在于 _base page 块且值一致。"""
    probs = []
    for group, toks in core_tokens.items():
        for name, canon_val in toks.items():
            css_name = "--" + name
            actual = base_tokens.get(css_name)
            if actual is None:
                probs.append(f"[①契约token缺失] {group}.{css_name} 在 _base.wxss page 块未定义")
                continue
            if norm_value(actual) != norm_value(canon_val):
                probs.append(f"[①契约值漂移] {group}.{css_name} canon={canon_val} wxss={actual}")
    return probs


def check_theme_whitelist(theme_groups, themes_dir):
    """规则②：canon.themeGroups（唯一分组 SSOT）↔ themes/ 目录双向一致。

    旧结构 canon.themes（按 hue 色系分组，冗余且不全）已于 canon 演进删除，
    themeGroups（group → {name, list}）为唯一分组事实源，list 内 ID 即全量白名单。
    本函数扁平化所有 group 的 list 得到 canon 全量主题 ID，与 themes/ 目录 *.wxss 比对。
    """
    probs = []
    canon_ids = set()
    for group, gcfg in theme_groups.items():
        tids = gcfg.get("list", []) if isinstance(gcfg, dict) else []
        canon_ids.update(tids)
        dups = {t for t in tids if list(tids).count(t) > 1}
        if dups:
            probs.append(f"[②白名单重复] 分组 {group} 内重复: {sorted(dups)}")
    files = {f[:-5] for f in os.listdir(themes_dir) if f.endswith(".wxss")}
    fs_ids = files - {"_base", "index"}
    if canon_ids != fs_ids:
        only_canon = sorted(canon_ids - fs_ids)
        only_fs = sorted(fs_ids - canon_ids)
        if only_canon:
            probs.append(f"[②白名单漂移] canon 有而目录无: {only_canon}")
        if only_fs:
            probs.append(f"[②白名单漂移] 目录有而 canon 无: {only_fs}")
    return probs


def check_page_block_uniqueness(themes_dir):
    """规则③：仅 _base.wxss 允许 page 块。"""
    probs = []
    for fn in sorted(os.listdir(themes_dir)):
        if not fn.endswith(".wxss") or fn in ("_base.wxss", "index.wxss"):
            continue
        text = read_text(os.path.join(themes_dir, fn))
        if re.search(r"^page\s*\{", text, re.M):
            probs.append(f"[③page块违规] {fn} 定义了 page 块（仅 _base 允许）")
    return probs


def check_theme_vars_in_contract(themes_dir, only_theme=None):
    """规则⑥：主题差异块变量必须在基层契约内。

    only_theme: 指定只查某个主题文件（如 "red-obsidian"）——pre-commit 增量路由用。
    默认 None = 全量查所有主题（CI / 全仓兜底）。增量正确性：其他主题文件上次全量
    已验，本次只变 X，只需重验 X（没变的文件状态不变，基线保证其合规）。
    only_theme 也可传完整 .wxss 路径（2026-08-23 加，自证探针 G-D7c 移到
    scripts/tmp/ 后仍需定向扫）：若以 .wxss 结尾且含路径分隔符，视为绝对/相对路径
    直接读；否则仍按主题 ID 拼 themes_dir。"""
    probs = []
    base_toks = parse_wxss_tokens(read_text(BASE_FILE), only_block="page")
    if only_theme:
        # 路径分支：参数是已存在的 .wxss 文件（跨平台）。解析顺序：
        # ① 绝对路径 ② 相对仓库根（repo_root/...）③ 相对 themes_dir（主题 ID 路径）。
        # 统一以「解析后文件存在」判定，不依赖 os.sep（Windows 反斜杠/正斜杠混用）。
        candidates = []
        if os.path.isabs(only_theme):
            candidates = [only_theme]
        else:
            candidates = [os.path.join(REPO_ROOT, only_theme),
                          os.path.join(themes_dir, only_theme)]
        if only_theme.endswith(".wxss") and any(os.path.isfile(c) for c in candidates):
            real = next(c for c in candidates if os.path.isfile(c))
            fnames = [os.path.basename(real)]
            target_dir = os.path.dirname(real)
        else:
            fnames = [only_theme + ".wxss"]
            target_dir = themes_dir
    else:
        fnames = sorted(os.listdir(themes_dir))
        target_dir = themes_dir
    for fn in fnames:
        if not fn.endswith(".wxss") or fn in ("_base.wxss", "index.wxss"):
            continue
        text = read_text(os.path.join(target_dir, fn))
        defined = set(parse_wxss_tokens(text))
        bad = sorted(defined - set(base_toks))
        if bad:
            probs.append(f"[⑥契约外变量] {fn} 定义契约外变量: {bad}")
    return probs


def check_components(comp_list, comps_dir, categories=None, specs=None):
    """规则④：canon.components.list ↔ components/s-* 目录双向一致。

    categories（2026-08-23 起非 None，取代旧 tiers）：canon.components.categories 展平必须 == list
    （集合 + 数量一致，不锁顺序），防分类清单与主清单双源漂移。
    specs（2026-08-23 起非 None）：canon.components.specs 键集必须 == list，
    防规格明细与主清单双源漂移（§二 明细表整节生成的数据源）。
    """
    probs = []
    canon_ids = set(comp_list)
    fs_ids = {d for d in os.listdir(comps_dir) if d.startswith("s-") and os.path.isdir(os.path.join(comps_dir, d))}
    if canon_ids != fs_ids:
        only_canon = sorted(canon_ids - fs_ids)
        only_fs = sorted(fs_ids - canon_ids)
        if only_canon:
            probs.append(f"[④组件缺失] canon 有而目录无: {only_canon}")
        if only_fs:
            probs.append(f"[④组件未登记] 目录有而 canon 无: {only_fs}")
    if categories is not None:
        flat = [c for names in categories.values() for c in names]
        if set(flat) != set(comp_list) or len(flat) != len(comp_list):
            only_t = sorted(set(flat) - set(comp_list))
            only_l = sorted(set(comp_list) - set(flat))
            probs.append(f"[④分类漂移] categories 展平 ≠ list（only_categories={only_t}, only_list={only_l}）")
    if specs is not None:
        only_s = sorted(set(specs.keys()) - set(comp_list))
        only_l = sorted(set(comp_list) - set(specs.keys()))
        if only_s or only_l:
            probs.append(f"[④规格漂移] specs 键集 ≠ list（only_specs={only_s}, only_list={only_l}）")
    return probs


def check_platform_chrome(pc, app_json_path):
    """规则⑤：canon.platformChrome ↔ app.json window/tabBar 色值一致。

    app.json 值为 ``@name`` 形态时（darkmode 主题引用，2026-09-14 f704fb6b 引入），
    解析 miniprogram/theme.json：canon（浅色基线）比对 light 档，dark 档须同时存在
    （否则深色切换首帧回退白底——f704fb6b 修的白闪会复发）。"""
    probs = []
    theme_json_path = os.path.join(os.path.dirname(app_json_path), "theme.json")
    try:
        app = json.loads(read_text(app_json_path))
    except FileNotFoundError:
        return [f"[⑤chrome] 找不到 app.json: {app_json_path}"]
    theme = None
    if os.path.exists(theme_json_path):
        theme = json.loads(read_text(theme_json_path))
    mapping = {
        ("navigationBar", "backgroundColor"): ("window", "navigationBarBackgroundColor"),
        ("navigationBar", "textStyle"): ("window", "navigationBarTextStyle"),
        ("tabBar", "color"): ("tabBar", "color"),
        ("tabBar", "selectedColor"): ("tabBar", "selectedColor"),
        ("tabBar", "backgroundColor"): ("tabBar", "backgroundColor"),
    }
    for (area, key), (jarea, jkey) in mapping.items():
        canon_val = pc.get(area, {}).get(key)
        if canon_val is None:
            continue
        actual = app.get(jarea, {}).get(jkey) if jarea != "window" else app.get("window", {}).get(jkey)
        actual_s = str(actual)
        if actual_s.startswith("@"):
            ref = actual_s[1:]
            if theme is None:
                probs.append(f"[⑤chrome漂移] {area}.{key} app.json=@{ref} 但缺 theme.json（darkmode 未配置）")
                continue
            light_v = (theme.get("light") or {}).get(ref)
            dark_v = (theme.get("dark") or {}).get(ref)
            if light_v is None or dark_v is None:
                probs.append(f"[⑤chrome漂移] {area}.{key} @{ref} theme.json 两档不全（light={light_v}, dark={dark_v}）")
                continue
            if norm_value(light_v) != norm_value(canon_val):
                probs.append(f"[⑤chrome漂移] {area}.{key} canon={canon_val} theme.json.light={light_v}")
            continue
        if norm_value(actual_s) != norm_value(canon_val):
            probs.append(f"[⑤chrome漂移] {area}.{key} canon={canon_val} app.json={actual}")
    return probs


# —— ⑧ 默认主题三方一致守卫——
# canon.design.defaultTheme 是默认主题唯一事实源（SSOT）；前端 theme.ts 与新后端
# AuthController.ts 各有一份字面量镜像，漂移即 FAIL。
# 改用 server/app/controllers/AuthController.ts。（Phase 2 归档改造：）
THEME_TS_PATH = os.path.join(REPO_ROOT, "miniprogram", "utils", "theme.ts")
THEME_GEN_TS_PATH = os.path.join(REPO_ROOT, "miniprogram", "utils", "theme.generated.ts")
AUTH_SERVER_PATH = os.path.join(REPO_ROOT, "server", "app", "controllers", "AuthController.ts")
CONFIG_SERVER_PATH = os.path.join(REPO_ROOT, "server", "app", "services", "ConfigService.ts")


def check_default_theme(canon_default):
    """⑧ 默认主题三方一致：canon == 生成物 theme.generated.ts DEFAULT_THEME == server 默认主题实现链。

    theme.ts 自 2026-08-22 canon codegen 重构后，DEFAULT_THEME 改为 `export { ... } from
    './theme.generated'`，不再含字面量。事实源 = theme.generated.ts（由 canon 生成）；
    守卫直接读生成物，避免 import 形式漏匹配。

    server 侧（2026-09-06 修订）：旧字面量守卫（AuthController.ts const DEFAULT_THEME）滞后于
    Phase 1 重构 —— AuthController 已改读 ConfigService.systemDefaultTheme()（配置中心
    `system.default_theme`，canon config.yaml SSOT，默认 signal-ink），不再有字面量。
    新口径「读 canon 实现」：
      ① AuthController 不得残留 DEFAULT_THEME 硬编码字面量（防双源漂移）；
      ② AuthController 必须委托 ConfigService.systemDefaultTheme()（实现即答案是 canon-driven）；
      ③ ConfigService.systemDefaultTheme() 的 fallback 字面量必须 == canon.design.defaultTheme
         （fallback 是配置缺省时的最后防线，与 canon 设计值漂移即 FAIL）。
    注：system.default_theme 的 canonical 默认值本身由 canon.d/config.yaml SSOT 提供，
    ConfigService fallback 只应作为无配置库时的持久兜底，二者必须一致。
    """
    probs = []
    try:
        gen_text = read_text(THEME_GEN_TS_PATH)
    except FileNotFoundError:
        return [f"[⑧默认主题] 找不到 theme.generated.ts: {THEME_GEN_TS_PATH}"]
    try:
        auth_text = read_text(AUTH_SERVER_PATH)
    except FileNotFoundError:
        return [f"[⑧默认主题] 找不到 AuthController.ts: {AUTH_SERVER_PATH}"]

    m_gen = re.search(r"export\s+const\s+DEFAULT_THEME\s*=\s*['\"]([^'\"]+)['\"]", gen_text)
    gen_val = m_gen.group(1) if m_gen else None

    if gen_val is None:
        probs.append("[⑧默认主题] theme.generated.ts 未匹配到 DEFAULT_THEME 字面量")
    if gen_val is not None and gen_val != canon_default:
        probs.append(f"[⑧默认主题漂移] theme.generated.ts DEFAULT_THEME={gen_val} != canon={canon_default}")

    # ── server 侧「读 canon 实现」校验（修订口径）──
    # ① AuthController 不应再有硬编码 DEFAULT_THEME 字面量（应委托 ConfigService）
    m_auth_const = re.search(r"const\s+DEFAULT_THEME\s*=\s*['\"]([^'\"]+)['\"]", auth_text)
    if m_auth_const:
        probs.append(
            f"[⑧默认主题] AuthController.ts 残留硬编码 DEFAULT_THEME={m_auth_const.group(1)!r} —— "
            "应改读 ConfigService.systemDefaultTheme()（canon 配置驱动），禁字面量双源"
        )
    # ② AuthController 必须委托 ConfigService.systemDefaultTheme()
    if "systemDefaultTheme" not in auth_text:
        probs.append("[⑧默认主题] AuthController.ts 未委托 ConfigService.systemDefaultTheme() —— 默认主题实现链缺失")
    # ③ ConfigService.systemDefaultTheme() 的 fallback 字面量必须 == canon（防双源漂移）
    try:
        cfg_text = read_text(CONFIG_SERVER_PATH)
    except FileNotFoundError:
        probs.append(f"[⑧默认主题] 找不到 ConfigService.ts: {CONFIG_SERVER_PATH}")
    else:
        m_fb = re.search(r"configGet\('system\.default_theme'\)\s*\?\?\s*['\"]([^'\"]+)['\"]", cfg_text)
        if not m_fb:
            probs.append("[⑧默认主题] ConfigService.systemDefaultTheme() 未匹配到 system.default_theme fallback")
        elif m_fb.group(1) != canon_default:
            probs.append(
                f"[⑧默认主题漂移] ConfigService.systemDefaultTheme() fallback={m_fb.group(1)} != canon={canon_default}"
            )
    return probs


# —— ⑭ 主题导航去红守卫（建，「品牌红三主题删除，铁律原文不动」）——
# functionalColorLaw 铁律「导航栏/TabBar 禁用品牌红」此前无守卫，red-field/red-white
# (navBg=#EF3340) 与 red-night (#8E1225) 长期违反。本规则以品牌红常量集为法：
# themeRegistry 任一主题 navBg 命中即 FAIL（纯 canon 对账，随 --canon 与全量两处生效）。
BRAND_RED_NAV_COLORS = frozenset({"#EF3340", "#C92B36", "#8E1225"})


def check_theme_chrome_red(theme_registry):
    """⑭ 导航去红：主题 navBg 禁品牌红（hex 大小写不敏感；无 navBg 字段的条目放过）。"""
    probs = []
    for tid, cfg in (theme_registry or {}).items():
        nav = str((cfg or {}).get("navBg", "")).strip().upper()
        if nav in BRAND_RED_NAV_COLORS:
            probs.append(
                f"[⑭导航去红] 主题 {tid} navBg={nav} 命中品牌红 —— "
                "functionalColorLaw 禁导航栏/TabBar 用品牌红；换色或删主题须经老板/架构师裁定"
            )
    return probs


# —— ⑦ 页面标题类收口守卫——
# 卡片容器标题必须走组件（<s-card title>）或全局 .section-title，
# 页面 wxss 禁止新增自定义标题类（.xxx-title / .xxx-head / .xxx-header）。
# 放行：① s-* 组件自身（组件内部标题）② 已登记的「非卡片容器」例外类（弹层/页面intro/行级结构）。
# 配置（后缀 + 豁免清单）收口到 canon.d/guards.yaml design.page_title_suffixes / page_title_exempt。
PAGE_TITLE_CLASS_RE = re.compile(r"^\s*\.([a-zA-Z][\w-]*?)(?:--[\w-]+)?\s*\{", re.M)


def check_page_title_discipline(pages_dir):
    """⑦ 页面 wxss 禁止新增自定义标题类（收口守卫，防标题散落回潮）。"""
    probs = []
    for root, _dirs, files in os.walk(pages_dir):
        for fn in files:
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(root, fn)
            text = read_text(path)
            rel = _disp(path, REPO_ROOT)
            for m in PAGE_TITLE_CLASS_RE.finditer(text):
                cls = m.group(1)
                if not cls.endswith(PAGE_TITLE_SUFFIXES):
                    continue
                if cls.startswith("s-") or cls in PAGE_TITLE_EXEMPT:
                    continue
                probs.append(
                    f"[⑦标题收口] {rel} 自定义标题类 .{cls} —— 卡片容器标题应走组件"
                    f"（s-card title 属性）或全局 .section-title；若确属非容器结构，请登记到 PAGE_TITLE_EXEMPT"
                )
    return probs


# —— ⑨ 页面布局原语收口守卫（建 /  扩面）——
# app.wxss 的「跨页统一原语」是全局唯一约定。页面 wxss 重复定义会以「同特异性 · 页面样式后加载」
# 压掉全局规则，实测三种连带伤害：
#   ① .page 顶部 padding 被改写 → s-navbar 的 `margin: -16rpx -24rpx` 负边距抵不干净 →
#      沉浸式导航条残留缝隙、不再贴顶（s-navbar/index.wxss 明写「抵消页面根 .page padding」）；
#   ② .page 底部 padding 被改写 → 根节点同时挂的 .page--safe（tabBar 留白）被压掉 →
#   ③（扩面动因）.row / .name / .text-muted 等行与文字原语被页面各自重定义 → 同一个
# 守卫口径：**受保护集从 app.wxss 派生**（不手抄清单）——
#   · .page / .page--* 由 PAGE_PRIMITIVE_RE 全文扫（历史口径，锚点段之外也照样保护）；
#   · 其余原语由 app.wxss 的 `PRIMITIVE-GROUP-BEGIN/END` 锚点段派生，新增原语写进本段即自动纳管。
# 只拦「同名选择器整体重定义」（行首单类 + 紧接 { 或 ），放行 .name.done / .row.between 等状态叠加。
PAGE_PRIMITIVE_RE = re.compile(r"^\s*(\.page(?:--[\w-]+)?)\s*(?=\s*\{|\s*,)", re.M)
PRIMITIVE_GROUP_RE = re.compile(
    r"/\*\s*PRIMITIVE-GROUP-BEGIN\s*\*/(.*?)/\*\s*PRIMITIVE-GROUP-END\s*\*/", re.S)
# 行首单类选择器（可带 -- 修饰段），后接 { 或 ,；复合/后代选择器不匹配
BARE_CLASS_SEL_RE = re.compile(r"^\s*(\.[A-Za-z][\w-]*(?:--[\w-]+)?)\s*(?=\{|\s*,)", re.M)


def bare_class_selectors(css_text):
    """取一段 CSS 里所有「整体声明」的单类选择器（不含 .a.b / .a .b 复合写法）。"""
    return {m.group(1) for m in BARE_CLASS_SEL_RE.finditer(css_text)}


def page_primitives():
    """从 app.wxss 派生全局原语选择器集合（SSOT，防手抄漂移）。"""
    return _primitive_set_and_anchor_count()[0]


def _primitive_set_and_anchor_count():
    text = read_text(APP_WXSS)
    prims = {m.group(1) for m in PAGE_PRIMITIVE_RE.finditer(text)}
    groups = list(PRIMITIVE_GROUP_RE.finditer(text))
    for g in groups:
        prims |= bare_class_selectors(g.group(1))
    return prims, len(groups)


def check_page_layout_primitives(pages_dir):
    """⑨ 页面 wxss 禁止整体重定义 app.wxss 全局原语（.page / .page--* / PRIMITIVE-GROUP 段）。"""
    prims, group_count = _primitive_set_and_anchor_count()
    probs = []
    if not prims:
        # 防呆：解析不到原语说明正则或文件路径失效，守卫会静默空转（幽灵 token 同类教训）
        return ["[⑨布局原语] 未能从 app.wxss 解析出任何页面布局原语——守卫将空转（正则或路径失效）"]
    if group_count == 0:
        return ["[⑨布局原语] app.wxss 缺 PRIMITIVE-GROUP-BEGIN/END 锚点段——⑨ 扩面将空转"
                "（受保护集只剩 .page 族，行/文字原语无人守）"]
    # 存量挂账（只减不增）：非本批改动面的历史重定义，行格式 文件::选择器::理由
    legacy = set(_page_primitive_ledger())
    for root, _dirs, files in os.walk(pages_dir):
        for fn in files:
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(root, fn)
            rel = _disp(path, REPO_ROOT)
            for sel in sorted(bare_class_selectors(read_text(path)) & prims):
                if (rel, sel) in legacy:
                    continue
                probs.append(
                    f"[⑨布局原语] {rel} 整体重定义全局原语 {sel} —— 页面不得覆盖 app.wxss 的原语："
                    f"布局按需挂原语修饰类（page--safe=tabBar 留白 / page--ops=底部操作栏留白），"
                    f"差异值改用页面前缀新类或叠加类（先例：moving/detail 的 .row-gap / .meta）；"
                    f"确属历史存量请登记 design.page_primitive_legacy 并写明理由（只减不增）"
                )
    return probs


def _page_primitive_ledger():
    """⑨ 存量挂账键集 (相对路径, 选择器)。"""
    keys = set()
    for row in _DESIGN_GUARDS.get("page_primitive_legacy", {}).get("values", []):
        parts = [x.strip() for x in row.split("::")]
        if len(parts) >= 2:
            keys.add((parts[0], parts[1]))
    return keys


def check_page_primitive_ledger(pages_dir):
    """⑨ 台账防空转：整改完成后仍挂账 = FAIL（与 ⑫/⑮/⑱「空转即红」同族语义）。

    独立成函数而非并入 check_page_layout_primitives：后者被大量探针用例以 tmp_path 目录调用，
    合并会让真实台账在探针目录下必然「查无命中」，把自证用例全带成假红。"""
    prims, _ = _primitive_set_and_anchor_count()
    hitting = set()
    for root, _dirs, files in os.walk(pages_dir):
        for fn in files:
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(root, fn)
            rel = _disp(path, REPO_ROOT)
            hitting |= {(rel, s) for s in bare_class_selectors(read_text(path)) & prims}
    return [
        f"[⑨布局原语] 台账空转：design.page_primitive_legacy 条目 {rel}::{sel} "
        f"在页面层已无命中（整改已完成或判据变化）——须删行，禁留僵尸豁免"
        for rel, sel in sorted(set(_page_primitive_ledger()) - hitting)
    ]


# —— ⑩ 页面尺度裸值收口守卫——
# 页面 wxss 的 font-size / border-radius / gap 一律走尺度 token，禁直写裸 rpx。
# 成因：标尺 24rpx(12px) 与 28rpx(14px) 之间长期缺档，业务层只好自己造 25/26/27rpx —— 同一语义
# 出现三个值。 立 13px 档（--font-xs2: 26rpx）并全量就近收敛（42 处）。
# 口径：合法值集合**从 _base.wxss 派生**（--font-* / --radius* / --sp-* 的数值），
# 新增档位自动生效，不会出现「新 token 忘了加进白名单」的静默漏洞（同 ⑨ 的派生思路）。
SCALE_PROP_PREFIX = {"font-size": "--font-", "border-radius": "--radius", "gap": "--sp-"}
SCALE_PROP_RE = re.compile(
    r"(?<![\w-])(font-size|border-radius|gap):\s*(\d+)rpx")

# 豁免（只减不增；每条必须写清理由，理由消失即应删除本条）：
#   (相对路径, 选择器片段, 属性 或 None=整块全免)
SCALE_RAW_EXEMPT = (
    # 主题选择器微缩预览：整块是 ~1/4 缩放的页面模型，裸值是刻意的比例关系，非页面排版
    ("miniprogram/pages/mine/mine.wxss", None, None),
    # demo 页：.demo-tabbar-icon 的 font-size 是图标字形尺寸（对齐参考稿 svg），非排版档位
    ("miniprogram/pages/demo/index.wxss", None, None),
)


def scale_rulers():
    """从 _base.wxss 派生各尺度属性的合法数值集合（SSOT，防手抄漂移）。"""
    text = read_text(BASE_FILE)
    rulers = {}
    for prop, prefix in SCALE_PROP_PREFIX.items():
        vals = {int(m.group(1))
                for m in re.finditer(re.escape(prefix) + r"[\w-]*:\s*(\d+)rpx", text)}
        rulers[prop] = vals
    return rulers


# —— ⑪ 页面自造卡片容器收口守卫——
# 页面 wxss 不得自造「卡片容器」外观（容器底色 + 圆角 + 卡级内距），一律走 s-card 标准组件。
# 成因：pages/*/ 长期自造 .xxx-card / .item-card / .kpi-card —— 规格与 s-card 漂移、主题脱钩
# （黑主题白底事故即由自造容器复发：自造容器绕开了组件的 token 消费链）。
# 口径：判据参数 + 两张清单全部收口到 canon.d/guards.yaml design.card_container_*（不手抄）：
#   rules     = 阈值与控件后缀（防「新档位/新控件忘了加白名单」的静默漏洞，同 ⑨ 派生思路）
#   legacy    = 存量确属内容卡（只减不增，整改一条删一条；命中只告警不阻断，避免误伤全站）
#   exempt    = 形态命中但语义非卡片（永久豁免，须写清为什么不是卡）
# 未登记命中一律 FAIL —— 这才是「禁止新增自造卡片容器」的牙齿。
CARD_BG_RE_TMPL = None  # 由 rules 构造（模块级缓存，见 card_rules）


def card_rules():
    """从 canon.d/guards.yaml 读 ⑪ 判据参数与两张清单（SSOT，防手抄漂移）。"""
    d = _DESIGN_GUARDS.get("card_container_rules") or {}
    legacy = _DESIGN_GUARDS.get("card_container_legacy", {}).get("values", [])
    exempt = _DESIGN_GUARDS.get("card_container_exempt", {}).get("values", [])
    # "文件::类名::理由" → {(file, cls): reason}
    def parse(rows):
        out = {}
        for r in rows:
            parts = [x.strip() for x in r.split("::")]
            if len(parts) < 2:
                continue
            out[(parts[0], parts[1])] = parts[2] if len(parts) > 2 else ""
        return out
    return d, parse(legacy), parse(exempt)


def _decl(body, prop):
    """取声明块内某属性的值（无则空串）。"""
    m = re.search(r"(?:^|[;\s])" + re.escape(prop) + r"\s*:\s*([^;}]+)", body)
    return m.group(1).strip() if m else ""


_TOKEN_RPX_CACHE = None


def token_rpx_map():
    """从 _base.wxss 派生 token → rpx 数值（SSOT，防手抄阈值漂移）。"""
    global _TOKEN_RPX_CACHE
    if _TOKEN_RPX_CACHE is None:
        mapping = {}
        for name, val in re.findall(r"(--[\w-]+):\s*([^;]+)", read_text(BASE_FILE)):
            m = re.match(r"^(\d+(?:\.\d+)?)rpx$", val.strip())
            if m:
                mapping.setdefault(name, int(float(m.group(1))))
        _TOKEN_RPX_CACHE = mapping
    return _TOKEN_RPX_CACHE


def _rpx_num(val):
    """取声明的首个数值：裸 rpx 直接取，var(--token) 查 _base 派生标尺；查不到返回 0。"""
    if not val:
        return 0
    v = val.strip().split()[0]
    m = re.match(r"^(\d+(?:\.\d+)?)rpx$", v)
    if m:
        return int(float(m.group(1)))
    m = re.match(r"^var\((--[\w-]+)", v)
    if m:
        return token_rpx_map().get(m.group(1), 0)
    return 0


def _is_card_bg(val, rules):
    """是否容器底色（--bg-* / --soft / --press / *-weak / *-bg）——按钮实色等不算卡片。"""
    v = (val or "").strip()
    if not v:
        return False
    toks = re.findall(r"(--[\w-]+)", v)
    if not toks:
        return False
    for t in toks:
        if any(t.startswith(p) for p in rules.get("container_bg_prefix", [])):
            return True
        if any(t.endswith(s) for s in rules.get("container_bg_suffix", [])):
            return True
    return False


def check_page_card_containers(pages_dir):
    """⑪ 页面 wxss 禁止新增自造卡片容器（背景 + 圆角 + 卡级内距），须走 s-card。"""
    rules, legacy, exempt = card_rules()
    if not rules:
        return ["[⑪自造卡片] 未能从 canon.d/guards.yaml 读到 design.card_container_rules——守卫将空转"]
    suffixes = tuple(rules.get("widget_suffixes", []))
    pills = tuple(rules.get("pill_radius", []))
    min_r = int(rules.get("min_radius_rpx", 24))
    min_p = int(rules.get("min_padding_rpx", 24))

    probs = []
    for root, _dirs, files in os.walk(pages_dir):
        for fn in files:
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(root, fn)
            rel = _disp(path, REPO_ROOT)
            text = re.sub(r"/\*.*?\*/", "", read_text(path), flags=re.S)
            for m in re.finditer(r"([^{}@]*?)\{([^{}]*)\}", text):
                sel, body = m.group(1).strip(), m.group(2)
                if not sel or "@" in sel:
                    continue
                bg = _decl(body, "background") or _decl(body, "background-color")
                if not _is_card_bg(bg, rules):
                    continue
                radius = _decl(body, "border-radius")
                if not radius or any(p in radius for p in pills):
                    continue
                padding = (_decl(body, "padding") or _decl(body, "padding-top")
                           or _decl(body, "padding-bottom"))
                if not padding:
                    continue
                parts = padding.split()
                if len(parts) >= 2 and _rpx_num(parts[1]) == 0:
                    continue
                if (_decl(body, "display") or "").startswith("inline"):
                    continue
                cls_match = re.findall(r"\.([A-Za-z][\w-]*)", sel)
                if not cls_match:
                    continue
                cls = cls_match[-1]
                if cls.startswith("s-"):
                    continue
                low = cls.lower()
                if any(low == s or low.endswith("-" + s) or low.endswith(s)
                       or low.startswith(s + "-") for s in suffixes):
                    continue
                r = _rpx_num(radius)
                p = _rpx_num(parts[0])
                if not ((r >= min_r and p > 0) or p >= min_p):
                    continue
                if (rel, cls) in exempt:
                    continue
                if (rel, cls) in legacy:
                    continue  # 存量挂账：只减不增，由 guards.yaml 指纹 ratchet 兜底
                probs.append(
                    f"[⑪自造卡片] {rel} 自定义卡片容器 .{cls}（radius={radius} padding={padding}）"
                    " —— 内容卡一律走 s-card 标准组件（底色/圆角/内距由组件提供，防主题脱钩）；"
                    "若确非内容卡请登记 design.card_container_exempt 并写明理由，"
                    "若确属存量内容卡请登记 design.card_container_legacy（只减不增）"
                )
    return probs


# —— ⑫ 页面层 WXML 组件对齐收口守卫（，UI 审计 §五-5）——
# 页面 wxml 禁新增五类组件库绕过：裸 <input>（→s-input）、原生 <picker>（→s-picker，待裁定）、
# 全局 .card 类名（→s-card）、自造 empty* 类名（→s-empty）、手写控件壳类名（→s-select/s-input）。
# 口径全部收口 canon.d/guards.yaml design.wxml_*（不手抄）：input / control=硬零豁免表；
# picker/card/empty=存量挂账（只减不增，行格式 文件::token[×N]::理由，同 ⑪ 登记口径）。
#
# ⑫-e 手写控件壳（，「建 s-select + 守卫」后立）：输入/选择控件在页面 wxml 里
# 只应有两种写法——可编辑 <s-input>、选择触发器 <s-select>（只读回显用 <s-input disabled>）。
# 历史手写壳类名（.input/.picker-val/.item-pick/.f-input/.line-date/.schema-single/
# .schema-date-pill/.rep-date-pill）各写一套 padding/字号/描边，正是「input 与 select 不等高」
# 的根因，故在页面层硬零；唯一在册例外＝考勤日报工具栏日期胶囊（筛选胶囊档，非表单控件）。
_WXML_CLASS_RE = re.compile(r'class="([^"]*)"')
_WXML_MUSTACHE_RE = re.compile(r"\{\{(.*?)\}\}", re.S)
_WXML_STRTOK_RE = re.compile(r"'([^']*)'")
_WXML_TOKEN_RE = re.compile(r"^[A-Za-z][\w-]*$")

# ⑫ 五类命中 → guards.yaml 清单键（消费方与报错文案共用同一张表，禁在别处手抄）
_WXML_LEDGER_KEYS = {
    "input": "wxml_input_exempt",
    "picker": "wxml_picker_legacy",
    "card": "wxml_card_legacy",
    "empty": "wxml_empty_legacy",
    "control": "wxml_control_shell_exempt",
}

# ⑫-e 手写控件壳类名族。**精确 token 匹配**——s-input-control / input-bar / error-input /
# f-cell 等「含子串但语义不同」的类名不会误命中。
_WXML_CONTROL_SHELL_TOKENS = {
    "input", "picker-val", "pick-val", "item-pick", "f-input",
    "line-date", "schema-single", "schema-date-pill", "rep-date-pill",
    "select-box", "select-trigger",
}


def wxml_ledgers():
    """从 guards.yaml 读 ⑫ 五张清单 → {(kind): Counter{(rel, token): count}}；缺表返回 None。"""
    out = {}
    for kind, key in _WXML_LEDGER_KEYS.items():
        node = _DESIGN_GUARDS.get(key)
        if not isinstance(node, dict) or "values" not in node:
            return None
        c = Counter()
        for r in node["values"]:
            parts = [x.strip() for x in r.split("::")]
            if len(parts) < 2:
                continue
            tok, n = parts[1], 1
            m = re.match(r"^(.+?)×(\d+)$", tok)
            if m:
                tok, n = m.group(1), int(m.group(2))
            c[(parts[0], tok)] += n
        out[kind] = c
    return out


def scan_page_wxml_alignment(pages_dir):
    """扫页面 wxml 五类命中 → Counter{(rel, kind, token): count}。

    picker token=mode（无 mode 属性按微信默认 selector）；input/card token 固定同名；
    empty token=含 empty 的类名；control token=命中的控件壳类名（精确匹配，见
    _WXML_CONTROL_SHELL_TOKENS）——class 属性先剥 {{…}} 取外层类名，再从 mustache 内
    引号字面量补条件类名（如 line-date-empty）。wxml 注释整体剥离。
    """
    hits = Counter()
    for root, _dirs, files in os.walk(pages_dir):
        for fn in files:
            if not fn.endswith(".wxml"):
                continue
            path = os.path.join(root, fn)
            rel = _disp(path, REPO_ROOT)
            text = re.sub(r"<!--.*?-->", "", read_text(path), flags=re.S)
            for _m in re.finditer(r"<input\b", text):
                hits[(rel, "input", "input")] += 1
            for m in re.finditer(r"<picker\b[\s\S]*?>", text):
                mm = re.search(r'\bmode="([^"]+)"', m.group(0))
                hits[(rel, "picker", mm.group(1) if mm else "selector")] += 1
            for cm in _WXML_CLASS_RE.finditer(text):
                val = cm.group(1)
                tokens = [t for t in _WXML_MUSTACHE_RE.sub(" ", val).split()
                          if _WXML_TOKEN_RE.fullmatch(t)]
                for inner in _WXML_MUSTACHE_RE.findall(val):
                    for sm in _WXML_STRTOK_RE.finditer(inner):
                        tokens += [t for t in sm.group(1).split()
                                   if _WXML_TOKEN_RE.fullmatch(t)]
                for t in tokens:
                    if t == "card":
                        hits[(rel, "card", "card")] += 1
                    elif "empty" in t:
                        hits[(rel, "empty", t)] += 1
                    elif t in _WXML_CONTROL_SHELL_TOKENS:
                        hits[(rel, "control", t)] += 1
    return hits


def check_page_wxml_alignment(pages_dir):
    """⑫ 页面 wxml 五类绕过命中必须 ⊆ 挂账表；空转条目（表有实无）同样 FAIL——改了必见。"""
    ledgers = wxml_ledgers()
    if ledgers is None:
        return ["[⑫WXML对齐] 未能从 canon.d/guards.yaml 读到 design.wxml_* 清单——守卫将空转"]
    hits = scan_page_wxml_alignment(pages_dir)
    # 批D wxml_allowed_raw 登记的 picker-mode 条目（date/time/
    # multiSelector）获得 ⑫ 豁免力——s-picker 仅单列，滚轮/多列维持原生属明文例外；
    # selector 永不可豁免（单列一律 s-picker）。豁免表不设只减不增/空转检查，
    # 新增行由 guards 指纹评审（test_guards_ratchet）把关。
    raw_exempt = set()
    raw_node = _DESIGN_GUARDS.get("wxml_allowed_raw")
    if isinstance(raw_node, dict):
        for r in raw_node.get("values", []) or []:
            parts = [x.strip() for x in str(r).split("::")]
            if len(parts) >= 2 and parts[0] and parts[1] != "selector":
                raw_exempt.add((parts[0], parts[1]))
    probs = []
    label = {
        "input": "裸 <input> 已硬零（批1 收口 s-input），请改用 <s-input>；确需原生豁免须老板批准登记 design.wxml_input_exempt",
        "picker": "原生 <picker> 单列 selector 一律走 <s-picker>（2026-09-17 老板裁定）；date/time/多列须明文登记 design.wxml_allowed_raw；存量台账 design.wxml_picker_legacy 只减不增",
        "card": "全局 .card 已硬零（2026-09-19 台账清零、app.wxss 类定义删除），一律改用 <s-card>（app.json 全局注册），不可豁免（同 picker 先例）",
        "empty": "自造空态类名新增（§四-⑤，应收口 s-empty），请改用 <s-empty title=… desc=…>；存量台账 design.wxml_empty_legacy 只减不增",
        "control": "手写控件壳类名新增（⑫-e，2026-09-22）——控件唯一口径：可编辑 <s-input>、"
                   "选择触发器 <s-select>（只读回显 <s-input disabled>）；请改用组件，"
                   "确需保留须老板批准登记 design.wxml_control_shell_exempt（硬零豁免表）",
    }
    for (rel, kind, tok), n in sorted(hits.items()):
        if kind == "picker" and (rel, tok) in raw_exempt:
            continue
        allowed = ledgers[kind].get((rel, tok), 0)
        if n > allowed:
            probs.append(
                f"[⑫WXML对齐] {rel} {label[kind]}（命中 {n} > 挂账 {allowed}，token={tok}）"
            )
    for kind, c in ledgers.items():
        for (rel, tok), n in sorted(c.items()):
            if hits.get((rel, kind, tok), 0) == 0:
                probs.append(
                    f"[⑫WXML对齐] design.{_WXML_LEDGER_KEYS[kind]} "
                    f"条目空转：{rel} 已无 {tok} 命中（整改完成？）——请删行/降 ×N 并同步 guards 指纹"
                )
    return probs


# —— ⑬ Toast 统一收口守卫（批C，「封装层 + s-toast 落地跟主题」）——
# ⑬a：miniprogram/**/*.ts 禁 wx.showToast( 直调——Toast 唯一入口 = utils/toast.ts 的 showToast()
#      （内部走当前页 <s-toast> 实例跟主题，取不到实例回退原生）。豁免表 design.toast_direct_exempt
#      行格式「文件::理由」，只减不增，条目空转（该文件已无直调）同样 FAIL——改了必见。
# ⑬b：app.json pages+subpackages 全部页面必须挂载 <s-toast id="s-toast"> 且注册组件
#      （页 usingComponents 或 app.json 全局注册均可）。
# ⑭ 剪贴板收口守卫（批E）：wx.setClipboardData 成功后微信自动弹原生
#   「内容已复制」toast（1.5s），与主题气泡叠成双份——唯一入口 = utils/clipboard.ts 的
#   copyText()（内部 wx.hideToast() 压制原生后再发主题气泡）。豁免表 design.clipboard_direct_exempt。
_TS_TOAST_CALL_RE = re.compile(r"wx\.showToast\s*\(")
_TS_CLIPBOARD_CALL_RE = re.compile(r"wx\.setClipboardData\s*\(")
_TS_SKIP_DIRS = {"node_modules", "typings", ".build", "miniprogram_npm"}


def _ts_strip_comments(text):
    """剥块注释与整行 // 注释（保留行数与列位，行号报错不漂）。"""
    text = re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group(0)), text, flags=re.S)
    return "\n".join(re.sub(r"//.*$", "", ln) for ln in text.splitlines())


def _scan_ts_direct_calls(mp_dir, call_re):
    """扫 miniprogram/**/*.ts 命中 call_re 的文件 → {rel: [行号]}（⑬/⑭ 共用扫描器）。

    行号基于剥注释后的正文（剥法保行数，与源文件行号一致）；注释里的调用不算命中。
    """
    hits = {}
    for root, dirs, files in os.walk(mp_dir):
        dirs[:] = [d for d in dirs if d not in _TS_SKIP_DIRS]
        for fn in files:
            if not fn.endswith(".ts"):
                continue
            path = os.path.join(root, fn)
            rel = _disp(path, REPO_ROOT)
            body = _ts_strip_comments(read_text(path))
            hits[rel] = [i for i, ln in enumerate(body.splitlines(), 1) if call_re.search(ln)]
    return hits


def _ts_direct_call_problems(mp_dir, call_re, guard_key, tag, verb, hint):
    """⑬/⑭ 共用判定：豁免表缺位/条目空转/未豁免直调 三类问题统一措辞。"""
    node = _DESIGN_GUARDS.get(guard_key)
    if not isinstance(node, dict) or "values" not in node:
        return [f"[{tag}] 未能从 canon.d/guards.yaml 读到 design.{guard_key}——守卫将空转"]
    exempt = {}
    for r in node["values"]:
        parts = [x.strip() for x in r.split("::")]
        exempt[parts[0]] = parts[1] if len(parts) > 1 else ""
    probs = []
    scanned = _scan_ts_direct_calls(mp_dir, call_re)
    for rel in sorted(scanned):
        hits = scanned[rel]
        if rel in exempt:
            if not hits:
                probs.append(
                    f"[{tag}] design.{guard_key} 条目空转：{rel} 已无 {verb} "
                    "直调（封装层整改完成？）——请删行/降账并同步 guards 指纹")
            continue
        for lineno in hits:
            probs.append(f"[{tag}] {rel}:{lineno} 禁直调 {verb}——{hint}")
    return probs


def check_ts_toast_direct_calls(mp_dir):
    """⑬a ts 层 wx.showToast 直调硬零；豁免=design.toast_direct_exempt；空转即 FAIL。"""
    return _ts_direct_call_problems(
        mp_dir, _TS_TOAST_CALL_RE, "toast_direct_exempt", "⑬Toast直调", "wx.showToast",
        "Toast 唯一入口 = utils/toast 的 showToast()（s-toast 跟主题；取不到页面实例自动回退原生）；"
        "确需豁免须老板批准并登记 design.toast_direct_exempt")


def check_ts_clipboard_direct_calls(mp_dir):
    """⑭ ts 层 wx.setClipboardData 直调硬零；豁免=design.clipboard_direct_exempt。"""
    return _ts_direct_call_problems(
        mp_dir, _TS_CLIPBOARD_CALL_RE, "clipboard_direct_exempt", "⑭剪贴板直调", "wx.setClipboardData",
        "剪贴板唯一入口 = utils/clipboard 的 copyText()（内部压制原生「内容已复制」toast 后发主题气泡，"
        "否则双弹）；确需豁免须老板批准并登记 design.clipboard_direct_exempt")


def check_page_toast_mount(mp_dir):
    """⑬b 全部页面（pages+subpackages）挂载 <s-toast id="s-toast"> 且注册组件。"""
    app_json = os.path.join(mp_dir, "app.json")
    try:
        app = json.loads(read_text(app_json))
    except Exception:
        return [f"[⑬Toast挂载] 未能读取 {_disp(app_json, REPO_ROOT)}——守卫将空转"]
    routes = list(app.get("pages") or [])
    for sp in app.get("subpackages") or []:
        root = str(sp.get("root") or "").strip("/")
        routes += [f"{root}/{p}" if root else str(p) for p in sp.get("pages") or []]
    if not routes:
        return [f"[⑬Toast挂载] {_disp(app_json, REPO_ROOT)} 未列出任何页面——守卫将空转"]
    global_reg = set((app.get("usingComponents") or {}).keys())
    probs = []
    for route in sorted(set(routes)):
        wxml = os.path.join(mp_dir, route + ".wxml")
        jf = os.path.join(mp_dir, route + ".json")
        relw = _disp(wxml, REPO_ROOT)
        relj = _disp(jf, REPO_ROOT)
        if not os.path.exists(wxml):
            probs.append(f"[⑬Toast挂载] {relw} 页面 wxml 不存在")
        else:
            text = re.sub(r"<!--.*?-->", "", read_text(wxml), flags=re.S)
            if '<s-toast id="s-toast"' not in text:
                probs.append(
                    f"[⑬Toast挂载] {relw} 缺 <s-toast id=\"s-toast\"> 挂载"
                    "（utils/toast 依赖当前页该实例，缺失即静默退原生）")
        registered = "s-toast" in global_reg
        if not registered:
            if not os.path.exists(jf):
                probs.append(f"[⑬Toast挂载] {relj} 页面 json 不存在，无法确认 s-toast 注册")
            else:
                try:
                    using = (json.loads(read_text(jf)).get("usingComponents") or {})
                except Exception:
                    probs.append(f"[⑬Toast挂载] {relj} json 解析失败")
                    continue
                registered = "s-toast" in using
        if not registered:
            probs.append(f"[⑬Toast挂载] {relj} usingComponents 未注册 s-toast")
    return probs


def check_page_scale_raw_values(pages_dir):
    """⑩ 页面 wxss 的 font-size/border-radius/gap 禁裸值（须落尺度 token）。"""
    rulers = scale_rulers()
    missing = [p for p, v in rulers.items() if not v]
    if missing:
        return [f"[⑩尺度裸值] 未能从 _base.wxss 派生 {missing} 的标尺——守卫将空转（正则或路径失效）"]
    exempt = {(f, s, p) for f, s, p in SCALE_RAW_EXEMPT}
    probs = []
    for root, _dirs, files in os.walk(pages_dir):
        for fn in files:
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(root, fn)
            rel = _disp(path, REPO_ROOT)
            if any(f == rel and s is None for f, s, _p in exempt):
                continue
            cur_sel = ""
            for lineno, line in enumerate(read_text(path).splitlines(), 1):
                if "{" in line:
                    cur_sel = line.split("{", 1)[0].strip()
                for m in SCALE_PROP_RE.finditer(line):
                    prop, val = m.group(1), int(m.group(2))
                    if val in rulers[prop]:
                        continue
                    if any(f == rel and p in (prop, None) and (s is None or s in cur_sel)
                           for f, s, p in exempt):
                        continue
                    near = min(rulers[prop], key=lambda v: (abs(v - val), v))
                    probs.append(
                        f"[⑩尺度裸值] {rel}:{lineno} {cur_sel or line.strip()[:40]} —— "
                        f"{prop}: {val}rpx 不在标尺；就近落 var(...{SCALE_PROP_PREFIX[prop]}"
                        f"*)={near}rpx 的档位，或补新档位（改 _base.wxss 而非直写裸值）"
                    )
                if "}" in line:
                    cur_sel = ""
    return probs


def validate_design(only_theme=None, canon_mode=False, force_canon=False, pages_mode=False):
    """执行反查，返回 (ok, problems)。

    only_theme: 指定只查某个主题文件（如 "red-obsidian"）——pre-commit 增量路由用。
    canon_mode: 只跑「canon 契约对账」规则（① coreTokens↔_base、② 主题白名单、
    ④ 组件清单、⑤ chrome）——canon.d/ 变更时用，跳过主题文件扫描（③page块唯一 /
    ⑥差异块⊆契约 / ⑦标题收口）：主题文件没变，其合规性由基线保证。
    pages_mode（2026-09-11 加）：只跑「页面扫描」规则（⑦ 标题收口 / ⑨ 布局原语）——
    页面 wxss 变更时用。此前这类改动只走 check_ghost_tokens，⑦ 等于只在天变（canon/_base/
    主题）或 pytest 全量时才生效，页面侧长期无守卫；本模式补上该入口，纯读页面目录、不读 canon。
    增量正确性：其他主题文件上次全量已验，本次只变 X，只需重验 X 相关规则；
    canon 契约/清单对账（①/②/④/⑤）只读 canon + _base + 目录清单，本就 O(少量文件)。
    force_canon（2026-08-23 加）：自证探针（G-D6b/G-D7b）物理改写
    canon.d/design.yaml 后，传 True 强制 load_canon(force=True) 绕开 lru_cache，
    确保守卫扫到探针 token。
    """
    if pages_mode:
        probs = check_page_title_discipline(PAGES_DIR)
        probs += check_page_layout_primitives(PAGES_DIR)
        probs += check_page_primitive_ledger(PAGES_DIR)
        probs += check_page_scale_raw_values(PAGES_DIR)
        probs += check_page_card_containers(PAGES_DIR)
        probs += check_page_wxml_alignment(PAGES_DIR)
        probs += check_ts_toast_direct_calls(MINIPROGRAM_DIR)
        probs += check_ts_clipboard_direct_calls(MINIPROGRAM_DIR)
        probs += check_page_toast_mount(MINIPROGRAM_DIR)
        probs += check_design_debt(_DESIGN_GUARDS, MINIPROGRAM_DIR)
        probs += check_theme_literal_leak(_DESIGN_GUARDS, MINIPROGRAM_DIR)
        return (len(probs) == 0, probs)

    canon = load_canon(force=force_canon).model_dump()
    d = canon["design"]
    probs = []

    base_text = read_text(BASE_FILE)
    base_toks = parse_wxss_tokens(base_text, only_block="page")
    probs += check_core_tokens(d["coreTokens"], base_toks)
    # 规则⑧：默认主题三方一致（消费 canon.design.defaultTheme，属 canon 契约对账）
    probs += check_default_theme(d.get("defaultTheme"))
    if canon_mode:
        # canon.d 契约源变更：只对账 canon 直接消费方（_base / 目录清单 / app.json）
        probs += check_theme_whitelist(d["themeGroups"], THEMES_DIR)
        probs += check_theme_chrome_red(d.get("themeRegistry"))
        probs += check_components(d["components"]["list"], COMPONENTS_DIR, d["components"].get("categories"), d["components"].get("specs"))
        probs += check_platform_chrome(d["platformChrome"], APP_JSON)
        # 跳过 ③/⑥/⑦/⑨：主题文件与页面未变，基线保证其合规
    elif only_theme is None:
        # 全量模式才做清单/目录级对账（新增/删除主题、组件、chrome 等全局一致性）
        probs += check_theme_whitelist(d["themeGroups"], THEMES_DIR)
        probs += check_theme_chrome_red(d.get("themeRegistry"))
        probs += check_page_block_uniqueness(THEMES_DIR)
        probs += check_components(d["components"]["list"], COMPONENTS_DIR, d["components"].get("categories"), d["components"].get("specs"))
        probs += check_platform_chrome(d["platformChrome"], APP_JSON)
        probs += check_page_title_discipline(PAGES_DIR)
        probs += check_page_layout_primitives(PAGES_DIR)
        probs += check_page_primitive_ledger(PAGES_DIR)
        probs += check_page_scale_raw_values(PAGES_DIR)
        probs += check_page_card_containers(PAGES_DIR)
        probs += check_page_wxml_alignment(PAGES_DIR)
        probs += check_ts_toast_direct_calls(MINIPROGRAM_DIR)
        probs += check_ts_clipboard_direct_calls(MINIPROGRAM_DIR)
        probs += check_page_toast_mount(MINIPROGRAM_DIR)
        probs += check_design_debt(_DESIGN_GUARDS, MINIPROGRAM_DIR)
        probs += check_theme_literal_leak(_DESIGN_GUARDS, MINIPROGRAM_DIR)
    probs += check_theme_vars_in_contract(THEMES_DIR, only_theme=only_theme)

    return (len(probs) == 0, probs)


def run_validate_design(argv=None, force_canon=False):
    """进程内可编程入口（2026-08-23 加，pytest 复用免 fork）。

    解析 argv（默认 sys.argv）→ 执行 → 返回 (exit_code, text)。
    text = 全量 stdout .stderr 合并（退出码 0 时的 [OK] 行 / FAIL 明细），
    与 CLI 输出逐字一致，供测试断言。
    force_canon（2026-08-23 加）：自证篡改 canon.d/design.yaml 的用例传 True，
    强制 load_canon(force=True) 重读（绕开模块级 lru_cache）。
    """
    argv = list(sys.argv if argv is None else argv)
    only_theme = None
    canon_mode = "--canon" in argv
    pages_mode = "--pages" in argv
    if "--theme" in argv:
        idx = argv.index("--theme")
        if idx + 1 < len(argv) and not argv[idx + 1].startswith("-"):
            only_theme = argv[idx + 1]
    ok, probs = validate_design(only_theme=only_theme, canon_mode=canon_mode,
                                 force_canon=force_canon, pages_mode=pages_mode)
    if ok:
        if pages_mode:
            scope = "（页面扫描：⑦标题收口 + ⑨布局原语 + ⑩尺度裸值 + ⑪自造卡片容器 + ⑫WXML组件对齐 + ⑬Toast统一 + ⑭剪贴板统一 + ⑮token裸值棘轮 + ⑱主题色字面量泄漏）"
        else:
            scope = "（仅 %s）" % only_theme if only_theme else ("（canon 契约对账）" if canon_mode else "")
        text = f"[OK] 设计体系反查通过{scope}（canon 契约 ↔ wxss/目录/app.json 一致）"
        return 0, text
    lines = ["[FAIL] 设计体系反查发现漂移（%d 处）：" % len(probs)]
    lines += ["  " + p for p in probs]
    return 1, "\n".join(lines)


def main():
    code, text = run_validate_design()
    # 输出口径与 CLI 一致：成功打 stdout，失败打 stderr（pre-commit 消费方不变）
    if code == 0:
        print(text)
    else:
        print(text, file=sys.stderr)
    return code


if __name__ == "__main__":
    sys.exit(main())
