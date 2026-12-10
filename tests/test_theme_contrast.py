# -*- coding: utf-8 -*-
"""主题对比度守卫（2026-09-11 建）。

背景（真实 bug，用户肉眼发现）：售后/瑕疵列表页卡片写的是
``background: var(--bg-elevated, #fff)`` —— ``--bg-elevated`` 全仓无定义，带 fallback 的
``var()`` 在小程序里不报错、静默取兜底值，于是 4 个深色主题下卡片恒为写死白底；而卡片正文
用的是**跟随主题**的 ``--text-secondary``（深色主题下变浅）→ 浅灰字压白底：
实测 red-night 1.52:1 / red-obsidian 2.21:1 / black-red 2.73:1，正文已不可读。

幽灵 token 守卫（tests/test_design_canon.py G-D4/G-D6c）盯的是「引用有没有定义」；
本守卫盯的是**另一件事**：定义都在、值也都合法，但「表面 × 文字」这个组合读不清。
两者互补——前者查存在性，后者查可读性。

契约：每个主题的 ``--text`` / ``--text-secondary`` 在 ``--bg-surface``（卡片/浮层表面，
规范定义为承载正文与次要信息的表面）上对比度 ≥ 4.5:1（WCAG AA 正文）。

**canvas 场景已于 2026-09-11 纳入硬断**：本 bug 的场景（卡片/浮层承载正文）是 surface 场景，
但正文同样会**直接落在页面画布上**（空态 / 段标题 / 非卡片列表正文 / `.load-more`），
故 canvas 是同一契约的另一半，不是可选项。此前只锁 surface，是因为存在**存量**欠账：
red-field 画布 `#EF3340`（亮红，相对亮度 0.2109）上 `--text` 仅 3.99:1、`--text-secondary` 仅 1.72:1，
且因画布亮度太高，任何深色文字都拉不开「主文字 / 次要文字」两级层级 —— 属画布取值本身的问题，
非换 token 可解。老板 2026-09-11 裁定「画布改浅色、品牌红退为 `--brand`」后，
red-field 画布改 `#FAEAEB`（`--text` 13.79:1 / `--text-secondary` 5.93:1），
2026-09-11 实测 29 主题 canvas 场景全绿，遂一并纳入硬断，不再留白名单。
"""
import os
import re
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
THEMES_DIR = os.path.join(ROOT, "miniprogram", "styles", "themes")
BASE_FILE = "_base.wxss"

# WCAG AA 正文阈值
MIN_RATIO = 4.5

# 承载正文的表面 × 文字层级的配对。两个表面都要锁：
#   --bg-surface —— 卡片/浮层承载正文；
#   --bg-canvas  —— 页面画布直接承载空态 / 段标题 / 非卡片列表正文 / .load-more。
# 规范三级文字只取前两级——--text-muted 规范标注「仅大字」，不参与小字硬断（大字门槛 3:1）。
# --amount-gold（s-amount 批）：全仓金额位唯一主色，同走双表面硬断——
# 实测最低 5.06:1（signal-glow canvas #F2ECE7），深色两主题覆写 #E8C56A（黑底 ≥11.9:1）。
CONTRAST_PAIRS = (
    ("--text", "--bg-surface"),
    ("--text-secondary", "--bg-surface"),
    ("--text", "--bg-canvas"),
    ("--text-secondary", "--bg-canvas"),
    ("--amount-gold", "--bg-surface"),
    ("--amount-gold", "--bg-canvas"),
)

_HEX_RE = re.compile(r"#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})\b")


def _to_rgb_hex(value):
    """取颜色字面量的 #rrggbb 形态；非纯 hex（var()/rgba()/颜色名）返回 None。"""
    m = _HEX_RE.search(value or "")
    if not m:
        return None
    h = m.group(1)
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return "#" + h.upper()


def relative_luminance(hex_color):
    """WCAG 相对亮度。"""
    h = hex_color.lstrip("#")
    chans = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]

    def linear(c):
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = (linear(c) for c in chans)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(fg, bg):
    """两色对比度（1..21）。"""
    a, b = relative_luminance(fg), relative_luminance(bg)
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


def parse_tokens(path):
    """解析 wxss 里的 `--token: value;` 声明（剥注释，避免注释里的示例值被当真）。"""
    text = open(path, encoding="utf-8").read()
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    out = {}
    for m in re.finditer(r"(--[\w-]+)\s*:\s*([^;]+);", text):
        out[m.group(1)] = m.group(2).strip()
    return out


def theme_names():
    names = []
    for fn in sorted(os.listdir(THEMES_DIR)):
        if fn.endswith(".wxss") and fn not in (BASE_FILE, "index.wxss"):
            names.append(fn[: -len(".wxss")])
    return names


def load_tokens(theme):
    """主题有效值 = 基层 _base 打底 + 主题差异覆盖（复刻 CSS 继承链）。"""
    tokens = parse_tokens(os.path.join(THEMES_DIR, BASE_FILE))
    tokens.update(parse_tokens(os.path.join(THEMES_DIR, f"{theme}.wxss")))
    return tokens


