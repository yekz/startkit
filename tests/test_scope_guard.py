# -*- coding: utf-8 -*-
"""预提交裁剪逻辑的机器守卫（2026-08-16 · 防裁剪规则腐化/回归）。

规则源：docs/system/工程纪律手册.md §一 + scripts/git-hooks/pytest_scope.py。
裁剪只影响**本机钩子**的二次触发——CI guard/windows job 始终全量（远端兜底不降级）。
本守卫断言 select_tests 的关键分支：回归即报错，防止「改了个组件就静默跳过守卫」。

注意：这些用例 import scripts/git-hooks/pytest_scope.py（钩子配套脚本要可 import）。
若脚本路径改动，先改这里再改钩子。

2026-08-23 重构（B2）：18 个独立用例合并为表驱动参数化——同一 select_tests 纯函数的
输入-输出断言，数据表集中管理，新增场景只需加一行。
"""
import os
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts", "git-hooks"))

import pytest_scope as ps  # noqa: E402
import pytest_full_face as pff  # noqa: E402


def _norm(x):
    """期望值归一：'' 跳过 / 'FULL' 全量 / 字符串按空格 split 成集合（单或多守卫）。

    'GUARD_SUITE' 哨兵解析为 pytest_scope.GUARD_SUITE 的实际文件列表——守卫套件
    变更时本测试自动跟随，无需改 CASES（2026-08-23 统一触发面）。
    'PAGES_TESTS' 哨兵同理跟随页面源守卫子集（2026-09-30 建，收页面裁剪面缺口）。
    'MP_TEST_CONSUMERS' 哨兵同理跟随小程序桥测试的消费方子集（2026-10-03 建，遗项①）。
    """
    if isinstance(x, set):
        # 集合内成员可能是 GUARD_SUITE 哨兵 → 逐成员归一后重新并集（哨兵会变为 set）
        out = set()
        for item in x:
            item = _norm(item)
            if isinstance(item, set):
                out |= item
            else:
                out.add(item)
        return out
    if x in ("", "FULL"):
        return x
    if x == "GUARD_SUITE":
        return set(ps.GUARD_SUITE)  # 真 tuple（K5）——直接迭代，禁 .split() 形状侥幸
    if x == "PAGES_TESTS":
        return set(ps.PAGES_TESTS.split())
    if x == "MP_TEST_CONSUMERS":
        return set(ps.MP_TEST_CONSUMERS.split())
    if x == "PROCESS_DOMAIN":
        # 工程流程域名册（K4 降档族，单源=canon.d/test-domains.yaml domains.process），
        # 按 select_tests 同款 test.config.json 文件级过滤归一。
        import test_config as _tc
        return set(_tc.filter_files("pytest", ps._process_domain()[1]))
    return set(x.split())


