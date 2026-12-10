# -*- coding: utf-8 -*-
"""共享上游争用三项治理（《2026-10-02 门禁与测试体系效率审计》P4①②③）的守门守卫。

三项治理修的都是**同机多会话争用**，且全部只在「跑测试」时暴露——净态跑一遍绿，不代表
判据还在。本文件把三条判据钉死在两个载体文本 + helpers 实现上：

  P4① 模板库重建的 force 判定必须在**锁内现查**：
      进锁前算出的 `forceRebuild` 是过期快照——A、B 同时判「模板落后」→ A 建完释放锁，
      B 仍拿 stale true 再全量 DROP/CREATE 一次，N 个会话就串行重建 N 次。
  P4② 源库落后不再整轮判失败：走 helpers.freshBuildTestDb（两条测试轨共用同一个建库回退口，
      且该回退口在结构上只能作用于白名单测试库，绝不重建共享库 app / app_template）。
  P4③ 孤儿库回收按间隔节流 + 任何 DROP 候选（含判死的）都要过建库年龄门：
      扫库代价（全库扫描 + N+1 回查 + 进程快照）不该每轮起跑都付，收错库的代价是别人的会话
      整轮 Unknown database 假红。显式回收入口＝ORPHAN_GC=force。

纪律（见 tests/test_architecture.py 顶部）：每条扫描型判据配真实触发用例（证明抓得住），
另配不误伤用例。运行时部分用 tsx 直接 import helpers.ts 探针（纯 fs/os，不连 MySQL）。
"""
import os
import re

from _node_util import require_node
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOOTSTRAP = os.path.join(ROOT, "server", "tests", "bootstrap.ts")
MP_SH = os.path.join(ROOT, "scripts", "run-miniprogram-tests.sh")
HELPERS = os.path.join(ROOT, "server", "tests", "helpers.ts")
CARRIERS = (("bootstrap.ts", BOOTSTRAP), ("run-miniprogram-tests.sh", MP_SH))

LOCK_BEGIN = "// template-lock:begin"
LOCK_END = "// template-lock:end"
GAP_FIELDS = ("templateMissingTables", "templateMissingColumns", "templateExtraTables")


