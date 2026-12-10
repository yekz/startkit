#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gen_db_schema.py — 由 canon 的 data.collections 派生 MySQL migration + Lucid 模型 @column 块。

定位（P-2 schema 单源收口，2026-08-29；MySQL 迁移 2026-09-02 扩展）：
    canon.d/data.collections.yaml        ← 唯一真源（主片；各产品域另有分片
    canon.d/data.<域>.collections.yaml     `data.<域>.collections.yaml`，由 canon.d/data.yaml 的
                                           `!include_merge` 装配；归属单源＝canon_schema.collection_source_file）
            ├──→ server/database/migrations/NNN_create_XXX_table.ts  （增量模式）
            │   或 server/database/migrations/100_init_mysql_schema.ts （整包模式 --init-bundle）
            └──→ server/app/models/Xxx.ts 的 @column 块

设计约束（每一条都是实测撞出来的，改代码前先读）：
    1) 增量模式：保持 migration 既有序号（NNN 决定迁移执行顺序）。先扫描 `NNN_create_XXX_table.ts`
       建 table→(序号,路径) 映射，命中即复用原序号；未命中才取 max+1 新建。
    2) 增量模式只重生成 `_create_XXX_table.ts`。`NNN_add_*` / `NNN_alter_*` 是手工追加迁移，
       重生成会吞掉它们——必须排除。
    3) json 列（object/array/…[]/list）在 MySQL 里落 TEXT，运行时形态是 JSON 字符串。
       TS 声明为 `string | null`，Lucid prepare/consume 钩子负责 stringify/parse。
    4) 可空性单一判定入口 = canon_schema.resolve_nullable()，本脚本不得自行解析 `?` 后缀。
    5) 生成物无时间戳、纯函数渲染（可重复比对，`--check` 依赖此性质）。
    6) 整包模式（--init-bundle）：跳过序号扫描，一次性生成 100_init_mysql_schema.ts，
       包含全部 55 张表的建表语句。生成后应手动删除 0*_create_XXX_table.ts 旧迁移。

用法：
    python tools/gen_db_schema.py --collection change_requests   # 增量：单个集合
    python tools/gen_db_schema.py --collection a --collection b  # 增量：多个
    python tools/gen_db_schema.py --all                          # 增量：全部（有既有 migration 的）
    python tools/gen_db_schema.py --check                        # 干跑比对，有 diff 退出码 1
    python tools/gen_db_schema.py --init-bundle                  # 整包：全部 55 表 → 100_init_mysql_schema.ts
