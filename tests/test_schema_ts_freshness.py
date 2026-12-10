# -*- coding: utf-8 -*-
"""canon ↔ `server/database/schema.ts` 新鲜度守卫（2026-09-17 建）。

背景（守卫遗留①，登记于《2026-09-16-全面技术债务深度分析报告-第三期》DEBT-B6 /
《2026-09-16-Bug审计合并总报告》U-D-14 / 《2026-09-16-主线结构守卫5红-归因与修复候选》§7.2 ①）：

    `server/database/schema.ts`（78 个 Lucid 模型基类 / 2286 行）是 AdonisJS 生成物，
    文件头自述 `Run "node ace migration:run" command to re-generate this file` ——
    它**读活库**生成，**不由 canon 派生**。因此：
      - 不在 `python tools/canon_orchestrator.py --all` 的动作归口内（该链只产
        `100_init_mysql_schema.ts` + `server/app/models/*.ts`）；
      - 2026-09-17 实测：全仓守卫无一条覆盖它。
    后果：canon 改列 → orchestrator 重编 migration/model → 只要漏跑 `migration:run`，
    schema.ts 就**静默陈旧**。2026-09-16 实测该形态：canon 删四列后 schema.ts 仍声明旧列，
    而**全套 pytest（含结构治理 68 项）与 Japa 全绿** —— 没有任何守卫能发现它陈旧。
    这正是铁律 §2.14「改 canon.d/*.yaml 后只跑 canon_orchestrator --all，禁逐项查生成表」
    对本文件不成立的破口。

本守卫补上对账。四条判据（均按 2026-09-17 全量实测校准：77 集合 + 1 框架表，零误报）：

    ① 配对方式：**按类名配对为主**（canon 集合名 → 生成器单数化 PascalCase 类名），
       列集比对作为一致性与孤儿判据。2026-10-13 改：此前纯「按列集配对」，两张同构新表
       （hzf_daily_corrections / hzf_daily_manual_amounts，列集全同）使其退化为多对一假红
       （老板裁定甲；类名派生 134 集合现查 133 命中，`leaves`→`Leaf` 这类不规则单数化
       走列集回退＋「期望类名存在性」防伪绿兜底）。
    ② 列名集合：canon 每集合的字段（经 `col_name` + `lucid_property_name` 转 Lucid 属性名）
       ∪ {id} == schema.ts 对应类 `static $columns` 的集合。**双向**比对：
       canon 有而 schema.ts 缺 → 陈旧；schema.ts 有而 canon 无 → 残留孤儿类。
    ③ 可空性：canon `resolve_nullable(f) is False` ⇔ 该类 `declare x: T` 的 T 不含 `| null`。
       （主键 `id` 只参与判据 ②：canon 侧登记的 `id` 是 ID 前缀描述符而非列规格，见下方循环内注释。）
    ④ 装饰器：canon 类型（剥 `?`）为 `datetime` → `@column.dateTime()`、`date` → `@column.date()`、
       其余 → `@column()`（无参）。

为什么 ③④ 也进判据：二者在 2026-09-17 全量实测中 **864/864 列严格一致（0 例外）**，
是确定性判据而非启发式；且各对应真实运行时缺陷——声明可空 = 类型失真，
`datetime` 落 `@column()` = 运行时拿到字符串而非 DateTime。

为什么豁免不另立清单：`locks` 是 Lucid 框架表（非 canon 集合），其列集由
`gen_db_schema.BUNDLE_EXTRA_TABLES`（整包迁移里框架表的唯一事实源）现算得出，
**不手写第二份豁免表** —— 避免「豁免清单各自膨胀、只增不减」。

修复路径（本守卫红时的正确动作，**勿手改 schema.ts**）：

    cd server && npm run migration:run      # 读活库重生成 schema.ts
    # canon_orchestrator --all **不会**重生成它（不在归口内）。

本文件只读（不篡改 canon），故不进 `pytest_serial_files.txt` 串行组。
"""
import os
import re
import sys

import pytest

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
import gen_db_schema as gen  # noqa: E402  （命名策略 + 框架表清单，与生成器同源）
from canon_schema import load_canon, resolve_nullable  # noqa: E402

SCHEMA_TS = os.path.join(ROOT, "server", "database", "schema.ts")

