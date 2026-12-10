# -*- coding: utf-8 -*-
"""L1 测试库命名规范守卫（server/tests/*.spec.ts 禁止硬编码测试库/连接字面量）。
+ 临时测试文件禁入库守卫（2026-09-16 并入，见文末 §临时文件）。
+ 共享基线表禁无谓词全表 delete 守卫（2026-09-30 并入 L62，见文末 §全表 delete）。
+ 测试基座加固守卫（2026-09-30 并入 L62，见文末 §基座加固）：模板锁 / 端口声明口径 /
  孤儿库身份判活 / 登记身份三件套 / canon 模式对账 / 并发探测 / 收口自证 八条静态判据。

背景（方案 docs/方案/2026-09-02-测试数据库现状与隔离方案.md §3.1）：
Japa 的 26 个 spec 曾共享硬编码库名 `japa_test` + 固定端口 3333。多会话并发时互相踩库
（`DROP DATABASE` 抽掉对方正在使用的库 → 全量假红），端口也有 TOCTOU 竞态。

L1 唯一化落地后：
  · bootstrap.ts 在最前面生成 `test_japa_<8位hex>` 并注入 `process.env.DB_DATABASE`；
  · PORT 改 helpers.getFreePort() 动态取；
  · 13 个 spec 的 `MYSQL_CFG` 统一改 `helpers.getTestDbConfig()`（fail-fast，env 缺即 throw）。

本守卫**禁止回潮**：扫 server/tests/*.spec.ts + server/tests/bootstrap.ts，
出现以下硬编码即 fail-closed：
  · `japa_test`（库名——应动态生成 `test_japa_<rand>`）
  · `dev123456`（MySQL 密码——应从 env 读）
  · `|| 'app'` / `|| "app"`（DB_USER 缺省）
  · `|| 3306`（DB_PORT 缺省）
  · `|| '127.0.0.1'` / `|| "127.0.0.1"`（DB_HOST 缺省）
  · `|| 'root'`（DB_USER 另一常见缺省）

扫描面 = server/tests/**/*.ts（排除 helpers.ts 自身——它定义了 generateTestDbName /
getTestDbConfig，允许提及库名前缀和密码作为注释/文档）。

豁免语法（全守卫族统一，见 tests/test_no_silent_catch.py 的 `catch-allow`）：
命中行加 `// test-db-allow: <理由>` 即放行本行，无理由的裸标记不算豁免。
"""
import os
import re
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS_DIR = os.path.join(ROOT, "server", "tests")

# 豁免文件：helpers.ts 定义 getTestDbConfig，允许在注释里提及硬编码值
EXEMPT_FILES = {"helpers.ts"}

# 被禁模式（编译一次，性能）
_FORBIDDEN_PATTERNS = [
    # (name, regex, note)
    ("hardcoded db name 'japa_test'",
     re.compile(r"\bjapa_test\b"),
     "测试库名应动态生成 test_japa_<rand>，勿硬编码 japa_test"),
    ("hardcoded db password 'dev123456'",
     re.compile(r"dev123456"),
     "MySQL 密码应从 env 读，勿硬编码 dev123456"),
    ("hardcoded DB_USER fallback 'app'",
     re.compile(r"\|\|\s*['\"]app['\"]"),
     "DB_USER 缺省应去掉（fail-fast），勿写 || 'app'"),
    ("hardcoded DB_USER fallback 'root'",
     re.compile(r"\|\|\s*['\"]root['\"]"),
     "DB_USER 缺省应去掉（fail-fast），勿写 || 'root'"),
    ("hardcoded DB_PORT fallback 3306",
     re.compile(r"\|\|\s*3306\b"),
     "DB_PORT 缺省应去掉（fail-fast），勿写 || 3306"),
    ("hardcoded DB_HOST fallback '127.0.0.1'",
     re.compile(r"\|\|\s*['\"]127\.0\.0\.1['\"]"),
     "DB_HOST 缺省应去掉（fail-fast），勿写 || '127.0.0.1'"),
]


def _iter_scan_files():
    """遍历 server/tests/**/*.ts（排除 EXEMPT_FILES）。"""
    for dp, _dirs, fns in os.walk(TESTS_DIR):
        for fn in fns:
            if not fn.endswith(".ts"):
                continue
            if fn in EXEMPT_FILES:
                continue
            yield os.path.join(dp, fn), fn


def _strip_comments(src):
    """剥离 TypeScript 单行 // 和多行 /* */ 注释，保留行号。"""
    out_lines = []
    for line in src.splitlines():
        # 简单的单行注释剥离（不处理字符串内 // 的极端情况，够用）
        stripped = re.sub(r"//.*$", "", line)
        out_lines.append(stripped)
    text = "\n".join(out_lines)
    # 多行注释块替换为等长空白（保留行号）
    def _multiline_repl(m):
        return "\n" * m.group(0).count("\n")
    text = re.sub(r"/\*.*?\*/", _multiline_repl, text, flags=re.S)
    return text


# 行内豁免标记（守卫族统一语法）：`// test-db-allow: <理由>`。
# **必须带理由**——裸标记不豁免，否则「加个注释」就成了无声放行（同 catch-allow 口径）。
_ALLOW_RE = re.compile(r"//\s*test-db-allow\b\s*:?\s*(.*)$")


def _is_allowed(raw_line):
    """该行是否写了带理由的 `// test-db-allow: 理由` 豁免。"""
    m = _ALLOW_RE.search(raw_line)
    if not m:
        return False
    # 冒号可能被 `\s*:?` 吃掉，也可能残留在 group(1) 头部（`test-db-allow:` 后紧跟空格时）
    return bool(m.group(1).strip().lstrip(":").strip())


def _scan_violations():
    """返回违规清单：[(relpath, lineno, pattern_name, snippet)]。"""
    out = []
    for fp, fn in _iter_scan_files():
        with open(fp, encoding="utf-8") as fh:
            raw = fh.read()
        clean = _strip_comments(raw)
        raw_lines = raw.splitlines()
        clean_lines = clean.splitlines()
        for i, line in enumerate(clean_lines, start=1):
            raw_line = raw_lines[i - 1] if i - 1 < len(raw_lines) else ""
            if _is_allowed(raw_line):
                continue
            for name, pat, note in _FORBIDDEN_PATTERNS:
                if pat.search(line):
                    snippet = raw_line.strip() or line.strip()
                    out.append((fn, i, name, snippet))
    return out


def test_test_db_naming_convention():
    """L1 守卫：server/tests/*.spec.ts 禁止硬编码测试库/连接字面量。"""
    violations = _scan_violations()
    assert not violations, (
        "L1 测试库命名规范失守：server/tests/ 出现硬编码测试库/连接字面量（应走 helpers.getTestDbConfig()）：\n%s\n"
        "修复：import { getTestDbConfig } from './helpers'; const MYSQL_CFG = getTestDbConfig();\n"
        "若确属开发配置或注释例外，可在该行加 `// test-db-allow` 并附理由。"
        % "\n".join("  %s:%d [%s] %s" % v for v in violations)
    )


# ======================================================================
# 守卫的守卫（防空壳）
# ======================================================================

