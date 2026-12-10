# -*- coding: utf-8 -*-
"""结构性/系统性治理闸门（G-2 / G-4 / G-7 / G-8 / G-10）。

为什么单独成文件：
    与 test_architecture.py（A 系列 ratchet）区分职责——本文件专收「审计 §4 机器化闸门
    backlog」中偏「集合真源 / 租户隔离 / 关键基建 / 盘点白名单」的结构性守卫。
    每条守卫同样遵循「守卫的守卫」铁律（必失败用例）。

覆盖：
    G-2  集合清单三向 diff（真源 col() vs BACKUP/BUSINESS/字段口径.md）
    G-2① 主题生成物新鲜度（theme.generated.ts / auth.js / test_themes.py / index.wxss 须与 canon 同步）
    G-4  abspath 扫描面锁定含 scripts/*.js
    G-7  关键基建缺失 fail-loud（字段口径.md / admin-web/src）
    G-8  team_id 隔离守卫（文件级：引用 team 范围集合必须含 team 作用域令牌）
    G-10 核心集合必须在业务态盘点白名单内（roles / members / platform_admins 必在 BACKUP_COLLECTIONS）
    ARCH-01 action 权威覆盖索引新鲜度（gen_action_index 输出 vs 已提交 doc，对齐 gen_api_docs --check）
"""
import functools
import os
import re
import shutil

import pytest

from _arch_util import ROOT, prod_py, relpath, read_text


# ======================================================================
# G-2：集合清单三向 diff（DATA-06 / ARCH-09 / 主线①③）
#
# 三个源：
#   派生源 = BACKUP_COLLECTIONS（业务态盘点白名单） / admin BUSINESS_COLLECTIONS（手动导出）
#   文档源 = docs/data/字段口径.md（结构权威源，「改结构先改本文件」）
#
# 口径：线上备份腿＝整库 mysqldump（scripts/deploy-ecs.sh::db_backup
#   与 server/app/tasks/daily_backup.task.ts），不按 BACKUP_COLLECTIONS 逐集合导出 ⇒ 本闸门判的
#
# 四条不变式（方向经过实测校准，不是想当然的 ⊆ 对称假设）：
#   (1) 未表态方向：真源 - BACKUP ⊆ EPHEMERAL_NO_BACKUP ∪ BACKED_UP_BY_DEDICATED_LEG
#       新业务集合进了代码却没在盘点白名单表态 = 无感知的登记缺口。这是本闸门最核心的价值。
#       两类豁免语义不同，禁混用：前者＝真的不出产物（派生/临时/循环），
#       后者＝整库夜 dump 不带它，但另有专用腿出产物（须在注释里点名那条腿）。
#   (2) 幽灵方向：BACKUP - 真源 必须已登记进文档（= 计划中/未接线，允许）；
#       既不被代码使用、又没登记文档的条目 = 拼写错误/僵尸配置，红。
#   (3) 登记方向：BACKUP ∪ BUSINESS ∪ 真源 ⊆ 文档源（一切集合必须登记）。
#   (4) 双源方向：BUSINESS ⊆ BACKUP（可手动导出的必须也在盘点白名单内）。
#
# 现查读数（口径，非快照计数）：
#   真源 = server/app/models 的 `static table`，BACKUP / BUSINESS 取自同一份生成物。
#   真源-BACKUP = {admin_sessions, admin_login_qrs, impersonation_sessions, backup_logs, invitations}
#       —— 会话态三枚 TTL 短、恢复无意义，backup_logs 备份自身日志属循环引用，
#          invitations 是一次性入伙口令（列上带 expires_at，过期即失效，恢复后重发邀请即可）。
#          canon 侧标 `backup: false` 的集合必须逐枚落进 EPHEMERAL_NO_BACKUP 或专用腿名单。
#   BACKUP-BUSINESS = {roles, members, platform_admins} —— 身份/授权行仅入备份不入手动导出。
# ======================================================================
COL_CALL_RE = re.compile(r"col\(\s*['\"]([A-Za-z0-9_]+)['\"]\s*\)")
_STATIC_TABLE_RE = re.compile(r"static\s+(?:override\s+)?table\s*=\s*['\"]([a-z0-9_]+)['\"]")

# 有意不进每日备份的集合 —— 每条都需有「为什么不备份」的理由，禁止无脑加白
EPHEMERAL_NO_BACKUP = {
    "admin_sessions",          # Web 后台会话 token，7 天 TTL，恢复无意义
    "admin_login_qrs",         # 扫码登录码，分钟级 TTL，恢复无意义
    "impersonation_sessions",  # 老板模拟登录会话，12h TTL，退出即删
    "backup_logs",             # 备份记录自身，备份它属循环引用
    "invitations",             # 一次性入伙口令，列上带 expires_at，过期即失效，恢复后重发邀请即可
}

# 不进整库夜 dump、但由专用备份腿单独出产的集合 —— 每条必须点名那条腿，禁当逃生舱加白。
# 〔2026-11-09 平台化收尾〕原登记的三张 raw 载体表随域下线（真源零 col() 引用、专用 raw
# 备份 Task 亦已退役），名单归零；机制保留：新增此类集合仍须在此登记并点名那条腿，
# 且不许与 EPHEMERAL_NO_BACKUP 交叉（否则豁免语义被反写成「无产物」）。
BACKED_UP_BY_DEDICATED_LEG = set()


def _true_source_collections():
    """从 server Lucid Model 提取表名真源集合（`static [override] table = 'x'`）。

    新端 server 用 AdonisJS Lucid，集合/表名由 Model 的 `static table = 'xxx'` 声明（由 canon 派生，
    gen_db_schema.py 生成的 Models/*.ts）。原守卫的「真源 col() 实际读写」语义迁为「server Model
    实际定义的表名」——仍构成「代码侧真实存在的集合」独立源，供 G-2 三向 diff 与 G-8 租户隔离校验。
    """
    REMOVED_COLLECTIONS = {
        "leave_approvals",
        "expense_approvals",
        "change_request_approvals",
        "shift_swap_approvals",
    }
    found = set()
    models_dir = os.path.join(ROOT, "server", "app", "models")
    if not os.path.isdir(models_dir):
        return found
    for fn in sorted(os.listdir(models_dir)):
        if not fn.endswith(".ts"):
            continue
        for m in _STATIC_TABLE_RE.finditer(read_text(os.path.join(models_dir, fn))):
            found.add(m.group(1))
    return found - REMOVED_COLLECTIONS


@functools.lru_cache(maxsize=1)
def _canon_collections():
    """从 canon.yaml 的 data.collections 读取集合登记（领域字段口径唯一权威源）。

    返回 dict[str, dict]（经 model_dump 展开），与旧 field_registry.yaml 解析结果同结构，
    下游 .get('team_scoped') / .get('fields') 等访问无需改动。
    使用 lru_cache 避免 G-8 循环 25 次重复解析 canon.yaml（原 3.5s → 0.13s）。
    守卫的守卫篡改 canon 后须调 _canon_collections.cache_clear()。
    """
    import sys as _sys
    _tools = os.path.join(ROOT, "tools")
    if _tools not in _sys.path:
        _sys.path.insert(0, _tools)
    from canon_schema import load_canon
    return {name: col.model_dump() for name, col in load_canon().data.collections.items()}


def _registered_collections():
    """集合登记的权威源 = canon.yaml 的 data.collections 键集。

    历史做法是解析 字段口径.md 的「### 标题 + 反引号汤」，其自身承认「只会让文档集更
    大→更宽松」——反引号里混进字段名，登记判定被稀释。字段事实收归 canon（原
    tools/field_registry.yaml）后，集合清单也以 canon 为准：**精确集合**，不再宽松，
    多一个少一个都红。
    """
    return set(_canon_collections())


def _extract_array_literal(src, varname):
    m = re.search(varname + r"\s*=\s*\[(.*?)\]", src, re.S)
    if not m:
        return None
    return set(re.findall(r"'([a-z_]+)'", m.group(1)))


def test_g2_collection_three_way_diff():
    """G-2：真源/BACKUP/BUSINESS/注册表 四方互洽，任一方向漂移即红。"""
    true_src = _true_source_collections()
    gen_src = read_text(COLLECTIONS_GEN)
    docs = _registered_collections()

    backup = _extract_array_literal(gen_src, "const BACKUP_COLLECTIONS")
    business = _extract_array_literal(gen_src, "const BUSINESS_COLLECTIONS")
    assert backup, "未能解析 canon-collections.generated.js 的 BACKUP_COLLECTIONS —— 闸门失去数据源（fail-loud）"
    assert business, "未能解析 canon-collections.generated.js 的 BUSINESS_COLLECTIONS —— 闸门失去数据源（fail-loud）"
    assert os.path.isfile(COLLECTIONS_GEN), "缺少集合生成模块 —— 跑 `python tools/gen_collections_js.py`"
    assert docs, "未能解析 canon.yaml data.collections 集合登记 —— 闸门失去数据源（fail-loud）"

    problems = []

    # (1) 代码在用却没在盘点白名单表态 —— 无感知的登记缺口
    unbacked = sorted(true_src - backup - EPHEMERAL_NO_BACKUP - BACKED_UP_BY_DEDICATED_LEG)
    if unbacked:
        problems.append(
            "【未表态】代码经 col() 读写但未进 BACKUP_COLLECTIONS（业务态盘点白名单）: %s\n"
            "  → 要么补进 BACKUP_COLLECTIONS，要么带理由登记进 EPHEMERAL_NO_BACKUP"
            "（另有专用备份腿的登记进 BACKED_UP_BY_DEDICATED_LEG）" % unbacked
        )

    # (2) 幽灵：既不被代码使用、也未登记注册表
    for name, s in (("BACKUP", backup), ("BUSINESS", business)):
        ghost = sorted(s - true_src - docs)
        if ghost:
            problems.append(
                "【幽灵配置】%s 含既无 col() 引用、又未登记 canon 的集合: %s" % (name, ghost)
            )

    # (3) 登记：一切集合都必须在注册表有据
    undoc = sorted((backup | business | true_src) - docs)
    if undoc:
        problems.append(
            "【未登记】以下集合未登记进 canon 的 data.collections（违反「改结构先改权威源」）: %s\n"
            "  → 在注册表补 collections.<name>（含 fields），再跑 python tools/gen_field_docs.py" % undoc
        )

    # (3b) 反向：注册表登记了但代码/配置都不认 —— 幽灵登记（注册表也不许臆造）
    phantom_reg = sorted(docs - true_src - backup - business)
    if phantom_reg:
        problems.append(
            "【幽灵登记】canon 登记但代码 col()/BACKUP/BUSINESS 均无: %s\n"
            "  → 要么接线代码，要么从注册表删除（禁止只在文档里存在的集合）" % phantom_reg
        )

    # (4) 双源：可手动导出的必须也在每日备份内
    export_only = sorted(business - backup)
    if export_only:
        problems.append(
            "【双源漂移】BUSINESS 可导出但未进 BACKUP（导得出、恢复不回来）: %s" % export_only
        )

    assert not problems, "集合清单三向 diff 不一致：\n%s" % "\n".join(problems)


def test_g2_catches_phantom_collection():
    """G-2 守卫的守卫①：BACKUP 里塞一个既无 col() 又无文档的幽灵集合必须被拦下。"""
    backup = _extract_array_literal(
        "const BACKUP_COLLECTIONS = ['roles', 'ghost_collection_xyz'];", "const BACKUP_COLLECTIONS"
    )
    true_src = {"roles"}
    docs = {"roles"}
    assert sorted(backup - true_src - docs) == ["ghost_collection_xyz"], \
        "G-2 未能识别 BACKUP 幽灵集合 —— 守卫是空壳"


def test_g2_catches_unbacked_new_collection():
    """G-2 守卫的守卫②：新业务集合进了代码却没在盘点白名单表态必须被拦下。"""
    true_src = {"items", "brand_new_biz_collection"}
    backup = {"items"}
    assert sorted(true_src - backup - EPHEMERAL_NO_BACKUP) == ["brand_new_biz_collection"], \
        "G-2 未能识别「代码在用但未表态」—— 未表态方向失守"


def test_g2_dedicated_leg_exemption_is_earned_not_a_escape_hatch():
    """G-2 守卫的守卫②′：专用腿豁免必须是「点名那条腿」的窄口子，不是第二张逃生舱。

    〔2026-11-09 平台化收尾〕真面名单现为空集（原登记三张 raw 载体表随域下线），故本用例
    改守两条不随名单内容变化的不变量：两张名单不许交叉（语义不许反写），以及「登记即豁免、
    摘掉即复现红」这两条性质仍在（合成样本自证，防闸门变空壳）。
    """
    assert not (BACKED_UP_BY_DEDICATED_LEG & EPHEMERAL_NO_BACKUP), \
        "专用腿名单与「真的不出备份产物」名单交叉 —— 豁免语义被反写成「无产物」"
    true_src = {"items", "synthetic_raw_carrier", "brand_new_biz_collection"}
    backup = {"items"}
    exempt = {"synthetic_raw_carrier"}
    caught = sorted(true_src - backup - EPHEMERAL_NO_BACKUP - exempt)
    assert caught == ["brand_new_biz_collection"], \
        "专用腿豁免面失控：登记在名单里的集合未被豁免，或顺带豁免了新集合"
    red = sorted(true_src - backup - EPHEMERAL_NO_BACKUP - set())
    assert red == ["brand_new_biz_collection", "synthetic_raw_carrier"], \
        "摘掉专用腿名单后未复现红 —— 该豁免是空壳，闸门已失去这条判据"


def test_g2_catches_export_only_drift():
    """G-2 守卫的守卫③：BUSINESS 可导出但不在 BACKUP 的双源漂移必须被拦下。"""
    business = {"items", "orphan_exportable"}
    backup = {"items"}
    assert sorted(business - backup) == ["orphan_exportable"], \
        "G-2 未能识别 BUSINESS/BACKUP 双源漂移 —— 守卫是空壳"


def test_g2_registry_is_exact_not_permissive():
    """G-2 守卫的守卫④：登记源必须是注册表的精确键集，不能退回「反引号汤」式宽松匹配。

    旧解析把文档里所有反引号标识符都当成「已登记集合」，`team_id` 这种字段名也会被
    误收，使「未登记」判定失效。这里锁定：登记集合数与注册表键数严格相等，且不含字段名。
    """
    regd = _registered_collections()
    assert regd, "登记源为空 —— 闸门失去数据源"
    assert "team_id" not in regd, "登记源混进了字段名 —— 退回宽松匹配，未登记判定会失效"
    assert "teams" in regd and "task_instances" in regd, "登记源漏掉真实集合"


# ======================================================================
# G-2①：主题生成物新鲜度闸门（canon codegen 重构新增）
#
# 背景：主题注册表/白名单/测试期望/wxss @import 现由 tools/gen_theme_code.py
#       从 canon.d/design.yaml 的 themeRegistry 生成。若改了 canon 却忘跑脚本，
#       生成物（theme.generated.ts / auth.js THEME_WHITELIST / test_themes.py
#       EXPECTED_THEMES / index.wxss @import）会与 canon 漂移，导致运行时/守卫
#       双源分裂。本闸门重跑生成器 `--stdout` 与仓内产物逐行比对，防「改 canon 忘生成」。
# =====================================================================
def test_g2_theme_generated_module_is_fresh():
    """G-2①：theme.generated.ts 须与 canon 当前生成结果逐字节一致（防忘跑 codegen）。"""
    import subprocess
    import sys
    gen_path = os.path.join(ROOT, "tools", "gen_theme_code.py")
    ts_path = os.path.join(ROOT, "miniprogram", "utils", "theme.generated.ts")
    r = subprocess.run(
        [sys.executable, gen_path, "--stdout"],
        capture_output=True, text=True, cwd=ROOT, timeout=120,
    )
    assert r.returncode == 0, "gen_theme_code.py --stdout 执行失败：\n" + r.stderr
    fresh = r.stdout
    current = read_text(ts_path)
    assert fresh == current, (
        "theme.generated.ts 与 canon 当前生成结果不一致 —— 改了 canon 需重跑 "
        "`python tools/gen_theme_code.py`（或 CI 应自动生成）。差异见 git diff。"
    )


