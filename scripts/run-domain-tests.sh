#!/usr/bin/env bash
# run-domain-tests.sh —— 业务域定向回归的统一入口（2026-10-01 建）。
#
# 为什么需要它：pre-commit 的门禁判定与「人/agent 手动跑域回归」必须**同一份逻辑**，
# 否则「我本地跑绿了」与「门禁跑绿了」是两件事（本仓已有 run-guard-tests.py 同款设计原则）。
# 本脚本自己不实现任何裁剪规则——规则唯一实现在 scripts/git-hooks/domain_scope.py，
# 域数据唯一来源在 canon.d/test-domains.yaml。
#
# 用法：
#   bash scripts/run-domain-tests.sh --staged              # 自动判定：由 staged 推断命中域与档位
#   bash scripts/run-domain-tests.sh --domain item --dry-run
#   bash scripts/run-domain-tests.sh --domain process      # 工程流程域（K4 降档族 21 份，纯 pytest，Node 侧跳过）
#   bash scripts/run-domain-tests.sh --all                 # 全量（等价传统门禁的三条命令；含降档族，pytest 腿带 TEST_FULL_FACE=1）
#   bash scripts/run-domain-tests.sh --list                # 列域与成员文件数
#
# 档位口径（2026-11-06 K4）：F7 工程流程族已从「默认全量面」降档（tests/conftest.py 对目录口径
# `pytest tests/` 默认剔除，显式点名文件不受影响）；本脚本 --all 与 --domain process 都能跑回它。
#
# 退出码：0 = 全部通过 / 无待跑；非零 = 任一子命令失败（fail-closed，可直接接 CI）。
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# ── 解释器探测（禁写死平台路径；与 scripts/git-hooks/pre-commit 同策略：优先项目托管 venv）──
_find_py() {
  local c
  for c in \
    "$HOME/.workbuddy/binaries/python/envs/default/bin/python3" \
    "$REPO_ROOT/.venv/bin/python3" \
    "$REPO_ROOT/venv/bin/python3" \
    "python3" \
    "python"; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c "import yaml" >/dev/null 2>&1; then
      echo "$c"; return 0
    fi
  done
  # 无 pyyaml 的解释器仍可用（domain_scope 会在缺 yaml 时明确报错）
  command -v python3 2>/dev/null || command -v python 2>/dev/null || echo "python3"
}
PY="$(_find_py)"

# ── 参数 ──
MODE=""; DOMAIN=""; DRY=0; EMIT_DIR="$REPO_ROOT/scripts/tmp/gate-scope"
while [ $# -gt 0 ]; do
  case "$1" in
    --staged) MODE="staged" ;;
    --domain) MODE="domain"; DOMAIN="${2:-}"; shift ;;
    --all) MODE="all" ;;
    --list) MODE="list" ;;
    --dry-run) DRY=1 ;;
    --emit-dir) EMIT_DIR="${2:-}"; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "[domain-tests] 未知参数：$1" >&2; exit 2 ;;
  esac
  shift
done

case "$MODE" in
  list) exec "$PY" scripts/git-hooks/domain_scope.py --list ;;
  "") echo "[domain-tests] 用法：--staged | --domain <域> | --all | --list [--dry-run]" >&2; exit 2 ;;
esac

# ── 判定 ──
FAIL=0
run() {
  if [ "$DRY" = "1" ]; then
    echo "  [dry-run] $*"
  else
    "$@"
  fi
}

if [ "$MODE" = "all" ]; then
  JAPA_MODE="full"; MP_MODE="full"; PYTEST_FILES="FULL"
  echo "[domain-tests] 全量模式（四系统按门禁口径全跑；pytest 腿含 K4 降档族）"
elif [ "$MODE" = "domain" ]; then
  if [ -z "$DOMAIN" ]; then echo "[domain-tests] --domain 需要一个域名" >&2; exit 2; fi
  # 纯 pytest 域（japa/mp 皆空、pytest_extra 非空，现仅 process）：Node 侧两腿直接跳过——
  # 其 triggers 若命中 full_triggers 文件会合成出「全量 Japa/MP」，对本域毫无信息量，禁付该账。
  PY_ONLY="$("$PY" - "$DOMAIN" <<'PYEOF'
