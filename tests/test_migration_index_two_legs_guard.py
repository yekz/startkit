# tests/test_migration_index_two_legs_guard.py
# 两腿建表的**索引面**守卫（批 WB41 建，老板同日授权「L24 A3 生产摘除」同批落地）。
#
# 为什么要有这一枚（它是 P3 列形守卫的索引面同族件）：
#   本仓的表走两条建表腿——fresh 库由 canon 派生的 `100_init_mysql_schema.ts` 建出，存量库（dev／
#   守卫＝`tests/test_migration_pk_two_legs_guard.py`）；而**索引面**在  二次现查时被证明
#   **没有迁移腿** ⇒ 任何按全链重建的库都会把它们重新建出来（fresh 7 枚 vs canon／dev 5 枚）。
#   之所以此前没闸可见：受控生成物 `server/database/schema.ts` 只含列、**零索引声明**
#   （现查 `grep -c index` ＝ 0）⇒ fresh-shape 差集只看列，索引面根本不在读数里。
#
# 判据（两条独立的轴，各自归因）：
#   J1「声明的都得建」＝canon 三个 collections 文件里逐枚 `name: idx_*`／`uk_*` 声明，必须全部能在
#      `100_init` 里找到渲染点（`indexName: 'x'` 或 `table.index([...], 'x')`）。
#      这条轴挡住的是「canon 声明了而 fresh 腿不建」的反向错位。
#   J2「链里显式建出的都得有交代」＝迁移链（除 `100_init` 外）里凡被**显式建出**的索引名
#      （`CREATE [UNIQUE] INDEX x`／`ADD [UNIQUE] INDEX|KEY x`／名册元组 `['table','x',…]`／
#      builder `table.index([...],'x')`／`indexName: 'x'`），必须 ∈ canon 声明面 ∪ 本文件的
#      `CHAIN_ONLY_INDEXES` 登记表。**不在册的新名字照红**——这正是 226／227 那一族缺陷的形状。
#
# 为什么不扫 `100_init` 的建出面（J2 的判定面把它排除）：它是 canon 派生件，其渲染面里有两枚
#   它的正确判据是 J1（声明 ⊆ 渲染），两轴各判各的，不互相污染。
#
# 登记表的性质（如实说明它的强度，别当它是 DB 实证）：
#   `CHAIN_ONLY_INDEXES` 是**逐枚具名台账**，不是放行面——登记一项＝主张「这个名字有交代」，
#       正文里有 `DROP INDEX`；
#       `dropTableIfExists` 或 `DROP TABLE`。此类的成因＝平台化删产品域时 create 腿受 B2 禁删、
#   **动态拼装名**（231 段 3 用 `DROP INDEX \`${name}\`` 逐枚拼装）在静态面上只剩常量字面量可查，
#   故两类回验都是**存在性核对、不证明方向**——这一层如实写在登记项 note 里，不粉饰。台账还受两条
#   反腐化约束：与 canon 声明面互斥（同名两侧同时存在即红）、规模上限（防「什么都往里塞」）。
#
#   并由 `test_repo_reality_is_green` 钉住真仓现状。**批 WB41 的现仓实证另做**：把 259 临时移出
#   迁移目录后本守卫即红（消息点名 `idx_xpg_created`／`idx_xpg_shop_created`），放回即绿。
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG_DIR = ROOT / "server" / "database" / "migrations"
INIT_NAME = "100_init_mysql_schema.ts"

# canon 里带 `indexes:` 段的 collections 文件（现查＝`grep -ln '^  indexes:' canon.d/*.yaml`）。
#   其索引面全部转入下面台账的 `dropped_with_table` 分组登记（平台化三域连删）。
CANON_FILES = (
    "data.collections.yaml",
)

