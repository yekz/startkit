# -*- coding: utf-8 -*-
"""pre-commit pytest 三级分级裁剪（2026-08-16 初版 · 2026-08-22 重写映射）。

背景：原钩子每次 commit 全量跑 pytest（236 用例 ≈ 17s）。初版映射过粗——canon.d/ 任意子域、
tools/ 任意模块都落 unknown → FULL，等于 canon 域改动几乎永远全量。本版按「实际消费关系」
把 canon 子域 / tools 模块精确映射到最小测试集，仅保留真正影响全局的改动走 FULL。

规则（docs/system/工程纪律手册.md §一）：
级 1 — 秒级放行（不跑 pytest）：
  1. 仅 .md 文档（钩子外层已处理，此处兜底）
  2. 仅 admin-web 前端（.vue/.scss）— 由 pre-commit 的 admin-web 段（type-check/vitest）把关
  3. 仅 mock/测试样本/一次性产物（tests/tmp-*、scripts/tmp/、outputs/）

级 2 — 局部裁剪（只跑受影响测试）：
  4. 仅小程序页面（miniprogram/pages/）前端改动 → 页面源守卫子集 PAGES_TESTS
     （本仓无 CI 工作流文件可兜底：`git ls-files` 对 .github/workflows/、.gitea、
      gitlab-ci、jenkins 命中 0；页面改动派生的 canon 表与模板变量必须在此处就有人拦）
  5. 仅改组件目录（miniprogram/components/s-*）→ test_components.py
  6. 仅改后端入口（server/app/controllers/ApiController.ts）→ test_architecture.py
  6b. 仅改小程序桥测试（tests/miniprogram/*.test.js，深度 1）→ 消费方守卫子集
      MP_TEST_CONSUMERS（2026-10-03 建，遗项①）。被测侧不在这里：pre-commit 的 node:test
      段按 ^tests/miniprogram/ 独立整批触发，pytest 侧只需跑「会因这个测试文件而失真」的
      登记面与生成物对账。该目录下的共享基座（harness.js / build-cache.js / compile.js /
      fixtures/ / bridge/）仍走 unknown → FULL。
  7. 仅改某个 canon 子域 → 该域直接消费方测试（见 CANON_DOMAIN_TESTS）
  8. 仅改某个 tools/ 生成器 → 其生成物漂移校验测试（见 TOOLS_TESTS）
  9. 后端代码变更（server/）→ 守卫套件 GUARD_SUITE
     （2026-08-23 统一触发面：改业务代码必跑全部文档/canon/结构守卫，防漏检）
     （2026-08-31：admin-web/tests 已归档 docs/archive/admin-web-tests/，移出触发面）
  9b. 生成器变更（tools/gen_* / scripts/gen_*）→ 该域裁剪集 + 生成器路径闸门
     GENERATOR_PATH_GUARD（闸门扫的正是这批脚本，改注释不落闸门 = 形同虚设）
  9c. 工程流程域加回（K4 降档，2026-11-06）：staged 命中 canon.d/test-domains.yaml
     domains.process 触发面（hooks/部署/nginx/待办/bootstrap 类）且分支不落 FULL →
     该族名册并入裁剪集；级 1 全 skip（如仅改 docs/system/待办.md）也加回，不再零守卫。

级 3 — 全量（FULL）：
 10. 核心装配壳 / 加载基座：canon.yaml、canon.d/data.yaml、meta.yaml、conventions.yaml、
     tools/canon_schema.py、env/入口/测试基础设施 / 按域定向回归的裁剪逻辑自身
     （canon.d/test-domains.yaml、domain_scope.py、run-domain-tests.sh）→ FULL
     （影响全局，无法安全裁剪）
 11. 混合场景（多个不相关域同时改）→ FULL（无法安全裁剪）
 12. 无法归类 → FULL（保守兜底，不因映射不全而漏测）。该分支**不再是静默的**：
     `unclassified_files()` 列出肇因文件，run-guard-tests.py 打到 stderr 进日志，
     供按实测数据逐条补精确映射（见 PRECISE_TESTS）。

server/ 域（新后端 AdonisJS+Lucid，Node 侧门禁；P0-03 接入）：
  A. staged 含 server/**（非 .md、非 server/tmp/ 临时产物）→ 输出 `SERVER` 标记，
     pre-commit 据此跑 Node 侧门禁（tsc --noEmit + test:japa）。
  B. 若同时命中本脚本的 pytest 域（如 canon.d 变更）→ 输出 `SERVER FULL`，两条门禁都跑。
     SERVER 与 FULL 并列存在，互不吞并。

目录护栏（2026-08-22 新增）：EXCLUDE_DIRS 显式剔除 node_modules / miniprogram_npm / dist /
.build / __pycache__ 等构建产物。git 不跟踪这些目录（计数恒为 0），本护栏为 fail-closed
兜底——将来若误把构建产物纳入 git 跟踪，或 staged 获取方式被改，也不会因误扫而错判范围。

用法（钩子调用）：python pytest_scope.py → 输出空格分隔的测试文件（相对 tests/）
或 `FULL` 或 `SERVER`（可组合，空格分隔）或空串（跳过）。非零退出 = 解析失败
（钩子应 fail-closed）。
"""
import os
import subprocess
import sys

# —— test.config.json 文件级开关（接入）——
# 仅做 import + filter_files 调用，核心逻辑在 scripts/test_config.py（自由层）。
# fail-safe：test_config 缺失时 filter_files 返回原列表（所有 enabled）。
try:
    _TC_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    sys.path.insert(0, _TC_DIR)
    from test_config import filter_files as _tc_filter  # noqa: E402
