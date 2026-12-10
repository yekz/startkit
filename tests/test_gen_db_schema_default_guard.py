# -*- coding: utf-8 -*-
"""canon desc「默认 X」→ SQL DEFAULT 的渲染守卫。

拦的形态＝生成器把 desc 里的**叙述性**「默认」当成字段默认值渲进 DDL：
`canon.d/data.xprj.collections.yaml` 的 `unit_id`（bigint）曾因此渲成
`table.bigInteger('unit_id').defaultTo('单位')`，MySQL 8 严格模式（`STRICT_TRANS_TABLES`）
直接 `ER_INVALID_DEFAULT` 拒建表 ⇒ 一切从零建库的守卫连坐；同族第二枚
`task_templates.available_time` DDL 合法但语义错（varchar 落了一串中文）。

本文件只读（不写盘、不连库），故不进 `scripts/git-hooks/pytest_serial_files.txt` 串行组。
"""
import os
import re
import sys

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
import gen_db_schema as gen  # noqa: E402
from canon_schema import load_canon  # noqa: E402

INIT_MIGRATION = os.path.join(ROOT, "server", "database", "migrations", "100_init_mysql_schema.ts")

# 整数族＝knex 方法名（`map_type` 的第一元），判据走渲染真路径而非 canon 类型拼写，
# 这样「新 canon 类型映成整数族但漏进 `_validate_default_value` 前缀族」也会被抓。
_INTEGER_KNEX_METHODS = ("integer", "bigInteger", "smallInteger", "tinyInteger")


def test_numeric_types_only_accept_digits():
    """数字族逐枚只认纯数字（`bigint` 曾整族漏网，落到 string 放行支路）。

    枚举手法的清单＝`_TYPE_MAP` 里映成整数／小数 knex 方法的那些 canon 类型名，
    新增数字型 canon 类型不必改本用例即自动纳入。
    """
    spelled = [
        name for name, (knex_method, _ts, args, _prep) in gen._TYPE_MAP.items()
        if knex_method in _INTEGER_KNEX_METHODS or knex_method == "decimal"
    ]
    assert "bigint" in spelled and "integer" in spelled, spelled
    for t in spelled:
        assert gen._validate_default_value("单位", t) is False, t
        assert gen._validate_default_value("最早可完成时刻", t) is False, t
        assert gen._validate_default_value("12", t) is True, t
        assert gen._validate_default_value("-1.5", t) is True, t


def test_string_branch_still_accepts_short_chinese_value():
    """自证反例：同一枚值在 string 型下仍放行 ⇒ 证明上面拦的是类型分支而非值本身。"""
    assert gen._validate_default_value("单位", "string") is True


def test_no_canon_integer_field_renders_string_default():
    """canon 全量扫描：整数族字段的 desc 不得再被解析出字符串默认值（防同族复发）。"""
    bad = []
    for cname, cdef in load_canon().data.collections.items():
        for f in cdef.fields:
            if gen.map_type(f.type, f.name, cname)[0] not in _INTEGER_KNEX_METHODS:
                continue
            rendered = gen._parse_default_from_desc(f.desc, f.type)
            if rendered is None:
                continue
            if re.fullmatch(r"-?\d+", rendered) or rendered in ("true", "false"):
                continue
            if rendered.startswith("knex.raw"):
                continue
            bad.append("%s.%s (type=%s) → %s ｜ desc=%s"
                       % (cname, f.name, f.type, rendered, (f.desc or "")[:60]))
    assert not bad, (
        "canon desc 的叙述性「默认 X」被渲染成整数列的 SQL DEFAULT（MySQL 严格模式会拒建表）：\n"
        + "\n".join(bad)
        + "\n修法二选一：① desc 把「默认」改成「缺省」等同义词（该列真有默认值时改用 `default:` 键登记）；"
          "② 若该 canon 类型本应走数字校验，补 `tools/gen_db_schema.py::_validate_default_value` 的类型前缀族。"
    )


