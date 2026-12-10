#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""`tools/check_dev_db_baseline.py` 的守卫：基线闸门自身的判据必须能抓到分叉。

全文件不连库——只用合成探针跑纯函数，故可在任何环境（含无 MySQL 的 CI）当门禁跑。
真库那一次只读探测由 `scripts/bootstrap-dev.sh` 的 ②c 段负责。判到「本盘迁移落后活库」时
②c 会自动补一轮 `migration:run`（第十九批·甲），放行判据单源 = 本闸的 `automigrate_decision`；
该口径由文件末两段钉住：纯函数判据 ＋ 把 `bootstrap-dev.sh` 的函数体真跑一遍的门禁路径自证。
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys

import pytest

from _arch_util import ROOT, posix_path, resolve_bash

# 本 PATH 里裸 `bash` 会命中 WSL 桩（内核 Linux、只认 /mnt/e 不认 posix_path 的 /e 形），
# 与 MSYS 夹具互斥；按同仓在册范式（test_deploy_concurrency_lock 等）现查真 MSYS/Git Bash。
# 非 Windows 下 resolve_bash() 恒为 "bash"，语义逐字不变。
BASH = resolve_bash()

sys.path.insert(0, os.path.join(ROOT, "tools"))

import check_dev_db_baseline as tool_mod  # noqa: E402  缓存开关的 monkeypatch 落点
from check_dev_db_baseline import (  # noqa: E402
    APPROVAL_FLOW_TYPES,
    COLLECTIONS_FILE,
    ENUMS_FILE,
    ENUM_SCALAR_TYPES,
    ENUM_VALUE_EXEMPTIONS,
    GAP_KEYS,
    INFRA_TABLES,
    MEMBER_REMOVED_MIN,
    MEMBER_ROLES,
    ROLE_NAMES,
    RETIRED_COLUMNS,
    ROW_BASELINE,
    automigrate_decision,
    canon_collections,
    canon_enum_fields,
    check_column_shape,
    check_contract_shape,
    check_enum_values,
    check_retired_columns,
    check_role_names,
    check_row_baseline,
    check_table_inventory,
    evaluate,
    render,
    verdict_ok,
)

CANON_TEXT = open(COLLECTIONS_FILE, encoding="utf-8").read()
ENUMS_TEXT = open(ENUMS_FILE, encoding="utf-8").read()
CANON_COLS = canon_collections(CANON_TEXT)
# 判据 ④ 的参照面：canon 声明的标量枚举列 → 允许值
ENUM_DECLARED, ENUM_UNRESOLVABLE = canon_enum_fields(CANON_TEXT, ENUMS_TEXT)


def _green_probe():
    """构造一份「完全达标」的合成探针——它同时自证 canon 集合清单可解析、拍平规则成立。"""
    return {
        "database": "app",
        "tables": set(CANON_COLS) | set(INFRA_TABLES),
        "columns": {t: set(c) for t, c in CANON_COLS.items()},
        "counts": dict(ROW_BASELINE),
        "member_removed": MEMBER_REMOVED_MIN,
        "roles": sorted(ROLE_NAMES.items()),
        "flow_types": set(APPROVAL_FLOW_TYPES),
        "member_roles": set(MEMBER_ROLES),
        "enum_values": {
            k: set(v) for k, v in ENUM_DECLARED.items() if k not in ENUM_VALUE_EXEMPTIONS
        },
    }


# ─── 契约完整性（不连库） ──────────────────────────────────────────────────


def test_contract_is_self_consistent():
    assert check_contract_shape(
        {
            "member_removed_min": MEMBER_REMOVED_MIN,
            "infra_tables": INFRA_TABLES,
            "enum_value_exemptions": ENUM_VALUE_EXEMPTIONS,
            "retired_columns": RETIRED_COLUMNS,
            "role_names": ROLE_NAMES,
        }
    ) == []


def test_contract_catches_reasonless_exception():
    """例外台账丢理由即红——裸表名混进台账 = 把闸门改成橡皮章。"""
    bad = check_contract_shape(
        {
            "member_removed_min": MEMBER_REMOVED_MIN,
            "infra_tables": {"some_table": "  "},
            "role_names": ROLE_NAMES,
        }
    )
    assert bad, "无理由的例外条目必须被判红"
    assert "some_table" in bad[0]


def test_contract_catches_reasonless_enum_exception():
    """判据 ④ 的例外台账同一条纪律：裸列名进台账即把值域闸门改成橡皮章。"""
    bad = check_contract_shape(
        {
            "member_removed_min": MEMBER_REMOVED_MIN,
            "infra_tables": INFRA_TABLES,
            "enum_value_exemptions": {"items.status": "   "},
            "role_names": ROLE_NAMES,
        }
    )
    assert any("items.status" in g for g in bad), bad


def test_contract_catches_reasonless_retired_roster():
    """判据 ⑤ 的名册同一条纪律：裸列名进名册＝把复活闸门改成橡皮章；`表.列` 形态也是硬要求。"""
    bad = check_contract_shape(
        {
            "member_removed_min": MEMBER_REMOVED_MIN,
            "infra_tables": INFRA_TABLES,
            "retired_columns": {"task_instances.follower_ids": "   ", "orphan_col": "有理由但没写表名"},
            "role_names": ROLE_NAMES,
        }
    )
    assert any("task_instances.follower_ids" in g for g in bad), bad
    assert any("orphan_col" in g for g in bad), bad


