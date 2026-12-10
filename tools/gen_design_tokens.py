# gen_design_tokens.py — 由代码 token 生成视觉规范 token 表（小程序端/管理后台）
#
# 单一事实源（值）= 代码 token：
#   小程序端  miniprogram/styles/themes/_base.wxss（基础层）+ signal-ink.wxss（基准主题色）
#   管理后台  admin-web/src/styles/theme.css
# 语义列（用途/约束）为稳定设计注释，收拢于本文件 TOKEN_META（值永远从代码实时取，防漂移）。
# 生成物经 GEN:BLOCK 注入视觉规范文档（docs/design/小程序端/视觉规范.md、管理后台/视觉规范.md）；
# G-2 守卫（G2_GEN_DOMAINS）比对新鲜度。
#
# 用法：python tools/gen_design_tokens.py            # 写入两处 GEN:BLOCK
#      python tools/gen_design_tokens.py --stdout   # 打印（守卫比对用）
import os
import re
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MP_BASE = os.path.join(REPO_ROOT, "miniprogram", "styles", "themes", "_base.wxss")
MP_INK = os.path.join(REPO_ROOT, "miniprogram", "styles", "themes", "signal-ink.wxss")
ADMIN_CSS = os.path.join(REPO_ROOT, "admin-web", "src", "styles", "theme.css")
MP_DOC = os.path.join(REPO_ROOT, "docs", "design", "小程序端", "视觉规范.md")
ADMIN_DOC = os.path.join(REPO_ROOT, "docs", "design", "管理后台", "视觉规范.md")

