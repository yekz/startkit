# -*- coding: utf-8 -*-
"""G-SLOT-PROJ：默认槽结构性投影弱闸（待办 2026-09-23 P2「其二」的乙档＝登记面 legacy，2026-10-03 建）。

背景（判据全文不在此复述，单源 = docs/方案/2026-10-01-待裁输入五项盘点批.md §B5 +
docs/CHANGE_CHECKLIST-PITFALLS.md §7.5 2026-09-25 条）：
测试渲染基座（miniprogram-simulate + j-component + miniprogram-exparser + jsdom）在**四因子同时成立**时
首插即抛 `NotFoundError: The child can not be found in the parent.`（空栈、跑序敏感、只在人工全量套件露头）：
  ① 接收方组件模板里，默认 `<slot>` **之前**的同层兄弟带条件属性（真件 = `s-sheet` 的 `.s-sheet-head`）；
  ② 宿主投影进该默认槽的**内容根是运行时创建的结构性节点**（`wx:if`/`wx:elif`/`wx:else`/`wx:for`，
     恒真 `wx:if="{{true}}"` 照抛 = 只认形状不认真假）；
  ③ 三层组件链 host→owner→receiver，且 owner 本身被**另一个组件**渲染（**页面直挂免疫**）；
  ④ 首帧之后还有一波经绑定链抵达接收方的属性更新（**运行期因子，静态不可判**）。

为什么是弱闸（乙）而不是静态三因子闸（甲，已按 §B5 §2 数字否决）：
  · 甲 拦不住真缺陷——④ 静态无从判，且在册修法（把投影包进无条件 wrapper）已让真缺陷链 `s-picker → s-sheet`
    不落在 ② 上；
  · 甲 落闸即产假红——①∧②∧③ 现查唯一命中站点 `form-mount-panel → schema-form → s-form-item` 今天实渲染**绿**。
  ⇒ 乙 = 把今天现查的 ①∧② 站点逐件入 `canon.d/guards.yaml slot_projection_legacy.pairs`，
     **只判新增**（新增即红，legacy 内不判）⇒ 现树零假红，结构性挡住「新写的 ② 形状」。

扫描口径（与本文件 census 数字一一对应，改判据须同步改 §B5 的在册数字）：
  · 接收方（①）= 动态现查，不写死清单：组件模板有**默认** `<slot>`（无 `name=`）且其**之前**存在带
    `wx:if`/`wx:elif`/`wx:else` 的同层兄弟。现树 = 11 个组件
    （s-upload/s-empty/s-page-intro/s-divider/s-dialog/s-form-item/s-chip/s-rule-note/s-sheet/s-cell-group/s-qr-box）。
    敏感性：前置兄弟只认 `wx:if` 与认 `wx:if∪wx:elif∪wx:else` **两档口径同得 11 个**（现查逐件相同）。
  · 站点（②）= 宿主模板里 `<接收方>` 元素的**直接子节点**且不带 `slot=`（带 `slot=` 者投具名槽，不入默认槽），
    其**根元素**带 ② 的四个结构性属性之一。现树按 (宿主模板 → 接收方) 去重 = **2 对**
    （`s-member-picker → s-sheet`、`schema-form → s-form-item`）= legacy 全集。
  · **宿主范围只取组件模板**（`miniprogram/components/**/index.wxml`），页面模板不入判据：
    因子 ③ 实证「owner 由页面直挂即免疫」，故页面把条件内容直投这些默认槽在形状上不构成风险。
    如实登记该口径的代价与现查数字：若把页面宿主一并纳入，①∧② = 14 对／45 站点（mine 11 处 s-cell-group、
    approval/detail 8 处、entry 5 处 s-form-item 等），legacy 将被迫收下 12 对**结构性免疫**的站点，
    且此后任何新页面写 `<view wx:if>` 进这些默认槽都会撞红 —— 那是假红，不是防回归。

执法面：违规 = 现查站点里 (宿主模板 → 接收方) 不在 legacy 清单。legacy 条目空转（对应站点已消失仍挂账）另判红，
与 ⑪⑫⑮⑱ 各台账「只减不增 + 空转即 FAIL」同口径：修掉一处投影就要删一行，防僵尸豁免。

写用例/改模板的豁免口径（后来人照此办事）：新增投影进 ① 组件默认槽时，**给内容包一层无条件 wrapper**
（真件先例 = `s-picker` 把条件内容收进 `<view class="sheet-content">`），而不是往 legacy 里塞条目；
确需长期挂账须老板裁定并同步 `tests/test_guards_ratchet.py` 的 guards 指纹快照。
"""
import json
import os
import re
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from canon_schema import load_guards  # noqa: E402