def test_row_baseline_tables_are_declared_in_canon():
    """行数基线里的表必须都在 canon 集合清单里，否则本闸在钉一张 canon 不认的表。"""
    assert CANON_COLS, "canon 集合清单解析为空 = 判据 ②③ 失去参照"
    undeclared = sorted(set(ROW_BASELINE) - set(CANON_COLS))
    assert not undeclared, "ROW_BASELINE 引用了 canon 未声明的表：%s" % undeclared


# ─── 判据 ①：播种行数 ─────────────────────────────────────────────────────


def test_row_baseline_catches_shrunken_seeding():
    """半量播种形态：租户行清零＋成员行缩水，两张表都得点名。"""
    counts = dict(ROW_BASELINE)
    counts["teams"] = 0
    counts["members"] = 2
    gaps = check_row_baseline(counts, ROW_BASELINE, MEMBER_REMOVED_MIN, MEMBER_REMOVED_MIN)
    assert any("teams" in g for g in gaps)
    assert any("members" in g for g in gaps)


def test_row_baseline_catches_missing_table():
    gaps = check_row_baseline({}, ROW_BASELINE, MEMBER_REMOVED_MIN, MEMBER_REMOVED_MIN)
    assert len(gaps) == len(ROW_BASELINE), "表整个不在库里时逐表都要报，不能只报第一条"


def test_removed_zero_is_a_gap_on_its_own():
    """removed=0 是「半量播种没收尾」最快的签名，必须独立于行数报出来。"""
    gaps = check_row_baseline(dict(ROW_BASELINE), ROW_BASELINE, 0, MEMBER_REMOVED_MIN)
    assert any("removed" in g for g in gaps), gaps


def test_role_names_catches_rename_and_extra():
    #  收尾 Q1 乙：ROLE_NAMES 收窄为 owner 单档（{1: 老板}），故探针改用现存唯一 id=1：
    # 改名、多出未登记、缺登记三类各造一枚，证明判据三条腿都还能出声。
    renamed = [(rid, "前台" if rid == 1 else name) for rid, name in sorted(ROLE_NAMES.items())]
    assert any("id=1" in g for g in check_role_names(renamed, ROLE_NAMES)), \
        "改名探针失效：改名后应点名 id=1"
    assert any("多出未登记" in g for g in check_role_names(renamed + [(9, "外部")], ROLE_NAMES)), \
        "多出探针失效：未登记角色应被判「多出未登记」"
    # 缺登记：库里空表 ⇒ 应点名缺 id=1
    assert any("缺 id=1" in g for g in check_role_names([], ROLE_NAMES)), \
        "缺登记探针失效：roles 空表应点名缺 id=1"


# ─── 判据 ②③：表清单与列形状 ──────────────────────────────────────────────


def test_table_inventory_catches_unregistered_new_table():
    """库里冒出一张 canon 没登记、台账也没有的表 = 对端刷库不推码的签名。"""
    missing, unregistered = check_table_inventory({"teams"}, {"teams", "purposes"}, INFRA_TABLES)
    assert missing == []
    assert unregistered == ["purposes"]


def test_table_inventory_allows_infra_exception():
    _, unregistered = check_table_inventory({"teams"}, set({"teams"}) | set(INFRA_TABLES), INFRA_TABLES)
    assert unregistered == []


def test_table_inventory_reports_missing_canon_table():
    missing, _ = check_table_inventory({"categories", "teams"}, {"teams"}, INFRA_TABLES)
    assert missing == ["categories"]


def test_column_shape_catches_dropped_business_column():
    """2026-09-26 那次的形态：表都在、列没了——表清单一致 ≠ 列形状一致。"""
    assert check_column_shape({"items": {"name", "purpose_id"}}, {"items": {"name"}}) == ["items.purpose_id"]


def test_column_shape_catches_dropped_audit_column():
    """审计列不设豁免：某表的 `created_at` 被刷掉同样是分叉（读侧排序/软删谓词依赖它）。"""
    assert check_column_shape(
        {"items": {"name", "created_at", "updated_at"}}, {"items": {"name", "updated_at"}}
    ) == ["items.created_at"]


def test_column_shape_ignores_columns_the_db_has_extra():
    """库里多出的列不判——判方向只有 canon → 库 的缺失，否则框架列噪声淹没真分叉。"""
    assert check_column_shape({"items": {"name"}}, {"items": {"name", "legacy_col"}}) == []


# ─── 判据 ④：枚举列值域 ───────────────────────────────────────────────────


