# -*- coding: utf-8 -*-
"""图片预览接入守卫：上传图片「点击看大图 + 多图左右滑动」的纪律（2026-09-11 建，基线 0，无豁免）。

背景（真实 bug，非假想）：
  1) pages/lending/index.ts 归还凭证原实现是 `wx.previewImage` 只传被点的那一张 —— 凭证可多张，
     用户点开第一张后无法左右滑动看其余（2026-09-11 修复为传整组）。
  2) 上传图片展示位散落在多个页面/组件，新加一处极易漏接点击：pages/defect/detail 与
     pages/aftersale/detail 的 6 组图片长期「能看不能点」（2026-09-11 补齐）。

判据（miniprogram 全仓，注释已剥离）：
  R1 除 utils/preview-behavior.ts（唯一封装本体）外，禁止 `wx.previewImage(... urls: [ ... ])` 用
     单元素数组字面量 —— 语义上等于「单图预览」，多图位会退化为不能左右滑动。
     单图场景走 `this.previewUrls([url])`（函数调用参数，本守卫不拦）。
  R2 wxml 中绑定 `previewImages` 的标签必须带 data-url —— 缺它则 dataset.url 为空，
     urls 退化为空数组，点击没有任何反应（静默失效）。

统一入口：miniprogram/utils/preview-behavior.ts（previewUrls / previewImages）。
"""
import os
import re

from _arch_util import ROOT

MP_ROOT = os.path.join(ROOT, "miniprogram")

_SKIP_DIRS = {"node_modules", "miniprogram_npm", ".git", "dist"}

# 唯一封装本体（内部 wx.previewImage 传变量 list，天然不命中 R1；此豁免为防御性声明）
_PREVIEW_OWNER = os.path.join("miniprogram", "utils", "preview-behavior.ts")

_JS_BLOCK_COMMENT = re.compile(r"/\*.*?\*/", re.S)
_JS_LINE_COMMENT = re.compile(r"//[^\n]*")
_WXML_COMMENT = re.compile(r"<!--.*?-->", re.S)

_CALL = re.compile(r"wx\.previewImage\s*\(")
_ARRAY_URLS = re.compile(r"urls\s*:\s*\[")
_TAG = re.compile(r"<(/?)([A-Za-z][\w-]*)((?:\"[^\"]*\"|'[^']*'|[^>\"'])*?)(/?)>", re.S)
_PREVIEW_HANDLER = re.compile(r"(?:bind|catch)[:.\s]*tap\s*=\s*[\"']previewImages[\"']")
_DATA_URL = re.compile(r"data-url\s*=")


def _strip_js_comments(src):
    """剥离 JS/TS 注释，保留换行数以免行号偏移。"""
    src = _JS_BLOCK_COMMENT.sub(lambda m: "\n" * m.group(0).count("\n"), src)
    return _JS_LINE_COMMENT.sub("", src)


def scan_ts(src):
    """返回「wx.previewImage 传单元素字面量 urls」的违规行号（1-based）。"""
    hits = []
    for m in _CALL.finditer(src):
        # 只看调用起始后的一小段（本项目调用均为裸对象字面量，无需完整括号配平）
        tail = src[m.end(): m.end() + 300]
        if _ARRAY_URLS.search(tail):
            hits.append(src.count("\n", 0, m.start()) + 1)
    return hits


def scan_wxml(src):
    """返回「绑定 previewImages 但缺 data-url」的违规行号（1-based）。"""
    hits = []
    for m in _TAG.finditer(src):
        closing, _name, attrs = m.group(1), m.group(2), m.group(3)
        if closing or not _PREVIEW_HANDLER.search(attrs):
            continue
        if not _DATA_URL.search(attrs):
            hits.append(src.count("\n", 0, m.start()) + 1)
    return hits


def _iter_files(ext):
    for dirpath, dirnames, filenames in os.walk(MP_ROOT):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS]
        for fn in sorted(filenames):
            if fn.endswith(ext):
                yield os.path.join(dirpath, fn)


def test_no_single_element_urls_in_preview():
    """R1：多图位不得退化为单图预览（禁止 wx.previewImage 传单元素数组字面量）。"""
    offenders = []
    for path in _iter_files(".ts"):
        rel = os.path.relpath(path, ROOT)
        if rel == _PREVIEW_OWNER:
            continue
        with open(path, encoding="utf-8") as f:
            src = _strip_js_comments(f.read())
        for line in scan_ts(src):
            offenders.append(f"{rel}:{line}")
    assert not offenders, (
        "wx.previewImage 传了单元素数组字面量 —— 多图位会退化为「不能左右滑动」，"
        "单图场景请改用 this.previewUrls([url])（utils/preview-behavior）：\n  "
        + "\n  ".join(offenders)
    )


def test_preview_binding_has_data_url():
    """R2：绑定 previewImages 的标签必须带 data-url，否则点击静默无反应。"""
    offenders = []
    for path in _iter_files(".wxml"):
        rel = os.path.relpath(path, ROOT)
        with open(path, encoding="utf-8") as f:
            src = _WXML_COMMENT.sub(lambda m: "\n" * m.group(0).count("\n"), f.read())
        for line in scan_wxml(src):
            offenders.append(f"{rel}:{line}")
    assert not offenders, (
        "绑定 previewImages 的标签缺 data-url —— dataset.urls 为空，点击无任何反应：\n  "
        + "\n  ".join(offenders)
    )


def test_guard_catches_violation():
    """变异检测：守卫必须能抓到真实违规，否则是被架空的假门禁。"""
    bad = "previewReturnPhoto(e) {\n  const url = e.currentTarget.dataset.url;\n  wx.previewImage({ urls: [url] });\n}"
    assert scan_ts(bad), "守卫未能识别 wx.previewImage 的单元素字面量 urls"

    good = "wx.previewImage({ current: cur, urls: list });"
    assert not scan_ts(good), "守卫误报：urls 传变量列表是正确写法"

    good2 = "wx.previewImage({ current: url, urls: files.map((f) => f.url).filter(Boolean) });"
    assert not scan_ts(good2), "守卫误报：urls 传 map 结果数组是正确写法"

    bad_wxml = '<image src="{{item}}" bind:tap="previewImages" data-urls="{{group}}" />'
    assert scan_wxml(bad_wxml), "守卫未能识别缺 data-url 的 previewImages 绑定"

    good_wxml = '<image src="{{item}}" bind:tap="previewImages" data-url="{{item}}" data-urls="{{group}}" />'
    assert not scan_wxml(good_wxml), "守卫误报：规范写法被误判"

    commented = '<!-- <image bind:tap="previewImages" /> -->'
    stripped = _WXML_COMMENT.sub("", commented)
    assert not scan_wxml(stripped), "守卫误报：注释内的示例标签不应计入"