MP_REL = "miniprogram"
# ① 的「前置条件兄弟」属性集（含 elif/else：与只认 wx:if 同得现树 11 个，见模块头注敏感性）
COND_SIBLING_ATTRS = ("wx:if", "wx:elif", "wx:else")
# ② 的「运行时创建的结构性节点」属性集
STRUCT_ATTRS = ("wx:if", "wx:elif", "wx:else", "wx:for")

# 属性值里可能含 `>`（`wx:if="{{a > b}}"`），故标签匹配必须允许引号内的 >
_TAG_RE = re.compile(
    r"<!--.*?-->|<(/?)([a-zA-Z0-9_][a-zA-Z0-9_.-]*)((?:[^>\"']|\"[^\"]*\"|'[^']*')*?)(/?)>",
    re.S,
)
_ATTR_RE = re.compile(r"([a-zA-Z0-9_:.@-]+)(?:\s*=\s*(?:\"([^\"]*)\"|'([^']*)'|([^\s>]+)))?")


class _Node:
    __slots__ = ("tag", "attrs", "parent", "children", "line")

    def __init__(self, tag, attrs, parent, line):
        self.tag = tag
        self.attrs = attrs
        self.parent = parent
        self.children = []
        self.line = line


def parse_wxml(path):
    """WXML → 节点树（自研薄解析器：本守卫只需 tag/属性/父子序，不需表达式求值）。

    返回 (root, errors)；errors 非空 = 标签不闭合/不匹配，调用方必须 fail-closed
    （解析失真的树会让「扫不到」伪装成「合规」）。
    """
    with open(path, encoding="utf-8") as f:
        src = f.read()
    root = _Node("#root", {}, None, 0)
    stack = [root]
    errors = []
    for m in _TAG_RE.finditer(src):
        if m.group(0).startswith("<!--"):
            continue
        closing, tag, raw_attrs, self_close = m.group(1), m.group(2), m.group(3), m.group(4)
        line = src[: m.start()].count("\n") + 1
        attrs = {}
        for am in _ATTR_RE.finditer(raw_attrs or ""):
            val = am.group(2)
            if val is None:
                val = am.group(3)
            if val is None:
                val = am.group(4)
            attrs[am.group(1)] = val if val is not None else ""
        if closing:
            if len(stack) == 1:
                errors.append(f"{path}:{line} 多余闭合标签 </{tag}>")
                continue
            if stack[-1].tag != tag:
                errors.append(f"{path}:{line} 闭合 </{tag}> 与打开 <{stack[-1].tag}> 不匹配")
                for i in range(len(stack) - 1, 0, -1):
                    if stack[i].tag == tag:
                        del stack[i:]
                        break
                continue
            stack.pop()
            continue
        node = _Node(tag, attrs, stack[-1], line)
        stack[-1].children.append(node)
        if not self_close:
            stack.append(node)
    if len(stack) > 1:
        errors.append(f"{path} 存在未闭合标签：{[n.tag for n in stack[1:]]}")
    return root, errors


def _walk(node):
    yield node
    for child in node.children:
        for deeper in _walk(child):
            yield deeper