# `export class XxxSchema extends BaseModel { ... }`（类体以顶格 `}` 结束）
_CLASS_RE = re.compile(r"^export class (\w+)Schema extends BaseModel \{(.*?)^\}$", re.S | re.M)
_COLUMNS_RE = re.compile(r"static \$columns = \[(.*?)\] as const", re.S)
_DECL_RE = re.compile(r"^\s*declare\s+(\w+)\s*:\s*(.+?)\s*$")
_DECO_RE = re.compile(r"^\s*@column(?:\.(\w+))?\(")


# ── 解析 ────────────────────────────────────────────────────────────────────

def parse_schema_ts(text=None):
    """schema.ts → {类名: {"columns": [属性名...], "decls": {属性: (装饰器, 是否声明可空)}}}。

    装饰器取值：`plain`（`@column()`）/ `dateTime` / `date` / 其它后缀原样。
    是否声明可空 = TS 类型串里含 `| null`。
    """
    src = read_text(SCHEMA_TS) if text is None else text
    out = {}
    for m in _CLASS_RE.finditer(src):
        cls, body = m.group(1), m.group(2)
        cm = _COLUMNS_RE.search(body)
        columns = re.findall(r"'([^']*)'", cm.group(1)) if cm else []
        decls = {}
        deco = None
        for line in body.splitlines():
            dm = _DECO_RE.match(line)
            if dm:
                deco = dm.group(1) or "plain"
                continue
            nm = _DECL_RE.match(line)
            if nm and deco is not None:
                decls[nm.group(1)] = (deco, "null" in nm.group(2))
                deco = None
        out[cls] = {"columns": columns, "decls": decls}
    return out


def canon_property_set(collection):
    """canon 集合 → schema.ts 侧应有的属性名集合（含 id）。"""
    c = load_canon().data.collections[collection]
    return {gen.lucid_property_name(gen.col_name(f.name)) for f in c.fields} | {"id"}


def framework_column_sets():
    """框架表（非 canon 集合）的属性名集合 → 表名。

    来源 = `gen_db_schema.BUNDLE_EXTRA_TABLES`（整包迁移内框架表的唯一事实源），
    现算而非手写第二份清单。SQL 片段形如 `table.string('key', 255).notNullable()...`
    —— 列名后可跟长度/链式调用，故只匹配到列名字面量，不要求紧跟 `)`。
    """
    out = {}
    for table, sql in gen.BUNDLE_EXTRA_TABLES:
        cols = set(re.findall(r"table\.\w+\('([^']+)'", sql))
        out[frozenset(gen.lucid_property_name(c) for c in cols)] = table
    return out


def expected_decorator(canon_type):
    """canon 类型（可带 `?`）→ schema.ts 侧应有的装饰器名。"""
    base = canon_type.strip().rstrip("?")
    if base == "datetime":
        return "dateTime"
    if base == "date":
        return "date"
    return "plain"


def candidate_classes(collection):
    """canon 集合 → schema.ts 侧应有的类名候选（按类名配对用）。

    schema.ts 的类名是生成器对表名做单数化后 PascalCase 的结果
    （`hzf_daily_corrections` → `HzfDailyCorrection`）。不规则复数另行补派生规则：
    `leaves` → `Leaf`（ves→f，`_singularize` 只给 leave），134 集合现查全命中。
    派生仍落空时配对回退列集，并由「期望类名存在性」判据点名报出，禁静默。
    """
    names = [gen._singularize(collection)]
    if collection.endswith("ves"):
        names.append(collection[:-3] + "f")
    out = []
    for n in names + [collection]:
        cls = gen.pascal(n)
        if cls not in out:
            out.append(cls)
    return out


# ── 对账 ────────────────────────────────────────────────────────────────────