"""
from __future__ import annotations

import argparse
import os
import re
import sys

# Windows 控制台默认 GBK：本脚本的 ✅/❌ 提示会在**判定为失败的那一行**抛 UnicodeEncodeError，
# 把真实结论（哪些生成物漂移）盖掉（实测  `--all --check`）。stdout/stderr 钉 UTF-8。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")
from collections import OrderedDict

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _disp_path(path: str) -> str:
    """展示用相对路径。守卫的守卫把迁移副本建在另一枚盘上（Windows tmp 在 C:、本仓在 E:），
    `os.path.relpath` 跨盘直接 ValueError——此处退回绝对路径，判据不受影响。"""
    try:
        return os.path.relpath(path, REPO_ROOT).replace(os.sep, "/")
    except ValueError:
        return path.replace(os.sep, "/")

sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))

from canon_schema import collection_source_file, load_canon, resolve_nullable  # noqa: E402

MIGRATIONS_DIR = os.path.join(REPO_ROOT, "server", "database", "migrations")
# 已归档出链的 SQLite 方言迁移（OD-05-C）：不再生成，但**必须看得见**——看不见就会把
# 「这张表的建表迁移在哪」判成「没有」，进而新建一支同号语义的增量迁移去重建已存在的表。
LEGACY_MIGRATIONS_DIR = os.path.join(REPO_ROOT, "server", "database", "archive", "migrations-legacy-sqlite")
MODELS_DIR = os.path.join(REPO_ROOT, "server", "app", "models")

HEADER = "由 tools/gen_db_schema.py 自动生成 — 勿手动编辑"

# ── 类型映射（canon → MySQL knex 方法 → TS + ext_args）───────────────────────
# 第三元：knex column builder 的额外参数后缀（如 decimal(14,3) 返回 ", 14, 3"；默认 ""）
# 第四元：prepare 钩子函数名（datetime → normalizeDateTime；date 列无钩子；默认 None）
# datetime? 等带 ? 后缀由 normalize_type 剥离后查基类型表，_TYPE_MAP 只存基类型
#
# MySQL 迁移类型：
#   - JSON 族 → TEXT（Lucid prepare/consume 钩子做序列化）
#   - datetime → knex dateTime()，prepare: normalizeDateTime
#   - date → knex date()，无 prepare 钩子
#   - decimal(p,s) → knex decimal(c, p, s)，参数由 DECIMAL_RE 正则提取
#   - bigint → knex bigInteger()
#   - 主键 → knex increments()（自增整数，MySQL 原生 auto_increment）
DECIMAL_RE = re.compile(r"^decimal\((\d+),(\d+)\)$")

_TYPE_MAP = {
    "string":     ("string",     "string",  "",            None),
    "integer":    ("integer",    "number",  "",            None),
    "number":     ("float",      "number",  "",            None),
    "object":     ("text",       "string",  "",            None),
    "array":      ("text",       "string",  "",            None),
    "string[]":   ("text",       "string",  "",            None),
    "number[]":   ("text",       "string",  "",            None),
    "object[]":   ("text",       "string",  "",            None),
    "list":       ("text",       "string",  "",            None),
    "boolean":    ("boolean",    "boolean", "",            None),
    "bool":       ("boolean",    "boolean", "",            None),
    "datetime":   ("dateTime",   "string",  "",            "normalizeDateTime"),
    "date":       ("date",       "string",  "",            None),
    "bigint":     ("bigInteger", "number",  "",            None),
}

_CREATE_MIGRATION_RE = re.compile(r"^(\d{3})_create_(.+)_table\.ts$")

# ── JSON 数组列（canon 派生 · AppBaseModel.serialize 序列化还原）────────────
_JSON_ARRAY_TYPES = ("array", "string[]", "number[]", "object[]", "list")

# 需要从 @app/common import 的 prepare 钩子函数（按类型收集，去重）
_DATETIME_PREPARE_FN = "normalizeDateTime"
_IMPORT_NEEDED_TYPES = {"dateTime"}  # sql_t 值


def normalize_type(t: str) -> str:
    """canon 类型归一：去 `?` 后缀、bool→boolean。查表前的唯一入口。"""
    base = t[:-1].strip() if t.endswith("?") else t.strip()
    return "boolean" if base == "bool" else base


def map_type(canon_type: str, field_name: str, collection: str):
    """canon 类型 → (sql_knex_method, ts_type, ext_args, prepare_fn_name)。

    decimal(p,s) 单独正则处理——canon 写法是 `decimal(14,3)`，normalize_type 不拆参数。
    返回第四元 prepare_fn_name 是用于 Lucid prepare 钩子的函数名，None 表示不加 prepare。
    """
    raw = canon_type.strip()
    base = normalize_type(raw)
    m = DECIMAL_RE.match(base)
    if m:
        prec, scale = m.group(1), m.group(2)
        return ("decimal", "number", f", {prec}, {scale}", None)
    if base not in _TYPE_MAP:
        raise SystemExit(
            f"[gen_db_schema] 未知 canon 类型 {canon_type!r}（{collection}.{field_name}）。"
            f"已知：{sorted(_TYPE_MAP)} + decimal(p,s)。"
        )
    return _TYPE_MAP[base]


def pascal(name: str) -> str:
    """snake_case → PascalCase（模型类名 / migration 类名）。"""
    return "".join(p.capitalize() for p in name.split("_") if p)


def col_name(field_name: str) -> str:
    """canon 字段名 → 物理列名 / 模型属性名。压平点号成下划线。"""
    return field_name.replace(".", "_")


def lucid_column_name(prop: str) -> str:
    """复刻 Lucid SnakeCaseNamingStrategy.columnName 的物理列名转换（含数字边界下划线）。"""
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", prop)
    s = re.sub(r"([0-9])([A-Za-z])", r"\1_\2", s)
    s = re.sub(r"([A-Za-z])([0-9])", r"\1_\2", s)
    s = s.lower()
    return s.strip("_")


# ── case-anything 移植（Lucid 命名策略的正向映射用）─────────────────────────
# 与上游逐字对应：magicSplit（ASCII + Latin-1 + 西里尔子集）与分隔符剥离字符类。
_CASE_MAGIC_SPLIT = re.compile(
    r"^[a-z\u00e0-\u00f6\u00f8-\u00ff\u0430-\u044f]+"
    r"|[A-Z\u00c0-\u00d6\u00d8-\u00df\u0410-\u042f][a-z\u00e0-\u00f6\u00f8-\u00ff\u0430-\u044f]+"
    r"|[a-z\u00e0-\u00f6\u00f8-\u00ff\u0430-\u044f]+"
    r"|[0-9]+"
    r"|[A-Z\u00c0-\u00d6\u00d8-\u00df\u0410-\u042f]+(?![a-z\u00e0-\u00f6\u00f8-\u00ff\u0430-\u044f])"
)
_CASE_SPACE_SPLIT = re.compile(r"\S+")
_CASE_STRIP = re.compile(r"[^a-zA-Z\u00d8\u00df\u00f8-\u00ff0-9]")


def _case_get_parts(string: str, has_spaces: bool) -> tuple[list[str], list[str]]:
    """case-anything utils.js:getPartsAndIndexes —— 返回 (词, 各词前的分隔前缀)。"""
    split_re = _CASE_SPACE_SPLIT if has_spaces else _CASE_MAGIC_SPLIT
    parts: list[str] = []
    prefixes: list[str] = []
    last_end = 0
    for m in split_re.finditer(string):
        parts.append(m.group(0))
        prefixes.append(string[last_end:m.start()].strip())
        last_end = m.end()
    tail = string[last_end:].strip()
    if tail:
        parts.append("")
        prefixes.append(tail)
    return parts, prefixes


def _case_capitalise(word: str) -> str:
    """case-anything utils.js:capitaliseWord —— 首字母大写、其余小写。"""
    m = _CASE_MAGIC_SPLIT.search(word)
    idx = m.start() if m else 0
    return word[:idx + 1].upper() + word[idx + 1:].lower()


def lucid_property_name(column: str) -> str:
    """物理列名 → Lucid 模型属性名（= `server/database/schema.ts` 的 `$columns` 取值）。

    与上方 lucid_column_name() 互为反向，但**不是它的数学逆**——命名策略有损，
    例如 `expiring_30d` → 属性 `expiring30D` → 反向得 `expiring_30_d`（≠ 原列名）。
    故禁用「往返相等」当校验手段，只能用已知样本对拍。

    真源（2026-09-17 读 node_modules 实证，勿凭记忆改写）：
        @adonisjs/lucid/orm/naming_strategies/snake_case.js → string.camelCase
        → @poppinss/string（camelCase 转发）→ case-anything 的 camelCase
        （node_modules/case-anything/dist/core.js:camelCase + utils.js 的
          magicSplit / splitAndPrefix / capitaliseWord）
    本函数逐行移植该算法：数字自成一个词，故其后的字母会被大写
    （`expiring_30d` → `expiring30D`，非 `expiring30d`；`expiring_7d` → `expiring7D`）。
    """
    normal = column.strip()
    has_spaces = " " in normal
    parts, _prefixes = _case_get_parts(normal, has_spaces)
    # case-anything: keepSpecialCharacters=false 且未传 keep → 剥非字母数字并丢弃分隔前缀
    words = [_CASE_STRIP.sub("", raw) for raw in parts]
    result = ""
    for i, word in enumerate([w for w in words if w]):
        first = word[0] if word else ""
        if i == 0 or not (first and _CASE_MAGIC_SPLIT.match(first)):
            result += word.lower()
        else:
            result += _case_capitalise(word)
    return result


def _sql_literal(v) -> str:
    """把 canon default 渲染成 knex .defaultTo() 里的 JS 字面量。"""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("\\", "\\\\").replace("'", "\\'") + "'"


# 迁移文件名前缀 = 执行序号（三位）。运行链里所有件都占号，不只 `_create_`。
_MIG_NUM_RE = re.compile(r"^(\d{3})_")


def _max_migration_num() -> int:
    """运行链内已占用的最大序号。

    为什么不能只看 `_create_XXX_table.ts`：`NNN_add_*` / `NNN_alter_*` 是手工追加的迁移，
    同样占号。只看 create 会让新表拿到一个与追加件**相同**的序号（实测撞在
    `202_add_xprj_sync_indexes.ts` 上，生成的 `202_create_xprj_pur_bills_table.ts` 与它同号）。
    同号双份是 A8① 清过的那类债（编号清零 + 硬守卫），禁止再生成一份。
    """
    nums = [int(m.group(1)) for fn in (os.listdir(MIGRATIONS_DIR) if os.path.isdir(MIGRATIONS_DIR) else [])
            if (m := _MIG_NUM_RE.match(fn))]
    return max(nums, default=0)


def scan_migrations() -> dict[str, tuple[str, str, bool]]:
    """扫迁移目录，返回 table → (序号, 文件名, 是否已归档出链)。只收 `_create_XXX_table.ts`。

    归档目录（`LEGACY_MIGRATIONS_DIR`）一并扫，但带 `True` 标记：调用方据此**拒绝生成**——
    那些表由 100_init 整包基线负责，重建一份 create-table 迁移等于造第二份执行序。
    """
    out: dict[str, tuple[str, str, bool]] = {}
    for dir_path, archived in ((MIGRATIONS_DIR, False), (LEGACY_MIGRATIONS_DIR, True)):
        if not os.path.isdir(dir_path):
            continue
        for fn in sorted(os.listdir(dir_path)):
            m = _CREATE_MIGRATION_RE.match(fn)
            # 先扫运行链：同号双份时链内优先（归档件只在链内没有时才算数）
            if m and m.group(2) not in out:
                out[m.group(2)] = (m.group(1), fn, archived)
    return out


# ── 跳过的外键（SSOT，硬编码集合）─────────────────────────────────────────────
# 原因①：子表外键列类型与父表主键类型不匹配（父表是 integer PK，子表列是 string）。
# 原因②（[STABLE-CORE] ，用户裁定方案C）：task_templates.team_id→teams——
# 应用对 scope='global' 的预置巡查模板（origin=preset）刻意写 team_id=0 作「无店铺归属」
# 哨兵（见 server/app/services/team-service.ts 与 AdminController.ts）。SQLite 时代无 FK
# 不炸；改走真实 MySQL（L0-3 桥读写同库）后该哨兵撞 FK。0 是设计内占位而非真实引用，
# 故保留 belongsTo 关系（查询语义）但跳过 DB 物理外键。ORM 关系仍条列在 data.relations.yaml。
_SKIP_FKS: set[tuple[str, str]] = {
    ("task_templates", "team_id"),
}


def _collect_belongs_tos(relations, all_collections: set[str]) -> list[tuple[str, str, str]]:
    """收集所有有效 belongsTo 外键。

    返回 [(child, fk, parent), ...] —— 排除 morphTo / 自引用 / _SKIP_FKS / 父表不在集合 /
    显式声明 no_db_fk: true 的关系（只声明 ORM、不建 DB 物理 FK，102 语义：audit_logs）。
    """
    out: list[tuple[str, str, str]] = []
    if not relations:
        return out
    for r in relations:
        if getattr(r, "type", None) != "belongsTo":
            continue
        child = getattr(r, "model", None)
        parent = getattr(r, "to", None)
        fk = getattr(r, "foreign_key", None) or f"{child}_id" if child else None
        if not child or not parent or not fk:
            continue
        if getattr(r, "no_db_fk", False):      # no_db_fk: 逻辑关系存在，但不建 DB FK
            continue
        if child == parent:                    # 自引用不进环
            continue
        if parent not in all_collections:       # 父表不在 canon 集合
            continue
        if (child, fk) in _SKIP_FKS:            # 硬编码跳过
            continue
        out.append((child, fk, parent))
    return out


def _detect_cycle_fks(collections: OrderedDict, relations) -> set[tuple[str, str]]:
    """检测属于循环依赖的外键集合。

    返回 {(child, fk), ...} —— 这些外键应该放到 CREATE TABLE 之后用 ALTER TABLE 补。
    """
    all_names = set(collections.keys())
    btos = _collect_belongs_tos(relations, all_names)

    # 构建依赖图
    deps: dict[str, set[str]] = {n: set() for n in all_names}
    for child, _fk, parent in btos:
        deps[child].add(parent)

    # Kahn 拓扑排序 → 不在 visited 里的就是环中节点
    in_deg = {n: 0 for n in all_names}
    rev: dict[str, list[str]] = {n: [] for n in all_names}
    for n, ds in deps.items():
        for d in ds:
            in_deg[n] += 1
            rev[d].append(n)

    q = [n for n in all_names if in_deg[n] == 0]
    visited: set[str] = set()
    while q:
        n = q.pop(0); visited.add(n)
        for m in rev[n]:
            in_deg[m] -= 1
            if in_deg[m] == 0:
                q.append(m)

    ring_nodes = all_names - visited
    if not ring_nodes:
        return set()

    # 环中的外键 = 子表或父表在 ring_nodes 里的
    cycle_fks: set[tuple[str, str]] = set()
    for child, fk, parent in btos:
        if child in ring_nodes or parent in ring_nodes:
            cycle_fks.add((child, fk))
    return cycle_fks


def _render_foreign_keys(collection: str, table: str, relations,
                         all_collections: set[str],
                         cycle_fks: set[tuple[str, str]] | None = None,
                         skip_cycle: bool = True) -> list[str]:
    """为单表渲染 `.foreign().references().inTable()` 行列表。

    skip_cycle=True 时跳过循环外键（用于 CREATE TABLE 块）；
    skip_cycle=False 时只输出循环外键（用于最后 ALTER TABLE 块）。
    """
    out: list[str] = []
    for child, fk, parent in _collect_belongs_tos(relations, all_collections):
        if child != collection:
            continue
        is_cycle = cycle_fks is not None and (child, fk) in cycle_fks
        if skip_cycle and is_cycle:
            continue
        if not skip_cycle and not is_cycle:
            continue
        out.append(
            f"    table.foreign('{fk}').references('id').inTable('{parent}')"
        )
    return out


# ── 渲染：增量单表 migration ──────────────────────────────────────────────────

def _parse_default_from_desc(desc: str | None, ftype: str | None) -> str | None:
    """从 canon 字段 desc 里解析「默认 X」的值，返回 .defaultTo(...) 里的 JS 字面量字符串。

    返回 None 表示无法解析或 desc 不含可信默认值。

    严格过滤规则（防 desc 里「默认项标记 / 默认加载店」这类非值语义词误匹配）：
      - 模式 A（括号标注默认）：如 full=通班（默认）→ 取 key 'full'，最可信
      - 模式 B（「默认 X」紧跟）：X 必须通过类型校验
        · boolean: 必须是 true/false
        · integer/decimal: 必须是数字
        · string: 必须是短 token（≤ 20 字符，不含中文标点）
    """
    if not desc:
        return None
    val: str | None = None

    # 模式 A：括号里标注「默认」（如 full=通班（默认））— 最可信，不用类型过滤
    m = re.search(r"(\w+)\s*[=:]\s*[^（(]*?[（(]默认[)）]", desc)
    if m:
        val = m.group(1).strip()

    # 模式 B：遍历所有「默认 X」出现，找第一个通过类型校验的值
    if val is None:
        for m in re.finditer(r"默认\s*[:：]?\s*([^\s，。；（）()、]+)", desc):
            candidate = m.group(1).strip()
            if _validate_default_value(candidate, ftype):
                val = candidate
                break

    if val is None:
        return None

    # 布尔
    if val.lower() == "true":
        return "true"
    if val.lower() == "false":
        return "false"
    # 数字
    if re.fullmatch(r"-?\d+", val):
        return val
    # raw SQL 字面量
    if val.upper() in ("CURRENT_TIMESTAMP", "NOW()"):
        return f"knex.raw('{val}')"
    # 字符串：剥离可能的中文引号 / 英文引号
    val = val.strip("""'"「」『』""『』""")
    return _sql_literal(val)


