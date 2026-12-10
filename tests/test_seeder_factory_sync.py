# -*- coding: utf-8 -*-
"""seeder-spec 一致性守卫（Phase 4.8 · 2026-09-04）。

定位：四项断言确保 Factory / Seeder / 模板库不漂移。
  S1. check_factory_sync —— 硬缺口=0（NOT NULL 字段必须有默认/占位），允许 warning
  S2. baseline_tables.ts —— KEEP_TABLES 覆盖 BASELINE_TABLES ∪ FRAMEWORK_TABLES ∪ approval_flows
  S3. template_schema.ts —— 通过 import 引用 KEEP_TABLES（不各自维护），同源防漂移
  S4. computeHash 指纹 —— 覆盖基准 seeder（01_BaselineSeeder 的常量数组文本）

运行：python -m pytest tests/test_seeder_factory_sync.py -v
"""
from __future__ import annotations

import os
import re
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHECK_SYNC = os.path.join(ROOT, "tools", "check_factory_sync.py")
BASELINE_TABLES_TS = os.path.join(ROOT, "server", "database", "seeder_lib", "baseline_tables.ts")
TEMPLATE_SCHEMA_TS = os.path.join(ROOT, "server", "database", "seeder_lib", "template_schema.ts")

sys.path.insert(0, os.path.join(ROOT, "tools"))


def _run_check_factory_sync():
    """subprocess 跑 check_factory_sync.py --check，返回 (rc, stdout)。"""
    r = subprocess.run(
        [sys.executable, CHECK_SYNC, "--check"],
        cwd=ROOT, capture_output=True, text=True, timeout=60,
    )
    return r.returncode, r.stdout + r.stderr


# ─── S1 check_factory_sync 硬缺口 = 0 ───────────────────────────────────────

def test_S1_check_factory_sync_rc_zero():
    """S1：check_factory_sync 返回 rc=0（NOT NULL 字段全有值，允许 FK 占位 warning）。"""
    rc, out = _run_check_factory_sync()
    assert rc == 0, (
        "check_factory_sync 返回 rc=%d —— 存在 NOT NULL 硬缺口（factory 忘了填）\n%s"
        % (rc, out[-3000:])
    )


def test_S1_no_null_values_in_factory():
    """S1b：解析 check_factory_sync 输出确认无 '值为null' 类告警。

    （NOT NULL 字段值为 null 比完全缺失更糟 —— 意味着迁移后直接报错）
    """
    _, out = _run_check_factory_sync()
    assert "值为null" not in out, (
        "Factory 中 NOT NULL 字段值为 null —— 迁移后直接 INSERT 失败\n%s" % out
    )


# ─── S2 baseline_tables.ts KEEP_TABLES 内容校验 ──────────────────────────────

def _parse_baseline_tables_ts():
    """解析 baseline_tables.ts，返回 {BASELINE_TABLES, FRAMEWORK_TABLES, CONFIG_TABLES, KEEP_TABLES}。

    KEEP_TABLES 使用 `...BASELINE_TABLES` 等展开语法，需递归合并。
    """
    with open(BASELINE_TABLES_TS, encoding="utf-8") as f:
        src = f.read()

    result = {}
    for const_name in ("BASELINE_TABLES", "FRAMEWORK_TABLES", "CONFIG_TABLES"):
        m = re.search(
            r"export\s+const\s+" + const_name + r"[^=]*=\s*(?:readonly\s+)?\[([\s\S]*?)\]",
            src,
        )
        if m:
            items = re.findall(r"'([^']+)'", m.group(1))
            result[const_name] = items

    m_keep = re.search(
        r"export\s+const\s+KEEP_TABLES[^=]*=\s*new\s+Set\(\[([\s\S]*?)\]\)",
        src,
    )
    if m_keep:
        body = m_keep.group(1)
        keep_items = []
        for ref in re.findall(r"\.\.\.(\w+)", body):
            keep_items.extend(result.get(ref, []))
        keep_items.extend(re.findall(r"'([^']+)'", body))
        result["KEEP_TABLES"] = keep_items

    return result


def test_S2_baseline_tables_file_exists():
    """S2a：baseline_tables.ts 存在且可解析。"""
    assert os.path.isfile(BASELINE_TABLES_TS), "baseline_tables.ts 不存在"
    parsed = _parse_baseline_tables_ts()
    assert parsed, "baseline_tables.ts 无法解析"
    assert "BASELINE_TABLES" in parsed, "baseline_tables.ts 缺 BASELINE_TABLES"
    assert "FRAMEWORK_TABLES" in parsed, "baseline_tables.ts 缺 FRAMEWORK_TABLES"
    assert "CONFIG_TABLES" in parsed, "baseline_tables.ts 缺 CONFIG_TABLES"
    assert "KEEP_TABLES" in parsed, "baseline_tables.ts 缺 KEEP_TABLES"


