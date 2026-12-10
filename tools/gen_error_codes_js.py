# gen_error_codes_js.py — 由 canon.yaml 的 data.error_codes 生成错误码常量
#
# 生成目标（三端共享同一份 canon 错误码 + 默认文案）：
#   - miniprogram/utils/canon-error-codes.generated.ts        （CommonJS TS，小程序 DevTools 编译后 require）
#   - admin-web/src/api/canon-error-codes.generated.ts        （ESM TS，admin-web import）
#   - server/app/services/lib/canon-error-codes.generated.ts  （ESM TS，AdonisJS 后端 import）
#     server 侧消费方 = server/app/services/util.ts 的 err 工厂默认文案——文案一律取本生成物，
#     禁在 util.ts 内联副本（副本与 canon 逐条不等价会让错误码断言大面积失真且无人拦截）。
#
# 消费方示例：
#   小程序：const { DEFAULT_MESSAGES, ERROR_CODES } = require('./canon-error-codes.generated');
#   admin-web：import { DEFAULT_MESSAGES, ERROR_CODES } from '../api/canon-error-codes.generated';
#
# 守护闸门：
#   ① 新鲜度  ：G-2①（tests/test_structural_governance.py 的 G2_GEN_DOMAINS「错误码」行）逐行比对，
#              有 diff 即红（禁手改生成物 / 禁忘重生成）
#   ② 反回归  ：new ApiError(NUM) 的 NUM 必须 ∈ canon 错误码集（禁硬编码错误码字面量）。
#                 server 侧零覆盖 —— 见 docs/system/待办.md「G-2 反回归族扫描面失效」
#
# 用法：python tools/gen_error_codes_js.py            # 写入生成物
#      python tools/gen_error_codes_js.py --stdout   # 只打印 CJS 文本（闸门比对用，不落盘）
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# CJS 文本可复用于小程序 .ts（module.exports 语法对 TS 合法，DevTools 编译）
OUTS_CJS = [
    os.path.join(REPO_ROOT, "miniprogram", "utils", "canon-error-codes.generated.ts"),
]
OUTS_ESM_TS = [
    os.path.join(REPO_ROOT, "admin-web", "src", "api", "canon-error-codes.generated.ts"),
    # 新后端（AdonisJS）消费：server/app/services/util.ts 的 err 工厂默认值
    os.path.join(REPO_ROOT, "server", "app", "services", "lib", "canon-error-codes.generated.ts"),
]


def _js_str(s):
    """JSON 即合法 JS 字符串字面量（含中文/标点转义，双引号）。"""
    return json.dumps(s, ensure_ascii=False)


def _obj(items):
    """渲染 { key: value }（key 已为 JS 字面量，value 为 _js_str 结果）。"""
    if not items:
        return "{}"
    return "{\n" + "".join("  %s: %s,\n" % (k, v) for k, v in items) + "}"


def _load():
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    return list(load_canon().data.error_codes)


def render():
    """CJS 文本（后端 .js / 小程序 .ts 共用）。与历史输出逐字节兼容。"""
    ec = _load()

    # DEFAULT_MESSAGES：{ 0: '成功', 400: '参数错误', ... }（数字键，合法 JS）
    default_messages = _obj(
        (_js_str(e.code), _js_str(e.message)) for e in ec
    )
    # ERROR_CODES：{ ok: 0, badRequest: 400, ... }（语义键 → 错误码）
    error_codes = _obj(
        (_js_str(e.key), _js_str(e.code)) for e in ec
    )

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_error_codes_js.py 从 canon.yaml 的 data.error_codes 生成")
    L.append("// 单一事实源 = canon.yaml 的 data.error_codes（经 canon_schema 校验）。")
    L.append("// 改错误码 → 改 canon.yaml → 跑 python tools/gen_error_codes_js.py。")
    L.append("// 消费方：const { DEFAULT_MESSAGES, ERROR_CODES }")
    L.append("//          = require('./canon-error-codes.generated');")
    L.append("'use strict';")
    L.append("")
    L.append("// 错误码 → 默认文案映射（单一事实源：canon.yaml data.error_codes）")
    L.append("const DEFAULT_MESSAGES = %s;" % default_messages)
    L.append("")
    L.append("// 语义键 → 错误码映射（单一事实源：canon.yaml data.error_codes）")
    L.append("const ERROR_CODES = %s;" % error_codes)
    L.append("")
    L.append("module.exports = { DEFAULT_MESSAGES, ERROR_CODES };")
    L.append("")
    return "\n".join(L)


def render_esm_ts():
    """admin-web ESM TS 文本（import { DEFAULT_MESSAGES, ERROR_CODES }）。"""
    ec = _load()
    default_messages = _obj(
        (_js_str(e.code), _js_str(e.message)) for e in ec
    )
    error_codes = _obj(
        (_js_str(e.key), _js_str(e.code)) for e in ec
    )

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_error_codes_js.py 生成（canon.d/data.error_codes.yaml 单一事实源）")
    L.append("// ESM TS 消费方：import { DEFAULT_MESSAGES, ERROR_CODES } from './canon-error-codes.generated.js';")
    L.append("//   （admin-web/src/api/ 与 server/app/services/lib/ 共用同一份文本）")
    L.append("")
    L.append("// 错误码 → 默认文案映射（单一事实源：canon.d/data.error_codes.yaml）")
    L.append("export const DEFAULT_MESSAGES: Record<number, string> = %s;" % default_messages)
    L.append("")
    L.append("// 语义键 → 错误码映射（单一事实源：canon.d/data.error_codes.yaml）")
    L.append("export const ERROR_CODES: Record<string, number> = %s;" % error_codes)
    L.append("")
    return "\n".join(L)


def main():
    if "--stdout" in sys.argv:
        sys.stdout.write(render())
        return 0
    text = render()
    for out in OUTS_CJS:
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    esm_text = render_esm_ts()
    for out in OUTS_ESM_TS:
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w", encoding="utf-8", newline="\n") as f:
            f.write(esm_text)
    print("written: %s (%d error codes)" % (
        " / ".join(
            os.path.relpath(p, REPO_ROOT) for p in (OUTS_CJS + OUTS_ESM_TS)
        ),
        len(_load())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