def _validate_default_value(val: str, ftype: str | None) -> bool:
    """校验 desc 里解析的默认值是否可信（防误匹配「默认项标记」→ val='项标记'）。"""
    if not val or len(val) > 30:
        return False
    t = (ftype or "").lower()
    # 数组/对象型：desc 里「默认标签」「默认数量」是字段名语素而非默认值
    # （实测 item_masters.default_tags 被误渲成 TEXT DEFAULT '标签'，MySQL 直接拒绝）
    if t.endswith("[]") or t in ("object", "json"):
        return False
    # boolean 类型：必须是 true/false
    if "bool" in t:
        return val.lower() in ("true", "false")
    # 数字型（bigint/smallint/mediumint 与 int 不同前缀，必须逐个点名）：必须是纯数字
    # （实测 unit_id: bigint 被误判成 string 支路、渲成 BIGINT DEFAULT '单位'，MySQL 严格模式拒建表）
    if t.startswith(("int", "bigint", "smallint", "mediumint", "dec", "float", "double", "numeric")) or t == "number":
        return bool(re.fullmatch(r"-?\d+(\.\d+)?", val))
    # string 类型：不能是中文短语（含中文标点的长字符串）
    # 允许的：英文单词、枚举 key、颜色码 (#xxx)、时间 (HH:mm)、短中文（≤ 3 字如「件」）
    if len(val) > 15:
        return False
    # 过滤明显的非值：以「项/加载/标记/设置」开头的中文词
    bad_prefixes = ("项", "加载", "标记", "设置", "配置", "路径", "列表", "历史", "迁移")
    if val.startswith(bad_prefixes):
        return False
    return True


def _render_functional_index(table: str, iname: str, cols: list[str],
                             exprs: list[str], unique: bool) -> str:
    """canon `Collection.indexes[].expr` → createTable 之后的一条 raw ALTER TABLE。

    校验 fail-closed（渲染进 JS 双引号字符串，任何未受控字符都可能改写语句本体）：
      · 索引名必填且只含 [A-Za-z0-9_]（自造命名面，禁出现引号/反引号/点）；
      · 每枚表达式必填、不得含双引号或反斜杠（含即炸，改 canon 写法而不是这里转义）；
      · `columns` 只登记表达式依赖的裸列（可读性用），渲染时按反引号原样拼入键列表。
    在线 DDL 子句显式带 `ALGORITHM=COPY, LOCK=SHARED`：函数依赖键索引要落一枚隐藏虚拟列，
    MySQL 8.0.46 实测拒 INPLACE（ER 1846「INPLACE ADD or DROP of virtual columns cannot be
    combined with other ALTER TABLE actions」），而整包建表腿打的本就是刚建出的空表 ⇒ COPY 秒级。
    """
    if not iname or not re.fullmatch(r"[A-Za-z0-9_]+", iname):
        raise SystemExit(f"[gen_db_schema] {table} 的 expr 索引名非法（须 [A-Za-z0-9_]+）：{iname!r}")
    if not exprs:
        raise SystemExit(f"[gen_db_schema] {table}.{iname} 声明了 expr 但表达式列表为空")
    for e in exprs:
        if not isinstance(e, str) or not e.strip():
            raise SystemExit(f"[gen_db_schema] {table}.{iname} 的 expr 项为空：{e!r}")
        if '"' in e or "\\" in e:
            raise SystemExit(
                f"[gen_db_schema] {table}.{iname} 的 expr 含双引号或反斜杠，无法安全渲染："
                f"{e!r}（canon 侧改用反引号包标识符）")
    parts = [f"`{col_name(c)}`" for c in cols] + [f"({e})" for e in exprs]
    kind = "UNIQUE INDEX" if unique else "INDEX"
    sql = (f"ALTER TABLE `{table}` ADD {kind} {iname} ("
           + ", ".join(parts) + "), ALGORITHM=COPY, LOCK=SHARED")
    return f'    this.schema.raw("{sql}")'


