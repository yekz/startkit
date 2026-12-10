# -*- coding: utf-8 -*-
"""scratch-migrate.sh 形态守卫（WB34，疑点①执法面：建库跑链一律净临时库＋schema.ts 还原断言）。

判据口径：本守卫只判脚本形态与安全闸行为，**不连任何 MySQL**（常驻闸门不得依赖本地库在线；
真连库的跑链由人按需手跑，收口判据见脚本 ③ 的对账读数与 ④ 的还原断言输出）。

覆盖：
  1. `bash -n` 语法零错。
  2. 闸① validate_scratch_name：test_*/scratch_* 放行、共享 dev 库 `app` 字面名硬拒、
     非命名域与非法字符拒。
  3. 闸① 早于 server/.env 读取（拒 app 的判据必须在 envval 之前被调用＝不依赖 .env 在线）。
  4. 两层闸互证：把闸①变异成恒真，闸② sql_guard 仍须拦下 `app`（防单层空壳）。
  5. 还原断言面齐备：跑前 sha 记录、跑后 git checkout／内容级备份双路径（跑前脏树不吞
     他人 WIP）、还原后 sha 复核与工作树复核、失败路径（跑链 rc≠0）也先还原再退出。
  6. 跑链目标库由 `DB_DATABASE=$SCRATCH` 环境变量覆盖（.env 的 dev 库名不生效）。
  7. 收尾闸：链完成度对账（--rows-tsv - --expect-full）与 scratch 残留复核必须在位。
  8. `--dry-run` 存在且零连库（dry-run 分支与退出之间不出现 run_sql 调用）。
  9. 禁自动提交（不出现 git add/commit/push 调用行）。
"""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "scratch-migrate.sh"
BASH = shutil.which("bash") or "bash"


def src() -> str:
    return SCRIPT.read_text(encoding="utf-8")


def region(name: str, *, text: str | None = None) -> str:
    """抽取脚本里 BEGIN-<name> / END-<name> 哨兵间的可复用段（供纯函数单测与变异锚点）。"""
    body = text if text is not None else src()
    m = re.search(rf"# BEGIN-{name}\n(.*?)# END-{name}", body, re.S)
    assert m, f"缺 {name} 哨兵段（脚本须以哨兵暴露可核验的安全闸）"
    return m.group(1)


def run_script(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        [BASH, str(SCRIPT), *args], cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", timeout=60,
    )


def test_bash_syntax_clean():
    r = subprocess.run([BASH, "-n", str(SCRIPT)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


def test_validate_scratch_name_accepts_domain_and_rejects_app():
    body = region("VALIDATE")
    probe = body + """
for n in test_ok scratch_ok2; do validate_scratch_name "$n" || echo "FAIL:$n"; done
for n in app dev_app foo/bar "a;b" test-x; do
  validate_scratch_name "$n" 2>/dev/null && echo "FAIL:accepted:$n" || echo "REJECTED:$n"
done
"""
    r = subprocess.run([BASH, "-c", probe], capture_output=True, text=True)
    out = r.stdout
    assert "FAIL" not in out, out
    assert out.count("REJECTED:") == 5, out
    assert "REJECTED:app" in out, out


def test_japa_refusal_precedes_env_reading():
    """闸①必须在 server/.env 读取之前被调用（拒共享 dev 库不依赖 .env 在线/形状）。"""
    body = src()
    assert body.index("validate_scratch_name \"$SCRATCH\" || exit 4") < body.index("envval DB_HOST"), \
        "闸①调用点必须早于 .env 读取"


def test_second_layer_guard_stops_app_even_if_first_layer_mutated():
    """守卫的守卫：闸①变异成恒真后，闸② sql_guard 仍须拒 app（两层互证非空壳）。"""
    body = region("VALIDATE") + "\nvalidate_scratch_name() { return 0; }\n" + region("SQLGUARD")
    probe = body + """
sql_guard "app" 2>/dev/null && echo "FAIL:accepted" || echo "REJECTED:app"
sql_guard "test_ok" 2>/dev/null && echo "OK:test_ok" || echo "FAIL:rejected"
"""
    r = subprocess.run([BASH, "-c", probe], capture_output=True, text=True)
    assert "FAIL" not in r.stdout and "REJECTED:app" in r.stdout, r.stdout


def test_restore_assertion_surface_is_complete():
    body = src()
    assert "TS_BEFORE=\"$(sha \"$SCHEMA_TS\")" in body, "缺跑前 sha 记录"
    assert 'git checkout -- server/database/schema.ts' in body, "缺干净树的 git checkout 还原路径"
    assert "BACKUP_TS=\"$(mktemp" in body and 'cp "$BACKUP_TS" "$SCHEMA_TS"' in body, \
        "缺跑前脏树的内容级备份还原路径（git checkout 会吞并行会话 WIP）"
    assert "闸③红" in body and body.count("restore_schema_ts") >= 3, \
        "还原断言须在成功与失败（跑链 rc≠0）两条路径都被调用"


def test_run_targets_scratch_via_env_override():
    assert 'DB_DATABASE="$SCRATCH"' in src(), "跑链必须以环境变量覆盖目标库为 scratch"


def test_reconcile_and_residual_gates_present():
    body = src()
    assert "check_migration_chain.py" in body and "--expect-full" in body, "缺跑后链完成度对账"
    assert "SHOW DATABASES LIKE" in body and "闸⑥红" in body, "缺 scratch 残留复核"


def test_dry_run_makes_no_db_calls():
    body = src()
    m = re.search(r'if \[ "\$DRY_RUN" = 1 \]; then\n(.*?)\n\s*exit 0', body, re.S)
    assert m, "缺 --dry-run 分支"
    assert "run_sql" not in m.group(1), "dry-run 分支不得出现任何连库调用"
    assert "--dry-run" in body


def test_no_auto_commit():
    body = src()
    assert not re.search(r"\bgit (add|commit|push)\b", body), "脚本禁自动提交生成物"


def test_dry_run_executes_green():
    r = run_script(["--dry-run"])
    assert r.returncode == 0, (r.stdout, r.stderr)
    assert "[dry-run] ① CREATE DATABASE" in r.stdout, r.stdout
