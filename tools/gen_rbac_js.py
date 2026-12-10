# gen_rbac_js.py — 由 canon.yaml 的 data.rbac 生成 server/app/utils/canon-rbac.ts
#
# 把「RBAC 权限体系单一事实源」下沉到代码：canon 是权威源，本脚本把它渲染成 server 端
# 可直接 import 的 TS 模块（ALL_PERMS / ROLE_LEVEL / MEMBER_FALLBACK_PERMS / BUILTIN_ROLES）。
# 生成物标「禁止手改」。
#
# 消费方：server 端 `../utils/canon-rbac.js`（即本生成物）；admin-web / 小程序另有各自的派生副本。
#
# 守护闸门：
#   ① 新鲜度  ：G-2①（tests/test_structural_governance.py 的 G2_GEN_DOMAINS「RBAC」行）逐行比对，
#              有 diff 即红（禁手改生成物 / 禁忘重生成）
#   ② 反回归  ：test_g2_*_rbac_array_duplicate 禁业务代码内联 RBAC 副本数组
#              （ALL_PERMS / MEMBER_FALLBACK_PERMS.manager|staff 全量集合）。
#                 —— 见 docs/system/待办.md「G-2 反回归族扫描面失效」
#
# 用法：python tools/gen_rbac_js.py            # 写入生成物
#      python tools/gen_rbac_js.py --stdout   # 只打印（闸门比对用，不落盘）
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_SERVER_TS = os.path.join(REPO_ROOT, "server", "app", "utils", "canon-rbac.ts")


def _js_str(s):
    """JSON 即合法 JS 字符串字面量（含中文/标点转义，双引号）。"""
    return json.dumps(s, ensure_ascii=False)


def _arr(items):
    """渲染字符串数组为可读多行 JS 字面量。"""
    if not items:
        return "[]"
    return "[\n" + "".join("  %s,\n" % _js_str(it) for it in items) + "]"


