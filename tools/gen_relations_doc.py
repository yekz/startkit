#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gen_relations_doc.py — ORM 关系户籍渲染库（数据域，G-2 守卫对账对象）。

从 `canon.d/data.relations.yaml`（202 条，SSOT）渲染 `docs/data/RELATIONS.md`
的 GEN:BLOCK relations 区间（git 跟踪户籍模板，产物落 docs_dist/data/RELATIONS.md）。

用法：
  - 编译（唯一出口）：python tools/build_docs.py --compile
  - 闸门比对：python tools/gen_relations_doc.py --stdout
  - 禁止手改模板正文（GEN:BLOCK 区间 100% 由本模块渲染）；改关系只改
    canon.d/data.relations.yaml → 重跑编译。
"""
import collections
import pathlib
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent

# 关系类型 → 中文说明（概览表）
TYPE_DESC = {
    "belongsTo": "子→父（含语义外键，显式 property）",
    "hasMany": "父→子（常规外键反向）",
    "manyToMany": "多对多（pivot 中间表）",
    "hasManyThrough": "通过中间表的多级聚合",
    "morphMany": "多态评论（leaves/expenses/shift_swaps/task_instances → comments）",
    "morphTo": "多态父模型（comments → leave/expense/swap/task）",
    "hasOne": "一对一（全库仅 user_prefs 一组）",
}
TYPE_ORDER = ["belongsTo", "hasMany", "hasOne", "manyToMany", "hasManyThrough", "morphMany", "morphTo"]


def _load_relations():
    import yaml
    return yaml.safe_load((REPO_ROOT / "canon.d" / "data.relations.yaml").read_text(encoding="utf-8"))


def _sng(name: str) -> str:
    if name.endswith("ies"):
        return name[:-3] + "y"
    if name.endswith(("xes", "ches", "shes", "sses")):
        return name[:-2]
    if name.endswith("s"):
        return name[:-1]
    return name


def _camel(name: str) -> str:
    parts = name.split("_")
    return parts[0] + "".join(p.capitalize() for p in parts[1:])


def _rel_prop(r: dict) -> str:
    """关系属性名（与 gen_db_schema.py 同规则：property 优先，否则按类型推导）。"""
    if r.get("property"):
        return r["property"]
    t = r["type"]
    if t == "belongsTo":
        return _camel(_sng(r["to"]))
    if t in ("hasMany", "manyToMany", "hasManyThrough"):
        return _camel(r["to"])
    if t == "hasOne":
        return _camel(_sng(r["to"]))
    if t == "morphMany":
        return _camel(r["to"])
    return r.get("name") or "module"


def _rel_desc(r: dict) -> str:
    """单条关系的描述文本（backtick 包裹）。"""
    t = r["type"]
    to = r.get("to")
    if t == "morphTo":
        targets = ", ".join(f"{k}→{v}" for k, v in (r.get("morph_map") or {}).items())
        return f"`morphTo({r.get('name')}: {targets})`"
    if t == "manyToMany":
        return f"`manyToMany {_rel_prop(r)}→{to}` (pivot `{r['pivot_table']}`)"
    if t == "hasManyThrough":
        return (f"`hasManyThrough {_rel_prop(r)}→{to}` (through `{r['through']}`: "
                f"fk=`{r['foreign_key']}` / through_fk=`{r['through_foreign_key']}`)")
    if t in ("hasMany", "hasOne"):
        return f"`{t} {_rel_prop(r)}→{to}` (fk=`{r['foreign_key']}`)"
    if t == "morphMany":
        return f"`morphMany {_rel_prop(r)}→{to}` ({r.get('morph_value')})"
    return f"`belongsTo {_rel_prop(r)}→{to}` (fk=`{r['foreign_key']}`)"


# 关系图（文字表）域划分：仅列「两端都在域内」的边，避免全量 202 条过密。
_DIAGRAM_DOMAINS = [
    ("店铺·用户·权限", [
        "teams", "users", "roles", "regions", "locations", "team_members",
        "user_role_teams", "user_region_roles", "user_prefs",
    ]),
    ("审批·多态评论", [
        "leaves", "expenses", "shift_swaps", "change_requests",
        "approval_tasks", "approval_flows", "comments",
    ]),
    ("物品·任务", [
        "item_masters", "items", "boxes", "categories", "lendings", "transfers",
        "stock_log", "warranties", "batches", "task_templates", "task_lists",
        "task_instances",
    ]),
]

def _render_relation_tables(rels: list[dict]) -> str:
    """渲染按域分组的关系文字表（RELATIONS.md 关系图章节）。

    2026-11-10 老板裁定彻底移除图渲染功能（P3⑧ 功能退化处理）：原实现直出
    HTML 图块让前端图插件画图，现改为等价的 Markdown 表——每条边的
    「起点 / 关系类型 / 终点 / 键」与图中箭头逐一对应，信息量不减，
    且不再依赖任何前端渲染插件。
    """
    L: list[str] = []
    for title, nodes in _DIAGRAM_DOMAINS:
        node_set = set(nodes)
        rows: list[tuple[str, str, str, str]] = []
        for r in rels:
            a, b = r["model"], r.get("to")
            if a not in node_set or b not in node_set:
                continue
            t = r["type"]
            if t in ("belongsTo", "hasOne"):
                # 子 a 持有外键指向父 b（原图箭头 b → a）
                rows.append((b, t, a, f"fk=`{r.get('foreign_key')}`"))
            elif t == "manyToMany":
                # 多对多经 pivot 中间表（原图箭头 a ↔ b）
                rows.append((a, t, b, f"pivot=`{r['pivot_table']}`"))
            elif t == "hasManyThrough":
                rows.append((a, t, b,
                             f"through=`{r['through']}` fk=`{r['foreign_key']}`"
                             f" → through_fk=`{r['through_foreign_key']}`"))
            elif t == "morphTo":
                rows.append((b, t, a, f"name=`{r.get('name')}`"))
            else:  # hasMany / morphMany（原图箭头 a → b）
                rows.append((a, t, b, f"fk=`{r.get('foreign_key') or r.get('morph_value')}`"))
        L.append(f"### {title}域（{len(rows)} 条边）")
        L.append("")
        if not rows:
            L.append("本域内没有两端都在域内的边。")
            L.append("")
            continue
        L.append("| 起点 | 关系 | 终点 | 键 / 说明 |")
        L.append("|---|---|---|---|")
        for a, t, b, note in sorted(rows):
            L.append(f"| `{a}` | `{t}` | `{b}` | {note} |")
        L.append("")
    return "\n".join(L)


def render() -> str:
    rels = _load_relations()
    by_type = collections.Counter(r["type"] for r in rels)
    by_model = collections.defaultdict(list)
    for r in rels:
        by_model[r["model"]].append(r)

    L: list[str] = []
    L.append("# 集合关系矩阵（机器生成 · 禁止手改）")
    L.append("")
    L.append("> **本文件由 `canon.d/data.relations.yaml` 经 `tools/gen_relations_doc.py` 生成，禁止手改。**")
    L.append(">")
    L.append("> 手改会在下次编译时被覆盖，且 G-2 新鲜度闸门会因 diff 而红。")
    L.append("> 改关系声明：改 `canon.d/data.relations.yaml` → 跑 `python tools/canon_orchestrator.py --all`。")
    L.append("> 关系装饰器产出：`tools/gen_db_schema.py` → `server/app/models/*.ts`（**未 preload 不进 toJSON，wire 契约 diff=0**）。")
    L.append("")
    L.append(f"共 **{len(rels)}** 条关系、覆盖 **{len(by_model)}** 个模型。")
    L.append("")

    # 关系图（文字表，按域分组；两端均在本域的边）——置顶：
    # 图在页面底部不易看到。
    L.append("## 关系图（文字表）")
    L.append("")
    L.append("> 仅列**两端都在域内**的边（跨域边如 `team_id` 已在矩阵/明细表覆盖），避免全量 202 条过密。")
    L.append("")
    L.append(_render_relation_tables(rels))
    L.append("")

    L.append("| 关系类型 | 条数 | 说明 |")
    L.append("|---|---|---|")
    for t in TYPE_ORDER:
        if by_type.get(t):
            L.append(f"| `{t}` | {by_type[t]} | {TYPE_DESC[t]} |")
    L.append(f"| **合计** | **{len(rels)}** | — |")
    L.append("")

    L.append("## 按模型关系明细")
    L.append("")
    L.append("| 模型 | 关系 |")
    L.append("|---|---|")
    for m in sorted(by_model):
        descs = "<br>".join(_rel_desc(r) for r in by_model[m])
        L.append(f"| `{m}` | {descs} |")
    L.append("")

    # 外键列 → 关系映射（数据视角：每个 *_id 列的 belongsTo + 反向 hasMany）
    L.append("## 外键列 → 关系映射")
    L.append("")
    L.append("| 子集合 | 外键列 | belongsTo | 反向 hasMany（父侧） |")
    L.append("|---|---|---|---|")
    rows = []
    for child in sorted(by_model):
        for r in by_model[child]:
            if r["type"] == "belongsTo":
                fk = r["foreign_key"]
                parent = r["to"]
                rev = next((x for x in by_model.get(parent, []) if x["type"] == "hasMany"
                            and x["to"] == child and x.get("foreign_key") == fk), None)
                rev_desc = f"`{_rel_prop(rev)}→{child}`" if rev else "—"
                rows.append((child, fk, f"`{_rel_prop(r)}→{parent}`", rev_desc))
    for child, fk, bt, hm in sorted(rows):
        L.append(f"| `{child}` | `{fk}` | {bt} | {hm} |")
    L.append("")
    return "\n".join(L) + "\n"


def main():
    text = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return
    sys.stderr.write(
        "[gen_relations_doc] 渲染库，统一编译请跑：python tools/build_docs.py --compile\n"
        "  （RELATIONS 户籍模板：docs/data/RELATIONS.md → docs_dist/data/RELATIONS.md）\n"
    )
    sys.exit(2)


if __name__ == "__main__":
    main()
