# -*- coding: utf-8 -*-
"""component-demo v3.1 生成器
以 miniprogram/styles/themes/*.wxss 为 token 事实源 + 组件 wxss 转译，
生成自包含 HTML（组件分区与 TOC 由 canon.d/design.yaml → components.categories 派生 + 主题切换预览）。
用法：python scripts/gen_component_demo.py
输出：docs/design/小程序端/component-demo-v3.1.html
"""
import os, re, datetime, json, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
THEMES_DIR = os.path.join(ROOT, "miniprogram", "styles", "themes")
COMPS_DIR = os.path.join(ROOT, "miniprogram", "components")
OUT = os.path.join(ROOT, "docs", "design", "小程序端", "component-demo-v3.1.html")

# canon（主题唯一事实源）加载：canon_schema 位于 tools/，注入 sys.path 后导入。
# 主题展示名/分组/元数据一律由 canon.d/design.yaml 的 themeRegistry + themeGroups 派生，
# 禁止在此手写字典（双源漂移已根除，参见 docs/design/小程序端/主题系统.md §4.3）。
sys.path.insert(0, os.path.join(ROOT, "tools"))
from canon_schema import load_canon_dict

def load_canon_theme_data():
    """从 canon 派生主题展示数据，返回 (THEME_CN, GROUP, THEMES_META, THEME_GROUPS)。"""
    raw = load_canon_dict()
    design = raw["design"]
    reg = design.get("themeRegistry")
    groups = design.get("themeGroups")
    assert reg is not None, "FATAL: canon.d/design.yaml 缺少 design.themeRegistry"
    assert groups is not None, "FATAL: canon.d/design.yaml 缺少 design.themeGroups"

    # enabled 过滤（与 gen_theme_code.py 单一 SSOT 对齐）：缺省视为启用；enabled is False 的主题
    # 从所有展示层（主题列表/分组/元数据）消失。defaultTheme 强制保留，避免默认主题落空。
    default_theme = design.get("defaultTheme")
    disabled = set()
    for tid, e in reg.items():
        if e.get("enabled") is False and tid != default_theme:
            disabled.add(tid)
    if default_theme in reg and reg[default_theme].get("enabled") is False:
        sys.stderr.write(
            "WARN: defaultTheme %r 被标记为 enabled:false，已强制保留以避免默认主题落空；请复核。\n" % default_theme)

    theme_cn = {}
    group_map = {}
    themes_meta = {}
    for tid, e in reg.items():
        if tid in disabled:
            continue
        assert isinstance(e, dict), f"FATAL: themeRegistry[{tid!r}] 应为 dict"
        assert "name" in e and "desc" in e, \
            f"FATAL: themeRegistry[{tid!r}] 缺 name/desc"
        theme_cn[tid] = e["name"]
        themes_meta[tid] = (
            e["name"],
            e.get("desc", ""),
            e.get("swatches", []),
            e.get("navBg", "#FFFFFF"),
        )

    # 分组 -> 成员 id 列表：唯一来源 = themeGroups 各组 list（唯一分组轴，去主题内 group 字段）；
    # 顺序 = list 内顺序（非 registry 遍历序），已剔除禁用主题。group_map 由分组展示名反查。
    theme_groups = []
    for g, gcfg in groups.items():
        if isinstance(gcfg, dict):
            ids = [tid for tid in gcfg.get("list", []) if tid in reg and tid not in disabled]
            title = gcfg.get("name")
        else:  # 兼容旧字符串结构（dict[str, str]）
            ids = [tid for tid, e in reg.items() if tid not in disabled]
            title = gcfg
        if not ids:
            continue
        for tid in ids:
            group_map[tid] = title
        theme_groups.append((title, ids[0], ids))
    return theme_cn, group_map, themes_meta, theme_groups, disabled


# s-ai-fab 并入 S_FAB（液态发光球同卡）；调试件 s-debug-badge 无 demo 卡片（不进 demo 页）。
_COMP_CARD_VAR = {
    "s-button": "S_BUTTON", "s-tag": "S_TAG", "s-countdown": "S_COUNTDOWN", "s-badge": "S_BADGE", "s-avatar": "S_AVATAR",
    "s-divider": "S_DIVIDER", "s-icon": "S_ICON", "s-check-mark": "S_CHECK", "s-skeleton": "S_SKELETON",
    "s-chip": "S_CHIP",
    "s-banner": "S_BANNER",
    "s-card": "S_CARD_C", "s-cell-group": "S_CELL", "s-cell": "S_CELL",
    "s-form-item": "S_FORM", "s-input": "S_INPUT", "s-select": "S_SELECT",
    "s-detail-row": "S_DETAIL", "s-rule-note": "S_RULE",
    "s-amount": "S_AMOUNT", "s-info-list": "S_INFO_LIST",
    "s-empty": "S_EMPTY", "s-modal": "S_MODAL", "s-sheet": "S_SHEET", "s-toast": "S_TOAST",
    "s-close": "S_CLOSE",
    "s-dialog": "S_DIALOG", "s-action-sheet": "S_ACTION_SHEET", "s-swiper": "S_SWIPER",
    "s-picker": "S_PICKER", "s-upload": "S_UPLOAD", "s-tabs": "S_TABS", "s-filter": "S_FILTER",
    "s-search": "S_SEARCH", "s-time": "S_TIME", "s-fab": "S_FAB", "s-ai-fab": "S_FAB",
    "s-action-group": "S_ACTION_GROUP", "s-steps": "S_STEPS", "s-progress": "S_PROGRESS",
    "s-loading": "S_LOADING",
    "s-photo-grid": "S_PHOTO_GRID",
    "s-tag-picker": "S_TAG_PICKER",
    "s-timeline-item": "S_TIMELINE_ITEM",
    "s-assignee-line": "S_ASSIGNEE_LINE",
    "s-task-card": "S_TASK", "s-metric-card": "S_METRIC",
    "s-box-tag": "S_BOX_TAG", "s-item-card": "S_ITEM_CARD",
    "s-comment-list": "S_COMMENT_LIST", "s-navbar": "S_NAVBAR",
    #   `miniprogram/components/s-follow-bar/` 同批 git rm ⇒ demo 段与卡片变量一并摘除
    #   （留引用＝结构落点仍在引用 canon `removed` 里的组件，test_structural_governance 判红）。
    "s-activity-feed": "S_ACTIVITY_FEED",
    "s-team-picker": "S_TEAM_PICKER", "s-user": "S_USER",
    "s-team": "S_TEAM",
    "s-member-picker": "S_MEMBER_PICKER",
    "s-approval-card": "S_APPROVAL", "s-quick-grid": "S_QUICK",
    "s-page-intro": "S_PAGE_INTRO", "s-collapse": "S_COLLAPSE",
    "s-week-calendar": "S_WEEK", "s-qr-box": "S_QR", "s-watermark": "S_WATERMARK",
    "s-md-view": "S_MD_VIEW",
}

_CAT_ANCHOR = {"通用件": "cat-common", "业务件": "cat-business", "调试件": "cat-debug"}


def load_canon_categories():
    """从 canon 派生组件分类数据，返回 (CATEGORIES, COMP_LIST)。

    CATEGORIES：dict[分类名 -> [组件 ID 列表]]（来自 canon.d/design.yaml → components.categories）。
    COMP_LIST：canon.components.list（全量，用于 fail-closed 校验）。
    组件分区与 TOC 一律由 canon 派生，禁止手写分区列表（根除「改了组件 demo 没变」双源漂移）。
    """
    raw = load_canon_dict()
    comps = raw["design"]["components"]
    cats = comps.get("categories")
    assert cats is not None, "FATAL: canon.d/design.yaml 缺少 design.components.categories"
    return cats, comps.get("list", [])

# ---------- 1. 提取 token ----------
base = {}
with open(os.path.join(THEMES_DIR, "_base.wxss"), encoding="utf-8") as fh:
    for line in fh:
        m = re.match(r"\s*(--[\w-]+):\s*([^;]+);", line)
        if m:
            base[m.group(1).strip()] = m.group(2).strip()

themes = {}
for f in sorted(os.listdir(THEMES_DIR)):
    if not f.endswith(".wxss") or f in ("_base.wxss", "index.wxss"):
        continue
    name = f[:-5]
    over = {}
    with open(os.path.join(THEMES_DIR, f), encoding="utf-8") as fh:
        for line in fh:
            m = re.match(r"\s*(--[\w-]+):\s*([^;]+);", line)
            if m:
                over[m.group(1).strip()] = m.group(2).strip()
    themes[name] = over

# 主题展示名 / 分组 / 元数据：由 canon 唯一事实源派生（见 load_canon_theme_data）
THEME_CN, GROUP, THEMES_META, THEME_GROUPS, DISABLED_THEMES = load_canon_theme_data()

# ---------- 2. 生成 token CSS ----------
def css_var_block(d, indent="  "):
    return "\n".join(f"{indent}{k}: {v};" for k, v in d.items())

def px_convert(v):
    """rpx→px（÷2），浏览器可用的转译版 token 值；>=500rpx 视为胶囊/全圆（999rpx→999px）"""
    import re
    def repl(m):
        r = float(m.group(1))
        px = 999 if r >= 500 else r / 2
        return f"{px:g}px"
    return re.sub(r'([\d.]+)rpx', repl, v)

css_token = [":root {"]
css_token.append(css_var_block(base))
css_token.append("  /* 调试可视化（2026-08-22 新增 · 代码事实源 app.wxss + theme-behavior.ts）：调试开启后 theme-behavior 给页面根挂 .s-debug-on（订阅 s-debug-mode 实时刷新，无需切页）；app.wxss 对 47 业务 s- 组件根节点加 1px 红边便于看占位；s-fab 红标已移入 fixed view 内修复不显示。本 demo 为静态快照不渲染运行时 border。 */")
css_token.append("}")
# 浏览器转译块：radius/shadow 等含 rpx 的 token 原样输出在浏览器无效，
# 额外生成 --d-*（rpx÷2→px）供演示可视化引用；含 var() 的别名跳过
d_token = {}
for k, v in base.items():
    if (k.startswith("--radius") or k.startswith("--shadow-") or k.startswith("--sh-")) and "var(" not in v:
        d_token["--d-" + k[2:]] = px_convert(v)
css_token.append(":root { /* 浏览器转译版（rpx÷2→px · 仅演示可视化用 · 事实源仍为 _base.wxss） */")
css_token.append(css_var_block(d_token))
css_token.append("}")
# px 覆盖层：同名输出 px 版（rpx 原值在浏览器无效）——必须在主题块之前，
# 否则 :root 后定义会压住 .theme-X 的主题差异 px 值
overlay = {}
for k, v in base.items():
    if k.startswith("--") and "rpx" in v and "var(" not in v:
        overlay[k] = px_convert(v)
css_token.append(":root { /* px 覆盖层（rpx÷2→px · 浏览器可解析 · 事实源仍为 _base.wxss） */")
css_token.append(css_var_block(overlay))
css_token.append("}")
# 组件引用兜底块：COMP_CSS 中以 var(--x, fallback) 形式引用、但未在 _base.wxss 登记的 magic-number
# 圆角（--radius-12/15/16/17/19/20/24/26）与 --font-mono。这些属 knownIssues P2-3 待拍板的数字阶梯，
# 此处仅补明确 token（px 值=原 fallback），消除「引用未定义变量」告警，不侵入 _base.wxss 的待拍板决策。
COMP_FALLBACK = {
    "--radius-12": "24px",
    "--radius-15": "30px",
    "--radius-16": "32px",
    "--radius-17": "34px",
    "--radius-19": "38px",
    "--radius-20": "40px",
    "--radius-24": "48px",
    "--radius-26": "52px",
    "--d-radius-20": "20px",
    "--font-mono": "monospace",
    "--font-23": "23px",
    "--font-29": "29px",
    "--font-34": "34px",
}
css_token.append(":root { /* 组件引用兜底（magic-number 圆角/等宽字体 · P2-3 待拍板 · 仅 demo 收口用） */")
css_token.append(css_var_block(COMP_FALLBACK))
css_token.append("}")
# 主题块 = 完整 token 集（base 全量 px 版 + over 差异 px 版）：
# mini 预览卡局部作用域独立可渲染，不被当前选中主题继承污染（修复 ）
def merged_theme(over):
    m = {}
    for k, v in base.items():
        m[k] = px_convert(v) if "rpx" in v and "var(" not in v else v
    for k, v in over.items():
        m[k] = px_convert(v) if "rpx" in v and "var(" not in v else v
    return m

for name, over in themes.items():
    if name in DISABLED_THEMES:
        continue
    css_token.append(f".theme-{name} {{")
    css_token.append(css_var_block(merged_theme(over)))
    css_token.append("}")

