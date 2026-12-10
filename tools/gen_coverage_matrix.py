#!/usr/bin/env python3
"""生成二维覆盖矩阵报告（docs/testing/覆盖矩阵报告.md，机器生成物）。

矩阵：功能点（页面 × action）× 深度（L1 boot / L2 后端 / L2 前端 / L3 路径 / L4 真机）。

覆盖状态从测试代码自动提取；L2 拆两列（判据修正，2026-08-21）：
  - L2 后端（action 落库）：测试代码里有该 action 的**调用位**直调，两个证据源同等计：
      1. 小程序桥 `call('action', ...)`（tests/miniprogram/*.test.js，coverage-* 系列）；
      2. server Japa `api(token, 'action', body)`（server/tests/**/*.spec.ts）。
    两者收口到同一个 ApiController 与同一张 registry，故同强度；注释/用例名里出现动作名不算。
  - L2 前端（handler 驱动）：触发该 action 的 WXML 事件 handler 被 page.handler() 真实调用
    （page-driven 系列 runOps/PAGE_SPECS），代表「用户点按层」被驱动。

两列并存，让「后端 action 覆盖 ~99%」与「前端 handler 驱动 ~20%」的差距自曝——这正是
「测试声称全覆盖，小程序点一点就崩」的失真根源：旧 L2 只有后端半程，前端半程空白。

用法：
  python tools/gen_coverage_matrix.py            # 生成报告
  python tools/gen_coverage_matrix.py --check    # fresh 守卫对比，退出码 0=一致
"""
import re, os, glob, sys
from collections import defaultdict
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
#  效率批：去注释归口到单一实现（原逐字符版是全仓最大的纯 Python 热点：
# render() 单次 3.196s 里 1.686s＝53% 花在它上）。块扫描版实测 6.36×、省 84.3%，
# 且对全仓 5775 个 js/ts/wxml/vue 文件逐字节等价（验证件 scripts/tmp/verify_js_comment_strip.py）。
sys.path.insert(0, os.path.join(ROOT, "tools"))
from js_comment_strip import strip_comments as _strip_comments  # noqa: E402
TESTS = os.path.join(ROOT, "tests", "miniprogram")
SERVER_TESTS = os.path.join(ROOT, "server", "tests")
OUT = os.path.join(ROOT, "docs", "testing", "覆盖矩阵报告.md")


def _load_coverage_yaml():
    import yaml
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from canon_schema import load_canon
    return load_canon().model_dump()["data"]["coverage"]


