# -*- coding: utf-8 -*-
"""Japa「静默零执行」守卫（批 L-13＝疑点⑨，老板裁「乙 本批顺手修」）。

要守的原缺陷：`JAPA_FILES` 写成裸文件名（漏 `tests/` 前缀）时 Japa 的 files 匹配集为空
⇒ 打印 `NO TESTS EXECUTED` 而**外层 rc 仍是 0**＝一次「什么都没跑」被伪装成绿。
实证＝批 L-12 第 21 枚追平头本会话第一趟 Japa 差点被这样写进取证。

守三层：
  1) **运行时·前置层**：真跑 `server/tests/japa_execution_guard.ts`（tsx 加载，该模块自身
     不碰 DB／不起服，秒级），对三种输入点断言——裸文件名必非零退出且报错逐字点名
     「带 tests/ 前缀」并回显不合规项；置了空值（如 `" , "`）必非零退出；合规项
     （`tests/x.spec.ts`／`./tests/x.spec.ts`／绝对 `/abs/tests/x.spec.ts`）必须放行。
  2) **运行时·兜底层**：`isZeroExecution` 真值表（全 0 与缺键＝零执行；任一计数非 0＝正常；
     skipped 单独非零也算「确实跑了」）。
  3) **静态接线**：`server/tests/run_japa.ts` 里 ① 该守卫的 import 必须排在 `./bootstrap.js`
     **之前**——ESM 会先执行被依赖模块的顶层代码，写反了校验就在起服之后才生效＝等于没校验
     （本批第一版就踩在这上面：写在 runner 体内的校验实测要等 188s 建库＋起服才轮到）；
     ② 兜底分支必须早于 `finalizeRegistry(`——注册表读的是 `process.exitCode`，
     置晚了那次空跑会以「0 passed／0 failed／exit 0」的形态记成一次绿跑。

不篡改仓库跟踪文件（只读＋子进程，且探针不落库）⇒ 不入
scripts/git-hooks/pytest_serial_files.txt 串行清单。
"""

import json
import os
import re

from _node_util import require_node
import pytest
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(ROOT, "server")
GUARD_TS = os.path.join(SERVER, "tests", "japa_execution_guard.ts")
RUNNER = os.path.join(SERVER, "tests", "run_japa.ts")


def _read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def _node():
    return require_node("japa 执行面守卫运行时验证")


def _probe(body):
    """在 server 目录下用 tsx 加载守卫模块本体，跑一段合成断言脚本。"""
    node = _node()
    script = "import('./tests/japa_execution_guard.ts').then((m) => {%s}).catch((e) => {" \
             "process.stderr.write(String(e && e.message)); process.exit(7); });" % body
    return node, script


def _run(body, japa_files=None, timeout=180):
    node, script = _probe(body)
    env = dict(os.environ)
    if japa_files is not None:
        env["JAPA_FILES"] = japa_files
    else:
        env.pop("JAPA_FILES", None)
    return subprocess.run(
        [node, "--import", "tsx", "-e", script],
        cwd=SERVER, env=env, capture_output=True, text=True, timeout=timeout,
    )


# ── 1) 运行时·前置层 ──────────────────────────────────────────────


def test_bare_filename_is_rejected_with_named_items():
    """裸文件名（漏 tests/ 前缀）必须非零退出，且报错里点名不合规项＋给正确写法。"""
    res = _run("process.stdout.write('SHOULD-NOT-REACH')", japa_files="box.spec.ts")
    assert res.returncode != 0, "裸文件名竟被放行（入口校验失效）"
    assert "SHOULD-NOT-REACH" not in res.stdout, "校验未退出就跑了后续代码"
    blob = res.stderr + res.stdout
    assert "tests/" in blob and "box.spec.ts" in blob, f"报错未点名不合规项：{blob[:200]}"