# ---------- 3. 组件样式（转译自各组件 wxss 关键规则，rpx→px 除2） ----------
COMP_CSS = """
/* ===== 组件转译（源自 miniprogram/components/s-*/index.wxss，rpx÷2→px） ===== */
.s-card { display: flex; flex-direction: column; gap: 14px; min-width: 0; width: 100%; flex: 1; background: var(--bg-surface); border-radius: var(--radius); padding: 20px 17px; box-shadow: var(--shadow-2); } /* 2026-08-20 改：删固定 351px，宽度随 grid 轨道自适应；flex:1 同排等高 */
.subsection { display: flex; flex-direction: column; min-width: 0; } /* grid 子项自适应轨道宽 */
.subsection.s-card-full { grid-column: 1 / -1; } /* 全宽卡横跨整行 */
.demo-card { background: transparent; border: none; border-radius: 0; padding: 0 0 22px; flex: 1; min-width: 280px; }
.demo-cap { font-size: 11px; color: var(--text-secondary); margin-top: 10px; line-height: 1.6; align-self: flex-start; max-width: 100%; overflow-wrap: break-word; } /* 2026-08-20：限制宽度，随内容收缩，不随 grid 轨道拉伸横跨整行 */
.demo-token-card { display: flex; flex-direction: column; gap: 4px; width: 130px; }
.demo-swatch { width: 100%; height: 36px; border-radius: 6px; }
.demo-token-name { font-size: 11px; font-weight: 600; color: var(--ink); }
.demo-token-value { font-size: 10px; color: var(--muted); }

/* s-button */
.s-button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 38px; padding: 0 16px; border-radius: 999px; font-size: 14px; font-weight: 500; line-height: 1; border: none; cursor: pointer; transition: transform .16s ease; }
.s-button:active { transform: scale(.98); }
.s-button-primary { background: var(--brand-strong); color: var(--white); box-shadow: var(--shadow-3); }
.s-button-brand { background: radial-gradient(circle at 72% 22%, rgba(255,190,190,.25), transparent 42%), var(--brand-strong); color: var(--white); }
.s-button-ghost { background: transparent; color: var(--text); border: 0.5px solid var(--border); }
.s-button-danger { background: transparent; color: var(--danger); border: 0.5px solid var(--danger); }
.s-button-success { background: transparent; color: var(--success-ink); border: 0.5px solid var(--success); }
.s-button-accent { background: transparent; color: var(--signal-ink); border: 0.5px solid var(--signal-ink); }
.s-button-muted { background: transparent; color: var(--text-secondary); border: 0.5px solid var(--border); }
.s-button-mini { min-height: 34px; padding: 0 12px; font-size: 11px; min-width: 44px; flex-shrink: 0; }
.s-button-mini-s { min-height: 32px; padding: 0 11px; font-size: 11px; min-width: 44px; flex-shrink: 0; }
.s-button-mini.s-button-primary { background: var(--brand-weak); color: var(--brand-ink); border: none; box-shadow: none; }
.s-button-mini.s-button-brand { background: var(--brand-weak); color: var(--brand-ink); border: none; box-shadow: none; }
.s-button-mini.s-button-ghost { background: var(--warn-weak); color: var(--brand-strong); border: none; }
.s-button-mini.s-button-danger { background: var(--td-error-color-light, rgba(227, 77, 89, 0.1)); color: var(--danger); border: none; }
.s-button-mini.s-button-success { background: var(--done-bg); color: var(--success); border: none; }
.s-button-mini.s-button-accent { background: var(--signal-weak); color: var(--signal-ink); border: none; }
.s-button-mini.s-button-muted { background: var(--brand-weak); color: var(--text-secondary); border: none; }
.s-button-mini-s.s-button-primary { background: var(--brand-weak); color: var(--brand-ink); border: none; box-shadow: none; }
.s-button-mini-s.s-button-brand { background: var(--brand-weak); color: var(--brand-ink); border: none; box-shadow: none; }
.s-button-mini-s.s-button-ghost { background: var(--warn-weak); color: var(--brand-strong); border: none; }
.s-button-mini-s.s-button-danger { background: var(--td-error-color-light, rgba(227, 77, 89, 0.1)); color: var(--danger); border: none; }
.s-button-mini-s.s-button-success { background: var(--done-bg); color: var(--success); border: none; }
.s-button-mini-s.s-button-accent { background: var(--signal-weak); color: var(--signal-ink); border: none; }
.s-button-mini-s.s-button-muted { background: var(--brand-weak); color: var(--text-secondary); border: none; }
.s-button-mini-solid { color: var(--white); border: none; box-shadow: 0 3px 6px rgba(20,25,28,.12), 0 6px 14px rgba(20,25,28,.08); }
.s-button-mini-solid-primary, .s-button-mini-solid-brand { background: var(--brand-strong); color: var(--white); background-image: linear-gradient(180deg, rgba(255,255,255,0.14) 0%, transparent 50%); }
.s-button-mini-solid-danger { background: var(--danger-strong, var(--danger)); color: var(--white); background-image: linear-gradient(180deg, rgba(255,255,255,0.14) 0%, transparent 50%); } /* 2026-08-20 对齐 wxss：danger-strong 深档白字 5.62 PASS */
.s-button-mini-solid-success { background: var(--success); color: var(--white); background-image: linear-gradient(180deg, rgba(255,255,255,0.14) 0%, transparent 50%); }
.s-button-disabled { opacity: .34; pointer-events: none; }

/* s-tag */
.s-tag { display: inline-flex; align-items: center; padding: 5px 8px; border-radius: 999px; font-size: 11px; font-weight: 500; color: var(--text-secondary); background: var(--bg-surface); box-shadow: var(--shadow-inset); }
.s-tag-review { color: var(--review-fg); background: var(--review-bg); box-shadow: none; }
.s-tag-pending { color: var(--pending-fg); background: var(--pending-bg); }
.s-tag-approved { color: var(--done-fg); background: var(--done-bg); }
.s-tag-rejected { color: var(--rejected-fg); background: var(--rejected-bg); }

/* s-countdown（rpx÷2 转译自 components/s-countdown/index.wxss） */
.s-cd { display: inline-flex; align-items: center; gap: 4px; padding: 5px 8px; border-radius: 999px; font-size: 10px; font-weight: 500; line-height: 1; color: var(--text-secondary, #646a73); background: var(--bg-surface, rgba(255,255,255,.85)); box-shadow: var(--shadow-inset); white-space: nowrap; }
.s-cd-dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: .55; flex-shrink: 0; }
.s-cd-urgent { color: var(--review-fg); background: var(--review-bg); box-shadow: none; font-weight: 600; }
.s-cd-urgent .s-cd-dot { opacity: 1; }
.s-cd-overdue { color: var(--rejected-fg); background: var(--rejected-bg); box-shadow: inset 0 0 0 0.5px var(--rejected-line, rgba(239,51,64,.3)); font-weight: 600; }
.s-cd-overdue .s-cd-dot { opacity: 1; }
.s-cd-paused { color: var(--text-muted, #8f959e); background: var(--brand-weak, rgba(239,51,64,.08)); box-shadow: none; }
.s-cd-paused .s-cd-dot { opacity: .4; }

/* s-badge */
.s-badge { position: relative; display: inline-flex; }
.s-badge-num { min-width: 19px; height: 19px; padding: 0 5px; border-radius: 999px; background: var(--signal, #EF3340); color: var(--white, #FFF); font-size: 10px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; border: 2px solid #FFF; box-shadow: 0 2px 5px rgba(180,28,28,.24); }
.s-badge-dot { display: inline-grid; place-items: center; width: 8px; height: 8px; min-width: 8px; padding: 0; border-radius: 999px; background: var(--signal, #EF3340); border: 2px solid #FFF; box-shadow: var(--shadow-badge, 0 2px 5px rgba(180, 28, 28, 0.24)); line-height: 1; }

/* s-avatar */
.s-avatar { width: 34px; height: 34px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; color: var(--ink); box-shadow: inset 0 0 0 0.5px rgba(44,55,62,.08); }
.s-avatar-c0 { background: var(--avatar-bg-0, #D6E4F0); } .s-avatar-c1 { background: var(--avatar-bg-1, #E3DCF0); } .s-avatar-c2 { background: var(--avatar-bg-2, #DCEFE4); } .s-avatar-c3 { background: var(--avatar-bg-3, #F5EDD5); }

/* s-card 组件演示底（demo 页每张小节的陈列面板亦名 .s-card，故内层 mock 独立命名，两者不互相污染） */
.card-mock { padding: 20px 17px; border-radius: var(--radius, 32px); background: var(--bg-card); box-shadow: var(--shadow-2); }
.card-mock-dark { border-radius: var(--radius-lg, 48px); background: radial-gradient(circle at 95% 0%, var(--dark-glow), transparent 24%), var(--brand-strong); }
.card-mock-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
.card-mock-title { font-size: 23px; font-weight: 650; letter-spacing: -.02em; color: var(--ink); }
.card-mock-dark .card-mock-title { color: var(--white); }
.card-mock-sub { font-size: 12px; font-weight: 550; color: var(--text-muted); }

/* s-cell-group / s-cell */
.s-cell-group { border-radius: var(--radius-24, 48px); background: var(--bg-surface); box-shadow: var(--shadow-2); padding: 20px 17px 16px; }
.s-cell { display: flex; align-items: center; justify-content: space-between; min-height: 48px; padding: 6px 16px; color: var(--ink); font-size: 14px; border-bottom: 0.5px solid var(--border); }
.s-cell:last-child, .s-cell-last { border-bottom: none; }
.s-cell-note { font-size: 11px; color: var(--text-secondary); }

/* s-progress */
.s-progress { display: flex; align-items: center; gap: 10px; }
.s-progress-track { flex: 1; height: 8px; border-radius: 999px; background: var(--soft); overflow: hidden; }
.s-progress-fill { height: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--brand), var(--brand-strong)); }

/* s-input */
.s-input { display: block; padding: 12px; border: 0.5px solid var(--border-control); border-radius: var(--radius-sm); background: var(--bg-control); font-size: 13px; color: var(--ink); width: 100%; box-sizing: border-box; outline: none; }
.s-input:focus, .s-input-focused { border-color: var(--brand-strong); box-shadow: 0 0 0 2px var(--brand-glow); }
.s-input-label { display: block; font-size: 11px; font-weight: 600; color: var(--text); margin-bottom: 4px; }

/* s-select（2026-09-22 立：与 .s-input 逐项同源——padding 12px + 行盒 18px + 描边 0.5px×2 = --ctl-h 86rpx，
   即「输入框与选择框同高」的 demo 侧对照。改此处须同步 .s-input，禁单侧改字号/内距） */
.s-select { display: flex; align-items: center; justify-content: space-between; gap: 8px; box-sizing: border-box; padding: 12px; border: 0.5px solid var(--border-control); border-radius: var(--radius-sm); background: var(--bg-control); font-size: 13px; line-height: 18px; color: var(--ink); width: 100%; }
.s-select-placeholder { color: var(--text-muted); }
.s-select-caret { font-size: 14px; line-height: 1; color: var(--text-muted); }
.s-select-readonly { opacity: 0.9; background: var(--soft); }

/* s-search */
.s-search { display: flex; width: 100%; gap: 10px; }
.s-search-input { flex: 1; min-width: 0; min-height: 44px; border: 0.5px solid var(--border-control); border-radius: var(--radius-lg); background: var(--bg-control); padding: 0 14px; font-size: 16px; color: var(--text); box-sizing: border-box; }
.s-search-input::placeholder { color: var(--text-muted); }

/* s-divider */
.s-divider { display: flex; align-items: center; height: 0.5px; background: var(--line); }
.s-divider-dashed { height: 0; border-top: 0.5px dashed var(--line); }
.s-divider-content { display: inline-flex; align-items: center; gap: 10px; padding: 0 16px; font-size: 12px; color: var(--muted); background: transparent; }

/* s-tabs */
.s-tabs { display: flex; background: var(--bg-surface); border-radius: var(--radius, 32px); box-shadow: var(--shadow-2); min-height: 44px; padding: 4px; gap: 4px; }
.s-tabs-item { flex: 1; display: flex; align-items: center; justify-content: center; border-radius: 999px; font-size: 16px; color: var(--text-secondary); }
.s-tabs-item-active { color: var(--chrome); background: var(--chrome-weak); }

/* s-steps（对齐 miniprogram/components/s-steps/index.wxss 2026-08-20 修复：current 底 brand-strong 白字） */
.s-steps-horizontal { display: flex; align-items: flex-start; }
.s-steps-vertical { display: flex; flex-direction: column; }
.s-step { display: flex; flex-direction: column; align-items: center; gap: 6px; flex: 1; }
.s-step-dot { width: 22px; height: 22px; border-radius: 999px; display: flex; align-items: center; justify-content: center; font-size: 11px; }
.s-step-done { background: var(--brand-strong); color: var(--white); }
.s-step-current { background: var(--brand-strong); color: var(--white); box-shadow: 0 0 0 2px var(--bg-card), 0 0 0 4px var(--brand-weak); }
.s-step-todo { background: var(--soft); color: var(--text-muted); border: 0.5px solid var(--line); }
.s-step-line { width: 40px; height: 2px; background: var(--line); margin-top: 10px; }
.s-step-line-done { background: var(--brand-strong); }
.s-step-label { font-size: 11px; color: var(--ink); }

/* s-dialog */
.s-dialog { padding: 24px 20px; border-radius: var(--radius-24, 48px); background: var(--glass-panel); box-shadow: var(--glass-shadow); width: 280px; box-sizing: border-box; }
.s-dialog-title { font-size: 20px; color: var(--text); font-weight: 600; }
.s-dialog-content { font-size: 14px; color: var(--text-secondary); margin: 8px 0 16px; }
.s-dialog-actions { display: flex; gap: 10px; }

/* s-sheet */
.s-sheet { padding: 22px 18px 22px; border-radius: 28px 28px 0 0; background: var(--glass-panel); box-shadow: var(--glass-shadow-up); }
.s-sheet-handle { width: 32px; height: 6px; border-radius: 50%; border: 0.5px solid var(--line); margin: 0 auto 12px; }

/* s-close（2026-09-18 v4 · 玻璃圆框与弹层标题同视觉档 + 透明热区 + 自绘 ✕，无动画；rpx÷2 转译自 components/s-close/index.wxss） */
.s-close { position: relative; display: grid; place-items: center; width: 18px; height: 18px; border-radius: 50%; box-sizing: border-box; border: 0.5px solid var(--nav-cap-border, rgba(0,0,0,.12)); background: var(--nav-cap-bg, rgba(255,255,255,.85)); color: var(--nav-cap-fg, #191819); -webkit-backdrop-filter: blur(var(--glass-nav-blur, 5px)) saturate(var(--glass-saturate, 180%)); backdrop-filter: blur(var(--glass-nav-blur, 5px)) saturate(var(--glass-saturate, 180%)); }
/* 热区扩展（hit slop）：视觉盒 36rpx 外扩 14rpx = 可点 64rpx，不占布局 */
.s-close::after { content: ''; position: absolute; inset: -7px; }
.s-close-x { position: relative; display: block; width: 7px; height: 7px; }
.s-close-bar { position: absolute; left: 50%; top: 50%; width: 10px; height: 1.25px; margin-left: -5px; margin-top: -0.625px; border-radius: 0.625px; background: currentColor; }
.s-close-bar-a { transform: rotate(45deg); }
.s-close-bar-b { transform: rotate(-45deg); }

/* s-toast */
.s-toast { display: inline-flex; align-items: center; padding: 10px 14px; border-radius: 999px; background: rgba(0,0,0,.84); color: var(--white); font-size: 11px; }

/* s-skeleton（真实代码 --soft + pulse 动画；demo 白卡上 --soft 对比度 ~1.1:1 隐形，
   增强为 --line + 同款脉动动画，保证审查可见） */
@keyframes skeleton-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }
.s-skeleton-circle { border-radius: 50%; background: var(--line, #E7E5E3); animation: skeleton-pulse 1.2s ease infinite; }
.s-skeleton-bar { background: var(--line, #E7E5E3); border-radius: 8px; animation: skeleton-pulse 1.2s ease infinite; }

/* s-sw iper */
.s-swiper { border-radius: var(--radius-24, 48px); background: var(--soft); box-shadow: var(--shadow-2); padding: 22px; }
.s-swiper-slide { min-height: 196px; background: var(--bg-card); border-radius: 20px; padding: 22px; box-shadow: var(--shadow-2); }
.s-swiper-kicker { font-size: 11px; color: var(--text-secondary); }
.s-swiper-title { font-size: 25px; color: var(--text); font-weight: 600; margin: 6px 0; }
.s-swiper-cta { font-size: 11px; color: var(--text); }
.s-swiper-dots { display: flex; gap: 6px; justify-content: center; margin-top: 10px; }
.s-swiper-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--text-muted); }
.s-swiper-dot-active { width: 16px; background: var(--brand); }

/* s-task-card */
.s-task-card { padding: 16px; border-radius: var(--radius-19, 38px); background: var(--bg-card); box-shadow: var(--shadow-inset); display: flex; flex-direction: column; gap: 10px; }
.s-task-head { display: flex; justify-content: space-between; align-items: center; }
.s-task-title { font-size: 16px; font-weight: 600; color: var(--ink); }
.s-task-desc { font-size: 12px; color: var(--text-muted); }
.s-task-actions { display: flex; gap: 10px; }

/* s-metric-card */
.s-metric-card { min-height: 108px; padding: 16px; border-radius: var(--radius-17, 34px); background: var(--bg-card); display: flex; flex-direction: column; justify-content: center; gap: 4px; }
.s-metric-label { font-size: 11px; color: var(--text-secondary); }
.s-metric-value { font-size: 24px; color: var(--text); font-weight: 700; }
.s-metric-trend-up { color: var(--done-fg); font-size: 11px; }

/* s-week-calendar */
.week-strip { width: 100%; min-height: 80px; display: flex; justify-content: space-between; gap: 6px; padding: 20px 0; }
.week-day { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 0; border-radius: var(--radius, 32px); background: var(--bg-input); }
.week-day-current { background: var(--brand-strong); color: var(--white); }
.week-dow { font-size: 11px; color: var(--text-muted); }
.week-day-current .week-dow, .week-day-current .week-num { color: var(--white); }
.week-num { font-size: 16px; font-weight: 600; color: var(--ink); }

/* s-empty */
.s-empty { padding: 40px 20px; text-align: center; }
.s-empty-icon { width: 72px; height: 72px; border-radius: 50%; background: var(--soft); margin: 0 auto 10px; }
.s-empty-title { font-size: 23px; color: var(--text); }
.s-empty-desc { font-size: 15px; color: var(--text-secondary); }
.s-empty-tip { font-size: 12px; color: var(--muted); }

/* s-fab */
.s-fab { width: 60px; height: 60px; border-radius: 50%; background: radial-gradient(circle at 72% 22%, rgba(255, 255, 255, 0.45), transparent 42%), var(--nav-cap-bg); color: var(--nav-cap-fg); font-size: 32px; display: flex; align-items: center; justify-content: center; box-shadow: var(--shadow-3); }
.s-ai-fab { width: 60px; height: 60px; border-radius: 50%; background: radial-gradient(circle at 30% 30%, #FF6B72, var(--brand-strong)); color: var(--white); font-size: 20px; display: flex; align-items: center; justify-content: center; box-shadow: 0 0 10px rgba(201,43,54,.55), 0 0 22px rgba(239,51,64,.45); text-shadow: 0 1px 10px rgba(201,43,54,.55); }
/* s-ai-fab 真实为 canvas 2d 液态变形球（12 点摆动闭合曲线）；demo 用 SVG blob 近似液态形态 */
.s-ai-blob { display: block; filter: drop-shadow(0 0 10px rgba(201,43,54,.55)) drop-shadow(0 0 20px rgba(239,51,64,.4)); }

/* s-collapse */
.s-collapse { border-radius: var(--radius-16, 32px); background: var(--bg-surface); }
.s-collapse-trigger { display: flex; align-items: center; justify-content: space-between; padding: 16px; min-height: 44px; font-size: 14px; color: var(--ink); cursor: pointer; }
.s-collapse-arrow { font-size: 16px; color: var(--text-secondary); }
.s-collapse-content { padding: 0 16px 16px; font-size: 13px; color: var(--text-secondary); }

/* s-rule-note */
.s-rule-note { display: flex; align-items: center; gap: 10px; padding: 17px; border-radius: var(--radius-16, 32px); background: var(--bg-surface); border: 0.5px solid var(--border); font-size: 12px; color: var(--text-secondary); }

/* s-banner */
.s-banner { box-sizing: border-box; padding: 14px 18px; border-radius: var(--radius-12, 24px); font-size: 13px; line-height: 1.4; cursor: pointer; }
.s-banner--danger { background: var(--danger-weak); color: var(--danger); }

/* s-quick-grid */
.s-quick-grid { display: flex; gap: 10px; }
.s-quick-item { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 10px; border-radius: 10px; background: var(--bg-card); }
.s-quick-ic { width: 46px; height: 46px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 23px; }

/* s-page-intro */
.s-page-intro { min-height: 188px; padding: 40px 22px 28px; border-radius: var(--radius-26, 52px); background: var(--bg-surface); box-shadow: var(--shadow-3); }
.s-page-intro-title { font-size: 28px; font-weight: 700; color: inherit; }
.s-page-intro-desc { font-size: 14px; color: var(--text-secondary); margin-top: 6px; }

/* s-form-item */
.s-form-item { display: flex; flex-direction: column; gap: 6px; }
.s-form-label { font-size: 14px; color: var(--text-secondary); }
.s-form-error { font-size: 11px; color: var(--danger); }

/* s-detail-row */
.s-detail-row { display: flex; justify-content: space-between; padding: 10px; border-radius: var(--radius-12, 24px); background: var(--bg-control); font-size: 11px; }
.s-detail-label { color: var(--muted); }
.s-detail-value { color: var(--ink); }

/* s-check-mark */
.s-check-mark { width: 22px; height: 22px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: var(--brand-strong); color: var(--white); font-size: 10px; }
.s-check-off { background: var(--soft); color: var(--muted); border: 0.5px solid var(--line); box-sizing: border-box; }

/* s-action-group */
.s-action-group { background: var(--bg-card); border-radius: var(--radius-24, 48px); padding: 16px; box-shadow: var(--shadow-2); }
.s-action-group-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 12px; }
.s-action-group-title { font-size: 23px; font-weight: 650; color: inherit; }
.s-action-group-subtitle { font-size: 12px; color: var(--text-muted); }
.s-action-group-body { display: flex; gap: 10px; justify-content: flex-end; }

/* s-action-sheet */
.s-action-sheet { border-radius: var(--radius-15, 30px); background: var(--bg-card); overflow: hidden; }
.s-action-sheet-item { min-height: 44px; display: flex; align-items: center; justify-content: center; font-size: 14px; color: var(--text); }
.s-action-sheet-danger { color: var(--danger); }

/* s-modal（示意） */
.s-modal-mask { background: var(--mask, rgba(0,0,0,.38)); border-radius: 12px; display: flex; align-items: center; justify-content: center; min-height: 180px; }

/* s-icon */
.s-icon-chip { width: 40px; height: 40px; border-radius: 10px; display: flex; align-items: center; justify-content: center; font-size: 14px; }

/* s-picker / s-upload / s-time */
.s-picker-box { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; background: var(--bg-card); border: 0.5px solid var(--line); border-radius: 12px; font-size: 13px; color: var(--ink); }
.s-upload-grid { display: flex; gap: 8px; }
.s-upload-tile { width: 64px; height: 64px; border-radius: 10px; display: flex; align-items: center; justify-content: center; font-size: 20px; color: var(--text-muted); }
.s-time-display { font-size: 30px; font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; }
.s-time-sub { font-size: 11px; color: var(--text-muted); }

/* s-filter（demo 类名 .s-filter-chip ＝ 组件 s-filter/index.wxss 的 .s-filter-pill：两侧类名不同名，
   守卫 ⑰b 的「同名才比」覆盖不到 → 由 ⑰ 的 chip 族映射表 _DEMO_CHIP_FAMILY 逐条锚定，色口径与组件同源。
   底色/载体一律走 token（var(--bg-control) + var(--shadow-inset)），demo 侧禁自持 rgba/hex：
   neutral（墨玉）等纯白主题下 --bg-control 与页面底同值，rgba 白底 + --shadow-1(none) 即白压白不可辨） */
.s-filter-chip { display: inline-flex; align-items: center; padding: 4px 14px; border-radius: 999px; background: var(--bg-control); font-size: 12px; box-shadow: var(--shadow-inset); min-height: 28px; cursor: pointer; }
.s-filter-active { background: var(--brand-strong); color: var(--white); }

/* s-chip */
.s-chip { display: inline-flex; align-items: center; box-sizing: border-box; min-height: 36px; padding: 0 14px; border-radius: 999px; background: var(--bg-control); box-shadow: var(--shadow-inset); color: var(--brand-ink); font-size: 14px; cursor: pointer; }
.s-chip-active { background: var(--chrome-weak); color: var(--chrome); }
.s-chip-disabled { opacity: var(--disabled-opacity); pointer-events: none; }
/* size="sm" 紧凑档镜像（rpx÷2 转译自组件 .s-chip-sm）：只声明组件同名属性，
   background / box-shadow 不重复声明（由 .s-chip 给）——否则 ⑰b 色口径同源守卫误报 */
.s-chip-sm { max-width: 100%; min-width: 0; min-height: 0; padding: 4px 8px; font-size: 11px; color: var(--text-secondary); }

/* s-fab 定位 */
.fab-corner { display: flex; gap: 24px; align-items: center; }

/* s-box-tag（rpx÷2 转译自 components/s-box-tag/index.wxss；色属性与组件逐项同源，守卫 ⑰b） */
.s-box-tag { display: inline-flex; align-items: center; gap: 2px; box-sizing: border-box; max-width: 100%; padding: 2px 6px; border-radius: 999px; background: var(--brand-weak); color: var(--brand-ink); font-size: 12px; line-height: 1.35; }
.s-box-tag-icon { flex: none; }
.s-box-tag-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s-box-tag--plain { background: var(--bg-control); color: var(--text-muted); }

/* s-team（rpx÷2 转译自 components/s-team/index.wxss；色属性与组件逐项同源，守卫 ⑰b） */
.s-team { display: inline-flex; align-items: center; gap: 2px; box-sizing: border-box; max-width: 100%; height: 22px; padding: 0 6px; border-radius: 999px; border: 0.5px solid var(--line); background: var(--soft); color: var(--text-secondary); font-size: 11px; line-height: 1; white-space: nowrap; }
.s-team--sm { height: 18px; padding: 0 4px; font-size: 9px; }
.s-team--own { background: var(--bg-control); border-color: var(--border-control); color: var(--ink); }
.s-team--zero { background: var(--brand-weak); border-color: var(--brand-glow); color: var(--brand-ink); }
.s-team-icon { flex: none; }
.s-team-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s-team-count { flex: none; font-weight: 650; color: var(--ink); font-size: 10px; font-variant-numeric: tabular-nums; }
.s-team--zero .s-team-count { color: var(--brand-ink); }

/* s-item-card（rpx÷2 转译自 components/s-item-card/index.wxss；色属性与组件逐项同源，守卫 ⑰b） */
.s-item-card { --s-item-thumb-w: 48px; position: relative; display: flex; align-items: center; gap: 8px; box-sizing: border-box; padding: 8px; padding-left: calc(var(--s-item-thumb-w) + 8px); overflow: hidden; border-radius: 16px; background: var(--bg-surface); box-shadow: var(--shadow-inset); }
.s-item-card--compact { --s-item-thumb-w: 32px; padding: 4px 8px; padding-left: calc(var(--s-item-thumb-w) + 8px); }
.s-item-thumb { position: absolute; left: 0; top: 0; height: 100%; width: var(--s-item-thumb-w); background: var(--bg-control); display: flex; align-items: center; justify-content: center; overflow: hidden; }
.s-item-img { width: 100%; height: 100%; }
.s-item-thumb-empty { font-size: 9px; color: var(--text-muted); }
.s-item-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.s-item-name { order: 1; font-size: 14px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s-item-name--inline-qty { display: flex; align-items: baseline; gap: 4px; }
.s-item-name--inline-qty .s-item-name-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s-item-name-qty { flex: none; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--text-secondary); }
.s-item-meta { order: 2; font-size: 10px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s-item-boxline { order: 4; display: flex; flex-wrap: wrap; gap: 2px; }
.s-item-card--box-inline .s-item-meta { order: 3; }
.s-item-card--box-inline .s-item-desc { order: 4; }
.s-item-card--box-inline .s-item-boxline { order: 2; }
.s-item-desc { order: 3; font-size: 10px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
"""

# ---------- 4. 组件 HTML ----------
def row(*cards):
    """多列信息流：CSS Grid auto-fill，卡片按容器宽度自适应排满（≥300px 一列、每行均分 1fr），
    全宽卡（grid-column:1/-1）独占整行；替代原 flex-wrap + 固定 351px（宽度一变就出现 1/2 混排）"""
    return f'<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px;align-items:stretch;">{"".join(cards)}</div>'

CN_MAP = {
    "s-button": "按钮", "s-tag": "标签", "s-countdown": "倒计时", "s-badge": "徽标", "s-avatar": "头像", "s-divider": "分割线",
    "s-icon": "图标", "s-check-mark": "对勾标记", "s-chip": "快捷标签", "s-banner": "提示横幅", "s-skeleton": "骨架屏", "s-card": "卡片容器",
    "s-cell-group": "单元格组", "s-cell": "单元格", "s-form-item": "表单项", "s-input": "输入框",
    "s-select": "选择框",
    "s-progress": "进度条", "s-search": "搜索栏", "s-picker": "选择器", "s-upload": "上传",
    "s-tabs": "标签页", "s-steps": "步骤条", "s-filter": "筛选", "s-dialog": "对话框", "s-modal": "模态弹层",
    "s-sheet": "底部抽屉", "s-action-sheet": "动作面板", "s-toast": "轻提示", "s-action-group": "操作组",
    "s-fab": "悬浮按钮", "s-ai-fab": "AI 入口", "s-swiper": "轮播", "s-collapse": "折叠面板",
    "s-task-card": "任务卡", "s-metric-card": "指标卡", 
    "s-detail-row": "详情行",
    "s-quick-grid": "快捷宫格", "s-page-intro": "页面简介", "s-rule-note": "规则提示", 
    "s-week-calendar": "周历", "s-qr-box": "二维码框", "s-empty": "空态", "s-time": "时间",
    "s-activity-feed": "列表进展时间线",
    "s-box-tag": "箱子链接胶囊", "s-item-card": "物品小卡片",
    "s-team": "团队小胶囊",
}
COMPONENTS_DIR = os.path.join(ROOT, "miniprogram", "components")

