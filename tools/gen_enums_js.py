# gen_enums_js.py — 由 canon.yaml 的 data.enums 生成枚举常量（VALUES / TERMINAL / DESC）
#
# 生成目标（三端 + 跨端类型共享同一份 canon 枚举）：
#   - server/app/canon-enums.generated.ts                      （ESM TS，server 端 import）
#   - admin-web/src/api/canon-enums.generated.ts               （ESM TS，admin-web import）
#   - miniprogram/utils/canon-enums.generated.ts               （CJS TS，小程序 require，DESC 中文单一事实源）
#   - packages/common/canon-enums.types.ts                 （跨端 const enum 字面量联合类型）
#
# 消费方示例：
#   server：import { VALUES, DESC } from '../canon-enums.generated.js'
#   admin-web：import { VALUES, DESC } from '../api/canon-enums.generated'
#   miniprogram：const { DESC } = require('./canon-enums.generated')
#
# 守护闸门（tests/test_structural_governance.py G-2）：
#   ① 新鲜度  ：G2_GEN_DOMAINS「枚举」行比对 admin-web 产物；本脚本一次写全四端产物
#              （改 canon 后跑 `python tools/canon_orchestrator.py --all` 即同步）
#   ② 反回归  ：test_g2_*_enum_array_duplicate 禁业务代码硬编码 canon 枚举副本数组
#              （不在工作树），server 侧零覆盖 —— 见 docs/system/待办.md「G-2 反回归族扫描面失效」
#
# 用法：python tools/gen_enums_js.py            # 写入生成物
#      python tools/gen_enums_js.py --stdout   # 只打印 CJS 文本（闸门比对用，不落盘）
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_ESM_TS = os.path.join(REPO_ROOT, "admin-web", "src", "api", "canon-enums.generated.ts")
OUT_MP_CJS_TS = os.path.join(REPO_ROOT, "miniprogram", "utils", "canon-enums.generated.ts")
OUT_SERVER_TS = os.path.join(REPO_ROOT, "server", "app", "canon-enums.generated.ts")
# Tier 1：跨端共享的 const enum typings（字面量联合类型）
OUT_TYPINGS = os.path.join(REPO_ROOT, "packages", "common", "canon-enums.types.ts")


def _pascal(name: str) -> str:
    """snake_case → PascalCase（枚举名 → 类型名）。"""
    return "".join(p.capitalize() for p in name.split("_"))


def _js_str(s):
    """JSON 即合法 JS 字符串字面量（含中文/标点转义）。"""
    return json.dumps(s, ensure_ascii=False)