except Exception:
    _tc_filter = None

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TESTS = os.path.join(ROOT, "tests")

# ========== 目录护栏：构建产物永不应进入裁剪判定 ==========
# 这些目录 git 不跟踪（ls-files 计数恒为 0），此处再显式剔除，双保险 fail-closed。
EXCLUDE_DIRS = (
    "node_modules/",
    "miniprogram_npm/",
    "dist/",
    ".build/",
    "__pycache__/",
    ".git/",
)

# ========== 核心模块白名单：改这些必须全量（影响全局、跨端、加载基座） ==========
CORE_MODULES = {
    # canon 加载基座（load_canon/load_guards 被绝大多数测试依赖）
    "tools/canon_schema.py",
    # 装配壳 / 全局元约束（无独立域断言，改即影响全 canon 加载）
    "canon.yaml",
    "canon.d/data.yaml",
    "canon.d/meta.yaml",
    "canon.d/conventions.yaml",
    # 新后端核心入口（M6 AdonisJS）：action 注册表 / cron 调度 / 认证入口 —— 改即影响全局
    "server/app/api/registry.ts",
    "server/app/cron/",
    "server/app/auth/",
    # 测试基础设施（改这些必 FULL，否则裁剪逻辑本身失效）
    "tests/_arch_util.py",
    "tests/test_architecture.py",
    "tests/test_components.py",
    "tests/conftest.py",
    "scripts/git-hooks/pytest_scope.py",
    # 按域定向回归的裁剪逻辑自身：改域表/解析器/统一入口 → FULL。
    # 判据：这三件决定「哪些测试会被选中」，改动它们等于改裁剪判据本身；
    # 只跑子集无法证明新判据安全，必须全量验证。与 tests/test_test_domains_fresh.py
    # 的 F 组断言互为呼应（守卫断言此事，此处实现此事）。
    "canon.d/test-domains.yaml",
    "scripts/git-hooks/domain_scope.py",
    "scripts/run-domain-tests.sh",
}

# ========== canon.d/ 子域 → 直接消费方测试（精确映射，避免一律 FULL） ==========
# 依据：test_*.py 的 import / load_canon().data.<域> 直接断言 / gen_*_js 生成物漂移校验。
CANON_DOMAIN_TESTS = {
    "canon.d/ai.yaml": "test_build_docs_engine.py",
    "canon.d/data.business.yaml": "test_structural_governance.py",
    "canon.d/data.collections.yaml": "test_structural_governance.py test_schema_ts_freshness.py",
    "canon.d/data.coverage.yaml": "test_coverage_family.py test_coverage_matrix_fresh.py",
    "canon.d/data.enums.yaml": "test_structural_governance.py",
    "canon.d/data.error_codes.yaml": "test_structural_governance.py",
    "canon.d/data.holidays.yaml": "test_structural_governance.py",
    "canon.d/data.notify_types.yaml": "test_structural_governance.py",
    # 脆断点登记（C1 ·  质量审计）：data.rbac.yaml 权限点数演进（20→21+）时
    # test_ssot_coverage.py::test_s3_all_perms_count_is_locked 必红（方案 §6.4 S7 锁①兜底断言，
    # 防生成器只渲染部分权限点）——属预期演进而非回归，勿误判；如需放行须先确认
    # «RBAC-矩阵总览» 与 canon-rbac.generated 同步收敛后同步此断言。
    "canon.d/data.rbac.yaml": (
        "test_rbac_matrix_fresh.py test_ssot_coverage.py test_rules_registry.py "
        "test_e2e_cure_contracts.py test_structural_governance.py"
    ),
    "canon.d/data.rules.yaml": "test_rules_registry.py",
    "canon.d/data.us.yaml": "test_us_list_fresh.py",
    "canon.d/deploy.yaml": "test_structural_governance.py",
    "canon.d/design.yaml": (
        "test_design_canon.py test_build_docs_engine.py test_structural_governance.py test_themes.py "
        # ：主题 token 值域变更直接决定卡片表面文字对比度 → 设计契约改动必跑对比度守卫
        # （R-UI-1）：design.yaml statusColor 是业务 status→s-tag 语义档 单源表本体 → 必跑该表契约守卫
        "test_theme_contrast.py test_ui_status_color_single_source.py"
    ),
    "canon.d/env.yaml": "test_build_docs_engine.py",
    "canon.d/guards.yaml": "test_guards_ratchet.py test_coverage_family.py test_action_routes_guard.py test_fixture_literal_guard.py test_design_debt.py test_no_team_fence_actions.py",
    "canon.d/stability.yaml": "test_stability_guard.py test_guards_ratchet.py",  # 稳定性分层清单 SSOT（2026-08-26 建）
    "canon.d/test-dedup.yaml": "test_dedup_family.py",
    # 孤儿库回收的前缀白名单（OD-07-B 建）：改这里＝改回收面，必跑对账守卫
    "canon.d/test-infra.yaml": "test_shared_upstream_contention.py",
    "canon.d/project.yaml": "test_build_docs_engine.py",
    "canon.d/ui.yaml": "test_structural_governance.py test_components.py",
}

