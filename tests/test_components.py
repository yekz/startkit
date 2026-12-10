# -*- coding: utf-8 -*-
"""组件库（miniprogram/components/s-*）的机器守卫。

对应规则源：docs/design/小程序端/组件库设计-V3.1.md + docs/design/小程序端/视觉规范.md（V3.1）。
铁律：写进文档的约束若无机器守卫，等于不存在（工程纪律手册 §二）。

守卫内容：
  1. 组件完整性：清单内每个组件必须四件套齐全（wxml/wxss/ts/json）
  2. 组件 json 必须声明 "component": true
  3. 颜色白名单：组件 wxss 里的 hex 颜色必须全部来自组件库设计-V3.1 调色板（值源 themes/ 基层）
     （token 化铁律：散落字面色值 = 违规；rgba 透明度变体单独白名单）
  4. TDesign 准入：仅允许清单内的组件引用 tdesign-miniprogram
  5. demo 页注册：app.json pages 含 pages/demo/index
  6. Phase 2 采用率 ratchet：批次表内页面必须实际使用 <s-*>（design/Phase2-迁移批次表.md §四）
  7. 宿主 display 声明：每个组件 index.wxss 必须显式声明 :host display（宿主默认 inline，
     垂直 margin 对 inline 无效 → 页面给宿主加的 mt*/mb* 外部类静默失效；
     内部根为行内级的组件还会让后续内容贴住，故显式声明是布局可预期的前提）

守卫的守卫（test_architecture.py 设计 4 前置）：
  每个扫描型守卫配一条 _catches_violation 用例，喂已知违规样本断言能抓到。
"""
import io
import json
import os
import re
import sys

from _arch_util import ROOT, read_text

COMP_DIR = os.path.join(ROOT, "miniprogram", "components")

# 组件清单唯一事实源 = canon.d/design.yaml → components（收口：删手写清单；
# 分层 tiers 亦在 canon，展平 == list 由 test_tiers_flat_matches_list 守卫）
sys.path.insert(0, os.path.join(ROOT, "tools"))
from canon_schema import load_canon  # noqa: E402


def _canon_components():
    """canon.components.list（SSOT；validate_design 规则④ 与磁盘目录双向一致）。"""
    return load_canon().model_dump()["design"]["components"]["list"]


def _canon_tiers():
    """canon.components.tiers（分层，SSOT）。"""
    return load_canon().model_dump()["design"]["components"].get("tiers", {})

REQUIRED_FILES = ["index.wxml", "index.wxss", "index.ts", "index.json"]

# 调色板白名单（小写 hex，不含 #；值源 themes/_base.wxss 基层 token）。新增色值必须先入代码 token 再进此表。
#  视觉回退：由极光雾感（暖黑/暖玫瑰灰/绯红）回退为红黄主题（品牌红 #BF1932 + 强调黄 #F5DF4D）。
V21_COLORS = {
    # 红黄主题核心色（True Red / Illuminating / Mimosa / 绿 / 错误红）
    "bf1932",  # brand 品牌红 PANTONE 19-1664
    "f5df4d",  # accent 强调黄 PANTONE 13-0647
    "f0c05a",  # warn 临期黄 PANTONE 14-0848
    "22c55e",  # success 成功绿
    "e34d59",  # danger 错误红
    # 中性文字/背景
    "1f2329",  # text 主文字
    "6b7280",  # text-secondary 次要文字
    "9aa4b8",  # text-muted 弱化文字
    "f5f6f8",  # bg-page 页面底
    "ffffff",  # white
    "f2f3f5",  # bg-input 输入框底
    "e5e7eb",  # border 边框
    # warm-aurora 环境色（组件 var() fallback 用，补入；来源视觉规范 V3.1 环境体系）
    "f0efed",  # paper 环境底（--bg-page/--paper）
    "191819",  # ink 主文字（--ink）
    "1a1919",  # chrome 导航/选中/操作黑（V4 红管信息 --chrome）
    "f2ece7",  # N2 霞光信号环境底（--paper）
    "fdf9f3",  # N3 暖雾绯章暖米白环境底（--paper）
    # 品牌色系统（红黄主题）
    "9c1429",  # brand-active 按压加深
    "a01429",  # brandHover 按压加深
    "f9e8eb",  # brand-light 品牌浅底
    "efc5cb",  # brand-disabled
    "def6e7",  # success-light
    "fcf4e1",  # warning-light
    "d1d6df",  # text-disabled
    # 四态语义色（浅底深字 + 同色系描边）
    "8a6a1f",  # review-fg 深琥珀
    "15803d",  # done-fg 深绿
    "7f8f99",  # 进度渐变终点（历史保留）
    # 涨跌（§2.3 红涨绿跌约定）
    "c84b45",  # gain
    "4f8065",  # loss
    # 未读徽标（§2.4）
    "e53935",
    # 四色轮转（分类色）
    "e8eaeb", "ede9ec", "e7ece7", "f0ede5", "f1e1e0",
    # 中性背景
    "f8f6f4", "f3f6f8", "ebe7e4", "eceae8",
    "e6ecf0", "e7ecee",  # 历史值（组件注释引用，保留防误抓）
    # 幽灵按钮描边（§7.14）
    "aab7c0",
    # 次级文字（§3 字阶辅助灰）
    "56616a", "4e5961", "68747d", "68737b", "505b63",
    # 品牌红主题（方案②红白对开，；旧红黄主题值保留防误抓）
    "ef3340",  # brand 品牌红 PANTONE Red 032 C
    "c92b36",  # 深档（小字白字按钮底/按压态/深红强调）
    "a7242d",  # 正文红字（7.16:1 AAA）
    "8e1225",  # 深红夜/新增 token --vermilion-night（= --holiday）
    "ffc2c6",  # 暗底提亮红字 --vermilion-on-dark（6.09:1 AA）
    "fdf1f2",  # 浅红页底 --bg-page/--paper/--vermilion-light
    "fbe7e9",  # 浅红 2 --vermilion-mist/--lavender
    "f6e0e2",  # 浅红 3 --mint
    "f3d6d9",  # 浅红 4/红调边框 --border/--butter/--rose
    "331a1e",  # 红棕主文字 --text/--ink
    "595a5c",  # 次文字加深 --text-secondary/--muted
    #  设计修复新增（深色主题差异覆盖 + danger 实心底）
    "c62828",  # danger-strong 实心 danger 底（白字 5.62:1 PASS，_base 新增）
    "ff8a92",  # signal-strong 深色主题提亮（red-obsidian --signal-strong）
    "116b32",  # done-fg 修复加深（_base：#15803D→#116B32，4.4→5.81 PASS）
    "f47079",  # rose 分类强调（旧值，red-obsidian iOS 化前；iOS 版 --rose #FF375F 见下）
    "ff375f",  # iOS systemPink dark（red-obsidian iOS 夜间模式化 --rose）
    "ff453a",  # iOS systemRed dark（red-obsidian iOS 化 --brand/--signal）
    "ff9f0a",  # iOS systemOrange dark（red-obsidian iOS 化 chart 分类）
    # 调试专用色（非业务色，调试紫边；s-debug-ring 组件自身描边用）
    "8b5cf6",  # debug-ring 调试紫边（仅调试模式渲染，普通用户不可见）
}

# rgba() 中允许的 RGB 三元组（透明度变体，值必须来自上述调色板）
V21_RGB_TRIPLETS = {
    (255, 255, 255),  # white 半透明
    (0, 0, 0),        # mask
    (17, 20, 22),     # mask-dark（black 近似）
    (20, 25, 28),     # 主按钮投影
    (180, 28, 28),    # 徽标投影
    (191, 25, 50),    # 品牌红弱化底/投影（红黄主题）
    (72, 94, 111),    # 卡片投影
    (70, 84, 94),     # sh-card
    (67, 104, 133),   # sh-float
    (65, 82, 94),     # swiper 投影
    (26, 41, 52),     # sh-sheet
    (20, 28, 34),     # sh-dark
    (60, 78, 92),     # 模块卡图标投影
    (129, 148, 163),  # inset 描边
    (151, 174, 191),  # 输入框描边
    (201, 218, 230),  # rule-note 描边
    (203, 215, 223),  # radial 高光
    (44, 55, 62),   # sh-inset / illustrated-avatar 内描边（§7.8）
    (239, 51, 64),  # 历史保留（红黄主题不再使用，防误抓）
    (255, 190, 190),  # brand 按钮高光（红黄主题）
    (156, 20, 41),  # brand 按钮投影（红黄主题）
    (227, 77, 89),  # danger 弱化底（红黄主题 #e34d59）
    (74, 105, 128),  # filter-pill 投影（参考稿 comp-demo §筛选胶囊）
    (130, 150, 165),  # filter-pill active 渐变高光（参考稿 comp-demo §筛选胶囊）
    # 品牌红主题（方案②红白对开；(239,51,64)/(191,25,50) 已在表内勿重复）
    (201, 43, 54),   # 深档 #c92b36 投影/渐变终点
    (167, 36, 45),   # 正文红 #a7242d btn-brand 投影
    (255, 194, 198), # 暗底提亮 #ffc2c6 弱化底
    (253, 241, 242), # 浅红页底 #fdf1f2 半透明
    (251, 231, 233), # 浅红 2 #fbe7e9 半透明
    (243, 214, 217), # 浅红边框 #f3d6d9 半透明
    (246, 224, 226), # 浅红 3 #f6e0e2 半透明
    (51, 26, 30),    # 红棕主文字 #331a1e 按压缩影
    # D 暖霞雾感（主题系统：阴影 fallback 暖灰化）
    (94, 88, 84),    # D 暖灰 sh-card（fallback）
    (125, 15, 34),   # s-ai-fab 字「问」发光投影（液态球 AI 入口，深红 #7d0f22）
    (104, 94, 88),   # D 暖灰 sh-float（fallback）
    #  设计修复新增（深色主题差异覆盖 rgba 变体）
    (198, 40, 40),   # danger-strong #c62828（半透明弱底）
    (255, 138, 146), # signal-strong 提亮 #ff8a92（半透明）
    (255, 55, 95),   # iOS systemPink #ff375f（rgba 变体）
    (255, 69, 58),   # iOS systemRed #ff453a（rgba 变体）
    (255, 159, 10),  # iOS systemOrange #ff9f0a（rgba 变体）
    (26, 25, 25),    # chrome 黑 #1a1919 rgba 变体（s-upload 去 tdesign 后遮罩，2026-08-22 补录）
}

# 允许引用 tdesign-miniprogram 的组件（组件库设计-V3.1.md TDesign 策略）
# s-qr-box 经 tdesign-miniprogram/qrcode 客户端渲染真实二维码（上游 8687933 收口），须纳入白名单
TDESIGN_ALLOWED = {"s-icon", "s-picker", "s-upload", "s-qr-box"}

HEX_RE = re.compile(r"#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b")
RGBA_RE = re.compile(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)")


def _component_dirs(root=None):
    """返回 {组件名: 组件绝对路径}，只认 s- 前缀目录。"""
    base = root or COMP_DIR
    out = {}
    if not os.path.isdir(base):
        return out
    for name in sorted(os.listdir(base)):
        p = os.path.join(base, name)
        if os.path.isdir(p) and name.startswith("s-"):
            out[name] = p
    return out


def _all_component_dirs(root=None):
    """返回 {组件名: 组件绝对路径}，覆盖 components 下全部含 index.wxss 的目录。

    与 _component_dirs（只认 s- 前缀 = canon 设计系统清单）区分：宿主 display 约束
    适用于全部组件，含 schema-form / form-mount-panel / form-submission-view 等业务组件。
    """
    base = root or COMP_DIR
    out = {}
    if not os.path.isdir(base):
        return out
    for name in sorted(os.listdir(base)):
        p = os.path.join(base, name)
        if os.path.isdir(p) and os.path.isfile(os.path.join(p, "index.wxss")):
            out[name] = p
    return out


# 宿主 display 合法取值：宿主即布局盒，块级容器用 block，行内语义组件用 inline 系
HOST_DISPLAY_ALLOWED = {"block", "inline", "inline-block", "inline-flex", "flex", "grid", "inline-grid"}
HOST_RULE_RE = re.compile(r":host[^{}]*\{([^{}]*)\}", re.S)


def _host_display_of(wxss):
    """返回组件 wxss 内 :host 规则声明的 display 值列表（无 :host 规则或无 display 则空）。"""
    out = []
    for body in HOST_RULE_RE.findall(wxss):
        for m in re.finditer(r"display\s*:\s*([a-z-]+)", body):
            out.append(m.group(1))
    return out


def _components_without_host_display(root=None):
    """返回未显式声明 :host display 的组件名（有 :host 块但块内无 display 同判缺失）。"""
    missing = []
    for name, p in _all_component_dirs(root).items():
        if not _host_display_of(read_text(os.path.join(p, "index.wxss"))):
            missing.append(name)
    return missing


def _components_with_invalid_host_display(root=None):
    """返回 :host display 取值越界的 (组件名, 取值) 列表。"""
    bad = []
    for name, p in _all_component_dirs(root).items():
        for v in _host_display_of(read_text(os.path.join(p, "index.wxss"))):
            if v not in HOST_DISPLAY_ALLOWED:
                bad.append((name, v))
    return bad


def _hex_ok(short_or_full):
    """3 位 hex 展开成 6 位后比对白名单。"""
    h = short_or_full.lower()
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return h in V21_COLORS


# 组件目录移交：架构守卫 ABSPATH 的全仓扫描面豁免了
# miniprogram/components（见 tests/_arch_util.py COMPONENTS_RELPATH 注释），
# 组件目录的「硬编码绝对路径」合规由本文件专职守卫（组件四件套：wxml/wxss/ts/json）。
# 规则源：docs/system/工程纪律手册.md §三（与架构守卫同正则口径，防双实现漂移）。
COMPONENT_ABS_EXTS = (".ts", ".json", ".wxml", ".wxss")
# 与 test_architecture.ABSPATH_PATTERNS 同一口径；此处 import 复用防双实现漂移：
try:  # 复用架构守卫的正则常数（单一来源：防 M3 多实现）
    from test_architecture import ABSPATH_PATTERNS as _ARCH_ABSPATH_PATTERNS
    _COMP_ABS_PATTERNS = _ARCH_ABSPATH_PATTERNS
except Exception:  # 架构守卫文件不可用时兜底（同一口径，显式列出）
    _COMP_ABS_PATTERNS = (
        ("Windows 盘符绝对路径", r"(?<![A-Za-z])[A-Za-z]:[\\/]"),
        ("UNIX 绝对路径", r"(?<![A-Za-z0-9_./])(?:/Users/|/home/|/root/|/mnt/|/opt/|/srv/|/var/|/etc/|/tmp/|/usr/)"),
    )


def _component_abs_offenders(root=None):
    """扫描组件目录四件套中的硬编码绝对路径，返回 {相对路径: {规则: 违规行}}。"""
    bad = {}
    for name, p in _component_dirs(root).items():
        for fn in REQUIRED_FILES:
            fp = os.path.join(p, fn)
            if not os.path.isfile(fp):
                continue
            src = read_text(fp)
            for lineno, line in enumerate(src.splitlines(), 1):
                if line.lstrip().startswith("#!"):
                    continue
                for label, pat in _COMP_ABS_PATTERNS:
                    if re.search(pat, line):
                        bad.setdefault(f"{name}/{fn}", []).append(f"{line.strip()}（第{lineno}行）")
                        break
    return bad


def test_component_abs_paths_ratchet():
    """组件目录硬编码绝对路径基线 0（工程纪律手册 §三）：命中即违规。"""
    offenders = _component_abs_offenders()
    assert not offenders, f"组件目录发现硬编码绝对路径（一律改相对路径）: {offenders}"


