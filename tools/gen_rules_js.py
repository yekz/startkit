# gen_rules_js.py — 由 canon.yaml 的 data.rules 渲染规则登记册 JS 文本
#
# 产物形态：**只打印，不落盘**。规则盘点文档走统一编译器
#   （build_docs.py 的 BLOCKS['rules'] 委托 render_md() → docs_dist/architecture/RULES.md），
#   本脚本的落盘职责已归零；保留 render_js()/--stdout 是因为 canon_orchestrator 的新鲜度
#   闸门用 --stdout 输出比对（改 canon 后未重编即红）。
#
# 把「业务规则登记册（权限点之外的第二维：谁能对哪些数据做什么、状态语义、展示语义）」
# 单一事实源下沉到代码：canon 是权威源，本脚本把它渲染成可直接 require 的
# JS 模块（RULES / STATUS / DOMAINS / byId / byDomain / withStatus）。
# 生成物标「禁止手改」。
#
# 与 RBAC 的关系：本登记册只读引用 data.rbac（roles ∈ all_perms ∪ builtin_roles.id），
# 不写不改 rbac（与 gen_rbac_js.py 严格同构的生成/守卫范式）。
#
# 守护闸门（tests/test_rules_registry.py G-R7 同款，仿 gen_rbac_js.py 的 G-2 新鲜度约定）：
#   ① 新鲜度：重新生成后与仓内生成物逐行比对，有 diff 即红（禁手改生成物 / 禁忘重生成）
#   ② 反回归：pytest G-R1..G-R6 校验 id/status/domain/roles/位置存在性/状态必填约束
#
# 用法：python tools/gen_rules_js.py            # 打印「不落盘」提示（产物由 build_docs 接管）
#      python tools/gen_rules_js.py --stdout   # 打印 JS 文本（闸门比对用）
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

STATUS_ORDER = ["implemented_with_test", "implemented_no_test", "not_implemented", "decision_only"]
DOMAIN_ORDER = ["SCHD", "ITEM", "TEAM", "AUTH", "AUDT", "UI", "PLAT"]
DOMAIN_LABEL = {
    "SCHD": "排班/考勤",
    "ITEM": "物品与审核",
    "TEAM": "店铺",
    "AUTH": "权限与隔离",
    "AUDT": "审计与通知",
    "UI": "展示语义",
    "PLAT": "平台决策",
}


def _js_str(s):
    """JSON 即合法 JS 字符串字面量（含中文/标点转义，双引号）。"""
    return json.dumps(s, ensure_ascii=False)


def _arr(items):
    """渲染字符串数组为可读多行 JS 字面量。"""
    if not items:
        return "[]"
    return "[\n" + "".join("    %s,\n" % _js_str(it) for it in items) + "  ]"