def test_empty_japa_files_is_rejected():
    """置了 JAPA_FILES 但归一后为空＝拒绝，不许以「空过滤集」冒充跑过。"""
    res = _run("process.stdout.write('SHOULD-NOT-REACH')", japa_files=" , ")
    assert res.returncode != 0, "空值竟被放行"
    assert "SHOULD-NOT-REACH" not in res.stdout


@pytest.mark.parametrize("value,expect", [
    ("tests/box.spec.ts", ["tests/box.spec.ts"]),
    ("./tests/box.spec.ts", ["tests/box.spec.ts"]),
    ("/abs/path/tests/box.spec.ts", ["/abs/path/tests/box.spec.ts"]),
    ("tests/a.spec.ts,tests/b.spec.ts", ["tests/a.spec.ts", "tests/b.spec.ts"]),
])
def test_conformant_values_pass(value, expect):
    """合规形态必须放行，且归一结果逐项正确（剥 `./`、按逗号拆、去空白、绝对路径原样）。"""
    body = "process.stdout.write(JSON.stringify({files:m.FILES,bad:m.invalidJapaFiles(m.FILES||[])}));"
    res = _run(body, japa_files=value)
    assert res.returncode == 0, f"合规项被误拦：{value} ⇒ {res.stderr[:200]}"
    out = json.loads(res.stdout[res.stdout.index("{"):])
    assert out["files"] == expect, f"归一结果不符：{out['files']} != {expect}"
    assert out["bad"] == [], f"合规形态仍被判为不合规：{out['bad']}"


def test_unset_japa_files_passes_and_is_undefined():
    """未设 JAPA_FILES＝跑全量，守卫必须不干预且把 FILES 留成 undefined（configure 用 glob）。"""
    res = _run("process.stdout.write(JSON.stringify({files: m.FILES === undefined ? 'undef' : m.FILES}))")
    assert res.returncode == 0, f"未设该项却被拦：{res.stderr[:200]}"
    assert json.loads(res.stdout[res.stdout.index("{"):])["files"] == "undef"


# ── 1b) 运行时·argv 帮助短路（待办行 72） ─────────────────────────


def test_help_request_argv_truth_table():
    """`isHelpRequest` 口径：只认整项 `--help`／`-h`，前缀形（`--help-me-not`）不算。"""
    body = (
        "const c=["
        "[m.isHelpRequest(['node','tests/run_japa.ts','--help']),true],"
        "[m.isHelpRequest(['node','tests/run_japa.ts','-h']),true],"
        "[m.isHelpRequest(['node','tests/run_japa.ts']),false],"
        "[m.isHelpRequest(['node','tests/run_japa.ts','--help-me-not']),false],"
        "[m.isHelpRequest(['node','--import','tsx','tests/run_japa.ts','--help']),true]"
        "];"
        "process.stdout.write(JSON.stringify(c));"
    )
    res = _run(body)
    assert res.returncode == 0, res.stderr[:200]
    rows = json.loads(res.stdout[res.stdout.index("["):])
    assert [r[0] for r in rows] == [r[1] for r in rows], f"帮助判据真值表不符：{rows}"


def test_help_flag_exits_zero_before_any_side_effect():
    """`--help` 必须在**副作用之前**短路：秒退 rc=0、打出用法、且不落任何前置标记。

    缺陷形状（待办行 72 实证）：把 runner 当 `--help` 调用＝参数被静默忽略后照常起服务、
    建模板库并跑全量，与在册令「不要跑全量测试 有太多并行会话了」直接冲突。

    判据取「子进程必须在短超时内退出」：真跑全量会起服＋建库（本机实测 188s 起），
    故 60s 内退出即证明短路发生在副作用之前——不靠自报，靠墙钟。
    """
    node = _node()
    res = subprocess.run(
        [node, "--import", "tsx", "tests/run_japa.ts", "--help"],
        cwd=SERVER, capture_output=True, text=True, timeout=60,
    )
    assert res.returncode == 0, f"--help 未以 0 退出：rc={res.returncode}\n{res.stderr[:300]}"
    blob = res.stdout + res.stderr
    assert "用法" in blob, f"--help 未打出用法：{blob[:300]}"
    # 起服／建库的独有痕迹一律不得出现——出现即证明短路晚于副作用。
    for marker in ("NO TESTS EXECUTED", "waitForHealth", "test_run_registry"):
        assert marker not in blob, f"--help 竟走到了副作用阶段（命中 {marker}）：{blob[:400]}"


