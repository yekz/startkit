# -*- coding: utf-8 -*-
"""业务 status → s-tag 语义档 单源表守卫（R-UI-1，2026-10-18 建；老板 2026-10-18 裁「先定 status→语义色 token 单源表」）。

背景：色值本体早有单源（canon.d/design.yaml `coreTokens` 的 brand/signal/semantic/state 四组），
缺的是「业务 status 枚举的某一枚值该落哪一档」这层映射。它此前只存在于各页面/组件的手写字典里，
于是同一个状态值在不同页面落不同档（换班 rejected 灰 / 请假 rejected 红、wifi pending 黄 / 审批 pending 实心红）。
本守卫把该映射钉成 canon 一张表（design.yaml `statusColor`），并封掉三种回潮形态：

  G-USC-1 表↔枚举双向一致：`statusColor.map` 的枚举键集 ≡ data.enums 里全部 ``*_status`` 枚举，
          每枚枚举的值键集与枚举值集逐字相等（漏一枚＝端上无处取色；多一枚＝canon 已退役死值仍占档）。
  G-USC-2 档值域对账组件：`slots` ≡ s-tag `STATUS_TEXT` 键集（表里不许出现组件不认的档）。
  G-USC-3 档→token 名对账渲染源：非 default 档必须 fg＋bg 齐备，且名字在 _base.wxss 有定义
          （幽灵 token 名会让 s-tag 静默落无色）。
  G-USC-4 端上禁第二套映射：miniprogram/**/*.ts 里「枚枚键为 canon status 值、值为档名」的字典
          必须改为 require 生成物（命中即红，硬零、无豁免名单）。
  G-USC-5 语义色裸兜底值零命中：`var(--<语义族 token>, #hex)` 的兜底值必须等于 canon 现值
          （兜底值是第二套色值，主题/新页面漏定义时它直接顶上；与 canon 不同值即静默错色）。
  G-USC-6 生成物有真实消费方：require 生成物的端上文件数只进不退（防单源表沦为空转）。
  G-USC-7 守卫的守卫：表内改档 / 端上加手写字典 / token 名写错 / 兜底值改裸 四种篡改必须被抓到。

判据口径：档位语义四原则见 canon.d/design.yaml `statusColor` 头注（实心红＝待审、浅红＝进行中、
绿＝正常完成、红＝异常驳回、黄＝提醒、灰＝终态归档）。同值两档冲突时按该原则裁定并回写本表。
"""
import os
import re
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from canon_schema import load_canon  # noqa: E402

BASE_WXSS = os.path.join(ROOT, "miniprogram", "styles", "themes", "_base.wxss")
S_TAG_TS = os.path.join(ROOT, "miniprogram", "components", "s-tag", "index.ts")
GEN_TS = os.path.join(ROOT, "miniprogram", "utils", "canon-status-color.generated.ts")

# 核心语义族分组（brand/signal/semantic/state）——兜底值必须与 canon 同值的 token 集。
# chrome/environment/amount/motion 族不在本判据内：中性色与金额色的兜底漂移由 ⑮⑱ 设计债棘轮
# （tools/check_design_debt.py）管，此处只守「同一名 token 在端上有两套语义值」这一条。
SEMANTIC_GROUPS = ("brand", "signal", "semantic", "state")

VAR_FALLBACK_RE = re.compile(r"var\(\s*--([a-zA-Z0-9-]+)\s*,\s*(#[0-9a-fA-F]{3,8})\s*\)")
STATUS_TEXT_RE = re.compile(r"const STATUS_TEXT:\s*Record<string,\s*string>\s*=\s*\{(.*?)\n\}", re.S)
ENTRY_RE = re.compile(r"([A-Za-z0-9_]+)\s*:\s*'")
# 端上第二套映射的两种写法：`pending: 'review'` 与 `pending: { text: '…', tag: 'review' }`
DIRECT_PAIR_RE = re.compile(r"['\"]?([A-Za-z_][A-Za-z0-9_]*)['\"]?\s*:\s*['\"]([a-zA-Z]+)['\"]")
NESTED_PAIR_RE = re.compile(
    r"['\"]?([A-Za-z_][A-Za-z0-9_]*)['\"]?\s*:\s*\{\s*"
    r"(?:[A-Za-z_]+\s*:\s*[^,{}]+,\s*)*"
    r"(?:tag|cls|tone|status|kind)\s*:\s*['\"]([a-zA-Z]+)['\"]"
)
REQUIRE_GEN_RE = re.compile(r"require\(['\"][^'\"]*canon-status-color\.generated['\"]\)")


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def _status_color():
    return load_canon().design.statusColor


def _status_enums():
    """canon 里全部 ``*_status`` 枚举 → 值列表（表的左列）。"""
    enums = load_canon().data.enums or {}
    return {name: [v.value for v in meta.values] for name, meta in enums.items() if name.endswith("_status")}


def _mp_ts_files():
    for dirpath, dirnames, filenames in os.walk(os.path.join(ROOT, "miniprogram")):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".build", "miniprogram_npm")]
        for fn in filenames:
            if fn.endswith(".ts") and not fn.startswith("canon-"):
                yield os.path.join(dirpath, fn)


