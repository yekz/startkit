# G-P2：WXML 表达式禁 `.includes(`（标签多选二次复发固化，铁律 5.6）
# 根因：WXML 表达式不支持 Array.prototype.includes，求值恒 undefined 且运行时无报错——
# 「选中态 class / wx:if」写法（如 `{{selectedTags.includes(item) ? 'on' : ''}}`）静默失效，
# 表现为「点选没有效果」「选中不打勾」。entry（三轮）与 item/edit（四轮）同因踩两次。
# 替代形：`{{list.indexOf(x) >= 0}}`（WXML 支持 indexOf），或在 ts 侧预计算布尔/类名。
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

_MUSTACHE = re.compile(r"\{\{(.*?)\}\}", re.S)


def _scan(text):
    """返回 text 的 {{...}} 表达式中出现 `.includes(` 的次数。"""
    return sum(1 for expr in _MUSTACHE.findall(text) if ".includes(" in expr)


def test_wxml_includes_caught(tmp_path):
    """自证：表达式内 .includes( 必被抓；indexOf 标准形与正文普通文字零误报。"""
    bad = tmp_path / "bad.wxml"
    bad.write_text(
        '<view class="chip {{selectedTags.includes(item) ? \'on\' : \'\'}}">{{item}}</view>',
        encoding="utf-8")
    good = tmp_path / "good.wxml"
    good.write_text(
        '<s-check-mark wx:if="{{draftTags.indexOf(item) >= 0}}"></s-check-mark>\n'
        "<text>支持 includes 语法吗？不支持。</text>",
        encoding="utf-8")
    assert _scan(bad.read_text(encoding="utf-8")) == 1
    assert _scan(good.read_text(encoding="utf-8")) == 0


def test_wxml_includes_hard_zero_in_repo():
    """真仓硬零：miniprogram 任一 wxml 表达式不得再出现 `.includes(`。"""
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
        "WXML 表达式不支持 Array.includes（恒 undefined、无报错，选中态静默失效）。"
        "改形：indexOf(x) >= 0 或 ts 侧预计算。违规: " + ", ".join(offenders)
    )
