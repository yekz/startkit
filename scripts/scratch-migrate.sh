#!/usr/bin/env bash
# scratch-migrate.sh — 净 scratch 库跑全链 `migration:run` ＋ `schema.ts` 还原断言（WB34，2026-10-16）。
#
# 钉的本体（原「从零建库第二枚」行旁生疑点①，随行归档后按老板令「按你推荐的修复」落地）：
#   `migration:run` 末尾会按「刚迁完的那颗库」自动跑 lucid `schema:generate`
#   （node_modules/@adonisjs/lucid/build/commands/migration/run.js:70 实证）整份再生
#   `server/database/schema.ts` ⇒ 「跑一次建库跑链就会脏一份受控生成物」。本脚本把
#   候选修法固化成常驻入口＝**建库类跑链一律只对净 scratch 库跑，跑后 schema.ts 强制
#   还原并断言还原成功**，另有链完成度对账（`tools/check_migration_chain.py
#   --expect-full`，真库形状）与 scratch 库残留复核两道收尾闸。
#
# 安全闸分两层且相互独立（与 scripts/schema-gen-clean.sh 同款纪律）：
#   1. 入口 validate_scratch_name()：库名只允许 test_*/scratch_* 命名域；共享 dev 库
#      `app` 字面名硬拒，且早于 server/.env 读取。
#   2. 执行腿 sql_guard()：一切 CREATE/DROP 只许打在命名域库名上（拒绝时直接退出，
#      禁把变量插值进非命名域库）。
#
# 用法：
#   bash scripts/scratch-migrate.sh [--scratch <test_db>] [--keep-scratch] [--dry-run]
#     --scratch      scratch 库名（默认 test_migration_scratch，须在 test_*/scratch_* 命名域）
#     --keep-scratch 跑完不 drop（供表名级差集等取证；用完手动 DROP，残留自负）
#     --dry-run      只打印将执行的步骤，零连库
# 退出码：0 绿／4 用法或闸拒绝／5 跑链失败或还原断言失败／6 对账未绿／7 scratch 残留
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRATCH="test_migration_scratch"
KEEP_SCRATCH=0
DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --scratch) SCRATCH="$2"; shift 2 ;;
    --keep-scratch) KEEP_SCRATCH=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "未知参数：$1"; exit 4 ;;
  esac
done

# BEGIN-VALIDATE
validate_scratch_name() { # 第一层闸（入口）：只校验命名域，不依赖 .env
  local n="$1"
  if [ "$n" = "app" ]; then
    echo "闸①拒绝：共享 dev 库 app 禁作 scratch（字面名硬拒）"; return 1
  fi
  case "$n" in
    test_*|scratch_*) ;;
    *) echo "闸①拒绝：库名须 test_*/scratch_* 命名域：$n"; return 1 ;;
  esac
  if ! [[ "$n" =~ ^[A-Za-z0-9_]+$ ]]; then
    echo "闸①拒绝：库名只允许字母数字下划线：$n"; return 1
  fi
  return 0
}
# END-VALIDATE

# BEGIN-SQLGUARD
sql_guard() { # 第二层闸（执行腿）：判据自含（不委托闸①），与闸①互证非空壳
  local n="$1"
  if [ "$n" = "app" ]; then
    echo "闸②拒绝：共享 dev 库 app 禁写禁删"; return 1
  fi
  case "$n" in
    test_*|scratch_*) ;;
    *) echo "闸②拒绝：写/删只允许 test_*/scratch 命名域：$n"; return 1 ;;
  esac
  if ! [[ "$n" =~ ^[A-Za-z0-9_]+$ ]]; then
    echo "闸②拒绝：库名只允许字母数字下划线：$n"; return 1
  fi
  return 0
}
# END-SQLGUARD

validate_scratch_name "$SCRATCH" || exit 4
sql_guard "$SCRATCH" || exit 4