CASES = [
    # (场景描述, staged 输入, 期望输出)
    ("空 staged → 跳过", [], ""),
    ("仅文档 → 跳过（钩子外层已处理，此处兜底）",
     ["README.md", "docs/architecture/ADR-1.md"], ""),
    ("仅改组件 wxml → 组件守卫", ["miniprogram/components/s-button/index.wxml"], "test_components.py"),
    ("仅改组件 ts → 组件守卫", ["miniprogram/components/s-cell/index.ts"], "test_components.py"),
    ("仅改 admin-web 前端 → 跳过（pre-commit 的 Vue-TSC Ratchet 门禁把关）",
     ["admin-web/src/pages/DashboardView.vue"], ""),
    ("仅改 admin-web 混合前端 → 跳过",
     ["admin-web/src/App.vue", "admin-web/package.json"], ""),
    # 注：server/ 同时触发 SERVER（Node 侧门禁）+ GUARD_SUITE（pytest 守卫套件）；
    #  CORE_MODULES 内新后端入口（registry / cron / auth）→ FULL 同时带 SERVER 标记。
    ("仅改后端路由 → SERVER + 守卫套件", ["server/app/services/StockService.ts"], {"SERVER", "GUARD_SUITE"}),
    ("多路由 → SERVER + 守卫套件",
     ["server/app/controllers/admin-config.ts", "server/app/services/ShoppingService.ts"],
     {"SERVER", "GUARD_SUITE"}),
    ("核心加载基座 → FULL", ["tools/canon_schema.py"], "FULL"),
    ("核心 api 入口 → SERVER FULL", ["server/app/api/registry.ts"], "SERVER FULL"),
    ("核心 cron 入口 → SERVER FULL", ["server/app/cron/daily.ts"], "SERVER FULL"),
    ("核心业务 lib → SERVER FULL", ["server/app/auth/extract.ts"], "SERVER FULL"),
    # server/app/auth/ 在 CORE_MODULES（新后端认证核心）→ 改 auth 文件同时命中 core → FULL
    ("后端业务路由 + 页面混合 → SERVER FULL（auth 在 CORE）",
     ["server/app/auth/rbac.ts", "miniprogram/pages/mine/mine.wxml"],
     "SERVER FULL"),
    ("后端非路由子文件 → SERVER + 守卫套件",
     ["server/app/services/StockService.ts"], {"SERVER", "GUARD_SUITE"}),
    ("admin-web 归档测试（docs/archive，2026-08-31）→ 全量 pytest 兜底",
     ["docs/archive/admin-web-tests/security/越权矩阵.test.js"], "FULL"),
    ("归档测试 + 前端 → 全量 pytest（归档为 docs 域）",
     ["docs/archive/admin-web-tests/security/越权矩阵.test.js", "admin-web/src/pages/DashboardView.vue"],
     "FULL"),
    ("测试基建 → FULL", ["tests/_arch_util.py"], "FULL"),
    ("架构测试自身 → FULL", ["tests/test_architecture.py"], "FULL"),
    ("组件测试自身 → FULL", ["tests/test_components.py"], "FULL"),
    ("pre-commit 脚本 → FULL", ["scripts/git-hooks/pre-commit"], "FULL"),
    ("pytest_scope 自身 → FULL", ["scripts/git-hooks/pytest_scope.py"], "FULL"),
    ("临时脚本 tmp → 跳过", ["scripts/tmp/probe.py"], ""),
    ("tools 临时产物 → 跳过", ["tools/tmp/x.py"], ""),
    ("outputs 报告 → 跳过", ["outputs/audit-round1/SUMMARY.md"], ""),
    ("文档+组件混合 → 组件守卫",
     ["docs/system/工程纪律手册.md", "miniprogram/components/s-x/index.ts"],
     "test_components.py"),
    ("组件+页面混合 → 组件守卫 + 页面源守卫子集",
     ["miniprogram/components/s-a/index.ts", "miniprogram/pages/x/x.ts"],
     {"test_components.py", "PAGES_TESTS"}),
    #  收口（待办 L63 族子项⑤）：级 1 曾把「仅小程序页面改动」整条放行并声称
    # 「由 CI 兜底」，而本仓无任何 CI 工作流文件 → 页面事件改动派生的 canon 表漂移入库、
    # 提交端零警报。现落级 2 的 PAGES_TESTS（真实存在的守卫件）。
    ("仅改页面 ts + wxml → 页面源守卫子集（不再是零守卫）",
     [("M", "miniprogram/pages/mine/mine.ts"), ("M", "miniprogram/pages/mine/mine.wxml")],
     "PAGES_TESTS"),
    ("仅改页面 wxss → 页面源守卫子集",
     ["miniprogram/pages/workbench/workbench.wxss"], "PAGES_TESTS"),
    ("D 删页面 wxml → 页面源守卫子集（不升 FULL，派生表与登记面对账由守卫点名）",
     [("D", "miniprogram/pages/ghost/ghost.wxml")], "PAGES_TESTS"),
    ("页面 + canon 子域混合 → 页面守卫 ∪ 该域裁剪集",
     [("M", "miniprogram/pages/mine/mine.wxml"), ("M", "canon.d/data.us.yaml")],
     {"PAGES_TESTS", "test_us_list_fresh.py"}),
    # server/app/auth/ 在 CORE_MODULES（新后端认证核心）→ 改 auth 文件同时命中 core → FULL
    ("组件+路由混合 → SERVER FULL（auth 在 CORE，FULL 吞一切）",
     ["miniprogram/components/s-a/index.ts", "server/app/auth/rbac.ts"],
     "SERVER FULL"),
    # S3：删除（D）状态强制 FULL
    ("D 删 canon 子域 enums → FULL",
     [("D", "canon.d/data.enums.yaml")], "FULL"),
    ("D 删 canon 子域 rbac → FULL",
     [("D", "canon.d/data.rbac.yaml")], "FULL"),
    ("D 删 canon.yaml 装配壳 → FULL", [("D", "canon.yaml")], "FULL"),
    ("D 删核心 lib → FULL", [("D", "tools/canon_schema.py")], "FULL"),
    # D 状态核心入口 → FULL（D 状态提前返回，不走 server=True 拼接）
    ("D 删核心入口 → FULL", [("D", "server/app/api/registry.ts")], "FULL"),
    ("D 删组件 → 组件守卫（不误升 FULL）",
     [("D", "miniprogram/components/s-old/index.ts")], "test_components.py"),
    ("D 删方案文档 → 跳过", [("D", "docs/方案/2026-08-01-x.md")], ""),
    ("M 改 canon 子域 → 域裁剪（S3 不误升 FULL）",
     [("M", "canon.d/data.enums.yaml")], "test_structural_governance.py"),
    # P0-03（G-1）：server/ 域命中 → SERVER 标记（Node 侧门禁）+ pytest 守卫套件（BACKEND_GUARD_TRIGGERS = server/）
    ("server/ 业务代码 → SERVER + 守卫套件", ["server/app/controllers/TeamsController.ts"], {"SERVER", "GUARD_SUITE"}),
    ("server/ 测试用例 → SERVER + 守卫套件", ["server/tests/teams.spec.ts"], {"SERVER", "GUARD_SUITE"}),
    ("server/ 配置文件 → SERVER + 守卫套件", ["server/config/database.ts"], {"SERVER", "GUARD_SUITE"}),
    ("server/tmp/ 临时产物 → 跳过（不触发 Node 门禁）",
     ["server/tmp/m5-team.sqlite"], ""),
    ("server/tmp/ 一次性脚本 → 跳过", ["server/tmp/probe_tablename.mts"], ""),
    ("server/ .md 文档 → 跳过", ["server/docs/README.md"], ""),
    ("server/ 与 canon 核心混合 → SERVER FULL",
     ["server/app/models/Team.ts", "canon.yaml"], "SERVER FULL"),
    ("server/ 与后端 guard 混合 → SERVER + 守卫套件",
     ["server/app/controllers/TeamsController.ts", "server/app/services/StockService.ts"],
     {"SERVER", "GUARD_SUITE"}),
    ("D 删除 server/ 测试用例 → SERVER + 守卫套件", [("D", "server/tests/teams.spec.ts")], {"SERVER", "GUARD_SUITE"}),
    # ：生成器注释/登记表路径闸门扫的就是 tools/scripts 下全部 gen_* 脚本，
    # 任何被精确映射裁剪掉的生成器改动都必须连带跑它，否则「改注释不跑闸」= 闸门形同虚设。
    ("gen_* 生成器改动 → 域裁剪集 + 生成器路径闸门",
     ["tools/gen_rbac_js.py"], {"test_structural_governance.py", "test_generator_path_truth.py"}),
    ("API 文档生成器自身改动 → 无精确映射，保守升 FULL",
     ["scripts/gen_api_docs.py"], "FULL"),
    ("cron 对账守卫在守卫套件内（改 task 文件必跑）",
     ["server/app/tasks/task_gen.task.ts"], {"SERVER", "GUARD_SUITE", "test_cron_task_doc_sync.py"}),
    #  遗项①：小程序桥测试此前全落 unknown → FULL（改 1 个 .test.js 跑 151 个 pytest 文件）。
    # 被测侧不受影响（pre-commit 的 node:test 段按 ^tests/miniprogram/ 独立整批触发），
    # pytest 侧只需跑「会因这个测试文件失真」的登记面与生成物对账。
    ("仅改 MP 桥测试 → 消费方守卫子集（不落 FULL）",
     ["tests/miniprogram/coverage-defect.test.js"], "MP_TEST_CONSUMERS"),
    ("MP 桥测试 + 页面混合 → 页面守卫 ∪ MP 消费方",
     [("M", "tests/miniprogram/coverage-item.test.js"), ("M", "miniprogram/pages/item/item.ts")],
     {"PAGES_TESTS", "MP_TEST_CONSUMERS"}),
    ("MP 桥测试 + server 业务混合 → SERVER + 守卫套件 ∪ MP 消费方",
     [("M", "tests/miniprogram/coverage-item.test.js"), ("M", "server/app/services/StockService.ts")],
     {"SERVER", "GUARD_SUITE", "MP_TEST_CONSUMERS"}),
    ("D 删 MP 桥测试 → 同一子集（存在性由 sync_test_config / citation / us_coverage 点名）",
     [("D", "tests/miniprogram/coverage-ghost.test.js")], "MP_TEST_CONSUMERS"),
    # 深度 1 之外的同目录文件＝全体测试的共享基座，动它影响「所有测试怎么跑」→ 保守 FULL
    ("MP 桥基座 harness.js → 仍 FULL（不随测试文件一起裁剪）",
     ["tests/miniprogram/harness.js"], "FULL"),
    ("MP 桥夹具目录 fixtures/ids.js → 仍 FULL",
     ["tests/miniprogram/fixtures/ids.js"], "FULL"),
    ("MP 桥共享 helper page-driven-helpers.js → 仍 FULL",
     ["tests/miniprogram/page-driven-helpers.js"], "FULL"),
    #  收 🟡 疑点：v1 锁本体 scripts/git-lock.py 一直没进 TOOLS_TESTS（只有 bash 侧
    # scripts/git-lock 在  建了映射），于是「改锁本体」这条高频面每次都要付全量。
    #  K4 后期望值＝工程流程域全集（锁本体在域 triggers 里，族加回覆盖 picked，
    # 且族两枚目标件在 test.config.json 被禁用 → 实际集为名册减禁用）。
    ("仅改 git-lock.py → 提交链行为契约 + 工程流程域加回（不落 FULL）",
     ["scripts/git-lock.py"], "PROCESS_DOMAIN"),
    ("git-lock.py 与 bash 侧同批 → 同一对行为契约（合并不重复、不升 FULL）",
     [("M", "scripts/git-lock.py"), ("M", "scripts/git-lock")],
     "PROCESS_DOMAIN"),
    # K4 降档：级 1 全 skip 命中流程域触发面时不再零守卫，返回该族。
    ("仅改待办文档（级 1 曾零守卫）→ 工程流程域加回",
     [("M", "docs/system/待办.md")], "PROCESS_DOMAIN"),
    ("改部署脚本本体 → unknown 保守面不变，仍 FULL（族本就含在 FULL 内）",
     [("M", "scripts/deploy.sh")], "FULL"),
    # 甲（三问之一「补精确映射＋守卫的守卫」）：三支件落 unknown → FULL 的缺口
    # 收掉——改一行联动检查器／一支守卫测试原本要付 151 个 pytest 文件；
    # 名字册见本文件末 SCOPE_ROSTER（映射与名册双向相等，值只挑一支即红）。
    ("仅改联动检查器 → 四枚具名消费方＋abspath 棘轮（不落 FULL）",
     ["scripts/check_change_linkage.py"],
     {"test_linkage_conditional_block_noise.py", "test_mp_page_registration.py",
      "test_w_sub1_app_json_key.py", "test_audit_no_verify_linkage_debt.py",
      "test_architecture.py"}),
    ("仅改联动噪音守卫 → 自身＋两支枚举消费方（无具名消费方，现查）",
     ["tests/test_linkage_conditional_block_noise.py"],
     {"test_linkage_conditional_block_noise.py", "test_guard_liveness.py",
      "test_node_exe_single_source.py"}),
    #  第十七批（§26.6 疑点④）：flush 对拍闸与其守卫、以及第十六批新建的两支 pytest
    # 守卫入映射后的行为契约。同一批里 `tests/miniprogram/harness.js` 故意**不**收录＝共享基座，
    # 它与这三件同批时必须仍升 FULL（下面第二条就是把该设计口径钉成断言，防日后顺手裁掉）。
    ("仅改 flush 对拍闸本体 → 其守卫＋abspath 棘轮（不落 FULL）",
     ["tools/mp_flush_differential.py"], {"test_mp_flush_gate.py", "test_architecture.py"}),
    ("对拍闸三件同批 + harness.js → 仍 FULL（harness.js 是共享基座，在册设计口径不可裁）",
     [("M", "tools/mp_flush_differential.py"), ("M", "tests/test_mp_flush_gate.py"),
      ("M", "tests/test_mp_shard_mode.py"), ("M", "tests/miniprogram/harness.js")],
     "FULL"),
]


