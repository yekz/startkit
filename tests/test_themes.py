# -*- coding: utf-8 -*-
"""主题系统守卫（2026-08-16 建；2026-08-20 随基层化重构更新）：
1. 主题文件齐全（24 主题 + _base + index），id 与 utils/theme.ts 注册表一致
2. 每个主题文件定义的变量必须存在于基层契约（_base.wxss page 块）内（防 typo/孤立变量）
3. 基层架构守卫：_base.wxss 是唯一 page 块（主题无关基层，基准=signal-ink）；
   任何 .theme-*.wxss 不得定义 page 块（防「隐式基座」反模式回归）
4. 后端 auth.js 主题白名单与前端注册表一一对应（新增主题须两侧同步）
5. 全部页面根节点已绑定 {{themeClass}}；app.wxss 已 @import 主题汇总
6. 主题静态资源（2026-09-10 外置）：canon 只声明 /mp/ 逻辑路径 → 文件在 server/public，
   生成物 URL 的 ?v=<内容hash> 必须与文件内容一致（防漏跑 canon_orchestrator --all 吃旧图）
7. 弹层底座 s-modal 自持主题（2026-09-27）：页面根 view 之外的弹层拿不到 .theme-<id>，
   须由底座组件自挂 themeClass + apply-shared；s-dialog/s-sheet 必须继续以它为底座
8. 头像底专用通道（2026-09-30）：--avatar-bg-0..3 声明全链路（_base page 块＋全主题 4 档）＋
   s-user/s-avatar 消费方路由（深色档可见度硬断在 tests/test_theme_contrast.py G-C4）
"""
import hashlib
import os
import re
import sys
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
MP = ROOT / 'miniprogram'
THEMES = MP / 'styles' / 'themes'
sys.path.insert(0, str(ROOT / 'tools'))

# 主题注册表期望清单 = 由 canon.d/design.yaml 的 themeRegistry 生成（标记块内禁手改）。
# 单一事实源 = canon；新增主题只改 canon → 跑 python tools/gen_theme_code.py。
# >>> GEN:BLOCK theme-expected
EXPECTED_THEMES = [
    'signal-ink',
    'red-obsidian',
    'olive',
    'black-red',
    'red-maple',
    'neutral',
    'hello-kitty',
    'my-melody',
    'kuromi',
    'linabell',
    'little-prince',
    'doraemon',
    'labubu',
    'snoopy',
    'zhang-linghe',
    'liu-yuning',
    'red-reef',
    'gold-velvet',
    'signal-glow',
    'warm-seal',
    'warm-aurora',
    'aurora',
    'seal-red',
    'rose-mist',
    'duotone',
    'warm-white',
]
# <<< GEN:BLOCK theme-expected

VAR_RE = re.compile(r'^\s*(--[\w-]+)\s*:', re.M)


def read(p):
    return p.read_text(encoding='utf-8')


def theme_vars_in(text):
    return set(VAR_RE.findall(text))


def _brand_of(text, default=None):
    """取首个 --brand 色值（大写），缺省回退 default。"""
    m = re.search(r'--brand:\s*(#[0-9A-Fa-f]{6})', text)
    return m.group(1).upper() if m else default


def _value_of(text, name):
    """取 --<name> 的取值（去空格），找不到返回 None。"""
    m = re.search(r'(--%s)\s*:\s*([^;]+);' % re.escape(name), text)
    return m.group(2).strip() if m else None


def test_theme_files_complete():
    missing = [t for t in EXPECTED_THEMES if not (THEMES / f'{t}.wxss').exists()]
    assert not missing, f'缺失主题文件: {missing}'
    for extra in ('_base.wxss', 'index.wxss'):
        assert (THEMES / extra).exists(), f'缺失基础文件: {extra}'


