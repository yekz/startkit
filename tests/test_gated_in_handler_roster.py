# -*- coding: utf-8 -*-
"""gated_in_handler 声明守卫（CP-02-A 第二步）。

现执法面只剩**形状**三条：
  1. 无 `perms` 的 ACTION_META 条目必须声明 `gated_in_handler`，取值属 8 枚定域；
  2. 带 `perms` 的条目不得声明该字段（改动面钉死在无 perms 条目）；
  3. 取值域单源对账：本文件 `DOMAIN` ≡ registry.ts 的 `GatedInHandler` 联合类型。

本守卫**只读 registry.ts，不读任何名册文档**：`server/app/api/registry.ts` 的 `ACTION_META`
是逐枚取值的唯一真相源。名册若由 registry 导出再回头与 registry 对账，判据恒真、只多出一枚
需要追平的副本；要读全表直接读 registry。

必填落在守卫层而非 TS 层：`Record<string, {...; gated_in_handler?: GatedInHandler}>`
保持可选，好让带 perms 的条目不引用它。取值域单源在本文件 `DOMAIN` 与 registry.ts 的
`GatedInHandler` 联合类型，两处由 `test_domain_matches_registry_union` 对账。
"""
import os
import re

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REGISTRY_TS = os.path.join(ROOT, "server", "app", "api", "registry.ts")
META_START = "export const ACTION_META"
UNION_START = "export type GatedInHandler"

DOMAIN = ("owner", "scope", "row", "perm", "role", "none", "public", "multi")
# 无 perms 条目枚数＝`registry.ts` 的 `ACTION_META` 现查实算值。
# action 登记或 perms 口径变动时同批改这里（本守卫不读任何外部名册，无第二处需要同步）。
#   88 → 91（2026-11-07 SaaS 阶段 2 第 2 片）：新增 3 枚 handler 门禁腿且**刻意不挂 perms**——
#   `admin.selectTenant`／`admin.switchTenant`（gated_in_handler=row，一次性扫码凭证与
#   token 归属在 handler/service 内判）、`auth.cLogin`（=public，命中平台/租户身份 fail-closed
#   拒发 C 端 token）。三者都不该走 action 级 perms：判据是「凭证/身份归属」不是权限点。
EXPECTED_NO_PERMS = 91


def _registry_block(src):
    """取 ACTION_META 对象字面量的体（按花括号配平，跳过同行类型注解的括号）。"""
    lines = src.split("\n")
    start = next((i for i, l in enumerate(lines) if l.startswith(META_START)), None)
    if start is None:
        pytest.fail(f"registry.ts 里找不到 {META_START}，本守卫的解析前提已失效")
    opener = lines[start].find("= {")
    if opener < 0:
        pytest.fail("ACTION_META 声明行里没有 `= {`，解析口径需随结构订正")
    depth = 0
    for ch in lines[start][opener + 2:]:
        depth += ch == "{"
        depth -= ch == "}"
    if depth != 1:
        pytest.fail(f"ACTION_META 声明行括号不配平（depth={depth}），解析口径需随结构订正")
    for i in range(start + 1, len(lines)):
        if lines[i] in ("}", "};"):
            return lines[start + 1:i]
    pytest.fail("ACTION_META 块尾未找到，解析口径需随结构订正")


def parse_entries(body_lines):
    """块体 → {action: {"perms": bool, "gated": str|None}}。"""
    entries = {}
    for line in body_lines:
        m = re.match(r"^  '([a-z][\w.]*)': \{", line)
        if not m:
            continue
        act = m.group(1)
        if act in entries:
            pytest.fail(f"ACTION_META 重复键：{act}")
        gated = re.search(r"gated_in_handler:\s*'([a-zA-Z]+)'", line)
        entries[act] = {
            "perms": "perms:" in line,
            "gated": gated.group(1) if gated else None,
        }
        if not line.rstrip().endswith("},"):
            pytest.fail(f"{act} 不是单行条目，本守卫的解析口径需随结构订正：{line!r}")
    return entries


