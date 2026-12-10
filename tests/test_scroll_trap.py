# -*- coding: utf-8 -*-
"""WXML 滚动陷阱守卫（tools/check_scroll_trap.py 的 pytest 包装）。

判据：拦截型节点（catchtouchmove / touch-action:none）子树内不得存在 css 滚动容器
（overflow-y/overflow: auto|scroll）。拦截沿祖先链生效，子树原生滚动静默失效，
内容被顶出可视区表现为「没渲染」——2026-09-13 workbench 打卡弹窗生产事故同型。
harness 无布局/真实手势能力测不出，此守卫是唯一的结构级回归闸。

守卫的守卫（test_architecture.py 设计 4 前置）：喂违规样本断言能抓到，
喂 s-modal 兄弟化/FAB 悬浮球/原生滚动组件等合法样本断言不误报（防守卫过宽）。
"""
import os
import sys

from _arch_util import ROOT

sys.path.insert(0, os.path.join(ROOT, "tools"))
import check_scroll_trap as guard  # noqa: E402


def test_wxml_no_scroll_trap():
    """全仓真实 wxml：拦截节点子树均无 css 滚动容器。"""
    bad = guard.scan()
    assert not bad, "滚动陷阱（子树原生滚动被拦截静默杀死，内容不可达）: %s" % bad


def _write(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)


def _mk_mp(root):
    """合成 miniprogram 骨架：app.wxss + 页面 + 组件目录。"""
    _write(os.path.join(root, "app.wxss"), "/* 全局 */\n")
    return root


def test_scroll_trap_guard_catches_violation():
    """守卫的守卫：T1/T2 陷阱 × 子树滚动容器必须抓到（含 app.wxss 与内联 style 面）。"""
    import shutil
    import uuid

    d = os.path.join(ROOT, "scripts", "tmp", "guard-tests",
                     "scroll-trap-" + uuid.uuid4().hex[:8])
    shutil.rmtree(d, ignore_errors=True)
    mp = os.path.join(d, "mp")
    try:
        _mk_mp(mp)

        # T1：catchtouchmove 祖先 × 子树 class 滚动容器（wxss 定义在本页）
        _write(os.path.join(mp, "pages", "p1", "p1.wxml"),
               '<view class="mask" catchtouchmove="noop">\n'
               '  <view class="panel"><view class="body">长内容</view></view>\n'
               '</view>')
        _write(os.path.join(mp, "pages", "p1", "p1.wxss"),
               ".mask { position: fixed; }\n"
               ".body { overflow-y: auto; }")
        # 追面：滚动类定义在 app.wxss（页面继承全局样式）也必须抓到
        _write(os.path.join(mp, "pages", "p2", "p2.wxml"),
               '<view catchtouchmove="noop"><view class="global-scroll"/></view>')
        _write(os.path.join(mp, "pages", "p2", "p2.wxss"), "/* 空 */\n")
        _write(os.path.join(mp, "app.wxss"),
               "/* 全局 */\n.global-scroll { overflow: scroll; }")
        # 追面：内联 style 版本
        _write(os.path.join(mp, "pages", "p3", "p3.wxml"),
               '<view catchtouchmove="noop">'
               '<view style="overflow-y:auto; padding: 8rpx;"/></view>')
        _write(os.path.join(mp, "pages", "p3", "p3.wxss"), "/* 空 */\n")
        # T2：touch-action:none（wxss class）祖先 × 子树滚动容器
        _write(os.path.join(mp, "pages", "p4", "p4.wxml"),
               '<view class="t-mask"><view class="t-body"/></view>')
        _write(os.path.join(mp, "pages", "p4", "p4.wxss"),
               ".t-mask { touch-action: none; }\n"
               ".t-body { overflow-y: auto; }")

        bad = {f["file"] for f in guard.scan(mp)}
        assert bad == {
            os.path.join("pages", "p1", "p1.wxml"),
            os.path.join("pages", "p2", "p2.wxml"),
            os.path.join("pages", "p3", "p3.wxml"),
            os.path.join("pages", "p4", "p4.wxml"),
        }, "守卫空壳（漏抓）: %s" % bad

        # 组件样式隔离：组件 wxml 的 class 定义在 app.wxss 不生效 → 不得误报
        _write(os.path.join(mp, "components", "c", "index.wxml"),
               '<view class="mask" catchtouchmove="noop">'
               '<view class="global-scroll"/></view>')
        _write(os.path.join(mp, "components", "c", "index.wxss"),
               "/* 仅本组件样式，无滚动声明 */\n")
        bad = {f["file"] for f in guard.scan(mp)}
        assert os.path.join("components", "c", "index.wxml") not in bad, \
            "组件隔离未生效被误报（组件不吃 app.wxss）: %s" % bad
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_scroll_trap_guard_allows_safe_patterns():
    """守卫的守卫：兄弟化遮罩 / FAB 悬浮球 / 原生滚动组件三类合法形态不得误报。"""
    import shutil
    import uuid

    d = os.path.join(ROOT, "scripts", "tmp", "guard-tests",
                     "scroll-trap-ok-" + uuid.uuid4().hex[:8])
    shutil.rmtree(d, ignore_errors=True)
    mp = os.path.join(d, "mp")
    try:
        _mk_mp(mp)

        # 合法 a：s-modal 兄弟化范式——遮罩（touch-action:none / catchtouchmove）
        # 与滚动体互为兄弟，拦截不进内容子树（全仓收口后的安全结构）
        _write(os.path.join(mp, "pages", "p1", "p1.wxml"),
               '<view class="modal">\n'
               '  <view class="scrim"/>\n'
               '  <view class="content"><view class="body">内容</view></view>\n'
               '</view>')
        _write(os.path.join(mp, "pages", "p1", "p1.wxss"),
               ".scrim { touch-action: none; }\n"
               ".body { overflow-y: auto; }")
        # 合法 b：s-ai-fab 范式——catchtouchmove 节点子树为 canvas/字，无滚动容器
        _write(os.path.join(mp, "components", "fab", "index.wxml"),
               '<view catchtouchmove="onTouch"><canvas/><view class="glyph">问</view></view>')
        _write(os.path.join(mp, "components", "fab", "index.wxss"),
               "/* 无滚动声明 */\n")
        # 合法 c：原生滚动组件 scroll-view 在陷阱子树（原生手势不经 touchmove 拦截）
        _write(os.path.join(mp, "pages", "p2", "p2.wxml"),
               '<view catchtouchmove="noop">'
               '<scroll-view scroll-y class="sv-body">长列表</scroll-view></view>')
        _write(os.path.join(mp, "pages", "p2", "p2.wxss"),
               ".sv-body { height: 400rpx; }")

        bad = guard.scan(mp)
        assert not bad, "守卫过宽误报合法形态: %s" % bad
    finally:
        shutil.rmtree(d, ignore_errors=True)