import os, sys
sys.path.insert(0, os.path.join(os.getcwd(), "scripts", "git-hooks"))
import domain_scope as ds
spec = ds.load_domains()["domains"].get(sys.argv[1]) or {}
print("1" if (not spec.get("japa") and not spec.get("mp") and spec.get("pytest_extra")) else "0")
PYEOF
)" || { echo "[domain-tests] 域名无效：$DOMAIN" >&2; exit 3; }
  if [ "$PY_ONLY" = "1" ]; then
    JAPA_MODE="skip"; MP_MODE="skip"; PYTEST_FILES="DOMAIN"
    echo "[domain-tests] 纯 pytest 域 ${DOMAIN}：跳过 Japa/MP 两腿"
  else
  STAGED_FOR_DOMAIN="$("$PY" - "$DOMAIN" <<'PYEOF'
import os, sys
sys.path.insert(0, os.path.join(os.getcwd(), "scripts", "git-hooks"))
import domain_scope as ds
table = ds.load_domains()
key = sys.argv[1]
if key not in table["domains"]:
    sys.stderr.write("未知域：%s（可用：%s）\n" % (key, ", ".join(sorted(table["domains"]))))
    sys.exit(3)
tracked = sorted(ds._git_ls_files())
# 用「该域全部 triggers 命中文件」合成 staged —— 走与 --staged 完全相同的判定路径，
# 保证「显式指定」与「自动判定」不可能给出两套口径。
for p in ds.expand_globs(table["domains"][key]["triggers"], tracked):
    print("M\t" + p)
PYEOF
)"
  if [ $? -ne 0 ]; then echo "[domain-tests] 域名无效：$DOMAIN" >&2; exit 3; fi
  STAGED_STATUS="$(printf '%s' "$STAGED_FOR_DOMAIN" | paste -sd, -)" \
    "$PY" scripts/git-hooks/domain_scope.py --staged --emit-dir "$EMIT_DIR" || exit 3
  JAPA_MODE="$(cat "$EMIT_DIR/japa_mode.txt")"; MP_MODE="$(cat "$EMIT_DIR/mp_mode.txt")"
  PYTEST_FILES="DOMAIN"
  fi
else
  "$PY" scripts/git-hooks/domain_scope.py --staged --emit-dir "$EMIT_DIR" || exit 3
  JAPA_MODE="$(cat "$EMIT_DIR/japa_mode.txt")"; MP_MODE="$(cat "$EMIT_DIR/mp_mode.txt")"
  PYTEST_FILES="DOMAIN"
fi

# ── 域内 pytest 附加（只增不减；pytest 侧守卫层仍由 pytest_scope.py 负责，不在此处重做）──
_domain_pytest_files() {
  "$PY" - "$EMIT_DIR/meta.json" "$DOMAIN" <<'PYEOF'
import json, os, sys
sys.path.insert(0, os.path.join(os.getcwd(), "scripts", "git-hooks"))
import domain_scope as ds
meta_path, explicit = sys.argv[1], sys.argv[2]
table = ds.load_domains()
keys = [explicit] if explicit else json.load(open(meta_path, encoding="utf-8"))["domains"]
out = []
for k in keys:
    out += table["domains"].get(k, {}).get("pytest_extra", [])
for f in sorted(set(out)):
    if os.path.isfile(f):
        print(f)
PYEOF
}

# ── Japa ──
if [ "$JAPA_MODE" = "skip" ]; then
  echo "[domain-tests] Japa：跳过（无 server/ 改动）"