def build_params_matrix(code_name, label=None, required=False):
    """从组件 ts properties 自动生成参数矩阵 HTML（全量参数 · 枚举/布尔/默认值 ts 实证）

    label：多源小节里标注本矩阵归属的组件名（单源留空 = 维持既有标题文案逐字节不变）。
    required：小节以 source= 显式声明取源时为 True —— 取不到就抛，禁「静默产出空矩阵」
              （props 契约不进 demo 正是本函数静默 return "" 的既有失效形态）。
    """
    def _miss(reason):
        if required:
            raise AssertionError(f"FATAL: 组件 {code_name!r} 参数矩阵取源失败（{reason}）"
                                 "—— 显式 source 声明不允许静默丢 props 契约")
        return ""

    ts_path = os.path.join(COMPONENTS_DIR, code_name, "index.ts")
    if not os.path.exists(ts_path):
        return _miss("index.ts 不存在")
    ts = open(ts_path, encoding="utf-8").read()
    m = re.search(r'properties:\s*\{(.*?)\n\s*\}', ts, re.S)
    if not m:
        return _miss("ts 无 properties 块")
    body = m.group(1)
    rows = []
    # 参数块：name: { type: X, value: Y }, // 枚举注释
    # （?:\s*//…)? 容忍「末参数无尾逗号 + 行尾注释」写法（修：s-card hoverable
    #  恰为此形态，旧正则整行漏抓 → 参数矩阵静默少一行）
    for pm in re.finditer(r'^\s{4}(\w+):\s*\{(.*?)\}(?:\s*//[^\n]*)?(,|$)', body, re.M | re.S):
        pname = pm.group(1)
        pbody = pm.group(2)
        ptype_m = re.search(r'type:\s*(\w+)', pbody)
        ptype = ptype_m.group(1) if ptype_m else '?'
        pval_m = re.search(r'value:\s*([^,}]+)', pbody)
        pval = pval_m.group(1).strip() if pval_m else ''
        line = pm.group(0)
        enum = None
        cm = re.search(r'//\s*([a-zA-Z0-9_\- ]+\|.+)$', line)
        if cm:
            enum = [x.strip() for x in cm.group(1).split('|')]
        if ptype == 'Boolean':
            variants = '<span class="pm-vlbl">false</span><span class="pm-vlbl">true</span>'
            extra = f'（默认 {pval}）' if pval != 'false' else ''
        elif enum:
            chips = ''.join(f'<span class="pm-chip">{v}</span>' for v in enum)
            variants = f'<span class="pm-variants">{chips}</span>'
            extra = f'（默认 {pval}）' if pval else ''
        else:
            if ptype in ('Array', 'Object'):
                extra = '（数组/对象，见 ts 类型）'
            else:
                extra = f'（默认 {pval}）' if pval else ''
            variants = f'<span class="pm-vlbl">{ptype}{extra}</span>'
            extra = ''
        rows.append(
            f'<div class="pm-row"><span class="pm-name">{pname}</span>'
            f'<div class="pm-variants">{variants}</div>'
            f'<span class="pm-vlbl">{ptype}{extra}</span></div>'
        )
    if not rows:
        return _miss("properties 块解析到 0 个参数")
    head = "参数矩阵" + (f" · {label}" if label else "")
    return ('<div class="pm"><div class="pm-title">' + head + ' · 全量 ' + str(len(rows))
            + ' 参数（ts 实证）</div>' + "\n".join(rows) + '</div>')

def _cap_leading_components(cap):
    """小节标题里「显式并列声明的组件」前缀段 = 以 ` · ` 切分后、逐段整段等于组件 id 的连续段。

    只认前缀整段（`s-cell` 认、`… + s-badge 徽标` 不认）：描述段里顺带提及的组件另有自己的小节，
    若一并取源会把两个小节的矩阵重复渲染。判据面 = 同族组件被合并在一个小节展示的场景。
    """
    lead = []
    for seg in cap.split(" · "):
        seg = seg.strip()
        if re.fullmatch(r"s-[a-z0-9]+(?:-[a-z0-9]+)*", seg):
            lead.append(seg)
        else:
            break
    return lead


def _card_matrix_sources(cap, source):
    """小节参数矩阵取源列表：显式 source= 优先，缺省回退「标题首个 ` · ` 前的组件名」。

    标题并列多组件（lead>1）却没声明 source 时直接抛——旧行为是按前缀截断锚到同族的第一
    个组件（实测「s-cell-group · s-cell · …」小节自始由 group 渲染，s-cell 的
    desc/card/hasIconSlot/flush 全部缺席），props 契约在 demo 里静默不可见。
    """
    lead = _cap_leading_components(cap)
    if source is None:
        if len(lead) > 1:
            raise AssertionError(
                f"FATAL: 小节 {cap!r} 并列组件 {lead} 却未声明 source= → 矩阵只会取 "
                f"{lead[0]!r}，其余组件 props 在 demo 静默消失（请补 source=\"{', '.join(lead)}\"）")
        return lead[:1], False
    items = [source] if isinstance(source, str) else list(source)
    declared = []
    for it in items:
        for one in str(it).split(","):
            one = one.strip()
            if one and one not in declared:
                declared.append(one)
    missing = [c for c in lead if c not in declared]
    assert not missing, f"FATAL: 小节 {cap!r} 的组件 {missing} 未进 source 取源声明 {declared}"
    for d in declared:
        assert os.path.isdir(os.path.join(COMPONENTS_DIR, d)), \
            f"FATAL: 小节 {cap!r} 的 source 声明组件 {d!r} 在 miniprogram/components 下不存在"
    return declared, True


def card(cap, inner, w=None, source=None):
    """cap 格式 'NAME · DESC'：中文名标题 + 代码名胶囊（旧版 subsection-title 样式）+ 自动参数矩阵
    w：可选，覆盖 s-card 宽度（如 "100%" 全宽展示）
    source：可选，小节取源声明（单个组件 id、逗号串或列表）——标题并列多组件时必填，
            见 _card_matrix_sources。多源时每个组件各出一条矩阵并在标题标注归属。"""
    if " · " in cap:
        name, desc = cap.split(" · ", 1)
    else:
        name, desc = cap, ""
    code = name if name.startswith("s-") else ""
    cn = CN_MAP.get(code, name)
    pill = f'<span class="sub-pill">{code}</span>' if code else ''
    sources, explicit = _card_matrix_sources(cap, source)
    if len(sources) > 1:
        pm = "".join(build_params_matrix(s, label=s, required=explicit) for s in sources)
    else:
        pm = "".join(build_params_matrix(s, required=explicit) for s in sources)
    sub_id = f' id="{code}"' if code else ''
    w_style = ' s-card-full' if w == "100%" else ''
    return (f'<div class="subsection{w_style}"{sub_id}>'
            f'<h3 class="subsection-title">{cn}{pill}</h3>'
            f'<div class="s-card">{inner}{pm}</div>'
            f'<div class="demo-cap">{desc}</div></div>')

def swatch(name, val, token):
    return f'<div class="demo-token-card"><div class="demo-swatch" style="background:var(--{token});border:0.5px solid var(--line);"></div><div class="demo-token-name">{name}</div><div class="demo-token-value">{val}</div></div>'



S_TOKENS_ENV = card("环境基底 · 页面层级 · paper/line/mask（3）", f"""
  <div style="display:flex;flex-wrap:wrap;gap:10px;">
    {swatch("--paper", "#F0EFED 页面底", "paper")}
    {swatch("--line", "#E7E5E3 分割线", "line")}
    {swatch("--mask", "38% 遮罩层", "mask")}
  </div>""", w="100%")

S_TOKENS_TEXT = card("文字层级 · 可读性阶梯 · ink/muted/brand-ink（3）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:10px;">
    {swatch("--ink", "#191819 主文字", "ink")}
    {swatch("--muted", "#595A5C 次要", "muted")}
    {swatch("--brand-ink", "#A7242D 正文红", "brand-ink")}
  </div>""", w="100%")

S_TOKENS_BRAND = card("品牌红族 · 主色三级+衍生 · brand 族 5 色（5）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:10px;">
    {swatch("--brand", "#EF3340 品牌红", "brand")}
    {swatch("--brand-strong", "#C92B36 按钮/按压", "brand-strong")}
    {swatch("--brand-ink", "#A7242D 正文红", "brand-ink")}
    {swatch("--brand-weak", "8% 弱化底", "brand-weak")}
    {swatch("--holiday", "#8A5C7A 假日格底", "holiday")}
  </div>""", w="100%")

S_TOKENS_SEMANTIC = card("语义功能色 · 反馈三态+金额 · 5 色（5）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:10px;">
    {swatch("--warn", "#F0C05A 待审/警告", "warn")}
    {swatch("--success", "#22c55e 通过", "success")}
    {swatch("--danger", "#e34d59 错误", "danger")}
    {swatch("--amount-gain", "#C84B45 收益增", "amount-gain")}
    {swatch("--amount-loss", "#4F8065 退款减", "amount-loss")}
  </div>""", w="100%")

S_TOKENS_ROTATE = card("分类轮转色 · 头像/模块五色 · 5 色（5）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:10px;">
    {swatch("--blue", "#E8EAEB 暖调1", "blue")}
    {swatch("--lavender", "#EDE9EC 暖调2", "lavender")}
    {swatch("--mint", "#E7ECE7 暖调3", "mint")}
    {swatch("--butter", "#F0EDE5 暖调4", "butter")}
    {swatch("--rose", "#F1E1E0 暖调5", "rose")}
  </div>""", w="100%")

S_FONT_SCALE = card("字号阶梯 · 9 级（ts 实证）",
  f"""<div style="display:flex;flex-direction:column;gap:0;">
    <div style="font-size:var(--font-34); font-weight:680; margin-bottom:8px;">34px 计算器总数字</div>
    <div style="font-size:var(--font-29); font-weight:650; margin-bottom:8px;">29px 页首大标题</div>
    <div style="font-size:var(--font-23); font-weight:650; margin-bottom:8px;">23px Section 标题</div>
    <div style="font-size:var(--font-xl); font-weight:700; margin-bottom:8px;">24px 页面大标题</div>
    <div style="font-size:var(--font-lg); font-weight:600; margin-bottom:8px;">20px 卡片标题</div>
    <div style="font-size:var(--font-md); margin-bottom:8px;">16px 正文内容（默认）</div>
    <div style="font-size:var(--font-sm); color:var(--text-secondary); margin-bottom:8px;">14px 次级正文</div>
    <div style="font-size:var(--font-xs); color:var(--text-muted); margin-bottom:8px;">12px 辅助文字</div>
    <div style="font-size:var(--font-tiny); color:var(--text-muted);">11px 徽标/时间戳</div>
  </div>""")

S_FONT_WEIGHT = card("字重 · 7 级（ts 实证）",
  f"""<div style="display:flex;flex-direction:column;gap:4px;">
    <div style="font-weight:300;">300 Light — 页面大标题</div>
    <div style="font-weight:400;">400 Regular — 默认正文</div>
    <div style="font-weight:500;">500 Medium — 按钮/Tab</div>
    <div style="font-weight:600;">600 Semibold — Tab 选中</div>
    <div style="font-weight:650;">650 — V2 标题主字重</div>
    <div style="font-weight:680;">680 — 大数字</div>
    <div style="font-weight:700;">700 Bold — 徽标/圆点</div>
  </div>""")

S_SPACING = card("间距栅格 · 8pt 栅格基础单位 4px（对齐旧版）",
  f"""<div style="display:flex;flex-direction:column;gap:12px;">
    <p style="font-size:13px; color:var(--text-secondary);">8pt 栅格 · 基础单位 4px（= 8rpx）</p>
    <div style="display:flex; gap:8px; align-items:flex-end;">
      <div style="text-align:center;"><div style="width:4px; height:4px; background:var(--brand);"></div><div class="demo-label">4px</div></div>
      <div style="text-align:center;"><div style="width:8px; height:8px; background:var(--brand);"></div><div class="demo-label">8px</div></div>
      <div style="text-align:center;"><div style="width:12px; height:12px; background:var(--brand);"></div><div class="demo-label">12px</div></div>
      <div style="text-align:center;"><div style="width:16px; height:16px; background:var(--brand);"></div><div class="demo-label">16px</div></div>
      <div style="text-align:center;"><div style="width:24px; height:24px; background:var(--brand);"></div><div class="demo-label">24px</div></div>
      <div style="text-align:center;"><div style="width:32px; height:32px; background:var(--brand);"></div><div class="demo-label">32px</div></div>
      <div style="text-align:center;"><div style="width:48px; height:48px; background:var(--brand);"></div><div class="demo-label">48px</div></div>
    </div>
    <div style="font-size:12px; color:var(--text-muted);">--space-1: 4px · --space-2: 8px · --space-3: 12px · --space-4: 16px · --space-5: 24px · --sp-xl: 48px</div>
  </div>""")

S_RADIUS = card("圆角 radius · 语义 5 级（代码实证 _base.wxss）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-end;">
    <div style="display:flex;flex-direction:column;gap:6px;align-items:center;"><div style="width:76px;height:50px;background:var(--brand);border-radius:var(--d-radius-xs);"></div><span style="font-size:10px;color:var(--muted);">--radius-xs 16rpx/8px</span></div>
    <div style="display:flex;flex-direction:column;gap:6px;align-items:center;"><div style="width:76px;height:50px;background:var(--brand);border-radius:var(--d-radius-sm);"></div><span style="font-size:10px;color:var(--muted);">--radius-sm 24rpx/12px</span></div>
    <div style="display:flex;flex-direction:column;gap:6px;align-items:center;"><div style="width:76px;height:50px;background:var(--brand);border-radius:var(--d-radius);"></div><span style="font-size:10px;color:var(--muted);">--radius 32rpx/16px · 卡片默认</span></div>
    <div style="display:flex;flex-direction:column;gap:6px;align-items:center;"><div style="width:76px;height:50px;background:var(--brand);border-radius:var(--d-radius-lg);"></div><span style="font-size:10px;color:var(--muted);">--radius-lg 48rpx/24px</span></div>
    <div style="display:flex;flex-direction:column;gap:6px;align-items:center;"><div style="width:76px;height:50px;background:var(--brand);border-radius:var(--d-radius-pill);"></div><span style="font-size:10px;color:var(--muted);">--radius-pill 999rpx · 胶囊</span></div>
    <div style="display:flex;flex-direction:column;gap:6px;align-items:center;"><div style="width:76px;height:50px;background:var(--line);border-radius:var(--d-radius-20);"></div><span style="font-size:10px;color:var(--muted);">--radius-20 40rpx/20px</span></div>
  </div>
  <div style="font-size:10px;color:var(--muted);">数字阶梯 --radius-10..28（20~56rpx 15 档）为 magic-number 命名，已登记 knownIssues P2-3（与语义名并存待拍板）</div>""")

S_SHADOW = card("阴影 shadow · 7 层级制（--shadow-1..4 强度骨架 + up/inset/badge 变体）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start;">
    <div style="width:96px;text-align:center;"><div style="height:52px;background:var(--bg-card);border-radius:8px;padding:6px;box-shadow:var(--d-shadow-1);"><div style="height:100%;background:var(--soft);border-radius:4px;"></div></div><div style="font-size:10px;color:var(--ink);margin-top:4px;">--shadow-1</div><div style="font-size:9px;color:var(--muted);">L1 细微<br>按压/导航</div></div>
    <div style="width:96px;text-align:center;"><div style="height:52px;background:var(--bg-card);border-radius:8px;padding:6px;box-shadow:var(--d-shadow-2);"><div style="height:100%;background:var(--soft);border-radius:4px;"></div></div><div style="font-size:10px;color:var(--ink);margin-top:4px;">--shadow-2</div><div style="font-size:9px;color:var(--muted);">L2 卡片<br>常态浮起</div></div>
    <div style="width:96px;text-align:center;"><div style="height:52px;background:var(--bg-card);border-radius:8px;padding:6px;box-shadow:var(--d-shadow-3);"><div style="height:100%;background:var(--soft);border-radius:4px;"></div></div><div style="font-size:10px;color:var(--ink);margin-top:4px;">--shadow-3</div><div style="font-size:9px;color:var(--muted);">L3 交互<br>按钮/悬浮</div></div>
    <div style="width:96px;text-align:center;"><div style="height:52px;background:var(--bg-card);border-radius:8px;padding:6px;box-shadow:var(--d-shadow-4);"><div style="height:100%;background:var(--soft);border-radius:4px;"></div></div><div style="font-size:10px;color:var(--ink);margin-top:4px;">--shadow-4</div><div style="font-size:9px;color:var(--muted);">L4 浮层<br>弹窗/页面</div></div>
    <div style="width:96px;text-align:center;"><div style="height:52px;background:var(--bg-card);border-radius:8px;padding:6px;box-shadow:var(--d-shadow-up);"><div style="height:100%;background:var(--soft);border-radius:4px;"></div></div><div style="font-size:10px;color:var(--ink);margin-top:4px;">--shadow-up</div><div style="font-size:9px;color:var(--muted);">上投<br>tabbar/sheet</div></div>
    <div style="width:96px;text-align:center;"><div style="height:52px;background:var(--bg-card);border-radius:8px;padding:6px;box-shadow:var(--d-shadow-inset);"><div style="height:100%;background:var(--soft);border-radius:4px;"></div></div><div style="font-size:10px;color:var(--ink);margin-top:4px;">--shadow-inset</div><div style="font-size:9px;color:var(--muted);">内凹<br>分隔/凹槽</div></div>
    <div style="width:96px;text-align:center;"><div style="height:52px;background:var(--bg-card);border-radius:8px;padding:6px;box-shadow:var(--d-shadow-badge);"><div style="height:100%;background:var(--soft);border-radius:4px;"></div></div><div style="font-size:10px;color:var(--ink);margin-top:4px;">--shadow-badge</div><div style="font-size:9px;color:var(--muted);">红影变体<br>主题差异项</div></div>
  </div>
  <div style="font-size:10px;color:var(--muted);">层级制（2026-08-20 用户拍板）：强度骨架 4 档 + 变体 3 个。组件统一取用层级档，禁止内联自定义；旧 12 名（card/float/page/topbar/dark/tabbar/sheet/btn/inset/badge/press/btn-hover）已全部删除归并。badge 红影为主题差异项（各主题差异块自定值）。阴影值含 rpx，演示区用 --d-* 转译版（÷2）</div>""")

S_CARD = card("卡片模式 Card Pattern · token 组合底（bg-card + shadow-2 + radius 组合，带标题的容器用组件 s-card）",
  f"""<div style="display:flex;flex-direction:column;gap:10px;">
    <div style="background:var(--bg-card);border-radius:var(--d-radius);padding:12px 14px;box-shadow:var(--d-shadow-2);">
      <div style="font-size:13px;font-weight:600;color:var(--ink);">默认卡片 · shadow-2</div>
      <div style="font-size:11px;color:var(--muted);">bg-card + radius 32rpx + shadow-2（L2 卡片档）浮起 · 如 s-card / s-task-card 底</div>
    </div>
    <div style="background:var(--bg-card);border-radius:var(--d-radius);padding:12px 14px;box-shadow:var(--d-shadow-3);">
      <div style="font-size:13px;font-weight:600;color:var(--ink);">悬浮卡片 · shadow-3</div>
      <div style="font-size:11px;color:var(--muted);">shadow-3（L3 交互档）浅投影无描边 · 弹层/FAB 展开面板</div>
    </div>
    <div style="background:var(--bg-card);border-radius:var(--d-radius);padding:12px 14px;box-shadow:var(--d-shadow-1);">
      <div style="font-size:13px;font-weight:600;color:var(--ink);">按压卡片 · shadow-1</div>
      <div style="font-size:11px;color:var(--muted);">shadow-1（L1 细微档）下沉轻投影 · 可点击卡片按下态</div>
    </div>
  </div>
  <div style="font-size:10px;color:var(--muted);">卡片 = bg-card + shadow-2 + radius 的 token 组合底；带标题/副标题/右链接的容器一律用组件 s-card，业务语义卡见 s-metric-card</div>""")

S_BUTTON = card("s-button · 6 型（primary/brand/danger/ghost/success/mini）+ loading/disabled + size=mini 5 型（对齐 pages/demo）",
  f"""<div style="display:flex;gap:8px;flex-wrap:wrap;">
    <button class="s-button s-button-primary">主按钮</button>
    <button class="s-button s-button-brand">情绪·打卡</button>
    <button class="s-button s-button-danger">危险</button>
    <button class="s-button s-button-ghost">幽灵按钮</button>
    <button class="s-button s-button-success">成功</button>
    <button class="s-button s-button-mini s-button-primary" style="background:var(--brand-weak);color:var(--brand-ink);">迷你</button>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;">
    <button class="s-button s-button-primary">加载中…</button>
    <button class="s-button s-button-primary s-button-disabled">禁用</button>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;">
    <button class="s-button s-button-mini s-button-primary">迷你主</button>
    <button class="s-button s-button-mini s-button-danger">迷你危</button>
    <button class="s-button s-button-mini s-button-success">迷你成</button>
    <button class="s-button s-button-mini s-button-accent">迷你强</button>
    <button class="s-button s-button-mini s-button-ghost">迷你幽</button>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;">
    <button class="s-button s-button-mini-s s-button-mini-solid s-button-mini-solid-primary">mini-s 实心</button>
    <button class="s-button s-button-mini-s s-button-mini-solid s-button-mini-solid-danger">mini-s 危险</button>
  </div>
""")