_N = r"(?P<n>(?:idx|uk)_[a-z0-9_]+)"
CREATE_RE = re.compile(r"CREATE\s+(?:UNIQUE\s+)?INDEX\s+`?" + _N, re.I)
ADD_RE = re.compile(r"ADD\s+(?:UNIQUE\s+)?(?:INDEX|KEY)\s+`?" + _N, re.I)
ROSTER_RE = re.compile(r"\[\s*'[a-z0-9_]+'\s*,\s*'" + _N + r"'")
BUILDER_RE = re.compile(r"table\.(?:index|unique)\([^()]*\],\s*'" + _N + r"'")
INDEXNAME_RE = re.compile(r"indexName:\s*'" + _N + r"'")
# 函数依赖键索引腿（OD-03-A）：knex 的 table.index/unique 只收列名，表达式会被当成
# 列名引用 ⇒ `gen_db_schema.py` 对带 `expr` 的声明改渲成 createTable **之后**的一条 raw ALTER TABLE。
# 只认 `this.schema.raw("ALTER TABLE …` 这一条形状，故仍算 fresh 腿的渲染点，不会把链内增量件
# （270 的 addSql 字符串）误当 100_init 出面。
RAW_INDEX_RE = re.compile(r'schema\.raw\("ALTER TABLE `[^`]+` ADD (?:UNIQUE )?(?:INDEX|KEY) ' + _N)
DECL_RE = re.compile(r"^\s*name:\s*((?:idx|uk)_[a-z0-9_]+)\s*$")
NUM_RE = re.compile(r"^(\d+)_")

# 增量链例外面（反腐化上限）：链内只剩单枚 `100_init`，没有「只建不声明」的索引，例外面为空。
# 日后新增增量迁移若要登记例外，先判断它是不是真缺陷，再同批抬上限（上限即审计面）。
REGISTRY_MAX = 0

# ── 链内索引逐枚登记（name → 交代）──────────────────────────────────────────────
# 单枚基线 ⇒ 索引真相只剩一条腿：canon 声明 → `100_init` 渲染（J1）。历史增量索引的逐枚交代台账
# 随 186 枚增量迁移一并退场（沿革看 git log），此处只留空面供 judge() 与合成负例走形。
CHAIN_ONLY_INDEXES = {}


def canon_declared(canon_files=CANON_FILES):
    """canon 声明的索引名集合（四个文件里 `name: idx_*`／`uk_*` 的声明行）。"""
    out = set()
    for fn in canon_files:
        for line in (ROOT / "canon.d" / fn).read_text(encoding="utf-8").splitlines():
            m = DECL_RE.match(line)
            if m:
                out.add(m.group(1))
    return out


def init_rendered(text):
    """`100_init` 渲染出的索引名集合（三枚生成器写法：builder／indexName／raw ALTER）。"""
    return {m.group("n") for rx in (INDEXNAME_RE, BUILDER_RE, RAW_INDEX_RE) for m in rx.finditer(text)}


def _strip_down(text):
    """剔掉 `down()` 段（从 `async down(` 到文件末尾），其余原样保留。

    为什么必须剔：整档退役件（`*_drop_*_tables.ts`）的 `down()` 会**重建**被退役的表及其索引，
    整文件扫描会把 `down()` 里的 `indexName:` 当成「链内建出」，于是退役件变成自己的「建出腿」，
    `退役号 > 建出号` 这条回验必然自指判红（2026-10-21 删 xprj／hotitem 两域时实测 10 枚）。
    「建出」的语义只能是 `up()` 真的建了它；`down()` 是回滚形状，不构成建出。

    注意**不能**改成「只取 `up()` 区间」：本仓 `add_*_indexes.ts` 一类把索引名册写成**模块级常量**
    （`const ROSTER = [['tbl','idx_x'], …]`）再由 `up()` 遍历，只取 `up()` 会把名册整段切掉
    （实测建出面由 189 枚掉到 79 枚，反而制造假阴性）。故这里只剔尾部 `down()`。
    找不到 `async down(` 的文件按整档处理，保持既有覆盖面。
    """
    j = text.find("async down(")
    return text[:j] if j > 0 else text


def chain_created(texts):
    """迁移链（除 `100_init`）`up()` **显式建出**的索引名 → 建出它的文件名。"""
    out = {}
    for fn, text in sorted(texts.items()):
        if fn == INIT_NAME:
            continue
        body = _strip_down(text)
        for rx in (CREATE_RE, ADD_RE, ROSTER_RE, BUILDER_RE, INDEXNAME_RE):
            for m in rx.finditer(body):
                out.setdefault(m.group("n"), fn)
    return out


