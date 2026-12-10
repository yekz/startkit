"""「改已应用迁移即红」硬守卫（A8①）。

钉的事故：`100_init_mysql_schema.ts` 已在生产执行过、永不再跑，**就地加列**（只改基线不补增量
迁移）⇒ fresh 建库正常、线上永远缺那一列（reflog 前科＝P0 线上事故）。

链的现役形态＝`server/database/migrations/` 只有 `100_init_mysql_schema.ts` 一枚（canon 驱动的
fresh 基线）。任何增量迁移落进主干即进「已应用」集，此后由本闸判三刀（同一实现供 pytest 与
命令行使用，禁另写一份；本闸不挂任何机器门禁，由改动域回归自觉跑）：

  B1 已应用迁移内容禁改。唯一例外 `100_init_mysql_schema.ts`（canon 驱动整包再生的 fresh 基线），
     但改它必须同批带一个**编号大于 100 的新增量迁移**，否则红。
     B1 另有两条极窄例外通道（`B1_PROBE_ONLY_SANCTIONED`＝只插 `hasTable` 幂等探测、
     `B1_CONVERGENCE_SANCTIONED`＝混合形态收敛改造）：两本名册登记的一次性债已随迁移收敛清零
     ⇒ 名册现为空集，通道在位而不放行任何东西。判据本体（`probe_only_insertion`／
     `hybrid_convergence_form`）保留：名册若被重新点名，仍按「逐枚点名 ＋ 逐字判形」放行，
     绝不按形态放行——例外通道一旦按形态开闸，「改已应用迁移」就有一张长得像加探测的脸。
  B2 已应用迁移改名/删除即红；改名须命中 `SANCTIONED_RENUMBERS` 台账（现为空集），且新文件正文
     含幂等探测（改名 ⇒ 台账名错位 ⇒ 已跑环境必然重放，探测是唯一防线）。幂等也可由构造给出
     （`B2_IDEMPOTENT_BY_CONSTRUCTION_SANCTIONED`，现为空集）。
  B4 ＝**工作树产物 sha256 ↔ 台账钉值交叉核对**：对台账 `tests/migration_content_ledger.txt` 里
      每一行，取工作树里那枚迁移件的字节哈希与钉值比，不符即红。它补的正是 B1 的结构盲点＝B1 的
      判据只比「工作树／暂存 vs HEAD」，所以**已经落进主干的那一笔改史**从此恒不命中。
      产物移出 git 后 `HEAD:迁移件` 读不到正文，工作树是唯一正文 ⇒ B4 改比「工作树产物」与
      「台账钉值」这两份产物（台账由 `tools/gen_migration_ledger.py` 独立生成，不再是 git 副本）：
        · 钉值旧、产物新 ⇒ 已应用迁移被就地改写而台账未跟着重钉 ⇒ 红；
        · 钉值新、产物旧 ⇒ 台账被提前重钉 ⇒ 同红，两向都不放行。
     例外只有三条，逐条都是「本闸无法自证的合法漂移」，不是「按形态宽免」：
       ① `100_init_mysql_schema.ts`（`REGEN_ALLOWED`）＝canon 驱动整包再生的 fresh 基线，
          台账侧守卫本就只核存在性（`tools/gen_migration_ledger.py` 同源），B1 另有「须同批带新增量」判；
        ② 台账有行而工作树没有该件＝本批新起的迁移或 clone 后尚未重编，无「已落史」可言
           （缺件的存在维由 `tests/test_migration_content_ledger.py` 的孤儿判据把守）；
       ③ B1 两条极窄例外通道里**已批准**的漂移（`b1_drift_is_sanctioned`＝名册内枚的合法形），
           否则「补探测／改收敛」那一笔在自己落库的时刻必被本枚误判（工作树还是旧正文、台账已重钉）。
          两本名册现为空 ⇒ 本条例外当前不触发，判据仍按名册逐枚放行。
     **本枚证不了的那一面要如实说**：一笔跳门提交同时改正文与重钉台账，两份产物在同一批里一起动 ⇒
     B4 恒绿。那一面归 `scripts/audit_no_verify_linkage_debt.py` 的跳门欠账审计，不属本闸。

「已应用」基线 = `tests/applied_migrations.txt` 显式清单（逐枚点名谁已在生产应用）＋台账钉值哈希。
迁移件移出 git 索引后 `git ls-tree HEAD` 会退化成空集，空集让 B1/B2 全部恒绿，故基线不再依赖 git
副本。守卫刻意不连活库——回归判据不能绑在本地数据库上。
"""
from __future__ import annotations

