"""`scripts/patch_knex.sh` 的落改与假绿守卫（待办 2026-10-09 P2「BSD 形态 sed 在 Linux 静默空转」）。

判据三条：
  1. 脚本体内不得出现 `sed -i`（BSD 要 `-i ''`、GNU 把 `''` 当脚本文件名，改不动还照打成功行）；
  2. 写入姿势＝临时文件整体替换，改完必须现查残留，残留即在非零出口停下（成功行只能出现在现查之后）；
  3. 行为级实证＝真跑一次 bash：目标文件内容必须逐字节换成 utf8mb4_bin，第二跑走「无需改」分支且幂等。

反形档＝把写入腿换成空操作的成功脚本，用同一条检测函数判出「打了成功行而文件未改」，
禁这条守卫只靠静态字符串自我安慰。
"""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "patch_knex.sh"
COMPILER_REL = Path("node_modules") / "knex" / "lib" / "dialects" / "mysql" / "query" / "mysql-querycompiler.js"
TARGET_LINE = "  builder._collation = 'COLLATE utf8_bin';\n"
PATCHED_LINE = "  builder._collation = 'COLLATE utf8mb4_bin';\n"


def bash() -> str:
    found = shutil.which("bash")
    if not found:
        pytest.fail("bash 不在 PATH（本守卫双端必跑，缺 bash 属环境未备而非用例可跳）")
    return found


def make_compiler(root: Path, relative: Path = COMPILER_REL) -> Path:
    target = root / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(TARGET_LINE, encoding="utf-8")
    return target


def run_script(cwd: Path, script: Path = SCRIPT) -> subprocess.CompletedProcess:
    return subprocess.run(
        [bash(), str(script)],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def fake_green(proc: subprocess.CompletedProcess, target: Path) -> bool:
    """成功行已出口而目标文件仍存 COLLATE utf8_bin＝假绿。"""
    claims_success = "patched" in proc.stdout and proc.returncode == 0
    still_unpatched = "COLLATE utf8_bin" in target.read_text(encoding="utf-8")
    return claims_success and still_unpatched


def test_script_body_forbids_sed_in_place():
    body = SCRIPT.read_text(encoding="utf-8")
    code = "\n".join(l for l in body.splitlines() if not l.lstrip().startswith("#"))
    assert not re.search(r"sed\s+-i", code), "patch_knex.sh 不得再用 sed -i（BSD/GNU 形态分裂＝Linux 侧空转）"


def test_script_verifies_before_claiming_success():
    body = SCRIPT.read_text(encoding="utf-8")
    assert body.count('grep -q "COLLATE utf8_bin"') == 2, "现查须两枚＝改前判在位＋改后判残留"
    check = body.rfind('grep -q "COLLATE utf8_bin"')
    fail = body.find("exit 1")
    success = body.find("Knex patched")
    assert check != -1 and fail != -1, "缺改后现查或非零出口"
    assert check < fail < success, "改后现查与出口必须排在成功行之前，否则报错也照打绿"


def test_patch_actually_rewrites_file_and_exits_zero(tmp_path):
    target = make_compiler(tmp_path)
    proc = run_script(tmp_path)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert not fake_green(proc, target)
    text = target.read_text(encoding="utf-8")
    assert PATCHED_LINE == text
    assert "COLLATE utf8_bin" not in text


def test_second_run_is_idempotent_and_no_longer_claims_patch(tmp_path):
    make_compiler(tmp_path)
    first = run_script(tmp_path)
    assert first.returncode == 0
    second = run_script(tmp_path)
    assert second.returncode == 0, second.stdout + second.stderr
    assert "无需改" in second.stdout
    assert "Knex patched" not in second.stdout


def test_first_candidate_wins_over_server_copy(tmp_path):
    target = make_compiler(tmp_path, COMPILER_REL)
    nested = tmp_path / "server" / COMPILER_REL
    nested.parent.mkdir(parents=True, exist_ok=True)
    nested.write_text(TARGET_LINE, encoding="utf-8")
    proc = run_script(tmp_path)
    assert proc.returncode == 0
    assert "COLLATE utf8_bin" not in target.read_text(encoding="utf-8")
    assert "COLLATE utf8_bin" in nested.read_text(encoding="utf-8"), "首候选命中后不得越界改 server/ 侧副本"


def test_missing_compiler_skips_with_zero_exit(tmp_path):
    proc = run_script(tmp_path)
    assert proc.returncode == 0
    assert "not found" in proc.stdout


def test_mutated_noop_write_is_caught(tmp_path):
    """反形：把写入腿换成空操作、成功行照打，同一条检测函数必须判出假绿。"""
    body = SCRIPT.read_text(encoding="utf-8")
    mutated = body.replace(
        'sed \'s/COLLATE utf8_bin/COLLATE utf8mb4_bin/g\' "${KNEX_COMPILER}" > "${TMP_PATCHED}"',
        'cp "${KNEX_COMPILER}" "${TMP_PATCHED}"',
    )
    mutated = mutated.replace('if grep -q "COLLATE utf8_bin" "${KNEX_COMPILER}"; then', "if false; then")
    assert mutated != body, "变异锚点失效（脚本文案改动后须同步本例）"
    bad_script = tmp_path / "patch_knex_bsd_form.sh"
    bad_script.write_text(mutated, encoding="utf-8")
    work = tmp_path / "work"
    work.mkdir()
    target = make_compiler(work)
    proc = run_script(work, bad_script)
    assert fake_green(proc, target), "变异脚本必须先打成功行且不改文件，否则本守卫的判据形同虚设"
