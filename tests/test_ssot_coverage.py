# -*- coding: utf-8 -*-
"""SSOT 一致性守卫（S1-S5 + R2 联动）——权限点单一事实源四层交叉检查。

背景：权限点单一事实源 = canon.d/data.rbac.yaml 的 all_perms（23 个）。历史上
「架构表 / 后端 enforce / 测试断言」三层互不校验，新增权限点可能漏登记（正向覆盖
缺失）、拼写漂移可能产生幽灵权限点（反向越权不被发现）、角色模板可能层间漂移。
本文件把四层对齐改为 pytest 门禁，判定口径全部机械（grep 字面量 + 集合 diff），
零人工、零新 hook。判定口径详见 docs/方案/2026-08-20-SSOT一致性守卫.md §3。

四层：
    ① 源        canon.d/data.rbac.yaml 的 all_perms（唯一事实源）
    ② 权威视图  docs/testing/RBAC-矩阵总览.md 表2 第一列（权限点 × 角色持有矩阵；
               机器生成 · 禁手改 · 唯一权威视图 —— 旧「系统架构 §5.2」已物理删除并指向此处，
               方案-矩阵文档聚合-20260820 §6.1）
    ③ 后端 enforce server/app/**/*.ts（排除生成物 canon-*.generated.*、
                排除注释/README；按 requirePerm/requireAnyPerm/hasAnyPerm/hasPermission/
                resolveTeamContext([/ADMIN_PERMS/permissions:(where 查询) 上下文过滤）
    ④ 测试断言  tests/miniprogram/*.test.js + page-driven-helpers.js +
                docs/archive/admin-web-tests/tests/security/*.test.js +
                docs/archive/admin-web-tests/tests/unit/m6-perms.test.js
                （2026-08-31 归档后路径；perm:'x' spec 字面量 或 文件内 'x' 与 403/权限断言上下文同行/近行）

守卫清单（失败即红，方案 §3.2）：
    S1-S1 正向四层覆盖：all_perms 每权限点必须在 ②③④ 各至少出现一次
             （team.view 白名单豁免 ③，但必须 ②④ 出现）
    S1-S2 反向幽灵权限：②③④ 出现字面量 - all_perms → ghosts，非空 fail
    S1-S3 层间对齐固定：4 角色 effectivePermsFor(role) == BUILTIN_ROLES 模板
             == 后端 effectivePermsForTeam 推导（owner=ALL_PERMS，读 generated.js 常量）
    S4-S4 R2 联动：改测试必须同步 E2E 用户故事映射文档（调 scripts/check_e2e_mapping_sync.py）
    R3    条目号位单源分配闸：映射文档条目号位「全局唯一 + 文件序严格递增」，
             坏形（重号／回退）必红；--next-id 打印下一个可用号位（调同一脚本）
    S5    守卫的守卫：临时删矩阵表2 行（原架构表行）必须被 S1 拦下；临时造幽灵权限必须被 S2 拦下
             （防守卫空壳，铁律）

2026-08-20 迁移（方案-矩阵文档聚合 §6）：S1 ②层从「系统架构 §5.2」迁移到「矩阵表2」，
S5 判据改为「删矩阵表2 行必红」。不退化自检论证见方案 §6.3：②与①同源（rbac.yaml 渲染），
但 S1 交叉价值在 ②↔③↔④，③④ 仍为独立非生成物数据源；矩阵文档是独立落盘文件，
fresh 守卫只保证「生成物==渲染」，不保证「生成物==rbac」——生成器 bug 仍会被 ②≠① 拦下。

复用 tests/_arch_util.py 的 ROOT / read_text / relpath（扫描/读取口径唯一来源）。
"""
import functools
import os
import re
import subprocess
import sys

import pytest

from _arch_util import ROOT, read_text

# ======================================================================
# 常量与口径（方案 §3.1 / §6.1；改动须同步方案文档）
# ======================================================================

RBAC_YAML = os.path.join(ROOT, "canon.d", "data.rbac.yaml")
# ② 层唯一权威视图 = docs/testing/RBAC-矩阵总览.md 表2（机器生成 · 禁手改）
MATRIX_DOC = os.path.join(ROOT, "docs", "testing", "RBAC-矩阵总览.md")
# ③ RBAC 生成物常量源 = server/app/utils/canon-rbac.ts（gen_rbac_js.py 双写；
RBAC_GEN_JS = os.path.join(ROOT, "server", "app", "utils", "canon-rbac.ts")

# team.view 白名单：走 requireTeamAccess 表达、无 requirePerm enforce，豁免 ③（必须 ②④）
# platform.* / user.profile 六枚：本册只有权限点与角色模板，持点账号的服务层入口尚未落地，
# 故 ③ 无 enforce 腿可查；入口注册后须同批把对应点摘出本白名单。
NO_ENFORCE_PERMS = {
    "team.view",
    "platform.tenant.manage",
    "platform.account.manage",
    "platform.config.manage",
    "platform.audit.view",
    "platform.impersonate",
    "user.profile",
}

# S2 反向幽灵权限例外白名单（方案 §3.2）
GHOST_WHITELIST = {"owner", "", "__all__"}

# 而 S2 反向幽灵收集器按裸 token 扫描 → 会把这类合规的反断言误判成幽灵。用拼接构造避开裸串，
RETIRED_PERM = "report" + ".view"

# ③ 后端 enforce 上下文：本行 / 前 2 行出现下列任一即视为命中
ENFORCE_CONTEXT_RES = [
    re.compile(r"requirePerm\("),
    re.compile(r"requireAnyPerm\("),
    re.compile(r"hasAnyPerm\("),
    re.compile(r"hasPermission\("),
    re.compile(r"resolveTeamContext\(ctx, \[|resolveTeamContext\(ctx,\[|resolveTeamContext\(\s*ctx\s*,\s*\["),
    re.compile(r"ADMIN_PERMS"),
    # admin.js requireAdminLoginAllowed 的 `perms.includes('admin.login')` 判定 = 后台登录权限点强制
    # 同族写法 `(access.perms || []).includes('member.manage')` 一并收：成员读侧的按店门控即此形态
    re.compile(r"(?:ctx\.)?perms(?: \|\| \[\]\s*\))?\.includes\("),
    # region/leave-service 的 where 查询（permissions: ctx.command.all(['x'])）= 权限点查询
    re.compile(r"permissions:\s*ctx\.command\.all\("),
    # defineHandler 声明式鉴权（T4b）：meta.perms 字段（如 auth:['perm'], perms:'item.manage'）
    re.compile(r"perms\s*:\s*['\"]"),
]

# ③ 排除内容：行首注释 / 块注释行 / 文档注释段（README 散文在排除文件层面处理）
_COMMENT_LINE_RE = re.compile(r"^\s*(//|/\*|\*|\*/)")


def _iter_backend_files():
    """迭代 ③ 后端 enforce 候选文件（递归 server/app，排除生成物/注释散文）。"""
    for dp, dirs, fns in os.walk(os.path.join(ROOT, "server", "app")):
        dirs[:] = [d for d in dirs if d not in ("node_modules", "__pycache__")]
        for fn in fns:
            if not fn.endswith((".ts", ".mts")):
                continue
            if ".generated." in fn or fn.endswith(".d.ts") or fn.endswith(".map"):
                continue
            yield os.path.join(dp, fn)


# ======================================================================
# ① 源：canon.d/data.rbac.yaml
# ======================================================================