def contrast_failures(tokens, pairs=CONTRAST_PAIRS, min_ratio=MIN_RATIO):
    """返回不达标的 (前景token, 背景token, 前景色, 背景色, 实测比值, 缺失项) 清单。

    纯函数（只吃 dict）——便于自证用例喂合成数据，不依赖磁盘。
    """
    out = []
    for fg_tok, bg_tok in pairs:
        fg_raw, bg_raw = tokens.get(fg_tok), tokens.get(bg_tok)
        if fg_raw is None or bg_raw is None:
            missing = fg_tok if fg_raw is None else bg_tok
            out.append((fg_tok, bg_tok, None, None, None, missing))
            continue
        fg, bg = _to_rgb_hex(fg_raw), _to_rgb_hex(bg_raw)
        if fg is None or bg is None:
            continue  # 非纯色（var() 间接引用等）本守卫不判
        ratio = contrast_ratio(fg, bg)
        if ratio < min_ratio:
            out.append((fg_tok, bg_tok, fg, bg, ratio, None))
    return out


def test_theme_count_sane():
    """防呆：主题清单非空且数量与 canon themeRegistry 量级一致（防目录读空导致守卫空转）。"""
    names = theme_names()
    assert len(names) >= 25, f"主题目录读取异常，仅解析到 {len(names)} 个主题: {names}"


def test_every_theme_text_on_surface_and_canvas_meets_aa():
    """G-C1：每个主题的 --text / --text-secondary 在 --bg-surface 与 --bg-canvas 上对比度均 ≥ 4.5:1。

    失败往往意味着三种改动之一：
      ① 某主题把承载正文的表面（--bg-surface / --bg-canvas）或文字色改成了对比不足的值（设计回退）；
      ② 新增主题时漏配文字色，落回基层值而与新表面色不搭；
      ③ 新增主题时选了「亮底画布」却沿用深色文字体系（red-field 2026-09-11 前即此类）。
    修：改回达标配色，而非调低本测试阈值（阈值 = WCAG AA，非本项目可放宽项）。"""
    problems = []
    for theme in theme_names():
        for fg_tok, bg_tok, fg, bg, ratio, missing in contrast_failures(load_tokens(theme)):
            if missing:
                problems.append(f"{theme}: 缺 token {missing}")
            else:
                problems.append(
                    f"{theme}: {fg_tok}({fg}) 压在 {bg_tok}({bg}) 上仅 {ratio:.2f}:1 < {MIN_RATIO}"
                )
    assert not problems, "承载正文的表面文字对比度不达标（WCAG AA 正文 4.5:1）：\n  " + "\n  ".join(problems)


def test_contrast_pairs_are_actually_defined():
    """防呆：配对里的 token 必须在基层有定义——防「token 改名后本守卫静默空转」。

    幽灵 token 教训（同一 bug 的另一面）：引用/断言一个不存在的名字，不会报错，
    只会静默什么都不查。本用例确保 CONTRAST_PAIRS 指向真实 token。"""
    base = parse_tokens(os.path.join(THEMES_DIR, BASE_FILE))
    for pair in CONTRAST_PAIRS:
        for tok in pair:
            assert tok in base, f"配对 token {tok} 在 {BASE_FILE} 中无定义——守卫将空转"


def test_contrast_checker_catches_violation():
    """G-C1（自证）：喂一个对比度不足的合成主题，对比检查器必须报出来。

    防守卫空壳：若 contrast_failures 因阈值失效 / 配对写错 / 比较方向反了而恒返回空，
    本用例即 FAIL。本例取 bug 现场真值：浅灰 #9C9CA1 压白底 = 2.73:1。"""
    bad = {"--text": "#9C9CA1", "--bg-surface": "#FFFFFF"}
    got = contrast_failures(bad, pairs=(("--text", "--bg-surface"),))
    assert got, "对比度检查器漏判——守卫是空壳（阈值/配对/比较方向有误）"
    assert abs(got[0][4] - 2.73) < 0.05, f"比值算错：{got[0][4]}"

    # 反向：达标样本不得误报
    good = {"--text": "#191819", "--bg-surface": "#FFFFFF"}
    assert not contrast_failures(good, pairs=(("--text", "--bg-surface"),)), "达标样本被误报"

    # 缺失 token 必须显式报缺，不得静默跳过
    miss = contrast_failures({"--text": "#191819"}, pairs=(("--text", "--bg-surface"),))
    assert miss and miss[0][5] == "--bg-surface", "缺 token 未报缺失（会静默空转）"