def test_theme_ids_match_frontend_registry():
    #  canon codegen 重构：theme.ts 改为 `export { ... } from './theme.generated'`，
    # THEMES 字面量在 theme.generated.ts（由 canon 生成）。注册表事实源 = 生成物。
    ts = read(MP / 'utils' / 'theme.generated.ts')
    ids = re.findall(r'id:\s*[\'"]([\w-]+)[\'"]', ts)
    assert set(ids) == set(EXPECTED_THEMES), f'theme.generated.ts 注册表与主题目录不一致: {set(ids) ^ set(EXPECTED_THEMES)}'


def test_default_theme_has_page_and_class_block():
    """基层化（7a09e5e，2026-08-20）：page 默认块已从 warm-aurora 迁入 _base.wxss。

    基层化架构：「全仓主题文件仅 _base 保留 page 块；新增主题只写 .theme-X 差异块」。
    故 page 块断言落在 _base（首帧无主题 class 时的基础层），.theme-warm-aurora 差异块
    断言留在 warm-aurora；两者变量一致性 = page 块变量 ⊆ warm-aurora 类块 ∪ _base 其余。
    增强（2026-08-20）：除 _base 外任何主题文件禁定义 page 块（防「隐式基座」反模式回归）。
    """
    base = read(THEMES / '_base.wxss')
    text = read(THEMES / 'warm-aurora.wxss')
    assert re.search(r'^page\s*\{', base, re.M), '_base 缺 page 默认块（首帧无主题 class 时不可用）'
    assert re.search(r'^\.theme-warm-aurora\s*\{', text, re.M), 'warm-aurora 缺 .theme-warm-aurora 块'
    for tid in EXPECTED_THEMES:
        t = read(THEMES / f'{tid}.wxss')
        assert re.search(r'^\.theme-%s\s*\{' % re.escape(tid), t, re.M), f'{tid}.wxss 缺 .theme-{tid} 差异块'
        assert not re.search(r'^page\s*\{', t, re.M), f'{tid}.wxss 定义了 page 块（page 块仅允许在 _base.wxss）'
    page_vars = theme_vars_in(base[base.index('page {'):base.index('page {') + 8000])
    cls_vars = theme_vars_in(text[text.index('.theme-warm-aurora'):])
    # 基层化后 page 块（基础变量）与 warm-aurora 差异块允许各自持有变量：
    # 差异块定义的是「覆盖/新增」token，二者不再是全等关系，但差异块变量不应凭空孤立。
    assert page_vars and cls_vars, f'page 块或 warm-aurora 类块为空: page={len(page_vars)}, class={len(cls_vars)}'


def test_theme_var_names_within_contract():
    """各主题文件定义的变量必须存在于基层契约内（_base.wxss page 块）。
    2026-08-20 基层化后契约 = _base（不再含 warm-aurora page 块）。"""
    base_text = read(THEMES / '_base.wxss')
    contract = theme_vars_in(base_text)
    for tid in EXPECTED_THEMES:
        text = read(THEMES / f'{tid}.wxss')
        defined = theme_vars_in(text)
        bad = defined - contract
        assert not bad, f'{tid}.wxss 定义契约外变量（疑似拼写错误）: {sorted(bad)}'


def test_tdesign_brand_follows_theme_brand():
    """每个主题的 TDesign 主色入口（--td-brand-color）必须等于该主题有效 --brand。
    防回归：该 token 是运行期注入组件的取色入口，静态扫描看不见消费方；若被硬编码成
    默认蓝(#0052d9)/近黑(#1A1919)，组件一旦接入即与主题品牌色割裂。"""
    warm = read(THEMES / 'warm-aurora.wxss')
    default_brand = _brand_of(warm).upper()
    assert default_brand, 'warm-aurora 缺 --brand，无法作为默认基准'
    for tid in EXPECTED_THEMES:
        text = read(THEMES / f'{tid}.wxss')
        brand = _brand_of(text, default_brand).upper()
        td = _value_of(text, 'td-brand-color')
        assert td and td.upper() == brand, f'{tid}: --td-brand-color={td} 不等于有效 --brand={brand}'