S_TAG = card("s-tag · 8 态：review/pending/approved/rejected/overdue/warn/muted/自定义（对齐 pages/demo）",
  f"""<div style="display:flex;gap:8px;flex-wrap:wrap;">
    <span class="s-tag s-tag-review">待审批</span>
    <span class="s-tag s-tag-pending">处理中</span>
    <span class="s-tag s-tag-approved">已通过</span>
    <span class="s-tag s-tag-rejected">已驳回</span>
    <span class="s-tag s-tag-rejected">已逾期</span>
    <span class="s-tag" style="color:var(--signal-ink);background:var(--signal-weak);">进行中</span>
    <span class="s-tag" style="color:var(--text-secondary);background:var(--brand-weak);">停用</span>
    <span class="s-tag">自定义</span>
  </div>
""")

S_COUNTDOWN = card("s-countdown · 跟进倒计时：normal/urgent/overdue/paused（deadline 服务端下发，营业时段外暂停）",
  f"""<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
    <span class="s-cd s-cd-normal"><span class="s-cd-dot"></span>剩 1时23分</span>
    <span class="s-cd s-cd-urgent"><span class="s-cd-dot"></span>剩 42分</span>
    <span class="s-cd s-cd-overdue"><span class="s-cd-dot"></span>已超时 2时05分</span>
    <span class="s-cd s-cd-paused"><span class="s-cd-dot"></span>09:00 开始计时</span>
    <span class="s-cd s-cd-paused"><span class="s-cd-dot"></span>今日计时已结束</span>
  </div>
""")

S_BADGE = card("s-badge · 数字(>99=99+)/红点/sm 尺寸档/白描边",
  f"""<div style="display:flex;gap:24px;align-items:center;">
    <span style="position:relative;"><span class="s-badge-num">5</span></span>
    <span style="position:relative;"><span class="s-badge-num">99+</span></span>
    <span style="position:relative;"><span class="s-badge-dot"></span></span>
    <span style="position:relative;"><span class="s-badge-num" style="min-width:18px;height:18px;">8</span></span>
  </div>
""")
S_AVATAR = card("s-avatar · 四色轮转 colorIndex 0-3 + size 48 尺寸档（对齐 pages/demo）",
  f"""<div style="display:flex;gap:12px;align-items:center;">
    <span class="s-avatar s-avatar-c0">张</span><span class="s-avatar s-avatar-c1">李</span>
    <span class="s-avatar s-avatar-c2" style="width:48px;height:48px;font-size:16px;">王</span><span class="s-avatar s-avatar-c3">赵</span>
  </div>""")

S_DIVIDER = card("s-divider · 实线/虚线(默认 dashed) + 文字/图标",
  f"""<div style="display:flex;align-items:center;gap:10px;"><div style="flex:1;border-top:0.5px dashed var(--line);"></div><span style="font-size:12px;color:var(--muted);">今日小结</span><div style="flex:1;border-top:0.5px dashed var(--line);"></div></div>
  <div style="display:flex;align-items:center;gap:10px;"><div style="flex:1;border-top:0.5px dashed var(--line);"></div><span class="s-icon-chip" style="width:18px;height:18px;background:var(--brand-weak);font-size:10px;">货</span><div style="flex:1;border-top:0.5px dashed var(--line);"></div></div>""")

S_ICON = card("s-icon · TDesign 图标封装（name=team/usergroup/calendar/check-circle · size 默认 19 · color 继承）",
  f"""<div style="display:flex;gap:16px;align-items:center;">
    <span style="font-size:19px;color:var(--ink);">🏪</span>
    <span style="font-size:24px;color:var(--ink);">👥</span>
    <span style="font-size:24px;color:var(--ink);">📅</span>
    <span style="font-size:28px;color:var(--success);">✓</span>
  </div>
  <div style="font-size:11px;color:var(--text-muted);">name = TDesign 图标名（team/usergroup/calendar/check-circle）· size 单位 px 默认 19 · color 默认继承 currentColor</div>""")

S_CHECK = card("s-check-mark · 44rpx 圆 brand-strong 底白勾 / soft 底未选",
  f"""<div style="display:flex;gap:14px;align-items:center;">
    <span class="s-check-mark">✓</span><span class="s-check-mark s-check-off">＋</span>
  </div>""")

S_SKELETON = card("s-skeleton · 圆头像+灰条（soft 底）",
  f"""<div style="display:flex;gap:10px;align-items:center;">
    <span class="s-skeleton-circle" style="width:32px;height:32px;"></span>
    <div style="flex:1;display:flex;flex-direction:column;gap:8px;">
      <div class="s-skeleton-bar" style="height:14px;"></div>
      <div class="s-skeleton-bar" style="height:14px;width:70%;"></div>
    </div>
  </div>""")

S_CARD_C = card("s-card · 卡片容器统一收口：title/subtitle/右链接/内容区四要素 + 副标题结构化档（人名 s-user + 尾随文案）+ header slot 自定义头部 + dark 深色变体（页面裸 .card 一律迁移至此）",
  f"""<div class="card-mock">
    <div class="card-mock-head"><span class="card-mock-title">本周排班</span><span class="card-mock-sub">查看全部 ▸</span></div>
    <div style="font-size:12px;color:var(--text-secondary);">标题走组件 title 属性（--font-lg 40rpx/650），不再页面手写标题类</div>
  </div>
  <div class="card-mock">
    <div class="card-mock-head">
      <span class="card-mock-title">交接内容</span>
      <span class="card-mock-sub" style="display:inline-flex;align-items:center;gap:5px;"><span style="width:17px;height:17px;border-radius:50%;background:var(--avatar-bg-0, var(--blue, #fdf1f2));display:inline-flex;align-items:center;justify-content:center;font-size:8px;color:var(--text);">唐</span><span>唐薇 · 3 分钟前</span></span>
    </div>
    <div style="font-size:12px;color:var(--text-secondary);">结构化副标题档（subtitleUserId / subtitleUserName / subtitleTail）：人名走 s-user、尾随文案走文本位——String prop 装不下组件节点（E9），故拆独立 props；档内不挂 s-time（复合串时刻归 ts 侧 humanizeTime，且 catchtap 会吞掉整卡点击）</div>
  </div>
  <div class="card-mock">
    <div class="card-mock-head"><span class="card-mock-title">紧凑卡片</span><span class="card-mock-sub">titleLevel=md（32rpx）</span></div>
    <div style="font-size:12px;color:var(--text-secondary);">紧凑卡/次级卡用 md 档</div>
  </div>
  <div class="card-mock">
    <div class="card-mock-head">
      <span style="font-size:16px;font-weight:600;color:var(--ink);display:flex;align-items:center;gap:8px;">待我审批 <span class="s-badge-num" style="min-width:18px;height:18px;font-size:9px;">3</span></span>
      <span style="font-size:12px;color:var(--brand-ink);">查看全部 ▸</span>
    </div>
    <div style="font-size:12px;color:var(--text-secondary);">header slot 支持标题内嵌徽标 / 右侧链接</div>
  </div>
  <div class="card-mock card-mock-dark">
    <div class="card-mock-head"><span class="card-mock-title">今日概览</span><span class="card-mock-sub" style="color:rgba(255,255,255,.75);">dark 变体</span></div>
    <div style="display:flex;gap:10px;">
      <div style="flex:1;min-height:72px;background:rgba(255,255,255,.10);border-radius:12px;display:flex;flex-direction:column;justify-content:center;padding:12px;"><span style="font-size:11px;color:rgba(255,255,255,.7);">今日营业额</span><span style="font-size:20px;font-weight:700;color:var(--white);">¥3,280</span></div>
      <div style="flex:1;min-height:72px;background:rgba(255,255,255,.10);border-radius:12px;display:flex;flex-direction:column;justify-content:center;padding:12px;"><span style="font-size:11px;color:rgba(255,255,255,.7);">客流量</span><span style="font-size:20px;font-weight:700;color:var(--white);">128 人次</span></div>
    </div>
  </div>""")

S_CELL = card("s-cell-group · s-cell · icon slot + 标题/副标题/note/箭头（对齐 pages/demo）",
  f"""<div class="s-cell-group">
    <div class="s-cell"><span style="display:flex;align-items:center;gap:10px;"><span style="font-size:16px;">🏪</span>店铺管理</span><span class="s-cell-note">›</span></div>
    <div class="s-cell"><span style="display:flex;align-items:center;gap:10px;"><span style="font-size:16px;">👥</span><span>成员管理<em style="font-style:normal;color:var(--muted);font-size:11px;margin-left:8px;">副标题文本</em></span></span><span class="s-cell-note">›</span></div>
    <div class="s-cell s-cell-last"><span style="display:flex;align-items:center;gap:10px;"><span style="font-size:16px;">🔳</span>扫码登录后台</span><span class="s-cell-note">已开启 ›</span></div>
  </div>""", source="s-cell-group, s-cell")

S_FORM = card("s-form-item · 标签+输入+错误提示（error 红字）",
  f"""<div style="display:flex;flex-direction:column;gap:10px;">
    <div class="s-form-item"><label class="s-form-label">商品名称</label><input class="s-input" placeholder="请输入" style="padding:12px;"></div>
    <div class="s-form-item"><label class="s-form-label">数量</label><input class="s-input s-input-focused" value="12" style="padding:12px;"><span class="s-form-error">必填项未填写</span></div>
  </div>""")

S_INPUT = card("s-input · 圆角 radius-sm + 聚焦描边+主题光晕 + 字数计数",
  f"""<div style="display:flex;flex-direction:column;gap:10px;">
    <label class="s-input-label">商品名称</label><input class="s-input" placeholder="请输入数量" value="12" style="padding:12px;">
    <label class="s-input-label">聚焦态</label><input class="s-input s-input-focused" value="已聚焦" style="padding:12px;">
  </div>""")

S_SELECT = card("s-select · 与 s-input 同盒高（--ctl-h）+ chevron ▾ + 只读态",
  """<div style="display:flex;flex-direction:column;gap:10px;">
    <label class="s-input-label">分类（已选）</label><div class="s-select"><span>食品</span><span class="s-select-caret">▾</span></div>
    <label class="s-input-label">占位态</label><div class="s-select"><span class="s-select-placeholder">请选择分类</span><span class="s-select-caret">▾</span></div>
    <label class="s-input-label">只读回显（对应 s-input disabled）</label><div class="s-select s-select-readonly"><span>主属店铺 · 不可修改</span></div>
  </div>""")

S_SEARCH = card("s-search · 输入框 radius-lg + 右侧 primary 按钮(默认 搜索)",
  f"""<div class="s-search">
    <input class="s-search-input" placeholder="搜索…">
    <button class="s-button s-button-primary" style="flex-shrink:0;">搜索</button>
  </div>""")

S_TABS = card("s-tabs · 卡片容器 radius(32rpx) + 胶囊选中态 + s-badge 徽标（对齐 pages/demo）",
  f"""<div class="s-tabs">
    <div class="s-tabs-item s-tabs-item-active" style="display:flex;gap:6px;align-items:center;">进行中 <span class="s-badge-num" style="min-width:16px;height:16px;font-size:8px;">3</span></div>
    <div class="s-tabs-item">已完成</div>
    <div class="s-tabs-item">全部</div>
  </div>""")

S_STEPS = card("s-steps · 全量参数：steps(Array) / current(Number) / direction(vertical·默认|horizontal) · 每步 title + statusText + description 两行",
  f"""<div style="display:flex;flex-direction:column;">
    <div style="display:flex;gap:10px;min-height:52px;">
      <div style="width:28px;flex-shrink:0;display:flex;justify-content:center;"><span style="width:28px;height:28px;border-radius:999px;background:var(--done-bg);color:var(--done-fg);display:flex;align-items:center;justify-content:center;font-size:12px;">✓</span></div>
      <div style="flex:1;padding-top:4px;"><div><b style="font-size:13px;color:var(--ink);">提交</b> <em style="font-style:normal;font-size:10px;color:var(--done-fg);">已完成</em></div><div style="font-size:10px;color:var(--text-muted);">08-20 14:20 王店长提交</div></div>
    </div>
    <div style="display:flex;gap:10px;min-height:52px;">
      <div style="width:28px;flex-shrink:0;display:flex;justify-content:center;flex-direction:column;align-items:center;"><span style="width:2px;height:8px;background:var(--done-line, var(--line));"></span><span style="width:28px;height:28px;border-radius:999px;background:var(--bg-card);color:var(--brand-ink);display:flex;align-items:center;justify-content:center;font-size:12px;border:2px solid var(--brand);margin:2px 0;">2</span></div>
      <div style="flex:1;padding-top:4px;"><div><b style="font-size:13px;color:var(--brand-ink);">审批中</b> <em style="font-style:normal;font-size:10px;color:var(--brand-ink);">处理中</em></div><div style="font-size:10px;color:var(--text-muted);">李老板审核中 · 预计 30 分钟</div></div>
    </div>
    <div style="display:flex;gap:10px;">
      <div style="width:28px;flex-shrink:0;display:flex;justify-content:center;flex-direction:column;align-items:center;"><span style="width:2px;height:8px;background:var(--line);"></span><span style="width:28px;height:28px;border-radius:999px;background:var(--soft);color:var(--text-muted);display:flex;align-items:center;justify-content:center;font-size:12px;border:0.5px solid var(--line);margin:2px 0;">3</span></div>
      <div style="flex:1;padding-top:4px;"><div><b style="font-size:13px;color:var(--text-secondary);">完成</b></div><div style="font-size:10px;color:var(--text-muted);">到货后自动结单</div></div>
    </div>
    <div style="font-size:10px;color:var(--text-muted);margin-top:6px;">竖向（默认 vertical）：指示器列 + 内容列每步同行 · title+statusText 行 + description 第二行 · 完成实心/当前描边/待办 soft</div>
  </div>""")

S_FILTER = card("s-filter · 筛选胶囊（选中 chrome 实心）",
  f"""<div style="display:flex;gap:10px;flex-wrap:wrap;">
    <span class="s-filter-chip s-filter-active">全部</span>
    <span class="s-filter-chip">果蔬</span>
    <span class="s-filter-chip">日杂</span>
    <span class="s-filter-chip">奶制品</span>
  </div>""")

S_CHIP = card("s-chip · 可点快捷标签（胶囊 · 点击抛 tap 事件，业务数据由宿主 data-* 承载；active 选中 / disabled 禁用；size 尺度档 md 缺省 / sm 紧凑）",
  f"""<div style="display:flex;gap:10px;flex-wrap:wrap;">
    <span class="s-chip">今天有什么任务？</span>
    <span class="s-chip">今天谁值班？</span>
    <span class="s-chip s-chip-active">已选源店</span>
    <span class="s-chip s-chip-disabled">借入店不可选</span>
    <span class="s-chip s-chip-sm">📖 员工考勤与请假管理制度 · 第三章 请假与调休 · 事假须提前一天报备</span>
  </div>""")

S_BANNER = card("s-banner · 整行提示条（tone 语义色 · 点击抛 tap 事件，用于可清除的筛选/危险提示）",
  f"""<div style="display:flex;flex-direction:column;gap:10px;">
    <div class="s-banner s-banner--danger">⚠️ 逾期借用（全店）— 点击查看全部记录</div>
  </div>""")

S_DIALOG = card("s-dialog · 居中卡片（默认按钮文字 取消/确定 · ts 实证）",
  f"""<div class="s-modal-mask" style="padding:0 20px;">
    <div class="s-dialog">
      <div class="s-dialog-title">确认提交？</div>
      <div class="s-dialog-content">提交后不可修改</div>
      <div class="s-dialog-actions">
        <button class="s-button s-button-ghost" style="flex:1;">取消</button>
        <button class="s-button s-button-primary" style="flex:1;">确定</button>
      </div>
    </div>
  </div>""")

S_MODAL = card("s-modal · 遮罩 rgba(0,0,0,.38) + 内容层",
  f"""<div class="s-modal-mask"><div class="s-dialog"><div class="s-dialog-title">结算详情</div><div class="s-dialog-content">8 件商品 · 合计 ¥42.50</div><div class="s-dialog-actions"><button class="s-button s-button-primary" style="flex:1;">知道了</button></div></div></div>""")

S_SHEET = card("s-sheet · 底部抽屉（上圆角 radius-28 + 把手）",
  f"""<div class="s-sheet">
    <div class="s-sheet-handle"></div>
    <div style="display:flex;flex-direction:column;gap:4px;">
      <div style="font-size:17px;color:var(--ink);font-weight:600;">选择操作</div>
      <div style="font-size:13px;color:var(--text-muted);padding:8px 0;">拍照上传</div>
      <div style="font-size:13px;color:var(--text-muted);padding:8px 0;border-top:0.5px solid var(--line);">从相册选择</div>
      <div style="font-size:13px;color:var(--danger);padding:8px 0;border-top:0.5px solid var(--line);">删除</div>
    </div>
  </div>""")

S_ACTION_SHEET = card("s-action-sheet · 动作面板（选项 + 危险项红字）",
  f"""<div class="s-action-sheet">
    <div class="s-action-sheet-item" style="font-size:12px;color:var(--muted);">选择操作</div>
    <div class="s-action-sheet-item" style="border-top:0.5px solid var(--line);">拍照上传</div>
    <div class="s-action-sheet-item" style="border-top:0.5px solid var(--line);">从相册选择</div>
    <div class="s-action-sheet-item s-action-sheet-danger" style="border-top:0.5px solid var(--line);">取消</div>
  </div>""")

S_CLOSE = card("s-close · 弹层关闭按钮（v4：玻璃圆框=标题视觉档 · 透明热区 64rpx · 自绘 ✕ 无动画）",
  f"""<div style="border-radius:16px;padding:16px;background:linear-gradient(135deg, var(--brand-strong), var(--ink));">
    <div style="border-radius:14px;padding:14px;background:var(--glass-panel);backdrop-filter:blur(var(--glass-blur, 12px)) saturate(var(--glass-saturate, 180%));">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <span style="font-size:17px;font-weight:650;color:var(--ink);">弹层标题</span>
        <span class="s-close"><span class="s-close-x"><span class="s-close-bar s-close-bar-a"></span><span class="s-close-bar s-close-bar-b"></span></span></span>
      </div>
      <div style="margin-top:12px;font-size:12px;color:var(--text-secondary);">36rpx 玻璃圆框（与弹层标题 17px 视觉等重）+ 透明 ::after 外扩 14rpx = 64rpx 可点、不占布局；--nav-cap-bg 半透明底 + 0.5px --nav-cap-border 描边 + blur(--glass-nav-blur) 轻磨砂，与 s-navbar-back 返回钮同族；✕ 外接 14rpx / 杆长 20rpx / 笔画 2.5rpx（杆端距圆心 10rpx，对壳半径留呼吸）</div>
    </div>
    <div style="margin-top:12px;font-size:11px;color:rgba(255,255,255,.82);">点击无动画（v4 裁定：关闭即弹层退场，原 360° 旋转属噪音已删）。✕ 为组件内自绘两条斜杆（外接 14rpx、笔画 2.5rpx，currentColor 随 --nav-cap-fg 全主题自适应）——不用字体字形，也不走 s-icon 的 base64 data URI（不解析 var()，无法跟主题深浅切换）。全仓唯一关闭单元，守卫 ⑯ = 唯一化硬零、⑫ = hit-slop 判据（视觉盒 ≥36 + 显式负 inset 补足 ≥64）</div>
  </div>""")

S_TOAST = card("s-toast · 黑 84% 胶囊",
  f"""<div style="display:flex;justify-content:center;"><span class="s-toast">✓ 保存成功</span></div>""")

S_ACTION_GROUP = card("s-action-group · 三形态（对齐 pages/demo）：卡片内（带标题）/ 行内（无卡片）/ 垂直布局",
  f"""<div class="s-action-group">
    <div class="s-action-group-head"><span class="s-action-group-title">库存操作</span><span class="s-action-group-subtitle">按角色权限显示</span></div>
    <div class="s-action-group-body">
      <button class="s-button s-button-mini s-button-primary">出库</button>
      <button class="s-button s-button-mini s-button-primary">盘点</button>
      <button class="s-button s-button-mini s-button-danger">报废</button>
      <button class="s-button s-button-mini s-button-danger">删除</button>
    </div>
  </div>
  <div class="s-action-group" style="padding:8px;background:transparent;box-shadow:none;">
    <div class="s-action-group-body" style="justify-content:flex-start;">
      <button class="s-button s-button-mini s-button-primary">撤回</button>
      <button class="s-button s-button-mini s-button-primary">催办</button>
      <button class="s-button s-button-mini s-button-accent">详情</button>
    </div>
  </div>
  <div class="s-action-group" style="background:transparent;box-shadow:none;padding:8px;">
    <div class="s-action-group-body" style="flex-direction:column;align-items:stretch;">
      <button class="s-button s-button-mini s-button-primary">完成任务</button>
      <button class="s-button s-button-mini s-button-ghost">重启任务</button>
    </div>
  </div>""")

S_FAB = card("s-fab · 60px 圆悬浮（默认 ＋） / s-ai-fab 液态发光球（问）",
  f"""<div class="fab-corner">
    <div style="display:flex;flex-direction:column;align-items:center;gap:8px;"><span class="s-fab">＋</span><span style="font-size:11px;color:var(--text-muted);">s-fab</span></div>
    <div style="display:flex;flex-direction:column;align-items:center;gap:8px;"><svg class="s-ai-blob" width="60" height="60" viewBox="0 0 60 60">
      <defs><radialGradient id="aiBlobGrad" cx="35%" cy="28%" r="85%"><stop offset="0%" stop-color="#FF9BA0"/><stop offset="55%" stop-color="#F1525D"/><stop offset="100%" stop-color="#C92B36"/></radialGradient></defs>
      <path d="M30 3 C40 3 51 10 54 21 C57 32 55 44 47 51 C39 58 26 60 17 55 C8 50 2 41 4 31 C6 21 13 12 22 7 C25 5 27 3 30 3 Z" fill="url(#aiBlobGrad)"/>
      <text x="30" y="37" text-anchor="middle" font-size="21" font-weight="700" fill="#FFFFFF">问</text>
    </svg><span style="font-size:11px;color:var(--text-muted);">s-ai-fab</span></div>
  </div>""", source="s-fab, s-ai-fab")

