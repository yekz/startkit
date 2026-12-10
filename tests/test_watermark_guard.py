# -*- coding: utf-8 -*-
"""小程序身份水印（s-watermark）覆盖守卫。

规则来源：老板 2026-09-11 拍板：
「只有登录页没有水印」，复核裁定豁免 login / splash / demo 调试页）。

守卫内容：
  1. 覆盖到位：除豁免页外，每个页面 wxml 必须引入 `<s-watermark`，且页面 json 声明组件路径
     （只加 wxml 不加 json = 真机整块不渲染，编译不报错，是典型静默失败）
  2. 豁免零引入：login / splash / demo 必须**不含**水印（防后续「顺手统一」误加）
  3. 组件四件套齐全 + json 声明 `component: true`（微信自定义组件必需）
  4. 内容契约：组件 TS 从登录态取 `display_name`（回退 `nickname`）+ `phone`，
     且手机号缺失时降级为仅姓名（`filter(Boolean)` 拼装，防出现「张三 」尾空格样式）
  5. 主题作用域（2026-09-23 加）：水印在页面根 view（挂 .theme-<id>）之外，继承不到页面根的
     主题变量 —— 组件必须自挂主题类（混 theme-behavior + 根节点 {{themeClass}}）并声明
     styleIsolation: apply-shared 放行 app.wxss。三者缺一，--text 落回 _base page{} 的基层
     深色，深色主题下水印隐形（真机报障：黑底深字）。

守卫的守卫（`_catches_violation`）：喂已知违规样本（漏页 / 豁免页误加 / 缺 json 声明），
断言守卫能抓到——抓不到说明守卫是空壳。
"""
import json
import os
import re

from _arch_util import ROOT, read_text

MINIPROGRAM = os.path.join(ROOT, "miniprogram")
COMPONENT_DIR = os.path.join(MINIPROGRAM, "components", "s-watermark")
COMPONENT_TS = os.path.join(COMPONENT_DIR, "index.ts")
COMPONENT_TAG = "<s-watermark"
COMPONENT_DECL = "/components/s-watermark/index"

# 无水印页面（登录页无水印；复核裁定排除启动闪屏与 demo 调试页）
EXEMPT_ROUTES = {"pages/login/login", "pages/splash/splash", "pages/demo/index"}

REQUIRED_FILES = ["index.wxml", "index.wxss", "index.ts", "index.json"]


def page_routes(mp_dir):
    """app.json（pages + subpackages 展平）→ 页面路由清单（水印覆盖面的唯一事实源）。"""
    app = json.loads(read_text(os.path.join(mp_dir, "app.json")) or "{}")
    routes = list(app.get("pages") or [])
    for sub in app.get("subpackages") or []:
        root = sub.get("root") or ""
        for p in sub.get("pages") or []:
            routes.append("%s/%s" % (root, p) if root else p)
    return routes


def scan_coverage(mp_dir, routes=None, exempt=EXEMPT_ROUTES):
    """扫描水印覆盖面，返回 (问题清单, 已覆盖路由清单)。"""
    probs = []
    covered = []
    for route in routes if routes is not None else page_routes(mp_dir):
        has_tag = COMPONENT_TAG in read_text(os.path.join(mp_dir, route + ".wxml"))
        if route in exempt:
            if has_tag:
                probs.append("[水印越界] 豁免页 %s 引入了 %s（登录/闪屏/调试页不该有水印）" % (route, COMPONENT_TAG))
            continue
        if not has_tag:
            probs.append("[水印缺失] %s 未引入 %s" % (route, COMPONENT_TAG))
            continue
        if COMPONENT_DECL not in read_text(os.path.join(mp_dir, route + ".json")):
            probs.append("[水印未声明] %s.json 缺 usingComponents 声明 %s" % (route, COMPONENT_DECL))
            continue
        covered.append(route)
    return probs, covered


# ── 守卫 1：覆盖面 ────────────────────────────────────────

def test_watermark_coverage_complete():
    probs, covered = scan_coverage(MINIPROGRAM)
    assert not probs, "身份水印覆盖不全：\n%s" % "\n".join(probs)
    assert covered, "没有任何页面引入水印——覆盖面扫描失效"


def test_watermark_exempt_pages_exist():
    """豁免名单必须真实存在于路由表：路由改名后豁免条目会静默失效（豁免一个不存在的页）。"""
    routes = set(page_routes(MINIPROGRAM))
    missing = sorted(EXEMPT_ROUTES - routes)
    assert not missing, "豁免名单含不存在的路由（改名后未同步）：%s" % missing


# ── 守卫 2：组件本体 ──────────────────────────────────────

def test_watermark_component_files_present():
    missing = [f for f in REQUIRED_FILES if not os.path.isfile(os.path.join(COMPONENT_DIR, f))]
    assert not missing, "s-watermark 四件套缺失：%s" % missing


def test_watermark_component_json_declares_component():
    cfg = json.loads(read_text(os.path.join(COMPONENT_DIR, "index.json")) or "{}")
    assert cfg.get("component") is True, "s-watermark/index.json 缺 \"component\": true"


def test_watermark_content_contract():
    """内容契约：取登录态姓名（display_name 回退 nickname）+ phone，且空手机号不拼出尾空格。"""
    src = read_text(COMPONENT_TS)
    assert "globalData" in src and "user" in src, "组件未从全局登录态取用户信息"
    assert "display_name" in src and "nickname" in src, "姓名取值缺 display_name/nickname 回退链"
    assert "user.phone" in src, "组件未消费 user.phone（水印内容要求「姓名 + 手机号」）"
    assert "filter(Boolean)" in src, "空手机号未做省略处理（会拼出「张三 」尾空格）"


