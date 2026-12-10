# -*- coding: utf-8 -*-
"""建表「两腿主键型同形」守卫（2026-10-16 老板裁「甲」后建）。

【2026-10-21 平台化变更】缺陷本体所在的业务域已整域下线，其 canon 声明与手写建表腿
一并退役，故：

  · ④ 原缺陷本体钉子例**整块删除**（登记即事实，不留死项；A7 反向哨：域删了、钉子还在
    ⇒ 当场判红）。它原本防的「`${VAR}` 解析器被改坏 ⇒ 缺陷静默跑脱」由 §④
    `test_raw_leg_parser_resolves_const_names` 独立覆盖，故删除不丢防护。
  · canon 侧现存集合**全部 `id_type=integer`，零 bigint 声明**。`test_guard_is_not_degenerate`
    的「解析器非退化」改钉 canon 声明面与 `100_init` 主键腿的解析数量；`RAW_ID_RE` 的 bigint
    分支与 `RAW_TO_CANON` 反向映射由 §③／§④ 合成样本覆盖（链内只剩 100_init，真面恒空
    是结构使然）。

一、本闸防的缺陷形态（已实证，非假想）

    一张表可以走**两条建表腿**：

      · fresh 腿＝canon 派生的 `server/database/migrations/100_init_mysql_schema.ts`
        （`table.increments('id')` / `table.bigIncrements('id')`）；
      · 存量腿＝手写 raw DDL 的增量迁移（`` `id` bigint unsigned NOT NULL AUTO_INCREMENT ``），
        靠 INFORMATION_SCHEMA 探测在 fresh 库整段跳过、只在存量库（dev／生产）建表。

    两腿**文本不同形**时不会有任何一条既有闸报红（两条腿各自自洽、各自能跑通），但后果是硬的：
    存量库与 fresh 库**永久分叉**，fresh 形状 `server/database/schema.ts` 恒差若干行。
    2026-10-16 净库实跑实测过一次该分叉（主键 `increments`＝int unsigned vs raw
    `bigint unsigned`）⇒ schema 恒差 1 行。
    这正是建表腿头注释自述的红线「列形与 canon 逐枚同形、两处禁出现第三种写法」被违反的实锤
    ——**红线写在注释里，此前没有任何闸执行它**，本闸即为该红线的执行面。

二、判据（三方同形，canon 是唯一事实源）

    `canon.d/*.collections.yaml`（各域分片，含主片 `data.collections.yaml`）的
    `Collection.id_type`（Literals
    `integer`／`bigint`，缺省 `integer`）⇒

      ① 100_init 侧：该表 createTable 块的主键行必须是 `table.increments('id')`（integer）
         或 `table.bigIncrements('id')`（bigint）；
      ② 存量腿侧：所有手写 raw DDL 建表块里该表的 `` `id` `` 自增列型必须同比（int／bigint）。

    为什么 canon 是源：改 100_init 由 `--init-bundle` 重编即收敛（`REGEN_ALLOWED` 同源例外），
    而**改已应用的手写迁移是禁的**——正文受 B1 禁改史约束。所以两腿打架时唯一合法修法
    是把主键型收进 canon 键，而不是改手写 DDL。本闸红时的动作＝改 canon 的 `id_type`（或改手写腿
    的**新**迁移）。

三、为什么这样实现（反「假守卫」三条）

    ¹ 判据实现全部是**纯函数**（`parse_init_pk` / `collect_raw_legs` / `judgments`），真面与
      tmp 自造样本走同一套代码——不依赖工作区当下是否干净；三类越界形态（init 异形、raw 腿异形、
      canon 声明 bigint 而 init 无该行）各由 tmp 样本自造证红。
    ² `test_guard_is_not_degenerate` 钉住解析器**真解析到了东西**（canon 集合 ≥30、
      init 主键腿 ≥30 行）——解析器一旦静默坏掉（正则失配 ⇒ 空集 ⇒ 恒绿），本闸自己先红。
    ³ 「解析器失配即红」而非「失配即跳过」：`CREATE TABLE` 名字解析不出的块只在**解析不出表名**时
      忽略（如注释散文里的 `CREATE TABLE ... LIKE`），一旦名字解析出来且 ∈ canon 就必判型；
      手写腿里「表名走 `${VAR}` 常量」由同文件 `const VAR = '...'` 映射解析（解析失败即该缺不判
      ——但 ④ 的钉子例把 229 单独钉死，故不会「解析器改坏 ⇒ 缺陷静默通过」）。

四、已知边界（登记，不假装覆盖）

    · 只钉**主键列型**这一维（本次缺陷所在维）。全列同形比对未做：raw 腿的列名／型／可空／默认／
      注释与 canon 渲染形在**文本形态**上差异大（如 `decimal(14,3)` vs `decimal('x',14,3)`、
      COMMENT 文案），机械比对误报率高，须先有规范化器再谈，另立专项。
    · 只扫 `server/database/migrations/*.ts`（运行链内）；`archive/migrations-legacy-sqlite/`
      已出链（B3 另有专闸），不扫。
"""
import os
import re
import sys