def test_S2_keep_tables_is_union_of_three_sources():
    """S2b：KEEP_TABLES 必须 = BASELINE_TABLES ∪ FRAMEWORK_TABLES ∪ CONFIG_TABLES。

    （2026-09-10 分类化）第三个来源由字面量 `{'approval_flows'}` 提升为具名 `CONFIG_TABLES`
    ——全局配置/参考数据表：真相在 migrations 幂等播种或线上后台配置，**不经 BaselineSeeder**，
    故不得并入 BASELINE_TABLES（会被 wipe 重建清掉），但必须进 KEEP_TABLES
    （模板库结构克隆不带数据，漏登记即测试库 0 行 → 依赖它的链路静默降级）。
    """
    parsed = _parse_baseline_tables_ts()
    baseline = set(parsed["BASELINE_TABLES"])
    framework = set(parsed["FRAMEWORK_TABLES"])
    config = set(parsed["CONFIG_TABLES"])
    expected = baseline | framework | config
    actual = set(parsed["KEEP_TABLES"])
    missing = expected - actual
    extra = actual - expected
    assert not missing, "KEEP_TABLES 缺条目：%s（请确认是否应并入）" % sorted(missing)
    assert not extra, "KEEP_TABLES 有多余条目：%s（疑似误加，请确认）" % sorted(extra)
    # 三来源互斥：同一表不得同时以两种身份出现（否则 wipe 语义自相矛盾）
    overlap = (baseline & framework) | (baseline & config) | (framework & config)
    assert not overlap, "KEEP 三来源存在交集（wipe 语义矛盾）：%s" % sorted(overlap)
    # CONFIG_TABLES 正是「必须带数据克隆、又不能被 BaselineSeeder 清」的一类
    assert "approval_flows" in config, (
        "approval_flows 必须在 CONFIG_TABLES：它是审批流引擎的配置数据（流程定义与节点），"
        "不进 KEEP 则模板库克隆后 0 行 ⇒ 审批域在测试库里静默不可用"
    )


def test_S2_baseline_tables_seed_related_exist_in_keep():
    """S2c：BaselineSeeder 产出的每张基准表都在 KEEP_TABLES 里。"""
    parsed = _parse_baseline_tables_ts()
    keep = set(parsed["KEEP_TABLES"])
    for table in parsed["BASELINE_TABLES"]:
        assert table in keep, "BASELINE_TABLES 表 %s 不在 KEEP_TABLES —— 桥 reset 会清掉它！" % table


# ─── S3 template_schema.ts 必须 import 同源 KEEP_TABLES ─────────────────────

def test_S3_template_schema_imports_baseline_tables():
    """S3a：template_schema.ts 从 baseline_tables.js import KEEP_TABLES（同源防漂移）。"""
    with open(TEMPLATE_SCHEMA_TS, encoding="utf-8") as f:
        src = f.read()
    m = re.search(
        r"import\s*\{[^}]*KEEP_TABLES[^}]*\}\s*from\s*['\"].*baseline_tables",
        src,
    )
    assert m, (
        "template_schema.ts 未从 baseline_tables import KEEP_TABLES —— "
        "请确认是否在 import 行合并进了 KEEP_TABLES"
    )


def test_S3_template_schema_uses_keep_tables():
    """S3b：template_schema.ts 实际用到了 KEEP_TABLES（has() 或迭代）。"""
    with open(TEMPLATE_SCHEMA_TS, encoding="utf-8") as f:
        src = f.read()
    assert "KEEP_TABLES" in src, "template_schema.ts import 了 KEEP_TABLES 但没用到"


def test_S3_template_schema_no_duplicate_keep_list():
    """S3c：template_schema.ts 不应自己维护另一份 KEEP_TABLES（会漂移）。"""
    with open(TEMPLATE_SCHEMA_TS, encoding="utf-8") as f:
        src = f.read()
    m = re.search(r"new\s+Set\(\[", src)
    assert not m or "KEEP_TABLES" in src[m.start() - 20:m.start() + 50], (
        "template_schema.ts 疑似自己 new Set([...]) 维护了表清单 —— "
        "请改从 baseline_tables 复用"
    )



def test_S4_compute_hash_covers_baseline_seeder():
    """S4：模板库 seed 指纹必须纳入 BaselineSeeder 的常量数组文本。

    buildTemplateSchema 按 seed 指纹判定是否重建模板库；基准 seeder 漂移不进指纹，
    则测试库克隆出的基准数据陈旧且不触发重建。
    """
    with open(TEMPLATE_SCHEMA_TS, encoding="utf-8") as f:
        src = f.read()
    m = re.search(r"const\s+seed\s*=\s*sha256\(([^\n]*)\)", src)
    assert m, "template_schema.ts 未找到 seed 指纹计算行"
    seed_expr = m.group(1)
    ref = re.search(r"const\s+(\w+)\s*=\s*path\.join\(root,[^)]*01_BaselineSeeder", src)
    assert ref and ref.group(1) in seed_expr, (
        "computeHash 的 seed 指纹未包含 01_BaselineSeeder.ts —— "
        "基准 seeder 漂移不会触发模板库重建"
    )

# ─── S5 模板库新鲜度必须覆盖基准数据面 ─────────────────────────────────
def test_S5_template_freshness_covers_keep_data_sig():
    """模板重建判定必须带 KEEP 数据指纹（2026-10-23）。

    三项 hash 全看文件：源库基准数据被重播/清空/补行时一字不变 ⇒ 模板被判「最新」不重建。
    实证＝灌完基准种子后模板不重建，29 枚用例红、看着像修链没生效（只能人工 DROP 模板库）。
    """
    with open(TEMPLATE_SCHEMA_TS, encoding="utf-8") as f:
        src = f.read()
    assert "computeKeepDataSig" in src, "模板新鲜度不覆盖基准数据（灌种子后不重建）"
    assert "data_sig" in src, "template_meta 未记录数据指纹"