def check_schema_ts(parsed=None, collections=None):
    """返回违规描述列表（空 = 一致）。

    parsed / collections 仅供「守卫的守卫」注入篡改样本；正常调用不传。
    """
    parsed = parse_schema_ts() if parsed is None else parsed
    canon = load_canon().data.collections
    names = sorted(canon) if collections is None else sorted(collections)

    bad = []
    # 列集 → 类名（仅作类名推不出时的回退配对；同一列集多个类 = 回退歧义，须显式报出）
    by_set = {}
    for cls, info in parsed.items():
        by_set.setdefault(frozenset(info["columns"]), []).append(cls)

    framework = framework_column_sets()

    for name in names:
        want = frozenset(canon_property_set(name))
        cls = next((c for c in candidate_classes(name)
                    if c in parsed and frozenset(parsed[c]["columns"]) == want), None)
        if cls is None:
            cands = by_set.get(want, [])
            if not cands:
                # 给「最接近」的类做可行动 diff
                best, score = None, -1
                for c, info in parsed.items():
                    ov = len(want & set(info["columns"]))
                    if ov > score:
                        best, score = c, ov
                hint = ""
                if best:
                    have = set(parsed[best]["columns"])
                    hint = ("；最接近的类 %sSchema：canon 有而它缺=%s；它有而 canon 无=%s"
                            % (best, sorted(want - have) or "无", sorted(have - want) or "无"))
                bad.append("集合 %s 在 schema.ts 中找不到属性名集合一致的类（%s）%s"
                           " → schema.ts 已陈旧，跑 `cd server && npm run migration:run` 重生成"
                           % (name, sorted(want), hint))
                continue
            if len(cands) > 1:
                # 列集命中多类且类名配对失败：无法确定哪类属于本集合
                bad.append("集合 %s 类名配对未命中且列集命中多个类 %s（列集相同）→ 配对歧义，请人工核对"
                           % (name, cands))
            cls = cands[0]

        c = canon[name]
        decls = parsed[cls]["decls"]
        for f in c.fields:
            # 主键 id 只参与上面的「集合」判据，不参与 ②③：canon 侧 49/77 个集合登记的
            # 无 db_type），**不是列规格**；schema.ts 侧 `id` 是自增主键
            # （`@column({ isPrimary: true }) declare id: number`，恒非空）。
            # 二者对「有没有 id」一致（集合判据已覆盖），但可空语义按设计不同。
            if f.name == "id":
                continue
            prop = gen.lucid_property_name(gen.col_name(f.name))
            if prop not in decls:
                bad.append("集合 %s 的属性 %s 在 %sSchema 中无 `declare` 声明" % (name, prop, cls))
                continue
            deco, is_null = decls[prop]
            required = resolve_nullable(f) is False
            if required == is_null:
                bad.append("可空性不一致 %s.%s（canon 类型 %s）：canon required=%s，"
                           "%sSchema 声明%s"
                           % (name, prop, f.type, required, cls,
                              "可空（`| null`）" if is_null else "非空"))
            want_deco = expected_decorator(f.type)
            if deco != want_deco:
                bad.append("装饰器不一致 %s.%s（canon 类型 %s）：应为 @column%s，"
                           "实际 @column%s"
                           % (name, prop, f.type,
                              "" if want_deco == "plain" else "." + want_deco + "()",
                              "" if deco == "plain" else "." + deco + "()"))

    # 「对应」按列集判（同形孪生类因此都不算孤儿，各自的可空性/装饰器判据已在上面逐类跑过）。
    canon_sets = {frozenset(canon_property_set(n)) for n in canon}
    for cls, info in parsed.items():
        if frozenset(info["columns"]) in canon_sets:
            continue
        if frozenset(info["columns"]) in framework:
            continue
        bad.append("schema.ts 的 %sSchema 不对应任何 canon 集合，也不是框架表"
                   "（列：%s）→ 陈旧残留，跑 `cd server && npm run migration:run` 重生成"
                   % (cls, sorted(info["columns"])))
    # 防伪绿：期望类名在 schema.ts 中不存在（如生成器单数化规则变化）→ 点名报出，禁静默回退
    for name in names:
        want = frozenset(canon_property_set(name))
        cands = by_set.get(want, [])
        if not cands:
            continue  # 列集本就没有一致类，上面已报陈旧
        if not any(c in parsed for c in candidate_classes(name)):
            bad.append("集合 %s 按类名应生成 %sSchema，但 schema.ts 无此类（列集一致的类只有 %s）"
                       " → 生成器类名派生变化或孪生同形类错配，请人工核对"
                       % (name, "/".join(candidate_classes(name)), cands))
    return bad


# ── 正例 ────────────────────────────────────────────────────────────────────

def test_schema_ts_matches_canon():
    """canon ↔ schema.ts 对账：列名集合 / 可空性 / 装饰器三项全一致。"""
    bad = check_schema_ts()
    assert not bad, (
        "server/database/schema.ts 与 canon 不一致（%d 处）：\n%s\n"
        "修法：cd server && npm run migration:run 重生成（读活库）。"
        "**勿手改**——该文件是 AdonisJS 生成物；且注意 canon_orchestrator --all 不覆盖它。"
        % (len(bad), "\n".join("  - " + b for b in bad))
    )


