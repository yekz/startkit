#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""build_docs.py — 生成式文档「模板 → docs_dist 统一编译」引擎（2026-08-21 晚升级）。

职责（单一）：docs/ 下全部文档是「待注入标签的模板」（git 跟踪），serve_docs 启动时
按 canon / 代码事实源编译到 docs_dist/（git 不跟踪），文档站只读 docs_dist/。

两条机制（各司其职，勿混）：
  1. 散文模板（原地块级注入，docs/ 下 git 跟踪）：
     手写散文整体 git 跟踪，只有锚点区间是「投影」——区段内容由 BLOCKS 渲染器
     从 canon + 代码事实源派生。编译时注入 → 产物写 docs_dist/（镜像 docs/ 结构），
     源文件永不写回（源=模板，产物=渲染结果，两者分离）。
  2. 整篇机器文档（板块户籍模板）：
     STATE_CANON / ENV_REFERENCE / DESIGN_CANON / COLLECTION_FIELDS / RULES 共 5 份，
     模板 = docs/<板块>/<名>.md（如 docs/design/DESIGN_CANON.md，骨架注释 + 覆盖全篇的
     GEN:BLOCK），git 跟踪（户籍）；产物 = docs_dist/<板块>/<名>.md（git 不跟踪）。
     「整篇」只是块覆盖面积 100%，不存在无模板的整篇生成（V1 总纲 §5.2 拍板）。

注入机制（两档）：
  - 值级：正文里的 `{{path.to.value}}`（canon 模型点路径），零散文、一个值。
  - 块级：`<!-- GEN:BLOCK <name> --> … <!-- /GEN:BLOCK -->` 锚点区间。

BLOCKS 注册表是「块渲染器能力库」：state/env/design/collections/rules 供整篇模板；
themes/components/core_tokens/known_issues/demo_catalog 供散文嵌表，均封装
「复用现有生成器 render」的调用，非重复实现。

用法：
  python tools/build_docs.py --compile        # 统一编译：docs/ 全模板 → docs_dist/（serve 启动/重编共用）
  python tools/build_docs.py --compile-check  # 统一编译新鲜度比对（不落盘，CI/verify 用）
  python tools/build_docs.py --check          # 散文块级注入新鲜度比对（pre-commit 闸门，docs_dist 子集）
  python tools/build_docs.py --report         # 收口覆盖率仪表盘（docs_dist 口径）