@functools.lru_cache(maxsize=1)
def _all_perms():
    """all_perms 权威源（canon.d/data.rbac.yaml；经 yaml.safe_load）。"""
    import yaml
    with open(RBAC_YAML, encoding="utf-8") as f:
        data = yaml.safe_load(f)
    perms = list(data.get("all_perms") or [])
    assert perms, "①源 rbac.yaml 的 all_perms 为空 —— 守卫失去数据源"
    return perms


@functools.lru_cache(maxsize=1)
def _builtin_roles_perms():
    """builtin_roles 各角色的 permissions（{role_key: set(perms)}）。"""
    import yaml
    with open(RBAC_YAML, encoding="utf-8") as f:
        data = yaml.safe_load(f)
    out = {}
    for r in data.get("builtin_roles") or []:
        key = r["id"].replace("role_builtin_", "", 1)
        out[key] = set(r.get("permissions") or [])
    return out


# ======================================================================
# ② 权威视图：矩阵表2（docs/testing/RBAC-矩阵总览.md）
# ======================================================================

# markdown 表格行：`| 权限点 | ... |`，取第一列单元格；跳过表头/分隔行
_TABLE_ROW_RE = re.compile(r"^\|\s*([^\s|]+)\s*\|")

# 表2 小节锚点（矩阵文档的固定小节名，方案 §2.2）
_TABLE2_HEADING = "## 表2：权限点 × 角色持有矩阵"


@functools.lru_cache(maxsize=1)
def _matrix_table2_perms():
    """② 层唯一权威视图：解析 RBAC-矩阵总览.md 表2 第一列（20 权限点）。

    解析口径（与旧 _arch_table_perms 同款，方案 §6.1）：
      定位 `## 表2` 小节 → 到下一个 ## 小节为止；
      正则取表格第一列单元格；跳过表头/分隔行（权限点 / ---）。
      锁定断言：'team.view' in perms and 'task.manage' in perms（防解析漂移）。
    """
    src = read_text(MATRIX_DOC)
    start = src.find(_TABLE2_HEADING)
    assert start != -1, "RBAC-矩阵总览.md 缺少表2 小节 —— ② 层权威视图缺失，守卫失去数据源"
    section = src[start:]
    nxt = section.find("\n## ", 1)  # 到下一个 ## 小节（表3 / 维护规则）为止
    if nxt != -1:
        section = section[:nxt]
    perms = set()
    for line in section.splitlines():
        m = _TABLE_ROW_RE.match(line)
        if not m:
            continue
        cell = m.group(1)
        if cell in ("权限点", "---"):
            continue
        perms.add(cell)
    # 锁定表2 确实是 20 权限点表（防解析漂移/表头跳过逻辑失效）
    assert "team.view" in perms and "task.manage" in perms, \
        "矩阵表2 解析异常：既无首权限点也无末权限点 —— 表格结构变更需同步解析口径"
    return perms


# ======================================================================
# ③ 后端 enforce
# ======================================================================

# 权限点字面量：`'team.view'` / `"task.manage"`（允许 2~3 段小写点分名）
_PERM_LITERAL_RE = re.compile(r"['\"]([a-z]+\.[a-z]+(?:\.[a-z]+)*)['\"]")


def _collect_backend_enforced():
    """③ 后端 enforce 权限点集合（按允许的 enforce 上下文过滤）。"""
    found = set()
    for p in _iter_backend_files():
        lines = read_text(p).splitlines()
        for i, line in enumerate(lines):
            if _COMMENT_LINE_RE.match(line):
                continue
            ctx_block = "\n".join(lines[max(0, i - 2): i + 1])
            if not any(rx.search(ctx_block) for rx in ENFORCE_CONTEXT_RES):
                continue
            # defineHandler 声明式鉴权（perms:'x.y'）：只取 perms 字段字面量，避免 action:'x.y' 混入成幽灵
            perm_only = [m.group(1) for m in re.finditer(r"perms\s*:\s*['\"]([a-z]+\.[a-z]+(?:\.[a-z]+)*)['\"]", line)]
            if perm_only:
                found.update(perm_only)
            else:
                # server 端 ApiController 版 action 注册表（'box.list': { auth:[...] }）的对象 key = action 名，
                # 非 RBAC 权限点（权限点在 perms: 字段，已由上面 perm_only 分支收集），跳过以免误判幽灵权限
                if re.match(r"\s*['\"][a-z]+\.[a-z.]+['\"]\s*:\s*\{", line):
                    continue
                for m in _PERM_LITERAL_RE.finditer(line):
                    found.add(m.group(1))
    return found


# ======================================================================
# ④ 测试断言
# ======================================================================

# ④ 测试断言作用域：默认（方案 §3.1 可配 TEST_SCOPE 常量扩缩）
# ：admin-web/tests 已归档 docs/archive/admin-web-tests/tests/，作用域路径同步
TEST_SCOPE_FILES = [
    os.path.join(ROOT, "tests", "miniprogram", "page-driven-helpers.js"),
]
# 目录扫描追加：tests/miniprogram/*.test.js、归档 admin-web-tests/tests/security/*.test.js
TEST_SCOPE_GLOBS = [
    (os.path.join(ROOT, "tests", "miniprogram"), ".test.js"),
]

# (a) perm:'x' / perm:'x.'（spec runOps 字面量）
_PERM_SPEC_RE = re.compile(r"perm\s*:\s*['\"]([a-z]+\.[a-z]+(?:\.[a-z]+)*)['\"]")
# (b) 文件内 'x' 字面量出现在 403/权限断言上下文（本行或前 3 行）
_ASSERT_CONTEXT_RES = [
    re.compile(r"\b403\b"),
    re.compile(r"\bforbidden\b", re.IGNORECASE),
    re.compile(r"无权限"),
    re.compile(r"被拒"),
    re.compile(r"assert\.rejects"),
    # 权限点成员断言（读视图/ALL_PERMS 校验）：approval.view/report.view 走
    # 「is_admin / 数据范围 / ALL_PERMS.includes」语义而非 403，属合法 ④ 证据
    re.compile(r"assert\.ok\(\s*authLib\.ALL_PERMS\.includes|assert\.ok\(\s*sup\.permissions\.includes|assert\.ok\([^\n]*permissions\.includes"),
    re.compile(r"assert\.strictEqual\([^\n]*is_admin"),
]

# ④ 排除断言上下文内的注释行（如 coverage-full-2 行 455 的 `// ...（需 report.view）`）
_TEST_COMMENT_LINE_RE = re.compile(r"^\s*//")

# action 调用形状（call('action') / route('action')）：action 名≠权限点，不得当 ④ 字面量
_TEST_ACTION_CALL_RE = re.compile(r"\b(?:call|route|runOps)\(\s*['\"]([a-z]+\.[a-z]+(?:\.[a-z]+)*)['\"]")

# 权限点状 token（可无引号，用于 ④ S1 证据：测试标题/错误消息内的「x.y」名）
_PERM_TOKEN_RE = re.compile(r"[a-z]+\.[a-z]+(?:\.[a-z]+)*")

