# tests/test_online_ddl_guard.py
"""online-DDL 硬闸自测（OD-11-A，2026-10-03）。

判定实现全部在 `tools/check_online_ddl.py`（单一实现，本文件只喂用例）。
链的现役形态＝只有 `100_init_mysql_schema.ts` 一枚基线 ⇒ 两本豁免台账（`ONLINE_DDL_EXEMPT`／
`ONLINE_DDL_BUILDER_EXEMPT`）现役为空集，历史件的探针改由**合成正文**喂（同一段形状、同一个判据）。

反「假守卫」五条：
  ① R1／R2／R3 各由构造文本自证（不依赖链里当下有没有新迁移）；
  ② `test_baseline_constant_is_pinned` 钉住基线号——把 `ONLINE_DDL_BASELINE` 抬高等于
     「放行未来所有 ALTER」，属数值放宽，须老板裁；
  ③ `test_scope_edge_is_strictly_above_baseline` 钉住 R0 的边界方向（判 > 基线，不判基线本身），
     判据写反会让整条闸恒绿；
  ④ R3 同段第二枚「awaited builder 双执行」（216 号生产事故的防复发判据）由 `999_*` 构造件
     **双向**自证：`await` 形态判红且文案点名两种正解／deferred 与 `rawQuery` 形态不判红；
     作用域沿用 R0 基线，注释里的反例字样另由合成件钉为不命中；
  ⑤ 两本豁免台账的**键名册就地钉死**（`R2_REGISTERED`／`R3_REGISTERED` 等式断言＋片段条数钉值）：
     扩一枚必须同时改本档＝老板可见的一步。三枚 fail-closed 自证＝不在册的新迁移同形态照红、
     登记对不上真 builder＝腐化红、台账键落不进判定面＝死登记红（`ledger_integrity` 补的是
     `judge()` 叫不到的那半边）。拼接语句并组另有双向用例：`+` 接缝并成一条（clause 落在续段算已声明），
     右括号隔开的两条**不并**、各判一条。
"""
import os
import sys
import tempfile
from pathlib import Path

from _arch_util import ROOT

sys.path.insert(0, os.path.join(ROOT, "tools"))
import check_online_ddl as m  # noqa: E402

OK_ALTER = "await this.db.rawQuery(`ALTER TABLE t ADD COLUMN c int NULL, ALGORITHM=INPLACE, LOCK=NONE`)"
OK_INDEX = "await this.db.rawQuery(`CREATE INDEX idx_t_c ON t (c) ALGORITHM=INPLACE LOCK=NONE`)"
LOCK_ONLY = "await this.db.rawQuery(`ALTER TABLE t ADD COLUMN c int NULL, LOCK=NONE`)"
NO_CLAUSE = "await this.db.rawQuery(`ALTER TABLE t ADD COLUMN c int NULL`)"
BUILDER = "async up() { await this.schema.table('t', (table) => { table.string('c').nullable() }) }"
FK_NO_CLAUSE = "await this.db.rawQuery(`ALTER TABLE t ADD CONSTRAINT fk_t_c FOREIGN KEY (c) REFERENCES x (id)`)"


def test_r1_missing_clause_is_red():
    assert m.judge("194_a.ts", NO_CLAUSE)
    assert m.judge("194_a.ts", LOCK_ONLY), "只写 LOCK=NONE 不写 ALGORITHM 也算缺声明（MySQL 仍可能 COPY）"


def test_r1_explicit_clause_passes():
    assert m.judge("194_a.ts", OK_ALTER) == []
    assert m.judge("194_a.ts", OK_INDEX) == []


def test_r1_judges_each_statement_separately():
    """一条绿不能替另一条背书：同文件第二条缺 clause 即红。"""
    v = m.judge("194_a.ts", OK_ALTER + "\n" + NO_CLAUSE)
    assert len(v) == 1 and "第 2 条" in v[0], v


def test_r2_exemption_needs_a_unique_fragment_and_reason():
    """片段唯一命中＝放行；不点名或整包放行＝红——例外必须比正例窄。"""
    assert m.judge("194_fk.ts", FK_NO_CLAUSE, [("ADD CONSTRAINT", "加 FK：MySQL 8 不允许 LOCK=NONE")]) == []
    # 片段对不上任何语句
    assert m.judge("194_a.ts", NO_CLAUSE, [("ADD CONSTRAINT", "无关登记")])
    # 未登记的同类语句照样红
    assert m.judge("194_a.ts", NO_CLAUSE, [])


