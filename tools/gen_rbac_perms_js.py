#!/usr/bin/env python3
# gen_rbac_perms_js.py — 由 canon.d/data.rbac.yaml 生成 admin-web 权限点清单（权限审计 AUD-P2）
#
# 为什么需要：admin-web/src/pages/RoleView.vue 此前硬编码 14 项权限点（canon 已 28 项），
#   导致 11 个权限点无法通过角色管理页授予任何角色 —— 前端清单与 canon 双源漂移。
#   本生成器让前端清单成为 canon 的**派生**，杜绝再次漂移。
#
# 单一事实源 = canon.d/data.rbac.yaml（经 canon_schema 校验）：
#   all_perms → 清单全集；perm_desc → 中文语义（label）。
#   分组（group）为**展示语义**，人写在下方 PERM_GROUPS（与 gen_rbac_docs.py 的 ROLE_GROUPS 同类性质，
#   非权限语义，不入 canon）。
#
# 用法：python tools/gen_rbac_perms_js.py            # 写盘
#      python tools/gen_rbac_perms_js.py --stdout   # 只打印（守卫比对用）
import os
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO_ROOT, "admin-web", "src", "api", "rbac-perms.generated.ts")

# 展示分组顺序
PERM_GROUP_ORDER = [
    "组织权限",
    "任务处置",
    "审批中心",
    "系统数据",
    "平台管理",
    "个人资料",
]

# 权限点 → 展示分组（覆盖 all_perms 全集；缺项由 render() fail-loud 拦截）
PERM_GROUPS = {
    "组织权限": ["team.view", "member.manage", "role.manage", "admin.login"],
    "任务处置": ["task.manage"],
    "审批中心": ["approval.view"],
    "系统数据": ["backup.manage"],
    # 平台层点：仅 scope=platform 的系统管理员角色持有，租户档角色一律不授
    "平台管理": [
        "platform.tenant.manage",
        "platform.account.manage",
        "platform.config.manage",
        "platform.audit.view",
        "platform.impersonate",
    ],
    # C 端点：仅本人范围，不进租户后台业务分组
    "个人资料": ["user.profile"],
}


def _load_rbac():
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    return load_canon().data.rbac


def render() -> str:
    rbac = _load_rbac()
    all_perms = list(rbac.all_perms or [])
    desc = dict(rbac.perm_desc or {})
    if not all_perms:
        raise RuntimeError("canon.d/data.rbac.yaml 未读到 all_perms，生成中止（fail-loud）")

    # 分组覆盖校验：每个权限点必须恰好归属一个分组
    grouped = {}
    for group in PERM_GROUP_ORDER:
        for key in PERM_GROUPS.get(group, []):
            if key in grouped:
                raise RuntimeError(f"权限点 {key} 在多个分组中重复出现，生成中止")
            grouped[key] = group
    missing = [p for p in all_perms if p not in grouped]
    if missing:
        raise RuntimeError(f"以下权限点未在 PERM_GROUPS 中登记分组，生成中止：{missing}")
    stale = [k for k in grouped if k not in all_perms]
    if stale:
        raise RuntimeError(f"PERM_GROUPS 登记了 canon 中不存在的权限点（已下线？），生成中止：{stale}")

    lines = []
    lines.append("// 机器生成 · 禁止手改 · 由 tools/gen_rbac_perms_js.py 从 canon.d/data.rbac.yaml 生成")
    lines.append("// 单一事实源 = canon.d/data.rbac.yaml（经 canon_schema 校验）。")
    lines.append("// 消费方：admin-web/src/pages/RoleView.vue（角色权限点勾选清单）。")
    lines.append("// 改 RBAC → 改 canon.d/data.rbac.yaml → 跑 python tools/canon_orchestrator.py --all。")
    lines.append("")
    lines.append("export interface PermItem {")
    lines.append("  /** 权限点标识（与后端 ACTION_META.perms 同源） */")
    lines.append("  key: string")
    lines.append("  /** 中文语义（来自 canon perm_desc） */")
    lines.append("  label: string")
    lines.append("  /** 展示分组 */")
    lines.append("  group: string")
    lines.append("}")
    lines.append("")
    lines.append("/** 分组展示顺序 */")
    lines.append("export const PERM_GROUP_ORDER: string[] = [")
    for group in PERM_GROUP_ORDER:
        lines.append(f'  "{group}",')
    lines.append("]")
    lines.append("")
    lines.append(f"/** 全量权限点清单（{len(all_perms)} 项，覆盖 canon all_perms 全集） */")
    lines.append("export const PERM_ITEMS: PermItem[] = [")
    for group in PERM_GROUP_ORDER:
        for key in PERM_GROUPS.get(group, []):
            label = desc.get(key) or key
            lines.append(f'  {{ key: "{key}", label: "{label}", group: "{group}" }},')
    lines.append("]")
    lines.append("")
    return "\n".join(lines)


def main():
    content = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(content)
        return
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    print(f"✅ {os.path.relpath(OUT, REPO_ROOT)}")


if __name__ == "__main__":
    main()