def render_migration(collection: str, model_cls: str, fields, table: str, num: str,
                     loose_null: bool, relations=None, all_collections=None,
                     cycle_fks=None, mode: str = "single",
                     unique_cols: list[list[str]] | None = None,
                     indexes: list[dict] | None = None,
                     id_big: bool = False) -> str:
    """渲染 migration DDL。

    mode:
      - "single": 独立单文件 migration（含 import / class / up / down 全结构）
      - "bundle": 整包 migration 里的单表块（只输出 createTable 调用 + 列定义，无前缀结构）
    unique_cols: 集合级复合唯一索引（[[team_id, period], ...]），渲染为
      table.unique([...], { indexName: '<table>_<col>_<col>_unique' })。缺省 None = 不渲染。
      【P2 SSOT 缺口 2026-09-02】此前唯一索引只能手写进 migration，--init-bundle 重跑会抹掉
      （report_cache 手写 unique 曾被实测抹除）；改由 canon Collection.unique 声明 + 本参数渲染。

    id_big: 主键列型（canon `Collection.id_type == 'bigint'`，2026-10-16 老板裁「甲」）。
      缺省 False ⇒ `table.increments('id')`（int unsigned AI，全仓其余表现状）；
      True ⇒ `table.bigIncrements('id')`（bigint unsigned AI）。
      存在的理由＝消解「fresh 库走 100_init／存量库走手写 raw DDL 增量迁移」两腿主键异形
      （`xprj_shop_goods` 实测：fresh int vs 存量 bigint ⇒ schema.ts 恒差 1 行）。
      注意：**只**据此渲染本行，model 侧 `declare id` 恒为 `number`（JS number 装得下现有 id，
      且存量库本就是 bigint + `number` 在跑）——改这里不改 TS 类型。

    cycle_fks: 循环外键集合（跳过这些，留给 ALTER TABLE 补）。
    """
    lines: list[str] = []
    if mode == "single":
        lines += [
            f"// {num}_create_{table}_table.ts",
            f"// {HEADER}",
            "import { BaseSchema } from '@adonisjs/lucid/schema'",
            "",
            f"export default class {model_cls}Table extends BaseSchema {{",
            "  override async up() {",
            # 【乙·「从零建库四选一＝乙」】幂等探测＝从零建库链的 1050 防线。
            #   整包 100_init 已把 canon 全集建齐，链内这枚同表 createTable 在 fresh 场景必撞
            #   `ER_TABLE_EXISTS_ERROR`（此前 22 枚零探测 ⇒ 从零建库跑到 120 就炸，且 `migration:run`
            #   首错即断）。口径照 119 先例：表已在即整支 no-op（早退＝createTable 从未被收集执行）。
            f"    if (await this.schema.hasTable('{table}')) return",
        ]
    # 两种模式都要输出 createTable 调用 + 列
    lines += [
        f"    this.schema.createTable('{table}', (table) => {{",
        # 主键列型由 canon `Collection.id_type` 定——两腿同形的唯一事实源。
        "    table.bigIncrements('id')" if id_big else "    table.increments('id')",
    ]
    # 收集当前表所有 FK 列名（用于 unsigned 推断）
    fk_cols: set[str] = set()
    if relations and all_collections:
        for child, fk, _p in _collect_belongs_tos(relations, all_collections):
            if child == collection:
                fk_cols.add(fk)

    for f in fields:
        if f.name == "id":
            continue
        sql_t, _ts, ext_args, _prep = map_type(f.type, f.name, collection)
        # ── GENERATED 常量列（canon Field.generated）──
        # 渲染成 specificType（knex TableBuilder 无 GENERATED 一等公民），且**不落** notNullable/defaultTo
        # （生成列不接受 DEFAULT；NOT NULL 写进类型串）。语义见 canon_schema.Field.generated 注释。
        if getattr(f, "generated", None):
            lines.append(
                f"    table.specificType('{col_name(f.name)}', "
                f"'{sql_t} GENERATED ALWAYS AS ({f.generated}) TEAMD NOT NULL')")
            continue
        # DB 列类型覆盖：canon Field.db_type 覆盖 knex 列类型
        # 场景：approval_flows/approval_flow_versions.definition → longtext
        # （varchar(255) 装不下 FlowDefinition JSON；73e44315 实测），type 仍 string
        # 保下游 TS 类型 forward-compat，仅 migration 渲染列类型。
        # 渲染写法：text 族走 table.text(<col>, 'longtext') —— knex TableBuilder 无
        # camelCase longText()/mediumText() TS 类型（tx2329 实测 tsc TS2339）；
        # text(col, textType) 在 MySQL 方言下映射 LONGTEXT/MEDIUMTEXT（跨方言安全）。
        db_override = getattr(f, "db_type", None)
        special_text = None
        #   块体是 gzip 后的原始字节，进 TEXT 列会被 utf8mb4 字符集转换损坏 ⇒ 必须 LONGBLOB。
        #   knex TableBuilder 无 longBlob()/blob() 的「指定大小」TS 一等公民（同 text 族那条注释），
        #   走 specificType 直写类型串（与上面 GENERATED 列同一手法）。
        special_binary = None
        if db_override in ("longtext", "mediumtext"):
            special_text = db_override
        elif db_override in ("longblob", "mediumblob", "tinyblob", "blob"):
            special_binary = db_override.upper()
        elif db_override:
            sql_t = db_override
        not_null = (resolve_nullable(f) is False) and not loose_null
        if special_text:
            line = f"    table.text('{col_name(f.name)}', '{special_text}')"
        elif special_binary:
            line = f"    table.specificType('{col_name(f.name)}', '{special_binary}')"
        else:
            line = f"    table.{sql_t}('{col_name(f.name)}'{ext_args})"
        # FK 列必须 unsigned（increments PK 是 unsigned，MySQL 要求 FK 类型严格匹配）；
        # 自引用 FK 列被 _collect_belongs_tos 排除在该推断之外，由 canon Field.unsigned 显式登记补面
        if sql_t in ("integer", "bigInteger") and (getattr(f, "unsigned", None) or f.name in fk_cols):
            line += ".unsigned()"
        if not_null:
            line += ".notNullable()"
        # ── DEFAULT 注入链（仅 bundle 模式）──
        # 优先级：时间戳特殊处理 > canon Field.default > desc 解析 DEFAULT
        # desc 解析对 NOT NULL 和可空列都生效（可空列有 DEFAULT 时 INSERT 不传值 = 用默认值）
        if f.name == "updated_at" and mode == "bundle":
            line += ".defaultTo(this.raw('CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP'))"
        elif f.name == "created_at" and mode == "bundle":
            line += ".defaultTo(this.raw('CURRENT_TIMESTAMP'))"
        elif getattr(f, "default", None) is not None:
            line += f".defaultTo({_sql_literal(f.default)})"
        elif mode == "bundle":
            parsed = _parse_default_from_desc(getattr(f, "desc", None), getattr(f, "type", None))
            if parsed is not None:
                line += f".defaultTo({parsed})"
        lines.append(line)
    # 集合级复合唯一索引（canon Collection.unique → table.unique(<cols>, { indexName })）
    for ucols in (unique_cols or ()):
        if not ucols:
            continue
        quoted = ", ".join(f"'{col_name(c)}'" for c in ucols)
        # indexName 规则：<table>_<col1>_<col2>_unique（列名原样，team_id 保留下划线，
        # 与 knex/mysql 默认命名一致）。此命名为生成器权威——既有手写行（原补丁残留）
        # 由 --init-bundle 重跑自然收敛到本规则，禁止再出现第三套命名。
        idx_name = f"{table}_" + "_".join(c for c in ucols) + "_unique"
        lines.append(f"    table.unique([{quoted}], {{ indexName: '{idx_name}' }})")
    # 集合级普通索引（canon Collection.indexes → table.index(<cols>, 'idx_x')）
    # 【 迁移合并回 100】103/105 增量迁移的审批索引 SSOT 化，
    # 与 Collection.unique 同机制（canon 声明 → 生成器渲染 → 整包 fresh 守卫兜底）。
    # 唯一索引用 unique: true 标志渲染 table.unique(<cols>, { indexName: '名' })，
    # 保持 103 增量迁移自定义名（uk_active_per_team）语义不变。
    #
    # `expr` 腿（OD-03-A）＝**函数依赖键索引**（MySQL 8.0.13+ functional key part）：
    #   声明形态 `- columns: [<等值列，可省>] / expr: ["CASE WHEN … THEN … END", …] / unique: true / name: uk_x`。
    #   knex 的 table.index/unique 只收列名数组，表达式会被当成列名引用 ⇒ 本腿不走近端渲染，
    #   改为 createTable 回调闭合后**追加一条 raw ALTER TABLE**（与建表同一条 deferred 序列、同批次执行，
    #   顺序天然正确；`await this.db.rawQuery` 会抢在 deferred 队列之前执行，故禁用）。
    #   「条件唯一」的表达法＝非活动行让全部表达式落 NULL：MySQL 唯一索引不约束含 NULL 的键，
    #   为什么不用生成列（visible VIRTUAL/TEAMD column）：那要改 Field 面 ⇒ 连坐冻结层
    #   `server/database/schema.ts`（多一枚可见列）与导出/导入腿（写生成列报 ERROR 3105）；
    #   函数依赖键的隐藏虚拟列对 INFORMATION_SCHEMA.COLUMNS **不可见**（8.0.46 实测）⇒ 两者都不受牵连。
    raw_ddl: list[str] = []
    for icol in (indexes or ()):
        cols = icol.get("columns") or []
        iname = icol.get("name") or ""
        exprs = icol.get("expr") or []
        if exprs:
            raw_ddl.append(_render_functional_index(table, iname, cols, exprs, bool(icol.get("unique"))))
            continue
        if not cols or not iname:
            continue
        quoted = ", ".join(f"'{col_name(c)}'" for c in cols)
        if icol.get("unique"):
            lines.append(f"    table.unique([{quoted}], {{ indexName: '{iname}' }})")
        else:
            lines.append(f"    table.index([{quoted}], '{iname}')")
    # 外键声明（SSOT 来源：canon.d/data.relations.yaml 的 belongsTo）
    if relations and all_collections:
        fk_lines = _render_foreign_keys(collection, table, relations, all_collections,
                                         cycle_fks=cycle_fks, skip_cycle=True)
        if fk_lines:
            lines.append("    // ── 外键（ON DELETE 默认 RESTRICT；软删场景下挡真删）──")
            lines.extend(fk_lines)
    lines.append("    })")
    # 函数依赖键索引腿（canon `indexes[].expr`）挂在 createTable **之后**：与建表同属一条
    # deferred 序列（knex SchemaBuilder 按登记顺序执行），故表必先建、索引后加，顺序天然正确。
    lines.extend(raw_ddl)

    # 单文件模式：补 knex import（如果用到了 knex.raw）+ 完整 up/down 结构
    if mode == "single":
        # 插入 knex import（如果需要）—— bundle 模式的 created_at/updated_at raw
        # 默认值走 this.raw(...)，但单文件模式无框架 raw 注入；仍有 canon 显式 default
        # 需要 raw 时（_sql_literal 返回 knex raw）才插入 import。
        needs_knex_raw = any("this.raw(" in l for l in lines)
        if needs_knex_raw:
            lines.insert(3, "import { knex } from '@adonisjs/lucid/build/src/database/index'  # type: ignore")
        lines += [
            "  }",
            "",
            "  override async down() {",
            # 回滚侧同口径对称：表不存在（本支从未建过它）就 no-op，不抛 1146。
            f"    if (!(await this.schema.hasTable('{table}'))) return",
            f"    this.schema.dropTable('{table}')",
            "  }",
            "}",
            "",
        ]
    return "\n".join(lines)