S_PROGRESS = card("s-progress · 轨道 8px soft + 品牌红渐变填充",
  f"""<div style="display:flex;flex-direction:column;gap:10px;">
    <div class="s-progress"><div class="s-progress-track"><div class="s-progress-fill" style="width:60%;"></div></div></div>
    <div class="s-progress"><div class="s-progress-track"><div class="s-progress-fill" style="width:32%;"></div></div><span style="font-size:11px;color:var(--muted);">32%</span></div>
  </div>""")

S_LOADING = card("s-loading · 页面级加载转圈（default 页级 100rpx 留白 / small 卡内列表底 32rpx + 可选 text）",
  f"""<div style="display:flex;flex-direction:column;gap:16px;align-items:center;">
    <div style="padding:40px 0;display:flex;align-items:center;justify-content:center;">
      <span style="width:24px;height:24px;border:2px solid var(--brand-weak);border-top-color:var(--brand);border-radius:50%;display:inline-block;animation:demo-loading-spin .8s linear infinite;"></span>
    </div>
    <div style="padding:16px 0;display:flex;align-items:center;justify-content:center;gap:8px;">
      <span style="width:18px;height:18px;border:2px solid var(--brand-weak);border-top-color:var(--brand);border-radius:50%;display:inline-block;animation:demo-loading-spin .8s linear infinite;"></span>
      <span style="font-size:12px;color:var(--text-secondary);">加载中</span>
    </div>
  </div>
  <style>@keyframes demo-loading-spin{{from{{transform:rotate(0deg);}}to{{transform:rotate(360deg);}}}}</style>""")

S_PHOTO_GRID = card("s-photo-grid · 只读图片缩略网格（default 140rpx / compact 120rpx / xs 72rpx + 内置点击预览）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:6px;">
    <span style="width:70px;height:70px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:70px;height:70px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:70px;height:70px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
  </div>
  <div style="display:flex;gap:4px;margin-top:12px;">
    <span style="width:60px;height:60px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:60px;height:60px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:60px;height:60px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
  </div>
  <div style="display:flex;gap:2px;margin-top:12px;">
    <span style="width:36px;height:36px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:36px;height:36px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:36px;height:36px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:36px;height:36px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:36px;height:36px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:36px;height:36px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:36px;height:36px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
    <span style="width:36px;height:36px;border-radius:8px;background:var(--bg-control);display:inline-block;"></span>
  </div>""")

S_TAG_PICKER = card("s-tag-picker · 标签经典多选（字段区胶囊回显 + 确认制草稿弹层）",
  f"""<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:44px;box-sizing:border-box;background:var(--bg-control);border:0.5px solid var(--border);border-radius:8px;padding:6px 10px;font-size:14px;">
    <span style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:var(--brand-weak);color:var(--brand-ink);font-size:13px;">易碎<span style="padding:0 2px;">×</span></span>
    <span style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:var(--brand-weak);color:var(--brand-ink);font-size:13px;">需冷藏<span style="padding:0 2px;">×</span></span>
    <span style="color:var(--text-muted);font-size:13px;">选择标签</span>
  </div>
  <div style="margin-top:12px;color:var(--text-muted);font-size:12px;">弹层：s-sheet 底座 + 行勾选（s-check-mark）+ 通栏确定；取消 = 丢弃草稿</div>""")

S_TIMELINE_ITEM = card("s-timeline-item · 今日时间轴条目（骨架收口，卡片内容走 slot）",
  f"""<div style="display:flex;align-items:stretch;">
    <div style="display:flex;flex-direction:column;align-items:flex-end;width:42px;margin-right:6px;">
      <span style="font-size:14px;font-weight:700;color:var(--brand-strong);font-variant-numeric:tabular-nums;">09:30</span>
    </div>
    <div style="display:flex;flex-direction:column;align-items:center;width:18px;margin-right:6px;">
      <span style="width:14px;height:14px;border-radius:999px;background:var(--brand-strong);flex-shrink:0;"></span>
      <span style="width:2px;flex:1;min-height:24px;margin:2px 0;background:var(--chrome-weak);border-radius:999px;"></span>
    </div>
    <div style="flex:1;min-width:0;background:var(--bg-surface);border:0.5px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:8px;box-shadow:var(--shadow-1);">
      <div style="font-size:13px;font-weight:600;color:var(--text);">任务卡内容（slot 留页面）</div>
      <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">三态时刻/节点色 + 售后暗卡强化（--brand-strong 实底 + 霞光）</div>
    </div>
  </div>""")

S_ASSIGNEE_LINE = card("s-assignee-line · 负责人协作行（模式标签 + 完成 chip + 会签进度）",
  f"""<div style="display:flex;align-items:center;flex-wrap:wrap;gap:3px;">
    <span style="font-size:11px;font-weight:500;color:var(--text-secondary);background:var(--soft);padding:1px 4px;border-radius:3px;flex:0 0 auto;white-space:nowrap;">会签</span>
    <span style="display:inline-flex;align-items:center;gap:2px;flex:0 0 auto;">
      <span style="display:grid;place-items:center;width:14px;height:14px;border-radius:999px;background:var(--success);color:#fff;font-size:9px;font-weight:700;flex:0 0 auto;">✓</span>
      <span style="font-size:12px;color:var(--text);">唐薇</span>
    </span>
    <span style="display:inline-flex;align-items:center;gap:2px;flex:0 0 auto;">
      <span style="width:14px;height:14px;border-radius:999px;border:1px solid var(--border);background:transparent;flex:0 0 auto;"></span>
      <span style="font-size:12px;color:var(--text);">郭郭</span>
    </span>
    <span style="font-size:11px;color:var(--text-muted);margin-left:2px;flex:0 0 auto;white-space:nowrap;">1/2</span>
  </div>
  <div style="margin-top:12px;color:var(--text-muted);font-size:12px;">singleAssignee 时隐藏逐个完成圈 · 卡内经 --tl-assignee-mt 变量桥收紧</div>""")

S_TASK = card("s-task-card · 双形态（对齐 pages/demo）：badgeCircle 圆徽盘点卡 / 审批卡（头像+状态+unread+双钮）",
  f"""<div class="s-task-card">
    <div style="display:flex;align-items:center;gap:10px;">
      <span style="min-width:44px;height:44px;border-radius:999px;background:var(--brand);color:var(--white);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;">白班</span>
      <div style="flex:1;display:flex;flex-direction:column;gap:2px;">
        <span style="font-size:15px;font-weight:600;color:var(--ink);">闭店盘点</span>
        <span style="font-size:11px;color:var(--text-muted);">22:00 前完成 · 预计 30 分钟</span>
      </div>
      <span class="s-tag s-tag-pending">处理中</span>
    </div>
  </div>
  <div class="s-task-card">
    <div style="display:flex;align-items:center;gap:10px;">
      <span class="s-avatar s-avatar-c1" style="width:40px;height:40px;">王</span>
      <div style="flex:1;display:flex;flex-direction:column;gap:2px;">
        <span style="font-size:15px;font-weight:600;color:var(--ink);">年假申请 · 王小敏</span>
        <span style="font-size:11px;color:var(--text-muted);">极光雾感店 · 08-15 14:32</span>
      </div>
      <span class="s-tag s-tag-review">待审批</span>
      <span style="position:relative;"><span class="s-badge-num" style="min-width:18px;height:18px;font-size:9px;">2</span></span>
    </div>
    <div style="font-size:11px;color:var(--text-muted);">家中有事，申请 12-10 至 12-12 年假 3 天，班次已与店长口头协调。</div>
    <div class="s-task-actions">
      <button class="s-button s-button-ghost" style="flex:1;">驳回</button>
      <button class="s-button s-button-primary" style="flex:1;">通过</button>
    </div>
  </div>""")

S_METRIC = card("s-metric-card · 标签+大数字+趋势",
  f"""<div class="s-metric-card">
    <span class="s-metric-label">今日营业额</span>
    <span class="s-metric-value">¥8,426.50</span>
    <span class="s-metric-trend-up">▲ 12.4% vs 昨日</span>
  </div>""")


S_BOX_TAG = card("s-box-tag · 箱子链接胶囊（📦 箱名；可点/不可点两态，跳转由宿主 navTo）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
    <span class="s-box-tag"><span class="s-box-tag-icon">📦</span><span class="s-box-tag-name">厨房杂物箱</span></span>
    <span class="s-box-tag s-box-tag--plain"><span class="s-box-tag-icon">📦</span><span class="s-box-tag-name">未装箱 · 纯展示</span></span>
  </div>
  <div style="max-width:120px;margin-top:8px;"><span class="s-box-tag" style="max-width:100%;"><span class="s-box-tag-icon">📦</span><span class="s-box-tag-name">超长箱名截断演示：厨房调料与餐具收纳箱</span></span></div>
  <div style="font-size:11px;color:var(--text-muted);margin-top:8px;">可点态（boxId 非空）catch:tap → triggerEvent('tap')，宿主节点 data-box-id/data-team-id 自取后 navTo，组件禁持路由；boxId 为空退化为 --plain 纯展示态（无按压反馈、onTap 短路）。箱名由页面经 utils/format derivePlaceDisplay 解析注入，组件不造兜底名副本；四态配色未定，本件不带 status。</div>""")

S_TEAM = card("s-team · 团队小胶囊（🏪 店名＋件数；默认／本店／零量 三档底色 × md|sm 尺寸档 × tappable 可点档）",
  f"""<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
    <span class="s-team"><span class="s-team-icon">🏪</span><span class="s-team-name">极光雾感店</span><span class="s-team-count">18</span></span>
    <span class="s-team s-team--own"><span class="s-team-icon">🏪</span><span class="s-team-name">本店</span><span class="s-team-count">7</span></span>
    <span class="s-team s-team--zero"><span class="s-team-icon">🏪</span><span class="s-team-name">城南店</span><span class="s-team-count">0</span></span>
  </div>
  <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px;">
    <span class="s-team s-team--sm"><span class="s-team-icon">🏪</span><span class="s-team-name">极光雾感店</span><span class="s-team-count">18</span></span>
    <span class="s-team s-team--sm s-team--zero"><span class="s-team-icon">🏪</span><span class="s-team-name">城北店</span><span class="s-team-count">0</span></span>
  </div>
  <div style="max-width:130px;margin-top:8px;"><span class="s-team" style="max-width:100%;"><span class="s-team-icon">🏪</span><span class="s-team-name">超长店名截断演示：示例中央大街旗舰店</span></span></div>
  <div style="font-size:11px;color:var(--text-muted);margin-top:8px;">店名由出参给（shop_matrix.cols[].shop_name 或 team_summaries[].shop_name），组件不发请求、不造兜底名副本；count 缺省＝不出数（0 照出，零量高亮由调用方按语义给 zero）；own 为真且 name 为空时文本落「本店」。tappable 为真才 catch:tap 上抛 tap，业务数据由宿主节点 data-* 自取后 navTo，组件禁持路由（铁律 3.4）；纯展示态不抢宿主行点击。覆盖面＝目录页店卡／全局分店速览／建议行的目标店；矩阵表列头不用本件（44rpx 塞不进 ≈20px 表头，还会挤歪列宽）。</div>""")

S_ITEM_CARD = card("s-item-card · 物品小卡片（贴边缩略图条带+名+规格/数量/店铺+可选第三行+箱胶囊+动作槽 · standard/compact · qtyInline 数量落位档 · boxInline 箱行落位档 · photoPreview 缩略图可点看大图档）",
  f"""<div style="display:flex;flex-direction:column;gap:10px;">
    <div class="s-item-card">
      <div class="s-item-thumb"><span class="s-item-thumb-empty">无图</span></div>
      <div class="s-item-info">
        <span class="s-item-name">氨基酸洗发水 500ml</span>
        <span class="s-item-meta">12 支 · 极光雾感店</span>
        <span class="s-item-desc">2026-09-24 入库 · 靠窗第二格</span>
        <span class="s-item-boxline"><span class="s-box-tag"><span class="s-box-tag-icon">📦</span><span class="s-box-tag-name">浴室用品箱</span></span></span>
      </div>
      <button class="s-button s-button-mini-s s-button-danger">移除</button>
    </div>
    <div class="s-item-card">
      <div class="s-item-thumb"><div style="width:100%;height:100%;background:var(--soft);"></div></div>
      <div class="s-item-info">
        <span class="s-item-name">超长物品名截断演示：海天零添加金标生抽酱油 1.9L 餐饮装</span>
        <span class="s-item-meta">2 桶</span>
      </div>
      <span style="font-size:11px;color:var(--text-muted);">›</span>
    </div>
    <div class="s-item-card">
      <div class="s-item-thumb"><span class="s-item-thumb-empty">无图</span></div>
      <div class="s-item-info">
        <span class="s-item-name s-item-name--inline-qty"><span class="s-item-name-text">qtyInline 档：超长物品名截断先吃名称，个数恒可见</span><span class="s-item-name-qty">2 桶</span></span>
        <span class="s-item-meta">货架第三层</span>
      </div>
      <span style="font-size:11px;color:var(--text-muted);">›</span>
    </div>
    <div class="s-item-card s-item-card--compact">
      <div class="s-item-thumb"><span class="s-item-thumb-empty">无图</span></div>
      <div class="s-item-info">
        <span class="s-item-name">compact 矮卡（装箱候选档）</span>
        <span class="s-item-meta">6 包 · 洗护</span>
        <span class="s-item-desc">备注 靠墙那摞</span>
      </div>
      <span class="s-check-mark">✓</span>
    </div>
    <div class="s-item-card s-item-card--box-inline">
      <div class="s-item-thumb"><span class="s-item-thumb-empty">无图</span></div>
      <div class="s-item-info">
        <span class="s-item-name s-item-name--inline-qty"><span class="s-item-name-text">boxInline 档：箱行提到第 2 行</span><span class="s-item-name-qty">2 桶</span></span>
        <span class="s-item-meta">仓库 · 货架第三层</span>
        <span class="s-item-desc">小叶 · 2026-09-28 10:24 · 靠墙那摞</span>
        <span class="s-item-boxline"><span class="s-box-tag"><span class="s-box-tag-icon">📦</span><span class="s-box-tag-name">后厨调料箱</span></span></span>
      </div>
      <span style="font-size:11px;color:var(--text-muted);">›</span>
    </div>
    <div class="s-item-card">
      <div class="s-item-thumb"><div style="width:100%;height:100%;background:var(--soft);"></div></div>
      <div class="s-item-info">
        <span class="s-item-name">photoPreview 档：点缩略图看大图（箱史「曾装过」行卡）</span>
        <span class="s-item-meta">未设用途 · 装箱 3</span>
        <span class="s-item-desc">装箱 09-20 10:00 · 出箱 09-25 14:30</span>
      </div>
      <span style="font-size:11px;color:var(--text-muted);">›</span>
    </div>
  </div>
  <div style="font-size:11px;color:var(--text-muted);margin-top:8px;">缩略图＝贴左/上/下的整高条带（绝对定位、与卡边框零边距，宽度单源 <code>--s-item-thumb-w</code>：standard 48px / compact 32px；卡面 overflow hidden 收圆角，无图占位同条带铺满）；信息列以左内距让位，上/下/右内距走卡内距（--sp-sm）。整卡 catch:tap → triggerEvent('tap')（宿主 data-* 自取）；右侧动作走 <code>slot=action</code>（宿主钮须 catchtap 防抢整卡点击）。photoPreview 档（2026-09-29 老板裁「乙·两面收口」，moving/detail 箱史「曾装过」首用）：true 且有图时条带挂 catch:tap 拦原生冒泡、只抛 <code>phototap</code>——宿主 bind:phototap 接 previewImages 看大图（图地址经宿主 data-url/data-urls 自取），点图不触发整卡 tap＝点图不跳页；缺省 false 时图区点击仍归整卡。metaLine 由 observer 以「 · 」拼接非空段（qtyInline 档数量段移出、只余 spec/teamName——个数尾随名称行、gap 取 --sp-xs 档、flex 恒可见，长名截断先吃名称；item/detail 分类钻取行卡＝「名称＋个数 / 位置 / 创建人·时间·备注」三段式首用）；desc 为可选第三行（空则不渲染，字号弱于 metaLine，承载备注/时间/各店分布）；boxInline 档把箱行提到名称行之后（第 2 行、元信息/第三行顺延——item/detail 三段式＝「名称＋个数 / 箱胶囊 / 位置＋创建人·时间·备注」，行序走 flex order 单源、wxml 不复制箱胶囊块）。</div>""")

S_COMMENT_LIST = card("s-comment-list · 审批流评论（作者行头像+姓名+时间同行/正文/图片九宫格 + 写评论入口）",
  f"""<div style="display:flex;flex-direction:column;gap:8px;">
    <div style="display:flex;flex-direction:column;gap:12px;">
      <div style="display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;align-items:center;gap:8px;font-size:10px;">
          <span style="width:14px;height:14px;border-radius:50%;background:var(--brand);flex:none;"></span>
          <b style="color:var(--ink);">店长 · 唐薇</b><span style="color:var(--muted);">3天前</span>
        </div>
        <div style="font-size:16px;color:var(--ink);line-height:1.55;">已同意该排班调整，注意当月半班占比。</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
          <div style="height:84px;border-radius:8px;background:var(--soft);"></div>
          <div style="height:84px;border-radius:8px;background:var(--soft);"></div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;align-items:center;gap:8px;font-size:10px;">
          <span style="width:14px;height:14px;border-radius:50%;background:var(--muted);flex:none;"></span>
          <b style="color:var(--ink);">店员 · 林可</b><span style="color:var(--muted);">2小时前</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
          <div style="height:84px;border-radius:8px;background:var(--soft);"></div>
        </div>
      </div>
    </div>
    <div style="margin-top:8px;padding:10px 12px;border-radius:12px;background:var(--soft);color:var(--text-muted);font-size:12px;">写评论…</div>
  </div>""")

# 〔 平台化删 follow 域〕原 S_FOLLOW_BAR demo 卡片块随组件整目录删除摘除
#   （见上方 COMPONENT_VAR 段的沿革注；canon `design.components.removed` 已登记 s-follow-bar）。

S_ACTIVITY_FEED = card("s-activity-feed · 列表卡内混合进展时间线（跟进/状态/核验/评论按时间混排，小一级字号）",
  f"""<div style="display:flex;flex-direction:column;gap:10px;">
    <div style="font-size:12px;color:var(--ink);">退货单 #A-2043 · 美的电磁炉</div>
    <div style="display:flex;flex-direction:column;gap:2px;margin-top:6px;">
      <div style="display:flex;align-items:baseline;gap:2px;min-width:0;">
        <span style="flex:none;font-size:9px;color:var(--text-muted);">核验</span>
        <span style="flex:1;min-width:0;font-size:10px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">科忠：核验不通过（少拍一张铭牌照片）</span>
        <span style="flex:none;font-size:9px;color:var(--text-muted);">5天前</span>
      </div>
      <div style="display:flex;align-items:baseline;gap:2px;min-width:0;">
        <span style="flex:none;font-size:9px;color:var(--text-muted);">状态</span>
        <span style="flex:1;min-width:0;font-size:10px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">林可：待处理 → 跟进中</span>
        <span style="flex:none;font-size:9px;color:var(--text-muted);">3天前</span>
      </div>
      <div style="display:flex;align-items:baseline;gap:2px;min-width:0;">
        <span style="flex:none;font-size:9px;color:var(--text-muted);">跟进</span>
        <span style="flex:1;min-width:0;font-size:10px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">李航：已联系售后专员，预计明日上门取件，现场需要断电留人</span>
        <span style="flex:none;font-size:9px;color:var(--text-muted);">昨天</span>
      </div>
      <div style="display:flex;align-items:baseline;gap:2px;min-width:0;">
        <span style="flex:none;font-size:9px;color:var(--text-muted);">评论</span>
        <span style="flex:1;min-width:0;font-size:10px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">唐薇：客户已到店，等厂家回寄单号</span>
        <span style="flex:none;font-size:9px;color:var(--text-muted);">2小时前</span>
      </div>
    </div>
  </div>
  <div style="margin-top:8px;font-size:11px;color:var(--text-muted);">纯展示件、不发网络请求：<code>items</code> 即列表接口出参的 <code>activity_feed</code>，条数上限 N 由服务端按 <code>system.list_activity_count</code> 裁完再下发，客户端不感知 N。四类 kind 与<b>关注通知事件口径同源</b>（跟进 / 状态流转 / 任务核验 / 评论），按时间<b>正序</b>混排成一条流（自上而下读作时间线；「最近 N 条」在服务端裁完翻回正序。老板 2026-09-18 口径：像 QQ 空间的评论列表）。<b>字号＝卡片正文小一级</b>（正文 --font-2xs、标签与时间 --font-mini，对照上方 12px 卡正文），<b>无分割线、空数组整块不渲染</b>。整块不打点击区——宿主卡是整卡跳详情，行内唯一可点是 <code>s-time</code>（其 catchtap 已收敛）。只挂列表页三张（任务含今日时间轴与常规列表两视图）；详情页走全量分轨，两层不互相替代。</div>""")