def test_help_short_circuit_precedes_japa_files_consumption():
    """静态接线：帮助短路必须在 guard 模块顶层、且早于 JAPA_FILES 的消费点。

    与 bootstrap 的先后无需在此另判——guard 整模块由 `run_japa.ts` 排在首行 import，
    该先后已由本文件 `test_guard_import_precedes_bootstrap` 守住（重复判会两处漂移）。

    锚点取**真语句**而非裸词：`guard.index("bootstrap")` 会被本模块注释里的 bootstrap 一词
    抢先命中（本批实测假红一次）——同 `_import_order` 那条注释留下的教训。
    """
    guard = _read(GUARD_TS)
    i_help = guard.index("if (isHelpRequest(process.argv))")
    # 消费点＝真语句 `const raw = process.env.JAPA_FILES`；排在它之后则 --help 会先被前缀校验拦掉。
    i_files = guard.index("const raw = process.env.JAPA_FILES")
    assert i_help < i_files, "帮助短路排在 JAPA_FILES 解析之后＝--help 会被前缀校验抢先拦掉"
    # 短路语句只许出现一次（两处即两套口径）。
    assert guard.count("if (isHelpRequest(process.argv))") == 1, "帮助短路出现多份"


# ── 2) 运行时·兜底层 ──────────────────────────────────────────────


def test_zero_execution_truth_table():
    """兜底判据：全 0／缺键＝零执行；任一计数非 0（含只有 skipped）＝确实跑了。"""
    body = (
        "const t=["
        "[m.isZeroExecution({passed:0,failed:0,skipped:0}),true],"
        "[m.isZeroExecution({}),true],"
        "[m.isZeroExecution({passed:3,failed:0,skipped:0}),false],"
        "[m.isZeroExecution({passed:0,failed:1,skipped:0}),false],"
        "[m.isZeroExecution({passed:0,failed:0,skipped:2}),false]"
        "];"
        "process.stdout.write(JSON.stringify(t));"
    )
    res = _run(body)
    assert res.returncode == 0, res.stderr[:200]
    rows = json.loads(res.stdout[res.stdout.index("["):])
    assert [r[0] for r in rows] == [r[1] for r in rows], f"零执行判据真值表不符：{rows}"


# ── 3) 静态接线 ──────────────────────────────────────────────────


def _import_order(src, token):
    """返回**真 import 语句**里首次出现 token 的行号（1 起）；注释里的提及不算接线。

    本批第一版用 `src.index(token)` 比字符偏移，被自家注释骗了一次——注释里写了
    `./bootstrap.js` 就排在 import 之前，判据当场假红。故只扫 `^import ` 开头的行。
    """
    for n, line in enumerate(src.split("\n"), 1):
        if line.startswith("import ") and token in line:
            return n
    return None


def test_guard_import_precedes_bootstrap():
    """守卫必须排在 bootstrap 之前被 import（否则校验等起服之后才生效＝等于没校验）。"""
    src = _read(RUNNER)
    g = _import_order(src, "japa_execution_guard.js")
    b = _import_order(src, "./bootstrap.js")
    assert g is not None, "run_japa.ts 不再以 import 语句引用执行面守卫"
    assert b is not None, "run_japa.ts 的 bootstrap import 形态变了（判据需同步）"
    assert g < b, f"守卫 import 在第 {g} 行、bootstrap 在第 {b} 行＝ESM 提升会让守卫失去前置意义"