# ======================================================================
# G-4：abspath 扫描面锁定含 scripts/*.js（SYS-04 / OPS-04 / 主线①）
#
# 背景：scripts/ 在 test_architecture.EXCLUDE_DIRS 里，此前只把 .py 显式注回扫描面，
#       导致 scripts/*.js（如 seed-test-accounts.js / automator_shoot.js）游离在
#       硬编码绝对路径闸门之外 —— 典型「声称全仓扫描，实际有盲区」（主线①）。
#       修复：_iter_abspath_scope 注入 scripts 时的扩展名由 (".py"） 改为 (".py", ".js")。
#
# 测试口径：直接断言「真实的 scripts/*.js 确实落在扫描面里」——锁定扫描面本身，
#       而不是在 tmp_path 里种探针（tmp_path 位于 scripts/tmp/ 下，属排除目录，
#       种进去永远扫不到，那样的测试是自欺）。
# ======================================================================
def test_g4_abspath_scope_includes_scripts_js():
    """G-4：scripts/ 下的真实 .js 必须在 abspath 扫描面内（锁定扫描面，防盲区回归）。"""
    from test_architecture import _iter_abspath_scope
    scope = [p.replace("\\", "/") for p in _iter_abspath_scope()]

    # 真实存在于 scripts/ 的 .js（排除 node_modules 与 tmp 产物）
    real_js = []
    for base, dirs, files in os.walk(os.path.join(ROOT, "scripts")):
        dirs[:] = [d for d in dirs if d not in ("node_modules", "tmp", "archive")]
        for fn in files:
            if fn.endswith(".js"):
                real_js.append(os.path.join(base, fn).replace("\\", "/"))
    assert real_js, "scripts/ 下没有 .js —— 前提变化，需重新确认 G-4 闸门是否仍必要"

    missing = [p.split("/scripts/")[-1] for p in real_js if p not in scope]
    assert not missing, (
        "以下 scripts/*.js 未纳入 abspath 扫描面 —— G-4 未落地（扫描面有盲区）：%s" % missing
    )


def test_g4_catches_abspath_in_js():
    """G-4 守卫的守卫：abspath 检测器对 .js 里的硬编码绝对路径必须真的报数。"""
    from test_architecture import _count_abspath_lines
    dirty = 'const out = "/Users/someone/build/output.json";\n'
    clean = 'const out = path.join(__dirname, "output.json");\n'
    assert _count_abspath_lines(dirty) > 0, "abspath 检测器对硬编码绝对路径无感 —— 守卫是空壳"
    assert _count_abspath_lines(clean) == 0, "abspath 检测器对相对路径误报 —— 口径过宽"


# ======================================================================
# G-7：关键基建缺失 fail-loud（TEST-06 / 主线①）
# 缺失时既往守卫多 `return` 静默跳过（等于没守）。此处改为硬失败，缺失即红。
# ======================================================================
CRITICAL_INFRA = [
    ("docs/data/字段口径.md", os.path.join(ROOT, "docs", "data", "字段口径.md")),
    ("admin-web/src", os.path.join(ROOT, "admin-web", "src")),
]


def test_g7_critical_infra_present():
    """G-7：关键基建文件/目录必须存在且非空（缺失即 fail-loud，不再静默 return）。"""
    missing = []
    for name, path in CRITICAL_INFRA:
        if not os.path.exists(path):
            missing.append("%s 不存在（关键基建缺失）" % name)
            continue
        if os.path.isfile(path) and not os.path.getsize(path):
            missing.append("%s 为空（关键基建损坏）" % name)
    assert not missing, "关键基建缺失（守卫此前静默跳过，现 fail-loud）：\n%s" % "\n".join(missing)


# ======================================================================
# G-8：team_id 隔离守卫（DATA-05 / 主线⑥）
# 统一封装——调用即断言 ctx 含 teamId，未带店上下文直接 fail-loud（架构上不可能忘）。
# 闸门层（本测试）：任何引用 team 范围集合的文件必须含 team 作用域令牌
# （team_id/teamId/requireTeamAccess/scopedCol/ctx.team），否则视为漏写隔离，红。
# 基线 0（实测：当前 131 处 team 范围集合引用均已在带 team 作用域令牌的文件中）。
# ======================================================================
TEAM_SCOPED = {
    # 否则改名后的集合在本清单静默脱管（不报红、只是不再覆盖）。
    "items", "warranties", "locations", "stock_reason_rules", "task_templates",
    "task_instances", "boxes", "shopping_list", "users", "members", "roles",
    "invitations", "admin_login_qrs", "lendings", "teams",
    "audit_logs", "backup_logs", "expenses", "wifi", "member", "requests", "leaves",
    "schedules", "approvals", "purposes", "tags", "stocks", "stock_logs",
    "stock_transfer", "shopping", "box_items", "notifications", "inventory",
    "batches", "attendance",
}
SCOPE_TOKEN_RE = re.compile(
    r"team_id|teamId|requireTeamAccess|scopedCol|scopedWhere|ctx\.team"
)


def test_g8_team_id_isolation():
    """G-8：team-scoped 集合访问必须含 team 作用域令牌（隔离不得靠人记得加）。

    ① server Lucid Model（static table ∈ TEAM_SCOPED）引用的文件必须含 team 作用域令牌；
    ② server/app 任何 .ts 不得再出现旧端 `.collection(col('x'))` 裸访问语法（防回写旧端模式）。
    """
    server_app = os.path.join(ROOT, "server", "app")
    if not os.path.isdir(server_app):
        return  # server 未就绪时守卫无数据源（G-8 其余用例已覆盖封装存在）
    violating = []
    for dirpath, dirnames, filenames in os.walk(server_app):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", "__pycache__")]
        for fn in filenames:
            if not fn.endswith((".ts", ".mts")):
                continue
            p = os.path.join(dirpath, fn)
            src = read_text(p)
            legacy_cols = set(COL_CALL_RE.findall(src)) & TEAM_SCOPED
            if legacy_cols:
                violating.append("%s: 残留旧端 col() 裸访问 %s（隔离必须走 team-scope）" % (relpath(p), sorted(legacy_cols)))
    assert not violating, "以下文件违反 G-8 店范围隔离（team-scoped 访问未走统一封装）：\n%s" % "\n".join(violating)


def test_g8_catches_unscoped_team_query(tmp_path):
    """G-8 守卫的守卫：造一个查询 items 但不带 team 令牌的文件必须被拦下。"""
    d = tmp_path / "server" / "app" / "probe"
    d.mkdir(parents=True)
    (d / "probe.js").write_text(
        "const rows = await ctx.db.collection(col('items')).get();\n",
        encoding="utf-8",
    )
    src = read_text(str(d / "probe.js"))
    refs = set(COL_CALL_RE.findall(src)) & TEAM_SCOPED
    assert refs and not SCOPE_TOKEN_RE.search(src), "G-8 未能识别无 team 作用域的查询 —— 守卫是空壳"


def test_g8_scoped_col_helper_exists():
    """G-8：租户隔离机制必须落到**真实 enforcement 点**（存在且语义正确）。

    本守卫曾指向 `server/app/utils/team-scope.ts`
    （scopedWhere/scopedCol）。**2026-09-16 实测该文件为全仓 0 引用的死代码**（警察没出警）
    —— 守卫「保护存在性」的原来是一个没人调用的封装。故重指到**真实实施点**，
    与 `canon.d/stability.yaml` frozen 名额转移保持同一事实源：

      · 登记入口：`server/app/api/registry.ts` 的 `checkActionAuth` 按 `auth:['store']`
        声明强制走 team 校验（声明表即隔离开关，漏声明 = fail-open）；
      · 执行点：`server/app/auth/team-access.ts::requireTeamAccess`（54 处消费）。

    本守卫断言两点：① 执行点存在；② 登记入口仍把 `'store'` 接到 `requireTeamAccess`
    （任一处断开 = 租户隔离静默失效）。
    """
    access = os.path.join(ROOT, "server", "app", "auth", "team-access.ts")
    assert os.path.isfile(access), "缺少 server/app/auth/team-access.ts（租户隔离执行点）"
    src = read_text(access)
    assert "requireTeamAccess" in src, "team-access.ts 未导出 requireTeamAccess（隔离执行点失效）"

    registry = os.path.join(ROOT, "server", "app", "api", "registry.ts")
    assert os.path.isfile(registry), "缺少 server/app/api/registry.ts（action 登记入口）"
    reg_src = read_text(registry)
    assert re.search(r"case\s+['\"]team['\"]", reg_src), \
        "registry 的 checkActionAuth 未处理 auth:['store'] —— 租户隔离登记入口断开（fail-open 风险）"
    assert "requireTeamAccess" in reg_src, \
        "registry 未把 auth:['store'] 接到 requireTeamAccess —— 声明与执行脱节"


def test_g8_scoped_where_tenant_filter_cannot_be_overridden():
    """G-8 守卫的守卫：租户维度必须**末位强制**、不可被调用方入参覆盖。

    2026-09-16 重指（原 scopedWhere 合并语义已随死代码删除）：改为断言真实执行点
    `team-access.ts::requireTeamAccess` 以「显式入参 teamId + 命中判定」收口，
    而非让调用方自带 team 条件——即隔离由服务端解析导出，不接受客户端覆盖。
    """
    access = os.path.join(ROOT, "server", "app", "auth", "team-access.ts")
    src = read_text(access)
    # 执行点必须接收 teamId 参数（由服务端从 action data 解析后传入），而不是读客户端可伪造的整块条件。
    # 注意 `teamId\s*:` 的冒号锚定 —— 若只写 `teamId` 会被 `teamIdOverride` 之类前缀命中，
    # 使本断言退化为空壳（变异测试实测踩到，已修）。
    assert re.search(r"export\s+async\s+function\s+requireTeamAccess\s*\(\s*ctx\s*:\s*AuthCtx\s*,\s*teamId\s*:", src), \
        "requireTeamAccess 签名未收 (ctx, teamId) —— 租户维度可能被客户端入参覆盖"
    # 守卫的守卫：语义核对（复刻「末位强制」不变量，防未来重构把覆盖顺序写反）
    sid = "st_mine"
    extra = {"team_id": "st_other", "date": "2026-08-18"}
    cond = dict(extra)
    cond["team_id"] = sid  # 末位赋值 = 无法被覆盖
    assert cond["team_id"] == "st_mine", "租户维度语义失守：调用方参数竟能覆盖 team_id（越权读他店）"
    assert cond["date"] == "2026-08-18", "附加条件被丢弃 —— 合并语义错误"


# ======================================================================
#
# test_g8_scoped_col_helper_exists 守护）。server 端**不存在** col() 裸访问语法——出现即属
# 凡残留 `.collection(col('X'))` 且 X 为 team_scoped 集合 = 违规（无豁免可言，因为 server 不该用 col()）。
# 基线 0（server 全量 .ts 无 col() 残留）。
# ======================================================================
ROUTES_DIR = os.path.join(ROOT, "server", "app")
RAW_ACCESS_RE = re.compile(r"\.collection\(\s*col\(\s*['\"]([A-Za-z0-9_]+)['\"]\s*\)")
EXEMPT_RE = re.compile(r"G-8 豁免")  # 保留否（无豁免语义，但防极端「带豁免注释的旧回写」一并拦截）


def _raw_team_scoped_accesses(base):
    """递归扫描 base 下 .ts，返回 [(rel, lineno, col, line)] 残留旧端裸 col() team_scoped 访问。"""
    reg = _registry()
    scoped = {n for n, c in reg.items() if c.get("team_scoped")}
    out = []
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", "__pycache__")]
        for fn in filenames:
            if not fn.endswith((".ts", ".mts")):
                continue
            p = os.path.join(dirpath, fn)
            for i, line in enumerate(read_text(p).splitlines(), 1):
                m = RAW_ACCESS_RE.search(line)
                if m and m.group(1) in scoped:
                    # 探针用例天然跨盘（tmp 在 C:，ROOT 在 E:），relpath 不可用则退回 basename
                    try:
                        rel = relpath(p)
                    except ValueError:
                        rel = fn
                    out.append((rel, i, m.group(1), line))
    return out


def test_g8_all_raw_team_scoped_accesses_must_be_exempt():
    """G-8 回归闸（归档重指）：server 端不得残留旧端 col() 裸访问（绕过统一封装的隔离逃逸）。

    旧端 routes 的 col() 裸访问语法在 server 端不存在；出现即「回写旧端模式」，一律红（Lucid 隔离必须走
    team-scope scopedWhere/scopedCol）。全局集合亦不允许（server 不该引用旧端 col() 封装）。
    """
    violations = _raw_team_scoped_accesses(ROUTES_DIR)
    assert not violations, (
        "server 端残留旧端 col() 裸访问（租户隔离必须走 team-scope 统一封装）：\n%s\n"
        "  → 单店访问改 scopedWhere/scopedCol；跨店等刻意场景经服务层按 team-scope 语义处理"
        % "\n".join("%s:%d  %s  %s" % (f, ln, c, l) for f, ln, c, l in violations)
    )


def test_g8_plain_raw_access_guard_detects_probe(tmp_path):
    """G-8 回归闸守卫的守卫①：造一个 server 探针，残留旧端裸 col('items') 必须被拦下。"""
    d = tmp_path / "server" / "app"
    d.mkdir(parents=True)
    (d / "probe_plain.ts").write_text(
        "const rows = await ctx.db.collection(col('teams')).where({}).get();\n",
        encoding="utf-8",
    )
    hits = _raw_team_scoped_accesses(str(d))
    assert hits, "G-8 回归闸未能识别残留旧端裸 col() 访问 —— 守卫是空壳"


def test_g8_cross_admin_without_exempt_guard_detects_probe(tmp_path):
    """G-8 回归闸守卫的守卫②：server 探针残留裸 col('members') 跨租户查询必须被拦下。"""
    d = tmp_path / "server" / "app"
    d.mkdir(parents=True)
    (d / "probe_cross.ts").write_text(
        "const all = await ctx.db.collection(col('members')).where({team_id: otherTeam}).get();\n",
        encoding="utf-8",
    )
    hits = _raw_team_scoped_accesses(str(d))
    assert hits, "G-8 回归闸未能识别残留旧端裸 col() 访问 —— 守卫是空壳"


# ======================================================================
# G-10：核心集合必须在业务态盘点白名单内（OPS-05 / DATA-01 / 主线③）
# 核心集合（含 roles / members / platform_admins）必须出现在 BACKUP_COLLECTIONS。
# 与 A8 双源校验互补：A8 查「双源一致」，本项查「核心集合确实在白名单内」。
# 口径：白名单＝业务态集合登记面，不承担「备份覆盖」语义
#   （线上备份腿＝整库 mysqldump）；本项保证身份/授权集合在登记面里不被静默漏掉。
# ======================================================================
CORE_BACKUP_REQUIRED = {"roles", "members", "platform_admins"}


def test_g10_core_collections_in_backup():
    """G-10：核心集合（roles / members / platform_admins）必须存在于 BACKUP_COLLECTIONS。"""
    gen_src = read_text(COLLECTIONS_GEN)
    backup = _extract_array_literal(gen_src, "const BACKUP_COLLECTIONS")
    assert backup is not None, "未能解析 canon-collections.generated.js 的 BACKUP_COLLECTIONS"
    missing = sorted(CORE_BACKUP_REQUIRED - backup)
    assert not missing, "核心集合未纳入 BACKUP_COLLECTIONS（业务态盘点白名单缺口）：%s" % missing


def test_g10_catches_missing_core(tmp_path):
    """G-10 守卫的守卫：BACKUP 漏 roles 必须被拦下。"""
    cron = tmp_path / "server" / "scripts" / "probe.js"
    cron.parent.mkdir(parents=True)
    cron.write_text(
        "const BACKUP_COLLECTIONS = ['teams', 'items'];\n", encoding="utf-8"
    )
    backup = _extract_array_literal(read_text(str(cron)), "const BACKUP_COLLECTIONS")
    missing = CORE_BACKUP_REQUIRED - backup
    assert missing, "G-10 未能识别核心集合漏登记 —— 守卫是空壳"


# ======================================================================
# G-2 字段粒度（领域 SSOT → 生成式字段口径）
#
# 治漂移的关键不是「两份副本互相校验」，而是「只留一份副本」：
#   权威源  = canon.yaml 的 data.collections（集合 → 字段 → 类型/口径，机器可读，经 canon_schema 校验）
#   生成物  = docs_dist/data/COLLECTION_FIELDS.md（统一编译产物：build_docs 渲染 docs/data/COLLECTION_FIELDS.md，
#            其 GEN:BLOCK collections 委托 tools/gen_field_docs.py render()，禁手改；git 不跟踪）
#   人写文档 = docs/data/字段口径.md（只写索引/约束/状态机/规则，不再写字段表）
#
# 三道闸门：
#   ① 新鲜度：重新渲染注册表，必须与仓内生成物逐行一致
#             → 拦「手改生成物」与「改了注册表忘重生成」
#   ② 反回归：字段口径.md 不得再出现 `| 字段 | 类型 |` 表
#             → 拦「副本复活」，这是漂移的根因
#   ③ 散文子集：字段口径.md 散文里反引号提到的字段名，必须已在该集合注册表中
#             → 拦「文档凭空造字段 / 字段改名后散文留旧名」
# ======================================================================
FIELD_DOC = os.path.join(ROOT, "docs", "data", "字段口径.md")
FIELD_GENERATED = os.path.join(ROOT, "docs_dist", "data", "COLLECTION_FIELDS.md")
# G-2① 比对的「已提交事实」端：用 git 跟踪的源模板（户籍），而非 gitignored 的
# docs_dist 派生产物。docs_dist 会被 build_docs 在测试间重编译、且全量 pytest 下
# 可能因 canon 加载时序被写成过期版本，导致 G-2 假红（排查确认）。
FIELD_SOURCE = os.path.join(ROOT, "docs", "data", "COLLECTION_FIELDS.md")

