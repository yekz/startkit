#!/usr/bin/env bash
# schema-gen-clean.sh —— server/database/schema.ts 的「净库再生」常驻脚本
# （待办行 43 老板 2026-10-13 裁「乙·四步固化脚本」：保持共享 dev 库共库，但产物隔离。）
#
# 为什么需要：schema.ts 是生成物，只能由 AdonisJS 读活库产出（migration:run 与
# schema:generate 同一生成器）。共享 dev 库 app 被多会话并用时，对端 worktree
# 未合并的加列会被一并带进产物＝「串味列」；tests/test_schema_ts_freshness.py
# 按 canon ⇄ schema.ts 列集相等判据，带上串味列即红。
#
# 四步（＝WebP 方案 §2.2 第 4 步已验证姿势的固化）：
#   ① 结构克隆到净 scratch 库（mysqldump --no-data 只读取源库；按 --strip 行级剔除串味列）
#   ② 只对 scratch 出产物（DB_DATABASE=<scratch> npx tsx ace.ts schema:generate）
#   ③ 打印本批净 diff 判据（git diff --numstat server/database/schema.ts）交人核，绝不自动提交
#   ④ drop scratch 库并复核（SHOW DATABASES LIKE 复核残留，残留即红）
#
# 安全闸（在册 R-28 同族纪律）：
#   1. 写/建/删只允许 test_*／scratch 命名域的库名；
#   2. 共享 dev 库（server/.env 的 DB_DATABASE，现值 app）只作结构源的读腿，
#      绝不作写/建/删目标；字面库名 app 硬拒（不依赖 .env 是否可读）；
#   3. 闸分两层且相互独立：入口 validate_scratch_name() 与执行腿 sql_guard()
#      各自实现、不互调；任一层被变异成恒真，另一层仍拦（守卫的守卫判据）。
#
# 用法：
#   bash scripts/schema-gen-clean.sh [--scratch <test_db>] [--strip <table.column>]... [--dry-run]
#   --scratch  scratch 库名（默认 test_schema_gen_scratch，须在 test_*/scratch 命名域）
#   --strip    行级剔除串味列，可重复；真跑前把对端未合并列逐枚点名（判据见 ③ 的输出提示）
#   --dry-run  只打印执行计划（含两层安全闸复核），零连库零写盘
set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENV_FILE="${REPO_ROOT}/server/.env"
TMP_DIR="${REPO_ROOT}/scripts/tmp/schema-gen-clean"
SCRATCH="test_schema_gen_scratch"
DRY_RUN=0
STRIPS=()
CREATED_DB=0
DROPPED_DB=0

die() { echo "❌ $*" >&2; exit 1; }

usage() {
  sed -n '2,27p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# ── 平台探测（macOS BSD / Linux GNU / Windows Git Bash 三形；禁写死平台路径） ──
detect_client() {
  local name="$1" cand
  if command -v "${name}" >/dev/null 2>&1; then
    command -v "${name}"
    return 0
  fi
  case "$(uname -s)" in
    Darwin)
      for cand in /opt/homebrew/bin/"${name}" /usr/local/opt/mysql-client/bin/"${name}" /usr/local/bin/"${name}"; do
        [ -x "${cand}" ] && { echo "${cand}"; return 0; }
      done ;;
    Linux)
      for cand in /usr/bin/"${name}" /usr/local/bin/"${name}" /usr/local/mysql/bin/"${name}"; do
        [ -x "${cand}" ] && { echo "${cand}"; return 0; }
      done ;;
    MINGW*|MSYS*|CYGWIN*)
      for cand in /c/xampp/mysql/bin/"${name}".exe /c/mysql/bin/"${name}".exe /c/Program\ Files/MySQL/bin/"${name}".exe; do
        [ -x "${cand}" ] && { echo "${cand}"; return 0; }
      done ;;
  esac
  return 1
}

envval() { # 读 server/.env 的键值（去首尾双引号；本脚本只读不写 .env）
  local v
  v="$(sed -n "s/^${1}=//p" "${ENV_FILE}" | head -n 1)"
  v="${v%\"}"
  v="${v#\"}"
  printf '%s' "${v}"
}