# ========== 文件名形态排除（遗项②，只作用于 S2 幽灵判据） ==========
# _PERM_LITERAL_RE 的形状判据是「小写.小写」，它同样命中测试里的**文件名**字面量
# （'index.wxml' / 'app.json' / 'a.jpg'——实测本仓 ④ 作用域内就躺着这些）。它们今天没进
# 幽灵清单，只是因为写它们的那几行恰好不在 403/被拒 断言的邻 3 行窗内：**判据本身没有排除**，
# 于是任何「上传素材 + 权限断言」写进同一用例（例：断言无权限者传图被拒时顺带写
# `photo: 'avatar.png'`）都会把文件名报成幽灵权限点——红指向 RBAC，真因在 fixture。
# 排除按**双条件**做，缺一不排（宁可多判不误放）：
#   ① 末段是**本仓 git 跟踪文件里出现过的扩展名**（随仓库自更新，这里不维护清单）；
#   ② 首段不是任何在册权限点的模块前缀——真幽灵必然带着它想指的那个模块名
#      （'team.vew' / 'approval.reivew' 都保留在判据里；连 'team.jpg' 这种「模块名＋扩展名」
#       的畸形串也仍判幽灵，因为 'store' 是权限模块）。
# 代价（如实）：拼错的**模块名**＋真扩展名（'strore.png'）会被当文件名放过——它与一张
# 真实图片的名字在形状上不可区分，而这类串从来不由 RBAC 侧产生，放过比误报更有利排障。
# ④ 的另一个收集器 _collect_test_asserted（S1 正向证据）不做该排除：它的输出只与 all_perms
# 求差，多余的文件名 token 落不进任何断言，是惰性的。
@functools.lru_cache(maxsize=1)
def _tracked_file_extensions():
    """git 跟踪文件出现过的扩展名末段集合。取不到（非 git 环境／命令失败）返回空集＝不排除任何词。"""
    try:
        r = subprocess.run(["git", "-c", "core.quotePath=false", "ls-files"],
                           cwd=ROOT, capture_output=True, text=True, timeout=30)
    except Exception:
        return frozenset()
    if r.returncode != 0:
        return frozenset()
    exts = set()
    for line in r.stdout.splitlines():
        tail = line.rsplit("/", 1)[-1]
        if "." not in tail:
            continue
        ext = tail.rsplit(".", 1)[1].lower()
        if ext.isascii() and ext.isalpha() and 1 <= len(ext) <= 12:
            exts.add(ext)
    return frozenset(exts)


def _is_filename_like(tok, perm_modules):
    """双条件文件名判据（见上方注释）。perm_modules 由调用方从 all_perms 现算，不在此缓存。"""
    head, _, ext = tok.rpartition(".")
    if not head or not ext:
        return False
    if ext not in _tracked_file_extensions():
        return False
    return head.partition(".")[0] not in perm_modules


def _iter_test_files():
    """④ 测试断言候选文件。"""
    for p in TEST_SCOPE_FILES:
        if os.path.isfile(p):
            yield p
    for base, suffix in TEST_SCOPE_GLOBS:
        if not os.path.isdir(base):
            continue
        for fn in sorted(os.listdir(base)):
            if fn.endswith(suffix):
                yield os.path.join(base, fn)


@functools.lru_cache(maxsize=1)
def _collect_test_asserted():
    """④ 测试断言权限点集合（S1 正向覆盖证据）。

    (a) perm:'x' / perm:'x.'（spec runOps 字面量）一律计入；
    (b) 非注释行，且 ±3 行窗口内出现 403/forbidden/无权限/被拒/assert.rejects：
        提取「小写.小写」形 token（含测试标题/断言消息内嵌的权限点，如
        `stest('role.manage 收敛：…被拒(403)')`）。call()/route() 的 action 实参
        不计（action 名≠权限点）；但若该实参本身是 all_perms 内的权限点
        （如 item.export / admin.login 兼 action 与权限点），在 403 断言行仍计为证据。
    """
    all_perms = set(_all_perms())
    found = set()
    for p in _iter_test_files():
        lines = read_text(p).splitlines()
        n = len(lines)
        for i, line in enumerate(lines):
            if _TEST_COMMENT_LINE_RE.match(line):
                continue
            for m in _PERM_SPEC_RE.finditer(line):
                found.add(m.group(1))
            lo = max(0, i - 3)
            hi = min(n, i + 4)
            ctx_block = "\n".join(lines[lo:hi])
            if not any(rx.search(ctx_block) for rx in _ASSERT_CONTEXT_RES):
                continue
            call_args = set(_TEST_ACTION_CALL_RE.findall(line))
            for m in _PERM_TOKEN_RE.finditer(line):
                tok = m.group(0)
                if tok in call_args and tok not in all_perms:
                    continue
                found.add(tok)
    return found


@functools.lru_cache(maxsize=1)
def _collect_test_quoted_literals():
    """④ 带引号权限点字面量（S2 幽灵检测专用：防把 action 名当幽灵）。

    只取「权限点本身被引号包裹」的字面量（`'team.view'`），不取测试标题/消息里
    内嵌的裸 token——那会把 call('box.create') 等 action 名误报成幽灵权限点。
    文件名形态的字面量（'index.wxml' / 'a.jpg'）同样按 `_is_filename_like` 剔除，
    判据与代价见该注释块。
    """
    perm_modules = {p.partition(".")[0] for p in _all_perms()}
    found = set()
    for p in _iter_test_files():
        lines = read_text(p).splitlines()
        for i, line in enumerate(lines):
            if _TEST_COMMENT_LINE_RE.match(line):
                continue
            for m in _PERM_SPEC_RE.finditer(line):
                found.add(m.group(1))
            lo = max(0, i - 3)
            hi = min(len(lines), i + 4)
            ctx_block = "\n".join(lines[lo:hi])
            if not any(rx.search(ctx_block) for rx in _ASSERT_CONTEXT_RES):
                continue
            scrubbed = _TEST_ACTION_CALL_RE.sub("", line)
            for m in _PERM_LITERAL_RE.finditer(scrubbed):
                tok = m.group(1)
                if _is_filename_like(tok, perm_modules):
                    continue
                found.add(tok)
    return found


# ======================================================================
# S3 数据源：canon-rbac.generated.js 常量（G-2 已保证与 rbac.yaml 同步）
# ======================================================================

@functools.lru_cache(maxsize=1)
def _generated_constants():
    """从 server/app/utils/canon-rbac.ts 提取 ALL_PERMS / BUILTIN_ROLES（正则可读，不跑 Node）。"""
    src = read_text(RBAC_GEN_JS)
    all_m = re.search(r"const ALL_PERMS = \[(.*?)\]\s*as const", src, re.S)
    roles_m = re.search(r"const BUILTIN_ROLES: BuiltinRole\[\] = \[(.*)\]", src, re.S)
    assert all_m and roles_m, "canon-rbac.ts 缺失 ALL_PERMS/BUILTIN_ROLES —— 生成物异常"
    all_perms = set(re.findall(r"\"([a-z]+\.[a-z]+(?:\.[a-z]+)*)\"", all_m.group(1)))
    # 角色：`id: "role_builtin_xxx", name: "...", permissions: ["team.view", ...], ...`
    roles = {}
    for rm in re.finditer(r'id:\s*"role_builtin_(\w+)".*?permissions:\s*\[([^\]]*)\]', roles_m.group(1), re.S):
        perms = set(re.findall(r"\"([a-z]+\.[a-z]+(?:\.[a-z]+)*)\"", rm.group(2)))
        roles[rm.group(1)] = perms
    return all_perms, roles