import difflib
import hashlib
import re
import subprocess
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
MIG_DIR = "server/database/migrations/"
INIT_BASELINE = MIG_DIR + "100_init_mysql_schema.ts"
PROBE_RE = re.compile(r"hasTable|hasColumn|INFORMATION_SCHEMA|NOT\s+EXISTS|tblExists")
# B4 的两份产物位（与 `tools/gen_migration_ledger.py` 严格同源，禁在本文件里另算一份）：
LEDGER_DOC = "tests/migration_content_ledger.txt"
APPLIED_MIGRATIONS_DOC = "tests/applied_migrations.txt"
REGEN_ALLOWED = INIT_BASELINE.rsplit("/", 1)[-1]

# 经编排的改号台账（old → new）＝**空集**。改名＝生产会重放该迁移，登记前须逐条实证其幂等探测（B2 机器判）。
# 现役链上只有 `100_init_mysql_schema.ts` 一枚（fresh 基线不参与改号）⇒ 无在册事项。
# 台账本身保留：B2 的「未登记改号即红」与「登记了仍须幂等」两条判据照旧执法（见 `find_violations` 的 R 分支）。
SANCTIONED_RENUMBERS: dict[str, str] = {}

# ── B2 极窄例外：「构造即幂等」名册＝空集 ────────────────────────────────
# B2 本体＝登记了改号还须正文自带幂等探测（`PROBE_RE`），因为改名让已跑环境把这一枚当新枚重放。
# 「有探测」只是幂等的一种写法：另一形＝先读库里现值、与真相求差集，差集为空即零写入，重放第二遍
# 恒 no-op。名册只免「正文须有探测」这一道，**不替代登记**——`SANCTIONED_RENUMBERS` 那一行仍须逐枚在。
B2_IDEMPOTENT_BY_CONSTRUCTION_SANCTIONED: frozenset[str] = frozenset()

# ── B1 极窄例外②：混合形态「收敛改造枚」名册＝空集 ─────────────────────────
# 通道形状＝一枚已应用迁移的段 0「混合形态抛错」改判为「就地退役」，改动落点限四处（注释／文档行、
# 文案单源函数体、`runCollapse` 的 collapsed 块、新增的退役导出函数块），四处之外逐字不动。
# **单向阀**＝旧侧（HEAD）正文里必须还留着那句抛错；收敛形落进主干后 HEAD 已无那句 ⇒ 再改即回 B1 红。
# 判据本体（`hybrid_convergence_form`）保留，名册被重新点名时照旧逐枚生效。
B1_CONVERGENCE_SANCTIONED: frozenset[str] = frozenset()
# 旧侧锚（单向阀）：HEAD 正文里必须是「抛错」那一形，否则本条例外不适用。
CONVERGENCE_OLD_ANCHOR = "throw new Error(hybridErrorMessage(table, residual))"
# 新导出函数块的起止：顶格 `export async function retireHybridResidual(` → 首个顶格 `}`。
CONVERGENCE_FUNC_RE = re.compile(r"^export async function retireHybridResidual\(")
TOP_LEVEL_CLOSE_RE = re.compile(r"^\}")
# 注释／文档行（含空行）：头注与文档块按当前状态改写＝裁令要求，不是改行为。
DOC_LINE_RE = re.compile(r"^\s*(?:/\*|\*|//)")
# 段 0 collapsed 块：`if (shape === 'collapsed') {` 起、首个 `return 'skipped'` 止（含两端）。
COLLAPSED_BLOCK_START_RE = re.compile(r"^\s*if \(shape === 'collapsed'\) \{$")
COLLAPSED_BLOCK_END_RE = re.compile(r"^\s*return 'skipped'\s*$")
# 文案单源函数体：`export function hybridErrorMessage(` 起、首个顶格 `}` 止。
HYBRID_MSG_FUNC_RE = re.compile(r"^export function hybridErrorMessage\(")
# 收敛形的四条正面要件（缺任一＝不是甲档那一形，例外关）。
CONVERGENCE_REQUIRED_IN_BLOCK: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"retireHybridResidual\("), "段 0 的抛错未改成 retireHybridResidual 收敛调用"),
    (re.compile(r"detectHybridResidual\("), "段 0 丢了混合形态探针"),
    (re.compile(r"hybridErrorMessage\("), "收敛日志行未接线到成因说明文案单源（禁造第二份文案）"),
    (re.compile(r"console\.log\("), "收敛动作未打日志（退役了什么必须可读）"),
)
# 收敛函数体的三条硬界（违反甲档裁令的形状即红）：护栏在位、空清单 fail-closed、禁 ADD／禁 clause。
CONVERGENCE_REQUIRED_IN_FUNC: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"assertCollapseTarget\("), "retireHybridResidual 的表名没先过 assertCollapseTarget 护栏"),
    (re.compile(r"空残留清单"), "retireHybridResidual 对空残留清单不抛（fail-closed 被弱化）"),
)
CONVERGENCE_FORBIDDEN_IN_FUNC: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"ADD\s+UNIQUE", re.I), "retireHybridResidual 里出现 ADD UNIQUE——uk_xpg_spu 已在位，甲档禁 ADD"),
    (re.compile(r"ALGORITHM\s*=", re.I), "retireHybridResidual 带了 ALGORITHM clause——裁令明令本腿无 ALGORITHM=INPLACE, LOCK=NONE"),
    (re.compile(r"LOCK\s*=\s*NONE", re.I), "retireHybridResidual 带了 LOCK clause——裁令明令本腿无 ALGORITHM=INPLACE, LOCK=NONE"),
)