def test_twin_same_shape_collections_pair_by_class_name():
    """同形孪生判据（2026-10-13 老板裁甲：配对主腿按**类名**，不按列集）。

    原载体＝`hzf_daily_corrections`／`hzf_daily_manual_amounts`（列集全同）。两表已随 hzf 域
    2026-10-21 整域退役，现册不存在天然同形集合对 ⇒ 本用例改以**合成孪生**复现同一退化面：
    给一枚活集合复制一枚列集全同、类名不同的影子类，钉两条——
      ① 影子类不得把正类判成「配对歧义」「陈旧残留」或「防伪绿点名」（类名配对优先命中）；
      ② 正类删一列必须被点名拦下，且不连坐影子类（配对改类名后漏报面不扩大）。
    """
    parsed = parse_schema_ts()
    canon = load_canon().data.collections

    def paired(name):
        """集合 → 按类名且列集一致命中的 schema.ts 类名；落空返回 None。"""
        want = frozenset(canon_property_set(name))
        return next((c for c in candidate_classes(name)
                     if c in parsed and frozenset(parsed[c]["columns"]) == want), None)

    # 选一枚「列集够厚、且按类名已命中」的活集合当载体
    host = next(n for n in sorted(canon)
                if paired(n) and len(parsed[paired(n)]["columns"]) > 6)
    cls = paired(host)
    shadow = cls + "Twin"
    assert shadow not in parsed and shadow not in {c for n in load_canon().data.collections
                                                   for c in candidate_classes(n)}, \
        "影子类名与活树撞名，本用例失去合成意义：%s" % shadow

    twin = {**parsed, shadow: {"columns": list(parsed[cls]["columns"]),
                               "decls": dict(parsed[cls]["decls"])}}
    bad = check_schema_ts(parsed=twin)
    assert not bad, "同形影子类把对账判红了（类名配对未优先）：%s" % (bad,)

    dropped = next(c for c in parsed[cls]["columns"] if c != "id")
    tampered = dict(twin)
    tampered[cls] = {"columns": [c for c in twin[cls]["columns"] if c != dropped],
                     "decls": {k: v for k, v in twin[cls]["decls"].items() if k != dropped}}
    bad = check_schema_ts(parsed=tampered)
    assert any(cls + "Schema" in b for b in bad), \
        "同形孪生下正类删一列未被拦下——守卫漏报：%s" % (bad,)
    assert not any(shadow in b for b in bad), "删列误连坐了同形影子类：%s" % (bad,)


def test_schema_ts_covers_every_canon_collection():
    """覆盖率下限：canon 集合数必须 ≤ schema.ts 类数，且解析出的类数不得骤降。

    防「解析器退化 → 两边都空 → 恒绿」的空壳守卫（原同族守卫 test_canon_db_schema_guard.py 已于 2026-09-20 F3·D3-6 退役）。
    """
    parsed = parse_schema_ts()
    canon = load_canon().data.collections
    assert len(parsed) >= len(canon), (
        "schema.ts 类数 %d < canon 集合数 %d —— 解析器或文件本身不完整" % (len(parsed), len(canon)))
    #  删关注（follow）域（乙案）：67→**66**（`EntityFollowSchema` 类随 entity_follows
    #   集合摘除；65 集合 + locks。⚠️ 本件是 Lucid 生成物、`canon_orchestrator --all` 不覆盖，
    #   按前九批同一手＝**手摘该 class 块**（禁跑 `migration:run`：dev 库 app 迁移历史与仓库不同源）；
    #   `user_prefs` 类保留＝主题偏好是乙案的保留面）。
    #   本批由 `migration:run`（app_dev 隔离库）重出 schema.ts，非手摘；贴真值下压。
    assert len(parsed) >= 30, "schema.ts 解析出的类数骤降至 %d，疑似解析器退化" % len(parsed)


# ======================================================================
# 守卫的守卫（防空壳，铁律）
# ======================================================================