def test_canvas_pairs_catch_the_red_field_bug():
    """G-C1（自证 · canvas 场景）：喂 red-field 修复前的画布真值，必须在 canvas 配对上被抓。

    这是 2026-09-11 本次修复的现场真值——若 canvas 配对漏写、或 min_ratio 被放宽、
    或比较方向反了，本用例即 FAIL。锁住「画布场景已被硬断覆盖」这一事实，
    防后续有人把 CONTRAST_PAIRS 里的 canvas 两项删回去而不自知。"""
    red_field_before = {"--text": "#331A1E", "--text-secondary": "#595A5C", "--bg-canvas": "#EF3340"}
    canvas_pairs = (("--text", "--bg-canvas"), ("--text-secondary", "--bg-canvas"))
    got = contrast_failures(red_field_before, pairs=canvas_pairs)
    assert len(got) == 2, f"canvas 配对漏判（期望 2 项，实得 {len(got)}）——守卫未覆盖画布场景"
    ratios = sorted(round(g[4], 2) for g in got)
    assert abs(ratios[0] - 1.72) < 0.05 and abs(ratios[1] - 3.99) < 0.05, f"比值算错：{ratios}"

    # 修复后的画布真值必须放行（否则守卫会误伤已修好的主题）
    red_field_after = {"--text": "#331A1E", "--text-secondary": "#595A5C", "--bg-canvas": "#FAEAEB"}
    assert not contrast_failures(red_field_after, pairs=canvas_pairs), "修复后的画布被误报"


# ---------------------------------------------------------------------------
# G-C2 液态玻璃表面（立）：玻璃表面上的文字同样要读得清
# ---------------------------------------------------------------------------
# 背景（真实缺陷）：玻璃材质组（--glass-*）只定义在 _base.wxss 的 page 块，30 个主题文件零覆盖。
# 深色主题（black-red #0A0A0A / red-obsidian #000 / red-night #8E1225）下弹层面板与导航条
# 落成**浅色基准的白玻璃**，而这些主题的 --text 是浅色（白/浅粉）→ 白字压白玻璃不可读；
# 输入控件底（--glass-control）更是白底白字。
#
# 既有守卫为何没兜住：G-C1 只锁「--bg-surface / --bg-canvas」两个**不透明**表面；
# 玻璃是**半透明**的——它没有自己的固定底色，观感色 = 玻璃色按 alpha 合成到背后画布上。
# 故本守卫先把玻璃色合成到 --bg-canvas，再判压在合成色上的文字对比度。
GLASS_TEXT_PAIRS = (
    ("--text", "--glass-panel"),      # 弹层面板（s-sheet / s-dialog / 页面自造弹层）
    ("--text", "--glass-control"),    # 玻璃面板内的输入控件底
    ("--nav-fg", "--glass-nav"),      # 导航条 / TabBar 玻璃条
    ("--nav-cap-fg", "--nav-cap-bg"), # 导航条上的胶囊（返回钮 / 店铺选择器 / 悬浮按钮）
)

_RGBA_RE = re.compile(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)")


def _first_color(value):
    """声明里的首个颜色字面量 → (r, g, b, a)；非颜色（var() 间接引用等）返回 None。"""
    m = _RGBA_RE.search(value or "")
    if m:
        return (int(m.group(1)), int(m.group(2)), int(m.group(3)),
                float(m.group(4)) if m.group(4) is not None else 1.0)
    h = _to_rgb_hex(value)
    if h:
        return (int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16), 1.0)
    return None


def _composite_over(fg_rgba, bg_hex):
    """半透明色合成到不透明底色上 → #RRGGBB（玻璃面板的实际观感色）。"""
    r, g, b, a = fg_rgba
    h = bg_hex.lstrip("#")
    br, bg_, bb = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    return "#%02X%02X%02X" % (
        round(r * a + br * (1 - a)),
        round(g * a + bg_ * (1 - a)),
        round(b * a + bb * (1 - a)),
    )


def glass_contrast_failures(tokens, pairs=GLASS_TEXT_PAIRS, min_ratio=MIN_RATIO):
    """返回玻璃表面上文字对比度不达标的 (前景token, 玻璃token, 前景色, 合成背景色, 比值, 缺失项) 清单。

    纯函数（只吃 dict）——便于自证用例喂合成数据，不依赖磁盘。
    """
    out = []
    canvas = _to_rgb_hex(tokens.get("--bg-canvas") or "")
    if canvas is None:
        return [(None, "--bg-canvas", None, None, None, "--bg-canvas")]
    for fg_tok, glass_tok in pairs:
        fg_raw, glass_raw = tokens.get(fg_tok), tokens.get(glass_tok)
        if fg_raw is None or glass_raw is None:
            out.append((fg_tok, glass_tok, None, None, None,
                        fg_tok if fg_raw is None else glass_tok))
            continue
        fg, glass = _to_rgb_hex(fg_raw), _first_color(glass_raw)
        if fg is None or glass is None:
            continue  # 非纯色（var() 间接引用等）本守卫不判
        bg = _composite_over(glass, canvas)
        ratio = contrast_ratio(fg, bg)
        if ratio < min_ratio:
            out.append((fg_tok, glass_tok, fg, bg, ratio, None))
    return out