def _entries():
    with open(REGISTRY_TS, encoding="utf-8") as f:
        return parse_entries(_registry_block(f.read()))


def test_registry_shape_matches_expectation():
    """解析自证：条目非空、无 perms 枚数与在册常量对得上（防空壳与静默失守）。"""
    entries = _entries()
    assert entries, "ACTION_META 解析为空"
    no_perms = {a: e for a, e in entries.items() if not e["perms"]}
    assert len(no_perms) == EXPECTED_NO_PERMS, (
        f"无 perms 条目应 {EXPECTED_NO_PERMS} 枚，实得 {len(no_perms)} 枚。"
        "枚数变了说明有 action 新登记或 perms 口径变化，须先核对该声明的 handler 门禁取值再动本常量。"
    )


def _missing(entries):
    """无 perms 却未声明取值的枚（按字典序）。"""
    return sorted(a for a, e in entries.items() if not e["perms"] and e["gated"] is None)


def _out_of_domain(entries):
    return sorted(f"{a}={e['gated']}" for a, e in entries.items()
                  if e["gated"] is not None and e["gated"] not in DOMAIN)


def test_no_perms_entries_declare_gated_in_handler():
    """无 perms ⇒ 必声明 gated_in_handler，且取值属 8 枚定域。"""
    entries = _entries()
    bad_missing, bad_domain = _missing(entries), _out_of_domain(entries)
    assert not bad_missing, (
        "以下 action 无 perms 也未声明 gated_in_handler（越权面判定无人登记）："
        + ", ".join(bad_missing)
    )
    assert not bad_domain, "以下声明取值越域：" + ", ".join(bad_domain)


def test_perms_entries_do_not_declare_gated_in_handler():
    """带 perms ⇒ 不得声明该字段：改动面钉死在无 perms 条目（`EXPECTED_NO_PERMS` 那一面）。"""
    creep = sorted(a for a, e in _entries().items() if e["perms"] and e["gated"])
    assert not creep, (
        "带 perms 的条目被加了 gated_in_handler，超出已裁改动面（越权面判定应继续走 perms）："
        + ", ".join(creep)
    )


def test_domain_matches_registry_union():
    """取值域两处单源对账：本文件 DOMAIN ≡ registry.ts 的 GatedInHandler 联合类型。"""
    with open(REGISTRY_TS, encoding="utf-8") as f:
        src = f.read()
    m = re.search(r"^export type GatedInHandler\s*=\s*(.+)$", src, re.M)
    assert m, "registry.ts 里找不到 GatedInHandler 联合类型"
    union = tuple(re.findall(r"'([a-z]+)'", m.group(1)))
    assert union == DOMAIN, f"联合类型与本守卫取值域不一致：registry={union} 守卫={DOMAIN}"


def test_guard_catches_missing_declaration():
    """守卫的守卫：删掉一枚声明必须被 `_missing` 识别（防空壳）。"""
    entries = _entries()
    victim = sorted(a for a, e in entries.items() if not e["perms"] and e["gated"])[0]
    tampered = dict(entries, **{victim: dict(entries[victim], gated=None)})
    assert _missing(tampered) == [victim], "删掉声明后 _missing 未点名该枚，守卫是空壳"
    assert _missing(entries) == [], "盘上已有未声明的枚，正例前提不成立"


def test_guard_catches_out_of_domain_value():
    """守卫的守卫：把一枚取值改成定域外的词必须被 `_out_of_domain` 点名（防空壳）。"""
    entries = _entries()
    victim = sorted(a for a, e in entries.items() if not e["perms"] and e["gated"])[0]
    tampered = dict(entries, **{victim: dict(entries[victim], gated="whatever")})
    assert _out_of_domain(tampered) == [f"{victim}=whatever"], (
        "改歪取值后 _out_of_domain 未点名该枚，守卫是空壳"
    )
    assert _out_of_domain(entries) == [], "盘上已有越域声明，正例前提不成立"