def _component_templates(mp_dir):
    """[(组件名, wxml 绝对路径)]；组件目录一律 components/<name>/index.wxml（现查单层深，无嵌套）。"""
    base = os.path.join(mp_dir, "components")
    out = []
    if not os.path.isdir(base):
        return out
    for name in sorted(os.listdir(base)):
        wxml = os.path.join(base, name, "index.wxml")
        if os.path.isfile(wxml):
            out.append((name, wxml))
    return out


def _json_map(json_path):
    """读 usingComponents 映射；文件缺失 = 空映射（全局注册另有 app.json 兜底）。"""
    if not os.path.isfile(json_path):
        return {}
    with open(json_path, encoding="utf-8") as f:
        return (json.load(f) or {}).get("usingComponents") or {}


def _resolves_to(mp_dir, host_wxml, tag, expect_name):
    """宿主是否真的把 `<tag>` 注册为组件目录 expect_name。

    判序：宿主同名 .json 局部注册 → app.json 全局注册。两处都没登记时**保守放行**（按 tag 认定接收方）——
    漏注册本身是另一种渲染缺陷（见 tests/test_named_slots.py 头注的 s-card 事故），不归本守卫判红，
    但形状风险须按最坏情况拦（本守卫宁可多判也不放过 ② 形状）。
    """
    own = os.path.join(os.path.dirname(host_wxml), os.path.splitext(os.path.basename(host_wxml))[0] + ".json")
    for src in (own, os.path.join(mp_dir, "app.json")):
        uc = _json_map(src)
        if tag in uc:
            path = uc[tag]
            if path.startswith("/"):
                rel = path.lstrip("/")
            else:
                rel = os.path.relpath(os.path.normpath(os.path.join(os.path.dirname(host_wxml), path)), mp_dir)
            return os.path.basename(os.path.dirname(rel)) == expect_name
    return True


def find_receivers(mp_dir):
    """① 接收方：默认 `<slot>` 之前存在条件同层兄弟的组件（返回 {组件名: [(slot 行, 兄弟 tag)]}）。"""
    hits = {}
    for name, wxml in _component_templates(mp_dir):
        tree, errors = parse_wxml(wxml)
        if errors:
            raise AssertionError(f"模板解析失真，判据不可信：{errors}")
        for slot in (n for n in _walk(tree) if n.tag == "slot" and "name" not in n.attrs):
            parent = slot.parent
            if parent is None:
                continue
            sibs = parent.children[: parent.children.index(slot)]
            cond = next(((s.tag,) for s in sibs for a in COND_SIBLING_ATTRS if a in s.attrs), None)
            if cond:
                hits.setdefault(name, []).append((slot.line, cond[0]))
    return hits


def find_sites(mp_dir, receivers=None):
    """①∧② 站点：组件宿主把结构性节点直投进 ① 组件的默认槽。

    返回 sorted [(宿主模板相对仓库根路径, 接收方组件名, 行号, 命中的结构属性串)]。

    宿主路径一律归一成「miniprogram/…」形态（相对**传入的 mp_dir**，非相对仓库根）——
    本守卫须能被 tmp_path 里的假 miniprogram 树复用（篡改自证），写死仓库根 relpath 会让假树
    产出「scripts/tmp/…/miniprogram/…」的键，与 legacy 条目永不相等＝闸在自证里失效。
    """
    receivers = find_receivers(mp_dir) if receivers is None else receivers
    sites = []
    for _host_name, wxml in _component_templates(mp_dir):
        tree, errors = parse_wxml(wxml)
        if errors:
            raise AssertionError(f"模板解析失真，判据不可信：{errors}")
        host_rel = f"{MP_REL}/{os.path.relpath(wxml, mp_dir).replace(os.sep, '/')}"
        for node in _walk(tree):
            if node.tag not in receivers:
                continue
            if not _resolves_to(mp_dir, wxml, node.tag, node.tag):
                continue
            for child in node.children:
                if "slot" in child.attrs:
                    continue  # 具名槽，不入默认槽
                cond = [a for a in STRUCT_ATTRS if a in child.attrs]
                if cond:
                    sites.append((host_rel, node.tag, child.line, "/".join(cond)))
    return sorted(sites)