def migration_number(fn):
    m = NUM_RE.match(fn)
    return int(m.group(1)) if m else None


def judge(declared, created, registry, texts):
    """J2 本体（纯函数）：返回违规明细列表；空列表＝通过。"""
    problems = []
    for name, src in sorted(created.items()):
        if name in declared:
            continue
        entry = registry.get(name)
        if entry is None:
            problems.append(
                f"{name}（建于 {src}）既不在 canon 声明面、也不在 CHAIN_ONLY_INDEXES 里——"
                "若它是被退役的索引，正解是补一枚编号更大的退役迁移并在登记表注明；"
                "若它本来就不进 canon 声明面，请按 undeclared 登记并写明理由"
            )
            continue
        kind = entry.get("kind")
        note = (entry.get("note") or "").strip()
        if kind not in ("retired", "undeclared", "dropped_with_table"):
            problems.append(f"{name}：kind 须为 retired／undeclared／dropped_with_table，现为 {kind!r}")
            continue
        if not note:
            problems.append(f"{name}：登记项 note 为空——登记必须写明缘起，空理由＝无可核主张")
            continue
        if kind == "undeclared":
            if entry.get("retire_file"):
                problems.append(f"{name}：undeclared 不该给退役件")
            continue
        retire = entry.get("retire_file") or ""
        if kind == "dropped_with_table":
            if retire not in texts:
                problems.append(f"{name}：登记为 dropped_with_table，但整表退役件 {retire!r} 不在迁移目录里（死登记）")
                continue
            if name not in texts[retire]:
                problems.append(f"{name}：整表退役件 {retire} 正文里没有这个名字字面量（静态面无从核对）")
                continue
            low = texts[retire].lower()
            if "droptableifexists" not in low and "drop table" not in low:
                problems.append(f"{name}：整表退役件 {retire} 里没有 `dropTableIfExists`／`DROP TABLE`（登记主张无对应动作）")
                continue
            n_retire_d, n_create_d = migration_number(retire), migration_number(src)
            if n_retire_d is None or n_create_d is None or n_retire_d <= n_create_d:
                problems.append(
                    f"{name}：整表退役号 {n_retire_d} 不大于建出号 {n_create_d}——退役必须晚于建出，"
                    "否则 fresh 腿仍会把它建出来"
                )
            continue
        if retire not in texts:
            problems.append(f"{name}：登记为 retired，但退役件 {retire!r} 不在迁移目录里（死登记）")
            continue
        if name not in texts[retire]:
            problems.append(f"{name}：退役件 {retire} 正文里没有这个名字字面量（静态面无从核对）")
            continue
        if "DROP INDEX" not in texts[retire].upper():
            problems.append(f"{name}：退役件 {retire} 里没有 `DROP INDEX`（登记主张无对应动作）")
            continue
        n_retire, n_create = migration_number(retire), migration_number(src)
        if n_retire is None or n_create is None or n_retire <= n_create:
            problems.append(
                f"{name}：退役号 {n_retire} 不大于建出号 {n_create}——退役必须晚于建出，否则 fresh 腿"
                "仍会把它建出来"
            )
    return problems


def _load_texts():
    return {p.name: p.read_text(encoding="utf-8") for p in sorted(MIG_DIR.glob("*.ts"))}


def registry_problems(declared, registry):
    """台账自洽：登记表与 canon 声明面互斥（同一个名字两侧同时主张即腐化）。"""
    both = sorted(set(registry) & set(declared))
    return [f"{n}：既在 CHAIN_ONLY_INDEXES 登记、又在 canon 声明面里（互斥，须删一侧）" for n in both]


# ── 真仓判据


def test_registry_does_not_overlap_canon():
    """登记表与 canon 声明面互斥（独立成一测，失败即可归因到台账而非判据）。"""
    problems = registry_problems(canon_declared(), CHAIN_ONLY_INDEXES)
    assert problems == [], "\n  · ".join(problems)