S_NAVBAR = card("s-navbar · 沉浸式导航栏（返回/标题/右侧操作）",
  f"""<div style="display:flex;align-items:center;gap:8px;border-bottom:0.5px solid var(--line);padding:0 4px 8px;">
    <span style="font-size:15px;color:var(--ink);">‹</span>
    <b style="font-size:15px;color:var(--ink);flex:1;text-align:center;">排班管理</b>
    <span style="font-size:12px;color:var(--brand);">保存</span>
  </div>""")

S_TEAM_PICKER = card("s-team-picker · 顶部店铺筛选条（下拉选店）",
  f"""<div style="display:inline-flex;align-items:center;gap:6px;border:0.5px solid var(--line);border-radius:14px;padding:4px 12px;font-size:12px;background:var(--bg);">
    <span style="color:var(--ink);">全部店铺</span><span style="color:var(--muted);">▾</span>
  </div>""")

S_USER = card("s-user · 小头像+姓名（列表行内）；size 三档：档位名 xs/sm/md/lg（rpx）／数字直传 rpx（\"22\"）／数字+px 后缀直传 px（\"10px\"，横屏 px 例外页专用）",
  f"""<div style="display:inline-flex;align-items:center;gap:6px;">
    <div style="width:18px;height:18px;border-radius:50%;background:var(--avatar-bg-0, var(--blue, #fdf1f2));display:inline-flex;align-items:center;justify-content:center;font-size:10px;color:var(--text);">冲</div>
    <span style="font-size:12px;color:var(--ink);">示例应用</span>
  </div>
  <div style="display:inline-flex;align-items:center;gap:4px;margin-left:20px;">
    <div style="width:14px;height:14px;border-radius:50%;background:var(--avatar-bg-1, var(--lavender, #fbe7e9));display:inline-flex;align-items:center;justify-content:center;font-size:7px;color:var(--text);">唐</div>
    <span style="font-size:10px;color:var(--ink);">唐薇</span>
  </div>
  <div style="font-size:11px;color:var(--muted);margin-top:8px;">左＝rpx 档（size=\"md\"）；右＝px 档（size=\"10px\"）——横屏页（attendance 两页）专用：rpx 在横屏按屏宽换算会放大约 2 倍，该两页纪律为 px-only</div>""")

S_MEMBER_PICKER = card("s-member-picker · 成员多选底部弹层（s-sheet 底座+checkbox 列表+已选 chips）",
  f"""<div style="border:0.5px solid var(--line);border-radius:14px;padding:8px 12px;background:var(--bg);max-width:300px;">
    <div style="display:flex;flex-wrap:wrap;gap:6px;padding-bottom:8px;border-bottom:0.5px solid var(--line);">
      <span style="display:inline-flex;align-items:center;gap:2px;background:var(--bg-soft);border-radius:999px;padding:2px 8px 2px 6px;font-size:11px;color:var(--ink);">示例应用 ✕</span>
      <span style="display:inline-flex;align-items:center;gap:2px;background:var(--bg-soft);border-radius:999px;padding:2px 8px 2px 6px;font-size:11px;color:var(--ink);">唐薇 ✕</span>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:0.5px solid var(--line);">
      <span style="font-size:12px;color:var(--ink);">李明</span>
      <div style="width:16px;height:16px;border-radius:50%;border:1.5px solid var(--brand);background:var(--brand);color:#fff;font-size:9px;display:flex;align-items:center;justify-content:center;">✓</div>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;">
      <span style="font-size:12px;color:var(--ink);">王芳</span>
      <div style="width:16px;height:16px;border-radius:50%;border:1.5px solid var(--line);"></div>
    </div>
  </div>""")

# 其 demo 卡（S_XPRJ_GOODS_PICKER／S_XPRJ_BILL_PICKER）同批撤除，不留悬空引用。
# 注：此处刻意不写组件 id 字面量——结构落点扫描（test_structural_governance）按字面命中判红，
#     沿革注里留 id 会把它当活引用。




S_APPROVAL = card("s-approval-card · 审批卡（typeName+serial+amount+reason+footer s-user 头像申请人/s-time 单据时间+状态徽标）",
  f"""<div style="display:flex;flex-direction:column;gap:10px;">
    <div class="s-approval-card">
      <div class="s-approval-head">
        <span class="s-approval-type">交通费（三轮）</span>
        <span class="s-approval-serial">#202608130363</span>
      </div>
      <div class="s-approval-amount">1,234.50</div>
      <div class="s-approval-reason">前往供应商仓库盘点，往返打车费。</div>
      <div class="s-approval-footer">
        <span class="s-avatar s-avatar-c0" style="width:32px;height:32px;font-size:12px;">王</span>
        <span class="s-approval-owner">王小敏</span>
        <span class="s-approval-time">08-15 14:32</span>
        <span class="s-tag s-tag-review">待审批</span>
      </div>
    </div>
    <div class="s-approval-card">
      <div class="s-approval-head">
        <span class="s-approval-type">请假申请</span>
        <span class="s-approval-serial">#202608140118</span>
      </div>
      <div class="s-approval-reason">家中事务，申请年假 3 天。</div>
      <div class="s-approval-footer">
        <span class="s-avatar s-avatar-c2" style="width:32px;height:32px;font-size:12px;">李</span>
        <span class="s-approval-owner">李建国</span>
        <span class="s-approval-time">08-14 09:10</span>
        <span class="s-tag s-tag-approved">已通过</span>
      </div>
    </div>
  </div>""")


S_DETAIL = card("s-detail-row · 键值对（bg-control 底 + radius-12）",
  f"""<div style="display:flex;flex-direction:column;gap:6px;">
    <div class="s-detail-row"><span class="s-detail-label">商品编号</span><span class="s-detail-value">P20260820001</span></div>
    <div class="s-detail-row"><span class="s-detail-label">库存</span><span class="s-detail-value">24 箱</span></div>
  </div>""")

S_AMOUNT = card("s-amount · 金额唯一件（tone gold|gain|loss|plain × size sm|md|lg · 空值落「—」）",
  f"""<div style="display:flex;flex-direction:column;gap:6px;">
    <div><span class="s-amount s-amount--gold s-amount--lg">¥1,280.00</span><span style="font-size:10px;color:var(--muted);margin-left:8px;">gold · lg（详情主金额位）</span></div>
    <div><span class="s-amount s-amount--gain s-amount--md">¥86.50</span><span style="font-size:10px;color:var(--muted);margin-left:8px;">gain · md（缺省）</span></div>
    <div><span class="s-amount s-amount--loss s-amount--sm">-¥20.00</span><span style="font-size:10px;color:var(--muted);margin-left:8px;">loss · sm（列表次级位）</span></div>
    <div><span class="s-amount s-amount--plain s-amount--md">—</span><span style="font-size:10px;color:var(--muted);margin-left:8px;">plain · 空值「—」禁假 0</span></div>
  </div>""")

S_INFO_LIST = card("s-info-list · 详情信息表（单网格 · 标签列 128rpx · 发丝线 · kind text|link|amount|user）",
  f"""<div style="display:grid;grid-template-columns:128px minmax(0,1fr);column-gap:8px;row-gap:0;font-size:12px;">
    <div style="padding:6px 0;color:var(--text-secondary);font-weight:500;">单号</div>
    <div style="padding:6px 0;color:var(--text);font-weight:600;border-bottom:.5px solid var(--border);">XS20261006001</div>
    <div style="padding:6px 0;color:var(--text-secondary);font-weight:500;">客户</div>
    <div style="padding:6px 0;display:flex;align-items:center;gap:6px;color:var(--brand-ink);font-weight:600;border-bottom:.5px solid var(--border);">样板客户<span style="font-weight:600;">›</span></div>
    <div style="padding:6px 0;color:var(--text-secondary);font-weight:500;">实付</div>
    <div style="padding:6px 0;"><span class="s-amount s-amount--gold s-amount--md">¥1,280.00</span></div>
  </div>""")

S_QUICK = card("s-quick-grid · 快捷宫格（圆图标 46px）",
  f"""<div class="s-quick-grid">
    <div class="s-quick-item"><span class="s-quick-ic" style="background:var(--brand-weak);color:var(--brand-ink);">采</span><span style="font-size:10px;color:var(--muted);">采购</span></div>
    <div class="s-quick-item"><span class="s-quick-ic" style="background:var(--signal-weak);color:var(--signal-ink);">盘</span><span style="font-size:10px;color:var(--muted);">盘点</span></div>
    <div class="s-quick-item"><span class="s-quick-ic" style="background:var(--done-bg);color:var(--done-fg);">排</span><span style="font-size:10px;color:var(--muted);">排班</span></div>
    <div class="s-quick-item"><span class="s-quick-ic" style="background:var(--soft);color:var(--text-secondary);">记</span><span style="font-size:10px;color:var(--muted);">记账</span></div>
  </div>""")

S_PAGE_INTRO = card("s-page-intro · 页面简介头（大标题+描述+径向光晕）",
  f"""<div class="s-page-intro" style="background:radial-gradient(circle at 95% 0%, var(--intro-glow, rgba(239,51,64,.10)), transparent 24%), var(--bg-card);">
    <div class="s-page-intro-title">我的团队</div>
    <div class="s-page-intro-desc">管理团队信息、营业时间与员工</div>
  </div>""")

S_RULE = card("s-rule-note · bg-surface 底 + 0.5px 描边",
  f"""<div class="s-rule-note"><span style="width:20px;height:20px;border-radius:50%;background:var(--brand);color:var(--white);display:flex;align-items:center;justify-content:center;font-size:11px;">i</span>损耗率超 5% 需店长审批</div>""")


S_COLLAPSE = card("s-collapse · 单项折叠（trigger+content · 展开态才显示）",
  f"""<div class="s-collapse">
    <div class="s-collapse-trigger"><span>营业信息</span><span class="s-collapse-arrow">−</span></div>
    <div class="s-collapse-content">周一至周日 08:00-22:00</div>
  </div>
  <div class="s-collapse" style="margin-top:8px;">
    <div class="s-collapse-trigger"><span>员工信息</span><span class="s-collapse-arrow">＋</span></div>
  </div>""")

S_SWIPER = card("s-swiper · 容器 soft 底 + slide 白卡 + 指示点",
  f"""<div class="s-swiper">
    <div class="s-swiper-slide">
      <div class="s-swiper-kicker">本周热卖 · 牛奶补货周</div>
      <div class="s-swiper-title">鲜奶 2 件起订 · 冷藏直送</div>
      <div class="s-swiper-cta">去盘点 ›</div>
    </div>
    <div class="s-swiper-dots"><span class="s-swiper-dot s-swiper-dot-active"></span><span class="s-swiper-dot"></span><span class="s-swiper-dot"></span></div>
  </div>""")

S_PICKER = card("s-picker · t-picker 封装（visible/title/options/keys + 触发按钮 · 对齐 pages/demo）",
  f"""<div style="display:flex;flex-direction:column;gap:8px;">
    <div class="s-picker-box"><span>成都 · 广汉店</span><span style="color:var(--text-muted);">⌄</span></div>
    <div class="s-picker-box"><span style="color:var(--text-muted);">请选择日期</span><span style="color:var(--text-muted);">⌄</span></div>
    <div style="display:flex;gap:8px;">
      <button class="s-button s-button-ghost">打开选择器</button>
      <span style="font-size:11px;color:var(--text-muted);align-self:center;">已选：广汉店</span>
    </div>
  </div>""")

S_UPLOAD = card("s-upload · t-upload 封装（mediaType image+video · maxCount 3 · addContent ＋ 添加文件 · 对齐 pages/demo）",
  f"""<div style="display:flex;flex-direction:column;gap:8px;">
    <div class="s-upload-grid">
      <div class="s-upload-tile" style="background:var(--brand);color:var(--white);">图</div>
      <div class="s-upload-tile" style="border:0.5px dashed var(--line);background:var(--bg-card);">＋</div>
      <div class="s-upload-tile" style="border:0.5px dashed var(--line);background:var(--bg-card);">＋</div>
    </div>
    <span style="font-size:11px;color:var(--text-muted);">＋ 添加文件（mediaType=image+video · maxCount 3）</span>
  </div>""")

S_TIME = card("s-time · 时间展示（format YYYY.MM.DD HH:mm · toggle）",
  f"""<div style="display:flex;flex-direction:column;gap:4px;">
    <span class="s-time-display">14:25</span>
    <span class="s-time-sub">2026.08.20 周四</span>
  </div>""")

S_WEEK = card("s-week-calendar · week-strip 周条（当前日实心）",
  f"""<div class="week-strip">
    <div class="week-day"><span class="week-dow">四</span><span class="week-num">20</span></div>
    <div class="week-day week-day-current"><span class="week-dow">五</span><span class="week-num">21</span></div>
    <div class="week-day"><span class="week-dow">六</span><span class="week-num">22</span></div>
    <div class="week-day"><span class="week-dow">日</span><span class="week-num">23</span></div>
    <div class="week-day"><span class="week-dow">一</span><span class="week-num">24</span></div>
  </div>""")

S_QR = card("s-qr-box · 二维码（value 即客户端渲染真实二维码 TDesign qrcode · src 仅图片覆盖 · 对齐 pages/demo）",
  f"""<div style="display:flex;align-items:center;gap:14px;">
    <div style="width:100px;height:100px;background:var(--white);border-radius:8px;box-shadow:inset 0 0 0 0.5px var(--line), var(--shadow-2);padding:6px;display:grid;grid-template-columns:repeat(4,1fr);gap:2px;">
      <div style="background:var(--ink);"></div><div style="background:var(--ink);"></div><div style="background:var(--ink);"></div><div style="background:transparent;"></div>
      <div style="background:transparent;"></div><div style="background:var(--ink);"></div><div style="background:var(--ink);"></div><div style="background:var(--ink);"></div>
      <div style="background:var(--ink);"></div><div style="background:transparent;"></div><div style="background:var(--ink);"></div><div style="background:transparent;"></div>
      <div style="background:transparent;"></div><div style="background:var(--ink);"></div><div style="background:transparent;"></div><div style="background:var(--ink);"></div>
    </div>
    <div style="font-size:11px;color:var(--text-muted);">传入 value 即客户端渲染<br>真实二维码 · src 仅作覆盖</div>
  </div>""")

S_WATERMARK = card("s-watermark · 身份水印（固定全屏 · -30deg 斜排平铺「姓名 手机号」· 不挡交互）",
  f"""<div style="position:relative;height:132px;border-radius:8px;overflow:hidden;background:var(--paper);box-shadow:inset 0 0 0 0.5px var(--line);">
    <div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) rotate(-30deg);opacity:.08;display:flex;flex-direction:column;gap:16px;color:var(--ink);font-size:12px;line-height:1;white-space:nowrap;">
      <div style="display:flex;gap:30px;"><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span></div>
      <div style="display:flex;gap:30px;margin-left:-46px;"><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span></div>
      <div style="display:flex;gap:30px;"><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span></div>
      <div style="display:flex;gap:30px;margin-left:-46px;"><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span></div>
      <div style="display:flex;gap:30px;"><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span><span>张三 13812345678</span></div>
    </div>
  </div>
  <div style="font-size:11px;color:var(--text-muted);margin-top:8px;">数据源 = 登录态 display_name/nickname + phone（手机号为空只显姓名）· 奇偶行错开半格 · 文字色取 --ink、透明度 8% 落容器 → 全部主题自动适配 · <b>unit="px"</b> 档供横屏 px-only 页（matrix/report_landscape）：尺寸全 rpx 在横屏按屏宽换算放大约 2.25 倍，px 档取竖屏物理 px（rpx ÷ 2）</div>""")

S_MD_VIEW = card("s-md-view · Markdown 正文渲染（server 预解析两层节点树 · 块级×行内 runs · 零递归）",
  f"""<div style="border:0.5px solid var(--line);border-radius:8px;padding:12px;background:var(--white);">
    <div style="font-size:15px;font-weight:700;color:var(--text);margin-bottom:8px;">员工手册</div>
    <div style="font-size:12px;color:var(--text-secondary);line-height:1.7;margin-bottom:6px;">欢迎加入大家庭，成为<b style="color:var(--text);">示例应用</b>的一员。</div>
    <div style="font-size:13px;font-weight:600;color:var(--text);margin:8px 0 4px;">考勤</div>
    <div style="border-left:3px solid var(--line);padding-left:8px;font-size:12px;color:var(--text-muted);margin-bottom:6px;">迟到超过 10 分钟记迟到一次。</div>
    <div style="border:0.5px solid var(--line);border-radius:4px;font-size:11px;color:var(--text);overflow:hidden;">
      <div style="display:flex;background:var(--bg-control);padding:4px 8px;gap:12px;"><span>班次</span><span>时间</span></div>
      <div style="display:flex;padding:4px 8px;gap:12px;"><span>早班</span><span>09:00-15:00</span></div>
    </div>
  </div>
  <div style="font-size:11px;color:var(--text-muted);margin-top:8px;">数据源 = 服务端 markdown 解析的两层受限节点树（仅白名单节点出参）· 图片仅 /uploads/ 前缀 · 点图 previewImages</div>""")

S_EMPTY = card("s-empty · 空态（title/desc · 对齐 pages/demo）",
  f"""<div class="s-empty"><div class="s-empty-icon"></div><div class="s-empty-title">暂无数据</div><div class="s-empty-desc">试试调整筛选条件</div></div>""")

# ---------- 5. 页面组装 ----------
# 无「demo 分区」独立概念）。根除「改了组件 demo 没变」双源漂移：组件增删/改分类自动反映。
CATEGORIES, COMP_LIST = load_canon_categories()

# fail-closed：canon 登记的组件必须有对应 S_* 卡片（调试件 s-debug-badge 无 demo 卡片，豁免）。
for cid in COMP_LIST:
    if cid == "s-debug-badge":
        continue
    assert cid in _COMP_CARD_VAR, f"FATAL: canon 组件 {cid!r} 缺少 demo 卡片常量映射（_COMP_CARD_VAR）"

def _chunk(seq, n=4):
    return [seq[i:i + n] for i in range(0, len(seq), n)]

def _cards_of(ids):
    out = []
    for ch in _chunk(ids, 4):
        out.append(row(*[globals()[_COMP_CARD_VAR[c]] for c in ch]))
    return tuple(out)

groups = [
    ("设计基础 · 序章（Token · 非组件，一切组件的底色）", row(S_TOKENS_ENV, S_TOKENS_TEXT, S_TOKENS_BRAND, S_TOKENS_SEMANTIC, S_TOKENS_ROTATE), row(S_FONT_SCALE, S_FONT_WEIGHT, S_SPACING), row(S_RADIUS, S_SHADOW, S_CARD)),
]
for cat_name, ids in CATEGORIES.items():
    if cat_name == "调试件":
        continue  # 调试红标不进 demo 页
    title = f"{cat_name}（canon 原生分类 · 业务组件单独成类）" if cat_name == "业务件" else f"{cat_name}（canon 原生分类）"
    groups.append((title, *_cards_of(ids)))

themes_js = json.dumps({n: {"name": THEMES_META.get(n, (n, "", [], "#FFFFFF"))[0],
                            "desc": THEMES_META.get(n, (n, "", [], "#FFFFFF"))[1],
                            "swatches": THEMES_META.get(n, (n, "", [], "#FFFFFF"))[2],
                            "navBg": THEMES_META.get(n, (n, "", [], "#FFFFFF"))[3]} for n in themes if n not in DISABLED_THEMES}, ensure_ascii=False)
groups_js = json.dumps([{"title": t, "rec": r, "ids": ids} for t, r, ids in THEME_GROUPS], ensure_ascii=False)

# 组件导航数据（toc 锚点 + 分类横幅），与 groups 同序：序章 + 各分类。
SECTION_META = [("设计基础 · 序章", "base", "Token · 非组件 · 一切组件的底色")]
CAT_BANNERS = [("设计基础 · 序章", "Token · 非组件，一切组件的底色", "components")]
TOC_COMPONENTS = {"base": ["色彩系统", "字体排版", "间距栅格", "圆角", "阴影", "卡片模式"]}
for cat_name, ids in CATEGORIES.items():
    if cat_name == "调试件":
        SECTION_META.append((f"{cat_name}（不进 demo 页）", _CAT_ANCHOR[cat_name], "调试红标 · 仅调试渲染"))
        CAT_BANNERS.append((cat_name, "调试红标 · 普通用户不可见", "debug"))
        TOC_COMPONENTS[_CAT_ANCHOR[cat_name]] = []
        continue
    view = "business" if cat_name == "业务件" else "components"
    sid = _CAT_ANCHOR[cat_name]
    capsule = " · ".join(ids)
    SECTION_META.append((cat_name, sid, capsule))
    CAT_BANNERS.append((cat_name, " · ".join(_COMP_CARD_VAR.get(c, c) for c in ids), view))
    TOC_COMPONENTS[sid] = list(ids)

sections = []
for i, grp in enumerate(groups):
    title = grp[0]
    sid = SECTION_META[i][1]
    capsule = SECTION_META[i][2]
    cb_title, cb_sub, cb_view = CAT_BANNERS[i]
    sec = [f'<div class="cat-banner" data-view="{cb_view}">{cb_title}<small>{cb_sub}</small></div>',
           f'<section id="{sid}" class="demo-section{" token-fixed" if sid == "base" else ""}" data-view="{cb_view}"><h2 class="demo-section-title">{title}<span class="section-capsule">{capsule}</span></h2>']
    sec.extend(grp[1:])
    sec.append("</section>")
    sections.append("\n".join(sec))

toc_items = []
for title, sid, capsule in SECTION_META:
    short = title.split("（")[0]
    toc_items.append(f'<li class="toc-cat">{short}</li>')
    for comp in TOC_COMPONENTS.get(sid, []):
        toc_items.append(f'<li><a href="#{comp}">{comp}</a></li>')
toc_html = "".join(toc_items)