def test_r3_builder_ddl_cannot_express_the_clause():
    v = m.judge("194_b.ts", BUILDER)
    assert any("deferred builder" in s for s in v), v
    # rawQuery 形态不误判
    assert not any("builder" in s for s in m.judge("194_b.ts", OK_ALTER))


# ── R3 同段第二枚：awaited builder ＝ 双执行（·）────────────────
# 事故形状（§7.7 铁律第三次）：knex builder 是 thenable，`await` 当场跑一次，执行器遍历
# trackedCalls 再跑一次 ⇒ 第二次必报 already exists／Duplicate column（216 号已炸过生产）。
AWAITED_CREATE = ("async up() {\n"
                  "  await this.schema.createTable('t', (table) => { table.increments('id') })\n}")
DEFERRED_CREATE = ("async up() {\n"
                   "  this.schema.createTable('t', (table) => { table.increments('id') })\n}")
DEFERRED_ALTER = ("async up() {\n"
                  "  this.schema.alterTable('t', (table) => { table.string('c') })\n}")
AWAITED_ALTER = ("async up() {\n"
                 "  await this.schema.alterTable('t', (table) => { table.string('c') })\n}")
RAW_IF_NOT_EXISTS = ("async up() {\n"
                     "  await this.db.rawQuery(`CREATE TABLE IF NOT EXISTS t "
                     "(id bigint NOT NULL AUTO_INCREMENT, PRIMARY KEY (id))`)\n}")
# 头注反例样本（迁移件在文件头写「禁这样写」的说明是常态）：骨架化后这些字样不该进判定面。
HEADER_COMMENT_COUNTEREXAMPLE = (
    "/**\n"
    " * 900_header_note.ts — 反例说明（勿照抄）：\n"
    " *   await this.schema.createTable('t', ...) 是双执行事故形状；\n"
    " *   this.schema.table('t', ...) 写不出 ALGORITHM/LOCK。\n"
    " */\n"
)


def double_exec(violations: list[str]) -> list[str]:
    """只取「双执行」这一枚判据的文案——第一枚（缺 clause）另有归属，两者互不遮蔽。"""
    return [s for s in violations if "双执行" in s]


def test_awaited_builder_is_red_and_names_both_fixes():
    """(a) 正向：`await this.schema.createTable(...)` 判红，文案点名两种正解（deferred 不 await／rawQuery＋IF NOT EXISTS）。"""
    for text, name in ((AWAITED_CREATE, "createTable"), (AWAITED_ALTER, "alterTable")):
        v = m.judge("999_awaited_builder.ts", text)
        hit = double_exec(v)
        assert len(hit) == 1, (name, v)
        msg = hit[0]
        assert f"await this.schema.{name}" in msg, msg
        assert "deferred 不 await" in msg, msg
        assert "rawQuery" in msg and "IF NOT EXISTS" in msg, msg
        assert "already exists" in msg, msg


def test_deferred_and_raw_forms_are_not_double_executed():
    """(b) 反向：同形态不加 await、或改 rawQuery＋IF NOT EXISTS ⇒ 本枚不判红。

    两枚判据的归属逐形态钉死（2026-10-14 老板裁「甲·窄化 BUILDER_RE 摘掉 createTable」后的当前态）：
    deferred **改已有表**（`alterTable`）去掉 await 仍由第一枚（写不出 clause）开红；deferred **建表**
    两枚皆绿＝该腿已出 R3 判定面，建表的幂等面另有闸执法（`tools/check_migration_history.py` 的
    hasTable 探测白名单）；同一形态加 await（双执行）照旧红 ⇒ 窄化没把放行面扩到第二枚。
    """
    deferred = m.judge("999_deferred_alter.ts", DEFERRED_ALTER)
    assert double_exec(deferred) == [], deferred
    assert any("deferred builder" in s for s in deferred), "去掉 await 不能顺手把 R3 第一枚也放行"

    create = m.judge("999_deferred_create.ts", DEFERRED_CREATE)
    assert create == [], f"deferred 建表按裁令出 R3 判定面：{create}"
    assert len(double_exec(m.judge("999_awaited_create.ts", AWAITED_CREATE))) == 1, \
        "建表腿的窄化不得吞掉双执行判据"

    raw = m.judge("999_raw_if_not_exists.ts", RAW_IF_NOT_EXISTS)
    assert raw == [], raw


