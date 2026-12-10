# gen_holidays_js.py — 由 canon.yaml 的 data.holidays 生成
#   server/app/services/lib/canon-holidays.generated.ts        （ESM TS，export const HOLIDAYS）
#   miniprogram/utils/canon-holidays.generated.ts              （CJS，module.exports = { HOLIDAYS }）
#
# 把「中国法定节假日静态表单一事实源」下沉到代码：canon 是权威源，本脚本把它渲染成
# 两端可直接 import 的模块（HOLIDAYS：年份 → [{date, name, type}]）。
# 生成物标「禁止手改」，新鲜度由 tests/test_structural_governance.py 的 G2_GEN_DOMAINS 逐字节比对。
#
# 消费方：server/app/services/holidays.ts —— 据 HOLIDAYS 构建日期→类型 Map，不内联任何副本。
#         miniprogram/utils/holidays.ts —— 据 HOLIDAYS 构建节假日/补班/名称三张查表面，同样不内联副本。
#
# 新鲜度：产物与 canon 逐行对应、无时间戳，可重复比对；本域已入 G-2 新鲜度闸（，
#   两份产物各一条），改 canon.d/data.holidays.yaml 后忘重生成即红。
#
# 用法：python tools/gen_holidays_js.py            # 写入两份生成物
#      python tools/gen_holidays_js.py --stdout   # 只打印 server 端 TS 文本（人工核对用，不落盘）
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_SERVER_TS = os.path.join(
    REPO_ROOT, "server", "app", "services", "lib", "canon-holidays.generated.ts"
)
OUT_MP_CJS_TS = os.path.join(
    REPO_ROOT, "miniprogram", "utils", "canon-holidays.generated.ts"
)


def _js_str(s):
    """JSON 即合法 JS 字符串字面量（含中文/标点转义，双引号）。"""
    return json.dumps(s, ensure_ascii=False)


def _load_holidays():
    """canon → {年份: [按日期排序的条目]}（两份产物共用同一份数据，禁各读各的）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    holidays = load_canon().data.holidays  # dict[str, list[HolidayEntry]]
    return {y: sorted(holidays[y], key=lambda e: e.date) for y in sorted(holidays.keys())}


def _entry_js(e):
    return "{ date: %s, name: %s, type: %s }" % (
        _js_str(e.date), _js_str(e.name), _js_str(e.type)
    )


def render_ts():
    """渲染 server 端 ESM TypeScript（export const HOLIDAYS）。纯函数、无副作用、无时间戳（可重复比对）。"""
    holidays = _load_holidays()

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_holidays_js.py 从 canon.d/data.holidays.yaml 生成")
    L.append("// 单一事实源 = canon.d/data.holidays.yaml（经 canon_schema 校验）。")
    L.append("// 改节假日 → 改 canon.d/data.holidays.yaml → 跑 python tools/gen_holidays_js.py。")
    L.append("// 消费方：server/app/services/holidays.ts import { HOLIDAYS } 构建日期→类型 Map，不内联副本。")
    L.append("export interface HolidayEntry {")
    L.append("  date: string // YYYY-MM-DD")
    L.append("  name: string")
    L.append("  type: 'statutory' | 'makeup'")
    L.append("}")
    L.append("")
    L.append("export const HOLIDAYS: Record<string, HolidayEntry[]> = {")
    years = list(holidays)
    for yi, year in enumerate(years):
        objs = ", ".join(_entry_js(e) for e in holidays[year])
        comma = "," if yi < len(years) - 1 else ""
        L.append("  %s: [%s]%s" % (_js_str(year), objs, comma))
    L.append("}")
    L.append("")
    return "\n".join(L)


def render_mp():
    """渲染小程序端 CJS TS（module.exports = { HOLIDAYS }；形态同 utils/canon-enums.generated.ts）。"""
    holidays = _load_holidays()

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_holidays_js.py 从 canon.d/data.holidays.yaml 生成")
    L.append("// 单一事实源 = canon.d/data.holidays.yaml（经 canon_schema 校验）；年份 → 按日期排序的条目数组。")
    L.append("// 改节假日 → 改 canon.d/data.holidays.yaml → 跑 python tools/canon_orchestrator.py --all。")
    L.append("// 消费方：const { HOLIDAYS } = require('./canon-holidays.generated');（由 utils/holidays.ts 建查表面）")
    L.append("'use strict';")
    L.append("")
    L.append("const HOLIDAYS = {")
    for year in holidays:
        objs = ", ".join(_entry_js(e) for e in holidays[year])
        L.append("  %s: [%s]," % (_js_str(year), objs))
    L.append("};")
    L.append("")
    L.append("module.exports = { HOLIDAYS };")
    L.append("")
    return "\n".join(L)


def main():
    if "--stdout" in sys.argv:
        sys.stdout.write(render_ts())
        return
    for path, text in ((OUT_SERVER_TS, render_ts()), (OUT_MP_CJS_TS, render_mp())):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        print("written: %s" % os.path.relpath(path, REPO_ROOT))


if __name__ == "__main__":
    main()