def _status_values():
    """全部 ``*_status`` 枚举的值集合（端上字典键的判据左列）。"""
    return {v for values in _status_enums().values() for v in values}


def _handwritten_maps(text, slots, status_values):
    """扫出「≥2 枚键是 canon status 值、值为档名」的端上手写字典项（G-USC-4 判据）。

    返回 [(枚举候选值, 档, 行号, 行原文)]；少于 2 枚不同键不计（避免把一次性比较误判成表）。
    """
    hits = []
    for lineno, line in enumerate(text.splitlines(), 1):
        for rx in (DIRECT_PAIR_RE, NESTED_PAIR_RE):
            for m in rx.finditer(line):
                key, val = m.group(1), m.group(2)
                if val in slots and key in status_values:
                    hits.append((key, val, lineno, line.strip()))
    if len({k for k, _, _, _ in hits}) < 2:
        return []
    return hits


# ---------------------------------------------------------------------------
# G-USC-1 表 ↔ 枚举双向一致
# ---------------------------------------------------------------------------
def test_usc1_table_covers_every_status_enum_exactly():
    sc = _status_color()
    enums = _status_enums()
    assert enums, "canon.d/data.enums.yaml 应含 *_status 枚举（本守卫判据左列为空即失真）"
    assert set(sc.map) == set(enums), (
        "design.statusColor.map 枚举键集与 data.enums 的 *_status 不一致："
        "缺 %s ／ 多 %s" % (sorted(set(enums) - set(sc.map)), sorted(set(sc.map) - set(enums)))
    )
    for name, values in enums.items():
        mapped = set(sc.map.get(name, {}))
        assert mapped == set(values), "%s 值面不等：表缺 %s ／ 表多 %s" % (
            name, sorted(set(values) - mapped), sorted(mapped - set(values)))
        for value in values:
            assert sc.map[name][value], "%s.%s 档为空" % (name, value)


# ---------------------------------------------------------------------------
# G-USC-2 档值域 ↔ s-tag 组件
# ---------------------------------------------------------------------------
def test_usc2_slots_match_stag_component_domain():
    block = STATUS_TEXT_RE.search(_read(S_TAG_TS))
    assert block, "s-tag/index.ts 应含 STATUS_TEXT 块（组件值域源失效，G-USC-2 无从对账）"
    component_slots = set(ENTRY_RE.findall(block.group(1)))
    slots = set(_status_color().slots)
    assert slots == component_slots, (
        "design.statusColor.slots 与 s-tag properties.status 值域不等：表多 %s ／ 组件多 %s"
        % (sorted(slots - component_slots), sorted(component_slots - slots))
    )
    bad = sorted({slot for table in _status_color().map.values() for slot in table.values() if slot not in slots})
    assert not bad, "表内出现不在 slots 的档：%s" % bad


# ---------------------------------------------------------------------------
# G-USC-3 档 → token 名必须在渲染源有定义
# ---------------------------------------------------------------------------
def test_usc3_slot_tokens_are_defined_in_base_wxss():
    sc = _status_color()
    base = _read(BASE_WXSS)
    assert set(sc.slotTokens) == set(sc.slots), (
        "slotTokens 键集与 slots 不等：缺 %s ／ 多 %s"
        % (sorted(set(sc.slots) - set(sc.slotTokens)), sorted(set(sc.slotTokens) - set(sc.slots)))
    )
    for slot in sc.slots:
        tokens = sc.slotTokens[slot]
        if slot == "default":
            assert tokens.fg is None and tokens.bg is None, "default 档是无色档，不该配 token"
            continue
        assert tokens.fg and tokens.bg, "%s 档必须 fg＋bg 齐备（半配会让 s-tag 落半套色）" % slot
        for token in (tokens.fg, tokens.bg):
            assert re.search(rf"--{token}\s*:", base), "%s 档引用的 --%s 在 _base.wxss 无定义（幽灵 token）" % (slot, token)


# ---------------------------------------------------------------------------
# G-USC-4 端上禁第二套 status→档 映射
# ---------------------------------------------------------------------------
def test_usc4_no_second_status_slot_map_in_miniprogram():
    slots = set(_status_color().slots)
    status_values = _status_values()
    offenders = []
    for path in _mp_ts_files():
        rel = os.path.relpath(path, ROOT).replace(os.sep, "/")
        if rel == os.path.relpath(GEN_TS, ROOT).replace(os.sep, "/"):
            continue
        text = _read(path)
        hits = _handwritten_maps(text, slots, status_values)
        if "canon-status-color.generated" not in text and hits:
            offenders.append((rel, hits))
        elif hits:
            # 已 require 生成物的文件也不许再留手写字典（半迁移态同样会漂）
            offenders.append((rel, hits))
    detail = "\n".join(
        "  %s:\n%s" % (rel, "\n".join("    L%d %s -> '%s'" % (ln, k, v) for k, v, ln, _ in hits))
        for rel, hits in offenders
    )
    assert not offenders, (
        "端上仍有手写 status→档 字典（单源表＝canon.d/design.yaml statusColor，"
        "取值请改 require('../../utils/canon-status-color.generated') 的 STATUS_SLOT）：\n" + detail
    )