# ── 渲染：整包 init migration ─────────────────────────────────────────────────

# 框架表扩展块（canon 之外的框架级表，整包迁移追加在业务表之后）
# 【 迁移合并回 100】原 101_create_locks_table.ts 归并于此：
#   @adonisjs/lock database team 支持表（key/owner/expiration 对齐 verrou KnexAdapter），
#   不在 canon SSOT（框架表非业务集合），由生成器内置块输出，守卫豁免。
BUNDLE_EXTRA_TABLES: list[tuple[str, str]] = [
    (
        "locks",
        """    this.schema.createTable('locks', (table) => {
      table.string('key', 255).notNullable().primary()
      table.string('owner').notNullable()
      table.bigint('expiration').unsigned().nullable()
    })""",
    ),
]


def render_init_bundle(collections_ordered: list[tuple[str, str, list, list]],
                        relations=None, all_collections=None,
                        cycle_fks: set[tuple[str, str]] | None = None) -> str:
    """渲染 100_init_mysql_schema.ts——建全部业务表（canon 派生）+ 框架表扩展块。

    元组结构：(collection, model_cls, fields, unique_cols[, indexes]) ——
      indexes 为集合级普通索引（Collection.indexes，2026-09-03 迁移合并 SSOT 化）。

    cycle_fks: 循环外键集合（CREATE TABLE 块跳过，最后统一 ALTER TABLE 补）
    """
    if all_collections is None:
        all_collections = {c[0] for c in collections_ordered}
    lines = [
        "// 100_init_mysql_schema.ts",
        f"// {HEADER}",
        "// 整包 MySQL 初始化迁移：一次性建全部业务表（canon 派生）+ 框架表扩展块。",
        "// 从旧 0*_create_XXX_table.ts 单文件迁移归并而来（2026-09-02 MySQL 迁移裁定），",
        "// 2026-09-03 起为唯一迁移文件（101~106 增量已全部合并回包内，见 BUNDLE_EXTRA_TABLES）。",
        "// 外键声明从 canon.d/data.relations.yaml 的 belongsTo 自动派生（2026-09-02 新增）。",
        "// 幂等策略：检测到 001-099 旧表（SQLite 语法建，结构不兼容 MySQL canon schema）",
        "//           → 先 DROP 所有业务表（关 FK 检查），再用 canon schema 重建。",
        "//           框架表 adonis_schema/batches 保留，不 DROP。",
        "import { BaseSchema } from '@adonisjs/lucid/schema'",
        "",
        "export default class InitMysqlSchema extends BaseSchema {",
        "  override async up() {",
        "    // 幂等检测：001-099 用 SQLite 语法建了表（列名/类型不匹配 MySQL canon schema）。",
        "    // 策略：如果检测到 001-099 的旧表 → 先 DROP 所有业务表（关 FK 检查），再用 canon schema 重建。",
        "    //       如果无旧表 → 直接 CREATE。adonis_schema/batches 是 migration 框架表，保留。",
        "    const [tbls] = await this.db.rawQuery(",
        "      `SELECT COUNT(*) AS n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_login_qrs'`,",
        "    ) as any[]",
        "    const hasLegacyTables = (tbls as any[])[0]?.n > 0",
        "",
        "    if (hasLegacyTables) {",
        "      // OD-05-A：整包 DROP 重建会连数据一起抹掉，属破坏性操作——必须显式点名才放行。",
        "      //       缺 opt-in 即 fail-closed（宁可停在迁移里，也不静默毁掉一个有数据的库）。",
        "      if (process.env.ALLOW_LEGACY_REBUILD !== '1') {",
        "        throw new Error(",
        "          '[100_init] 检测到 001-099 旧表（SQLite 方言建的结构）。本迁移的补救动作会 DROP 全部业务表再重建＝抹掉数据；' +",
        "          '确认这是可以清空的空库/实验库时，显式带 ALLOW_LEGACY_REBUILD=1 再跑（生产环境请勿）。',",
        "        )",
        "      }",
        "      console.log('[100_init] 检测到 001-099 旧表，DROP + 重建 canon MySQL schema...')",
        "      // 列出所有非框架表（adonis_schema 除外）",
        "      const [allTables] = await this.db.rawQuery(",
        "        `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME NOT IN ('adonis_schema')`,",
        "      ) as any[]",
        "      const tables = (allTables as Array<{ TABLE_NAME: string }>).map((r) => r.TABLE_NAME).reverse()",
        "      await this.db.rawQuery('SET FOREIGN_KEY_CHECKS = 0')",
        "      for (const t of tables) {",
        "        try { await this.db.rawQuery(`DROP TABLE \\`${t}\\``) } catch { /* ignore */ }",
        "      }",
        "      console.log(`[100_init] DROP 了 ${tables.length} 张旧表`)",
        "      await this.db.rawQuery('SET FOREIGN_KEY_CHECKS = 1')",
        "    }",
    ]
    for i, entry in enumerate(collections_ordered):
        collection, model_cls, fields, unique_cols = entry[0], entry[1], entry[2], entry[3]
        indexes = entry[4] if len(entry) > 4 else None
        # 主键列型（元组第 6 位；缺省 False 保持 int unsigned，兼容只喂 5 位的调用方）
        id_big = bool(entry[5]) if len(entry) > 5 else False
        table = collection
        if i > 0:
            lines.append("")
        lines.append(f"    // ── {collection} ──")
        sub = render_migration(collection, model_cls, fields, table, "100", loose_null=False,
                               relations=relations, all_collections=all_collections,
                               cycle_fks=cycle_fks, mode="bundle", unique_cols=unique_cols,
                               indexes=indexes, id_big=id_big)
        # sub 已经是纯 createTable 块，直接 extend
        lines.extend(sub.split("\n"))

    # ── 框架表扩展块（业务表之后、循环外键之前）──
    if BUNDLE_EXTRA_TABLES:
        for tb_name, tb_text in BUNDLE_EXTRA_TABLES:
            lines.append("")
            lines.append(f"    // ── {tb_name}（框架表，非 canon 集合）──")
            lines.append(tb_text)

    # ── 循环外键：所有表建完后用 ALTER TABLE ADD FOREIGN KEY 补 ──
    if cycle_fks:
        cycle_entries: dict[str, list[tuple[str, str]]] = {}  # table → [(fk, parent), ...]
        for child, fk, parent in _collect_belongs_tos(relations or [], all_collections):
            if (child, fk) in cycle_fks:
                cycle_entries.setdefault(child, []).append((fk, parent))

        if cycle_entries:
            lines.append("")
            lines.append("    // ── 循环外键（ALTER TABLE ADD，等所有表建完后补） ──")
            for table, pairs in cycle_entries.items():
                lines.append(f"    this.schema.table('{table}', (table) => {{")
                for fk, parent in pairs:
                    lines.append(f"      table.foreign('{fk}').references('id').inTable('{parent}')")
                lines.append("    })")
                lines.append("")
    lines += [
        "  }",
        "",
        "  override async down() {",
        "    // OD-05-B：100 是整包 fresh 基线，down() 会按建表逆序删光全部业务表＝毁库。",
        "    //       基线一律不可回滚：要空库请重建数据库（drop schema 后 migration:run），",
        "    //       要撤某次变更请只对那一支增量做 rollback，不要把它带到 100。",
        "    throw new Error(",
        "      '[100_init] 整包基线不支持 down()（会删除全部业务表与框架扩展表）。' +",
        "      '需要干净空库＝重建数据库；需要撤销某次增量＝对该增量单独 migration:rollback。',",
        "    )",
        "  }",
        "}",
        "",
    ]
    return "\n".join(lines)