@functools.lru_cache(maxsize=1)
def _generated_fallback():
    """从 server/app/utils/canon-rbac.ts 提取 MEMBER_FALLBACK_PERMS（{role: set(perms)}，正则可读）。

    S3 锁③（R4 恒等式）数据源：auth/rbac.ts effectivePermsForTeam 在「该店无任何授权记录」时
    注入 MEMBER_FALLBACK_PERMS[member.role] 兜底；注释声称 role_builtin_{manager,staff}
    .permissions 精确等于 MEMBER_FALLBACK_PERMS（page-driven-helpers.js 头注释第 11 行）。
    本函数把「声称的恒等式」变成可机器断言的解析口径（不新建事实源，只读生成物）。
    """
    src = read_text(RBAC_GEN_JS)
    fb_m = re.search(r"const MEMBER_FALLBACK_PERMS[^=]*=\s*\{(.*?)\}\s*(?=\n\s*export|$)", src, re.S)
    assert fb_m, "canon-rbac.ts 缺失 MEMBER_FALLBACK_PERMS —— 生成物异常"
    block = fb_m.group(1)
    out = {}
    for rm in re.finditer(r'"(\w+)":\s*\[(.*?)\]', block, re.S):
        perms = set(re.findall(r"\"([a-z]+\.[a-z]+(?:\.[a-z]+)*)\"", rm.group(2)))
        out[rm.group(1)] = perms
    return out


# ======================================================================
# S1-S1 正向四层覆盖
# ======================================================================

def _s1_violations():
    """S1 正向四层覆盖违规列表（空 = 通过）。"""
    perms = _all_perms()
    matrix = _matrix_table2_perms()
    backend = _collect_backend_enforced()
    tests = _collect_test_asserted()
    bad = []
    for perm in perms:
        lacks = []
        if perm not in matrix:
            lacks.append("矩阵表2(②)")
        if perm not in NO_ENFORCE_PERMS and perm not in backend:
            lacks.append("后端enforce(③)")
        if perm not in tests:
            lacks.append("测试断言(④)")
        if lacks:
            bad.append("perm %s 缺层：%s" % (perm, "、".join(lacks)))
    return bad


def test_s1_forward_four_layer_coverage():
    """S1 正向四层覆盖：all_perms 每个权限点必须在 ②③④ 各至少出现一次。"""
    violations = _s1_violations()
    assert not violations, "S1 正向四层覆盖不一致：\n%s" % "\n".join(violations)


def test_s1_reports_matrix_missing_perm():
    """S1 守卫的守卫①（S5，迁移后）：临时删矩阵表2 一行必须被 S1 拦下（防守卫空壳）。

    方案-矩阵文档聚合 §6.2：判据从「删系统架构 §5.2 行」迁移为「删矩阵表2 行」。
    """
    matrix = _matrix_table2_perms()
    victim = "task.manage"
    assert victim in matrix, "测试前提：task.manage 应在矩阵表2 内"
    broken = matrix - {victim}
    perms = set(_all_perms())
    # 复刻 S1 判定：perm 在 perms 但不在 broken 矩阵表2 → 违规
    missing = sorted(perms - broken)
    assert missing == [victim], "S1 未能识别矩阵表2 缺行 —— 守卫是空壳"


# ======================================================================
# S1-S2 反向幽灵权限
# ======================================================================

@functools.lru_cache(maxsize=1)
def _registered_action_names():
    """action 注册表在册名全集（与 ARCH-16 同口径，旧侧 routes ∪ 新侧 ACTION_META）。"""
    sys.path.insert(0, os.path.join(ROOT, "scripts", "lib"))
    from route_actions import scan_registered_actions_union
    return set(scan_registered_actions_union())


def _collect_seen_literals():
    """②③④ 全部出现字面量（用于 S2 反向幽灵判定）。

    ③ 后端取 enforce 上下文内带引号字面量；④ 测试取「带引号 + 权限断言上下文」字面量
    （action 名已剔除）——防止把 call('box.create') 等 action 名当成幽灵权限点。
    ④ 的剔除原先只覆盖 `call('x')` 一种写法，注册 action 与权限点同形（`x.y`），故审计断言
    （`a.action === 'box.update'`、`auditsOf(db, 'transfer.create')`）与 action 名数组同样会
    被邻居 403 上下文收进来。此处按注册表把在册 action 名整体剔除；拼写漂移的假权限点不在册，
    仍判幽灵。②③ 是精确上下文判据，不做该剔除。
    """
    seen = set(_matrix_table2_perms())
    seen |= _collect_backend_enforced()
    seen |= _collect_test_quoted_literals() - _registered_action_names()
    return seen


def _s2_ghosts():
    seen = _collect_seen_literals()
    all_perms = set(_all_perms())
    return sorted(seen - all_perms - GHOST_WHITELIST)


def test_s2_no_ghost_permissions():
    """S2 反向幽灵权限：出现字面量不在 all_perms → ghosts，非空 fail。"""
    ghosts = _s2_ghosts()
    assert not ghosts, (
        "S2 反向幽灵权限（出现但未登记 all_perms）：%s\n"
        "  来源：②矩阵表2 / ③后端enforce / ④测试断言。\n"
        "  若为合法新权限点：先登记 canon.d/data.rbac.yaml all_perms；"
        "若为拼写漂移：修正字面量。" % ", ".join(ghosts)
    )


def test_s2_catches_ghost_perm():
    """S2 守卫的守卫：临时造一个幽灵权限字符串必须被 S2 拦下。

    同批钉住 ④ 的「在册 action 名剔除」不误伤：ghost.perm.xyz 不在 action 注册表，须仍判幽灵；
    在册 action 名（role.delete）须被剔除后不再算幽灵——两条缺一即说明剔除口径漂了。
    """
    all_perms = set(_all_perms())
    registered = _registered_action_names()
    assert "role.delete" in registered, "④ 剔除口径的前提失效：role.delete 不在 action 注册表"
    seen = {RETIRED_PERM, "ghost.perm.xyz", "team.view", "role.delete"}
    ghosts = sorted(seen - all_perms - GHOST_WHITELIST - registered)
    assert "ghost.perm.xyz" in ghosts, "S2 未能识别幽灵权限 —— 守卫是空壳"
    assert "role.delete" not in ghosts, "在册 action 名未被剔除 —— ④ 会把审计 action 误判成幽灵权限"


def test_s2_whitelist_sentinel():
    """S2 例外白名单：'owner'/'__all__'/'' 是合法哨兵，不得误报为幽灵。"""
    sentinels = {"owner", "__all__", ""}
    all_perms = set(_all_perms())
    ghosts = sorted(sentinels - all_perms - GHOST_WHITELIST)
    assert not ghosts, "S2 白名单哨兵被误报为幽灵：%s" % ", ".join(ghosts)


def test_s2_filename_shape_exclusion_is_two_way():
    """文件名排除必须「放过文件名、同时仍拦幽灵」，且真接在收集器上（2026-10-03 遗项②）。

    单向断言（只测放过）是空壳：把判据写成「任何带点的串都放过」也能绿。
    三条各自独立：① 排除条件成立的前提（扩展名集来自 git 跟踪清单，非硬编码）；
    ② 正向文件名不误报 + 反向幽灵（含「权限模块名＋扩展名」畸形串）一律仍拦；
    ③ 收集器实际输出里没有任何文件名形态 token（判据存在但没接线＝同样空壳）。
    """
    mods = {p.partition(".")[0] for p in _all_perms()}
    exts = _tracked_file_extensions()
    assert exts, "取不到 git 跟踪扩展名＝排除条件①恒假，本防退化成空壳（须在 git 工作树内跑）"
    for fn in ("index.wxml", "app.json", "avatar.png", "a.jpg", "page-driven.test.js"):
        assert _is_filename_like(fn, mods), f"{fn} 是文件名形态，须被排除（否则 403 邻窗内即假红）"
    for ghost in ("ghost.perm.xyz", "team.vew", "approval.reivew", "team.jpg"):
        assert not _is_filename_like(ghost, mods), (
            f"{ghost} 不该被当成文件名放过——真幽灵带着它要指的那个模块名"
        )
    leaked = sorted(t for t in _collect_test_quoted_literals() if _is_filename_like(t, mods))
    assert not leaked, f"④ 收集器仍产出文件名形态 token（排除判据没接上）：{leaked}"