# token → (用途, 约束/对比度备注)  人写稳定语义（值从 wxss 实时取，防漂移）
TOKEN_META = {
    # —— 2.1 信号红三级 + chrome ——
    "--signal": ("功能性焦点：主操作按钮、选中态、链接、徽标、数据高亮", "每屏 ≤ 1 处；禁止装饰"),
    "--brand": ("功能性焦点：主操作按钮、选中态、链接、徽标、数据高亮", "preset neutral 色板下 = --primary（近黑，2026-08-26 lyra preset 应用后）"),
    "--signal-strong": ("深红强调：高亮/重点/选中、待审批实心胶囊底、主按钮底", "白字 5.41:1 PASS"),
    "--signal-ink": ("最深红：文字场景强调", "白底 7.16:1 PASS"),
    "--signal-weak": ("主色弱化底：badge/浅底", "禁止独立使用"),
    "--chrome": ("导航/筛选/选中/主操作（近黑）", "与品牌红分工"),
    "--chrome-weak": ("chrome 弱化底", "—"),
    # —— 2.2 语义色 ——
    "--warn": ("警告/待办提醒底色（临期与过期按红档，判据＝miniprogram/utils/format.ts expireInfo）", "1.69:1 ✗ 仅作图标/大号"),
    "--warn-ink": ("警告文字档（2026-09-19 加深文字档裁定）", "5.96:1 页底 PASS；深色主题桥接基色"),
    "--success": ("正常/通过/成功", "2.28:1 ✗ 仅作图标/大号"),
    "--success-ink": ("成功文字档（2026-09-19 加深文字档裁定）", "6.20:1 页底 PASS；深色主题桥接基色"),
    "--danger": ("错误/异常/报废", "3.84:1 仅大字；danger 永不实心"),
    "--danger-mask": ("错误遮罩：压图片的实底错误层取色位（2026-09-25 裁-16 立，s-upload 失败格）", "0.75 抢眼度为老板否决弱色后的定档；深色主题按 danger-red 换三通道"),
    "--danger-glow": ("错误光晕：实心危险底上 radial-gradient 高光取色位（2026-09-25 裁-16 立，workbench 迟到打卡钮）", "背景渐变非投影，去阴影主题不置 transparent"),
    "--danger-tint": ("错误底色：浅底错误提示条背景取色位（2026-09-25 裁-16 立，workbench 报错行）", "比 --danger-weak 8% 重一档；深色主题提浓为 2 倍基档"),
    "--holiday": ("法定假日格底色（深梅·降饱和版，与红系人流日班次双向拉开；跨主题稳定不随 --brand，2026-10-01 老板裁定去红→再裁降饱和定深梅）", "白字 5.39:1 PASS"),
    # —— 2.4 环境色 ——
    "--text": ("主文字", "15.41:1 / 页底 PASS"),
    "--text-secondary": ("次要文字", "6.01:1 / 页底 PASS"),
    "--text-muted": ("弱化文字（2026-09-19 全主题体系化加深裁定）", "4.67:1 / 页底 PASS"),
    "--bg-canvas": ("页面画布底（暖玫瑰灰，角色语义）", "—"),
    "--bg-surface": ("卡片/面板表面（白浮层，角色语义）", "—"),
    "--bg-control": ("控件/输入框表面（角色语义）", "—"),
    "--row-bg": ("行底", "—"),
    "--soft": ("极浅底/进度轨道", "—"),
    "--border": ("边框/分割线（暖灰）", "—"),
    "--border-control": ("控件边框档：输入/选择框描边专用（2026-09-22 立）", "--border 向 --text 混 35%，比发丝分隔线重一档"),
    "--line": ("边框/分割线（= --border）", "—"),
    "--white": ("白字锚点/浮层", "深底白字用"),
    # —— 3.3 间距（8pt 体系）——
    "--sp-2xs": ("微距（分隔线/极小间隙）", "原裸 4rpx"),
    "--sp-xs": ("基础小距", "原裸 8rpx"),
    "--sp-xs2": ("次小距", "原裸 12rpx"),
    "--sp-sm": ("标准距", "原裸 16rpx"),
    "--sp-md": ("中距", "—"),
    "--sp-md2": ("卡片行距/区块节奏距（14px 档）", "原裸 28rpx"),
    "--sp-lg": ("大距（卡片内边距）", "—"),
    "--sp-xl": ("超大距（页间距）", "—"),
    "--sp-2xl": ("极距（区块）", "—"),
    # —— 3.4 字号 ——
    "--font-mini": ("极小字（原 font-9）", "1 文件 / 3 处"),
    "--font-2xs": ("小字（原 font-10）", "2 文件 / 2 处"),
    "--font-tiny": ("微字", "20 文件 / 46 处"),
    "--font-xs": ("辅助", "31 文件 / 43 处"),
    "--font-sm": ("正文偏大", "21 文件 / 39 处"),
    "--font-md": ("正文/列表标题", "—"),
    "--font-lg": ("卡片标题", "—"),
    "--font-xl": ("页标题", "—"),
    # —— 3.5 圆角 ——
    "--radius-xs": ("小圆角/标签", "—"),
    "--radius-sm": ("按钮内/标签（td-radius-default）", "—"),
    "--radius": ("卡片/面板默认", "—"),
    "--radius-lg": ("弹层/大面板", "—"),
    "--radius-full": ("全圆角（胶囊/头像）", "—"),
    # —— 3.6 阴影 ——
    "--shadow-1": ("浅投影（卡片默认）", "—"),
    "--shadow-2": ("中等投影（浮层）", "—"),
    "--shadow-3": ("深投影（弹层）", "—"),
    "--shadow-up": ("上浮投影（sheet/fab）", "—"),
    # —— 3.13 控件几何（输入/选择控件高度单源）——
    "--ctl-fs": ("控件内文字字号", "= --font-xs2（26rpx），与 s-input 同口径"),
    "--ctl-line-h": ("控件内文字行盒高", "单行；26rpx × 1.4"),
    "--ctl-h": ("控件总高（输入框/选择框共用）", "行盒 + 上下内距 + 上下描边（0.5px × 2）"),
}

# 管理后台 token 语义（theme.css 值实时取）
ADMIN_META = {
    "--bg-page": "页面底",
    "--bg-panel": "面板/卡片",
    "--bg-elevated": "浮层",
    "--bg-hover": "悬停",
    "--border": "边框/分割线",
    "--text-primary": "主文字",
    "--text-secondary": "次要文字",
    "--text-muted": "弱化文字",
    "--brand": "品牌蓝（功能性焦点）",
    "--success": "正常/通过",
    "--danger": "错误/异常",
    "--warning": "警告",
    # —— 控件几何四档（立，见视觉规范 §3.5）：值随 --style-scale 缩放 ——
    "--ctl-xs": "最小控件档（Button size=xs）",
    "--ctl-sm": "紧凑档（Button/SelectTrigger size=sm）",
    "--ctl-h": "默认档（Input / SelectTrigger / Button 默认）",
    "--ctl-lg": "大档（Button size=lg）",
}

