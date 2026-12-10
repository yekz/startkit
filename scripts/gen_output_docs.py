#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""输出文档源文件挂载生成器（示例应用 SAMPLE APP · 文档中心）

全量扫描以下两个 outputs/ 目录下的**所有** .md 文件，以零副本方式挂载进 Docsify 文档站：
  - <仓库根>/outputs/        （小程序项目产出，如各类审计报告、E2E/设计/PRD 备份等）
  - <工作区根>/outputs/      （工作区级产出，如 E2E 状态、品牌、git 推送诊断、上传记录等）
挂载经 scripts/serve_docs.py 的 /docs/src/（仓库 outputs）与 /docs/ws/（工作区 outputs）
路由实时读取原始 .md，**不复制、随源更新**；新增报告重跑本脚本（或重启文档服务，
serve_docs.py 启动时会自动调用）即自动上架。
"""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # 仓库根（app）
WORKSPACE = os.path.dirname(ROOT)                                    # 工作区根
REPO_OUTPUTS = os.path.join(ROOT, "outputs")
WS_OUTPUTS = os.path.join(WORKSPACE, "outputs")
# 输出文档索引页（git 不跟踪；方案 V1 §5.5：outputs 挂载保留）。
# 索引进 docs_dist/out/README.md（由 build_docs 统一编译生命周期产出 / 随 serve 启动落盘）；
# sidebar 只保留固定的「📄 输出文档 → /out/」入口（docs/_sidebar.md 模板源，不注入 156 链接，
# 避免污染 git 跟踪的模板）。
OUT_DIR = os.path.join(ROOT, "docs_dist", "out")
HUB = os.path.join(OUT_DIR, "README.md")


def _title_of(full, fallback):
    try:
        with open(full, "r", encoding="utf-8") as fh:
            for line in fh:
                s = line.strip()
                if s.startswith("# "):
                    return s[2:].strip()
    except Exception:
        pass
    return fallback


def find_md(root_dir, root_key):
    out = []
    if not os.path.isdir(root_dir):
        return out
    for dp, _, fns in os.walk(root_dir):
        for fn in fns:
            if not fn.lower().endswith(".md"):
                continue
            full = os.path.join(dp, fn)
            rel = os.path.relpath(full, root_dir).replace(os.sep, "/")
            parts = rel.split("/")
            if root_key == "ws":
                group = "工作区/" + (parts[0] if len(parts) > 1 else "根目录")
            else:
                group = parts[0] if len(parts) > 1 else "仓库根目录"
            title = _title_of(full, fn[:-3])
            out.append({
                "root_key": root_key,
                "rel": rel,
                "group": group,
                "title": title,
                "mtime": os.path.getmtime(full),
            })
    return out


def collect():
    items = find_md(REPO_OUTPUTS, "repo") + find_md(WS_OUTPUTS, "ws")
    seen = set()
    uniq = []
    for it in items:
        k = (it["root_key"], it["rel"])
        if k in seen:
            continue
        seen.add(k)
        uniq.append(it)
    return uniq


def link_of(it):
    # 注意：it['rel'] 已相对各 outputs 根（不含 'outputs' 段），
    # 服务端 _base 已是 .../outputs，故链接只拼一次前缀，避免 outputs/outputs 双重目录。
    #  修复：serve_docs.py 路由前缀为 /docs/src/ 和 /docs/ws/，
    # 原 /src/ 在 Docsify hash 路由下被解析为 docs_dist 内的 /src/ 目录（不存在）→ 404。
    prefix = "/docs/src/" if it["root_key"] == "repo" else "/docs/ws/"
    return prefix + it["rel"]


def write_hub(items):
    os.makedirs(OUT_DIR, exist_ok=True)
    groups = {}
    for it in items:
        groups.setdefault(it["group"], []).append(it)
    # 组排序：按组内最新 mtime 降序（最近更新的分组排前面）
    group_order = sorted(groups.keys(),
                         key=lambda g: max(x["mtime"] for x in groups[g]),
                         reverse=True)
    L = []
    L.append("# 📄 输出文档挂载（源文件直读）\n")
    L.append("> 本页为 `outputs/` 下**全部** Markdown 报告的源文件挂载索引，由 `scripts/gen_output_docs.py` 自动生成。")
    L.append("> 链接经 `serve_docs.py` 的 `/docs/src/`（仓库 outputs）与 `/docs/ws/`（工作区 outputs）路由直读原始 `.md`，**不复制、随源更新**；新增报告重跑脚本（或重启文档服务）即自动挂载。\n")
    if not items:
        L.append("_（未扫描到任何 Markdown 报告）_")
    for g in group_order:
        L.append(f"\n## {g}\n")
        L.append("| 报告 | 源文件 |")
        L.append("|---|---|")
        for it in sorted(groups[g], key=lambda x: x["rel"]):
            L.append(f"| [{it['title']}]({link_of(it)}) | `{it['root_key']}/outputs/{it['rel']}` |")
    with open(HUB, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(L) + "\n")
    return group_order, groups


# NOTE（方案 V1 §5.5）：sidebar 注入已废除。输出文档索引只写 docs_dist/out/README.md；
# docs/_sidebar.md 作为 git 跟踪的模板源，只保留固定的「📄 输出文档 → /out/」入口，
# 不再注入 156 条明细链接（避免污染模板源、双源漂移）。


def main():
    items = collect()
    group_order, groups = write_hub(items)
    # NOTE：不再调用 update_sidebar——sidebar 为 git 跟踪模板源，只留固定 /out/ 入口。
    n_repo = sum(1 for i in items if i["root_key"] == "repo")
    n_ws = sum(1 for i in items if i["root_key"] == "ws")
    print(f"[gen_output_docs] 挂载 {len(items)} 份 Markdown 报告（仓库 {n_repo} / 工作区 {n_ws}），分 {len(groups)} 组")
    for it in items:
        print(f"  - [{it['root_key']}] {it['group']} / {it['title']}")


if __name__ == "__main__":
    main()