def test_every_theme_text_on_glass_meets_aa():
    """G-C2：每个主题的玻璃表面（面板/控件底/导航条）上文字对比度均 ≥ 4.5:1。

    失败通常意味着：某主题改了画布为深色却没同步覆盖 glass 材质组（落回浅色白玻璃），
    或玻璃色改得太亮/太暗而与文字同侧。修法是补该主题的 glass 档，不是放宽阈值。"""
    problems = []
    for theme in theme_names():
        for fg_tok, glass_tok, fg, bg, ratio, missing in glass_contrast_failures(load_tokens(theme)):
            if missing:
                problems.append(f"{theme}: 缺 token {missing}")
            else:
                problems.append(
                    f"{theme}: {fg_tok}({fg}) 压在 {glass_tok} 合成色({bg}) 上仅 {ratio:.2f}:1 < {MIN_RATIO}"
                )
    assert not problems, "玻璃表面文字对比度不达标（WCAG AA 正文 4.5:1）：\n  " + "\n  ".join(problems)


def test_glass_pairs_are_actually_defined():
    """防呆：玻璃配对 token 必须都在基层有定义——防「改名后本守卫静默空转」。"""
    base = parse_tokens(os.path.join(THEMES_DIR, BASE_FILE))
    for pair in GLASS_TEXT_PAIRS:
        for tok in pair:
            assert tok in base, f"玻璃配对 token {tok} 在 {BASE_FILE} 中无定义——守卫将空转"


def test_glass_contrast_guard_catches_violation():
    """G-C2（自证）：深色主题漏覆盖 glass 组（沿用浅色白玻璃 + 浅色文字）必须三项全抓。"""
    # 现场真值：black-red 画布 #0A0A0A + 基层白玻璃 + 白字
    dark_without_glass = {
        "--bg-canvas": "#0A0A0A",
        "--text": "#FFFFFF",
        "--nav-fg": "#FFFFFF",
        "--glass-panel": "linear-gradient(180deg, rgba(255, 255, 255, 0.70) 0%, rgba(255, 255, 255, 0.40) 46%, rgba(255, 255, 255, 0.52) 100%)",
        "--glass-control": "rgba(255, 255, 255, 0.55)",
        "--glass-nav": "rgba(255, 255, 255, 0.82)",
        # 胶囊取基层值（白胶囊 + 深字）：深底上仍可读，本用例只锁「同侧相撞」的三项
        "--nav-cap-bg": "rgba(255, 255, 255, 0.85)",
        "--nav-cap-fg": "#191819",
    }
    got = glass_contrast_failures(dark_without_glass)
    assert len(got) == 3, f"深色主题漏覆盖 glass 应三项全抓（面板/控件/导航），实得 {got}"

    # 深色档（同色相压暗）必须放行，否则守卫会误伤刚配好的主题
    dark_with_glass = dict(dark_without_glass)
    dark_with_glass.update({
        "--glass-panel": "linear-gradient(180deg, rgba(38, 38, 42, 0.80) 0%, rgba(20, 20, 22, 0.62) 46%, rgba(30, 30, 34, 0.72) 100%)",
        "--glass-control": "rgba(58, 58, 62, 0.66)",
        "--glass-nav": "rgba(0, 0, 0, 0.72)",
    })
    assert not glass_contrast_failures(dark_with_glass), "深色玻璃档被误报"

    # 缺 token 必须显式报缺，不得静默跳过（每对只报首个缺失项：先前景后背景）
    miss = glass_contrast_failures({"--bg-canvas": "#FFFFFF", "--text": "#191819"})
    missing = {m[5] for m in miss}
    assert miss and missing == {"--glass-panel", "--glass-control", "--nav-fg", "--nav-cap-fg"}, (
        f"缺 token 未报缺失（会静默空转），实得 {missing}"
    )


# ---------------------------------------------------------------------------
# G-C3 组件/页面背景表面 × 深色主题：背景声明必须随主题翻转
#
# 既有守卫为何没兜住：G-C1/G-C2 锁的都是「主题 token 层自身的配对」，而本类 bug 出在
# **组件/页面 wxss 的 background 声明**——组件内文字跟随主题（深色下变浅），背景却是
# 浅色 token / 字面量白 → 浅字压浅底。实证（red-obsidian，截图像素取样）：
#   s-week-calendar 人流日格 background: var(--brand-light)，该 token 在 3 个深色主题
#   无覆盖 → 继承 _base 近白 #FDF1F2，格内日期字 1.10:1；
#   s-filter 未选中胶囊 background: rgba(255,255,255,0.82) → 合成 #D1D1D1，文字 1.53:1。
# 与 s-tag 白 80% 半透明底（1.18:1）同类，本守卫把这一类一次锁死。
#  扩面：扫描范围并入 pages/（评估期 228 个 background 声明仅 4 处近白，
# 2 处修复 2 处功能性白名单），components 与 pages 同规则同判。
#
# 契约：
#   (a) background* 消费的 token，若 _base 值为近白实色（亮度 ≥ 0.88），
#       每个深色主题（--bg-canvas 亮度 < 0.5）必须自带覆盖值。
#       --white 豁免：functionalColorLaw「深底主题保留纯白文字锚点」，恒白属设计。
#   (b) background* 禁止近白字面量（#fff/#ffffff、rgba(255,255,255,α≥0.5)）；
#       确需豁免走 BACKDROP_WHITELIST（目录前缀路径+选择器级，必须附理由）。
#   (c) 同一规则块内 color 为 var(--white…) 且 background 消费 var(--brand)（非派生档）→
#       违规，背景必须取白字实底档 --brand-strong：白字压 --brand 全主题 2.32~4.02
#       （red-obsidian 3.41），压 --brand-strong 全主题 ≥4.87（配套断言见
#       test_white_on_brand_strong_meets_aa，主题值不达标如 liu-yuning 加深即被锁）。