@pytest.mark.parametrize("desc,staged,expected", CASES, ids=[c[0] for c in CASES])
def test_select_tests(desc, staged, expected):
    """select_tests 输入-输出表驱动（覆盖级 1 跳过 / 级 2 裁剪 / 级 3 FULL / S3 D 状态）。

    「期望集被 test.config.json 全数禁用 ⇒ 实际回退 FULL」单列一条断言（2026-10-11）。
    那条不是放宽判据，而是把 pytest_scope.py 的 fail-closed 回退显式登记在册：
    映射点名要跑的那批守卫被 files map 关掉时，静默返回空（= 本次改动零 pytest）会
    把契约断成无声，故实现改为回退 FULL（全量仍带 --ignore，尊重禁用）。此处锁住
    「回退方向是 FULL 而非空」，免得日后有人把它改回静默跳过。
    """
    result = ps.select_tests(staged)
    want = _norm(expected)
    got = _norm(result)
    if isinstance(want, set) and want and not _enabled_subset(want):
        # 期望的目标集在 files map 里已全被禁用 → 实现应 fail-closed 回退 FULL
        assert got == "FULL" or (isinstance(got, set) and "FULL" in got), (
            f"[{desc}] 期望集已被 test.config.json 全数禁用，"
            f"select_tests 应 fail-closed 回退 FULL（实际 {result!r}）"
        )
        return
    assert got == want, f"[{desc}] select_tests({staged!r}) = {result!r}"