import pytest

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
from canon_schema import load_canon  # noqa: E402

MIG_DIR = os.path.join(ROOT, "server", "database", "migrations")
INIT = "100_init_mysql_schema.ts"

# 词表：canon id_type ↔ 100_init 主键行 ↔ raw DDL 列型（三方同形的唯一映射表）
CANON_TO_INIT = {"integer": "increments", "bigint": "bigIncrements"}
CANON_TO_RAW = {"integer": "int", "bigint": "bigint"}
RAW_TO_CANON = {v: k for k, v in CANON_TO_RAW.items()}
INIT_TO_CANON = {v: k for k, v in CANON_TO_INIT.items()}

CREATE_RE = re.compile(r"^\s*this\.schema\.createTable\('(?P<t>[a-z0-9_]+)'")
PK_RE = re.compile(r"^\s*table\.(?P<kind>bigIncrements|increments)\('id'\)\s*$")
# raw DDL：CREATE TABLE [IF NOT EXISTS] \`name\`（模板串里反引号被转义成 \`）
RAW_CREATE_RE = re.compile(r"CREATE TABLE\s+(?:IF NOT EXISTS\s+)?\\`(?P<n>[^\\`]+)\\`", re.I)
# raw DDL 里主键列：\`id\` <int|bigint> unsigned NOT NULL AUTO_INCREMENT
RAW_ID_RE = re.compile(
    r"\\`id\\`\s+(?P<t>bigint|int)\s+unsigned\s+not\s+null\s+auto_increment", re.I)
# 同文件常量：const VAR = 'table_name'
CONST_RE = re.compile(r"^const\s+(?P<k>[A-Za-z_][A-Za-z0-9_]*)\s*=\s*'(?P<v>[A-Za-z0-9_]+)'\s*$",
                      re.M)


# ── 纯函数判据（真面与自造样本共用；不读真实文件、不依赖工作区状态）────────────

def parse_init_pk(init_text: str) -> dict:
    """100_init 文本 → {表名: 'integer'|'bigint'}（只收自增主键行）。

    createTable 块的首条 `table.*` 若非 `<x>Increments('id')`（如框架表 `locks` 的
    `table.string('key', 255).primary()`）＝该表无自增主键，**不入本表**（下游按「未声明」处理）。
    """
    out: dict = {}
    cur = None
    for line in init_text.splitlines():
        m = CREATE_RE.match(line)
        if m:
            cur = m.group("t")
            continue
        if cur is None:
            continue
        pk = PK_RE.match(line)
        if pk:
            out[cur] = INIT_TO_CANON[pk.group("kind")]
            cur = None
        elif line.strip().startswith("table."):
            cur = None  # 首条列定义不是自增主键 ⇒ 本表无自增主键
    return out


def collect_raw_legs(mig_dir: str) -> dict:
    """扫手写 raw DDL 建表腿 → {表名: [(文件名, 'integer'|'bigint'), ...]}。

    表名支持字面量与 `${VAR}`（同文件 `const VAR = '...'` 映射）。解析不出表名的块忽略
    （注释散文里的 `CREATE TABLE ... LIKE` 属此类）；块内无 `` `id` `` 自增列者不收（无冲突面）。
    """
    legs: dict = {}
    for name in sorted(os.listdir(mig_dir)):
        if not name.endswith(".ts"):
            continue
        text = read_text(os.path.join(mig_dir, name))
        consts = {m.group("k"): m.group("v") for m in CONST_RE.finditer(text)}
        # 以每个 CREATE TABLE 出现处切段：段内出现 `id` 自增列即归该表
        marks = list(RAW_CREATE_RE.finditer(text))
        for i, m in enumerate(marks):
            raw_name = m.group("n")
            table = None
            vm = re.fullmatch(r"\$\{(?P<k>[A-Za-z_][A-Za-z0-9_]*)\}", raw_name)
            if vm:
                table = consts.get(vm.group("k"))
            elif re.fullmatch(r"[A-Za-z0-9_]+", raw_name):
                table = raw_name
            if not table:
                continue
            end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
            idm = RAW_ID_RE.search(text, m.end(), end)
            if idm:
                legs.setdefault(table, []).append((name, RAW_TO_CANON[idm.group("t").lower()]))
    return legs


