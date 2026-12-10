#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gen_us_list.py — 生成 US 清单（docs/prd/US-清单.md）。

US 故事/状态事实源 = canon.d/data.us.yaml（SSOT）；本生成物 = 唯一状态事实视图
（机器生成 · 禁止手改 · 新鲜度守卫 tests/test_us_list_fresh.py）。A.1 表按域分组渲染
（保「按域浏览」语义）。

编号规则：`US-<域字母><域内序号>`（域字母取 canon 的 `domain` 字段，序号按域内出现顺序连续），
一条编号只属于一个域，禁跨域复用号位。

输入（全部为既有 SSOT，本脚本不新增事实源）：
    canon.d/data.us.yaml → us 列表（id/description/domain/status/test_loc）

输出：
    docs/prd/US-清单.md（机器生成 · 禁止手改）

用法：
    python tools/gen_us_list.py            # 写入生成物
    python tools/gen_us_list.py --stdout   # 只打印（守卫比对用，不落盘）

纯 render() 无副作用、无时间戳（保证可重复比对，仿 gen_rbac_matrix.py）。
A.1 表结构约束（tests/test_us_list_fresh.py 结构断言依赖，勿破坏）：
    表头首三列必须为「| 编号 | 标题 | 测试落点 |」，行格式 4 列，
    表体以「**统计**」行结束。
"""
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO_ROOT, "docs", "prd", "US-清单.md")

# ======================================================================
# ======================================================================
DOMAINS = [
    ("A", "域 A · 团队、成员与授权"),
    ("E", "域 E · AI 能力"),
    ("G", "域 G · 表单引擎"),
    ("H", "域 H · 循环任务与智能巡查"),
    ("I", "域 I · Web 后台管理"),
    ("J", "域 J · 备份与运维"),
    ("K", "域 K · 越权与数据隔离"),
    ("L", "域 L · 工程基线"),
]


# ======================================================================
# 数据加载
# ======================================================================

def _load_us():
    """从 canon.d/data.us.yaml 读取 us 列表（经 canon_schema 强校验）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    us = load_canon().data.us
    items = []
    for u in us:
        items.append({
            "id": u.id,
            "description": u.description,
            "domain": u.domain,
            "status": u.status,
        })
    return items


# ======================================================================
# 渲染
# ======================================================================

def _stats(items):
    """推导 A.0 统计：按域计数 + 状态分布。"""
    groups = {domain: sum(1 for it in items if it["domain"] == domain)
              for domain, _title in DOMAINS}
    status = {}
    for s in ("✅", "⚠️", "🏷️"):
        status[s] = sum(1 for it in items if it["status"] == s)
    return groups, status


def render():
    """渲染完整 US 清单文档文本。纯函数、无副作用、无时间戳。"""
    items = _load_us()
    groups, status = _stats(items)

    L = []
    L.append("# US 清单（唯一状态事实视图）")
    L.append("")
    L.append("> **机器生成 · 禁止手改** · 由 `tools/gen_us_list.py` 生成。")
    L.append("> 事实源：`canon.d/data.us.yaml`（US 故事/状态唯一事实源）。")
    L.append("> 改故事/状态 → 改 `canon.d/data.us.yaml` → 跑 `python tools/canon_orchestrator.py --all` → 新鲜度守卫 `tests/test_us_list_fresh.py` 放行。")
    L.append("> US↔测试映射的事实源＝`canon.d/data.us.yaml` 的 `test_loc` 字段（落点文件清单）；交叉视图＝`docs/testing/RBAC-矩阵总览.md` 表1（机器生成）。")
    L.append("")
    L.append("---")
    L.append("")
    L.append("## 第一部分 · 任务 A：US 编号完整性（数据推导）")
    L.append("")
    L.append("### A.0 关键结论（数据推导）")
    L.append("")
    L.append("- **US 条目全集 = %d 个**（%s）。" % (
        len(items),
        " + ".join("%s 计 %d" % (domain, groups[domain]) for domain, _title in DOMAINS
                   if groups[domain])))
    L.append("- 状态分布：✅ %d · ⚠️ %d · 🏷️ %d · ❌ 0。" % (
        status["✅"], status["⚠️"], status["🏷️"]))
    L.append("- 编号规则：`US-<域字母><域内序号>`，域字母即本表分组标题，序号域内连续。")
    L.append("")
    L.append("### A.1 US 全量清单表（按域分组）")
    L.append("")
    L.append("> 状态图例：✅ 已实现有测试 · ⚠️ 已实现无测试/有缺口 · 🏷️ 纯决策/工程运维项。")
    L.append("> 「测试落点」列：唯一事实源＝`canon.d/data.us.yaml` 的 `test_loc` 字段；逐 US 交叉视图见 `docs/testing/RBAC-矩阵总览.md` 表1（机器生成）。")
    L.append("")
    for domain, title in DOMAINS:
        rows = [it for it in items if it["domain"] == domain]
        if not rows:
            continue
        L.append("#### %s" % title)
        L.append("")
        L.append("| 编号 | 标题 | 测试落点（详见矩阵表1） | 状态 |")
        L.append("|---|---|---|---|")
        for it in rows:
            L.append("| %s | %s | 见矩阵表1 | %s |" % (it["id"], it["description"], it["status"]))
        L.append("")
    L.append("**统计**：US 条目 %d 个。✅ %d · ⚠️ %d · 🏷️ %d · ❌ 0。" % (
        len(items), status["✅"], status["⚠️"], status["🏷️"]))
    L.append("")
    L.append("---")
    L.append("")
    L.append("> **§B · 数据级规则盘点已随旧产品文档清档退役**，不再于本清单渲染。")
    L.append("> 现行规则登记册 = `canon.d/data.rules.yaml`（SSOT，机器渲染见 `docs_dist/prd/RULES.md`）。")
    L.append("")
    return "\n".join(L)


def main():
    text = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    print("written: %s" % os.path.relpath(OUT, REPO_ROOT))


if __name__ == "__main__":
    main()