def _enabled_subset(names):
    """names 里是否还有至少一个在 test.config.json 中 enabled 的件。"""
    import test_config
    return any(test_config.is_enabled("pytest", n) for n in names)


# K5 拼接修正：GUARD_SUITE 曾是「条目间无逗号」的隐式拼接 str，整块靠
# 消费端 `.split()` 侥幸可用——任何一条名字里出现空格即静默丢档。现钉成真 tuple 形状。
GUARD_SUITE_BASELINE = [
    "test_architecture.py",
    "test_ssot_coverage.py",
    "test_action_routes_guard.py",
    "test_fixture_literal_guard.py",
    "test_stability_guard.py",
    "test_build_cache_fresh.py",
    "test_render_dependency_guard.py",
    "test_dedup_family.py",
    "test_rules_registry.py",
    "test_structural_governance.py",
    "test_rbac_matrix_fresh.py",
    "test_us_list_fresh.py",
    "test_cron_task_doc_sync.py",
    "test_design_canon.py",
    "test_themes.py",
    "test_no_silent_catch.py",
    "test_team_snapshot_guard.py",
    "test_audit_coverage_guard.py",
]


def test_guard_suite_is_true_tuple():
    """GUARD_SUITE＝真 tuple、逐条独立、与拼接前 .split() 的 18 项逐字相等（K5）。"""
    assert isinstance(ps.GUARD_SUITE, tuple), (
        "GUARD_SUITE 必须是 tuple——str 形态＝回到隐式拼接，条目名字含空格即静默丢档"
    )
    assert all(isinstance(x, str) for x in ps.GUARD_SUITE), "tuple 元素必须逐枚是 str"
    offenders = [x for x in ps.GUARD_SUITE if x != x.strip() or " " in x or "\t" in x]
    assert not offenders, (
        "元素名里含空白（%s）＝tuple 逐条形态下会原样带空格传给 pytest，"
        "而旧 .split() 形态会把它切成两个假档——两种都是静默丢档" % offenders
    )
    assert list(ps.GUARD_SUITE) == GUARD_SUITE_BASELINE, (
        "GUARD_SUITE 与拼接前 .split() 的基线名册不再逐字相等——增删枚须同步此基线，"
        "且每枚都在 tests/ 真实存在（test_scope_mapping_targets_exist_on_disk 同族判据）"
    )
    for name in ps.GUARD_SUITE:
        assert os.path.isfile(os.path.join(ROOT, "tests", name)), f"套件指向不存在的守卫件 tests/{name}"
    # 消费端不再依赖 .split()：server/ 改动的裁剪集必须逐字等于套件本体。
    got = ps.select_tests([("M", "server/app/services/StockService.ts")])
    assert set(got.replace("SERVER", "").split()) <= set(ps.GUARD_SUITE), (
        f"server 改动交出的裁剪集含套件之外的 token：{got!r}"
    )


def test_pages_bucket_maps_to_existing_guard_files():
    """页面改动映射到**磁盘真实存在**的守卫件（待办 L63 族子项⑤）。

    原级 1 规则 4 把「仅 miniprogram/pages/ 改动」整条放行，注释声称「由 CI 兜底」，
    实测 select_tests 返回空串 = 零守卫；而本仓无任何 CI 工作流文件（判据现算：
    `git ls-files` 对 .github/workflows/、.gitea、gitlab-ci、jenkins 命中 0）——
    兜底承诺为空，页面事件改动派生的 canon 表只能由下一位 merge 方付账。
    本例锁两件事：① 映射不得为空、② 映射目标必须真实存在（防再次指向不存在的兜底）。
    """
    names = ps.PAGES_TESTS.split()
    assert names, "PAGES_TESTS 不得为空——空即退回「页面改动零守卫」的原始缺口"
    for name in names:
        assert os.path.isfile(os.path.join(ROOT, "tests", name)), (
            f"PAGES_TESTS 指向不存在的守卫件 tests/{name}（映射到不存在的东西 = 静默放行）"
        )
    got = ps.select_tests([
        ("M", "miniprogram/pages/mine/mine.ts"),
        ("M", "miniprogram/pages/mine/mine.wxml"),
    ])
    assert got, "仅页面改动不得再返回空串（零守卫）"
    assert set(got.split()) == set(names), f"页面改动应恰好跑页面源守卫子集，实得 {got!r}"