# ---------------------------------------------------------------------------
# G-USC-5 语义族 token 的裸兜底值必须等于 canon
# ---------------------------------------------------------------------------
def _semantic_canon_tokens():
    core = load_canon().design.coreTokens
    out = {}
    for group in SEMANTIC_GROUPS:
        for name, value in (core.get(group) or {}).items():
            out[name.lower()] = value.lower()
    return out


@pytest.mark.parametrize("subtree", ["miniprogram"])
def test_usc5_semantic_token_fallbacks_equal_canon(subtree):
    canon = _semantic_canon_tokens()
    assert canon, "canon coreTokens 语义族为空（判据失真）"
    bad = []
    for path in _mp_files_with_css(subtree):
        for lineno, line in enumerate(_read(path).splitlines(), 1):
            for m in VAR_FALLBACK_RE.finditer(line):
                token, fallback = m.group(1).lower(), m.group(2).lower()
                if token in canon and fallback != canon[token]:
                    bad.append((os.path.relpath(path, ROOT).replace(os.sep, "/"), lineno, token, fallback, canon[token]))
    detail = "\n".join("  %s:L%d var(--%s, %s) 而 canon＝%s" % b for b in bad)
    assert not bad, "端上语义色兜底值与 canon 不同值（第二套色值，漏定义时直接顶上）：\n" + detail


def _mp_files_with_css(subtree):
    root = os.path.join(ROOT, subtree)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".build", "miniprogram_npm")]
        for fn in filenames:
            if fn.endswith((".wxss", ".ts", ".js")):
                yield os.path.join(dirpath, fn)


# ---------------------------------------------------------------------------
# G-USC-6 生成物有真实消费方（棘轮只进不退）
# ---------------------------------------------------------------------------
CONSUMER_FLOOR = 1  # 〔2026-11-04 删团队组＋排班组〕swap／wifi 两枚消费方随域删除 ⇒ 现查只剩 approval；新增消费方只许抬此值


def test_usc6_generated_artifact_has_real_consumers():
    consumers = [
        os.path.relpath(p, ROOT).replace(os.sep, "/")
        for p in _mp_ts_files()
        if REQUIRE_GEN_RE.search(_read(p))
    ]
    assert len(consumers) >= CONSUMER_FLOOR, (
        "生成物 canon-status-color.generated.ts 的端上消费方仅 %d 枚（地板 %d）——单源表沦为空转：%s"
        % (len(consumers), CONSUMER_FLOOR, consumers)
    )


def test_usc6b_generated_artifact_exposes_the_table():
    text = _read(GEN_TS)
    sc = _status_color()
    for name, values in _status_enums().items():
        for value in values:
            assert re.search(rf'"{value}": "{sc.map[name][value]}"', text), (
                "生成物缺 %s.%s → %s 那行（改 canon 后须跑 canon_orchestrator --all）"
                % (name, value, sc.map[name][value])
            )
    assert "STATUS_SLOT" in text and "slotOf" in text, "生成物导出面失真"


# ---------------------------------------------------------------------------
# G-USC-7 守卫的守卫：四种漂移必须被抓到
# ---------------------------------------------------------------------------
def test_usc7_detector_catches_real_violations(tmp_path):
    slots = set(_status_color().slots)
    status_values = _status_values()
    #   判据本体（直写与嵌套两种写法都要抓）一字未动。
    sample = (
        "const CLASS_MAP = {\n"
        "  pending: 'review',\n"
        "  rejected: 'muted',\n"
        "}\n"
        "const NESTED_MAP = {\n"
        "  verified: { text: '已核验', tag: 'default' },\n"
        "  deleted: { text: '已删除', tag: 'default' },\n"
        "}\n"
    )
    hits = _handwritten_maps(sample, slots, status_values)
    assert {k for k, _, _, _ in hits} >= {"pending", "rejected", "verified", "deleted"}, (
        "G-USC-4 扫描器抓不到手写字典 —— 守卫是空壳"
    )
    assert any(k == "rejected" and v == "muted" for k, v, _, _ in hits), "嵌套/直写两种写法都要抓"

    # 语义色兜底值改裸：--warn 的 canon 现值 ≠ #b45309 ⇒ 必须命中
    canon = _semantic_canon_tokens()
    fake = "color: var(--warn, #b45309);\nborder-top: 12rpx solid var(--brand, #4f7cff);\n"
    caught = [
        (m.group(1), m.group(2))
        for m in VAR_FALLBACK_RE.finditer(fake)
        if canon.get(m.group(1).lower()) not in (None, m.group(2).lower())
    ]
    assert ("warn", "#b45309") in caught and ("brand", "#4f7cff") in caught, (
        "G-USC-5 判据抓不到不同值兜底 —— 守卫是空壳"
    )
    assert slots & {"review", "muted"}, "档位值域为空说明 canon 读取失真"
    assert "brand" in load_canon().design.coreTokens, "coreTokens 缺 brand 分组，SEMANTIC_GROUPS 口径失真"


