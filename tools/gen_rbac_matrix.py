# -*- coding: utf-8 -*-
"""gen_rbac_matrix.py — 生成「模块 × 角色 × US × 权限 × 测试」大矩阵（docs/testing/RBAC-矩阵总览.md）。

本生成物是权限点 ② 层**唯一权威视图**：SSOT 守卫 S1 ②层 / S5 判据读本矩阵表2。
取数口径＝一律从 canon 或代码取数，禁解析另一份 markdown（文档链式耦合会让上游一缺即整链断）。

输入（全部为既有 SSOT，本脚本不新增事实源）：
    canon.d/data.rbac.yaml → all_perms / builtin_roles（表2 全部 + 表1 角色持有推导）
    canon.d/data.us.yaml   → 编号条目（表1 编号/标题/状态/测试落点 test_loc）

输出：
    docs/testing/RBAC-矩阵总览.md（机器生成 · 禁止手改）

用法：
    python tools/gen_rbac_matrix.py            # 写入生成物
    python tools/gen_rbac_matrix.py --stdout   # 只打印（守卫比对用，不落盘）

纯 render() 无副作用、无时间戳（保证可重复比对，仿 tools/gen_rbac_js.py）。
所有 ✍️ 人工数据（MODULE_PERM_MAP / US_MODULE_MAP / US_PERM_NOTES / MANUAL_NOTES /
MANUAL_EXCEPTIONS) 只进本文件常量，不散落文档 —— 人改常量 → 重跑生成器 →
tests/test_rbac_matrix_fresh.py 新鲜度守卫放行（G-R7 同款 + 守卫的守卫）。
"""
import os
import re
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO_ROOT, "docs", "testing", "RBAC-矩阵总览.md")

# ======================================================================
# 人工维护常量（唯一入口，不散落文档）
# ======================================================================

# 模块域 → 权限点集合（表3 推导源；初版人工，后续可按功能面自动归域）
# 说明：权限点必须是 all_perms 内的字面量；多个权限点用 or（任一持有即该模块「能」）。
MODULE_PERM_MAP = {
    # 模块随其产品面下线；`schedule.manage` 改名 `task.manage`（判据面全是任务域）。
    "开店入门": {"team.view"},
    "成员角色": {"role.manage"},
    #  收尾 Q2 丙：`report.view` 摘除 ⇒ 本模块改挂 `backup.manage`（审计导出的
    # 实际门禁已移到 handler 内 owner 护栏，但表3 的「模块能」推导须取一个存活权限点；
    # 审计页与备份页同属后台工具面，取 backup.manage 与「后台五页」同档，语义不虚增权限）。
    "越权与审计": {"backup.manage"},
    "AI问答": {"team.view"},
    "后台五页": {"admin.login", "backup.manage"},
    "循环任务": {"task.manage"},
    "账户与会话": {"admin.login"},
}

# US → 模块域（表1 人工列；归类口径由本常量单一维护，禁从文档反推）
US_MODULE_MAP = {
    "US-A1": "开店入门",
    "US-A2": "成员角色", "US-A3": "成员角色",
    "US-A4": "账户与会话",
    "US-A5": "越权与审计",
    "US-E1": "循环任务", "US-E2": "循环任务",
    "US-G1": "后台五页",
    "US-H1": "循环任务", "US-H2": "循环任务", "US-H3": "循环任务", "US-H4": "循环任务",
    "US-I1": "后台五页", "US-I2": "后台五页",
    "US-J1": "后台五页", "US-J2": "后台五页", "US-J3": "发布运维", "US-J4": "发布运维",
    "US-K1": "越权与审计", "US-K2": "越权与审计",
    "US-L1": "工程基线", "US-L2": "回归纪律", "US-L3": "文档纪律",
}

# US → 所需权限点（表1 人工列；口径由本常量单一维护，禁从文档反推）
# 值：字符串（无需权限时用「无（…）」），或逗号分隔权限点；「角色持有」列由表2 ∩ 该集合自动推导。
US_PERM_NOTES = {
    "US-A1": "无（冷启动）",
    "US-A2": "role.manage",
    "US-A3": "role.manage",
    "US-A4": "team.view",
    "US-A5": "team.view",
    "US-E1": "task.manage",
    "US-E2": "task.manage",
    "US-G1": "无（表单库与挂载器走 handler 内 owner 护栏）",
    "US-H1": "task.manage",
    "US-H2": "task.manage",
    "US-H3": "task.manage",
    "US-H4": "task.manage",
    "US-I1": "无（审计腿走 handler 内 owner 护栏）",
    "US-I2": "admin.login",
    "US-J1": "backup.manage",
    "US-J2": "backup.manage",
    "US-J3": "无（运维项）",
    "US-J4": "无（运维项）",
    "US-K1": "team.view",
    "US-K2": "team.view",
    "US-L1": "无（工程基线）",
    "US-L2": "无（回归纪律）",
    "US-L3": "无（文档纪律）",
}