COMPONENTS_DIR = os.path.join(ROOT, "miniprogram", "components")
PAGES_DIR = os.path.join(ROOT, "miniprogram", "pages")
BACKDROP_TOKEN_LUM_MIN = 0.88   # _base 近白阈值：#FDF1F2=0.902 / #FFFFFF=1.0 命中；#E8EAEB=0.83 放行
DARK_CANVAS_LUM_MAX = 0.5       # 深色主题判定：red-obsidian 0 / black-red 0.003 / red-night 0.063
BACKDROP_TOKEN_EXEMPT = ("--white",)  # 纯白文字锚点（functionalColorLaw），恒白属设计
_BACKDROP_LITERAL_RE = re.compile(
    r"#fff(?:fff)?\b|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*(?:0\.[5-9]\d*|1(?:\.0+)?)\s*\)",
    re.I,
)
_RULE_RE = re.compile(r"([^{}]+)\{([^{}]*)\}")
_BG_DECL_RE = re.compile(r"background(?:-color)?\s*:\s*([^;]+);")
# 派生档（-strong/-light/-weak/-ink/-glow/-mist/-night/-on-dark）不算 --brand 本档
_BRAND_BASE_RE = re.compile(r"var\(--brand(?![\w-])")
_WHITE_FG_RE = re.compile(r"color\s*:[^;]*var\(--white\b")

# 选择器级豁免：<scope>/<相对路径> → {选择器: 理由}（守卫写法铁律：豁须选择器级 + 自证用例）
BACKDROP_WHITELIST = {
    "pages/mine/mine.wxss": {
        ".theme-mini": "主题微缩预览屏的固定基面：内部子元素全部走 --m-* 局部变量渲染各主题缩略样，白底是「预览屏」的功能性画布，与当前主题无关",
        ".t-cta::after": "预览屏内 CTA 高光条（压在 --m-brand 上），与 .theme-mini 同属功能性示意图形",
    },
}


def iter_component_backdrop_decls():
    """扫描组件+页面 wxss 全部 background* 声明 → [(<scope>/<相对路径>, 选择器, 声明值)]。"""
    out = []
    for scope, base_dir in (("components", COMPONENTS_DIR), ("pages", PAGES_DIR)):
        for root, _dirs, files in os.walk(base_dir):
            for fn in files:
                if not fn.endswith(".wxss"):
                    continue
                path = os.path.join(root, fn)
                rel = f"{scope}/{os.path.relpath(path, base_dir).replace(os.sep, '/')}"
                text = open(path, encoding="utf-8").read()
                text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)  # 剥注释（含示例值/花括号）
                for sel, body in _RULE_RE.findall(text):
                    for decl in _BG_DECL_RE.findall(body):
                        out.append((rel, " ".join(sel.split()), decl.strip()))
    return out


def backdrop_token_violations(decls, base_tokens, dark_theme_tokens):
    """规则(a) 纯函数：近白背景 token 在深色主题缺覆盖 → [(file, selector, token, 缺失主题)]。"""
    violations = []
    for rel, sel, decl in decls:
        for tok in re.findall(r"var\((--[\w-]+)", decl):
            if tok in BACKDROP_TOKEN_EXEMPT:
                continue
            value = base_tokens.get(tok)
            if value is None:
                continue  # 未定义 token 由幽灵 token 守卫（G-D4/D6c）负责
            hexv = _to_rgb_hex(value)
            if hexv is None:
                continue  # rgba()/var() 间接引用不判（半透明合成依赖上下文）
            if relative_luminance(hexv) < BACKDROP_TOKEN_LUM_MIN:
                continue
            missing = [t for t in dark_theme_tokens if tok not in dark_theme_tokens[t]]
            if missing:
                violations.append((rel, sel, tok, missing))
    return violations


