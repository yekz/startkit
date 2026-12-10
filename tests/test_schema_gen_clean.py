"""schema-gen-clean.sh 形态守卫（待办行 43 老板 2026-10-13 裁「乙·四步固化脚本」）。

判据口径：本守卫只判脚本形态与安全闸行为，**不连任何 MySQL**（常驻闸门不得依赖
dev 库在线；真连库的四步由人按需手跑，产物判据见脚本 ③ 的 numstat 读数）。

覆盖：
  1. `bash -n` 语法零错。
  2. 安全闸拒连共享 dev 库 `app`（字面名硬拒，且早于 .env 读取）。
  3. 安全闸拒非 test_*/scratch 命名域库名、拒非法字符。
  4. 串味列剔除纯函数（strip_ddl + fix_trailing_comma）行为：命中列整行剔除、
     末列被剔时悬空逗号修好、按表作用域零误伤、空清单恒等。
  5. 双端探测分支齐备（uname -s 的 Darwin / Linux / MINGW|MSYS|CYGWIN 三支）。
  6. 产物落点与只读判据：git diff --numstat、临时件落在 scripts/tmp/、有 --dry-run。
  7. 禁自动提交生成物（不出现 git add/commit/push 调用行）、禁 sed -i 就地改。
  8. 「守卫的守卫」反例：把闸① validate_scratch_name 变异成恒真 `return 0`，
     --dry-run 下仍须被第二层 sql_guard 拦下（证明两层互证非空壳）。
"""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "schema-gen-clean.sh"
BASH = shutil.which("bash") or "bash"
AWK = shutil.which("awk") or "awk"


def src() -> str:
    return SCRIPT.read_text(encoding="utf-8")


def region(name: str, *, text: str | None = None) -> str:
    """抽取脚本里 BEGIN-<name> / END-<name> 哨兵间的可复用段（供纯函数单测与变异锚点）。"""
    body = text if text is not None else src()
    m = re.search(rf"# BEGIN-{name}\n(.*?)# END-{name}", body, re.S)
    assert m, f"缺 {name} 哨兵段（脚本须以哨兵暴露可核验的纯函数/安全闸）"
    return m.group(1)


