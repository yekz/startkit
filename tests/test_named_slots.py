# -*- coding: utf-8 -*-
# G-NS：组件模板声明了具名 slot（<slot name="x">），index.ts 必须开 multipleSlots: true
# （老板真机二修伴生守卫，铁律 5.6 同族第二次）。
# 根因：微信自定义组件不声明 multipleSlots 时，宿主传的 slot="name" 内容被静默投进**默认匿名槽**；
# 组件模板若无匿名槽（如 s-item-card 只有 <slot name="action"/>）⇒ 内容整棵不渲染、无任何报错。
# 先例 s-navbar  真机（当时逐件修，未立守卫）；本次复发于 s-item-card：
# 渲染测试**看不见**具名槽内容（CHANGE_CHECKLIST-PITFALLS ：s-card 声明了
# multipleSlots 也测不到），故只能静态守卫 + 真机复验；本守卫锁死组件侧声明面防复发。
# 注：模板只用匿名 slot（<slot></slot> / <slot />）者无需 multipleSlots，不属本守卫管辖。
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMPONENTS_DIR = os.path.join(ROOT, "miniprogram", "components")

_NAMED_SLOT = re.compile(r"<slot\b[^>]*\bname\s*=\s*[\"']([^\"']+)[\"']")
_MULTIPLE_SLOTS = re.compile(r"multipleSlots\s*:\s*true")


def scan(root):
    """返回 root 下「模板有具名 slot 但 index.ts 未开 multipleSlots」的组件清单。

    元素形如 "s-item-card[action]"，空列表 = 全合规。root 参数化以便差分自证喂临时树。
    """
    offenders = []
    if not os.path.isdir(root):
        return offenders
    for name in sorted(os.listdir(root)):
        comp_dir = os.path.join(root, name)
        wxml = os.path.join(comp_dir, "index.wxml")
        ts = os.path.join(comp_dir, "index.ts")
        if not (os.path.isfile(wxml) and os.path.isfile(ts)):
            continue
        with open(wxml, encoding="utf-8") as f:
            named = _NAMED_SLOT.findall(f.read())
        if not named:
            continue
        with open(ts, encoding="utf-8") as f:
            if _MULTIPLE_SLOTS.search(f.read()):
                continue
        for slot_name in sorted(set(named)):
            offenders.append(f"{name}[{slot_name}]")
    return offenders


def test_named_slot_without_multiple_slots_caught(tmp_path):
    """差分自证：漏开 multipleSlots 的具名槽组件必被抓；已开的多槽组件、
    纯匿名槽组件、无模板件三类零误报。"""
    def _mk(name, wxml, ts):
        d = tmp_path / name
        d.mkdir()
        (d / "index.wxml").write_text(wxml, encoding="utf-8")
        (d / "index.ts").write_text(ts, encoding="utf-8")

    _mk("bad-both-forms",
        '<view><slot name="action" /></view><view><slot name="extra"></slot></view>',
        "Component({ properties: {} });")
    _mk("good-multi",
        '<view><slot name="action" /></view>',
        "Component({ options: { multipleSlots: true }, properties: {} });")
    _mk("good-anonymous-only",
        '<view><slot></slot></view>',
        "Component({ properties: {} });")
    _mk("good-no-template", "", "Component({ properties: {} });")

    assert scan(str(tmp_path)) == ["bad-both-forms[action]", "bad-both-forms[extra]"]


def test_named_slot_multiple_slots_hard_zero_in_repo():
    """真仓硬零：任一 miniprogram/components/* 模板出现具名 slot，其 index.ts 必须开 multipleSlots。"""
    offenders = scan(COMPONENTS_DIR)
    assert not offenders, (
        "组件模板声明了具名 slot 却未开 multipleSlots —— 微信会把宿主 slot=\"name\" 的内容"
        "静默投进默认匿名槽，模板无匿名槽时内容整棵不渲染且无报错（2026-09-29 s-item-card 全站动作槽消失根因）。"
        "改形：Component options 内加 multipleSlots: true。违规: " + ", ".join(offenders)
    )