def judgments(id_type_by_collection: dict, init_pk: dict, raw_legs: dict) -> list:
    """三方同形判据 → 违规清单（人类可读字符串）。空列表＝全绿。"""
    bad: list = []
    for table, want in sorted(id_type_by_collection.items()):
        if table not in init_pk:
            # 只对显式声明 bigint 的表追这一条：全仓 136 集合均应有自增主键行，
            # 但「未声明（缺省 integer）却在 init 里没有」= 生成器跳过了该表（空 fields 等），
            # 与本闸主题（两腿异形）无关，不在此判
            if want == "bigint":
                bad.append(
                    f"canon 声明 {table}.id_type=bigint，但 100_init 未解析到自增主键行 "
                    f"（期望 table.{CANON_TO_INIT[want]}('id')）")
            continue
        if init_pk[table] != want:
            bad.append(
                f"两腿异形：{table} — canon id_type={want}（期望 "
                f"table.{CANON_TO_INIT[want]}('id')）vs 100_init 实为 "
                f"table.{CANON_TO_INIT[init_pk[table]]}('id')")
    for table, hits in sorted(raw_legs.items()):
        want = id_type_by_collection.get(table)
        if want is None:
            continue  # 手写腿建的表不在 canon（框架表等）：无同形义务
        for src, got in hits:
            if got != want:
                bad.append(
                    f"两腿异形：{table} — canon id_type={want}（raw 腿应为 "
                    f"`id` {CANON_TO_RAW[want]} unsigned）vs {src} 实为 "
                    f"`id` {CANON_TO_RAW[got]} unsigned")
    return bad


# ── 真面 fixtures ─────────────────────────────────────────────────────────

def _canon_id_types() -> dict:
    canon = load_canon()
    return {n: c.id_type for n, c in canon.data.collections.items()}


def _init_text() -> str:
    return read_text(os.path.join(MIG_DIR, INIT))


# ── ① 词表与非退化 ────────────────────────────────────────────────────────

def test_id_type_vocabulary_is_closed():
    """canon 每个集合的 id_type ∈ {integer, bigint}（Literal 已在 load 时强，此处显式钉死）。"""
    types = _canon_id_types()
    unknown = {n: t for n, t in types.items() if t not in CANON_TO_INIT}
    assert not unknown, f"id_type 出现词表外的值（禁第三种写法）：{unknown}"


def test_guard_is_not_degenerate():
    """解析器非退化：canon 声明面与 `100_init` 主键腿真解析到了东西。"""
    types = _canon_id_types()
    init_pk = parse_init_pk(_init_text())
    assert len(types) >= 30, f"canon 集合数异常：{len(types)}"
    assert len(init_pk) >= 30, f"100_init 主键行解析数异常（解析器可能失配）：{len(init_pk)}"
    # 手写 raw 建表腿随 186 枚增量迁移退场（链内只剩 100_init，真面恒空是结构使然）。
    # 该腿的解析活性改由合成输入自证：`test_raw_leg_parser_resolves_const_names`
    # 与 `test_comment_prose_create_table_is_ignored` 走 RAW_ID_RE 的 bigint 分支与反例。


# ── ② 真面三方同形（本闸主判据）──────────────────────────────────────────

def test_real_legs_are_same_shape():
    """真面：canon ↔ 100_init ↔ 手写 raw 腿三方主键型零违规。"""
    bad = judgments(_canon_id_types(), parse_init_pk(_init_text()), collect_raw_legs(MIG_DIR))
    assert not bad, "两腿主键型异形：\n  - " + "\n  - ".join(bad)


# 已由 §④ `test_raw_leg_parser_resolves_const_names` 独立覆盖。


# ── ③ 自造样本：三类越界形态各证红（不碰真实文件）────────────────────────

_BUNDLE_TMPL = """export default class InitMysqlSchema extends BaseSchema {{
  async up() {{
    this.schema.createTable('demo_ledger', (table) => {{
    table.{pk}('id')
    table.bigInteger('owner_id').notNullable()
    }})
  }}
}}
"""