def _rules():
    """加载 canon 的 data.rules（已过 canon_schema 校验），按 id 升序返回模型列表。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    return sorted(load_canon().data.rules, key=lambda r: r.id)


def render_js():
    """把 canon 的 data.rules 渲染为 JS 文本。纯函数、无副作用、无时间戳（保证可重复比对）。"""
    rules = _rules()

    status_obj = ", ".join(
        "%s: %s" % (_js_str(s.upper()), _js_str(s)) for s in STATUS_ORDER
    )
    domains_arr = ", ".join(_js_str(d) for d in DOMAIN_ORDER)

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_rules_js.py 从 canon.yaml 的 data.rules 生成")
    L.append("// 单一事实源 = canon.d/data.rules.yaml（经 canon_schema 校验）。")
    L.append("// 改业务规则 → 改 canon.d/data.rules.yaml → 跑 python tools/gen_rules_js.py。")
    L.append("// 消费方：const { RULES, STATUS, DOMAINS, byId, byDomain, withStatus }")
    L.append("//          = require('./canon-rules.generated');")
    L.append("'use strict';")
    L.append("")
    L.append("const STATUS = { %s };" % status_obj)
    L.append("")
    L.append("const DOMAINS = [%s];" % domains_arr)
    L.append("")
    L.append("const RULES = [")
    for r in rules:
        L.append("  { id: %s, title: %s, domain: %s, status: %s,"
                 % (_js_str(r.id), _js_str(r.title), _js_str(r.domain), _js_str(r.status)))
        L.append("    roles: %s," % _arr(r.roles))
        L.append("    scope: %s, decided_at: %s, source: %s },"
                 % (_js_str(r.scope), _js_str(r.decided_at), _arr(r.source)))
    L.append("];")
    L.append("")
    L.append("// 查询助手（checkJs 类型标注：RULES 为 rules 数组）")
    L.append("/** @param {string} id @returns {object|null} */")
    L.append("function byId(id) { return RULES.find(r => r.id === id) || null; }")
    L.append("/** @param {string} domain @returns {object[]} */")
    L.append("function byDomain(domain) { return RULES.filter(r => r.domain === domain); }")
    L.append("/** @param {string} status @returns {object[]} */")
    L.append("function withStatus(status) { return RULES.filter(r => r.status === status); }")
    L.append("")
    L.append("module.exports = { RULES, STATUS, DOMAINS, byId, byDomain, withStatus };")
    L.append("")
    return "\n".join(L)


def _md_escape(s):
    """Markdown 表格单元格转义：竖线/反引号不破坏表格。"""
    return s.replace("|", "\\|")


def render_md():
    """把 canon 的 data.rules 渲染为 RULES.md 盘点文档。纯函数、无时间戳（可重复比对）。"""
    rules = _rules()
    total = len(rules)

    L = []
    L.append("<!-- 机器生成 · 禁止手改 · 由 tools/gen_rules_js.py 从 canon.yaml 的 data.rules 生成 -->")
    L.append("# 业务规则登记册（RULES）")
    L.append("")
    L.append("> 单一事实源 = `canon.d/data.rules.yaml`（经 canon_schema 校验）。")
    L.append("> 改规则 → 改 `canon.d/data.rules.yaml` → 跑 `python tools/gen_rules_js.py` 重生成。")
    L.append("> 守卫：`tests/test_rules_registry.py`（G-R1..G-R9 全绿；G-R10 Phase 2 待启用）。")
    L.append("")
    L.append("## 状态覆盖盘点")
    L.append("")
    L.append("| 状态 | 条数 | 占比 | 规则 ID |")
    L.append("|---|---|---|---|")
    for st in STATUS_ORDER:
        ids = [r.id for r in rules if r.status == st]
        n = len(ids)
        pct = "%.1f%%" % (n * 100.0 / total) if total else "-"
        L.append("| %s | %d | %s | %s |" % (_md_escape(st), n, pct, ", ".join(ids) or "—"))
    L.append("")
    L.append("## 按域分组")
    L.append("")
    for dom in DOMAIN_ORDER:
        label = DOMAIN_LABEL.get(dom, dom)
        L.append("### %s · %s" % (dom, label))
        L.append("")
        L.append("| ID | 规则 | 状态 | roles | scope | 拍板 | 出处 |")
        L.append("|---|---|---|---|---|---|---|")
        for r in [x for x in rules if x.domain == dom]:
            src = "<br>".join(_md_escape(s) for s in r.source) or "—"
            L.append("| %s | %s | %s | %s | %s | %s | %s |"
                     % (r.id, _md_escape(r.title), _md_escape(r.status),
                        ", ".join(_md_escape(x) for x in r.roles) or "—",
                        _md_escape(r.scope), r.decided_at or "—", src))
        L.append("")
    return "\n".join(L)


def main():
    js_text = render_js()
    if "--stdout" in sys.argv:
        sys.stdout.write(js_text)
        return
    # 不落盘：JS 文本仅供 --stdout 闸门比对，盘点文档由 build_docs 统一编译。
    print("[gen_rules_js] 本脚本不落盘。使用 --stdout 进行闸门比对。"
          " RULES.md 由 build_docs --compile 统一生成。")


if __name__ == "__main__":
    main()