# ── 模型的「手写区」保留机制 ─────────────────────────────────────────────────

MANUAL_BEGIN = "手写区开始"
MANUAL_END = "手写区结束"


def extract_manual_block(path: str) -> list[str]:
    """读取既有模型文件的手写区（含标记行），供重新生成时原样搬运。"""
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as fh:
        src = fh.read()
    out: list[str] = []
    keep = False
    for line in src.splitlines():
        if MANUAL_BEGIN in line:
            keep = True
        if keep:
            out.append(line)
        if MANUAL_END in line:
            keep = False
    if out and MANUAL_END not in out[-1]:
        print(f"  [warn] {os.path.relpath(path, REPO_ROOT)} 手写区未闭合，已丢弃该块")
        return []
    return out


def _camel(name: str) -> str:
    """snake_case → camelCase（team_members → teamMembers）"""
    parts = name.split("_")
    return parts[0] + "".join(p.capitalize() for p in parts[1:])


def _singularize(name: str) -> str:
    """英文复数 → 单数（boxes→box、schedules→schedule、ies→y）；非 s 结尾原样返回。"""
    if name.endswith("ies"):
        return name[:-3] + "y"
    if name.endswith(("xes", "ches", "shes", "sses")):
        return name[:-2]
    if name.endswith("s"):
        return name[:-1]
    return name


def _rel_opts(r, fk: str) -> str:
    """关系装饰器的第二参数字符串（`local_key`＝对端连接列，Lucid 22 的 RelationOptions.localKey）。

    只在声明时才输出：既有 971 条关系全未声明，保持逐字节零漂移（生成物禁手改，
    任何无条件加参都会把 200+ 模型文件卷进无关 diff）。
    """
    lk = getattr(r, "local_key", None)
    return f"foreignKey: '{fk}', localKey: '{lk}'" if lk else f"foreignKey: '{fk}'"


def _render_relations(collection: str, relations, lines: list[str]) -> None:
    """把该集合的关系声明渲染进模型文件。"""
    rels = [r for r in relations if r.model == collection]
    if not rels:
        return
    imports: list[str] = []
    decls: list[str] = []
    rel_kinds: set[str] = set()
    for r in rels:
        if r.type == "hasOne":
            target_cls = pascal(r.to)
            if target_cls != pascal(collection):
                imports.append(f"import {target_cls} from './{target_cls}.js'")
            rel_kinds.add("hasOne")
            fk = r.foreign_key or f"{_singularize(r.model)}_id"
            prop = r.property or _camel(_singularize(r.to))
            decls.append(f"  @hasOne(() => {target_cls}, {{ {_rel_opts(r, fk)} }})")
            decls.append(f"  declare public {prop}: HasOne<typeof {target_cls}>")
            decls.append("")
            continue
        if r.type == "manyToMany":
            target_cls = pascal(r.to)
            imports.append(f"import {target_cls} from './{target_cls}.js'")
            rel_kinds.add("manyToMany")
            prop = r.property or _camel(r.to)
            decls.append(
                f"  @manyToMany(() => {target_cls}, {{ pivotTable: '{r.pivot_table}', "
                f"pivotForeignKey: '{r.pivot_foreign_key}', pivotRelatedForeignKey: '{r.pivot_related_foreign_key}' }})"
            )
            decls.append(f"  declare public {prop}: ManyToMany<typeof {target_cls}>")
            decls.append("")
            continue
        if r.type == "hasManyThrough":
            target_cls = pascal(r.to)
            through_cls = pascal(r.through)
            imports.append(f"import {target_cls} from './{target_cls}.js'")
            imports.append(f"import {through_cls} from './{through_cls}.js'")
            rel_kinds.add("hasManyThrough")
            prop = r.property or _camel(r.to)
            decls.append(
                f"  @hasManyThrough([() => {target_cls}, () => {through_cls}], {{ "
                f"foreignKey: '{r.foreign_key}', throughForeignKey: '{r.through_foreign_key}' }})"
            )
            decls.append(f"  declare public {prop}: HasManyThrough<typeof {target_cls}>")
            decls.append("")
            continue
        if r.type == "morphMany":
            target_cls = pascal(r.to)
            imports.append(f"import {target_cls} from './{target_cls}.js'")
            imports.append("import { morphMany } from '@holoyan/adonisjs-polymorphic'")
            prop = r.property or _camel(r.to)
            decls.append(f"  @morphMany(() => {target_cls}, {{ name: '{r.name or 'module'}', morphValue: '{r.morph_value}' }})")
            decls.append(f"  declare public {prop}: {target_cls}[]")
            decls.append("")
            continue
        if r.type == "morphTo":
            name = r.name or 'module'
            entries = []
            for mval, target in (r.morph_map or {}).items():
                tc = pascal(target)
                imports.append(f"import {tc} from './{tc}.js'")
                entries.append(f"{mval}: () => {tc}")
            imports.append("import { morphTo } from '@holoyan/adonisjs-polymorphic'")
            prop = r.property or name
            decls.append(f"  @morphTo({{ name: '{name}', morphMap: {{ {', '.join(entries)} }} }})")
            # 出参类型＝morphMap 目标的声明形状联合（未 preload 时为 null），不再是 any。
            union = " | ".join(pascal(t) for _mv, t in (r.morph_map or {}).items())
            if union:
                decls.append(f"  declare public {prop}: {union} | null")
            else:
                decls.append(f"  declare public {prop}: any")
            decls.append("")
            continue
        target_cls = pascal(r.to)
        if target_cls != pascal(collection):
            imports.append(f"import {target_cls} from './{target_cls}.js'")
        fk = r.foreign_key or f"{_singularize(r.model)}_id"
        if r.type == "belongsTo":
            rel_kinds.add("belongsTo")
            prop = r.property or _camel(_singularize(r.to))
            decls.append(f"  @belongsTo(() => {target_cls}, {{ {_rel_opts(r, fk)} }})")
            decls.append(f"  declare public {prop}: BelongsTo<typeof {target_cls}>")
        else:
            rel_kinds.add("hasMany")
            prop = r.property or _camel(r.to)
            decls.append(f"  @hasMany(() => {target_cls}, {{ {_rel_opts(r, fk)} }})")
            decls.append(f"  declare public {prop}: HasMany<typeof {target_cls}>")
        decls.append("")
    for i, ln in enumerate(lines):
        if ln.startswith("import AppBaseModel"):
            for imp in sorted(set(imports)):
                lines.insert(i, imp)
            break
    REL_TYPE_MAP = {
        "belongsTo": "BelongsTo",
        "hasMany": "HasMany",
        "hasOne": "HasOne",
        "manyToMany": "ManyToMany",
        "hasManyThrough": "HasManyThrough",
    }
    for kind in sorted(rel_kinds):
        rel_type = REL_TYPE_MAP.get(kind, kind.capitalize())
        lines.insert(0, f"import type {{ {rel_type} }} from '@adonisjs/lucid/types/relations'")
        lines.insert(0, f"import {{ {kind} }} from '@adonisjs/lucid/orm'")
    lines.extend(["// ── 关系（P2-18 声明；未 preload 不进 toJSON，wire diff=0）──", ""])
    lines.extend(decls)