"""
import os
import re
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from canon_schema import load_canon  # noqa: E402
import md_code_scan  # noqa: E402

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

_body_only = md_code_scan.body_only

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(REPO_ROOT, "docs", "generated")  # 兼容保留（新产物统一 docs_dist/）
DIST_DIR = os.path.join(REPO_ROOT, "docs_dist")          # 唯一产物目录（git 不跟踪，服务只读）

# 整篇块模板 → 产物映射（模板源路径相对 REPO_ROOT，产物相对 REPO_ROOT）
# 模板 = 板块目录下的户籍文件（git 跟踪），产物 = docs_dist/<板块>/<名>.md（git 不跟踪）
GEN_TPL = [
    ("docs/system/STATE_CANON.md", "docs_dist/system/STATE_CANON.md"),
    ("docs/ops/ENV_REFERENCE.md", "docs_dist/ops/ENV_REFERENCE.md"),
    ("docs/design/DESIGN_CANON.md", "docs_dist/design/DESIGN_CANON.md"),
    ("docs/prd/APPROVAL_CAPABILITIES.md", "docs_dist/prd/APPROVAL_CAPABILITIES.md"),
    ("docs/prd/权限清单-内置角色模板.md", "docs_dist/prd/权限清单-内置角色模板.md"),
    ("docs/data/COLLECTION_FIELDS.md", "docs_dist/data/COLLECTION_FIELDS.md"),
    ("docs/data/RELATIONS.md", "docs_dist/data/RELATIONS.md"),
    ("docs/prd/RULES.md", "docs_dist/prd/RULES.md"),
]

# 代码资产层机器生成文档（生成器直写 docs/ 的 git 跟踪产物，非 GEN_TPL 整篇户籍）。
# rel 相对 docs/；value = 生成器署名（banner 用于一眼区分「机器生成 vs 手写」）。
# 编译镜像到 docs_dist/ 时统一注入 🔄 蓝色横幅（.canon-doc-banner，与整篇产物同款），
# 源 docs/ 永不写回——banner 只出现在站点产物层，fresh 守卫仍比对源文件不受影响。
GENERATED_DOCS = {
    "testing/action-权威覆盖索引.md": "tools/gen_action_index.py",
    "testing/覆盖矩阵报告.md": "tools/gen_coverage_matrix.py",
    "testing/RBAC-矩阵总览.md": "tools/gen_rbac_matrix.py",
    "prd/US-清单.md": "tools/gen_us_list.py",
    "testing/覆盖去重矩阵.md": "tools/gen_dedup_matrix.py",
    "testing/跨轨双钉对账单.md": "tools/gen_dedup_matrix.py",
    "testing/SSOT-完备性报告.md": "tools/check_ssot_completeness.py",
    "data/接口/api-routes-generated.md": "scripts/gen_api_docs.py",
    "data/接口/api-reference-generated.md": "scripts/gen_api_docs.py",
}

# 注册表面积下限（缩水告警基线，tests/test_build_docs_engine.py 消费）：
# 摘掉一枚登记项必须同批改这里，防「产物被删→登记项跟着删→守卫静默绿」这条自证失效路径。
GENERATED_DOCS_MIN = 9

# 主题显示名（id → {name, desc}）唯一事实源 = canon.d/design.yaml 的 themeRegistry
# （theme.generated.ts / auth.js / test_themes.py 均由同一 canon 生成，避免多源漂移）
def _theme_meta():
    """从 canon.d/design.yaml 的 themeRegistry 得到 {id: (name, desc)}。

    改用 load_canon_dict() 读取裸 dict（绕过无关 data 域 schema 校验缺口），
    并对缺失结构显式断言——不再 try/except 静默返回 {}（旧逻辑会导致文档表
    name/desc 静默变空，难以排查）。字段缺失即 fail-loud。
    """
    import sys
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon_dict
    raw = load_canon_dict()
    design = raw.get("design")
    assert design is not None, "FATAL: canon 缺少 design 段"
    reg = design.get("themeRegistry")
    assert reg is not None, "FATAL: canon.d/design.yaml 缺少 themeRegistry 段"
    out = {}
    for k, v in reg.items():
        assert isinstance(v, dict), f"FATAL: themeRegistry[{k!r}] 应为 dict"
        assert "name" in v and "desc" in v, \
            f"FATAL: themeRegistry[{k!r}] 缺 name/desc 字段"
        out[k] = (v["name"], v["desc"])
    return out

# 块标记：<!-- GEN:BLOCK name --> ... <!-- /GEN:BLOCK -->
BLOCK_OPEN = re.compile(r"<!--\s*GEN:BLOCK\s+([\w-]+)\s*-->")
BLOCK_CLOSE = re.compile(r"<!--\s*\/GEN:BLOCK\s*-->")
# 值占位符：{{path.to.value}}（判据单源在 md_code_scan，两处引用同一把尺）
VAR_RE = md_code_scan.VAR_RE
# 产物头部元信息（新鲜度/源）：<!-- GEN:META source-sha=… generated=… tool=… -->
META_RE = re.compile(r"<!--\s*GEN:META[^>]*-->\s*\n?")
# 可见产物横幅（与 GEN:META 配套，渲染时显示、漂移比对时一并剥离）
BANNER_RE = re.compile(r"<!-- GEN:BANNER -->.*?<!-- /GEN:BANNER -->\s*\n?", re.DOTALL)

# canon 装配壳 + 域文件的相对顺序（meta 源哈希用，保证确定性）
_CANON_SRC = ["canon.yaml"] + sorted(
    f"canon.d/{f}" for f in os.listdir(os.path.join(REPO_ROOT, "canon.d"))
    if f.endswith(".yaml")
)


# ---------------------------------------------------------------------------
# 块渲染注册表：name -> render 函数（返回渲染后的 Markdown 字符串，不含锚点标记）
# 复用现有生成器的 render 逻辑，不重复实现。
# ---------------------------------------------------------------------------
def _block_state(d):
    """STATE_CANON 主体（值表格，来自 canon 公开字段）。"""
    return _bytes_or_text(__import__("gen_docs", fromlist=["gen_state_body"]).gen_state_body(d))


def _block_env(d):
    """ENV_REFERENCE 主体。"""
    return _bytes_or_text(__import__("gen_docs", fromlist=["gen_env_body"]).gen_env_body(d))


def _block_design(d):
    """DESIGN_CANON 主体。"""
    return _bytes_or_text(__import__("gen_docs", fromlist=["gen_design_body"]).gen_design_body(d))


def _block_collections(d):
    """COLLECTION_FIELDS 主体（集合字段矩阵）。"""
    return _bytes_or_text(__import__("gen_field_docs", fromlist=["render"]).render())


def _block_relations(d):
    """RELATIONS 主体（集合关系矩阵）。"""
    return _bytes_or_text(__import__("gen_relations_doc", fromlist=["render"]).render())


def _block_rules(d):
    """RULES 主体（业务规则登记册）。"""
    return _bytes_or_text(__import__("gen_rules_js", fromlist=["render_md"]).render_md())


def _block_capabilities(d):
    """APPROVAL_CAPABILITIES 主体（审批能力矩阵）。"""
    return _bytes_or_text(__import__("gen_capabilities", fromlist=["render"]).render())


def _block_rbac_roles(d):
    """权限清单-内置角色模板（gen_rbac_docs.render）。"""
    return _bytes_or_text(__import__("gen_rbac_docs", fromlist=["render"]).render())


def _block_themes(d):
    """主题白名单清单（块级注入：视觉规范/主题系统里嵌主题表用）。

    数据唯一来自 canon.d/design.yaml 的 themeRegistry（含 name/desc），
    与 theme.generated.ts / auth.js / test_themes.py 同源生成，零漂移。
    展示分组名与顺序唯一来自 canon.d/design.yaml 的 themeGroups（SSOT，结构 {name, list}），
    禁止在此手写好名映射或按旧 group 轴反查（与 gen_theme_code.py / gen_component_demo.py 同源读 canon）。
    """
    import sys
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon_dict
    design = load_canon_dict()["design"]
    reg = design["themeRegistry"]
    theme_groups = design["themeGroups"]
    total = len(reg)
    L = [f"> 主题注册表共 **{total}** 个（单一事实源 = `canon.d/design.yaml` 的 `themeRegistry`；"
         f"改主题只改 canon → 跑 `python tools/gen_theme_code.py` 全量生成代码/白名单/测试/文档）。", ""]
    for g, gcfg in theme_groups.items():
        gtitle = gcfg.get("name") if isinstance(gcfg, dict) else gcfg
        tids = [t for t in gcfg.get("list", []) if t in reg] if isinstance(gcfg, dict) else []
        if not tids:
            continue
        L.append(f"### {gtitle}（{len(tids)} 主题）")
        L.append("")
        L.append("| id | 主题名 | 说明 |")
        L.append("|---|---|---|")
        for t in tids:
            e = reg[t]
            L.append(f"| `{t}` | {e.get('name') or '—'} | {e.get('desc') or '—'} |")
        L.append("")
    return "\n".join(L).rstrip("\n")


def _count_subdirs(path):
    """统计目录直接子目录数（不存在返回 0）。"""
    p = os.path.join(REPO_ROOT, path)
    if not os.path.isdir(p):
        return 0
    return sum(1 for e in os.listdir(p)
               if os.path.isdir(os.path.join(p, e)) and not e.startswith("."))


def _count_subdirs_prefix(path, prefix):
    """统计目录直接子目录中按前缀过滤的数量（不存在返回 0）。"""
    p = os.path.join(REPO_ROOT, path)
    if not os.path.isdir(p):
        return 0
    return sum(1 for e in os.listdir(p)
               if os.path.isdir(os.path.join(p, e)) and e.startswith(prefix))


def _count_files(path, ext):
    """统计目录（一层）匹配扩展名的文件数（不存在返回 0）。"""
    p = os.path.join(REPO_ROOT, path)
    if not os.path.isdir(p):
        return 0
    return sum(1 for e in os.listdir(p)
               if os.path.isfile(os.path.join(p, e)) and e.endswith(ext))


def _block_project_tree(d):
    """工程结构树（块级注入：系统架构.md §2）。

    树骨架与语义注释手写（git 跟踪），但易漂移的计数（页面/组件/lib/routes/后台页）
    实时从文件系统统计注入，杀「35 页面 / 22 模块」类硬编码数字漂移（2026-08-22 改为块生成）。

    服务目录统计取自 server/ 后端。
    """
    mp_pages = _count_subdirs("miniprogram/pages")
    mp_comps = _count_subdirs_prefix("miniprogram/components", "s-")
    server_controllers = _count_files("server/app/controllers", ".ts")
    server_services = _count_subdirs_prefix("server/app/services", "")
    server_tasks = _count_files("server/app/tasks", ".ts")
    admin_pages = _count_files("admin-web/src/pages", ".vue")
    L = [
        "app/",
        "├── README.md                          # 项目简介、目录地图、快速启动",
        "├── docs/system/待办.md                # 当前待办/已知问题；部署版本见 canon.d/deploy.yaml",
        "├── package.json                       # 根工程脚本（lint/test）",
        "├── .gitignore",
        "│",
        "├── docs/                              # 规则文档体系",
        "│   ├── README.md                      # 文档地图",
        "│   ├── system/",
        "│   │   └── 工程纪律手册.md              # 需求纪律/Git 规范/Commit 规范",
        "│   ├── architecture/                  # 架构文档（本文件所在目录）",
        "│   │   ├── 系统架构.md                 # 当前系统架构唯一权威源（含全部决策事实）",
        "│   │   └── README.md                  # 环境事实速查",
        "│   ├── data/",
        "│   │   └── 字段口径.md                 # 全量集合字段权威源",
        "│   ├── ops/",
        "│   │   └── 发布与回滚.md               # 发布流程/回滚预案/应急响应",
        "│   ├── design/",
        "│   │   ├── 视觉规范.md                  # 雾感点墨视觉规范（现行 V{{design.version}}，见 docs/design/小程序端/视觉规范.md）",
        "│   │   └── archive/小程序设计规范.md     # 小程序端设计 token 单源（V2.0，已归档 ▸ docs/design/archive/）",
        "│   └── /docs/prd/prd-现状.md                   # PRD 现状基线（唯一权威，需求内容全覆盖）",
        "│",
        "├── miniprogram/                       # 微信小程序端",
        "│   ├── app.ts / app.json / app.wxss   # 应用入口",
        "│   ├── config.ts                      # 全局配置",
        "│   ├── pages/                         # %d 页面（实时统计，见 §9.1）" % mp_pages,
        "│   ├── components/                    # s-* 组件库 %d 个（实时统计，见 §9.3 / 组件库设计-V3.1）" % mp_comps,
        "│   ├── custom-tab-bar/                # 自绘卡片式（Tab 数与文案见 §9.2 / code_stats 块）",
        "│   ├── utils/                         # 工具函数（请求封装/时间/格式化）",
        "│   └── node_modules/                  # 自研组件体系，零第三方 UI 依赖",
        "│",
        "├── server/                            # AdonisJS 后端",
        "│   ├── app/",
        "│   │   ├── controllers/               # %d 个控制器（HTTP 网关 + 业务路由）" % server_controllers,
        "│   │   ├── services/                  # 服务层（含 %d 个目录）" % server_services,
        "│   │   ├── tasks/                     # %d 个定时任务" % server_tasks,
        "│   │   └── utils/                     # 工具函数",
        "│   └── package.json",
        "│",
        "├── admin-web/                         # Web 管理后台（Vue3）",
        "│   ├── src/",
        "│   │   ├── pages/                     # %d 页面（.vue，实时统计，见 §9.4）" % admin_pages,
        "│   │   ├── router/                    # Vue Router（hash 模式）",
        "│   │   ├── api/                       # axios 封装",
        "│   │   └── components/                # 后台组件",
        "│   ├── package.json",
        "│   └── vite.config.ts",
        "│",
        "├── scripts/                           # 工程脚本",
        "│   ├── ci/                            # CI 辅助",
        "│   └── tmp/                           # 一次性产物（入 .gitignore）",
        "│",
        "└── tests/                             # 测试",
        "    ├── unit/                          # 单元测试",
        "    ├── security/                      # 越权矩阵测试",
        "    └── helpers/                       # 共享 mock 数据",
    ]
    return "\n".join(L)


def _block_known_issues(d):
    issues = d["design"].get("knownIssues", [])
    if not issues:
        return "（无登记债务）"
    return "\n".join("- " + i for i in issues)


def _block_components(d):
    """组件对账摘要 + 分类清单 + 明细表（块级注入：组件库设计文档 §二 完整清单，整节机器生成）。

    数据唯一来自 canon.d/design.yaml → components（vs miniprogram/components/s-* 目录双向一致）。
    - 对账摘要：count / docGaps / removed
    - 分类清单：components.categories（组件原生分类唯一事实源：通用件/业务件/调试件；
      业务组件单独成类；展平 == list 由 validate_design 规则④守卫）
    - 明细表 2.1-2.x：components.specs（组件名 → 功能说明）+ components.nav（导航件），
      2026-08-23 全量收归——§二 不再有手写明细（手写必漂移）。
    """
    comps = d["design"]["components"]
    specs = comps.get("specs", {})
    categories = comps.get("categories", {})
    nav = comps.get("nav", {})
    L = [
        "> 组件对账（机器生成 · 唯一事实源 `canon.d/design.yaml → components`，与 `miniprogram/components/s-*` 目录双向一致）：",
        "",
        "| 项 | 值 |",
        "|---|---|",
        f"| 在册组件 | {comps['count']} 个 `s-*` 组件 |",
        f"| 代码已实现 · 缺规格 | {', '.join('`%s`' % x for x in comps.get('docGaps', [])) or '—'} |",
        f"| 已删除 · 文档勿收录 | {', '.join('`%s`' % x for x in comps.get('removed', [])) or '—'} |",
        "",
        "> 分类清单（机器生成 · 唯一事实源 `canon.d/design.yaml → components.categories`；",
        "> 组件原生分类，与业务/demo 无关，业务组件单独成类）：",
        "",
        "| 分类 | 数量 | 组件 |",
        "|---|---|---|",
    ]
    for cat, names in categories.items():
        L.append(f"| {cat} | {len(names)} | " + "、".join("`%s`" % n for n in names) + " |")
    L.append("")
    sec = 0
    for cat, names in categories.items():
        sec += 1
        L.append(f"### 2.{sec} {cat}")
        L.append("")
        L.append("| 组件名 | 说明 |")
        L.append("|---|---|")
        for n in names:
            L.append(f"| {n} | {specs.get(n, '')} |")
        L.append("")
    sec += 1
    L.append(f"### 2.{sec} 导航件")
    L.append("")
    L.append("| 组件 | 现状 | 说明 |")
    L.append("|---|---|---|")
    for name, item in nav.items():
        L.append(f"| {name} | {item.get('status', '')} | {item.get('desc', '')} |")
    return "\n".join(L)


def _block_component_tree(d):
    """组件库目录树（块级注入：组件库设计文档 §四 完整目录结构，字符画，零手写）。

    整棵由脚本渲染：
    - components/ 子树 = canon.components.categories 分类（与磁盘目录双向一致，validate_design 规则④）；
    - pages/demo 四件套 + app.wxss = 固定展示行（真实存在）。
    """
    comps = d["design"]["components"]
    categories = comps.get("categories", {})
    L = ["miniprogram/"]
    L.append(f"├── components/                     # s-* 组件库 {comps['count']} 个（canon categories 分类 · 机器生成）")
    cat_keys = list(categories.keys())
    for ti, (cat, names) in enumerate(categories.items()):
        cat_branch = "└──" if ti == len(cat_keys) - 1 else "├──"
        L.append(f"│   {cat_branch} [{cat}] {len(names)}")
        for ni, n in enumerate(names):
            nb = "└──" if ni == len(names) - 1 else "├──"
            L.append(f"│   │   {nb} {n}/")
    L.append("├── pages/")
    L.append("│   └── demo/                       # 组件 demo 页（四件套：index.{wxml,wxss,ts,json}）")
    L.append("└── app.wxss                        # 全局 token（组件引用）")
    return "\n".join(L)


# ---------------------------------------------------------------------------
# 组件 API 规格（§三）· 读代码生成
# ---------------------------------------------------------------------------
_TS_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
_TS_PROP_LINE_RE = re.compile(
    r"^\s*([\w$]+):\s*\{\s*type:\s*(\w+),\s*value:\s*((?:[^{},]|\{(?:[^{}]*)\})*)\s*\}\s*,?\s*(?://\s*(.*))?$"
)
_TS_PROP_HEAD_RE = re.compile(r"^\s*([\w$]+):\s*\{")
_TS_TRIGGER_RE = re.compile(r"triggerEvent\(\s*['\"]([\w-]+)['\"]")
_TS_TYPE_DISP = {
    "String": "string", "Number": "number", "Boolean": "boolean",
    "Array": "array", "Object": "object", "null": "null",
}


def _parse_component_props(src):
    """解析小程序组件 index.ts 的 properties 定义。

    返回 [(prop, type, default, doc)]。注释支持 // 与 /** */；多行 value（如
    `value: [] as X[]`）以「多行定义」占位；解析失败行计入 none 兜底不阻断。
    """
    m = re.search(r"properties\s*:\s*\{", src)
    if not m:
        return []
    start = m.end()
    depth = 1
    i = start
    while i < len(src) and depth > 0:
        c = src[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        i += 1
    if depth != 0:
        return []
    body = src[start : i - 1]
    props = []
    for raw in body.splitlines():
        line = _TS_COMMENT_RE.sub("", raw).strip()
        if not line or line.startswith("//") or line.startswith("*") or line.startswith("/*"):
            continue
        mm = _TS_PROP_LINE_RE.match(line)
        if mm:
            props.append((mm.group(1), mm.group(2), mm.group(3).strip(), (mm.group(4) or "").strip()))
            continue
        hm = _TS_PROP_HEAD_RE.match(line)
        if hm:
            props.append((hm.group(1), "?", "?", "（多行定义，见代码）"))
            continue
        if line.startswith("type:") or line.startswith("value:") or line in ("}", "},"):
            continue  # 多行定义的内部行
    return props


def _block_component_apis(d):
    """组件 API 规格（块级注入：组件库设计文档 §三，整节机器生成）。

    唯一事实源 = miniprogram/components/*/index.ts 的 properties / triggerEvent
    （读代码解析，禁手写——手写 API 签名必然过期，2026-08-23 由散文收归）。
    排序 = canon.components.categories 分类 + 层内 list 顺序；编号 3.1..3.N 连续。
    设计取值契约（颜色/圆角/阴影/字号/间距）以视觉规范.md token 体系为权威，不在此块重复。
    """
    import os

    comps = d["design"]["components"]
    categories = comps.get("categories", {})
    comp_dir = os.path.join(REPO_ROOT, "miniprogram", "components")
    L = []
    idx = 0
    for cat, names in categories.items():
        for name in names:
            idx += 1
            props, events = [], []
            ts_path = os.path.join(comp_dir, name, "index.ts")
            if os.path.isfile(ts_path):
                with open(ts_path, encoding="utf-8") as fh:
                    src = fh.read()
                props = _parse_component_props(src)
                events = sorted(set(_TS_TRIGGER_RE.findall(src)))
            L.append(f"### 3.{idx} {name}（{cat}）")
            L.append("")
            L.append("| prop | type | default | 说明 |")
            L.append("|---|---|---|---|")
            if props:
                for pname, ptype, pval, pdoc in props:
                    ptype_disp = _TS_TYPE_DISP.get(ptype, ptype)
                    L.append(f"| {pname} | {ptype_disp} | {pval} | {pdoc} |")
            else:
                L.append("| — | — | — | 无 props |")
            if events:
                L.append(f"| 事件 | — | — | {', '.join('`%s`' % e for e in events)} |")
            L.append("")
    return "\n".join(L)


def _block_migration_components(d):
    """迁移手册第六节：组件清单 + 接入状态（块级注入，机器生成）。

    杀掉「迁移手册手抄组件清单 / 接入状态 ↔ canon / 磁盘」的双源漂移：
    - 清单：唯一来自 canon.d/design.yaml → components.list（与 miniprogram/components/s-* 双向一致）
    - 接入状态：编译期实时扫 miniprogram/pages/**/*.wxml，统计每个 <s-*> 出现的页面数
      事实源在代码目录（非 canon），每次 --compile 自动重算，无需手抄。
    """
    import glob
    comps = d["design"]["components"]
    comp_list = comps.get("list", [])
    pages_dir = os.path.join(REPO_ROOT, "miniprogram", "pages")
    adopt = {c: 0 for c in comp_list}
    re_s = re.compile(r"<(s-[a-z0-9-]+)")
    for wxml in glob.glob(os.path.join(pages_dir, "**", "*.wxml"), recursive=True):
        found = set(re_s.findall(open(wxml, encoding="utf-8").read()))
        for c in found:
            if c in adopt:
                adopt[c] += 1
    L = [
        "> 组件清单 + 接入状态（机器生成 · 唯一事实源 `canon.d/design.yaml → components`；接入页数编译期扫 `miniprogram/pages/**/*.wxml` 实时统计，非手写）。",
        "",
        "| 组件 | 接入页 | 状态 |",
        "|---|---|---|",
    ]
    for c in comp_list:
        n = adopt.get(c, 0)
        L.append(f"| `{c}` | {n} | {'已接入' if n > 0 else '未接入'} |")
    adopted = sum(1 for c in comp_list if adopt.get(c, 0) > 0)
    L.append("")
    L.append(f"**接入汇总**：{comps.get('count', len(comp_list))} 个组件中 {adopted} 个已接入真实页面，{len(comp_list) - adopted} 个未接入。")
    return "\n".join(L)


def _block_contrast_matrix(d):
    """迁移手册第二节：三向对照矩阵（块级注入，机器生成）。

    杀掉「对照矩阵规范列 ↔ 视觉规范章节号」的双源漂移：
    - 映射源：唯一来自 canon.d/design.yaml → design.contrastMatrix（方案B SSOT）
    - 规范列：specDomain（主题域语义标签，不绑定会随版本重写的精确章节号 §7.x/§9）
    - 接入状态：编译期实时扫 miniprogram/pages/**/*.wxml 统计（与 §六 同源，零漂移）
    - 组件列：来自 canon（须 ∈ components.list，pytest 守卫）
    validate_design 规则⑩ 校验 specDomain 在视觉规范.md 标题中真实存在（fail-closed）。
    """
    import glob
    matrix = d["design"].get("contrastMatrix", [])
    comp_list = set(d["design"]["components"].get("list", []))
    # 实时扫 wxml：组件 → 接入页数
    adopt = {}
    re_s = re.compile(r"<(s-[a-z0-9-]+)")
    pages_dir = os.path.join(REPO_ROOT, "miniprogram", "pages")
    for wxml in glob.glob(os.path.join(pages_dir, "**", "*.wxml"), recursive=True):
        for c in set(re_s.findall(open(wxml, encoding="utf-8").read())):
            adopt[c] = adopt.get(c, 0) + 1

    def status_of(comp):
        # 兼容 custom-tab-bar 等非 s-* 组件：查其目录是否存在 + 是否被页面引用
        if comp.startswith("s-"):
            return "已接入" if adopt.get(comp, 0) > 0 else "未接入"
        # custom-tab-bar 视为已接入（TabBar 实现）
        return "已接入" if comp == "custom-tab-bar" else "未接入"

    L = [
        "> 三向对照矩阵（机器生成 · 唯一事实源 `canon.d/design.yaml → design.contrastMatrix`；",
        "> 规范列为主题域语义标签，不绑定会随版本变更的精确章节号；接入状态编译期扫 `miniprogram/pages/**/*.wxml` 实时统计，非手写）。",
        "",
        "| 参考稿 section | 规范主题域（见视觉规范.md） | 小程序组件 | 状态 |",
        "|---|---|---|---|",
    ]
    for row in matrix:
        section = row.get("section", "")
        spec = row.get("specDomain", "")
        comps = row.get("components", [])
        comp_cells = "、".join("`%s`" % c for c in comps) if comps else "（demo 展示，无独立组件）"
        # 单行状态：若多个组件，任一已接入即标记已接入（矩阵行级语义）
        if comps:
            st = "已接入" if any(status_of(c) == "已接入" for c in comps) else "未接入"
        else:
            st = "—"
        L.append(f"| {section} | {spec} | {comp_cells} | {st} |")
    return "\n".join(L)


def _block_core_tokens(d):
    """核心 token 契约值（块级注入）。"""
    ct = d["design"]["coreTokens"]
    L = ["| 分组 | token 契约值 |", "|---|---|"]
    for group, toks in ct.items():
        cells = "、".join("`--%s`=%s" % (k, v) for k, v in toks.items())
        L.append(f"| {group} | {cells} |")
    return "\n".join(L)


def _block_demo_catalog(d):
    """组件分类口径表（块级注入：组件库设计 §6.3 组件分类）。

    数据唯一来自 canon.d/design.yaml → components.categories（组件原生分类：通用件/业务件/调试件，
    业务组件单独成类；全部 ∈ components.list——validate_design 规则④ + test_components 守卫）。
    说明：本库**无「demo 分区」概念**——组件自带脱离业务/脱离 demo 的原生分类，demo 页
    仅按此分类渲染（gen_component_demo.py 读同一 categories 生成分区与 TOC）。杀掉
    「组件库文档手写分类表 ↔ canon」的双源漂移（组件增减/改名/改分类自动反映）。
    """
    cats = d["design"]["components"].get("categories", {})
    L = [
        "> 组件分类口径（机器生成 · 唯一事实源 `canon.d/design.yaml → components.categories`）：",
        "> 组件自带脱离业务、脱离 demo 的原生分类，业务组件单独成类；**无独立 demo 分区概念**，",
        "> `component-demo-v3.1.html` 即按此分类渲染分区与目录。",
        "",
        "| 分类 | 组件数 | 组件 |",
        "|---|---|---|",
    ]
    for gname, comps in cats.items():
        cells = "、".join("`%s`" % c for c in comps)
        L.append(f"| {gname} | {len(comps)} | {cells} |")
    return "\n".join(L)


def _block_code_stats(d):
    """代码规模统计（块级注入：系统架构 §整体拓扑）。

    这 4 个数字的事实源在代码目录（不在 canon），每次 --compile 自动扫描：
    - 小程序页面数 = miniprogram/app.json → pages.length
    - admin-web 页面数 = admin-web/src/pages/ 目录 .vue 文件数
    - server 控制器数 = server/app/controllers/ 目录 .ts 文件数
    - server 定时任务数 = server/app/tasks/ 目录 .ts 文件数
    - custom-tab-bar tab 数与文案 = miniprogram/app.json → tabBar.list（2026-08-23 修复：曾写死「四 Tab」实为 5）

    统计事实源 = server/ 代码目录（控制器、任务、页面）。
    """
    import json

    # 1. 小程序页面数 + tabBar
    app_json_path = os.path.join(REPO_ROOT, "miniprogram", "app.json")
    with open(app_json_path, encoding="utf-8") as f:
        app = json.load(f)
    mp_pages = len(app.get("pages", []))
    tab_list = app.get("tabBar", {}).get("list", [])
    tab_texts = [t.get("text", "?") for t in tab_list] or ["（无 tabBar）"]
    tab_brief = f"{len(tab_list)} Tab（{'/'.join(tab_texts)}）"

    # 2. admin-web 页面数（.vue 文件）
    aw_pages_dir = os.path.join(REPO_ROOT, "admin-web", "src", "pages")
    aw_pages = len([x for x in os.listdir(aw_pages_dir) if x.endswith(".vue")])

    server_ctrl_dir = os.path.join(REPO_ROOT, "server", "app", "controllers")
    if os.path.isdir(server_ctrl_dir):
        server_ctrls = len([f for f in os.listdir(server_ctrl_dir) if f.endswith(".ts")])
    else:
        server_ctrls = "N/A (server 目录未就绪)"

    server_service_dir = os.path.join(REPO_ROOT, "server", "app", "services")
    if os.path.isdir(server_service_dir):
        server_services = len([d for d in os.listdir(server_service_dir) if os.path.isdir(os.path.join(server_service_dir, d)) and not d.startswith(".")])
    else:
        server_services = 0

    server_tasks_dir = os.path.join(REPO_ROOT, "server", "app", "tasks")
    if os.path.isdir(server_tasks_dir):
        server_tasks = len([f for f in os.listdir(server_tasks_dir) if f.endswith(".ts")])
    else:
        server_tasks = 0

    # 5. 组件库计数（canon 唯一真源）
    comp_count = d["design"]["components"].get("count", "?")

    lines = [
        f"- **微信小程序（miniprogram）**：**{mp_pages}** 页面，custom-tab-bar {tab_brief}，组件库 s-* **{comp_count}** 个（canon 派生唯一事实源，见 [组件库设计-V3.1](/design/小程序端/组件库设计-V3.1) §二 GEN:BLOCK components），自研组件无第三方 UI 依赖（TDesign 已移除，见 [组件库设计-V3.1](/design/小程序端/组件库设计-V3.1)），雾感点墨主题 V3.1（现行版本见 [术语与版本](/system/术语与版本)）",
        f"- **Web 后台（admin-web）**：Vue3 + Vite + TS + TDesign + ECharts，**{aw_pages}** 页面，hash 路由，零配置刷新支持",
        f"- **新后端（server/，AdonisJS）**：**{server_ctrls}** 控制器，**{server_services}** 服务目录，**{server_tasks}** 定时任务",
        "",
        "> 代码规模统计（**自动扫描 · 唯一事实源 = 代码目录**；改代码后跑 `python tools/build_docs.py --compile` 刷新）：",
        "",
        "| 模块 | 统计项 | 数量 | 事实源 |",
        "|---|---|---|---|",
        f"| 微信小程序（miniprogram） | 页面 | {mp_pages} | `miniprogram/app.json` → `pages.length` |",
        f"| 微信小程序（miniprogram） | tabBar | {len(tab_list)}（{'/'.join(tab_texts)}） | `miniprogram/app.json` → `tabBar.list` |",
        f"| Web 后台（admin-web） | 页面（`.vue`） | {aw_pages} | `admin-web/src/pages/` 目录 |",
        f"| 新后端（server/，AdonisJS） | 控制器 | {server_ctrls} | `server/app/controllers/` 目录 |",
        f"| 新后端（server/，AdonisJS） | 服务目录 | {server_services} | `server/app/services/` 子目录 |",
        f"| 新后端（server/，AdonisJS） | 定时任务 | {server_tasks} | `server/app/tasks/` 目录 |",
        f"| 组件库 | s-* 组件 | {comp_count} | `canon.d/design.yaml` → `components.count` |",
    ]
    return "\n".join(lines)


def _block_mp_pages(d):
    """小程序页面清单（块级注入：系统架构 §9.1）。

    事实源 = 代码（非 canon）：
      - 页面路径 = miniprogram/app.json → pages[]
      - 页面标题 = 对应 pages/<path>.json → navigationBarTitleText（缺省显示 —）
    每次 --compile 实时扫描，杀「加了页面但文档没跟上」的漂移（曾 35→33 页）。
    表不含「状态」列（现状全已上线，零信息量，2026-08-23 拍板删除）。
    """
    import json

    app_path = os.path.join(REPO_ROOT, "miniprogram", "app.json")
    with open(app_path, encoding="utf-8") as f:
        pages = json.load(f).get("pages", [])

    def _title(page):
        jp = os.path.join(REPO_ROOT, "miniprogram", page + ".json")
        try:
            with open(jp, encoding="utf-8") as f:
                return json.load(f).get("navigationBarTitleText") or "—"
        except Exception:
            return "—"

    L = ["> 页面清单由 `miniprogram/app.json` 的 `pages[]` 自动生成（标题取自各页面 `*.json` 的 `navigationBarTitleText`）。", ""]
    L.append("| 页面路径 | 页面标题 |")
    L.append("|---|---|")
    for p in pages:
        L.append(f"| `{p}` | {_title(p)} |")
    return "\n".join(L).rstrip("\n")


def _block_admin_pages(d):
    """admin-web 页面清单（块级注入：系统架构 §9.4）。

    事实源 = admin-web/src/router/index.ts（路由注册表，单一事实源）：
      - 页面 = meta.title（后台导航标题）
      - 路由 = path
      - 文件 = import 的 *.vue（从 routes 定义推导）
    每次 --compile 实时解析路由文件，杀「后台加了页但文档没跟上」的漂移（曾 18→20）。
    无「状态」列（2026-08-23 拍板删除，全已上线零信息量）。
    """
    router_path = os.path.join(REPO_ROOT, "admin-web", "src", "router", "index.ts")
    with open(router_path, encoding="utf-8") as f:
        src = f.read()

    # 匹配 { path: '...', name: '...', component: () => import('../pages/XxxView.vue'), meta: { title: '...' } }
    pat = re.compile(
        r"\{\s*path\s*:\s*'([^']+)'[^}]*?import\('\.\./pages/([A-Za-z0-9_/]+\.vue)'\)[^}]*?title\s*:\s*'([^']*)'",
        re.S,
    )
    rows = [
        (m.group(3), m.group(1), m.group(2))
        for m in pat.finditer(src)
        if not m.group(1).startswith("login")  # LoginView 无 meta.title（public），不列
    ]
    # login 走 public 段（无 layout/meta.title），单独剔除后按 title 排序
    rows = sorted(rows, key=lambda r: r[0])

    L = ["> 页面清单由 `admin-web/src/router/index.ts` 路由注册表自动生成（页面=导航标题，路由=path，文件=组件）。", ""]
    L.append("| 页面 | 路由 | 文件 |")
    L.append("|---|---|---|")
    for title, path, fname in rows:
        L.append(f"| {title} | `/admin/{path.lstrip('/')}` | `{fname}` |")
    return "\n".join(L).rstrip("\n")


def _block_collections_arch(d):
    """集合清单（块级注入：系统架构 §3.1）。

    事实源 = canon 的 data.collections 命名空间（field 级 SSOT，唯一集合事实源）＝
      `canon.d/data.collections.yaml` 主份 ＋ 各拆分域份（`data.<域>.collections.yaml`）合并装配。
    列：集合名 + 作用域（team_scoped/owner_scoped/平台级）+ 备份 + 业务导出。
    「用途说明」不在此手写——字段级口径见 docs/data/字段口径.md / COLLECTION_FIELDS.md。
    表不含「状态」列（2026-08-23 拍板删除，全已上线零信息量）。
    """
    import sys
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon

    cols = load_canon().model_dump()["data"]["collections"]
    L = ["> 集合清单由 canon 的 `data.collections` 命名空间自动生成（唯一集合事实源＝`canon.d/data.collections.yaml` 主份 ＋ 各拆分域份合并装配）；字段级口径见 [docs/data/字段口径.md](../data/字段口径.md)。", ""]
    L.append("| 集合 | 作用域 | 备份 | 业务导出 |")
    L.append("|---|---|---|---|")
    for name in sorted(cols):
        c = cols[name]
        scope = "🔒 店铺" if c.get("team_scoped") else ("👤 老板" if c.get("owner_scoped") else "平台")
        bak = "✅" if c.get("backup") else "—"
        exp = "✅" if c.get("business_export") else "—"
        L.append(f"| `{name}` | {scope} | {bak} | {exp} |")
    return "\n".join(L).rstrip("\n")


def _cron_readable(expr):
    """把 cron 表达式简化为易读时间。

    三种段数并存，必须分开处理（否则 5 段会被当 7 段静默放行、文档只剩表达式）：
      - 5 段 `分 时 日 月 周`、6 段 `秒 分 时 日 月 周`（croner，server/app/tasks 现行）
      - 7 段（秒 分 时 日 月 周 年）
    """
    parts = expr.split()
    sec = None
    if len(parts) == 6:
        sec, parts = parts[0], parts[1:]
    if len(parts) == 7:
        sec, parts = parts[0], parts[1:7]
    if len(parts) != 5:
        return expr
    minute, hour, dom, mon, dow = parts
    if sec not in (None, "0"):
        if sec.startswith("*/"):
            return f"每 {sec[2:]} 秒"
        return expr
    if minute.startswith("*/") and hour == "*" and dom == "*" and mon == "*" and dow == "*":
        return f"每 {minute[2:]} 分钟"
    if minute == "0" and hour == "*":
        return "每小时整点"
    if minute.isdigit() and hour.isdigit():
        if dom == "1" and mon == "*":
            return f"每月 1 日 {int(hour):02d}:{int(minute):02d}"
        if dow.isdigit():
            return f"每周{['日','一','二','三','四','五','六'][int(dow)]} {int(hour):02d}:{int(minute):02d}"
        if dom == "*" and mon == "*":
            return f"每日 {int(hour):02d}:{int(minute):02d}"
    return expr


_TASK_HEAD_DESC = re.compile(r"^//\s*server/\S+\s+[—-]\s*(.+)$")
_TASK_COMMENT_SKIP = re.compile(
    r"(server/|schedule|适配|方案|场景|为什么|设计|触发点|注意|⚠️|20\d\d|@|-)"
)


def _task_desc(text, limit=48):
    """取任务职责：优先文件头 `// <path> — <desc>` 约定，否则首个描述性中文注释行。

    指针类/背景类注释行（方案链接、场景铺陈）不作职责，避免说明列变成第二份方案索引。
    """
    lines = text.split("\n")
    head = lines[0].strip() if lines else ""
    m = _TASK_HEAD_DESC.match(head)
    desc = m.group(1).strip() if m else ""
    if not desc:
        for line in lines[:16]:
            s = line.strip()
            if not s.startswith("//"):
                continue
            s = s.lstrip("/").strip()
            if not s or not re.search(r"[一-鿿]", s):
                continue
            if _TASK_COMMENT_SKIP.match(s):
                continue
            desc = s
            break
    if not desc:
        return "（见文件头注释）"
    desc = desc.replace("|", "\\|")
    if len(desc) > limit:
        cut = desc[:limit]
        for sep in ("；", "。（", "，", " "):
            i = cut.rfind(sep)
            if i > limit * 0.6:
                cut = cut[:i]
                break
        desc = cut + " …"
    return desc


def _block_cron(d):
    """cron / 定时任务清单（块级注入：系统架构 §6.2）。

    事实源 = `server/app/tasks/*.task.ts` 的 `static options: TaskOptions = { schedule, lock }`
    声明本身（同进程调度器按此注册，见 server/config/scheduler.ts）。
    `_utils.ts` / `*-helpers.ts` 非任务，不进表。
    （2026-09-17 改造：原只列文件名 + 空说明，任务增删与表达式全靠人抄，
      曾出现「文档写 9 个、实物 16 个」的散文数字漂移。）
    """
    server_tasks_dir = os.path.join(REPO_ROOT, "server", "app", "tasks")
    if not os.path.isdir(server_tasks_dir):
        return "（server/app/tasks/ 目录不存在或尚未就绪）"
    task_files = sorted([f for f in os.listdir(server_tasks_dir) if f.endswith(".task.ts")])
    if not task_files:
        return "（server/app/tasks/ 下未扫到 *.task.ts）"

    rows = []
    for fn in task_files:
        with open(os.path.join(server_tasks_dir, fn), encoding="utf-8") as f:
            text = f.read()
        # 只读 options 块：文件头注释里也会复述 schedule，禁当事实源
        opt = re.search(r"static options: TaskOptions = \{([^}]*)\}", text, re.S)
        body = opt.group(1) if opt else ""
        m = re.search(r"schedule:\s*'([^']+)'", body)
        expr = m.group(1) if m else ""
        locked = "lock:true" in body.replace(" ", "")
        models = len(set(re.findall(r"from '\.\./models/(\w+)\.js'", text)))
        rows.append((fn, expr, locked, models, _task_desc(text)))

    scheduled = [r for r in rows if r[1]]
    L = [
        f"> 清单与表达式由本块从 `server/app/tasks/*.task.ts` 的 `static options.schedule` 声明实时扫描生成："
        f"共 **{len(rows)} 个任务**（{len(scheduled)} 个带 cron、{len(rows) - len(scheduled)} 个仅事件/手工触发）。",
        "",
        "| 任务 | schedule 声明 | 实际含义 | 防重叠锁 | 依赖模型数 | 职责（取自文件头注释） |",
        "|---|---|---|---|---|---|",
    ]
    for fn, expr, locked, models, desc in rows:
        stem = fn[: -len(".task.ts")]
        when = _cron_readable(expr) if expr else "仅事件/手工触发"
        L.append(
            f"| `{stem}` | `{expr or '—'}` | {when} "
            f"| {'✅' if locked else '—'} | {models} | {desc} |"
        )
    L += [
        "",
        "> 锁列由 `@adonisjs/lock` 提供（TTL 见 `server/config/scheduler.ts` 的 `lockDuration`）；"
        "时区、手工触发与告警口径见 [定时任务](/ops/定时任务)。",
    ]
    return "\n".join(L).rstrip("\n")


REGISTRY_PATH = "server/app/api/registry.ts"


def _registry_object(src, name):
    """取 `export const <name> ... = { ... }` 的对象体（按花括号配平，跳过字符串/注释）。"""
    m = re.search(r"export const %s[^=]*=\s*\{" % name, src)
    if not m:
        raise RuntimeError(f"registry.ts 未找到 `export const {name}`")
    start = m.end() - 1
    depth = 0
    pos = start
    n = len(src)
    while pos < n:
        c = src[pos]
        if c == "/" and src[pos + 1:pos + 2] == "/":
            e = src.find("\n", pos)
            pos = n if e < 0 else e
            continue
        if c == "`" or c in "'\"":
            q = c
            e = pos + 1
            while e < n:
                if src[e] == "\\":
                    e += 2
                    continue
                if src[e] == q:
                    break
                e += 1
            pos = e + 1
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return src[start + 1:pos]
        pos += 1
    raise RuntimeError(f"registry.ts 的 `{name}` 花括号未配平（生成器拒绝猜测边界）")


def _registry_keys(obj_body):
    """收集对象体中**顶层**的键名（引号键与裸标识符键都支持，嵌套键不计）。"""
    keys = []
    depth = 0
    for line in obj_body.split("\n"):
        pos, n = 0, len(line)
        at_start = True
        found = None
        while pos < n:
            c = line[pos]
            if c == "/" and line[pos + 1:pos + 2] == "/":
                break
            if c in "'\"":
                q = c
                e = pos + 1
                while e < n:
                    if line[e] == "\\":
                        e += 2
                        continue
                    if line[e] == q:
                        break
                    e += 1
                token, nxt = line[pos + 1:e], e + 1
            elif c.isalnum() or c in "_$":
                e = pos
                while e < n and (line[e].isalnum() or line[e] in "_$"):
                    e += 1
                token, nxt = line[pos:e], e
            else:
                if c in "{[(":
                    depth += 1
                elif c in "}])":
                    depth -= 1
                if c not in " \t":
                    at_start = False
                pos += 1
                continue
            rest = line[nxt:].lstrip()
            if depth == 0 and at_start and rest.startswith(":"):
                found = token
            if c in "{[(":
                depth += 1
            elif c in "}])":
                depth -= 1
            pos = nxt
            at_start = False
        if found is not None:
            keys.append(found)
    return keys


def _block_action_registry_stats(d):
    """action 注册表规模（块级注入：系统架构 §6.4）。

    事实源 = registry.ts 四张登记表的**顶层键计数**（同 test_d06 的解析口径：
    表体配平后逐行取 depth==0 的键）。文档只写职责，规模一律由本块派生。
    """
    path = os.path.join(REPO_ROOT, REGISTRY_PATH)
    if not os.path.isfile(path):
        return f"（未找到 {REGISTRY_PATH}）"
    with open(path, encoding="utf-8") as f:
        src = f.read()
    meta = _registry_keys(_registry_object(src, "ACTION_META"))
    handler = _registry_keys(_registry_object(src, "ACTION_TO_HANDLER"))
    module = _registry_keys(_registry_object(src, "ACTION_TO_MODULE"))
    idparam = _registry_keys(_registry_object(src, "ACTION_ID_PARAM"))
    if not meta or not module:
        raise RuntimeError("registry.ts 解析结果为空（生成器 fail-closed，拒绝产出空表）")
    return (
        f"> 实测规模（由 `action_registry_stats` 块解析 `{REGISTRY_PATH}` 表体顶层键，"
        f"`build_docs.py --compile` 刷新，**禁手写副本**）："
        f"`ACTION_META` **{len(meta)}** 个 action · "
        f"`ACTION_TO_HANDLER` **{len(handler)}** 条显式映射 · "
        f"`ACTION_TO_MODULE` **{len(module)}** 个域前缀 · "
        f"`ACTION_ID_PARAM` **{len(idparam)}** 条路径参数登记。"
    )


def _bytes_or_text(x):
    return x.decode("utf-8") if isinstance(x, bytes) else x


def _block_rbac_roles(d):
    """RBAC 三层模型（块级注入：系统架构 §5.1/§5.3）。

    事实源 = canon.d/data.rbac.yaml（RBAC 单一事实源，与 lib/auth.js 经 canon-rbac.generated.js 对齐）。
      - builtin_roles：内置角色（含区域主管 role_builtin_supervisor）
      - member_fallback_perms：成员兜底注入
      - all_perms：全量权限点（列表长度即「N 个权限点」的权威计数）
    每次 --compile 实时读取 canon，杀「角色/权限点增删但文档没跟上」的漂移
    （曾手写「老板/店长/店员」漏区域主管、写「20 点」而实际 20 点——注意以 all_perms 为准）。
    """
    # canon 为唯一真源：d["data"]["rbac"]（canon.d/data.rbac.yaml，canon_schema 已校验装配）
    rbac = d["data"].get("rbac") or {}
    builtin = rbac.get("builtin_roles") or []
    fallback = rbac.get("member_fallback_perms") or {}
    perms = rbac.get("all_perms") or []

    L = [
        f"> 角色模板 / 权限点由 `canon.d/data.rbac.yaml`（唯一真源，驱动 `lib/canon-rbac.generated.js` + [RBAC-矩阵总览](/testing/RBAC-矩阵总览) 表）自动生成；共 **{len(builtin)} 个内置角色** / **{len(perms)} 个权限点**。",
        "",
        "| 内置角色 | 权限点 | 说明 |",
        "|---|---|---|",
    ]
    for r in builtin:
        perms_s = "全部" if len(r.get("permissions", [])) >= len(perms) else ", ".join(r.get("permissions", []))
        L.append(f"| {r.get('name', '?')} | {perms_s} | {r.get('desc', '')} |")
    L.append("")
    L.append("**成员兜底注入（`member_fallback_perms`，仅当该店无任何角色授权记录时生效）**：")
    L.append("")
    L.append("| 身份 | 兜底权限 |")
    L.append("|---|---|")
    for ident, ps in fallback.items():
        L.append(f"| {ident} | {', '.join(ps)} |")
    return "\n".join(L).rstrip("\n")


def _block_notify_templates(d):
    """通知点清单（块级注入：系统架构 §6.2 尾部说明）。

    事实源 = canon.d/data.notify_types.yaml（通知点语义说明面，本块直接读 canon，不经 JS 生成物）。
    列：通知点 key + 用途 + 归属。
    每次 --compile 实时读取 canon，杀「通知点增删但文档没跟上」的漂移
    （曾手写「8 个」而 canon 实际 9 个，且列出的 expiry-remind 等不在登记内——内容错误）。
    键集真源 = canon.d/data.enums.yaml 的 notification_type 枚举；本表 key 集与该枚举 value 集
    逐名相等，双向由守卫钉死（tests/test_structural_governance.py::test_g2_notify_types_align_enum_keyset）。
    本域只登记通知点，不登记投递模板；微信侧实发通道为用工关系消息模板
    （canon.d/data.wx_employee_templates.yaml），运行期就绪判据 = wechatNotifyReady。
    """
    # canon 为唯一真源：d["data"]["notify_types"]（canon.d/data.notify_types.yaml，canon_schema 已校验装配）
    types = d["data"].get("notify_types") or []
    L = [
        f"> 通知点由 `canon.d/data.notify_types.yaml` 自动生成，共 **{len(types)} 个**；键集与 `canon.d/data.enums.yaml` 的 `notification_type` 枚举逐名相等（守卫钉死）；本域登记「发什么通知」，不含投递模板配置——微信侧实发走用工关系消息模板（`canon.d/data.wx_employee_templates.yaml`），就绪判据 `wechatNotifyReady`。",
        "",
        "| 类型 key | 用途 | 归属 |",
        "|---|---|---|",
    ]
    for t in types:
        L.append(f"| `{t.get('key','?')}` | {t.get('purpose','')} | {t.get('desc','')} |")
    return "\n".join(L).rstrip("\n")


def _block_api_lib(d):
    """后端控制器/服务清单（块级注入：系统架构 §6.1）。

    事实源 = server/app/controllers/ + server/app/services/。
    """
    ctrl_dir = os.path.join(REPO_ROOT, "server", "app", "controllers")
    if not os.path.isdir(ctrl_dir):
        return "（server/app/controllers/ 目录不存在或尚未就绪）"
    controllers = sorted([x[:-3] for x in os.listdir(ctrl_dir) if x.endswith(".ts")])
    L = [
        f"> 控制器清单由 `server/app/controllers/` 目录扫描自动生成，共 **{len(controllers)} 个**。",
        "",
        f"`{' / '.join(controllers)}`",
    ]
    return "\n".join(L).rstrip("\n")


def _make_design_token_block(name):
    """设计 token 块工厂（gen_design_tokens 渲染，按块名取正文）。"""
    def _b(d=None):
        import importlib
        mod = importlib.import_module("gen_design_tokens")
        text = mod.render_mp() if name.startswith("design_") else mod.render_admin()
        return _bytes_or_text(text.split(f"<!-- GEN:BLOCK {name} -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"))
    return _b


BLOCKS = {
    "state": _block_state,
    "env": _block_env,
    "design": _block_design,
    "collections": _block_collections,
    "relations": _block_relations,
    "rules": _block_rules,
    "capabilities": _block_capabilities,
    "rbac_roles": _block_rbac_roles,
    "themes": _block_themes,
    "components": _block_components,
    "component_tree": _block_component_tree,
    "component_apis": _block_component_apis,
    "migration_components": _block_migration_components,
    "contrast_matrix": _block_contrast_matrix,
    "core_tokens": _block_core_tokens,
    "known_issues": _block_known_issues,
    "demo_catalog": _block_demo_catalog,
    "code_stats": _block_code_stats,
    "project_tree": _block_project_tree,
    "mp_pages": _block_mp_pages,
    "admin_pages": _block_admin_pages,
    "collections_arch": _block_collections_arch,
    "cron": _block_cron,
    "action_registry_stats": _block_action_registry_stats,
    "rbac_roles": _block_rbac_roles,
    "design_tokens_signal": _make_design_token_block("design_tokens_signal"),
    "design_tokens_semantic": _make_design_token_block("design_tokens_semantic"),
    "design_tokens_env": _make_design_token_block("design_tokens_env"),
    "design_tokens_space": _make_design_token_block("design_tokens_space"),
    "design_tokens_font": _make_design_token_block("design_tokens_font"),
    "design_tokens_radius": _make_design_token_block("design_tokens_radius"),
    "design_tokens_shadow": _make_design_token_block("design_tokens_shadow"),
    "design_tokens_control": _make_design_token_block("design_tokens_control"),
    "admin_tokens_dark": _make_design_token_block("admin_tokens_dark"),
    "admin_tokens_light": _make_design_token_block("admin_tokens_light"),
    "admin_tokens_control": _make_design_token_block("admin_tokens_control"),
    "notify_templates": _block_notify_templates,
    "api_lib": _block_api_lib,
}

# 预格式块：body 是需保留空格/换行的字符画（树状结构等），注入时用
# <pre><code> 包裹，避免裸文本在 markdown 渲染中丢失缩进。非预格式块（表/列表）
# 保持裸文本交由 markdown 正常渲染。
PRE_BLOCKS = {"project_tree", "component_tree"}


# ---------------------------------------------------------------------------
# 原地块级注入收口清单：带 GEN:BLOCK 锚点的「跟踪手写散文文档」。
# 散文骨架（设计原则 / 切换机制 / 账户持久化等）人手维护、git 跟踪；
# 锚点区间内的表/清单是派生产物，由本引擎刷新（杀双源：canon + 代码事实源唯一）。
# path: 相对 REPO_ROOT。
# ---------------------------------------------------------------------------
INLINE_DOCS = [
    "docs/design/小程序端/主题系统.md",        # §4.3 主题白名单表 ← themes 块
    "docs/design/小程序端/组件库设计-V3.1.md",  # §二 组件对账权威 ← components 块；§三 API 规格 ← component_apis 块；§四 目录树 ← component_tree 块
    "docs/design/小程序端/组件迁移手册.md",     # §六 组件清单+接入状态 ← migration_components 块
    "docs/方案/2026-08-20-组件对比度审计报告.md",  # 尾部 已知债务登记 ← known_issues 块
    "docs/方案/2026-08-20-主题可视性审计报告.md",  # 尾部 已知债务登记 ← known_issues 块
    "docs/architecture/系统架构.md",            # §整体拓扑 代码规模统计 ← code_stats 块；§3.1 集合清单 ← collections_arch 块；§5.1/§5.3 RBAC 三层模型 ← rbac_roles 块；§6.1 lib 模块清单 ← api_lib 块；§6.2 cron ← cron 块 / 通知点清单 ← notify_templates 块；§9.1 页面清单 ← mp_pages 块；§9.4 admin-web 页面 ← admin_pages 块
]


def _resolve(d, path):
    cur = d
    for part in path.split("."):
        if isinstance(cur, dict):
            if part not in cur:
                raise KeyError(f"路径 {path} 中 {part} 不存在")
            cur = cur[part]
        else:
            raise KeyError(f"路径 {path} 中 {part} 不是映射")
    return cur


def _inject(text, d, label):
    """共享注入内核：先块级（GEN:BLOCK）后值级（{{var}}）。

    块锚点必须成对；未注册块名报错；块产物非空校验（fail-closed）。
    锚点标记本身保留在产物里（自描述：这块内容机器生成、可再生成）。
    """
    # 1) 块级注入：找成对区间，从第一个 OPEN 到第一个 CLOSE
    result = []
    i = 0
    while True:
        om = BLOCK_OPEN.search(text, i)
        if not om:
            result.append(text[i:])
            break
        cm = BLOCK_CLOSE.search(text, om.end())
        if not cm:
            raise ValueError(f"{label} 的 GEN:BLOCK {om.group(1)} 缺少闭合标记")
        name = om.group(1)
        if name not in BLOCKS:
            raise ValueError(f"{label} 引用未注册块: {name}")
        body = BLOCKS[name](d).rstrip("\n")
        if not body.strip():
            raise ValueError(f"块 {name} 产物为空——生成器未产出内容")
        # 预格式块（树状字符画等需保留空格/换行的内容）包 <pre><code>，
        # 避免裸文本在 markdown 渲染时丢失缩进、退化成无树形的纯文本。
        if name in PRE_BLOCKS:
            body_html = f"<pre class=\"canon-tree\"><code>{body}</code></pre>"
            cls = "canon-block canon-block--tree"
        else:
            body_html = body
            cls = "canon-block"
        result.append(text[i:om.start()])
        result.append(
            f"<!-- GEN:BLOCK {name} -->\n"
            f"<div class=\"{cls}\" data-gen=\"{name}\">\n"
            f"<span class=\"canon-block__flag\">⚙️ 机器生成 · canon 派生（{name}）</span>\n\n"
            f"{body_html}\n"
            f"</div>\n"
            f"<!-- /GEN:BLOCK -->"
        )
        i = cm.end()

    text = "".join(result)

    # 2) 值级注入：分两段处理——代码块内只替换纯值（无 span，避免 HTML 标签在
    #    fenced code 里不渲染显示为原始标签），代码块外用 span 包裹（⚡ 徽标 + hover）。
    def _sub_var_span(m):
        path = m.group(1)
        try:
            v = _resolve(d, path)
        except KeyError as e:
            raise KeyError(f"{label} 占位符解析失败: {e}") from e
        # 值级图标：⚡ 由 CSS .canon-val::before 统一绘制（content:"⚡"），
        # 此处只输出纯值，避免「HTML 字面量 + 伪元素」双重 ⚡（见 custom.css）。
        return f"<span class=\"canon-val\" title=\"canon 派生值 · {path}\">{v}</span>"

    def _sub_var_code(m):
        """代码段（围栏 / 行内代码）内：纯值 ⚡ 无 span（marked 会转义 code span 里的 HTML）。

        解析失败**原样保留**而非抛错——判定档位用 body_only（已剔代码段），替换侧若仍对
        代码段 fail-loud，则「正文写一个真占位符、示例写一个假占位符」的文档整轮 --compile 崩，
        而代码段里的 `{{path}}` 按口径本就是语法示例（2026-09-25 收面批⑱ 定这条不对称）。
        """
        try:
            v = _resolve(d, m.group(1))
        except KeyError:
            return m.group(0)
        return f"⚡{v}"

    # 三类片段各自替换后原样拼回（无损切分见 md_code_scan.segments）：
    # 正文 span 包裹（⚡ 徽标 + hover 路径）且解析不了即报错；代码段纯值且解析不了即保留。
    return "".join(
        VAR_RE.sub(_sub_var_span if kind == "prose" else _sub_var_code, seg)
        for kind, seg in md_code_scan.segments(text)
    )


def render_template(tpl_path, d):
    """渲染单个模板 → 产物文本（顺序：块级 → 值级）。"""
    with open(tpl_path, "r", encoding="utf-8") as f:
        text = f.read()
    return _inject(text, d, os.path.basename(tpl_path))


def render_inline_file(path, d):
    """对跟踪的手写散文文档做块级/值级注入（返回新文本，不写盘）。

    无 GEN:BLOCK / {{var}} 锚点的文档返回 None（纯手写，原样复制即可）。
    锚点判定用 _body_only（剔围栏/行内代码）——`{{path}}` 等语法示例不触发注入。
    """
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    body = _body_only(text)
    if "GEN:BLOCK" not in body and "{{" not in body:
        return None
    return _inject(text, d, os.path.relpath(path, REPO_ROOT))


def render_generated(d):
    """从板块目录整篇块模板渲染 5 份机器文档 → {产物相对路径: 文本}，不落盘。

    「整篇」= 块覆盖面积 100%（V1 §5.2）：模板是板块目录下的户籍文件（git 跟踪），
    内含覆盖全篇的 GEN:BLOCK 锚点；产物 = docs_dist/<板块>/<名>.md（git 不跟踪）。
    """
    out = {}
    for tpl_src, rel in GEN_TPL:
        tpl = os.path.join(REPO_ROOT, tpl_src)
        if not os.path.isfile(tpl):
            raise ValueError(f"整篇块模板缺失: {tpl}")
        with open(tpl, "r", encoding="utf-8") as f:
            text = f.read()
        out[rel] = _inject(text, d, os.path.basename(tpl_src))
    return out


# 散文遍历时跳过的目录（旧产物目录不进 docs_dist 散文树；整篇模板源已在 GEN_TPL 单列）
_TREE_SKIP_DIRS = {"generated", "out", "docs_dist", "templates"}


def inject_banner(text, tool, sha=None, rel=""):
    """给机器生成文档文本加 🔄 文件级横幅（GEN:META + GEN:BANNER）。

    供两种场景复用：
      - render_tree 镜像代码资产层机器文档（GENERATED_DOCS）时；
      - serve_docs 动态补生成覆盖矩阵/SSOT 到 docs_dist/ 时。
    横幅含时间戳，故新鲜度比对一律走 _strip_meta（不参与内容判定）。
    """
    import datetime
    now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8)))
    stamp = now.strftime("%Y-%m-%dT%H:%M:%S+08:00")
    sha = sha or _canon_sha()
    return (
        f"<!-- GEN:META source-sha={sha} generated={stamp} tool={tool} rel={rel} -->\n"
        f"<!-- GEN:BANNER -->\n"
        f"<div class=\"canon-doc-banner\" role=\"note\">\n"
        f"  <span class=\"canon-doc-banner__icon\">🔄</span>\n"
        f"  <span class=\"canon-doc-banner__txt\">本页由 <code>{tool}</code> 自动生成 · 源 sha=<code>{sha}</code> · {stamp} · <strong>禁手改，改源重跑生成</strong></span>\n"
        f"</div>\n"
        f"<!-- /GEN:BANNER -->\n"
    ) + text


def render_tree(d, apply=True, only=None):
    """全量编译：docs/ 模板树 → docs_dist/ 产物树。

    - 散文（docs/ 下全部 .md，git 跟踪）：带 GEN:BLOCK/{{var}} 锚点走注入，纯手写原样复制 → docs_dist/<rel>
    - 整篇 5 份：板块目录模板（docs/<板块>/<名>.md，带 GEN:META 头）→ docs_dist/<板块>/<名>.md
    - 静态资源：docs/_docsify/、docs/assets/、docs/index.html → 复制到 docs_dist/ 对应位置

    apply=False：只返回 [(rel, 旧, 新, 是否漂移)]，不落盘（--compile-check 用）。
    apply=True ：漂移的写盘 docs_dist/。
    only        ：仅处理该相对路径（增量重编用）。
    """
    rows = []
    changed = 0

    def _write(dst_rel, new, add_meta=False, tool=None):
        """写 docs_dist/ 产物。

        add_meta=True 时注入 🔄 文件级横幅（GEN:META + GEN:BANNER）。
        tool 自定义生成器署名（代码资产层机器文档用，如 gen_action_index.py）；
        缺省 tool 用 build_docs.py（整篇户籍产物）。
        """
        nonlocal changed
        path = os.path.join(REPO_ROOT, dst_rel)
        old = None
        if os.path.isfile(path):
            with open(path, "r", encoding="utf-8") as f:
                old = f.read()
        if add_meta:
            tool_name = tool or "build_docs.py"
            new = inject_banner(new, tool_name, rel=dst_rel)
        # drift 判定：内容不同 ⇒ 漂移；或「本就该带 banner 但旧产物缺 banner」⇒ 也判漂移
        # （后者是加 banner 首编的过渡态：底层内容相同，但旧产物无 GEN:BANNER 必须补写）。
        drift = _strip_meta(old) != _strip_meta(new)
        if add_meta and old is not None and "GEN:BANNER" not in old:
            drift = True
        if drift and apply:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(new)
        if drift:
            changed += 1
        rows.append((dst_rel, old, new, drift))

    # 1) 整篇 5 份（模板渲染 + meta）
    if only is None:
        for rel, text in render_generated(d).items():
            _write(rel, text, add_meta=True)

    # 2) 散文全量（docs/ 下 .md，镜像到 docs_dist/，源 docs/ 永不写回）
    #    跳过 GEN_TPL 整篇模板源（已在步骤 1 渲染写盘，避免散文分支双写覆盖 GEN:META 头）
    #     修复：os.path.join 在 Windows 会产出混合分隔符路径（…\docs/architecture/RULES.md），
    #    与 os.walk 的全反斜杠路径字符串比较永不相等 → 跳过失效 → gen_rows 统计翻倍（整篇 5 计成 10）。
    #    两端 normpath 归一化后比较（产物内容不变——双写分支因 _strip_meta 比对 drift=False 本不落盘）。
    gen_tpl_srcs = {os.path.normpath(os.path.join(REPO_ROOT, tpl_src)) for tpl_src, _ in GEN_TPL}
    docs_root = os.path.join(REPO_ROOT, "docs")
    for dp, _dn, fns in os.walk(docs_root):
        rel_dir = os.path.relpath(dp, docs_root).replace(os.sep, "/")  # 相对 docs/ 根
        if any(seg in _TREE_SKIP_DIRS for seg in rel_dir.split("/")):
            continue
        for fn in fns:
            if not fn.endswith(".md"):
                continue
            full = os.path.join(dp, fn)
            if os.path.normpath(full) in gen_tpl_srcs:
                continue  # 整篇模板源由 render_generated 处理
            rel = fn if rel_dir == "." else rel_dir + "/" + fn  # 源 rel（docs/ 下）
            if only and rel != only:
                continue
            new = render_inline_file(full, d)
            if new is None:
                with open(full, "r", encoding="utf-8") as f:
                    new = f.read()
            # 代码资产层机器生成文档：镜像时统一点 🔄 机器生成横幅（tool 署名为生成器）。
            gen_tool = GENERATED_DOCS.get(rel)
            if gen_tool:
                _write("docs_dist/" + rel, new, add_meta=True, tool=gen_tool)
            else:
                _write("docs_dist/" + rel, new)  # 产物落 docs_dist/（与源分离）

    # 3) 静态资源复制（_docsify/assets/index.html；仅 apply=True 时同步）
    if apply:
        for name in ("_docsify", "assets"):
            src = os.path.join(docs_root, name)
            if os.path.isdir(src):
                dst = os.path.join(DIST_DIR, name)
                shutil.copytree(src, dst, dirs_exist_ok=True)
        src_html = os.path.join(docs_root, "index.html")
        if os.path.isfile(src_html):
            shutil.copy2(src_html, os.path.join(DIST_DIR, "index.html"))

    return rows, changed


def inline_all(d, apply=False, only=None):
    """兼容保留：散文块级注入的 `--check` 子集（等价 render_tree 的散文部分，不落盘）。

    原「写回源文件」语义已废除（源=模板、产物=docs_dist，源永不写回）。
    """
    rows, _ = render_tree(d, apply=apply, only=only)
    gen_rels = {rel for _, rel in GEN_TPL}
    return [r for r in rows if r[0] not in gen_rels], 0

def _canon_sha():
    """canon 源（canon.yaml + canon.d/*.yaml）内容哈希（前 10 位）。

    独立于 git：未提交状态下也反映真实源内容；文件缺失时跳过（纯 clone 缺 secrets
    不影响——secrets 不参与 canon.d 装配，本函数只扫公开事实源）。
    """
    import hashlib
    h = hashlib.sha256()
    for rel in _CANON_SRC:
        p = os.path.join(REPO_ROOT, rel)
        if os.path.isfile(p):
            with open(p, "rb") as f:
                h.update(rel.encode("utf-8"))
                h.update(f.read())
    return h.hexdigest()[:10]


def _with_meta(text, rel):
    """给整篇机器文档产物加头部元信息（新鲜度/源，方案 V1 §5.3 产物自描述）。

    - source-sha：canon 源内容哈希（读者一眼看出产物基于哪个 canon 状态生成）。
    - generated ：生成时刻（UTC+8，与仓库时区一致）。
    - tool      ：生成工具（build_docs.py 编译引擎）。
    meta 行在新鲜度比对时被 _strip_meta 剥离，不影响 --compile-check 幂等。
    """
    import datetime
    now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8)))
    stamp = now.strftime("%Y-%m-%dT%H:%M:%S+08:00")
    meta = f"<!-- GEN:META source-sha={_canon_sha()} generated={stamp} tool=build_docs.py rel={rel} -->\n"
    return meta + text


def _strip_meta(text):
    """剥离头部 GEN:META 行 + 可见横幅（比对新鲜度用；无则原样返回）。

    横幅含生成时间戳，若不剥离会导致每次编译都判为 drift（永不幂等）。
    """
    if text is None:
        return None
    text = BANNER_RE.sub("", text, count=1)
    return META_RE.sub("", text, count=1)


def compile_all(d, apply=True):
    """统一编译入口：docs/ 全模板 → docs_dist/（serve 启动 / 变动重编共用）。

    返回 (generated_rows, inline_rows, n_gen_changed, n_inline_changed)：
      generated_rows: 整篇 5 份的 [(rel, 旧文本|None, 新文本, 是否漂移)]
      inline_rows   : 散文注入的 [(rel, 旧, 新, 漂移)]
    apply=True 落盘 docs_dist/（整篇产物带 GEN:META 头部元信息）；apply=False 仅比对
    （剥离 meta 后比较，避免时间戳造成伪漂移——新鲜度只由内容决定）。
    """
    rows, changed = render_tree(d, apply=apply)
    gen_rels = set(render_generated(d).keys())
    generated_rows = [r for r in rows if r[0] in gen_rels]
    inline_rows = [r for r in rows if r[0] not in gen_rels]
    n_gen_changed = sum(1 for r in generated_rows if r[3])
    n_inline_changed = sum(1 for r in inline_rows if r[3])
    return generated_rows, inline_rows, n_gen_changed, n_inline_changed


def _report(d):
    """生成式收口覆盖率报告（--report）：模板树「手写/值级/块级/整篇」分布仪表盘。

    - 散文模板（docs/ 下 git 跟踪）：按注入档位分桶（手写 / 值级 {{var}} / 块级 GEN:BLOCK）。
    - 整篇块模板：板块目录 5 份（docs/<板块>/<名>.md git 跟踪户籍，产物 docs_dist/<板块>/ 不跟踪）。
    - 孤儿块检测：BLOCKS 注册表里「有渲染器但无模板锚点」的储备块（未来嵌表能力，
      非缺陷，提示）；反方向（锚点引未注册块）由 _inject fail-closed，此处确认。
    - 值级占位符正向解析由 tools/check_canon_refs.py 专职（不在此重复）。
    """
    EXCLUDE = ("/templates/", "/generated/", "/out/", "/archive/", "/品牌色探索/", "docs_dist")
    buckets = {"hand": [], "var": [], "block": []}
    total = 0
    for dp, _dn, fns in os.walk(os.path.join(REPO_ROOT, "docs")):
        for fn in fns:
            if not fn.endswith(".md"):
                continue
            full = os.path.join(dp, fn)
            rel = os.path.relpath(full, REPO_ROOT).replace(os.sep, "/")
            # 排除：模板/旧产物目录/归档/探索稿 + 代码资产层整篇生成物（*-generated.md，git 跟踪 + fresh 锁）
            if any(f in rel for f in EXCLUDE) or "-generated" in rel:
                continue
            with open(full, "r", encoding="utf-8") as fh:
                text = fh.read()
            total += 1
            # 判定用「剔除行内代码后的正文」——手册里描述机制的 `GEN:BLOCK`/`{{path}}`
            # 是语法示例，不是真实锚点/占位符（与 check_canon_refs._body_only 同口径）
            body = _body_only(text)
            if BLOCK_OPEN.search(body):
                buckets["block"].append(rel)
            elif VAR_RE.search(body):
                buckets["var"].append(rel)
            else:
                buckets["hand"].append(rel)

    # 孤儿块：注册了渲染器但模板树无锚点引用（储备能力，非缺陷）
    used = set()
    for dp, _dn, fns in os.walk(os.path.join(REPO_ROOT, "docs")):
        if "docs_dist" in dp or os.path.basename(dp) in ("templates", "generated", "out", "archive"):
            continue
        for fn in fns:
            if not fn.endswith(".md"):
                continue
            p = os.path.join(dp, fn)
            try:
                with open(p, "r", encoding="utf-8") as fh:
                    used |= set(BLOCK_OPEN.findall(fh.read()))
            except OSError:
                pass

    L = []
    L.append(f"散文模板（docs/ 下 git 跟踪）: {total} 篇")
    for key, label in (("hand", "手写（无注入锚点）"), ("var", "值级 {{path}}"), ("block", "块级 GEN:BLOCK")):
        n = len(buckets[key])
        pct = f"{n / total * 100:.0f}%" if total else "0%"
        L.append(f"  {label:<16} {n:>3} 篇（{pct}）")
        for rel in buckets[key][:8]:
            L.append(f"      · {rel}")
        if len(buckets[key]) > 8:
            L.append(f"      · … 等 {len(buckets[key]) - 8} 篇")
    L.append(f"整篇块模板（板块户籍，git 跟踪）: {len(GEN_TPL)} 份 → docs_dist/<板块>/（产物不跟踪）")
    L.append(f"块渲染器注册: {len(BLOCKS)} | 已用: {len(used)} | 储备（有渲染器无锚点）: {len(set(BLOCKS) - used)}")
    for s in sorted(set(BLOCKS) - used):
        L.append(f"      · {s}")
    return "\n".join(L)


def main():
    d = load_canon().model_dump()

    # --report：收口覆盖率仪表盘（不落盘、不改文件）
    if "--report" in sys.argv:
        print(_report(d))
        return 0

    # --compile-check：docs_dist 统一编译新鲜度比对（不写文件）
    if "--compile-check" in sys.argv:
        gen_rows, inline_rows, _, _ = compile_all(d, apply=False)
        stale = []
        for rel, old, new, drift in gen_rows:
            if drift:
                stale.append(rel + "（整篇机器文档漂移）")
        for rel, old, new, drift in inline_rows:
            if drift and new is not None:
                stale.append(rel + "（散文注入块漂移）")
        if stale:
            for s in stale:
                print(f"[build_docs] ❌ 已过期：{s}", file=sys.stderr)
            print("[build_docs] ❌ 编译产物与真源漂移：跑 `python tools/build_docs.py --compile`", file=sys.stderr)
            return 1
        print("[build_docs] ✅ docs_dist 整篇 + 散文注入全部新鲜")
        return 0

    # --check：仅散文注入块新鲜度比对（等价 --compile-check 的散文子集，pre-commit 用）
    if "--check" in sys.argv:
        stale = []
        inline_rows, _ = inline_all(d, apply=False)
        for rel, old, new, drift in inline_rows:
            if drift and new is not None:
                stale.append(rel + "（散文注入块漂移）")
        if stale:
            for s in stale:
                print(f"[build_docs] ❌ 已过期：{s}", file=sys.stderr)
            print("[build_docs] ❌ 散文注入块与真源漂移：跑 `python tools/build_docs.py --compile`", file=sys.stderr)
            return 1
        print("[build_docs] ✅ 散文注入块全部新鲜")
        return 0

    # --compile：统一编译（docs/ 全模板 → docs_dist/，落盘）
    if "--compile" in sys.argv:
        gen_rows, inline_rows, n_gen, n_inline = compile_all(d, apply=True)
        for rel, old, new, drift in gen_rows:
            mark = "🔁 重编译" if drift else "✅ 最新"
            print(f"[build_docs] {mark} {rel}")
        for rel, old, new, drift in inline_rows:
            mark = "🔁 刷新" if drift else "✅ 最新"
            print(f"[build_docs] {mark} {rel}")
        total = len(gen_rows) + len(inline_rows)
        changed = n_gen + n_inline
        print(f"[build_docs] ✅ 统一编译完成（整篇 {len(gen_rows)} / 散文 {len(inline_rows)}，刷新 {changed} / 共 {total}）")
        return 0

    # 默认 / --inline：等价 --compile（docs/ 全模板 → docs_dist/，兼容旧命令名）
    gen_rows, inline_rows, n_gen, n_inline = compile_all(d, apply=True)
    for rel, old, new, drift in gen_rows + inline_rows:
        mark = "🔁 刷新" if drift else "✅ 最新"
        print(f"[build_docs] {mark} {rel}")
    print(f"[build_docs] ✅ 统一编译完成（整篇 {len(gen_rows)} / 散文 {len(inline_rows)}，刷新 {n_gen + n_inline}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
