#!/usr/bin/env bash
# =============================================================================
# 一键回滚入口（薄指路壳）
# 用途：把「回滚」指向唯一真实实现——ECS 蓝绿发布回退（nginx + PM2 + releases/<ts> 软链）
# 依据：docs/ops/发布与回滚.md、docs/ops/ECS蓝绿部署方案.md
#
# 用法：
#   bash scripts/rollback.sh                 # 打印回滚入口与当前发布目录
#   bash scripts/rollback.sh <deploy-ecs.sh rollback 的参数>   # 原样转发
#     例：bash scripts/rollback.sh rollback --to 20260827-100000
#
# 安全：本脚本不自建回滚逻辑，只做参数转发与入口提示，避免与 deploy-ecs.sh 双源漂移。
# =============================================================================
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_ECS="${DIR}/deploy-ecs.sh"

if [ ! -f "${DEPLOY_ECS}" ]; then
  echo "找不到 ${DEPLOY_ECS}，无法回滚。" >&2
  exit 1
fi

if [ "$#" -eq 0 ]; then
  cat <<'EOF'
=== 回滚入口 ===
生产（ECS 蓝绿）：
  bash scripts/deploy-ecs.sh rollback                      # 回滚到上一版（含 DB restore 选项）
  bash scripts/deploy-ecs.sh rollback --to 20260827-100000 # 回滚到指定版本
  当前发布目录：readlink -f /www/wwwroot/app/current

小程序（体验版/正式版）：走微信公众平台「版本管理」回退，见 docs/ops/发布与回滚.md。
EOF
  exit 0
fi

exec bash "${DEPLOY_ECS}" "$@"