def test_guard_catches_bare_japa_test(tmp_path):
    """守卫的守卫①：喂含硬编码 `japa_test` 的样本文件必须被拦下。"""
    d = tmp_path / "server" / "tests"
    d.mkdir(parents=True)
    (d / "probe.spec.ts").write_text(
        "const MYSQL_CFG = { database: process.env.DB_DATABASE || 'japa_test' };\n",
        encoding="utf-8",
    )
    # 直接在 tmp_path 上扫
    out = []
    scan_root = str(tmp_path / "server" / "tests")
    for fn in os.listdir(scan_root):
        if not fn.endswith(".ts"):
            continue
        fp = os.path.join(scan_root, fn)
        raw = open(fp, encoding="utf-8").read()
        clean = _strip_comments(raw)
        for i, line in enumerate(clean.splitlines(), 1):
            for name, pat, note in _FORBIDDEN_PATTERNS:
                if pat.search(line):
                    out.append((fn, i, name, raw.splitlines()[i - 1].strip()))
    assert any(v[2].startswith("hardcoded db name") for v in out), \
        "守卫未能识别裸 japa_test —— 守卫是空壳"


def test_guard_catches_db_user_fallback(tmp_path):
    """守卫的守卫②：喂含 `|| 'app'` 的样本必须被拦下。"""
    d = tmp_path / "server" / "tests"
    d.mkdir(parents=True)
    (d / "probe.spec.ts").write_text(
        "const cfg = { user: process.env.DB_USER || 'app' };\n",
        encoding="utf-8",
    )
    scan_root = str(tmp_path / "server" / "tests")
    out = []
    for fn in os.listdir(scan_root):
        if not fn.endswith(".ts"):
            continue
        fp = os.path.join(scan_root, fn)
        raw = open(fp, encoding="utf-8").read()
        clean = _strip_comments(raw)
        for i, line in enumerate(clean.splitlines(), 1):
            for name, pat, note in _FORBIDDEN_PATTERNS:
                if pat.search(line):
                    out.append((fn, i, name))
    assert any("DB_USER" in v[2] for v in out), \
        "守卫未能识别 DB_USER fallback 'app' —— 守卫失效"


def test_guard_allows_getTestDbConfig(tmp_path):
    """守卫的守卫③：正确写法 `const MYSQL_CFG = getTestDbConfig()` 不得被误报。"""
    d = tmp_path / "server" / "tests"
    d.mkdir(parents=True)
    (d / "probe.spec.ts").write_text(
        "import { getTestDbConfig } from './helpers';\n"
        "const MYSQL_CFG = getTestDbConfig();\n",
        encoding="utf-8",
    )
    scan_root = str(tmp_path / "server" / "tests")
    out = []
    for fn in os.listdir(scan_root):
        if not fn.endswith(".ts"):
            continue
        fp = os.path.join(scan_root, fn)
        raw = open(fp, encoding="utf-8").read()
        clean = _strip_comments(raw)
        for i, line in enumerate(clean.splitlines(), 1):
            for name, pat, note in _FORBIDDEN_PATTERNS:
                if pat.search(line):
                    out.append((fn, i, name))
    assert not out, "正确写法 getTestDbConfig() 被误报：%s" % (out,)


# ======================================================================
# §临时文件：一次性诊断/临时跑器不得入库（并入）
#
# 背景：`server/tests/tmp_diag.spec.ts`（头注自认「不进 git；跑完全量后删除」）与
# `server/tests/_run_leave_tmp.ts`（「临时单跑器，跑完即删」）**双双已入库**，
# 且 `run_japa.ts:44` 的 glob `tests/**/*.spec.ts` 会把 `tmp_diag` 当普通用例收集
# —— 每次全量 Japa 都跑一个 `/* noop */` 空用例，稀释信号；两者还都不在
# `test.config.json` 的 `japa.files` 清单内（= 登记外的游离文件；清单规模由
# `tests/test_sync_test_config.py::TestRealRepoRegistry` 与磁盘对账，禁在此写死条数）。
#
# 口径：server/tests/ 下**两个目录级**排除后，文件名不得：
#   · 以 `tmp_` / `_tmp` 前缀，或
#   · 以 `_tmp` / `.tmp` 结尾，或
#   · 含 `_tmp.` 中缀（如 `foo_tmp.spec.ts`）。
# 一次性脚本改为放 `scripts/tmp/`（铁律 3.3：临时产物进 scripts/tmp/）。
# ======================================================================

_TMP_NAME_PATTERNS = [
    ("tmp_ 前缀", re.compile(r"^tmp_")),
    ("_tmp 前缀", re.compile(r"^_tmp")),
    ("_tmp/.tmp 结尾", re.compile(r"[_.]tmp$|_tmp(?=\.)")),
    ("_tmp 中缀", re.compile(r"_tmp\.")),
]


def _iter_all_test_dir_files():
    """server/tests/ 下所有文件（不限 .ts，含 .mts/.js）——临时文件不挑扩展名。"""
    for dp, _dirs, fns in os.walk(TESTS_DIR):
        for fn in fns:
            yield os.path.join(dp, fn), fn


def _scan_tmp_named_files():
    """返回违规清单：[(relpath, 命中的模式名)]。"""
    out = []
    for fp, fn in _iter_all_test_dir_files():
        stem = fn.rsplit(".", 1)[0] if "." in fn else fn
        for label, pat in _TMP_NAME_PATTERNS:
            if pat.search(stem) or pat.search(fn):
                out.append((os.path.relpath(fp, ROOT), label))
                break
    return out


def test_no_tmp_named_test_files_in_server_tests():
    """server/tests/ 不得入库 tmp_/_tmp 命名的一次性测试文件（防空用例混入全量）。"""
    violations = _scan_tmp_named_files()
    assert not violations, (
        "server/tests/ 出现一次性/临时命名的测试文件（会被 run_japa glob 当正式用例收集）：\n%s\n"
        "处置：① 已无用的 → `git rm`；② 仍需保留的一次性脚本 → 移入 scripts/tmp/（铁律 3.3）。"
        % "\n".join("  %s（命中 %s）" % v for v in violations)
    )


# ---- 守卫的守卫（防空壳）----

def test_tmp_guard_catches_tmp_prefix(tmp_path):
    """守卫的守卫④：喂 `tmp_probe.spec.ts` 必须被识别。"""
    for name in ("tmp_probe.spec.ts", "_run_x_tmp.ts", "foo_tmp.spec.ts"):
        stem = name.rsplit(".", 1)[0]
        hit = any(pat.search(stem) or pat.search(name) for _l, pat in _TMP_NAME_PATTERNS)
        assert hit, "守卫未识别 %s —— 命名规则失效" % name


def test_tmp_guard_allows_normal_names(tmp_path):
    """守卫的守卫⑤：正常 spec 名不得误报（防守卫过严阻断合法新增）。"""
    for name in ("points.spec.ts", "task_complete_mount_guard.spec.ts",
                 "defect.spec.ts", "helpers.ts", "bootstrap.ts",
                 "ignitor-boot.ts", "factory_helper.ts"):
        stem = name.rsplit(".", 1)[0]
        hit = any(pat.search(stem) or pat.search(name) for _l, pat in _TMP_NAME_PATTERNS)
        assert not hit, "合法文件名 %s 被误报" % name


