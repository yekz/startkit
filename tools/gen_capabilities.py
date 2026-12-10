#!/usr/bin/env python3
# gen_capabilities.py — 由 canon.yaml 的 data.capabilities 渲染 APPROVAL_CAPABILITIES.md 正文
# （渲染库：build_docs.py 的 BLOCKS['capabilities'] 委托本模块 render()，产物落 docs_dist/design/APPROVAL_CAPABILITIES.md）
#
# 生成式审批能力矩阵的唯一写入口。能力事实全仓只有一份副本（canon.yaml 的 data.capabilities，
# 经 canon_schema 校验），本脚本渲染成人类可读的能力矩阵（公共/可选/域启用表）。
# 生成物标「禁止手改」；docs/prd/APPROVAL_CAPABILITIES.md 是户籍模板（git 跟踪）。
#
# 用法：python tools/gen_capabilities.py            # 打印渲染结果（配合模板回写/校验）
#      python tools/gen_capabilities.py --stdout   # 只打印
import os
import sys

try:
    from canon_schema import load_canon
except ImportError:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from canon_schema import load_canon


def cell(s):
    """表格单元格转义：裸竖线会撕裂 Markdown 表格，统一转义。"""
    return str(s or "").replace("|", "\\|")


def render():
    """把 canon 的 data.capabilities 渲染为 Markdown 文本。纯函数、无副作用、无时间戳（保证可重复比对）。"""
    canon = load_canon()
    caps = canon.data.capabilities

    L = []
    L.append("# 审批能力矩阵（机器生成 · 禁止手改）")
    L.append("")
    L.append("> **本文件由 `canon.yaml` 的 `data.capabilities` 经 `tools/gen_capabilities.py` 生成，禁止手改。**")
    L.append(">")
    L.append("> 能力事实唯一源：`canon.d/data.capabilities.yaml`。手改会在下次生成时被覆盖，且新鲜度闸门会因 diff 而红。")
    L.append(">")
    L.append("> 设计原则：**操作是「可插拔能力」而非「每域对称功能」**——公共能力全域标配；可选能力按业务场景逐个启用。")
    L.append("")
    L.append(cell(caps.desc))
    L.append("")

    # 公共能力
    L.append("## 公共能力（所有域标配）")
    L.append("")
    L.append("| 能力 | 中文 | 说明 |")
    L.append("|---|---|---|")
    for name, cap in caps.common.items():
        L.append(f"| `{cell(name)}` | {cell(cap.label)} | {cell(cap.desc)} |")
    L.append("")

    # 可选能力
    L.append("## 可选能力（按域启用）")
    L.append("")
    L.append("| 能力 | 中文 | 说明 | 启用域 |")
    L.append("|---|---|---|---|")
    for name, cap in caps.optional.items():
        enabled = [dv.label for dv in caps.domains.values() if name in dv.optional]
        L.append(f"| `{cell(name)}` | {cell(cap.label)} | {cell(cap.desc)} | {cell('、'.join(enabled) or '—')} |")
    L.append("")

    # 域 × 能力矩阵
    all_caps = list(caps.common.keys()) + list(caps.optional.keys())
    L.append("## 域 × 能力矩阵")
    L.append("")
    L.append("| 域 | " + " | ".join(cell(f"`{c}`") for c in all_caps) + " |")
    L.append("|" + "---|" * (len(all_caps) + 1))
    for dname, dv in caps.domains.items():
        row = [f"**{cell(dv.label)}** (`{cell(dname)}`)"]
        for c in all_caps:
            on = c in caps.common or c in dv.optional
            row.append("✅" if on else "—")
        L.append("| " + " | ".join(row) + " |")
    L.append("")

    # 域启用明细
    L.append("## 域启用明细")
    L.append("")
    for dname, dv in caps.domains.items():
        enabled = [c for c in caps.optional if c in dv.optional]
        en_str = "、".join(f"`{c}`" for c in enabled) or "（无可选能力）"
        L.append(f"### {cell(dv.label)}（`{cell(dname)}`）")
        L.append("")
        L.append(f"- **启用的可选能力**：{en_str}")
        if dv.note:
            L.append(f"- **设计裁定**：{cell(dv.note)}")
        if dv.chain_by_type:
            L.append("- **按动作类型审批链**（节点角色序列）：")
            for t, chain in dv.chain_by_type.items():
                chain_str = " → ".join(f"`{c}`" for c in chain) if chain else "（链空直通）"
                L.append(f"  - `{cell(t)}`：{chain_str}")
        L.append("")
    return "\n".join(L).rstrip("\n") + "\n"


if __name__ == "__main__":
    sys.stdout.write(render())