def run_script(args: list[str], *, script: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        [BASH, str(script or SCRIPT), *args],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def run_file(path: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [BASH, str(path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


DDL = """CREATE TABLE `t1` (
  `id` int NOT NULL,
  `keep_col` varchar(60) COLLATE utf8mb4_bin NOT NULL,
  `poison_col` varchar(60) COLLATE utf8mb4_bin DEFAULT NULL,
  PRIMARY KEY (`id`)
);
CREATE TABLE `t2` (
  `id` int NOT NULL,
  `poison_col` varchar(60) COLLATE utf8mb4_bin DEFAULT NULL,
  `other` int DEFAULT NULL
);
CREATE TABLE `t3` (
  `id` int NOT NULL,
  `last` int DEFAULT NULL,
  `poison2` int DEFAULT NULL
);
"""


def harness(tmp_path: Path, pairs: str) -> Path:
    """把哨兵段抽成独立可执行 harness（LF 换行，避免 Windows CRLF 撞 bash 引号）。"""
    inp = tmp_path / "in.sql"
    inp.write_text(DDL, encoding="utf-8", newline="\n")
    sh = tmp_path / "strip-harness.sh"
    sh.write_text(
        "set -eo pipefail\n"
        + region("STRIP-DDL")
        + "\n"
        + region("FIX-COMMA")
        + f'\nstrip_ddl {pairs!r} < "{inp.as_posix()}" | fix_trailing_comma\n',
        encoding="utf-8",
        newline="\n",
    )
    return sh


def strip_output(tmp_path: Path, pairs: str) -> str:
    p = run_file(harness(tmp_path, pairs))
    assert p.returncode == 0, p.stderr
    return p.stdout.replace("\r\n", "\n")


# ── 1. 语法 ──
def test_bash_syntax_ok():
    p = subprocess.run([BASH, "-n", str(SCRIPT)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    assert p.returncode == 0, p.stderr


# ── 2/3. 安全闸拒连（不依赖 .env 在线、不连库） ──
def test_rejects_shared_dev_db_app():
    p = run_script(["--scratch", "app", "--dry-run"])
    assert p.returncode != 0, "共享 dev 库 app 必须被拒（R-28）"
    assert "app" in p.stdout + p.stderr


def test_rejects_non_scratch_namespaced_name():
    p = run_script(["--scratch", "public_app_db", "--dry-run"])
    assert p.returncode != 0, "非 test_*/scratch 命名域必须被拒"
    assert "命名域" in p.stdout + p.stderr


def test_rejects_illegal_chars():
    p = run_script(["--scratch", "test-db;DROP", "--dry-run"])
    assert p.returncode != 0, "库名须过字符白名单（禁注入面）"


def test_default_scratch_dry_run_green():
    p = run_script(["--dry-run"])
    assert p.returncode == 0, p.stdout + p.stderr
    assert "test_schema_gen_scratch" in p.stdout, "默认 scratch 库名须显式出声"
    for step in ("①", "②", "③", "④"):
        assert step in p.stdout, f"四步固化脚本缺第 {step} 步出声"


# ── 4. 串味列剔除纯函数 ──
def test_strip_ddl_removes_only_named_columns(tmp_path):
    out = strip_output(tmp_path, "t1.poison_col,t3.poison2")
    t1 = out.split("CREATE TABLE `t2`")[0]
    assert "`poison_col`" not in t1, "t1 串味列须整行剔除"
    assert "`keep_col`" in t1 and "`id`" in t1, "正常列零误伤"
    assert "`poison_col`" in out.split("CREATE TABLE `t2`")[1], "同名列不得跨表误剔（表级作用域）"
    assert "poison2" not in out, "t3 末位串味列须剔除"
    assert re.search(r"`last` int DEFAULT NULL\n\)", out), "末列被剔后悬空逗号须修好：\n" + out


def test_strip_ddl_empty_pairs_is_identity(tmp_path):
    out = strip_output(tmp_path, "")
    assert out == DDL, "空清单须为恒等变换"


def test_strip_ddl_keeps_other_tables_intact(tmp_path):
    out = strip_output(tmp_path, "t2.other")
    assert out.count("CREATE TABLE") == 3
    assert "`poison_col`" in out and "`poison2`" in out, "仅点名列被剔"
    assert "`other`" not in out


# ── 5. 双端探测 ──
def test_dual_platform_detection_branches_present():
    body = src()
    assert "uname -s" in body, "须运行时探测平台，禁写死单端路径"
    assert "Darwin)" in body, "缺 macOS BSD 分支"
    assert re.search(r"^\s+Linux\)", body, re.M), "缺 Linux/GNU 分支"
    assert "MINGW*" in body and "MSYS*" in body, "缺 Windows Git Bash 分支"
    assert "command -v" in body, "须先走 PATH 探测再退候选路径"


def test_no_sed_inplace_in_code():
    code = "\n".join(ln for ln in src().splitlines() if not ln.lstrip().startswith("#"))
    assert "sed -i" not in code, "禁 sed -i（BSD/GNU 语义分歧）；改写临时件"


# ── 6/7. 产物落点、判据、禁自动提交 ──
def test_artifact_and_judgement_plumbing():
    body = src()
    assert "diff --numstat" in body, "③ 步须以 git diff --numstat 出净 diff 判据"
    assert "server/database/schema.ts" in body, "判据目标须点名 schema.ts"
    assert "scripts/tmp" in body, "临时件须落 scripts/tmp/（铁律 3.3）"
    assert "--dry-run" in body, "须有无连库零写盘演练档"
    assert "--strip" in body and "--scratch" in body, "串味列与 scratch 库名须为显式入参"
    assert "SHOW DATABASES LIKE" in body, "④ drop 后须复核残留"


def test_never_auto_commits():
    code = "\n".join(ln for ln in src().splitlines() if not ln.lstrip().startswith("#"))
    assert not re.search(r"\bgit\s+(add|commit|push)\b", code), "禁自动提交生成物（交人核 ③ 读数）"
    assert "不自动提交" in src(), "须出声提示产物未提交"


def test_usage_header_range_matches_comment_block():
    p = run_script(["--help"])
    assert p.returncode == 0, p.stderr
    assert "--strip" in p.stdout and "--dry-run" in p.stdout, "usage 抽取须覆盖入参说明"
    assert "set -eo pipefail" not in p.stdout, "usage 行区间不得越界进代码"


# ── 8. 守卫的守卫 ──
def _mutated_script(body: str, tag: str) -> Path:
    """变异体须落在 scripts/tmp/ 下（脚本按 BASH_SOURCE 反推 REPO_ROOT；铁律 3.3 临时件位）。"""
    real = ROOT / "scripts" / "tmp"
    assert real.is_dir(), "变异体须写在实际仓内的 scripts/tmp/"
    f = real / f"schema-gen-clean-mutated-{tag}.sh"
    f.write_text(body, encoding="utf-8", newline="\n")
    return f


def test_guard_of_guard_stubbing_gate_one_is_still_caught():
    body = src()
    gate = region("SAFETY-GATE", text=body)
    mutated_body = body.replace(gate, "validate_scratch_name() { return 0; }\n")
    assert mutated_body != body, "变异锚点未命中，反例不成立"
    p = run_script(["--scratch", "public_app_db", "--dry-run"], script=_mutated_script(mutated_body, "g1"))
    assert p.returncode != 0, "闸①恒真后闸②（sql_guard）仍须拦下非命名域库"
    assert "安全闸" in p.stdout + p.stderr, p.stdout + p.stderr


def test_guard_of_guard_stubbing_gate_two_is_still_caught():
    body = src()
    gate = region("SQL-GUARD", text=body)
    mutated_body = body.replace(gate, "sql_guard() { :; }\n")
    assert mutated_body != body, "变异锚点未命中，反例不成立"
    p = run_script(["--scratch", "app", "--dry-run"], script=_mutated_script(mutated_body, "g2"))
    assert p.returncode != 0, "闸②恒真后入口字面 app 硬拒仍须生效"
    assert "app" in p.stdout + p.stderr, p.stdout + p.stderr


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))