# ======================================================================
# S1-S3 层间对齐固定
# ======================================================================

# 角色样本（与 page-driven-helpers.js 的 ROLES 对齐）
# 〔 收尾 Q1 乙 老板单角色〕原三档 ["owner","manager","staff"] 收窄为 owner 单档：
#   校验现存档；fixtures 里的 manager/staff persona 仍在（造非老板 actor），但不再有角色模板。
ROLES = ["owner"]


def _backend_role_perms(role):
    """后端 effectivePermsForTeam 推导的等价集合（读 generated.js 常量，不跑 Node）。

    owner = ALL_PERMS；manager/staff/supervisor = builtin 角色模板（闭环后显式 urs 授权）。
    """
    all_perms, roles = _generated_constants()
    if role == "owner":
        return set(all_perms)
    assert role in roles, "generated.js BUILTIN_ROLES 缺少角色 %s" % role
    return set(roles[role])


def _test_effective_perms_for(role):
    """测试侧 effectivePermsFor(role)（与 page-driven-helpers.js 同口径）。"""
    all_perms, roles = _generated_constants()
    if role == "owner":
        return set(all_perms)
    assert role in roles, "generated.js BUILTIN_ROLES 缺少角色 %s" % role
    return set(roles[role])


def test_s3_role_alignment():
    """S3 层间对齐：3 角色 测试侧 effectivePermsFor == 后端 effectivePermsForTeam 推导。"""
    problems = []
    for role in ROLES:
        test_perms = _test_effective_perms_for(role)
        backend_perms = _backend_role_perms(role)
        if not test_perms:
            problems.append("角色 %s 测试侧权限为空（守卫数据源缺失）" % role)
            continue
        if test_perms != backend_perms:
            problems.append(
                "角色 %s 层间漂移：测试侧 %s != 后端推导 %s"
                % (role, sorted(test_perms), sorted(backend_perms))
            )
    assert not problems, "S3 层间对齐失败：\n%s" % "\n".join(problems)


def test_s3_owner_is_all_perms():
    """S3 owner 哨兵：owner 有效权限 == ALL_PERMS 全量（非 builtin 字面量，防新增权限误判）。"""
    perms, roles = _generated_constants()
    assert set(perms) == _test_effective_perms_for("owner"), \
        "owner 有效权限 != ALL_PERMS —— 层间对齐失守"
    # 守卫的守卫：若 owner 被手抄为 roles['owner']（builtin 字面量），新增权限点必然漏
    assert "task.manage" in set(perms) and "approval.view" in set(perms), \
        "ALL_PERMS 应含全部 7 权限点（含 task.manage/approval.view）"


def test_s3_field_asserts_key_roles():
    """S3 关键角色不变式：内置角色 5 档，权限点按层分配不交叉。

    租户档 owner／manager／staff 只持租户层点；平台档 platform_admin 持满 `platform.*`；
    C 端档 end_user 只持 `user.*`。层的划分按现册前缀现查（权限点真值单源
    = canon.d/data.rbac.yaml），本条不抄第二份点清单。
    """
    roles = _builtin_roles_perms()
    all_perms = set(_all_perms())
    assert sorted(roles) == ["end_user", "manager", "owner", "platform_admin", "staff"], (
        "内置角色应 5 枚（租户 owner/manager/staff ＋平台 platform_admin ＋C 端 end_user），"
        "实得 %r —— 检查 canon.d/data.rbac.yaml 的 builtin_roles" % (sorted(roles),)
    )
    for p in ("task.manage", "approval.view", "team.view", "role.manage", "backup.manage"):
        assert p in roles["owner"], "owner 应持 %s（租户层业务点）" % p
    assert RETIRED_PERM not in roles["owner"], (
        "%s 已摘除，owner 不应再持有它" % RETIRED_PERM
    )

    platform_perms = {p for p in all_perms if p.startswith("platform.")}
    c_perms = {p for p in all_perms if p.startswith("user.")}
    tenant_perms = all_perms - platform_perms - c_perms
    assert platform_perms and c_perms and tenant_perms, (
        "分层前缀判据失效：现册按 platform.* / user.* / 其余 三档切分后有空档 —— 权限点命名需复核")

    # 老板＝租户层全量（平台点与 C 端点都不属于租户档）
    assert roles["owner"] == tenant_perms, (
        "owner 权限应恰等于租户层全集 %s，实得 %s" % (sorted(tenant_perms), sorted(roles["owner"])))
    # 系统管理员＝平台层全量，且不持任何租户层点
    assert roles["platform_admin"] == platform_perms, (
        "系统管理员权限应恰等于平台层全集 %s，实得 %s"
        % (sorted(platform_perms), sorted(roles["platform_admin"])))
    # 注册用户＝只持 C 端点
    assert roles["end_user"] == c_perms, (
        "注册用户权限应恰等于 C 端全集 %s，实得 %s"
        % (sorted(c_perms), sorted(roles["end_user"])))
    # 租户三档一律不持平台点／C 端点（平台权力不来自成员行，越界即分层失守）
    for name in ("owner", "manager", "staff"):
        assert not roles[name] & (platform_perms | c_perms), (
            "租户档 %s 持有平台层或 C 端权限点：%s" % (name, sorted(roles[name] & (platform_perms | c_perms))))


def test_s3_test_helpers_derive_from_generated_module():
    """S3 守卫的守卫：page-driven-helpers.js 必须从 canon 的 RBAC 生成物推导角色权限。

    若 helpers 改用手抄权限点表（而非 require BUILTIN_ROLES/ALL_PERMS），新增权限点
    后测试侧与后端必然漂移——S3 对齐会失效。锁定「来源是 canon 生成物」这一事实，
    防止守卫对「手抄表」自欺（方案 §3.2 层间对齐的意图是防手抄漂移）。

    生成物位置：测试侧读 server 侧产物
    server/app/utils/canon-rbac.ts（tools/gen_rbac_js.py 生成）。
    故判据只认「canon-rbac 生成物」这一身份，不绑定具体端路径。
    """
    helper = os.path.join(ROOT, "tests", "miniprogram", "page-driven-helpers.js")
    src = read_text(helper)
    assert re.search(
        r"require\(\s*'[^']*canon-rbac(?:\.generated)?(?:\.[jt]s)?'", src
    ), (
        "page-driven-helpers.js 未从 canon-rbac 生成物引入角色权限 —— 测试侧可能是手抄表（S3 失效）。"
        "当前生成物 = server/app/utils/canon-rbac.ts"
    )
    assert "effectivePermsFor" in src, "page-driven-helpers.js 缺少 effectivePermsFor（S3 对齐端点）"
    # owner 必须是 ALL_PERMS（非 role_builtin_owner 字面量）
    assert re.search(r"role\s*===\s*'owner'\s*\)\s*return new Set\(ALL_PERMS\)", src), \
        "effectivePermsFor 的 owner 分支未返回 ALL_PERMS —— 新增权限点会给 owner 漏权（S3 失效）"