def test_drop_table_if_exists_and_comment_counterexamples_are_not_double_executed():
    """同前缀的另一种 API（`dropTableIfExists`）与注释里的反例都不算。

    反例样本＝合成件（头注里照写 `await this.schema.createTable()` 与 `this.schema.table()` 两行说明）；
    同一段反例落到**代码**里时必须照红，证明「不命中」来自注释被剥掉，而不是判据失灵。
    """
    assert double_exec(m.judge(
        "999_drop.ts", "async down() { await this.schema.dropTableIfExists('t') }")) == []
    assert double_exec(m.judge("999_probe.ts", HEADER_COMMENT_COUNTEREXAMPLE)) == []
    assert len(double_exec(m.judge(
        "999_probe.ts", HEADER_COMMENT_COUNTEREXAMPLE + AWAITED_CREATE))) == 1, "剥注释后的真代码必须照红"


COMMENT_HEAVY_MIGRATION = """// 900_synthetic_statements.ts — 头注里就写着 `this.schema.table()` 与「加列／建索引」字样
/**
 * 反例说明：`this.schema.table('t', ...)` 表达不了 ALGORITHM/LOCK；加列／建索引都要显式声明。
 *   写法参考 await this.schema.createTable() —— 那是双执行事故形状。
 */
async up() {
  await this.db.rawQuery(`ALTER TABLE t ADD COLUMN a int NULL`)
  await this.db.rawQuery(`ALTER TABLE t ADD COLUMN b int NULL`)
  await this.db.rawQuery(`CREATE INDEX idx_t_c ON t (c)`)
}
"""


def test_comments_are_not_statements_on_a_header_comment_sample():
    """头注释里写着 `this.schema.table()` 与「加列／建索引」——扫描器若按反引号裸切，
    注释会被判成 builder DDL（假红）。合成件验：只报 3 条语句缺 clause，不因注释报 builder。"""
    v = m.judge("194_probe.ts", COMMENT_HEAVY_MIGRATION)
    assert not any("builder" in s for s in v), v
    stmts = [s for s in v if "第 " in s and "缺 `ALGORITHM=INPLACE, LOCK=NONE`" in s]
    assert len(stmts) == 3, v


def test_double_exec_rule_shares_the_baseline_scope():
    """作用域复用 R0：只有号 > `ONLINE_DDL_BASELINE` 的迁移进判定面；
    历史件里已落库的写法不判红——回补属 B1「已应用迁移禁改史」，不是本闸的活。"""
    with tempfile.TemporaryDirectory(prefix="agentH_ddl_") as d:
        tmp = Path(d)
        new, old = f"999_awaited.ts", f"{m.ONLINE_DDL_BASELINE}_awaited.ts"
        (tmp / new).write_text(AWAITED_CREATE, encoding="utf-8")
        (tmp / old).write_text(AWAITED_CREATE, encoding="utf-8")
        v = m.find_violations(tmp)
    assert len(double_exec(v)) == 1, v
    assert any(new in s for s in double_exec(v)), v
    assert not any(old in s for s in v), f"基线以内的 {old} 不该进判定面"


def test_real_chain_has_zero_awaited_builder_hits():
    """现网命中面＝0：链内号 > 基线 的迁移里没有一个 awaited builder 真代码。"""
    assert double_exec(m.find_violations()) == []


def test_non_sql_backtick_strings_are_not_statements():
    """console.log 的模板串里没有 DDL 关键字，不该被当成语句判缺 clause。"""
    text = "console.log(`[194] ✓ 完成`)\n" + OK_ALTER
    assert m.judge("194_a.ts", text) == []


# ·「丙·本批顺手修判据」：真树假阳性＝231 段 3 的执行进度日志——
# 消息里写着 `DROP INDEX …`，clause 却落在 `+` 拼出去的下一段，于是被判成「缺声明的语句」。
LOG_WITH_DDL_TEXT = (
    "console.log(\n"
    "  `[231] 段 3 ✓ ALTER：DROP INDEX ${UK_BEFORE}, ADD UNIQUE ${UK_AFTER}(tenant_spu_id), ` +\n"
    "    `DROP COLUMN flag/std_price2/inv_num — ALGORITHM=INPLACE, LOCK=NONE（影子表实测）`,\n"
    ")\n"
)


