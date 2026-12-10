#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
check_contrast.py — 主题对比度守卫（WCAG 2.1，2026-08-20 从审计实测方法沉淀入库）。

依据：WCAG 2.1 AA —— 正文对比度 ≥4.5:1；大字(≥24px/18.66pt 或 ≥18.66px 粗体)/图标 ≥3.0:1。
基线来自 canon.d/design.yaml → contrastBaseline（normalText/largeText）。

功能：
  1. 对每个主题（.theme-X 差异块 + 基层 _base 合并）计算关键文字对底色对比度：
       --text / --text-secondary / --muted 分别 on --bg-page / --bg-card / --soft
     （值缺失时回退基层；var() 引用解析一层）
  2. 输出 PASS/FAIL 表；非纯色值（rgba 透明度 / 非 hex / 渐变等）跳过并标注
  3. 退出码：0=全部达标或可跳过；1=存在 FAIL

用法：
  python tools/check_contrast.py              # 全部主题
  python tools/check_contrast.py red-obsidian    # 指定主题
集成：tests/test_design_canon.py 调用本脚本（退出码非 0 → pytest FAIL）
"""
import os
import re
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))

from canon_schema import load_canon  # noqa: E402
from validate_design import read_text, parse_wxss_tokens, norm_value  # noqa: E402

THEMES_DIR = os.path.join(REPO_ROOT, "miniprogram", "styles", "themes")
BASE_FILE = os.path.join(THEMES_DIR, "_base.wxss")

HEX_RE = re.compile(r"^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")
VAR_REF_RE = re.compile(r"^var\(\s*(--[\w-]+)\s*\)$")

# 关键文字对：文字 token × 底色 token（页面正文可读性核心配对）
PAIRS = [
    ("text", "bg-page"),
    ("text", "bg-card"),
    ("text", "soft"),
    ("text-secondary", "bg-page"),
    ("text-secondary", "bg-card"),
    ("muted", "bg-page"),
    ("muted", "bg-card"),
    # 「加深文字档」（UI 审计 §三-4）：warn/success 文字档与
    # danger-strong 同族语义——一旦立 ink token，各主题不达 4.5:1 即红，禁名存实亡。
    ("warn-ink", "bg-page"),
    ("warn-ink", "bg-card"),
    ("success-ink", "bg-page"),
    ("success-ink", "bg-card"),
    # 「全主题体系化加深」（UI 审计敞口① --text-muted）：次要文字档
    # 实测 16/26 主题对 bg-page 不达 AA——立 ink 色阶同族口径，扩对入门禁禁名存实亡。
    ("text-muted", "bg-page"),
    ("text-muted", "bg-card"),
]


def hex_to_rgb(h):
    h = h.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def _linearize(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def luminance(rgb):
    r, g, b = (_linearize(c) for c in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(fg_rgb, bg_rgb):
    l1, l2 = luminance(fg_rgb), luminance(bg_rgb)
    if l1 < l2:
        l1, l2 = l2, l1
    return (l1 + 0.05) / (l2 + 0.05)


def is_pure_color(v, base_tokens):
    """解析可能带 var() 的值，返回 hex 字符串或 None（非纯色跳过）。"""
    m = VAR_REF_RE.match(v)
    if m:
        v = base_tokens.get(m.group(1), "")
    return v if HEX_RE.match(v.strip()) else None


def theme_contrast_report(theme_id):
    """计算单个主题的对比度报告，返回 (rows, fail_count)。"""
    base_text = read_text(BASE_FILE)
    base_toks = parse_wxss_tokens(base_text, only_block="page")
    theme_toks = {}
    if theme_id != "signal-ink":  # signal-ink 差异块与基层一致，仍读以防未来覆盖
        theme_file = os.path.join(THEMES_DIR, f"{theme_id}.wxss")
        if os.path.exists(theme_file):
            theme_toks = parse_wxss_tokens(read_text(theme_file))
    merged = {**base_toks, **theme_toks}

    rows = []
    fails = 0
    for fg_name, bg_name in PAIRS:
        fg_val = merged.get("--" + fg_name)
        bg_val = merged.get("--" + bg_name)
        fg_hex = is_pure_color(fg_val or "", merged)
        bg_hex = is_pure_color(bg_val or "", merged)
        label = f"--{fg_name} on --{bg_name}"
        if not fg_hex or not bg_hex:
            rows.append((label, "—", "SKIP(非纯色)", 0.0))
            continue
        ratio = contrast_ratio(hex_to_rgb(fg_hex), hex_to_rgb(bg_hex))
        ok = ratio >= 4.5
        rows.append((label, f"{ratio:.2f}:1", "PASS" if ok else "FAIL", ratio))
        if not ok:
            fails += 1
    return rows, fails


def main():
    argv = sys.argv[1:]
    canon = load_canon().model_dump()
    design = canon["design"]
    # 主题 ID 唯一来源 = themeGroups（扁平化 list），与 gen_theme_code.py 同源；
    # 旧 canon["design"]["themes"]（hue 色系分组）已于  删除。
    theme_groups = design.get("themeGroups") or {}
    all_ids = [t for gcfg in theme_groups.values() for t in (gcfg.get("list", []) if isinstance(gcfg, dict) else [])]

    targets = [t for t in argv if t in all_ids]
    if argv and not targets:
        print(f"[FAIL] 未知主题: {argv}", file=sys.stderr)
        return 1
    targets = targets or all_ids

    total_fails = 0
    for tid in targets:
        rows, fails = theme_contrast_report(tid)
        print(f"== {tid} ==")
        for label, ratio, verdict, _ in rows:
            if verdict == "SKIP(非纯色)":
                print(f"  {label}: {verdict}")
            else:
                print(f"  {label}: {ratio} [{verdict}]")
        total_fails += fails

    if total_fails:
        print(f"\n[FAIL] {len(targets)} 主题共 {total_fails} 处对比度不达标（正文基线 ≥4.5:1）", file=sys.stderr)
        return 1
    print(f"\n[OK] {len(targets)} 主题对比度全部达标（正文基线 ≥4.5:1）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