def render():
    """把 canon 的 data.rbac 渲染为 JS 文本。纯函数、无副作用、无时间戳（保证可重复比对）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    rb = load_canon().data.rbac

    # ROLE_LEVEL：{ owner: 3, manager: 2, staff: 1 }（双引号键，合法 JS）
    role_level = _js_str({k: v for k, v in rb.role_level.items()})

    # MEMBER_FALLBACK_PERMS：{ manager: [...], staff: [...] }
    fallback_obj = "{\n" + "".join(
        "  %s: %s,\n" % (_js_str(role), _arr(perms))
        for role, perms in rb.member_fallback_perms.items()
    ) + "}"

    # BUILTIN_ROLES：[{ _id, name, permissions, builtin, desc }, ...]
    # 字段 id 在 canon 里（pydantic 不允许 _ 前缀字段），生成时映射回 _id 与原 role.js 一致。
    roles = []
    for r in rb.builtin_roles:
        roles.append({
            "_id": r.id,
            "name": r.name,
            "permissions": r.permissions,
            "builtin": r.builtin,
            "scope": r.scope,
            "desc": r.desc,
        })
    builtin = _js_str(roles)

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_rbac_js.py 从 canon.yaml 的 data.rbac 生成")
    L.append("// 单一事实源 = canon.yaml 的 data.rbac（经 canon_schema 校验）。")
    L.append("// 改 RBAC → 改 canon.yaml → 跑 python tools/gen_rbac_js.py。")
    L.append("// 消费方：const { ALL_PERMS, ROLE_LEVEL, MEMBER_FALLBACK_PERMS, BUILTIN_ROLES }")
    L.append("//          = require('./canon-rbac.generated');")
    L.append("'use strict';")
    L.append("")
    L.append("const ALL_PERMS = %s;" % _arr(list(rb.all_perms)))
    L.append("")
    L.append("const ROLE_LEVEL = %s;" % role_level)
    L.append("")
    L.append("const MEMBER_FALLBACK_PERMS = %s;" % fallback_obj)
    L.append("")
    L.append("const BUILTIN_ROLES = %s;" % builtin)
    L.append("")
    L.append("module.exports = { ALL_PERMS, ROLE_LEVEL, MEMBER_FALLBACK_PERMS, BUILTIN_ROLES };")
    L.append("")
    return "\n".join(L)


def render_ts():
    """与 render() 同源，渲染 server 端 ESM TypeScript（AdonisJS 消费）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    rb = load_canon().data.rbac

    all_perms = list(rb.all_perms)

    role_level = _js_str({k: v for k, v in rb.role_level.items()})

    fallback_obj = "{\n" + "".join(
        "  %s: %s,\n" % (_js_str(role), _arr(perms))
        for role, perms in rb.member_fallback_perms.items()
    ) + "}"

    # BUILTIN_ROLES：canon 字段 id → 生成物字段 id（关系型主键直接透传）。
    roles = []
    for r in rb.builtin_roles:
        permissions = "\n".join("  %s," % _js_str(p) for p in r.permissions)
        if permissions:
            permissions = "\n" + permissions + "\n"
        roles.append(
            "  { id: %s, name: %s, permissions: [%s], builtin: true, scope: %s, desc: %s },"
            % (_js_str(r.id), _js_str(r.name), permissions, _js_str(r.scope), _js_str(r.desc))
        )
    builtin = "[\n" + "\n".join(roles) + "\n]"

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_rbac_js.py 从 canon.d/data.rbac.yaml 生成")
    L.append("// 单一事实源 = canon.d/data.rbac.yaml（经 canon_schema 校验）。")
    L.append("// 改 RBAC → 改 canon.d/data.rbac.yaml → 跑 python tools/gen_rbac_js.py。")
    L.append("")
    L.append("export const ALL_PERMS = %s as const" % _arr(all_perms))
    L.append("export type AllPerm = (typeof ALL_PERMS)[number]")
    L.append("")
    L.append("export const ROLE_LEVEL: Record<string, number> = %s" % role_level)
    L.append("")
    L.append("export const MEMBER_FALLBACK_PERMS: Record<string, AllPerm[]> =")
    L.append(fallback_obj)
    L.append("")
    L.append("export interface BuiltinRole {")
    L.append("  id: string              // role_builtin_xxx 唯一标识（与 canon 一致）")
    L.append("  name: string")
    L.append("  permissions: AllPerm[]")
    L.append("  builtin: true")
    L.append('  scope: "platform" | "tenant" | "c"  // 准入分层：后台域判定单源，禁按角色名判')
    L.append("  desc: string")
    L.append("}")
    L.append("")
    L.append("export const BUILTIN_ROLES: BuiltinRole[] = %s" % builtin)
    L.append("")
    return "\n".join(L)


def main():
    text = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return
    # （Phase 1 归档改造：）

    # server 端 ESM TS 产物（消费方 server/app/utils/canon-rbac.ts）
    ts_text = render_ts()
    os.makedirs(os.path.dirname(OUT_SERVER_TS), exist_ok=True)
    with open(OUT_SERVER_TS, "w", encoding="utf-8", newline="\n") as f:
        f.write(ts_text)
    print("written: %s (%d perms, %d roles)" % (
        os.path.relpath(OUT_SERVER_TS, REPO_ROOT), len(rb_count()), len(rb_roles())))

    # server 端 ESM TS 产物（消费方 server/app/utils/canon-rbac.ts）
    ts_text = render_ts()
    os.makedirs(os.path.dirname(OUT_SERVER_TS), exist_ok=True)
    with open(OUT_SERVER_TS, "w", encoding="utf-8", newline="\n") as f:
        f.write(ts_text)
    print("written: %s (%d perms, %d roles)" % (
        os.path.relpath(OUT_SERVER_TS, REPO_ROOT), len(rb_count()), len(rb_roles())))


def rb_count():
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    return list(load_canon().data.rbac.all_perms)


def rb_roles():
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    return list(load_canon().data.rbac.builtin_roles)


if __name__ == "__main__":
    main()
