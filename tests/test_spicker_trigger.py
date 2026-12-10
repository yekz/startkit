# G-P1：s-picker 触发器禁写入 slot="content"（实机四修伴生守卫）
# 根因：s-picker 的 slot="content" 转发链（s-picker→s-sheet→s-modal）整条挂在
# s-modal 的 wx:if="{{rendered}}" 之下，关闭态节点不生成 → 页面把可见触发器放进
# slot="content" 会静默消失（表现为「字段只有 title 没有内容」「选完不回显」）。
# 标准形 = 批D 口径：触发器 view 留在表单流，s-picker 作为纯弹层零子节点。
# 仓内曾中招 3 页 7 处（entry/item-edit/item-detail），已全部改形，本守卫锁死防复发。
# 注：slot="content" 的合法用途 = 弹层内附加内容（如 s-team-picker 的副文案），判定特征
# 是不带 tap 绑定；只有「带点击行为的触发器塞进 slot」才是本守卫要拦的形态。
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

_PICKER_BLOCK = re.compile(r"<s-picker\b[^>]*>(.*?)</s-picker>", re.S)
_SLOT_TAG = re.compile(r"<[a-zA-Z][^>]*slot=\"content\"[^>]*>")
_TAP_ATTR = re.compile(r"\b(bind:?tap|catch:?tap)=")


def _scan(text):
    """返回 text 中「s-picker 体内 slot=content 元素带 tap 绑定（即触发器被吞入弹层）」的命中数。"""
    hits = 0
    for body in _PICKER_BLOCK.findall(text):
        for tag in _SLOT_TAG.findall(body):
            if _TAP_ATTR.search(tag):
                hits += 1
    return hits


def test_spicker_slot_trigger_caught(tmp_path):
    """自证：带 tap 的 slot=content 触发器必被抓；弹层内附加内容（无 tap，如 s-team-picker 副文案）
    与标准形（体外触发器 + 自闭合弹层）零误报。"""
    bad = tmp_path / "bad.wxml"
    bad.write_text(
        '<s-picker visible="{{v}}" title="t">\n'
        '  <view slot="content" class="input" bindtap="openPicker">触发器</view>\n'
        "</s-picker>\n",
        encoding="utf-8")
    good = tmp_path / "good.wxml"
    good.write_text(
        '<view class="input" bindtap="open">触发器</view>\n'
        '<s-picker visible="{{v}}" title="t" bind:change="on" bind:cancel="off" />\n'
        '<s-picker visible="{{v2}}"><view slot="content" class="sub">弹层内副文案</view></s-picker>\n',
        encoding="utf-8")
    assert _scan(bad.read_text(encoding="utf-8")) == 1
    assert _scan(good.read_text(encoding="utf-8")) == 0


def test_spicker_slot_trigger_hard_zero_in_repo():
    """真仓硬零：miniprogram 任一 wxml 不得再把带 tap 的触发器塞进 s-picker 体内。"""
    offenders = []
    pages = os.path.join(ROOT, "miniprogram")
    for dirpath, dirnames, filenames in os.walk(pages):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".build")]
        for fn in filenames:
            if not fn.endswith(".wxml"):
                continue
            p = os.path.join(dirpath, fn)
            with open(p, encoding="utf-8") as f:
                n = _scan(f.read())
            if n:
                offenders.append(f"{os.path.relpath(p, ROOT)}×{n}")
    assert not offenders, (
        "s-picker slot=\"content\" 触发器会被弹层底座关闭态摘除（字段渲染为空，实机四修根因）。"
        "改形：触发器 view 留表单流，s-picker 零子节点。违规: " + ", ".join(offenders)
    )