def test_log_and_error_messages_carrying_ddl_words_are_not_statements():
    """串到不了 MySQL 就不是语句：日志（含 `+` 跨段拼接）与 `new Error` 消息一律出判定面。"""
    assert m.judge("231_log.ts", LOG_WITH_DDL_TEXT) == []
    assert m.judge("231_err.ts", 'throw new Error("ALTER TABLE t ADD COLUMN c int NULL")') == []


def test_fixing_the_log_false_positive_does_not_loosen_the_statement_face():
    """反向自证：同一段日志放行的同时，真语句缺 clause 照旧红（防「修 FP 顺手把闸改松」）。"""
    v = m.judge("231_both.ts", LOG_WITH_DDL_TEXT + NO_CLAUSE)
    assert len(v) == 1 and "第 1 条" in v[0], v
    assert m.judge("231_tuple.ts",
                   'const C = [["c", "ALTER TABLE t ADD COLUMN c int NULL"]]\n'
                   'await this.db.rawQuery(C[0][1])') , "数组名册里的 SQL 串须照旧判（fail-closed）"
    assert m.judge("231_roster.ts",
                   "const T = [{ upSql: 'ALTER TABLE t ADD COLUMN c int NULL' }]\n"
                   "await this.db.rawQuery(t.upSql)"), "对象 upSql 名册须照旧判"
    # 同形态带上 clause 即绿＝红来自缺声明，不来自形态本身
    assert m.judge("231_roster_ok.ts",
                   "const T = [{ upSql: 'ALTER TABLE t ADD COLUMN c int NULL,"
                   " ALGORITHM=INPLACE, LOCK=NONE' }]") == []


def test_scope_edge_is_strictly_above_baseline():
    assert m.number_of("193_backfill_x.ts") == 193
    assert m.number_of("194_add_x.ts") == 194
    assert m.number_of("100_init_mysql_schema.ts") == 100
    # R0：基线以内的历史件不进判定面（回补 clause 属 B1 的「改已应用迁移」，另有一闸）
    names = [f.name for f in m.in_scope_files()]
    assert all((m.number_of(n) or 0) > m.ONLINE_DDL_BASELINE for n in names)


def test_baseline_constant_is_pinned():
    """抬高基线号＝放行此后所有 ALTER，属数值放宽；本条把它钉在链里那枚 fresh 基线的号上。"""
    assert m.ONLINE_DDL_BASELINE == 100, (
        "ONLINE_DDL_BASELINE 被改动：链内新增迁移须取 max+1 并受本闸管，"
        "抬高基线等于整闸放行，须老板裁")
    disk_max = max((m.number_of(f.name) or 0) for f in m.MIG_DIR.glob("*.ts"))
    assert disk_max >= m.ONLINE_DDL_BASELINE, f"链内最大号 {disk_max} 小于基线，基线来源可疑"


# 两本台账的键名册就地钉死（钉的是「谁被豁免」而不是「豁免了什么」）。
# 现役＝空集：链里只有 `100_init_mysql_schema.ts` 一枚基线，无「已落号且禁改史」的历史件可认领。
# 新增一枚登记必须同时改本档＝老板可见的一步；片段与 builder 形态对不对得上语句
# 由 `judge()`／`ledger_integrity()` 机判。
R2_REGISTERED: set[str] = set()
R3_REGISTERED: set[str] = set()


def test_repo_reality_is_green():
    """真面：链内所有 >基线 的迁移逐条判绿；两本台账只认在册名册（扩新＝逐次老板裁＋改本档）。"""
    assert set(m.ONLINE_DDL_EXEMPT) == R2_REGISTERED, (
        "R2 语句豁免台账偏离在册名册：逐条登记须老板裁后才落，"
        "且每条片段须在目标文件里唯一命中一条 DDL 语句（find_violations 已机判认领唯一性）")
    assert set(m.ONLINE_DDL_BUILDER_EXEMPT) == R3_REGISTERED, (
        "R3 builder 豁免台账偏离在册名册：新增一枚＝老板可见的一步，"
        "且键须指向判定面内、骨架里真含 builder DDL 的迁移")
    # 登记片段总条数钉值：名册被悄悄扩或削都在这里露
    assert sum(len(v) for v in m.ONLINE_DDL_EXEMPT.values()) == 0
    assert m.find_violations() == []