# ========== tools/ 生成器/校验器 → 其生成物漂移校验测试 ==========
TOOLS_TESTS = {
    "tools/gen_rbac_matrix.py": "test_rbac_matrix_fresh.py",
    "tools/gen_rbac_js.py": "test_structural_governance.py",
    "tools/gen_rules_js.py": "test_rules_registry.py",
    "tools/gen_us_list.py": "test_us_list_fresh.py",
    "tools/gen_coverage_matrix.py": "test_coverage_matrix_fresh.py",
    "tools/gen_coverage_yaml.py": "test_coverage_family.py",
    "tools/coverage_ratchet.py": "test_coverage_family.py",
    "tools/gen_dedup_matrix.py": "test_dedup_family.py",
    "tools/gen_action_index.py": "test_dedup_family.py",
    "tools/check_wxml_handlers.py": "test_wxml_handlers.py test_wxml_testdb_guard.py",
    "tools/build_docs.py": "test_build_docs_engine.py test_structural_governance.py",
    "tools/validate_design.py": "test_design_canon.py test_design_debt.py",
    "tools/check_design_debt.py": "test_design_debt.py",
    "tools/check_contrast.py": "test_design_canon.py",
    "tools/ssot_route.py": "test_design_canon.py",
    "tools/check_ssot_completeness.py": "test_ssot_completeness.py",
    "tools/gen_theme_code.py": "test_structural_governance.py",
    "tools/gen_enums_js.py": "test_structural_governance.py",
    # status→s-tag 语义档 单源表生成器（R-UI-1）：产物漂移与契约同档定性
    "tools/gen_status_color_js.py": "test_structural_governance.py test_ui_status_color_single_source.py",
    "tools/gen_collections_js.py": "test_structural_governance.py",
    "tools/gen_business_js.py": "test_structural_governance.py",
    "tools/gen_holidays_js.py": "test_structural_governance.py",
    "tools/gen_notify_js.py": "test_structural_governance.py",
    "tools/gen_field_docs.py": "test_structural_governance.py",
    # 稳定性守卫自身（建，守卫的守卫：改守卫必跑其测试）
    "scripts/check_stability_change.py": "test_stability_guard.py",
    "scripts/lib/stability_common.py": "test_stability_guard.py",
    "scripts/git-hooks/commit-msg": "test_stability_guard.py",
    # 钩子装机脚本的原子替换契约（建；改装机脚本只跑这一支即可定性）
    "scripts/install-git-hooks.sh": "test_install_git_hooks_atomic.py",
    # 合并派发门禁与跳账登记位（改这三件＝改 merge 派发面/欠账可见性，同一支夹具守卫定性）
    "scripts/git-hooks/pre-merge-commit": "test_install_git_hooks_atomic.py",
    "scripts/git-hooks/post-commit": "test_install_git_hooks_atomic.py",
    "scripts/git-hooks/no_verify_ledger.py": "test_install_git_hooks_atomic.py",
    # 提交入口自身的行为契约（建映射：此前改 git-lock 选不出任何测试＝零守卫）
    "scripts/git-lock": "test_git_lock.py test_git_lock_merge_diagnosis.py",
    # v1 锁本体（建映射；此前只有 bash 侧有映射，改本文件即落 FULL）。
    # 映射依据＝两支测试**直接驱动**它，不是名字像：
    #   · test_git_lock.py 以 `python scripts/git-lock.py acquire --ttl/--block --owner`
    #     子进程实跑孤儿锁抢占契约（常量 LOCK_PY），并静态检查 bash 侧 trap 接线
    #   · test_git_lock_merge_diagnosis.py 把本文件连同 `scripts/git-lock` 一起拷进沙箱跑
    "scripts/git-lock.py": "test_git_lock.py test_git_lock_merge_diagnosis.py",
    # --no-verify 联动欠账事后审计件（建）
    "scripts/audit_no_verify_linkage_debt.py": "test_audit_no_verify_linkage_debt.py",
    # 改动联动检查器本体（建映射，消费名册绊线见 tests/test_scope_guard.py::
    # test_scope_rosters_match_mappings——映射与名册双向相等，防「值只挑一支」的漂移）。
    # 五枚依据逐条读过源码，两类消费都算：
    #   · 具名：test_linkage_conditional_block_noise.py / test_mp_page_registration.py
    #     以 importlib 按路径加载本文件再调 load_rules/evaluate；
    #     test_w_sub1_app_json_key.py 把本文件列进 GUARD_FILES 做「禁双兼容键名」静态扫描；
    #     test_audit_no_verify_linkage_debt.py 将本文件拷进夹具供审计件只读复用。
    #   · 枚举：test_architecture.py 的 abspath 棘轮把 scripts/**/*.py 整片注入扫描面
    #     （_iter_abspath_scope 的第二趟 prod_py(ROOT/scripts)），改坏本文件即红在那儿。
    "scripts/check_change_linkage.py": (
        "test_linkage_conditional_block_noise.py test_mp_page_registration.py"
        " test_w_sub1_app_json_key.py test_audit_no_verify_linkage_debt.py"
        " test_architecture.py"
    ),
    # flush 轮数「断言不变」对拍闸本体（第十七批收 §26.6 疑点④）。消费关系逐枚读过源码，
    # 两类都算：
    #   · 具名＝tests/test_mp_flush_gate.py：`TOOL = os.path.join(ROOT, "tools",
    #     "mp_flush_differential.py")` ＋ `importlib.import_module("mp_flush_differential")`，
    #     把本件当被测对象实跑纯函数与篡改自证；
    #   · 枚举＝tests/test_architecture.py 的 abspath 棘轮：`_iter_abspath_scope()` 现查本件在扫面内
    #     （ROOT 全源码扩展名那趟覆盖 tools/ 下的 .py），本件写坏绝对路径即红在那儿。
    # 生成器路径闸门（GENERATOR_PATH_PREFIXES）只吃 `gen_*`，本件不适用，故不叠。
    "tools/mp_flush_differential.py": "test_mp_flush_gate.py test_architecture.py",
}