def backdrop_literal_violations(decls, whitelist=BACKDROP_WHITELIST):
    """规则(b) 纯函数：近白字面量背景（不含 var()）→ [(file, selector, decl)]。"""
    violations = []
    for rel, sel, decl in decls:
        if "var(" in decl:
            continue  # var() 回退里的字面量由规则(a)按 token 判
        if not _BACKDROP_LITERAL_RE.search(decl):
            continue
        if whitelist.get(rel, {}).get(sel):
            continue
        violations.append((rel, sel, decl))
    return violations


def iter_rule_bodies():
    """扫描组件+页面 wxss 全部规则块 → [(<scope>/<相对路径>, 选择器, 规则块 body)]（规则(c)吃整块：color 与 background 需同块判）。"""
    out = []
    for scope, base_dir in (("components", COMPONENTS_DIR), ("pages", PAGES_DIR)):
        for root, _dirs, files in os.walk(base_dir):
            for fn in files:
                if not fn.endswith(".wxss"):
                    continue
                path = os.path.join(root, fn)
                rel = f"{scope}/{os.path.relpath(path, base_dir).replace(os.sep, '/')}"
                text = open(path, encoding="utf-8").read()
                text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
                for sel, body in _RULE_RE.findall(text):
                    out.append((rel, " ".join(sel.split()), body.strip()))
    return out


def brand_bg_violations(bodies):
    """规则(c) 纯函数：同规则块内 color: var(--white…) × background: var(--brand)（本档）→ [(file, selector, body)]。

    白字压品牌本档全主题 2.32~4.02 不达 AA；白字实底档必须是 --brand-strong（全主题 ≥4.87，
    由 test_white_on_brand_strong_meets_aa 锁主题值下限）。"""
    return [
        (rel, sel, body)
        for rel, sel, body in bodies
        if _WHITE_FG_RE.search(body) and _BRAND_BASE_RE.search(body)
    ]


def dark_theme_names_by_canvas():
    """深色主题清单 → {主题名: 该主题差异块 token 表}（--bg-canvas 亮度 < 阈值）。"""
    darks = {}
    for name in theme_names():
        canvas = _to_rgb_hex(load_tokens(name).get("--bg-canvas", ""))
        if canvas and relative_luminance(canvas) < DARK_CANVAS_LUM_MAX:
            darks[name] = parse_tokens(os.path.join(THEMES_DIR, f"{name}.wxss"))
    return darks


def test_component_backdrop_surfaces_follow_dark_themes():
    """G-C3：组件+页面背景表面必须随主题翻转——近白 token 深色必覆盖、禁近白字面量、白字禁压 --brand 本档。"""
    decls = iter_component_backdrop_decls()
    assert decls, "background 声明扫描为空——守卫空转"
    base = parse_tokens(os.path.join(THEMES_DIR, BASE_FILE))
    darks = dark_theme_names_by_canvas()
    assert {"red-obsidian", "black-red"} <= set(darks), "深色主题判定失效"
    bad_tokens = backdrop_token_violations(decls, base, darks)
    assert not bad_tokens, (
        "组件/页面 background 消费的近白 token 在深色主题缺覆盖"
        "（文字跟随主题变浅 → 浅字压浅底不可读）："
        + "; ".join(f"{f}[{s}] {t} 缺 {m}" for f, s, t, m in bad_tokens)
    )
    bad_literals = backdrop_literal_violations(decls)
    assert not bad_literals, (
        "组件/页面 background 写死近白字面量（不随主题翻转）："
        + "; ".join(f"{f}[{s}] {d}" for f, s, d in bad_literals)
    )
    bad_brand = brand_bg_violations(iter_rule_bodies())
    assert not bad_brand, (
        "白字压 var(--brand) 本档不达 AA（须取白字实底档 --brand-strong）："
        + "; ".join(f"{f}[{s}] {b[:80]}" for f, s, b in bad_brand)
    )


def test_white_on_brand_strong_meets_aa():
    """G-C3（契约 c 配套）：每主题 --white 压 --brand-strong ≥ 4.5:1。

    --brand-strong 是全仓白字实底档（s-button 主按钮 / s-filter 选中胶囊 / s-week-calendar
    今日格与人流格等），主题把它调浅即全部白字位失读。liu-yuning 原 #A87A2E 白字仅 3.83，
    加深至 #96682A（4.87）后本断言全主题成立——此后任何主题把 brand-strong 调浅都会在此被抓。"""
    problems = []
    for theme in theme_names():
        tokens = load_tokens(theme)
        strong = _to_rgb_hex(tokens.get("--brand-strong") or "")
        if strong is None:
            problems.append(f"{theme}: 缺 --brand-strong 定义")
            continue
        ratio = contrast_ratio("#FFFFFF", strong)
        if ratio < MIN_RATIO:
            problems.append(f"{theme}: --white 压 --brand-strong({strong}) 仅 {ratio:.2f}:1 < {MIN_RATIO}")
    assert not problems, "白字实底档 --brand-strong 主题值不达标：\n  " + "\n  ".join(problems)