def test_tdesign_bridge_tokens_are_the_only_td_surface():
    """TDesign 兼容面收敛为三枚：_base page 块给 --td-font-family / --td-error-color-light /
    --td-brand-color，各主题差异块只覆盖 --td-brand-color。包内没有 TDesign 组件
    （app.json usingComponents 无 t- 前缀、无 miniprogram_npm），其余桥接 token 零消费已摘除，
    禁按「主色阶/圆角阶/间距阶」名目再批量回填。"""
    base = read(THEMES / '_base.wxss')
    base_td = {v for v in theme_vars_in(base) if v.startswith('--td-')}
    assert base_td == {'--td-brand-color', '--td-font-family', '--td-error-color-light'}, \
        f'_base.wxss 的 --td-* 面应恰为三枚，实际 {sorted(base_td)}'
    for tid in EXPECTED_THEMES:
        defined = {v for v in theme_vars_in(read(THEMES / f'{tid}.wxss')) if v.startswith('--td-')}
        assert defined == {'--td-brand-color'}, f'{tid}.wxss 的 --td-* 面应只覆盖品牌主色，实际 {sorted(defined)}'


def test_tdesign_bridge_in_base_page_block():
    """三枚桥接 token 必须落在 _base.wxss 的 page 块内。
    顶层裸声明在 WXSS 中无效、会被静默忽略，必须放进 page 块随继承链生效。"""
    text = read(THEMES / '_base.wxss')
    pi = text.index('page {')
    pe = text.index('\n}', pi)
    page_block = text[pi:pe]
    sentinel = '主题无关桥接'
    assert sentinel in page_block, '_base.wxss 桥接未置于 page 块内（顶层裸声明会被忽略）'
    for tok in ('--td-brand-color', '--td-font-family', '--td-error-color-light'):
        assert tok in page_block, f'_base.wxss page 块缺桥接 token: {tok}'


def test_theme_files_brace_balanced():
    """所有主题 wxss 括号配对（防生成脚本产生断裂 CSS）。"""
    for p in sorted(THEMES.glob('*.wxss')):
        t = read(p)
        opens, closes = t.count('{'), t.count('}')
        assert opens == closes, '%s 括号不配对: { = %d, } = %d' % (p.name, opens, closes)


def test_backend_whitelist_matches_frontend():
    auth_js = read(ROOT / 'server' / 'app' / 'controllers' / 'AuthController.ts')
    m = re.search(r"THEME_WHITELIST = new Set\(\[(.*?)\]\)", auth_js, re.S)
    assert m, 'auth.js 缺 THEME_WHITELIST'
    backend = set(re.findall(r"'([\w-]+)'", m.group(1)))
    assert backend == set(EXPECTED_THEMES), f'后端白名单与前端不一致: {backend ^ set(EXPECTED_THEMES)}'


def test_all_pages_bound_theme_class():
    """每个页面 wxml 根节点（首个 view）必须绑定 {{themeClass}}。"""
    unbound = []
    for p in sorted((MP / 'pages').rglob('*.wxml')):
        text = p.read_text(encoding='utf-8')
        first_view = re.search(r'<view\b[^>]*>', text)
        if not first_view or '{{themeClass}}' not in first_view.group(0):
            unbound.append(str(p.relative_to(MP)))
    assert not unbound, f'页面根节点未绑定 themeClass: {unbound}'


def test_app_wxss_imports_theme_index():
    app = read(MP / 'app.wxss')
    assert '@import "styles/themes/index.wxss";' in app, 'app.wxss 未 @import 主题汇总'