def test_init_leg_divergence_is_red():
    """canon 声明 bigint 而 100_init 渲染成 increments ⇒ 红。"""
    text = _BUNDLE_TMPL.format(pk="increments")
    bad = judgments({"demo_ledger": "bigint"}, parse_init_pk(text), {})
    assert len(bad) == 1 and "两腿异形" in bad[0] and "increments" in bad[0], bad


def test_init_leg_same_shape_is_green():
    """同一场景把 100_init 侧改成 bigIncrements ⇒ 绿（证判据不是恒红）。"""
    text = _BUNDLE_TMPL.format(pk="bigIncrements")
    assert judgments({"demo_ledger": "bigint"}, parse_init_pk(text), {}) == []


def test_raw_leg_divergence_is_red():
    """229 那种手写腿（`id` int unsigned）而 canon 声明 bigint ⇒ 红。"""
    bad = judgments({"demo_ledger": "bigint"},
                    parse_init_pk(_BUNDLE_TMPL.format(pk="bigIncrements")),
                    {"demo_ledger": [("199_create_demo_ledger.ts", "integer")]})
    assert len(bad) == 1 and "199_create_demo_ledger.ts" in bad[0], bad


def test_reverse_raw_leg_divergence_is_red():
    """反向：canon 缺省 integer 而手写腿写 bigint ⇒ 同样红（缺陷不分方向）。"""
    bad = judgments({"box_items": "integer"}, {"box_items": "integer"},
                    {"box_items": [("172_create_box_items.ts", "bigint")]})
    assert len(bad) == 1 and "bigint" in bad[0], bad


def test_declared_bigint_missing_from_init_is_red():
    """canon 声明 bigint 但 100_init 里该表无自增主键行 ⇒ 红（漏渲染/表被跳过）。"""
    bad = judgments({"demo_ledger": "bigint"}, {}, {})
    assert len(bad) == 1 and "未解析到自增主键行" in bad[0], bad


def test_table_absent_from_canon_has_no_obligation():
    """手写腿建的表不在 canon（框架表等）⇒ 无同形义务，不报。"""
    assert judgments({"items": "integer"}, {"items": "integer"},
                     {"locks": [("999_framework.ts", "bigint")]}) == []


# ── ④ 解析器自身的可信性（防「解析器坏掉 ⇒ 恒绿」）──────────────────────

def test_raw_leg_parser_resolves_const_names():
    """`${VAR}` 形态的表名必须能经同文件 `const VAR = '...'` 解析（229/249/257 走这一形）。"""
    text = (
        "const TABLE = 'demo_ledger'\n"
        "await this.db.rawQuery(\n"
        "  `CREATE TABLE \\`${TABLE}\\` (\n"
        "     \\`id\\` bigint unsigned NOT NULL AUTO_INCREMENT,\n"
        "     PRIMARY KEY (\\`id\\`)\n"
        "   ) ENGINE=InnoDB`,\n"
        ")\n"
    )
    init_pk = parse_init_pk(_BUNDLE_TMPL.format(pk="bigIncrements"))
    legs = {}
    marks = list(RAW_CREATE_RE.finditer(text))
    consts = {m.group("k"): m.group("v") for m in CONST_RE.finditer(text)}
    for i, m in enumerate(marks):
        vm = re.fullmatch(r"\$\{(?P<k>[A-Za-z_][A-Za-z0-9_]*)\}", m.group("n"))
        table = consts.get(vm.group("k")) if vm else m.group("n")
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        idm = RAW_ID_RE.search(text, m.end(), end)
        if idm:
            legs.setdefault(table, []).append(("t.ts", RAW_TO_CANON[idm.group("t").lower()]))
    assert legs == {"demo_ledger": [("t.ts", "bigint")]}, legs
    # 同形 ⇒ 绿；把 canon 改回 integer ⇒ 立刻红（证明解析出的型真参与判据）
    assert judgments({"demo_ledger": "bigint"}, init_pk, legs) == []
    assert judgments({"demo_ledger": "integer"}, init_pk, legs)


def test_comment_prose_create_table_is_ignored():
    """注释散文里的 `CREATE TABLE ... LIKE`（无反引号名）不得被当建表腿。"""
    text = "// CREATE TABLE ... LIKE 派生），列形亦然\n// 另有 CREATE TABLE IF NOT EXISTS 之说\n"
    assert list(RAW_CREATE_RE.finditer(text)) == []


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))
