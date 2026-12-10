#!/usr/bin/env bash
# scripts/reset-db.sh — 一键重置数据库：wipe → migrate → seed
#
# 用法：
#   bash scripts/reset-db.sh        # 完整重置（wipe + migrate + seed + 验证）
#   bash scripts/reset-db.sh --wipe  # 只清空表（db:wipe）
#   bash scripts/reset-db.sh --fresh # wipe + migrate（不 seed）
#
# 环境：bash（macOS / Linux / Git Bash on Windows）

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_DIR="$ROOT/server"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; CYAN='\033[0;36m'; NC='\033[0m'
info()  { echo -e "${GREEN}[reset-db]${NC} $*"; }
warn()  { echo -e "${YELLOW}[reset-db]${NC} $*"; }
err()   { echo -e "${RED}[reset-db]${NC} $*"; }

STEP=0
total_steps() {
  case "${MODE:-all}" in
    --wipe)  echo 1 ;;
    --fresh) echo 2 ;;
    *)       echo 4 ;;
  esac
}
step() { STEP=$((STEP+1)); info "[$STEP/$(total_steps)] $*"; }

if [[ ! -d "$SERVER_DIR" ]]; then
  err "server/ 目录不存在: $SERVER_DIR"
  exit 1
fi

cd "$SERVER_DIR"

# ── 解析参数 ─────────────────────────────────────────────────────────────
MODE="${1:-all}"

case "$MODE" in
  --wipe)  DO_WIPE=1; DO_MIGRATE=0; DO_SEED=0; DO_VERIFY=0 ;;
  --fresh) DO_WIPE=1; DO_MIGRATE=1; DO_SEED=0; DO_VERIFY=0 ;;
  all|"")  DO_WIPE=1; DO_MIGRATE=1; DO_SEED=1; DO_VERIFY=1 ;;
  *)       echo "用法: bash scripts/reset-db.sh [--wipe|--fresh|all]"; exit 1 ;;
esac

trap 'err "第 $STEP 步失败，中止"' ERR

# ── 1. db:wipe ───────────────────────────────────────────────────────────
if [[ $DO_WIPE -eq 1 ]]; then
  step "db:wipe（删除所有表）"
  node ace db:wipe 2>&1 | tail -1
fi

# ── 2. migration:run ──────────────────────────────────────────────────────
if [[ $DO_MIGRATE -eq 1 ]]; then
  step "migration:run（建表）"
  node ace migration:run 2>&1 | tail -2
fi

# ── 3. db:seed ───────────────────────────────────────────────────────────
if [[ $DO_SEED -eq 1 ]]; then
  step "db:seed（造数，顺序由文件名前缀 01/02/03/04 固化）"
  node ace db:seed 2>&1 | tail -3
fi

# ── 4. 验证 ───────────────────────────────────────────────────────────────
if [[ $DO_VERIFY -eq 1 ]]; then
  step "验证关键表行数"
  echo ""
  mysql -u app -pdev123456 app -e "
    SELECT 'users' AS tbl, COUNT(*) AS cnt FROM users
    UNION ALL SELECT 'teams', COUNT(*) FROM teams
    UNION ALL SELECT 'schedules', COUNT(*) FROM schedules
    UNION ALL SELECT 'task_instances', COUNT(*) FROM task_instances
    UNION ALL SELECT 'form_schemas', COUNT(*) FROM form_schemas
    UNION ALL SELECT 'approval_tasks', COUNT(*) FROM approval_tasks;
  " 2>/dev/null | sed 's/^/  /'
fi

echo ""
info "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
info "✅ 完成"
info "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