def test_scope_source_makes_no_ci_fallback_promise():
    """裁剪表内禁留「CI 兜底」类不存在的兜底话术（当前事实：本仓无 CI 工作流件）。

    将来若真接入 CI，先删掉本例，再按需把 skip 面放宽回级 1。
    """
    src = open(os.path.join(ROOT, "scripts", "git-hooks", "pytest_scope.py"), encoding="utf-8").read()
    assert "CI 兜底" not in src, "pytest_scope.py 仍声称由 CI 兜底（本仓无 CI，该承诺为空）"


def test_scope_mapping_targets_exist_on_disk():
    """裁剪映射表的两条腿都必须落在磁盘上（待办 L63 族子项③⑤ 同型缺口的通用护栏）。

    键（被改文件）不存在 → 映射永不命中；值（要跑的守卫件）不存在 → select_tests
    交出空集或指向不存在的兜底，两种都退化成静默放行——⑤ 的原始事实正是"映射到没有的东西"。
    全表扫描，禁抽样。
    """
    for table_name, table in (("CANON_DOMAIN_TESTS", ps.CANON_DOMAIN_TESTS),
                              ("TOOLS_TESTS", ps.TOOLS_TESTS),
                              ("PRECISE_TESTS", ps.PRECISE_TESTS)):
        for src_path, tests_str in table.items():
            assert os.path.exists(os.path.join(ROOT, src_path)), (
                f"{table_name} 的触发面 {src_path} 在磁盘上不存在——映射永不命中"
            )
            for name in tests_str.split():
                assert os.path.isfile(os.path.join(ROOT, "tests", name)), (
                    f"{table_name}[{src_path}] 指向不存在的守卫件 tests/{name}（等于零守卫）"
                )

def test_mp_test_bucket_maps_to_existing_guard_files():
    """MP 桥测试的消费方子集必须①非空②件件在盘③确实比全量小（2026-10-03 遗项①）。

    ③是本桶存在的全部理由：一旦它涨到等于 tests/ 下的 pytest 文件总数，裁剪就名存实亡
    （付同样的时间，还多背一层「以为裁了」的错觉），此时应改回 FULL 并删掉映射。
    """
    names = ps.MP_TEST_CONSUMERS.split()
    assert names, "MP_TEST_CONSUMERS 不得为空——空即退回「改一个测试文件跑全量」的原始形态"
    for name in names:
        assert os.path.isfile(os.path.join(ROOT, "tests", name)), (
            f"MP_TEST_CONSUMERS 指向不存在的守卫件 tests/{name}（映射到不存在的东西 = 静默放行）"
        )
    on_disk = [f for f in os.listdir(os.path.join(ROOT, "tests"))
               if f.startswith("test_") and f.endswith(".py")]
    assert len(set(names)) < len(on_disk), (
        f"消费方子集 {len(set(names))} 件已不小于 tests/ 下的 pytest 文件总数 {len(on_disk)} 件"
        "——裁剪不再省任何东西，应把该面改回 FULL"
    )
    got = ps.select_tests([("M", "tests/miniprogram/coverage-item.test.js")])
    assert got != "FULL", "MP 桥测试改动仍落 FULL，说明分桶没接上"
    assert set(got.split()) == set(names), f"应恰好跑消费方子集，实得 {got!r}"
    # 反向自证：同目录的共享基座必须仍走 FULL（否则本桶把基座一起吃掉了）
    for infra in ("tests/miniprogram/harness.js", "tests/miniprogram/fixtures/ids.js",
                  "tests/miniprogram/page-driven-helpers.js"):
        assert ps.select_tests([("M", infra)]) == "FULL", f"{infra} 应仍走全量（全体测试的基座）"
    assert ps.unclassified_files([("M", "tests/miniprogram/coverage-item.test.js")]) == [], \
        "已归桶的文件仍被点名成「未归类」＝映射与显式化两轨分叉"


def test_git_lock_py_mapping_is_backed_by_real_consumers():
    """scripts/git-lock.py 的映射必须①接上分桶②值确实读它（2026-10-03 收 🟡 疑点）。

    与 test_scope_mapping_targets_exist_on_disk 分工不同：那条只保证**在盘**，本例保证
    **在盘且不读它也算命中**的反例——映射到名字像但不解析该文件的守卫，等于换一种形式的
    静默放行，而 `unknown → FULL` 的保守兜底至少不会假绿。
    """
    assert ps._classify("scripts/git-lock.py") == "tools", \
        "未进 TOOLS_TESTS＝每次改 v1 锁本体付一轮全量（与 bash 侧 scripts/git-lock 不同轨）"
    # K4 降档族加回改变了「映射目标全被禁用」时的实际出口：
    # scripts/git-lock.py 同时命中工程流程域触发面 → 裁剪集＝族名册过 test.config.json 过滤，
    # 不再是空集也不是 FULL。契约方向不变——仍是「宁多跑不静默少跑」：
    # 结果非空、覆盖 TOOLS_TESTS 映射的并集面（族是映射值的超集）、且不落 unknown→FULL 之外的静默跳过。
    mapped = ps.TOOLS_TESTS["scripts/git-lock.py"].split()
    got = ps.select_tests([("M", "scripts/git-lock.py")])
    assert got not in ("", "FULL"), f"锁本体改动交出 {got!r}＝要么静默跳过要么退化成全量"
    got_set = set(got.split())
    expected_family = _norm("PROCESS_DOMAIN")
    assert got_set == expected_family, (
        f"锁本体改动应跑工程流程域（过滤后），期望 {sorted(expected_family)}，实得 {sorted(got_set)}"
    )
    assert set(mapped) <= set(ps._process_domain()[1]), \
        "TOOLS_TESTS[git-lock.py] 的映射值不在工程流程域名册里＝两轨名册分叉"
    assert ps.unclassified_files([("M", "scripts/git-lock.py")]) == [], \
        "已归桶的文件仍被点名成「未归类」＝映射与显式化两轨分叉"
    for name in mapped:
        src = open(os.path.join(ROOT, "tests", name), encoding="utf-8").read()
        assert "git-lock.py" in src, (
            f"tests/{name} 的源码里没有出现 scripts/git-lock.py——"
            "把它登记成该文件的消费方守卫依据不足（可能只是名字像）"
        )
    # 判据自证：换一个确实无人引用的文件名，同一条断言必须失败（否则本例是空壳）
    assert "scripts/git-lock-不存在.py" not in open(
        os.path.join(ROOT, "tests", "test_git_lock.py"), encoding="utf-8").read()