# ======================================================================
# §全表 delete：共享基线表禁无谓词清空（并入，待办 L62）
#
# 背景：测试库由 app_template 克隆而来（bootstrap 的 cloneFromTemplate），
#   form_schemas / form_schema_versions / form_mounts 三张表**带种子基线行**
#   `Model.query().delete()`（无 where）= 整表清空，Japa 全量在同一进程按文件名序
#   顺序执行，故排在它之后、读种子行的 spec 全部中招——症状是「单文件跑绿、全量跑红」
#   且红点随文件序漂移（同型先例见 server/tests/form_mount_seed.ts 头注：400「表单未配置」）。
#   既有兜底 `shared_baseline.restoreFormBaseline()` 依赖 bootstrap 捕获的快照，而那次捕获
#   包在 try/catch 里只 warn——快照缺失时 restore 静默变 no-op，全表删就成了不可逆破坏。
#
# 口径：对这三张表 + form_submissions，禁 `Model.query().delete()` 无谓词清空。
#   正确姿势二选一（都是既有 helper，不新增设施）：
#     · 只测某槽位 → `borrowSlotMounts(slot)`（快照→清空→teardown 原 id 归还）；
#     · 自建数据   → 记下自建行 id，teardown `whereIn('id', 自建 ids).delete()` 精确回收。
#   **不在禁项**：模板库实测 0 行、无基线可连坐，清全表只清到自己。
# ======================================================================

_SHARED_BASELINE_MODELS = ("FormSchemas", "FormSchemaVersions", "FormMounts", "FormSubmissions")

# `.query()` 与 `.delete()` 之间不得出现任何谓词（允许换行与空白）。
_FULL_DELETE_RE = re.compile(
    r"\b(?:%s)\s*\.\s*query\(\s*\)\s*\.\s*delete\(\s*\)" % "|".join(_SHARED_BASELINE_MODELS)
)


def _scan_full_table_deletes():
    """返回违规清单：[(relpath, lineno, snippet)]（多行链式写法按链首行报）。"""
    out = []
    for fp, fn in _iter_scan_files():
        with open(fp, encoding="utf-8") as fh:
            raw_lines = fh.read().splitlines()
        clean = _strip_comments("\n".join(raw_lines))
        for m in _FULL_DELETE_RE.finditer(clean):
            lineno = clean.count("\n", 0, m.start()) + 1
            raw = raw_lines[lineno - 1] if lineno - 1 < len(raw_lines) else m.group(0)
            if _is_allowed(raw):
                continue
            out.append((os.path.relpath(fp, ROOT), lineno, raw.strip()))
    return out


def test_no_full_table_delete_on_shared_baseline_form_tables():
    """L62 守卫：server/tests/ 不得对带种子基线行的 form_* 表做无谓词全表 delete。"""
    violations = _scan_full_table_deletes()
    assert not violations, (
        "server/tests/ 出现对共享基线表的无谓词全表清空（会连坐排在后面的 spec，"
        "且 restoreFormBaseline 快照捕获失败时不可逆）：\n%s\n"
        "修复：① 只测某槽位 → borrowSlotMounts(slot) 快照-归还（form_mount_seed.ts）；"
        "② 自建数据 → 记下自建行 id，teardown whereIn('id', ids).delete() 精确回收"
        "（approval_form_mount.spec.ts 口径）；"
        "③ 确属有意全清 → 该行加 `// test-db-allow: <理由>`。"
        % "\n".join("  %s:%d %s" % v for v in violations)
    )


# ---- 守卫的守卫（§全表 delete）----

def test_allow_marker_requires_reason():
    """豁免语法自查：带理由才放行，裸标记与空理由一律不放行。"""
    assert _is_allowed("await FormMounts.query().delete() // test-db-allow: 本 spec 独占该表")
    assert not _is_allowed("await FormMounts.query().delete() // test-db-allow"), "裸标记不应算豁免"
    assert not _is_allowed("await FormMounts.query().delete() // test-db-allow:   "), "空理由不应算豁免"


def test_full_delete_guard_catches_and_allows():
    """守卫的守卫⑥：无谓词清空必须抓到；带谓词/带豁免/非基线表不得误报。"""
    samples = {
        "await FormMounts.query().delete()": True,
        "await\n      FormSchemas\n        .query()\n        .delete()": True,  # 多行链式
        "await FormMounts.query().where('slot', slot).delete()": False,
        "await FormSubmissions.query().whereIn('schema_id', ids).delete()": False,
        "await Notifications.query().delete()": False,  # 基线 0 行，不在禁项
        "// FormMounts.query().delete() 的历史说明注释": False,
    }
    for src, should_hit in samples.items():
        stripped = _strip_comments(src)
        hit = bool(_FULL_DELETE_RE.search(stripped))
        assert hit == should_hit, "「%s」期望命中=%s，实际=%s" % (src.replace("\n", "\\n"), should_hit, hit)


# ======================================================================
# §基座加固：测试基座八类失效形态的静态守卫（并入，待办 L62）
#
# 扫描面（两个「载体」＝自己建库/清孤儿/克隆模板/收口回填的入口）：
#   · server/tests/bootstrap.ts            （Japa：spawn server + 注册表 + 模板克隆 + finalize）
#   · scripts/run-miniprogram-tests.sh     （node --test 小程序轨：同体系的注册/克隆/收口）
# 判据共用 server/tests/helpers.ts 的一套设施（进程快照 + 身份复核 + 模板锁 + canon 对账 +
# 并发探测）；本确保护住的是「载体确实接了这套设施、且没退回到旧的危险写法」，
# 而不是重复实现一遍运行期检查——跑期行为仍由主会话串行跑 DB 套件取证。
#
# 八条静态判据（每条都可被样本文件反证，见文末守卫的守卫）：
#   ① 模板锁：buildTemplateSchema/cloneFromTemplate 调用必须落在
#      `// template-lock:begin` … `// template-lock:end` 之间（app_template 是全机单库，
#      重建＝无锁 DROP+CREATE → 并发侧克隆到半成品）。
#   ② 端口声明口径：出现「消除 TOCTOU / TOCTOU-free」这类夸大措辞即 fail（getFreePort 到
#      真实 bind 之间的窗口只能靠 EADDRINUSE 有界重试兜，不能声称已消除）；同时载体必须
#      真的带 EADDRINUSE 重试。
#   ③ 孤儿判活：孤儿 DROP 窗口（SHOW DATABASES → 该窗口内首个 DROP DATABASE）必须按
#      classifyRegistration 复核、且只删 'DEAD'（只信 process.kill(pid,0)＝pid 复用会删掉
#      别人正在用的库）。
#   ④ 登记身份：INSERT INTO test_runs 的列清单必须含 proc_sig / host_id / worktree
#      （身份要在登记时写下，事后无从复核）。
#   ⑤ canon 对账：载体必须调 verifySchemaAgainstCanon 并同时接住源库缺表/缺列与模板库
#      缺表/缺列/残留表（只看 hash 指纹会漏掉活源库的表清单漂移）。
#   ⑥⑧ 并发探测：载体必须 detectConcurrentSuites + formatConcurrencyBanner，探测自身
#      异常走「并发探测未完成」的旁路（不得因探针失败阻断本轮），拦下必须由
#      SUITE_ISOLATION_STRICT 显式开关控制（默认警告继续）。
#   ⑦ 收口自证：退出码非零而用例聚合无红点时，必须留下 EXIT-CODE-MISMATCH 记号（否则闸门
#      只显示「未通过」而屏上找不到红点）。
#   ⑧ 会话开关：载体不得 SET FOREIGN_KEY_CHECKS（池化连接下 SESSION 变量不跟着语句走，
#      关了就泄漏给后续 spec，等于把引用完整性整块关掉）。
# ======================================================================

