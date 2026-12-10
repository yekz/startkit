# gen_collections_js.py — 由 canon.yaml 的 data.collections 派生集合注册表清单
#
# 把「集合注册表单一事实源」下沉到代码：canon 是权威源，本脚本渲染成 server 端
# 可直接 require 的 CJS 模块（BACKUP_COLLECTIONS / BUSINESS_COLLECTIONS）。
# 生成物 = server/app/utils/canon-collections.generated.cjs，标「禁止手改」。
#
# 为什么必须单源：盘点白名单与手动导出白名单一旦各写一份，就会与 canon 各说各话——
# 新集合漏登记不会以「缺失」形式出现，属完全无感知的登记缺口。清单取值一律来自
# canon 的 Collection.backup / Collection.business_export 布尔标记，代码只 require 不内联。
#
# 口径：
#   · 线上备份腿＝整库 mysqldump（scripts/deploy-ecs.sh::db_backup 与
#     server/app/tasks/daily_backup.task.ts），不按本清单逐集合导出 ⇒ BACKUP_COLLECTIONS
#     不承担「备份覆盖」语义，也不存在「漏项丢数据」这一后果。
#   · BACKUP_COLLECTIONS 承担的是**业务态集合盘点白名单**语义：代码经 col() 用到的集合
#     必须在此登记，否则须在 tests/test_structural_governance.py 的例外清单里具名
#     （临时/系统态，或另有专用备份腿）。
#
# 消费方：server/app/services/admin-backup.ts（BUSINESS_COLLECTIONS 导出/导入白名单）。
#   BACKUP_COLLECTIONS 无代码消费方，消费方＝守卫与文档（盘点白名单口径）。
#
# 守护闸门（tests/test_structural_governance.py G-2 集合衍生）：
#   ① 新鲜度  ：G2_GEN_DOMAINS「集合」行逐行比对，有 diff 即红（禁手改生成物 / 禁忘重生成）
#   ② 反回归  ：test_g2_*_collection_array_duplicate 禁业务代码内联集合清单副本
#               （`['users','teams',...]` 式，须等于 canon 派生集合集才判为副本）。
#                  —— 见 docs/system/待办.md「G-2 反回归族扫描面失效」
#
# 用法：python tools/gen_collections_js.py            # 写入生成物
#      python tools/gen_collections_js.py --stdout   # 只打印（闸门比对用，不落盘）
import os
import re
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTS = [
    # 服务端（Adonis）复用同一 SSOT：CJS 格式经 createRequire 加载（server 为 ESM）。
    os.path.join(REPO_ROOT, "server", "app", "utils", "canon-collections.generated.cjs"),
]


def render():
    """把 canon 的 data.collections 渲染为 JS 文本。纯函数、无副作用、无时间戳（保证可重复比对）。

    返回 (text, backup_list, business_list)。
    """
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    cols = load_canon().data.collections
    if not cols:
        sys.exit("canon.yaml data.collections 未解析到集合")

    backup = sorted(n for n, c in cols.items() if c.backup)
    business = sorted(n for n, c in cols.items() if c.business_export)

    def arr(name, items):
        L = ["const %s = [" % name]
        for it in items:
            L.append("  %r," % it)
        L.append("];")
        return "\n".join(L)

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_collections_js.py 从 canon.yaml 的 data.collections 生成")
    L.append("// 单一事实源 = canon.yaml 的 Collection.backup / Collection.business_export 标记（经 canon_schema 校验）。")
    L.append("// 改盘点白名单/导出口径 → 改 canon.yaml → 跑 python tools/gen_collections_js.py。")
    L.append("// 消费方：BUSINESS_COLLECTIONS = server/app/services/admin-backup.ts（导出/导入白名单）；")
    L.append("//        BACKUP_COLLECTIONS = 业务态盘点白名单，无代码消费方（消费方＝守卫与文档；")
    L.append("//        线上备份腿＝整库 mysqldump，不按本清单逐集合导出）。")
    L.append("'use strict';")
    L.append("")
    L.append(arr("BACKUP_COLLECTIONS", backup))
    L.append("")
    L.append(arr("BUSINESS_COLLECTIONS", business))
    L.append("")
    L.append("module.exports = { BACKUP_COLLECTIONS, BUSINESS_COLLECTIONS };")
    L.append("")
    return "\n".join(L), backup, business


def render_cjs():
    """服务端（ESM）可用的 CJS 包装：内容与 API 侧生成物完全一致，仅扩展名 .cjs
    （server 为 ESM，`import` 一个 .js 会被按 ESM 解析而报错；.cjs 可被 createRequire 加载）。"""
    text, backup, business = render()
    return text, backup, business


def main():
    text, backup, business = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return
    for out in OUTS:
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        print("written: %s" % os.path.relpath(out, REPO_ROOT))
    print("ok: backup=%d business=%d (双份生成物内容一致)" % (len(backup), len(business)))


if __name__ == "__main__":
    main()