# 控件几何四档与 Tailwind 静态档的等价关系（视觉规范 §3.5 表格的「约束/备注」列）。
# 该关系是「令牌化零视觉回归」的判据：--style-scale=1（lyra 基准）时令牌数值等于静态档，
# 故把页面上的 h-6/h-7/h-8/h-9 替换为对应令牌不改变像素。值单源仍是 theme.css，此处只写对应名。
ADMIN_CTL_EQ = {
    "--ctl-xs": "等价静态档 h-6（scale=1 时 1.5rem）",
    "--ctl-sm": "等价静态档 h-7（scale=1 时 1.75rem）",
    "--ctl-h": "等价静态档 h-8（scale=1 时 2rem）",
    "--ctl-lg": "等价静态档 h-9（scale=1 时 2.25rem）",
}
ADMIN_CTL_ORDER = ["--ctl-xs", "--ctl-sm", "--ctl-h", "--ctl-lg"]


def _parse_theme_css(path):
    """theme.css 分主题提取：light = :root 基础层（preset 色板 + 自定义 token 桥接）；
    dark = .dark 块（preset dark 色板，2026-08-26 起固定白色主题，dark 保留备用）。"""
    text = open(path, encoding="utf-8").read()
    dark_m = re.search(r"^\.dark\s*\{", text, re.M)
    dark_pos = dark_m.start() if dark_m else len(text)
    light = _parse_tokens(text[:dark_pos])
    dark = _parse_tokens(text[dark_pos:]) if dark_m else {}
    return dark, light


def _parse_tokens(text):
    """提取 --token: value;（含行尾注释）。返回 {token: (value, comment)}。"""
    out = {}
    for m in re.finditer(r"--([\w-]+)\s*:\s*([^;]+?)\s*;", text):
        token = "--" + m.group(1)
        value = m.group(2).strip()
        # 行尾注释（同一行 /* ... */）
        line_start = text.rfind("\n", 0, m.start()) + 1
        line = text[line_start:m.end()]
        cm = re.search(r"/\*\s*(.*?)\s*\*/", line)
        comment = cm.group(1) if cm else ""
        if token not in out:  # 保留首次（基础层优先；主题层同 token 覆盖值）
            out[token] = (value, comment)
        else:
            out[token] = (value, out[token][1])
    return out


def _render_table(meta, tokens, order):
    """渲染「| token | 值 | 用途 | 约束/备注 |」表。order = 展示顺序的 token 列表。"""
    L = ["| token | 值 | 用途 | 约束/备注 |", "|---|---|---|---|"]
    for t in order:
        if t not in tokens:
            continue
        val, cm = tokens[t]
        use, con = meta.get(t, ("—", cm or "—"))
        L.append(f"| `{t}` | {val} | {use} | {con} |")
    return "\n".join(L)