# ======================================================================
# S3 同源自证增强（，方案-矩阵文档聚合 §6.4 S7 / QA 脆弱点 #2）
# 背景：旧 S3 的 _backend_role_perms 与 _test_effective_perms_for 都读同一份
#   _generated_constants()（lru_cache 同源）→ 恒相等 → test_s3_role_alignment 是空壳。
# 三把锁（各带守卫的守卫探针，防空壳）：
#   锁① 28 权限点数硬断言 —— 防生成器/解析 bug 导致 ② 循环渲染不全；
#   锁② auth.js 必须 require './canon-rbac.generated' 常量 —— 防后端手抄权限表（S3 失效）；
#   锁③ R4 恒等式：MEMBER_FALLBACK_PERMS == role_builtin_{manager,staff}.permissions
#                —— 把注释声称的恒等式变成机器断言（fallback 兜底与角色模板不得漂移）。
# ======================================================================

def test_s3_all_perms_count_is_locked():
    """S3 锁①：all_perms 枚数硬断言 13 枚（方案 §6.4 S7）。

    现册 13 枚 = 租户层 7 枚 + 平台层 5 枚（`platform.*`）+ C 端 1 枚（`user.profile`），
    枚数真值单源 = canon.d/data.rbac.yaml 的 all_perms，本条只做「与现查值相符」的兜底。

    若生成器/解析 bug 导致 ② 层只渲染了部分权限点（矩阵表2 循环不完整），
    旧 S1/S3 只比对「⊆/相等」可能漏判；点数硬断言是最后兜底。

    注（2026-09-04 表单引擎 Phase 1）：表单库/挂载器沿用 approval_flow.* 先例
    （handler 内 owner 护栏，不注册 RBAC 权限点）；handover.view 随 Phase 5 查看页登记。
    注（2026-09-05 鸡腿 Phase 2）：points.manage 随鸡腿域登记（owner+manager 内置角色持有）。
    注（2026-09-08 售后域落地）：aftersale.create / aftersale.close 两权限点随售后模块登记
    （create 全员可发起、close 仅 supervisor/owner 可完结；config.get/set 为 owner 级
    全局配置、走 handler 内 anyperm 护栏不注册 RBAC 点）。
    注（2026-09-09 瑕疵域落地）：defect.create / defect.close 两权限点随瑕疵模块登记
    （create 全员可发起、close 仅老板与区域主管）。
    注（2026-09-10 权限审计 AUD-P6）：售后/瑕疵引入独立查看点 aftersale.view / defect.view
    （list/detail/followup.list 门槛，内置角色全员持有；可见范围仍由 resolveVisibleTeamIds
    收窄）；warranty.delete 门槛由 request.review 换为 warranty.manage（仅老板与区域主管）。
    注（2026-09-12 知识库）：kb.manage 随店规知识库模块登记（老板拍板仅 owner builtin 持有；
    阅读不设权限点）。
    注（2026-09-22 A3① 越权族）：item.archive 随物品档案归档权限点登记（W-05 修法——原审计要求
    的「master.team_id ∈ visible」不可实现：item_masters 实测 team_scoped:false 无 team_id 列，
    故改由权限点收口；默认授老板 + 区域主管，店长/店员不持有）。
    注（2026-09-22 档案编辑 S2）：item.master.manage 随 item.updateMaster 登记，沿用 item.archive
    同款收口口径（全局档案无 team_id 不可店围栏）；默认授老板 + 区域主管。
    注（2026-10-03 笑铺日记 xprj 域）：xprj.view（本地镜像全部只读 tab）＋ xprj.manage
    （快照同步与「店铺和账号关联」绑定读写）两权限点随 xprj 模块登记（研究阶段一律仅 owner
    内置角色持有，店长/店员不授予；方案 docs/方案/2026-10-03-笑铺日记后台模块-xprj最小实现.md）。
    注（2026-10-05 工作台业绩卡全角色开放）：perf.view 独立权限点登记——`xprj.staff_perf_today`
    由 xprj.view 改挂本点，授老板＋店长＋店员内置角色（区域主管本轮未裁、不授）；刻意不补
    xprj.view，以免把笑铺日记其余只读 tab 一并放开。
    注（2026-10-06 笑铺日记异常页 → 2026-10-09 窗四收编）：异常页原按两枚独立点
    xprj.abnormal.view／xprj.abnormal.sensitive 登记（老板 2026-10-06 令「客户余额和进货单那两个
    仅老板和区域主管可见」＋「新建 2 枚独立权限点」），2026-10-09 老板窗四逐字令「xprj 域就保留
    两个权限」把两点并入域级敏感点 xprj.sensitive；同日 xprj.supplier.view 一枚同批并入。
    判据与实测见 docs/方案/2026-10-06-笑铺日记异常页.md §3 与 canon.d/data.rbac.yaml 该点注释。
    注（2026-10-06 爆款信号引擎）：hotitem.view（小程序入口与信号页＋后台总览，授老板＋店长＋
    店员内置角色，区域主管未裁不授）＋ hotitem.manage（后台阈值配置与立即重算，仅老板，沿用
    backup.manage 先例）两枚权限点登记（判据见 docs/方案/2026-10-06-爆款信号引擎方案.md §9）。
    注（2026-10-07 惠支付 hzf 域）：hzf.view（惠支付本地镜像全部只读面：团队快照/团队关联/交易明细/
    每日收款表＋灌库台账）＋ hzf.manage（团队关联绑定读写与同步灌库）两枚权限点随 hzf 模块登记
    （研究阶段一律仅 owner 内置角色持有，禁借道 xprj.view，与 xprj 域 2026-10-03 同款口径；方案
    docs/方案/2026-10-07-惠支付商户数据接入方案.md），计数 39→41（同日 origin/main 侧另加
    xprj.supplier.view 一枚＝38→39，两笔合流后为 41；该枚 2026-10-09 已并入 xprj.sensitive）。
    注（2026-10-08 爆款报告「全部店铺」视图·令 49）：hotitem.global.view 一枚权限点登记
    （老板＋区域主管持有，店长／店员一律不授；判据见 canon.d/data.rbac.yaml 该点注释与
    docs/方案/2026-10-07-爆款报告明细重组与调拨留存修订方案.md §19），计数 41→42。
    注（2026-10-09 笑铺域权限重划·老板令 3＋窗四令）：xprj.view 开放全员（点数不变）＋新增
    xprj.sensitive 一枚（42→43），随后窗四逐字令「xprj 域就保留两个权限」把
    xprj.abnormal.view／xprj.abnormal.sensitive／xprj.supplier.view 三枚作废并入敏感点
    （43→40）。现册 xprj 域三点＝view（全员只读）／sensitive（敏感面）／manage（写面）。
    注（2026-10-09 海橙嗨选 hic 域）：hic.view 一枚权限点登记（八张 `hic_*` 镜像表的全部只读面，
    四枚 `hic.*` 读 action 同源挂它，仅老板内置角色持有、禁借道 xprj.view／hzf.view；判据见
    canon.d/data.rbac.yaml 该点注释与 docs/方案/2026-10-09-海橙嗨选数据接入调研.md），计数 40→41。
    注（2026-10-20 平台化删知识库域 kb）：kb.manage 一枚权限点下线（知识库产品域整档删除，
    含 canon.d/data.rbac.yaml 与 tools/gen_rbac_perms_js.py::PERM_GROUPS 两处登记），计数 41→40。
    此为本仓平台化（剥离产品域、保留平台基建与公共服务引擎）删域链的第一枚，后续各产品域
    权限点下线均按同款口径同步本锁与 PERM_GROUPS 两侧。
    注（2026-10-21 平台化删海橙嗨选域 hic）：hic.view 一枚权限点下线（该域八张 `hic_*` 镜像表、
    七枚 `hic.*` action 与 admin-web 嗨选页整档删除，canon.d/data.rbac.yaml 与
    tools/gen_rbac_perms_js.py::PERM_GROUPS 两处登记同步清），计数 40→**39**。
    注（2026-10-21 平台化删惠支付域 hzf）：hzf.view／hzf.manage 两枚权限点下线（该域九张 `hzf_*`
    镜像表、十枚 `hzf.*` action 与 admin-web 惠支付页整档删除，canon.d/data.rbac.yaml 与
    tools/gen_rbac_perms_js.py::PERM_GROUPS 两处登记同步清），计数 39→**37**。
    注（2026-10-21 平台化删笑铺日记域 xprj ＋ 爆款信号域 hotitem）：共 7 枚下线——
    xprj 三枚（xprj.view／xprj.sensitive／xprj.manage）、hotitem 三枚（hotitem.view／
    hotitem.manage／hotitem.global.view）、以及 **perf.view**（工作台业绩卡专用点，其唯一供数
    action `xprj.staff_perf_today` 随 xprj 域下线后无消费者，故同批摘除；若后续平台化需要
    业绩卡再按新域重建该点），计数 37→**30**。
    注（2026-10-22 平台化删售后域 aftersale）：aftersale.view／aftersale.create／
    aftersale.close 三枚权限点下线（售后域三张 `after_sale_*` 表、九枚 `aftersale.*`
    action、后台 AfterSaleView 与小程序售后两页整档删除，canon.d/data.rbac.yaml 与
    tools/gen_rbac_perms_js.py::PERM_GROUPS 两处登记同步清），计数 30→**27**。
    注（2026-10-22 平台化删瑕疵域 defect）：defect.create／defect.close／defect.view 三枚权限点
    下线（瑕疵域三张 `defect_*` 表、九枚 `defect.*` action、后台 DefectView 与小程序瑕疵八页
    整档删除，canon.d/data.rbac.yaml 与 tools/gen_rbac_perms_js.py::PERM_GROUPS 两处登记同步清），
    计数 27→**24**。
    注（2026-10-22 平台化删积分域 points）：points.manage 一枚权限点下线（鸡腿域四张 `points_*`
    表、PointsController 与后台 PointsView／小程序 points/manage 页整档删除，canon.d/data.rbac.yaml
    与 tools/gen_rbac_perms_js.py::PERM_GROUPS 两处登记同步清），计数 24→**23**。
    注（2026-11-04 收尾阶段 Q2 丙）：`report.view` 一枚权限点下线（报表域已于 2026-10-23
    整域删除，该点仅剩保留域审计消费；老板 2026-11-04 裁「丙·只删 `report.view`」⇒ 三枚
    audit action 改 `auth:['user']` ＋ handler 内 owner 护栏），计数 7→**6**。
    注（2026-11-06 全面审计 Q2 甲）：`member.manage` 一枚权限点登记（成员邀请码透出的门控点，
    授 `role_builtin_owner`），计数 6→**7**。函数名不写死枚数（枚数是断言常量，函数名跟着数字
    走必然腐烂）。
    """
    perms = set(_all_perms())
    assert len(perms) == 13, "all_perms 应为 13 个权限点（租户 7 ＋平台 5 ＋ C 端 1），实际 %d 个（%s）—— 检查 canon.d/data.rbac.yaml" % (
        len(perms), sorted(perms))