# 读 server/.env 的连库凭据（只读；本脚本零写 dev 库——跑链目标库由 DB_DATABASE 环境变量
# 覆盖为 $SCRATCH，dotenv 不覆盖已存在的 process.env，故 .env 的 DB_DATABASE 不会生效）
ENVF="$ROOT/server/.env"
envval() { grep -E "^$1=" "$ENVF" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r'; }
DB_HOST="$(envval DB_HOST)"; [ -n "$DB_HOST" ] || DB_HOST=127.0.0.1
DB_PORT="$(envval DB_PORT)"; [ -n "$DB_PORT" ] || DB_PORT=3306
DB_USER="$(envval DB_USER)"
DB_PASS="$(envval DB_PASSWORD)"
# mysql 客户端多候选探测（双端兼容，范式＝deploy.sh 的 uname -s 分平台候选）：
#   PATH 直取 → macOS homebrew 单点回落 → Windows Git Bash 下 Program Files glob。
#   禁裸 `command -v mysql || echo <mac 路径>`——Windows 上该回显路径永不存在，
#   实测 rc=4「找不到 mysql 客户端」（2026-11-04 Windows 原生全量）。
MYSQL_BIN="$(command -v mysql || true)"
if [ -z "$MYSQL_BIN" ]; then
  case "$(uname -s)" in
    Darwin)
      [ -x /opt/homebrew/opt/mysql@8.0/bin/mysql ] && MYSQL_BIN=/opt/homebrew/opt/mysql@8.0/bin/mysql
      ;;
    MINGW*|MSYS*|CYGWIN*)
      for _cand in "/c/Program Files/MySQL/MySQL Server "*/bin/mysql.exe \
                   "/mnt/c/Program Files/MySQL/MySQL Server "*/bin/mysql.exe; do
        if [ -x "$_cand" ]; then MYSQL_BIN="$_cand"; break; fi
      done
      ;;
  esac
fi
[ -n "$MYSQL_BIN" ] && [ -x "$MYSQL_BIN" ] || { echo "找不到 mysql 客户端"; exit 4; }

SCHEMA_TS="$ROOT/server/database/schema.ts"
[ -f "$SCHEMA_TS" ] || { echo "缺 $SCHEMA_TS"; exit 4; }
# sha 双端兼容：GNU coreutils 的 sha256sum（Linux/MSYS Git Bash 在 /usr/bin）优先，
# 回落 macOS 自带 shasum（/usr/bin/shasum）。禁裸写 shasum——Git Bash **非登录** shell 的
# PATH 不含 /usr/bin/core_perl，实测 rc=127「shasum: command not found」
# （2026-11-04 Windows 原生全量被 tests/test_scratch_migrate_guard.py 当场抓住）。
sha() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  else
    echo "找不到 sha256 工具（sha256sum／shasum 两形皆缺）" >&2
    exit 4
  fi
}
TS_BEFORE="$(sha "$SCHEMA_TS")"
# schema.ts 跑前若已带未提交编辑（并行会话工作树常态），还原不得用 git checkout 吞掉他人 WIP：
# 改走内容级备份/回拷；跑前干净才允许 git checkout 路径。
GIT_DIRTY_BEFORE="$(cd "$ROOT" && git status --porcelain server/database/schema.ts)"
BACKUP_TS=""
if [ -n "$GIT_DIRTY_BEFORE" ]; then
  # 模板的 X 必须落在末尾：BSD mktemp（macOS）不认 `…_XXXXXX.ts`，会按字面名建一份固定文件，
  # 第二次跑即 `File exists` 直接撞死；GNU mktemp（Linux/Git Bash）同样报 invalid template。
  BACKUP_TS="$(mktemp "${TMPDIR:-/tmp}/schema_ts_before_XXXXXX")"
  cp "$SCHEMA_TS" "$BACKUP_TS"
fi

