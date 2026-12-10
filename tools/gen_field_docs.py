#!/usr/bin/env python3
# gen_field_docs.py — 由 canon.yaml 的 data.collections + data.enums 渲染 COLLECTION_FIELDS.md 正文
# （渲染库：build_docs.py 的 BLOCKS['collections'] 委托本模块 render()，产物落 docs_dist/data/COLLECTION_FIELDS.md）
#
# 生成式字段口径的唯一写入口。字段与枚举事实全仓只有一份副本（canon.yaml 的 data 段，
# 经 canon_schema 校验），本脚本把它们渲染成人类可读的字段矩阵 + 枚举/状态机章节；
# 生成物标「禁止手改」。
#
# 守护闸门（tests/test_structural_governance.py）：
#   G-2 新鲜度        ：重新生成后与仓内生成物逐行比对，有 diff 即红（禁手改生成物 / 禁忘重生成）
#   G-2 反回归        ：docs/data/字段口径.md 不得再手写 `| 字段 | 类型 |` 表（禁副本复活）
#   G-2 散文子集      ：字段口径.md 散文里提到的字段必须已登记进注册表（禁凭空造字段）
#   G-2 枚举收归      ：枚举/状态机只许在 canon.yaml 的 data.enums（字段 desc 禁内联枚举清单）
#
# 用法：python tools/gen_field_docs.py            # 写入生成物
#      python tools/gen_field_docs.py --stdout   # 只打印（闸门比对用，不落盘）
import os
import re
import sys

try:
    from canon_schema import load_canon
except ImportError:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from canon_schema import load_canon

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(REPO_ROOT, "docs", "generated")
OUT = os.path.join(OUT_DIR, "COLLECTION_FIELDS.md")


def cell(s):
    """表格单元格转义：裸竖线会撕裂 Markdown 表格，统一转义（已转义的不重复转义）。"""
    return re.sub(r"(?<!\\)\|", r"\\|", str(s or ""))


def render():
    """把 canon 的 data.collections + data.enums 渲染为 Markdown 文本。纯函数、无副作用、无时间戳（保证可重复比对）。"""
    canon = load_canon()
    collections = {name: col.model_dump() for name, col in canon.data.collections.items()}
    enums = {name: e.model_dump() for name, e in canon.data.enums.items()}
    if not collections:
        sys.exit("canon.yaml data.collections 未解析到集合")

    L = []
    L.append("# 集合字段矩阵（机器生成 · 禁止手改）")
    L.append("")
    L.append("> **本文件由 `canon.yaml` 的 `data.collections` 经 `tools/gen_field_docs.py` 生成，禁止手改。**")
    L.append(">")
    L.append("> 手改会在下次生成时被覆盖，且 G-2 新鲜度闸门会因 diff 而红。")
    L.append("> 改字段口径：改 `canon.yaml` 的 `data.collections` → 跑 `python tools/gen_field_docs.py`。")
    L.append("> 集合名即 MySQL 表名（Lucid ORM，单库无前缀隔离；dev/prod 物理分离）。")
    L.append("")
    L.append("共 **%d** 个集合、**%d** 个字段。"
             % (len(collections), sum(len(c.get("fields") or []) for c in collections.values())))
    L.append("")

    scoped = sorted(k for k, v in collections.items() if v.get("team_scoped"))
    unscoped = sorted(k for k, v in collections.items() if not v.get("team_scoped"))
    nobackup = sorted(k for k, v in collections.items() if not v.get("backup"))
    L.append("- 店铺作用域（必带 `team_id`）：**%d** 个 —— %s"
             % (len(scoped), "、".join("`%s`" % c for c in scoped)))
    L.append("- 非店铺作用域：**%d** 个 —— %s"
             % (len(unscoped), "、".join("`%s`" % c for c in unscoped)))
    L.append("- 临时/系统态（不入业务态盘点白名单）：**%d** 个 —— %s"
             % (len(nobackup), "、".join("`%s`" % c for c in nobackup)))
    L.append("")

    for name in sorted(collections):
        c = collections[name] or {}
        tags = []
        tags.append("店铺作用域" if c.get("team_scoped") else "非店铺作用域")
        tags.append("入盘点白名单" if c.get("backup") else "不入盘点白名单（临时/系统态）")
        L.append("## %s" % name)
        L.append("")
        L.append("`%s`" % "` · `".join(tags))
        L.append("")
        L.append("| 字段 | 类型 | 口径 |")
        L.append("|---|---|---|")
        for fld in (c.get("fields") or []):
            desc = fld.get("desc") or ""
            if fld.get("enum"):
                desc = (desc + " · " if desc else "") + "枚举：`%s`" % fld["enum"]
            L.append("| `%s` | %s | %s |"
                     % (fld.get("name", ""), cell(fld.get("type")), cell(desc)))
        L.append("")

    # ---- 枚举与状态机（单一事实源：canon.yaml 的 data.enums）----
    if enums:
        L.append("## 枚举与状态机（机器生成 · 禁止手改）")
        L.append("")
        L.append("> 枚举 / 状态机的唯一事实源收归 `canon.yaml` 的 `data.enums`；字段经 `enum:` 引用，")
        L.append("> 禁止在字段 `desc` 内联枚举清单（G-2 反回归闸门）。改枚举 → 改 `canon.yaml` 的 `data.enums`。")
        L.append("")
        L.append("共 **%d** 个枚举 / 状态机。" % len(enums))
        L.append("")
        for name in sorted(enums):
            e = enums[name] or {}
            L.append("### %s" % name)
            L.append("")
            if e.get("desc"):
                L.append(e["desc"])
                L.append("")
            L.append("| 值 | 说明 |")
            L.append("|---|---|")
            for v in (e.get("values") or []):
                L.append("| `%s` | %s |" % (v.get("value", ""), cell(v.get("desc"))))
            L.append("")
            tr = e.get("transitions")
            if tr:
                L.append("状态机：")
                for frm, tos in tr.items():
                    L.append("- `%s` → %s" % (frm, "、".join("`%s`" % t for t in tos)))
                L.append("")
                if e.get("initial"):
                    L.append("初始态：%s" % "、".join("`%s`" % i for i in e["initial"]))
                if e.get("terminal"):
                    L.append("终态：%s" % "、".join("`%s`" % t for t in e["terminal"]))
                L.append("")

    return "\n".join(L) + "\n"


def main():
    # ：统一编译模型落地——整篇产物唯一出口是 docs_dist/data/
    # （tools/build_docs.py 渲染 docs/data/COLLECTION_FIELDS.md，其 GEN:BLOCK
    # collections 委托本模块 render()）。本模块已退化为「渲染库」，不再自行落盘到
    # 已废除的 docs/generated/（否则会复活死目录、与 docs_dist 双源）。
    #   · --stdout ：打印渲染结果（闸门比对用）
    #   · 默认      ：提示改跑统一编译器
    text = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return
    sys.stderr.write(
        "[gen_field_docs] 本模块已退化为渲染库，不再写 docs/generated/。\n"
        "  统一编译产物请跑：python tools/build_docs.py --compile\n"
        "  （COLLECTION_FIELDS 户籍模板：docs/data/COLLECTION_FIELDS.md → docs_dist/data/COLLECTION_FIELDS.md）\n"
    )
    sys.exit(2)


if __name__ == "__main__":
    main()