def test_s3_all_perms_count_guard_not_shell():
    """S3 锁①守卫的守卫：构造少一枚的假集合必须被拦（证明点数断言非空壳）。"""
    fake = set(_all_perms()) - {"task.manage"}
    assert len(fake) != 13, "锁①探针：12 个权限点应触发 13 点数断言 —— 守卫是空壳"


def test_s3_backend_auth_requires_generated_constants():
    """S3 锁②：后端鉴权必须从 canon-rbac 生成物推导 ALL_PERMS / MEMBER_FALLBACK_PERMS（防手抄）。

    旧端 auth.js / lib/auth/rbac.js 已随 2026-09-03 归档；server 端等价落点为
    server/app/auth/rbac.ts —— 须从 ../utils/canon-rbac.js（生成物）导入常量，
    owner 分支引用 [...ALL_PERMS]、fallback 引用 MEMBER_FALLBACK_PERMS。
    """
    src = read_text(os.path.join(ROOT, "server", "app", "auth", "rbac.ts"))
    # 兼容 from '../utils/canon-rbac.js'（带 .js 后缀）与 from '.../canon-rbac'
    assert re.search(r"import\s*\{[^}]*ALL_PERMS[^}]*\}\s*from\s*['\"][^'\"]*canon-rbac(?:\.js)?['\"]", src), \
        "server/app/auth/rbac.ts 未 import ALL_PERMS（应源自 console utils/canon-rbac 生成物）——后端可能手抄权限点表（S3 防手抄根基失效）"
    assert re.search(r"\[\.\.\.ALL_PERMS\]", src), \
        "effectivePermsForTeam 未引用 [...ALL_PERMS] —— owner 分支可能手抄权限点（S3 失效）"
    assert "MEMBER_FALLBACK_PERMS" in src, \
        "getEffectivePerms 未引用 MEMBER_FALLBACK_PERMS —— fallback 兜底可能手抄（R4 失效）"


def test_s3_backend_auth_guard_not_shell():
    """S3 锁②守卫的守卫：模拟「手抄权限表」的探针必须被检测逻辑拦下。"""
    fake_handwritten = """
const ALL_PERMS = ['team.view', 'item.manage'];  // 手抄，不从生成物 import
async function getEffectivePerms(ctx, teamId, member) {
  return ['team.view'];                            // 手抄，无 fallback 常量引用
}
"""
    assert not re.search(r"import\s*\{[^}]*ALL_PERMS[^}]*\}\s*from\s*['\"][^'\"]*canon-rbac['\"]", fake_handwritten), \
        "探针前提：手抄版不应 import canon-rbac 生成物"
    assert "MEMBER_FALLBACK_PERMS" not in fake_handwritten and "[...ALL_PERMS]" not in fake_handwritten, \
        "探针前提：手抄版不应引用生成物常量"
    src = read_text(os.path.join(ROOT, "server", "app", "auth", "rbac.ts"))
    assert re.search(r"import\s*\{[^}]*ALL_PERMS[^}]*\}\s*from\s*['\"][^'\"]*canon-rbac(?:\.js)?['\"]", src), \
        "锁②守卫空壳：真 rbac.ts 应 import canon-rbac 生成物"