# 表2 备注（权限点 → 人工备注；缺省空串）
#  扩充：吸收 prd-现状.md §1.1 权限点清单的独有语义（显式授权/门禁/范围限定）。
MANUAL_NOTES = {
    "team.view": "查询类（保留域的 list/detail），无 requirePerm enforce（requireTeamAccess 表达）；viewer 亦授（只读）",
    "task.manage": "任务与运营处置（原 schedule.manage，2026-11-04 改名）",
    "role.manage": "角色库管理（老板专属）",
    "backup.manage": "备份/恢复（老板专属）",
    "admin.login": "后台入口（owner 微信扫码）",
    "approval.view": "统一审批中心查看",
}

# 表3 关键例外（角色 → 例外说明；人工）
MANUAL_EXCEPTIONS = {
    "老板": "店铺编辑/生命周期（team.update/disable/delete）保留 requireOwner 角色名护栏，不走权限点；owner 恒 ALL_PERMS",
}

# 表4 领域实体 × 操作 × 角色（角色列人工维护，权限点列经 all_perms 断言校验）
# 每行：(实体, 操作, 老板, 店长, 店员, 权限点/门禁)
# 角色列人工维护（单一维护点，不散落文档）；权限点列经 all_perms 断言校验（_entity_perm_check）。
ENTITY_OPER_MAP = [
    ("店铺", "查看", "✅", "✅", "✅", "team.view"),
    ("角色", "CRUD（平台级权限模板）", "✅", "✗", "✗", "role.manage"),
    ("任务模板", "创建/编辑/启停", "✅", "✅", "✗", "task.manage"),
    ("任务实例", "提交/核验/升级", "✅", "✅", "✅", "task.manage"),
    ("审批中心", "查看/审批", "✅", "✅", "✅ 仅本人待审", "approval.view"),
    ("审计", "月度看板/日志/导出", "✅", "✗", "✗", "无（handler 内 owner 护栏）"),
    ("备份", "导出/导入/恢复", "✅", "✗", "✗", "backup.manage"),
    ("后台", "登录", "✅ 扫码", "✗", "✗", "admin.login"),
]

ENTITY_SUPERVISOR_NOTE = (
    "2026-11-04 随区域面退役：`role_builtin_supervisor`（区域主管）角色与 `user_region_roles` 表同批删除，"
    "内置角色只剩 老板／店长／店员 三档。"
)

# ======================================================================
# 数据加载（canon → rbac / us）
# ======================================================================

sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))


def _load_rbac():
    """从 canon.d/data.rbac.yaml 读取 all_perms / builtin_roles（经 canon_schema 强校验）。

    owner 特判：有效权限 = ALL_PERMS 全量（builtin 字面量仅作展示，不用于持有推导）。
    """
    from canon_schema import load_canon
    rb = load_canon().data.rbac
    all_perms = list(rb.all_perms)
    roles = []  # (key, name, perms)
    for r in rb.builtin_roles:
        key = r.id.replace("role_builtin_", "", 1)
        roles.append((key, r.name, list(r.permissions)))
    owner_perms = set(all_perms)
    return all_perms, roles, owner_perms


def _load_us():
    """从 canon.d/data.us.yaml 读编号条目：{编号: (标题, 状态, [测试落点])}。

    行序＝canon 文件序（域分组由 yaml 维护）。
    「测试落点」取 `test_loc` 字段（US↔测试映射唯一事实源，守卫 tests/test_us_coverage.py）。
    """
    from canon_schema import load_canon
    out = {}
    for u in load_canon().data.us:
        out[u.id] = (u.description, u.status, list(u.test_loc))
    assert out, "canon.d/data.us.yaml 未解析出任何编号条目 —— 数据源漂移"
    return out


# ======================================================================
# 渲染
# ======================================================================