_HARDENING_CARRIERS = (
    ("bootstrap.ts", os.path.join(TESTS_DIR, "bootstrap.ts")),
    ("run-miniprogram-tests.sh", os.path.join(ROOT, "scripts", "run-miniprogram-tests.sh")),
)

_LOCK_BEGIN = "// template-lock:begin"
_LOCK_END = "// template-lock:end"
_TEMPLATE_CALL_RE = re.compile(r"\b(?:buildTemplateSchema|cloneFromTemplate)\s*\(")

# ②：夸端口保证的措辞（「窗口无法靠探测消除」这类如实描述不在禁项）
_OVERCLAIM_RE = re.compile(r"TOCTOU\s*-?\s*free|消除\s*TOCTOU|TOCTOU\s*(?:竞态|窗口)?\s*已消除|无\s*TOCTOU\s*(?:竞态|窗口)")
# ③：把「pid 存活」当判生死的老写法（`process.kill(pid, 0); alive = true`）
_PID_ONLY_IDIOM_RE = re.compile(r"process\.kill\([^()]*,\s*0\)\s*;?\s*[\w.]+\s*=\s*true")
# ④：注册表写入语句（表名既可写字面量 test_runs，也可走 `${_REG_TABLE}` 模板变量）
_INSERT_RUNS_RE = re.compile(
    r"INSERT\s+INTO\s+[\s\S]{0,60}?(?:test_runs|_REG_TABLE)[\s\S]{0,60}?\(([\s\S]{0,240}?)\)", re.I
)
_IDENTITY_COLUMNS = ("proc_sig", "host_id", "worktree")
# ⑤：canon 对账必须接住的三类缺口 + 两个库的缺表缺列
_CANON_TOKENS = (
    "verifySchemaAgainstCanon", "sourceMissingTables", "sourceMissingColumns",
    "templateMissingTables", "templateMissingColumns", "templateExtraTables",
)
# ⑥⑧：并发探测的三件套（横幅文案也是判据的一部分：探针自身失败不得阻断本轮）
_CONCURRENCY_TOKENS = ("detectConcurrentSuites", "formatConcurrencyBanner", "并发探测未完成")
_STRICT_GATE_RE = re.compile(r"SUITE_ISOLATION_STRICT['\"]?\s*===?\s*['\"]1['\"]")
# ⑦：收口自证记号
_MISMATCH_TOKEN = "EXIT-CODE-MISMATCH"
# ⑧：会话级开关
_FK_TOGGLE_RE = re.compile(r"SET\s+FOREIGN_KEY_CHECKS\s*=", re.I)


def _lineno(text, pos):
    return text.count("\n", 0, pos) + 1


def _lock_windows(text):
    """[(start, end)]：每对 template-lock 标记的字符区间（end 缺失则不成窗）。"""
    out = []
    pos = 0
    while True:
        b = text.find(_LOCK_BEGIN, pos)
        if b < 0:
            break
        e = text.find(_LOCK_END, b + len(_LOCK_BEGIN))
        if e < 0:
            break
        out.append((b, e))
        pos = e + len(_LOCK_END)
    return out


def _violations_lock(name, text):
    out = []
    if "withTemplateLock" not in text:
        out.append((name, "①模板锁", "未见 withTemplateLock —— app_template 是全机单库、重建＝DROP+CREATE，"
                                      "并发会话同时重建会互相克隆到半成品"))
    if _LOCK_BEGIN not in text or _LOCK_END not in text:
        out.append((name, "①模板锁", "缺 `%s` / `%s` 临界区标记" % (_LOCK_BEGIN, _LOCK_END)))
        return out
    windows = _lock_windows(text)
    if not windows:
        out.append((name, "①模板锁", "template-lock 标记不成对（begin 之后没有 end）"))
        return out
    for m in _TEMPLATE_CALL_RE.finditer(text):
        if not any(s <= m.start() < e for s, e in windows):
            out.append((name, "①模板锁", "第 %d 行 %s 在模板锁临界区之外调用"
                        % (_lineno(text, m.start()), m.group(0).strip())))
    return out


def _violations_port_claim(name, text):
    out = []
    for m in _OVERCLAIM_RE.finditer(text):
        out.append((name, "②端口声明", "第 %d 行「%s」夸大了端口保证：getFreePort 到真实 bind 之间的"
                      "窗口无法靠探测消除，只能 allocate-then-verify + EADDRINUSE 有界重试"
                      % (_lineno(text, m.start()), m.group(0))))
    if name == "bootstrap.ts" and "EADDRINUSE" not in text:
        out.append((name, "②端口声明", "缺 EADDRINUSE 有界重试（端口候选在真实 bind 处被撞时必须换号重试）"))
    return out


def _orphan_window(text):
    """孤儿清理窗口：首个 SHOW DATABASES 到该窗口内首个 DROP DATABASE 之间的文本。"""
    head = re.search(r"SHOW DATABASES", text)
    if not head:
        return None
    drop = text.find("DROP DATABASE", head.end())
    if drop < 0:
        return None
    return text[head.start():drop]


def _violations_orphan(name, text):
    out = []
    for m in _PID_ONLY_IDIOM_RE.finditer(text):
        out.append((name, "③孤儿判活",
                    "第 %d 行以「pid 存活」单独判生死（pid 会复用，据此判死正是被删掉别人库的那条路）"
                    % _lineno(text, m.start())))
    w = _orphan_window(text)
    if w is None:
        out.append((name, "③孤儿判活", "找不到孤儿清理窗口（SHOW DATABASES → DROP DATABASE），判据无法静态核验"))
        return out
    if "classifyRegistration" not in w:
        out.append((name, "③孤儿判活", "孤儿 DROP 窗口未按身份复核（缺 classifyRegistration）"))
    if "'DEAD'" not in w and '"DEAD"' not in w:
        out.append((name, "③孤儿判活", "孤儿 DROP 窗口没有 'DEAD' 判据门（fail-closed：证不死的库一律保留）"))
    return out


def _violations_identity(name, text):
    ms = list(_INSERT_RUNS_RE.finditer(text))
    if not ms:
        return [(name, "④登记身份", "找不到 INSERT INTO test_runs 语句（登记入口丢失）")]
    out = []
    for m in ms:
        for col in _IDENTITY_COLUMNS:
            if col not in m.group(1):
                out.append((name, "④登记身份", "第 %d 行 test_runs 的列清单缺 %s（身份必须登记时写入）"
                            % (_lineno(text, m.start()), col)))
    return out