def _line_block_range(lines: list[str], start_re: re.Pattern[str]) -> set[int]:
    """从 `start_re` 命中行到其后首个顶格 `}` 的行号集（含两端）；找不到起点或收尾＝空集。

    收尾按**顶格** `}`（函数体一律顶格闭合，体内的 `}` 都带缩进）——缩进参与判定，
    把「块内某行正好写成顶格」的畸形喂法挡在门外，宁判窄不判宽。
    """
    for i, line in enumerate(lines):
        if start_re.match(line):
            for j in range(i + 1, len(lines)):
                if TOP_LEVEL_CLOSE_RE.match(lines[j]):
                    return set(range(i, j + 1))
            return set()
    return set()


def _collapsed_block_range(lines: list[str]) -> set[int]:
    """`runCollapse` 段 0 的 collapsed 块：起点行到其后首个 `return 'skipped'`（含两端）。"""
    for i, line in enumerate(lines):
        if COLLAPSED_BLOCK_START_RE.match(line):
            for j in range(i + 1, len(lines)):
                if COLLAPSED_BLOCK_END_RE.match(lines[j]):
                    return set(range(i, j + 1))
            return set()
    return set()


def _extend_up_over_doc(lines: list[str], rng: set[int]) -> set[int]:
    """把块向上并掉**紧挨着的注释／文档／空行连缀**（一枚导出函数的头注与它之间的空行是一体的）。

    为什么要并：新函数块整块插入时，difflib 会把「空行 + 文档块 + 函数体」报成一段插入；
    只认函数体的话那段空行就落在四处落点之外，把合法的那一笔判红。并的方向只朝上、
    且只吃注释与空行——并到第一枚代码行为止，不给「顺着往上把邻居代码也划进允许区」留口子。
    """
    if not rng:
        return rng
    out = set(rng)
    i = min(rng) - 1
    while i >= 0 and (DOC_LINE_RE.match(lines[i]) or not lines[i].strip()):
        out.add(i)
        i -= 1
    return out


def _sanctioned_regions(lines: list[str]) -> set[int]:
    """这一枚「收敛改造」允许动的代码行（四处落点之一，其余逐字禁动）。"""
    out = _extend_up_over_doc(lines, _collapsed_block_range(lines))
    out |= _extend_up_over_doc(lines, _line_block_range(lines, HYBRID_MSG_FUNC_RE))
    func = _extend_up_over_doc(lines, _line_block_range(lines, CONVERGENCE_FUNC_RE))
    if func:
        out |= func
    return out


def _block_body(lines: list[str], rng: set[int]) -> str:
    idx = sorted(rng)
    return "\n".join(lines[i] for i in idx) if idx else ""