def _legacy_pairs():
    """legacy 清单（单源 canon.d/guards.yaml slot_projection_legacy.pairs.values）。

    条目体例与 ⑪⑫⑮⑱ 台账同构 = 「宿主模板相对路径 :: 接收方组件名 :: 理由」。
    """
    g = load_guards()
    node = g.get("slot_projection_legacy", {}).get("pairs")
    assert node and node.get("note"), (
        "canon.d/guards.yaml 缺 slot_projection_legacy.pairs（或其 note）——"
        "本守卫的 legacy 清单唯一落点在该处，禁在测试文件内硬编码副本"
    )
    pairs = []
    for raw in node["values"]:
        # 与 tools/check_design_debt.py 的同构台账解析一致（maxsplit 切前两刀，理由段允许含 ::）
        parts = [x.strip() for x in str(raw).split("::", 2)]
        assert len(parts) == 3 and all(parts), (
            f"slot_projection_legacy 条目须为「宿主模板路径::接收方::理由」三段（现：{raw}）"
        )
        pairs.append(((parts[0], parts[1]), raw))
    return pairs


def scan(mp_dir, legacy=None):
    """返回违规站点串清单（空 = 合规）。legacy=None → 读 canon.d/guards.yaml 真清单。"""
    if legacy is None:
        legacy = {p for p, _ in _legacy_pairs()}
    return [
        f"{host}::{recv}@{line}（投影根带 {cond}）"
        for host, recv, line, cond in find_sites(mp_dir)
        if (host, recv) not in legacy
    ]


MP_DIR = os.path.join(ROOT, MP_REL)


def test_slot_projection_gate_hard_zero_in_repo():
    """真仓硬零：① 接收方的默认槽直投必须逐件在 legacy 台账内；新增 (宿主→接收方) 即红。

    红时的正确动作**不是**往台账塞条目，而是给投影包一层无条件 wrapper
    （真件先例 = s-picker 的 `<view class="sheet-content">`）——§B5 合成域 n05 实测该形状不抛。
    """
    offenders = scan(MP_DIR)
    assert not offenders, (
        "渲染基座缺陷形状新增：组件把 wx:if/wx:elif/wx:else/wx:for 的**根节点**直投进「默认 slot 前有"
        "条件同层兄弟」的接收方组件（四因子合取的 ①∧②；③④ 无从静态判，故一律先拦新增）。"
        "该形状在人工全量小程序套件里会让 exparser 首插抛 "
        "`NotFoundError: The child can not be found in the parent.`（空栈、跑序敏感）。"
        "修法 = 外层包无条件 <view>，让 slot 内容根恒为编译期节点。"
        "判据全文 = docs/方案/2026-10-01-待裁输入五项盘点批.md §B5；"
        "违规: " + ", ".join(offenders)
    )


def test_slot_projection_anchors_are_live():
    """防空壳：接收方扫描必须真认出在册的两枚 ① 组件，且 legacy 每一对都仍对应现查站点。

    两条各钉一种失真：① 扫描器退化（正则腐化 → receivers 变空 → 上一行永绿）；
    ② 僵尸豁免（投影已改齐却仍挂账 → 台账与真相脱钩，同 ⑫⑮「空转即 FAIL」）。
    """
    receivers = find_receivers(MP_DIR)
    for name in ("s-sheet", "s-form-item"):
        assert name in receivers, f"扫描器未认出已知 ① 接收方 {name}（判据或正则已漂移，本守卫形同虚设）"

    pairs = _legacy_pairs()
    live = {(host, recv) for host, recv, _, _ in find_sites(MP_DIR, receivers)}
    for key, raw in pairs:
        assert key in live, (
            f"slot_projection_legacy 条目空转：{raw}\n"
            "现查已无该 (宿主→接收方) 直投站点 ⇒ 该豁免已失去承载位，须删行并同步 guards 指纹快照"
            "（禁留僵尸豁免；删行前确认站点真已改齐，而非扫描器退化）。"
        )