# BEGIN-SAFETY-GATE
validate_scratch_name() { # 第一层闸（入口）：只校验命名域，不依赖 sql_guard
  if [[ ! "${SCRATCH}" =~ ^[A-Za-z0-9_]+$ ]]; then
    echo "闸①拒绝：scratch 库名只允许字母数字下划线：${SCRATCH}"; return 1
  fi
  if [[ "${SCRATCH}" == app ]]; then
    echo "闸①拒绝：scratch 不得是共享 dev 库 app（R-28）"; return 1
  fi
  if [[ -n "${ENV_DB:-}" && "${SCRATCH}" == "${ENV_DB}" ]]; then
    echo "闸①拒绝：scratch 不得等于 server/.env 的 DB_DATABASE（=${ENV_DB}，R-28）"; return 1
  fi
  if [[ ! "${SCRATCH}" =~ ^test_ && "${SCRATCH}" != *scratch* ]]; then
    echo "闸①拒绝：scratch 须在 test_*/scratch 命名域：${SCRATCH}"; return 1
  fi
  return 0
}
# END-SAFETY-GATE

# BEGIN-SQL-GUARD
sql_guard() { # 第二层闸（执行腿紧邻）：独立实现，不调 validate_scratch_name，两层互证
  local target="$1"
  if [[ ! "${target}" =~ ^[A-Za-z0-9_]+$ ]]; then
    die "安全闸：目标库名非法：${target}"
  fi
  if [[ "${target}" == app ]]; then
    die "安全闸：拒绝对共享 dev 库 app 写/建/删（R-28）"
  fi
  if [[ -n "${ENV_DB:-}" && "${target}" == "${ENV_DB}" ]]; then
    die "安全闸：拒绝对 server/.env 活库 ${ENV_DB} 写/建/删（R-28）"
  fi
  if [[ ! "${target}" =~ ^test_ && "${target}" != *scratch* ]]; then
    die "安全闸：${target} 不在 test_*/scratch 命名域，拒绝对其写/建/删"
  fi
}
# END-SQL-GUARD