# ========== 精确映射：高频改动面 → 真正读它的守卫（建，P1） ==========
# 背景：`_classify` 的兜底是「未收录 → unknown → FULL」。实测 400 笔历史提交里 54.5% 落全量，
# 其中大量是 2–5 个文件的小改动（典型＝发布回写笔：canon.d/deploy.yaml + miniprogram/version.ts）。
# 本表只收录**已逐个读过守卫源码、确认它真的解析该文件**的映射，不做猜测式收敛——
# 猜错的代价是漏测，比多跑几分钟贵得多。未收录的高频面仍走 FULL（由 run-guard-tests.py
# 点名打印，见 unclassified_files()），后续按实测数据逐条补。
PRECISE_TESTS = {
    # app.json：两件守卫都直接以 _APP_JSON 常量解析该文件
    #   test_mp_page_registration.py —— 新增页面目录必须登记进 pages/subpackages
    #   test_w_sub1_app_json_key.py   —— 分包键名必须是官方小写 subpackages
    "miniprogram/app.json": "test_mp_page_registration.py test_w_sub1_app_json_key.py",
    # version.ts：无任何守卫解析其内容（实测全仓 grep 仅散文提及），故不能映射到「读它的守卫」；
    # 映射到「发布对账族」＝该文件变更时真正需要重验的三件（deploy.yaml 结构 + 提交对账 + MP 库）。
    "miniprogram/version.ts": (
        "test_structural_governance.py test_deploy_commit_pairing.py test_deploy_mp_lib.py"
    ),
    # 该支无具名消费方（现查全仓点名它的只有 __pycache__ 与 scripts/tmp 日志），
    # 故名字册＝枚举消费方两枚＋自身。
    "tests/test_linkage_conditional_block_noise.py": (
        "test_linkage_conditional_block_noise.py test_guard_liveness.py"
        " test_node_exe_single_source.py"
    ),
    # 第十六批新建的两支 pytest 守卫（第十七批收 §26.6 疑点④）。名字册判据＝
    # 「谁会因为这两支测试失真而红」，逐枚读过源码：
    #   · 枚举消费方两枚（实跑枚举器现查，两档都在扫面内）
    #     test_guard_liveness.py（`_test_files()` 逐支 tests/test_*.py 读源码：L1 模块级 skip＋
    #       L3 ROOT 锚定字面路径存在性）
    #     test_node_exe_single_source.py（`_pytest_files()` 枚举后查 NODE_EXE 读法与 skip 退让）
    #   · 自身也在值里＝改测试必跑测试本体，否则「改坏了但没人跑」。
    #   · 具名侧现查为空：全仓点名这两支的只有 `test.config.json` 登记面与 docs 散文；
    #     tests/test_wxml_handlers.py／tests/_node_util.py 只在注释里提到 test_mp_shard_mode.py，
    #     它们不解析该文件内容，故不算消费关系、不具名收录。
    "tests/test_mp_flush_gate.py": (
        "test_mp_flush_gate.py test_guard_liveness.py test_node_exe_single_source.py"
    ),
    "tests/test_mp_shard_mode.py": (
        "test_mp_shard_mode.py test_guard_liveness.py test_node_exe_single_source.py"
    ),
}

# ========== 小程序桥测试（tests/miniprogram/*.test.js）→ 真正读它的守卫（建，遗项①） ==========
# 此前该面全落 unknown → FULL：改一个 coverage-*.test.js 也要跑完 151 个 pytest 文件。
# 裁剪之所以安全，是因为**被测的那一侧并没有被裁掉**——pre-commit 的 node:test 段按
# `^tests/miniprogram/` 独立整批触发（见钩子「触发判定（被测对象维度）」＋ domain_scope 的 mp_mode），
# pytest 侧只需要跑「会因这个测试文件变化而失真的登记面／生成物」，逐个读过源码后收录如下：
#   · 直接扫 tests/miniprogram/ 目录或 *.test.js 内容的守卫
#     test_action_routes_guard（TEST_GLOB）／test_fixture_literal_guard（SCAN_ROOT，ARCH-08）
#     test_render_dependency_guard（SCAN_ROOT）／test_ssot_coverage（S2 幽灵权限点取被拒字面量）
#     test_rules_registry（G-R test_loc 行锚）／test_seed_canon_contract（S1 裸 db.seed 字面量）
#     test_e2e_cure_contracts（MINIPROG 目录）／test_placeholder_openid_carrier（扫描面含该目录）
#   · 以它为输入再生成的对账件（改了测试不重生成即红）
#     test_dedup_family（tools/gen_dedup_matrix.py 扫 coverage-*.test.js）
#     test_coverage_matrix_fresh（tools/gen_coverage_matrix.py 扫 *.test.js 的 call('action')）
#     test_structural_governance（action-权威覆盖索引，verify_ssot 的「改 tests/miniprogram 覆盖后忘重生成」分支）
#   · 新增／改名／删除一个测试文件必须同步的登记面
#     test_sync_test_config（node_test files map == 磁盘 *.test.js）
#     test_us_coverage（test_loc 指向的测试文件存在性）／test_test_citation_guard（文档引用活路径）
#     test_test_domains_fresh（域表 glob 对受控文件展开，新测试文件不落入任何域即红）
# **只收深度 1 的 *.test.js**：harness.js / build-cache.js / compile.js / fixtures/ / bridge/ 是
# 全体测试的共享基座，动它们影响的是「所有测试怎么跑」，仍按 unknown → FULL 保守处理。
# （第十七批复核：`tests/miniprogram/harness.js` 的 FULL 归属就是这两行说的设计口径，
#  不是漏登记——它的消费面＝全体桥测试＋十余支守卫，裁不出一个「真正读它的守卫」子集。）
MP_TEST_RELPATH = "tests/miniprogram/"
MP_TEST_CONSUMERS = (
    "test_action_routes_guard.py test_fixture_literal_guard.py test_render_dependency_guard.py"
    " test_ssot_coverage.py test_rules_registry.py test_seed_canon_contract.py"
    " test_e2e_cure_contracts.py test_placeholder_openid_carrier.py"
    " test_dedup_family.py test_coverage_matrix_fresh.py"
    " test_structural_governance.py"
    " test_sync_test_config.py test_us_coverage.py test_test_citation_guard.py"
    " test_test_domains_fresh.py"
)