def render_mp():
    """小程序端 token 表（§2.1 信号红 / §2.2 语义色 / §2.4 环境色 / §3.3 间距 / §3.4 字号 / §3.5 圆角 / §3.6 阴影）。"""
    base = _parse_tokens(open(MP_BASE, encoding="utf-8").read())
    ink = _parse_tokens(open(MP_INK, encoding="utf-8").read())
    tokens = {**base, **ink}  # 主题层覆盖

    sections = []
    sections.append("<!-- GEN:BLOCK design_tokens_signal -->\n" +
                    _render_table(TOKEN_META, tokens,
                                  ["--signal", "--brand", "--signal-strong", "--signal-ink", "--signal-weak",
                                   "--chrome", "--chrome-weak"]) +
                    "\n<!-- /GEN:BLOCK -->")
    sections.append("<!-- GEN:BLOCK design_tokens_semantic -->\n" +
                    _render_table(TOKEN_META, tokens,
                                  ["--warn", "--warn-ink", "--success", "--success-ink", "--danger",
                                   "--danger-mask", "--danger-glow", "--danger-tint", "--holiday"]) +
                    "\n<!-- /GEN:BLOCK -->")
    sections.append("<!-- GEN:BLOCK design_tokens_env -->\n" +
                    _render_table(TOKEN_META, tokens,
                                  ["--text", "--text-secondary", "--text-muted", "--bg-canvas", "--bg-surface",
                                   "--bg-control", "--row-bg", "--soft", "--border", "--border-control", "--line", "--white"]) +
                    "\n<!-- /GEN:BLOCK -->")
    sections.append("<!-- GEN:BLOCK design_tokens_space -->\n" +
                    _render_table(TOKEN_META, tokens,
                                  ["--sp-2xs", "--sp-xs", "--sp-xs2", "--sp-sm", "--sp-md", "--sp-md2", "--sp-lg", "--sp-xl", "--sp-2xl"]) +
                    "\n<!-- /GEN:BLOCK -->")
    sections.append("<!-- GEN:BLOCK design_tokens_font -->\n" +
                    _render_table(TOKEN_META, tokens,
                                  ["--font-mini", "--font-2xs", "--font-tiny", "--font-xs", "--font-sm",
                                   "--font-md", "--font-lg", "--font-xl"]) +
                    "\n<!-- /GEN:BLOCK -->")
    sections.append("<!-- GEN:BLOCK design_tokens_radius -->\n" +
                    _render_table(TOKEN_META, tokens,
                                  ["--radius-xs", "--radius-sm", "--radius", "--radius-lg", "--radius-full"]) +
                    "\n<!-- /GEN:BLOCK -->")
    sections.append("<!-- GEN:BLOCK design_tokens_control -->\n" +
                    _render_table(TOKEN_META, tokens,
                                  ["--ctl-fs", "--ctl-line-h", "--ctl-h"]) +
                    "\n<!-- /GEN:BLOCK -->")
    sections.append("<!-- GEN:BLOCK design_tokens_shadow -->\n" +
                    _render_table(TOKEN_META, tokens,
                                  ["--shadow-1", "--shadow-2", "--shadow-3", "--shadow-up"]) +
                    "\n<!-- /GEN:BLOCK -->")
    return "\n\n".join(sections)


def render_admin():
    """管理后台 token 表（§2.1 深色 / §2.2 浅色 / §3.5 控件几何四档）。"""
    dark, light = _parse_theme_css(ADMIN_CSS)
    order = ["--bg-page", "--bg-panel", "--bg-elevated", "--bg-hover", "--border",
             "--text-primary", "--text-secondary", "--text-muted", "--brand",
             "--success", "--danger", "--warning"]
    meta = {t: (s, "—") for t, s in ADMIN_META.items()}
    d = _render_table(meta, dark, order)
    l = _render_table(meta, light, order)
    # 控件几何四档：用途取 ADMIN_META，约束列取静态档等价关系（零视觉回归判据）
    meta_ctl = {t: (ADMIN_META[t], ADMIN_CTL_EQ[t]) for t in ADMIN_CTL_ORDER}
    c = _render_table(meta_ctl, light, ADMIN_CTL_ORDER)
    return (f"<!-- GEN:BLOCK admin_tokens_dark -->\n{d}\n<!-- /GEN:BLOCK -->"
            f"\n\n<!-- GEN:BLOCK admin_tokens_light -->\n{l}\n<!-- /GEN:BLOCK -->"
            f"\n\n<!-- GEN:BLOCK admin_tokens_control -->\n{c}\n<!-- /GEN:BLOCK -->")


_GEN_BLOCK_RE = re.compile(r"(<!--\s*GEN:BLOCK\s+([a-z_]+)\s*-->)(.*?)(<!--\s*/GEN:BLOCK\s*-->)", re.S)


def inject(doc_path, blocks):
    """按块名替换文档内 GEN:BLOCK 区间。blocks: {block_name: content}。"""
    text = open(doc_path, encoding="utf-8").read()
    for name, content in blocks.items():
        pat = re.compile(
            r"(<!--\s*GEN:BLOCK\s+%s\s*-->)(.*?)(<!--\s*/GEN:BLOCK\s*-->)" % re.escape(name), re.S)
        if not pat.search(text):
            raise RuntimeError(f"{doc_path} 缺少 GEN:BLOCK {name} 锚点")
        text = pat.sub(lambda m: m.group(1) + "\n" + content + "\n" + m.group(3), text)
    open(doc_path, "w", encoding="utf-8", newline="\n").write(text)