def render_model(collection: str, model_cls: str, fields, manual: list[str] | None = None,
                 relations=None, import_prepare_fns: set | None = None) -> str:
    """渲染 `server/app/models/Xxx.ts`。

    import_prepare_fns：输出参数——收集需要从 @app/common import 的 prepare 钩子函数名。
    调用方可传入空 set，渲染完成后此 set 会被填充。
    """
    array_cols = [
        col_name(f.name) for f in fields
        if f.name != "id" and normalize_type(f.type) in _JSON_ARRAY_TYPES
    ]
    bool_cols = [
        col_name(f.name) for f in fields
        if f.name != "id" and normalize_type(f.type) == "boolean"
    ]
    lines = [
        f"// {model_cls}.ts",
        f"// {HEADER}",
        f"// 单一事实源 = {collection_source_file(collection)} 的 `{collection}` 集合定义。",
        "// 改字段 → 改 canon → 跑 python tools/gen_db_schema.py --collection " + collection,
        "import { column } from '@adonisjs/lucid/orm'",
    ]
    # 收集本模型需要的 prepare 钩子函数
    needed_prepares: set[str] = set()
    for f in fields:
        if f.name == "id":
            continue
        _, _, _, prep_fn = map_type(f.type, f.name, collection)
        if prep_fn:
            needed_prepares.add(prep_fn)
    if needed_prepares:
        sorted_preps = sorted(needed_prepares)
        lines.append(f"import {{ {', '.join(sorted_preps)} }} from '@app/common'")
        if import_prepare_fns is not None:
            import_prepare_fns.update(needed_prepares)

    lines += [
        "import AppBaseModel from './AppBaseModel.js'",
        "",
        f"export default class {model_cls} extends AppBaseModel {{",
        "  // 表名 = canon 集合名（Lucid boot 时按类名复数化计算 static table；子类显式声明才不会被覆盖）",
        f"  static override table = '{collection}'",
        f"  static override jsonArrayColumns = {array_cols}",
        f"  static override booleanColumns = {bool_cols}",
        *(["  static override softDeletes = true"] if any(f.name == "deleted_at" for f in fields) else []),
        *(["  static publishedScope = true"] if any(f.name == "published_at" for f in fields) else []),
        "",
        "  @column({ isPrimary: true })",
        "  declare public id: number",
        "",
        "  // ── 字段（顺序与 canon 一致；json 列落 TEXT + prepare/consume 钩子做序列化）──",
    ]
    for f in fields:
        if f.name == "id":
            continue
        sql_t, ts_t, _ext, prep_fn = map_type(f.type, f.name, collection)
        is_cast_json = getattr(f, "cast", None) == "json"
        if is_cast_json:
            ts_t = "Record<string, unknown>"
        if resolve_nullable(f) is not False:
            ts_t += " | null"
        comment = None
        if is_cast_json:
            comment = "  // json 列：prepare/consume 钩子自动 stringify/parse"
        elif normalize_type(f.type) in ("object", "array"):
            comment = "  // json 列：运行时形态为 JSON 字符串"
        elif prep_fn == _DATETIME_PREPARE_FN:
            comment = "  // datetime 列：prepare 钩子归一化为东八区 YYYY-MM-DD HH:mm:ss"
        elif f.desc:
            comment = "  // " + f.desc
        if comment:
            lines.append(comment)
        prop = col_name(f.name)
        phys = lucid_column_name(prop)
        opts: list[str] = []
        if is_cast_json:
            opts.append("prepare: (v: unknown) => (v !== null && typeof v === 'object') ? JSON.stringify(v) : v")
            opts.append("consume: (v: unknown) => (typeof v === 'string') ? JSON.parse(v) : v")
        elif prep_fn:
            opts.append(f"prepare: {prep_fn}")
            opts.append("consume: (v: unknown) => v")
        if phys != prop:
            # columnName 只钉住「DB 读写的物理列名」；出参键名走另一条路——Lucid 的
            # SnakeCaseNamingStrategy.serializedName 同样对属性名再 snakeCase 一次，含数字的
            # canon 名会在数字→字母处断词（`expiring_7d` → `expiring_7_d`），于是
            # serialize() 出的键与 canon/契约不一致，下游按 canon 名取值恒 undefined
            # （实证：report.get 缓存命中日临期三档恒报 0）。故一并钉 serializeAs。
            opts.append(f"columnName: '{prop}'")
            opts.append(f"serializeAs: '{prop}'")
        if opts:
            lines.append(f"  @column({{ {', '.join(opts)} }})")
        else:
            lines.append("  @column()")
        lines.append(f"  declare public {prop}: {ts_t}")
        lines.append("")
    if lines[-1] == "":
        lines.pop()
    if relations:
        _render_relations(collection, relations, lines)
    if manual:
        lines.append("")
        lines += manual
    lines += ["}", ""]
    return "\n".join(lines)


# ── 拓扑排序 ──────────────────────────────────────────────────────────────────

def _build_topo_order(collections: OrderedDict, relations=None) -> tuple[list[str], set[tuple[str, str]]]:
    """构建外键依赖拓扑顺序。

    优先从 relations.yaml 的 belongsTo 声明取依赖（SSOT），字段名猜测作为 fallback。
    遇环时打破最少边数让拓扑能跑完，被打破的边返回为 cycle_fks。

    返回 (order, cycle_fks)。
    """
    all_names = set(collections.keys())
    deps: dict[str, set[str]] = {name: set() for name in collections}
    # deps 反向映射：(child, parent) → fk（用于定位被打破的边是哪条外键）
    edge_fk: dict[tuple[str, str], str] = {}

    # ── 优先：从 relations.yaml 的 belongsTo 取（SSOT）────────────
    if relations:
        for r in relations:
            if getattr(r, "type", None) != "belongsTo":
                continue
            child = getattr(r, "model", None)
            parent = getattr(r, "to", None)
            fk = getattr(r, "foreign_key", None) or f"{child}_id" if child else None
            if not child or not parent or not fk:
                continue
            if child == parent:
                continue
            if parent not in all_names:
                continue
            if (child, fk) in _SKIP_FKS:
                continue
            deps[child].add(parent)
            edge_fk[(child, parent)] = fk

    # ── Fallback：从字段名猜 ──────────────────────────────────────
    for cname, cdef in collections.items():
        for f in getattr(cdef, "fields", []):
            fname = getattr(f, "name", None)
            if not fname or not fname.endswith("_id"):
                continue
            fk_target = fname[:-3]
            candidates = [fk_target, fk_target + "s"]
            if fk_target.endswith("y"):
                candidates.append(fk_target[:-1] + "ies")
            for cand in candidates:
                if cand in deps and cand != cname and cand not in deps[cname]:
                    deps[cname].add(cand)
                    edge_fk[(cname, cand)] = fname
                    break

    # Kahn 拓扑排序
    in_deg = {n: 0 for n in all_names}
    rev: dict[str, list[str]] = {n: [] for n in all_names}
    for n, ds in deps.items():
        for d in ds:
            in_deg[n] += 1
            rev[d].append(n)

    canon_list = list(collections.keys())
    queue = [n for n in canon_list if in_deg[n] == 0]
    order: list[str] = []
    cycle_fks: set[tuple[str, str]] = set()

    while queue:
        n = queue.pop(0)
        order.append(n)
        for m in rev[n]:
            in_deg[m] -= 1
            if in_deg[m] == 0:
                queue.append(m)
        queue.sort(key=lambda x: canon_list.index(x))

    # ── 处理环：入度仍 > 0 的节点，选一条依赖边"打破" ──
    while len(order) < len(all_names):
        # 找入度最小的未排节点（>= 1）
        remaining = all_names - set(order)
        candidates = [(n, in_deg[n]) for n in remaining if in_deg[n] > 0]
        if not candidates:
            break
        n = min(candidates, key=lambda x: x[1])[0]
        # 打破 n 的第一条依赖边 → 这条边进 cycle_fks
        for dep in list(deps[n]):
            fk = edge_fk.get((n, dep)) or f"{n}_id"
            cycle_fks.add((n, fk))
            in_deg[n] -= 1
            deps[n].discard(dep)
            if in_deg[n] == 0:
                queue.append(n)
            break
        queue.sort(key=lambda x: canon_list.index(x))

    if len(order) != len(all_names):
        print(f"  [warn] 拓扑排序只产出 {len(order)}/{len(all_names)} 个集合（疑似循环依赖），fallback 到 canon 原顺序")
        return canon_list, cycle_fks
    return order, cycle_fks