def _is_mp_bridge_test(path):
    """tests/miniprogram/ 深度 1 的 *.test.js（小程序逻辑 E2E 测试主体）。"""
    norm = path.replace("\\", "/")
    if not norm.startswith(MP_TEST_RELPATH):
        return False
    tail = norm[len(MP_TEST_RELPATH):]
    return tail.endswith(".test.js") and "/" not in tail


# ========== 生成器路径闸门触发面（建） ==========
# tests/test_generator_path_truth.py 扫 tools/ 与 scripts/ 下的全部 gen_* 脚本
# （注释/docstring 声称的输出路径、模板源、登记表路径必须真实存在）。凡改生成器都带上它：
# 裁剪集若不含闸门，改注释类改动就扫不到路径漂移。
GENERATOR_PATH_GUARD = "test_generator_path_truth.py"
GENERATOR_PATH_PREFIXES = ("tools/gen_", "scripts/gen_")

# 只读/辅助文件：改动不触发守卫重扫（但仍须守门时回 FULL）
NO_GUARD_SUFFIXES = (
    # 前端（admin-web 由 pre-commit 的 Vue-TSC Ratchet 门禁把关，vitest 段现被
    # test.config.json 禁用；pytest 侧不守前端规则）
    ".vue", ".scss",
    # docs（hook 外层已跳过纯 md，此处兜边界；server/ 的 .md 变更同样不触发 Node 门禁）
    ".md",
    # 一次性/临时产物（不涉及守卫生效面）
    "/outputs/",
    "/scripts/tmp/",
    "/tools/tmp/",
    "/tests/tmp-",
)

# 组件目录（四件套变化 → 只跑 components 守卫）
COMPONENTS_RELPATH = "miniprogram/components"

# 后端入口（server 新后端：AdonisJS Controller 集中在 server/app/controllers/）
ROUTES_RELPATH = "server/app/controllers/ApiController.ts"

# 小程序页面目录（页面源改动 → 跑 PAGES_TESTS，级 2）
PAGES_RELPATH = "miniprogram/pages"

# ========== 页面源守卫子集 PAGES_TESTS（建，收裁剪面静默放行缺口） ==========
# 判据：只收「输入 = miniprogram/pages/** 源码」且**不依赖 MySQL/node 测试库**的守卫——
# 本仓无 CI 工作流文件（`git ls-files` 对 .github/workflows/、.gitea、gitlab-ci、jenkins
# 命中 0），页面改动若落 here=skip 即零守卫，派生表漂移只能由下一位 merge 方付账。
# 依赖面附注：wxss 编译闸要 miniprogram/node_modules 里的官方编译器二进制（随 `cd miniprogram &&
# npm install` 落盘）；缺件按 fail-closed 报红并点名缺件，属环境未备（先跑 `scripts/bootstrap-dev.sh`），
# 不是页面源码故障——禁因此把该件从子集里摘出。
#   · test_coverage_family.py      canon.d/data.coverage.yaml（tools/gen_coverage_yaml.py
#                                  从页面 .ts 的 call()/跳转边 + .wxml 的 bind*/catch*
#                                  交互点派生）与页面源码逐行对账——实证漏网案即
#                                  「mine 页新增 ensurePrivacy 事件未重编 canon」
#   · test_wxml_vars.py            页面 .wxml 模板引用的顶层标识符必须在同名 .ts 声明
#                                  （未声明恒 undefined 且运行时无报错）
#   · test_mp_page_registration.py 新增页面目录必须登记进 app.json 的 pages/subpackages
#   · test_wxss_compile_guard.py   页面 .wxss 过微信官方编译器（tools/check_wxss_compile.py）——
#                                  同族 wxss 守卫只做正则取规则体，语法错在五面全绿、
# 显式**不收** test_wxml_handlers.py：它同一文件内的 L4 渲染边界用例会迁移 MySQL 测试库
# 并起 node harness（直跑实测 41s），把 DB 争用面引入「只改了一个页面」这条最短路径，
# 并行会话下假红概率高于收益（A 类 handler 缺失由 FULL 与人工 `--a-only`（~2s）覆盖）。
PAGES_TESTS = (
    "test_coverage_family.py test_wxml_vars.py test_mp_page_registration.py "
    "test_wxss_compile_guard.py"
)

# ========== server/ 域（新后端 AdonisJS+Lucid，Node 侧门禁；P0-03） ==========
# 命中语义：staged 含 server/**（非 .md、非 server/tmp/ 临时产物）→ 输出 SERVER 标记，
# pre-commit 据此执行 Node 侧门禁（cd server && npx tsc --noEmit + cd server && npm run test:japa）。
# 精确映射：node_modules 由 EXCLUDE_DIRS 剔除；server/tmp/ 由 _is_level1_skip 的 tmp 段剔除；
#   .md 文档由 NO_GUARD_SUFFIXES 剔除。
SERVER_RELPATH = "server/"
SERVER_MARK = "SERVER"