def test_canon_enum_fields_reaches_every_scalar_enum_column():
    """参照面必须真的非空，且 canon 里每条 enum 引用都能解析——否则判据 ④ 是个空闸。

    `array` / `string[]` / `number[]` 字段存的是 JSON 列表，按 `ENUM_SCALAR_TYPES` 排除
    （现查 canon：80 枚带 `enum:` 的字段里 4 枚是数组型）。下限取 70 而非精确值：canon 会
    继续登记新枚举列，钉死精确数只会让每次正常登记都来撞一次红。
    """
    assert not ENUM_UNRESOLVABLE, "字段引了 data.enums.yaml 里不存在的枚举：%s" % ENUM_UNRESOLVABLE
    # 〔 平台化删 follow 域（乙案）〕70→**69**＝`entity_follows.entity_type`
    #   （`enum: module_type`）随集合整域摘除；参照面仍 69 枚非空，判据强度不变（下限防的是
    #   参照面塌成空集＝④ 号闸变空壳，不是钉死条数）。⚠️ `module_type` 枚举本体仍在
    #   `data.enums.yaml`＝保留域（评论/进度/审批等仍在用），本批只少一个消费列。
    assert len(ENUM_DECLARED) >= 30, "判据 ④ 的参照面塌了（只解析出 %d 枚枚举列）" % len(ENUM_DECLARED)
    for key, values in ENUM_DECLARED.items():
        assert values, "%s 的枚举值域为空，判据 ④ 会把它判成「任何值都越界」" % key
    assert set(ENUM_SCALAR_TYPES) == {"string", "string?", "integer"}


def test_enum_values_catches_unregistered_status():
    """2026-10-01 首跑真形：库里出现 canon 没登记的状态值（列是 string，MySQL 不拦）。"""
    gaps = check_enum_values(
        {"task_instances.status": {"pending", "submitted", "closed"}},
        {"task_instances.status": {"pending", "published"}},
        {},
        [],
    )
    assert gaps == ["task_instances.status 值域越界 'published'（canon 枚举未登记该值）"], gaps


def test_enum_values_ignore_values_the_db_has_not_produced():
    """canon 登记了而库里没出现的值不判——那是覆盖缺口，不是分叉。"""
    assert check_enum_values({"x.c": {"a", "b"}}, {"x.c": {"a"}}, {}, []) == []


def test_enum_values_honor_reasoned_exception():
    _, exemptions = set(), {"roles.id": "符号名值域与数值 id 不同帧，数值面由判据 ①b 承担"}
    assert check_enum_values({"roles.id": {"role_builtin_owner"}}, {"roles.id": {"1", "2"}}, exemptions, []) == []


def test_enum_values_report_dangling_enum_reference():
    """canon 内部断链（字段引了不存在的枚举）不能静默跳过——跳过＝该列不再被任何判据看。"""
    gaps = check_enum_values({}, {}, [], ["items.kind（枚举 nope 在 data.enums.yaml 未登记）"])
    assert len(gaps) == 1 and "items.kind" in gaps[0]




def test_retired_roster_is_non_empty_and_disjoint_from_canon():
    """名册非空（否则 ⑤ 是空闸）且与 canon 声明面**互斥**——同一列既被 ③ 要求存在、又被 ⑤
    要求缺席，本闸在该列上就永远无解；canon 若把退役列重新登记回来，红必须先在这里爆。"""
    assert RETIRED_COLUMNS, "判据 ⑤ 的名册为空＝退役列复活无人判"
    canon_pairs = {"%s.%s" % (t, c) for t, cols in CANON_COLS.items() for c in cols}
    collide = sorted(set(RETIRED_COLUMNS) & canon_pairs)
    assert not collide, "canon 与退役名册同时登记了同一列：%s" % collide


def test_retired_roster_tables_exist_in_canon_inventory():
    """名册点名的表必须仍在 canon 集合清单里：整表已被删除时该走判据 ②，
    留一条指向不存在之表的退役列记录只会让人去修一个不存在的分叉。"""
    absent = sorted(k.split(".", 1)[0] for k in RETIRED_COLUMNS if k.split(".", 1)[0] not in CANON_COLS)
    assert not absent, "退役名册引用了 canon 不存在的表：%s" % absent


def test_retired_columns_catches_resurrection():
    """2026-10-03 首跑真形：192 号删掉的镜像列又躺在库里（判据 ③ 只判缺失方向，看不见它）。"""
    assert check_retired_columns(
        {"task_instances": {"id", "assignee_ids", "follower_ids"}}, RETIRED_COLUMNS
    ) == ["task_instances.follower_ids"]


def test_retired_columns_pass_when_column_is_gone():
    assert check_retired_columns({"task_instances": {"id", "assignee_ids"}}, RETIRED_COLUMNS) == []


def test_retired_columns_skip_tables_the_db_does_not_have():
    """整表缺席由判据 ② 报，此处不重复计数（否则一次分叉出两条红，收敛结论会误判成两条债）。"""
    assert check_retired_columns({"items": {"name"}}, RETIRED_COLUMNS) == []


# ─── 端到端：合成探针绿 → 逐条注入分叉必红 ────────────────────────────────


def test_synthetic_green_probe_passes():
    v = evaluate(_green_probe(), CANON_TEXT, ENUMS_TEXT)
    assert verdict_ok(v), render(v)
    assert "达标" in render(v)