def read_text(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def _lock_windows(text):
    """[(start, end)]：每对 template-lock 标记的字符区间（与 carriers 守卫同一套标记）。"""
    out, pos = [], 0
    while True:
        b = text.find(LOCK_BEGIN, pos)
        if b < 0:
            break
        e = text.find(LOCK_END, b + len(LOCK_BEGIN))
        if e < 0:
            break
        out.append((b, e))
        pos = e + len(LOCK_END)
    return out


# ══════════════════════════════════════════════════════════════════════
# P4① 锁内复检
# ══════════════════════════════════════════════════════════════════════

def _stale_force_calls(text):
    """临界区里 buildTemplateSchema(<标识符>) 的 force 必须由**持锁后**的现查决定。

    两种回潮都要抓：① 直接把锁外算好的变量传进来（临界区内没有它的声明）；
    ② 在临界区内给它赋一个不含 await 的表达式（换了个本地名字，值仍是进锁前的快照）。
    锁内 `await` 一次现查＝信息是持锁之后拿到的，这才是判据的实质。
    """
    viol = []
    windows = _lock_windows(text)
    if not windows:
        return ["缺 template-lock 临界区标记，锁内复检判据无法静态核验"]
    for s, e in windows:
        window = text[s:e]
        if "buildTemplateSchema(" not in window:
            viol.append("临界区内没有 buildTemplateSchema 调用（标记失配？）")
        for m in re.finditer(r"buildTemplateSchema\(\s*([A-Za-z_$][\w$]*)\s*\)", window):
            arg = m.group(1)
            if arg in ("true", "false"):
                continue
            decl = re.search(r"\b(?:const|let|var)\s+%s\s*=\s*([^\n]*)" % re.escape(arg), window)
            if decl is None:
                viol.append(
                    "锁内 buildTemplateSchema(%s)：%s 在临界区外判定，" % (arg, arg) +
                    "前序会话重建后它仍是过期 true → 同一轮 N 个会话串行重建 N 次")
            elif not re.search(r"\bawait\b", decl.group(1)):
                viol.append(
                    "锁内 %s = %s：换了个本地名字，值仍是进锁前的快照（force 判定必须在持锁后现查一次）"
                    % (arg, decl.group(1).strip()))
    return viol


@pytest.mark.parametrize("name,path", CARRIERS)
def test_p41_force_is_rechecked_inside_lock(name, path):
    assert not _stale_force_calls(read_text(path)), name


@pytest.mark.parametrize("name,path", CARRIERS)
def test_p41_recheck_function_asks_the_live_db(name, path):
    """复检函数必须真去查活库（不是把外面的布尔再抄一遍），并接住三类缺口。"""
    text = read_text(path)
    m = re.search(r"(?:async function|const)\s+_?templateStillBehindSource\b", text)
    assert m, "%s：没有锁内复检函数（force 判定仍只在锁外做一次）" % name
    body = _fn_body(text, m.end())
    assert "verifySchemaAgainstCanon" in body, "%s：复检没查活库，等于没复检" % name
    for tok in GAP_FIELDS:
        assert tok in body, "%s：复检漏接 %s" % (name, tok)
    assert re.search(r"catch[\s\S]{0,260}?return true", body), (
        "%s：复检自身异常时必须**按落后处理**（宁可多建一次，也不把源库缺口克隆进每个测试库）" % name)


def _fn_body(text, from_pos):
    """从函数名之后的第一个 { 起按花括号配对取函数体（载体里这几个函数都不含字符串字面量花括号）。"""
    depth = 0
    for i in range(text.index("{", from_pos), len(text)):
        c = text[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[text.index("{", from_pos):i + 1]
    return text[from_pos:]


# 抓得住：把复检摘掉、退回锁外判定的旧写法，必须红
def test_p41_guard_catches_stale_force():
    good = read_text(BOOTSTRAP)
    bad = good.replace(
        "const force = _forceTemplateRebuild && await _templateStillBehindSource()",
        "const force = _forceTemplateRebuild")
    assert bad != good, "样本替换没命中——守卫可能已对着不存在的写法空转"
    assert _stale_force_calls(bad), "摘掉锁内复检后守卫必须指名"


def test_p41_guard_does_not_over_reach():
    """不误伤：锁内 await 现算的标识符、以及字面量参数都不算违规。"""
    sample = (LOCK_BEGIN + "\n"
              "const force = await recheck()\n"
              "await buildTemplateSchema(force)\n"
              "await buildTemplateSchema(false)\n" + LOCK_END)
    assert _stale_force_calls(sample) == []


def test_p41_guard_catches_renamed_snapshot():
    """抓得住第二种形态：临界区内把锁外快照换个名字再传进去（等于没复检）。"""
    sample = (LOCK_BEGIN + "\n"
              "const force = _forceTemplateRebuild\n"
              "await buildTemplateSchema(force)\n" + LOCK_END)
    assert _stale_force_calls(sample), "赋值不含 await 时守卫必须指名"


# ══════════════════════════════════════════════════════════════════════
# P4② 源库落后 → 自愈（两条测试轨共用同一个建库回退口）
# ══════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("name,path", CARRIERS)
def test_p42_carriers_use_the_shared_fallback(name, path):
    text = read_text(path)
    assert "freshBuildTestDb" in text, "%s：源库落后没有走公共建库回退口" % name


def test_p42_mp_no_longer_hard_fails_on_source_gap():
    """MP 侧源库落后那段的退出必须由 SCHEMA_GATE_STRICT 显式开关决定（默认自愈）。"""
    text = read_text(MP_SH)
    m = re.search(r"if \(gaps\.length > 0\)", text)
    assert m, "找不到源库落后判定分支（判据无法静态核验）"
    seg = text[m.start():m.start() + 2200]
    assert re.search(r"if \(process\.env\.SCHEMA_GATE_STRICT === \"1\"\) process\.exit\(1\)", seg), \
        "源库落后的退出没有挂在 SCHEMA_GATE_STRICT 上（默认应自愈，只有显式开关才拦）"
    branch = _fn_body(text, m2.end() - 1) if (m2 := re.search(r"if \(sourceBehind\)", text)) else ""
    assert branch, "找不到 sourceBehind 分支（判据无法静态核验）"
    assert "freshBuildTestDb(process.env.DB_DATABASE, ops)" in branch, \
        "sourceBehind 分支没有调用公共回退口"
    # 分片主进程（P0）不给自己建库，但必须让各片继续走同一条回退口：早退只能在
    # 回退口**之前**，且不得把「源库落后」重新变成整轮失败。
    # 位置比的是真实调用点（`await freshBuildTestDb(`），注释里出现的函数名不算。
    assert "if (skipClone)" in branch, "分片主进程没有在建库前回退（会给一个根本不用的测试库建库）"
    assert branch.index("if (skipClone)") < branch.index("await freshBuildTestDb("), \
        "分片主进程的早退写在建库之后（模板已确保却仍花 24s 建一个没人用的库）"


def test_p42_fallback_refuses_shared_schemas():
    """回退口的库名白名单必须仍在，且源库 / 模板库落在名单外。"""
    text = read_text(HELPERS)
    m = re.search(r"const TEST_DB_NAME_RE\s*=\s*/(.+)/", text)
    assert m, "回退口缺库名白名单正则（migration:fresh 谁都可能被指到共享库上）"
    pattern = m.group(1)
    assert re.search(pattern, "test_japa_ab12cd34"), "白名单必须放行本实例测试库"
    for shared in ("app", "app_template"):
        assert not re.fullmatch(pattern, shared), "白名单不该放行共享库 %s" % shared
    assert re.search(r"if \(!TEST_DB_NAME_RE\.test\(dbName\)\)\s*\{\s*throw", text), \
        "白名单判定必须 fail-fast（不在名单内直接 throw，而不是照建）"


# ══════════════════════════════════════════════════════════════════════
# P4③ 孤儿库回收：间隔节流 + 年龄门 + 显式入口
# ══════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("name,path", CARRIERS)
def test_p43_sweep_is_gated_and_marked(name, path):
    text = read_text(path)
    assert "orphanGcDue(" in text, "%s：扫库没有节流判据（每轮起跑都付全库扫描代价）" % name
    assert "orphanGcMark(" in text, "%s：扫过不落戳，节流等于没生效" % name
    assert "SHOW DATABASES" in text and "DROP DATABASE" in text, \
        "%s：孤儿清理窗口整体不见了——节流不该把回收入口删掉" % name


@pytest.mark.parametrize("name,path", CARRIERS)
def test_p43_dead_verdict_still_passes_age_gate(name, path):
    """判 DEAD 也要过建库年龄门——收错别人刚建的库＝整轮 Unknown database 假红。"""
    text = read_text(path)
    for m in re.finditer(r"(?:verdict|v) === 'DEAD'(.{0,520})", text, re.S):
        seg = m.group(1)
        if "_toDrop.push(db)" not in seg and "toDrop.push(db)" not in seg:
            continue
        assert re.search(r"bornAgo\(db\)\s*<\s*_?(?:graceMs|ORPHAN_GRACE_MS)", seg), \
            "%s：DEAD 分支直接进 DROP 名单，没过年龄门" % name


def test_p43_guard_catches_unaged_drop():
    """抓得住：把年龄门摘回旧写法（DEAD 即删），必须红。"""
    good = read_text(BOOTSTRAP)
    bad = good.replace(
        "if (_bornAgo(db) < _ORPHAN_GRACE_MS) {\n          _keptUnverifiable.push",
        "if (false) {\n          _keptUnverifiable.push")
    assert bad != good, "样本替换没命中——守卫已对着不存在的写法空转"
    hits = [m.group(1) for m in re.finditer(r"(?:verdict|v) === 'DEAD'(.{0,520})", bad, re.S)
            if "_toDrop.push(db)" in m.group(1)
            and not re.search(r"bornAgo\(db\)\s*<\s*_?ORPHAN_GRACE_MS", m.group(1))]
    assert hits, "摘掉年龄门后守卫必须指名"


# ══════════════════════════════════════════════════════════════════════
# 运行时探针：orphanGcDue 的四种节奏（含显式入口），戳文件落在 tmp_path
# ══════════════════════════════════════════════════════════════════════

def _node_exe():
    return require_node("helpers 运行时探针")


def _tsx_probe(js):
    node = _node_exe()
    server = os.path.join(ROOT, "server")
    env = dict(os.environ, TSX_TSCONFIG_PATH=os.path.join(server, "tsconfig.json"))
    res = subprocess.run([node, "./node_modules/tsx/dist/cli.mjs", "-e", js],
                         capture_output=True, text=True, timeout=120, cwd=server, env=env)
    assert res.returncode == 0, "探针脚本没跑起来：%s%s" % (res.stdout, res.stderr)
    return res.stdout


def test_orphan_gc_due_modes(tmp_path):
    stamp = str(tmp_path / "orphan.stamp")
    js = (
        "(async () => {"
        "const { orphanGcDue, orphanGcMark } = await import('./tests/helpers.js');"
        "const fs = await import('node:fs');"
        "const stamp = %r;"
        "const base = { DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_USER: 'root', ORPHAN_GC_STAMP: stamp };"
        "const g = (extra) => orphanGcDue({ ...base, ...extra }).due;"
        "const out = [g({ ORPHAN_GC: 'auto' }), g({ ORPHAN_GC: 'never' }), g({ ORPHAN_GC: 'force' })];"
        "orphanGcMark(base);"
        "out.push(g({ ORPHAN_GC: 'auto' }));"
        "fs.utimesSync(stamp, new Date(Date.now() - 7 * 3600e3), new Date(Date.now() - 7 * 3600e3));"
        "out.push(g({ ORPHAN_GC: 'auto' }));"
        "console.log(out.join(','));"
        "process.exit(0);"
        "})()"
    ) % stamp
    due = _tsx_probe(js).strip().split(",")
    # 无戳＝该扫；never＝不扫；force＝显式入口必扫；刚扫过＝间隔内跳过；7h 前的戳＝到点该扫
    assert due == ["true", "false", "true", "false", "true"], due


# ══════════════════════════════════════════════════════════════════════
# OD-07 孤儿库回收的三条判据（第四期技术债，批 G1a）
#
#   B 前缀白名单：候选面不再由 SQL 的 `LIKE 'test\_%'` 决定（那会把同一台 MySQL 上**别的
#     项目**的 `test_foo` 一起卷入候选，被判成孤儿就是一次 DROP），改由
#     canon.d/test-infra.yaml 登记的前缀决定。前缀集合与「谁在建库」必须双向对账：
#     代码新建了前缀而 canon 未登记＝这条轨的库永远收不到（静默堆积）；
#     canon 登记了却没有任何建库方＝白名单凭空扩面。
#   C 默认只清本 worktree：无登记行 / 登记在另一 worktree 的库一律保留，跨库回收须显式
#     ORPHAN_GC_CROSS_DB=1。该键与「本轮要不要扫库」的 ORPHAN_GC 刻意分键——否则
#     「立刻回收一次」会顺带把跨库面打开。
#   A 死服务正面指认：旧写法 `classifyRegistration(spid, null, snap) !== 'LIVE'` 在无签名时
#     返回 UNVERIFIED，而 UNVERIFIED 也被当成可杀 ⇒ pid 一复用就 SIGKILL 本机同号的无关进程。
#     现要求正面证明（该 pid 的命令行含该登记行 worktree 的 bin/server.ts）才动。
# 静态部分扫两个载体 + helpers；运行时部分用 _tsx_probe 直接 import helpers.ts（纯 fs/os，不连 MySQL）。
# ══════════════════════════════════════════════════════════════════════

CANON_TEST_INFRA = os.path.join(ROOT, "canon.d", "test-infra.yaml")
# 库名模板的生效写法：test_<轨名>_<占位符>（`test_japa_${…}` / `"test_wxml_%08x"`）
_PREFIX_GEN_RE = re.compile(r"test_([a-z0-9]+)_[\$\{%]")
# 被禁的旧写法：传 null 当签名，又把「证不出活」当成「可杀」
_NULL_SIG_KILL_RE = re.compile(r"classifyRegistration\([^()]*,\s*null\s*,[^()]*\)\s*!==\s*'LIVE'")
_SCAN_SKIP_DIRS = {"node_modules", ".git", "tmp", "dist", "build", ".venv", "__pycache__", "coverage"}


def _strip_comment_lines(text):
    """整行注释置空（保留行号与其余内容）：判据只认生效代码，不认注释里的历史写法。"""
    out = []
    for line in text.splitlines():
        s = line.lstrip()
        out.append("" if (s.startswith("#") or s.startswith("//") or s.startswith("*")) else line)
    return "\n".join(out)


def _canon_prefixes():
    """独立一份 Python 解析（**故意**不复用 helpers 的 TS 实现）：两边读出的集合必须相等，
    否则「唯一解析实现」这句话就成了自证。见 test_od07_canon_prefixes_match_ts_parser。"""
    out, in_list = [], False
    for line in read_text(CANON_TEST_INFRA).splitlines():
        if re.match(r"^test_db_prefixes\s*:", line):
            in_list = True
            continue
        if in_list and re.match(r"^[A-Za-z_]", line):
            break                                  # 下一个顶层键＝列表结束
        if not in_list:
            continue
        m = re.match(r"^\s+-\s+([^#\s]+)", line)    # 行尾 `# 注释` 不取值
        if m:
            out.append(m.group(1))
    assert out, "canon.d/test-infra.yaml 没解析到 test_db_prefixes 条目"
    return out


def _creator_prefixes():
    """现查全仓「会自己 CREATE DATABASE」的文件，抽其库名模板里的前缀段。

    刻意不写死文件名清单：将来新增一条自建库的测试轨时这里必须自动多出一个前缀，
    于是「canon 忘了登记」当场判红——这正是本判据要抓的那件事。"""
    hits = {}
    for dp, dirs, fns in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in _SCAN_SKIP_DIRS]
        for fn in fns:
            if not fn.endswith((".ts", ".mts", ".js", ".sh", ".py")):
                continue
            fp = os.path.join(dp, fn)
            try:
                raw = read_text(fp)
            except (OSError, UnicodeDecodeError):
                continue
            if "CREATE DATABASE" not in raw:
                continue
            for m in _PREFIX_GEN_RE.finditer(_strip_comment_lines(raw)):
                hits.setdefault("test_%s_" % m.group(1), set()).add(os.path.relpath(fp, ROOT))
    return hits


def _cleanup_window(text):
    """回收窗口＝SHOW DATABASES → 该窗口内首个 DROP DATABASE；返回 (窗口文本, DROP 位置)。"""
    head = re.search(r"SHOW DATABASES", text)
    if head is None:
        return None, -1
    drop = text.find("DROP DATABASE", head.end())
    if drop < 0:
        return None, -1
    return text[head.start():drop], drop


def _od07_b_violations(name, text):
    w, drop = _cleanup_window(text)
    if w is None:
        return ["%s：找不到回收窗口（SHOW DATABASES → DROP DATABASE），B 判据无法静态核验" % name]
    out = []
    if "readTestDbPrefixes(" not in w:
        out.append("%s：候选面没有从 canon 读前缀（等于回到把 SQL 的 test_%% 当候选面）" % name)
    if "isOwnTestDbName(" not in w:
        out.append("%s：候选面没有过 isOwnTestDbName 白名单闸" % name)
    # DROP 现场自证：紧邻 DROP 之前再断言一次白名单（防的是将来把上面那道过滤改坏）
    near = text[max(0, drop - 400):drop]
    if "isOwnTestDbName(" not in near:
        out.append("%s：DROP DATABASE 前 400 字符内没有白名单断言（只在过滤处生效＝一处改坏就没有第二道）" % name)
    if "拒绝 DROP" not in near:
        out.append("%s：白名单断言必须点名「拒绝 DROP」——静默 continue 会把收错库变成无声漏收" % name)
    return out


def _cross_gates(window):
    """数窗口里对开关的两种用法：取反门（默认保留）与正向用（默认跨库）。

    判据不是「读没读这个键」，而是「每次读都把它当**保留**条件用」——`if (cross.allowed)`
    这种写法照样读了开关，语义却整个反了（默认就去收别人的库）。
    """
    gates = positive = 0
    for m in re.finditer(r"cross\.allowed", window):
        head = window[max(0, m.start() - 20):m.start()]
        if re.search(r"if\s*\(\s*!\s*_?$", head):
            gates += 1
        else:
            positive += 1
    return gates, positive


def _od07_c_violations(name, text):
    w, _drop = _cleanup_window(text)
    if w is None:
        return ["%s：找不到回收窗口，C 判据无法静态核验" % name]
    out = []
    if "orphanCrossDbAllowed(" not in w:
        out.append("%s：回收窗口没读跨库开关（helpers.orphanCrossDbAllowed）" % name)
    gates, positive = _cross_gates(w)
    if positive:
        out.append("%s：%d 处把开关当正向条件用（if (cross.allowed) ＝默认就去收别人的库）" % (name, positive))
    if gates < 2:
        out.append("%s：受开关保护的默认保留分支只有 %d 处，少于 2（无登记行 / 登记在另一 worktree 两类各一道）"
                   % (name, gates))
    if ".worktree" not in w:
        out.append("%s：保留判据没让登记行的 worktree 参与（「默认只清本 worktree」靠它认归属）" % name)
    return out


def _od07_a_violations(name, text):
    out = []
    code = _strip_comment_lines(text)
    for m in _NULL_SIG_KILL_RE.finditer(code):
        out.append("%s：第 %d 行回到「无签名 + !== 'LIVE' 即杀」（UNVERIFIED 被当成可杀 ⇒ pid 复用即误杀本机无关进程）"
                   % (name, text.count("\n", 0, m.start()) + 1))
    kill = code.find("process.kill(spid, 'SIGKILL')")
    if kill < 0:
        out.append("%s：找不到死服务回收（process.kill(spid, 'SIGKILL')），A 判据无法静态核验" % name)
        return out
    near = code[max(0, kill - 900):kill]
    for token, why in (
        ("ownServerProcSig(", "杀之前没构造该登记行的命令行签名"),
        ("=== 'LIVE'", "判定回到「证不出活就算可杀」"),
        ("spid !== process.pid", "没排除自己"),
        ("host_id", "远端主机的登记行不参与回收（本机 pid 表对它毫无意义）"),
    ):
        if token not in near:
            out.append("%s：SIGKILL 前 900 字符缺 %s —— %s" % (name, token, why))
    # 另一处回收（端口占用者）走同一条判据：命令行正面含本仓 bin/server.ts 才杀
    hard = code.find("process.kill(Number(pid), 'SIGKILL')")
    if hard > 0 and "cmdline.includes(mine)" not in code[max(0, hard - 500):hard]:
        out.append("%s：端口占用回收缺 cmdline.includes(mine) 这道正面指认（lsof 到的号未必是我们的）" % name)
    return out


@pytest.mark.parametrize("name,path", CARRIERS)
def test_od07_b_prefix_allowlist_gates_candidates(name, path):
    assert not _od07_b_violations(name, read_text(path))


@pytest.mark.parametrize("name,path", CARRIERS)
def test_od07_c_cross_db_cleanup_off_by_default(name, path):
    assert not _od07_c_violations(name, read_text(path))


def test_od07_a_dead_server_reap_requires_positive_identity():
    """A 只管有服务回收的那条轨（小程序轨不 spawn server，无死服务可杀）。"""
    assert not _od07_a_violations("bootstrap.ts", read_text(BOOTSTRAP))


def test_od07_c_switch_is_a_separate_key():
    """跨库开关必须读**自己的**键：`ORPHAN_GC=force`（要不要扫）不得顺带打开跨库面（扫到谁的）。"""
    h = _strip_comment_lines(read_text(HELPERS))
    at = h.index("export function orphanCrossDbAllowed")
    region = h[at:at + 900]
    assert "ORPHAN_GC_CROSS_DB" in region, "helpers：跨库开关没有独立键（与扫库节流混用一个 ORPHAN_GC 即失守）"
    assert not re.search(r"env\.ORPHAN_GC(?!_CROSS_DB)", region), \
        "helpers：orphanCrossDbAllowed 里读了 ORPHAN_GC —— 两个键又粘回去了"


def test_od07_canon_prefixes_are_the_only_cleanup_scope():
    """canon ↔ 建库方双向对账：登记没人用＝扩面；有用没登记＝那条轨的库永远不收。"""
    canon = _canon_prefixes()
    creators = _creator_prefixes()
    for p in canon:
        assert re.match(r"^test_[a-z0-9]+_$", p), (
            "canon 前缀 %r 形状不合规（须是 test_<轨名>_）" % p)
        # 载体的 SQL 粗筛是 LIKE 'test\_%'：前缀若不被它覆盖，登记了也永远进不了候选面
        assert p.startswith("test_"), "canon 前缀 %r 不被载体的 SHOW DATABASES 粗筛覆盖" % p
    assert canon == sorted(canon), "canon 前缀重复或无序（对账按集合，重复项＝同一条轨登记两次）"
    unregistered = sorted(p for p in creators if p not in canon)
    unused = sorted(p for p in canon if p not in creators)
    assert not unregistered, (
        "有测试轨自建库但 canon.d/test-infra.yaml 未登记：%s（该轨的库进不了回收白名单，只会堆积）"
        % "; ".join("%s ← %s" % (p, ", ".join(sorted(f))) for p, f in
                    [(k, v) for k, v in creators.items() if k in unregistered]))
    assert not unused, (
        "canon.d/test-infra.yaml 登记了前缀却没有任何建库方：%s（白名单里留着没人用的前缀＝回收面凭空扩大）"
        % ", ".join(unused))


# ---- 守卫的守卫（三条各配「改回旧写法必须红」）----

def test_od07_b_guard_catches_dropped_assert():
    good = read_text(BOOTSTRAP)
    bad = good.replace("if (!isOwnTestDbName(db, _prefixes)) {", "if (false) {")
    assert bad != good, "样本替换没命中——守卫已对着不存在的写法空转"
    assert not _od07_b_violations("bootstrap.ts", good), "真盘必须干净（否则上一节的用例是空壳）"
    assert _od07_b_violations("bootstrap.ts", bad), "摘掉 DROP 前的白名单断言必须被指名"
    good_mp = read_text(MP_SH)
    bad_mp = good_mp.replace("if (!isOwnTestDbName(db, prefixes)) {", "if (false) {")
    assert bad_mp != good_mp, "样本替换没命中（小程序轨）"
    assert _od07_b_violations("run-miniprogram-tests.sh", bad_mp)


def test_od07_c_guard_catches_default_on_cross_db():
    """两处默认保留分支各被摘掉一次都必须红——判据是「每次读开关都当保留条件用」，不是「读没读」。"""
    cases = (
        (BOOTSTRAP, "bootstrap.ts",
         ("if (!_cross.allowed) {", "} else if (!_cross.allowed && (reg")),
        (MP_SH, "run-miniprogram-tests.sh",
         ("if (!cross.allowed) keptUnverifiable.push", "} else if (!cross.allowed && (reg")),
    )
    for path, name, markers in cases:
        good = read_text(path)
        for marker in markers:
            bad = good.replace(marker, marker.replace("!", "", 1))
            assert bad != good, "样本替换没命中——%s / %s" % (name, marker)
            v = _od07_c_violations(name, bad)
            assert v, "把默认关闭写成默认开启必须被指名（%s：%s）" % (name, marker)
            assert any("正向" in x or "少于 2" in x for x in v), v
        # 归属判据摘掉一次（worktree 不再参与保留判断）也必须红
        bad_w = good.replace(".worktree", ".slot")
        assert bad_w != good, "样本替换没命中——%s / worktree" % name
        assert any("worktree" in x for x in _od07_c_violations(name, bad_w)), \
            "登记行的 worktree 退出保留判据必须被指名（%s）" % name


def test_od07_a_guard_catches_null_sig_kill():
    good = read_text(BOOTSTRAP)
    bad = good.replace("classifyRegistration(spid, sig, snap) === 'LIVE'",
                       "classifyRegistration(spid, null, snap) !== 'LIVE'")
    assert bad != good, "样本替换没命中——守卫已对着不存在的写法空转"
    v = _od07_a_violations("bootstrap.ts", bad)
    assert any("无签名" in x for x in v), "退回「无签名 + !== 'LIVE' 即杀」必须被指名，实际=%s" % v


# ══════════════════════════════════════════════════════════════════════
# 运行时探针：§C3 四个 helper 的真行为（戳与 canon 都落 tmp_path，绝不动真机文件）
# ══════════════════════════════════════════════════════════════════════

def test_od07_helpers_prefix_cross_and_sig_probes(tmp_path):
    canon = tmp_path / "test-infra.yaml"
    canon.write_text(
        "version: 1\n"
        "test_db_prefixes:\n"
        "  - test_aaa_   # 行尾注释不该被取值\n"
        "  - test_bbb_\n"
        "other_key:\n"
        "  - test_ccc_\n",
        encoding="utf-8")
    empty = tmp_path / "empty.yaml"
    empty.write_text("version: 1\nnote: 没有前缀条目\n", encoding="utf-8")
    js = (
        "(async () => {"
        "const { readTestDbPrefixes, isOwnTestDbName, orphanCrossDbAllowed, ownServerProcSig } ="
        " await import('./tests/helpers.js');"
        "const out = [];"
        "out.push(readTestDbPrefixes(%r).join('|'));"                      # 注释剥离 + 顶层键即停
        "out.push(String(isOwnTestDbName('test_aaa_12345678', ['test_aaa_'])));"
        "out.push(String(isOwnTestDbName('test_ccc_1', ['test_aaa_'])));"
        "out.push(String(isOwnTestDbName('app', ['test_aaa_'])));"          # 共享库永远不是候选
        "out.push(String(orphanCrossDbAllowed({}).allowed));"
        "out.push(String(orphanCrossDbAllowed({ ORPHAN_GC_CROSS_DB: '1' }).allowed));"
        "out.push(String(orphanCrossDbAllowed({ ORPHAN_GC_CROSS_DB: 'yes' }).allowed));"
        "out.push(String(orphanCrossDbAllowed({ ORPHAN_GC: 'force' }).allowed));"  # 两键互不打开
        "out.push(String(ownServerProcSig('/tmp/wt/')));"
        "out.push(String(ownServerProcSig('C:\\\\wt\\\\')));"
        "out.push(String(ownServerProcSig(null)));"
        "let threw = 'no-throw';"
        "try { readTestDbPrefixes(%r) } catch (e) { threw = 'threw' }"
        "out.push(threw);"
        "console.log(out.join('\\n'));"
        "process.exit(0);"
        "})()"
    ) % (str(canon), str(empty))
    got = _tsx_probe(js).strip().split("\n")
    assert got == [
        "test_aaa_|test_bbb_",
        "true", "false", "false",
        "false", "true", "false", "false",
        "/tmp/wt/server/bin/server.ts", "C:/wt/server/bin/server.ts", "null",
        "threw",
    ], got


def test_od07_canon_prefixes_match_ts_parser():
    """Python 侧独立解析 ↔ helpers 的 TS 解析：跨语言读同一个 canon 必须同集合。"""
    js = ("(async () => { const { readTestDbPrefixes } = await import('./tests/helpers.js');"
          "console.log(readTestDbPrefixes().join('|')); process.exit(0); })()")
    ts = [p for p in _tsx_probe(js).strip().split("|") if p]
    assert ts == _canon_prefixes(), "helpers 读到的前缀集合 %s ≠ canon 的 Python 解析 %s" % (ts, _canon_prefixes())


def test_od07_classify_esrch_is_dead_across_platforms():
    """OD-07 判死面跨平台：pid 不存在（ESRCH）＝OS 级死证，快照不完整（Windows complete=false）也不得降级 UNVERIFIED。

    背景：Windows 的 snapshotProcesses 按进程名过滤（complete 恒 false），旧实现在 `!exists`
    分支里把「pid 不存在」也压成 UNVERIFIED ⇒ 崩溃残留的登记行永远收不掉（fail-closed 兜成死货）。
    ESRCH 由 OS 直接给出、与快照完整性无关，应直判 DEAD。同探针钉住另外三档不受影响：
    活 pid 无签名仍 UNVERIFIED（fail-closed）、签名不符仍 DEAD、签名相符仍 LIVE。
    """
    js = (
        "(async () => {"
        "const { classifyRegistration } = await import('./tests/helpers.js');"
        "const { spawnSync } = await import('node:child_process');"
        "const r = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });"
        "if (!r.pid) throw new Error('探针 spawn 失败: ' + (r.error && r.error.message));"
        "const winSnap = { available: true, complete: false, byPid: new Map() };"
        "const out = [];"
        "out.push(classifyRegistration(r.pid, null, winSnap));"
        "out.push(classifyRegistration(process.pid, null, winSnap));"
        "out.push(classifyRegistration(process.pid, 'sig-x', { available: true, complete: false,"
        " byPid: new Map([[process.pid, 'node other-cmdline']]) }));"
        "out.push(classifyRegistration(process.pid, 'sig-x', { available: true, complete: false,"
        " byPid: new Map([[process.pid, 'node aa sig-x bb']]) }));"
        "console.log(out.join('\\n'));"
        "process.exit(0);"
        "})()"
    )
    got = _tsx_probe(js).strip().split("\n")
    assert got == ["DEAD", "UNVERIFIED", "DEAD", "LIVE"], got
