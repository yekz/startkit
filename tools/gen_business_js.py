#!/usr/bin/env python3
# gen_business_js.py — 由 canon.d/data.business.yaml 生成业务阈值 JS 常量
#
# 把「业务阈值/规则单一事实源」下沉到代码：canon 是权威源，本脚本渲染成两端可直接 require
# 的 JS 模块。生成物标「禁止手改」。
#
# 消费方（#16 残骸清理实测，逐条现查，禁写未核实承诺）：
#   · **双端生成物当前均无 require 方**：
#       - `miniprogram/utils/canon-business.generated.ts`：原声明消费方 `utils/format.ts`
#         实测 `grep canon-business miniprogram/utils/format.ts` **零命中**（旧头注是失实承诺，
#       - `server/app/utils/canon-business.generated.cjs`：原消费方 ReportAggregateService.ts
#   · 按「保平台能力、只清产品面残骸」：**保留生成器与双端产物**，
#     并保留 G-2① 新鲜度闸门（`tests/test_structural_governance.py` 的 G2_GEN_DOMAINS
#     「业务阈值」两行）——日后任一端重新出现 expiry 分档消费者时直接取用，勿手写同值数组。
#     判据＝「产物与 canon 逐字节一致」仍被执行，即使暂时无人 require。
#
# 用法：python tools/gen_business_js.py            # 写入生成物
#      python tools/gen_business_js.py --stdout   # 只打印（闸门比对用，不落盘）
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTS = [
    # miniprogram 端 .ts 单一真相源（.gitignore 忽略 miniprogram/**/*.js，.ts 为源文件入库；
    # DevTools 构建时编译为 .js 供 require('./canon-business.generated') 解析）
    os.path.join(REPO_ROOT, "miniprogram", "utils", "canon-business.generated.ts"),
    # server 端（AdonisJS ESM）经 createRequire 取同一份阈值；.cjs 与 canon-collections.generated.cjs 同范式
    os.path.join(REPO_ROOT, "server", "app", "utils", "canon-business.generated.cjs"),
]


def render() -> str:
    """把 canon 的 data.business 渲染为 JS 文本。纯函数、无副作用、无时间戳（保证可重复比对）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    b = load_canon().data.business
    lines = [
        "// 由 tools/gen_business_js.py 生成（canon.d/data.business.yaml 单一事实源），禁止手改",
        "module.exports = {",
        f"  expiryAlertDays: {int(b.expiryAlertDays)},",
        f"  expiryBuckets: {list(b.expiryBuckets)},",
        "};",
        "",
    ]
    return "\n".join(lines)


def main() -> int:
    text = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return 0
    for p in OUTS:
        with open(p, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        print(f"已生成 {os.path.relpath(p, REPO_ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