def test_init_bundle_renders_no_cjk_default_on_numeric_columns():
    """产物侧兜底：整包 init migration 里数字列不得带中文 DEFAULT。"""
    src = read_text(INIT_MIGRATION)
    hits = [
        line.strip() for line in src.splitlines()
        if re.search(r"table\.(bigInteger|integer|smallInteger|tinyInteger|bigIncrements|increments)\s*\(", line)
        and re.search(r"defaultTo\(\s*['\"][^'\"]*[\u4e00-\u9fff]", line)
    ]
    assert not hits, "从零建库 migration 的数字列出现中文 DEFAULT：\n" + "\n".join(hits)


# ── 从零建库链的幂等探测（乙，「从零建库四选一＝乙」）──────────
#   整包 100_init 已把 canon 全集建齐，链内每枚同表 `createTable` 在 fresh 场景必撞
#   `ER_TABLE_EXISTS_ERROR`（1050）；`migration:run` 首错即断 ⇒ 一支炸＝整条断。
#   生成器侧的口径＝单文件模式必须输出 `hasTable` 早退（存量 22 枚由 B1 极窄例外就地补插，
#   今后新生成的单表迁移天然带探测）。判据与 `tools/check_migration_history.py` 的
#   `PROBE_UP_RE`／`PROBE_DOWN_RE`／锚点**同源**——生成器改了形态而 B1 例外判据没跟上，
#   下一枚同类改动就会「明明是防线却不放行」，故这里钉的是同一组正则而不是另写一份字面量。
def _render_single(cname: str) -> str:
    import check_migration_history as hist  # noqa: PLC0415  （同在 tools/，判据同源用）
    canon = load_canon()
    c = canon.data.collections[cname]
    rendered = gen.render_migration(
        cname, gen.pascal(cname), list(c.fields), cname, "900", False,
        relations=canon.data.relations, all_collections=set(canon.data.collections),
        unique_cols=getattr(c, "unique", []))
    up = rendered.split(hist.UP_ANCHOR + "\n", 1)[1].split("\n", 1)[0]
    down = rendered.split(hist.DOWN_ANCHOR + "\n", 1)[1].split("\n", 1)[0]
    assert hist.PROBE_UP_RE.match(up), (cname, up)
    assert hist.PROBE_DOWN_RE.match(down), (cname, down)
    return rendered


def test_single_mode_render_carries_the_has_table_probe():
    """生成器输出＝B1 例外认的那种探测（逐字形态＋早退位置都对得上）。"""
    #   （审批任务，与另两枚同为「带 relations 的 team_scoped 业务表」同形），样本数仍 3。
    #   同为 team_scoped 业务表且带 relations），样本数仍 3。
    #   换成两枚现役带 relations 的 team_scoped 表（任务实例／表单提交），样本数仍 3。
    for cname in ("approval_tasks", "task_instances", "form_submissions"):
        body = _render_single(cname)
        assert body.index("hasTable") < body.index("this.schema.createTable("), cname
        assert body.index("!(await this.schema.hasTable") < body.index("this.schema.dropTable("), cname


def test_bundle_mode_render_carries_no_probe():
    """整包 100_init 是 fresh 基线本身，不该出现「表已在即空转」——它没有对手。"""
    import check_migration_history as hist  # noqa: PLC0415
    canon = load_canon()
    cname = "approval_tasks"  # 2026-10-22 售后域删除：原样本 after_sale_orders 随域下线
    c = canon.data.collections[cname]
    block = gen.render_migration(
        cname, gen.pascal(cname), list(c.fields), cname, "100", False,
        relations=canon.data.relations, all_collections=set(canon.data.collections),
        unique_cols=getattr(c, "unique", []), mode="bundle")
    assert "hasTable" not in block, block[:400]
    assert hist.UP_ANCHOR not in block, block[:400]