def _violations_canon(name, text):
    return [(name, "⑤canon 对账", "缺 %s（模板克隆前必须与 canon/源库对账，缺项要大声点名）" % tok)
            for tok in _CANON_TOKENS if tok not in text]


def _violations_concurrency(name, text):
    out = [(name, "⑥⑧并发探测", "缺 %s" % tok) for tok in _CONCURRENCY_TOKENS if tok not in text]
    if not _STRICT_GATE_RE.search(text):
        out.append((name, "⑥⑧并发探测", "缺 SUITE_ISOLATION_STRICT 开关（默认必须警告并继续，只有显式开关才拦）"))
    return out


def _violations_finalize(name, text):
    if _MISMATCH_TOKEN in text:
        return []
    return [(name, "⑦收口自证", "缺 %s 记号：退出码非零却无可见红点时必须留下正面记号，"
             "否则闸门只显示「未通过」而屏上找不出失败用例" % _MISMATCH_TOKEN)]


def _violations_fk_toggle(name, text):
    out = []
    for m in _FK_TOGGLE_RE.finditer(text):
        out.append((name, "⑧会话开关", "第 %d 行改 FOREIGN_KEY_CHECKS：载体走的是池化连接，"
                    "SESSION 变量不跟着语句走，关了就可能泄漏给后续用例（引用完整性整块失效）"
                    % _lineno(text, m.start())))
    return out


_HARDENING_RULES = (
    _violations_lock,
    _violations_port_claim,
    _violations_orphan,
    _violations_identity,
    _violations_canon,
    _violations_concurrency,
    _violations_finalize,
    _violations_fk_toggle,
)


def _hardening_violations(name, text):
    """对单个载体文本跑八条判据，返回 [(载体, 判据, 说明)]。"""
    out = []
    for rule in _HARDENING_RULES:
        out.extend(rule(name, text))
    return out


def _scan_hardening():
    out = []
    for name, fp in _HARDENING_CARRIERS:
        if not os.path.isfile(fp):
            out.append((name, "载体", "文件缺失：%s" % os.path.relpath(fp, ROOT)))
            continue
        with open(fp, encoding="utf-8") as fh:
            out.extend(_hardening_violations(name, fh.read()))
    return out


def test_test_base_hardening_guards():
    """L62 守卫：测试基座载体必须接住八类失效形态（详见 §基座加固 段首说明）。"""
    violations = _scan_hardening()
    assert not violations, (
        "测试基座加固失守（server/tests/bootstrap.ts / scripts/run-miniprogram-tests.sh）：\n%s\n"
        "判据设施在 server/tests/helpers.ts：snapshotProcesses / classifyRegistration / "
        "withTemplateLock / verifySchemaAgainstCanon / detectConcurrentSuites / formatConcurrencyBanner。"
        % "\n".join("  [%s] %s：%s" % v for v in violations)
    )


# ---- 守卫的守卫（§基座加固）----

# 一份「全部合格」的载体样本：先证明守卫不空转（样本零违规），再逐条破坏验证能抓出。
_GOOD_SAMPLE = "\n".join([
    "const PORT = await getFreePort() // 候选号到真实 bind 之间仍可被抢，撞号靠下面的重试换号",
    "if (/EADDRINUSE|address already in use/i.test(tail)) { retryWithNewPort() }",
    "await c.query(\"INSERT INTO test_run_registry.test_runs (pid, suite, db_name, proc_sig, host_id, worktree) VALUES (?,?,?,?,?,?)\")",
    "const [rows] = await c.query(\"SHOW DATABASES LIKE 'test\\\\_%'\")",
    "const verdict = classifyRegistration(pid, sig, snap, selfPid)",
    "if (verdict === 'DEAD') toDrop.push(db)",
    "await c.query('DROP DATABASE IF EXISTS `' + db + '`')",
    "const audit = await verifySchemaAgainstCanon(conn)",
    "use(audit.sourceMissingTables, audit.sourceMissingColumns, audit.templateMissingTables,",
    "    audit.templateMissingColumns, audit.templateExtraTables)",
    "const rep = await detectConcurrentSuites(c, { selfPid: pid})",
    "console.warn(formatConcurrencyBanner(rep))",
    "} catch { console.warn('并发探测未完成') }",
    "if (process.env.SUITE_ISOLATION_STRICT === '1') throw new Error('strict')",
    "errors = '[JAPA-EXIT-CODE-MISMATCH]'",
    "// template-lock:begin —— 临界区起点",
    "await withTemplateLock(async () => { await buildTemplateSchema(force); return await cloneFromTemplate(DB, {}) })",
    "// template-lock:end —— 临界区终点",
])


def test_hardening_guard_good_sample_has_no_violation():
    """守卫的守卫⑦：合格样本必须零违规（否则规则写严了会误伤新增）。"""
    assert _hardening_violations("bootstrap.ts", _GOOD_SAMPLE) == []


def test_hardening_guard_catches_each_regression():
    """守卫的守卫⑧：逐条破坏合格样本，八条判据各自必须抓出对应失守。"""
    mutations = [
        ("删掉模板锁标记", lambda s: s.replace("// template-lock:begin —— 临界区起点", ""), "①模板锁"),
        ("模板克隆挪出临界区", lambda s: s.replace(
            "// template-lock:begin —— 临界区起点\nawait withTemplateLock(async () => { await buildTemplateSchema(force); return await cloneFromTemplate(DB, {}) })\n// template-lock:end —— 临界区终点",
            "await buildTemplateSchema(force)\nawait cloneFromTemplate(DB, {})"), "①模板锁"),
        ("夸大端口保证", lambda s: s + "\n// getFreePort 已消除 TOCTOU 竞态（TOCTOU-free）\n", "②端口声明"),
        ("退回 pid 存活判生死", lambda s: s.replace(
            "const verdict = classifyRegistration(pid, sig, snap, selfPid)",
            "let alive = false; try { process.kill(pid, 0); alive = true } catch {}\nif (alive) skip()"), "③孤儿判活"),
        ("登记不写身份列", lambda s: s.replace(
            "(pid, suite, db_name, proc_sig, host_id, worktree)", "(pid, suite, db_name)"), "④登记身份"),
        ("不做 canon 对账", lambda s: s.replace("const audit = await verifySchemaAgainstCanon(conn)", "const audit = null"), "⑤canon 对账"),
        ("并发探测整块删掉", lambda s: s.replace(
            "const rep = await detectConcurrentSuites(c, { selfPid: pid})\nconsole.warn(formatConcurrencyBanner(rep))", ""), "⑥⑧并发探测"),
        ("并发探测改成硬阻断", lambda s: s.replace("process.env.SUITE_ISOLATION_STRICT === '1'", "true"), "⑥⑧并发探测"),
        ("收口不留不一致记号", lambda s: s.replace("errors = '[JAPA-EXIT-CODE-MISMATCH]'", "errors = null"), "⑦收口自证"),
        ("载体关外键检查", lambda s: s + "\nawait db.rawQuery('SET FOREIGN_KEY_CHECKS = 0')\n", "⑧会话开关"),
    ]
    for label, mutate, expect_rule in mutations:
        text = mutate(_GOOD_SAMPLE)
        kinds = {v[1] for v in _hardening_violations("bootstrap.ts", text)}
        assert expect_rule in kinds, "破坏「%s」未被 %s 判据抓出（实际抓到的判据=%s）" % (label, expect_rule, sorted(kinds))


