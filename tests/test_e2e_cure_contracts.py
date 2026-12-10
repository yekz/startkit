# -*- coding: utf-8 -*-
"""phase2-e2e-deep-cure（round-12 Slice-B）落地后的「必失败验证器」契约守卫。

对应 phase2-e2e-deep-cure.md 中 TS-12-1 / TS-12-5 的「治本」动作：
把「静默空白 / 静默假绿 / 文档漂移」反转成「显式报错 / 必失败验证器」。
本文件随 pytest 跑（CI 守护层 C），与 E2E（不接 CI）解耦——契约守护独立于运行时。

守卫原则（见 tests/test_architecture.py 顶部）：每个扫描型守卫配一条真实触发用例，
证明它「抓得到违规」；否则守卫是空壳（守卫在说谎，比没有更危险）。

TS-12-2（MockDb 未知 command 必须 fail-loud）三条用例已随 **MockDb 整簇退役**删除
（2026-10-02，门禁与测试体系效率审计 §5·1 甲）：其守卫对象 `tests/helpers/mock-db.js`
已无活测试消费方（活桥走 `server/tests/bridge/adonis-bridge.mts` + 真实 MySQL），
"MockDb 是否假绿" 这个问题随之不复存在——**moot，非 fixed**。
"""

import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INDEX = os.path.join(ROOT, "server", "app", "auth", "impersonate.ts")
BRIEF = os.path.join(ROOT, "tests", "miniprogram", "_e2e_brief.md")
MINIPROG = os.path.join(ROOT, "tests", "miniprogram")


def read_text(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def _rbac():
    """从 canon 单一事实源读取 RBAC（data.rbac）。"""
    import sys as _sys
    _tools = os.path.join(ROOT, "tools")
    if _tools not in _sys.path:
        _sys.path.insert(0, _tools)
    from canon_schema import load_canon
    return load_canon().data.rbac


# ======================================================================
# TS-12-5：_e2e_brief.md RBAC 声明必须与 auth.js 现实一致（文档漂移即红）
# ======================================================================

def test_brief_staff_fallback_matches_rbac():
    """简报的 staff fallback 权限点列表必须与 canon data.rbac.member_fallback_perms.staff 一致。

    RBAC 已收归 canon 单一事实源（data.rbac），auth.js 改由 canon-rbac.generated.js require，
    故契约守卫直接比对 canon（单一事实源）= 简报声明，杜绝「代码/文档/权威源」三处漂移。
    """
    rbac = _rbac()
    brief = read_text(BRIEF)
    staff_perms = list(rbac.member_fallback_perms.get("staff", []))
    #  收尾 Q1 乙：老板单角色形态 → member_fallback_perms 清空（无 staff 档，
    # 未授权成员拿空集，fail-closed）。故本条从「逐点名校验」改为「清空即口实」：
    # 简报仍必须说明 fallback 机制本身（禁把该机制也从简报里删掉，那样下一个人不知道有这条路）。
    assert not staff_perms, (
        "canon member_fallback_perms.staff 应已清空（2026-11-04 收尾 Q1 乙 老板单角色），实得 %r"
        % (staff_perms,)
    )
    assert "fallback" in brief, "简报未说明 fallback 注入口径"
    # 简报须说明「fallback 现为空集、授权一律走显式 user_role_teams 行」
    assert "空集" in brief or "清空" in brief, (
        "简报未说明 staff fallback 已清空（2026-11-04 Q1 乙）——否则下一位会以为还有兜底档"
    )


def test_rbac_manager_fallback_cleared_by_single_role():
    """canon 现实（2026-11-04 Q1 乙）：老板单角色 → manager fallback 同批清空。

    本条替代原 test_rbac_manager_fallback_includes_task_report（后者断言 manager 尺寸含
    task.manage／report.view，那是三档形态的历史事实，随 Q1 乙作废）。
    """
    rbac = _rbac()
    manager_perms = list(rbac.member_fallback_perms.get("manager", []))
    assert not manager_perms, (
        "canon manager fallback 应已清空（老板单角色），实得 %r" % (manager_perms,)
    )


# ======================================================================
# TS-12-1：impersonate 安全路径必须有真实闭环覆盖（防静默空白）
# ======================================================================

def test_index_impersonation_allows_writes_but_validates_boss():
    """模拟登录现为可读写：不再拦截写操作；但保留 F15-2 老板归属校验（防 token 冒充）。

    实现落点 = server/app/auth/impersonate.ts。断言按 server 端语义重指：
      写操作放开 —— server 端 applyImpersonation 不读取/拦截 action 写路径，仅换身份；
      F15-2 归属校验 —— 只有会话创建者本人可用 token（impersonator_id !== realUser.id）；
      模拟态标记 —— ctx.impersonating = true 仍注入。
    """
    src = read_text(INDEX)
    # 归属校验（F15-2 防 token 冒充）：只有会话创建者本人可用该 token
    assert "impersonator_id !== realUser.id" in src, "移除只读闸门时不可一并移除 F15-2 老板归属校验"
    # 模拟态标记仍须注入，闭环可用
    assert "ctx.impersonating = true" in src, "模拟态标记仍须注入"


#   （_impersonate闭环用例_exists／test_e2e_exercises_impersonate_closed_loop／
#     test_guard_impersonate_loop_catches_missing_assert）整段删除：
#   模拟登录机制与入口同批下线 ⇒ 闭环在客户端已无入口、E2E 覆盖结构上不可能。
#   服务端 token 校验本体仍由 test_index_impersonation_allows_writes_but_validates_boss 静态守。