def _negative_sample():
    """负控样本：现选一个「含必填非 id 列 + datetime 列」的 canon 集合 → (集合名, 类名)。

    2026-10-23 报表域删除：原样本 `report_cache` 随域消失（当年被选作样本只是因为它同时带
    必填列、datetime 列和 `expiring_30d` 这种数字边界列）。负控本身只要求「有一列必填非 id 列
    可注入可空性/缺列、有一列 datetime 可注入装饰器」，故改为按条件现选——canon 是唯一事实源，
    样本随 canon 自动对齐，不再被后续域删除牵连。选不到即抛红，不留「样本缺 ⇒ 静默跳过」的退路。
    """
    parsed = parse_schema_ts()
    for name, coll in load_canon().data.collections.items():
        fields = coll.fields
        has_req = any(resolve_nullable(f) is False and f.name != "id" for f in fields)
        has_dt = any(f.type.rstrip("?") == "datetime" for f in fields)
        if not (has_req and has_dt):
            continue
        want = frozenset(canon_property_set(name))
        for cls in candidate_classes(name):
            if cls in parsed and frozenset(parsed[cls]["columns"]) == want:
                return name, cls
    raise AssertionError(
        "canon 中找不到可用负控样本（需同时具备必填非 id 列与 datetime 列，且 schema.ts 已对上）"
    )


def test_guard_parsers_not_empty():
    """守卫的守卫①：解析器必须真的解出内容——解不出就是空壳守卫（永远绿）。"""
    parsed = parse_schema_ts()
    assert parsed, "schema.ts 解析出 0 个类 —— 守卫是空壳"
    empty = [c for c, i in parsed.items() if not i["columns"]]
    assert not empty, "以下类解析出 0 个 $columns —— 守卫是空壳：%s" % empty
    empty_decl = [c for c, i in parsed.items() if not i["decls"]]
    assert not empty_decl, "以下类解析出 0 个 declare —— 守卫是空壳：%s" % empty_decl
    assert canon_property_set(_negative_sample()[0]), "canon 侧解析出空集合 —— 守卫是空壳"


def test_lucid_property_name_matches_lucid_known_samples():
    """守卫的守卫②：命名策略移植必须复现 Lucid 真实取值（含数字边界）。

    真源见 gen_db_schema.lucid_property_name docstring。`expiring_30d → expiring30D`
    是本移植最容易写错的一条（朴素 camelize 会给 expiring30d），故单列。
    """
    samples = {
        "expiring_30d": "expiring30D",
        "expiring_7d": "expiring7D",
        "expiring_90d": "expiring90D",
        "team_id": "teamId",
        "created_at": "createdAt",
        "generated_at": "generatedAt",
        "per_category": "perCategory",
        "uuid": "uuid",
        "id": "id",
    }
    for src, want in samples.items():
        got = gen.lucid_property_name(src)
        assert got == want, "lucid_property_name(%r) = %r，期望 %r" % (src, got, want)
    # 点号先经 col_name 压平（canon 允许 `a.b` 形态字段名）
    assert gen.lucid_property_name(gen.col_name("from.to_shift_id")) == "fromToShiftId"


def test_guard_catches_missing_column():
    """守卫的守卫③：canon 多一列而 schema.ts 未跟上 → 必须拦截（陈旧主场景）。"""
    name, cls = _negative_sample()
    req = next(f for f in load_canon().data.collections[name].fields
               if resolve_nullable(f) is False and f.name != "id")
    prop = gen.lucid_property_name(gen.col_name(req.name))
    parsed = parse_schema_ts()
    tampered = dict(parsed)
    tampered[cls] = {"columns": [c for c in parsed[cls]["columns"] if c != prop],
                     "decls": {k: v for k, v in parsed[cls]["decls"].items() if k != prop}}
    bad = check_schema_ts(parsed=tampered)
    # 删一列 ⇒ 列集不再一致，配对必然落到「找不到同形类」分支（判据仍红，只是措辞不同）
    assert any(name in b for b in bad), "schema.ts 缺列未被拦下 —— 守卫漏报：%s" % (bad,)