def test_tabbar_imports_theme_index():
    """custom-tab-bar 必须 @import 主题变量（组件不在 page 层级内，page 变量不可用）。

    2026-09-09 对齐基层化重构：组件 wxss 禁 @import index.wxss（其 _base 块含 page{}
    标签选择器，组件样式隔离内违规）——改为直接 import signal-ink（基准主题差异块，
    纯 .theme-<id> class 选择器，组件级安全）+ 根节点挂 themeClass（index.ts 注入）。
    """
    tab = read(MP / 'custom-tab-bar' / 'index.wxss')
    assert '@import "../styles/themes/signal-ink.wxss";' in tab, \
        'custom-tab-bar 未 @import 基准主题 signal-ink（组件外 page 变量不可用）'
    assert '@import "../styles/themes/index.wxss";' not in tab, \
        'custom-tab-bar 禁 @import index.wxss（page{} 标签选择器在组件 wxss 内违规）'


# ---------------------------------------------------------------------------
# 弹层主题自持守卫（黑主题白底弹窗修复）
# ---------------------------------------------------------------------------
# 根因：theme-behavior 把 .theme-<id> 挂在**页面根 view**上；写在根 view 之外的弹层
# （页面 wxml 尾部的顶层 <s-dialog>/<s-sheet>，item/detail 归档确认弹窗等 6 处实证）
# 不在该作用域内 → --glass-panel 回落 _base.wxss page{} 的白玻璃、--text 落基层深色，
# 深色主题下弹窗白底。修法同 s-watermark：组件根节点自挂 themeClass
# （混 theme-behavior）+ styleIsolation: apply-shared 放行 app.wxss 的变量块——二者缺一，
# 变量都落回基层值；变量经继承链下传 slot 内容，外壳（s-dialog/s-sheet）与页面零改动。

def test_modal_component_self_hosts_theme():
    """弹层底座 s-modal 必须自持主题：theme-behavior + apply-shared + 根节点 themeClass。"""
    ts = read(MP / 'components' / 's-modal' / 'index.ts')
    assert "require('../../utils/theme-behavior')" in ts, \
        's-modal 未引入 theme-behavior（拿不到 themeClass）'
    m = re.search(r'behaviors:\s*\[(.*?)\]', ts, re.S)
    assert m and 'themeBehavior' in m.group(1), 's-modal behaviors 未混入 themeBehavior'
    assert "styleIsolation: 'apply-shared'" in ts, \
        's-modal 缺 styleIsolation: apply-shared（默认 isolated 下 app.wxss 的 .theme-<id> 类不作用组件内部）'
    wxml = read(MP / 'components' / 's-modal' / 'index.wxml')
    root = re.search(r'<view\b[^>]*>', wxml)
    assert root and '{{themeClass}}' in root.group(0), \
        's-modal 根节点未挂 {{themeClass}}（自持主题的关键挂点）'


def test_popup_shells_delegate_to_modal():
    """弹层外壳（s-dialog/s-sheet）必须以 s-modal 为底座——主题自持只在底座实现一处。

    绕开底座另起炉灶（自带遮罩/面板）即重新跌回「深色主题白底」坑，且遮罩 --glass-mask
    也随底座一并失守；新增弹层一律挂底座，不复制外壳。
    """
    for name in ('s-dialog', 's-sheet'):
        d = MP / 'components' / name
        js = read(d / 'index.json')
        assert '"s-modal"' in js, f'{name} 未以 s-modal 为底座（主题自持能力仅底座具备）'
        assert '<s-modal' in read(d / 'index.wxml'), f'{name} 模板未使用 s-modal'


# ---------------------------------------------------------------------------
# 主题静态资源守卫（主题资源外置）
# ---------------------------------------------------------------------------
# 契约：canon.d/design.yaml 只声明 server 静态「逻辑路径」（/mp/themes/...），真实文件在
# server/public/<该路径>；生成期由 tools/gen_theme_code.py 拼内容 hash（?v=<sha256前8>），
# 使图片内容一变 URL 即变，绕开客户端旧图缓存。
# 守卫三件事：路径形态对 / 文件真实存在 / URL 内 hash 与文件内容一致。
STATIC_ROOT = ROOT / 'server' / 'public'
STATIC_PREFIX = '/mp/'
_GEN_TS = MP / 'utils' / 'theme.generated.ts'