def hybrid_convergence_form(old: str, new: str) -> bool:
    """纯函数：`new` 是否＝`old` 的「231 段 0 抛错改收敛」甲档改造形（比探测例外更窄的一条通道）。

    六道判据（缺一即 False，全 fail-closed）：
      ① 旧侧正文里必须还留着 `throw new Error(hybridErrorMessage(table, residual))`——单向阀，
         收敛形落进主干后本条例外自己关掉（同一枚不许被「收敛改造」连改两次）；
      ② 差异行只许落在四处：注释／文档行、`hybridErrorMessage` 函数体、`runCollapse` 的 collapsed 块、
         新增的 `retireHybridResidual` 导出函数块——段 1／段 2／段 3 本体、`down()`、护栏、探针本体、
         表名常量之外的任何一字都动不得；
      ③ 新正文的 collapsed 块必须同时接上探针、收敛调用、成因说明日志行（四条正面要件）；
      ④ 新函数体必须过表名护栏、对空残留清单抛错（fail-closed 不弱化）；
      ⑤ 新函数体禁 `ADD UNIQUE`（uk_xpg_spu 已在位）、禁 `ALGORITHM`／`LOCK` clause（甲档裁令原文）；
      ⑥ 新函数块必须**恰有一枚**（多枚＝把退役逻辑抄成第二份，单源破防）。
    """
    if not old or not new or old == new:
        return False
    if CONVERGENCE_OLD_ANCHOR not in old:
        return False
    o, n = old.split("\n"), new.split("\n")
    old_ok, new_ok = _sanctioned_regions(o), _sanctioned_regions(n)
    func_new = _line_block_range(n, CONVERGENCE_FUNC_RE)
    if not func_new:
        return False
    if len([1 for i, line in enumerate(n) if CONVERGENCE_FUNC_RE.match(line)]) != 1:
        return False
    block = _collapsed_block_range(n)
    body = _block_body(n, block)
    if not body:
        return False
    for rx, _why in CONVERGENCE_REQUIRED_IN_BLOCK:
        if not rx.search(body):
            return False
    func_body = _block_body(n, func_new)
    for rx, _why in CONVERGENCE_REQUIRED_IN_FUNC:
        if not rx.search(func_body):
            return False
    for rx, _why in CONVERGENCE_FORBIDDEN_IN_FUNC:
        if rx.search(func_body):
            return False
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, o, n, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        if any(not (DOC_LINE_RE.match(o[i]) or i in old_ok) for i in range(i1, i2)):
            return False
        if any(not (DOC_LINE_RE.match(n[j]) or j in new_ok) for j in range(j1, j2)):
            return False
    return True


def hybrid_convergence_violation_reason(old: str, new: str) -> str | None:
    """`hybrid_convergence_form` 为 False 时给出**人读的那一条**越界名目（绿则 None）。

    判据本体只回布尔（与 `probe_only_insertion` 同形），文案在这里按六道判据的顺序点名第一条破防，
    免得红了读不出「是哪一处动的手」——B1 的例外通道最需要的正是可诊断性。
    """
    if not old or not new or old == new:
        return None
    if CONVERGENCE_OLD_ANCHOR not in old:
        return (f"旧侧正文没有 `{CONVERGENCE_OLD_ANCHOR}`——单向阀：收敛改造枚只许甲档那一次，"
                "已落主干的收敛形之上再改这枚＝回到 B1「已应用迁移内容禁改」")
    o, n = old.split("\n"), new.split("\n")
    func_new = _line_block_range(n, CONVERGENCE_FUNC_RE)
    if not func_new:
        return "新正文缺 `export async function retireHybridResidual(` 导出函数本体（摘掉新函数＝红）"
    block = _collapsed_block_range(n)
    body = _block_body(n, block)
    for rx, why in CONVERGENCE_REQUIRED_IN_BLOCK:
        if not body or not rx.search(body):
            return f"段 0 collapsed 块：{why}"
    func_body = _block_body(n, func_new)
    for rx, why in CONVERGENCE_REQUIRED_IN_FUNC:
        if not rx.search(func_body):
            return f"retireHybridResidual 函数体：{why}"
    for rx, why in CONVERGENCE_FORBIDDEN_IN_FUNC:
        if rx.search(func_body):
            return f"retireHybridResidual 函数体：{why}"
    old_ok, new_ok = _sanctioned_regions(o), _sanctioned_regions(n)
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, o, n, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        for i in range(i1, i2):
            if not (DOC_LINE_RE.match(o[i]) or i in old_ok):
                return f"改动落在四处允许落点之外（第 {i + 1} 行被删／被替换＝段函数本体、down()、护栏或表名常量被动了）"
        for j in range(j1, j2):
            if not (DOC_LINE_RE.match(n[j]) or j in new_ok):
                return f"改动落在四处允许落点之外（第 {j + 1} 行新增内容不在 collapsed 块／文案体／注释／新函数块内）"
    return None


def b1_drift_is_sanctioned(path: str, head_body: str, disk_body: str) -> bool:
    """B1 两条极窄例外的**唯一分派处**（B1 的 `M` 分支与 B4 的例外③共用，禁各写一份）。

    通道甲＝探测名册内的枚「只插 hasTable 幂等探测」；通道乙＝收敛名册内的枚「段 0 抛错改就地退役」。
    两条都是「逐枚点名 ＋ 逐字判形」：名册外一枚、名册内另一种形，一律回 False 回到 B1/B4 的红。
    两本名册现役为空集 ⇒ 本函数当前对任何输入都回 False（通道在位、不放行）。
    """
    if path in B1_PROBE_ONLY_SANCTIONED and probe_only_insertion(head_body, disk_body):
        return True
    if path in B1_CONVERGENCE_SANCTIONED and hybrid_convergence_form(head_body, disk_body):
        return True
    return False