def _perm_hold_char(role_key, perm, owner_perms, role_perms_map):
    """表2 单元格：✓ / ✗。owner 特判 = ALL_PERMS；其余按 builtin_roles.permissions。"""
    if role_key == "owner":
        return "✓" if perm in owner_perms else "✗"
    return "✓" if perm in role_perms_map.get(role_key, set()) else "✗"


def _derive_role_holds(perm_notes, owner_perms, role_perms_map, role_names):
    """表1「角色持有」列：由 所需权限点 ∩ 表2 推导（角色列随 `builtin_roles` 现查，禁硬编码档位）。
    返回形如 「老板✓、店长✓、店员✗」；所需权限点含「无」时全部角色（不设限）。
    """
    if "无" in perm_notes or not perm_notes.strip():
        return "全部角色（无权限门槛）"
    need = {p.strip() for p in perm_notes.split(",") if p.strip()}
    if not need:
        return "全部角色（无权限门槛）"
    parts = []
    for key, name in role_names:
        holds = any(_perm_hold_char(key, p, owner_perms, role_perms_map) == "✓" for p in need)
        parts.append("%s✓" % name if holds else "%s✗" % name)
    return "、".join(parts)


def _entity_perm_check(perm_field, all_perms):
    """表4 权限点列断言：纯权限点（a.b 形）必须 ∈ all_perms（防 ENTITY_OPER_MAP 与 rbac.yaml 漂移）。

    门禁短语（「本店成员（门禁 requireShopTeam）」「team.view + 白名单」）不作字面校验。
    """
    for tok in re.split(r"[,+ /（）]", perm_field):
        tok = tok.strip()
        if re.match(r"^[a-z]+\.[a-z]+$", tok):
            assert tok in all_perms, (
                "表4 权限点 %r 不在 all_perms（canon.d/data.rbac.yaml）—— ENTITY_OPER_MAP 漂移" % tok)