def test_guard_catches_missing_column_on_real_text():
    """守卫的守卫③b：**真实文本级**负例——直接删掉 schema.ts 里的一行列声明再解析。

    与③的区别：③ 注入的是解析结果（dict），本用例篡改的是**真实文件文本**并走真实解析器，
    证明「解析 → 对账」整条链在真实形态上真的会红（避免解析器与注入格式不匹配导致假绿）。
    """
    name, cls = _negative_sample()
    req = next(f for f in load_canon().data.collections[name].fields
               if resolve_nullable(f) is False and f.name != "id")
    prop = gen.lucid_property_name(gen.col_name(req.name))
    src = read_text(SCHEMA_TS)
    # 只在**该类块内**找声明行：`teamId`／`createdAt` 这类属性在几十个类里都有，
    # 全局取首个命中会删到别的类上去（断言指向错类，假红假绿都可能）。
    block = re.search(r"export class %s(?:Schema)? extends BaseModel \{.*?\n\}" % re.escape(cls),
                      src, re.S)
    assert block, "schema.ts 中未找到 %s 的类块（用例前提失效）" % cls
    hit = re.search(r"^\s*@column[^\n]*\n\s*declare %s: [^\n]*\n" % re.escape(prop),
                    block.group(0), re.M)
    assert hit, "类块 %s 中未找到 %s 的真实声明行（用例前提失效）" % (cls, prop)
    start = block.start() + hit.start()
    tampered_text = src[:start] + src[block.start() + hit.end():]
    bad = check_schema_ts(parsed=parse_schema_ts(tampered_text))
    assert any(name in b for b in bad), "真实文本删列后守卫未红 —— 守卫漏报：%s" % (bad,)


def test_guard_catches_orphan_class():
    """守卫的守卫④：schema.ts 残留一个 canon 已无的类 → 必须拦截（残留主场景）。"""
    parsed = parse_schema_ts()
    tampered = dict(parsed)
    tampered["GhostLegacy"] = {"columns": ["alpha", "beta", "id"],
                               "decls": {"alpha": ("plain", False), "beta": ("plain", True)}}
    bad = check_schema_ts(parsed=tampered)
    assert any("GhostLegacy" in b for b in bad), "孤儿类未被拦下 —— 守卫漏报：%s" % (bad,)


def test_guard_catches_nullability_and_decorator_drift():
    """守卫的守卫⑤：可空性与装饰器两条判据各自真的会红（防空壳）。

    目标字段从 canon 现算（不写死名字），否则 canon 一改该用例会静默变成空转。
    """
    parsed = parse_schema_ts()
    name, cls = _negative_sample()
    fields = load_canon().data.collections[name].fields
    req = next(f for f in fields if resolve_nullable(f) is False and f.name != "id")
    dt = next(f for f in fields if f.type.rstrip("?") == "datetime")

    t1 = dict(parsed)
    d1 = dict(parsed[cls]["decls"])
    d1[gen.lucid_property_name(req.name)] = ("plain", True)  # 必填列被声明成可空
    t1[cls] = {"columns": parsed[cls]["columns"], "decls": d1}
    assert any("可空性不一致" in b for b in check_schema_ts(parsed=t1)), \
        "可空性判据是空壳（注入字段 %s）" % req.name

    t2 = dict(parsed)
    d2 = dict(parsed[cls]["decls"])
    d2[gen.lucid_property_name(dt.name)] = ("plain", d2[gen.lucid_property_name(dt.name)][1])
    t2[cls] = {"columns": parsed[cls]["columns"], "decls": d2}
    assert any("装饰器不一致" in b for b in check_schema_ts(parsed=t2)), \
        "装饰器判据是空壳（注入字段 %s）" % dt.name


def test_framework_exemption_is_derived_from_generator():
    """守卫的守卫⑥：框架表豁免必须由 BUNDLE_EXTRA_TABLES 现算，不得硬编码成空集。

    若豁免被改成空集（或生成器改了清单名），locks 会立刻变成「孤儿类」被误报——
    本用例把「豁免真的生效」钉住。
    """
    fw = framework_column_sets()
    assert fw, "框架表豁免集为空 —— 豁免未从 BUNDLE_EXTRA_TABLES 派生（或清单被清空）"
    assert frozenset({"key", "owner", "expiration"}) in fw, (
        "BUNDLE_EXTRA_TABLES 里的 locks 列集未被派生出（现值：%s）" % [sorted(k) for k in fw])
    parsed = parse_schema_ts()
    assert "Lock" in parsed, "schema.ts 中未找到框架表对应的 LockSchema —— 豁免无对象"
    assert frozenset(parsed["Lock"]["columns"]) in fw, "LockSchema 列集与派生的框架表列集不符"


@pytest.mark.parametrize("canon_type,want", [
    ("datetime", "dateTime"), ("datetime?", "dateTime"),
    ("date", "date"), ("string", "plain"), ("string?", "plain"),
    ("decimal(12,2)", "plain"), ("object[]", "plain"), ("bool", "plain"),
])
def test_expected_decorator_mapping(canon_type, want):
    """守卫的守卫⑦：canon 类型 → 装饰器映射表（表驱动，防手改判据时静默放宽）。"""
    assert expected_decorator(canon_type) == want
