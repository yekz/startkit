# gen_rbac_docs.py — 由 canon.yaml 的 data.rbac 渲染「权限清单-内置角色模板」GEN:BLOCK rbac_roles 块
#
# RBAC 权限体系单一事实源 = canon.d/data.rbac.yaml（经 canon_schema 校验），
# 本脚本渲染成可读文档（权限点全表/角色等级/内置角色模板/兜底/矩阵）。
# 户籍模式：docs/prd/权限清单-内置角色模板.md 是空壳户籍（含 GEN:BLOCK rbac_roles），
# 本脚本只提供 render() 返回块内容，由 build_docs 编译注入 docs_dist/prd/...；
# G-2 守卫（test_g2_rbac_docs_fresh）比对 GEN:BLOCK 块内文与 render() 新鲜度。
# 关键设计约束（老板专属不可委派等）为架构决策常量，内嵌本生成器模板。
#
# 用法：python tools/gen_rbac_docs.py            # 触发 build_docs 编译（注入户籍）
#      python tools/gen_rbac_docs.py --stdout   # 只打印块内容（守卫比对用，不落盘）
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 角色等级中文名映射（展示用；等级值来自 canon role_level）
ROLE_NAMES = {"owner": "老板", "manager": "店长", "staff": "店员"}

# 架构决策约束（人写语义，非 yaml 可派生；随权限体系变更时同步修改）
CONSTRAINTS = [
    ("**老板专属不可委派**", "`member.manage` / `role.manage` / `backup.manage` 对应端点走 `requireOwner*` 强校验老板身份，不通过 `requirePerm` 委派（店长拿不到，即使授权记录误配也无效）"),
    ("**leave.supervise 是精确权限点**", "不进 manager 兜底，只有显式授予 `role_builtin_supervisor` 的用户才可复核 >1 天请假（防止所有店长变相成为区域主管）"),
    ("**作用域绑定**", "权限模板（roles）不绑店；店铺范围由 `user_role_teams.team_ids` 决定（空数组 = 全店）"),
    ("**owner 特判**", "店铺 `owner_id` 或成员 `role=owner` 直接拥有全部权限点"),
]

# 角色模板能力域分组（人写展示语义：权限点 ∈ canon 角色 permissions）
# 〔A〕恢复 manager／staff 两枚**成员角色模板**分组（它们不是老板，
ROLE_GROUPS = {
    "role_builtin_owner": [
        ("组织权限", ["team.view", "role.manage", "admin.login"]),
        ("任务处置", ["task.manage"]),
        ("审批中心", ["approval.view"]),
        ("系统数据", ["backup.manage"]),
    ],
    "role_builtin_manager": [
        ("组织权限", ["team.view"]),
        ("任务处置", ["task.manage"]),
        ("审批中心", ["approval.view"]),
    ],
    "role_builtin_staff": [
        ("组织权限", ["team.view"]),
        ("审批中心", ["approval.view"]),
    ],
}