@pytest.mark.parametrize(
    "mutate,expect_key",
    [
        (lambda p: p["counts"].__setitem__("users", 1), "row_gaps"),
        (lambda p: p.__setitem__("member_removed", 0), "row_gaps"),
        (lambda p: p["tables"].discard("teams"), "missing_tables"),
        (lambda p: p["tables"].add("mystery_table"), "unregistered_tables"),
        (lambda p: p["columns"]["teams"].discard("logo_url"), "column_gaps"),
        (lambda p: p["columns"]["task_instances"].add("follower_ids"), "retired_column_gaps"),
        (lambda p: p["enum_values"]["task_instances.status"].add("archived"), "enum_value_gaps"),
        (lambda p: p.__setitem__("roles", [(1, "老板"), (2, "店长"), (3, "前台")]), "role_gaps"),
        (lambda p: p["flow_types"].add("leave"), "flow_gaps"),
        (lambda p: p["member_roles"].discard("staff"), "member_role_gaps"),
    ],
)
def test_each_divergence_shape_is_caught(mutate, expect_key):
    """闸门的守卫：十种分叉形态逐个注入，任一条漏判即本闸形同不存在。"""
    probe = _green_probe()
    mutate(probe)
    v = evaluate(probe, CANON_TEXT, ENUMS_TEXT)
    assert not verdict_ok(v), "%s 注入后仍判绿" % expect_key
    assert v[expect_key], "红在了别的判据上（%s 未命中）：%s" % (expect_key, render(v))


def test_render_lists_every_gap_not_just_first():
    probe = _green_probe()
    probe["counts"]["teams"] = 0
    probe["counts"]["members"] = 1
    v = evaluate(probe, CANON_TEXT, ENUMS_TEXT)
    out = render(v)
    assert out.count("播种行数") == 2, out


def test_yaml_loader_and_cache_are_transparent(monkeypatch):
    """两处纯性能改动的透明性自证（第五效率批 2026-10-11）：换加载器＋加缓存都不许动判据。

    ① 加载器等价：`CSafeLoader`（libyaml）与 `SafeLoader`（纯 Python）对同一份 canon 源必须
      解析出**深度相等**的对象——本闸判据直接吃解析结果，形态差一个键就是分叉误报。
    ② 缓存开／关同结论：`_YAML_CACHE_ENABLED` 关掉后 `evaluate` 必须给出逐字段相同的判决。
    ③ 缓存按**内容**寻址：canon 文本改一个字节即换 key，不许「第一次解析过就永远吃旧的」
      ——那是台账 §2.3 点名的恒绿假守卫形态（本闸若吃旧解析，改了 canon 不重跑也照样判绿）。
    """
    import yaml

    doc_py = yaml.safe_load(CANON_TEXT)
    loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
    doc_c = yaml.load(CANON_TEXT, Loader=loader)
    assert doc_py == doc_c, "两种加载器解析不等值——换加载器的前提不成立（本闸退回纯 Python 加载器）"

    probe = _green_probe()
    probe["counts"]["users"] = 1
    with_cache = evaluate(probe, CANON_TEXT, ENUMS_TEXT)
    monkeypatch.setattr(tool_mod, "_YAML_CACHE_ENABLED", False)
    without_cache = evaluate(probe, CANON_TEXT, ENUMS_TEXT)
    monkeypatch.setattr(tool_mod, "_YAML_CACHE_ENABLED", True)
    assert with_cache == without_cache, "开／关缓存判决不同：缓存污染了判据"

    changed = CANON_TEXT.replace("teams:", "teams_probe:", 1)
    assert changed != CANON_TEXT, "夹具替换未命中（canon 顶层 `teams:` 改名失败），本条反证形同空转"
    assert "teams_probe" in canon_collections(changed), "改写后的 canon 未被重新解析＝缓存按路径而非内容寻址"


# ─── 接线：bootstrap ②c 与 seeder 守卫都挂在同一单源上 ────────────────────

BOOTSTRAP = os.path.join(ROOT, "scripts", "bootstrap-dev.sh")
SEEDER_TEST = os.path.join(ROOT, "tests", "test_seeder_quality.py")


def _probe_function_body(text: str) -> str:
    m = re.search(r"^_probe_dev_db_baseline\(\) \{(.*?)^\}", text, re.S | re.M)
    assert m, "bootstrap-dev.sh 里找不到 _probe_dev_db_baseline()"
    return m.group(1)


def _executable(body: str) -> str:
    """剥掉 `echo` / `printf` 的文案串，只留真会执行的语句。

    提示文案里必然要写「人工确认后再动手走 npm run seed」，把它算成写库动作是自伤；
    真正要钉的是函数体内**有没有**调用这些命令。
    """
    return re.sub(r'(echo|printf)[^"]*"[^"]*"', r"\1", body)


def test_bootstrap_wires_the_baseline_probe_read_only():
    body = _executable(_probe_function_body(open(BOOTSTRAP, encoding="utf-8").read()))
    assert "tools/check_dev_db_baseline.py" in body
    # 只报不修：探针函数体内不得出现任何写库动作
    for forbidden in ("migration:fresh", "db:wipe", "npm run seed", "DROP ", "DELETE FROM"):
        assert forbidden not in body, "②c 里出现写库动作 %r，违反「告警不修」口径" % forbidden


def test_bootstrap_exits_zero_whatever_the_verdict_is():
    """分叉不能改退出码——否则 `--check` 从体检变成拦路，且会把他人现场判成本脚的错。"""
    body = _probe_function_body(open(BOOTSTRAP, encoding="utf-8").read())
    assert 'case "$_rc" in' in body
    assert body.rstrip().endswith("return 0")


def test_seeder_quality_takes_baseline_from_single_source():
    src = open(SEEDER_TEST, encoding="utf-8").read()
    assert "from check_dev_db_baseline import" in src
    for dup in ('"teams": 5', '"shift_templates": 6', '"swap"}'):
        assert dup not in src, "基线期望值在守卫里又手写了一份（%s）" % dup