def test_hardening_identity_rule_covers_both_insert_forms():
    """守卫的守卫⑩：④ 判据认得下划线两种写法（字面量表名 / `${_REG_TABLE}` 模板变量）。"""
    good = [
        'INSERT INTO test_run_registry.test_runs (pid, suite, proc_sig, host_id, worktree) VALUES (?,?,?,?)',
        "INSERT INTO `${_REG_DB}`.`${_REG_TABLE}` (pid, suite, proc_sig, host_id, worktree) VALUES (?,?,?,?,?)",
    ]
    for src in good:
        assert _violations_identity("bootstrap.ts", src) == [], src
    bad = "INSERT INTO `${_REG_DB}`.`${_REG_TABLE}` (pid, suite, db_name) VALUES (?,?,?)"
    assert {v[1] for v in _violations_identity("bootstrap.ts", bad)} == {"④登记身份"}


def test_hardening_carriers_registered():
    """守卫的守卫⑨：载体清单非空且两个入口都在（防清单被清空导致守卫空跑）。"""
    names = [n for n, _ in _HARDENING_CARRIERS]
    assert "bootstrap.ts" in names and "run-miniprogram-tests.sh" in names, names
    for _n, fp in _HARDENING_CARRIERS:
        assert os.path.isfile(fp), "载体文件不存在：%s" % fp


# ======================================================================
# ⑩ canon 对账面的「按份可见性」：canon.d 下每一份 collections 声明都必须进三方对账
#
#   判据要防的形态（实证）＝helpers.readCanonTableColumns 只读主份
#   （canon.d/data.yaml 用 !include_merge 合成同一命名空间）。后果链：
#     → STRUCT_HASH 同样不含增量迁移 → buildTemplateSchema 判「已是最新」跳过 rebuild
#     → 每个测试库静默缺表，红点长得像代码回归。
#   所以判据不是「主份在不在清单里」，而是「**任何**一份新增的 collections 按份会不会漏」：
#   发现面必须是 readdir 现扫 + 正则过滤，禁写死文件名/禁只写死两份。
# ======================================================================

_CANON_DIR = os.path.join(ROOT, "canon.d")
_HELPERS_TS = os.path.join(TESTS_DIR, "helpers.ts")


def _collections_shards(canon_dir=None):
    """canon.d 里所有声明 collections 的按份（权威成员口径，独立于 TS 写法）。"""
    d = canon_dir or _CANON_DIR
    return sorted(
        f for f in os.listdir(d)
        if f.startswith("data.") and ".collections.yaml" in f
    )


def _canon_shard_blind_spots(text, shards=None):
    """返回 helpers.ts 在「canon 按份发现面」上的缺口；空＝对账面对每份都看得见。"""
    shards = _collections_shards() if shards is None else shards
    out = []
    if "readdirSync" not in text:
        out.append("canon 集合按份不是 readdir 现扫（写死文件名/写死两份＝新增域拆分必被静默漏掉）")
        return out
    m = re.search(r"filter\(\(f\) => /(.*?)/\.test\(f\)", text)
    if not m:
        out.append("readdir 之后未见正则过滤，无法确认按份发现面")
        return out
    pattern = m.group(1)
    rx = re.compile(pattern)
    invisible = [f for f in shards if not rx.match(f)]
    if invisible:
        out.append("按份发现正则 %s 匹配不到 %s（这份的表/列不进 canon↔源库↔模板库对账）" % (pattern, invisible))
    if re.search(r"canonFile\s*=\s*path\.join\([^)\n]*data\.collections\.yaml", text):
        out.append("readCanonTableColumns 的默认参数又退回单份硬编码（对账面会重新失明）")
    return out


def test_canon_audit_sees_every_collections_shard():
    """现查：helpers.ts 的 canon 按份发现面覆盖 canon.d 里全部 collections 声明份。

    【2026-10-21 平台化沿革】原断言写死「主份 ＋ `data.xprj.collections.yaml` 都在」
    （当时 xprj 域独立成档，用来证明「按份发现」不是空跑）。xprj 域整域下线、该档随之删除，
    现役 canon.d 只剩主份一份 ⇒ 此处改为「主份必须在，且现扫集合非空」；
    **多份场景的非空跑由 `test_canon_shard_judge_catches_each_blind_form` 的三份合成样本兜住**
    （该样本不依赖真实域，新增域拆分时判据照旧生效）。
    """
    with open(_HELPERS_TS, encoding="utf-8") as f:
        text = f.read()
    shards = _collections_shards()
    assert shards, "canon.d 下扫不到任何 collections 声明份（按份发现面已失明）"
    assert "data.collections.yaml" in shards, shards
    assert _canon_shard_blind_spots(text, shards) == []


def test_canon_shard_judge_catches_each_blind_form():
    """守卫的守卫：三种复盲形态逐条注入必红（好样本之外不得空跑）。"""
    # 【 平台化】样本里的第二/三份改用中性域代号（`data.alpha/beta`），
    shards = ["data.collections.yaml", "data.alpha.collections.yaml", "data.beta.collections.yaml"]
    forms = [
        ("写死单份", "const files = [path.join(repoRoot(), 'canon.d', 'data.collections.yaml')]"),
        ("readdir 但正则窄到漏第三份",
         "readdirSync(canonDir)\n    .filter((f) => /^data(\\.collections)?\\.yaml$/.test(f))"),
        ("默认参数退回单份",
         "readdirSync(canonDir)\n    .filter((f) => /^data[\\w.]*collections\\.yaml$/.test(f))\n"
         "export function readCanonTableColumns(canonFile = path.join(root, 'data.collections.yaml')) {}"),
    ]
    for label, src in forms:
        got = _canon_shard_blind_spots(src, shards)
        assert got, "破坏「%s」未被按份可见性判据抓出" % label

    good = ("readdirSync(canonDir)\n    .filter((f) => /^data[\\w.]*collections\\.yaml$/.test(f))")
    assert _canon_shard_blind_spots(good, shards) == []


def test_carrier_banners_do_not_claim_single_shard():
    """两个入口的「源库落后」横幅禁再宣称 canon 只有主份（文案即判据口径，错一次就误导一次排障）。"""
    _STALE = "唯一来源 canon.d/data.collections.yaml"
    for name, fp in _HARDENING_CARRIERS:
        with open(fp, encoding="utf-8") as f:
            assert _STALE not in f.read(), "%s 仍把 canon 说成单份来源" % name