def render():
    """把 canon 的 data.rbac 渲染为完整 Markdown。纯函数、无副作用、无时间戳（可重复比对）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    rb = load_canon().data.rbac

    perms = list(rb.all_perms)
    desc = rb.perm_desc or {}
    role_level = rb.role_level
    fallback = rb.member_fallback_perms
    roles = rb.builtin_roles

    L = []
    L.append("# 系统内置角色模板 · 权限清单")
    L.append("")
    L.append("> **机器生成 · 禁止手改**：由 `tools/gen_rbac_docs.py` 从 `canon.d/data.rbac.yaml` 生成（单一事实源）。")
    L.append("> 更新方式：改 `canon.d/data.rbac.yaml` → 跑 `python tools/canon_orchestrator.py --all`（或 `python tools/gen_rbac_docs.py`）。")
    L.append("> 角色模型：`roles`（平台级权限模板）→ `user_role_teams`（人-角色-店授权）→ `hasPermission` 判定。")
    L.append("")
    L.append("---")
    L.append("")
    L.append("## 一、角色等级")
    L.append("")
    L.append("| 角色 | 等级值 | 说明 |")
    L.append("|---|---|---|")
    for rid, lv in role_level.items():
        L.append(f"| {ROLE_NAMES.get(rid, rid)} | {lv} | {'最高级' if lv == 3 else ('本店业务管理' if lv == 2 else '日常操作')} |")
    L.append("")
    L.append("---")
    L.append("")
    L.append(f"## 二、权限点全表（{len(perms)} 项）")
    L.append("")
    L.append("| # | 权限点 | 语义 |")
    L.append("|---|---|---|")
    for i, p in enumerate(perms, 1):
        L.append(f"| {i} | `{p}` | {desc.get(p, '—')} |")
    L.append("")
    L.append("---")
    L.append("")
    L.append(f"## 三、内置角色模板（{len(roles)} 个）")
    L.append("")
    for r in roles:
        if r.id == "role_builtin_owner":
            L.append(f"### 👑 {r.name} `{r.id}`（等级 {role_level.get('owner', 3)}）")
        elif r.id == "role_builtin_manager":
            L.append(f"### 🧑‍💼 {r.name} `{r.id}`（等级 {role_level.get('manager', 2)}）")
        elif r.id == "role_builtin_staff":
            L.append(f"### 🧑‍🔧 {r.name} `{r.id}`（等级 {role_level.get('staff', 1)}）")
        elif r.id == "role_builtin_supervisor":
            L.append(f"### 🗺️ {r.name} `{r.id}`（区域授权 · 跨店统筹）")
        else:
            L.append(f"### {r.name} `{r.id}`")
        L.append(f"**{r.desc}**。")
        L.append("")
        L.append(f"权限 {len(r.permissions)} 项：")
        L.append("")
        groups = ROLE_GROUPS.get(r.id)
        if groups:
            # 按能力域分组展示（人写分组语义；权限点集合与 canon 一致）
            L.append("| 能力域 | 权限点 |")
            L.append("|---|---|")
            for gname, gperms in groups:
                L.append(f"| {gname} | {' / '.join(f'`{p}`' for p in gperms)} |")
        else:
            L.append("| 权限点 |")
            L.append("|---|")
            for p in r.permissions:
                L.append(f"| `{p}` |")
        L.append("")
    L.append("---")
    L.append("")
    L.append("## 四、关键设计约束")
    L.append("")
    L.append("1. " + "；\n2. ".join(f"**{t}**：{c}" for t, c in CONSTRAINTS) + "。")
    L.append("")
    L.append("---")
    L.append("")
    L.append("## 五、成员兜底权限（MEMBER_FALLBACK_PERMS）")
    L.append("")
    L.append("当成员无显式角色授权时的兜底（用于成员列表场景展示）：")
    L.append("")
    L.append("| 角色 | 兜底权限 |")
    L.append("|---|---|")
    for rid, perms in fallback.items():
        L.append(f"| {ROLE_NAMES.get(rid, rid)} | {' / '.join(f'`{p}`' for p in perms)}（{len(perms)} 项） |")
    L.append("")
    L.append("## 六、角色权限矩阵总览")
    L.append("")
    role_ids = [r.id for r in roles]
    L.append("| 权限点 | 中文 | " + " | ".join(ROLE_NAMES.get(r.id, r.id) for r in roles) + " |")
    L.append("|---|---|" + "".join(":---:|" for _ in roles))
    for p in perms:
        cells = []
        for r in roles:
            cells.append("✅" if p in r.permissions else "—")
        L.append(f"| `{p}` | {desc.get(p, '—')} | " + " | ".join(cells) + " |")
    counts = [str(len(r.permissions)) for r in roles]
    L.append(f"| **合计** | — | " + " | ".join(f"**{c}**" for c in counts) + " |")
    L.append("")
    return "\n".join(L)


def main():
    if "--stdout" in sys.argv:
        sys.stdout.write(render())
        return
    # 户籍模式：本脚本只渲染块内容，由 build_docs 编译注入 docs_dist；
    # 直接跑即触发 build_docs 编译（与 canon_orchestrator --all 一致，避免写回户籍空壳）。
    import subprocess
    subprocess.run(
        [sys.executable, os.path.join(REPO_ROOT, "tools", "build_docs.py"), "--compile"],
        check=True,
    )
    print("已通过 build_docs 编译生成（户籍 docs/prd/权限清单-内置角色模板.md → docs_dist/prd/...）")


if __name__ == "__main__":
    main()
