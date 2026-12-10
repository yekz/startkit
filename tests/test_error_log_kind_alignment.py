# -*- coding: utf-8 -*-
"""error_log 读写两侧词表同源守卫（第四期债务 OD-01 症状②「表里有也查不到」→ OD-04-A canon 化）。

缺陷本体（报告 §7 OD-01，修复前实码）：
  写入侧 app/exceptions/handler.ts 落 source='adonis-exception-handler'、kind='unexpected'，
  而读取侧 app/controllers/admin-config.ts errorLogList 的筛选词表是
  source ∈ {server, client}、kind 白名单 ['exception','defense','js','warn']，
  admin-web ErrorLogView 筛选下拉同样只有后者——两名单不同源 ⇒
  服务端异常行即使在表里，按任何 UI 可发的筛选组合都恒零命中（假出口）。

2026-10-06 批 C 余下 OD-04-A（老板裁「`kind`/`status` 读写两侧引用 canon 生成枚举」）后的形态：
  词表不再由四处手抄，权威源＝canon.d/data.enums.yaml 的 error_log_kind／error_log_source，
  经 tools/gen_enums_js.py 生成三端常量，读写两侧一律引用生成物。故本守卫的判据跟着换形：

判据（五道，全静态零容忍、无基线）：
  ① canon 侧链路完整：两条枚举在 data.enums.yaml 有值域，且 error_log 集合的 kind／source 字段
     带 `enum:` 引用（引用断了＝字段取值域退回「只在应用层成立」，OD-04 本体回来）；
     每个取值的 desc 非空（desc 即后台下拉与表格中文源，空串＝UI 出现空选项）。
  ② 生成物对账：server／admin-web 两份 canon-enums.generated.ts 里的 ERROR_LOG_KIND／ERROR_LOG_SOURCE
     数组与 canon 值域**逐字同序**（改了 canon 忘了重生成，读侧就还在用旧词表）。
  ③ 写侧取值 ∈ canon 值域：error-log-record.ts（server 腿）与 ClientController.ts（client 腿）
     落库的每个 kind／source 字面量都在对应枚举里。
  ④ 写侧字面量必须带 `as ErrorLogKind`／`as ErrorLogSource`：行形状是 Record<string, unknown>，
     不带断言就退回裸字符串——只有带上的那一枚才真的被 tsc 钉住值域（静态第二道腿，不是装饰）。
  ⑤ 读侧不得再手抄：admin-config.ts 的筛选词表须是生成常量本体（出现字面量数组或
     `body.source === '…'` 判定链＝第二份词表回来了）；admin-web ErrorLogView 的两个下拉须由
     ERROR_LOG_* 生成 map 出来（出现 value: 'js' 这类字面量＝第三份）。
  ⑥ handler.ts 与 ApiController.ts 不得自带 source/kind 字面量或 ErrorLog.create（OD-01 症状① 的
     收口闸，与 canon 化无关，原样保留）。
任一道漂移即红——本缺陷的成因正是「四处各写各的字面量」，缺的正是这道闸。
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT, read_text  # noqa: E402

_TOOLS = os.path.join(ROOT, "tools")
if _TOOLS not in sys.path:
    sys.path.insert(0, _TOOLS)

_SERVER_GEN = os.path.join(ROOT, "server", "app", "canon-enums.generated.ts")
_WEB_GEN = os.path.join(ROOT, "admin-web", "src", "api", "canon-enums.generated.ts")
_HANDLER = os.path.join(ROOT, "server", "app", "exceptions", "handler.ts")
_RECORD = os.path.join(ROOT, "server", "app", "services", "lib", "error-log-record.ts")
_API = os.path.join(ROOT, "server", "app", "controllers", "ApiController.ts")
_ADMIN_CFG = os.path.join(ROOT, "server", "app", "controllers", "admin-config.ts")
_CLIENT = os.path.join(ROOT, "server", "app", "controllers", "ClientController.ts")
_VIEW = os.path.join(ROOT, "admin-web", "src", "pages", "ErrorLogView.vue")

# 枚举名 → (字段名, 生成常量名, 生成物里的类型名)
_ENUMS = {
    "kind": ("error_log_kind", "ERROR_LOG_KIND", "ErrorLogKind"),
    "source": ("error_log_source", "ERROR_LOG_SOURCE", "ErrorLogSource"),
}


def _canon_enum_values(enum_name):
    """canon 值域（权威源，顺序即生成物顺序）。解析不到即抛，不许静默放行。"""
    from canon_schema import load_canon
    enums = load_canon().data.enums
    if enum_name not in enums:
        raise AssertionError("canon.d/data.enums.yaml 缺 %s——词表权威源丢失" % enum_name)
    return [v.value for v in enums[enum_name].values]


def _canon_enum_descs(enum_name):
    from canon_schema import load_canon
    e = load_canon().data.enums[enum_name]
    return {v.value: (v.desc or "") for v in e.values}


def _canon_field_enum_ref(collection_name, field_name):
    """error_log 集合某字段的 `enum:` 引用名（None＝引用断了）。"""
    from canon_schema import load_canon
    col = load_canon().data.collections[collection_name]
    for f in col.fields:
        if f.name == field_name:
            return f.enum
    raise AssertionError("canon 集合 %s 无字段 %s" % (collection_name, field_name))


def _generated_array(ts_src, const_name):
    """取生成物里 `export const ERROR_LOG_KIND = [...] as const;` 的字面量数组。"""
    m = re.search(r"export const %s = \[([^\]]*)\] as const" % re.escape(const_name), ts_src)
    assert m, "生成物里找不到 export const %s——改名/重生成失败，守卫失去数据源" % const_name
    return re.findall(r'"([^"]+)"', m.group(1))


def _create_field_values(ts_src, field):
    """抽取 `field: '<value>'` 形态的字面量集合（ErrorLog.create 落库入参写法）。

    前置 `\\b` 是必要的：`client_source:` 里 `_` 与 `s` 同为词字符、无词边界，
    故本式只认顶层 `source:` 那一枚，不会把 client_source（mp/web，另一条值域）混进来。
    """
    return set(re.findall(r"\b%s:\s*'([^']+)'" % re.escape(field), ts_src))


def _typed_field_values(ts_src, field, type_name):
    """`field: '<value>' as <Type>` 形态——返回 (带型取值集合, 裸字面量取值集合)。"""
    bare = _create_field_values(ts_src, field)
    typed = set(re.findall(
        r"\b%s:\s*'([^']+)'\s+as\s+%s\b" % (re.escape(field), re.escape(type_name)), ts_src))
    return typed, bare - typed


def _drift(values, allowed, field, label):
    return ["%s: %s=%r 不在 canon 值域 %s" % (label, field, v, sorted(allowed))
            for v in sorted(set(values) - set(allowed))]


# ── ① canon 侧链路完整 ────────────────────────────────────
def test_canon_is_the_source_and_fields_reference_it():
    for field, (enum_name, _const, _type) in _ENUMS.items():
        values = _canon_enum_values(enum_name)
        assert values, "canon %s 值域为空——读侧筛选将恒不命中" % enum_name
        assert _canon_field_enum_ref("error_log", field) == enum_name, \
            "canon error_log.%s 未引用 %s（字段取值域退回应用层，OD-04 本体回来）" % (field, enum_name)
        for v, d in _canon_enum_descs(enum_name).items():
            assert d, "canon %s 的 %r 无中文 desc——后台下拉/表格将出现空标签" % (enum_name, v)


# ── ② 生成物对账 ──────────────────────────────────────────
def test_generated_arrays_match_canon():
    for _field, (enum_name, const_name, _type) in _ENUMS.items():
        expected = _canon_enum_values(enum_name)
        for path, label in ((_SERVER_GEN, "server 生成物"), (_WEB_GEN, "admin-web 生成物")):
            got = _generated_array(read_text(path), const_name)
            assert got == expected, \
                "%s 的 %s=%s 与 canon %s=%s 不同序/不同值——改 canon 后须跑 " \
                "python tools/canon_orchestrator.py --all" % (label, const_name, got, enum_name, expected)


# ── ③④ 写侧取值落在 canon 值域，且每枚都带生成枚举型 ──────
def test_write_side_values_stay_inside_canon():
    for path, label in ((_RECORD, "error-log-record.ts"), (_CLIENT, "ClientController.ts")):
        src = read_text(path)
        for field, (enum_name, _const, type_name) in _ENUMS.items():
            typed, untyped = _typed_field_values(src, field, type_name)
            assert not untyped, \
                "%s 的 %s=%s 是裸字面量（无 `as %s`）——tsc 不再钉值域，写回旧缺陷只报运行时不报编译" \
                % (label, field, sorted(untyped), type_name)
            bad = _drift(typed, _canon_enum_values(enum_name), field, label)
            assert not bad, "error_log 写入侧取值不在 canon %s 值域：\n%s" % (enum_name, "\n".join(bad))


def test_server_write_side_is_single_source():
    """症状①「表里近乎 0 行」的收口闸：入库只有一处拼行，两条触发路径都走它。

    handler.ts（框架冒泡）与 ApiController.ts（POST /api 兜底 catch——该处吞异常后框架不触发）
    各自内联字面量曾导致词表漂移，且后者根本不落库；故这里判「调用单源」而非「取值正确」，
    并硬拦任何重新内联的写法（`ErrorLog.create(` / `source:` / `kind:` 字面量）。
    """
    record = read_text(_RECORD)
    assert _create_field_values(record, "kind") == {"exception"}, \
        "单源模块未声明 kind='exception'（改名/删除即失数据源）"
    assert _create_field_values(record, "source") == {"server"}, \
        "单源模块未声明 source='server'（改名/删除即失数据源）"

    for path, label in ((_HANDLER, "handler.ts"), (_API, "ApiController.ts")):
        src = read_text(path)
        assert "recordServerError(" in src, "%s 不再调用 recordServerError ⇒ 服务端异常重新静默" % label
        assert "ErrorLog.create(" not in src, "%s 自带 ErrorLog.create ⇒ 出现第二份行形状" % label
        assert not _create_field_values(src, "source"), "%s 内联了 source 字面量" % label
        assert not _create_field_values(src, "kind"), "%s 内联了 kind 字面量" % label


# ── ⑤ 读侧只许引用生成常量 ────────────────────────────────
def test_read_side_references_generated_constants():
    cfg = read_text(_ADMIN_CFG)
    for _field, (enum_name, const_name, _type) in _ENUMS.items():
        assert re.search(r"from '\.\./canon-enums\.generated\.js'", cfg), \
            "admin-config.ts 不再 import canon 生成枚举——读侧词表回到手写"
        assert re.search(r"%s\s*:\s*readonly string\[\]\s*=\s*%s\b" % (const_name + "_FILTERS", const_name), cfg), \
            "admin-config.ts 的 %s_FILTERS 不是生成常量 %s 的别名（枚举名 %s）" % (const_name, const_name, enum_name)
    assert not re.search(r"ERROR_LOG_(KIND|SOURCE)_FILTERS[^=\n]*=\s*\[", cfg), \
        "admin-config.ts 的筛选词表又被写成字面量数组（第二份词表）"
    assert not re.search(r"body\.source\s*===\s*'", cfg), \
        "admin-config.ts 又用 body.source === '…' 的逐值判定链（该链曾是手写词表）"
    assert not re.search(r"\bkind:\s*'", cfg), "admin-config.ts 内联了 kind 字面量"
    assert not re.search(r"\bsource:\s*'", cfg), "admin-config.ts 内联了 source 字面量"


def test_admin_web_dropdown_is_derived_not_recopied():
    """后台下拉由生成常量 map 出来：白名单外的值 UI 发不出，下拉里没有的值筛不到。"""
    vue = read_text(_VIEW)
    for _field, (enum_name, const_name, _type) in _ENUMS.items():
        assert re.search(r"%s\.map\(" % const_name, vue), \
            "ErrorLogView.vue 的下拉不再由 %s 生成（enum=%s）" % (const_name, enum_name)
        assert "DESC.%s[" % enum_name in vue, \
            "ErrorLogView.vue 的中文标签不再取自 canon DESC.%s" % enum_name
    recopied = sorted({v for _f, (e, _c, _t) in _ENUMS.items() for v in _canon_enum_values(e)}
                      & set(re.findall(r"value:\s*'([^']+)'", vue)))
    assert not recopied, "ErrorLogView.vue 里出现手抄下拉项 %s（第三份词表）" % recopied


# ── 守卫的守卫（防空壳）─────────────────────────────────
def test_alignment_guard_catches_violation():
    """旧缺陷形态：写侧 kind='unexpected'／source='adonis-exception-handler' 必须双双判越界。"""
    kind_values = _canon_enum_values("error_log_kind")
    source_values = _canon_enum_values("error_log_source")
    bad = _drift({"unexpected"}, kind_values, "kind", "样本") + \
        _drift({"adonis-exception-handler"}, source_values, "source", "样本")
    assert len(bad) == 2, "旧缺陷形态（unexpected + adonis-exception-handler）应双双判越界：%s" % bad
    assert not _drift({"exception"}, kind_values, "kind", "样本"), "合规样本被误判——守卫失真"


def test_bare_literal_is_caught_as_untyped():
    """写侧去掉 `as ErrorLog*` 后必须被判裸字面量（④ 的那道腿不是摆设）。"""
    typed, untyped = _typed_field_values("kind: 'exception',", "kind", "ErrorLogKind")
    assert typed == set() and untyped == {"exception"}, "裸字面量样本未被判成未带型：%s/%s" % (typed, untyped)
    typed, untyped = _typed_field_values("kind: 'exception' as ErrorLogKind,", "kind", "ErrorLogKind")
    assert typed == {"exception"} and not untyped, "带型样本被误判：%s/%s" % (typed, untyped)


def test_client_source_is_not_mistaken_for_source():
    """client_source（mp/web）是另一条值域，不得被 `source:` 那一道判据卷进来。"""
    assert not _create_field_values("client_source: 'mp',", "source"), \
        "client_source 被当成 source 判据命中——词边界失守，mp/web 会被误判越界"
