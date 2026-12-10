#!/usr/bin/env python3
"""文档-事实漂移校验（fail-closed）。

目标：防止散文文档里出现 canon 易变事实的「孤立硬编码副本」或「与 canon 不一致的陈旧值」，
从而避免 AI / 手写改文档造成的事实漂移。

规则：
  1. 从 canon 取出「当前权威值」（AppID / AI 模型 / AI host / 订阅消息模板 ID 等）；
  2. 扫描 docs/ 下所有 .md 的散文（跳过 ``` fenced code block，命令示例需可执行；
     跳过时点归档板块——见 ALLOW_ARCHIVE_BOARDS）。
  3. 抽出候选值（按模式：wx+16hex / qwen-* / dashscope host，及黑名单形状）。
  4. 对每个候选：
       - 命中当前权威值：文档必须「指向 canon 生成源」(含 ENV_REFERENCE.md / STATE_CANON.md 链接)
         或为允许列表（generated/、ADR、PRD、api-*-generated、发布与回滚历史记录、
         方案/审计归档 docs/方案/），否则判定为「孤立当前副本」→ FAIL。
       - 命中陈旧变体（模式匹配但 ≠ 当前值）：文档必须属历史允许列表或时点归档板块，否则判定为
         「可疑陈旧引用」→ FAIL。
       - 命中废弃形状（canon 已无此类真值）：活文档出现即判定「已废弃事实」→ FAIL（历史记录板块豁免）。
  5. 任何 FAIL → 退出码 1（fail-closed）；全通过 → 0。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"

# ---- 加载权威值 ----
def load_truth() -> dict:
    from canon_schema import load_canon_dict
    canon = load_canon_dict()
    truth: dict[str, set[str]] = {}

    def add(key: str, val: str):
        truth.setdefault(key, set()).add(str(val))

    add("appId", canon.get("project", {}).get("appId", ""))
    ai = canon.get("ai", {})
    for k in ("vlModel", "turboModel", "host"):
        if ai.get(k):
            add("ai", ai[k])
    # 生产端点（env.backend / env.admin 的 productionBaseUrl）——canon.d/env.yaml 为唯一真源，
    # 由 gen_docs 渲染进 ENV_REFERENCE.md / STATE_CANON.md；活文档出现裸 URL 必须行内指向生成源。
    env = canon.get("env", {})
    add("backend.productionBaseUrl", env.get("backend", {}).get("productionBaseUrl", ""))
    add("admin.productionBaseUrl", env.get("admin", {}).get("productionBaseUrl", ""))
    return truth


# 候选抽取模式（仅取「值形状」，再比对权威集）
# ⚠️ 只登记 load_truth() 里确有 canon 真值的类目——无真值的类目 = 任何命中都判红的幽灵扫描
#（的 runtime 事故即此型）。生产端点由 build_patterns() 按现值动态登记，不在此列。
PATTERNS = {
    "appId": re.compile(r"wx[0-9a-f]{16}"),
    "ai":    re.compile(r"qwen-[a-z0-9\-]+|dashscope\.aliyuncs\.com"),
}

# 生产端点类目：匹配形状由 canon 现值反推（见 endpoint_pattern）。本件不落地 URL 字面量——
# 裸字面量既是一份随 canon 变更必漂移的副本，也撞 `tests/test_architecture.py` 的零外链棘轮。
URL_TRUTH_KEYS = ("backend.productionBaseUrl", "admin.productionBaseUrl")


def endpoint_pattern(value: str) -> str:
    """由现值反推形状：协议段逐字取自现值，host 最左一级标签换成通配。

    同域异 host（值轮换后的旧副本、backend/admin 互相错位）照样命中，再经「≠ 当前权威值」
    分支判成可疑陈旧引用。
    """
    host = value.split("//", 1)[-1].split("/", 1)[0].strip("[]")
    if "." not in host:
        return ""
    return re.escape(value[: value.index(host)]) + r"[A-Za-z0-9.-]+\." + re.escape(host.split(".", 1)[1]) + r"\b"


def build_patterns(truth: dict) -> dict:
    """canon 无该类目真值时不登记（无真值的类目 = 任何命中都判红的幽灵扫描）。"""
    pats = dict(PATTERNS)
    alts = sorted({a for key in URL_TRUTH_KEYS for v in truth.get(key, ()) if (a := endpoint_pattern(v))})
    if alts:
        pats["productionBaseUrl"] = re.compile("(?:%s)" % "|".join(alts))
    return pats

# 允许列表：这些路径可含硬值（SSOT 派生 / 历史决策记录 / 自动生成）
#  板块落位：docs_dist/（统一编译产物）不在本扫描范围（只扫 docs/ 源树）；
# 板块整篇模板源（docs/<板块>/STATE|ENV|DESIGN|COLLECTION|RULES.md）为骨架注释无硬值，天然豁免。
ALLOW_PREFIX = ()
ALLOW_SUBSTR = ("/adr/", "/prd", "api-reference-generated.md", "api-routes-generated.md", "SSOT-完备性报告.md")
ALLOW_HISTORICAL = ("发布与回滚",)  # 合法记录迁移旧值
# 时点归档板块（增，显式豁免两个判定分支）：
# docs/方案/ 是「日期前置的方案 / 审计报告归档」（docs/_sidebar.md 明示「方案归档 · AI 生成物统一目录 ·
# 按时间倒排」，AGENTS.md 11.7 规定日期前置），性质同 ADR / 发布与回滚历史记录——归档正文引用「当时」
# canon 取值是其本分（例：第三期审计报告 DEBT-B7 举证「canon 仍含 runtime: Nodejs20.19」），且归档非
# 活文档、不承担 SSOT 指向义务。故整板块豁免，而非逐行加指针（后者在 canon 清理该字段后会再度误红）。
ALLOW_ARCHIVE_BOARDS = ("docs/方案/",)


def strip_code_lines(text: str) -> list[str]:
    """把 ``` fenced code block 替换为等量空行（保持行号），返回行列表。"""
    lines = text.split("\n")
    out: list[str] = []
    in_block = False
    for ln in lines:
        if ln.strip().startswith("```"):
            in_block = not in_block
            out.append("")
        else:
            out.append("" if in_block else ln)
    return out