# ======================================================================
# 甲：「消费名册」绊线（映射的守卫的守卫）。名册条目随映射增补，
# 枚数单源＝下面的 SCOPE_ROSTER 本体（此处不复述数字，防注释与名册两轨漂移）。
#
# 为什么不复用 test_scope_mapping_targets_exist_on_disk 就算完事：那条只保证映射的值
# **在盘**，拦不住两种真缺口——① 映射到名字像但不解析该文件的守卫（假绿，比 FULL 更坏，
# 因为它宣称有覆盖）；② 消费方长大了而映射只挑其中一支（静默少跑）。本段把两侧钉死：
# 映射 == 名册（双向相等，多一枚少一枚都红），名册每一枚再按自己的消费姿势出取证。
#
# 消费姿势两分（决定用哪条绊线，禁混用）：
#   · 枚举＝逐文件枚举 tests/ 或 scripts/ 的扫描型守卫，源码里不出现被映射文件名，
#     只能真跑它的枚举器证明「被映射文件确实在扫面内」。
#   · 具名＝源码逐字点名被映射文件。
#   · 自身（key 的 basename 出现在 value 里）不进任一名册取证：它进值是为了
#     「改测试必跑测试本体」，不要求测试文件自指自己的文件名。
# ======================================================================

SCOPE_ROSTER = {
    "scripts/check_change_linkage.py": ("TOOLS_TESTS", {
        "test_linkage_conditional_block_noise.py",
        "test_mp_page_registration.py",
        "test_w_sub1_app_json_key.py",
        "test_audit_no_verify_linkage_debt.py",
        "test_architecture.py",
    }),
    "tests/test_linkage_conditional_block_noise.py": ("PRECISE_TESTS", {
        "test_linkage_conditional_block_noise.py",
        "test_guard_liveness.py",
        "test_node_exe_single_source.py",
    }),
    #  第十七批（§26.6 疑点④）：flush 对拍闸本体与第十六批新建的两支 pytest 守卫入映射。
    # 逐枚读过源码的消费姿势＝具名（`TOOL` 路径＋`importlib.import_module`）／枚举（三支扫描器实跑）。
    "tools/mp_flush_differential.py": ("TOOLS_TESTS", {
        "test_mp_flush_gate.py",
        "test_architecture.py",
    }),
    "tests/test_mp_flush_gate.py": ("PRECISE_TESTS", {
        "test_mp_flush_gate.py",
        "test_guard_liveness.py",
        "test_node_exe_single_source.py",
    }),
    "tests/test_mp_shard_mode.py": ("PRECISE_TESTS", {
        "test_mp_shard_mode.py",
        "test_guard_liveness.py",
        "test_node_exe_single_source.py",
    }),
}

# 枚举行＝该守卫靠「枚举整个目录」消费，名字里不出现被映射文件
ENUM_MODE_CONSUMERS = {"test_architecture.py", "test_guard_liveness.py",
                       "test_node_exe_single_source.py"}


def _enum_scopes():
    """枚举型消费方 → 它实际扫到的路径集合（现跑枚举器本体，禁读注释自述）。"""
    sys.path.insert(0, os.path.join(ROOT, "tests"))
    from _arch_util import relpath
    from test_architecture import _iter_abspath_scope
    from test_guard_liveness import _test_files
    from test_node_exe_single_source import _pytest_files
    return {
        "test_architecture.py": {relpath(p) for p in _iter_abspath_scope()},
        "test_guard_liveness.py": {fn for fn, _ in _test_files()},
        "test_node_exe_single_source.py": set(_pytest_files()),
    }


def test_scope_rosters_match_mappings():
    """名册里每一支件的映射必须与消费名册**逐字相等**，且分桶真的接上（不再落 FULL）。"""
    for src, (table_name, roster) in SCOPE_ROSTER.items():
        table = getattr(ps, table_name, None)
        assert table is not None, f"{table_name} 常量没了——名册与映射两轨失去共同锚"
        assert src in table, (
            f"{src} 未进 {table_name}＝落 unknown → FULL，改一枚文件付一轮全量"
        )
        got = set(table[src].split())
        assert got == roster, (
            f"{table_name}[{src}] 与消费名册分叉：映射多 {sorted(got - roster)}、"
            f"名册多 {sorted(roster - got)}（值只挑一支＝宣称有覆盖但实际少跑）"
        )
        assert ps._classify(src) in ("tools", "precise"), f"{src} 没接上分桶"
        assert ps.unclassified_files([("M", src)]) == [], \
            "已归桶的文件仍被点名成「未归类」＝映射与显式化两轨分叉"
        picked = ps.select_tests([("M", src)])
        assert picked != "FULL", f"{src} 仍走全量，说明映射没生效"
        assert set(picked.split()) == roster, f"{src} 实跑集与名册不等：{picked!r}"