def render():
    """渲染完整矩阵文档文本。纯函数、无副作用、无时间戳。"""
    all_perms, builtin_roles, owner_perms = _load_rbac()
    role_perms_map = {key: set(perms) for key, _name, perms in builtin_roles}
    role_names = [(key, name) for key, name, _p in builtin_roles]
    us_list = _load_us()

    L = []
    L.append("# RBAC 矩阵总览（模块 × 角色 × US × 权限 × 测试）")
    L.append("")
    L.append("> **机器生成 · 禁止手改 · 唯一权威视图** · 由 `tools/gen_rbac_matrix.py` 生成。")
    L.append("> 事实源：`canon.d/data.rbac.yaml`（表2/表1 角色持有）· `canon.d/data.us.yaml`（表1 编号/标题/状态/测试落点 test_loc）。")
    L.append("> 人读视图：表1 的 US 事实与 docs/prd/US-清单.md 同源（两份都由 canon 渲染，互不解析）。")
    L.append("> 改事实源或生成器常量 → 跑 `python tools/canon_orchestrator.py --all` → 新鲜度守卫 `tests/test_rbac_matrix_fresh.py` 放行。")
    L.append("> 注：表1「模块域/所需权限点」为人工列（生成器常量 US_MODULE_MAP/US_PERM_NOTES）；「角色持有」由表2 推导；表4 角色列为生成器常量 ENTITY_OPER_MAP 人工维护；其余列机器生成。")
    L.append("")
    L.append("## 表1：US × 模块 × 权限 × 测试落点")
    L.append("")
    L.append("| US 编号 | 标题 | 模块域 | 所需权限点 | 角色持有 | 状态 | 已覆盖测试位置（canon test_loc） | 来源 | 标注 |")
    L.append("|---|---|---|---|---|---|---|---|---|")
    for us_id, (title, status, test_locs) in us_list.items():
        perm_notes = US_PERM_NOTES.get(us_id, "无（未登记，需人工补）")
        module = US_MODULE_MAP.get(us_id, "—（未归类）")
        hold = _derive_role_holds(perm_notes, owner_perms, role_perms_map, role_names)
        if test_locs:
            test_loc = "、".join("`%s`" % p for p in test_locs)
        else:
            test_loc = "—（canon test_loc 未登记）"
        auto = "🤖（身份列·落点逐 US）" if test_locs else "🤖（身份列）"
        L.append("| %s | %s | %s | %s | %s | %s | %s | %s | %s |" % (
            us_id, title, module, perm_notes, hold, status, test_loc,
            "canon data.us", auto))
    L.append("")
    L.append("## 表2：权限点 × 角色持有矩阵（%d 行 × %d 角色）" % (len(all_perms), len(builtin_roles)))
    L.append("")
    L.append("| 权限点 | %s | 备注 |" % " | ".join("%s %s" % (name, key) for key, name, _p in builtin_roles))
    L.append("|---|---|" + "---|" * len(builtin_roles))
    for perm in all_perms:
        cells = " | ".join(_perm_hold_char(key, perm, owner_perms, role_perms_map)
                           for key, _name, _perms in builtin_roles)
        note = MANUAL_NOTES.get(perm, "")
        L.append("| %s | %s | %s |" % (perm, cells, note))
    L.append("")
    L.append("> 表2 为 100% 机器生成（canon.d/data.rbac.yaml all_perms + builtin_roles 直接渲染，owner 特判 ALL_PERMS）。")
    L.append("> 本表第一列为 SSOT 守卫 S1 ② 层 / S5 判据的唯一权威视图（改此表须改 rbac.yaml 并重跑生成器）。")
    L.append("")
    L.append("## 表3：角色 × 模块能力概览（%d 行 × 模块域）" % len(builtin_roles))
    L.append("")
    mods = sorted(MODULE_PERM_MAP.keys())
    L.append("| 角色 | %s | 关键例外 |" % " | ".join(mods))
    L.append("|---" + "|---" * (len(mods) + 1) + "|")
    for key, name, _perms in builtin_roles:
        cells = []
        for mod in mods:
            need = MODULE_PERM_MAP[mod]
            holds_any = any(_perm_hold_char(key, p, owner_perms, role_perms_map) == "✓" for p in need)
            cells.append("✔" if holds_any else "✘")
        cells_str = " | ".join(cells)
        L.append("| %s | %s | %s |" % (name, cells_str, MANUAL_EXCEPTIONS.get(name, "")))
    L.append("")
    L.append("> 表3 能/不能由表2 ∩ MODULE_PERM_MAP 机械推导（MODULE_PERM_MAP 为生成器常量）；关键例外为人工常量。")
    L.append("")
    L.append("## 表4：领域实体 × 操作 × 角色")
    L.append("")
    L.append("| 领域实体 | 操作 | 老板 owner | 店长 manager | 店员 staff | 权限点 / 门禁 |")
    L.append("|---|---|---|---|---|---|")
    for ent, op, own, mgr, stf, perm in ENTITY_OPER_MAP:
        _entity_perm_check(perm, all_perms)
        L.append("| %s | %s | %s | %s | %s | %s |" % (ent, op, own, mgr, stf, perm))
    L.append("")
    L.append("> %s" % ENTITY_SUPERVISOR_NOTE)
    L.append("> 表4 角色列为生成器常量 `ENTITY_OPER_MAP` 人工维护（单一维护点，不散落文档）；权限点列经 all_perms 断言校验。")
    L.append("> 角色等级 = owner 3 / manager 2 / staff 1（审核直通判定用）；区域主管为精确权限点内置角色，不计入等级兜底，按授权范围生效。")
    L.append("> 符号约定：✅ / ✗；⚠️ = 需显式授权（不进角色默认兜底）；「全部店铺/本店/仅本人班次/仅申请/扫码」为授权范围限定。")
    L.append("")
    L.append("---")
    L.append("")
    L.append("## 维护规则")
    L.append("")
    L.append("- 本文件由 `tools/gen_rbac_matrix.py` 生成，**禁止手改**；篡改一行会被 `tests/test_rbac_matrix_fresh.py` 拦下（守卫的守卫）。")
    L.append("- 权限点/角色/测试交叉事实唯一落在本文件：其他文档不再重复登记，一律指向本矩阵（领域实体×操作×角色视图 = 表4）。")
    L.append("- 改权限点 → 改 `canon.d/data.rbac.yaml` → 重跑生成器（表2/表3/表1 角色持有联动）；改人工列（模块域/所需权限点/表2 备注/表3 例外/表4 角色）→ 改生成器常量 → 重跑生成器。")
    L.append("")
    return "\n".join(L)


def main():
    text = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    print("written: %s" % os.path.relpath(OUT, REPO_ROOT))


if __name__ == "__main__":
    main()