def test_backdrop_guard_catches_violation():
    """G-C3（自证）：合成数据下 (a)(b)(c) 必须命中、白名单必须放行、豁免 token 必须跳过。"""
    base = {"--x-light": "#FDF1F2", "--y-dark": "#C92B36", "--white": "#FFFFFF"}
    darks = {"dark-a": {}, "dark-b": {}}
    decls = [
        ("components/a/index.wxss", ".ok", "background: var(--y-dark);"),
        ("components/a/index.wxss", ".bad-token", "background: var(--x-light);"),
        ("pages/b/index.wxss", ".bad-literal", "background: rgba(255, 255, 255, 0.82);"),
        ("components/c/index.wxss", ".white-anchor", "background: var(--white, #fff);"),
    ]
    va = backdrop_token_violations(decls, base, darks)
    assert va == [("components/a/index.wxss", ".bad-token", "--x-light", ["dark-a", "dark-b"])], va
    vl = backdrop_literal_violations(decls)
    assert vl == [("pages/b/index.wxss", ".bad-literal", "background: rgba(255, 255, 255, 0.82);")], vl
    assert not backdrop_literal_violations(decls, {"pages/b/index.wxss": {".bad-literal": "理由"}}), (
        "白名单未放行"
    )

    # 规则(c)：白字压 --brand 本档必须命中；--brand-strong 与反向配对（白底 brand-strong 字）必须放行
    bodies = [
        ("components/a/index.wxss", ".white-on-brand", "color: var(--white, #fff); background: var(--brand, #EF3340);"),
        ("components/a/index.wxss", ".white-on-strong", "color: var(--white, #fff); background: var(--brand-strong);"),
        ("components/a/index.wxss", ".strong-on-white", "background: var(--white, #fff); color: var(--brand-strong);"),
    ]
    vc = brand_bg_violations(bodies)
    assert vc == [("components/a/index.wxss", ".white-on-brand", bodies[0][2])], vc


def test_backdrop_scan_covers_pages_scope():
    """G-C3（自证 · 扩面）：真实磁盘扫描必须同时含 components/ 与 pages/ 两个 scope 的声明。"""
    decls = iter_component_backdrop_decls()
    scopes = {d.split("/", 1)[0] for d, _s, _v in decls}
    assert scopes == {"components", "pages"}, f"扫描面缺 scope：{scopes}"


# ---------------------------------------------------------------------------
# G-C4 深色主题首字圆底（--avatar-bg-*）可见度：圆廓可辨、圆上文字可读
#
# 背景（真实缺陷 · 老板真机报障 「黑色主题 s-user 头像背景几乎不可见」）：
# 首字圆底原直连分类调色板，深色主题按「分类色中性收敛」压成卡面/行底同族灰
# （red-obsidian --blue=#1C1C1E 即 --bg-surface 本体 → 圆底 1.00:1 隐形）。
# 分类卡片的识别靠前景文字，首字圆的「信息」就是圆本身（字坐在圆上），圆消失 = 信息消失。
#
# 契约（仅深色主题硬断：浅色主题粉彩圆底压白 ~1.2:1 是既有设计，不属缺陷）：
#   (a) --avatar-bg-0..3 必须为纯色字面量——var() 间接引用在深色主题必坏：
#       或指回 --blue（= 卡面灰，隐形），或在 page 块冻结吃浅色基层值（白字压浅底不可读）；
#   (b) 圆底 vs --bg-surface / --row-bg ≥ 1.4:1（圆廓可辨；
#       实测已修档最低 1.53 = red-obsidian #48484A 压 --row-bg #2C2C2E）；
#   (c) --text 压圆底 ≥ 4.5:1（圆上首字可读；实测已修档最低 5.07）。
# ---------------------------------------------------------------------------

AVATAR_FILL_VARS = tuple(f"--avatar-bg-{i}" for i in range(4))
AVATAR_FILL_MIN = 1.4
AVATAR_FILL_SURFACES = ("--bg-surface", "--row-bg")


def avatar_fill_failures(tokens, min_floor=AVATAR_FILL_MIN):
    """深色主题首字圆底可见性判定（纯函数，吃合成 dict）→ [(kind, var, detail)]。

    kind ∈ {missing, non-literal, missing-surface, fill-vs-surface, text-on-fill}；
    detail = 供报错的可读上下文（含量色与比值）。浅色主题（--bg-canvas 亮度 ≥ 阈值）不判。
    """
    out = []
    canvas = _to_rgb_hex(tokens.get("--bg-canvas") or "")
    if canvas is None or relative_luminance(canvas) >= DARK_CANVAS_LUM_MAX:
        return out
    surfaces = []
    for stok in AVATAR_FILL_SURFACES:
        h = _to_rgb_hex(tokens.get(stok) or "")
        if h is None:
            out.append(("missing-surface", stok, f"{stok} 未定义/非纯色，圆底可见度无法判定"))
        else:
            surfaces.append((stok, h))
    text = _to_rgb_hex(tokens.get("--text") or "")
    for var in AVATAR_FILL_VARS:
        raw = tokens.get(var)
        if raw is None:
            out.append(("missing", var, f"{var} 未配（深色主题缺档 → 圆底回落不可见/不可读）"))
            continue
        fill = _to_rgb_hex(raw)
        if fill is None:
            out.append(("non-literal", var,
                        f"{var}={raw} 非纯色字面量（var() 在深色主题必坏：指回分类色=隐形，"
                        f"或 page 块冻结吃浅色基层值）"))
            continue
        for stok, sh in surfaces:
            ratio = contrast_ratio(fill, sh)
            if ratio < min_floor:
                out.append(("fill-vs-surface", var,
                            f"{var}({fill}) 压在 {stok}({sh}) 上仅 {ratio:.2f}:1 < {min_floor}（圆廓不可辨）"))
        if text is not None:
            ratio = contrast_ratio(text, fill)
            if ratio < MIN_RATIO:
                out.append(("text-on-fill", var,
                            f"--text({text}) 压在 {var}({fill}) 上仅 {ratio:.2f}:1 < {MIN_RATIO}（圆上首字不可读）"))
    return out