def test_repo_reality_is_green():
    """现仓：链里显式建出的每个索引名都有交代（canon 声明／登记表）。"""
    problems = judge(canon_declared(), chain_created(_load_texts()), CHAIN_ONLY_INDEXES, _load_texts())
    assert problems == [], "索引面两腿错位或登记缺失：\n  · " + "\n  · ".join(problems)


def test_declared_indexes_are_rendered_in_init():
    """J1：canon 声明的索引必须全部在 `100_init` 里有渲染点（挡住「声明了而 fresh 腿不建」）。"""
    declared = canon_declared()
    rendered = init_rendered(_load_texts()[INIT_NAME])
    missing = sorted(n for n in declared if n not in rendered)
    assert missing == [], f"canon 声明了但这些名字在 {INIT_NAME} 里没有渲染点：{missing}"


def test_scan_surface_is_not_degenerate():
    """防扫描面退化成恒真：canon 声明面下限 ＋ 两条解析器合成自证 ＋ 例外面封顶。"""
    declared = canon_declared()
    assert len(declared) >= 40, f"canon 声明面只扫到 {len(declared)} 枚，疑似解析口径坏了"
    # 链内只剩 `100_init`（被 chain_created 排除），建出腿真面为空是结构使然 ⇒ 解析器活性改由合成输入自证。
    synth_text = "async up() {\n  await schema.raw('CREATE INDEX `idx_probe` ON `teams` (`name`)');\n}"
    assert chain_created({"900_probe.ts": synth_text}) == {"idx_probe": "900_probe.ts"}, \
        "链内索引解析器失配（合成输入都扫不出建出腿＝该腿恒假）"
    assert init_rendered(synth_text) == set(), "init 解析器把非 init 写法也吞了＝两条腿失去区分度"
    assert len(CHAIN_ONLY_INDEXES) <= REGISTRY_MAX, (
        f"例外登记表 {len(CHAIN_ONLY_INDEXES)} 项已超上限 {REGISTRY_MAX}——登记是给「有交代的例外」用的，"
        "不是放行面；请先判断新增项是不是真缺陷"
    )


# ── 负控（合成输入直测两条红路）


def test_unregistered_create_is_red():
    problems = judge(set(), {"idx_brand_new": "226_x.ts"}, {}, {"226_x.ts": "CREATE INDEX idx_brand_new ON t (c)"})
    assert len(problems) == 1 and "idx_brand_new" in problems[0]


def test_registered_retired_without_real_drop_leg_is_red():
    """负控·登记了但退役件里没有这个名字（合成输入，自足不依赖真仓文件）。"""
    reg = {"idx_ghost": {"kind": "retired", "retire_file": "259_fake_drop.ts", "note": "假登记"}}
    texts = {
        "226_x.ts": "CREATE INDEX idx_ghost ON t (c)",
        "259_fake_drop.ts": "ALTER TABLE t DROP INDEX idx_other, ALGORITHM=INPLACE, LOCK=NONE",
    }
    problems = judge(set(), {"idx_ghost": "226_x.ts"}, reg, texts)
    assert len(problems) == 1 and "正文里没有这个名字字面量" in problems[0], problems


def test_registered_retired_without_drop_statement_is_red():
    """负控·退役件里有名字但没有 `DROP INDEX`（登记的主张没有对应动作）。"""
    reg = {"idx_ghost": {"kind": "retired", "retire_file": "259_fake_drop.ts", "note": "假登记"}}
    texts = {
        "226_x.ts": "CREATE INDEX idx_ghost ON t (c)",
        "259_fake_drop.ts": "// 只提 idx_ghost，不动手\nSELECT 1",
    }
    problems = judge(set(), {"idx_ghost": "226_x.ts"}, reg, texts)
    assert len(problems) == 1 and "没有 `DROP INDEX`" in problems[0], problems


def test_retire_must_be_later_than_create():
    """负控·退役号不大于建出号（则 fresh 腿仍会把该索引建出来）。"""
    texts = {
        "300_late_create.ts": "CREATE INDEX idx_timewarp ON t (c)",
        "259_early_drop.ts": "ALTER TABLE t DROP INDEX idx_timewarp, ALGORITHM=INPLACE, LOCK=NONE",
    }
    reg = {"idx_timewarp": {"kind": "retired", "retire_file": "259_early_drop.ts", "note": "号序自证"}}
    problems = judge(set(), {"idx_timewarp": "300_late_create.ts"}, reg, texts)
    assert len(problems) == 1 and "不大于建出号" in problems[0], problems