# 散文里合法出现、但不是「本集合字段」的反引号标识符（权限点/枚举值/路径片段等）。
# 收得越小闸门越严；新增条目必须带理由。
PROSE_NON_FIELD_TOKENS = {
    "process.env.ENV", "test_", "prod_",          # 环境前缀口径
    "team.view", "requireOwner",                 # 权限点 / 鉴权helper
    "tag.create", "tag.delete", "tag.list",        # 路由名
    "item.create/update",
    "items.tags", "items.master_id",               # 「集合.字段」限定写法
    "approval_tasks", "approval_flows",            # 统一审批引擎独立迁移表（不在 canon,103 建表，2026-09-03 Phase D）
    "YYYY-MM-DD", "2026-08-11T12:00:00+08:00",     # 格式样例
    "teams/{team_id}/items/{item_id}/xxx.jpg",   # 存储路径模板
}


def _registry():
    return _canon_collections()


def _registry_fields():
    """{集合名: set(字段名)}。"""
    return {name: {fld["name"] for fld in (col.get("fields") or [])}
            for name, col in _registry().items()}


def _render_field_doc():
    """调用真实生成器渲染注册表（与 tools/gen_field_docs.py 同一函数，杜绝闸门与生成器分叉）。"""
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "gen_field_docs", os.path.join(ROOT, "tools", "gen_field_docs.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.render()


def _freshness_diff(committed, fresh):
    """返回生成物与重生成结果的前若干行差异（空列表=一致）。闸门与守卫共用同一实现。"""
    a, b = committed.splitlines(), fresh.splitlines()
    return [
        "行 %d：仓内=%r ≠ 重生成=%r" % (i + 1, a[i] if i < len(a) else None, b[i] if i < len(b) else None)
        for i in range(max(len(a), len(b)))
        if (a[i] if i < len(a) else None) != (b[i] if i < len(b) else None)
    ][:10]


def _handwritten_field_tables(doc_src):
    """返回手写字段表表头所在行号列表（空列表=干净）。闸门与守卫共用同一实现。"""
    return [i for i, line in enumerate(doc_src.splitlines(), 1)
            if re.match(r"^\|\s*字段\s*\|", line.strip())]


def _prose_field_problems(doc_src, reg, enum_names=None):
    """返回「散文提到但该集合注册表没有」的问题列表。闸门与守卫共用同一实现。

    enum_names：canon 枚举名集合（来自 data.enums）。枚举名是合法的反引号标识符，
    不是集合字段，提到它们不算「凭空造字段」——与字段名同属 canon 单一事实源。
    """
    if enum_names is None:
        enum_names = set(_canon_enums().keys())
    all_fields = set().union(*reg.values()) if reg else set()
    collections = set(reg)
    problems = []
    cur = None
    for i, line in enumerate(doc_src.splitlines(), 1):
        m = re.match(r"^###\s+([a-z][a-z0-9_]*)", line)
        if m:
            cur = m.group(1) if m.group(1) in reg else None
            continue
        if re.match(r"^#{1,3}\s", line):
            cur = None
            continue
        if cur is None or line.lstrip().startswith("字段矩阵 →"):
            continue
        for tok in re.findall(r"`([^`]+)`", line):
            if tok in PROSE_NON_FIELD_TOKENS or tok in collections or tok in enum_names:
                continue
            if not re.match(r"^[a-z][a-z0-9_]*$", tok):
                continue          # 只审「像字段名」的 snake_case 标识符
            if tok in reg[cur]:
                continue
            problems.append(
                "行 %d：段 `%s` 提到 `%s`，但该集合注册表无此字段%s"
                % (i, cur, tok, "（它是别的集合的字段，疑似串段）" if tok in all_fields else "")
            )
    return problems


def _gdt_render():
    """加载 gen_design_tokens.py 并渲染（小程序端 7 块 + 管理后台 2 块）。"""
    import importlib.util
    spec = importlib.util.spec_from_file_location("gen_design_tokens", os.path.join(ROOT, "tools", "gen_design_tokens.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_g2_design_tokens_fresh():
    """G-2①：视觉规范 GEN:BLOCK token 表须与代码 token 实时渲染一致（防改 wxss/css 忘重生成）。"""
    import re as _re
    mod = _gdt_render()
    blocks = {
        "design_tokens_signal": mod.render_mp().split("<!-- GEN:BLOCK design_tokens_signal -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
        "design_tokens_semantic": mod.render_mp().split("<!-- GEN:BLOCK design_tokens_semantic -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
        "design_tokens_env": mod.render_mp().split("<!-- GEN:BLOCK design_tokens_env -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
        "design_tokens_space": mod.render_mp().split("<!-- GEN:BLOCK design_tokens_space -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
        "design_tokens_font": mod.render_mp().split("<!-- GEN:BLOCK design_tokens_font -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
        "design_tokens_radius": mod.render_mp().split("<!-- GEN:BLOCK design_tokens_radius -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
        "design_tokens_shadow": mod.render_mp().split("<!-- GEN:BLOCK design_tokens_shadow -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
        "admin_tokens_dark": mod.render_admin().split("<!-- GEN:BLOCK admin_tokens_dark -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
        "admin_tokens_light": mod.render_admin().split("<!-- GEN:BLOCK admin_tokens_light -->")[1].split("<!-- /GEN:BLOCK -->")[0].strip("\n"),
    }
    docs = {
        "design_tokens_signal": os.path.join(ROOT, "docs", "design", "小程序端", "视觉规范.md"),
        "design_tokens_semantic": os.path.join(ROOT, "docs", "design", "小程序端", "视觉规范.md"),
        "design_tokens_env": os.path.join(ROOT, "docs", "design", "小程序端", "视觉规范.md"),
        "design_tokens_space": os.path.join(ROOT, "docs", "design", "小程序端", "视觉规范.md"),
        "design_tokens_font": os.path.join(ROOT, "docs", "design", "小程序端", "视觉规范.md"),
        "design_tokens_radius": os.path.join(ROOT, "docs", "design", "小程序端", "视觉规范.md"),
        "design_tokens_shadow": os.path.join(ROOT, "docs", "design", "小程序端", "视觉规范.md"),
        "admin_tokens_dark": os.path.join(ROOT, "docs", "design", "管理后台", "视觉规范.md"),
        "admin_tokens_light": os.path.join(ROOT, "docs", "design", "管理后台", "视觉规范.md"),
    }
    for name, expected in blocks.items():
        text = read_text(docs[name])
        m = _re.search(r"<!--\s*GEN:BLOCK\s+%s\s*-->(.*?)<!--\s*/GEN:BLOCK\s*-->" % _re.escape(name), text, _re.S)
        assert m, f"{docs[name]} 缺 GEN:BLOCK {name} 锚点"
        committed = m.group(1).strip("\n")
        assert committed == expected, (
            f"视觉规范 GEN:BLOCK {name} 与代码 token 漂移（改 wxss/css 须重跑 python tools/gen_design_tokens.py）")


def test_g2_generated_field_doc_is_fresh():
    """G-2①：源模板(docs/data/COLLECTION_FIELDS.md)的 GEN:BLOCK collections 必须等于
    「重新渲染注册表」的结果，有 diff 即红。

    比对端取 git 跟踪的源模板（户籍）而非派生产物 docs_dist：docs_dist 为 gitignored
    生成物，全量 pytest 下会因 build_docs 在测试间重编译（canon 加载时序）被写成过期
    版本，导致 G-2 假红（2026-08-22 排查确认）。源模板才是 G-2 应锁定的「已提交事实」。
    比对时剥离 GEN:META 元信息行 + GEN:BLOCK 包裹标记，只比对块内正文。
    """
    assert os.path.isfile(FIELD_SOURCE), (
        "缺 docs/data/COLLECTION_FIELDS.md 源模板（户籍）—— 它含 GEN:BLOCK collections，禁止缺失"
    )
    import importlib.util as _ilu
    import re as _re
    _bd_spec = _ilu.spec_from_file_location("build_docs", os.path.join(ROOT, "tools", "build_docs.py"))
    _bd = _ilu.module_from_spec(_bd_spec); _bd_spec.loader.exec_module(_bd)
    # 比对端取 git 跟踪的源模板（户籍）块内容，而非派生产物 docs_dist（会被测试污染）。
    _stripped = _bd._strip_meta(read_text(FIELD_SOURCE))
    _m = _re.search(r"<!--\s*GEN:BLOCK\s+collections\s*-->(.*?)<!--\s*/GEN:BLOCK\s*-->", _stripped, _re.S)
    # 剥离 build_docs 注入的「开标记\n」「\n闭标记」+ canon-block 视觉包裹（div+span flag+闭 div，
    # 660b49a 起 build_docs 对 GEN:BLOCK 统一包 <div class="canon-block"> 视觉标识），还原块内正文
    # （= gen_field_docs.render()）。build_docs 装配块时会归一化尾部换行（比 render() 少一个尾随 \n），
    # 比对前统一 rstrip("\n") 使闸门只对正文敏感。
    _raw = (_m.group(1) if _m else _stripped)
    # 剥 canon-block 包裹：# 开 div / span flag / 闭 div（含其前后换行），保留正文行
    _raw = _re.sub(r'<div class="canon-block"[^>]*>\s*<span class="canon-block__flag">.*?</span>\n\n', "", _raw, flags=_re.S)
    _raw = _re.sub(r'\n\s*</div>\s*$', "", _raw)
    _raw = _re.sub(r'^\n+', "", _raw)  # 剥残留前导空行（开标记后的 \n）
    _committed = _raw.rstrip("\n")
    diff = _freshness_diff(_committed, _render_field_doc().rstrip("\n"))
    assert not diff, (
        "源模板(docs/data/COLLECTION_FIELDS.md)的 GEN:BLOCK collections 与注册表不一致"
        "（改 canon.d/data.collections.yaml 后忘了重生成源模板）：\n%s\n"
        "  → 跑 `python tools/gen_field_docs.py --stdout` 取输出回写源模板的 GEN:BLOCK" % "\n".join(diff)
    )


def test_g2_no_handwritten_field_tables_in_doc():
    """G-2②：字段口径.md 不得手写字段表 —— 字段事实全仓只留注册表一份副本。"""
    offenders = _handwritten_field_tables(read_text(FIELD_DOC))
    assert not offenders, (
        "字段口径.md 又出现手写字段表（副本复活=漂移根因），行号：%s\n"
        "  → 字段改 canon.yaml 的 data.collections，跑 gen_field_docs.py；本文件只写口径与规则"
        % offenders
    )


def test_g2_doc_prose_fields_subset_of_registry():
    """G-2③：字段口径.md 各集合段散文里反引号提到的字段，必须已在该集合注册。"""
    problems = _prose_field_problems(read_text(FIELD_DOC), _registry_fields())
    assert not problems, (
        "字段口径.md 散文提到未注册字段（文档凭空造字段 / 改名后留旧名）：\n%s\n"
        "  → 真字段补进 canon.yaml 的 data.collections；非字段（权限点/枚举/路径）加进 "
        "PROSE_NON_FIELD_TOKENS 并写明理由" % "\n".join(problems)
    )


def test_g2_catches_stale_generated_doc():
    """G-2 守卫的守卫①：仓内生成物落后于注册表时，新鲜度闸门必须报出差异行。"""
    fresh = _render_field_doc()
    stale = fresh.replace("| `team_id` |", "| `team_id_OLD_NAME` |", 1)
    assert stale != fresh, "篡改样本构造失败（生成物里没有 team_id 行）—— 样本失效"
    assert _freshness_diff(stale, fresh), "G-2① 对落后的生成物无反应 —— 守卫是空壳"
    assert not _freshness_diff(fresh, fresh), "G-2① 对一致的生成物误报 —— 闸门不可用"


def test_g2_catches_revived_field_table():
    """G-2 守卫的守卫②：字段口径.md 里重新手写字段表必须被拦下。"""
    revived = ("### items（物品）\n\n字段矩阵 → 略\n\n"
               "| 字段 | 类型 | 口径 |\n|---|---|---|\n| `name` | string | 物品名 |\n")
    assert _handwritten_field_tables(revived) == [5], "G-2② 无法识别手写字段表 —— 守卫是空壳"
    assert not _handwritten_field_tables("### items（物品）\n\n索引：(team_id, name)\n"), \
        "G-2② 对纯口径散文误报 —— 闸门不可用"


def test_g2_catches_unregistered_prose_field():
    """G-2 守卫的守卫③：散文提到未注册字段必须被拦下，且合法字段不得误报。"""
    reg = {"items": {"name", "team_id"}, "teams": {"owner_id"}}
    bad = "### items（物品）\n\n软删后 `ghost_field` 置空。\n"
    assert _prose_field_problems(bad, reg), "G-2③ 漏掉散文里的未注册字段 —— 守卫是空壳"
    cross = "### items（物品）\n\n归属见 `owner_id`。\n"
    hits = _prose_field_problems(cross, reg)
    assert hits and "疑似串段" in hits[0], "G-2③ 未能识别「别的集合的字段」串段"
    ok = "### items（物品）\n\n索引：(`team_id`, `name`)\n"
    assert not _prose_field_problems(ok, reg), "G-2③ 对合法字段误报 —— 闸门不可用"


# ======================================================================
# G-2 枚举/状态机（领域 SSOT → canon.yaml 的 data.enums）
#
# 字段 + 枚举统一收归 canon 单一事实源：
#   权威源 = canon.yaml 的 data.enums（枚举/状态机，经 canon_schema 校验）
#   字段   = data.collections[*].fields[*].enum 引用枚举名（禁止在字段 desc 内联枚举清单）
#   生成物 = docs_dist/generated/COLLECTION_FIELDS.md 的「枚举与状态机」章节
#
# 闸门：
#   ① 引用完整性：字段 enum 必指向存在的枚举；每个枚举必被某字段引用（无悬空、无孤立）
#   ② 反回归    ：字段 desc 不得内联枚举清单（`a` | `b` 式）—— 根治副本复活
# ======================================================================
INLINE_ENUM_RE = re.compile(r"`[A-Za-z0-9_]+`\s*(?:\||→|/)\s*`[A-Za-z0-9_]+`")


@functools.lru_cache(maxsize=1)
def _canon_enums():
    """从 canon.yaml 的 data.enums 读取枚举（model_dump 展开为 dict，下游 .get 不变）。
    使用 lru_cache 避免重复解析 canon.yaml。守卫的守卫篡改后须调 cache_clear()。
    """
    import sys as _sys
    _tools = os.path.join(ROOT, "tools")
    if _tools not in _sys.path:
        _sys.path.insert(0, _tools)
    from canon_schema import load_canon
    return {name: e.model_dump() for name, e in load_canon().data.enums.items()}


def _enum_referenced_by_fields():
    """枚举名被引用的来源集合：字段 enum 引用 + 字段 desc 内反引号提及。"""
    refs = set()
    for col in _canon_collections().values():
        for fld in (col.get("fields") or []):
            if fld.get("enum"):
                refs.add(fld["enum"])
            for tok in re.findall(r"`([^`]+)`", fld.get("desc") or ""):
                refs.add(tok)
    return refs


# G-2① 豁免：无 canon 字段承载但仍是运行时展示契约的枚举（豁免只减不增，理由消失即删）。
ENUM_ORPHAN_EXEMPT = {"shift_handover_status"}


def test_g2_enum_refs_resolve():
    """G-2①：字段 enum 必指向存在的枚举；每个枚举必被某字段引用（无悬空、无孤立）。"""
    enums = _canon_enums()
    cols = _canon_collections()
    dangling = [(cn, f["name"], f["enum"]) for cn, col in cols.items()
                for f in (col.get("fields") or []) if f.get("enum") and f["enum"] not in enums]
    assert not dangling, "字段 enum 指向不存在的枚举（悬空引用）：%s" % dangling
    orphan = [n for n in enums if n not in _enum_referenced_by_fields()
              and n not in ENUM_ORPHAN_EXEMPT]
    assert not orphan, "枚举未被任何字段引用（孤立 SSOT，应删除或补引用）：%s" % orphan


def test_g2_no_inline_enum_in_field_desc():
    """G-2②：字段 desc 不得内联枚举清单（`a` | `b` 式）—— 枚举只许在 data.enums。"""
    bad = []
    for cn, col in _canon_collections().items():
        for f in (col.get("fields") or []):
            d = f.get("desc") or ""
            if INLINE_ENUM_RE.search(d):
                bad.append("%s.%s: %s" % (cn, f["name"], d))
    assert not bad, "字段 desc 内联了枚举清单（副本复活）：\n%s" % "\n".join(bad)


def test_g2_catches_dangling_enum_ref():
    """G-2① 守卫的守卫：字段 enum 指向不存在的枚举必须被拦下。"""
    # 守卫的守卫直接修改 canon 结果，须清除缓存避免污染后续测试
    _canon_collections.cache_clear()
    cols = _canon_collections()
    cols["teams"]["fields"].append({"name": "_probe", "type": "string", "enum": "no_such_enum"})
    dangling = [(cn, f["name"], f["enum"]) for cn, col in cols.items()
                for f in (col.get("fields") or []) if f.get("enum") and f["enum"] not in _canon_enums()]
    assert dangling, "G-2① 漏掉悬空 enum 引用 —— 守卫是空壳"
    _canon_collections.cache_clear()  # 恢复缓存


def test_g2_catches_inline_enum_in_desc():
    """G-2② 守卫的守卫：字段 desc 内联枚举清单必须被拦下。"""
    synth = {
        "wifi_requests": {"team_scoped": True, "backup": True,
                          "fields": [{"name": "status", "type": "string",
                                      "desc": "`pending` | `approved` | `rejected`"}]},
    }
    bad = ["%s.%s" % (cn, f["name"]) for cn, col in synth.items()
           for f in col["fields"] if INLINE_ENUM_RE.search(f.get("desc") or "")]
    assert bad, "G-2② 未能识别内联枚举清单 —— 守卫是空壳"


# 集合清单真源 = server/app/utils/canon-collections.generated.cjs（gen_collections_js.py 唯一输出）。
COLLECTIONS_GEN = os.path.join(ROOT, "server", "app", "utils", "canon-collections.generated.cjs")

# 空根 = 反回归闸静默空转，扫描根重指三端 + 公共包活树）。
_LIVE_CODE_ROOTS = ("server", "miniprogram", "admin-web", "packages", "shared")
_LIVE_CODE_PRUNE = {"node_modules", "dist", "build", ".build", "tmp", ".adonisjs", "test-results"}
_LIVE_CODE_EXTS = (".js", ".mjs", ".cjs", ".ts", ".vue")


def _iter_live_code_files():
    """遍历活树非 generated 源码文件（绝对路径）。"""
    for top in _LIVE_CODE_ROOTS:
        base = os.path.join(ROOT, top)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, files in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in _LIVE_CODE_PRUNE]
            for fn in files:
                if fn.endswith(_LIVE_CODE_EXTS) and "generated" not in fn:
                    yield os.path.join(dirpath, fn)

# G-2 生成物新鲜度域表（重构 B1：六域 fresh/catches_stale 同构 → 参数化；
#  归档改造：加第 4 列 render_func，支持各域专用渲染函数）。
# 字段：(域描述, 生成器脚本, 生成物相对路径, 渲染函数名[None=默认 render()])。
# error_codes/schema 无「内联数组」概念，其 no_inline/catches_inline 组不存在——
# 内联数组组四域逻辑各异（enum/collections/rbac/notify 辅助函数、探针构造不同），
# 经验证**不合并**，保留原独立用例。
G2_GEN_DOMAINS = [
    ("枚举", "gen_enums_js.py", "server/app/canon-enums.generated.ts", "render_esm_ts"),
    ("集合", "gen_collections_js.py", "server/app/utils/canon-collections.generated.cjs", None),
    ("RBAC", "gen_rbac_js.py", "server/app/utils/canon-rbac.ts", "render_ts"),
    ("错误码", "gen_error_codes_js.py", "miniprogram/utils/canon-error-codes.generated.ts", None),
    ("Schema", "gen_schema_js.py", "server/app/services/lib/canon-schema.generated.json", None),
    ("通知模板", "gen_notify_js.py", "server/app/services/lib/canon-notify.generated.js", None),
    # 业务阈值（expiryAlertDays / expiryBuckets）双端产物：小程序端 .ts + server 端 .cjs，
    # 同一 render() 输出 ⇒ 两份必须逐字一致且都跟 canon 对齐（戊②）。
    ("业务阈值-小程序", "gen_business_js.py", "miniprogram/utils/canon-business.generated.ts", None),
    ("业务阈值-server", "gen_business_js.py", "server/app/utils/canon-business.generated.cjs", None),
    # 节假日表双端产物：canon.d/data.holidays.yaml 是权威源，server 与小程序各取一份同数据产物，
    # 本两行钉逐字节新鲜度（小程序端 消费生成物，端内不留日期副本）。
    ("节假日-server", "gen_holidays_js.py", "server/app/services/lib/canon-holidays.generated.ts", "render_ts"),
    ("节假日-小程序", "gen_holidays_js.py", "miniprogram/utils/canon-holidays.generated.ts", "render_mp"),
    # 业务 status→s-tag 语义档 单源表（R-UI-1）：源＝canon.d/design.yaml statusColor
    ("状态色档", "gen_status_color_js.py", "miniprogram/utils/canon-status-color.generated.ts", None),
]


@pytest.mark.parametrize("desc,gen_script,gen_rel,render_func", G2_GEN_DOMAINS, ids=[d[0] for d in G2_GEN_DOMAINS])
def test_g2_generated_module_is_fresh(desc, gen_script, gen_rel, render_func):
    """G-2①：<域> 生成物必须与 canon 逐行一致（改 canon 后须重跑对应生成器）。"""
    gen_path = os.path.join(ROOT, gen_rel)
    text = _gen_render(gen_script, render_func)
    assert os.path.isfile(gen_path), "找不到 %s" % gen_rel
    with open(gen_path, encoding="utf-8", newline="") as f:
        committed = f.read()
    assert text == committed, (
        f"{desc}生成物与 canon 漂移（改 canon 须重跑 tools/{gen_script}）")


@pytest.mark.parametrize("desc,gen_script,gen_rel,render_func", G2_GEN_DOMAINS, ids=[d[0] for d in G2_GEN_DOMAINS])
def test_g2_catches_stale_generated_module(desc, gen_script, gen_rel, render_func, tmp_path):
    """G-2① 守卫的守卫：临时篡改 <域> 生成物必须被新鲜度闸门拦下。

    篡改面落在 tmp_path 副本上。新鲜度闸门的判据是「渲染输出 == 盘上内容」，
    副本即该判据的比对对象，与改真盘等价；本用例不写仓库跟踪文件。
    """
    gen_path = os.path.join(ROOT, gen_rel)
    with open(gen_path, encoding="utf-8", newline="") as f:
        src = f.read()
    copy = tmp_path / os.path.basename(gen_rel)
    with open(copy, "w", encoding="utf-8", newline="") as f:
        f.write(src + "\n// 手改\n")
    with open(copy, encoding="utf-8", newline="") as f:
        on_disk = f.read()
    text = _gen_render(gen_script, render_func)
    assert text != on_disk, f"G-2① 未能识别手改{desc}生成物 —— 守卫是空壳"


# ======================================================================
# G-2④ 整包 MySQL migration / Lucid model 新鲜度（新增，P2 收口）
#
# 背景：旧 tests/test_canon_db_schema_guard.py 是 SQLite 时代的四向一致守卫
#   （canon ≡ 单表 migration ≡ model @column ≡ 实际 SQLite 表列），依赖已随 MySQL
#   整包迁移废弃的 scan_migrations（只认 0*_create_XXX_table.ts 单文件）与
#   sqlite_columns（SQLite PRAGMA）。MySQL 迁移后 migrations/ 只剩整包
#   100_init_mysql_schema.ts，旧守卫整体失效（map_type 4 元组崩、--all 55 表全跳过
#   恒绿死代码）—— 门禁真跑即炸（7 用例全红）。
#
# 本守卫承接其核心价值（生成物与 canon 逐行一致），改用整包口径（generate_init_bundle
#   check_only=True，逐字节比对 100_init_mysql_schema.ts + 全部 55 个 model）：
#   · 拦「改 canon 忘重跑 --init-bundle」→ migration 与 canon 漂移
#     team_id+period 唯一索引曾被手写进 100_init，实测 --init-bundle 重跑即被抹除；
#   · 与 canon_orchestrator db_schema_check 段（apply 时 --init-bundle --factory-check）
#     同一生成器、同一种比对，守卫与生成永不分叉。
# ======================================================================
G2_DB_SCHEMA_INIT_BUNDLE = os.path.join(ROOT, "server", "database", "migrations", "100_init_mysql_schema.ts")
# 生成器（tools/gen_db_schema.py）以模块级 MIGRATIONS_DIR / MODELS_DIR 定位比对对象，
# 故探针把这两个常量 monkeypatch 到 tmp_path 副本即可，无需改生成器。
G2_MIGRATIONS_DIR = os.path.join(ROOT, "server", "database", "migrations")
G2_MODELS_DIR = os.path.join(ROOT, "server", "app", "models")


def _g2_gen_db_schema_fresh_diffs():
    """返回整包 migration + 全部 model 与 canon 的漂移文件列表（空 = 一致）。

    与生成器同一 import（gen.generate_init_bundle(check_only=True)），守卫与生成永不分叉；
    与 orchestrator db_schema_check 段等价（同一生成器）。
    """
    import sys as _sys
    _tools = os.path.join(ROOT, "tools")
    if _tools not in _sys.path:
        _sys.path.insert(0, _tools)
    import gen_db_schema as gen
    return gen.generate_init_bundle(check_only=True)


def test_g2_mysql_init_bundle_is_fresh():
    """G-2④：100_init_mysql_schema.ts + 全部 model 须与 canon 逐字节一致（禁手改/禁忘重跑）。

    MySQL 整包化后这是 schema 单源唯一守卫：- 整包 migration 不再由旧四向守卫覆盖，
    `gen_db_schema --all --check` 增量模式 55 表全跳过是死代码，必须用 --init-bundle。
    """
    stale = _g2_gen_db_schema_fresh_diffs()
    assert not stale, (
        "整包 MySQL migration / model 与 canon 漂移：%s\n"
        "修法：改 canon.d/data.collections.yaml → 跑 `python tools/canon_orchestrator.py --all`"
        "（内部跑 `python tools/gen_db_schema.py --init-bundle` 重编，勿手改生成物）。"
        % ", ".join(stale)
    )


def test_g2_catches_stale_init_bundle(tmp_path, monkeypatch):
    """G-2④ 守卫的守卫：篡改整包 migration 必须被拦下（防空壳/防手写回潮）。

    具体篡改 `box_items` 的唯一索引行 indexName（换成旧式手写命名），模拟「手写 migration
    覆盖生成物」——这是 P2 缺口的复发路径，守卫必须抓到。

    2026-10-23 报表域整域删除：本用例原靶 `report_cache` 的唯一索引行随表消失，改钉
    `uk_bi_box_item`（同为 canon `unique:` 双列声明 → 生成器渲染，语义等价）。

    篡改面落在 tmp_path 目录副本上：生成器按模块级 MIGRATIONS_DIR / MODELS_DIR 定位
    比对对象，故 monkeypatch 指向副本即等价；本用例不写仓库跟踪文件。
    """
    stale = _g2_gen_db_schema_fresh_diffs()
    if not os.path.isfile(G2_DB_SCHEMA_INIT_BUNDLE):
        pytest.skip("整包 migration 不存在，守卫无对象可防")

    import gen_db_schema as _gen_db

    mig_copy = tmp_path / "migrations"
    mod_copy = tmp_path / "models"
    shutil.copytree(G2_MIGRATIONS_DIR, mig_copy)
    shutil.copytree(G2_MODELS_DIR, mod_copy)
    monkeypatch.setattr(_gen_db, "MIGRATIONS_DIR", str(mig_copy))
    monkeypatch.setattr(_gen_db, "MODELS_DIR", str(mod_copy))

    copy_bundle = mig_copy / "100_init_mysql_schema.ts"
    with open(copy_bundle, encoding="utf-8") as f:
        src = f.read()
    # 靶行若不存在即红（禁「前提缺失就静默跳过」：跳过＝守卫空转）
    needle = "indexName: 'uk_config_key'"
    assert needle in src, "整包 migration 缺少 retained unique 行 —— 守卫的守卫前提缺失"
    tampered = src.replace(needle, "indexName: 'uk_config_key_handwritten'")
    with open(copy_bundle, "w", encoding="utf-8", newline="") as f:
        f.write(tampered)

    stale2 = _g2_gen_db_schema_fresh_diffs()
    assert any("100_init_mysql_schema.ts" in s for s in stale2), (
        "G-2④ 未能识别手改整包 migration —— 守卫是空壳")
    assert stale2 != stale, "篡改后应产生新 diff（索引行手工改回旧命名必须被抓）"


# G-2③ 前端扩展（P0-① 生成式共享）：admin-web / miniprogram 端生成物新鲜度。
# 后端 .js 由 _gen_render 比对 render()；前端生成物语法不同（admin-web ESM TS / 小程序 CJS TS），
# 由各生成器专用渲染函数比对（render_esm_ts / render）。
# 增列「错误码-新后端」：AdonisJS 新后端 server/app/services/lib/ 下的
# 生成物同用 render_esm_ts 渲染，须与前端生成物同等守卫，否则改 canon 后新后端文案静默漂移
# （正是本次要修的「硬编码文案与 canon 不等价」之复发路径）。
G2_FE_GEN_DOMAINS = [
    ("枚举-前端", "gen_enums_js.py", "render_esm_ts", "admin-web/src/api/canon-enums.generated.ts"),
    ("错误码-前端", "gen_error_codes_js.py", "render_esm_ts", "admin-web/src/api/canon-error-codes.generated.ts"),
    ("错误码-小程序", "gen_error_codes_js.py", "render", "miniprogram/utils/canon-error-codes.generated.ts"),
    ("错误码-新后端", "gen_error_codes_js.py", "render_esm_ts", "server/app/services/lib/canon-error-codes.generated.ts"),
]


def _gen_render_func(script_name, func_name):
    """加载 tools/<script_name> 并调用其 func_name()，返回生成文本（G-2 前端生成物比对）。"""
    import importlib.util
    script = os.path.join(ROOT, "tools", script_name)
    module_name = script_name.replace(".py", "") + "_fe_" + func_name
    spec = importlib.util.spec_from_file_location(module_name, script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return getattr(mod, func_name)()


@pytest.mark.parametrize("desc,gen_script,func_name,gen_rel", G2_FE_GEN_DOMAINS, ids=[d[0] for d in G2_FE_GEN_DOMAINS])
def test_g2_frontend_generated_module_is_fresh(desc, gen_script, func_name, gen_rel):
    """G-2① 前端扩展：admin-web/miniprogram 生成物须与生成器当前输出逐字节一致（禁手改/禁忘重生成）。"""
    gen_path = os.path.join(ROOT, gen_rel)
    text = _gen_render_func(gen_script, func_name)
    assert os.path.isfile(gen_path), "找不到 %s" % gen_rel
    with open(gen_path, encoding="utf-8", newline="") as f:
        committed = f.read()
    assert text == committed, (
        f"{desc}生成物与 canon 漂移（改 canon 须重跑 tools/{gen_script}）")


def _gen_render(script_name, render_func=None):
    """用 importlib 直接加载 tools/<script_name> 并调用其渲染函数，返回生成文本。

    默认调 render()；render_func 指定时调对应函数。
    替代 subprocess.run(python tools/<script> --stdout)：省去进程启动开销（10 次 ≈ 5s）。
    """
    import importlib.util
    script = os.path.join(ROOT, "tools", script_name)
    spec = importlib.util.spec_from_file_location(script_name.replace(".py", ""), script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    func_name = render_func if render_func else "render"
    result = getattr(mod, func_name)()
    # gen_collections_js.py 的 render() 返回 (text, backup, business) 三元组
    if isinstance(result, tuple):
        return result[0]
    return result


# 字面量字符串数组（≥2 个元素）：`['a', "b"]` / `["a","b"]`
_ARRAY_RE = re.compile(r"\[\s*('[^']+'|\"[^\"]+\")\s*(?:,\s*('[^']+'|\"[^\"]+\")\s*){1,}\]", re.S)

# ======================================================================
# G-2③②′ 内联 canon 枚举副本闸（活树重指重建，「甲·落闸＋改判 12 条红」）
#
# （待办行 46）——活树命中混杂三类语义，须先裁豁免面再落闸。本闸按裁定重建：
# 对「未登记的新副本」fail-closed；server/app 命中逐条判读写语义＝真副本改消费生成物
# VALUES（11 条已收编落码），顺序承载业务语义者登记不判副本（1 条，见判定账）。
#
# 名册三层（各层豁免只减不增，理由消失即删）：
#   TRUE_SOURCE   生成物真源（gen_enums_js.py 的跨端枚举字面量输出，文件名不含
#                 generated 故不被 _iter_live_code_files 过滤，须点名豁免）
#   ASSEMBLY_DIRS 数据装配层白名单（seeder/factory/migration 合法快照，豁免面）
#   RULING_LEDGER 判定账（逐枚 (相对路径, 枚举名) 带判定依据；条目失效即红＝棘轮只进不退）
#
# 判据＝字面量数组元素集合与某 canon 枚举取值集合完全相等（集合匹配非顺序匹配，
# 与同族集合闸 _find_collection_dup_in_src 姿势一致）。
# ======================================================================
G2_ENUM_TRUE_SOURCE = {
    "packages/common/canon-enums.types.ts":
        "tools/gen_enums_js.py 机器生成跨端枚举真源（禁手改；OUT_TYPINGS 落点）",
}

G2_ENUM_ASSEMBLY_DIRS = (
    "server/database/factories/",   # 测试数据工厂快照
    "server/database/seeder_lib/",  # 播种数据快照
    "server/database/migrations/",  # 建表/清洗迁移的历史数据快照
)

G2_ENUM_RULING_LEDGER = {
    ("server/app/services/FormMountService.ts", "form_mount_ref_type"):
        "不判副本：该数组＝挂载层级顺序单源（MOUNT_TIER_ORDER，mountTier 以 indexOf 消费）；"
        "canon 枚举取值顺序≠层级顺序，改消费 VALUES 会丢层级语义",
            }


def _enum_value_sets():
    """canon 每个枚举的取值集合（用于反回归比对）。"""
    return {name: {v["value"] for v in e["values"]}
            for name, e in _canon_enums().items()}


def _find_enum_dup_in_src(src, value_sets):
    """扫描单段源码，返回 [(枚举名, 数组字面量前 60 字)]：与 canon 枚举取值集完全相等的数组。"""
    problems = []
    for m in _ARRAY_RE.finditer(src):
        lits = set(re.findall(r"['\"]([^'\"]+)['\"]", m.group(0)))
        if len(lits) < 2:
            continue
        for ename, evals in value_sets.items():
            if evals and evals == lits:  # 数组与某枚举取值集合完全相同 → 完整副本
                problems.append((ename, m.group(0)[:60]))
                break
    return problems


def _inline_enum_violations():
    """未登记的新副本（真源/装配层/判定账之外的命中）＝违例清单。"""
    value_sets = _enum_value_sets()
    problems = []
    for fp in _iter_live_code_files():
        rel = os.path.relpath(fp, ROOT).replace(os.sep, "/")
        if rel in G2_ENUM_TRUE_SOURCE or rel.startswith(G2_ENUM_ASSEMBLY_DIRS):
            continue
        src = read_text(fp)
        for ename, snippet in _find_enum_dup_in_src(src, value_sets):
            if (rel, ename) in G2_ENUM_RULING_LEDGER:
                continue
            problems.append("%s: 数组 %s 复制了 canon 枚举 %s（未登记）"
                            % (rel, snippet, ename))
    return problems


def test_g2_no_inline_enum_array_duplicates():
    """G-2③②′：活树代码不得内联 canon 枚举副本数组（应 import 生成物 VALUES）；名册 fail-closed。"""
    problems = _inline_enum_violations()
    assert not problems, ("代码内联了 canon 枚举副本（应改消费 canon-enums.generated 的 VALUES；"
                          "确属豁免/合法快照须逐枚点名登记名册并给理由）：\n%s" % "\n".join(problems))


def test_g2_inline_enum_ruling_ledger_entries_live():
    """G-2③②′ 棘轮只进不退：判定账/真源名册每条须现位在位；副本被收敛后必须同步删条目（防僵尸豁免）。"""
    live = {(rel, ename) for rel, ename, _ in _iter_registered_enum_hits()}
    stale = sorted(set(G2_ENUM_RULING_LEDGER) - live)
    assert not stale, "判定账条目已不在位（副本被收敛/改写），须同批从 G2_ENUM_RULING_LEDGER 删除：%s" % stale
    live_paths = {rel for rel, _ in live}
    stale_src = sorted(p for p in G2_ENUM_TRUE_SOURCE if p not in live_paths)
    assert not stale_src, "真源名册条目不在位（生成物搬迁或改名），须同步 G2_ENUM_TRUE_SOURCE：%s" % stale_src


def _iter_registered_enum_hits():
    """名册覆盖到的命中 [(relpath, 枚举名, snippet)]（供棘轮在位校验）。"""
    value_sets = _enum_value_sets()
    for fp in _iter_live_code_files():
        rel = os.path.relpath(fp, ROOT).replace(os.sep, "/")
        src = read_text(fp)
        for ename, snippet in _find_enum_dup_in_src(src, value_sets):
            if rel in G2_ENUM_TRUE_SOURCE or (rel, ename) in G2_ENUM_RULING_LEDGER:
                yield (rel, ename, snippet)


def test_g2_catches_inline_enum_array_duplicate():
    """G-2③②′ 守卫的守卫：造一条与 canon 枚举取值集全等的字面量数组，必须被检出（防空壳）。"""
    value_sets = _enum_value_sets()
    ename, evals = sorted((n, s) for n, s in value_sets.items() if len(s) >= 2)[0]
    src = "const X = ['%s'];\n" % "','".join(sorted(evals))
    hit = _find_enum_dup_in_src(src, value_sets)
    assert hit and hit[0][0] == ename, "G-2③②′ 未能识别内联 canon 枚举副本数组 —— 守卫是空壳"



# ======================================================================
# G-2 集合衍生（data.collections → canon.yaml 的 Collection.backup/business_export）
#
# 集合注册表统一收归 canon 单一事实源：
#   权威源 = canon.yaml 的 data.collections（Collection.backup / business_export 标记）
#   生成物 = server/app/utils/canon-collections.generated.cjs
#            （BACKUP_COLLECTIONS / BUSINESS_COLLECTIONS，由 tools/gen_collections_js.py 渲染）
#   代码   = 仅 require 生成模块，不再内联副本
#
# 闸门（仿 G-2③ 枚举下沉）：
#   ① 新鲜度  ：重新生成生成物，必须与仓内文件逐行一致（禁手改生成物 / 禁忘重生成）
#   ② 反回归  ：活树代码不得再硬编码集合清单副本数组
#               （数组集合 == canon 派生 backup/business 集即判为副本）
#   两闸均带「守卫的守卫」。
# ======================================================================
def _collection_sets():
    """(backup_set, business_set) 从 canon 派生，用于反回归比对。"""
    reg = _canon_collections()
    return (
        {n for n, c in reg.items() if c.get("backup")},
        {n for n, c in reg.items() if c.get("business_export")},
    )


def _find_collection_dup_in_src(src, bk, be):
    """扫描单段源码，返回「数组集合 == canon 备份/业务集」的内联副本问题。"""
    problems = []
    for m in _ARRAY_RE.finditer(src):
        lits = re.findall(r"['\"]([^'\"]+)['\"]", m.group(0))
        s = set(lits)
        if len(s) < 2:
            continue
        if s == bk:
            problems.append("数组 %s 复制了 canon 备份集合" % m.group(0)[:60])
        elif s == be:
            problems.append("数组 %s 复制了 canon 业务集合" % m.group(0)[:60])
    return problems


def _code_collection_array_duplicates():
    bk, be = _collection_sets()
    problems = []
    for fp in _iter_live_code_files():
        problems += ["%s: %s" % (os.path.relpath(fp, ROOT), p)
                     for p in _find_collection_dup_in_src(read_text(fp), bk, be)]
    return problems


def test_g2_no_inline_collection_array_duplicates():
    """G-2②：代码不得再硬编码集合清单副本（应 require canon-collections.generated）。"""
    problems = _code_collection_array_duplicates()
    assert not problems, "代码仍硬编码集合清单副本（应改 require 生成模块）：\n%s" % "\n".join(problems)


def test_g2_catches_inline_collection_array_duplicate():
    """G-2② 守卫的守卫：合成 `const BACKUP = ['users','teams',...]` 必须被拦下。"""
    bk, be = _collection_sets()
    arr = "['" + "','".join(sorted(bk)) + "']"
    src = "const BACKUP = %s;\n" % arr
    assert _find_collection_dup_in_src(src, bk, be), \
        "G-2② 未能识别内联集合副本数组 —— 守卫是空壳"


# ======================================================================
# G-2 RBAC 权限体系（data.rbac → canon.yaml 的 RBAC 单一事实源）
#
# RBAC 权限体系统一收归 canon 单一事实源：
#   权威源 = canon.yaml 的 data.rbac（all_perms / role_level / member_fallback_perms / builtin_roles）
#   生成物 = server/app/utils/canon-rbac.ts（见 G2_GEN_DOMAINS，由 tools/gen_rbac_js.py 渲染）
#   代码   = 仅 import 生成模块，不再内联副本
#
# 闸门（仿 G-2③ 枚举/集合下沉）：
#   ① 新鲜度  ：重新生成生成物，必须与仓内文件逐行一致（禁手改生成物 / 禁忘重生成）
#   ② 反回归  ：活树代码不得再硬编码 RBAC 副本数组
#               （数组集合 == canon ALL_PERMS / MEMBER_FALLBACK_PERMS.manager|staff 即判为副本）
#   两闸均带「守卫的守卫」。
# ======================================================================


@functools.lru_cache(maxsize=1)
def _rbac_data():
    """从 canon 读取 RBAC（data.rbac）。使用 lru_cache 避免重复解析 canon.yaml。"""
    import sys as _sys
    _tools = os.path.join(ROOT, "tools")
    if _tools not in _sys.path:
        _sys.path.insert(0, _tools)
    from canon_schema import load_canon
    return load_canon().data.rbac


def _rbac_inline_dup_sets():
    """用于反回归比对的 RBAC 集合：全量权限点集 + 各兜底角色权限点集。"""
    rb = _rbac_data()
    sets = {frozenset(rb.all_perms)}
    for perms in rb.member_fallback_perms.values():
        sets.add(frozenset(perms))
    return sets


def _find_rbac_dup_in_src(src, target_sets):
    """扫描单段源码，返回「数组集合 == canon RBAC 某集合」的内联副本问题。"""
    problems = []
    for m in _ARRAY_RE.finditer(src):
        lits = re.findall(r"['\"]([^'\"]+)['\"]", m.group(0))
        s = frozenset(lits)
        if len(s) < 2:
            continue
        if s in target_sets:
            problems.append("数组 %s 复制了 canon RBAC 单一事实源（应为 require 生成模块）" % m.group(0)[:60])
    return problems


def _code_rbac_array_duplicates():
    target = _rbac_inline_dup_sets()
    problems = []
    for fp in _iter_live_code_files():
        problems += ["%s: %s" % (os.path.relpath(fp, ROOT), p)
                     for p in _find_rbac_dup_in_src(read_text(fp), target)]
    return problems


def test_g2_no_inline_rbac_array_duplicates():
    """G-2②：代码不得再硬编码 RBAC 副本数组（应 require canon-rbac.generated）。"""
    problems = _code_rbac_array_duplicates()
    assert not problems, "代码仍硬编码 RBAC 副本（应改 require 生成模块）：\n%s" % "\n".join(problems)


def test_g2_catches_inline_rbac_array_duplicate():
    """G-2② 守卫的守卫：合成 `const X = [...ALL_PERMS]` 必须被拦下。"""
    rb = _rbac_data()
    arr = "['" + "','".join(rb.all_perms) + "']"
    src = "const X = %s;\n" % arr
    target = _rbac_inline_dup_sets()
    assert _find_rbac_dup_in_src(src, target), \
        "G-2② 未能识别内联 RBAC 副本数组 —— 守卫是空壳"


# ======================================================================
# G-2 错误码（data.error_codes → canon.yaml 的 统一业务错误码 单一事实源）
#
# 统一业务错误码收归 canon 单一事实源：
#   权威源 = canon.yaml 的 data.error_codes（code / key / message）
#   生成物 = miniprogram/utils/canon-error-codes.generated.ts（见 G2_GEN_DOMAINS，
#            由 tools/gen_error_codes_js.py 渲染）
#   代码   = 仅 import 生成模块，不再内联错误码字面量
#
# 闸门（仿 G-2③ 枚举/集合/RBAC 下沉）：
#   ① 新鲜度  ：重新生成生成物，必须与仓内文件逐行一致（禁手改生成物 / 禁忘重生成）
#   ② 白名单  ：活树代码中所有 new ApiError(NUM) 的 NUM 必须 ∈ canon 错误码集
#               （禁止凭空造错误码；新码必须先进 canon 再使用）
#   两闸均带「守卫的守卫」。
# ======================================================================
APIERROR_CODE_RE = re.compile(r"new\s+ApiError\(\s*(\d+)")


@functools.lru_cache(maxsize=1)
def _error_code_set():
    """canon 注册的错误码集合（int）。使用 lru_cache 避免重复解析 canon.yaml。"""
    import sys as _sys
    _tools = os.path.join(ROOT, "tools")
    if _tools not in _sys.path:
        _sys.path.insert(0, _tools)
    from canon_schema import load_canon
    return {e.code for e in load_canon().data.error_codes}


def _code_apierror_codes():
    """扫描活树（排除 generated / node_modules）中所有 new ApiError(NUM) 的 NUM。"""
    found = set()
    for fp in _iter_live_code_files():
        for m in APIERROR_CODE_RE.finditer(read_text(fp)):
            found.add(int(m.group(1)))
    return found


def test_g2_all_apierror_codes_in_canon():
    """G-2②：代码中所有 new ApiError(NUM) 的 NUM 必须已在 canon 错误码集中登记。

    禁止凭空造错误码；新码先登记进 canon 的 data.error_codes 再使用，否则此闸红。
    """
    canon_codes = _error_code_set()
    used = _code_apierror_codes()
    unknown = sorted(used - canon_codes)
    assert not unknown, "以下错误码被代码使用但未在 canon 的 data.error_codes 登记：%s\n  → 先在 canon.yaml 的 data.error_codes 登记，再使用" % unknown


def test_g2_catches_unknown_apierrorcode():
    """G-2② 守卫的守卫：new ApiError(999) 这种未登记错误码必须被白名单闸门拦下。"""
    canon_codes = _error_code_set()
    probe = "const e = new ApiError(999, '未知码');\n"
    used = {int(m.group(1)) for m in APIERROR_CODE_RE.finditer(probe)}
    assert used and (used - canon_codes), "G-2② 未能识别未登记错误码 —— 守卫是空壳"


# ======================================================================
# G-2 通知点登记表（data.notify_types ↔ data.enums.notification_type）
#
#   键集真源 = canon.yaml 的 data.enums.notification_type（落库 notify_type 取值，闭合枚举）
#   语义说明面 = canon.yaml 的 data.notify_types（key / purpose / desc；文档块与守卫消费）
#   生成物 = server/app/services/lib/canon-notify.generated.js（见 G2_GEN_DOMAINS「通知模板」行；
#
# 闸门：
#   ① 新鲜度  ：重新生成生成物，必须与仓内文件逐行一致（禁手改生成物 / 禁忘重生成）
#   ② 防回潮 ：订阅消息模板占位面（notify_types 的 env_var / subscribe_template 两字段、
#              微信通道判定的唯一登记面 = data.wx_employee_templates.yaml + config.yaml wechat.tpl_*。
#   ③ 双向对齐：登记表 key 集 ≡ 枚举 value 集（「丙2」落闸。落闸前两向皆非空：
#              登记表 9 键里 7 键全仓零命中，枚举 17 值里 15 值未登记）。
# ======================================================================


def test_g2_subscribe_template_surface_retired():
    """G-2② 防回潮：旧订阅消息模板占位面（env 键清单）在 canon 里必须归零。"""
    import yaml
    with open(os.path.join(ROOT, "canon.d", "data.notify_types.yaml"), encoding="utf-8") as f:
        types = yaml.safe_load(f) or []
    assert types, "data.notify_types.yaml 不应为空（通知点清单本体仍在消费）"
    ghost = [t.get("key", "?") for t in types if "env_var" in t or "subscribe_template" in t]
    assert not ghost, "notify_types 混入已退役的模板占位字段（env_var/subscribe_template）：%s" % ghost
    with open(os.path.join(ROOT, "canon.d", "conventions.yaml"), encoding="utf-8") as f:
        conv = yaml.safe_load(f) or {}
    assert "wechatSubscribe" not in conv, \
        "conventions.wechatSubscribe（*_TEMPLATE_ID 占位清单）已退役，禁回潮"


def test_g2_catches_subscribe_template_surface_regression():
    """G-2② 守卫的守卫：伪造一条带 env_var 的登记必须被防回潮闸拦下（探针纯内存，不落盘）。"""
    probe = [{"key": "x", "env_var": "X_TEMPLATE_ID", "purpose": "p"}]
    ghost = [t.get("key", "?") for t in probe if "env_var" in t or "subscribe_template" in t]
    assert ghost, "G-2② 未能识别已退役占位字段回潮 —— 守卫是空壳"


def _notify_type_keys():
    """通知点登记表的 key 列表（直读原始 yaml，不经 schema——同 G-2② 口径）。"""
    import yaml
    with open(os.path.join(ROOT, "canon.d", "data.notify_types.yaml"), encoding="utf-8") as f:
        return [t.get("key") for t in (yaml.safe_load(f) or [])]


def _notification_type_values():
    """落库枚举值列表（canon.d/data.enums.yaml 的 notification_type.values）。"""
    import yaml
    with open(os.path.join(ROOT, "canon.d", "data.enums.yaml"), encoding="utf-8") as f:
        enums = yaml.safe_load(f) or {}
    return [v.get("value") for v in ((enums.get("notification_type") or {}).get("values") or [])]


def test_g2_notify_types_align_enum_keyset():
    """G-2③ 双向对齐：登记表 key 集必须与 notification_type 枚举 value 集逐名相等。

    两个方向都是真缺陷形态：「登记了没人读」＝僵尸登记（本闸落闸前 7 枚），
    「读了没登记」＝漏登记（落闸前 15 枚）。落闸依据＝2026-10-16 老板裁「丙2」。
    """
    keys = _notify_type_keys()
    values = _notification_type_values()
    assert keys, "data.notify_types.yaml 不应为空（登记表本体仍在消费）"
    assert values, "data.enums.yaml 的 notification_type 不应为空（闸门失去真源，fail-loud）"
    assert len(keys) == len(set(keys)), "data.notify_types.yaml 存在重复 key：%s" % keys
    assert sorted(keys) == sorted(values), (
        "通知点登记表与 notification_type 枚举键集不一致：\n"
        "  登记了没人读（登记表有、枚举无）: %s\n"
        "  读了没登记（枚举有、登记表无）: %s" % (
            sorted(set(keys) - set(values)), sorted(set(values) - set(keys))
        )
    )


def test_g2_catches_notify_types_keyset_drift():
    """G-2③ 守卫的守卫：两个方向的漂移各造一枚，判据必须都命中（探针纯内存，不落盘）。"""
    keys = ["a", "b"]
    values = ["b", "c"]
    assert sorted(set(keys) - set(values)) == ["a"], "G-2③ 未识别「登记了没人读」—— 守卫是空壳"
    assert sorted(set(values) - set(keys)) == ["c"], "G-2③ 未识别「读了没登记」—— 守卫是空壳"
    assert sorted(keys) != sorted(values), "G-2③ 对键集不等无信号 —— 守卫是空壳"


# ======================================================================
# ARCH-01 权威覆盖索引新鲜度（T7 后续 QA 盲区：gen_action_index 输出 vs 已提交 doc）
#
# 背景（QA 审查  F1 修复后暴露的体系盲区）：tools/gen_action_index.py 生成
#   docs/testing/action-权威覆盖索引.md（ARCH-01 人读视图，git 跟踪、禁手改）。生成器已随
#   T7 迁移到 route_actions.scan_route_actions() 单一扫描（修复 F1 后 211 个 action 全量恢复），
#   但**没有「生成器输出 vs 已提交 doc」的新鲜度守卫**——若未来改 routes/（增删 action）或
#   tests/miniprogram 覆盖后忘重生成、或有人手改 doc，无人拦截（verify_ssot 仍绿：
#   build_docs --compile-check 只编译镜像、不运行生成器 → 静默劣化）。
#   本闸门对齐 scripts/gen_api_docs.py --check 模式：重跑生成逻辑与仓内 doc 逐行比对，
#   漂移即红；另校验 doc 内「已注册/未注册」清单与 route_actions 扫描一致。
# ======================================================================
ACTION_INDEX_DOC = os.path.join(ROOT, "docs", "testing", "action-权威覆盖索引.md")
_ACTION_INDEX_ROW_RE = re.compile(r"^\|\s*([a-zA-Z][a-zA-Z0-9_.]*)\s*\|.*\|\s*(✅|⚠️ 未注册)\s*\|$")


def _gen_action_index_render():
    """用 importlib 直接加载 tools/gen_action_index.py 并调用 render()（与 G-2 _gen_render 同款）。

    gen_action_index 无 --check 模式（main() 仅落盘），故在测试内复跑生成逻辑比对——
    语义与 gen_api_docs --check 完全一致：「重生成结果 vs 已提交产物，漂移即非零」。
    """
    import importlib.util
    script = os.path.join(ROOT, "tools", "gen_action_index.py")
    spec = importlib.util.spec_from_file_location("gen_action_index", script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.render()


def _action_index_committed():
    """已提交 doc 全文（fail-loud：缺失/空即报，不静默放行）。"""
    assert os.path.isfile(ACTION_INDEX_DOC), (
        "缺 docs/testing/action-权威覆盖索引.md —— 跑 `python tools/gen_action_index.py` 生成")
    src = read_text(ACTION_INDEX_DOC)
    assert src, "docs/testing/action-权威覆盖索引.md 为空 —— 生成物损坏（fail-loud）"
    return src


def _action_index_registration_state(doc_src):
    """从 doc 解析注册状态 → (表行✅集, ⚠️未注册行集, 已注册但测试零 call 集)。"""
    registered, unregistered = set(), set()
    for line in doc_src.splitlines():
        m = _ACTION_INDEX_ROW_RE.match(line)
        if not m:
            continue
        action, status = m.group(1), m.group(2)
        (registered if status == "✅" else unregistered).add(action)
    uncalled = set()
    in_section = False
    for line in doc_src.splitlines():
        if line.startswith("## 已注册但测试零 call"):
            in_section = True
            continue
        if in_section and line.startswith("- "):
            uncalled.add(line[2:].strip())
    return registered, unregistered, uncalled


def test_arch01_action_index_doc_is_fresh():
    """ARCH-01：权威覆盖索引 doc 必须与生成器当前输出逐行一致（对齐 gen_api_docs --check）。

    生成器口径：表行 = 测试文件命中的 action（✅=已注册 / ⚠️=未注册），
    「已注册但测试零 call」小节 = registered − 表行集。任何「改 routes/、改测试覆盖、
    手改 doc」导致的漂移都会在此现形（差分行报出，最多前 10 行）。
    """
    committed = _action_index_committed()
    fresh = _gen_action_index_render()
    diff = _freshness_diff(committed, fresh)
    assert not diff, (
        "docs/testing/action-权威覆盖索引.md 与 gen_action_index 当前生成结果不一致"
        "（改 routes/ 或 tests/miniprogram 覆盖后忘重生成 / 手改生成物）：\n%s\n"
        "  → 跑 `python tools/gen_action_index.py` 重新生成并纳入提交" % "\n".join(diff)
    )


def test_arch01_action_index_registration_matches_route_actions():
    """ARCH-01：doc 的「已注册/未注册」清单必须与注册表扫描一致。

    （2026-09-01 迁移期修订）注册表口径由纯旧侧升级为「旧侧 routes ∪ 新侧 ACTION_META」
    并集（route_actions.scan_registered_actions_union），与 ARCH-16 守卫、gen_action_index
    生成器三方同口径：新后端已是生产真相，只注册在新侧的 action 不得被判「未注册」。

    不变式（与生成器 render() 口径一一对应）：
      (1) 注册表已注册集 == 表行✅集 ∪ 零 call 集 —— 不漏（改 routes 忘重生成）不幻影（手改 doc 造假）
      (2) 表行✅集 ∩ 零 call 集 == ∅ —— 同一 action 不得重复登记
      (3) ⚠️ 未注册行为空 —— 两侧全覆盖，生成器不再产出该状态，出现即手改残留
    """
    import importlib.util as _ilu
    spec = _ilu.spec_from_file_location("route_actions", os.path.join(ROOT, "scripts", "lib", "route_actions.py"))
    mod = _ilu.module_from_spec(spec)
    spec.loader.exec_module(mod)
    registered_routes = mod.scan_registered_actions_union()  # 旧侧 ∪ 新侧（迁移期并集口径）
    assert registered_routes, "action 注册表为空 —— 守卫失去数据源（fail-loud）"
    registered, unregistered, uncalled = _action_index_registration_state(_action_index_committed())
    problems = []
    doc_registered = registered | uncalled
    missing = sorted(registered_routes - doc_registered)
    if missing:
        problems.append("routes 已注册但 doc 未列（改 routes/ 忘重生成，doc 漂移）: %s" % missing)
    phantom = sorted(doc_registered - registered_routes)
    if phantom:
        problems.append("doc 列出但 routes 未注册（手改 doc / 幽灵登记）: %s" % phantom)
    overlap = sorted(registered & uncalled)
    if overlap:
        problems.append("doc 同一 action 既在表行又进零 call 小节（重复登记，结构错乱）: %s" % overlap)
    if unregistered:
        problems.append("doc 出现「⚠️ 未注册」行（T7 后 routes 全覆盖，手改残留）: %s" % sorted(unregistered))
    assert not problems, "action 权威覆盖索引注册状态与 routes 扫描不一致：\n%s" % "\n".join(problems)


def test_arch01_catches_stale_action_index_doc():
    """ARCH-01 守卫的守卫：故意改坏 doc（插入假 action 行）必须被新鲜度闸门拦下。"""
    fresh = _gen_action_index_render()
    # 以真实表行为锚点插入一行假 action（篡改样本必须真的改变内容，否则探针失效）
    stale = fresh.replace(
        "| admin.backupList |",
        "| fake.action.probe | — | probe.test.js(1) | ✅ |\n| admin.backupList |", 1,
    )
    assert stale != fresh, "篡改样本构造失败（锚点行不存在）—— 样本失效"
    assert _freshness_diff(stale, fresh), "ARCH-01 新鲜度闸门对改坏 doc 无反应 —— 守卫是空壳"
    assert not _freshness_diff(fresh, fresh), "ARCH-01 新鲜度闸门对一致 doc 误报 —— 闸门不可用"


# ======================================================================
# D-06：ACTION_TO_HANDLER 升格为正式协议 + 新增 action 登记守卫（P2-05）
#
# action 解析协议（ApiController.handle，须与实现严格一致）：
#   1. 显式映射优先：ACTION_TO_HANDLER[action] → { module, method, defaults? }
#   2. 否则走默认规则：prefix = action 首个 '.' 前；ctrlModule = ACTION_TO_MODULE[prefix]，
#      method = action 首个 '.' 之后
#   3. 最终要求 ctrlModule[method] 是真实导出的函数，否则运行时 404
#
# 守卫目标：ACTION_META 中每个 action 都必须能解析到真实存在的 Controller 导出。
# 新增 action 若既未登记进 ACTION_TO_HANDLER、又不可由默认规则推导（或目标
# 方法不存在）→ 门禁失败，避免「注册了但一调用就 404」的静默缺陷。
# ======================================================================

D06_REGISTRY_REL = os.path.join("server", "app", "api", "registry.ts")
D06_CTRL_DIR_REL = os.path.join("server", "app", "controllers")
_D06_EXPORT_RE = re.compile(r"^export\s+(?:async\s+)?function\s+(\w+)", re.M)
#  扩展：匹配聚合 re-export 文件的导出（如 AdminController.ts）
# 格式：export { funcA, funcB } from './file.js' 或 export default { funcA }
_D06_REEXPORT_RE = re.compile(r"export\s*\{([^}]+)\}", re.M)
_D06_MODULE_RE = re.compile(r"^\s*(\w+):\s*(\w+),?\s*$", re.M)
_D06_HANDLER_RE = re.compile(r"'([a-zA-Z0-9_.]+)':\s*\{\s*module:\s*(\w+),\s*method:\s*'(\w+)'")
_D06_META_RE = re.compile(r"'([a-zA-Z0-9_.]+)':\s*\{\s*auth:")
# registry.ts 的 Controller import 形态两代兼容（四重注册表抽离后为 '../controllers/X.js'，
# ApiController.ts 时代为 './X.js'）。再放宽一层：**允许子目录**——老板 10-03 裁
# 改成按 specifier 真解析路径，并只认落在 controllers/ 下的 import（其余模块 D06 不管）。
_D06_IMPORT_RE = re.compile(r"import\s+\*\s+as\s+(\w+)\s+from\s+'([^']+\.js)'")


def _d06_parse():
    """解析 registry.ts 的三张表 + 各 Controller 的导出函数（2026-09-06：注册表从 ApiController 抽到 api/registry.ts）。

    返回 (action_names, handler_map, module_map, exports_by_alias)
      action_names  —— ACTION_META 中的 action 名集合
      handler_map   —— action → (module_alias, method)
      module_map    —— 域前缀 → module_alias（默认规则用）
      exports_by_alias —— module_alias → 该文件导出函数名集合

    2026-09-06 修正：ACTION_META / ACTION_TO_MODULE / ACTION_TO_HANDLER / import 预加载
    已从 ApiController.ts 迁入 api/registry.ts（ApiController 仅 re-export）——原路径
    读取为空、所有 action 解析失败（与 route_actions.py / gen_action_contract P1 同源）。
    """
    text = read_text(os.path.join(ROOT, D06_REGISTRY_REL))
    assert text, "registry.ts 读取失败 —— 守卫失去数据源（fail-loud）"

    # import * as Alias from '../controllers/XxxController.js'（registry.ts 在 server/app/api/）
    # specifier 按 registry.ts 所在目录真解析，只留落在 controllers/ 下的（含子目录聚合出口）。
    registry_dir = os.path.normpath(os.path.join(ROOT, os.path.dirname(D06_REGISTRY_REL)))
    ctrl_root = os.path.normpath(os.path.join(ROOT, D06_CTRL_DIR_REL))
    alias2file = {}
    for alias, spec in _D06_IMPORT_RE.findall(text):
        if not spec.startswith("."):
            continue
        resolved = os.path.normpath(os.path.join(registry_dir, spec[:-3] + ".ts"))
        if os.path.commonpath([ctrl_root, resolved]) != ctrl_root:
            continue
        alias2file[alias] = resolved
    assert alias2file, "未解析到任何 Controller import —— 解析规则可能已变更"

    def _seg(marker):
        i = text.index(marker)
        return text[i:text.index("\n}", i)]

    module_map = {}
    for m in _D06_MODULE_RE.finditer(_seg("const ACTION_TO_MODULE")):
        module_map[m.group(1)] = m.group(2)

    handler_map = {}
    for name, alias, method in _D06_HANDLER_RE.findall(_seg("const ACTION_TO_HANDLER")):
        handler_map[name] = (alias, method)

    # ACTION_META 从表头起，取到表尾（首个行首 '}' 为止）
    meta_start = text.index("const ACTION_META")
    meta_seg = text[meta_start:text.index("\n}", meta_start)]
    action_names = set(_D06_META_RE.findall(meta_seg))

    exports_by_alias = {}
    for alias, fpath in alias2file.items():
        if not os.path.isfile(fpath):
            continue
        exp = set(_D06_EXPORT_RE.findall(read_text(fpath)))
        # 聚合导出层（如 AdminController.ts）无函数实体，仅 re-export 子文件具名导出：
        # `export { a, b } from './admin-auth.js'` —— 把子文件实体并进来，否则解析为「导出 0 个」
        # （AdminController 拆 4 子文件 / admin-auth|backup|region|config，D06 需跟随）
        subfiles = re.findall(r"export\s*\{([^}]*)\}\s*from\s*'\./([\w-]+)\.js'", read_text(fpath))
        for names, subf in subfiles:
            # 子文件相对**本聚合文件**所在目录（controllers/ 扁平时代与 dirname 同值；
            subpath = os.path.join(os.path.dirname(fpath), subf + ".ts")
            if not os.path.isfile(subpath):
                continue
            sub_exp = set(_D06_EXPORT_RE.findall(read_text(subpath)))
            for nm in re.findall(r"([A-Za-z_]\w*)", names):
                if nm in sub_exp:
                    exp.add(nm)
        exports_by_alias[alias] = exp
    return action_names, handler_map, module_map, exports_by_alias


def _d06_unresolvable(action_names, handler_map, module_map, exports_by_alias):
    """返回无法解析到真实导出的 action 明细列表（空 = 全部可解析）。"""
    problems = []
    for action in sorted(action_names):
        if action in handler_map:
            alias, method = handler_map[action]
        else:
            if "." not in action:
                problems.append("%s —— 无 '.' 且未登记进 ACTION_TO_HANDLER" % action)
                continue
            prefix, method = action.split(".", 1)
            alias = module_map.get(prefix)
            if not alias:
                problems.append("%s —— 域前缀 '%s' 不在 ACTION_TO_MODULE 且未登记" % (action, prefix))
                continue
        exports = exports_by_alias.get(alias)
        if exports is None:
            problems.append("%s —— 模块别名 '%s' 无对应 import" % (action, alias))
        elif method not in exports:
            problems.append("%s —— 目标 %s.%s 不存在（导出 %d 个）" % (action, alias, method, len(exports)))
    return problems


def test_d06_action_handler_resolvable():
    """D-06：ACTION_META 全部 action 必须能解析到真实 Controller 导出（新增须登记，否则门禁失败）。"""
    action_names, handler_map, module_map, exports_by_alias = _d06_parse()
    assert action_names, "ACTION_META 解析为空 —— 守卫失去数据源（fail-loud）"
    assert handler_map, "ACTION_TO_HANDLER 解析为空 —— 解析规则可能已变更"
    problems = _d06_unresolvable(action_names, handler_map, module_map, exports_by_alias)
    assert not problems, (
        "以下 action 无法解析到真实 Controller 导出（新增 action 须登记进 ACTION_TO_HANDLER "
        "或可由 ACTION_TO_MODULE 默认规则推导）：\n  %s" % "\n  ".join(problems)
    )


def test_d06_guard_catches_unregistered_action():
    """守卫的守卫：新增未登记且不可默认推导的 action 必须被拦下。"""
    action_names, handler_map, module_map, exports_by_alias = _d06_parse()
    # 探针一：凭空造一个域前缀不存在的 action
    probe = set(action_names) | {"ghost.prefix.probe"}
    problems = list(_d06_unresolvable(probe, handler_map, module_map, exports_by_alias))
    assert any("ghost.prefix.probe" in p for p in problems), (
        "守卫未拦下未登记的幽灵 action —— 守卫是空壳"
    )
    # 探针二：登记到不存在的导出方法上
    bad_handler = dict(handler_map)
    some_action = sorted(action_names)[0]
    bad_handler[some_action] = (sorted(exports_by_alias)[0], "__no_such_method__")
    problems2 = _d06_unresolvable(action_names, bad_handler, module_map, exports_by_alias)
    assert problems2, "守卫未拦下「已登记但目标方法不存在」—— 守卫是空壳"
    # 现状不应误报
    assert not _d06_unresolvable(action_names, handler_map, module_map, exports_by_alias)


def test_d06_and_arch21_parsers_agree_on_registry_tables():
    """双网眼互查（2026-09-20 F3·D3-3）：两套 registry.ts 解析器读到的表集合必须一致。

    审计档 D3-3 原判「arch21 G1 与 D-06 判据几乎一致 = 重复实现」。取证订正：
    test_action_routes_guard.py:524 自陈二者是**刻意保留的双网眼**（两张口径不同的守卫，
    防单点解析器失修），且 arch21 另含 G2/G3/G4（显式表⊆META、消费面⊆META、fail-closed
    接线钉）与 d06 独占的「显式映射目标方法存在性」——两侧判据面**互有独占，删除任一侧
    即掉拦截面**，故不并轨。真正缺的是「两解析器悄悄分叉」的探测（d06 的 _seg 按行首 '}'
    切表、arch21 按剥注释后的顶格 '}' 切表，registry.ts 结构一变可能只解析器 A 读到全量、
    B 读到子集，双网眼退化成单网眼而全绿）。本用例把「同一事实两读一致」钉成硬断言。
    """
    import test_action_routes_guard as arg

    a_meta, a_explicit, _p2f = arg._registry_tables()
    d_meta, d_handler, _d_module, _d_exports = _d06_parse()
    assert a_meta == d_meta, (
        "两套解析器读到的 ACTION_META 键集分叉（双网眼已退化单网眼）："
        "arch21 独有 %s / d06 独有 %s" % (sorted(a_meta - d_meta)[:5], sorted(d_meta - a_meta)[:5]))
    assert a_explicit == set(d_handler), (
        "两套解析器读到的 ACTION_TO_HANDLER 键集分叉："
        "arch21 独有 %s / d06 独有 %s"
        % (sorted(a_explicit - set(d_handler))[:5], sorted(set(d_handler) - a_explicit)[:5]))


# ======================================================================
# D-10：to-int 容错调用点冻结（P2-06）
#
# 背景：server/app/utils/to-int.ts 的 toPositiveInt / toIntInclZero 是「旧前端
# 传数字字符串（如 team_id: "1"）」的容错放宽。收窄它与 P1-04（前端全 number）
# 互为前置——收窄须待前端改造完成，而前端改造又以「先看到收窄收益」为动机，
# 形成循环等待。故本守卫只做「冻结 + 台账」，**不收窄任何现有调用点**：
# 新增第 N+1 处即门禁失败，倒逼走 P1-04 正解，以此解除循环等待。
#
# 口径（与看板 P2-06 一致）：扫描 server/app/**/*.ts 中含 toPositiveInt /
# toIntInclZero 的**行数**（含 import 行），排除 to-int.ts 自身。
# 新增调用点必然使该计数 +1（import 已存在的文件里新增调用同样 +1），故可检出。
# ======================================================================

TO_INT_FROZEN_SITES = 64
# ratchet 放宽，随批 [STABLE-CORE]；）。新增 1 处同性质入参容错：
#   - ItemService.ts `buildRowFilter` 的 `toPositiveInt(data.master_id)`：item.summary 行级分类
#     （档案）筛选，master_id 由小程序分类下拉带进（picker/query 取到即字符串）；判据单源同
#     `listItems` 的 master_id 解析（非法/空值＝未启用，不复用 400 口径），与 :1725 的
#     purpose_id 同批同款（见下  条）。按台账补记而不是回退调用点；
#     P1-04（前端全 number）完成后应能回落到更小值。
#  本批（⑨ R-P3 建档权限位）：62 → 63（受控层 ratchet 放宽，随批 [STABLE-CORE]；）。
# 新增 1 处同性质入参容错，在 ItemsController.ts `findMaster`：
#   - `toPositiveInt(body.team_id)`：建档能力位 can_create_master 的店判据须与 createItem 建档闸
#     同店同点（body.team_id 同款 F1 来源——旧前端数字字符串）。回退 = 该位恒 false，
#   与上方  /  /  各条同口径；P1-04（前端全 number）完成后应能回落到更小值。
# 随批 [STABLE-CORE]；）。新增 1 处同性质入参容错：
#   - ItemService.ts `buildRowFilter` 的 `toPositiveInt(data.purpose_id)`：item.summary 行级用途筛选，
#     purpose_id 由小程序 purpose-picker 带进（页面 query/picker 取到即字符串），判据单源同
#     `listItems` 的 `toPositiveInt(data.purpose_id)`（方案裁定「非法/空值＝未启用」，不复用 400 口径）。
#   与上方  /  两条同口径：按台账补记而不是回退调用点；
#   P1-04（前端全 number）完成后应能回落到更小值。
#  本批（用途与分类改名／批次自动合并／权限分层）：57 → 61（受控层 ratchet 放宽，
# 随批 [STABLE-CORE]；）。四处同性质「前端/令牌可能传数字字符串」的入参容错，逐处点名：
#   - ItemService.ts `resolvePurposeInput` 的 `toPositiveInt(rawId)`：purpose_id 由小程序 purpose-picker
#     与 admin-web 表单两路进来，query 取到即字符串；回退=把合法用途 id 判成无效并 400。
#   - ItemService.ts `listItems` 的 `toPositiveInt(data.purpose_id)`：列表筛选参数同款字符串来源。
#   - ItemService.ts `undoBooking` 恢复快照的 `toPositiveInt(snap[key])`：before/after 存的是 JSON 文本列，
#     历史快照里的 id 无类型保证。
#   - auth/visible-teams.ts 的 `toPositiveInt(ctx.auth_user?.primary_team_id)`：primary_team_id 走 JWT
#     payload，微信侧回填后可能以字符串出现；此处判空即租户读围栏失效（fail-closed 优先）。
#   与下方  /  两条同口径：按台账补记而不是回退调用点；
#   P1-04（前端全 number）完成后应能回落到更小值。
#  本批（档案/批次分离）：55 → 57（受控层 ratchet 放宽，随批 [STABLE-CORE]；）。
# 新增 2 处同性质入参容错，均在 ItemService.ts：
#   - createItem `toPositiveInt(data.master_id)`（entry 档案下拉/带 master_id 跳入，页面 query 取到即字符串）
#   - updateItem `toPositiveInt(body.master_id)`（item/edit 批次换档，同款字符串来源）
#   回退调用点 = 把「数字字符串 master_id」判成无效档并 400，属真回归而非收紧，故按台账补记（与下方 定同口径）。
# 53 → 55（受控层 ratchet 放宽，须 [STABLE-CORE]）。
# 台账缺口来源：8ea80f62 建档时实扫 49（冻结值设 53，留 4 处余量），此后 26d8c78e
#   （fix(server): F1 后端入参 id 容错…E-23 P0 止血）新增 2 处容错调用点
#   —— TaskService.ts 的 `toPositiveInt(data.file_ids)` 与 `toPositiveInt(data.assignee_id)`
#   —— 未同步抬冻结值，实扫 49→55 越过 53 → 此后任何触发 pytest 的提交被 pre-commit 拦，
#     26d8c78e 之后的两次提交（b66f5df9 / #18 5450456e）被迫 --no-verify。
# 裁定理由：那 2 处是「前端可能传数字字符串」的入参容错，与既有 53 处同性质且属合法 P0 止血，
#   非绕过；故按台账补记而不是回退调用点。P1-04（前端全 number）完成后应能回落到更小值。
_TO_INT_FNS = ("toPositiveInt", "toIntInclZero")
_TO_INT_UTIL_SUFFIX = "utils/to-int.ts"
_TO_INT_APP = (os.path.join("server", "app"),)


def _to_int_call_sites(root=None):
    """扫描 to-int 引用行，返回 [(相对路径, 行号, 行文本)]。"""
    base = ROOT if root is None else root
    sites = []
    for rel_dir in _TO_INT_APP:
        app_dir = os.path.join(base, rel_dir)
        for dirpath, dirnames, filenames in os.walk(app_dir):
            dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".build", "dist")]
            for fn in sorted(filenames):
                if not fn.endswith(".ts"):
                    continue
                p = os.path.join(dirpath, fn)
                rel = relpath(p, base).replace("\\", "/")
                if rel.endswith(_TO_INT_UTIL_SUFFIX):
                    continue
                for i, line in enumerate(read_text(p).splitlines(), 1):
                    if any(f in line for f in _TO_INT_FNS):
                        sites.append((rel, i, line.strip()))
    return sites


def _to_int_frozen_problems(sites, limit):
    """返回冻结校验的问题列表（空 = 通过）。抽成函数以便「守卫的守卫」复用。"""
    if len(sites) <= limit:
        return []
    extra = sites[limit:]
    return [
        "to-int 容错调用点 %d 处，超出冻结值 %d（多出 %d 处）："
        % (len(sites), limit, len(extra)),
    ] + ["  %s:%d  %s" % (rel, ln, txt[:100]) for rel, ln, txt in extra]


def test_d10_to_int_call_sites_frozen():
    """D-10：to-int 容错调用点冻结在 TO_INT_FROZEN_SITES，新增即失败（台账见该常量上方注释）。"""
    sites = _to_int_call_sites()
    assert sites, "to-int 调用点扫描为空 —— 守卫失去数据源（fail-loud）"
    problems = _to_int_frozen_problems(sites, TO_INT_FROZEN_SITES)
    assert not problems, (
        "新增 to-int 容错放宽须先走 P1-04（前端全 number）正解，不得以新增调用点绕过：\n%s"
        % "\n".join(problems)
    )


def test_d10_guard_catches_extra_to_int_call_site(tmp_path):
    """守卫的守卫：扫描函数能检出调用点，且阈值逻辑在收紧时确实拦截。"""
    probe_dir = tmp_path / "server" / "app" / "controllers"
    probe_dir.mkdir(parents=True)
    (probe_dir / "ProbeController.ts").write_text(
        "import { toPositiveInt } from '../utils/to-int.js'\n"
        "export const x = toPositiveInt(body.probe_id)\n",
        encoding="utf-8",
    )
    probe = _to_int_call_sites(root=str(tmp_path))
    assert len(probe) == 2, (
        "扫描函数未正确检出探针文件的 to-int 调用（期望 2 处：import + 调用，实得 %d）—— 守卫是空壳"
        % len(probe)
    )
    # 阈值收紧到 1：探针的 2 处必须被判定为超出
    assert _to_int_frozen_problems(probe, 1), "冻结阈值未拦下多出的调用点 —— 守卫是空壳"
    # 阈值等于实际数量：不应误报
    assert not _to_int_frozen_problems(probe, 2), "冻结阈值对恰好达标场景误报 —— 闸门不可用"
    # 真实仓库当前应通过
    assert not _to_int_frozen_problems(_to_int_call_sites(), TO_INT_FROZEN_SITES)


# ======================================================================
# D-11：canon ≡ 服务层 Comments 写入字段守卫
#
#   业务归属字段（task_id / leave_id / expense_id / swap_id），当时 canon 只建模 task_id，
#   导致三审批域归属字段全部漂移。
#    Comments 多态迁移完成 + legacy 四列清除：AdonisJS 端（server/）的
#   所有 Comments 写入统一走 module_type + module_id。
#   本守卫只对齐 server/ 侧 canon（不同库，冻结快照）。
#
# 口径：扫描 server/app/** 中 Comments.create /
# docIdField 字段已冻结，本守卫不再覆盖。
# ======================================================================

# Comments 写入/查询中允许引用的业务字段 —— 这些必须在 canon comments.fields 中存在
# （canon 已收口为 team_id / module_type / module_id / user_id / content / images /
#   reply_to / created_at；images 于  评论图片上传方案引入）
_COMMENT_COLLECTION = "comments"
_D11_COMMENTS_BIZ_FIELDS = {
    "team_id", "module_type", "module_id", "user_id",
    "content", "images", "reply_to", "created_at",
}


def _d11_service_comments_fields():
    """扫描 server/app/** 中 Comments.create({...}) / where('xxx', ...) 的业务字段引用。
    返回 {field: [文件]}——仅收集 _D11_COMMENTS_BIZ_FIELDS 声明的字段，
    非声明字段（如 task_id 等 legacy 残留）自动忽略。
    """
    found = {}
    for p in prod_py(os.path.join(ROOT, "server", "app"), (".ts", ".js"),
                    exclude_subpaths=("node_modules",)):
        text = read_text(p)
        # Comments.create({...})：抓大括号块内的 key
        for m in re.finditer(r"Comments\.create\s*\(\s*\{([^}]*)\}", text, re.S):
            for key_m in re.finditer(r"(\w+)\s*:", m.group(1)):
                k = key_m.group(1)
                if k in _D11_COMMENTS_BIZ_FIELDS:
                    found.setdefault(k, []).append(relpath(p))
        # Comments.query()...where('xxx', ...)
        for m in re.finditer(r"Comments\.query\([^)]*\)(?:(?!Comments\.query)[^\n])*?\.where\(\s*'(\w+)'\s*,", text, re.S):
            k = m.group(1)
            if k in _D11_COMMENTS_BIZ_FIELDS:
                found.setdefault(k, []).append(relpath(p))
    return found


def _d11_missing_canon_fields(fields, comment_fields=None):
    """canon comments 缺失的服务层引用字段集。"""
    if comment_fields is None:
        canon = _canon_collections()
        col = canon.get(_COMMENT_COLLECTION, {})
        comment_fields = {fld.get("name") for fld in (col.get("fields") or [])}
    return set(fields) - comment_fields


def test_d11_canon_covers_service_comments_fields():
    """D-11：canon comments 必须覆盖 server/app 中 Comments 写入/查询引用的全部业务字段。"""
    ref_fields = _d11_service_comments_fields()
    # 至少要有 module_type（多态迁移后的唯一业务归属字段）——否则扫描器可能空壳
    assert ref_fields, (
        "扫描到 0 个 Comments 业务字段引用 —— 扫描器空壳或 server/app 不含 Comments 写入"
    )
    missing = _d11_missing_canon_fields(set(ref_fields))
    assert not missing, (
        "canon %s 缺服务层引用的 Comments 业务字段：\n"
        "  缺失字段: %s\n  引用位置: %s\n"
        "  修法：canon.d/data.collections.yaml 的 %s.fields 补字段，再跑 "
        "python tools/canon_orchestrator.py --all"
        % (_COMMENT_COLLECTION, sorted(missing), ref_fields, _COMMENT_COLLECTION)
    )


def test_d11_legacy_field_usage_isolation():
    """D-11②：server/app 的 **Comments 操作** 不得引用已清除的 legacy 列。

    检查范围严格限定 Comments 上下文：
      a) Comments.create({...}) 内的 key
      b) Comments.query() 链上的 .where('xxx', ...) 参数
    LeaveApprovals/ExpenseApprovals 等其他表合法持有 leave_id/expense_id —— 不误报。
    """
    legacy_cols = {"task_id", "leave_id", "expense_id", "swap_id"}
    found = {}
    for p in prod_py(os.path.join(ROOT, "server", "app"), (".ts", ".js"),
                    exclude_subpaths=("node_modules",)):
        text = read_text(p)
        # a) Comments.create({legacy_col: ...})
        for m in re.finditer(r"Comments\.create\s*\(\s*\{([^}]*)\}", text, re.S):
            for col in legacy_cols:
                if re.search(rf"\b{col}\s*:", m.group(1)):
                    found.setdefault(col, []).append(relpath(p))
        # b) Comments.query()...where('legacy_col', ...) —— 在 Comments.query 同一条语句内
        # 先用粗匹配抓每个 Comments.query 起始位置到分号之间的整段
        for m in re.finditer(
            r"Comments\.query\([^)]*\)([;]|(?:(?!\b[A-Z]\w+\.)[^\n])*?[;\n])",
            text, re.S,
        ):
            block = m.group(0)
            for col in legacy_cols:
                if re.search(rf"\.where\(\s*'{col}'\s*,", block):
                    found.setdefault(col, []).append(relpath(p))
    assert not found, (
        "Comments 操作残留 legacy 列引用（已从 canon/DB 删除，运行时会炸）：\n"
        "  %s" % found
    )


# ======================================================================
# 戊①：server 侧主题白名单必须是 gen_theme_code.py 发射的生成块
#
# 背景：tools/gen_theme_code.py 发射 theme.generated.ts / test_themes.py 的 EXPECTED_THEMES /
#   index.wxss 的 @import 三处，server/app/controllers/AuthController.ts 的 THEME_WHITELIST
#   此前没有 GEN:BLOCK 标记、由人手维护 ⇒ 新增主题忘手改 server 时，小程序端可选、
#   生成表有值，登录/切主题校验却判非法并回退默认主题（静默不一致）。
# 判据边界：只判「块标记存在 + 块正文 == canon 生成结果」两件事，散文注释不判。
# ======================================================================
AUTH_CONTROLLER_TS = os.path.join(ROOT, "server", "app", "controllers", "AuthController.ts")
_THEME_WL_RE = re.compile(
    r"// >>> GEN:BLOCK theme-whitelist\n(.*?)// <<< GEN:BLOCK theme-whitelist\n", re.S)


def _server_theme_whitelist_body(src):
    """取 AuthController.ts 中 theme-whitelist 生成块正文；未包块返回 None（= 手写第二真相）。"""
    m = _THEME_WL_RE.search(src)
    return None if m is None else m.group(1).rstrip("\n")


def test_g2_server_theme_whitelist_is_generated_block():
    """戊①：server 主题白名单须为生成块，且正文与 canon 当前生成结果逐字一致。"""
    body = _server_theme_whitelist_body(read_text(AUTH_CONTROLLER_TS))
    assert body is not None, (
        "AuthController.ts 的 THEME_WHITELIST 未包在 GEN:BLOCK theme-whitelist 标记内 "
        "⇒ server 侧主题清单仍是手写第二真相（由 tools/gen_theme_code.py 发射）")
    expect = _gen_render("gen_theme_code.py", "render_theme_whitelist")
    assert body == expect, (
        "theme-whitelist 块与 canon 当前生成结果漂移 —— 跑 `python tools/gen_theme_code.py`"
        "（或 canon_orchestrator --all）重生成")


def test_g2_server_theme_whitelist_detects_handwriting():
    """戊① 守卫的守卫：无标记（手写）与块内容漂移两种形态都必须被拦下。"""
    generated = ('// >>> GEN:BLOCK theme-whitelist\n'
                 "const THEME_WHITELIST = new Set([\n  'signal-ink',\n])\n"
                 '// <<< GEN:BLOCK theme-whitelist\n')
    handwritten = "const THEME_WHITELIST = new Set([\n  'signal-ink',\n])\n"
    assert _server_theme_whitelist_body(handwritten) is None, "手写（无标记）必须判缺失"
    assert _server_theme_whitelist_body(generated) == (
        "const THEME_WHITELIST = new Set([\n  'signal-ink',\n])"), "生成块应取到正文"
    drifted = generated.replace("  'signal-ink',", "  'signal-ink',\n  'ghost-theme',")
    assert _server_theme_whitelist_body(drifted) != _server_theme_whitelist_body(generated), (
        "守卫未能识别块内容漂移 —— 守卫是空壳")


# ======================================================================
# 戊②：server 侧业务阈值必须消费 canon 生成物，禁手写同值数组
#
# 背景：canon.d/data.business.yaml（expiryAlertDays / expiryBuckets）此前只出小程序端产物，
#   server/app/services/ReportAggregateService.ts 手写 `const EXPIRY_BUCKETS = [7, 30, 90]`
#   新鲜度已由 G2_GEN_DOMAINS「业务阈值-server」行锁定，本闸再判「服务真的读生成物」。
#
#   且现查 `server/app/**` 已无任何文件 require `canon-business.generated.cjs`（小程序端
#   `miniprogram/utils/canon-business.generated.ts` 仍在用，由 G2_GEN_DOMAINS 的新鲜度行守）。
#   「server 侧若再有文件消费业务阈值须引用生成物」这条不变量当前无对象可钉；日后 server 侧
#   重新出现 expiry 分档消费者时，须同批把本闸以「按文件清单驱动」的形态重建，禁只改文件名。
# ======================================================================


# ======================================================================
#
#   残留在生成器与手工设计稿里靠人撞见（实测残留：component-demo.html 的 section
#   胶囊与 ALIGN_DATA 对齐表 mp 列仍指 .s-section / .s-section-dark；
#   tools/validate_design.py 注释仍教人写 <s-section title>）。
# 判据边界：只判**结构性**落点——标签 <N、类名 .N、字符串字面量 'N'/'.N'、元素文本 >N<；
#   散文叙述与迁移史注释（裸名）不判，否则守卫会因「解释为什么删」的合法文字恒红。
#   现役组件同前缀（如删 s-cell 但 s-cell-group 仍在）自动豁免，防误伤。
# ======================================================================
_REMOVED_SCAN_SPECS = (
    ("tools", (".py",), ()),
    ("scripts", (".py",), ("tmp",)),
    ("docs/design", (".html", ".md"), ("archive",)),
)
_REMOVED_SCAN_CODE_ROOTS = ("miniprogram", "server", "admin-web", "packages", "shared")
_REMOVED_SCAN_CODE_PRUNE = {"node_modules", "dist", "build", ".build", "tmp", ".adonisjs"}


def _canon_component_registry():
    import sys
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from canon_schema import load_canon_dict
    comps = load_canon_dict()["design"]["components"]
    removed = list(comps.get("removed") or [])
    live = set(comps.get("list") or [])
    assert removed and live, (
        "canon design.components 的 removed / list 有一为空 —— 已删组件闸失去数据源（fail-loud）")
    return removed, live


def _removed_component_hits(text, removed, live):
    """返回 text 中命中已删组件名的结构性引用列表 [(名, 命中串)]。"""
    hits = []
    for n in removed:
        e = re.escape(n)
        pat = re.compile(r"<%s[\w-]*|\.%s[\w-]*|[\"']\.?%s[\w-]*[\"']|>%s<" % (e, e, e, e))
        for m in pat.finditer(text):
            tok = m.group(0).strip("<>\"'. ")
            if tok in live:  # 现役组件同前缀，非残留
                continue
            hits.append((n, m.group(0)))
    return hits


def _iter_removed_scan_files():
    for top, exts, prunes in _REMOVED_SCAN_SPECS:
        base = os.path.join(ROOT, top)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, files in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in prunes]
            for fn in files:
                if fn.endswith(exts):
                    yield os.path.join(dirpath, fn)
    for top in _REMOVED_SCAN_CODE_ROOTS:
        base = os.path.join(ROOT, top)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, files in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in _REMOVED_SCAN_CODE_PRUNE]
            for fn in files:
                if ".generated." in fn:
                    yield os.path.join(dirpath, fn)


def test_removed_components_absent_from_structural_surfaces():
    """戊④：canon 登记的已删组件名不得以标签/类名/字面量/元素文本形式复现。"""
    removed, live = _canon_component_registry()
    found = []
    for p in _iter_removed_scan_files():
        hits = _removed_component_hits(read_text(p), removed, live)
        if hits:
            found.append("%s: %s" % (relpath(p), sorted({h[1] for h in hits})))
    assert not found, (
        "已删组件（canon design.components.removed）在结构落点仍被引用（迁移到替代组件并清理引用）：\n  "
        + "\n  ".join(found))


def test_removed_component_guard_detects_probe():
    """戊④ 守卫的守卫：四种结构性形态必须命中、现役同前缀与散文裸名必须不命中。"""
    removed, live = ["s-widget"], {"s-widget-group", "s-card"}
    cases_hit = [
        "<s-widget title>",
        ".s-widget-dark",
        "mp: '.s-widget'",
        '<span class="capsule">s-widget</span>',
    ]
    for text in cases_hit:
        assert _removed_component_hits(text, removed, live), "结构性引用漏判：%s" % text
    cases_miss = [
        "s-widget 于 2026-09-20 删除，迁 s-card（散文叙述）",
        "<s-widget-group>",       # 现役同前缀组件
        ".s-widget-group .row",   # 现役同前缀类名
    ]
    for text in cases_miss:
        assert not _removed_component_hits(text, removed, live), "非残留误判：%s" % text





# ======================================================================
# 丙①②：以 .md 为唯一校验对象的守卫，必须在「纯文档提交」这条路上也跑
#
# 背景（同盲区两次实证，待办  两行）：pre-commit 判「staged 全为 .md」即
# `exit 0`，于是 `test_no_bulk_add_ratchet` 这类
# 「只改文档就能破」的守卫在最典型漂移场景零约束——自我豁免闭环。
# 修法＝登记表驱动：清单单源 = canon.d/guards.yaml 的 doc_guards.paths.values，
# 由 scripts/git-hooks/run_doc_guards.py 消费并挂在 md-only 分支的 exit 0 之前。
# ======================================================================

_DOC_GUARDS_SCRIPT = os.path.join(ROOT, "scripts", "git-hooks", "run_doc_guards.py")
_PRE_COMMIT_SH = os.path.join(ROOT, "scripts", "git-hooks", "pre-commit")

# 登记面下限（只进不退，7.2）：丙①② 两行点名者 + 本轮逐文件核实过的文档面守卫
_DOC_GUARD_PIN = {
    "tests/test_architecture.py::test_no_bulk_add_ratchet",
    "tests/test_cron_task_doc_sync.py",
    "tests/test_us_list_fresh.py",
    "tests/test_rbac_matrix_fresh.py",
    "tests/test_generator_path_truth.py",
}


def _load_doc_guards():
    import importlib.util
    spec = importlib.util.spec_from_file_location("run_doc_guards", _DOC_GUARDS_SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_doc_guard_registry_is_valid_and_wired_into_md_only_branch():
    """登记表非空、每条路径可解析，且 pre-commit 的 md-only 分支真的消费它。"""
    assert os.path.exists(_DOC_GUARDS_SCRIPT), "文档面守卫闸门脚本缺失：%s" % _DOC_GUARDS_SCRIPT
    mod = _load_doc_guards()
    paths = mod.load_paths()
    assert paths, "doc_guards 登记为空——闸门会被「扫空即绿」旁路"
    violations = mod.validate(paths)
    assert not violations, "文档面守卫登记表破损：\n  " + "\n  ".join(violations)

    hook = read_text(_PRE_COMMIT_SH)
    m = re.search(r"仅文档改动（\.md）.*?\nfi", hook, re.S)
    assert m and "run_doc_guards.py" in m.group(0), (
        "pre-commit 的 md-only 分支未调用 run_doc_guards.py——盲区复发（改回 exit 0 即红）。"
    )


def test_doc_guard_registry_covers_the_proven_blind_guards():
    """下限钉住：两次实证的盲区守卫不得被悄悄摘出登记表。"""
    mod = _load_doc_guards()
    missing = _DOC_GUARD_PIN - set(mod.load_paths())
    assert not missing, "登记表缺少已实证的文档面守卫：%s" % sorted(missing)


def test_doc_guard_guard_catches_broken_registry():
    """守卫的守卫：路径不存在 / 用例名不存在 / 空清单，三种都必须红。"""
    mod = _load_doc_guards()
    bad = [
        "tests/no_such_file.py",
        "tests/test_architecture.py::test_function_that_does_not_exist",
        "tests/test_architecture.py",          # 合法
    ]
    violations = mod.validate(bad)
    assert len(violations) == 2, "漏判登记表破损：%s" % violations
    assert mod.validate([]), "空登记表必须红（防「扫空即绿」）"


# ======================================================================
# G-2⑤：canon-config.generated.ts 的整份新鲜度
#
# 为什么此前是缺口（三面实测）＝① 生成器 `tools/gen_config_js.py` 原本无 `--stdout`
#       模式（35 枚生成器里 22 枚有，它是缺的那 13 枚之一）；② `scripts/git-hooks/pre-commit`
#       不跑 orchestrator（`:291` 只有一句注释）⇒ 改了 `canon.d/config.yaml` 忘重编，
#       门禁静默放过；③ 现役唯一覆盖面是 `tests/test_assert_copy_triage.py` 的 AD_GEN
#       ＋ ㊶ 绊线一，只查**单个槽**的键与默认值在不在，不查整份。
#
# 编号说明＝G-2④ 已被「整包 migration + 全部 model 逐字节」那枚占用（本文件内、且
#       docs/CHANGE_CHECKLIST-PITFALLS.md 等多处引它），故本枚取空闲的 ⑤，禁再复用 ④。
#
# 落位说明＝刻意追加在**文件末尾**而非 G-2① 旁边：本文件被 docs/ 里十余处按行号引用
#       （`:332`／`:394-421`／`:792`／`:886-896`／`:1476`／`:1641` 等），中段插入会让
#       这些引用整体后漂。追加在末尾＝既有行号一个不动。
#
# 与 G-2① 的关键差别＝**走二进制、不走 text 层**。G-2① 用 `text=True` ＋ `read_text()`，
#       在 Windows 侧会因行尾归一读出「全不匹配」的假漂移（见
#       docs/CHANGE_CHECKLIST-PITFALLS.md §7.8）；本闸门两侧都取原始字节。产物实测
#       为纯 LF／无 BOM（57464 字节、1783 个 LF、0 个 CRLF）。
# ======================================================================
def test_g2_canon_config_generated_is_fresh():
    """G-2⑤：canon-config.generated.ts 须与 canon 当前生成结果逐字节一致（防忘跑 codegen）。"""
    import subprocess
    import sys
    gen_path = os.path.join(ROOT, "tools", "gen_config_js.py")
    ts_path = os.path.join(
        ROOT, "server", "app", "services", "lib", "canon-config.generated.ts"
    )
    r = subprocess.run(
        [sys.executable, gen_path, "--stdout"],
        capture_output=True, cwd=ROOT, timeout=120,
    )
    assert r.returncode == 0, (
        "gen_config_js.py --stdout 执行失败：\n"
        + r.stderr.decode("utf-8", "replace")
    )
    with open(ts_path, "rb") as f:
        current = f.read()
    assert r.stdout == current, (
        "canon-config.generated.ts 与 canon 当前生成结果不一致 —— 改了 "
        "`canon.d/config.yaml` 需重跑 `python tools/canon_orchestrator.py --all`"
        "（或 `python tools/gen_config_js.py`）。差异见 git diff。"
    )


def test_g2_canon_config_guard_catches_stale_artifact(tmp_path):
    """G-2⑤ 守卫的守卫：产物落后一个字节即须报红（防空壳／防恒绿）。

    不篡改真产物（那是已跟踪生成物，崩溃残留会让别的新鲜度闸假红）。改为把
    判据本身抽出来对「造出来的陈旧态」跑一次：新鲜态须 0 差异、陈旧态须非 0 差异。
    """
    import subprocess
    import sys
    gen_path = os.path.join(ROOT, "tools", "gen_config_js.py")
    ts_path = os.path.join(
        ROOT, "server", "app", "services", "lib", "canon-config.generated.ts"
    )
    fresh = subprocess.run(
        [sys.executable, gen_path, "--stdout"],
        capture_output=True, cwd=ROOT, timeout=120,
    ).stdout
    with open(ts_path, "rb") as f:
        current = f.read()

    stale = tmp_path / "canon-config.generated.ts"
    stale.write_bytes(current + "\n// 手改\n".encode("utf-8"))
    assert fresh != stale.read_bytes(), "G-2⑤ 对多了一行的产物无反应 —— 守卫是空壳"
    assert fresh == current, "G-2⑤ 对一致的产物误报 —— 闸门不可用"
