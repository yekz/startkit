"""迁移 online-DDL 硬闸（OD-11-A，2026-10-03·老板裁「丙·批 D／E／F／G 整批推进」）。

事故形状（第四期审计 §7 OD-11）：发布链在软链切换**之前**对 live 库跑 `migration:run`
⇒ 旧版本仍在线服务时执行 DDL。MySQL 8 上多数 `ALTER` 可 `INPLACE`，但
**加外键 / 加 `NOT NULL` 带默认值回填 / 加唯一索引**会锁表或整表 rebuild；迁移正文不写
`ALGORITHM=..., LOCK=...` 就等于「靠优化器当天的心情」——大表（`notifications`／
`task_instances`／`audit_logs`）一锁就是业务窗口的停顿。本闸把「显式声明」变成机判：
不支持的组合让 MySQL **当场报错**，好过静默锁表。

规则：
  R0 只判**新增**：数字前缀严格大于 `ONLINE_DDL_BASELINE` 的迁移件。基线以内的件已在生产执行过，
     回补 clause 就是「就地改写已应用迁移」——那是 B1 的红，不是本闸的活。
  R1 一支 SQL 字面量 = 一条语句（`rawQuery` 不接受多语句，仓内 167/168 同形）。字面量里出现
     `ALTER TABLE` / `CREATE INDEX` / `DROP INDEX` ⇒ 必须同时显式带 `ALGORITHM=INPLACE`
     与 `LOCK=NONE`（允许 `=` 两侧空格，大小写不限）。
     判定面＝**会被交给 MySQL 的字面量**（2026-10-06·老板裁「丙·本批顺手修判据」）。
     修法只做**减法里最窄的一刀**：字面量在代码骨架里的落点是具名「非 SQL 汇」（`console.log`
     一族／`new Error`／`assert`／`write`）时不算语句——日志与报错消息里的 `DROP INDEX` 字样
     不会锁任何表（现查假阳性＝`231_collapse_xprj_goods_to_spu.ts` 段 3 的执行进度日志，
     它的模板串被 `+` 拆成多段，clause 恰好落在不含关键字的那一段，于是被当成「缺声明的语句」）。
     除此之外的形态一律**照旧开判**＝fail-closed：数组／对象里的 SQL 串（195／221／226 的
     `upSql:`／211 的 `[列名, "ALTER …"]` 名册）稍后才由 `rawQuery(t.upSql)` 执行，回扫时看不到
     SQL 调用，本闸不认得它们也**照判**；认不得的新写法同理落进「判」的一侧。
     反过来＝只认得 SQL 调用才判，会把名册形态整类漏掉＝假绿，不做。
  R2 例外台账 `ONLINE_DDL_EXEMPT`（先例＝同目录 `check_migration_history.py` 的
     `SANCTIONED_RENUMBERS`）：按「文件名 + 语句识别片段 + 理由」逐条登记，
     片段须能在该文件里命中且**只命中一条** DDL 字面量——想整包放行红；
     登记了却对不上真实语句也红（防台账腐化）。
     **一条语句的切分按表达式而非字面量**（批 J-2，2026-10-09）：「ALTER TABLE 反引号 + T +
     反引号 ADD COLUMN …」这种拼接（现查 211 的 PLAN 名册）在 MySQL 侧就是一条语句，naive 按字面量计条会把
     它切成两段、clause 恰好落在不含关键字的那段＝同一条语句既被重复计数又认错身份。故相邻字面量
     之间**只由 `+` 与标识符／成员访问隔开**时并成一条；隔开符是别的字符（右括号、逗号、分号…）一律不并＝
     fail-closed（宁可把一条切两条开判，也不把两条并一条放行）。
  R3 Lucid 的 deferred builder 中**改已有表**那一族（`this.schema.table(...)`／`alterTable(...)`／
     `dropTable(...)`／`dropColumn(...)`／`.alter(...)`）**语法上无法**表达 `ALGORITHM/LOCK`，
     新迁移里出现即红（要么改写 rawQuery 带 clause，要么按 R2 点名）。不判它就等于留一条
     「绕过 R1 的第二个写法」的空档。
     **建表腿不在本枚判定面**（老板 2026-10-14 裁「甲·窄化 BUILDER_RE 摘掉 createTable」）：`CREATE TABLE`
     在 MySQL 里根本没有 `ALGORITHM/LOCK` 子句形态，把它算违规属「形态禁绝」而非「缺声明」。建表的
     幂等面另有闸执法＝`tools/check_migration_history.py` 的 hasTable 探测白名单；awaited 建表（双执行）
     仍由下面第二枚判红，未随本枚窄化。窄化的代价＝deferred 建表不再被本闸点名，这一条腿的放行面变宽。
     R3 的认领通道＝**逐枚具名台账 `ONLINE_DDL_BUILDER_EXEMPT`**（文件名 → 理由；批 J-2 补）。
     此前该枚**没有任何登记口**——判据文案却写着「或按 R2 点名登记」＝闸自己承诺了一条走不通的路
     （命中面＝已在生产落号、B1 禁改史的历史 builder 迁移，正解既不是改写也不是放行；逐枚点名见台账）。
     登记口径与 R2 同宽：按精确文件名逐枚点名、不在册的新迁移同形态照红；登了却在该文件骨架里
     找不到 builder DDL＝台账腐化红；台账键指向不在判定面（≤基线或已不存在）的迁移＝死登记红。
     只豁免「缺 clause」这一枚，**不豁免同段第二枚双执行判据**（两族病，正解不同）。

     R3 同段第二枚判据＝**builder 双执行**（2026-10-06·老板裁）：
     `await this.schema.createTable/alterTable/dropTable/dropColumn(...)` 直接红。
     事故形状（`docs/CHANGE_CHECKLIST-PITFALLS.md` §7.7，铁律已登记两度、216 号迁移已在生产
     `migration:run` 炸过一次，这是第三次）：knex 的 builder 是 thenable，`await` 让它**当场跑一次**；
     迁移执行器随后遍历 `trackedCalls` 里的 deferred calls **再执行一次**，第二次必报
     `already exists`／`Duplicate column`。它与「缺 clause」是两族病，所以正解也不同——
     R3 第一枚给的「改 rawQuery 显式声明 ALGORITHM/LOCK」对这一族是**错药**，故本枚单独出文案，
     点名两种正解（① deferred 不 await ② rawQuery ＋ `IF NOT EXISTS` 自带 clause）。
     作用域与骨架与 R0／R1／R3 完全同一：只在**去掉注释与字符串正文后的代码骨架**上判（136／216／218
     头注里写的反例说明不算），且只判号 > `ONLINE_DDL_BASELINE` 的新迁移；历史件里已落库的写法属
     B1「已应用迁移禁改史」的活，不是本闸的活。`dropTableIfExists(...)` 是另一种 API（现查 24 处命中），
     名字后缀挡住了正则要求的左括号，不在本枚判定面内。

「迁移跑在旧版本仍服务时」这件事本身属发布编排（OD-06-A／OD-10），本闸只管单条语句的锁语义。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
MIG_DIR = ROOT / "server" / "database" / "migrations"
# 基线＝链里那枚 fresh 建库基线的号（`100_init_mysql_schema.ts`）。基线以内的件不判：
# 它是 canon 驱动整包再生的建库基线，锁语义由生成器负责；编号大于基线的增量迁移才受本闸管。
ONLINE_DDL_BASELINE = 100

# ── 两本历史豁免台账＝空集 ────────────────────────────────────────────────
# 台账形状保留（判据本体照旧执法：片段须在目标文件里唯一命中、登记对不上语句＝腐化红）：
# 登记的门槛＝已在生产落号、且 `tools/check_migration_history.py` 的 B1 硬闸禁改其正文
# ⇒ 回补 clause 只剩「另起更大编号的增量」这一条路，而表/列已在生产落定、增量无从重放同一动作。
# 链的现役形态＝只有 `100_init_mysql_schema.ts` 一枚基线（无 194–270 那批历史件）⇒ 无项可登。
# 不在册的新迁移同形态照红：登记不构成放行面扩大。
ONLINE_DDL_EXEMPT: dict[str, list[tuple[str, str]]] = {}

# R3 的逐枚认领台账（文件名 → 理由）＝**空集**。键须指向判定面内的迁移，且该文件骨架里须真找得到 builder
# DDL（两侧都对不上＝红，见 judge／ledger_integrity）。只豁免 R3 第一枚（builder 写不出 clause），
# **不豁免**同段第二枚双执行判据。现役链里没有已落号的历史 builder 迁移 ⇒ 无项可登，
# 新迁移用 builder 做 DDL 一律红（要么改写 rawQuery 带 clause，要么按本台账逐枚点名）。
ONLINE_DDL_BUILDER_EXEMPT: dict[str, str] = {}


DDL_STATEMENT_RE = re.compile(r"\b(ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\b", re.I)
ALGORITHM_RE = re.compile(r"\bALGORITHM\s*=\s*INPLACE\b", re.I)
LOCK_RE = re.compile(r"\bLOCK\s*=\s*NONE\b", re.I)
# Lucid deferred builder：表达不了 online-DDL clause，新迁移里出现即点名。
# 判据面只含**改已有表**的 builder 腿（`table`／`alterTable`／`dropTable`／`dropColumn`／`alter`）：
# `CREATE TABLE` 在 MySQL 里根本没有 `ALGORITHM/LOCK` 子句形态，把它算违规属「形态禁绝」而非「缺声明」，
# 故建表腿不入本判据（「甲·窄化 BUILDER_RE 摘掉 createTable」）。
# 建表幂等面另有闸执法＝`tools/check_migration_history.py` 的 hasTable 探测白名单；
# awaited 建表（双执行）仍由下方 `AWAITED_BUILDER_RE` 判红，未随本枚窄化。
BUILDER_RE = re.compile(
    r"this\.schema\s*\.\s*(?:table|alterTable|dropTable)\s*\(|\.dropColumn\s*\(|\.alter\s*\("
)
# R3 同段第二枚：awaited builder ＝ 双执行（thenable 当场跑一次 ＋ 执行器遍历 trackedCalls 再跑一次）。
# 名字必须精确到调用点：`\s*\(` 让 `dropTableIfExists(` 这类同前缀的另一种 API 落空（现查 24 处命中）。
AWAITED_BUILDER_RE = re.compile(
    r"await\s+this\s*\.\s*schema\s*\.\s*(?:createTable|alterTable|dropTable|dropColumn)\s*\("
)
PREFIX_RE = re.compile(r"^(\d+)_")


def number_of(filename: str) -> int | None:
    m = PREFIX_RE.match(filename)
    return int(m.group(1)) if m else None


def scan(text: str) -> tuple[str, list[tuple[int, str]]]:
    """一遍状态机扫描：返回（去掉注释与字符串正文后的代码骨架, [(骨架内起点, 字面量正文), …]）。

    为什么不用「按反引号切分」这种省事写法：本仓迁移件的文件头注释里就带反引号与
    `this.schema.table()` 这类字样（现查 168 的注释），naive 切分会把注释当语句、
    把注释里的写法判成 builder DDL——假红一次就把闸的信用花掉了。

    起点记在**骨架**上而非原文偏移：每条字面量在骨架里压成两字符 `""`，判据要拿它回骨架里
    找自己所属的那次调用（`rawQuery(...)` 还是 `console.log(...)`），偏移必须与骨架同源。
    """
    code: list[str] = []
    literals: list[tuple[int, str]] = []
    pos = 0

    def emit(s: str) -> None:
        nonlocal pos
        code.append(s)
        pos += len(s)

    i, n = 0, len(text)
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
            continue
        if c == "/" and nxt == "*":
            i += 2
            while i < n - 1 and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i += 2
            emit(" ")
            continue
        if c in ("'", '"', "`"):
            quote = c
            start = pos
            i += 1
            buf: list[str] = []
            while i < n:
                if text[i] == "\\":
                    buf.append(text[i])
                    if i + 1 < n:
                        buf.append(text[i + 1])
                    i += 2
                    continue
                if text[i] == quote:
                    i += 1
                    break
                buf.append(text[i])
                i += 1
            literals.append((start, "".join(buf)))
            emit('""')
            continue
        emit(c)
        i += 1
    return "".join(code), literals


CALLER_RE = re.compile(r"([A-Za-z_$][\w$]*(?:\s*(?:\?\.|\.)\s*[A-Za-z_$][\w$]*)*)$")
# 「同一条语句」的接缝判据：相邻两枚字面量之间的骨架**只**由 `+` 与标识符／成员访问隔开。
# `"ALTER TABLE \`" + T + "\` ADD …"`（现查 211 的 PLAN 名册）＝一条；`)`／`,`／`;` 隔开的＝两条。
# 隔开符一旦落在名单外就不并＝fail-closed：宁把一条切两条开判，不把两条并一条放行。
CONCAT_MIDDLE_RE = re.compile(
    r"^(?:\s*\+\s*(?:[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)?)?\s*)+$"
)

# 具名非 SQL 汇：串到不了 MySQL，所以串里的 DDL 字样不是「一条语句」。名单刻意留短——
# 认不得的上下文一律回到「判」那一侧（fail-closed），想放行新形态须走 R2 逐条点名。
NON_SQL_SINK_RE = re.compile(
    r"(?:"
    r"\bconsole\s*\.\s*(?:log|info|warn|error|debug|trace|dir|table)"
    r"|\bnew\s+Error|\bError"
    r"|\bassert(?:\.\w+)?|\bexpect"
    r"|process\s*\.\s*(?:stdout|stderr)\s*\.\s*write(?:Sync)?"
    r"|\bwrite(?:File|Line)(?:Sync)?|\bappendFile"
    r")$",
    re.I,
)


def enclosing_call(code: str, start: int) -> str | None:
    """字面量在骨架里被哪次调用包住：回扫到最近一层开括号，返回括号前的被调名。

    回扫只认括号配平——空白、`+` 拼接、逗号分隔的兄弟实参、姊妹字面量（骨架里就是 `""`）
    统统直接穿过；配平不到任何调用（文件头注释串）或最外层是 `[`／`{`（名册数组／对象字段）
    回 None，判据把它们算作「认不得」＝照旧开判。
    """
    depth = 0
    i = start - 1
    while i >= 0:
        c = code[i]
        if c in ")]}":
            depth += 1
        elif c in "([{":
            if depth:
                depth -= 1
            elif c == "(":
                m = CALLER_RE.search(code[:i].rstrip())
                return m.group(1) if m else ""
            else:
                return None
        i -= 1
    return None


def is_non_sql_sink(lit_start: int, code: str) -> bool:
    """字面量是否正好是「日志／报错消息」这类具名非 SQL 汇的实参。"""
    caller = enclosing_call(code, lit_start)
    return bool(caller) and bool(NON_SQL_SINK_RE.search(caller))


def statement_groups(code: str, all_lits: list[tuple[int, str]]) -> list[list[tuple[int, str]]]:
    """把被 `+` 切开的相邻字面量并成「一条语句」，返回每组 [(骨架起点, 正文), …]。

    起点取组内**第一枚**字面量的：整条拼接表达式的落点由它决定（它才是 `rawQuery(...)`
    还是 `console.log(...)` 的实参位），后半段的字面量只是同一表达式的续段。
    """
    groups: list[list[tuple[int, str]]] = []
    prev_end: int | None = None
    for start, body in all_lits:
        if prev_end is not None and CONCAT_MIDDLE_RE.match(code[prev_end:start]):
            groups[-1].append((start, body))
        else:
            groups.append([(start, body)])
        prev_end = start + len('""')
    return groups


def judge(filename: str, text: str,
          exempt: list[tuple[str, str]] | None = None) -> list[str]:
    """单文件判定，返回违规文案（空＝绿）。`exempt` 默认取 `ONLINE_DDL_EXEMPT[filename]`。"""
    out: list[str] = []
    roster = ONLINE_DDL_EXEMPT.get(filename, []) if exempt is None else exempt
    code, all_lits = scan(text)
    # 判定面＝**一条语句一组**（`+` 拼接已并组），组里有 DDL 关键字**且整组不是日志／报错消息**
    # （汇按组首字面量判——拼接表达式实参位落在哪次调用，由第一枚决定）
    groups = [g for g in statement_groups(code, all_lits)
              if any(DDL_STATEMENT_RE.search(body) for _, body in g)
              and not is_non_sql_sink(g[0][0], code)]

    # R1 + R2：逐条语句要么自带两个 clause，要么被台账里恰好一条片段认领
    claimed_by = [0] * len(roster)
    for idx, group in enumerate(groups, start=1):
        pieces = [body for _, body in group]
        if any(ALGORITHM_RE.search(p) for p in pieces) and any(LOCK_RE.search(p) for p in pieces):
            continue
        hits = [k for k, (frag, _) in enumerate(roster)
                if any(frag in p for p in pieces)]
        if len(hits) == 1:
            claimed_by[hits[0]] += 1
            continue
        why = ("该语句无任何台账片段认领" if not hits
               else "该语句被多条台账片段认领（片段须唯一命中）")
        out.append(
            f"{filename} 第 {idx} 条 DDL 语句缺 `ALGORITHM=INPLACE, LOCK=NONE`（{why}）："
            f"{_brief(' '.join(pieces))}"
        )
    for k, (frag, reason) in enumerate(roster):
        if claimed_by[k] == 0:
            out.append(f"{filename} 的 online-DDL 豁免片段对不上任何语句（台账腐化）：{frag!r}｜{reason}")
        elif claimed_by[k] > 1:
            out.append(f"{filename} 的豁免片段认领了 {claimed_by[k]} 条语句（片段须唯一）：{frag!r}")

    # R3：builder 形态根本写不出 clause（只在去注释后的代码骨架上判，注释里的反例不算）
    # 认领通道＝ONLINE_DDL_BUILDER_EXEMPT 逐枚具名（只豁免本枚，第二枚双执行不受它影响）
    builder_reason = ONLINE_DDL_BUILDER_EXEMPT.get(filename)
    if BUILDER_RE.search(code):
        if builder_reason is None:
            out.append(
                f"{filename} 用了 Lucid deferred builder（`this.schema.table/alterTable/dropTable`／`dropColumn`）做 DDL："
                "该写法表达不了 `ALGORITHM/LOCK`，改 rawQuery 显式声明；"
                "只有已在生产落号、B1 禁改史的历史件才可登记，且须在 "
                "`ONLINE_DDL_BUILDER_EXEMPT` 里按文件名逐枚点名并写明落号证据"
            )
    elif builder_reason is not None:
        out.append(
            f"{filename} 的 builder 豁免登记对不上任何 builder DDL（台账腐化）：{builder_reason}"
        )

    # R3 同段第二枚：awaited builder ＝ 双执行（同一套骨架、同一个 R0 作用域，注释里的反例不算）
    awaited = AWAITED_BUILDER_RE.search(code)
    if awaited:
        out.append(
            f"{filename} 用了 awaited Lucid builder（{awaited.group(0).strip()}…，双执行事故形状）："
            "knex builder 是 thenable，`await` 让它当场跑一次，迁移执行器随后遍历 `trackedCalls` "
            "里的 deferred calls 再执行一次，第二次必报 `already exists`／`Duplicate column`。"
            "两种正解：① deferred 不 await（`this.schema.createTable(...)` 不带 await，交给执行器统一跑）；"
            "② 走 `this.rawQuery('CREATE TABLE IF NOT EXISTS …')` 自己带 clause。"
            "铁律见 docs/CHANGE_CHECKLIST-PITFALLS.md §7.7"
        )
    return out


def _brief(lit: str, width: int = 110) -> str:
    collapsed = " ".join(lit.split())
    return (collapsed[:width] + "…") if len(collapsed) > width else collapsed


def in_scope_files(mig_dir: Path = MIG_DIR) -> list[Path]:
    return sorted(
        f for f in Path(mig_dir).glob("*.ts")
        if (number_of(f.name) or 0) > ONLINE_DDL_BASELINE
    )


def ledger_integrity(mig_dir: Path = MIG_DIR) -> list[str]:
    """两本台账的键都必须指向判定面内的迁移（≤基线／改名／已删＝死登记，登记面只会越积越糊）。

    单文件侧的「片段对不上语句／登记对不上 builder」由 `judge()` 判；这里补的是**跨文件**那一半＝
    键本身落不进判定面时 `judge()` 根本不会被叫到，不查就是静默失效。
    """
    scope = {f.name for f in in_scope_files(mig_dir)}
    out: list[str] = []
    for ledger, label in ((ONLINE_DDL_EXEMPT, "R2 语句豁免"),
                          (ONLINE_DDL_BUILDER_EXEMPT, "R3 builder 豁免")):
        for name in sorted(ledger):
            if name not in scope:
                out.append(
                    f"{label}台账键 {name} 不在判定面（号须 >{ONLINE_DDL_BASELINE} 且文件在册）＝死登记，"
                    "该撤账或按现行写法重判"
                )
    return out


def find_violations(mig_dir: Path = MIG_DIR) -> list[str]:
    out: list[str] = []
    for f in in_scope_files(mig_dir):
        out += judge(f.name, f.read_text(encoding="utf-8"))
    out += ledger_integrity(mig_dir)
    return out


def main() -> int:
    scope = in_scope_files()
    bad = find_violations()
    if bad:
        print(f"[check_online_ddl] ❌ online-DDL 硬闸违规 {len(bad)} 条（基线 >{ONLINE_DDL_BASELINE}，在管 {len(scope)} 支）：")
        for b in bad:
            print(f"  · {b}")
        return 1
    n_stmt = sum(len(v) for v in ONLINE_DDL_EXEMPT.values())
    n_builder = len(ONLINE_DDL_BUILDER_EXEMPT)
    print(
        f"[check_online_ddl] ✅ 在管迁移 {len(scope)} 支，DDL 语句均显式 INPLACE/LOCK=NONE"
        f"（基线 >{ONLINE_DDL_BASELINE}；历史豁免＝语句 {n_stmt} 条／builder {n_builder} 枚，逐枚具名台账）"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