def test_component_abs_guard_catches_violation():
    """守卫的守卫：组件 wxss/ts 喂入盘符绝对路径，必须能抓到（防空壳）。"""
    import shutil
    d = _guard_tmpdir("comp-abspath")
    try:
        comp = os.path.join(d, "s-fake")
        os.makedirs(comp)
        for fn, content in [
            ("index.wxss", '.bg { background-image: url("C:\\Users\\a\\bg.png"); }'),
            ("index.ts", "const p = '/home/user/x.json';"),
            ("index.wxml", '<image src="D:\\x\\y.png" />'),
        ]:
            with io.open(os.path.join(comp, fn), "w", encoding="utf-8") as f:
                f.write(content)
        bad = _component_abs_offenders(d)
        assert bad, "组件 ABSPATH 守卫空壳：违规样本没抓到"
        # 合法相对路径引用（image 相对 src）不得误报
        with io.open(os.path.join(comp, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<image src="/images/a.png" />')
        bad2 = _component_abs_offenders(d)
        assert "s-fake/index.wxml" not in bad2, "组件 ABSPATH 守卫误报相对路径 —— 守卫过宽"
    finally:
        shutil.rmtree(d, ignore_errors=True)

def test_all_expected_components_exist():
    """清单内组件必须全部存在（清单 = canon.components.list）。"""
    dirs = _component_dirs()
    missing = [c for c in _canon_components() if c not in dirs]
    assert not missing, f"组件缺失: {missing}"


def test_all_components_have_four_files():
    """每个组件四件套齐全（wxml/wxss/ts/json）。"""
    problems = []
    for name, p in _component_dirs().items():
        for fn in REQUIRED_FILES:
            if not os.path.isfile(os.path.join(p, fn)):
                problems.append(f"{name}/{fn}")
    assert not problems, f"组件文件缺失: {problems}"


def test_no_unlisted_components():
    """不允许 canon 清单外的野组件混入（防止绕过「先 canon 登记再建组件」流程）。"""
    dirs = _component_dirs()
    extra = [c for c in dirs if c not in _canon_components()]
    assert not extra, f"清单外组件: {extra}（先登记 canon.d/design.yaml → components 再建组件）"


def test_categories_flat_matches_list():
    """canon.components.categories 展平必须 == list（集合+数量一致，防分类与主清单双源漂移）。"""
    comps = load_canon().model_dump()["design"]["components"]
    flat = [c for names in comps.get("categories", {}).values() for c in names]
    lst = comps["list"]
    assert set(flat) == set(lst) and len(flat) == len(lst), (
        f"categories 展平 ≠ list: only_categories={sorted(set(flat) - set(lst))}, "
        f"only_list={sorted(set(lst) - set(flat))}"
    )


def test_specs_keys_match_list():
    """canon.components.specs 键集必须 == list（§二 明细表已整节生成，specs 是唯一数据源）。"""
    comps = load_canon().model_dump()["design"]["components"]
    spec_keys = set(comps.get("specs", {}).keys())
    lst = set(comps["list"])
    assert spec_keys == lst, (
        f"specs 键集 ≠ list: only_specs={sorted(spec_keys - lst)}, "
        f"only_list={sorted(lst - spec_keys)}"
    )


def test_component_json_declarations():
    """每个组件 json 必须声明 component:true。"""
    problems = []
    for name, p in _component_dirs().items():
        jf = os.path.join(p, "index.json")
        if not os.path.isfile(jf):
            continue
        try:
            data = json.loads(read_text(jf))
        except ValueError:
            problems.append(f"{name}: json 解析失败")
            continue
        if data.get("component") is not True:
            problems.append(f"{name}: 缺 component:true")
    assert not problems, f"组件 json 声明问题: {problems}"


def test_component_host_display_declared():
    """组件宿主必须显式声明 display（宿主默认 inline，垂直 margin 无效 → 外部 mt*/mb* 静默失效）。"""
    missing = _components_without_host_display()
    assert not missing, (
        f"组件未显式声明 :host display: {missing}"
        "（块级容器用 display:block；行内语义组件用 display:inline）"
    )


def test_component_host_display_whitelisted():
    """:host display 取值必须落在布局盒白名单内。"""
    bad = _components_with_invalid_host_display()
    assert not bad, f":host display 取值越界: {bad}（白名单 {sorted(HOST_DISPLAY_ALLOWED)}）"


def test_host_display_guard_catches_violation():
    """守卫的守卫：无 :host / :host 无 display / 取值越界三类样本必须都能抓到。"""
    import shutil
    d = _guard_tmpdir("host-display")
    try:
        for name, content in [
            ("s-no-host", ".x { color: var(--ink); }"),
            ("s-host-no-display", ":host { position: relative; }"),
        ]:
            comp = os.path.join(d, name)
            os.makedirs(comp)
            with io.open(os.path.join(comp, "index.wxss"), "w", encoding="utf-8") as f:
                f.write(content)
        missing = _components_without_host_display(d)
        assert sorted(missing) == ["s-host-no-display", "s-no-host"], f"守卫空壳: {missing}"

        comp = os.path.join(d, "s-ok")
        os.makedirs(comp)
        with io.open(os.path.join(comp, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(":host {\n  position: relative;\n  display: block;\n}")
        assert "s-ok" not in _components_without_host_display(d), "守卫误报已声明宿主 display 的组件"

        comp = os.path.join(d, "s-bad-value")
        os.makedirs(comp)
        with io.open(os.path.join(comp, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(":host { display: inline-table; }")
        assert ("s-bad-value", "inline-table") in _components_with_invalid_host_display(d), \
            "守卫空壳：越界 display 取值没抓到"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ----------------------------------------------------------------------
# 2. 颜色白名单（token 化铁律）
# ----------------------------------------------------------------------

def _scan_component_colors(root=None):
    """返回 (hex违规列表, rgba违规列表)。"""
    hex_bad, rgba_bad = [], []
    for name, p in _component_dirs(root).items():
        wxss = read_text(os.path.join(p, "index.wxss"))
        for m in HEX_RE.finditer(wxss):
            if not _hex_ok(m.group(1)):
                hex_bad.append(f"{name}: #{m.group(1)}")
        for m in RGBA_RE.finditer(wxss):
            triplet = (int(m.group(1)), int(m.group(2)), int(m.group(3)))
            if triplet not in V21_RGB_TRIPLETS:
                rgba_bad.append(f"{name}: rgb{triplet}")
    return hex_bad, rgba_bad


def test_component_colors_whitelisted():
    """组件 wxss 中所有颜色必须来自调色板白名单（值源 themes 基层 token）。"""
    hex_bad, rgba_bad = _scan_component_colors()
    assert not hex_bad, f"调色板白名单外色值（先入 token 再用）: {hex_bad}"
    assert not rgba_bad, f"调色板白名单外 RGB 三元组: {rgba_bad}"



def _guard_tmpdir(tag):
    """守卫的守卫样本目录：放工作区 scripts/tmp（gitignore），不依赖系统 temp。

    pytest tmp_path 的 basetemp 在 DSH 沙箱 workspace-write 策略下可能被拒
    （PermissionError），守卫自身必须 hermetic。

    2026-08-16：外部宿主 PYTHONPATH 注入 sitecustomize 会 patch 掉
    shutil.rmtree/os.remove 等删除 API（安全删除，fail-closed），win32 沙箱下
    回收站不可用 → rmtree 无条件抛错且 ignore_errors 被吞 → 旧目录残留且无法
    清理，同一路径下一次运行会在子目录 os.makedirs 上抛 FileExistsError。
    故每次使用唯一 UUID 子目录（旧残留为无害垃圾，gitignore 覆盖），
    从源头杜绝跨次冲突——依赖删除保证干净在本环境是错觉，必须不依赖清理。
    """
    import shutil, uuid
    d = os.path.join(ROOT, "scripts", "tmp", "guard-tests", tag + "-" + uuid.uuid4().hex[:8])
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d, exist_ok=True)
    return d


def test_color_guard_catches_violation():
    """守卫的守卫：喂一个白名单外色值，必须能抓到。"""
    import shutil
    d = _guard_tmpdir("color")
    try:
        comp = os.path.join(d, "s-fake")
        os.makedirs(comp)
        with io.open(os.path.join(comp, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".x { color: #ff00ff; background: rgba(1,2,3,.5); }")
        hex_bad, rgba_bad = _scan_component_colors(d)
        assert hex_bad, "守卫空壳：白名单外 hex 没抓到"
        assert rgba_bad, "守卫空壳：白名单外 rgb 没抓到"
    finally:
        shutil.rmtree(d, ignore_errors=True)



# ----------------------------------------------------------------------
# 3. TDesign 准入
# ----------------------------------------------------------------------

def test_tdesign_only_in_allowed_components():
    """只有清单内组件可引用 tdesign-miniprogram（防 TDesign 蔓延）。"""
    offenders = []
    for name, p in _component_dirs().items():
        jf = os.path.join(p, "index.json")
        if not os.path.isfile(jf):
            continue
        if "tdesign-miniprogram" in read_text(jf) and name not in TDESIGN_ALLOWED:
            offenders.append(name)
    assert not offenders, f"TDesign 蔓延到未授权组件: {offenders}"


def test_tdesign_guard_catches_violation():
    """守卫的守卫：未授权组件引用 tdesign 必须被抓。"""
    import shutil
    d = _guard_tmpdir("tdesign")
    try:
        comp = os.path.join(d, "s-rogue")
        os.makedirs(comp)
        with io.open(os.path.join(comp, "index.json"), "w", encoding="utf-8") as f:
            f.write('{"component": true, "usingComponents": {"t-x": "tdesign-miniprogram/x/x"}}')
        offenders = []
        for name, p in _component_dirs(d).items():
            jf = os.path.join(p, "index.json")
            if "tdesign-miniprogram" in read_text(jf) and name not in TDESIGN_ALLOWED:
                offenders.append(name)
        assert offenders == ["s-rogue"], "守卫空壳：TDesign 蔓延没抓到"
    finally:
        shutil.rmtree(d, ignore_errors=True)



# ----------------------------------------------------------------------
# 4. demo 页注册
# ----------------------------------------------------------------------

def test_demo_page_registered():
    """pages/demo/index 必须注册进 app.json（组件库可演示证据，主包或分包均可）。"""
    app_json = json.loads(
        read_text(os.path.join(ROOT, "miniprogram", "app.json"))
    )
    all_pages = list(app_json.get("pages", []))
    for sp in app_json.get("subpackages", []) or []:
        root = sp.get("root", "").rstrip("/")
        for p in sp.get("pages", []):
            all_pages.append(f"{root}/{p}" if root else p)
    assert "pages/demo/index" in all_pages, \
        f"demo 页未注册进 app.json（主包+分包共 {len(all_pages)} 页）"


def test_demo_page_files_exist():
    demo = os.path.join(ROOT, "miniprogram", "pages", "demo")
    missing = [fn for fn in REQUIRED_FILES if not os.path.isfile(os.path.join(demo, fn))]
    assert not missing, f"demo 页文件缺失: {missing}"


# ----------------------------------------------------------------------
# 5. Phase 2 采用率 ratchet（design/Phase2-迁移批次表.md §四）
# ----------------------------------------------------------------------

# 已迁入 s-* 组件的页面（批次表 §二）。只增不退：
# 凡列入本清单的页面，wxml 必须始终含至少一个 <s-*> 组件，防迁移半途手写回潮。
PHASE2_ADOPTED_PAGES = [
    "pages/workbench/workbench",
    "pages/mine/mine",
    "pages/login/login",
    "pages/approval/index",
    #  补全：批次 3-4 实际已迁页面（ratchet 守护防回潮）
    "pages/task-detail/index",
    "pages/task/index/index",
    #  补全：全量扫描发现的批次外已迁页面（防回潮守卫）
    "pages/qa/qa",
]

S_COMPONENT_RE = re.compile(r"<s-[a-z0-9-]+")


def _adopted_pages_missing(root=None, pages=None):
    """返回已入批次表但 wxml 不含 <s-*> 组件的页面列表。"""
    base = os.path.join(root or ROOT, "miniprogram")
    missing = []
    for page in (pages if pages is not None else PHASE2_ADOPTED_PAGES):
        wxml = os.path.join(base, *page.split("/")) + ".wxml"
        if not os.path.isfile(wxml) or not S_COMPONENT_RE.search(read_text(wxml)):
            missing.append(page)
    return missing


def test_phase2_adoption_ratchet():
    """采用率 ratchet：批次表内页面必须实际使用 s-* 组件（防手写回潮）。"""
    missing = _adopted_pages_missing()
    assert not missing, (
        f"Phase 2 采用率回潮：以下页面在批次表内但未使用 <s-*>: {missing} "
        "（合法回退须先从批次表与本清单移除该页并在提交说明理由）"
    )


def test_phase2_adoption_guard_catches_backslide():
    """守卫的守卫：伪造已迁页面却无 <s-*>，必须被抓。"""
    import shutil
    d = _guard_tmpdir("phase2-adopt")
    try:
        page_dir = os.path.join(d, "miniprogram", "pages", "workbench")
        os.makedirs(page_dir)
        with io.open(os.path.join(page_dir, "workbench.wxml"), "w", encoding="utf-8") as f:
            f.write('<view class="card">纯手写回潮</view>')
        missing = _adopted_pages_missing(d, ["pages/workbench/workbench"])
        assert missing == ["pages/workbench/workbench"], "守卫空壳：采用率回潮没抓到"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ======================================================================
# 弹层表层可见性守卫（建）
#   ① 选项视觉底 ≠ 弹层底：s-action-sheet 选项曾与 s-sheet 同取 --bg-surface → 白压白不可见
#   ② 圆角与滚动分体：滚动容器自带 border-radius 在 iOS 内核被方形化（弹层内容超长可滚时才复现）
#   ③ 表单挂载面板三态：resolve 跑完前只出骨架，空态不得提前出现（弹层内容连换 + 高度连跳 = 闪烁）
# 守卫的守卫：三条各配违规样本用例（前置设计见 test_architecture.py 设计 4）。
# ======================================================================
from validate_dialog_style import parse_blocks, parse_prop  # noqa: E402


def _comp_wxss_rules(comp: str, comp_dir=None):
    """组件 index.wxss → {选择器: 规则体}。"""
    base = comp_dir or COMP_DIR
    return {
        sel.strip(): body
        for sel, body in parse_blocks(read_text(os.path.join(base, comp, "index.wxss")))
    }


def _action_sheet_item_visible_problems(comp_dir=None):
    """①：选项视觉底（项底，缺则取组底）须与弹层底可区分，且选项组保留分隔线分列。"""
    sheet_bg = parse_prop(_comp_wxss_rules("s-sheet", comp_dir).get(".s-sheet", ""), "background")
    rules = _comp_wxss_rules("s-action-sheet", comp_dir)
    group, item = rules.get(".s-action-sheet-group", ""), rules.get(".s-action-sheet-item", "")
    problems = []
    if not sheet_bg:
        problems.append("s-sheet 未声明 .s-sheet 底色，判据失效")
    effective = parse_prop(item, "background") or parse_prop(group, "background")
    if not effective:
        problems.append("选项组底与选项底皆缺 → 选项与弹层底无任何区分载体")
    elif effective == sheet_bg:
        problems.append(f"选项视觉底与弹层底同为 '{effective}' → 白压白不可见")
    if "border-bottom" not in item:
        problems.append("选项缺 border-bottom 分隔线（设计稿口径：组内分隔线分列）")
    return problems


def _sheet_radius_scroll_problems(comp_dir=None):
    """②：圆角归非滚动外壳、滚动归内层，禁同一选择器既滚动又圆角。"""
    rules = _comp_wxss_rules("s-sheet", comp_dir)
    shell = rules.get(".s-sheet", "")
    problems = []
    for sel, body in rules.items():
        if re.search(r"overflow(-[xy])?:\s*(auto|scroll)", body) and "border-radius" in body:
            problems.append(f"{sel} 同时承载滚动与 border-radius → iOS 内核滚动时圆角被方形化")
    if "border-radius" not in shell:
        problems.append(".s-sheet 外壳未声明 border-radius")
    if not re.search(r"overflow:\s*hidden", shell):
        problems.append(".s-sheet 外壳未声明 overflow: hidden（滚动层方角会露出）")
    wxml = read_text(os.path.join(comp_dir or COMP_DIR, "s-sheet", "index.wxml"))
    if "s-sheet-body" not in wxml:
        problems.append("s-sheet wxml 缺 .s-sheet-body 滚动层（圆角与滚动未分体）")
    return problems


def _form_mount_panel_tristate_problems(comp_dir=None):
    """③：resolve 跑完前只出骨架；空态须由 resolved 把关；分支顺序 = 骨架 → 表单 → 空态。"""
    base = os.path.join(comp_dir or COMP_DIR, "form-mount-panel")
    ts, wxml = read_text(os.path.join(base, "index.ts")), read_text(os.path.join(base, "index.wxml"))
    problems = []
    if not re.search(r"loading:\s*true", ts):
        problems.append("data.loading 初值非 true → 挂载首帧会先渲染空态")
    if not re.search(r"resolved:\s*false", ts):
        problems.append("缺 resolved 初值 false → 空态无可比较状态")
    if len(re.findall(r"resolved:\s*true", ts)) < 3:
        problems.append("resolved:true 出口不足 3 处（提前返回 / 成功 / 异常）")
    if "s-skeleton" not in wxml:
        problems.append("缺骨架分支 → resolve 期间无占位，弹层高度会跳")
    empty = re.search(r'wx:elif="\{\{([^}]*)\}\}"\s*class="form-mount-panel-empty"', wxml)
    if not empty:
        problems.append("未定位到空态节点，守卫判据失效")
    elif "resolved" not in empty.group(1):
        problems.append(f"空态分支未由 resolved 把关：{empty.group(1)}")
    order = [
        wxml.find("s-skeleton"),
        wxml.find('class="form-mount-panel-slot"'),
        wxml.find("form-mount-panel-empty"),
    ]
    if not (order[0] >= 0 and order[1] > order[0] and order[2] > order[1]):
        problems.append(f"分支顺序应为 骨架 → 表单 → 空态，实为 {order}")
    return problems


def test_action_sheet_option_visible_on_sheet():
    """① 选项视觉底须区别于弹层底（禁白压白），且选项组保留分隔线分列。"""
    problems = _action_sheet_item_visible_problems()
    assert not problems, "s-action-sheet 选项可见性守卫命中：\n  " + "\n  ".join(problems)


def test_action_sheet_option_guard_catches_violation():
    """守卫的守卫：项底与弹层底同 token（白压白），必须抓到。"""
    import shutil
    d = _guard_tmpdir("sheet-item-visibility")
    try:
        for comp, wxss in [
            ("s-sheet", ".s-sheet {\n  background: var(--bg-surface);\n  overflow: hidden;\n}\n"),
            ("s-action-sheet", ".s-action-sheet-group {\n  background: var(--bg-surface);\n}\n"
                              ".s-action-sheet-item {\n  background: var(--bg-surface);\n  border-bottom: 1px solid var(--line);\n}\n"),
        ]:
            os.makedirs(os.path.join(d, comp))
            with io.open(os.path.join(d, comp, "index.wxss"), "w", encoding="utf-8") as f:
                f.write(wxss)
        assert _action_sheet_item_visible_problems(d), "守卫空壳：白压白没抓到"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_sheet_radius_and_scroll_on_separate_layers():
    """② s-sheet 圆角（非滚动外壳）与滚动（内层）必须分体。"""
    problems = _sheet_radius_scroll_problems()
    assert not problems, "s-sheet 圆角/滚动分层守卫命中：\n  " + "\n  ".join(problems)


def test_sheet_radius_guard_catches_violation():
    """守卫的守卫：滚动选择器上挂 border-radius 必须抓到。"""
    import shutil
    d = _guard_tmpdir("sheet-radius-scroll")
    try:
        os.makedirs(os.path.join(d, "s-sheet"))
        with io.open(os.path.join(d, "s-sheet", "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".s-sheet {\n  max-height: 85vh;\n  overflow-y: auto;\n"
                    "  border-radius: var(--radius-lg) var(--radius-lg) 0 0;\n}\n")
        with io.open(os.path.join(d, "s-sheet", "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<view class="s-sheet"></view>')
        assert _sheet_radius_scroll_problems(d), "守卫空壳：滚动层挂圆角没抓到"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_form_mount_panel_no_empty_state_before_resolve():
    """③ form-mount-panel 不得在 resolve 前渲染空态，骨架须先占位。"""
    problems = _form_mount_panel_tristate_problems()
    assert not problems, "form-mount-panel 三态守卫命中：\n  " + "\n  ".join(problems)


def test_form_mount_panel_tristate_guard_catches_violation():
    """守卫的守卫：空态脱离 resolved 把关 + 缺骨架，必须抓到。"""
    import shutil
    d = _guard_tmpdir("form-mount-tristate")
    try:
        base = os.path.join(d, "form-mount-panel")
        os.makedirs(base)
        with io.open(os.path.join(base, "index.ts"), "w", encoding="utf-8") as f:
            f.write("data: {\n  loading: false,\n  slotForms: [],\n},\n")
        with io.open(os.path.join(base, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<view wx:if="{{loading}}">加载表单中…</view>\n'
                    '<view wx:elif="{{slotForms.length > 0}}" class="form-mount-panel-slot"></view>\n'
                    '<view wx:elif="{{!readonly && !card}}" class="form-mount-panel-empty">未挂载任何表单</view>\n')
        problems = _form_mount_panel_tristate_problems(d)
        assert len(problems) >= 3, f"守卫空壳：三态违规样本没抓全，仅命中 {problems}"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ======================================================================
# 弹层入场动效 + 异步内容高度守卫（建）
#   ④ 内容可见性不得挂 JS 状态位：s-modal 的遮罩与内容可见只由 visible 决定，
#      opacity:0 只允许出现在 :not(.s-modal-show) 退场态，不得常驻、更不得落在
#      .s-modal-content 上（祖先 opacity<1 会建 backdrop root，把面板玻璃打回白块）；
#      入场只能用 animation——节点新建无「变化前值」，transition 永远不播。
#   ⑤ 异步内容高度禁预估：s-sheet 冻结「实测」骨架高、就位后过渡到「实测」自然高
#      （骨架行数与真实表单高度无关，任何预估都错）。
#   ⑥ 就绪闸须贯通到页面：内嵌 form-mount-panel 的 s-sheet 必须传 contentReady，
#      且底部提交按钮由加载标志条件渲染（否则按钮先撑高弹层、表单到位后再缩回 = 闪烁）。
# 守卫的守卫：三条各配违规样本用例。
# ======================================================================


def _modal_content_visibility_problems(comp_dir=None):
    """④：s-modal 遮罩/内容的可见性只由 visible 决定，禁任何 JS 状态位把关。

    2026-09-14 玻璃化后判据演进：面板玻璃（s-sheet / s-dialog）是 .s-modal-content 的后代，
    祖先链上任何 opacity<1 都会建立 backdrop root，后代的 backdrop-filter 只能采样该 root 内部
    （iOS 上等于不模糊，玻璃退化为白块）。故入场动画挂 `.s-modal-show` 后代选择器，
    opacity:0 只允许出现在 `:not(.s-modal-show)` 退场态且不得落在 .s-modal-content 上
    （退场切 opacity，玻璃会先「返白」再消失）。"""
    rules = _comp_wxss_rules("s-modal", comp_dir)
    content_rules = {s: b for s, b in rules.items() if ".s-modal-content" in s}
    wxml = read_text(os.path.join(comp_dir or COMP_DIR, "s-modal", "index.wxml"))
    problems = []
    if not content_rules:
        problems.append(".s-modal-content 规则缺失，守卫判据失效")
    if not any(".s-modal-scrim" in s for s in rules):
        problems.append(".s-modal-scrim 规则缺失，守卫判据失效")
    for sel, body in sorted(content_rules.items()):
        if re.search(r"opacity\s*:\s*0(?!\.)", body):
            problems.append(f"{sel} 给 .s-modal-content 设 opacity:0 → 内容可见性被状态位把持（且建 backdrop root 打碎面板玻璃）")
    if not any("animation" in b for b in content_rules.values()):
        problems.append(".s-modal-content 缺入场 animation（新节点不触发 transition，入场播不出来）")
    if re.search(r"opacity\s*:\s*0(?!\.)", rules.get(".s-modal-scrim", "")):
        problems.append(".s-modal-scrim 基规则常驻 opacity:0 → 遮罩可见性没有纯类兜底")
    for sel, body in sorted(rules.items()):
        if re.search(r"opacity\s*:\s*0(?!\.)", body) and ":not(.s-modal-show)" not in sel:
            problems.append(f"{sel} 以 opacity:0 隐藏但未挂 :not(.s-modal-show) → 可见性未由纯类兜底")
    node = re.search(r'class="(s-modal-content[^"]*)"', wxml)
    if not node:
        problems.append("未定位到 .s-modal-content 节点，守卫判据失效")
    else:
        conds = set()
        for expr in re.findall(r"\{\{(.*?)\}\}", node.group(1), re.S):
            conds |= set(re.findall(r"[A-Za-z_$][\w$]*", re.sub(r"'[^']*'", "", expr)))
        extra = sorted(conds - {"padded"})
        if extra:
            problems.append(f"内容节点条件类引用状态位 {extra} → 内容可见性被 JS 状态把持")
    if "s-modal-content--in" in wxml or "s-modal-content--in" in "".join(rules.values()):
        problems.append("存在 s-modal-content--in 状态类 → 内容可见性由状态位把关")
    return problems


def _sheet_content_ready_problems(comp_dir=None):
    """⑤：s-sheet 异步内容高度必须实测，且 contentReady 缺省放行同步弹层。"""
    base = os.path.join(comp_dir or COMP_DIR, "s-sheet")
    ts, wxml = read_text(os.path.join(base, "index.ts")), read_text(os.path.join(base, "index.wxml"))
    problems = []
    if not re.search(r"contentReady:\s*\{\s*type:\s*Boolean,\s*value:\s*true", ts):
        problems.append("contentReady 缺省非 true → 同步内容弹层被拖进冻结路径")
    if "createSelectorQuery" not in ts:
        problems.append("未实测内容高度（无 createSelectorQuery）→ 高度只能靠预估")
    if "transition" not in ts:
        problems.append("就位后未声明 height 过渡 → 高度直接跳变")
    if not re.search(r'class="s-sheet[^"]*"[^>]*style="\{\{shellStyle\}\}"', wxml):
        problems.append("shellStyle 未绑定到 .s-sheet 外壳行内样式 → 冻结高/过渡不生效")
    return problems


def _sheet_page_gate_problems(pages_root=None):
    """⑥：内嵌挂载表单的 s-sheet 必须传 contentReady，且提交按钮由加载标志条件渲染。"""
    root = pages_root or os.path.join(ROOT, "miniprogram", "pages")
    problems = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d != "node_modules"]
        for fn in sorted(filenames):
            if not fn.endswith(".wxml"):
                continue
            path = os.path.join(dirpath, fn)
            src = read_text(path)
            if "<form-mount-panel" not in src or "<s-sheet" not in src:
                continue
            rel = os.path.relpath(path, ROOT)
            sheet = re.search(r"<s-sheet\b[^>]*>", src)
            if not sheet or "contentReady=" not in sheet.group(0):
                problems.append(f"{rel}：内嵌挂载表单的 s-sheet 未传 contentReady → 加载中高度无法冻结")
            btn = re.search(r'<s-button\b[^>]*wx:if="\{\{!\s*(\w*[Ll]oading\w*)\s*\}\}"', src)
            if not btn:
                problems.append(f"{rel}：提交按钮未由加载标志条件渲染 → 按钮先撑高弹层再缩回")
                continue
            ts_path = path[:-len(".wxml")] + ".ts"
            if os.path.isfile(ts_path) and btn.group(1) not in read_text(ts_path):
                problems.append(f"{rel}：按钮闸 {btn.group(1)} 未在页面 ts 中声明（疑似改名漂移）")
    return problems


def test_modal_content_visibility_not_gated_by_state():
    """④ 弹层遮罩/内容的可见性不得由 JS 状态位控制。"""
    problems = _modal_content_visibility_problems()
    assert not problems, "s-modal 内容可见性守卫命中：\n  " + "\n  ".join(problems)


def test_modal_content_visibility_guard_catches_violation():
    """守卫的守卫：遮罩常驻 opacity:0 + 内容层挂常驻 opacity:0 + 条件类引用状态位，必须抓到。"""
    import shutil
    d = _guard_tmpdir("modal-content-visibility")
    try:
        base = os.path.join(d, "s-modal")
        os.makedirs(base)
        with io.open(os.path.join(base, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".s-modal-scrim {\n  opacity: 0;\n}\n"
                    ".s-modal-show .s-modal-scrim {\n  opacity: 1;\n  animation: fade var(--dur-fast);\n}\n"
                    ".s-modal-content {\n  opacity: 0;\n  transition: opacity var(--dur-fast);\n}\n")
        with io.open(os.path.join(base, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<view class="s-modal {{visible ? \'s-modal-show\' : \'\'}}">\n'
                    '  <view class="s-modal-content {{shown ? \'s-modal-content--in\' : \'\'}}"></view>\n'
                    "</view>\n")
        problems = _modal_content_visibility_problems(d)
        assert len(problems) >= 4, f"守卫空壳：内容可见性违规样本没抓全，仅命中 {problems}"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_sheet_async_height_measured_not_guessed():
    """⑤ s-sheet 异步内容高度必须实测 + 就位高度过渡，contentReady 缺省放行。"""
    problems = _sheet_content_ready_problems()
    assert not problems, "s-sheet 高度伸缩守卫命中：\n  " + "\n  ".join(problems)


def test_sheet_async_height_guard_catches_violation():
    """守卫的守卫：缺实测、缺过渡、shellStyle 未绑定，必须抓到。"""
    import shutil
    d = _guard_tmpdir("sheet-height")
    try:
        base = os.path.join(d, "s-sheet")
        os.makedirs(base)
        with io.open(os.path.join(base, "index.ts"), "w", encoding="utf-8") as f:
            f.write("properties: {\n  contentReady: { type: Boolean, value: false },\n},\n")
        with io.open(os.path.join(base, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<view class="s-sheet"></view>')
        problems = _sheet_content_ready_problems(d)
        assert len(problems) >= 4, f"守卫空壳：高度伸缩违规样本没抓全，仅命中 {problems}"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_sheet_embedded_form_panel_has_ready_gate():
    """⑥ 内嵌挂载表单的弹层须贯通 contentReady 且在加载中不出提交按钮。"""
    problems = _sheet_page_gate_problems()
    assert not problems, "弹层就绪闸守卫命中：\n  " + "\n  ".join(problems)


def test_sheet_page_gate_guard_catches_violation():
    """守卫的守卫：s-sheet 未传 contentReady + 按钮未受闸，必须抓到。"""
    import shutil
    d = _guard_tmpdir("sheet-page-gate")
    try:
        page = os.path.join(d, "pages", "demo")
        os.makedirs(page)
        with io.open(os.path.join(page, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<s-sheet visible="{{v}}" bind:close="c">\n'
                    '  <form-mount-panel slots="{{[\'a\']}}" />\n'
                    '  <s-button block text="提交" bindtap="s" />\n'
                    "</s-sheet>\n")
        problems = _sheet_page_gate_problems(os.path.join(d, "pages"))
        assert len(problems) >= 2, f"守卫空壳：就绪闸违规样本没抓全，仅命中 {problems}"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def _form_mount_panel_min_skeleton_problems(comp_dir=None):
    """⑦：骨架最短展示时长——三种切态出口都要等满，禁「骨架一闪而过」。"""
    ts = read_text(os.path.join(comp_dir or COMP_DIR, "form-mount-panel", "index.ts"))
    problems = []
    m = re.search(r"const\s+MIN_SKELETON_MS\s*=\s*(\d+)", ts)
    if not m:
        problems.append("未声明 MIN_SKELETON_MS → 骨架可瞬时消失（观感即闪烁）")
    elif int(m.group(1)) <= 0:
        problems.append(f"MIN_SKELETON_MS={m.group(1)} 非正数，最短展示形同虚设")
    exits = len(re.findall(r"resolved:\s*true", ts))
    waits = len(re.findall(r"await\s+settle\(\)", ts))
    if waits < exits:
        problems.append(f"等满最短时长的出口 {waits} 处 < 切态出口 {exits} 处 → 有出口会瞬时切态")
    return problems


def test_form_mount_panel_holds_skeleton_min_duration():
    """⑦ 骨架须有最短展示时长，且每个切态出口都等满。"""
    problems = _form_mount_panel_min_skeleton_problems()
    assert not problems, "面板骨架最短展示守卫命中：\n  " + "\n  ".join(problems)


def test_form_mount_panel_min_skeleton_guard_catches_violation():
    """守卫的守卫：最短时长非正数 + 出口未等满，必须抓到。"""
    import shutil
    d = _guard_tmpdir("panel-min-skeleton")
    try:
        base = os.path.join(d, "form-mount-panel")
        os.makedirs(base)
        with io.open(os.path.join(base, "index.ts"), "w", encoding="utf-8") as f:
            f.write("const MIN_SKELETON_MS = 0;\n"
                    "async resolve() {\n"
                    "  await settle();\n"
                    "  this.setData({ loading: false, resolved: true });\n"
                    "  this.setData({ loading: false, resolved: true });\n"
                    "}\n")
        problems = _form_mount_panel_min_skeleton_problems(d)
        assert len(problems) >= 2, f"守卫空壳：最短展示违规样本没抓全，仅命中 {problems}"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def _scroll_penetration_problems(comp_dir=None):
    """⑧：弹层防滚动透传——限制手势的层须是内容层的**兄弟**（touch-action 在祖先链上取交集，
    挂在祖先上会连带废掉内容滚动），且可滚区须断掉滚动链。"""
    base = comp_dir or COMP_DIR
    rules = _comp_wxss_rules("s-modal", comp_dir)
    wxml = read_text(os.path.join(base, "s-modal", "index.wxml"))
    problems = []
    if re.search(r"touch-action\s*:\s*none", rules.get(".s-modal", "")):
        problems.append(".s-modal 是内容层祖先却挂了 touch-action:none → 交集会废掉内容滚动")
    if "touch-action" not in rules.get(".s-modal-scrim", ""):
        problems.append("缺 .s-modal-scrim 手势限制层 → 遮罩区拖动会穿透滚到页面")
    if 'class="s-modal-scrim"' not in wxml:
        problems.append("wxml 未渲染遮罩限制层，守卫判据失效")
    if not re.search(r"position\s*:\s*(relative|absolute|fixed)", rules.get(".s-modal-content", "")):
        problems.append(".s-modal-content 未定位 → 绝对定位的遮罩层会盖住内容（看不见也点不到）")
    for comp in ("s-sheet", "s-picker", "s-member-picker"):
        for sel, body in _comp_wxss_rules(comp, comp_dir).items():
            if re.search(r"overflow-y\s*:\s*(auto|scroll)", body) and "overscroll-behavior" not in body:
                problems.append(f"{comp} {sel} 是可滚区但未声明 overscroll-behavior → 滚到底会透传")
    return problems


def test_dialog_scroll_penetration_blocked():
    """⑧ 弹层须阻断页面滚动穿透，且不得限制内容层自身的滚动。"""
    problems = _scroll_penetration_problems()
    assert not problems, "弹层防滚动透传守卫命中：\n  " + "\n  ".join(problems)


def test_dialog_scroll_penetration_guard_catches_violation():
    """守卫的守卫：限制挂在祖先 + 无可滚区断链，必须抓到。"""
    import shutil
    d = _guard_tmpdir("scroll-penetration")
    try:
        modal = os.path.join(d, "s-modal")
        os.makedirs(modal)
        with io.open(os.path.join(modal, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".s-modal {\n  touch-action: none;\n}\n")
        with io.open(os.path.join(modal, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<view class="s-modal"><view class="s-modal-content"></view></view>')
        sheet = os.path.join(d, "s-sheet")
        os.makedirs(sheet)
        with io.open(os.path.join(sheet, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".s-sheet-body {\n  max-height: 85vh;\n  overflow-y: auto;\n}\n")
        problems = _scroll_penetration_problems(d)
        assert len(problems) >= 4, f"守卫空壳：滚动透传违规样本没抓全，仅命中 {problems}"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ======================================================================
# 输入组件占位渲染守卫
#   ⑨ 输入组件禁原生 placeholder，占位文本必须组件内自绘。覆盖范围 = s-search / s-dialog
#     两个已收口组件（其余输入组件的同族余面见 docs/system/待办.md）。
#     原生 input 的 placeholder 由原生输入层绘制，不参与 webview 的裁剪与层叠，
#     页面级滚动经过固定底栏（.ops）时 placeholder 会漏画在底栏之上、停滚后不回位，
#     表现为「悬浮在页面上面 + 固定不动不随滚动」。
#     s-dialog 属同一机制面的弹层形态：textarea 位于 s-modal 的 fixed + transform 入场动画面板内，
#     原生层同样不随面板动画、不入 webview 层叠裁剪。
#     同族前例：workbench 提问卡用节点级移除规避同类漏画，且该规避曾在并行合并中丢失一次
#     → 故此处立守卫固化，防回退。
# 守卫的守卫：⑨ 配违规样本用例（原生 placeholder 标签 / 自绘 view 不得误判）。
# ======================================================================

NATIVE_INPUT_TAG_RE = re.compile(r"<(input|textarea)\b[^>]*>", re.S)
PLACEHOLDER_ATTR_RE = re.compile(r"\bplaceholder\s*=")


def _native_placeholder_tags(wxml):
    """返回带原生 placeholder 属性的 input/textarea 标签（整段标签文本）。"""
    return [
        m.group(0).strip()
        for m in NATIVE_INPUT_TAG_RE.finditer(wxml)
        if PLACEHOLDER_ATTR_RE.search(m.group(0))
    ]


def _placeholder_self_drawn_problems(comp, ph_class):
    """⑨ 通用判据：组件的 input/textarea 不得带原生 placeholder 属性，且须存在自绘占位节点。"""
    wxml = read_text(os.path.join(COMP_DIR, comp, "index.wxml"))
    problems = []
    tags = _native_placeholder_tags(wxml)
    if tags:
        problems.append(f"{comp} 的 input/textarea 带原生 placeholder 属性（原生输入层漏画会复发）: {tags}")
    if ph_class not in wxml:
        problems.append(f"{comp} 缺自绘占位节点 .{ph_class}（占位文本须由组件自渲）")
    return problems


def _s_search_placeholder_problems():
    """⑨ s-search：input 不得带原生 placeholder 属性，且须存在自绘占位节点。"""
    return _placeholder_self_drawn_problems("s-search", "s-search-ph")


def _s_dialog_placeholder_problems():
    """⑨ s-dialog：弹层内 textarea 不得带原生 placeholder 属性，且须存在自绘占位节点。"""
    return _placeholder_self_drawn_problems("s-dialog", "s-dialog-ph")


def test_s_search_placeholder_self_drawn():
    """⑨ s-search 占位文本必须自绘，禁依赖原生 placeholder。"""
    problems = _s_search_placeholder_problems()
    assert not problems, "s-search 占位渲染守卫命中：\n  " + "\n  ".join(problems)


def test_s_dialog_placeholder_self_drawn():
    """⑨ s-dialog 占位文本必须自绘，禁依赖原生 placeholder。"""
    problems = _s_dialog_placeholder_problems()
    assert not problems, "s-dialog 占位渲染守卫命中：\n  " + "\n  ".join(problems)


def test_s_search_placeholder_guard_catches_violation():
    """守卫的守卫：原生 placeholder 标签必须抓到，无 placeholder 属性与自绘 view 不得误报。"""
    assert _native_placeholder_tags(
        '<input class="s-search-input" placeholder="{{placeholder}}" value="{{value}}" />'
    ), "守卫空壳：原生 placeholder 属性没抓到"
    assert _native_placeholder_tags(
        '<textarea\n  class="s-dialog-input"\n  placeholder="写评论…"\n></textarea>'
    ), "守卫空壳：多行 textarea 原生 placeholder 没抓到"
    assert not _native_placeholder_tags(
        '<input class="s-search-input" value="{{value}}" bindinput="onInput" />'
    ), "守卫误报：无 placeholder 属性的 input 被当成违规"
    assert not _native_placeholder_tags(
        '<view class="s-search-ph" wx:if="{{!value && !focused}}">{{placeholder}}</view>'
    ), "守卫误报：自绘占位 view 被当成原生 placeholder"
    assert _native_placeholder_tags(
        '<textarea\n  class="s-dialog-input"\n  placeholder="{{inputPlaceholder}}"\n  value="{{inputValue}}"\n/>'
    ), "守卫空壳：s-dialog textarea 原生 placeholder 没抓到"
    assert not _native_placeholder_tags(
        '<view class="s-dialog-ph" wx:if="{{!inputValue}}">{{inputPlaceholder}}</view>'
    ), "守卫误报：s-dialog 自绘占位 view 被当成原生 placeholder"


# ======================================================================
# 沉浸页导航条占位守卫（建）
#   ⑩ s-navbar 禁条件摘除节点，显隐一律「保占位、去绘制」：
#     .s-navbar 外壳在文档流占位（高度 = 状态栏 + 导航条，页面内容靠它自然下推），
#     页面用 wx:if 在弹层打开时摘掉整个节点 → 文档流少掉这一段 → 下方内容整体上移。
#     隐藏导航条的意图是防它透过半透明遮罩露出（与 s-modal 隐 tabBar 同旨），
#     visibility:hidden 同样达成且不引起布局跳动，故显隐一律挂全局类 .nav-veil。
# 守卫的守卫：⑩ 配违规样本用例（wx:if / hidden 各一条 + 缺 .nav-veil 兜底定义），
#   并断言「保占位隐藏」写法不被误报。
# ======================================================================


def _navbar_placeholder_problems(pages_root=None, app_wxss=None):
    """⑩：s-navbar 是文档流占位容器，禁 wx:if / hidden 摘除节点。

    摘除后文档流失去「状态栏 + 导航条」这段高度，下方内容整体上移——弹层面板是半透明玻璃，
    位移在弹层里清晰可见。沉浸页在弹层打开时隐藏导航条，一律挂 .nav-veil（visibility:hidden）。"""
    root = pages_root or os.path.join(ROOT, "miniprogram", "pages")
    wxss = read_text(app_wxss or os.path.join(ROOT, "miniprogram", "app.wxss"))
    problems = []
    if not re.search(r"\.nav-veil\s*\{[^}]*visibility\s*:\s*hidden", wxss):
        problems.append("app.wxss 缺 .nav-veil{visibility:hidden} → 页面失去「保占位隐藏」手段，守卫判据失效")
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d != "node_modules"]
        for fn in sorted(filenames):
            if not fn.endswith(".wxml"):
                continue
            path = os.path.join(dirpath, fn)
            src = read_text(path)
            if "<s-navbar" not in src:
                continue
            rel = os.path.relpath(path, ROOT)
            for tag in re.findall(r"<s-navbar\b[^>]*>", src):
                m = re.search(r"\b(wx:if|wx:elif|hidden)\s*=", tag)
                if m:
                    problems.append(
                        f"{rel}：s-navbar 带 {m.group(1)} → 摘除文档流占位会让弹层下的内容整体上移"
                        "（改用 .nav-veil 保占位隐藏）"
                    )
    return problems


def test_navbar_kept_in_flow_not_conditionally_removed():
    """⑩ 沉浸页导航条不得用条件渲染摘除（占位丢失会让弹层下的内容上移）。"""
    problems = _navbar_placeholder_problems()
    assert not problems, "导航条占位守卫命中：\n  " + "\n  ".join(problems)


def test_navbar_placeholder_guard_catches_violation():
    """守卫的守卫：wx:if / hidden 摘除 + 缺 .nav-veil 定义必须抓到，保占位隐藏写法不得误报。"""
    import shutil
    d = _guard_tmpdir("navbar-placeholder")
    try:
        page = os.path.join(d, "pages", "demo")
        os.makedirs(page)
        with io.open(os.path.join(page, "index.wxml"), "w", encoding="utf-8") as f:
            f.write("<s-navbar wx:if=\"{{!open}}\" show-back=\"{{true}}\"></s-navbar>\n"
                    "<s-navbar hidden=\"{{open}}\"></s-navbar>\n"
                    "<s-navbar class=\"{{open ? 'nav-veil' : ''}}\"></s-navbar>\n")
        empty_wxss = os.path.join(d, "app.wxss")
        with io.open(empty_wxss, "w", encoding="utf-8") as f:
            f.write(".page {\n  padding: 0;\n}\n")
        problems = _navbar_placeholder_problems(os.path.join(d, "pages"), empty_wxss)
        assert len(problems) >= 3, f"守卫空壳：导航条摘除违规样本没抓全，仅命中 {problems}"
        removed = [p for p in problems if "s-navbar 带" in p]
        assert len(removed) == 2, f"守卫误报或漏判：三条样本应恰命中 2 条节点摘除，实得 {removed}"
        ok_wxss = os.path.join(d, "app-ok.wxss")
        with io.open(ok_wxss, "w", encoding="utf-8") as f:
            f.write(".nav-veil {\n  visibility: hidden;\n}\n")
        rest = _navbar_placeholder_problems(os.path.join(d, "pages"), ok_wxss)
        assert len(rest) == 2, f"漏判或误报：补上 .nav-veil 后应恰剩 2 条节点摘除，实得 {rest}"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ---------------------------------------------------------------------------
# ⑪ 弹层结构：遮罩不做面板祖先 + 滚动容器防透传
#    面板玻璃被祖先的 backdrop root 掐死（iOS 上不模糊），遮罩手势又沿祖先链求交吃掉子滚动。
#    正解 = 遮罩与面板互为兄弟（s-modal 范式）。本守卫守结构，不守具体类名：
#    从源里派生出「谁是谁的直接子节点」再判关系，避免手抄类名清单后漂移。
# ---------------------------------------------------------------------------
_MASK_CLASS_RE = re.compile(r"(?:^|\s)(?:ov-mask|[\w-]*scrim)(?:\s|$)")
_PANEL_CLASS_RE = re.compile(r"(?:^|\s)[\w-]*(?:panel|sheet|dialog)(?:\s|$)")
_WXML_TAG_RE = re.compile(r"<(/?)([a-zA-Z][\w-]*)((?:\"[^\"]*\"|'[^']*'|[^>\"'])*?)(/?)>", re.S)


def _wxml_tag_stream(src):
    """wxml → (is_closing, class_str, is_self_closing) 事件流；剥注释。"""
    src = re.sub(r"<!--.*?-->", lambda m: "\n" * m.group(0).count("\n"), src, flags=re.S)
    for m in _WXML_TAG_RE.finditer(src):
        attrs = m.group(3) or ""
        cm = (re.search(r'class\s*=\s*"([^"]*)"', attrs)
              or re.search(r"class\s*=\s*'([^']*)'", attrs))
        yield bool(m.group(1)), (cm.group(1) if cm else ""), bool(m.group(4))


def _mask_panel_nesting_problems(root=None):
    """⑪-a：遮罩元素不得把弹层面板当**直接子节点**（面板玻璃会被祖先 backdrop root 掐死）。"""
    root = root or os.path.join(ROOT, "miniprogram")
    skip = {"node_modules", "miniprogram_npm", ".build", ".git"}
    problems = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for fn in sorted(filenames):
            if not fn.endswith(".wxml"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, ROOT)
            stack = []  # [(class_str, 直接子节点的栈深度)]
            for closing, cls, self_closing in _wxml_tag_stream(read_text(path)):
                if closing:
                    if stack:
                        stack.pop()
                    continue
                depth = len(stack)
                if stack:
                    top_cls, child_depth = stack[-1]
                    if depth == child_depth and _MASK_CLASS_RE.search(top_cls) and _PANEL_CLASS_RE.search(cls):
                        problems.append(
                            f"{rel}：遮罩「{top_cls.strip()}」把面板「{cls.strip()}」当直接子节点"
                            " → 面板玻璃被祖先 backdrop root 掐死；且遮罩的 touch-action / 手势拦截"
                            "沿祖先链求交会吃掉子滚动。改「遮罩与面板互为兄弟」（照 s-modal）"
                        )
                if not self_closing:
                    stack.append((cls, depth + 1))
    return problems


def _scroll_chain_problems(root=None):
    """⑪-b：凡声明 overflow-y 的滚动容器必须同时断滚动链（overscroll-behavior）。

    断链缺失时，滚到底后继续拖会把滚动传给页面（滚动透传）。弹层里的滚动区尤其明显：
    手指在弹层内，页面却在背后跟着滚。
    """
    root = root or os.path.join(ROOT, "miniprogram")
    skip = {"node_modules", "miniprogram_npm", ".build", ".git"}
    problems = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for fn in sorted(filenames):
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, ROOT)
            for sel, body in parse_blocks(read_text(path)):
                if re.search(r"overflow-y\s*:\s*(auto|scroll)", body) and "overscroll-behavior" not in body:
                    problems.append(
                        f"{rel}：{sel.strip()} 声明了 overflow-y 却缺 overscroll-behavior: contain"
                        " → 滚到底后继续拖会透传到页面"
                    )
    return problems


def test_scrim_is_sibling_not_ancestor_of_panel():
    """⑪-a 遮罩不得做面板的祖先（玻璃祖先链 + 手势祖先链两条硬约束）。"""
    problems = _mask_panel_nesting_problems()
    assert not problems, "遮罩/面板嵌套关系守卫命中：\n  " + "\n  ".join(problems)


def test_scroll_containers_break_the_chain():
    """⑪-b 滚动容器必须断滚动链（防滚动透传）。"""
    problems = _scroll_chain_problems()
    assert not problems, "滚动透传守卫命中：\n  " + "\n  ".join(problems)


def test_scrim_panel_guard_catches_violation():
    """守卫的守卫：① 父子嵌套必须抓到、兄弟结构不得误报；② 缺 overscroll 必须抓到。"""
    import shutil
    d = _guard_tmpdir("scrim-panel")
    try:
        page_dir = os.path.join(d, "pages", "demo")
        os.makedirs(page_dir)
        with io.open(os.path.join(page_dir, "index.wxml"), "w", encoding="utf-8") as f:
            f.write(
                '<view class="ov-mask m-panel-wrap" bindtap="close">\n'
                '  <view class="m-panel">\n'
                '    <view class="m-panel-body">x</view>\n'
                '  </view>\n'
                '</view>\n'
                '<view class="m2" wx:if="{{open}}">\n'
                '  <view class="m2-scrim" bindtap="close"></view>\n'
                '  <view class="m2-panel">y</view>\n'
                '</view>\n'
            )
        got = _mask_panel_nesting_problems(d)
        assert len(got) == 1, f"守卫误报或漏判：应恰命中 1 条父子嵌套（兄弟结构不得误报），实得 {got}"
        assert "m-panel" in got[0], f"命中的应是被做子节点的 m-panel，实得 {got}"

        with io.open(os.path.join(page_dir, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".a {\n  overflow-y: auto;\n}\n"
                    ".b {\n  overflow-y: auto;\n  overscroll-behavior: contain;\n}\n")
        bad = _scroll_chain_problems(d)
        assert len(bad) == 1, f"守卫误报或漏判：应恰命中 1 条缺 overscroll，实得 {bad}"
        assert ".a" in bad[0], f"命中的应是 .a，实得 {bad}"
    finally:
        shutil.rmtree(d, ignore_errors=True)

# ---------------------------------------------------------------------------
# ⑫ 关闭按钮：可读性 + 热区（建； v4 判据修订）
#    「仅大字」（3:1 门槛），玻璃面板上实测部分主题不足 4.5:1（zhang-linghe 2.47:1），
#    作为可点字形既不可读、又难点。
#    v4 修订背景：关闭钮整体足迹须与弹层标题视觉档齐平（裸文本、无 64 盒），
#    64rpx 只约束「可点范围」不约束「布局盒」。故热区达标放宽为二选一：
#    A) 显式视觉盒 ≥64rpx（旧口径）；
#    B) 视觉盒 ≥36rpx + 同名 ::before/::after 显式负 inset 热区扩展（hit slop），(盒+2×slop)≥64rpx。
#    两档都必须落「显式几何声明」——原「禁靠 padding + 字号凑」的精神保留：热区仍是可查的
#    宽高/负 inset 几何，不是 padding 侥幸。
# ---------------------------------------------------------------------------
CLOSE_SELECTOR_RE = re.compile(r"\.[\w-]*close[\w-]*", re.I)
# ⑫ 的热区/字色判据只认「关闭按钮本体」规则：类名以 close 结尾（`.s-close` / `.ask-close` /
# 64rpx 判—— 组件化前「一个类名 = 一个关闭按钮」，故当时可粗粒度匹配；组件化后必须区分本体与子件。
CLOSE_BODY_SELECTOR_RE = re.compile(r"\.(?:[\w-]*-)?close(?![-\w])", re.I)
# wxml 的 class 属性值没有选择器的前导点，需另一套（⑯ 唯一化判据用）
CLOSE_CLASS_TOKEN_RE = re.compile(r"[\w-]*close[\w-]*", re.I)
CLOSE_HOTZONE_MIN_RPX = 64
CLOSE_VISUAL_MIN_RPX = 36
CLOSE_BANNED_COLOR_TOKENS = ("--text-muted",)


def _rpx_value(body, *props):
    """取声明里第一个带 rpx 单位的属性值（无则 None）。"""
    for prop in props:
        m = re.search(r"(?<![-\w])%s\s*:\s*([^;]+);" % re.escape(prop), body)
        if not m:
            continue
        v = re.search(r"(\d+(?:\.\d+)?)\s*rpx", m.group(1))
        if v:
            return float(v.group(1))
    return None


def _inset_slop_rpx(body):
    """伪元素规则里的热区外扩量：仅认 `inset: -Nrpx`（单值或四值、全负=四周外扩）。
    混合符号（有正有负）是定位不是热区扩展，返回 None。"""
    m = re.search(r"(?<![-\w])inset\s*:\s*([^;]+);", body)
    if not m:
        return None
    vals = re.findall(r"(-)?(\d+(?:\.\d+)?)\s*rpx", m.group(1))
    if not vals or len(vals) not in (1, 4):
        return None
    if any(sign is None for sign, _ in vals):
        return None
    return min(float(v) for _, v in vals)


def _close_selector_token(sel):
    """从选择器取 close 本体 token（如 `.s-close::after` → `.s-close`；无则 None）。"""
    m = CLOSE_BODY_SELECTOR_RE.search(sel)
    if not m:
        return None
    token = m.group(0)
    return token if (token + "::") in sel.replace(" ", "") or "::" not in sel else None


def _close_button_problems(root=None):
    """⑫ 关闭按钮：字色禁 --text-muted；热区 = 显式 ≥64rpx 盒，或 ≥36rpx 视觉盒 + 负 inset 伪元素补足 64rpx。"""
    root = root or os.path.join(ROOT, "miniprogram")
    skip = {"node_modules", "miniprogram_npm", ".build", ".git"}
    problems = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for fn in sorted(filenames):
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, ROOT)
            blocks = [(sel, body) for sel, body in parse_blocks(read_text(path))
                      if CLOSE_BODY_SELECTOR_RE.search(sel)]
            # 先收集伪元素热区扩展：本体 token → 最大外扩量
            slop_by_token = {}
            for sel, body in blocks:
                if "::" not in sel:
                    continue
                token = _close_selector_token(sel)
                slop = _inset_slop_rpx(body) if token else None
                if token and slop:
                    slop_by_token[token] = max(slop_by_token.get(token, 0), slop)
            for sel, body in blocks:
                if "::" in sel:
                    continue
                token = _close_selector_token(sel) or sel.strip()
                cm = re.search(r"(?<![-\w])color\s*:\s*([^;]+);", body)
                if cm and any(tok in cm.group(1) for tok in CLOSE_BANNED_COLOR_TOKENS):
                    problems.append(
                        "%s：%s 关闭按钮字色取 %s → 该 token 规范标注「仅大字」（3:1 门槛），"
                        "实测部分主题不足 4.5:1，作可点字形不可读；取 --text-secondary"
                        % (rel, sel.strip(), cm.group(1).strip())
                    )
                w = _rpx_value(body, "width", "min-width")
                h = _rpx_value(body, "height", "min-height")
                slop = slop_by_token.get(token, 0)
                hot_w = (w or 0) + 2 * slop
                hot_h = (h or 0) + 2 * slop
                box_ok = w and h and w >= CLOSE_HOTZONE_MIN_RPX and h >= CLOSE_HOTZONE_MIN_RPX
                slop_ok = (w and h and w >= CLOSE_VISUAL_MIN_RPX and h >= CLOSE_VISUAL_MIN_RPX
                           and hot_w >= CLOSE_HOTZONE_MIN_RPX and hot_h >= CLOSE_HOTZONE_MIN_RPX)
                if not (box_ok or slop_ok):
                    problems.append(
                        "%s：%s 关闭按钮热区须二选一——显式 width/height 各 ≥%drpx，"
                        "或视觉盒各 ≥%drpx + 同名 ::before/::after 显式负 inset 外扩补足 ≥%drpx"
                        "（实测盒 %s×%s、外扩 %srpx；禁靠 padding 凑）"
                        % (rel, sel.strip(), CLOSE_HOTZONE_MIN_RPX, CLOSE_VISUAL_MIN_RPX,
                           CLOSE_HOTZONE_MIN_RPX, w, h, int(slop) if slop else 0)
                    )
    return problems


def test_close_buttons_readable_and_tappable():
    """⑫ 全仓关闭按钮：字色可读（非 muted）+ 热区显式达标（64 盒或 36 盒 + hit slop）。"""
    problems = _close_button_problems()
    assert not problems, "关闭按钮守卫命中：\n  " + "\n  ".join(problems)


def test_close_button_guard_catches_violation():
    """守卫的守卫：muted 字色 / padding 凑热区 / 36 盒无扩展必须抓到；
    64 盒、36 盒 + 负 inset 补足两档达标样本不得误报。"""
    import shutil
    d = _guard_tmpdir("close-btn")
    try:
        with io.open(os.path.join(d, "a.wxss"), "w", encoding="utf-8") as f:
            f.write(
                ".bad-close { font-size: 32rpx; color: var(--text-muted); padding: 8rpx; }\n"
                ".ok-close { color: var(--text-secondary); min-width: 64rpx; min-height: 64rpx; }\n"
                ".wide-close { color: var(--text-secondary); width: 88rpx; height: 88rpx; }\n"
                ".slop-close { color: var(--text-secondary); width: 36rpx; height: 36rpx; }\n"
                ".slop-close::after { content: ''; position: absolute; inset: -14rpx; }\n"
                ".noslop-close { color: var(--text-secondary); width: 36rpx; height: 36rpx; }\n"
            )
        got = _close_button_problems(d)
        assert len(got) == 3, "应恰命中 3 条（bad 字色 + bad 热区 + noslop 无扩展），实得 %s" % got
        assert all(("bad-close" in g) or ("noslop-close" in g) for g in got), \
            "不得误报达标样本（含 hit-slop 档），实得 %s" % got
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ---------------------------------------------------------------------------
# ⑬ 遮罩令牌化：暗度取遮罩令牌、模糊取 --glass-blur（建）
#    现场：全仓并存两套遮罩写法 —— .ov-mask 走 --mask + 字面量 blur(12px)（未 token 化），
#    字面量会让深色 / 彩底主题下的观感无法统一调优；且并存时「暗度 + 模糊」两套语义互相不可比。
#    判据只落在「命名含 mask/scrim 且声明了 background」的规则上：纯定位/透明度规则
#    （如 workbench .ask-mask 只做 opacity 过渡）不入集合。
# ---------------------------------------------------------------------------
MASK_SELECTOR_RE = re.compile(r"\.[\w-]*(?:mask|scrim)[\w-]*", re.I)
MASK_BG_TOKEN_PREFIXES = ("var(--mask", "var(--glass-mask")
LITERAL_BLUR_RE = re.compile(r"blur\(\s*[\d.]+(?:px|rpx)\s*\)")
MASK_SELECTOR_EXEMPT = {
    ".s-upload-mask": "媒体上传进度中的内容覆盖层（遮的是自己的视频/图片预览画面），"
                      "不是页面遮罩：暗度需压住画面内容，与页面遮罩强度不同源",
}


def _overlay_mask_problems(root=None):
    """⑬ 遮罩必须令牌化：background 取遮罩令牌族、backdrop-filter 取 --glass-blur。"""
    root = root or os.path.join(ROOT, "miniprogram")
    skip = {"node_modules", "miniprogram_npm", ".build", ".git"}
    problems = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for fn in sorted(filenames):
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, ROOT)
            for sel, body in parse_blocks(read_text(path)):
                if not MASK_SELECTOR_RE.search(sel):
                    continue
                bm = re.search(r"(?<![-\w])background\s*:\s*([^;]+);", body)
                if not bm:
                    continue  # 纯定位/透明度规则，不是遮罩强度规则
                if any(sel.strip().find(k) >= 0 for k in MASK_SELECTOR_EXEMPT):
                    continue
                val = bm.group(1).strip()
                if not any(val.startswith(p) for p in MASK_BG_TOKEN_PREFIXES):
                    problems.append(
                        "%s：%s 遮罩背景取字面量「%s」→ 遮罩强度是跨主题变量，"
                        "须取 --mask / --mask-dark / --glass-mask 令牌" % (rel, sel.strip(), val)
                    )
                bf = re.search(r"(?<!webkit-)backdrop-filter\s*:\s*([^;]+);", body)
                if bf and LITERAL_BLUR_RE.search(bf.group(1)):
                    problems.append(
                        "%s：%s 遮罩模糊写法面量「%s」→ 取 --glass-blur 令牌（与弹层面板同档，"
                        "改档位只改一处）" % (rel, sel.strip(), bf.group(1).strip())
                    )
    return problems


def test_overlay_masks_are_tokenized():
    """⑬ 遮罩暗度与模糊都必须走令牌。"""
    problems = _overlay_mask_problems()
    assert not problems, "遮罩令牌守卫命中：\n  " + "\n  ".join(problems)


def test_overlay_mask_guard_catches_violation():
    """守卫的守卫：字面量 rgba 暗度 / blur(8px) 必须抓到；令牌写法与豁免选择器不得误报。"""
    import shutil
    d = _guard_tmpdir("mask-token")
    try:
        with io.open(os.path.join(d, "a.wxss"), "w", encoding="utf-8") as f:
            f.write(
                ".good-mask { background: var(--glass-mask); }\n"
                ".ov-mask { background: var(--mask, rgba(0,0,0,.38)); backdrop-filter: blur(var(--glass-blur)); }\n"
                ".bad-mask { background: rgba(0, 0, 0, 0.5); backdrop-filter: blur(8px); }\n"
                ".s-upload-mask { background: rgba(26, 25, 25, 0.55); }\n"
                ".ask-mask { z-index: 70; opacity: 0; }\n"
            )
        got = _overlay_mask_problems(d)
        assert len(got) == 2, "应恰命中 2 条（bad-mask 暗度 + bad-mask 模糊），实得 %s" % got
        assert all("bad-mask" in g for g in got), "不得误报令牌写法/豁免/纯定位规则，实得 %s" % got
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ---------------------------------------------------------------------------
# ⑭ tab 页自造弹层必须持有 tabBar 隐藏权（建）
#    （z-index 70 也压不住 z-index 60 的原生容器），底部弹窗会被底部导航压住。
#    故凡 tab 页声明了「自造全屏弹层/遮罩」（fixed|absolute + 铺满 + z-index ≥ 60），
#    该页必须引入 utils/tabbar-hide 持有隐藏权。集合从 app.json 的 tabBar.list 派生。
# ---------------------------------------------------------------------------
TAB_OVERLAY_MIN_Z = 60
TAB_BAR_HIDE_MODULE = "utils/tabbar-hide"


def _tab_page_overlay_hide_problems(root=None):
    """⑭ tab 页自造全屏弹层必须持有 tabBar 隐藏权（引入 utils/tabbar-hide）。"""
    root = root or os.path.join(ROOT, "miniprogram")
    app_json = os.path.join(root, "app.json")
    if not os.path.exists(app_json):
        return ["%s 不存在：tab 页清单无法派生，守卫判据失效" % app_json]
    app = json.loads(read_text(app_json))
    tabs = [t.get("pagePath") for t in (app.get("tabBar") or {}).get("list") or []]
    if not tabs:
        return ["app.json 未声明 tabBar.list：判据集合为空，守卫失效"]
    problems = []
    for tp in tabs:
        wxss = os.path.join(root, tp + ".wxss")
        if not os.path.exists(wxss):
            continue
        overlays = []
        for sel, body in parse_blocks(read_text(wxss)):
            if not re.search(r"position\s*:\s*(fixed|absolute)", body):
                continue
            filled = re.search(r"inset\s*:\s*0", body) or (
                re.search(r"top\s*:\s*0", body) and re.search(r"(?:left|right)\s*:\s*0", body)
                and re.search(r"bottom\s*:\s*0", body)
            )
            if not filled:
                continue
            zm = re.search(r"z-index\s*:\s*(\d+)", body)
            if zm and int(zm.group(1)) >= TAB_OVERLAY_MIN_Z:
                overlays.append(sel.strip())
        if not overlays:
            continue
        ts = os.path.join(root, tp + ".ts")
        src = read_text(ts) if os.path.exists(ts) else ""
        if TAB_BAR_HIDE_MODULE not in src:
            problems.append(
                "%s：自造全屏弹层 %s 未持有 tabBar 隐藏权（未引入 %s）→ 自定义 tabBar 在框架原生容器，"
                "页面 z-index 覆盖不住它，弹层会被底部导航压住"
                % (tp, overlays, TAB_BAR_HIDE_MODULE)
            )
    return problems


def test_tab_page_overlays_hold_tabbar_hide():
    """⑭ tab 页的自造全屏弹层必须持有 tabBar 隐藏权。"""
    problems = _tab_page_overlay_hide_problems()
    assert not problems, "tab 页弹层隐藏权守卫命中：\n  " + "\n  ".join(problems)


def test_tab_page_overlay_guard_catches_violation():
    """守卫的守卫：tab 页有自造弹层却不引入隐藏权模块必须抓到；引了的不得误报。"""
    import shutil
    d = _guard_tmpdir("tab-overlay")
    try:
        with io.open(os.path.join(d, "app.json"), "w", encoding="utf-8") as f:
            json.dump({"tabBar": {"list": [{"pagePath": "pages/a/a"}, {"pagePath": "pages/b/b"},
                                           {"pagePath": "pages/c/c"}]}}, f)
        os.makedirs(os.path.join(d, "pages", "a"))
        os.makedirs(os.path.join(d, "pages", "b"))
        os.makedirs(os.path.join(d, "pages", "c"))
        with io.open(os.path.join(d, "pages", "a", "a.wxss"), "w", encoding="utf-8") as f:
            f.write(".a-modal { position: fixed; inset: 0; z-index: 70; display: flex; }\n")
        with io.open(os.path.join(d, "pages", "a", "a.ts"), "w", encoding="utf-8") as f:
            f.write("// 自造弹层但没引入隐藏权\n")
        with io.open(os.path.join(d, "pages", "b", "b.wxss"), "w", encoding="utf-8") as f:
            f.write(".b-modal { position: fixed; inset: 0; z-index: 70; }\n")
        with io.open(os.path.join(d, "pages", "b", "b.ts"), "w", encoding="utf-8") as f:
            f.write("const tabbarHide = require('../../utils/tabbar-hide');\n")
        # c：低于弹层档位的 fixed 层不算自造弹层
        with io.open(os.path.join(d, "pages", "c", "c.wxss"), "w", encoding="utf-8") as f:
            f.write(".c-bar { position: fixed; inset: 0; z-index: 10; }\n")
        got = _tab_page_overlay_hide_problems(d)
        assert len(got) == 1, "应恰命中 1 条（pages/a/a），实得 %s" % got
        assert "pages/a/a" in got[0], "命中的应是 pages/a/a，实得 %s" % got
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ---------------------------------------------------------------------------
# ⑮ 退场时长契约（建；同日扩为「全仓弹层退场」）
#    隐藏权）」的单步收口。两条硬约束：
#      ① 退场态（选择器含 --closing）的时长只准引用 --dur-exit-scrim / --dur-exit-panel 令牌
#         （定义在 _base 的 page 块）——写裸时长 = 各弹层退场观感各自漂移（本仓吃过「同类元素间距
#         在 8~28rpx 间自由漂移、每处单看都合理」的亏，见 CHANGE_CHECKLIST §7.5）；
#      ② 摘节点定时器（utils/motion.ts 的 MODAL_EXIT_MS）不得短于令牌时长——短了动画被中途截断，
#         观感回到「瞬间消失」。
#    判据全部从源派生：扫描全仓 wxss 自发现退场态站点，不手抄文件清单。
# ---------------------------------------------------------------------------
EXIT_STATE_MARK = "--closing"
EXIT_DURATION_TOKENS = ("--dur-exit-scrim", "--dur-exit-panel")
EXIT_TIMER_CONST = "MODAL_EXIT_MS"


def _duration_ms(text):
    """'0.18s ease-in' / '180ms' → 毫秒（取首个时长字面量；无则 None）。"""
    m = re.search(r"(\d+(?:\.\d+)?)\s*(ms|s)(?![-\w])", text)
    if not m:
        return None
    return float(m.group(1)) * (1 if m.group(2) == "ms" else 1000)


def _exit_token_durations(token_source):
    """从 _base 的 page 块取退场时长令牌 → {token: ms}（取不到即判据集合为空）。"""
    body = "".join(
        blk for sel, blk in parse_blocks(read_text(token_source))
        if re.search(r"(?<![-\w])page(?![-\w])", sel)
    )
    out = {}
    for tok in EXIT_DURATION_TOKENS:
        m = re.search(r"(?<![-\w])%s\s*:\s*([^;]+);" % re.escape(tok), body)
        if not m:
            continue
        ms = _duration_ms(m.group(1))
        if ms:
            out[tok] = ms
    return out


def _exit_motion_problems(scan_root=None):
    """⑮ 退场时长唯一来源（令牌）+ 摘节点定时器 ≥ 退场动画；全仓无退场态同样命中。

    判据自发现：扫描 scan_root 下全部 wxss，凡选择器含 --closing 的规则即为退场态站点。
    """
    root = scan_root or os.path.join(ROOT, "miniprogram")
    token_source = os.path.join(root, "styles", "themes", "_base.wxss")
    timer_module = os.path.join(root, "utils", "motion.ts")

    if not os.path.isfile(token_source):
        return ["%s 不存在：退场时长令牌来源缺失，守卫判据失效" % token_source]
    tokens = _exit_token_durations(token_source)
    missing = [t for t in EXIT_DURATION_TOKENS if t not in tokens]
    if missing:
        return ["%s 的 page 块缺退场时长令牌 %s → 判据集合为空，守卫失效"
                % (os.path.relpath(token_source, ROOT), missing)]

    problems = []
    saw_closing = False
    skip = {"node_modules", "miniprogram_npm", ".build", ".git"}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for fn in sorted(filenames):
            if not fn.endswith(".wxss"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, ROOT)
            for sel, body in parse_blocks(read_text(path)):
                if EXIT_STATE_MARK not in sel:
                    continue
                saw_closing = True
                for decl in re.findall(r"(?<![-\w])animation\s*:\s*([^;]+);", body):
                    if not any("var(%s" % t in decl for t in EXIT_DURATION_TOKENS):
                        problems.append(
                            "%s：%s 退场态动画写裸时长（%s）→ 退场时长唯一来源是 %s 的 %s，"
                            "裸值会让各弹层退场观感各自漂移"
                            % (rel, sel.strip(), decl.strip(),
                               os.path.relpath(token_source, ROOT), "/".join(EXIT_DURATION_TOKENS))
                        )

    if not saw_closing:
        return problems + ["全仓未见退场态（选择器含 %s）动画：弹层关闭会瞬间消失，缺退场过程"
                           % EXIT_STATE_MARK]

    need = max(tokens.values())
    if not os.path.isfile(timer_module):
        return problems + ["%s 不存在：摘节点定时器常量缺失，退场会被立即截断"
                           % os.path.relpath(timer_module, ROOT)]
    cm = re.search(re.escape(EXIT_TIMER_CONST) + r"\s*=\s*(\d+)", read_text(timer_module))
    if not cm:
        return problems + ["%s 缺摘节点定时器常量 %s"
                           % (os.path.relpath(timer_module, ROOT), EXIT_TIMER_CONST)]
    got = int(cm.group(1))
    if got < need:
        problems.append(
            "%s 的 %s=%dms 短于退场动画令牌 %.0fms → 摘节点会截断动画（观感回到瞬间消失）"
            % (os.path.relpath(timer_module, ROOT), EXIT_TIMER_CONST, got, need)
        )
    return problems


def _exit_scope_problems(mp_root=None):
    """⑮-范围：居中对话框不在退场统一范围内（2026-09-14 老板裁定「只做底部弹层」）。

    s-modal 的退场态动画必须显式 `:not(.s-modal-center)`——少了这个否定，居中对话框（s-dialog）
    的退场会被一并改掉，且没有任何测试会红。
    """
    root = mp_root or os.path.join(ROOT, "miniprogram")
    path = os.path.join(root, "components", "s-modal", "index.wxss")
    if not os.path.isfile(path):
        return ["%s 不存在：退场范围判据失效" % os.path.relpath(path, ROOT)]
    problems = []
    for sel, body in parse_blocks(read_text(path)):
        if EXIT_STATE_MARK not in sel or "animation" not in body:
            continue
        if ".s-modal-center" in sel:
            continue
        problems.append(
            "%s：%s 退场态动画未排除居中对话框 → 本期范围是「只做底部弹层」，"
            "居中对话框（s-dialog）的退场须保持现状，选择器要带 :not(.s-modal-center)"
            % (os.path.relpath(path, ROOT), sel.strip())
        )
    return problems


def test_overlay_exit_motion_contract():
    """⑮ 退场动画存在、时长走令牌、摘节点定时器不短于动画，且范围只含底部弹层。"""
    problems = _exit_motion_problems() + _exit_scope_problems()
    assert not problems, "退场时长契约守卫命中：\n  " + "\n  ".join(problems)


def test_exit_motion_guard_catches_violation():
    """守卫的守卫：定时器短于动画 / 写裸时长 / 无退场态 / 令牌缺失，四类都必须抓到；达标不得误报。"""
    import shutil
    d = _guard_tmpdir("exit-motion")
    try:
        tokens_dir = os.path.join(d, "styles", "themes")
        os.makedirs(tokens_dir)
        base_wxss = os.path.join(tokens_dir, "_base.wxss")
        with io.open(base_wxss, "w", encoding="utf-8") as f:
            f.write("page {\n  --dur-exit-scrim: 0.18s ease-in;\n  --dur-exit-panel: 0.22s ease-in;\n}\n")
        motion_dir = os.path.join(d, "utils")
        os.makedirs(motion_dir)
        motion_ts = os.path.join(motion_dir, "motion.ts")
        with io.open(motion_ts, "w", encoding="utf-8") as f:
            f.write("const %s = 120;\n" % EXIT_TIMER_CONST)
        page_dir = os.path.join(d, "pages", "p")
        os.makedirs(page_dir)
        wxss = os.path.join(page_dir, "p.wxss")
        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".m--closing .m-scrim { animation: fade-out var(--dur-exit-scrim) forwards; }\n"
                    ".m--closing .m-panel { animation: down var(--dur-exit-panel) forwards; }\n")

        got = _exit_motion_problems(d)
        assert len(got) == 1 and EXIT_TIMER_CONST in got[0], \
            "定时器短于动画应恰命中 1 条，实得 %s" % got

        with io.open(motion_ts, "w", encoding="utf-8") as f:
            f.write("const %s = 220;\n" % EXIT_TIMER_CONST)
        assert not _exit_motion_problems(d), "等长定时器（令牌达标样本）不得误报"

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".m--closing .m-scrim { animation: fade-out 0.18s ease-in forwards; }\n")
        got = _exit_motion_problems(d)
        assert len(got) == 1 and "裸时长" in got[0], "退场态写裸时长应恰命中 1 条，实得 %s" % got

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".m-panel { animation: up 0.22s ease-out; }\n")
        assert _exit_motion_problems(d), "全仓无退场态必须抓到"

        with io.open(base_wxss, "w", encoding="utf-8") as f:
            f.write("page {\n  --dur-exit-scrim: 0.18s ease-in;\n}\n")
        assert _exit_motion_problems(d), "退场时长令牌缺失（判据集合为空）必须抓到"

        scope_dir = os.path.join(d, "components", "s-modal")
        os.makedirs(scope_dir)
        scope_wxss = os.path.join(scope_dir, "index.wxss")
        with io.open(scope_wxss, "w", encoding="utf-8") as f:
            f.write(".s-modal--closing .s-modal-content { animation: out var(--dur-exit-panel) forwards; }\n")
        got = _exit_scope_problems(d)
        assert len(got) == 1, "退场未排除居中对话框应恰命中 1 条，实得 %s" % got
        with io.open(scope_wxss, "w", encoding="utf-8") as f:
            f.write(".s-modal--closing:not(.s-modal-center) .s-modal-content "
                    "{ animation: out var(--dur-exit-panel) forwards; }\n")
        assert not _exit_scope_problems(d), "显式排除居中对话框不得误报"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ---------------------------------------------------------------------------
# ⑯ 关闭按钮唯一化 + 玻璃族契约（建； 组件化后改造）
#    前身判据 =「全仓关闭按钮必须与 .s-sheet-close 同几何、同字形」，治的是「并存两种样子」；
#    0.5px 描边 + 32rpx 的 ×），workbench 两处却是无描边裸字形（40rpx 的 ✕）→ 老板报障
#     关闭按钮组件化为 s-close（玻璃壳 + 自绘 ✕ + 点击 360° 旋转），三处副本
#    「与基线对账」的判据失去对象。新判据更强，从「不许长得不一样」升级为「不许自造」：
#      ① 唯一化硬零：全仓（除 components/s-close/ 自身）不得出现任何「选择器名含 close 的 wxss 规则」
#         或「class 含 close 的 wxml 节点」——关闭按钮只有一条路 <s-close>（口径同 s-picker 的硬零收敛）。
#      ② 玻璃族契约：s-close 自身必须声明 --nav-cap-bg / --nav-cap-border / --nav-cap-fg 三枚
#         导航胶囊令牌与 backdrop-filter——守卫 ⑫ 只管热区与字色，抓不到「玻璃壳被改回实心白 /
#         磨砂层被删」这类静默脱族。
#    旧判据的整段实现与 CLOSE_GEOM_* / CLOSE_BASELINE_* 常量随基线退休删除（覆盖不追加，铁律 §2.3）。
# ---------------------------------------------------------------------------
CLOSE_OWNER_DIR = os.path.join("miniprogram", "components", "s-close")
CLOSE_GLASS_TOKENS = ("--nav-cap-bg", "--nav-cap-border", "--nav-cap-fg")

_CLOSE_SCAN_SKIP = {"node_modules", "miniprogram_npm", ".build", ".git"}


def _close_uniqueness_problems(root=None, owner_dir=None):
    """⑯-① 除 s-close 自身外，全仓不得自造关闭按钮（wxss 选择器 / wxml class 两条路）。"""
    root = root or os.path.join(ROOT, "miniprogram")
    owner = os.path.normpath(owner_dir or os.path.join(ROOT, CLOSE_OWNER_DIR))
    problems = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _CLOSE_SCAN_SKIP]
        cur = os.path.normpath(dirpath)
        if cur == owner or cur.startswith(owner + os.sep):
            continue
        for fn in sorted(filenames):
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, ROOT)
            if fn.endswith(".wxss"):
                for sel, _body in parse_blocks(read_text(path)):
                    for tok in sorted({t.group(0).lstrip(".") for t in CLOSE_SELECTOR_RE.finditer(sel)}):
                        problems.append(
                            "%s：.%s 是自造关闭按钮——关闭按钮一律用 s-close 组件（%s），"
                            "页面/组件不得再持有 close 样式（守卫 ⑯ 唯一化硬零）"
                            % (rel, tok, CLOSE_OWNER_DIR)
                        )
            elif fn.endswith(".wxml"):
                text = read_text(path)
                for m in re.finditer(r'<[a-zA-Z-]+\b[^>]*\bclass="([^"]*)"', text):
                    for tok in sorted({t.group(0) for t in CLOSE_CLASS_TOKEN_RE.finditer(m.group(1))}):
                        problems.append(
                            '%s：节点 class 含「%s」是自造关闭按钮——改用 <s-close bind:close="…"/>'
                            % (rel, tok)
                        )
    return problems


def _close_glass_contract_problems(wxss_path=None, owner_label=None):
    """⑯-② s-close 必须消费导航胶囊玻璃族令牌并声明 backdrop-filter。"""
    wxss = wxss_path or os.path.join(ROOT, CLOSE_OWNER_DIR, "index.wxss")
    label = owner_label or CLOSE_OWNER_DIR
    if not os.path.isfile(wxss):
        return ["%s/index.wxss 缺失 → 关闭按钮组件不存在（判据集合为空）" % label]
    body = ""
    for sel, blk in parse_blocks(read_text(wxss)):
        if "s-close" in [s.strip().lstrip(".") for s in sel.split(",")]:
            body += blk
    if not body:
        return ["%s/index.wxss 未找到 .s-close 规则 → 判据集合为空" % label]
    problems = []
    for tok in CLOSE_GLASS_TOKENS:
        if "var(%s" % tok not in body:
            problems.append(
                "%s/index.wxss：.s-close 未消费玻璃族令牌 %s —— 关闭按钮是导航胶囊玻璃族成员"
                "（与 s-navbar-back 返回钮同配方），改成实心白/自定义色即与导航区脱族"
                % (label, tok)
            )
    if "backdrop-filter" not in body:
        problems.append(
            "%s/index.wxss：.s-close 未声明 backdrop-filter —— 玻璃壳的磨砂层被删"
            "（无玻璃祖先时整块退化为纯色块，不再有玻璃质感）" % label
        )
    return problems


def test_close_button_is_the_only_close_unit():
    """⑯ 关闭按钮唯一化硬零 + s-close 玻璃族契约。"""
    problems = _close_uniqueness_problems() + _close_glass_contract_problems()
    assert not problems, "关闭按钮唯一化守卫命中：\n  " + "\n  ".join(problems)


def test_close_button_uniqueness_guard_catches_violation():
    """守卫的守卫：wxss 自造规则 / wxml 自造节点 / 组件目录自身，三类都必须判对（不误报）。"""
    import shutil
    d = _guard_tmpdir("close-unique")
    try:
        owner = os.path.join(d, "components", "s-close")
        os.makedirs(owner)
        with io.open(os.path.join(owner, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".s-close {\n  width: 64rpx;\n}\n")
        page = os.path.join(d, "pages", "p")
        os.makedirs(page)
        wxss = os.path.join(page, "p.wxss")
        wxml = os.path.join(page, "p.wxml")

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".ask-close { width: 64rpx; height: 64rpx; }\n")
        with io.open(wxml, "w", encoding="utf-8") as f:
            f.write('<view class="p-head"><s-close bind:close="onClose"/></view>\n')
        got = _close_uniqueness_problems(d, owner)
        assert len(got) == 1 and "ask-close" in got[0], "wxss 自造 close 规则须恰命中 1 条，实得 %s" % got

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".p-head { display: flex; }\n")
        with io.open(wxml, "w", encoding="utf-8") as f:
            f.write('<view class="p-head"><view class="punch-modal-close"><text>×</text></view></view>\n')
        got = _close_uniqueness_problems(d, owner)
        assert len(got) == 1 and "punch-modal-close" in got[0], "wxml 自造 close 节点须恰命中 1 条，实得 %s" % got

        with io.open(wxml, "w", encoding="utf-8") as f:
            f.write('<view class="p-head"><s-close bind:close="onClose"/></view>\n')
        assert not _close_uniqueness_problems(d, owner), "合规写法（组件目录自身 + <s-close>）不得误报"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_close_glass_contract_guard_catches_violation():
    """守卫的守卫：玻璃族令牌缺失 / backdrop-filter 缺失 / .s-close 规则整体缺失，三类都必须抓到。"""
    import shutil
    d = _guard_tmpdir("close-glass")
    try:
        owner = os.path.join(d, "components", "s-close")
        os.makedirs(owner)
        wxss = os.path.join(owner, "index.wxss")
        ok = (".s-close {\n"
              "  background: var(--nav-cap-bg, rgba(255, 255, 255, 0.85));\n"
              "  border: 0.5px solid var(--nav-cap-border, rgba(0, 0, 0, 0.12));\n"
              "  color: var(--nav-cap-fg, #191819);\n"
              "  backdrop-filter: blur(var(--glass-nav-blur, 5px)) saturate(var(--glass-saturate, 180%));\n"
              "}\n")
        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(ok)
        assert not _close_glass_contract_problems(wxss, d), "齐备的玻璃族样本不得误报"

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(ok.replace("var(--nav-cap-bg, rgba(255, 255, 255, 0.85))", "var(--white)"))
        got = _close_glass_contract_problems(wxss, d)
        assert len(got) == 1 and "--nav-cap-bg" in got[0], "缺玻璃底令牌须恰命中 1 条，实得 %s" % got

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(ok.replace(
                "  backdrop-filter: blur(var(--glass-nav-blur, 5px)) saturate(var(--glass-saturate, 180%));\n", ""))
        got = _close_glass_contract_problems(wxss, d)
        assert len(got) == 1 and "backdrop-filter" in got[0], "缺磨砂层须恰命中 1 条，实得 %s" % got

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".s-close-x {\n  width: 32rpx;\n}\n")
        assert _close_glass_contract_problems(wxss, d), ".s-close 规则缺失必须 fail-closed"

        os.remove(wxss)
        assert _close_glass_contract_problems(wxss, d), "组件 wxss 缺失必须 fail-closed"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def _close_button_token_aa_problems():
    """⑫-AA：关闭按钮前景 token（--nav-cap-fg）须在自身玻璃底（--nav-cap-bg）合成色上全主题达 AA。

    判据复用对比度守卫（tests/test_theme_contrast.py）的合成算法：玻璃是半透明的，
    观感色 = 玻璃色按 alpha 合成到画布上，直接把玻璃色当背景判会得出错误结论。
    本用例只锁「关闭按钮取的那对 token 真的够读」，与 G-C2 的全量配对守卫互补——
    G-C2 的判据表在 test_theme_contrast.py（该文件由对比度域维护），此处不复制算法。
    2026-09-18 组件化后配对由「--text-secondary × --glass-panel」换为「--nav-cap-fg × --nav-cap-bg」：
    关闭按钮已是导航胶囊玻璃族成员，底与字色同属一组 token（组内配对，随主题整体切换）。
    """
    sys.path.insert(0, os.path.join(ROOT, "tests"))
    from test_theme_contrast import (  # noqa: E402
        MIN_RATIO, glass_contrast_failures, load_tokens, theme_names,
    )
    themes = theme_names()
    if not themes:
        return ["主题集为空：判据失效（无法证明关闭按钮字色可读）"]
    problems = []
    for theme in themes:
        for fg_tok, glass_tok, fg, bg, ratio, missing in glass_contrast_failures(
            load_tokens(theme),
            pairs=(("--nav-cap-fg", "--nav-cap-bg"),),
            min_ratio=MIN_RATIO,
        ):
            if missing:
                problems.append("%s：%s 未定义（关闭按钮字色缺 token）" % (theme, missing))
            else:
                problems.append(
                    "%s：%s(%s) 压在 %s 合成色(%s) 上仅 %.2f:1 < %.1f —— 关闭按钮字色不可读"
                    % (theme, fg_tok, fg, glass_tok, bg, ratio, MIN_RATIO)
                )
    return problems


def test_close_button_color_token_meets_aa_on_glass():
    """⑫-AA 关闭按钮字色在自身玻璃底上全主题达 AA（修的是颜色值，不是「换了个 token」）。"""
    problems = _close_button_token_aa_problems()
    assert not problems, "关闭按钮字色对比度守卫命中：\n  " + "\n  ".join(problems)


# ======================================================================
# ⑰ 可点快捷标签（s-chip）的可辨性 + demo/组件 token 同源（建）
#   底色取 --bg-control，而 neutral（墨玉）主题把 canvas/surface/control 三档都定为 #FFFFFF：
#   无描边无阴影时白胶囊叠白底完全不可辨。同族漂移＝demo 生成器曾自持 rgba 底 + 硬编码描边，
#   出现「审 demo 通过 ≠ 真机成立」。裁定＝组件补 var(--shadow-inset)
#   一档描边，demo 口径反向收编为真（两侧同 token，禁字面值）。
# ======================================================================

DEMO_GEN_PATH = os.path.join(ROOT, "scripts", "gen_component_demo.py")


def _chip_visibility_problems(comp_dir=None, demo_path=None):
    """⑰：s-chip 描边载体 + 底色 token + demo 版同 token + 各主题 --shadow-inset 存在。"""
    rules = _comp_wxss_rules("s-chip", comp_dir)
    body = rules.get(".s-chip", "")
    if not body:
        return ["s-chip 未声明 .s-chip 规则（组件被改名/删除 → 判据失效）"]

    problems = []
    if "var(--shadow-inset)" not in (parse_prop(body, "box-shadow") or ""):
        problems.append(
            ".s-chip 缺 box-shadow: var(--shadow-inset) —— 纯白主题下底色与页面底同值，无载体即不可辨")
    if "var(--bg-control)" not in (parse_prop(body, "background") or ""):
        problems.append(".s-chip 底色未走 var(--bg-control) token")

    sys.path.insert(0, os.path.join(ROOT, "tests"))
    from test_theme_contrast import load_tokens, theme_names  # noqa: E402
    themes = theme_names()
    if not themes:
        problems.append("主题集为空：判据失效")
    for theme in themes:
        if "--shadow-inset" not in load_tokens(theme):
            problems.append("%s 主题缺 --shadow-inset（该主题下描边会静默失效）" % theme)

    demo = read_text(demo_path or DEMO_GEN_PATH)
    m = re.search(r"^\.s-chip \{[^}]*\}", demo, re.M)
    if not m:
        problems.append("demo 生成器未定位到 .s-chip 规则（判据失效）")
    else:
        line = m.group(0)
        if "var(--shadow-inset)" not in line:
            problems.append("demo 版 .s-chip 缺 var(--shadow-inset)（与组件不同源）")
        if "var(--bg-control)" not in line:
            problems.append("demo 版 .s-chip 底色未走 var(--bg-control)")
        for prop in ("background", "box-shadow"):
            val = parse_prop(line, prop) or ""
            if "rgba(" in val or re.search(r"#[0-9A-Fa-f]{3,8}", val):
                problems.append("demo 版 .s-chip 的 %s 用字面值（%s）→ 与组件口径必然漂移" % (prop, val))
    return problems


def test_s_chip_visible_on_white_theme():
    """⑰ s-chip 必须有 token 描边载体，且 demo 版与组件同 token、各主题 token 齐备。"""
    problems = _chip_visibility_problems()
    assert not problems, "s-chip 可辨性守卫命中：\n  " + "\n  ".join(problems)


def test_s_chip_visibility_guard_catches_violation():
    """守卫的守卫：白底无描边 + demo 自持 rgba → 两类漂移都必须抓到。"""
    import shutil
    d = _guard_tmpdir("chip-visibility")
    try:
        os.makedirs(os.path.join(d, "s-chip"))
        wxss = os.path.join(d, "s-chip", "index.wxss")
        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".s-chip {\n  background: var(--bg-control);\n}\n")
        got = _chip_visibility_problems(d, os.path.join(ROOT, "scripts", "gen_component_demo.py"))
        assert any("--shadow-inset" in p for p in got), "组件缺描边须抓到，实得 %s" % got

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".s-chip {\n  background: var(--bg-control);\n  box-shadow: var(--shadow-inset);\n}\n")
        fake_demo = os.path.join(d, "demo.py")
        with io.open(fake_demo, "w", encoding="utf-8") as f:
            f.write(".s-chip { background: rgba(255,255,255,.82);"
                    " box-shadow: inset 0 0 0 0.5px rgba(129,148,163,.16); }\n")
        got = _chip_visibility_problems(d, fake_demo)
        assert any("demo 版" in p for p in got), "demo 自持字面值须抓到，实得 %s" % got

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".other { background: var(--bg-control); }\n")
        assert _chip_visibility_problems(d, fake_demo), ".s-chip 规则缺失必须 fail-closed"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ---- ⑰ 覆盖面扩展 A（色值面，建；来源 docs/方案/-小裁定六项收口批.md §9）----
#   原状：⑰ 的「demo 禁字面色值」恒只查 `.s-chip` 一条规则，同文件 `.s-filter-chip` 仍写
#   `rgba(255,255,255,.82)` + `--shadow-1`。逐条 grep 真组件 wxss 取证后收 token：
#   组件 `s-filter/index.wxss` 的 `.s-filter-pill` 早就是 `var(--bg-control)` + `var(--shadow-inset)`
#   （组件注释原文：「neutral（墨玉）把 --bg-control 与 --bg-canvas 同定为纯白且 --shadow-1 为 none，
#   未选中胶囊在该主题白压白不可辨」）→ demo 版自持 rgba 属「审 demo 通过 ≠ 真机成立」同款漂移。
#
#   为什么要一张映射表：demo 侧沿用手写短名 `.s-filter-chip`，真组件类名是 `.s-filter-pill`，
#   ⑰b 的判据是「同名才比」（`cls not in comp` 即跳过）→ 类名不同名的规则 ⑰b 永远看不见，
#   本表把「demo 规则 → 真组件规则」显式锚上，按 ⑰ 口径逐条判底色/载体 token 与字面量。
#   口径＝甲（扩覆盖面 + 逐条收既有 token）与乙（demo 专属装饰不入单源、写明边界）并按取证落地：
#   真组件有对应规则的收 token 并拦字面值，纯演示装饰（下表列明证据）不硬塞档位、不拦红。
#
#   覆盖面边界（逐条取证，禁凭印象；表外即不拦，避免把 demo 专属装饰误判为违规）：
#     · 已入本表（组件视觉契约的 demo 版）：.s-chip ← s-chip/.s-chip、
#       .s-filter-chip ← s-filter/.s-filter-pill（两条判据同档：底 --bg-control + 载体 --shadow-inset）
#     · 不入本表·已由 ⑰b 覆盖（组件里类名逐字相同）：.s-chip-active / .s-chip-disabled /
#       .s-filter-active（grep：三者在 miniprogram/components/s-chip|s-filter/index.wxss 同名存在）
#     · 不入本表·demo 专属装饰（组件 wxss 里逐条 grep 0 命中＝真组件无对应规则，拦了即误报，
#       故不硬塞 token，采乙口径写明边界）：
#       - .pm-chip / .pm-vlbl / .pm-row / .pm-btn / .pm-mini —— 参数矩阵表头装饰，只由生成器
#         的 build_params_matrix() 产出（grep miniprogram/components 0 命中；当前已全走 token）
#       - .phone-chip / .phone-* / .sub-pill / .section-capsule / .s-icon-chip —— 右侧手机预览
#         模拟区与卡片标题胶囊，属展示 chrome 而非组件转译（grep miniprogram/components 0 命中；
#         .s-icon-chip 另注：仅几何声明、无色彩属性，即便入表也无从判色）
#       - .view-tab* / .theme-mini / .rec-badge —— 与 pages/demo / pages/review / pages/mine 的
#         **页面级**同名样式同源（属页面样式面，非 s-* 组件契约）→ 不在 ⑰/⑰b 的同源判据面内
_DEMO_CHIP_FAMILY = (
    # (demo 生成器规则, 组件目录, 组件规则, ((属性, 必走 token), ...))
    # 首条 .s-chip 与 _chip_visibility_problems 的 demo 段判据重合，是刻意的：chip 族的
    # 「底 + 载体」口径单源在本表（新增 chip 只加一行），⑰ 原函数继续管 s-chip 的逐主题 token 齐备。
    (".s-chip", "s-chip", ".s-chip",
     (("background", "--bg-control"), ("box-shadow", "--shadow-inset"))),
    (".s-filter-chip", "s-filter", ".s-filter-pill",
     (("background", "--bg-control"), ("box-shadow", "--shadow-inset"))),
)
_DEMO_CHIP_HEX = re.compile(r"#[0-9A-Fa-f]{3,8}")


def _demo_rule_body(src, cls):
    """demo 生成器源码里的单条规则体（`.cls { ... }`，规则间不得嵌套）。"""
    m = re.search(r"^%s\s*\{([^}]*)\}" % re.escape(cls), src, re.M)
    return m.group(1) if m else None


def _demo_chip_family_problems(comp_dir=None, demo_path=None):
    """⑰ 扩展 A：demo chip 族每条规则须与真组件同 token，禁自持 rgba/hex。"""
    src = read_text(demo_path or DEMO_GEN_PATH)
    problems = []
    for demo_cls, comp, comp_cls, binds in _DEMO_CHIP_FAMILY:
        body = _demo_rule_body(src, demo_cls)
        if body is None:
            problems.append("demo 生成器未定位到 %s 规则（判据失效：规则被改名/挪位即静默失守）" % demo_cls)
            continue
        wxss = os.path.join(comp_dir or COMP_DIR, comp, "index.wxss")
        cbody = _comp_wxss_rules(comp, comp_dir).get(comp_cls, "") if os.path.exists(wxss) else ""
        if not cbody:
            problems.append("真组件 %s 无 %s 规则（映射表 _DEMO_CHIP_FAMILY 失效：组件改名/删除，须同步）"
                            % (comp, comp_cls))
        for prop, token in binds:
            cval = parse_prop(cbody, prop) if cbody else None
            if cval is None or token not in cval:
                problems.append("真组件 %s 的 %s 不再持有 var(%s)（判据锚点漂移：组件口径已变，demo 侧须同步复核）"
                                % (comp_cls, prop, token))
            val = parse_prop(body, prop)
            if not val:
                problems.append("demo 版 %s 缺 %s 声明（chip 族的底色/载体不得留空，留空即白压白）" % (demo_cls, prop))
                continue
            if "rgba(" in val or _DEMO_CHIP_HEX.search(val):
                # var() 兜底一并禁：demo :root 恒定义全量 token，兜底是死代码，留着就会把真漂移盖住
                problems.append("demo 版 %s 的 %s 自持字面色值（%s）→ 与组件口径必然漂移（审 demo 通过 ≠ 真机成立）"
                                % (demo_cls, prop, val))
            elif token not in val:
                problems.append("demo 版 %s 的 %s 未走 var(%s)（%s）→ 与真组件 %s 不同源"
                                % (demo_cls, prop, token, val, comp_cls))
    return problems


def test_demo_chip_family_uses_tokens():
    """⑰ 扩展 A：demo chip 族（.s-chip / .s-filter-chip）底色与载体必须收进 token。"""
    problems = _demo_chip_family_problems()
    assert not problems, "demo chip 族色值守卫命中：\n  " + "\n  ".join(problems)


def test_demo_chip_family_guard_catches_violation():
    """守卫的守卫：自持 rgba / 载体引错 token / demo 规则缺失 / 组件锚点漂移 四类都必须抓到。"""
    import shutil
    d = _guard_tmpdir("demo-chip-family")
    try:
        for comp, cls in (("s-chip", ".s-chip"), ("s-filter", ".s-filter-pill")):
            os.makedirs(os.path.join(d, comp))
            with io.open(os.path.join(d, comp, "index.wxss"), "w", encoding="utf-8") as f:
                f.write("%s {\n  background: var(--bg-control);\n  box-shadow: var(--shadow-inset);\n}\n" % cls)
        demo = os.path.join(d, "demo.py")

        def _write_demo(filter_bg="var(--bg-control)", filter_shadow="var(--shadow-inset)",
                       with_filter=True):
            lines = [".s-chip { background: var(--bg-control); box-shadow: var(--shadow-inset); }"]
            if with_filter:
                lines.append(".s-filter-chip { background: %s; box-shadow: %s; }" % (filter_bg, filter_shadow))
            with io.open(demo, "w", encoding="utf-8") as f:
                f.write("\n".join(lines) + "\n")

        _write_demo()
        assert not _demo_chip_family_problems(d, demo), "同 token 样本不得误报"

        _write_demo(filter_bg="rgba(255,255,255,.82)")
        got = _demo_chip_family_problems(d, demo)
        assert any(".s-filter-chip" in p and "自持字面色值" in p for p in got), \
            "demo 侧 rgba 自持须抓到，实得 %s" % got

        _write_demo(filter_shadow="var(--shadow-1)")
        got = _demo_chip_family_problems(d, demo)
        assert any("--shadow-inset" in p for p in got), "载体引错 token 须抓到，实得 %s" % got

        _write_demo(with_filter=False)
        got = _demo_chip_family_problems(d, demo)
        assert any(".s-filter-chip 规则" in p and "判据失效" in p for p in got), \
            "demo 规则缺失必须 fail-closed，实得 %s" % got

        with io.open(os.path.join(d, "s-filter", "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".s-filter-pill {\n  background: var(--ink);\n  box-shadow: var(--shadow-inset);\n}\n")
        _write_demo()
        got = _demo_chip_family_problems(d, demo)
        assert any("锚点漂移" in p for p in got), "组件侧不再持有锚 token 须报警，实得 %s" % got
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ---- ⑰ 覆盖面扩展 B（取源面，建；来源同上 §9 子项①）：小节显式声明源组件 ----
#   原状：card() 的参数矩阵按「小节标题首个 ` · ` 前的组件名」取源，于是
#   「s-cell-group · s-cell · …」这类同族合并小节自始由 group 渲染，s-cell 的 props
#   （本批新增 desc/card + 既有 hasIconSlot/flush）在 demo 里静默缺席 → 设计变更链
#   「组件 → component-demo → 上线」的 demo 一环对该组件失真。
#   裁定口径＝甲：小节显式声明取源（card(..., source="a, b")），判据＝标题前缀里逐段并列的
#   组件名必须全部进 source=，且声明的组件 ts 真能产出矩阵（禁「声明了但取空」的新失效形态）。
#   不取乙（为 s-cell 单立小节）＝同族合并展示是设计意图，拆小节只是绕开取源缺陷；不取丙
#   （文档记「props 需人工核」）＝人工核不是判据，同族缺陷会复发（本条守卫即防复发）。
#
#   判据为什么走静态源码（ast）而不是 import 生成器：gen_component_demo.py 顶层直接写盘
#   （`with open(OUT, "w")`），import 即覆盖 docs/design/ 生成物 → 守卫必须无副作用。
#   只认「前缀整段是组件 id」的连续段：描述段里顺带提及的组件（如 s-tabs 小节文字提到 s-badge、
#   s-fab 小节提到 s-ai-fab）另有自己的小节，一并取源会重复渲染 → 不入本判据（s-ai-fab 的
#   props 余面已记入待办，属同族第二项，见本批报告遗留疑点）。
_DEMO_CARD_MULTI = re.compile(r"s-[a-z0-9]+(?:-[a-z0-9]+)*")


def _cap_leading_components(cap):
    """小节标题前缀里逐段整段等于组件 id 的连续段（生成器 _cap_leading_components 的等价实现）。"""
    lead = []
    for seg in cap.split(" · "):
        seg = seg.strip()
        if _DEMO_CARD_MULTI.fullmatch(seg):
            lead.append(seg)
        else:
            break
    return lead


def _demo_section_source_problems(gen_path=None, comps_dir=None):
    """⑰ 扩展 B：并列多组件的小节必须显式声明全部取源，且声明的组件确有 properties。"""
    import ast
    path = gen_path or DEMO_GEN_PATH
    base = comps_dir or COMP_DIR
    try:
        tree = ast.parse(read_text(path))
    except (SyntaxError, ValueError) as exc:
        return ["demo 生成器无法解析（判据失效）：%s" % exc]
    problems = []
    seen_multi = 0
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "card"):
            continue
        cap = node.args[0] if node.args else None
        if not (isinstance(cap, ast.Constant) and isinstance(cap.value, str)):
            problems.append("第 %s 行 card() 小节标题非常量字符串，取源无法核对（判据失效）"
                            % getattr(node, "lineno", "?"))
            continue
        lead = _cap_leading_components(cap.value)
        kw = [k for k in node.keywords if k.arg == "source"]
        declared = []
        if kw:
            value = kw[0].value
            raw = [value.value] if isinstance(value, ast.Constant) else \
                [e.value for e in getattr(value, "elts", []) if isinstance(e, ast.Constant)]
            for item in raw:
                for one in str(item).split(","):
                    one = one.strip()
                    if one and one not in declared:
                        declared.append(one)
        if len(lead) > 1:
            seen_multi += 1
            missing = [c for c in lead if c not in declared]
            if not declared:
                problems.append("小节 %r 并列组件 %s 未声明 source= → 矩阵只取 %s，其余组件 props 在 demo 静默消失"
                                % (cap.value, lead, lead[0]))
            elif missing:
                problems.append("小节 %r 的组件 %s 未进 source 取源声明 %s" % (cap.value, missing, declared))
        for comp in declared:
            comp_dir = os.path.join(base, comp)
            if not os.path.isdir(comp_dir):
                problems.append("小节 %r 的 source 声明 %s 在 miniprogram/components 下不存在（拼错即静默空矩阵）"
                                % (cap.value, comp))
                continue
            ts = read_text(os.path.join(comp_dir, "index.ts"))
            m = re.search(r"properties:\s*\{(.*?)\n\s*\}", ts, re.S)
            if not m or not re.search(r"^\s{4}\w+:\s*\{", m.group(1), re.M):
                problems.append("小节 %r 的 source 声明 %s 产不出参数矩阵（ts 无 properties 行）"
                                % (cap.value, comp))
    if not seen_multi:
        problems.append("未发现任何并列多组件小节：判据锚点失效（生成器小节写法变了，须复核本守卫）")
    return problems


def test_demo_section_source_declared():
    """⑰ 扩展 B：demo 小节并列的每个组件都要进参数矩阵取源（s-cell 的 props 必须可见）。"""
    problems = _demo_section_source_problems()
    assert not problems, "demo 小节取源守卫命中：\n  " + "\n  ".join(problems)


def test_demo_section_source_guard_catches_violation():
    """守卫的守卫：未声明 source / 漏声明 / 声明不存在的组件 三类都必须抓到，同源自证不误报。"""
    import shutil
    d = _guard_tmpdir("demo-section-source")
    try:
        comps = os.path.join(d, "components")
        for comp, body in (("s-cell", "title"), ("s-cell-group", "title"), ("s-blank", "")):
            os.makedirs(os.path.join(comps, comp))
            with io.open(os.path.join(comps, comp, "index.ts"), "w", encoding="utf-8") as f:
                f.write("Component({\n  properties: {\n"
                        + ("    %s: { type: String, value: '' },\n" % body if body else "")
                        + "  }\n});\n")
        gen = os.path.join(d, "gen.py")

        def _write(text):
            with io.open(gen, "w", encoding="utf-8") as f:
                f.write(text)

        _write('card("s-cell-group · s-cell · 图标+标题", "<i/>", source="s-cell-group, s-cell")\n')
        assert not _demo_section_source_problems(gen, comps), "显式声明且组件真实，不得误报"

        _write('card("s-cell-group · s-cell · 图标+标题", "<i/>")\n')
        got = _demo_section_source_problems(gen, comps)
        assert any("未声明 source" in p for p in got), "截断取源（本批修的正是它）须抓到，实得 %s" % got

        _write('card("s-cell-group · s-cell · 图标+标题", "<i/>", source="s-cell-group")\n')
        got = _demo_section_source_problems(gen, comps)
        assert any("未进 source 取源声明" in p for p in got), "漏声明 s-cell 须抓到，实得 %s" % got

        _write('card("s-cell-group · s-cell · 图标+标题", "<i/>", source="s-cell-group, s-ghost")\n')
        got = _demo_section_source_problems(gen, comps)
        assert any("不存在" in p for p in got), "声明不存在的组件须抓到，实得 %s" % got

        _write('card("s-cell-group · s-cell · 图标+标题", "<i/>", source="s-cell-group, s-blank")\n')
        got = _demo_section_source_problems(gen, comps)
        assert any("产不出参数矩阵" in p for p in got), "声明了却取空（静默失效新形态）须抓到，实得 %s" % got
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ======================================================================
# ⑰b demo/组件色口径全量同源守卫（建）
#   ⑰ 只覆盖 s-chip 一个组件；实测其余 s-* 组件有 25 处色属性口径漂移——最硬的一处是
#   .s-check-mark 在 black-red / red-obsidian 下 demo 写 background: var(--ink) + color:
#   var(--white)，而该两主题 --ink = --white = #FFFFFF → 1.00:1 **完全不可见**（真实组件
#   5.41:1）。另有 .s-tag / .s-rule-note 等至今仍持有组件早已判为失效的字面量
#   （组件注释： 修复「原白 80% / 66% 半透明底深色主题下 1.18:1 / 1.1:1 失效」）。
#   把 ⑰ 的「两侧同 token，禁字面值」从 s-chip 泛化到全部 s-*。
#
#   判据 = 「token 名序列 + 字面量集合（排除 var() 兜底）」两侧一致。三条边界都有实测依据：
#     ① 排除 var() 兜底 → 容忍 `var(--x)` 与 `var(--x, <fallback>)` 的写法差。demo 的 :root
#        有 px 覆盖层 + 每个 .theme-* 全量 px 化，全 token 已定义，兜底恒不生效、留着只是噪声。
#     ② 只比 token 名与字面量、不比几何 → 容忍 demo 的 px 与组件的 rpx（如 .s-button-mini-solid
#        阴影 3px vs 3rpx）。单位差异不属主题色口径；若强行比整串会把它误判为漂移。
#     ③ 只比色属性 → border-radius / font-size 等几何项不判。
#   组件侧解析走 parse_blocks（已内建去注释）；demo 侧是 .py 源码，须自行剥 /* */。
# ======================================================================

DEMO_COLOR_PROPS = frozenset({
    "color", "background", "background-color", "border", "border-color",
    "border-top-color", "box-shadow", "outline", "fill", "stroke",
    "text-shadow", "background-image",
})
_DEMO_RULE = re.compile(r"^\.([\w-]+)\s*\{([^}]*)\}", re.M | re.S)
_DEMO_PROP = re.compile(r"([-\w]+)\s*:\s*([^;]+)")
_DEMO_VAR_TOK = re.compile(r"var\(\s*(--[\w-]+)")
_DEMO_VAR_FB = re.compile(r"var\(\s*(--[\w-]+)\s*,(?:[^()]|\([^()]*\))*\)")
_DEMO_HEX = re.compile(r"#[0-9A-Fa-f]{3,8}\b")
_DEMO_RGBA = re.compile(r"rgba?\([^)]*\)")


def _demo_color_key(value):
    """色口径指纹 = (token 名序列, 字面量集合)；剥 var() 兜底 + 归一空白/大小写/`0.` 写法。"""
    bare = _DEMO_VAR_FB.sub("", value)
    toks = tuple(dict.fromkeys(_DEMO_VAR_TOK.findall(value)))
    lits = {
        re.sub(r"(?<![\d.])0\.", ".", re.sub(r"\s+", "", x).lower())
        for x in _DEMO_HEX.findall(bare) + _DEMO_RGBA.findall(bare)
    }
    return toks, frozenset(lits)


def _demo_color_drift_problems(comp_dir=None, demo_path=None):
    """⑰b：每个 s-* 组件类，demo 侧与组件侧的色属性须口径同源。"""
    base = comp_dir or COMP_DIR
    comp = {}
    for name in sorted(os.listdir(base)):
        path = os.path.join(base, name, "index.wxss")
        if not os.path.exists(path):
            continue
        for sel, body in parse_blocks(read_text(path)):
            sel = sel.strip()
            if not re.fullmatch(r"\.[\w-]+", sel):
                continue
            for m in _DEMO_PROP.finditer(body):
                comp.setdefault(sel[1:], {})[m.group(1)] = m.group(2).strip()

    demo_src = re.sub(r"/\*.*?\*/", "", read_text(demo_path or DEMO_GEN_PATH), flags=re.S)
    problems = []
    for m in _DEMO_RULE.finditer(demo_src):
        cls, body = m.group(1), m.group(2)
        if not cls.startswith("s-") or cls not in comp:
            continue
        for pm in _DEMO_PROP.finditer(body):
            prop, val = pm.group(1), pm.group(2).strip()
            if prop not in DEMO_COLOR_PROPS:
                continue
            cval = comp[cls].get(prop)
            if cval is None:
                continue
            if _demo_color_key(val) != _demo_color_key(cval):
                problems.append(
                    ".%s 的 %s 与组件不同源：demo=%s / 组件=%s（跑 "
                    "python tools/canon_orchestrator.py --all 不会修此漂移，须改生成器源码）"
                    % (cls, prop, val, cval))
    return problems


def test_demo_color_parity_with_components():
    """⑰b 全量 s-*：demo 生成器色属性须与组件 wxss 口径同源（禁自持字面量/引错 token）。"""
    problems = _demo_color_drift_problems()
    assert not problems, "demo/组件色口径漂移 %d 处：\n  " % len(problems) + "\n  ".join(problems)


def test_demo_color_parity_guard_catches_violation():
    """守卫的守卫：自持字面量 / token 槽位漂移 / 注释含半角冒号 三类都必须抓到。"""
    import shutil
    d = _guard_tmpdir("demo-color-parity")
    try:
        os.makedirs(os.path.join(d, "s-demo"))
        wxss = os.path.join(d, "s-demo", "index.wxss")
        demo = os.path.join(d, "demo.py")

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".s-demo {\n  background: var(--bg-surface);\n}\n")
        with io.open(demo, "w", encoding="utf-8") as f:
            f.write(".s-demo { background: var(--bg-surface); }\n")
        assert not _demo_color_drift_problems(d, demo), "同源样本不得误报"

        with io.open(demo, "w", encoding="utf-8") as f:
            f.write(".s-demo { background: rgba(255,255,255,.8); }\n")
        got = _demo_color_drift_problems(d, demo)
        assert any("不同源" in p for p in got), "demo 自持字面量须抓到，实得 %s" % got

        with io.open(demo, "w", encoding="utf-8") as f:
            f.write(".s-demo { background: var(--ink); }\n")
        assert _demo_color_drift_problems(d, demo), "token 槽位漂移须抓到"

        with io.open(demo, "w", encoding="utf-8") as f:
            f.write(".s-demo { background: var(--bg-surface); color: var(--ink); }\n")
        assert not _demo_color_drift_problems(d, demo), "demo 多出的属性无组件对照，不判漂移"

        with io.open(wxss, "w", encoding="utf-8") as f:
            f.write(".s-demo {\n  background: var(--bg-surface); /* 白字 1.18:1 失效 */\n"
                    "  color: var(--text);\n}\n")
        got = _demo_color_drift_problems(d, demo)
        assert any(" color " in p for p in got), (
            "注释含半角冒号时后续声明不得被吞（回归：属性正则 [^;]+ 贪婪吞声明），实得 %s" % got)

        with io.open(demo, "w", encoding="utf-8") as f:
            f.write(".s-demo { background: var(--bg-surface); color: var(--text); }\n")
        assert not _demo_color_drift_problems(d, demo), "注释与兜底写法差不得误报"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ======================================================================
# ⑱ confirm 弹窗硬契约（老板三问裁定建）
#   起因（三问）：① 确定按钮有的实心有的空心；② 按钮序与设计稿/H5 惯例相反；③ 输入法
#   （键盘 + 工具条）整体盖住按钮行。
#   裁定：a. 形态统一——确定恒实心 brand、取消恒 ghost 描边；`danger` 参数从 confirm 弹窗
#   退休（品牌色即红色，实心/空心再承载危险语义必与主题色混淆），危险语义交给文案；
#   b. 按钮序——取消左 / 确定右；c. 键盘避让——s-dialog 最小抬升（包裹层 padding，几何
#   推导见 index.ts `_kbPad`）+ 弹层 textarea 关系统顶起；原生 `wx.showModal` 全收敛归零。
#   三条扫描面：组件契约（s-dialog 三件套 + confirm-behavior.ts）／弹窗调用面（$confirm
#   选项禁 danger、禁 `_cf.danger`）／全仓（`wx.showModal(` 硬零）。
# ======================================================================

_MP_ROOT = os.path.join(ROOT, "miniprogram")
_MP_SKIP_DIRS = {"node_modules", "miniprogram_npm", ".build", ".git"}


def _iter_mp(*exts, root=None):
    """迭代 miniprogram 生产文件（目录口径同 ⑪-b：跳过 node_modules 等构建/第三方树）。"""
    for dirpath, dirnames, filenames in os.walk(root or _MP_ROOT):
        dirnames[:] = [d for d in dirnames if d not in _MP_SKIP_DIRS]
        for fn in sorted(filenames):
            if fn.endswith(tuple(exts)):
                yield os.path.join(dirpath, fn)


def _strip_ts(text):
    """剥 TS 注释（保留换行数，便于报行号）；字符串内的注释符号不判定（守卫够用）。"""
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    return re.sub(r"//[^\n]*", "", text)


def _strip_wxml(text):
    text = re.sub(r"<!--.*?-->", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    return text


def _paren_args(src, open_idx):
    """src[open_idx] == '(' 起，返回到配平右括号之间的实参文本（字符串内的括号不特殊处理）。"""
    depth = 0
    for i in range(open_idx, len(src)):
        ch = src[i]
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
            if depth == 0:
                return src[open_idx + 1:i]
    return src[open_idx + 1:]


def _dialog_contract_problems(comp_dir=None, behavior_path=None, mp_root=None):
    """⑱：confirm 弹窗契约（形态统一 / 按钮序 / 键盘避让 / 原生弹窗归零）。"""
    base = comp_dir or os.path.join(COMP_DIR, "s-dialog")
    behavior = behavior_path or os.path.join(ROOT, "miniprogram", "utils", "confirm-behavior.ts")
    root = mp_root or _MP_ROOT
    problems = []

    wxml = _strip_wxml(read_text(os.path.join(base, "index.wxml")))
    ts = _strip_ts(read_text(os.path.join(base, "index.ts")))
    wxss = read_text(os.path.join(base, "index.wxss"))

    # ② 按钮序：DOM 行序即视觉序（actions 用 grid 等宽列，无显式 order）
    cancel_at, confirm_at = wxml.find('bind:tap="onCancel"'), wxml.find('bind:tap="onConfirm"')
    if cancel_at < 0 or confirm_at < 0:
        problems.append("s-dialog wxml 缺 onCancel/onConfirm 绑定 → 按钮契约无从判定")
    elif cancel_at > confirm_at:
        problems.append("s-dialog 按钮序反了：取消须在确定左侧（对齐设计稿与平台惯例）")

    # ① 形态统一：确定恒实心 primary、取消恒 ghost；danger 参数退休
    buttons = re.findall(r"<s-button\b[^>]*>", wxml, re.S)

    def _btn(bind):
        for tag in buttons:
            if bind in tag:
                return tag
        return ""

    def _type_of(tag):
        m = re.search(r'type="([^"]*)"', tag)
        return m.group(1) if m else None

    confirm_tag, cancel_tag = _btn("onConfirm"), _btn("onCancel")
    if _type_of(confirm_tag) != "primary":
        problems.append(
            "s-dialog 确定按钮须硬写 type=\"primary\"（恒实心品牌红）——实得 %r；"
            "danger 参数已退休，禁按调用方选项切换形态" % _type_of(confirm_tag))
    if _type_of(cancel_tag) != "ghost":
        problems.append("s-dialog 取消按钮须恒 type=\"ghost\"（描边弱化）——实得 %r" % _type_of(cancel_tag))
    if cancel_tag and not re.search(r'wx:if="\{\{\s*showCancel\s*\}\}"', cancel_tag):
        problems.append("s-dialog 取消按钮须由 showCancel 条件渲染（单按钮弹窗占满整行）")
    if re.search(r"\bdanger\b", wxml) or re.search(r"\bdanger\b", ts):
        problems.append("s-dialog 组件内再现 danger 引用（2026-09-27 裁定退休：危险语义交给文案）")

    # ③ 键盘避让：抬升层承载 padding；transform 会建 backdrop root → iOS 玻璃失效
    kbwrap = None
    for sel, body in parse_blocks(wxss):
        if sel.strip() == ".s-dialog-kbwrap":
            kbwrap = body
    if kbwrap is None:
        problems.append("s-dialog wxss 缺 .s-dialog-kbwrap 规则 → 抬升量无处承载")
    else:
        if not re.search(r"display\s*:\s*block", kbwrap):
            problems.append(".s-dialog-kbwrap 须显式 display:block（宿主样式漂移防护）")
        if "transform" in kbwrap:
            problems.append(".s-dialog-kbwrap 禁 transform 抬升（变换祖先建 backdrop root，iOS 面板玻璃失效）")

    if not re.search(r'class="s-dialog-kbwrap"\s+style="\{\{kbStyle\}\}"', wxml):
        problems.append("s-dialog 抬升量未挂包裹层行内样式（kbStyle）→ 键盘避让不生效")
    if not re.search(r'adjust-position="\{\{\s*false\s*\}\}"', wxml):
        problems.append("s-dialog 弹层 textarea 未关系统顶起（adjust-position=false）→ 与自身抬升双重位移")
    if "onKeyboardHeightChange" not in ts:
        problems.append("s-dialog 未注册键盘高度监听 → 键盘弹起不避让")
    if re.search(r"offKeyboardHeightChange\s*\(\s*\)", ts):
        problems.append("s-dialog 无参 offKeyboardHeightChange() = 拔掉全进程监听，须传本实例回调")
    if "boundingClientRect" not in ts:
        problems.append("s-dialog 未实测面板高 → 最小抬升只能靠预估（量不到时的回退见 _kbPad）")

    # confirm-behavior：danger 参数退休，弹窗数据面不含 danger
    behavior_src = _strip_ts(read_text(behavior))
    if re.search(r"\bdanger\b", behavior_src):
        problems.append("utils/confirm-behavior.ts 再现 danger（ConfirmOptions 与 _cf 数据面均已退休）")

    # 调用面：$confirm 选项禁 danger；全仓禁 _cf.danger；原生 wx.showModal 硬零
    for path in _iter_mp(".ts", ".wxml", root=root):
        rel = os.path.relpath(path, ROOT)
        is_ts = path.endswith(".ts")
        src = _strip_ts(read_text(path)) if is_ts else _strip_wxml(read_text(path))
        for m in re.finditer(r"\$confirm\s*\(", src):
            args = _paren_args(src, src.index("(", m.start()))
            if re.search(r"\bdanger\b", args):
                problems.append(
                    f"{rel}：$confirm 选项含 danger（已退休：确定恒实心 brand，危险语义交给文案）")
        if re.search(r"_cf\.danger\b", src):
            problems.append(f"{rel}：_cf.danger 引用残留（数据面已删字段）")
        if re.search(r"wx\.showModal\s*\(", src):
            problems.append(
                f"{rel}：原生 wx.showModal 残留 → confirm 弹窗已全收敛 s-dialog（10 处归零）")
    return problems


def test_confirm_dialog_contract():
    """⑱ 确定恒实心/取消恒描边（danger 退休）+ 取消左确定右 + 键盘避让 + 原生弹窗归零。"""
    problems = _dialog_contract_problems()
    assert not problems, "confirm 弹窗契约守卫命中 %d 处：\n  " % len(problems) + "\n  ".join(problems)


def test_confirm_dialog_guard_catches_violation():
    """守卫的守卫：按钮序反 + 确定非实心 + danger 回潮 + 抬升无承载/transform + 键盘无监听
    + 页面 $confirm 带 danger + _cf.danger 引用 + wx.showModal 残留，必须全抓到。"""
    import shutil
    d = _guard_tmpdir("confirm-dialog")
    try:
        comp = os.path.join(d, "components", "s-dialog")
        utils = os.path.join(d, "utils")
        page = os.path.join(d, "pages", "demo")
        os.makedirs(comp)
        os.makedirs(utils)
        os.makedirs(page)
        with io.open(os.path.join(comp, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<view class="s-dialog">\n'
                    '  <s-button block type="{{cfType}}" text="{{confirmText}}" bind:tap="onConfirm" />\n'
                    '  <s-button block type="danger" text="{{cancelText}}" bind:tap="onCancel" />\n'
                    "</view>\n")
        with io.open(os.path.join(comp, "index.ts"), "w", encoding="utf-8") as f:
            f.write("properties: { danger: { type: Boolean, value: false } },\n"
                    "methods: { _unbind() { wx.offKeyboardHeightChange(); } }\n")
        with io.open(os.path.join(comp, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".s-dialog-kbwrap {\n  transform: translateY(-10px);\n}\n")
        with io.open(os.path.join(utils, "confirm-behavior.ts"), "w", encoding="utf-8") as f:
            f.write("interface ConfirmOptions { danger?: boolean }\n")
        with io.open(os.path.join(page, "index.ts"), "w", encoding="utf-8") as f:
            f.write("this.$confirm({ title: 'x', danger: true, onOk: () => {} });\n"
                    "wx.showModal({ title: 'y' });\n")
        with io.open(os.path.join(page, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<s-dialog visible="{{_cf.visible}}" danger="{{_cf.danger}}" />\n')

        got = _dialog_contract_problems(
            os.path.join(d, "components", "s-dialog"),
            os.path.join(utils, "confirm-behavior.ts"),
            d,
        )
        assert len(got) >= 9, "守卫空壳：违规样本没抓全，仅命中 %d 处 %s" % (len(got), got)
        joined = "\n".join(got)
        for needle in ("按钮序", "type=\"primary\"", "danger", "kbwrap", "transform",
                       "未注册键盘高度监听", "offKeyboardHeightChange", "showModal"):
            assert needle in joined, "缺判据 %r，实得 %s" % (needle, got)

        # 反例：合规样本不得误报（重点验注释容忍——注释可提历史，活代码禁引用）
        with io.open(os.path.join(comp, "index.wxml"), "w", encoding="utf-8") as f:
            f.write("<!-- 原 danger 参数已退休 -->\n"
                    '<view class="s-dialog-kbwrap" style="{{kbStyle}}">\n'
                    '<view class="s-dialog">\n'
                    '  <s-button wx:if="{{showCancel}}" block type="ghost" text="{{cancelText}}" bind:tap="onCancel" />\n'
                    '  <s-button block type="primary" text="{{confirmText}}" bind:tap="onConfirm" />\n'
                    '  <textarea adjust-position="{{false}}" />\n'
                    "</view>\n"
                    "</view>\n")
        with io.open(os.path.join(comp, "index.ts"), "w", encoding="utf-8") as f:
            f.write("methods: { _bind() { wx.onKeyboardHeightChange(cb); },"
                    " _unbind() { wx.offKeyboardHeightChange(cb); },"
                    " _m() { this.createSelectorQuery().select('.s-dialog').boundingClientRect(cb).exec(); } }\n")
        with io.open(os.path.join(comp, "index.wxss"), "w", encoding="utf-8") as f:
            f.write(".s-dialog-kbwrap {\n  display: block;\n}\n")
        with io.open(os.path.join(utils, "confirm-behavior.ts"), "w", encoding="utf-8") as f:
            f.write("interface ConfirmOptions { title?: string }\n")
        with io.open(os.path.join(page, "index.ts"), "w", encoding="utf-8") as f:
            f.write("this.$confirm({ title: 'x', onOk: () => {} });\n")
        with io.open(os.path.join(page, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<s-dialog visible="{{_cf.visible}}" show-cancel="{{_cf.showCancel}}" />\n')
        left = _dialog_contract_problems(
            os.path.join(d, "components", "s-dialog"),
            os.path.join(utils, "confirm-behavior.ts"),
            d,
        )
        assert not left, "合规样本不得误报，实得 %s" % left
    finally:
        shutil.rmtree(d, ignore_errors=True)
