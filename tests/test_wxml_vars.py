# -*- coding: utf-8 -*-
"""WXML 模板变量声明守卫（tools/check_wxml_vars.py 的 pytest 包装）。

判据：组件 index.wxml 的 {{...}} 顶层标识符必须能从 index.ts 的
properties / data / setData、behavior 的 data / setData、wxml 的 wx:for
局部变量中解析到。模板引用未声明属性时表达式恒 undefined 且运行时无报错
（表现为类名变成 xxx-undefined、只读开关恒不生效等静默缺陷）。

守卫的守卫（test_architecture.py 设计 4 前置）：喂违规样本断言能抓到，
并断言五类合法来源均不被误报（防守卫过宽 → 误伤正常组件）。
"""
import os
import sys

from _arch_util import ROOT

sys.path.insert(0, os.path.join(ROOT, "tools"))
import check_wxml_vars as guard  # noqa: E402


def test_component_wxml_vars_declared():
    """组件模板引用的顶层标识符必须全部已声明。"""
    bad = guard.scan()
    assert not bad, "组件模板引用未声明变量（表达式恒 undefined，运行时无报错）: %s" % bad


def test_wxml_vars_guard_catches_violation():
    """守卫的守卫：未声明变量样本必须抓到；五类合法来源不得误报。"""
    import io
    import shutil
    import uuid

    d = os.path.join(ROOT, "scripts", "tmp", "guard-tests", "wxml-vars-" + uuid.uuid4().hex[:8])
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    try:
        bad_dir = os.path.join(d, "s-bad")
        os.makedirs(bad_dir)
        with io.open(os.path.join(bad_dir, "index.wxml"), "w", encoding="utf-8") as f:
            f.write("<view class=\"x {{'x-' + type}}\" hidden=\"{{readonly}}\"></view>")
        with io.open(os.path.join(bad_dir, "index.ts"), "w", encoding="utf-8") as f:
            f.write("Component({ properties: { title: { type: String, value: '' } } });")
        bad = guard.scan(d)
        assert sorted(bad.get("s-bad", [])) == ["readonly", "type"], "守卫空壳: %s" % bad

        ok_dir = os.path.join(d, "s-ok")
        os.makedirs(ok_dir)
        with io.open(os.path.join(ok_dir, "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<view wx:for="{{rows}}" wx:for-item="row" wx:for-index="idx">'
                    "{{title}}{{row.name}}{{idx}}{{sub}}{{dyn}}{{_dbg}}</view>")
        with io.open(os.path.join(ok_dir, "index.ts"), "w", encoding="utf-8") as f:
            f.write("const b = require('./b');\n"
                    "Component({ behaviors: [b],\n"
                    "  properties: { title: { type: String, value: '' } },\n"
                    "  data: { sub: '', rows: [] },\n"
                    "  methods: { load() { this.setData({ dyn: 1 }); } } });")
        with io.open(os.path.join(ok_dir, "b.ts"), "w", encoding="utf-8") as f:
            f.write("module.exports = Behavior({ data: { _dbg: false } });")
        assert "s-ok" not in guard.scan(d), "守卫误报合法声明来源 —— 守卫过宽"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ======================================================================
# 裁-06（批 B）：四类误判判据补齐 ＋ pages/** 扩面
# ======================================================================
#  试扫 45 页命中 16 标识符，逐条核实 16/16 全误报（四类归因见
# docs/方案/-小程序组件宿主布局与模板变量声明收口.md §七）：
#   A <wxs module="X"> 模块名未纳入声明源
#   B 方法名经属性透传 requestMethod="{{fn}}"（本非数据变量）
#   C 内联对象/数组字面量的键被当顶层标识符
#   D setData({ groups, }) ES6 简写未被 _top_level_keys 识别（守卫本体真缺陷，组件面同病）
# 顺序纪律：先补四类判据（每类一条「不得误报」红线 + 违规样例必红的自证），
# 复扫 45 页要求 0 命中，才把 pages/** 纳入默认扫描面。

import shutil as _shutil  # noqa: E402
import uuid as _uuid  # noqa: E402


def _mktmp(tag):
    d = os.path.join(ROOT, "scripts", "tmp", "guard-tests", "wxml-vars-" + tag + "-" + _uuid.uuid4().hex[:8])
    _shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    return d


def _mkpage(base, rel, wxml, ts):
    """页面形态：<rel>.wxml 与 <rel>.ts 同目录同名（与 miniprogram/pages 体例一致）。"""
    import io
    d = os.path.join(base, os.path.dirname(rel)) if os.path.dirname(rel) else base
    os.makedirs(d, exist_ok=True)
    with io.open(os.path.join(base, rel + ".wxml"), "w", encoding="utf-8") as f:
        f.write(wxml)
    with io.open(os.path.join(base, rel + ".ts"), "w", encoding="utf-8") as f:
        f.write(ts)


def _scan_page_case(wxml, ts):
    d = _mktmp("case")
    try:
        _mkpage(d, "p/case", wxml, ts)
        return guard.scan_pages(d)
    finally:
        _shutil.rmtree(d, ignore_errors=True)


def test_d_setdata_es6_shorthand_declared():
    """红线 D（守卫本体真缺陷）：setData({ groups, }) 简写必须计入声明源。"""
    bad = _scan_page_case(
        "<view>{{groups}}</view>",
        "Page({ data: { x: 1 }, onLoad() { const groups: any[] = []; this.setData({ groups, }); } });",
    )
    assert not bad, "D 误判未修：setData 简写键未被识别为声明源 %s" % (bad,)
    # 组件面同病同修：_top_level_keys 是两族共用判据
    d = _mktmp("comp")
    try:
        import io
        os.makedirs(os.path.join(d, "c-d"))
        with io.open(os.path.join(d, "c-d", "index.wxml"), "w", encoding="utf-8") as f:
            f.write("<view>{{rows}}</view>")
        with io.open(os.path.join(d, "c-d", "index.ts"), "w", encoding="utf-8") as f:
            f.write("Component({ data: {}, methods: { load() { const rows = []; this.setData({ rows, }); } } });")
        assert "c-d" not in guard.scan(d), "D 组件面简写仍误报 %s" % guard.scan(d)
    finally:
        _shutil.rmtree(d, ignore_errors=True)


def test_a_wxs_module_name_declared():
    """红线 A：<wxs module="X"> 注册的模块名是合法声明源。"""
    bad = _scan_page_case(
        '<wxs src="/utils/emoji.wxs" module="emoji" /><view>{{emoji.fmt(item.content)}}</view>',
        "Page({ data: { rows: [] } });",
    )
    assert not bad, "A 误判未修：wxs 模块名未纳入声明源 %s" % (bad,)


def test_b_method_name_via_attribute_passthrough():
    """红线 B：Page 对象上的方法名经属性透传（requestMethod="{{fn}}"）不是数据变量，不得判缺。"""
    bad = _scan_page_case(
        '<s-upload requestMethod="{{uploadMethod}}" />',
        "Page({ data: {}, uploadMethod(files: any[]) { return files; } });",
    )
    assert not bad, "B 误判未修：方法名属性透传未计入声明源 %s" % (bad,)


def test_c_inline_object_literal_keys_not_idents():
    """红线 C：内联对象/数组字面量的**键**不得当顶层标识符（值仍要判）。"""
    bad = _scan_page_case(
        "<s-skeleton lines=\"{{[{ avatar: true, avatarSize: 96, gap: 20,"
        " rows: [{ width: '40%', height: 32, radius: 8 }] }]}}\" />",
        "Page({ data: {} });",
    )
    assert not bad, "C 误判未修：内联字面量键被当未声明标识符 %s" % (bad,)
    # 收窄自证：字面量**值**位上的未声明标识符仍须抓到（判据不得整体闭眼）
    bad2 = _scan_page_case(
        "<view x=\"{{[{ label: legitName }]}}\" />",
        "Page({ data: { legitName: '' } });",
    )
    assert not bad2, "值位合法引用被误杀 %s" % (bad2,)
    bad3 = _scan_page_case(
        "<view x=\"{{[{ label: ghostKey }]}}\" />",
        "Page({ data: {} });",
    )
    assert bad3.get("p/case") == ["ghostKey"], "内联字面量值位的真漏判被顺手放过：%s" % (bad3,)


def test_pages_guard_catches_undeclared_ident():
    """扩面前自证：页面扫描面不是永真闸——未声明标识符必须抓到。"""
    bad = _scan_page_case(
        "<view hidden=\"{{isHidden}}\">{{ghost}}</view>",
        "Page({ data: { isHidden: false } });",
    )
    assert bad.get("p/case") == ["ghost"], "页面守卫空壳（未声明标识符漏判）：%s" % (bad,)


def test_page_wxml_vars_declared_on_current_board():
    """扩面红线：现盘全部页面 wxml 复扫必须 0 命中，才允许把 pages/** 纳入默认面。"""
    assert hasattr(guard, "scan_pages"), "守卫未实现页面扫描入口 scan_pages"
    bad = guard.scan_pages()
    assert not bad, "页面复扫仍有命中（真缺陷须停下上报，禁放宽判据凑零）：%s" % (bad,)
    n = sum(1 for _d, _dirs, fs in os.walk(guard.PAGES_DIR) for f in fs if f.endswith(".wxml"))
    assert n >= 12, "页面扫描面已塌（现盘仅 %d 个 wxml，判据/目录变更需同步本用例）" % n


def test_default_surface_includes_pages():
    """扩面收口：默认扫描面必须同时覆盖组件与页面（scan_all 含 pages 相对路径键）。"""
    assert hasattr(guard, "scan_all"), "守卫未实现默认合并面 scan_all"
    keys = guard.scan_all()
    assert isinstance(keys, dict)
    assert guard.PAGES_DIR in guard.DEFAULT_TARGETS, "pages/** 未进默认扫描集"
    assert guard.COMP_DIR in guard.DEFAULT_TARGETS, "组件面被挤出默认集"


# ======================================================================
# 别名遮蔽规则：wx:for 生效别名（未声明 wx:for-item / wx:for-index 时为默认
# item / index，显式声明则为该别名）命中同名脚本 data 块顶层键 ⇒ 循环子树内
# 页面 data 同名键不可达（整枝不渲染、零报错）。判据 = 要求显式命名消歧，
# 任意嵌套深度的循环都判； setData / properties 同名键不参与（见守卫 docstring）。
# ======================================================================


def _shadow_hits(bad, rel):
    """从违规清单里筛出别名遮蔽条目（其余项属未声明标识符规则）。"""
    return [e for e in bad.get(rel, []) if "遮蔽" in e]


def test_shadow_bare_default_item_caught():
    """变异自证·页面面：有 data.item + 裸 wx:for（默认别名 item）必红；显式 wx:for-item 消歧转绿。"""
    ts = "Page({ data: { item: null, logs: [] } });"
    bad = _scan_page_case('<view wx:for="{{logs}}" wx:key="id">{{item.name}}</view>', ts)
    hits = _shadow_hits(bad, "p/case")
    assert len(hits) == 1, "遮蔽规则空壳（默认别名 item 遮蔽 data.item 漏判）: %s" % (bad,)
    assert hits[0].startswith("wx:for L1 默认别名 item 遮蔽 data.item"), hits[0]
    ok = _scan_page_case(
        '<view wx:for="{{logs}}" wx:for-item="log" wx:key="id">{{log.name}}</view>', ts)
    assert not ok, "遮蔽规则误报：已显式声明 wx:for-item 仍判遮蔽 %s" % (ok,)


def test_shadow_bare_default_index_caught():
    """变异自证·对称形态：data.index + 缺 wx:for-index（默认别名 index）必红；显式 wx:for-index 转绿。"""
    ts = "Page({ data: { index: 0, rows: [] } });"
    bad = _scan_page_case("<view wx:for=\"{{rows}}\">{{index}}</view>", ts)
    hits = _shadow_hits(bad, "p/case")
    assert len(hits) == 1, "默认别名 index 遮蔽 data.index 漏判: %s" % (bad,)
    assert hits[0].startswith("wx:for L1 默认别名 index 遮蔽 data.index"), hits[0]
    ok = _scan_page_case('<view wx:for="{{rows}}" wx:for-index="i">{{i}}</view>', ts)
    assert not ok, "显式 wx:for-index 消歧后仍误报 %s" % (ok,)


def test_shadow_explicit_alias_equals_data_key_caught():
    """显式把别名声明成 data 同名键（wx:for-item="item"）同样是遮蔽，必红；换成他名转绿。"""
    ts = "Page({ data: { item: null, rows: [] } });"
    bad = _scan_page_case('<view wx:for="{{rows}}" wx:for-item="item">{{item.name}}</view>', ts)
    hits = _shadow_hits(bad, "p/case")
    assert len(hits) == 1, "显式别名 == data.item 漏判: %s" % (bad,)
    assert hits[0].startswith('wx:for L1 wx:for-item="item" 遮蔽 data.item'), hits[0]
    ok = _scan_page_case('<view wx:for="{{rows}}" wx:for-item="row">{{row.name}}</view>', ts)
    assert not ok, "他名别名被误报 %s" % (ok,)


def test_shadow_nested_loop_caught():
    """嵌套深度不参与判据：外层已显式消歧、内层裸 wx:for 的默认别名照样遮蔽 data.item。"""
    ts = "Page({ data: { item: null, groups: [] } });"
    bad = _scan_page_case(
        '<view wx:for="{{groups}}" wx:for-item="grp">{{grp.name}}'
        '<view wx:for="{{grp.items}}">{{item.name}}</view></view>', ts)
    hits = _shadow_hits(bad, "p/case")
    assert len(hits) == 1, "内层裸 wx:for 遮蔽 data.item 漏判: %s" % (bad,)
    assert hits[0].startswith("wx:for L1 默认别名 item 遮蔽 data.item"), hits[0]


def test_shadow_component_surface_caught():
    """组件面同判据：Component data.item + 裸 wx:for 必红（数据源仍是 data 块顶层键）。"""
    d = _mktmp("comp-shadow")
    try:
        import io
        os.makedirs(os.path.join(d, "c-shadow"))
        with io.open(os.path.join(d, "c-shadow", "index.wxml"), "w", encoding="utf-8") as f:
            f.write('<view wx:for="{{logs}}">{{item.name}}</view>')
        with io.open(os.path.join(d, "c-shadow", "index.ts"), "w", encoding="utf-8") as f:
            f.write("Component({ data: { item: null, logs: [] } });")
        hits = _shadow_hits(guard.scan(d), "c-shadow")
        assert len(hits) == 1, "组件面遮蔽漏判: %s" % (guard.scan(d),)
    finally:
        _shutil.rmtree(d, ignore_errors=True)


def test_ghost_type_annotation_data_block_does_not_declare():
    """s-ghost 自证（批 V-c）：`data: {...}` 只出现在类型声明里＝真块缺席 ⇒ 仍必拦。

    并集改成读全部同名块后，判据不能顺带把「类型成员」当成已声明。带 `?` 可选修饰的
    成员（`ghostKey?: unknown[]`）在 `_top_level_keys` 眼里不是键，该形状自身贡献 0 枚。
    """
    import io
    d = _mktmp("s-ghost")
    try:
        os.makedirs(os.path.join(d, "s-ghost"))
        with io.open(os.path.join(d, "s-ghost", "index.wxml"), "w", encoding="utf-8") as f:
            f.write("<view>{{ghostKey}}</view>")
        with io.open(os.path.join(d, "s-ghost", "index.ts"), "w", encoding="utf-8") as f:
            f.write("type Handle = { data: { ghostKey?: unknown[] } };\n"
                    "Component({ properties: { title: { type: String, value: '' } } });")
        bad = guard.scan(d)
        assert bad.get("s-ghost") == ["ghostKey"], \
            "同名块并集把类型声明当成了声明源（判据被放宽）: %s" % (bad,)

        bad2 = _scan_page_case(
            "<view>{{ghostKey}}</view>",
            "type Handle = { data: { ghostKey?: unknown[] } };\nPage({ onLoad() {} });",
        )
        assert bad2.get("p/case") == ["ghostKey"], \
            "页面面类型声明被误当声明源: %s" % (bad2,)
    finally:
        _shutil.rmtree(d, ignore_errors=True)


def test_keys_from_later_same_name_data_block_counted():
    """假红回归基准（批 V-c）：类型声明在前、真 data 块在后 ⇒ 后续块的键必须计入。

    实测形状＝pages/expense/submit.ts:38（类型片段）与 :58（真块）同文件重名；旧实现
    `re.search` 只读首块 ⇒ 真块永不被读到，现盘 9 枚命中里 8 枚是这一类假红。
    """
    ts = ("type Handle = { data: { ghost?: unknown[] } };\n"
          "Page({ data: { laterKey: [] as string[], nums: [] } });")
    ok = _scan_page_case("<view>{{laterKey}}{{nums.length}}</view>", ts)
    assert not ok, "后续同名块的顶层键未计入声明源（只读首块的老缺陷）: %s" % (ok,)
    # 双向自证：首块（类型声明）仍不贡献键——引用 `ghost` 本身照样必拦
    bad = _scan_page_case("<view>{{ghost}}</view>", ts)
    assert bad.get("p/case") == ["ghost"], "类型声明成员被并集放行（漏判）: %s" % (bad,)


def test_shadow_clean_board_zero_hit():
    """红线·现盘零误报：真实组件面 + 页面面复扫，遮蔽条目必须为 0（含 detail.wxml 修复回归基准）。"""
    bad = guard.scan_all()
    hits = [e for entries in bad.values() for e in entries if "遮蔽" in e]
    assert not hits, "现盘遮蔽判据命中（真缺陷须停下上报，禁放宽判据凑零）: %s" % (hits,)