def _load():
    """从 canon 读取枚举数据，返回 (names, values, terminal, desc)。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    enums = load_canon().data.enums
    if not enums:
        sys.exit("canon.yaml data.enums 未解析到枚举")

    names = sorted(enums.keys())
    values = {n: [v.value for v in enums[n].values] for n in names}
    terminal = {n: enums[n].terminal for n in names if enums[n].terminal}
    desc = {n: {v.value: (v.desc or "") for v in enums[n].values} for n in names}
    return names, values, terminal, desc


def render():
    """CJS 文本（--stdout 闸门比对用），与三端产物同源。"""
    names, values, terminal, desc = _load()

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_enums_js.py 从 canon.yaml 的 data.enums 生成")
    L.append("// 单一事实源 = canon.yaml 的 data.enums（经 canon_schema 校验）。")
    L.append("// 改枚举 → 改 canon.yaml → 跑 python tools/gen_enums_js.py。")
    L.append("// 消费方：const { VALUES, TERMINAL, DESC } = require('./canon-enums.generated');")
    L.append("'use strict';")
    L.append("")
    L.append("const VALUES = {")
    for n in names:
        L.append("  %s: [%s]," % (n, ", ".join(_js_str(v) for v in values[n])))
    L.append("};")
    L.append("")
    L.append("const TERMINAL = {")
    for n in sorted(terminal):
        L.append("  %s: [%s]," % (n, ", ".join(_js_str(v) for v in terminal[n])))
    L.append("};")
    L.append("")
    L.append("const DESC = {")
    for n in names:
        L.append("  %s: {" % n)
        for v, d in desc[n].items():
            L.append("    %s: %s," % (_js_str(v), _js_str(d)))
        L.append("  },")
    L.append("};")
    L.append("")
    L.append("module.exports = { VALUES, TERMINAL, DESC };")
    L.append("")
    return "\n".join(L)


def render_esm_ts():
    """admin-web / server ESM TS 文本。

    输出：VALUES / TERMINAL / DESC（Record 泛型）+ CONST_ARRAYS / TYPES（字面量联合）。
    admin-web 消费：import { ITEM_STATUS, type ItemStatus } from '../api/canon-enums.generated';
    server 消费：import { ITEM_STATUS, type ItemStatus } from './canon-enums.generated';
    """
    names, values, terminal, desc = _load()

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_enums_js.py 生成（canon.d/data.enums.yaml 单一事实源）")
    L.append("// admin-web：import { VALUES, ITEM_STATUS, type ItemStatus } from '../api/canon-enums.generated';")
    L.append("// server：    import { VALUES, ITEM_STATUS, type ItemStatus } from './canon-enums.generated';")
    L.append("")
    L.append("export const VALUES: Record<string, string[]> = {")
    for n in names:
        L.append("  %s: [%s]," % (n, ", ".join(_js_str(v) for v in values[n])))
    L.append("};")
    L.append("")
    L.append("export const TERMINAL: Record<string, string[]> = {")
    for n in sorted(terminal):
        L.append("  %s: [%s]," % (n, ", ".join(_js_str(v) for v in terminal[n])))
    L.append("};")
    L.append("")
    L.append("export const DESC: Record<string, Record<string, string>> = {")
    for n in names:
        L.append("  %s: {" % n)
        for v, d in desc[n].items():
            L.append("    %s: %s," % (_js_str(v), _js_str(d)))
        L.append("  },")
    L.append("};")
    L.append("")
    # Tier 1：每个枚举 as const 数组 + 字面量联合类型
    L.append("// 枚举 const 数组 + 字面量联合类型（编译期类型安全）")
    for n in names:
        values_js = ", ".join(_js_str(v) for v in values[n])
        pascal = _pascal(n)
        L.append(f"export const {n.upper()} = [{values_js}] as const;")
        L.append(f"export type {pascal} = typeof {n.upper()}[number];")
        L.append("")
    return "\n".join(L)


def render_mp_cjs_ts():
    """miniprogram CJS TS 文本（require { VALUES, TERMINAL, DESC }；DESC 为小程序端中文单一事实源）。"""
    names, values, terminal, desc = _load()

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_enums_js.py 从 canon.yaml 的 data.enums 生成")
    L.append("// 单一事实源 = canon.yaml 的 data.enums（经 canon_schema 校验）。")
    L.append("// 改枚举 → 改 canon.yaml → 跑 python tools/gen_enums_js.py。")
    L.append("// 消费方：const { VALUES, TERMINAL, DESC } = require('./canon-enums.generated');")
    L.append("'use strict';")
    L.append("")
    L.append("const VALUES = {")
    for n in names:
        L.append("  %s: [%s]," % (n, ", ".join(_js_str(v) for v in values[n])))
    L.append("};")
    L.append("")
    L.append("const TERMINAL = {")
    for n in sorted(terminal):
        L.append("  %s: [%s]," % (n, ", ".join(_js_str(v) for v in terminal[n])))
    L.append("};")
    L.append("")
    L.append("const DESC = {")
    for n in names:
        L.append("  %s: {" % n)
        for v, d in desc[n].items():
            L.append("    %s: %s," % (_js_str(v), _js_str(d)))
        L.append("  },")
    L.append("};")
    L.append("")
    L.append("module.exports = { VALUES, TERMINAL, DESC };")
    L.append("")
    return "\n".join(L)


def render_typings():
    """跨端共享 TS typings：每个枚举 as const 数组 + 字面量联合类型。

    生成目标：packages/common/canon-enums.types.ts
    消费方：admin-web / miniprogram / server 三端均可 import。
    示例输出：
      export const ITEM_STATUS = ['in_stock', 'pending_dispose', 'disposed', 'lent'] as const;
      export type ItemStatus = typeof ITEM_STATUS[number];
      export const BACKUP_TYPE = ['L2', 'L2-files', 'L3', 'L3-pre'] as const;
      export type BackupType = typeof BACKUP_TYPE[number];
    """
    names, values, terminal, _desc = _load()

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_enums_js.py 生成（canon.d/data.enums.yaml 单一事实源）")
    L.append("// 跨端共享：admin-web / miniprogram / server 均可 import。")
    L.append("// 消费方示例：import { ITEM_STATUS, type ItemStatus } from '@app/common/canon-enums';")
    L.append("")

    for n in names:
        values_js = ", ".join(_js_str(v) for v in values[n])
        pascal = _pascal(n)
        L.append(f"export const {n.upper()} = [{values_js}] as const;")
        L.append(f"export type {pascal} = typeof {n.upper()}[number];")
        L.append("")

    # TERMINAL 常量（终态枚举，const enum 数组）
    if terminal:
        L.append("// 终态枚举（状态机终态集合）")
        for n in sorted(terminal):
            values_js = ", ".join(_js_str(v) for v in terminal[n])
            L.append(f"export const TERMINAL_{n.upper()} = [{values_js}] as const;")
        L.append("")

    return "\n".join(L)


def main():
    if "--stdout" in sys.argv:
        sys.stdout.write(render())
        return 0
    os.makedirs(os.path.dirname(OUT_ESM_TS), exist_ok=True)
    with open(OUT_ESM_TS, "w", encoding="utf-8", newline="\n") as f:
        f.write(render_esm_ts())
    os.makedirs(os.path.dirname(OUT_MP_CJS_TS), exist_ok=True)
    with open(OUT_MP_CJS_TS, "w", encoding="utf-8", newline="\n") as f:
        f.write(render_mp_cjs_ts())
    os.makedirs(os.path.dirname(OUT_SERVER_TS), exist_ok=True)
    with open(OUT_SERVER_TS, "w", encoding="utf-8", newline="\n") as f:
        f.write(render_esm_ts())
    # Tier 1：跨端共享 typings
    os.makedirs(os.path.dirname(OUT_TYPINGS), exist_ok=True)
    with open(OUT_TYPINGS, "w", encoding="utf-8", newline="\n") as f:
        f.write(render_typings())
    enums_count = len(_load()[0])
    print("written: %s / %s / %s / %s (%d enums)" % (
        os.path.relpath(OUT_ESM_TS, REPO_ROOT),
        os.path.relpath(OUT_MP_CJS_TS, REPO_ROOT),
        os.path.relpath(OUT_SERVER_TS, REPO_ROOT),
        os.path.relpath(OUT_TYPINGS, REPO_ROOT),
        enums_count))
    return 0


if __name__ == "__main__":
    sys.exit(main())