def _theme_assets_from_canon():
    """canon 声明的主题资源逻辑路径（img + tabIcons 拉平为 (主题, 字段, 路径)）。"""
    from canon_schema import load_canon_dict  # noqa: E402
    design = load_canon_dict()['design']
    out = []
    for tid, entry in design['themeRegistry'].items():
        if entry.get('img'):
            out.append((tid, 'img', entry['img']))
        for i, url in enumerate(entry.get('tabIcons') or []):
            out.append((tid, 'tabIcons[%d]' % i, url))
    return out


def _content_hash8(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()[:8]


def test_theme_assets_declared_as_server_static_paths():
    """canon 的 img/tabIcons 必须是 /mp/ 前缀的逻辑路径（禁再指回包内 /assets/）。"""
    wrong = [
        '%s.%s=%s' % (tid, field, url)
        for tid, field, url in _theme_assets_from_canon()
        if not str(url).startswith(STATIC_PREFIX)
    ]
    assert not wrong, '主题资源须声明为 %s 前缀（server 静态），违规: %s' % (STATIC_PREFIX, wrong)


def test_theme_assets_files_exist_in_server_public():
    """canon 声明的每个主题资源都必须在 server/public 下真实存在（与生成器同款 fail-fast）。"""
    missing = [
        '%s.%s=%s' % (tid, field, url)
        for tid, field, url in _theme_assets_from_canon()
        if not (STATIC_ROOT / str(url).lstrip('/')).is_file()
    ]
    assert not missing, '主题资源文件缺失（canon 指向不存在的资源）: %s' % missing


def test_generated_theme_urls_hash_matches_file_content():
    """theme.generated.ts 的 ?v= 必须与 server/public 对应文件的内容 hash 一致。

    防「改了图或 canon 却忘跑 canon_orchestrator --all」→ 客户端长期吃旧图（静默故障，无症状）。
    """
    text = _GEN_TS.read_text(encoding='utf-8')
    urls = re.findall(r"'(/mp/[^']+)'", text) + re.findall(r'"(/mp/[^"]+)"', text)
    assert urls, 'theme.generated.ts 未产出任何 /mp/ 静态资源 URL'
    bad = []
    for url in urls:
        rel, _, declared = url.partition('?v=')
        path = STATIC_ROOT / rel.lstrip('/')
        if not path.is_file():
            bad.append('%s（文件不存在）' % url)
            continue
        actual = _content_hash8(path)
        if declared != actual:
            bad.append('%s 声明 %s ≠ 实测 %s' % (rel, declared, actual))
    assert not bad, ('theme.generated.ts 的 ?v 与文件内容不符 → 先跑 '
                     'python tools/canon_orchestrator.py --all；明细: %s' % bad)


def test_theme_assets_not_packaged_in_miniprogram():
    """主题资源必须留在包外（server/public）；miniprogram/assets 只保留 logo.png。

    包内只允许「首屏关键 + 品牌锚点」类资源（logo 见 splash/login/bind 等页与 tabbar 默认图标）。
    新增包内资源时请同步本断言 —— 强制一次有意识决策，而非默认打包。
    """
    assets = MP / 'assets'
    files = sorted(
        p.relative_to(assets).as_posix()
        for p in assets.rglob('*')
        if p.is_file() and not p.name.startswith('.')
    )
    assert files == ['logo.png'], \
        'miniprogram/assets 只应保留 logo.png（主题资源须外置 server/public），实际: %s' % files



# ---------------------------------------------------------------------------
# 跟随系统深浅
# ---------------------------------------------------------------------------

def _parse_dark_follow_map():
    """从生成物解析 DARK_FOLLOW_MAP 字面量（canon themeSystemFollow 的产物）。"""
    import re as _re
    src = read(MP / 'utils' / 'theme.generated.ts')
    m = _re.search(r'DARK_FOLLOW_MAP: Record<string, string> = \{([^}]*)\}', src)
    assert m, 'theme.generated.ts 缺少 DARK_FOLLOW_MAP 段（生成器未产出跟随映射）'
    return dict(_re.findall(r'"([\w-]+)":\s*"([\w-]+)"', m.group(1)))


def test_dark_follow_map_matches_ruling():
    """跟随映射须与裁定一致：olive/red-maple/neutral→black-red；signal-ink 等→red-obsidian。"""
    follow = _parse_dark_follow_map()
    for tid, target in (('olive', 'black-red'), ('red-maple', 'black-red'), ('neutral', 'black-red'),
                        ('signal-ink', 'red-obsidian'), ('warm-white', 'red-obsidian')):
        assert follow.get(tid) == target, f'DARK_FOLLOW_MAP[{tid}] 应为 {target}，实际 {follow.get(tid)}'


def test_dark_follow_map_exempts_ip_and_dark_themes():
    """联名（ip 组）与深色主题不得进入跟随映射——手选它们任何系统档位都保持不动。"""
    follow = _parse_dark_follow_map()
    ts = read(MP / 'utils' / 'theme.generated.ts')
    ip_m = re.search(r'title: "联名主题[^"]*"[^}]*?ids: \[([^\]]+)\]', ts)
    assert ip_m, 'theme.generated.ts 未找到联名组'
    ip_ids = [x.strip().strip('"\'') for x in ip_m.group(1).split(',')]
    leaked = [i for i in ip_ids if i in follow]
    assert not leaked, f'联名主题不得进入 DARK_FOLLOW_MAP: {leaked}'
    dark_themes = ('red-obsidian', 'black-red')
    leaked_dark = [i for i in dark_themes if i in follow]
    assert not leaked_dark, f'深色主题不得进入 DARK_FOLLOW_MAP: {leaked_dark}'
    assert follow.get('red-obsidian') is None and follow.get('black-red') is None


def _hidden_theme_ids(ts):
    """生成物中带 selectorHidden 标记的主题 ID 集合。"""
    return set(re.findall(r'id: "([\w-]+)",\n(?:.*\n){0,14}?    selectorHidden: true,', ts))


def test_selector_hidden_themes_hidden_but_kept():
    """selectorHidden 主题（两个深色 + 暖白）：生成物带标记（选择器过滤），但注册表/目录/守卫全量保留。"""
    ts = read(MP / 'utils' / 'theme.generated.ts')
    hidden = re.findall(r'id: "([\w-]+)",\n(?:.*\n){0,14}?    selectorHidden: true,', ts)
    assert set(hidden) == {
        'red-obsidian', 'black-red',                       # 深色两张（2026-09-15 只藏选择器）
        'warm-white',                                      # 「就是红」组仅存（2026-09-17 三主题删除裁定后）
    }, f'selectorHidden 应恰为上述三个主题，实际 {hidden}'
    # 能力保留：EXPECTED_THEMES（主题目录/守卫口径）仍含三者——隐藏只作用于选择器展示层
    assert set(hidden) <= set(EXPECTED_THEMES)


def test_fully_hidden_group_is_filtered_out_by_mine_page():
    """整组主题全部 selectorHidden（现只有「就是红」）→ 页面须丢掉空分组，否则留下光杆标题 + 空网格。"""
    ts = read(MP / 'utils' / 'theme.generated.ts')
    groups = re.findall(
        r'\{ title: "([^"]+)", rec: "([\w-]+)", ids: \[([^\]]+)\] \}', ts)
    assert groups, 'theme.generated.ts 未解析到 THEME_GROUPS'
    fully_hidden = []
    for title, _rec, raw_ids in groups:
        ids = [x.strip().strip('"') for x in raw_ids.split(',')]
        if all(i in _hidden_theme_ids(ts) for i in ids):
            fully_hidden.append(title)
    assert fully_hidden == ['就是红'], f'预期仅「就是红」整组隐藏，实际 {fully_hidden}'
    mine_ts = read(MP / 'pages' / 'mine' / 'mine.ts')
    assert 'g.items.length' in mine_ts, (
        'mine.ts 未过滤空分组：整组隐藏时会在「主题外观」里留下无卡片的分组标题')


# ---------------------------------------------------------------------------
# JS/Canvas 构建期取色派生守卫（，见 docs/design/小程序端/主题系统.md §4.4）
# ---------------------------------------------------------------------------

def _hex_token(text, name, default=None):
    """解析 --<name>: #RRGGBB 有效值（大写）；剥注释防误命中，查无回退 default。
    与 tools/gen_theme_code.py::_brand_token 同规则——本守卫即验证生成物 ≡ wxss 源。"""
    stripped = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    m = re.search(r'--%s\s*:\s*(#[0-9A-Fa-f]{6})\s*;' % re.escape(name), stripped)
    return m.group(1).upper() if m else default


def test_generated_brand_tokens_match_wxss():
    """ThemeDef.brand（canvas/JS 取色唯一通道）必须 ≡ 各主题 wxss --brand/--brand-strong/--brand-ink
    有效值（缺槽回落 _base page 默认）。防改 wxss 后漏跑 canon_orchestrator 或生成器解析逻辑漂移。"""
    base = read(THEMES / '_base.wxss')
    defaults = [_hex_token(base, tok) for tok in ('brand', 'brand-strong', 'brand-ink')]
    assert all(defaults), f'_base.wxss 缺品牌默认值: {defaults}'
    ts = read(_GEN_TS)
    pairs = re.findall(r'id: "([\w-]+)",.*?brand: \[([^\]]*)\],', ts, re.S)
    gen = {tid: [x.strip().strip('"').upper() for x in brand.split(',')] for tid, brand in pairs}
    assert set(gen) == set(EXPECTED_THEMES), f'brand 覆盖主题数不符: {set(EXPECTED_THEMES) ^ set(gen)}'
    for tid in EXPECTED_THEMES:
        text = read(THEMES / f'{tid}.wxss')
        expect = [_hex_token(text, tok, defaults[i]) for i, tok in enumerate(('brand', 'brand-strong', 'brand-ink'))]
        assert gen[tid] == expect, f'{tid}: ThemeDef.brand={gen[tid]} ≠ wxss 有效值 {expect} → 跑 python tools/canon_orchestrator.py --all'


def test_generated_text_tokens_match_wxss():
    """ThemeDef.text（data URI/canvas 文字取色通道）必须 ≡ 各主题 wxss --text/--text-secondary
    有效值（缺槽回落 _base page 默认）。防改 wxss 后漏跑 canon_orchestrator 或生成器解析逻辑漂移。

    契约配套：该通道存在的理由是「data URI 是独立文档、var() 不解析」，故文字色只能走 JS；
    而这两级 token 在 --bg-surface 上的 AA 可读性由 tests/test_theme_contrast.py G-C1 硬断——
    凡按本字段渲染的文字，可读性即随该守卫获得保护，无需另立阈值。"""
    base = read(THEMES / '_base.wxss')
    defaults = [_hex_token(base, tok) for tok in ('text', 'text-secondary')]
    assert all(defaults), f'_base.wxss 缺文字色默认值: {defaults}'
    ts = read(_GEN_TS)
    pairs = re.findall(r'id: "([\w-]+)",.*?\n    text: \[([^\]]*)\],', ts, re.S)
    gen = {tid: [x.strip().strip('"').upper() for x in text.split(',')] for tid, text in pairs}
    assert set(gen) == set(EXPECTED_THEMES), f'text 覆盖主题数不符: {set(EXPECTED_THEMES) ^ set(gen)}'
    for tid in EXPECTED_THEMES:
        text = read(THEMES / f'{tid}.wxss')
        expect = [_hex_token(text, tok, defaults[i]) for i, tok in enumerate(('text', 'text-secondary'))]
        assert gen[tid] == expect, f'{tid}: ThemeDef.text={gen[tid]} ≠ wxss 有效值 {expect} → 跑 python tools/canon_orchestrator.py --all'


# ---------------------------------------------------------------------------
# 头像底专用通道守卫（立 · 老板真机报障「黑色主题 s-user 头像背景几乎不可见」）
#
# 背景（真实缺陷）：s-user / s-avatar 的首字圆底直接消费分类调色板（--blue/--lavender/--mint/
# --butter），而深色主题按「分类卡片底：中性收敛（信息有限），识别靠前景亮色」把这些色压成
# 卡面/行底同族灰——red-obsidian 的 --blue=#1C1C1E 恰是 --bg-surface 本体（1.00:1，圆底隐形）。
# 分类卡片的识别靠前景文字，而首字圆的「信息」就是圆本身（字坐在圆上），圆消失 = 信息消失。
#
# 契约：首字圆底脱离分类语义，走 --avatar-bg-0..3 专用通道——
#   ① _base.wxss page 块 = 通道契约 + 首帧默认（alias 基层分类色）；
#   ② 每个 .theme-X 块必须声明 4 档（浅色主题 alias 本主题分类色＝零视觉变更；
#      深色主题给中性灰阶梯——见 tests/test_theme_contrast.py G-C4 可见度硬断）。
#      必须逐主题声明：page 块 alias 在 page 元素上解析即冻结，主题在内层 .theme-X 对
#      --blue 等的覆盖传不回来（别名冻结陷阱），只放 page 块 = 深色主题吃浅色基层值；
#   ③ 消费方（s-user / s-avatar）必须经通道取色，禁直连分类色。
# ---------------------------------------------------------------------------

AVATAR_CHANNEL_VARS = [f'--avatar-bg-{i}' for i in range(4)]


def test_avatar_fill_channel_declared_in_all_themes():
    """通道全链路声明守卫：_base page 块（契约+首帧默认）＋ 每个主题块（浅 alias / 深纯色）4 档齐全。"""
    base = read(THEMES / '_base.wxss')
    pi = base.index('page {')
    pe = base.index('\n}', pi)
    page_block = base[pi:pe]
    for var in AVATAR_CHANNEL_VARS:
        assert re.search(r'%s\s*:' % re.escape(var), page_block), (
            f'_base.wxss page 块缺 {var}（顶层裸声明会被静默忽略，且须留在 page 块作首帧默认）')
    missing = {}
    for tid in EXPECTED_THEMES:
        defined = theme_vars_in(read(THEMES / f'{tid}.wxss'))
        lack = [v for v in AVATAR_CHANNEL_VARS if v not in defined]
        if lack:
            missing[tid] = lack
    assert not missing, (
        '主题块缺头像底通道声明（浅色 alias 本主题分类色 / 深色给中性灰阶梯；'
        '只声明在 _base 会被别名冻结，深色吃浅色基层值）: ' + str(missing))


def test_avatar_consumers_route_through_channel():
    """s-user / s-avatar 的四色轮转底必须经 --avatar-bg-N 通道取色（禁直连分类色）。"""
    for comp in ('s-user', 's-avatar'):
        text = read(MP / 'components' / comp / 'index.wxss')
        text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
        rules = dict(re.findall(r'\.s-avatar-color-(\d)\s*\{[^}]*?background:\s*([^;]+);', text))
        assert set(rules) == {'0', '1', '2', '3'}, (
            f'{comp}/index.wxss 未解析到四档轮转底规则（实得 {sorted(rules)}）')
        for idx, value in sorted(rules.items()):
            assert f'var(--avatar-bg-{idx}' in value, (
                f'{comp}: .s-avatar-color-{idx} 未走 --avatar-bg-{idx} 通道'
                f'（直连分类色 → 深色主题圆底隐形）: {value}')
