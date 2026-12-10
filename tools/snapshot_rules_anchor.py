# -*- coding: utf-8 -*-
"""G-R5w 行号锚棘轮基线快照工具（2026-10-02 门禁与测试体系实现审计第二轮，老板裁 **2 甲** 配套）。

判据本体**不在这里**——直接复用 `tests/test_rules_registry.py` 的
`_test_loc_keyword_warnings`／`_anchor_key`（单源，工具与守卫不可能口径分叉）。
本工具只做一件事：把当前全仓「`test_loc` 行号锚疑似错挂」的 key 落成基线文本。

用法（门禁解释器 `~/.workbuddy/binaries/python/envs/default/bin/python3`）：
    python3 tools/snapshot_rules_anchor.py           # 只打印现值条目，零写盘
    python3 tools/snapshot_rules_anchor.py --write   # 重写基线（清掉一条锚后下压用）

**执法方**＝`tests/test_rules_registry.py::test_rules_test_loc_line_keyword_ratchet`
（基线外新增必红、基线空转必红）。本工具不判升降，所以 `--write` 前必须先看
`git diff tests/rules_test_loc_anchor_baseline.txt`——条目变多就是有人在拿工具放宽棘轮。
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for _p in (os.path.join(ROOT, "tools"), os.path.join(ROOT, "tests")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import test_rules_registry as tr  # noqa: E402  判据单源：守卫模块本体

HEADER = """# G-R5w 行号锚棘轮基线（tests/test_rules_registry.py 消费；tools/snapshot_rules_anchor.py 生成）
# 条目格式：`规则 id|test_loc 原文`。语义＝「这条锚当前确实错挂」的**存量清单**，不是豁免名单：
#   · 基线外的新错挂 ⇒ 判红（把锚点改对，或按判据口径重跑快照前先解释为什么它是真覆盖证据）；
#   · 基线内的空转条目（锚已修好、不再进警告名单）⇒ 判红，必须删条目并随批提交。
# 建线时点（2026-10-02）＝全仓 28 条，来自 WARN 档现跑打印名单逐条落盘；目标＝随纠偏批次单调下压到 0。
"""


def current_keys():
    """当前全仓错挂 key（排序去重，与守卫同一判据函数）。"""
    warnings = tr._test_loc_keyword_warnings(tr._rules())
    return sorted({tr._anchor_key(w) for w in warnings})


def main(argv):
    write = "--write" in argv[1:]
    keys = current_keys()
    if not write:
        for k in keys:
            print(k)
        print("# 现值共 %d 条（未写盘；--write 才重写基线）" % len(keys))
        return 0
    path = tr.ANCHOR_BASELINE_FILE
    with open(path, "w", encoding="utf-8") as f:
        f.write(HEADER + "\n".join(keys) + "\n")
    print("已写入 %s：%d 条" % (os.path.relpath(path, ROOT), len(keys)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
