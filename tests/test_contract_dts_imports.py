# -*- coding: utf-8 -*-
"""G-IMP 契约产物「悬空类型名」闸：out 里用到的每个 interface 名必须在同文件被 import。

现场触发（2026-10-01，R58 步骤② 收尾自查抓到）：手工登记 `audit.schedule_flow` 的 out 时写了
`next_cursor: ScheduleFlowCursor | null`——`ScheduleFlowCursor` 确实躺在 `dtos.d.ts`
（`extractDtos` 自动收割），但生成器 `generateDts()` 的 import 收集器原先只匹配 `\\w+DTO`
后缀名，于是这个名字**既没进 import 也没在本文件声明**。后果不是编译报错而是**静默失效**：
`skipLibCheck` 不检查 `.d.ts`，三端 tsc 全绿，端上拿到的 `next_cursor` 实为 `any`——
手工登记的唯一目的就是让这一位别再撒谎，结果撒得更隐蔽。

口径（本闸不重跑生成器，只查**入库产物**，故秒级、无 node 依赖）：
  · 逐条取 `ActionContract` 里每个 action 的 `in:`/`out:` 类型表达式；
  · 表达式里**先剥掉字符串字面量**（单引号／双引号／反引号三种）再取标识符——字面量放的是
    枚举值不是类型名（2026-10-08 实测误报：`'hzf.order_list'` 的 `status?: "CLOSED" | "FAIL"
    | "SUCCESS"` 被当成三枚悬空 interface，本闸红、真缺陷为零）；剥完仍在引号外的首字母大写
    名字才是类型引用；
  · 其中形如 `Xxx`（首字母大写、长度 ≥3、非内建）的标识符 = 被引用的类型名；
  · 该名字必须 ∈ 同文件 `import type { … } from './dtos'` 的成员集 ∪ 本文件自身声明的
    interface 名（`ActionContractEntry`／`ActionContract`）。
  任一不满足即红，并点名「哪个 action 引用了哪个没落 import 的名」。

内建白名单只放 TS 语言层类型（`Record`/`Array`/`Promise`…），**不放任何业务 interface**——
白名单每加一枚业务名，本闸就少守一位。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONTRACT = os.path.join(ROOT, "packages", "common", "action-contract.d.ts")
GENERATOR = os.path.join(ROOT, "server", "scripts", "gen_action_types.ts")

BUILTIN_TYPE_NAMES = {
    "ActionContract",
    "ActionContractEntry",
    "Array",
    "Boolean",
    "Date",
    "Function",
    "Map",
    "Null",
    "Number",
    "Object",
    "Promise",
    "Record",
    "Set",
    "String",
    "Symbol",
    "Uint8Array",
}

_TYPE_REF = re.compile(r"\b([A-Z][A-Za-z0-9_]{2,})\b")
# 字符串字面量＝枚举值/示例值，不是类型名；扫标识符前先整段剥掉（双引号支持转义，反引号支持 ${}
# 内的名字——模板串里也不会有 interface 引用）。
_QUOTED = re.compile(
    r"'(?:[^'\\]|\\.)*'|\"(?:[^\"\\]|\\.)*\"|`(?:[^`\\]|\\.)*`", re.S
)
_IMPORT_DTOS = re.compile(r"^import type \{([^}]*)\} from '\./dtos'", re.M)
_SELF_DECL = re.compile(r"^export interface ([A-Za-z0-9_]+)", re.M)
# 契约条目：`'域.动作': ActionContractEntry & { … }`（生成器把每条压成单行；out 为裸类型名时
# 行尾只有一枚 `}`，故此处**只取 `& {` 之后的整行尾部**、不要求成对收尾括号——曾因写死
# `\}\s*\}` 漏扫 40 条（现查 258 条里中 218），那 40 条正是「out 是裸 DTO」的高危形态）
_ENTRY = re.compile(r"^\s*'([a-z_]+(?:\.[a-z_]+)+)':\s*ActionContractEntry & \{(.*)$", re.M)


def _imported_names(text: str) -> set:
    m = _IMPORT_DTOS.search(text)
    if not m:
        return set()
    return {n.strip() for n in m.group(1).split(",") if n.strip()}


def _dangling_refs(text: str) -> list:
    """返回 [(action, 悬空类型名), ...]；空列表 = 产物无悬空引用。"""
    known = _imported_names(text) | {m.group(1) for m in _SELF_DECL.finditer(text)}
    offenders = []
    for action, body in _ENTRY.findall(text):
        expr = _QUOTED.sub(" ", body)
        for name in sorted(set(_TYPE_REF.findall(expr))):
            if name in BUILTIN_TYPE_NAMES or name in known:
                continue
            offenders.append((action, name))
    return sorted(offenders)


def test_published_contract_has_no_dangling_type_refs():
    """活树硬零：入库契约里 out/in 引用的每个 interface 名都必须落 import。"""
    with open(CONTRACT, encoding="utf-8") as f:
        text = f.read()
    # 覆盖面自证（禁「扫到 0 条也算绿」的假保险）：每一条契约条目行都必须被 `_ENTRY` 吃下，
    # 或显式是「无 override」的裸条（`'x.y': ActionContractEntry`，现查 1 条＝
    # `notification.conversations`，无 in/out 精确型 ⇒ 本闸对它无话可说，不算漏扫）。
    entry_lines = re.findall(
        r"^\s*'[a-z_]+(?:\.[a-z_]+)+':\s*ActionContractEntry.*$", text, re.M
    )
    scanned = len(_ENTRY.findall(text))
    bare = [l for l in entry_lines if not re.search(r"ActionContractEntry & \{", l)]
    assert entry_lines and scanned + len(bare) == len(entry_lines), (
        f"`_ENTRY` 覆盖面漂移：文件里有 {len(entry_lines)} 条契约条目，本闸吃下 {scanned} 条、"
        f"裸条 {len(bare)} 条——差额那几条对本闸不可见（假绿）"
    )
    offenders = _dangling_refs(text)
    assert not offenders, (
        "action-contract.d.ts 存在悬空类型名（被 in/out 引用却既未 import 也未本文件声明）——"
        "skipLibCheck 下三端 tsc 不会报，该位静默降为 any＝契约撒谎："
        + "; ".join(f"{a} → {n}" for a, n in offenders)
    )


def test_collector_anchor_requires_non_dto_names_too():
    """禁回潮锚点：生成器收集器必须同时认 `*DTO` 后缀**与**收割到的非 DTO 名。

    只写 `\\w+DTO` 的那版是本次事故的承载位（`ScheduleFlowCursor` 漏收）。
    """
    with open(GENERATOR, encoding="utf-8") as f:
        src = f.read()
    assert "name.endsWith('DTO')" in src, "收集器丢了 `*DTO` 无条件落 import 的 fail-fast 分支"
    assert "dtoNames.has(name)" in src, (
        "收集器不再按 extractDtos 收割名补 import——非 `DTO` 结尾的 interface 会再次悬空"
        "（2026-10-01 实测于 audit.schedule_flow 的 ScheduleFlowCursor）"
    )
    # generateDts 必须真的拿到收割集，否则上一个断言只是字符串巧合
    assert re.search(r"generateDts\([^)]*dtoNames", src, re.S), "generateDts 未接收 dtoNames 参数"


def test_checker_catches_dangling_ref_sample():
    """差分自证·必抓：复刻事故形态（引用未 import 的收割名）必须判红。"""
    sample = (
        "import type { ScheduleFlowBatchDTO } from './dtos'\n"
        "export interface ActionContractEntry { in: Record<string, unknown> out: unknown }\n"
        "export interface ActionContract {\n"
        "  'audit.schedule_flow': ActionContractEntry & { out: { batches: ScheduleFlowBatchDTO[];"
        " next_cursor: ScheduleFlowCursor | null; has_more: boolean } }\n"
        "}\n"
    )
    assert _dangling_refs(sample) == [("audit.schedule_flow", "ScheduleFlowCursor")]


def test_checker_accepts_complete_sample():
    """差分自证·零误报：名字已在 import 名单内（或本文件自声明）时不得判红。"""
    sample = (
        "import type { ScheduleFlowBatchDTO, ScheduleFlowCursor } from './dtos'\n"
        "export interface ActionContractEntry { in: Record<string, unknown> out: unknown }\n"
        "export interface ActionContract {\n"
        "  'audit.schedule_flow': ActionContractEntry & { out: { batches: ScheduleFlowBatchDTO[];"
        " next_cursor: ScheduleFlowCursor | null; rows: Record<string, never>[] } }\n"
        "}\n"
    )
    assert _dangling_refs(sample) == []


def test_string_literal_union_is_not_a_type_ref():
    """差分自证·零误报（2026-10-08 现场）：枚举字面量联合里的小写/大写值都不是类型名。

    误报形态＝`'hzf.order_list'` 的 `status?: "CLOSED" | "FAIL" | "SUCCESS"`——三枚值被当成
    悬空 interface 判红，而产物没有任何真缺陷。
    """
    sample = (
        "import type { HzfListResult, HzfOrderRow } from './dtos'\n"
        "export interface ActionContractEntry { in: Record<string, unknown> out: unknown }\n"
        "export interface ActionContract {\n"
        "  'hzf.order_list': ActionContractEntry & { in: { status?: \"CLOSED\" | \"FAIL\""
        " | \"SUCCESS\" | null; kind?: 'Warehouse' | 'Supp'; }; out: HzfListResult<HzfOrderRow> }\n"
        "}\n"
    )
    assert _dangling_refs(sample) == []


def test_strip_keeps_types_outside_literals_visible():
    """差分自证·必抓（防「剥引号把闸剥瞎」）：字符串字面量**之后**的裸悬空名仍须判红。

    若哪天引号不配对、剥成了吞到行尾，本用例就是那条绊线——它把「未声明名」放在引号段之后。
    """
    sample = (
        "import type { HzfListResult } from './dtos'\n"
        "export interface ActionContractEntry { in: Record<string, unknown> out: unknown }\n"
        "export interface ActionContract {\n"
        "  'hzf.order_list': ActionContractEntry & { in: { status?: \"CLOSED\" | \"FAIL\" };"
        " out: { rows: HzfListResult<HzfOrderCursor> } }\n"
        "}\n"
    )
    assert _dangling_refs(sample) == [("hzf.order_list", "HzfOrderCursor")]