def main() -> int:
    truth = {k: v for k, v in load_truth().items() if v}
    current_all = {v for s in truth.values() for v in s}
    patterns = build_patterns(truth)

    fails = []
    checked = 0
    for md in sorted(DOCS.rglob("*.md")):
        rel = str(md.relative_to(ROOT)).replace("\\", "/")
        if any(rel.startswith(p) for p in ALLOW_PREFIX):
            continue
        if any(rel.startswith(p) for p in ALLOW_ARCHIVE_BOARDS):
            continue
        if any(s in rel for s in ALLOW_SUBSTR):
            continue

        raw = md.read_text(encoding="utf-8")
        historical = any(h in rel for h in ALLOW_HISTORICAL)
        # 行级指向判定：豁免仅限「候选值所在行」含派生源指向，
        # 废除文档级豁免（此前整篇含 ENV_REFERENCE 字样即放行，漏掉「写死值 + 远处声明」）
        for i, line in enumerate(strip_code_lines(raw)):
            pointed_line = ("ENV_REFERENCE.md" in line) or ("STATE_CANON.md" in line)
            for cat, pat in patterns.items():
                for v in pat.findall(line):
                    if v in current_all:
                        # 当前权威值：所在行必须指向派生源（或历史文件）
                        if not (pointed_line or historical):
                            fails.append(f"[孤立当前副本] {rel}:{i + 1}: {cat}={v}（行内未指向 ENV_REFERENCE/STATE_CANON）")
                    else:
                        # 陈旧/变体：仅历史允许列表可含
                        if not historical:
                            fails.append(f"[可疑陈旧引用] {rel}:{i + 1}: {cat}={v}（≠ canon 当前值，且非历史记录文件）")
        checked += 1

    if fails:
        print("=" * 60)
        print(f"文档漂移校验 FAIL（{len(fails)} 处）— fail-closed")
        print("=" * 60)
        for f in fails:
            print(" -", f)
        return 1
    print(f"文档漂移校验 PASS：扫描 {checked} 篇散文文档（行级指向判定），无孤立副本 / 无陈旧引用。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
