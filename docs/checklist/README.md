# 改动联动规则

本目录 8 份清单是 `scripts/check_change_linkage.py` 的**唯一规则源**，脚本不内置规则副本。

改任一清单会改变联动检查行为，须自测 `python3 scripts/check_change_linkage.py --staged` 不崩溃。
