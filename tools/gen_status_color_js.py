# gen_status_color_js.py — 由 canon.d/design.yaml 的 design.statusColor 生成「业务 status → s-tag 语义档」单源表
#
# 单一事实源 = canon.d/design.yaml `statusColor`（经 canon_schema 校验）。
#   改色档 → 改 design.yaml → 跑 python tools/canon_orchestrator.py --all
#
# 生成目标：
#   - miniprogram/utils/canon-status-color.generated.ts   （CJS TS，小程序 require）
#
# 消费方示例：
#   const { STATUS_SLOT, slotOf } = require('../../utils/canon-status-color.generated');
#   const cls = slotOf('leave_status', row.status);               // 逐行取档，未知值返回 'default'
#
# 执法闸门：
#   ① 新鲜度  ：tests/test_structural_governance.py G2_GEN_DOMAINS「状态色档」行比对产物
#   ② 契约对账：tests/test_ui_status_color_single_source.py G-USC-1..7
#              （枚举双向一致 / 档值域对账 s-tag / token 名对账 _base.wxss / 端上禁第二套映射 / 语义色裸兜底值零命中）
#
# 用法：python tools/gen_status_color_js.py            # 写入生成物
#      python tools/gen_status_color_js.py --stdout   # 只打印 CJS 文本（闸门比对用，不落盘）
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_MP_CJS_TS = os.path.join(REPO_ROOT, "miniprogram", "utils", "canon-status-color.generated.ts")


def _js_str(s):
    """JSON 即合法 JS 字符串字面量。"""
    return json.dumps(s, ensure_ascii=False)


def _load():
    """从 canon 读取 statusColor，返回 (slots, slot_tokens, map)。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    sc = load_canon().design.statusColor
    if not sc.slots:
        sys.exit("canon.d/design.yaml 未解析到 statusColor.slots")
    slot_tokens = {slot: {"fg": t.fg, "bg": t.bg} for slot, t in sc.slotTokens.items()}
    return list(sc.slots), slot_tokens, {k: dict(v) for k, v in sc.map.items()}


def render():
    """CJS 文本（与盘上产物逐字同源）。"""
    slots, slot_tokens, mapping = _load()

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_status_color_js.py 从 canon.d/design.yaml statusColor 生成")
    L.append("// 单一事实源 = canon.d/design.yaml `statusColor`（业务 status 枚举 → s-tag 语义档 单源表，R-UI-1）。")
    L.append("// 改色档 → 改 design.yaml → 跑 python tools/canon_orchestrator.py --all。")
    L.append("// 消费方：const { STATUS_SLOT, STATUS_TOKEN, slotOf } = require('./canon-status-color.generated');")
    L.append("'use strict';")
    L.append("")
    L.append("// s-tag properties.status 值域（档位的唯一合法集合）")
    L.append("const SLOTS = [%s];" % ", ".join(_js_str(s) for s in slots))
    L.append("")
    L.append("// 枚举名 → 枚举值 → s-tag 语义档")
    L.append("const STATUS_SLOT: Record<string, Record<string, string>> = {")
    for enum_name in sorted(mapping):
        L.append("  %s: {" % enum_name)
        for value, slot in mapping[enum_name].items():
            L.append("    %s: %s," % (_js_str(value), _js_str(slot)))
        L.append("  },")
    L.append("};")
    L.append("")
    L.append("// 语义档 → token 名（渲染值由主题 wxss 决定；default 档无 token＝不加色）")
    L.append("const STATUS_TOKEN = {")
    for slot in slots:
        t = slot_tokens.get(slot) or {}
        fg = _js_str(t["fg"]) if t.get("fg") else "null"
        bg = _js_str(t["bg"]) if t.get("bg") else "null"
        L.append("  %s: { fg: %s, bg: %s }," % (_js_str(slot), fg, bg))
    L.append("};")
    L.append("")
    L.append("/** 取档：枚举名 + 状态值 → s-tag status；未知组合回落 'default'（禁静默落成他档）。 */")
    L.append("function slotOf(enumName: string, value: string | number | null | undefined): string {")
    L.append("  var byValue: Record<string, string> | undefined =")
    L.append("    (STATUS_SLOT as Record<string, Record<string, string>>)[enumName];")
    L.append("  if (!byValue) return 'default';")
    L.append("  var slot = byValue[String(value)];")
    L.append("  return slot || 'default';")
    L.append("}")
    L.append("")
    L.append("module.exports = { SLOTS, STATUS_SLOT, STATUS_TOKEN, slotOf };")
    L.append("")
    return "\n".join(L)


def main():
    if "--stdout" in sys.argv:
        sys.stdout.write(render())
        return 0
    os.makedirs(os.path.dirname(OUT_MP_CJS_TS), exist_ok=True)
    with open(OUT_MP_CJS_TS, "w", encoding="utf-8", newline="\n") as f:
        f.write(render())
    print("written: %s (%d enums)" % (
        os.path.relpath(OUT_MP_CJS_TS, REPO_ROOT),
        len(_load()[2])))
    return 0


if __name__ == "__main__":
    sys.exit(main())