# ─── 甲·放行判据：只有「纯落后」这一种分叉方向允许 bootstrap 动库 ────────────

def _verdict(mutate=None):
    """从「完全达标」探针出发按需注一处缺口，返回 `evaluate()` 的结构化结论。

    一律走真判据函数造 verdict，不手搓 dict——手搓的键形状与 ②c 段真实消费的形状会漂。
    """
    probe = _green_probe()
    if mutate is not None:
        mutate(probe)
    return evaluate(probe, CANON_TEXT, ENUMS_TEXT)


def test_automigrate_verdict_is_json_serializable():
    """②c 段经 `--json` → stdin 两趟吃结论：结论里若残留 set，`--json` 当场 TypeError。"""
    for mutate in (None, lambda p: p["tables"].discard("teams"),
                   lambda p: p["columns"]["teams"].discard("logo_url"),
                   lambda p: p["tables"].add("mystery_table")):
        v = _verdict(mutate)
        assert json.loads(json.dumps(v, ensure_ascii=False))["database"] == "app"


def test_automigrate_blocks_a_db_that_is_not_behind():
    allow, why = automigrate_decision(_verdict())
    assert not allow, why
    assert "无事可做" in why


def test_automigrate_allows_a_missing_table():
    allow, why = automigrate_decision(_verdict(lambda p: p["tables"].discard("teams")))
    assert allow, why
    assert "纯落后形态" in why


def test_automigrate_allows_a_missing_column():
    allow, _ = automigrate_decision(
        _verdict(lambda p: p["columns"]["teams"].discard("logo_url"))
    )
    assert allow


@pytest.mark.parametrize(
    "mutate,expect_in_reason",
    [
        (
            lambda p: (p["tables"].discard("teams"), p["tables"].add("mystery_table")),
            "未推送分支",
        ),
        (
            lambda p: (p["tables"].discard("teams"),
                       p["columns"]["task_instances"].add("follower_ids")),
            "逐字授权",
        ),
    ],
)
def test_automigrate_blocks_mixed_shapes_even_with_lag(mutate, expect_in_reason):
    """库里另有痕迹（未登记表／退役列复活）时，缺口方向不再是「纯落后」，本盘迁移一律不放行。"""
    allow, why = automigrate_decision(_verdict(mutate))
    assert not allow, "混形态被放行＝把两套迁移叠进同一台共享库"
    assert expect_in_reason in why, why


@pytest.mark.parametrize(
    "mutate",
    [
        lambda p: p["counts"].__setitem__("users", 1),
        lambda p: p.__setitem__("member_removed", 0),
        lambda p: p["enum_values"]["task_instances.status"].add("archived"),
        lambda p: p.__setitem__("roles", [(1, "老板"), (2, "店长"), (3, "店员")]),
        lambda p: p["flow_types"].discard("stock"),
        lambda p: p["member_roles"].discard("staff"),
    ],
)
def test_automigrate_blocks_gaps_a_migration_cannot_fix(mutate):
    """播种／枚举／角色／流程类型／成员角色缺口＝`migration:run` 修不了，放行只会白跑一轮写库。"""
    v = _verdict(mutate)
    assert not v["missing_tables"] and not v["column_gaps"], "夹具串味：这组只该出非结构缺口"
    allow, why = automigrate_decision(v)
    assert not allow, why
    assert "无事可做" in why


def test_automigrate_requires_the_full_gap_namespace():
    """放行面按 GAP_KEYS 逐键取数：verdict 少任一键即 KeyError 报错，不许静默当「无缺口」。"""
    v = _verdict(lambda p: p["tables"].discard("teams"))
    assert automigrate_decision(v)[0]
    for key in GAP_KEYS:
        partial = {k: x for k, x in v.items() if k != key}
        with pytest.raises(KeyError):
            automigrate_decision(partial)


TOOL = os.path.join(ROOT, "tools", "check_dev_db_baseline.py")