def test_dropped_with_table_without_table_drop_is_red():
    """负控·登记为 dropped_with_table 但退役件里没有任何 DROP TABLE 动作（主张无对应动作）。"""
    reg = {"idx_ghost": {"kind": "dropped_with_table", "retire_file": "259_fake_drop.ts", "note": "假登记"}}
    texts = {
        "226_x.ts": "CREATE INDEX idx_ghost ON t (c)",
        "259_fake_drop.ts": "// 只提 idx_ghost，不动手\nSELECT 1",
    }
    problems = judge(set(), {"idx_ghost": "226_x.ts"}, reg, texts)
    assert len(problems) == 1 and "登记主张无对应动作" in problems[0], problems


def test_dropped_with_table_number_order_is_red():
    """负控·整表退役号不大于建出号。"""
    reg = {"idx_timewarp": {"kind": "dropped_with_table", "retire_file": "259_early.ts", "note": "号序自证"}}
    texts = {
        "300_late_create.ts": "CREATE INDEX idx_timewarp ON t (c)",
        "259_early.ts": "await this.schema.dropTableIfExists('t')  // idx_timewarp",
    }
    problems = judge(set(), {"idx_timewarp": "300_late_create.ts"}, reg, texts)
    assert len(problems) == 1 and "不大于建出号" in problems[0], problems


def test_wellformed_dropped_with_table_entry_passes():
    """正控·随表退役形制齐备的合成登记项应通过（防新判据写成恒红）。"""
    reg = {"idx_good": {"kind": "dropped_with_table", "retire_file": "259_x.ts", "note": "合成正控"}}
    texts = {
        "226_x.ts": "CREATE INDEX idx_good ON t (c)",
        "259_x.ts": "await this.schema.dropTableIfExists('t')  // idx_good 随表消失",
    }
    assert judge(set(), {"idx_good": "226_x.ts"}, reg, texts) == []


def test_wellformed_synthetic_entry_passes():
    """正控·形制齐备的合成登记项应通过（防判据把两条红路写成了恒红）。"""
    texts = {
        "226_x.ts": "CREATE INDEX idx_good ON t (c)",
        "259_x.ts": "ALTER TABLE t DROP INDEX idx_good, ALGORITHM=INPLACE, LOCK=NONE",
    }
    reg = {"idx_good": {"kind": "retired", "retire_file": "259_x.ts", "note": "合成正控"}}
    assert judge(set(), {"idx_good": "226_x.ts"}, reg, texts) == []


def test_raw_functional_index_leg_is_recognised_and_not_overmatched():
    """负控·raw ALTER 渲染面的识别边界（新腿自证：认得自己该认的，也别把别的当渲染点）。"""
    raw_ok = '    this.schema.raw("ALTER TABLE `schedules` ADD UNIQUE INDEX uk_demo ((CASE WHEN a THEN b END)), ALGORITHM=COPY, LOCK=SHARED")'
    assert "uk_demo" in init_rendered(raw_ok)
    # 非 raw 腿（链内增量件的 addSql 字符串形状）不得算进 100_init 出面
    chain_shape = '  const addSql = "ALTER TABLE `schedules` ADD UNIQUE INDEX uk_demo ((CASE WHEN a THEN b END))"'
    assert "uk_demo" not in init_rendered(chain_shape)
    # 普通列索引仍走 builder 面
    assert "idx_plain" in init_rendered("    table.index(['a', 'b'], 'idx_plain')")


def test_registry_entry_without_note_is_red():
    reg = {"idx_nonote": {"kind": "undeclared", "retire_file": None, "note": "  "}}
    problems = judge(set(), {"idx_nonote": "107_x.ts"}, reg, {"107_x.ts": "CREATE INDEX idx_nonote ON t (c)"})
    assert len(problems) == 1 and "note 为空" in problems[0]