# ======================================================================
# §清库面：桥 truncateAll 的三条判据（第十批，效率审计 §十九）
#
# 载体：server/tests/bridge/adonis-bridge.mts 的 truncateAll()（每次 resetDb 都走它，
#       小程序轨 2172 条用例每条至少付一次）。
# 立据实测（page-driven-member.test.js 单档 56 轮清库逐轮剖析）：旧口径每轮对 121 枚业务表
#   各发一条 `ALTER TABLE ... AUTO_INCREMENT = 1`，其中 **98.9%（6704/6776）打在计数器本就是 1
#   的表上＝纯空转**；ALTER 段 188ms 占单轮清库 208ms 的 90%，清库段占该文件墙钟 25%。
#   省掉空转后 46.6s → 36.5s，故本批改成「只对抬起来的计数器发 ALTER」。
#
# 三条判据锁住这次换形的三个反向退化面：
#   ⑨ 自增面必须**活读**——MySQL 8.0 的 information_schema.TABLES.AUTO_INCREMENT 受
#      `information_schema_stats_expiry`（缺省 86400s）缓存，拿缓存值决定跳不跳＝把
#      「本用例刚写过的表」误判成已归 1 而跳过 ALTER＝偷偷改掉 id 复位语义。
#      故「按自增值筛待复位表」的写法必须与 `..._stats_expiry = 0` 同时出现，且用完复原 DEFAULT。
#   ⑩ 清面不减——DELETE 腿必须遍历「按 KEEP_TABLES 过滤出的全量目标表」；
#      「顺手也只删写过的表」是把正确性换成墙钟，红。
#   ⑪ 空转不回潮——ALTER 腿不得遍历那同一枚全量集合（否则回到 98.9% 空转的老账）。
# 判据按集合名比对、不按语句次序（形态无关），语句换序/改名都不误报。
# ======================================================================

_BRIDGE_MTS = os.path.join(ROOT, "server", "tests", "bridge", "adonis-bridge.mts")

_TRUNCATE_HEAD_RE = re.compile(r"export async function truncateAll\s*\([^)]*\)\s*(?::[^{]+)?\{")
# 全量目标表的绑定语句认两种形态：①就地声明 `const targets = 源.filter(... KEEP_TABLES.has ...)`；
# ②先声明后赋值（事务回调里要往外带结果时的 `let targets` + `targets = 源.filter(...)`）。
# 只认①会把②这种合法写法误报成「清面不减」，属形态判据过窄；放宽仅限**写法形态**，
# 判据本体不变：仍然必须是 `.filter(... KEEP_TABLES.has ...)` 带出的集合，才算「全量目标表」。
_KEEP_FILTER_RE = re.compile(
    r"(?:\b(?:const|let|var)\s+)?(?<![.\w$])(\w+)\s*=(?!=)[^;\n]*"
    r"\.filter\(\s*\(?\s*[\w,]*\s*\)?\s*=>[^;\n]*KEEP_TABLES\.has"
)
_FOR_OF_RE = re.compile(r"for\s*\(\s*(?:const|let|var)\s+\w+\s+of\s+(\w+)\s*\)\s*\{")
_EXPIRY_OFF_RE = re.compile(r"information_schema_stats_expiry\s*=\s*0")
_EXPIRY_RETEAM_RE = re.compile(r"information_schema_stats_expiry\s*=\s*(?:DEFAULT|1\b)")


def _js_block_body(text, open_brace_idx):
    """从 `{` 处按花括号配平取块体。返回 (块体, 闭括号位)。

    模板串插值 `${…}` 与代码块 `{…}` 走同一套配平：`${` 记一层、其 `}` 恰好消一层，
    故遇到 `$` 直接跳过、让紧随的 `{` 按普通开括号计数即可。
    （早期写法把 `${` 先入栈再立刻出栈＝净 0，却仍要消耗后面的 `}`，
    于是每个插值多消一层、块体在第一个 ``${r.t}`` 处就被截断——实测会把
    `finally` 里的 `information_schema_stats_expiry = DEFAULT` 判成「没复原」的假红。）
    """
    depth = 0
    i = open_brace_idx
    while i < len(text):
        c = text[i]
        if c == "$" and i + 1 < len(text) and text[i + 1] == "{":
            i += 1
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[open_brace_idx + 1:i], i
        i += 1
    return text[open_brace_idx + 1:], len(text)


def _truncate_all_body(text):
    m = _TRUNCATE_HEAD_RE.search(text)
    if not m:
        return None
    body, _ = _js_block_body(text, m.end() - 1)
    return body


def _loops_by_statement(body):
    """{语句关键词: [被遍历的集合名]}——每个 for-of 头按其块体内的语句归类。"""
    out = {"DELETE": [], "ALTER": []}
    for m in _FOR_OF_RE.finditer(body):
        blk, _end = _js_block_body(body, m.end() - 1)
        coll = m.group(1)
        if re.search(r"\bDELETE\s+FROM\b", blk):
            out["DELETE"].append(coll)
        if re.search(r"\bALTER\s+TABLE\b", blk):
            out["ALTER"].append(coll)
    return out


def _strip_js_comments(text):
    """抹掉 `//` 行注释与 `/* */` 块注释（字符串/模板串内的斜杠不动，反斜杠转义照跳）。

    必要性：§清库面 的判据是**语句面**的（有没有真的下发那句 SET），而本桥的 truncateAll
    头部写了十几行取证注释，注释里逐字出现 `SET SESSION information_schema_stats_expiry = 0`。
    不剥注释则「把那一句删掉」这种退化会在注释里被搜到 → ⑨ 判据假绿（fail-open）。
    """
    out = []
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            j = text.find("\n", i)
            i = n if j < 0 else j
            continue
        if c == "/" and nxt == "*":
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2
            out.append("\n")  # 保持行号口径（本模块有 _lineno 类判据按换行计数）
            continue
        if c in ("'", '"', "`"):
            quote = c
            j = i + 1
            while j < n:
                if text[j] == "\\":
                    j += 2
                    continue
                if text[j] == quote:
                    break
                j += 1
            out.append(text[i:min(j + 1, n)])
            i = j + 1
            continue
        out.append(c)
        i += 1
    return "".join(out)


def _violations_clear_face(name, text):
    body = _truncate_all_body(text)
    if body is None:
        return [(name, "§清库面", "找不到 `export async function truncateAll` —— 载体换形，判据须同步改写")]
    body = _strip_js_comments(body)
    out = []
    km = _KEEP_FILTER_RE.search(body)
    if not km:
        out.append((name, "⑩清面不减", "未见「`.filter(... KEEP_TABLES.has ...)`」的全量目标表定义"))
        return out
    full = km.group(1)
    loops = _loops_by_statement(body)
    if full not in loops["DELETE"]:
        out.append((name, "⑩清面不减",
                    "DELETE 腿没有遍历全量目标表 `%s`（实际遍历 %s）——清库面被裁掉了" % (full, loops["DELETE"] or "无")))
    if full in loops["ALTER"]:
        out.append((name, "⑪空转不回潮",
                    "ALTER 腿又在遍历全量目标表 `%s`——回到每轮 121 条、实测 98.9%% 空转的老账" % full))
    if loops["ALTER"]:
        # 只在「确实按值筛过待复位表」时要求活读，避免对无条件形态误报
        has_ai_filter = bool(re.search(r"\.ai\b[^;\n]*(?:!==\s*null[^;\n]*)?>\s*1", body)) or bool(
            re.search(r"(?:ai|AUTO_INCREMENT)[^;\n]*>\s*1", body)
        )
        if has_ai_filter and not _EXPIRY_OFF_RE.search(body):
            out.append((name, "⑨自增面活读",
                        "按 AUTO_INCREMENT 值筛待复位表，却没在同一连接里 `SET SESSION "
                        "information_schema_stats_expiry = 0`——读的是最长 86400s 的缓存值，会误跳刚写过的表"))
        elif has_ai_filter and not _EXPIRY_RETEAM_RE.search(body):
            out.append((name, "⑨自增面活读",
                        "活读后会话态开关没复原（缺 `information_schema_stats_expiry = DEFAULT`）——"
                        "池化连接下会把缓存关闭泄漏给后续用例"))
    return out