def test_dark_theme_avatar_fills_are_visible():
    """G-C4：深色主题（red-obsidian / black-red）首字圆底必须圆廓可辨、圆上首字可读。"""
    darks = dark_theme_names_by_canvas()
    assert {"red-obsidian", "black-red"} <= set(darks), "深色主题判定失效"
    problems = []
    for theme in sorted(darks):
        for kind, var, detail in avatar_fill_failures(load_tokens(theme)):
            problems.append(f"{theme}: [{kind}] {detail}")
    assert not problems, "深色主题首字圆底不可见/首字不可读：\n  " + "\n  ".join(problems)


def test_avatar_fill_guard_catches_violation():
    """G-C4（自证）：分类色直连与 var() 假修复必须抓，中性灰阶梯必须放行，浅色主题必须跳过。"""
    # 现场真值：red-obsidian 分类色直连（--blue=#1C1C1E 即 --bg-surface 本体 / --lavender=#2C2C2E 即 --row-bg）
    direct = {
        "--bg-canvas": "#000000", "--bg-surface": "#1C1C1E", "--row-bg": "#2C2C2E",
        "--text": "#FFFFFF",
        "--avatar-bg-0": "#1C1C1E", "--avatar-bg-1": "#2C2C2E",
        "--avatar-bg-2": "#1C1C1E", "--avatar-bg-3": "#2C2C2E",
    }
    got = avatar_fill_failures(direct)
    kinds = {k for k, _v, _d in got}
    assert kinds == {"fill-vs-surface"}, f"分类色直连未被抓或误报：{got}"
    assert len(got) == 8, f"4 档 × 2 表面应全数命中，实得 {len(got)}：{got}"
    assert any("1.00:1" in d for _k, _v, d in got), "圆底压本体（1.00:1）必须被抓"

    # var() 假修复（含 page 块 alias 残留形态）必须抓
    alias = dict(direct)
    for i in range(4):
        alias[f"--avatar-bg-{i}"] = f"var(--{'blue' if i % 2 == 0 else 'lavender'})"
    kinds = {k for k, _v, _d in avatar_fill_failures(alias)}
    assert kinds == {"non-literal"}, f"var() 假修复未被抓：{kinds}"

    # 缺档必须显式报缺（不得静默空转）
    lack = {"--bg-canvas": "#000000", "--bg-surface": "#1C1C1E", "--row-bg": "#2C2C2E", "--text": "#FFFFFF"}
    got = avatar_fill_failures(lack)
    assert {k for k, _v, _d in got} == {"missing"} and len(got) == 4, got

    # 已修的中性灰阶梯必须放行（否则守卫误伤刚配好的主题）
    fixed = dict(direct)
    fixed.update({"--avatar-bg-0": "#48484A", "--avatar-bg-1": "#525257",
                  "--avatar-bg-2": "#606065", "--avatar-bg-3": "#6E6E73"})
    assert not avatar_fill_failures(fixed), f"中性灰阶梯被误报：{avatar_fill_failures(fixed)}"

    # 浅色主题必须跳过（粉彩圆底压白 ~1.2:1 是既有设计）
    light = {"--bg-canvas": "#F0EFED", "--bg-surface": "#FFFFFF", "--row-bg": "#FFFFFF", "--text": "#191819",
             "--avatar-bg-0": "#E8EAEB", "--avatar-bg-1": "#EDE9EC",
             "--avatar-bg-2": "#E7ECE7", "--avatar-bg-3": "#F0EDE5"}
    assert not avatar_fill_failures(light), "浅色主题被误判"


def test_avatar_fill_vars_defined_in_base():
    """防呆：load_tokens 解析链必须能看到 4 档通道（防改名后本守卫静默空转）。"""
    base = load_tokens("signal-ink")
    for var in AVATAR_FILL_VARS:
        assert var in base, f"通道变量 {var} 在 _base/主题解析链上不存在——守卫将空转"