# ── B1 极窄例外①：只加幂等探测（名册＝空集）────────────────────────────
# 通道形状＝一枚 `createTable` 迁移只插两行 `hasTable` 早退（`async up() {`／`async down() {` 之后各一行），
#   其余逐字保留——用途是「整包 fresh 基线已把表建齐，链内同表建表件在从零建库场景必撞 1050」。
# 名册登记的是已随迁移收敛清零的一次性债 ⇒ 现为空集，通道在位而不放行任何一枚。
# 为什么仍要「名册 + 逐字插入比对」双限（判据本体保留）：B1 的本体是「已应用历史不动」，按形态放行
#   等于给「改语句」开一条长得像加探测的口子；点名后每枚都有独立的评审记录，名册外的即使只加一行也红。
B1_PROBE_ONLY_SANCTIONED: frozenset[str] = frozenset()
# 生成器输出的两种早退形态（up＝表在即空转；down＝表不在即空转），逐字钉死：
#   缩进、括号配对、表名字符集都不放宽——写成语句块／加 await／改成语义等价式都红。
PROBE_UP_RE = re.compile(r"^    if \(await this\.schema\.hasTable\('([a-z0-9_]+)'\)\) return$")
PROBE_DOWN_RE = re.compile(r"^    if \(!\(await this\.schema\.hasTable\('([a-z0-9_]+)'\)\)\) return$")
# 这一枚自己建的表（例外判据的第④条：探测对象须与建表对象同名）
CREATE_TABLE_RE = re.compile(r"this\.schema\.createTable\('([a-z0-9_]+)'")
UP_ANCHOR = "  override async up() {"
DOWN_ANCHOR = "  override async down() {"
# 生成器加 override 之前的正文仍按旧形态匹配：新旧两类锚点都算合法落位点
UP_ANCHOR_LEGACY = "  async up() {"
DOWN_ANCHOR_LEGACY = "  async down() {"


def head_text_at(path: str) -> str:
    """HEAD 里那份正文（B1 例外判定的「旧」侧，仅 git 副本仍存在的历史批次可读）。

    产物出 git 后取不到＝返回空串，两条极窄例外通道本就 fail-closed（名册为空），照旧不放行。
    """
    try:
        return _git(ROOT, "show", f"HEAD:{path}")
    except RuntimeError:
        return ""


def probe_only_insertion(old: str, new: str) -> bool:
    """纯函数：`new` 是否＝`old` 逐字保留 ＋ 只插入幂等探测行。

    四条硬界（缺一即 False）：
      ① 差异只许 `insert`，不许 replace/delete（改一字语句＝红）；
      ② 插入的每一行必须命中 `PROBE_UP_RE`／`PROBE_DOWN_RE` 的字面形态；
      ③ 该行的**前一行**必须是对应锚点（`override async up() {`／`async up() {` 两形态）——
         探测必须是入口第一行，插在语句中间不算防线；
      ④ 探测里的表名必须就是这一枚自己建的那张表（旧正文里 `createTable('x')` 的 `x`）——
         否则「探一张不相干的表」能把整支建表跳过去（建不出表还不报错）。
    """
    if not old or not new or old == new:
        return False
    own_tables = set(CREATE_TABLE_RE.findall(old))
    if not own_tables:
        return False
    o = old.split("\n")
    n = new.split("\n")
    added = 0
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, o, n, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        if tag != "insert":
            return False
        anchor = o[i1 - 1] if i1 > 0 else ""
        for line in n[j1:j2]:
            hit_up = PROBE_UP_RE.match(line)
            hit_down = PROBE_DOWN_RE.match(line)
            if not ((hit_up and anchor in (UP_ANCHOR, UP_ANCHOR_LEGACY))
                    or (hit_down and anchor in (DOWN_ANCHOR, DOWN_ANCHOR_LEGACY))):
                return False
            table = (hit_up or hit_down).group(1)
            if table not in own_tables:
                return False
            added += 1
    return added > 0


