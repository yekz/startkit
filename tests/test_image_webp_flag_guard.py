# -*- coding: utf-8 -*-
"""小程序 webp 旗标守卫：`<image>` 的动态 src 必须带 `webp`（2026-10-06 建，基线 0，无豁免）。

背景（真实回归面，非假想）：
  2026-10-05 老板裁定⑥ 把缩略图派生后缀**全局**改成 `.webp`（单源 = `@app/common::thumbRelPath`）。
  微信 `<image>` 组件**默认不解析 webP 格式**（官方口径：类型 boolean、缺省 false、「默认不解析 webP
  格式，只支持网络资源」、基础库 2.9.0 起支持）。⇒ 后缀一翻而端上无 `webp` 旗标 = 该图位**恒进
  `bind:error`**，缩略图整排空白。裁定档：docs/方案/2026-10-04-笑铺原图WebP转换实施计划.md §1.7c。

判据（miniprogram 全仓 .wxml，注释已剥离）：
  R1 凡 `src="{{...}}"`（动态绑定＝可能是服务端下发的 /uploads/ 串，含缩略图与原图两种代次）的
     `<image>` 必须带 `webp` 旗标（裸属性 `webp` 或 `webp="{{...}}"` 均算已带）。
     理由：旗标对非 webp 图（jpg/png/本地临时件/data URI）是无害空操作，而漏标对 webp 图是恒失败——
     判据取「动态 src 一律带」这一机械形态，禁按变量名猜「这张像不像服务端图」（名单式豁免必然漂移）。
  R2 静态字面路径的 `<image>`（`src="/assets/logo.png"`）不要求旗标——仓内打包件恒为 png/jpg。

用法：python -m pytest tests/test_image_webp_flag_guard.py -q
"""
import os
import re

from _arch_util import ROOT

MP_ROOT = os.path.join(ROOT, "miniprogram")
_SKIP_DIRS = {"node_modules", "miniprogram_npm", ".git", "dist", ".build"}

_WXML_COMMENT = re.compile(r"<!--.*?-->", re.S)
# 同 test_image_preview_guard 的标签正则：属性段允许引号内出现 >，故多行标签与 {{a > b}} 均可解析
_TAG = re.compile(r"<(/?)(image)\b((?:\"[^\"]*\"|'[^']*'|[^>\"'])*?)(/?)>", re.S)
_SRC = re.compile(r"\bsrc\s*=\s*\"([^\"]*)\"")
# 属性位上的 webp：前一字符是空白／`/`／行首，后一是 `=`／空白／`/`／串尾。
# 不用裸 \bwebp\b —— 那会把 src="{{item.webp}}" 这类**值内**子串误判成已带旗标。
_WEBP = re.compile(r"(?:^|[\s/])webp(?:\s*=|[\s/]|$)")


def scan_wxml(src):
    """返回「动态 src 但缺 webp 旗标」的违规行号（1-based）。"""
    hits = []
    for m in _TAG.finditer(src):
        closing, attrs = m.group(1), m.group(3)
        if closing:
            continue
        sm = _SRC.search(attrs)
        if not sm or "{{" not in sm.group(1):
            continue  # 无 src 或静态字面路径（R2）
        if _WEBP.search(attrs):
            continue
        hits.append(src.count("\n", 0, m.start()) + 1)
    return hits


def _iter_wxml():
    for dirpath, dirnames, filenames in os.walk(MP_ROOT):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS]
        for fn in sorted(filenames):
            if fn.endswith(".wxml"):
                yield os.path.join(dirpath, fn)


def test_dynamic_image_src_carries_webp_flag():
    """R1：动态 src 的 `<image>` 必须带 `webp`，否则 .webp 缩略图在微信侧恒进 error 回退。"""
    offenders = []
    for path in _iter_wxml():
        rel = os.path.relpath(path, ROOT)
        with open(path, encoding="utf-8") as f:
            src = _WXML_COMMENT.sub(lambda m: "\n" * m.group(0).count("\n"), f.read())
        for line in scan_wxml(src):
            offenders.append(f"{rel}:{line}")
    assert not offenders, (
        "以下 <image> 的动态 src 缺 webp 旗标 —— 微信 image 组件默认不解析 webP，"
        "缩略图派生后缀已是 .webp（@app/common 单源），漏标即恒图裂：\n  "
        + "\n  ".join(offenders)
    )


def test_guard_catches_violation():
    """变异检测：守卫必须能抓到真实缺标，且不误伤规范写法与静态图。"""
    bad = '<image wx:if="{{photo}}" src="{{photo}}" mode="aspectFill" />'
    assert scan_wxml(bad), "守卫未能识别缺 webp 的动态 src"

    good = '<image wx:if="{{photo}}" src="{{photo}}" webp mode="aspectFill" />'
    assert not scan_wxml(good), "守卫误报：裸 webp 旗标是规范写法"

    good_bound = '<image src="{{displaySrc}}" webp="{{true}}" mode="aspectFill" />'
    assert not scan_wxml(good_bound), "守卫误报：webp=\"{{true}}\" 绑定形态同样合规"

    static = '<image class="brand-logo" src="/assets/logo.png" mode="aspectFit" />'
    assert not scan_wxml(static), "守卫误报：静态字面本地图不要求旗标（R2）"

    value_lookalike = '<image src="{{item.webp}}" mode="aspectFill" />'
    assert scan_wxml(value_lookalike), "守卫误报：值内的 .webp 子串不算已带旗标（漏标必须抓到）"

    commented = '<!-- <image src="{{item}}" /> -->'
    assert not scan_wxml(_WXML_COMMENT.sub("", commented)), "守卫误报：注释里的示意标签不该判"

    multiline = '<image\n  src="{{item}}"\n  mode="aspectFill"\n  webp\n/>'
    assert not scan_wxml(multiline), "守卫误报：多行标签上的 webp 旗标须被认到"
    assert scan_wxml('<image\n  src="{{item}}"\n  mode="aspectFill"\n/>'), "守卫误报：多行缺标须被抓到"