FRAME_CSS = """/* ===== 页面框架（五栏：主题切换/主题详情/手机预览/组件库/组件导航toc） ===== */
* { box-sizing: border-box; margin: 0; padding: 0; }
html { scroll-behavior: smooth; }
body { font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif; background: var(--bg-page); color: var(--ink); line-height: 1.6; -webkit-font-smoothing: antialiased; }
.layout { display: grid; grid-template-columns: 500px 387px minmax(0, 1fr) 150px; height: 100vh; overflow: hidden; }
.left-rail { display: flex; flex-direction: column; overflow-y: auto; background: var(--bg-card); border-right: 0.5px solid var(--line); }
.theme-rail { overflow-y: auto; padding: 14px 12px 10px; }
.scheme-detail { overflow-y: visible; padding: 6px 12px 40px; border-top: 0.5px solid var(--line); }
.phone-preview { overflow-y: auto; background: var(--bg-card); border-right: 0.5px solid var(--line); padding: 0; }
.toc { overflow-y: auto; background: var(--bg-card); border-right: 0.5px solid var(--line); padding: 14px 12px 40px; }
.main { overflow-y: auto; padding: 20px 20px 60px; min-width: 0; }
/* ===== ① 主题切换栏 ===== */
.theme-panel-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 10px; }
.theme-panel-title { font-weight: 700; font-size: 14px; color: var(--ink); }
.theme-current { font-size: 11px; color: var(--text-muted); }
.theme-list { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; align-content: start; }
.theme-group-title { grid-column: 1 / -1; font-size: 10.5px; font-weight: 700; color: var(--text-muted); letter-spacing: 0.04em; margin: 12px 0 2px; text-transform: uppercase; }
.theme-group-title:first-child { margin-top: 0; }
.theme-item { border: 1.5px solid var(--line); border-radius: 10px; padding: 8px 10px; cursor: pointer; transition: all var(--dur-fast); background: var(--bg-card); }
.theme-item:hover { border-color: var(--brand); }
.theme-item.active { border-color: var(--brand); box-shadow: 0 0 0 1.5px var(--brand-weak); }
.theme-mini { position: relative; display: flex; flex-direction: column; height: 84px; border-radius: 9px; overflow: hidden; border: 0.5px solid rgba(127,127,127,0.28); box-shadow: 0 2px 7px rgba(30,30,30,0.12); background: #fff; transition: transform 0.18s ease; }
.theme-item:hover .theme-mini { transform: scale(1.018); }
.t-nav { display: flex; align-items: center; height: 21px; flex-shrink: 0; padding: 0 8px; background: var(--nav-bg, var(--brand, #fff)); gap: 4px; }
.t-nav .t-title { width: 26px; height: 4px; border-radius: 2px; background: var(--nav-fg, #fff); opacity: 0.92; }
.t-nav .t-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--nav-sub, var(--nav-fg, #fff)); margin-left: auto; opacity: 0.8; }
.t-nav .t-dot2 { width: 5px; height: 5px; border-radius: 50%; background: var(--nav-sub, var(--nav-fg, #fff)); opacity: 0.55; }
.t-page { flex: 1; background: var(--bg-page, #fff); padding: 5px; display: flex; }
.t-card { flex: 1; background: var(--bg-card, #fff); border-radius: 5px; padding: 4px 5px; display: flex; flex-direction: column; gap: 3px; box-shadow: 0 1px 3px rgba(0,0,0,0.07); }
.t-row1 { display: flex; align-items: center; gap: 4px; }
.t-row1 i { width: 34px; height: 4px; border-radius: 2px; background: var(--ink, #111); }
.t-row1 .t-badge { width: 9px; height: 9px; border-radius: 50%; background: var(--brand, #EF3340); margin-left: auto; }
.t-row2 { display: flex; gap: 3px; }
.t-row2 i { height: 3px; border-radius: 1.5px; }
.t-row2 i:nth-child(1) { width: 82%; background: var(--muted, #888); opacity: 0.7; }
.t-row2 i:nth-child(2) { width: 55%; background: var(--line, #ddd); }
.t-cats { display: flex; gap: 4px; }
.t-cats i { width: 7px; height: 7px; border-radius: 50%; }
.t-cats i:nth-child(1) { background: var(--blue, #E4EAED); }
.t-cats i:nth-child(2) { background: var(--lavender, #EBE9ED); }
.t-cats i:nth-child(3) { background: var(--mint, #E5EBE7); }
.t-cats i:nth-child(4) { background: var(--rose, var(--mint, #EEE4E6)); }
.t-cta { align-self: flex-start; width: 46%; height: 9px; border-radius: 4px; background: var(--brand, #EF3340); margin-top: 1px; }
.theme-item .live-tag { position: absolute; top: 3px; right: 3px; z-index: 2; font-size: 7.5px; line-height: 1; font-weight: 700; letter-spacing: 0.06em; color: #fff; background: var(--brand, #EF3340); border-radius: 3px; padding: 2px 3.5px; }
.theme-item-name { font-size: 12px; font-weight: 700; color: var(--ink); margin-top: 6px; display: flex; align-items: center; gap: 4px; }
.rec-badge { display: inline-block; font-size: 9px; font-weight: 700; line-height: 1; color: #fff; background: var(--brand); border-radius: 5px; padding: 2.5px 5px; letter-spacing: 0.02em; flex-shrink: 0; }
.theme-item-desc { font-size: 10px; color: var(--text-muted); line-height: 1.45; margin-top: 2px; }
.theme-divider { border-top: 0.5px solid var(--line); margin: 14px 0 4px; }
/* ===== ② 主题详情栏 ===== */
.scheme-brief { background: var(--bg-card); border-radius: var(--radius); padding: 14px 16px; box-shadow: var(--shadow-2); font-size: 12px; color: var(--text-secondary); line-height: 1.7; margin-bottom: 10px; }
.scheme-brief b { color: var(--ink); }
.scheme-brief .stats { display: flex; gap: 10px; margin: 8px 0; flex-wrap: wrap; }
.scheme-brief .stat { background: var(--soft); border-radius: 8px; padding: 6px 10px; }
.scheme-brief .stat b { display: block; font-size: 13px; }
.scheme-brief .stat span { font-size: 10px; color: var(--text-muted); }
.scheme-brief ul { margin: 6px 0 0 16px; }
.scheme-brief li { font-size: 11.5px; margin-top: 3px; }
.scheme-brief .swatch-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.scheme-brief .swatch { width: 56px; }
.scheme-brief .swatch i { display: block; height: 36px; border-radius: 8px; box-shadow: inset 0 0 0 0.5px rgba(0,0,0,0.08); }
.scheme-brief .swatch b { display: block; font-size: 9px; font-weight: 550; color: var(--text-muted); margin-top: 4px; line-height: 1.35; word-break: break-all; }
/* ===== ③ 手机预览栏 ===== */
.phone-preview .phone-frame { width: 100%; }
.phone-frame { background: var(--bg-page); border-radius: 24px; overflow: hidden; box-shadow: 0 12px 40px rgba(20,25,28,.25); height: 1300px; display: flex; flex-direction: column; } /* 2026-08-20：去 6px 黑边框（布局挤），高度 740→1300 展示更多内容 */
.phone-statusbar { display: flex; justify-content: space-between; padding: 12px 22px 4px; font-size: 11px; font-weight: 600; color: var(--nav-fg); background: var(--nav-bg); }
.phone-topbar { display: flex; align-items: center; justify-content: space-between; padding: 6px 18px 14px; background: var(--nav-bg); }
.phone-topbar h1 { font-size: 18px; font-weight: 650; color: var(--nav-fg); }
.phone-top-round { width: 32px; height: 32px; border-radius: 50%; background: var(--top-round); color: var(--nav-fg); display: grid; place-items: center; font-size: 15px; }
.phone-content { padding: 14px; flex: 1; overflow-y: auto; }
.phone-kicker { font-size: 10px; font-weight: 700; letter-spacing: 0.12em; color: var(--brand-ink, var(--brand)); }
.phone-intro { padding: 24px 20px; border-radius: 24px; background: radial-gradient(circle at 95% 0%, var(--intro-glow), transparent 50%), var(--bg-card); box-shadow: var(--shadow-2); }
.phone-intro h2 { font-size: 26px; font-weight: 680; letter-spacing: -0.01em; margin-top: 6px; color: var(--ink); }
.phone-intro p { font-size: 12px; color: var(--muted); margin-top: 8px; line-height: 1.7; }
.phone-carousel { margin-top: 14px; padding: 20px; border-radius: 24px; background: linear-gradient(135deg, var(--brand), var(--brand-strong)); color: #fff; box-shadow: var(--shadow-3); }
.phone-carousel .phone-kicker { color: rgba(255, 255, 255, 0.85); }
.phone-carousel h2 { font-size: 20px; font-weight: 680; margin-top: 4px; }
.phone-carousel .cta { display: inline-block; margin-top: 10px; font-size: 12px; font-weight: 600; color: #fff; border-bottom: 0.5px solid rgba(255, 255, 255, 0.5); }
.phone-dots { display: flex; gap: 6px; margin-top: 12px; }
.phone-dots i { width: 7px; height: 7px; border-radius: 999px; background: rgba(255, 255, 255, 0.4); }
.phone-dots i.active { width: 18px; background: var(--dot-active, var(--white)); }
.phone-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; margin-top: 14px; }
.phone-metric { min-height: 92px; padding: 16px; border-radius: 17px; }
.phone-metric:nth-child(1) { background: var(--blue); }
.phone-metric:nth-child(2) { background: var(--lavender); }
.phone-metric:nth-child(3) { background: var(--mint); }
.phone-metric:nth-child(4) { background: var(--butter); }
.phone-metric span { font-size: 11px; font-weight: 550; color: var(--brand-ink, var(--text-secondary)); }
.phone-metric strong { display: block; font-size: 24px; font-weight: 650; margin-top: 6px; color: var(--ink); }
.phone-metric em { font-style: normal; font-size: 11px; color: var(--text-muted); }
.phone-section { margin-top: 14px; padding: 20px 17px; border-radius: 24px; background: var(--bg-card); box-shadow: var(--shadow-2); }
.phone-section-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 16px; }
.phone-section-head h3 { font-size: 21px; font-weight: 650; color: var(--ink); }
.phone-section-head small { font-size: 12px; font-weight: 550; color: var(--brand-ink, var(--text-secondary)); }
.phone-todo { display: grid; grid-template-columns: 44px minmax(0, 1fr) 18px; gap: 12px; align-items: center; min-height: 72px; padding: 9px 10px; border-radius: 15px; background: var(--row-bg); margin-bottom: 8px; }
.phone-todo-icon { position: relative; width: 40px; height: 40px; border-radius: 50%; background: var(--blue); display: grid; place-items: center; font-size: 16px; color: var(--ink); }
.phone-todo:nth-of-type(2) .phone-todo-icon { background: var(--mint); }
.phone-unread { position: absolute; top: -7px; right: -9px; min-width: 19px; height: 19px; padding: 0 5px; border-radius: 999px; background: var(--unread, var(--brand)); color: #fff; font-size: 10px; font-weight: 700; display: grid; place-items: center; border: 2px solid #fff; }
.phone-todo strong { display: block; font-size: 14px; font-weight: 650; color: var(--ink); }
.phone-todo .sub { font-size: 11px; color: var(--muted); margin-top: 3px; }
.phone-todo .arrow { color: var(--text-muted); font-size: 14px; }
.phone-tags { display: flex; gap: 8px; margin-top: 4px; }
.phone-btn-row { display: flex; gap: 9px; margin-top: 14px; }
.phone-btn { min-height: 38px; padding: 0 16px; border-radius: 999px; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; }
.phone-btn.red { background: var(--brand); color: var(--white); box-shadow: var(--shadow-3); }
.phone-btn.line { background: var(--white); box-shadow: inset 0 0 0 0.5px var(--brand-ink, var(--line)); color: var(--brand-ink, var(--text)); }
.phone-progress { margin-top: 16px; }
.phone-progress .lbl { display: flex; justify-content: space-between; font-size: 11px; color: var(--muted); margin-bottom: 6px; }
.phone-progress .track { height: 8px; border-radius: 999px; background: var(--soft); overflow: hidden; }
.phone-progress .fill { display: block; height: 100%; width: 64%; border-radius: inherit; background: linear-gradient(90deg, var(--ink), var(--progress-end, var(--brand-strong))); }
.phone-dark { margin-top: 14px; padding: 20px 17px; border-radius: 24px; background: radial-gradient(circle at 95% 0%, var(--dark-glow), transparent 50%), var(--ink); color: #fff; box-shadow: var(--shadow-4); }
.phone-dark .phone-section-head h3 { color: #fff; }
.phone-dark .phone-section-head small { color: rgba(255, 255, 255, 0.6); }
.phone-dark .big { font-size: 26px; font-weight: 680; }
.phone-dark .sub { font-size: 11px; color: rgba(255, 255, 255, 0.62); margin-top: 4px; }
.phone-chip { display: inline-block; margin-top: 12px; padding: 7px 10px; border-radius: 999px; background: rgba(255, 194, 198, 0.18); color: var(--brand-on-dark, #FFC2C6); font-size: 11px; }
.phone-tabbar { display: flex; flex-shrink: 0; margin-top: 14px; padding: 8px 14px 14px; background: var(--bg-card); border-radius: 0 0 26px 26px; box-shadow: var(--shadow-up); }
.phone-tab { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 3px; color: var(--text-muted); font-size: 11px; font-weight: 500; }
.phone-tab.active { color: var(--td-tab-bar-item-active-color, var(--chrome, var(--ink))); font-weight: 600; } /* 2026-08-20 修复：跟随主题 tab 激活色（如 signal-ink 黑 / warm-white 红 / 深色主题提亮色），不再固定 --chrome */
.phone-tab svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
/* data-scheme 4 套方案局部换肤（旧版原样） */
.phone-preview .phone-frame[data-scheme="1"] { --ink: #331A1E; --muted: #6B7280; --line: rgba(255,255,255,0.20); --paper: #EF3340; --soft: #FFFFFF; --blue: #FDF1F2; --lavender: #FBE7E9; --mint: #F6E0E2; --butter: #F3D6D9; --white: #FFFFFF; --row-bg: #FFFFFF; --bg-card: var(--white); --nav-bg: #EF3340; --nav-fg: #FFFFFF; --nav-sub: rgba(255,255,255,0.85); --nav-line: #FFFFFF; --dot-active: #FFFFFF; --top-round: #C92B36; --unread: #FFFFFF; --intro-glow: rgba(255,255,255,0.16); --dark-glow: rgba(239,51,64,0.55); --progress-end: #B16671; --brand: #EF3340; --brand-strong: #C92B36; --brand-ink: #A7242D; --brand-on-dark: #FFC2C6; }
.phone-preview .phone-frame[data-scheme="2"] { --ink: #331A1E; --muted: #595A5C; --line: #F3D6D9; --paper: #FDF1F2; --soft: #FFFFFF; --blue: #FDF1F2; --lavender: #FBE7E9; --mint: #F6E0E2; --butter: #F3D6D9; --white: #FFFFFF; --row-bg: #FFFFFF; --bg-card: var(--white); --nav-bg: #EF3340; --nav-fg: #FFFFFF; --nav-sub: rgba(255,255,255,0.85); --nav-line: #EF3340; --dot-active: #EF3340; --top-round: #FBE7E9; --unread: #EF3340; --intro-glow: rgba(239,51,64,0.10); --dark-glow: rgba(239,51,64,0.50); --progress-end: #B16671; --brand: #EF3340; --brand-strong: #C92B36; --brand-ink: #A7242D; --brand-on-dark: #FFC2C6; }
.phone-preview .phone-frame[data-scheme="3"] { --ink: #3A241C; --muted: #595A5C; --line: #F0E3D8; --paper: #FDF9F4; --soft: #FFFFFF; --blue: #FDF1F2; --lavender: #FBE7E9; --mint: #F6E0E2; --butter: #F3D6D9; --white: #FFFFFF; --row-bg: #FFFFFF; --bg-card: var(--white); --nav-bg: #FDF9F4; --nav-fg: #C92B36; --nav-sub: #8A6A4F; --nav-line: #EF3340; --dot-active: #EF3340; --top-round: #F0E3D8; --unread: #EF3340; --intro-glow: rgba(232,150,60,0.12); --dark-glow: rgba(239,51,64,0.50); --progress-end: #B16671; --brand: #EF3340; --brand-strong: #C92B36; --brand-ink: #A7242D; --brand-on-dark: #FFC2C6; }
.phone-preview .phone-frame[data-scheme="4"] { --ink: #331A1E; --muted: #6B7280; --line: rgba(255,255,255,0.20); --paper: #8E1225; --soft: #FFFFFF; --blue: #FDF1F2; --lavender: #FBE7E9; --mint: #F6E0E2; --butter: #F3D6D9; --white: #FFFFFF; --row-bg: #FFFFFF; --bg-card: var(--white); --nav-bg: #8E1225; --nav-fg: #FFC2C6; --nav-sub: #FADDE0; --nav-line: #FFC2C6; --dot-active: #FFC2C6; --top-round: #A7242D; --unread: #FFC2C6; --intro-glow: rgba(255,194,198,0.22); --dark-glow: rgba(255,194,198,0.16); --progress-end: #FFC2C6; --brand: #EF3340; --brand-strong: #C92B36; --brand-ink: #A7242D; --brand-on-dark: #FFC2C6; }
/* ===== ④ 组件库主区（旧版结构：view-tabs + cat-banner + section + subsection + 组件直接铺页面背景） ===== */
.view-tabs { display: flex; gap: 6px; margin-bottom: 24px; padding: 4px; background: var(--soft); border-radius: 999px; }
.view-tab { flex: 1; padding: 9px 0; text-align: center; cursor: pointer; font-size: 14px; color: var(--text-secondary); border: none; background: transparent; border-radius: 999px; transition: all .16s ease; font-family: inherit; }
.view-tab-active { background: var(--bg-card); color: var(--brand-ink); font-weight: 600; box-shadow: 0 2px 8px rgba(20,28,34,.10); }
.cat-banner { margin: 40px auto 14px; max-width: 1480px; font-size: 15px; font-weight: 700; color: #fff; background: var(--ink); border-radius: 10px; padding: 10px 16px; display: flex; justify-content: center; align-items: baseline; gap: 12px; text-align: center; }
.cat-banner small { font-size: 12px; font-weight: 400; color: var(--warn); }
.demo-section { margin-bottom: 32px; }
.demo-section-title { font-size: 22px; font-weight: 700; margin-bottom: 16px; padding-bottom: 8px; border-bottom: 2px solid var(--line); color: var(--ink); }
.section-capsule { display: inline-block; margin-left: 10px; padding: 1px 8px; border-radius: var(--radius-pill); border: 0.5px solid var(--danger); background: var(--danger-weak); color: var(--danger); font-size: 11px; font-weight: 500; vertical-align: 3px; font-family: var(--font-mono, monospace); }
.subsection { display: flex; flex-direction: column; min-width: 0; margin-bottom: 24px; }
.subsection.s-card-full { grid-column: 1 / -1; }
.subsection-title { font-size: 13px; font-weight: 700; color: var(--text-secondary); margin-bottom: 10px; letter-spacing: 0.02em; }
.sub-pill { display: inline-block; font-size: 12px; font-weight: 700; color: var(--brand-ink); background: var(--brand-weak); border: 0.5px solid var(--brand-weak); border-radius: 999px; padding: 3px 12px; font-family: var(--font-mono, monospace); letter-spacing: 0.01em; }
/* 参数矩阵（方案 B：全量参数变体并排展示 · ts 实证枚举） */
.pm { margin-top: 16px; border-top: 0.5px dashed var(--line); padding-top: 12px; }
.pm { background: var(--soft); border: 0.5px solid var(--line); border-radius: 12px; padding: 12px 14px 6px; margin-top: 14px; }
.pm-title { font-size: 10.5px; font-weight: 700; color: var(--text-muted); margin-bottom: 8px; letter-spacing: 0.03em; }
.pm-row { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; flex-wrap: wrap; }
.pm-name { font-size: 10px; font-weight: 700; color: var(--brand-ink); background: var(--brand-weak); border-radius: 5px; padding: 2px 7px; font-family: var(--font-mono, monospace); min-width: 68px; text-align: center; }
.pm-variants { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; flex: 1; }
.pm-vlbl { font-size: 10px; color: var(--text-muted); }
.pm-btn { min-height: 30px; padding: 0 12px; border-radius: 999px; font-size: 11px; font-weight: 500; border: none; cursor: pointer; font-family: inherit; }
.pm-btn.pm-btn-primary { background: var(--brand-strong); color: var(--white); box-shadow: var(--shadow-3); }
.pm-btn.pm-btn-brand { background: linear-gradient(135deg, var(--brand), var(--brand-strong)); color: var(--white); }
.pm-btn.pm-btn-ghost { background: transparent; box-shadow: inset 0 0 0 0.5px var(--line); color: var(--ink); }
.pm-btn.pm-btn-danger { background: transparent; box-shadow: inset 0 0 0 0.5px var(--danger); color: var(--danger); }
.pm-btn.pm-btn-success { background: transparent; box-shadow: inset 0 0 0 0.5px var(--success); color: var(--success); }
.pm-btn.pm-btn-accent { background: transparent; box-shadow: inset 0 0 0 0.5px var(--brand-ink); color: var(--brand-ink); }
.pm-btn.pm-btn-muted { background: var(--soft); color: var(--text-secondary); }
.pm-btn.pm-btn-disabled { background: var(--line); color: var(--text-muted); cursor: not-allowed; }
.pm-btn.pm-btn-block { display: flex; width: 100%; justify-content: center; }
.pm-mini { min-height: 26px; padding: 0 10px; border-radius: 999px; font-size: 10px; border: none; cursor: pointer; font-family: inherit; }
.pm-mini.pm-mini-weak { background: var(--brand-weak); color: var(--brand-ink); }
.pm-mini.pm-mini-solid { background: var(--brand-strong); color: var(--white); box-shadow: 0 3px 6px rgba(20,25,28,.14); }
.pm-chip { font-size: 10px; color: var(--ink); background: var(--bg-card); border: 0.5px solid var(--line); border-radius: 5px; padding: 2px 7px; font-family: var(--font-mono, monospace); }

.s-card { display: flex; flex-direction: column; gap: 14px; min-width: 0; width: 100%; flex: 1; background: var(--bg-surface); border-radius: var(--radius); padding: 20px 17px; box-shadow: var(--shadow-2); }
.demo-cap { font-size: 11px; color: var(--text-secondary); margin-top: 8px; line-height: 1.6; align-self: flex-start; max-width: 100%; overflow-wrap: break-word; }
/* 设计基础 · 序章：token 展示区冻结为 signal-ink 基准（不随 html.theme-X 切换变色，2026-08-20 用户拍板） */
.token-fixed {
  --ink: #191819; --text: #191819; --muted: #595A5C; --text-secondary: #595A5C; --text-muted: #646B78;
  --paper: #F0EFED; --bg-page: #F0EFED; --soft: #F5F4F2; --bg-card: #FFFFFF; --bg-input: #FFFFFF;
  --row-bg: #F8F6F4; --white: #FFFFFF; --line: #E7E5E3; --border: #E7E5E3;
  --brand: #EF3340; --brand-strong: #C92B36; --brand-ink: #A7242D; --brand-weak: rgba(239,51,64,0.08);
  --signal: #EF3340; --signal-strong: #C92B36; --signal-ink: #A7242D; --signal-weak: rgba(239,51,64,0.08);
  --chrome: #1A1919; --chrome-weak: rgba(26,25,25,0.06);
  --warn: #F0C05A; --success: #22c55e; --danger: #e34d59; --danger-strong: #C62828;
  --holiday: #8A5C7A; --blue: #E8EAEB; --lavender: #EDE9EC; --mint: #E7ECE7; --butter: #F0EDE5; --rose: #F1E1E0;
  --shadow-1: 0 4px 10px rgba(20,28,34,.10); --shadow-2: 0 8px 24px rgba(94,88,84,.10), 0 0 0 0.5px rgba(231,229,227,.60);
  --shadow-3: 0 4px 15px rgba(104,94,88,.12); --shadow-4: 0 14px 45px rgba(72,88,99,.12), 0 0 0 0.5px rgba(231,229,227,.60);
  --shadow-up: 0 -9px 25px rgba(26,41,52,.16); --shadow-inset: inset 0 0 0 0.5px rgba(44,55,62,.10); --shadow-badge: 0 2px 5px rgba(180,28,28,.24);
}
/* 状态标签（与 s-tag 四态同源 token，手机预览 phone-tags 复用） */
.tag { display: inline-flex; align-items: center; padding: 3px 8px; border-radius: var(--radius-pill); font-size: 11px; font-weight: 500; box-shadow: inset 0 0 0 0.5px; }
.tag-review { color: var(--review-fg); background: var(--review-bg); box-shadow: inset 0 0 0 0.5px var(--review-line); }
.tag-pending { color: var(--pending-fg); background: var(--pending-bg); box-shadow: inset 0 0 0 0.5px var(--pending-line); }
.tag-approved, .tag-done { color: var(--done-fg); background: var(--done-bg); box-shadow: inset 0 0 0 0.5px var(--done-line); }
.tag-rejected { color: var(--rejected-fg); background: var(--rejected-bg); box-shadow: inset 0 0 0 0.5px var(--rejected-line); }
.tag-warn { color: var(--signal-ink); background: var(--signal-weak); box-shadow: none; }
/* 手机预览按钮：复用 s-button 形态（与组件同步） */
.phone-btn { min-height: 38px; padding: 0 16px; border-radius: 999px; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; }
.phone-btn.red { background: var(--brand-strong); color: var(--white); box-shadow: var(--shadow-3); border: none; cursor: pointer; font-family: inherit; }
.phone-btn.line { background: var(--bg-card); box-shadow: inset 0 0 0 0.5px var(--brand-ink); color: var(--brand-ink); border: none; cursor: pointer; font-family: inherit; }
.footnote { margin-top: 24px; padding: 14px; background: var(--bg-card); border: 0.5px solid var(--line); border-radius: 12px; font-size: 11px; color: var(--text-muted); line-height: 1.8; }
/* ===== ⑤ 组件导航 toc ===== */
.toc summary { font-weight: 700; cursor: pointer; margin-bottom: 8px; font-size: 14px; color: var(--ink); }
.toc ul { list-style: none; }
.toc li { margin: 4px 0; }
.toc .toc-cat { list-style: none; font-weight: 700; color: var(--text-secondary); margin-top: 12px; font-size: 12px; }
.toc a { color: var(--text-secondary); text-decoration: none; transition: color var(--dur-fast); font-size: 12px; display: block; padding: 3px 6px; border-radius: 6px; }
.toc a:hover { color: var(--brand); }
.toc a.active { color: var(--brand); background: var(--brand-weak); font-weight: 600; }
@media (max-width: 1900px) { .toc { display: none; } }
@media (max-width: 1700px) { .phone-preview { display: none; } }
@media (max-width: 1500px) { .scheme-detail { display: none; } }
@media (max-width: 1000px) { .theme-rail { display: none; } }
"""