def test_bridge_truncate_all_clear_face_contract():
    """§清库面守卫：桥的 truncateAll 须「清面全覆盖 + 只对抬起的计数器发 ALTER + 自增面活读」。"""
    with open(_BRIDGE_MTS, encoding="utf-8") as f:
        violations = _violations_clear_face("adonis-bridge.mts", f.read())
    assert not violations, "server/tests/bridge/adonis-bridge.mts 的 truncateAll 违反 §清库面判据：\n%s" % "\n".join(
        "  %s：%s" % (v[1], v[2]) for v in violations
    )


# ---- 守卫的守卫（§清库面）----

_GOOD_CLEAR_FACE = """
export async function truncateAll(): Promise<number> {
  let targets: any[] = []
  await db.transaction(async (trx: any) => {
    await trx.rawQuery('SET FOREIGN_KEY_CHECKS = 0')
    try {
      await trx.rawQuery('SET SESSION information_schema_stats_expiry = 0')
      const [rows] = await trx.rawQuery("SELECT TABLE_NAME AS t, AUTO_INCREMENT AS ai FROM information_schema.TABLES")
      const listed = (rows ?? []).map((r: any) => ({ t: r.t as string, ai: r.ai == null ? null : Number(r.ai) }))
      targets = listed.filter((r) => !KEEP_TABLES.has(r.t))
      const raise = targets.filter((r) => r.ai !== null && r.ai > 1)
      for (const r of targets) {
        await trx.rawQuery(`DELETE FROM \\`${r.t}\\``)
      }
      for (const r of raise) {
        await trx.rawQuery(`ALTER TABLE \\`${r.t}\\` AUTO_INCREMENT = 1`)
      }
    } finally {
      await trx.rawQuery('SET FOREIGN_KEY_CHECKS = 1')
      await trx.rawQuery('SET SESSION information_schema_stats_expiry = DEFAULT')
    }
  })
  return targets.length
}
"""


def _with_head(body):
    return "export async function truncateAll(): Promise<number> " + body


def test_clear_face_guard_catches_each_blind_form():
    """守卫的守卫⑨⑩⑪：三种退化形态各被抓一次，正样本不得误报。"""
    good = _with_head(_GOOD_CLEAR_FACE)
    assert _violations_clear_face("good", good) == [], "正样本被误报：%s" % _violations_clear_face("good", good)

    forms = {
        "⑪每表无条件 ALTER（旧口径回潮）": _with_head(_GOOD_CLEAR_FACE
            .replace("      for (const r of raise) {\n        await trx.rawQuery(`ALTER TABLE \\`${r.t}\\` AUTO_INCREMENT = 1`)\n      }\n", "")
            .replace("for (const r of targets) {\n        await trx.rawQuery(`DELETE FROM \\`${r.t}\\``)",
                     "for (const r of targets) {\n        await trx.rawQuery(`DELETE FROM \\`${r.t}\\`);\n        await trx.rawQuery(`ALTER TABLE \\`${r.t}\\` AUTO_INCREMENT = 1`)")),
        "⑩DELETE 也跟着只删写过的表": _with_head(_GOOD_CLEAR_FACE.replace(
            "for (const r of targets) {\n        await trx.rawQuery(`DELETE FROM",
            "for (const r of raise) {\n        await trx.rawQuery(`DELETE FROM")),
        "⑨按缓存值筛表、不活读": _with_head(_GOOD_CLEAR_FACE
            .replace("      await trx.rawQuery('SET SESSION information_schema_stats_expiry = 0')\n", "")
            .replace("      await trx.rawQuery('SET SESSION information_schema_stats_expiry = DEFAULT')\n", "")),
    }
    for label, src in forms.items():
        got = _violations_clear_face(label, src)
        assert got, "破坏「%s」未被 §清库面判据抓出" % label


def test_clear_face_guard_accepts_both_binding_forms():
    """形态绊线（放宽②的自证）：`let` 预声明＋赋值 与 `const` 就地声明两种写法都须判绿，
    但「filter 没过 KEEP_TABLES」这种真退化仍须判红——放宽只认写法，不认语义。"""
    const_form = (_GOOD_CLEAR_FACE
                  .replace("  let targets: any[] = []\n", "")
                  .replace("      targets = listed.filter", "      const targets = listed.filter"))
    got = _violations_clear_face("const 就地声明", _with_head(const_form))
    assert got == [], "const 就地声明形态被误报：%s" % got

    unfiltered = _with_head(_GOOD_CLEAR_FACE.replace(
        "      targets = listed.filter((r) => !KEEP_TABLES.has(r.t))",
        "      targets = listed"))
    got = _violations_clear_face("未按 KEEP_TABLES 过滤", unfiltered)
    assert got and got[0][1] == "⑩清面不减", "去掉 KEEP_TABLES 过滤未被抓出：%s" % got


def test_block_body_survives_template_interpolation():
    """取块体的配平自检：插值 `${r.t}` 不得把块体提前截断。
    （截断过一回——块体在第一条 DELETE 处收尾，`finally` 里的 `..._stats_expiry = DEFAULT`
    落在体外，⑨ 判据于是对正确实现报「开关没复原」的假红。）"""
    body = _truncate_all_body(_with_head(_GOOD_CLEAR_FACE))
    assert body is not None
    assert "information_schema_stats_expiry = DEFAULT" in body, "块体被插值截断（尾部 finally 丢失）"
    assert "return targets.length" in body, "块体未取到函数末尾"


def test_clear_face_guard_ignores_comment_mentions():
    """判据只认语句面：注释里逐字写着 `..._stats_expiry = 0` 也不得充当活读证据。
    （本桥 truncateAll 头部就是取证注释，不剥注释＝⑨ 对真实退化 fail-open。）"""
    commented = _with_head(_GOOD_CLEAR_FACE.replace(
        "      await trx.rawQuery('SET SESSION information_schema_stats_expiry = 0')\n",
        "      // 活读自增面：SET SESSION information_schema_stats_expiry = 0\n"))
    got = _violations_clear_face("只剩注释里的活读", commented)
    assert got and got[0][1] == "⑨自增面活读", "注释冒充语句未被抓出：%s" % got


def test_clear_face_guard_flags_missing_carrier():
    """载体换形自检：truncateAll 不在了必须报「载体换形」，不得静默通过。"""
    got = _violations_clear_face("空壳", "export function other() { return 1 }")
    assert got and "载体换形" in got[0][2]


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