def _git(root: Path, *args: str) -> str:
    r = subprocess.run(["git", "-c", "core.quotePath=false", *args],
                       cwd=str(root), capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{r.stderr.strip()}")
    return r.stdout


def applied_migrations(root=ROOT) -> set[str]:
    """已应用集 = `tests/applied_migrations.txt` 逐枚点名的迁移（出 git 后的唯一基线）。

    清单随仓库跟踪：一枚迁移在生产落地就登记一枚；简名与 `MIG_DIR` 前缀两种写法同判。
    fail-loud：清单缺失或空集直接抛错——空集会让 B1/B2 全部规则恒绿，静默放行比崩更危险。
    """
    f = Path(root) / APPLIED_MIGRATIONS_DOC
    if not f.is_file():
        raise RuntimeError(f"缺已应用迁移清单 {APPLIED_MIGRATIONS_DOC}——B1/B2 基线不能空")
    out = set()
    for line in f.read_text(encoding="utf-8").splitlines():
        name = line.strip()
        if not name or name.startswith("#"):
            continue
        out.add(name if name.startswith(MIG_DIR) else MIG_DIR + name)
    if not out:
        raise RuntimeError(f"{APPLIED_MIGRATIONS_DOC} 空集——B1/B2 基线不能空")
    return out


def read_text_at(path: str) -> str:
    f = ROOT / path
    return f.read_text(encoding="utf-8") if f.is_file() else ""


# ── B4：工作树产物 sha256 ↔ 台账钉值交叉核对（·「受控层四件顺手修」）──
# 判据体是纯函数（吃「钉值表 + 产物哈希探针」），真面探针只负责喂数据 ⇒ 用例不依赖 git 状态，
# 而 `test_b4_*` 能把「钉值旧／产物新」「钉值新／产物旧」「三条例外」「恒绿退化」各造一遍。
def artifact_sha256(name: str, root=ROOT) -> str | None:
    """工作树里那枚迁移正文的 sha256（产物出 git 后唯一正文）；缺件返回 None，按例外②处理。

    与 `tools/gen_migration_ledger.py::digest` 同用 `read_bytes` 口径 ⇒ 可与台账钉值直接比。
    """
    f = Path(root) / MIG_DIR / name
    return hashlib.sha256(f.read_bytes()).hexdigest() if f.is_file() else None


def parse_ledger(text: str) -> dict[str, str]:
    """台账正文 → {简名: 钉值}。格式与 `tools/gen_migration_ledger.py::parse_ledger` 同源：
    `sha256<两空格>文件名`，`#` 起头是说明行。脏行（不带两空格分隔）不进表＝不猜格式。"""
    pins: dict[str, str] = {}
    for line in text.splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        h, sep, name = line.partition("  ")
        if not sep:
            continue
        pins[name.strip()] = h.strip()
    return pins


def ledger_text(root=ROOT) -> str:
    """台账正文：直接读磁盘（台账本身也是产物，出 git 后没有「暂存副本」可优先）。

    与 `tools/gen_migration_ledger.py` 的读法同源；缺件抛错，禁把「读不到判据」静默当成通过。
    """
    f = Path(root) / LEDGER_DOC
    if not f.is_file():
        raise RuntimeError(f"缺 {LEDGER_DOC}——先跑 python tools/gen_migration_ledger.py")
    return f.read_text(encoding="utf-8")


def head_ledger_drift(pins: dict[str, str], artifact_sha, *, disk_text=None, head_text=None,
                      drift_is_sanctioned=None) -> list[str]:
    """纯函数：台账钉值与工作树产物哈希不符的每一行 → 违规（空 = 通过）。

    函数名沿用历史 API（旧称 `head_*`），语义已换成工作树产物：产物出 git 后 `HEAD:` 不可读，
    禁再回退 git 副本。`artifact_sha(name)` = 工作树那枚迁移正文的 sha256（None = 缺件）。
    `disk_text`／`head_text` 只在 B1 例外通道里才用到，默认取仓库真值。
    `drift_is_sanctioned` = 例外通道的**唯一分派处**（默认 `b1_drift_is_sanctioned`，与 B1 的 `M` 分支同源；
    传 `lambda *_: False` 可整条关掉例外通道，fail-closed）。
    """
    disk_text = read_text_at if disk_text is None else disk_text
    head_text = head_text_at if head_text is None else head_text
    drift_is_sanctioned = b1_drift_is_sanctioned if drift_is_sanctioned is None else drift_is_sanctioned
    out: list[str] = []
    for name in sorted(pins):
        if name == REGEN_ALLOWED:
            continue  # 例外①：canon 驱动整包再生，台账侧本就只核存在性
        pinned = pins[name]
        now = artifact_sha(name)
        if now is None:
            continue  # 例外②：新起的迁移／clone 后未重编，缺件归台账孤儿判据管
        if now == pinned:
            continue
        path = MIG_DIR + name
        if drift_is_sanctioned(path, head_text(path), disk_text(path)):
            continue  # 例外③：B1 已批准的漂移（名册内只插幂探测／收敛改造枚的甲档形），落库那一笔 HEAD 仍是旧正文
        out.append(
            f"{name}：工作树产物 sha256 {now} ≠ 台账钉值 {pinned}"
            "（B4＝工作树产物↔台账交叉核对，命中面是「已落进主干的改史」——B1 只比「工作树/暂存 vs HEAD」，"
            "改史一旦进主干它就恒不命中，见 docs/system/待办.md 2026-10-04 P3 那行的结构盲点）。"
            f"两种形状都在这里红：① 已应用迁移被就地改写而台账没跟着重钉 ⇒ 正解＝把 {name} 回退到钉值那一版、"
            "另起编号更大的增量迁移；② 台账被提前重钉而产物未动 ⇒ 正解＝查是谁在无改史的情况下刷钉。"
            "本枚证不了「同一笔跳门提交里同时改产物与重钉台账」（两份产物一起动 ⇒ B4 恒绿），"
            "那一面属跳门欠账审计，别把本闸当成全面可检。")
    return out


def drift_violations(root=ROOT) -> list[str]:
    """真面入口：读台账 + 逐枚取工作树产物哈希，返回违规清单。"""
    return head_ledger_drift(parse_ledger(ledger_text(root)),
                             lambda name: artifact_sha256(name, root))


def missing_migration_files(applied, on_disk, sanctioned=SANCTIONED_RENUMBERS):
    """已应用集 ⊆ 磁盘的判定（与 diff 无关的完整性面），按**简名**比对。

    钉的形状＝一枚已落史的迁移从磁盘上失踪（台账／`adonis_schema` 那一行从此找不到文件）。
    唯一的例外通道＝`SANCTIONED_RENUMBERS` 里登记过的改号旧名：B2 已放行「登记＋新文件带幂等探测」
    的改名，旧名本就该从链上消失，否则两闸互相矛盾。放行是有条件的：登记的旧名必须**在磁盘上换成
    它的落点名**——落点也找不到就是真删除，照红。
    """
    disk = {n.rsplit("/", 1)[-1] for n in on_disk}
    missing = {n for n in applied if n.rsplit("/", 1)[-1] not in disk}
    allowed = {old for old in missing
               if old in sanctioned and sanctioned[old].rsplit("/", 1)[-1] in disk}
    return sorted(missing - allowed)


def current_diff(root=ROOT):
    """待检 diff：暂存区优先（判「这一笔要落的内容」），退化到工作区，再退化到「与 HEAD 无差异」。

    产物出 git 的那一批会带 staged `D`：索引副本被 `git rm --cached`，磁盘产物仍在且已登记
    gitignore。那不是 B2 的「删已应用迁移」，先在这里滤掉；真删除（磁盘也无件）照旧进 B2 红，
    内容维由 B4／台账判。
    """
    root = Path(root)
    for source, args in (("staged", ("diff", "--cached", "--name-status", "-M")),
                         ("worktree", ("diff", "HEAD", "--name-status", "-M"))):
        out = _git(root, *args)
        entries = _parse_name_status(out)
        entries = [e for e in entries
                   if not (e[0] == "D" and _moved_out_of_git_but_on_disk(root, e[1]))]
        if entries:
            return entries, source
    return [], "clean"


def _moved_out_of_git_but_on_disk(root: Path, path: str) -> bool:
    """`git rm --cached` 的窄例外：迁移件已登记 gitignore 且磁盘正文仍在 ⇒ 不是真删除。"""
    if not path.startswith(MIG_DIR) or not (root / path).is_file():
        return False
    r = subprocess.run(["git", "check-ignore", "-q", path],
                       cwd=str(root), capture_output=True)
    return r.returncode == 0


def _parse_name_status(out: str) -> list[tuple]:
    entries: list[tuple] = []
    for line in out.strip().splitlines():
        parts = line.split("\t")
        if not parts or not parts[0]:
            continue
        score_m = re.search(r"\d+", parts[0])
        status = re.sub(r"\d+$", "", parts[0])[0]
        if status == "R" and len(parts) >= 3:
            # 相似度随元组带出：B2 判的是「登记过的改号」，改名同时改内容的形态要留得下读数
            score = int(score_m.group()) if score_m else None
            entries.append(("R", parts[1], parts[2], score))
        elif len(parts) >= 2:
            entries.append((status, parts[1]))
    return entries


def _number(path: str) -> int | None:
    m = re.match(r"^\d+_", path.rsplit("/", 1)[-1])
    return int(re.match(r"^(\d+)_", path.rsplit("/", 1)[-1]).group(1)) if m else None


def find_violations(entries: list[tuple], applied: set[str], read_text,
                    renumbers: dict[str, str] | None = None, head_text=None):
    """纯函数：吃 (status, path[, newPath]) 列表，返回违规描述（空 = 通过）。

    `head_text` = B1 例外判定的「旧侧正文」探针（默认 `head_text_at`，读 HEAD 字节）；
                  传 `lambda *_: ""` 可关掉例外通道（名册存在也不放行，fail-closed）。
    """
    renumbers = SANCTIONED_RENUMBERS if renumbers is None else renumbers
    head_text = head_text_at if head_text is None else head_text
    out: list[str] = []
    init_touched = False
    added_increments = 0

    for entry in entries:
        status, old = entry[0], entry[1]
        new = entry[2] if len(entry) > 2 else None
        if status == "A" and old.startswith(MIG_DIR) and old != INIT_BASELINE:
            if _number(old) is not None and _number(old) > _number(INIT_BASELINE):
                added_increments += 1
            else:
                out.append(f"{old}：新增迁移编号未大于 {INIT_BASELINE.rsplit('/', 1)[-1]} 的基线号，"
                           "把增量插回历史号等于制造第二份执行序，禁")
            continue
        if status == "M" and old == INIT_BASELINE:
            init_touched = True
            continue
        if not old.startswith(MIG_DIR) and not (new or "").startswith(MIG_DIR):
            continue
        if old not in applied:
            continue

        if status == "M":
            head_body, disk_body = head_text(old), read_text(old)
            if b1_drift_is_sanctioned(old, head_body, disk_body):
                # B1 极窄例外（唯一分派处＝`b1_drift_is_sanctioned`，与 B4 例外③同源）：
                continue
            if old in B1_CONVERGENCE_SANCTIONED:
                # 名册内但形不是甲档那一形 ⇒ 点名是哪一道判据破防（六道里最靠前的那一条），
                #   别只甩一句「内容禁改」——例外通道最需要的正是可诊断性。
                why = hybrid_convergence_violation_reason(head_body, disk_body)
                if why:
                    out.append(f"{old}：收敛改造枚越界——{why}。B1 本体不变：这一枚只许甲档裁令那四处落点"
                               "（注释／文档行、`hybridErrorMessage` 文案体、`runCollapse` 的 collapsed 块、"
                               "新增的 `retireHybridResidual` 函数块），其余逐字禁动。")
                    continue
            out.append(f"{old}：已应用迁移内容禁改（A8①「历史不动」）。要改结构请另起编号更大的增量迁移。"
                       f"（两条极窄例外通道＝① 只插幂等探测（`B1_PROBE_ONLY_SANCTIONED`）② 收敛改造枚"
                       f"（`B1_CONVERGENCE_SANCTIONED`）：当前"
                       f"{'在探测名册' if old in B1_PROBE_ONLY_SANCTIONED else ('在收敛名册' if old in B1_CONVERGENCE_SANCTIONED else '两本名册都不在')}）")
        elif status == "D":
            out.append(f"{old}：已应用迁移不得删除（删了台账里那一行就找不到文件，回滚与追溯同时失效）。")
        elif status == "R":
            if renumbers.get(old) != new:
                out.append(f"{old} → {new}：改已应用迁移的名等于让它在新环境被重放（台账名错位），"
                           f"未在 SANCTIONED_RENUMBERS 登记 ⇒ 未登记的改号禁。经编排的改号须写登记行与理由。")
                continue
            body = read_text(new or "")
            if not PROBE_RE.search(body) and new not in B2_IDEMPOTENT_BY_CONSTRUCTION_SANCTIONED:
                out.append(f"{new}：登记了改号，但正文无幂等探测（hasTable / hasColumn / "
                           "INFORMATION_SCHEMA / NOT EXISTS / tblExists）。已跑环境会重放这一笔，"
                           "无探测＝重放即报错或造重复。"
                           "（唯一例外通道＝`B2_IDEMPOTENT_BY_CONSTRUCTION_SANCTIONED`：幂等由构造给出"
                           "——先读现值求差集、无差值零写入，重放第二遍差集恒空。名册只免这一道，"
                           "登记行仍须在 `SANCTIONED_RENUMBERS`。）")

    if init_touched and added_increments == 0:
        out.append(f"{INIT_BASELINE}：改了 fresh 建库基线却没有同批的新增量迁移——"
                   "100_init 已在生产执行过、不会重跑，只改基线＝线上永远缺这一列（历史缺列事故的正解）。"
                   "须补编号大于基线的增量迁移。")
    return out


def main() -> int:
    entries, source = current_diff()
    bad = find_violations(entries, applied_migrations(), read_text_at, SANCTIONED_RENUMBERS)
    # B4 与 diff 无关（它判的是「主干 ↔ 台账」两份仓内产物），所以无条件跑一次。
    bad += drift_violations()
    if bad:
        print(f"[check_migration_history] ❌ 迁移历史违规（diff 来源={source}）：")
        for b in bad:
            print(f"  · {b}")
        return 1
    print(f"[check_migration_history] ✅ 无违规（diff 来源={source}，检查 {len(entries)} 条改动）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