JS_BLOCK = """
var SCHEME_NO = { 'warm-white': '3' };
THEME_GROUPS.forEach(function (g) {
  if (g.rec) {
    var idx = g.ids.indexOf(g.rec);
    if (idx > 0) { g.ids.splice(idx, 1); g.ids.unshift(g.rec); }
  }
});
/* SCHEMES_V2：方案详情（旧版原文优先，缺失主题自动生成） */
var OLD_SCHEMES = {
  'warm-white': {
    name: '③ 暖白衬红（Warm White & Red）',
    concept: '米白是暖的，红是暖的——品牌红坐镇主操作与仪式时刻，米白衬底让红『长在皮肤上』而不是贴上去。暖金橘做少量点缀，带一点晨光气质。',
    stats: [['冲击力', '★★★★'], ['可读性', '★★★★'], ['成本', '中']],
    points: ['导航暖白底 + 红色标题/下划线', '米白页底 #FDF9F4，红主按钮 + 红浅底分区', 'accent 换暖金橘 #E8963C（替代旧黄）', '情感向最贴日常，暖白需真机校色'],
    swatches: [["#EF3340", "品牌红"], ["#E8963C", "暖金橘"], ["#FDF9F4", "米白页底"], ["#3A241C", "暖深棕字"], ["#FFFFFF", "卡片"]]
  },
  'red-reef': {
    name: 'E1 · 绯海墨礁（Red Reef）',
    concept: '你的命题原样落地：页底极浅绯 #FDF1F2 让「红为主」，黑只出现在操作与文字，待办胶囊/红点是唯一饱和红焦点。',
    stats: [['红为主', '★★★★★'], ['黑质感', '★★★★'], ['成本', '中']],
    points: ['红管注意力：全部待办/全部审批链接、未读红点用品牌红 #EF3340', '操作全黑：#1A1919 保存/提交/确认（浅绯底 15.91:1 AAA）', '主文字红棕 #331A1E（14.57:1 AAA）；danger 永不实心', 'TDesign 主题跟随黑（弹窗/选择器与操作一致）；tab 选中黑'],
    swatches: [["浅绯页底", "#FDF1F2"], ["操作黑", "#1A1919"], ["品牌红", "#EF3340"], ["深档红", "#C92B36"], ["红棕深字", "#331A1E"], ["浅边框", "#F3D6D9"]]
  },
  'red-obsidian': {
    name: 'E2 · 绯夜黑曜（Red Obsidian）',
    concept: '把「黑色高级感」推到极致——整页近黑 #17191B，红是唯一发光体（#FFC2C6 写暗底文字），像深夜橱窗的店招。',
    stats: [['黑质感', '★★★★★'], ['红信号', '★★★★'], ['成本', '高']],
    points: ['近黑页底 #17191B + 浅黑卡 #1F2329 浮起；红只在待办/红点「点亮」', '暗底主字 #EEF1F3（15.54:1 AAA）、提亮红字 #FFC2C6（11.57:1 AAA）', '操作按钮反白（暗底上白底按钮最克制）；danger 载体隔离', '风险：暗底信息层级依赖浮卡，表单长列表需真机校色 + darkmode'],
    swatches: [["近黑页底", "#17191B"], ["浅黑卡片", "#1F2329"], ["品牌红", "#EF3340"], ["提亮红字", "#FFC2C6"], ["暗底红字", "#F47079"], ["暗底主字", "#EEF1F3"]]
  }
};
var SCHEMES_V2 = {};
Object.keys(THEMES).forEach(function (id) {
  if (OLD_SCHEMES[id]) { SCHEMES_V2[id] = OLD_SCHEMES[id]; return; }
  var t = THEMES[id];
  var g = '';
  THEME_GROUPS.forEach(function (x) { if (x.ids.indexOf(id) >= 0) g = x.title; });
  SCHEMES_V2[id] = {
    name: t.name,
    concept: t.desc,
    stats: [['主题分组', g || '—'], ['品牌红', t.swatches[0] || '—'], ['页面底色', t.swatches[1] || '—']],
    points: [
      '切换 html.theme-X 类，全量主题 token 差异块即时生效',
      '微缩预览屏局部作用域 .theme-<id>，真实呈现该主题观感'
    ],
    swatches: [
      ['brand', t.swatches[0]], ['bg-page', t.swatches[1]],
      ['bg-card', t.swatches[2]], ['ink', t.swatches[3]]
    ]
  };
});
function renderThemeList() {
  var list = document.getElementById('themeList');
  var html = '';
  THEME_GROUPS.forEach(function (g) {
    html += '<div class="theme-group-title">' + g.title + '</div>';
    g.ids.forEach(function (id) {
      var t = THEMES[id]; if (!t) return;
      var rec = (id === g.rec) ? '<span class="rec-badge">推荐</span>' : '';
      html += '<div class="theme-item' + (id === currentTheme ? ' active' : '') + '" data-id="' + id + '">' +
        '<div class="theme-mini theme-' + id + '">' +
          '<div class="t-nav"><i class="t-title"></i><i class="t-dot"></i><i class="t-dot2"></i></div>' +
          '<div class="t-page"><div class="t-card">' +
            '<div class="t-row1"><i></i><i class="t-badge"></i></div>' +
            '<div class="t-row2"><i></i><i></i></div>' +
            '<div class="t-cats"><i></i><i></i><i></i><i></i></div>' +
            '<div class="t-cta"></div>' +
          '</div></div>' +
          '<span class="live-tag">LIVE</span>' +
        '</div>' +
        '<div class="theme-item-name">' + t.name + rec + '</div>' +
        '<div class="theme-item-desc">' + t.desc + '</div>' +
      '</div>';
    });
  });
  list.innerHTML = html;
}
function renderSchemeBrief(id) {
  var s = SCHEMES_V2[id];
  if (!s) return;
  var sw = '';
  (s.swatches || []).forEach(function (x) {
    if (!x || !x[1]) return;
    var isColorFirst = /^(#|rgba?\\()/.test(x[0]);
    var color = isColorFirst ? x[0] : x[1];
    var label = isColorFirst ? x[1] : x[0];
    sw += '<div class="swatch"><i style="background:' + color + '"></i><b>' + label + '<br>' + color + '</b></div>';
  });
  document.getElementById('schemeBrief').innerHTML =
    '<b>' + s.name + '</b><div style="margin-top:2px;">' + s.concept + '</div>' +
    '<div class="stats">' + s.stats.map(function (x) { return '<div class="stat"><b>' + x[1] + '</b><span>' + x[0] + '</span></div>'; }).join('') + '</div>' +
    '<ul>' + s.points.map(function (p) { return '<li>' + p + '</li>'; }).join('') + '</ul>' +
    (sw ? '<div class="swatch-strip">' + sw + '</div>' : '');
}
function applyTheme(id) {
  currentTheme = id;
  document.documentElement.className = 'theme-' + id;
  document.getElementById('themeCurrent').textContent = '当前主题：' + (THEMES[id] ? THEMES[id].name : id);
  renderThemeList();
  var frame = document.querySelector('.phone-frame');
  if (frame) {
    if (SCHEME_NO[id]) frame.setAttribute('data-scheme', SCHEME_NO[id]);
    else frame.removeAttribute('data-scheme');
  }
  renderSchemeBrief(id);
  try { localStorage.setItem('demo-theme', id); } catch (e) {}
  if (location.hash !== '#theme=' + id) {
    try { history.replaceState(null, '', '#theme=' + id); } catch (e) { location.hash = 'theme=' + id; }
  }
}
document.addEventListener('click', function (e) {
  var item = e.target.closest('.theme-item');
  if (item) { applyTheme(item.getAttribute('data-id')); return; }
  var a = e.target.closest('.toc a');
  if (a) {
    var target = document.querySelector(a.getAttribute('href'));
    if (target) { e.preventDefault(); target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }
});
/* 组件导航：滚动联动高亮 */
function syncToc() {
  var main = document.querySelector('.main');
  if (!main) return;
  var links = document.querySelectorAll('.toc a');
  var secs = document.querySelectorAll('.demo-section');
  var cur = null;
  for (var i = 0; i < secs.length; i++) {
    var r = secs[i].getBoundingClientRect();
    if (r.top <= 140 && r.bottom > 140) { cur = secs[i].id; break; }
  }
  for (var j = 0; j < links.length; j++) {
    links[j].classList.toggle('active', links[j].getAttribute('href') === '#' + cur);
  }
}
document.addEventListener('DOMContentLoaded', function () {
  var main = document.querySelector('.main');
  if (main) { main.addEventListener('scroll', syncToc); syncToc(); }
  /* 视图 tab：组件 / 业务组件（对齐旧版） */
  function setView(view) {
    var tabs = document.querySelectorAll('.view-tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('view-tab-active', tabs[i].getAttribute('data-view') === view);
    }
    var els = document.querySelectorAll('.main [data-view]');
    for (var j = 0; j < els.length; j++) {
      var show = els[j].getAttribute('data-view') === view;
      els[j].style.display = show ? '' : 'none';
    }
    syncToc();
  }
  var viewTabs = document.querySelectorAll('.view-tab');
  for (var k = 0; k < viewTabs.length; k++) {
    viewTabs[k].addEventListener('click', function () {
      setView(this.getAttribute('data-view'));
    });
  }
  var m = (location.hash || '').match(/theme=([\\w-]+)/);
  var saved = localStorage.getItem('demo-theme');
  var initial = (m && THEMES[m[1]]) ? m[1] : (saved && THEMES[saved] ? saved : 'signal-ink');
  applyTheme(initial);
});
"""

phone_html = """<div class="phone-frame" data-scheme="2">
        <div class="phone-statusbar"><span>9:41</span><span>示例应用</span></div>
        <div class="phone-topbar">
          <div class="phone-top-round">‹</div>
          <h1>工作台</h1>
          <div class="phone-top-round">⌕</div>
        </div>
        <div class="phone-content">
          <div class="phone-intro">
            <div class="phone-kicker">SAMPLE APP</div>
            <h2>早上好，林晓</h2>
            <p>今天有 3 项待办、2 位顾客预约。把每一件小事做完，就好。</p>
          </div>
          <div class="phone-carousel">
            <div class="phone-kicker">品牌活动</div>
            <h2>会员日 · 明日之约</h2>
            <span class="cta">查看活动物料 ›</span>
            <div class="phone-dots"><i class="active"></i><i></i><i></i></div>
          </div>
          <div class="phone-metrics">
            <div class="phone-metric"><span>今日排班</span><strong>08:30</strong><em>白班 · 12h</em></div>
            <div class="phone-metric"><span>待办</span><strong>3</strong><em>2 项临近</em></div>
            <div class="phone-metric"><span>预约顾客</span><strong>2</strong><em>下午到店</em></div>
            <div class="phone-metric"><span>库存提醒</span><strong>5</strong><em>3 项将过期</em></div>
          </div>
          <div class="phone-section">
            <div class="phone-section-head"><h3>待办事项</h3><small>全部 ›</small></div>
            <div class="phone-todo">
              <div class="phone-todo-icon">✓<span class="phone-unread">2</span></div>
              <div><strong>审批 2 份请假申请</strong><div class="sub">极光雾感店 · 王小敏</div></div>
              <span class="arrow">›</span>
            </div>
            <div class="phone-todo">
              <div class="phone-todo-icon">✓</div>
              <div><strong>今日盘点 · 闭店</strong><div class="sub">22:00 前 · 预计 30 分钟</div></div>
              <span class="arrow">›</span>
            </div>
            <div class="phone-tags">
              <span class="tag tag-review">待审批</span>
              <span class="tag tag-done">已结清</span>
            </div>
            <div class="phone-btn-row">
              <button class="s-button s-button-primary phone-btn">打卡上班</button>
              <button class="s-button s-button-ghost phone-btn">查看排班</button>
            </div>
            <div class="phone-progress">
              <div class="lbl"><span>今日任务进度</span><span>64%</span></div>
              <div class="track"><span class="fill"></span></div>
            </div>
          </div>
          <div class="phone-dark">
            <div class="phone-section-head"><h3>明日之约</h3><small>品牌时刻</small></div>
            <div class="big">示例应用 🌇</div>
            <div class="sub">示例应用 SAMPLE APP —— 把今天做完，把期待留给明天。</div>
            <span class="phone-chip">♥ 品牌仪式时刻</span>
          </div>
        </div>
        <div class="phone-tabbar">
          <div class="phone-tab active"><svg viewBox="0 0 24 24"><path d="M3 12h4l2-7 4 14 2-7h6"/></svg>工作台</div>
          <div class="phone-tab"><svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="16" rx="3"/><path d="M8 3v4M16 3v4M4 11h16"/></svg>假勤</div>
          <div class="phone-tab"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg>库存</div>
          <div class="phone-tab"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>更多</div>
        </div>
      </div>"""

html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>示例应用 SAMPLE APP · 组件 Demo（V3.1 · 代码事实源）</title>
<style>
/* ===== Token 事实源：miniprogram/styles/themes/_base.wxss（signal-ink 基准 · 2026-08-22 字体/间距双体系收敛后 · 由 gen_component_demo.py 自动生成，勿手改）===== */
{chr(10).join(css_token)}
{COMP_CSS}
{FRAME_CSS}
</style>
</head>
<body>
<div class="layout">
  <!-- ① 左栏：主题切换（上）+ 主题详情（下）上下布局 -->
  <div class="left-rail">
  <aside class="theme-rail">
    <div class="theme-panel-head"><span class="theme-panel-title">主题切换</span><span class="theme-current" id="themeCurrent">当前主题：雾感点墨</span></div>
    <div class="theme-list" id="themeList"></div>
    <div class="theme-divider"></div>
  </aside>
  <!-- ② 主题详情（跟随当前主题 · 位于主题切换下方） -->
  <aside class="scheme-detail">
    <div class="scheme-brief" id="schemeBrief"></div>
  </aside>
  </div>
  <!-- ③ 手机预览（真实 token 渲染工作台 · 跟随全局主题 + data-scheme 局部换肤） -->
  <aside class="phone-preview">
    {phone_html}
  </aside>
  <!-- ④ 组件库主区 -->
  <main class="main">
    <h1 style="font-size:28px; font-weight:700; margin-bottom:8px; color:var(--ink);">示例应用 · 组件 Demo</h1>
    <p style="color:var(--text-secondary); margin-bottom:24px; font-size:13px;">
      设计系统 V3.1 全组件展示 · 自包含 HTML · 双击打开即可预览<br>
      <span style="font-size:12px; color:var(--text-muted);">Token 来源：<code>miniprogram/styles/themes/*.wxss</code>（_base + 全量主题差异块）· 组件样式转译自 <code>miniprogram/components/s-*/index.wxss</code>（rpx÷2→px）· 形态基准：<code>pages/demo</code></span>
    </p>
    {''.join(sections)}
    <div class="footnote">
      <b>说明</b>：本页由 <code>scripts/tmp/gen_component_demo.py</code> 生成。主题切换 = 切换 <code>html.theme-X</code> 类 + 手机框 data-scheme 局部换肤，与小程序 <code>utils/theme.ts</code> 机制同源；URL hash <code>#theme=xxx</code> 可直达/分享。<br>
      docGaps：s-steps / s-time 缺《组件库设计-V3.1.md》规格（按代码实证绘制）。已知债务（canon knownIssues）：--sp-*/--space-* 双体系、--font 数字/语义名并存、--radius-10..28 magic-number 已于 2026-08-22 收敛消除。
    </div>
  </main>
  <!-- ⑤ 组件导航（点击跳转 · 滚动联动高亮） -->
  <nav class="toc">
    <details open>
      <summary>组件导航</summary>
      <ul>
        {toc_html}
      </ul>
    </details>
  </nav>
</div>
<script>
var THEMES = {themes_js};
var THEME_GROUPS = {groups_js};
var currentTheme = 'signal-ink';
{JS_BLOCK}
</script>
</body>
</html>
"""

# newline="" 禁用 Windows 文本模式换行转换（原 "w" 会把 \n 转 \r\n，与 .gitattributes eol=lf 冲突，
# 导致每次 orchestrator 重跑都产生 CRLF→LF 噪音 diff）。写盘恒 LF，与规范一致。
with open(OUT, "w", encoding="utf-8", newline="") as fh:
    fh.write(html)
print("HTML written OK")
