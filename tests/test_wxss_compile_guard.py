# -*- coding: utf-8 -*-
""".wxss 语法闸守卫（tools/check_wxss_compile.py）——「守卫的守卫」。

**这道闸补的是哪个盲区**：页级 .wxss 的语法错在现有五面（miniprogram typecheck／lint／
MP 桥／Japa／根 pytest）全部静默——桥渲染刻意用 `compiler:'simulate'` 纯 JS 编译器，
根侧 wxss 守卫只做正则取规则体，全链没有一处跑微信官方编译器。事故形态＝页面档头注释
里写 `var(--sp-*/--font-*/--radius-*)`，`*/` 正是 CSS 块注释终止符 → 注释提前闭合、其后
中文落进 CSS 记流 → 只有微信开发者工具报 `unexpected`（判据全文见
`docs/CHANGE_CHECKLIST-PITFALLS.md` §7.5 的 2026-10-05 条）。

**本文件的三条职责**（照 `tests/test_components.py`／`tests/test_dialog_style_guard.py`
的守卫族惯例）：
  ① 全量基线绿＝真跑官方编译器扫 miniprogram/ 全部 .wxss（编译器 rc=0）；
  ② 探针必须抓到已知缺陷形态＝防守卫空壳（临时坏文件一律落 `scripts/tmp/`，finally 清理）；
  ③ 口径自证＝必须一次把整表文件列表交给编译器（@import 靠整表解析，逐件单跑会把
     `app.wxss` 误判成语法错＝假红，禁改回逐件）。
"""
import os
import shutil
import subprocess
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))

from check_wxss_compile import collect_wxss, compiler_binary, compile_tree, main  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MP = os.path.join(ROOT, "miniprogram")

# 事故原文（修复头 e9e1a022e 的改前档头两行，逐字照抄；实测编译器报 2:65 pos 199，
# 与修复头登记读数一致）。第三行是探针自带的合法规则，与定位无关。
ACCIDENT_HEADER = (
    "/* 单据详情页（方案 2026-10-04 §2.2）：页面骨架类（.page/.page--safe/.mt16）单源 app.wxss，此处禁重定义；\n"
    "   尺寸字号一律走 token（var(--sp-*/--font-*/--radius-*)），裸数值受 debt_value_ratchet 棘轮管 */\n"
    ".probe { color: red; }\n"
)
# 同族第二种：规则体没写完（缺右括号／声明无值）
UNTERMINATED_RULE = ".probe { color: \n"
CLEAN_RULE = ".probe-ok { color: var(--brand); }\n"


def _guard_tmpdir(tag):
    """探针目录：落工作区 `scripts/tmp/`（gitignored、且在扫描域外），不依赖系统 temp。

    唯一 UUID 子目录＝同机多会话／同目录重复跑都不撞（删除 API 被宿主限流时旧残留是
    无害垃圾，绝不能再往 `miniprogram/` 里写探针——那会被自己的基线扫到、也会撞并行会话）。
    """
    d = os.path.join(ROOT, "scripts", "tmp", "guard-tests", "wxss-compile-" + tag + "-" + uuid.uuid4().hex[:8])
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d, exist_ok=True)
    return d