def test_named_consumers_read_the_file_by_name():
    """具名消费方必须在源码里逐字出现被映射文件名——拦「映射到名字像但不解析它」的假绿。"""
    for src, (_table, roster) in SCOPE_ROSTER.items():
        base = src.split("/")[-1]
        for name in roster:
            if name in ENUM_MODE_CONSUMERS or name == base:
                continue
            text = open(os.path.join(ROOT, "tests", name), encoding="utf-8").read()
            assert base in text, (
                f"tests/{name} 源码里没有 {base}——登记成 {src} 的消费方依据不足"
            )


def test_enumeration_consumers_actually_cover_the_mapped_files():
    """枚举型消费方的绊线＝现跑它的枚举器，被映射文件必须在扫面内。"""
    scopes = _enum_scopes()
    for src, (_table, roster) in SCOPE_ROSTER.items():
        base = src.split("/")[-1]
        for name in roster:
            if name not in ENUM_MODE_CONSUMERS:
                continue
            scope = scopes[name]
            assert src in scope or base in scope, (
                f"tests/{name} 的枚举面不再含 {src}——枚举关系已断，"
                "该枚必须从名字册摘掉（留在册里＝宣称有覆盖但实际不扫）"
            )


def test_roster_tripwire_is_not_an_empty_shell():
    """自证：名册之外的「名字像」配对必须过不了具名绊线（否则那条断言恒绿）。"""
    text = open(os.path.join(ROOT, "tests", "test_w_sub1_app_json_key.py"),
                encoding="utf-8").read()
    assert "test_architecture_views.py" not in text, (
        "test_w_sub1_app_json_key.py 现在提到了 test_architecture_views.py——"
        "具名绊线的判别力前提变了，须重算该枚的消费关系（并补进名字册）"
    )
    # 枚举面同样要有反例：被 scripts 枚举面排除的 tests/ 文件，不得算 check_change_linkage 的消费方
    assert not any(p.startswith("tests/") for p in _enum_scopes()["test_architecture.py"]), (
        "abspath 扫描面开始吃 tests/ 了——两支守卫测试的映射名册须补这枚枚举消费方"
    )


# ---------------------------------------------------------------------------
# FULL 跑面单源构造器（scripts/git-hooks/pytest_full_face.py）
#  第六效率批·落地 4（「做」）。
# 该模块治的是「账面禁跑、实际每次提交都跑」——所以它的守卫必须能把
# 「名单不执法」这个原状本身也钉成反例，否则换个人改回旧式两腿就静默失效。
# ---------------------------------------------------------------------------

FACE_CASES = [
    # (描述, 仓库面, 串行清单, disabled 名单, 期望串行组, 期望并行组)
    ("基线：串行一条 + 禁用一条，并行组只剩 c",
     ["tests/a.py", "tests/b.py", "tests/c.py"], ["tests/a.py"], ["tests/b.py"],
     ["tests/a.py"], ["tests/c.py"]),
    ("禁用档同时挂在串行组＝摘串行也绝不回落并行（原钩子的洞）",
     ["tests/a.py", "tests/b.py"], ["tests/a.py"], ["tests/a.py"],
     [], ["tests/b.py"]),
    ("名单为空＝与旧式全量同面（本模块不改判据，只加剔除）",
     ["tests/a.py", "tests/b.py", "tests/c.py"], [], [],
     [], ["tests/a.py", "tests/b.py", "tests/c.py"]),
    ("全被禁用＝两腿皆空，钩子须因此跳过 pytest 而非退回全量",
     ["tests/a.py", "tests/b.py"], [], ["tests/a.py", "tests/b.py"],
     [], []),
    ("串行清单写了仓库面之外的档＝原样交 pytest 报错（fail-closed，不静默吞笔误）",
     ["tests/a.py", "tests/b.py"], ["tests/gone.py"], [],
     ["tests/gone.py"], ["tests/a.py", "tests/b.py"]),
    ("禁用名单含仓库面之外的档＝不影响两组，另由现查绊线报腐化",
     ["tests/a.py"], [], ["tests/gone.py"],
     [], ["tests/a.py"]),
    ("并行组为空（只剩串行）＝不得产出空串当文件参数",
     ["tests/a.py"], ["tests/a.py"], [],
     ["tests/a.py"], []),
]


def _assert_face_invariants(all_files, serial, disabled, s, p):
    """三条不变量——与 pytest_full_face.build_face 文档字符串逐条对应。"""
    assert not (set(s) & set(p)), f"串行组∩并行组非空（{sorted(set(s) & set(p))}）＝同一档双算"
    assert not (set(disabled) & (set(s) | set(p))), \
        f"disabled 名单没真剔除：{sorted(set(disabled) & (set(s) | set(p)))} 仍在跑面上"
    assert list(s) == [f for f in serial if f not in set(disabled)], "串行组 ≠ 串行清单减禁用"
    dset, sset = set(disabled), set(serial)
    assert list(p) == [f for f in all_files if f not in sset and f not in dset], \
        "并行组 ≠ 仓库面减串行减禁用（多算＝白付墙钟，少算＝静默丢覆盖）"


@pytest.mark.parametrize("desc,all_files,serial,disabled,exp_s,exp_p", FACE_CASES)
def test_full_face_table(desc, all_files, serial, disabled, exp_s, exp_p):
    """表驱动钉死 build_face：加场景只加一行（与 select_tests 那套同体例）。"""
    s, p = pff.build_face(all_files, serial, disabled)
    assert s == exp_s, f"{desc}：串行组期望 {exp_s}，实得 {s}"
    assert p == exp_p, f"{desc}：并行组期望 {exp_p}，实得 {p}"
    _assert_face_invariants(all_files, serial, disabled, s, p)