def test_slot_projection_gate_catches_violation(tmp_path):
    """篡改自证：造一棵最小假 miniprogram 树，破损形状必红、四种合规形态必绿。"""
    mp = tmp_path / MP_REL
    comps = mp / "components"
    mp.mkdir(parents=True)
    comps.mkdir(parents=True)
    mp.joinpath("app.json").write_text(json.dumps({"usingComponents": {}}), encoding="utf-8")

    def _mk(name, wxml, uc=None, component=True):
        d = comps / name
        d.mkdir()
        (d / "index.wxml").write_text(wxml, encoding="utf-8")
        (d / "index.json").write_text(
            json.dumps({"component": component, "usingComponents": uc or {}}, ensure_ascii=False),
            encoding="utf-8",
        )

    # 接收方形状（①）：默认 slot 前有带 wx:if 的同层兄弟
    _mk("s-box", '<view class="box"><view class="box-head" wx:if="{{title}}"><text>{{title}}</text></view>'
                 "<slot></slot></view>")
    # 违规：组件宿主把 wx:if 根直投进默认槽
    _mk("s-bad", '<s-box title="{{t}}"><view wx:if="{{ok}}" class="sheet-content">x</view></s-box>',
        {"s-box": "../s-box/index"})
    # 合规四形：① 无条件 wrapper 包条件内容（在册修法）；② 投具名槽；③ 接收方无前置条件兄弟；④ 宿主是页面
    _mk("s-good-wrapper", '<s-box><view><text wx:if="{{ok}}">x</text></view></s-box>',
        {"s-box": "../s-box/index"})
    _mk("s-good-named", '<s-box><view slot="head" wx:if="{{ok}}">x</view></s-box>',
        {"s-box": "../s-box/index"})
    _mk("s-plain-box", '<view class="box"><slot></slot></view>')
    _mk("s-good-plain", '<s-plain-box><view wx:if="{{ok}}">x</view></s-plain-box>',
        {"s-plain-box": "../s-plain-box/index"})
    page_dir = mp / "pages" / "demo"
    page_dir.mkdir(parents=True)
    page_dir.joinpath("index.wxml").write_text(
        '<s-box><view wx:if="{{ok}}">x</view></s-box>', encoding="utf-8"
    )
    page_dir.joinpath("index.json").write_text(
        json.dumps({"usingComponents": {"s-box": "/components/s-box/index"}}), encoding="utf-8"
    )

    receivers = find_receivers(str(mp))
    assert set(receivers) == {"s-box"}, f"① 判据认错接收方：{sorted(receivers)}"

    hosts = {host for host, _, _, _ in find_sites(str(mp), receivers)}
    assert hosts == {f"{MP_REL}/components/s-bad/index.wxml"}, (
        f"② 站点判据失准（应只抓到 s-bad，页面宿主须免疫＝因子③）：{sorted(hosts)}"
    )

    assert scan(str(mp), legacy=set()) == [
        f"{MP_REL}/components/s-bad/index.wxml::s-box@1（投影根带 wx:if）"
    ], "空 legacy 时破损形状必红（否则本闸是空壳）"
    assert not scan(str(mp), legacy={("miniprogram/components/s-bad/index.wxml", "s-box")}), \
        "在册 legacy 命中即放行（弱闸语义＝只判新增）"


def test_slot_projection_scan_fails_closed_on_broken_template(tmp_path):
    """解析失真必须抛，不得把「读不懂」判成「合规」。"""
    mp = tmp_path / MP_REL
    d = mp / "components" / "s-box"
    d.mkdir(parents=True)
    (d / "index.wxml").write_text('<view wx:if="{{a}}"><slot></slot>', encoding="utf-8")  # 未闭合
    (d / "index.json").write_text(json.dumps({"component": True}), encoding="utf-8")
    with pytest.raises(AssertionError, match="解析失真"):
        find_receivers(str(mp))