# ========== 守卫套件 GUARD_SUITE（新增，P0-A 统一触发面） ==========
# 背景：此前「改后端路由/业务文件」只跑 test_architecture 单个守卫，权限点 SSOT、规则登记册、
# 集合三向等 AI 最易漏维护的守卫不在裁剪集 → 漏检。本套件圈住文档/canon/结构守卫层，
# 是「几乎每次提交应优先拦截」的守卫层。产品功能测试（node:test/vitest）绝不进此套件，
# 由 pre-commit 后段的类别触发单独执行。
# 形态（K5 拼接修正）：真 tuple、逐条带逗号。此前各条目之间无逗号，整块是一枚
# 隐式拼接 str，消费端靠 `.split()` 侥幸可用——任何一条名字里出现空格即静默丢档。
# 消费端（本文件 select_tests、tests/test_scope_guard.py、tests/test_team_snapshot_guard.py）
# 一律直接迭代，不再 `.split()`；形状判据守卫＝tests/test_scope_guard.py::test_guard_suite_is_true_tuple。
GUARD_SUITE = (
    "test_architecture.py",            # A 系列：路由动词/乐观锁/绝对路径/内存等架构护栏
    "test_ssot_coverage.py",          # S1-S5：权限点四层 SSOT（含 R2 staged 联动守卫）
    "test_action_routes_guard.py",    # ARCH-16/19：action↔routes 一致性 + node 侧 action ratchet
    "test_fixture_literal_guard.py",  # ARCH-08：tests/miniprogram/ 禁裸 fixture 字面量
    "test_stability_guard.py",        # 稳定性分层守卫（2026-08-26：冻结/受控层变更拦截 + 标记强制）
    "test_build_cache_fresh.py",      # ARCH-10：.build 编译缓存 manifest 内容 hash 守卫
    "test_render_dependency_guard.py", # ARCH-09：契约文件零编译（渲染依赖守卫）
    "test_dedup_family.py",           # ARCH-02：覆盖去重矩阵（权威存在性/唯一性/冗余 ratchet + 跨轨双钉对账）
    "test_rules_registry.py",         # G-R：业务规则登记册语义/位置/生成物新鲜度
    "test_structural_governance.py",  # G-2/G-4/G-7/G-8/G-10：集合三向/枚举对账/租户隔离/备份
    "test_rbac_matrix_fresh.py",      # S-fresh：RBAC 矩阵生成物逐行一致
    "test_us_list_fresh.py",          # U-fresh：US 清单生成物逐行一致
    "test_cron_task_doc_sync.py",     # 定时任务清单表 ↔ server/app/tasks/*.task.ts 对账（含 cron 表达式两处真相）
    "test_design_canon.py",           # G-D：设计体系契约/幽灵 token/对比度已知失败
    "test_themes.py",                 # 主题注册表/前端白名单/后端白名单对齐
    "test_no_silent_catch.py",        # DEBT-A5/A7：server/app 禁静默 catch（须留痕或 catch-allow）
    "test_team_snapshot_guard.py",   # G-SS：teams 写侧名册＋模型钩子＋桥直写点三处失效面（2026-10-16 第二十四批结案现查的盲区：
    #   改 server/tests/bridge/**、services/lib/team-snapshot.ts、controllers/TeamsController.ts 只点本套件那 16 枚，
    #   选不到这支守着「名册外写入即留陈旧袋」的守卫，故已落地件可被合并头整档回退而门禁全程不响。纯静态扫描、零库零网络，
    #   现跑 9 passed / 0.2s；反向钉＝tests/test_team_snapshot_guard.py::G-SS-14（套件必须含本件，缺即红）
    "test_audit_coverage_guard.py",   # G-AUDT-1：registry ACTION_META 全集 → handler 源码反查写侧是否落 audit(（2026-10-18 老板裁「乙」口径落地）。
    #   改 server/app/controllers/**、server/app/api/registry.ts 若漏选本件，新增写腿可以整档不带审计落库而门禁全程不响；
    #   纯静态扫描、零库零网络，现跑 3 passed / 0.25s
)

# 后端代码变更 → 守卫套件触发面（改业务代码必跑全部守卫，而非单一守卫）
BACKEND_GUARD_TRIGGERS = (
    "server/",             # server 后端——AI 最常动、最易漏维护守卫的地方
    # ：admin-web/tests 已归档 docs/archive/admin-web-tests/，不再作为触发面
)

# ========== 工程流程域加回（K4 降档） ==========
# 名册与触发面单源＝canon.d/test-domains.yaml domains.process（triggers 为仓库根相对 glob，
# pytest_extra 为 tests/ 下路径），由 domain_scope 解析——本文件不抄第二份名册。
# 加回语义：staged 命中 triggers 且分支不落 FULL 时，把该族并入裁剪集。级 1 全 skip
# 也加回：改待办类文档（docs/system/待办.md）此前零守卫，现在跑该族。
# FULL 分支不动（全量面本就含族）；族内已点名件与 picked 并集自然去重。
# fail-soft：域表读不到／解释器缺 pyyaml＝不加回（触发面文件此时仍按原分类走，
# 多为 unknown → FULL，保守多跑不少跑）。
_PROCESS_DOMAIN_KEY = "process"
_process_domain_cache = None


def _process_domain():
    """(triggers, 族名册 basename 列表)；读不到＝([], [])。进程内缓存一次。"""
    global _process_domain_cache
    if _process_domain_cache is None:
        try:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            import domain_scope as ds  # noqa: PLC0415
            spec = ds.load_domains()["domains"].get(_PROCESS_DOMAIN_KEY) or {}
            _process_domain_cache = (
                list(spec.get("triggers") or []),
                [p.replace("\\", "/").split("/")[-1] for p in spec.get("pytest_extra") or []],
            )
        except Exception:
            _process_domain_cache = ([], [])
    return _process_domain_cache