# ── 批 J-2：台账侧的 fail-closed 自证（新迁移同形态照红／登记对不上＝腐化红）──────────
def test_builder_ledger_fails_closed_for_new_migrations():
    """不在册的新迁移用 builder 做 DDL 仍红，且文案点名要走逐枚台账——豁免面没有外溢到同形态。"""
    v = m.judge("999_new_builder.ts", DEFERRED_ALTER)
    assert any("ONLINE_DDL_BUILDER_EXEMPT" in s for s in v), v
    assert any("B1" in s for s in v), "文案须讲清登记门槛＝已在生产落号的历史件，不是想登就能登"


def test_builder_ledger_entry_must_match_a_real_builder_call(monkeypatch):
    """登记了、文件里却没有 builder DDL＝台账腐化红（与 R2 的「片段对不上语句」同一根绊线）。

    合成登记项（名册现役为空 ⇒ 用 monkeypatch 临时挂一枚，判完即散）：在册件的正文由构造喂。
    """
    registered = "199_synthetic_builder_leg.ts"
    monkeypatch.setitem(m.ONLINE_DDL_BUILDER_EXEMPT, registered, "合成登记：deferred alterTable 索引腿")
    # 在册 ＋ 正文真有 builder ⇒ 认领成功（本枚不报）
    assert not any("builder" in s for s in m.judge(registered, DEFERRED_ALTER)), \
        m.judge(registered, DEFERRED_ALTER)
    # 在册 ＋ 正文没有 builder ⇒ 腐化红（登记对不上动作）
    assert any("台账腐化" in s for s in m.judge(registered, OK_ALTER)), m.judge(registered, OK_ALTER)
    # 名册外的同形态照红 ⇒ 认领面没有外溢
    assert any("ONLINE_DDL_BUILDER_EXEMPT" in s for s in m.judge("999_other.ts", DEFERRED_ALTER))


def test_builder_ledger_shares_the_r0_scope_and_rejects_dead_keys(monkeypatch):
    """台账键必须落在判定面内（号 > `ONLINE_DDL_BASELINE` 且文件在册）：
    键指向基线以内或已删除的迁移＝死登记红。

    `judge()` 只对判定面内的文件被叫到，所以「键本身落不进判定面」这半边必须由
    `ledger_integrity()` 单独查——不查就是静默失效（登记面只会越积越糊）。
    """
    dead = "100_init_mysql_schema.ts"
    assert dead not in m.ONLINE_DDL_EXEMPT and dead not in m.ONLINE_DDL_BUILDER_EXEMPT
    # 真树（两本台账皆空）＝零死登记
    assert m.ledger_integrity() == []
    monkeypatch.setitem(m.ONLINE_DDL_BUILDER_EXEMPT, dead, "死登记样本：基线号以内的件不进判定面")
    assert any("不在判定面" in s for s in m.ledger_integrity()), "键落在判定面之外必须报"
    with tempfile.TemporaryDirectory(prefix="agentJ_ledger_") as d:
        tmp = Path(d)
        assert any("不在判定面" in s for s in m.ledger_integrity(tmp)), "空目录下这枚键同样是死登记"


def test_concat_pieces_count_as_one_statement_and_clause_is_visible_across_pieces():
    """`"ALTER TABLE 反引号" + T + "反引号 ADD …"` 是一条语句：计一条，clause 落在续段也算声明。

    现查假红形状＝211 的 PLAN 名册（每条语句各被切成两枚字面量，既重复计数又认错身份）。
    反向自证＝两条语句由右括号隔开时**不并**，各判一条——并组只发生在 `+` 接缝上。
    """
    one = 'await this.db.rawQuery("ALTER TABLE `" + T + "` ADD COLUMN c int NULL")'
    v = m.judge("194_concat.ts", one)
    assert len(v) == 1 and "第 1 条" in v[0], v
    assert "ADD COLUMN c int NULL" in v[0], v
    tail_clause = ('await this.db.rawQuery("ALTER TABLE `" + T + '
                   '"` ADD COLUMN c int NULL, ALGORITHM=INPLACE, LOCK=NONE")')
    assert m.judge("194_concat_ok.ts", tail_clause) == [], "clause 在后半段＝同一条语句已声明"
    assert len(m.judge("194_concat_two.ts", one + ")\n" + one)) == 2, "两条语句不许被并成一条放行"