# BEGIN-STRIP-DDL
strip_ddl() { # stdin＝DDL 文本，$1＝逗号分隔的 table.column 清单；剔除命中列的整行定义
  local pairs="$1"
  awk -v strips="${pairs}" '
    BEGIN {
      n = split(strips, arr, ",")
      for (i = 1; i <= n; i++) if (arr[i] != "") { split(arr[i], tc, "."); drop[tc[1] SUBSEP tc[2]] = 1 }
      tbl = ""
    }
    /^CREATE TABLE/ {
      tbl = $0
      sub(/^CREATE TABLE (IF NOT EXISTS )?`/, "", tbl)
      sub(/`.*/, "", tbl)
    }
    /^  `/ {
      col = $0
      sub(/^  `/, "", col)
      sub(/`.*/, "", col)
      key = tbl SUBSEP col
      if (key in drop) { next }
    }
    { print }
  '
}
# END-STRIP-DDL

# BEGIN-FIX-COMMA
fix_trailing_comma() { # 被剔列恰为子句表末项时，收尾行的悬空逗号会撞 MySQL 语法错，拆掉它
  awk '
    NR == 1 { prev = $0; next }
    {
      if ($0 ~ /^\)/ && prev ~ /,$/) sub(/,$/, "", prev)
      print prev
      prev = $0
    }
    END { if (NR > 0) print prev }
  '
}
# END-FIX-COMMA

run_sql() { # run_sql <目标库> <SQL>：一切建/删/改库腿必经此口（两层闸在 dry-run 下同样复核）
  local target="$1" sql="$2"
  sql_guard "${target}"
  if [ "${DRY_RUN}" = 1 ]; then
    echo "[dry-run] ${MYSQL_BIN:-mysql} -h <host> -P <port> -u <user> -e \"${sql}\""
    return 0
  fi
  MYSQL_PWD="${DB_PASS}" "${MYSQL_BIN}" -h "${DB_HOST}" -P "${DB_PORT}" -u "${DB_USER}" \
    --default-character-set=utf8mb4 -e "${sql}" >/dev/null
}

cleanup() { # 异常退出兜底：只回收本脚本创建的 scratch 库（同样过 sql_guard）
  local rc=$?
  if [ "${CREATED_DB}" = 1 ] && [ "${DROPPED_DB}" != 1 ] && [ "${DRY_RUN}" != 1 ]; then
    echo "⚠️ 回滚腿：异常退出（rc=${rc}），回收 scratch 库 ${SCRATCH}"
    run_sql "${SCRATCH}" "DROP DATABASE IF EXISTS \`${SCRATCH}\`" || true
  fi
  exit "${rc}"
}
trap cleanup EXIT

# ── 参数解析 ──
while [ $# -gt 0 ]; do
  case "$1" in
    --scratch) [ $# -ge 2 ] || die "--scratch 需要库名"; SCRATCH="$2"; shift 2 ;;
    --strip)   [ $# -ge 2 ] || die "--strip 需要 table.column"; STRIPS+=("$2"); shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（--help 看用法）" ;;
  esac
done

if [[ "${SCRATCH}" == app ]]; then
  echo "❌ 安全闸：scratch 硬禁为共享 dev 库 app（R-28，闸在 .env 读取之前，恒生效）" >&2
  exit 1
fi

# ── 读取连接配置（.env 只读；dry-run 下缺失不致命，仅少了 ENV_DB 比对） ──
DB_HOST=""; DB_PORT="3306"; DB_USER=""; DB_PASS=""; ENV_DB=""
if [ -f "${ENV_FILE}" ]; then
  DB_HOST="$(envval DB_HOST)"
  DB_PORT="$(envval DB_PORT)"
  DB_USER="$(envval DB_USER)"
  DB_PASS="$(envval DB_PASSWORD)"
  ENV_DB="$(envval DB_DATABASE)"
elif [ "${DRY_RUN}" != 1 ]; then
  die "缺 server/.env（先跑 bash scripts/bootstrap-dev.sh 备环境）"
fi

validate_scratch_name || exit 1
if [[ -n "${ENV_DB}" && "${ENV_DB}" != "app" && "${SCRATCH}" == "${ENV_DB}" ]]; then
  die "闸①拒绝：scratch 不得等于 .env 活库 ${ENV_DB}（R-28）"
fi

MYSQL_BIN="$(detect_client mysql || true)"
MYSQLDUMP_BIN="$(detect_client mysqldump || true)"
if [ "${DRY_RUN}" != 1 ]; then
  [ -n "${MYSQL_BIN}" ] || die "找不到 mysql 客户端（uname -s=$(uname -s) 的平台候选路径均未命中，见 detect_client）"
  [ -n "${MYSQLDUMP_BIN}" ] || die "找不到 mysqldump 客户端（见 detect_client）"
fi

PAIRS="$(printf '%s,' "${STRIPS[@]+"${STRIPS[@]}"}")"
PAIRS="${PAIRS%,}"
SCHEMA_REL="server/database/schema.ts"
WORK_DIR="${TMP_DIR}/${SCRATCH}"

echo "=== schema-gen-clean｜scratch=${SCRATCH}｜源库=${ENV_DB:-<未读 .env>}｜strip=[${PAIRS}]｜dry-run=${DRY_RUN} ==="

if [ "${DRY_RUN}" != 1 ]; then
  mkdir -p "${WORK_DIR}"
fi
STRUCT_SQL="${WORK_DIR}/structure.sql"

# ── ① 结构克隆 dev→scratch（源库只读腿；FK 检查关掉后整灌） ──
echo "── ① 结构克隆到 scratch（源库仅 --no-data 读腿，零写源库）"
run_sql "${SCRATCH}" "DROP DATABASE IF EXISTS \`${SCRATCH}\`"
run_sql "${SCRATCH}" "CREATE DATABASE \`${SCRATCH}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin"
CREATED_DB=1
if [ "${DRY_RUN}" = 1 ]; then
  echo "[dry-run] ${MYSQLDUMP_BIN:-mysqldump} -h <host> -P <port> -u <user> --no-data --skip-comments ${ENV_DB} | strip_ddl [${PAIRS}] | fix_trailing_comma > ${SCHEMA_REL%.ts}…/structure.sql"
  echo "[dry-run] 结构灌入：(echo 'SET FOREIGN_KEY_CHECKS=0;'; cat structure.sql) | ${MYSQL_BIN:-mysql} … ${SCRATCH}"
else
  RAW_SQL="${WORK_DIR}/structure.raw.sql"
  MYSQL_PWD="${DB_PASS}" "${MYSQLDUMP_BIN}" -h "${DB_HOST}" -P "${DB_PORT}" -u "${DB_USER}" \
    --no-data --skip-comments --default-character-set=utf8mb4 "${ENV_DB}" > "${RAW_SQL}" \
    || die "mysqldump 结构导出失败（源库读腿）"
  strip_ddl "${PAIRS}" < "${RAW_SQL}" | fix_trailing_comma > "${STRUCT_SQL}"
  rm -f "${RAW_SQL}"
  { echo "SET FOREIGN_KEY_CHECKS=0;"; cat "${STRUCT_SQL}"; } \
    | MYSQL_PWD="${DB_PASS}" "${MYSQL_BIN}" -h "${DB_HOST}" -P "${DB_PORT}" -u "${DB_USER}" \
        --default-character-set=utf8mb4 "${SCRATCH}" \
    || die "结构灌入 scratch 失败（净库档请先跑 npm run migration:run 追平 dev 库）"
fi

# ── ② 只对 scratch 出产物 ──
echo "── ② schema:generate 只读 scratch（写 server/database/schema.ts）"
if [ "${DRY_RUN}" = 1 ]; then
  echo "[dry-run] (cd server && DB_DATABASE=${SCRATCH} npx tsx ace.ts schema:generate)"
else
  ( cd "${REPO_ROOT}/server" \
    && DB_HOST="${DB_HOST}" DB_PORT="${DB_PORT}" DB_USER="${DB_USER}" DB_PASSWORD="${DB_PASS}" \
       DB_DATABASE="${SCRATCH}" npx tsx ace.ts schema:generate ) \
    || die "schema:generate 失败（检查 scratch 灌入是否完整）"
fi

# ── ③ 净 diff 判据（交人核；本脚本绝不 git add / git commit） ──
echo "── ③ 本批 schema.ts 净 diff 判据（人工核对：只应含本批列，出现对端串味列即回 ① 补 --strip 重跑）"
git -C "${REPO_ROOT}" diff --numstat -- "${SCHEMA_REL}"
echo "ℹ️ 判据读数如上；产物未提交、不自动提交。"

# ── ④ drop scratch 并复核 ──
echo "── ④ 回收 scratch 库并复核"
run_sql "${SCRATCH}" "DROP DATABASE IF EXISTS \`${SCRATCH}\`"
DROPPED_DB=1
if [ "${DRY_RUN}" != 1 ]; then
  LEFTOVER="$(echo "SHOW DATABASES LIKE '${SCRATCH}'" | \
    MYSQL_PWD="${DB_PASS}" "${MYSQL_BIN}" -h "${DB_HOST}" -P "${DB_PORT}" -u "${DB_USER}" 2>/dev/null || true)"
  [ -z "${LEFTOVER}" ] || die "drop 复核失败：库 ${SCRATCH} 仍在（${LEFTOVER}）"
  echo "✅ 复核通过：scratch 库 ${SCRATCH} 已删净"
else
  echo "[dry-run] 复核：SHOW DATABASES LIKE '${SCRATCH}' 期望空"
fi

echo "=== 完成（dry-run=${DRY_RUN}）。下一步＝人工核对 ③ 读数后自行提交 ==="