def _decision_cli(stdin_text: str):
    return subprocess.run(
        [sys.executable, TOOL, "--automigrate-decision"],
        input=stdin_text,
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_decision_cli_answers_from_the_json_verdict():
    out = _decision_cli(json.dumps(_verdict(lambda p: p["tables"].discard("teams")),
                                   ensure_ascii=False))
    assert out.returncode == 0, out.stderr
    assert out.stdout.startswith("YES "), out.stdout


def test_decision_cli_fails_closed_and_never_connects():
    """stdin 不可解析／缺键 → 退出码 2 且 stdout 空（②c 段按「未放行」处置，不猜）。"""
    for bad in ("not json at all", "{}"):
        out = _decision_cli(bad)
        assert out.returncode == 2, (bad, out.stdout, out.stderr)
        assert out.stdout == "", (bad, out.stdout)
        assert "按不修处置" in out.stderr, (bad, out.stderr)


def test_decision_cli_branch_touches_no_database():
    """「判能不能修」这件事本身不许再依赖一次探测——放行分支必须早于连库段。"""
    import inspect

    src = inspect.getsource(tool_mod.main)
    branch = src[src.index("if ns.automigrate_decision:"):src.index("if ns.show_contract:")]
    for forbidden in ("probe_live_db", "create_connection", "ENV_FILE"):
        assert forbidden not in branch, "放行分支里出现连库动作 %r" % forbidden


# ─── 甲·接线：把 bootstrap-dev.sh 的函数体真跑一遍，逐条门禁路径验明 ─────────

def _function_body(text: str, name: str) -> str:
    m = re.search(r"^%s\(\) \{(.*?)^\}" % re.escape(name), text, re.S | re.M)
    assert m, "bootstrap-dev.sh 里找不到 %s()" % name
    return m.group(1)


def _function(text: str, name: str) -> str:
    """整枚函数（含签名与收尾 `}`），可直接拼进临时脚本执行。"""
    return "%s() {%s}\n" % (name, _function_body(text, name))


def _automigrate_body(text: str) -> str:
    return _function(text, "_dev_migrate_automigrate")


def _lock_block(text: str) -> str:
    """本盘迁移锁段＝三枚 `_dev_migrate_lock_*` ＋两枚超时常数，到 `_dev_migrate_automigrate` 前止。"""
    m = re.search(r"^_DEV_MIGRATE_LOCK_STALE_S=.*?(?=^_dev_migrate_automigrate)", text, re.S | re.M)
    assert m, "bootstrap-dev.sh 里找不到本盘迁移锁段"
    return m.group(0)


def _env_reader_block(text: str) -> str:
    """`_env_get` ＋ `_is_local_db_host` ＋三条单行常量，供独立跑锁段／补齐段时复用真定义。"""
    keys = "\n".join(
        re.findall(r"^(?:DB_HOST_KEY|DB_PORT_KEY|DB_DATABASE_KEY"
                   r"|NODE_ENV_PRODUCTION|LOCAL_DB_HOSTS)=.*$", text, re.M)
    )
    assert "DB_HOST_KEY" in keys and "LOCAL_DB_HOSTS" in keys, "bootstrap 的库落点常量未按单行写"
    return "%s\n_env_get() {%s}\n_is_local_db_host() {%s}\n" % (
        keys,
        _function_body(text, "_env_get"),
        _function_body(text, "_is_local_db_host"),
    )


_PY_STUB = """#!/usr/bin/env bash
case "$*" in
  *--json*) printf 'probe\\n' >>"$EVENTS"; printf '%s' "$JSON_OUT" ;;
  *--automigrate-decision*) printf 'decision\\n' >>"$EVENTS"; printf '%s' "$DECISION_OUT" ;;
  *) printf 'recheck\\n' >>"$EVENTS"; printf 'recheck'; exit "$RECHECK_RC" ;;
esac
exit "$PROBE_RC"
"""


def _run_automigrate(tmp_path, mode, *, decision_out="NO 未放行", recheck_rc=0,
                     npm_rc=0, acquire_rc=0, node_modules=True, db_host="127.0.0.1",
                     node_env=None):
    """在临时目录里真跑 `_dev_migrate_automigrate`，返回 (退出码, 事件序列)。

    事件序列由桩件记录：probe（读了活库结论）→ decision（判了放行）→ acquire / release
    （拿了 / 还了本盘迁移锁）→ migrate（真调了 npm）→ recheck（补完再探一次）。
    """
    text = open(BOOTSTRAP, encoding="utf-8").read()
    (tmp_path / "bin").mkdir()
    (tmp_path / "app").mkdir()
    if node_modules:
        (tmp_path / "app" / "node_modules").mkdir()
    env_file = tmp_path / "server.env"
    body = "DB_HOST=%s\nDB_PORT=3306\nDB_DATABASE=app\n" % db_host
    if node_env:
        body += "NODE_ENV=%s\n" % node_env
    env_file.write_text(body, encoding="utf-8")

    py = tmp_path / "py.sh"
    py.write_text(_PY_STUB, encoding="utf-8")
    py.chmod(0o755)
    npm = tmp_path / "bin" / "npm"
    npm.write_text('#!/usr/bin/env bash\nprintf \'migrate\\n\' >>"$EVENTS"\nexit "$NPM_RC"\n',
                   encoding="utf-8")
    npm.chmod(0o755)

    script = tmp_path / "gate.sh"
    script.write_text(
        "#!/usr/bin/env bash\n"
        "set -uo pipefail\n"
        'REPO_ROOT="%s"\n'
        'MODE="$1"\n'
        "SERVER_DIR=app\n"
        'NODE_BIN="$REPO_ROOT/bin/node"\n'
        "DEV_MIGRATE_HELD_DIR=\n"
        "_dev_migrate_lock_dir() { printf '%%s/lock' \"$REPO_ROOT\"; }\n"
        "_dev_migrate_lock_acquire() { printf 'acquire\\n' >>\"$EVENTS\"; return \"$ACQUIRE_RC\"; }\n"
        "_dev_migrate_lock_release() { printf 'release\\n' >>\"$EVENTS\"; }\n"
        "%s\n"
        "%s\n"
        '_dev_migrate_automigrate "$REPO_ROOT/py.sh" "$REPO_ROOT/server.env"\n'
        % (posix_path(tmp_path), _env_reader_block(text), _automigrate_body(text)),
        encoding="utf-8",
    )
    out = subprocess.run(
        [BASH, posix_path(script), mode],
        capture_output=True,
        text=True,
        timeout=180,
        env={
            **os.environ,
            "EVENTS": posix_path(tmp_path / "events"),
            "JSON_OUT": "{}",
            "DECISION_OUT": decision_out,
            "RECHECK_RC": str(recheck_rc),
            "PROBE_RC": "0",
            "NPM_RC": str(npm_rc),
            "ACQUIRE_RC": str(acquire_rc),
            "TMPDIR": posix_path(tmp_path),
        },
    )
    events_file = tmp_path / "events"
    events = events_file.read_text().split() if events_file.exists() else []
    return out.returncode, events, out.stdout + out.stderr


# 拿到放行后的完整动作序列（拿锁 → 跑迁移 → 还锁 → 复检）
_FULL_RUN = ["probe", "decision", "acquire", "migrate", "release", "recheck"]


@pytest.mark.parametrize(
    "kwargs,mode,expect_rc,expect_events",
    [
        ({}, "check", 1, []),
        ({"db_host": "api.app.example.com"}, "install", 1, []),
        ({"node_env": "production"}, "install", 1, []),
        ({"node_modules": False}, "install", 1, []),
        ({}, "install", 1, ["probe", "decision"]),
        ({"decision_out": "YES 纯落后形态"}, "install", 0, _FULL_RUN),
        ({"decision_out": "YES 纯落后形态", "recheck_rc": 1}, "install", 1, _FULL_RUN),
        ({"decision_out": "YES 纯落后形态", "npm_rc": 3}, "install", 1,
         ["probe", "decision", "acquire", "migrate", "release"]),
        ({"decision_out": "YES 纯落后形态", "acquire_rc": 1}, "install", 1,
         ["probe", "decision", "acquire"]),
    ],
)
def test_automigrate_gate_paths(tmp_path, kwargs, mode, expect_rc, expect_events):
    """九条门禁路径逐条验明：`--check`／非回环／生产配置／缺工具链一律零动作；放行才动库。

    `expect_events` 断的是**序列相等**而非包含——多一步（复检前没还锁）或少一步（拿锁即跑）都算红。
    """
    rc, events, log = _run_automigrate(tmp_path, mode, **kwargs)
    assert rc == expect_rc, (mode, rc, log)
    assert events == expect_events, (mode, events, log)


def test_automigrate_escape_hatch_stops_before_the_probe(tmp_path):
    """`BOOTSTRAP_NO_AUTOMIGRATE=1` 退回纯只读口径：连一次库探测都不发起。"""
    rc, events, log = _run_automigrate(tmp_path, "install")
    assert events == ["probe", "decision"], log  # 先自证这组夹具本来会走到探针
    env = os.environ.copy()
    env["BOOTSTRAP_NO_AUTOMIGRATE"] = "1"
    (tmp_path / "events").unlink(missing_ok=True)
    out = subprocess.run(
        [BASH, posix_path(tmp_path / "gate.sh"), "install"],
        capture_output=True,
        text=True,
        timeout=180,
        env={**env, "EVENTS": posix_path(tmp_path / "events"), "JSON_OUT": "{}",
             "DECISION_OUT": "YES 纯落后形态", "RECHECK_RC": "0", "PROBE_RC": "0",
             "NPM_RC": "0", "ACQUIRE_RC": "0", "TMPDIR": posix_path(tmp_path)},
    )
    assert out.returncode == 1, out.stdout
    assert not (tmp_path / "events").exists(), "出口开关失效：仍发起了库探测"
    assert "BOOTSTRAP_NO_AUTOMIGRATE" in out.stdout


def test_automigrate_runs_only_additive_migration():
    """函数体里唯一会写库的动作 = `npm run migration:run`；清库／播种一类一律不出现。"""
    text = open(BOOTSTRAP, encoding="utf-8").read()
    body = _executable(_automigrate_body(text))
    assert "npm run migration:run" in body
    for forbidden in ("migration:fresh", "db:wipe", "npm run seed", "DROP ", "DELETE FROM",
                      "reset-db"):
        assert forbidden not in body, "自动补齐段出现写库动作 %r" % forbidden


def test_automigrate_is_wired_into_the_probe_and_called_once():
    text = open(BOOTSTRAP, encoding="utf-8").read()
    assert text.count("_dev_migrate_automigrate") == 2, "定义＋②c 调用之外又多挂了一处"
    probe = _probe_function_body(text)
    assert "_dev_migrate_automigrate" in probe
    assert probe.index("_dev_migrate_automigrate") < probe.index("dev 活库基线分叉"), \
        "②c 里补齐调用排在告警之后＝补齐永远轮不到执行"


def test_automigrate_is_guarded_before_any_side_effect():
    """MODE 判定必须排在 `npm run migration:run` 之前——`--check` 是体检，不许动库。"""
    body = _executable(_automigrate_body(open(BOOTSTRAP, encoding="utf-8").read()))
    assert body.index('"$MODE" != "install"') < body.index("npm run migration:run")
    for guard in ("BOOTSTRAP_NO_AUTOMIGRATE", "_is_local_db_host", "NODE_ENV_PRODUCTION",
                  'tools/check_dev_db_baseline.py" --json', "--automigrate-decision",
                  "_dev_migrate_lock_acquire", "_dev_migrate_lock_release"):
        assert guard in _automigrate_body(open(BOOTSTRAP, encoding="utf-8").read()), guard


def test_automigrate_header_documents_the_new_behaviour():
    text = open(BOOTSTRAP, encoding="utf-8").read()
    header = text.split("\n", 40)[0:40]
    joined = "\n".join(header)
    assert "不跑迁移" in joined, "用法头没写明 `--check` 不跑迁移"
    assert "migration:run" in joined, "用法头没写明 install 模式会自动补迁移"


# ─── 甲·本盘迁移锁：跨进程互斥的真行为（陈旧判据只用时间，不用 pid） ─────────

def _run_lock(tmp_path, tail: str):
    text = open(BOOTSTRAP, encoding="utf-8").read()
    script = tmp_path / "lock.sh"
    script.write_text(
        "#!/usr/bin/env bash\nset -uo pipefail\n%s\n%s\n" % (_lock_block(text), tail),
        encoding="utf-8",
    )
    out = subprocess.run([BASH, posix_path(script), posix_path(tmp_path)], capture_output=True,
                         text=True, timeout=120, env={**os.environ, "TMPDIR": posix_path(tmp_path)})
    return out.returncode, out.stdout, out.stderr


def test_dev_migrate_lock_waits_out_on_a_fresh_holder(tmp_path):
    """持有者心跳新鲜（mtime 在阈值内）→ 等不到即放弃补齐，绝不接管、绝不叠跑。"""
    tail = (
        "_DEV_MIGRATE_LOCK_WAIT_S=0\n"
        'D="$1/held.lock"\nmkdir -p "$D"\n'
        '_dev_migrate_lock_acquire "$D"; echo "rc=$?"\n'
        '[ -d "$D" ] && echo "dir=kept" || echo "dir=removed"\n'
    )
    rc, out, err = _run_lock(tmp_path, tail)
    assert rc == 0, err
    assert "rc=1" in out, out
    assert "dir=kept" in out, "把新鲜持有者的锁删了＝双重建/双跑迁移"


def test_dev_migrate_lock_takes_over_a_stale_holder(tmp_path):
    """mtime 超过陈旧阈值＝持有者已死 → 接管并写出自己的 owner。"""
    import time

    held = tmp_path / "stale.lock"
    held.mkdir()
    old = time.time() - 400
    os.utime(held, (old, old))
    tail = (
        '_dev_migrate_lock_acquire "$1/stale.lock"; echo "rc=$?"\n'
        '[ -f "$1/stale.lock/owner" ] && echo owner=written || echo owner=missing\n'
        'echo "held=$DEV_MIGRATE_HELD_DIR"\n'
    )
    rc, out, err = _run_lock(tmp_path, tail)
    assert rc == 0, err
    assert "rc=0" in out, out
    assert "owner=written" in out, out
    assert str(posix_path(held)) in out, "DEV_MIGRATE_HELD_DIR 未记账 → release 无从还锁"


def test_dev_migrate_lock_release_is_idempotent(tmp_path):
    tail = (
        '_dev_migrate_lock_acquire "$1/rel.lock" || exit 9\n'
        '_dev_migrate_lock_release; echo "rc1=$?"\n'
        '_dev_migrate_lock_release; echo "rc2=$?"\n'
        '[ -d "$1/rel.lock" ] && echo dir=kept || echo dir=removed\n'
    )
    rc, out, err = _run_lock(tmp_path, tail)
    assert rc == 0, err
    assert "rc1=0" in out and "rc2=0" in out, out
    assert "dir=removed" in out, out


def test_dev_migrate_lock_is_namespaced_per_database(tmp_path):
    """锁名按 host:port:库 生成——同机不同库不互斥，同库多 worktree 共用一把（与模板锁同口径）。"""
    tail = (
        'printf \'DB_HOST=127.0.0.1\\nDB_PORT=3306\\nDB_DATABASE=app\\n\' > "$1/a.env"\n'
        'printf \'DB_HOST=127.0.0.1\\nDB_PORT=3306\\nDB_DATABASE=other\\n\' > "$1/b.env"\n'
        'A="$(_dev_migrate_lock_dir "$1/a.env")"; C="$(_dev_migrate_lock_dir "$1/a.env")"\n'
        'B="$(_dev_migrate_lock_dir "$1/b.env")"\n'
        '[ "$A" = "$C" ] || echo same-name-unstable\n'
        '[ "$A" != "$B" ] || echo collision\n'
        'printf "A=%s\\nB=%s\\n" "$A" "$B"\n'
    )
    text = open(BOOTSTRAP, encoding="utf-8").read()
    script = tmp_path / "lockdir.sh"
    script.write_text(
        "#!/usr/bin/env bash\nset -uo pipefail\n%s\n%s\n%s\n"
        % (_env_reader_block(text), _lock_block(text), tail),
        encoding="utf-8",
    )
    out = subprocess.run([BASH, posix_path(script), posix_path(tmp_path)], capture_output=True,
                         text=True, timeout=120, env={**os.environ, "TMPDIR": posix_path(tmp_path)})
    assert out.returncode == 0, out.stderr
    assert "same-name-unstable" not in out.stdout and "collision" not in out.stdout, out.stdout
    a, b = (line.split("=", 1)[1] for line in out.stdout.strip().splitlines())
    assert a.startswith(str(posix_path(tmp_path))) and a.endswith("app-dev-migrate-127-0-0-1-3306-app.lock"), a
    assert b.endswith("app-dev-migrate-127-0-0-1-3306-other.lock"), b