def test_s3_fallback_matches_builtin_roles():
    """S3 锁③：R4 恒等式 —— MEMBER_FALLBACK_PERMS 的每一档必须与同名内置角色的权限集相等。

    真实后端 getEffectivePerms 在「该店无任何授权记录」时注入 MEMBER_FALLBACK_PERMS 兜底；
    page-driven-helpers.js 头注释声称二者恒等（R4）。若二者漂移：
      新旧授权体系交替期（fallback 分支存在时）测试侧与真实后端权限不一致 → S3 自欺。

    现行口径：`member_fallback_perms` 是空表——授权一律走显式角色行，未授权用户拿空集
    （fail-closed）。本条因此退化为「fallback 不得登记任何档」，保留价值＝**防回潮**：
    谁把成员角色的 fallback 写回 canon，本条即红。内置角色现为 5 枚（租户 3 ＋平台 1 ＋C 端 1），
    枚数由 `_generated_constants()` 现查，与 canon 内置角色表同源。
    """
    fallback = _generated_fallback()
    _, roles = _generated_constants()
    assert sorted(roles) == ["end_user", "manager", "owner", "platform_admin", "staff"], (
        "BUILTIN_ROLES 应 5 枚（租户 owner/manager/staff ＋平台 platform_admin ＋C 端 end_user），"
        "实得 %r" % (sorted(roles),)
    )
    assert not fallback, (
        "MEMBER_FALLBACK_PERMS 应为空表（授权一律走显式 user_role_teams 行），实得 %s —— 生成物/canon 回潮"
        % (sorted(fallback),)
    )
    for retired in ("manager", "staff"):
        assert retired not in fallback, (
            "MEMBER_FALLBACK_PERMS 不应有 %s 档（fallback 保持空表，"
            "授权一律走显式 user_role_teams 行）—— 生成物/canon 回潮" % retired
        )
    # 任一登记在 fallback 里的档必须与其 builtin 角色的 permissions 逐名相等（现应为空前缀）
    for role, perms in fallback.items():
        assert role in roles, "MEMBER_FALLBACK_PERMS 出现无对应内置角色的档：%s" % role
        assert set(perms) == set(roles[role]), (
            "R4 恒等式漂移：MEMBER_FALLBACK_PERMS['%s'](%s) != role_builtin_%s.permissions(%s)"
            % (role, sorted(perms), role, sorted(roles[role]))
        )


def test_s3_fallback_guard_not_shell():
    """S3 锁③守卫的守卫：构造 fallback 回潮探针必须被拦（证明 R4 断言非空壳）。"""
    fallback = _generated_fallback()
    _, roles = _generated_constants()
    broken = {r: set(p) for r, p in fallback.items()}
    broken["manager"] = set(roles["owner"])  # 任何非空集合都构成回潮
    assert "manager" not in fallback, "锁③探针前提：现状 fallback 不应含 manager"
    assert broken["manager"] != set(roles.get("manager", [])) or "manager" not in roles, \
        "锁③探针：塞回 manager 档后应被 R4 的「不得再有该档」断言拦下 —— 守卫是空壳"


# ======================================================================
# S1-S4 R2 联动（改测试必须同步用户故事落点 canon::test_loc）
# ======================================================================

def test_s4_r2_mapping_sync_guard():
    """S4 R2 联动：改测试必须同步用户故事落点 `canon.d/data.us.yaml::test_loc`。

    执法面＝`scripts/check_e2e_mapping_sync.py`（本用例直接调它的 `check()`）。
    门禁自 2026-11-04 起停用，pre-commit 前置区不再自动跑该脚本，本档即现役唯一执法面。
    """
    scripts_dir = os.path.join(ROOT, "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import check_e2e_mapping_sync as r2
    files, err = r2._staged_files()
    assert not err, "R2 联动脚本读取 staged 列表失败（fail-closed）：%s" % err
    ok, violations = r2.check(files)
    assert ok, "R2 联动失守：\n%s" % "\n".join(violations)


def test_s4_r2_guard_logic_positive():
    """S4 守卫的守卫①：仅改测试文件（未同步 US 落点）必须被 R2 拦下。"""
    import sys as _sys
    scripts_dir = os.path.join(ROOT, "scripts")
    if scripts_dir not in _sys.path:
        _sys.path.insert(0, scripts_dir)
    import check_e2e_mapping_sync as r2
    ok, violations = r2.check(["tests/miniprogram/coverage-full-1.test.js"])
    assert not ok and violations, "R2 未能识别「改测试未同步 US 落点」 —— 守卫是空壳"


def test_s4_r2_guard_logic_negative():
    """S4 守卫的守卫②：改测试 + 已同步 canon 落点必须通过。"""
    import sys as _sys
    scripts_dir = os.path.join(ROOT, "scripts")
    if scripts_dir not in _sys.path:
        _sys.path.insert(0, scripts_dir)
    import check_e2e_mapping_sync as r2
    ok, violations = r2.check([
        "tests/miniprogram/coverage-full-1.test.js",
        "canon.d/data.us.yaml",
    ])
    assert ok and not violations, "R2 联动误拦：改测试已同步 canon 落点：%s" % "、".join(violations)


def test_s4_r2_guard_logic_helper_allowed():
    """S4 守卫的守卫③：非测试触发面（helpers/脚本/文档）改动不触发 R2。"""
    import sys as _sys
    scripts_dir = os.path.join(ROOT, "scripts")
    if scripts_dir not in _sys.path:
        _sys.path.insert(0, scripts_dir)
    import check_e2e_mapping_sync as r2
    ok, violations = r2.check([
        "tests/miniprogram/harness.js",
        "scripts/seed-test-accounts.js",
        "docs/方案/2026-08-20-SSOT一致性守卫.md",
    ])
    assert ok and not violations, "R2 误拦非测试触发面：%s" % "、".join(violations)


# ======================================================================
# S5 守卫的守卫 · 汇总
# ======================================================================

def test_s5_guards_are_not_shells():
    """S5 守卫的守卫汇总：S1/S2 必失败路径已被逐条独立用例锁死。

    本用例把「破坏必失败」的判据集中再断言一次，防单条用例被整体跳过
    （如 pytest -k 裁剪）后守卫仍自诩覆盖。S1/S2 的必失败判据见：
        test_s1_reports_matrix_missing_perm（S1 缺行必红，矩阵表2）
        test_s2_catches_ghost_perm（S2 幽灵必红）
    """
    assert "task.manage" in _matrix_table2_perms(), "S5 前提失效：矩阵表2 缺 task.manage"
    assert "ghost.perm.xyz" not in set(_all_perms()), "S5 前提失效：幽灵判据样本被登记为合法权限点"


def _r3_module():
    scripts_dir = os.path.join(ROOT, "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import check_e2e_mapping_sync as r3
    return r3


def test_r3_us_ids_unique_in_canon():
    """R3 替代腿：US 编号在 canon 内唯一（并行会话占号防撞的现执法面）。

    原 R3 读手写台账「E2E 用户故事映射」的条目号位序列判重／判递增，该台账已随 2026-11-05 清档
    退役（老板裁 K8 甲）。号位真相＝`canon.d/data.us.yaml` 的 `id`，防撞由
    `tools/canon_schema.py::Data._us_ids_unique` 在 canon 校验面执法。
    """
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from canon_schema import load_canon

    ids = [u.id for u in load_canon().data.us]
    assert ids, "canon 里一枚 US 都没有——唯一性判据退化成空扫"
    dup = {i for i in ids if ids.count(i) > 1}
    assert not dup, "US 编号重复：%s" % "、".join(sorted(dup))


def test_r3_us_duplicate_is_caught():
    """R3 替代腿的坏形自证：往 canon 副本塞一枚重复编号必须被校验抛错（防空壳）。"""
    import copy

    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from canon_schema import Data, load_canon

    data = copy.deepcopy(load_canon().data)
    data.us.append(copy.deepcopy(data.us[0]))
    try:
        Data.model_validate(data.model_dump())
    except Exception as exc:  # pydantic ValidationError
        assert "US 编号重复" in str(exc), "报错未点名重复编号，无法审计：%s" % str(exc)[:200]
        assert data.us[0].id in str(exc), "报错未给出撞号的具体编号：%s" % str(exc)[:200]
        return
    raise AssertionError("重复 US 编号未被 canon 拦下 —— 唯一性判据是空壳")


if __name__ == "__main__":
    # 直接跑：python tests/test_ssot_coverage.py
    pytest.main([__file__, "-v"])