restore_schema_ts() { # 还原＋断言（本脚本的核心执法面，任何失败路径都必须经过它）
  local rc=0
  if [ -n "$BACKUP_TS" ]; then
    cp "$BACKUP_TS" "$SCHEMA_TS"
    rm -f "$BACKUP_TS" # 备份件用完即销；变量留着当「跑前脏」标记，供下面还原断言分支判形
  else
    (cd "$ROOT" && git checkout -- server/database/schema.ts) || rc=1
  fi
  local after
  after="$(sha "$SCHEMA_TS")"
  if [ "$after" != "$TS_BEFORE" ] || [ $rc -ne 0 ]; then
    echo "闸③红：schema.ts 还原断言失败（跑前 sha=${TS_BEFORE}／还原后 sha=${after}）"; return 1
  fi
  if [ -z "$BACKUP_TS" ] && [ -n "$(cd "$ROOT" && git status --porcelain server/database/schema.ts)" ]; then
    echo "闸③红：schema.ts 还原后工作树仍脏"; return 1
  fi
  echo "[还原断言] schema.ts 已还原至跑前形状（sha ${TS_BEFORE}）✅"
}

if [ "$DRY_RUN" = 1 ]; then
  echo "[dry-run] ① CREATE DATABASE \`$SCRATCH\`"
  echo "[dry-run] ② cd server && DB_DATABASE=$SCRATCH npx tsx ace.ts migration:run"
  echo "[dry-run] ③ 对账 tools/check_migration_chain.py --rows-tsv - --expect-full"
  echo "[dry-run] ④ schema.ts 还原断言（跑前 sha ${TS_BEFORE}；跑前工作树状态：${GIT_DIRTY_BEFORE:-干净}）"
  echo "[dry-run] ⑤ DROP DATABASE \`$SCRATCH\`＋残留复核（--keep-scratch 时跳过）"
  # 写成 if 而非 `[ -n … ] && rm`：后者在跑前干净时整条返回 1，`set -e` 会把 exit 0 抢掉。
  if [ -n "$BACKUP_TS" ]; then rm -f "$BACKUP_TS"; fi # 备份件自销，禁留 TMPDIR
  exit 0
fi

run_sql() { MYSQL_PWD="$DB_PASS" "$MYSQL_BIN" -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -e "$1"; }

# ① 建库
sql_guard "$SCRATCH" && run_sql "CREATE DATABASE IF NOT EXISTS \`$SCRATCH\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"

# ② 跑链（目标库＝$SCRATCH；任一失败路径先还原 schema.ts 再退出）
RUN_RC=0
( cd "$ROOT/server" && DB_DATABASE="$SCRATCH" npx tsx ace.ts migration:run ) || RUN_RC=$?
if [ "$RUN_RC" -ne 0 ]; then
  restore_schema_ts || true
  echo "闸④红：migration:run rc=$RUN_RC（schema.ts 已还原）"; exit 5
fi

# 跑后 schema.ts 形状读数（供取证：净库 fresh 形状 vs 在册面差量），随即还原
FRESH_SHAPE_DIFF="$(cd "$ROOT" && git diff --numstat -- server/database/schema.ts || true)"
restore_schema_ts || exit 5

# ③ 链完成度对账（真库形状：--expect-full＝整链必须落完；连库只读 SELECT）
if ! MYSQL_PWD="$DB_PASS" "$MYSQL_BIN" -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -N -B "$SCRATCH" \
      -e "SELECT \`name\` FROM adonis_schema" \
    | python3 "$ROOT/tools/check_migration_chain.py" --rows-tsv - --expect-full; then
  echo "闸⑤红：跑后链对账未绿（见上方未应用清单）"; exit 6
fi

# ④ drop＋残留复核（--keep-scratch 时跳过，交取证人手动清）
if [ "$KEEP_SCRATCH" = 1 ]; then
  echo "[--keep-scratch] scratch 库 \`$SCRATCH\` 已保留，取证后请手动 DROP"
else
  run_sql "DROP DATABASE IF EXISTS \`$SCRATCH\`"
  if run_sql "SHOW DATABASES LIKE '$SCRATCH'" | grep -q "$SCRATCH"; then
    echo "闸⑥红：scratch 库 \`$SCRATCH\` drop 后仍残留"; exit 7
  fi
fi

echo "✅ 净库跑链收口：migration:run rc=0／对账 --expect-full 绿／schema.ts 还原断言过／scratch 已清（保留=${KEEP_SCRATCH}）"
[ -z "$FRESH_SHAPE_DIFF" ] || echo "[读数] 净库 fresh 形状 vs 在册 schema.ts numstat：$FRESH_SHAPE_DIFF"