def _handler_scan():
    """信 tools/gen_handler_drive.py 做 (页面, handler) 二元组精确驱动扫描。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import gen_handler_drive as g
    return g.scan()


def _scan_test_coverage():
    """扫描测试代码（剥离注释），提取 L1（页面 boot）/L2 后端（action 调用位）/L3（onLoad 参数）集合。

    L2 后端证据 = 小程序桥 `call('action')` ＋ server Japa `api(tok, 'action', body)`（见 _scan_server_actions）。
    """
    boot_pages = set()
    call_actions = set()
    onload_params = set()
    for test in glob.glob(os.path.join(TESTS, "*.test.js")):
        text = _strip_comments(open(test, encoding="utf-8").read())
        boot_pages.update(re.findall(r"rel:\s*'(pages/[a-zA-Z0-9_\-/]+)'", text))
        boot_pages.update(re.findall(r"loadPage\('(pages/[a-zA-Z0-9_\-/]+)'\)", text))
        call_actions.update(re.findall(r"call\('([a-zA-Z][a-zA-Z0-9_.]*)'", text))
        for m in re.finditer(r"onLoad\(\s*\{(.*?)\}\s*\)", text, re.S):
            onload_params.update(re.findall(r"([a-z_]+)\s*:", m.group(1)))
    call_actions.update(_scan_server_actions())
    return boot_pages, call_actions, onload_params


# server 侧 Japa 的 action 直调证据：`api(<token>, '<action>', <body>)` 的第二实参。
# 为什么算数：Japa 的 api() 与小程序桥的 call() 收口到同一个 ApiController → 同一张
#   registry → 同一套 vine 校验与落库，L2 后端列判的「后端 action 链路真跑过」证据同强度。
# 为什么只认调用位：注释与 test() 名称里大量出现动作名（如 PunchService.spec 顶部
#   与 L3 列 2026-09 那轮「假绿」修正同一条纪律（宁漏勿错，漏了显红）。
_SERVER_ACTION_RE = re.compile(r"\bapi[A-Za-z_]*\(\s*(?:[^,()]*?,\s*)?['\"]([a-zA-Z][a-zA-Z0-9_.]*)['\"]")


def _scan_server_actions():
    """扫 server/tests/**/*.spec.ts，收集 Japa 真实直调的 action 名集合。"""
    found = set()
    for spec in glob.glob(os.path.join(SERVER_TESTS, "**", "*.spec.ts"), recursive=True):
        found.update(_SERVER_ACTION_RE.findall(_strip_comments(open(spec, encoding="utf-8").read())))
    return found


def _scan_flow_evidence():
    """扫描测试源码，提取 L3 路径证据（取代旧全局 onload_params 布尔假绿）。

    证据按「页面 / 边」精确归因，宁漏勿错（杜绝跨页污染造出的假绿）：
      1. boot_pages  —— 被 rel / loadPage 加载过的页面（目标页能加载的前提）。
      2. nav_edges   —— 测试断言的跳转（带参 / 无参），归因 from 页（spec 块 rel 首字段）。
      3. page_onload —— 按页归因的 onLoad 参数注入（「目标页带这些参数能正确加载」）。

    旧判据 `bool(全局 onload_params)` 假绿机理：onload_params 是跨页共享的全局集合
    {expense_id,...team_id}——任一测试任一页出现过某参数名，33 页就全部「达标」。
    """
    import gen_handler_drive as gh

    boot_pages = set()
    nav_edges = []  # [{from_page, to_page, params:set}]
    page_onload = defaultdict(set)
    tok_re = re.compile(
        r"rel:\s*'(pages/[a-zA-Z0-9_\-/]+)'"
        r"|loadPage\(\s*'(pages/[a-zA-Z0-9_\-/]+)'\)"
        r"|(?:page\.)?onLoad\(\s*\{(.*?)\}\s*\)",
        re.S,
    )
    url_re = re.compile(r"/(pages/[a-zA-Z0-9_\-/]+)(?:\?([^'\"\s`]+))?")

    for test in glob.glob(os.path.join(TESTS, "*.test.js")):
        clean = _strip_comments(open(test, encoding="utf-8").read())
        boot_pages.update(re.findall(r"rel:\s*'(pages/[a-zA-Z0-9_\-/]+)'", clean))
        boot_pages.update(re.findall(r"loadPage\('(pages/[a-zA-Z0-9_\-/]+)'\)", clean))

        # 1) 跳转 URL 断言（带参/无参），归因 from（spec 块 rel 首字段，如 page-driven 系列）
        for m in re.finditer(r"rel:\s*'(pages/[a-zA-Z0-9_\-/]+)'", clean):
            rel = m.group(1)
            brace = clean.rfind("{", 0, m.start())
            if brace == -1 or clean[brace + 1:m.start()].strip() != "":
                continue  # rel 非首字段（flow 文件 rel 在 seed 之后），from 归因交给 onLoad 层
            body, _ = gh._balanced(clean, brace)
            for um in url_re.finditer(body):
                nav_edges.append({
                    "from_page": rel,
                    "to_page": um.group(1),
                    "params": set(re.findall(r"([a-z_]+)=", um.group(2) or "")),
                })

        # 2) 顺序游标归因 onLoad 参数：rel / loadPage 更新「当前页」，随后 onLoad 参数计入该页
        cur = None
        for m in tok_re.finditer(clean):
            if m.group(1) or m.group(2):
                cur = m.group(1) or m.group(2)
            elif cur is not None and m.group(3) is not None:
                page_onload[cur].update(re.findall(r"([a-z_]+)\s*:", m.group(3)))

        # 3) 逐行兜底归因（loadPage 风格文件）：URL 字面量与导航断言出现在**同一条源码行**
        #    （该行含 `__nav`，即测试真的在看 navigateTo/switchTab 的实参），且该行之前最近一次
        #    rel / loadPage 指向本页 ⇒ 记一条 nav_edge。宁漏勿错：缺 `__nav` 或 URL 任一不计，
        #    因此只有「测试断言了这次跳转」才会入账，不会把普通字符串提及当成路径证据。
        cur_line = None
        for line in clean.splitlines():
            m = tok_re.search(line)
            if m and (m.group(1) or m.group(2)):
                cur_line = m.group(1) or m.group(2)
            if cur_line is None or "__nav" not in line:
                continue
            for um in url_re.finditer(line):
                nav_edges.append({
                    "from_page": cur_line,
                    "to_page": um.group(1),
                    "params": set(re.findall(r"([a-z_]+)=", um.group(2) or "")),
                })

    return boot_pages, nav_edges, page_onload


def compute_coverage():
    """计算完整覆盖矩阵（单一事实源：render 与 coverage ratchet 闸共用，杜绝两套计算漂移）。

    返回 dict：
      - features / handlers / flows：canon 广度源（机器反推）
      - hscan：handler 驱动三级映射（gen_handler_drive.scan()）
      - rows：[(page, action, l1, l2_backend, l2_frontend, l3), ...]
      - driven_pairs / action_handlers：内部反向索引
      - totals：L1/L2b/L2f/L3 汇总 + l2f_applicable
    """
    cov = _load_coverage_yaml()
    boot_pages, call_actions, _onload_legacy = _scan_test_coverage()
    hscan = _handler_scan()
    _boot_pages, nav_edges, page_onload = _scan_flow_evidence()
    features = cov["features"]
    handlers = cov["handlers"]
    flows = cov["flows"]

    # (page, action) -> 触发它的 WXML handler 列表（反向映射，from canon handlers 段）
    action_handlers = defaultdict(list)
    for h in handlers:
        for a in h["actions"]:
            action_handlers[(h["page"], a)].append(h["handler"])

    # 前端已驱动 (page, handler) 二元组集合（精确归因）
    driven_pairs = set()
    for page, rows in hscan["pages"].items():
        for r in rows:
            if r["driven"]:
                driven_pairs.add((page, r["handler"]))

    total_l1 = total_l2b = total_l2f = 0
    l2f_applicable = 0  # 有 WXML handler 触发的 action 数（L2 前端列的分母）

    # ---- L3 流程边路径性判定（修正：取代全局 onload_params 布尔假绿） ----
    # 一条边 (from → to, params) 覆盖 = 三段 AND：
    #   to_booted：目标页被 rel/loadPage 加载过（能加载的前提）
    #   has_nav  ：测试断言了 from 页真实跳转到 to 页（A→B 真实发生，而非仅 B 能开）
    #   params_ok：flow.params ⊆（to 页 onLoad 注入参数 ∪ 该跳转断言携带参数）
    # 无参边（params=[]）params_ok 恒真，仍需 has_nav——「A 跳到 B」必须被断言，不能仅凭「B 能开」。
    nav_by_from = defaultdict(lambda: defaultdict(set))
    for e in nav_edges:
        nav_by_from[e["from_page"]][e["to_page"]] |= e["params"]

    flow_rows = []
    for fl in flows:
        from_page = fl["from_page"]
        to_page = fl["to_page"]
        params = set(fl["params"])
        to_booted = to_page in boot_pages
        has_nav = to_page in nav_by_from.get(from_page, {})
        avail = set(page_onload.get(to_page, set())) | nav_by_from[from_page].get(to_page, set())
        params_ok = params <= avail
        covered = to_booted and has_nav and params_ok
        flow_rows.append({
            "from_page": from_page,
            "to_page": to_page,
            "params": sorted(params),
            "covered": covered,
            "to_booted": to_booted,
            "has_nav": has_nav,
            "params_ok": params_ok,
        })

    # 页矩阵 L3 列口径：该页作为 from 的出边「全部覆盖」；无出边的页 → None（—）
    nodeps = defaultdict(list)   # from_page -> [打好布尔]
    for fr in flow_rows:
        nodeps[fr["from_page"]].append(fr["covered"])
    l3_by_page = {p: all(v) for p, v in nodeps.items()}

    rows = []
    for f in features:
        page = f["page"]
        for action in f["actions"]:
            l1 = page in boot_pages
            l2_backend = action in call_actions
            # L2 前端：触发该 action 的 handler 中至少一个被精确驱动；无 handler（生命周期内部触发）→ None
            hs = action_handlers.get((page, action), [])
            if hs:
                l2_frontend = any((page, h) in driven_pairs for h in hs)
                l2f_applicable += 1
                total_l2f += l2_frontend
            else:
                l2_frontend = None
            l3 = l3_by_page.get(page)  # None = 该页无出边；True/False = 该页出边全覆盖与否
            total_l1 += l1
            total_l2b += l2_backend
            rows.append((page, action, l1, l2_backend, l2_frontend, l3))

    l3_flows_covered = sum(1 for fr in flow_rows if fr["covered"])
    return {
        "features": features,
        "handlers": handlers,
        "flows": flows,
        "flow_rows": flow_rows,
        "l3_by_page": l3_by_page,
        "hscan": hscan,
        "rows": rows,
        "driven_pairs": driven_pairs,
        "action_handlers": action_handlers,
        "totals": {
            "l1": total_l1,
            "l2_backend": total_l2b,
            "l2_frontend": total_l2f,
            "l2f_applicable": l2f_applicable,
            "l3_flows_covered": l3_flows_covered,
            "l3_flows_total": len(flow_rows),
        },
    }


def _classify_undriven(h):
    """未驱动 handler 分类（稳定判据：按方法体行为而非脆弱的前缀）。

    优先级：A 含后端 action（最易一点就崩，且唯一能压 L2 前端 ratchet 欠账）
            > B 真机 API（simulate 只能 mock）
            > C 纯 UI 输入/弹层 / D 确认框回调 / E 跳转 / F 其他（本轮不补）。
    """
    if h.get("actions"):
        return "A_含后端action"
    if h.get("wx"):
        return "B_真机API"
    name = h["handler"]
    if name.startswith("_cf"):
        return "D_确认框回调"
    if name.startswith("go"):
        return "E_跳转"
    if re.match(r"^(on|open|close|toggle)", name):
        return "C_纯UI输入/弹层"
    return "F_其他"


def _render_undriven_backlog(hscan):
    """渲染「未驱动 handler 分类补测清单」章节（机器生成，随代码更新，不合手写双源）。"""
    cats = {
        "A_含后端action": {"pri": "🔴 P1", "note": "点下去直连后端，最易一点就崩；唯一能压 L2 前端 ratchet 欠账", "do": "本轮手写 page-driven spec"},
        "B_真机API":      {"pri": "🟡 P2", "note": "依赖 wx 真机能力，simulate 只能 mock", "do": "本轮手写 + override mock"},
        "C_纯UI输入/弹层": {"pri": "🟢 暂缓", "note": "单点价值低（占未驱动主体）", "do": "本轮不补"},
        "D_确认框回调":    {"pri": "🟢 暂缓", "note": "同 Behavior，跨页同名", "do": "本轮不补"},
        "E_跳转":         {"pri": "🟡 P2", "note": "能抓跳不存在/跳 tabBar 的回归 bug", "do": "本轮路由白名单清扫"},
        "F_其他":         {"pri": "🟡 P3", "note": "混合行为", "do": "本轮不补"},
    }
    bucket = {k: [] for k in cats}
    for page, prows in hscan["pages"].items():
        for r in prows:
            if r["driven"]:
                continue
            cat = _classify_undriven(r)
            bucket[cat].append((page, r["handler"], ",".join(r.get("actions", [])) or ",".join(r.get("wx", []))))

    out = [
        "",
        "## 未驱动 handler 分类补测清单（机器生成）",
        "",
        "> 按方法体行为对未驱动 handler 分类，标注补测优先级与触发 action。本表由 "
        "`tools/gen_coverage_matrix.py` 自动生成，随源码/测试演进更新，不手写（避免腐坏）。",
        "> A/B/E 三类为本轮补测范围（计划文件见 WorkBuddy 计划库 quantum-vortex-curie）；C/D/F 暂缓。",
        "",
        "| 分类 | 优先级 | 数量 | 补测动作 | 代表项（页面 \\| handler → action） |",
        "|---|---|---|---|---|",
    ]
    order = ["A_含后端action", "B_真机API", "E_跳转", "C_纯UI输入/弹层", "D_确认框回调", "F_其他"]
    for cat in order:
        items = bucket[cat]
        if not items:
            continue
        meta = cats[cat]
        # 代表项：取前 3 个，A 类全列（数量少且高价值）
        sample = items if cat == "A_含后端action" else items[:3]
        # 单元格里裸 `|` 会把一行拆成多列（本表表头 5 列、渲染成 8 列）——表格结构闸 S2 实测，须转义
        rep = "；".join(f"{p} \\| {h} → {a}" for p, h, a in sample)
        if len(items) > len(sample):
            rep += f" …（其余 {len(items) - len(sample)} 个）"
        out.append(f"| {cat} | {meta['pri']} | {len(items)} | {meta['do']} | {rep} |")
    total_undriven = sum(len(v) for v in bucket.values())
    out.append("")
    out.append(f"> 合计未驱动 {total_undriven} 个；A+B+E 本轮补测共 {len(bucket['A_含后端action']) + len(bucket['B_真机API']) + len(bucket['E_跳转'])} 个（E 含 1 个 goDemo→demo 演示页，业务内有效 E = {len(bucket['E_跳转']) - 1}）。")
    return out


def render():
    c = compute_coverage()
    features = c["features"]
    flows = c["flows"]
    flow_rows = c["flow_rows"]
    hscan = c["hscan"]
    rows = c["rows"]
    action_handlers = c["action_handlers"]
    driven_pairs = c["driven_pairs"]
    totals = c["totals"]
    total_l1 = totals["l1"]
    total_l2b = totals["l2_backend"]
    total_l2f = totals["l2_frontend"]
    l2f_applicable = totals["l2f_applicable"]
    l3_flows_covered = totals["l3_flows_covered"]
    l3_flows_total = totals["l3_flows_total"]
    n = len(rows)
    hs_sum = hscan["summary"]
    lines = [
        "# 测试覆盖矩阵（广度 × 深度）",
        "",
        "> 机器生成，禁手改。由 `tools/gen_coverage_matrix.py` 生成；改代码/测试后重跑。",
        "",
        f"- 功能点（页面 × action）：{len(features)} 页 / {n} 个操作",
        f"- 交互点（页面 × WXML handler）：{hs_sum['pages']} 页 / {hs_sum['handlers']} 个",
        f"- 流程边（跨页面跳转）：{l3_flows_total} 条",
        f"- 覆盖深度：L1 boot {total_l1}/{n} · L2 后端 {total_l2b}/{n} · "
        f"L2 前端 {total_l2f}/{l2f_applicable}（仅计有 handler 的操作） · "
        f"L3 路径 {l3_flows_covered}/{l3_flows_total}（按流程边逐条判定）",
        "",
        f"- **前端 handler 驱动率：{hs_sum['driven']}/{hs_sum['handlers']} = "
        f"{hs_sum['driven'] / hs_sum['handlers'] * 100:.1f}%**"
        f"（用户点按层真实驱动比例；后端 action 覆盖率高 ≠ 用户路径被测过）",
        f"- **业务驱动率（剔除 demo 演示页）：{hs_sum['biz_driven']}/{hs_sum['biz_handlers']} = "
        f"{hs_sum['biz_driven'] / hs_sum['biz_handlers'] * 100:.1f}%**"
        f"（demo 页 {hs_sum['exempt_handlers']} 个 handler 为组件演示非业务，已从分母剔除并单列，"
        f"避免系统性压低指标；豁免页清单见 canon.d/guards.yaml `drive_exempt_pages`）",
        "",
        "## 覆盖等级定义",
        "",
        "| 级别 | 断言 | 判定（本报告） |",
        "|---|---|---|",
        "| L1 boot | 页面能加载、data 形状对 | 测试有 `rel`/`loadPage` 覆盖该页面 |",
        "| L2 后端 | 后端 action 能执行、落库正确（后端逻辑层） | 测试有该 action 的调用位直调：小程序桥 `call('action')`（coverage-* 系列）或 server Japa `api(tok,'action',body)`（server/tests/**/*.spec.ts） |",
        "| L2 前端 | 用户点按 handler → call 整链被驱动（用户点按层） | 触发该 action 的 WXML handler 被 `page.handler()` 真实调用（page-driven 系列） |",
        "| L3 路径 | 用真实跳转走完 A→B（含参数） | 逐条流程边三段 AND：目标页可加载 + A→B 跳转被断言 + 参数齐备 |",
        "| L4 真机 | 渲染 WXML、真机行为 | 未实现（诚实标注空白） |",
        "",
        "> L2 拆两列是判据修正的核心：旧 L2 只覆盖「后端半程」，把「测试代码出现过 `call('action')` 字符串」",
        "> 当成「用户路径被走通」——前端半程（handler 被真实点按驱动）几乎空白却从未暴露。",
        ">",
        "> L3 从「页面级近似」（全局 onload 参数布尔）改为「流程边逐条」：旧判据 33 页全 boot + 全局出现过",
        "> 任一参数名就 119/119 全绿，48 条边从未参与判定——本表 L3 列现在按「该页出边是否全部覆盖」逐条结算。",
        "",
        "## 矩阵",
        "",
        "| 页面 | action | L1 | L2 后端 | L2 前端 | L3 | L4 |",
        "|---|---|---|---|---|---|---|",
    ]
    mark = lambda b: "✅" if b else "✗"
    for page, action, l1, l2b, l2f, l3 in rows:
        l2f_mark = "✅" if l2f else ("✗" if l2f is False else "—")
        l3_mark = "✅" if l3 else ("✗" if l3 is False else "—")
        lines.append(
            f"| {page} | {action} | {mark(l1)} | {mark(l2b)} | {l2f_mark} | {l3_mark} | ✗ |"
        )

    # 流程边驱动明细（L3 逐条判定，取代旧的全局 onload 参数假绿）
    lines += [
        "",
        "## 流程边驱动（from → to）",
        "",
        f"> {l3_flows_total} 条跨页跳转边逐条结算。覆盖 = 目标页可加载（boot）+ A→B 跳转被断言 + 参数齐备。",
        "> 未覆盖（✗）的边 = 「用户点下去会崩」的高危路径，是 L4 真机抽检与流程补测的候选源。",
        "",
        "| from | to | 参数 | 覆盖 |",
        "|---|---|---|---|",
    ]
    for fr in flow_rows:
        p = ", ".join(fr["params"]) if fr["params"] else "—"
        lines.append(
            f"| {fr['from_page']} | {fr['to_page']} | {p} | {mark(fr['covered'])} |"
        )

    # 交互点驱动明细（handler 维度，衔接阶段 2 的 L4 真机抽检清单）
    lines += [
        "",
        "## 交互点驱动（页面 × handler）",
        "",
        "> 用户手指能碰的 WXML 交互点全集。凡未驱动（✗）者，后端 action 测试再多也无法证明",
        "> 用户点下去不崩——这是「L4 真机抽检清单」与「前端 handler 补测」的候选源。",
        "",
        "| 页面 | handler 数 | 已驱动 | 未驱动 handler |",
        "|---|---|---|---|",
    ]
    for page, prows in sorted(hscan["pages"].items()):
        driven = [r["handler"] for r in prows if r["driven"]]
        undriven = [r["handler"] for r in prows if not r["driven"]]
        u = ", ".join(undriven) if undriven else "—"
        lines.append(f"| {page} | {len(prows)} | {len(driven)} | {u} |")

    # 未驱动 handler 分类补测清单（A–F 分类 + 优先级 + 触发 action，机器生成随代码更新）
    lines += _render_undriven_backlog(hscan)

    # L4 真机抽检清单（simulate 边界登记页 + 未驱动 handler 高价值项）
    lines += [
        "",
        "## L4 真机视觉抽检清单（人工点验）",
        "",
        "> simulate 覆盖不到的页面（见 `guards.yaml rendering.simulate_fail_exempt` 动态登记，",
        "> 当前为空）与「未驱动 + 含后端 action」的高价值交互点，只能真机人工点验。",
        "",
        "### 待人工点验的高价值交互点（未驱动 + 会触发后端 action，最易「点一下就崩」）",
        "",
        "| 页面 | handler | 触发 action |",
        "|---|---|---|",
    ]
    for page, prows in sorted(hscan["pages"].items()):
        for r in prows:
            if not r["driven"] and r["actions"]:
                lines.append(
                    f"| {page} | {r['handler']} | {', '.join(r['actions'])} |"
                )

    return "\n".join(lines) + "\n"


def main():
    content = render()
    if "--check" in sys.argv:
        if not os.path.exists(OUT):
            print(f"❌ {OUT} 不存在")
            return 1
        if open(OUT, encoding="utf-8").read() == content:
            print("✅ 覆盖矩阵报告新鲜")
            return 0
        print("❌ 覆盖矩阵报告漂移，请重跑生成器")
        return 1
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    print(f"✅ 生成 {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())