def test_watermark_does_not_block_touch():
    """水印是视觉层：必须 pointer-events:none，否则整页点不动。"""
    wxss = read_text(os.path.join(COMPONENT_DIR, "index.wxss"))
    assert "pointer-events: none" in wxss, "水印层缺 pointer-events:none，会拦截全部手势"


# ── 守卫 3：主题作用域（深色主题隐形回归） ──────────────────

def scan_theme_scope(comp_dir):
    """水印主题作用域自检，返回问题清单（主断言与自证样本共用同一套判定）。"""
    probs = []
    ts = read_text(os.path.join(comp_dir, "index.ts"))
    wxml = read_text(os.path.join(comp_dir, "index.wxml"))
    wxss = read_text(os.path.join(comp_dir, "index.wxss"))

    if "theme-behavior" not in ts:
        probs.append("[水印脱主题] 组件未混入 theme-behavior，themeClass 无从获取")
    # isolated 下 app.wxss 的 class 规则不作用于组件内部节点 → 挂了 .theme-<id> 也解析不到 --text
    if "styleIsolation" not in ts or "apply-shared" not in ts:
        probs.append("[水印脱主题] 组件未声明 styleIsolation: apply-shared，app.wxss 主题变量块进不来")
    root = re.search(r'class="s-watermark([^"]*)"', wxml)
    if not root or "themeClass" not in root.group(1):
        probs.append("[水印脱主题] 根节点 class 未挂 {{themeClass}}，组件不在 .theme-<id> 作用域内")
    if "var(--text)" not in wxss:
        probs.append("[水印脱主题] 文字色未取 --text token（写死色值会在切主题后失衡）")
    return probs


def test_watermark_theme_scope():
    probs = scan_theme_scope(COMPONENT_DIR)
    assert not probs, "水印主题作用域缺件（深色主题下水印隐形）：\n%s" % "\n".join(probs)


def _mk_component(tmp_path, ts, wxml, wxss):
    """构造最小组件四件套供自证用例注入。"""
    d = tmp_path / "s-watermark"
    d.mkdir(parents=True, exist_ok=True)
    (d / "index.ts").write_text(ts, encoding="utf-8")
    (d / "index.wxml").write_text(wxml, encoding="utf-8")
    (d / "index.wxss").write_text(wxss, encoding="utf-8")
    (d / "index.json").write_text('{"component": true}', encoding="utf-8")
    return str(d)


def test_watermark_catches_missing_theme_class(tmp_path):
    """根节点不挂 themeClass 必须被抓（= 本次真机报障的原始形态）。"""
    good_ts = "const themeBehavior = require('../../utils/theme-behavior');\noptions: { styleIsolation: 'apply-shared' },"
    d = _mk_component(tmp_path, good_ts,
                      '<view class="s-watermark">x</view>',
                      ".s-watermark-cell { color: var(--text); }")
    probs = scan_theme_scope(d)
    assert any("themeClass" in p for p in probs), probs


def test_watermark_catches_missing_style_isolation(tmp_path):
    """只挂主题类但不开 apply-shared 必须被抓（app.wxss 进不来，变量仍落基层）。"""
    ts = "const themeBehavior = require('../../utils/theme-behavior');"
    d = _mk_component(tmp_path, ts,
                      '<view class="s-watermark {{themeClass}}">x</view>',
                      ".s-watermark-cell { color: var(--text); }")
    probs = scan_theme_scope(d)
    assert any("apply-shared" in p for p in probs), probs


# ── 守卫的守卫：喂违规样本必须被抓到 ──────────────────────

def _mk_mp(tmp_path, routes, tags=None, decls=None):
    """构造最小小程序结构（app.json + 页面 wxml/json）供自证用例注入。"""
    mp = tmp_path / "miniprogram"
    routes = list(routes)
    mp.mkdir(parents=True, exist_ok=True)
    (mp / "app.json").write_text(json.dumps({"pages": routes}), encoding="utf-8")
    tags = tags or {}
    decls = decls or {}
    for route in routes:
        page = mp / route
        page.parent.mkdir(parents=True, exist_ok=True)
        page.with_suffix(".wxml").write_text(tags.get(route, ""), encoding="utf-8")
        body = {"usingComponents": {"s-watermark": COMPONENT_DECL}} if decls.get(route, True) else {}
        page.with_suffix(".json").write_text(json.dumps(body), encoding="utf-8")
    return mp


def test_watermark_catches_missing_page(tmp_path):
    """漏页必须被抓。"""
    mp = _mk_mp(tmp_path, ["pages/workbench/workbench", "pages/task/index/index"],
                tags={"pages/workbench/workbench": COMPONENT_TAG})
    probs, covered = scan_coverage(mp)
    assert any("水印缺失" in p and "task/index/index" in p for p in probs), probs
    assert covered == ["pages/workbench/workbench"], covered


def test_watermark_catches_exempt_intrusion(tmp_path):
    """豁免页误加必须被抓。"""
    mp = _mk_mp(tmp_path, ["pages/login/login"], tags={"pages/login/login": COMPONENT_TAG})
    probs, _ = scan_coverage(mp)
    assert any("水印越界" in p for p in probs), probs


def test_watermark_catches_missing_json_decl(tmp_path):
    """只加 wxml 不加 json 声明必须被抓（真机静默不渲染）。"""
    mp = _mk_mp(tmp_path, ["pages/mine/mine"], tags={"pages/mine/mine": COMPONENT_TAG},
                decls={"pages/mine/mine": False})
    probs, covered = scan_coverage(mp)
    assert any("水印未声明" in p for p in probs), probs
    assert covered == [], covered