def test_full_face_table_shape_floor():
    """自证名册不空心：至少覆盖「禁用落在串行组」与「两腿皆空」两类判据分叉。"""
    assert len(FACE_CASES) >= 7, f"跑面名册缩到 {len(FACE_CASES)} 行，判据覆盖不足"
    assert any(exp_s == [] and exp_p == [] for (_d, _a, _s, _x, exp_s, exp_p) in FACE_CASES), \
        "名册不再包含「全禁用」用例＝两腿皆空的边界失去绊线"
    assert any(f in ser and f in dis
               for (_d, _a, ser, dis, _s2, _p2) in FACE_CASES for f in _a), \
        "名册不再包含「禁用档挂在串行组」用例＝原钩子那个洞没有回归绊线"


def test_full_face_real_repo_is_consistent():
    """现查本仓：三源（仓库面／串行清单／config）拼起来必须严丝合缝，不靠自述。"""
    all_files = pff.repo_test_files()
    serial = pff.serial_files()
    disabled = pff.disabled_paths()
    assert len(all_files) >= 150, f"仓库面只有 {len(all_files)} 档＝扫描面被打断或目录改名"
    assert len(set(all_files)) == len(all_files), "仓库面有重复档"
    missing = [f for f in serial if f not in set(all_files)]
    assert not missing, (
        f"串行清单含仓库面之外的档 {missing}——pytest_serial_files.txt 腐化，"
        "显式参数会让 pytest 直接报错退出（门禁假绿→其实是没跑）"
    )
    gone = [f for f in disabled if f not in set(all_files)]
    assert not gone, f"disabled 名单含仓库面之外的档 {gone}——test.config.json 名册腐化"
    s, p = pff.build_face(all_files, serial, disabled)
    _assert_face_invariants(all_files, serial, disabled, s, p)
    # serial ⊆ 仓库面时，「除名单外零丢失」这条等式才成立——上面已断言前置
    assert set(s) | set(p) | set(disabled) == set(all_files), \
        "串行∪并行∪禁用 ≠ 仓库面：有档既没跑也没登记成禁用"
    assert len(s) + len(p) + len(disabled) == len(all_files), "计数不等＝有档被双算或漏算"


def test_full_face_cli_output_is_parseable_and_matches_pure_fn():
    """钩子按行前缀消费本脚本，输出形态变了钩子会静默退回旧式跑面——先在这里拦住。"""
    proc = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "git-hooks",
                                                         "pytest_full_face.py")],
                          capture_output=True, text=True, cwd=ROOT)
    assert proc.returncode == 0, f"跑面构造器非零退出：\n{proc.stderr[-800:]}"
    lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
    heads = [ln.split(":", 1)[0] for ln in lines]
    assert heads == ["DISABLED", "SERIAL", "PARALLEL", "TOTALS"], f"输出行序/前缀漂移：{heads}"
    got = {ln.split(":", 1)[0]: ln.split(":", 1)[1] for ln in lines}
    dis = got["DISABLED"].split()
    ser = got["SERIAL"].split()
    par = got["PARALLEL"].split()
    tot = got["TOTALS"].split()
    s, p = pff.build_face(pff.repo_test_files(), pff.serial_files(), pff.disabled_paths())
    assert dis == pff.disabled_paths() and ser == s and par == p, "CLI 输出与纯函数不等＝两轨分叉"
    assert [int(x) for x in tot] == [len(pff.repo_test_files()), len(s), len(p), len(dis)], \
        f"TOTALS 行与实际面不符：{tot} vs {len(pff.repo_test_files())},{len(s)},{len(p)},{len(dis)}"
    _assert_face_invariants(pff.repo_test_files(), pff.serial_files(), dis, ser, par)


def test_pytest_ignore_is_inert_for_explicit_files(tmp_path):
    """本模块存在的前提，直接对 pytest 现证（防「语义哪天变了还以为名单在执法」）。

    2026-10-11 实测：同一条 `--ignore=<a>`，目录口径把 a 收掉，显式文件口径照样收 a。
    ⇒ 钩子把 disabled 翻成 --ignore 却逐件显式传档＝纯装饰。若这条判定反过来成立
    （pytest 未来让 --ignore 压过显式参数），本函数当场红，须同步重估钩子口径。
    """
    a = tmp_path / "test_ignore_probe_a.py"
    b = tmp_path / "test_ignore_probe_b.py"
    for f in (a, b):
        f.write_text("def test_%s():\n    assert True\n" % f.stem.split("_")[-1],
                     encoding="utf-8")
    base = [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "-q",
            "--ignore=%s" % a, "--collect-only"]
    d = subprocess.run(base + [str(tmp_path)], capture_output=True, text=True, cwd=str(tmp_path))
    e = subprocess.run(base + [str(a), str(b)], capture_output=True, text=True, cwd=str(tmp_path))
    assert d.returncode == 0 and e.returncode == 0, \
        f"探针本身跑挂（rc {d.returncode}/{e.returncode}）：\n{d.stdout[-400:]}\n{e.stdout[-400:]}"
    assert "test_ignore_probe_a" not in d.stdout, \
        "目录口径下 --ignore 不再剔除 a——pytest 语义变了，须重估钩子是否还需要本模块"
    assert "test_ignore_probe_a" in e.stdout, (
        "显式文件参数下 --ignore 开始生效——disabled 名单已由钩子的 --ignore 腿真执法，"
        "pytest_full_face.py 的「真剔除」变成冗余（可退役，但须先删本段说明）"
    )