def _write(root, rel, text):
    path = os.path.join(root, *rel.split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    return rel


# ── ① 全量基线：真跑编译器，miniprogram/ 的 .wxss 必须全绿 ────────────

def test_wxss_full_compile_passes():
    """现盘全部 .wxss 过一次官方编译器：rc 必须 0、必须真扫到件（空扫描域＝防线裸奔）。"""
    res = compile_tree(MP)
    assert not res["note"], "语法闸没能跑起来：%s" % res["note"]
    expected = 0
    for base, dirs, files in os.walk(MP):
        dirs[:] = [d for d in dirs if d not in ("node_modules", "miniprogram_npm", ".build")]
        expected += sum(1 for fn in files if fn.endswith(".wxss"))
    assert res["files"] == expected, (
        "扫描域对不上：编译器只看了 %d 件，域内实有 %d 件（排除目录或相对路径拼错会静默漏扫）"
        % (res["files"], expected))
    assert res["files"] >= 100, "扫描域塌了（%d 件）：miniprogram/ 的 .wxss 远多于此，先查根路径" % res["files"]
    assert not res["problems"], "wxss 语法错（官方编译器实测）：\n%s" % "\n".join(res["problems"])


def test_scan_domain_covers_pages_components_and_global():
    """扫描域必须同时覆盖 pages/ 与 components/ 的 .wxss 加全局 app.wxss（本闸的执法面）。"""
    comp, other = collect_wxss(MP)
    files = set(comp) | set(other)
    pages = [f for f in files if f.startswith("pages/")]
    components = [f for f in files if f.startswith("components/")]
    assert pages, "扫描域里没有 pages/ 的 .wxss——页级语法错照旧静默"
    assert components, "扫描域里没有 components/ 的 .wxss——组件级语法错照旧静默"
    assert "app.wxss" in files, "扫描域里没有 app.wxss（全局样式漏扫，且它的 @import 会失去解析表）"


# ── ② 探针：已知缺陷形态必须被抓（防守卫空壳） ──────────────────────

def test_accident_header_caught():
    """本次事故的档头原文（注释里那枚 `*/` 提前闭合块注释）必须被抓，并给出 文件:行:列。

    定位逐字锚＝`2:65`＋`pos 199`——与修复头 e9e1a022e 登记的老板实报读数一致，
    探针若哪天对不上，说明编译口径或事故文本变了，必须重新核实而不是放松断言。
    """
    d = _guard_tmpdir("accident")
    try:
        rel = _write(d, "pages/xprj/bill/detail.wxss", ACCIDENT_HEADER)
        res = compile_tree(d)
        assert not res["note"], "探针没能跑起编译器：%s" % res["note"]
        hits = [p for p in res["problems"] if rel in p]
        assert hits, "注释被 `*/` 提前闭合的语法错未被抓——守卫是空壳: %s" % res["problems"]
        assert hits[0].startswith(rel + ":2:65 "), "违规未给出事发行列定位: %s" % hits[0]
        assert "unexpected" in hits[0], "违规消息未含编译器原判词: %s" % hits[0]
        assert "pos 199" in hits[0], "违规字节位与事故读数（pos 199）不符: %s" % hits[0]
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_unterminated_rule_caught():
    """规则体没写完（缺右括号／声明无值）必须被抓（同族第二种语法错）。"""
    d = _guard_tmpdir("unterminated")
    try:
        rel = _write(d, "pages/probe/index.wxss", UNTERMINATED_RULE)
        res = compile_tree(d)
        assert any(rel in p for p in res["problems"]), (
            "残缺规则体未被抓——守卫是空壳: %s" % res["problems"])
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_clean_probe_root_passes():
    """合法写法不得误报（滥杀的守卫会逼人绕过守卫）。"""
    d = _guard_tmpdir("clean")
    try:
        _write(d, "pages/probe-a/index.wxss", CLEAN_RULE)
        _write(d, "components/s-probe/index.wxss", CLEAN_RULE)
        res = compile_tree(d)
        assert not res["note"] and not res["problems"], (
            "合法 wxss 被判语法错: %s" % (res["problems"] or res["note"]))
        assert res["files"] == 2, "探针根应扫到 2 件，实扫 %d 件" % res["files"]
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ── ③ 口径自证：全量一次编译，禁逐件单跑 ──────────────────────────

def test_full_list_resolves_import_but_single_file_does_not():
    """@import 靠「整表文件列表」解析：全量口径绿、逐件单跑红——守卫必须走前者。

    这条同时把「app.wxss 逐件单跑报 `path styles/themes/index.wxss not found`」登记为
    **非缺陷**（修复头 e9e1a022e 的对照读数）：谁把本闸改成逐件跑，这里先红。
    """
    d = _guard_tmpdir("import")
    try:
        _write(d, "app.wxss", '@import "styles/themes/index.wxss";\n.app-root { color: red; }\n')
        _write(d, "styles/themes/index.wxss", ".theme { color: blue; }\n")
        full = compile_tree(d)
        assert not full["problems"], "全量口径下 @import 被判语法错（口径被改坏了？）: %s" % full["problems"]

        binary = compiler_binary()
        single = subprocess.run([binary, "-db", "-pc", "0", "app.wxss"], cwd=d, capture_output=True)
        assert single.returncode != 0, (
            "逐件单跑竟然也绿了（与实测不符）：本闸的全量口径保护失去意义，请复核编译器行为")
        assert b"not found" in single.stderr, (
            "逐件单跑的失败原因不是 @import 解析不到（实测应为 `path ... not found`）: %s"
            % single.stderr.decode("utf-8", "replace")[:200])
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ── ④ 失败面：跑不起来 / 扫到 0 件，一律判红，禁静默放行 ───────────

def test_missing_binary_is_failure_not_pass():
    """编译器二进制找不到＝红（禁把「没跑」报成「通过」，同 R5 甲口径）。"""
    d = _guard_tmpdir("nobin")
    try:
        _write(d, "pages/probe/index.wxss", CLEAN_RULE)
        res = compile_tree(d, binary=os.path.join(d, "nope", "wcsc-does-not-exist"))
        assert res["note"], "二进制缺失却返回了可通过的结果（note 为空）"
        assert res["problems"] == [] and res["rc"] is None
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_empty_scan_domain_is_failure_not_pass():
    """扫描域为空＝红（根路径或排除目录写错时，绝不返回「0 件通过」）。"""
    d = _guard_tmpdir("empty")
    try:
        res = compile_tree(d)
        assert res["files"] == 0
        assert res["note"], "扫描域 0 件却判通过——防线裸奔"
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_rc_zero_with_noisy_stderr_is_failure(monkeypatch):
    """编译器 rc=0 但 stderr 有内容＝红（现盘全量实测 stderr 为空，此条只钉口径）。"""
    import check_wxss_compile as mod

    class _FakeProc:
        returncode = 0
        stdout = b""
        stderr = b"warning: something the compiler decided to say"

    d = _guard_tmpdir("noisy")
    try:
        _write(d, "pages/probe/index.wxss", CLEAN_RULE)
        monkeypatch.setattr(mod.subprocess, "run", lambda *a, **k: _FakeProc())
        res = compile_tree(d)
        assert res["problems"], "rc=0＋stderr 有噪声却被判通过——违反 fail-closed 口径"
    finally:
        shutil.rmtree(d, ignore_errors=True)


# ── ⑤ CLI 接线（run-miniprogram-tests.sh 的前置闸用的就是它） ──────

def test_cli_returns_zero_for_repo(capsys):
    """CLI 对现盘 miniprogram 必须退 0 并打印件数（乙＝MP 测试链前置的调用形态）。"""
    rc = main(["--root", MP])
    cap = capsys.readouterr()
    assert rc == 0, "现盘 wxss 全量编译 CLI 未退 0：%s" % cap.err
    assert "OK" in cap.out and "件" in cap.out, "CLI 成功输出缺少件数读数: %r" % cap.out


def test_cli_returns_one_for_violation(capsys):
    """CLI 对坏件必须退 1，且把 文件:行:列 打到 stderr（乙＝MP 测试链前置靠它给人看原因）。"""
    d = _guard_tmpdir("cli")
    try:
        rel = _write(d, "pages/xprj/bill/detail.wxss", ACCIDENT_HEADER)
        rc = main(["--root", d])
        cap = capsys.readouterr()
        assert rc == 1, "坏件 CLI 竟退了 0"
        assert rel in cap.err and ":2:65" in cap.err, "CLI 未点文件名与行列: %r" % cap.err
    finally:
        shutil.rmtree(d, ignore_errors=True)