def _process_domain_files_to_run(files):
    """staged 命中工程流程域触发面 → 返回族名册（basename）；未命中／读不到 → 空集。"""
    triggers, names = _process_domain()
    if not triggers or not names:
        return set()
    try:
        import domain_scope as ds  # noqa: PLC0415
    except Exception:
        return set()
    for item in files or []:
        f = item[1] if isinstance(item, tuple) else item
        if _is_excluded(f):
            continue
        if ds.match_any(f.replace("\\", "/"), triggers):
            return set(names)
    return set()


def staged_files():
    """返回 (git_status, path) 列表（A=新增/M=修改/D=删除/R=重命名）。

    2026-08-23 升级（S3）：从 --name-only 改为 --name-status，让 select_tests 感知删除（D）。
    删除 canon 子域 / 核心模块会破坏全局加载，必须 FULL（原实现只按路径分类，删除被当普通修改裁剪）。
    """
    r = subprocess.run(
        ["git", "-c", "core.quotePath=false", "diff", "--cached", "--name-status"],
        capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        return []
    out = []
    for line in r.stdout.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        status = parts[0][0] if parts else "M"  # 取状态字母（R 重命名等）
        path = parts[1] if len(parts) > 1 else parts[0]
        if len(parts) > 2:
            # R100\told\tnew → 新路径是重命名后的目标，按 M 语义处理（内容已改）
            path = parts[2]
            status = "M"
        out.append((status, path))
    return out


def _is_excluded(path):
    """目录护栏：构建产物目录直接剔除（fail-closed 兜底）。"""
    norm = path.replace("\\", "/")
    for d in EXCLUDE_DIRS:
        if d in norm:
            return True
    return False


def _is_core(path):
    for c in CORE_MODULES:
        if c.endswith("/"):
            if path.startswith(c) or path == c.rstrip("/"):
                return True
        elif path == c:
            return True
    return False


def _is_level1_skip(path):
    """级 1：秒级放行——前端/文档/临时产物，不跑 pytest。

    小程序页面（miniprogram/pages/）**不在此列**：它落级 2 的 PAGES_TESTS（见该常量注释）。
    """
    # 后缀豁免（.vue/.scss/.md/临时产物）
    for s in NO_GUARD_SUFFIXES:
        if s in path:
            return True
    # 路径段豁免（scripts/tools/server 的 tmp 目录 = 一次性临时产物，不涉守卫生效面）
    segs = path.replace("\\", "/").split("/")
    for i, seg in enumerate(segs[:-1]):
        if seg == "tmp" and i == 1 and (segs[0] in ("scripts", "tools", "server")):
            return True
        if seg == "outputs" and i == 0:
            return True
        # admin-web 前端（.vue/.scss）由 pre-commit 的 Vue-TSC Ratchet 门禁把关；
        #  admin-web/tests 已归档 docs/archive/（docs 域 → 全量 pytest 兜底），
        # 不再需要特殊落到 unknown → FULL。
        if seg == "admin-web" and i == 0 and "tests/" not in path.replace("\\", "/"):
            return True
    return False


def _is_server(path):
    """server/ 域（AdonisJS 新后端）。命中 → 触发 Node 侧门禁（SERVER 标记）。"""
    norm = path.replace("\\", "/")
    if not (norm == "server" or norm.startswith(SERVER_RELPATH)):
        return False
    # server/ 下 .md 文档、server/tmp/ 临时产物（japa 测试库/一次性脚本/夹具）不触发 Node 门禁
    # 注：server/tmp/ 全量未纳入 git 跟踪且 gitignore，此判断为 fail-closed 兜底（误跟踪亦不误触发）
    if _is_level1_skip(norm) or norm.startswith("server/tmp/"):
        return False
    return True


def _classify(path):
    """对单个文件分类：'core' / 'components' / 'pages' / 'routes' / 'canon' / 'tools' / 'backend' / 'server' / 'mp_test' / 'skip' / 'unknown'。"""
    if _is_core(path):
        return "core"
    if _is_level1_skip(path):
        return "skip"
    # server/ 域（AdonisJS 新后端）→ Node 侧门禁（SERVER 标记），不落入 unknown（否则误升 FULL 全量 pytest）
    if _is_server(path):
        return "server"
    if path.startswith(COMPONENTS_RELPATH + "/") or path == COMPONENTS_RELPATH:
        return "components"
    if path.startswith(PAGES_RELPATH + "/") or path == PAGES_RELPATH:
        return "pages"
    if path.startswith(ROUTES_RELPATH + "/") or path == ROUTES_RELPATH:
        return "routes"
    if _is_mp_bridge_test(path):
        return "mp_test"
    if path in CANON_DOMAIN_TESTS:
        return "canon"
    if path in TOOLS_TESTS:
        return "tools"
    if path in PRECISE_TESTS:
        return "precise"
    # 后端代码/测试变更 → 守卫套件触发面（统一：改业务代码必跑全守卫）
    if any(path.startswith(p) for p in BACKEND_GUARD_TRIGGERS):
        return "backend"
    return "unknown"


def select_tests(files):
    """三级裁剪：返回要跑的测试文件列表或 'FULL' 或 ''。

    files 元素可为 (status, path) 元组（staged_files 输出）或纯路径字符串（测试直呼）。
    """
    if not files:
        return ""

    buckets = set()
    picked = set()  # 级 2 精确映射命中的测试文件
    server = False  # server/ 域命中 → 输出 SERVER（Node 侧门禁）
    for item in files:
        if isinstance(item, tuple):
            status, f = item[0], item[1]
        else:
            status, f = "M", item
        if _is_excluded(f):
            continue
        if _is_server(f):
            server = True
        # S3：删除（D）canon 子域 / canon.yaml / 核心模块 → 全局加载受影响 → FULL。
        # 原实现只按路径分类，删除被当普通修改裁剪，可能漏掉「删子域破坏装配壳」的回归。
        if status == "D" and (f == "canon.yaml" or f.startswith("canon.d/") or _is_core(f)):
            return "FULL"
        cls = _classify(f)
        buckets.add(cls)
        if cls == "canon":
            picked.update(CANON_DOMAIN_TESTS[f].split())
        elif cls == "tools":
            picked.update(TOOLS_TESTS[f].split())
        elif cls == "precise":
            picked.update(PRECISE_TESTS[f].split())
        # 生成器路径闸门：随任何 gen_* 改动一起跑（unknown 分支下面会升 FULL，闸门必跑，无需重复登记）
        if f.startswith(GENERATOR_PATH_PREFIXES):
            picked.add(GENERATOR_PATH_GUARD)

    # 级 3：涉及 core 或 unknown → 全量
    if "core" in buckets or "unknown" in buckets:
        return ("SERVER " if server else "") + "FULL"

    # 工程流程域加回（K4）：staged 命中该域触发面 → 族并进裁剪集（含级 1 全 skip 的路径）。
    process_names = _process_domain_files_to_run(files)

    # 级 2：精确映射 + 后端守卫套件。注意 components/pages/routes/backend 与 canon/tools 可能并存，
    # 必须把 picked（canon/tools 精确映射的测试）+ 守卫套件一并带上，否则会漏测。
    result = set(picked)
    if "components" in buckets:
        result.add("test_components.py")
    if "pages" in buckets:
        result.update(PAGES_TESTS.split())
    if "mp_test" in buckets:
        result.update(MP_TEST_CONSUMERS.split())
    # server/ 域 = 新后端业务代码（BACKEND_GUARD_TRIGGERS 就是 "server/"），
    # 但 _classify 对 server/ 先返回 "server"（Node 侧门禁标记）跳过了 "backend" 分支，
    # 故此处用 server=True 标志同时触发 GUARD_SUITE（守卫套件必须跑）。
    if "routes" in buckets or "backend" in buckets or server:
        result.update(GUARD_SUITE)
    result.update(process_names)

    # 级 1：无待跑件（全 skip 且未命中工程流程域，或剔除后为空）→ 跳过
    if not result:
        return "SERVER" if server else ""

    if result:
        # test.config.json 文件级过滤
        if _tc_filter is not None:
            filtered = _tc_filter("pytest", sorted(result))
            if not filtered:
                # 全部被禁用 → fail-closed 回退 FULL（修正）。
                #
                # 原行为是「当作空结果返回 ''」。单看无 server 标记时是安全的（pre-commit
                # 见空 scope 置 __SKIP_SERVER_ONLY__，本次改动不跑 pytest），但**有 server
                # 标记时返回的是 "SERVER"**——映射命中的那批守卫虽全被禁用，server 腿照跑，
                # 提交者看到的是「scope=SERVER pytest 命中」，完全看不出自己点名的那批
                # pytest 守卫已被 test.config.json 关掉 ⇒ 静默放行。
                #
                # 更要紧的是本仓的真实踩点：scripts/git-lock.py 的 TOOLS_TESTS 映射值
                # 就是 test_git_lock.py + test_git_lock_merge_diagnosis.py（test_scope_guard
                # 有专例断言锁死这个映射）。关掉这两件降速后，该映射
                # 的目标集被过滤成空 ⇒ 原行为下改锁本体时 pytest 一件不跑，而锁本体正是
                # 多会话并发提交靠它串行化的那层。契约断成静默，比降级本身更坏。
                #
                # 故改为 fail-closed：目标集被清空说明「点名要跑的东西全没了」，此时退回
                # FULL（全量会带 --ignore，仍尊重 files map 的禁用），而不是假装无事发生。
                # 判据零改动——只把「空结果」这条出口从静默跳过换成全量兜底。
                return "SERVER FULL" if server else "FULL"
            result = set(filtered)
        return ("SERVER " if server else "") + " ".join(sorted(result))

    # 兜底（理论：buckets 非空且非全 skip 时必有 result；唯剩余 server 命中单独押在最后）
    return "SERVER" if server else "FULL"


def unclassified_files(files):
    """返回「落 FULL 且原因是未归类」的文件清单（与 select_tests 同判据）。

    存在的意义：`unknown → FULL` 是 fail-closed 兜底，本身正确；但它**静默**——
    提交者只看到「全量 pytest」，看不出是哪个文件把范围顶上去的，于是既无法优化
    也无法察觉「某个高频改动面其实一直没被收录」。本函数把该清单显式化，由
    run-guard-tests.py 打到 stderr（进 pre-commit 日志），供按实测数据逐条补映射。
    """
    out = []
    for item in files or []:
        status, f = (item[0], item[1]) if isinstance(item, tuple) else ("M", item)
        if _is_excluded(f):
            continue
        if status == "D" and (f == "canon.yaml" or f.startswith("canon.d/") or _is_core(f)):
            continue
        if _classify(f) == "unknown":
            out.append(f)
    return sorted(set(out))


def main():
    files = staged_files()
    tests = select_tests(files)
    if tests == "FULL":
        print("FULL")
    elif tests:
        print(tests)
    else:
        print("")
    return 0


if __name__ == "__main__":
    sys.exit(main())