else
  if [ "$JAPA_MODE" = "full" ]; then
    echo "[domain-tests] Japa：全量（$(ls server/tests/*.spec.ts 2>/dev/null | wc -l | tr -d ' ') 个 spec）"
    JAPA_ENV=""
  else
    _N="$(grep -c . "$EMIT_DIR/japa.txt" 2>/dev/null || echo 0)"
    echo "[domain-tests] Japa：域内裁剪（${_N} 个 spec）"
    JAPA_ENV="$(paste -sd, "$EMIT_DIR/japa.txt")"
  fi
  if [ "$DRY" = "1" ]; then
    echo "  [dry-run] (cd server && JAPA_FILES=\"$JAPA_ENV\" npm run test:japa)"
  else
    if ! (cd server && JAPA_FILES="$JAPA_ENV" npm run test:japa); then FAIL=1; fi
  fi
fi

# ── 小程序逻辑 E2E ──
if [ "$MP_MODE" = "skip" ]; then
  echo "[domain-tests] 小程序 E2E：跳过（无小程序触发面）"
else
  if [ "$MP_MODE" = "full" ]; then
    echo "[domain-tests] 小程序 E2E：全量"
    if [ "$DRY" = "1" ]; then echo "  [dry-run] bash scripts/run-miniprogram-tests.sh"; else
      if ! bash scripts/run-miniprogram-tests.sh; then FAIL=1; fi
    fi
  else
    _MP_LIST="$(tr '\n' ' ' < "$EMIT_DIR/mp.txt")"
    echo "[domain-tests] 小程序 E2E：域内裁剪（$(grep -c . "$EMIT_DIR/mp.txt" 2>/dev/null || echo 0) 个文件）"
    if [ "$DRY" = "1" ]; then
      echo "  [dry-run] bash scripts/run-miniprogram-tests.sh $_MP_LIST"
    else
      # shellcheck disable=SC2086
      if ! bash scripts/run-miniprogram-tests.sh $_MP_LIST; then FAIL=1; fi
    fi
  fi
fi

# ── 域内 pytest 附加 ──
# --basetemp 落仓库盘（scripts/tmp/，$$ 保并发会话互不吞对方临时目录）：Windows 机上
# 默认 tmp 根在系统盘（如 C:），被测仓在别的盘（E:）时，凡 tmp_path 与仓库根做
# os.path.relpath／PATH 注入的守卫会拿到跨盘路径——test_conflict_marker_guard 直接
# ValueError、test_deploy_mp_lib 假 curl 因 PATH 失配超时 60s（2026-11-06 实测同型假红，
# 判据＝换 --basetemp 到仓库盘即绿）。同口径见 AGENTS.md「本机 pytest tmp 根目录属主冲突」条。
_BT="scripts/tmp/domain-pytest.$$.tmp"
if [ "$PYTEST_FILES" = "FULL" ]; then
  # K4 降档后 tests/conftest.py 对目录口径默认剔除工程流程域——--all 是全量一键入口，
  # 必须含它：TEST_FULL_FACE=1 关闭降档。
  echo "[domain-tests] pytest：全量（含 K4 降档的工程流程域，TEST_FULL_FACE=1）"
  if ! run env TEST_FULL_FACE=1 "$PY" -m pytest tests/ -q --basetemp="$_BT"; then FAIL=1; fi
else
  # tr -d '\r'：Windows Git Bash 下命令替换只剥 \n 不剥 \r，残留会让 pytest 报
  # 「file or directory not found」（路径尾部带回车符），2026-11-06 实测于 --domain process。
  _PY_FILES="$(_domain_pytest_files | tr -d '\r')"
  if [ -n "$_PY_FILES" ]; then
    echo "[domain-tests] pytest：域内附加 $(printf '%s\n' "$_PY_FILES" | grep -c .) 件"
    # shellcheck disable=SC2086
    if ! run "$PY" -m pytest $_PY_FILES -q --basetemp="$_BT"; then FAIL=1; fi
  else
    echo "[domain-tests] pytest：本域无附加项（规则守卫层由 pytest_scope.py 门禁负责）"
  fi
fi
rm -rf "$_BT"

if [ "$FAIL" != "0" ]; then
  echo "[domain-tests] ❌ 有子命令未通过" >&2
  exit 1
fi
echo "[domain-tests] ✅ 全部通过"