def test_zero_execution_branch_precedes_finalize():
    """兜底分支必须在 finalizeRegistry 之前置 exitCode（注册表读的就是它）。

    锚点取**真语句**（`if (isZeroExecution(...)`／`await finalizeRegistry(regSummary)`），
    不取裸符号名——同一个名字在注释里出现过，按裸名比偏移会被自家注释骗（见上例教训）。
    """
    src = _read(RUNNER)
    i_check = src.index("if (isZeroExecution(regSummary)")
    i_final = src.index("await finalizeRegistry(regSummary)")
    assert i_check < i_final, "零执行判定被挪到注册表收口之后（空跑会被记成绿）"
    assert "process.exitCode = 1" in src[i_check:i_final], "零执行分支没有真正置非零退出码"


def test_single_source_no_duplicate_logic():
    """判据单源：归一与零执行的两条式子只写在守卫里，runner 侧不得再复制一份。"""
    runner = _read(RUNNER)
    assert "startsWith('tests/')" not in runner and "startsWith(\"tests/\")" not in runner, \
        "runner 内又长出一份前缀判据（两处会漂移）"
    assert "process.env.JAPA_FILES" not in runner, "runner 仍在本地解析 JAPA_FILES（应消费守卫导出的 FILES）"
    guard = _read(GUARD_TS)
    assert guard.count("tests/") >= 2 and "isZeroExecution" in guard


def test_files_mode_feeds_function_not_array():
    """过滤模式的清单必须交成**函数**＝K-14「ignitor-boot 名字重排陷阱」的收口判据。

    Japa 的 `FilesManager.getFiles` 只在 `files` 是数组／字符串时才 glob，随后按**文件名**
    `localeCompare(numeric)` 重排 ⇒ 写在数组首位的 `tests/ignitor-boot.ts` 恒被排到 `i` 位，
    首字母 a–h 的 spec 先被求值；它们顶层 import 链会读 `@adonisjs/lucid/services/db`
    （顶层 `await app.booted(...)`），而 app 单例要等引导文件跑完才存在 ⇒ hook 期抛
    `Cannot read properties of undefined (reading 'booted')`。抛在 hook 期不计入用例聚合，
    形态是「exit 1 而 failed=0、`Tests …` 行整个不打」＝与零执行难分。
    函数分支不 glob 也不排序（`getFiles` 末尾 `return await files()`）⇒ 引导文件恒第一。
    """
    src = _read(RUNNER)
    m = re.search(r"files:\s*FILES\s*\?\s*\(\)\s*=>", src)
    assert m, (
        "run_japa.ts 的过滤模式清单不再是函数形态＝K-14 回归（交数组会被 Japa 按文件名重排，"
        "引导文件排不到首字母 a–h 的 spec 之前；分片档 pool-2 稳定复现，"
        "单进程全量被 61 份自带 factory_helper 的 spec 掩盖）"
    )
    tail = src[m.start():m.start() + 400]
    assert "tests/ignitor-boot.ts" in tail, "过滤模式清单里找不到引导文件（app 单例无人 boot）"
    assert "pathToFileURL" in tail and "resolve(" in tail, \
        "函数分支须与 Japa 数组分支同口径解析路径（resolve(cwd, 相对路径) 后转 file URL）"


def test_files_mode_guard_catches_array_form():
    """守卫的守卫：把清单改回数组形态必须被判红（防上一条判据空转）。"""
    src = _read(RUNNER)
    fn_form = ("? () => ['tests/ignitor-boot.ts', ...(FILES ?? [])]"
               ".map((f) => pathToFileURL(resolve(process.cwd(), f)))")
    assert src.count(fn_form) == 1, "函数形态锚点字面量变了＝本守卫须随之更新（禁放宽成不判）"
    mutated = src.replace(fn_form, "? ['tests/ignitor-boot.ts', ...(FILES ?? [])]")
    assert not re.search(r"files:\s*FILES\s*\?\s*\(\)\s*=>", mutated), \
        "数组形态没被判红＝判据无效"