def _detect_cycle_fks(collections: OrderedDict, relations) -> set[tuple[str, str]]:
    """包装：仅返回被打破的循环外键集合。"""
    _, cycle_fks = _build_topo_order(collections, relations)
    return cycle_fks


# ── 主流程 ──────────────────────────────────────────────────────────────────

def generate(collection: str, loose_null: bool, check_only: bool) -> list[str]:
    """生成（或比对）单个集合，返回 diff 描述列表（空=无 diff）。"""
    canon = load_canon()
    cols = canon.data.collections
    relations = canon.data.relations
    if collection not in cols:
        raise SystemExit(f"[gen_db_schema] canon 无此集合：{collection}")
    c = cols[collection]
    fields = list(c.fields)
    if not fields:
        raise SystemExit(f"[gen_db_schema] 集合 {collection} 无字段，拒绝生成空表")

    table = collection
    model_cls = pascal(collection)

    existing = scan_migrations()
    if table in existing:
        num, mig_fn, archived = existing[table]
        if archived:
            raise SystemExit(
                f"[gen_db_schema] 集合 {collection} 的建表迁移 {mig_fn} 已归档出链（不再被 "
                f"migration:run 发现），本工具拒绝在链内重建它。该表由 100_init 整包基线负责："
                f"要改结构走 canon → `--init-bundle` 重编基线 ＋ 另起一支编号更大的 ALTER 增量迁移。"
            )
    else:
        num = "%03d" % (_max_migration_num() + 1)
        mig_fn = f"{num}_create_{table}_table.ts"

    mig_path = os.path.join(MIGRATIONS_DIR, mig_fn)
    model_path = os.path.join(MODELS_DIR, f"{model_cls}.ts")

    all_collections = set(cols.keys())
    targets = [
        (mig_path, render_migration(collection, model_cls, fields, table, num, loose_null,
                                     relations=relations, all_collections=all_collections,
                                     unique_cols=getattr(c, "unique", []),
                                     id_big=getattr(c, "id_type", "integer") == "bigint")),
        (model_path, render_model(collection, model_cls, fields,
                                  extract_manual_block(model_path),
                                  relations=relations)),
    ]

    diffs = []
    for path, text in targets:
        old = None
        if os.path.exists(path):
            with open(path, encoding="utf-8") as fh:
                old = fh.read()
        if old == text:
            continue
        diffs.append(os.path.relpath(path, REPO_ROOT))
        if not check_only:
            with open(path, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(text)
            print(("  [write] " if old is not None else "  [new]   ")
                  + os.path.relpath(path, REPO_ROOT))
    return diffs


def generate_init_bundle(check_only: bool) -> list[str]:
    """整包模式：生成 100_init_mysql_schema.ts + 全部 55 个模型。"""
    canon = load_canon()
    cols = canon.data.collections
    relations = canon.data.relations

    order, cycle_fks = _build_topo_order(collections=OrderedDict(cols), relations=relations)
    print(f"[gen_db_schema] 拓扑排序产出 {len(order)} 个集合")
    if cycle_fks:
        print(f"[gen_db_schema] 检测到 {len(cycle_fks)} 条循环外键（ALTER TABLE 补）: {cycle_fks}")

    # 收集每个集合的 fields + 渲染 migration 块
    # 元组＝(集合名, PascalCase 类名, fields, unique, indexes, id_big)；
    # id_big 由 canon `Collection.id_type == 'bigint'` 现算（主键列型的唯一事实源，见 canon_schema）。
    bundle_tables: list[tuple] = []
    diffs: list[str] = []

    for cname in order:
        c = cols[cname]
        fields = list(c.fields)
        if not fields:
            continue
        bundle_tables.append((cname, pascal(cname), fields, getattr(c, "unique", []),
                              getattr(c, "indexes", []), getattr(c, "id_type", "integer") == "bigint"))

    # 简化策略：全部外键 ALTER TABLE ADD（避开 CREATE TABLE 阶段的拓扑顺序问题）
    all_collections = set(cols.keys())
    all_btos = _collect_belongs_tos(relations, all_collections)
    cycle_fks = {(c, fk) for c, fk, _p in all_btos}
    print(f"[gen_db_schema] 外键策略：全部 ALTER TABLE ADD（{len(cycle_fks)} 条）")
    bundle_text = render_init_bundle(bundle_tables, relations=relations,
                                      all_collections=all_collections,
                                      cycle_fks=cycle_fks)
    bundle_path = os.path.join(MIGRATIONS_DIR, "100_init_mysql_schema.ts")

    old = None
    if os.path.exists(bundle_path):
        with open(bundle_path, encoding="utf-8") as fh:
            old = fh.read()
    if old != bundle_text:
        diffs.append(_disp_path(bundle_path))
        if not check_only:
            with open(bundle_path, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(bundle_text)
            prefix = "[write]" if old is not None else "[new]  "
            print(f"  {prefix} {_disp_path(bundle_path)}  ({len(bundle_text.splitlines())} 行, {len(bundle_tables)} 表)")

    # 同时生成所有模型
    for cname in order:
        c = cols[cname]
        fields = list(c.fields)
        if not fields:
            continue
        model_cls = pascal(cname)
        model_path = os.path.join(MODELS_DIR, f"{model_cls}.ts")
        model_text = render_model(cname, model_cls, fields,
                                  extract_manual_block(model_path),
                                  relations=relations)
        m_old = None
        if os.path.exists(model_path):
            with open(model_path, encoding="utf-8") as fh:
                m_old = fh.read()
        if m_old != model_text:
            diffs.append(os.path.relpath(model_path, REPO_ROOT))
            if not check_only:
                with open(model_path, "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(model_text)
                prefix = "[write]" if m_old is not None else "[new]  "
                print(f"  {prefix} {os.path.relpath(model_path, REPO_ROOT)}")

    return diffs


def main() -> None:
    ap = argparse.ArgumentParser(description="由 canon 生成 MySQL migration + Lucid 模型 @column 块")
    ap.add_argument("--collection", action="append", default=[],
                    help="要生成的集合名（可重复）。不给则须给 --all / --init-bundle")
    ap.add_argument("--all", action="store_true", help="生成全部有既有 _create_ 迁移的集合")
    ap.add_argument("--init-bundle", action="store_true",
                    help="整包模式：一次性生成 100_init_mysql_schema.ts（全部 55 表）+ 全部模型")
    ap.add_argument("--check", action="store_true", help="只比对不落盘，有 diff 退出码 1（守卫用）")
    ap.add_argument("--loose-null", action="store_true",
                    help="不落 NOT NULL（仅增量模式；整包模式始终严格落 NOT NULL）")
    ap.add_argument("--factory-check", action="store_true",
                    help="重跑完 migration+model 生成后，追加跑 check_factory_sync.py")
    ap.add_argument("--factory-fix", action="store_true",
                    help="自动往缺失 NOT NULL 字段的 Factory faker 回调里补骨架代码")
    args = ap.parse_args()

    if not args.collection and not args.all and not args.init_bundle:
        ap.error("须给 --collection / --all / --init-bundle 之一")

    if args.init_bundle:
        all_diffs = generate_init_bundle(check_only=args.check)
    else:
        if args.all:
            existing = scan_migrations()
            cols = load_canon().data.collections
            targets = [n for n in cols if n in existing and not existing[n][2]]
            archived = sorted(n for n in cols if n in existing and existing[n][2])
            skipped = [n for n in cols if n not in existing]
            if archived:
                print("[gen_db_schema] 跳过（建表迁移已归档出链，由 100_init 整包基线负责）：%s"
                      % ", ".join(archived))
            if skipped:
                print("[gen_db_schema] 跳过（无既有 _create_ 迁移，非本次收口范围）：%s"
                      % ", ".join(sorted(skipped)))
        else:
            targets = args.collection

        all_diffs = []
        for name in targets:
            all_diffs += generate(name, args.loose_null, args.check)

    if args.check:
        if all_diffs:
            print("[gen_db_schema] ❌ 生成物与 canon 不一致（请跑 python tools/gen_db_schema.py 重新生成）：")
            for d in all_diffs:
                print("  - " + d)
            sys.exit(1)
        print("[gen_db_schema] ✅ 生成物与 canon 一致")
        return

    print("[gen_db_schema] ok: %d 个文件变动" % len(all_diffs))

    if args.factory_check or args.factory_fix:
        from check_factory_sync import check, fix as _fix_factory  # noqa: E402
        print()
        if args.factory_fix:
            _fix_factory()
        if args.factory_check:
            rc = check()
            if rc != 0:
                sys.exit(rc)


if __name__ == "__main__":
    main()