def main():
    if "--stdout" in sys.argv:
        sys.stdout.write(render_mp() + "\n=====ADMIN=====\n" + render_admin())
        return
    mp_blocks = {
        "design_tokens_signal": _render_table(TOKEN_META, {** _parse_tokens(open(MP_BASE, encoding="utf-8").read()), **_parse_tokens(open(MP_INK, encoding="utf-8").read())},
                                              ["--signal", "--brand", "--signal-strong", "--signal-ink", "--signal-weak", "--chrome", "--chrome-weak"]),
        "design_tokens_semantic": _render_table(TOKEN_META, {**_parse_tokens(open(MP_BASE, encoding="utf-8").read()), **_parse_tokens(open(MP_INK, encoding="utf-8").read())},
                                                ["--warn", "--warn-ink", "--success", "--success-ink", "--danger",
                                                 "--danger-mask", "--danger-glow", "--danger-tint", "--holiday"]),
        "design_tokens_env": _render_table(TOKEN_META, {**_parse_tokens(open(MP_BASE, encoding="utf-8").read()), **_parse_tokens(open(MP_INK, encoding="utf-8").read())},
                                           ["--text", "--text-secondary", "--text-muted", "--bg-canvas", "--bg-surface", "--bg-control", "--row-bg", "--soft", "--border", "--border-control", "--line", "--white"]),
        "design_tokens_space": _render_table(TOKEN_META, {**_parse_tokens(open(MP_BASE, encoding="utf-8").read()), **_parse_tokens(open(MP_INK, encoding="utf-8").read())},
                                             ["--sp-2xs", "--sp-xs", "--sp-xs2", "--sp-sm", "--sp-md", "--sp-md2", "--sp-lg", "--sp-xl", "--sp-2xl"]),
        "design_tokens_font": _render_table(TOKEN_META, {**_parse_tokens(open(MP_BASE, encoding="utf-8").read()), **_parse_tokens(open(MP_INK, encoding="utf-8").read())},
                                            ["--font-mini", "--font-2xs", "--font-tiny", "--font-xs", "--font-sm", "--font-md", "--font-lg", "--font-xl"]),
        "design_tokens_radius": _render_table(TOKEN_META, {**_parse_tokens(open(MP_BASE, encoding="utf-8").read()), **_parse_tokens(open(MP_INK, encoding="utf-8").read())},
                                             ["--radius-xs", "--radius-sm", "--radius", "--radius-lg", "--radius-full"]),
        "design_tokens_control": _render_table(TOKEN_META, {**_parse_tokens(open(MP_BASE, encoding="utf-8").read()), **_parse_tokens(open(MP_INK, encoding="utf-8").read())},
                                               ["--ctl-fs", "--ctl-line-h", "--ctl-h"]),
        "design_tokens_shadow": _render_table(TOKEN_META, {**_parse_tokens(open(MP_BASE, encoding="utf-8").read()), **_parse_tokens(open(MP_INK, encoding="utf-8").read())},
                                             ["--shadow-1", "--shadow-2", "--shadow-3", "--shadow-up"]),
    }
    dark_tokens, light_tokens = _parse_theme_css(ADMIN_CSS)
    admin_meta = {t: (s, "—") for t, s in ADMIN_META.items()}
    admin_order = ["--bg-page", "--bg-panel", "--bg-elevated", "--bg-hover", "--border",
                   "--text-primary", "--text-secondary", "--text-muted", "--brand",
                   "--success", "--danger", "--warning"]
    admin_blocks = {
        "admin_tokens_dark": _render_table(admin_meta, dark_tokens, admin_order),
        "admin_tokens_light": _render_table(admin_meta, light_tokens, admin_order),
        "admin_tokens_control": _render_table(
            {t: (ADMIN_META[t], ADMIN_CTL_EQ[t]) for t in ADMIN_CTL_ORDER},
            light_tokens, ADMIN_CTL_ORDER),
    }
    inject(MP_DOC, mp_blocks)
    inject(ADMIN_DOC, admin_blocks)
    print("已注入视觉规范 GEN:BLOCK（小程序端 8 块 + 管理后台 3 块）")


if __name__ == "__main__":
    main()
