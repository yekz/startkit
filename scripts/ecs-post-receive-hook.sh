#!/bin/bash
# =============================================================================
# post-receive — Gitee webhook → ECS 自动部署
#
# 安装（在 ECS 上执行一次）：
#   1. 创建裸仓库:
#      mkdir -p /www/repos/app.git && cd /www/repos/app.git && git init --bare
#
#   2. 把本脚本复制为 hook:
#      cp scripts/ecs-post-receive-hook.sh /www/repos/app.git/hooks/post-receive
#      chmod +x /www/repos/app.git/hooks/post-receive
#
#   3. 本地添加 remote 并 push:
#      git remote add ecs /www/repos/app.git
#      git push ecs migrate/adonisjs
#
# 原理：每次 git push 到这个裸仓库 → hook 自动检出 → 调 deploy-ecs.sh
# =============================================================================
set -euo pipefail

APP_ROOT="/www/wwwroot/app"
BRANCH="migrate/adonisjs"
DEPLOY_SCRIPT="$APP_ROOT/scripts/deploy-ecs.sh"

while read oldrev newrev refname; do
  # 只处理目标分支
  if [ "$refname" != "refs/heads/$BRANCH" ]; then
    echo "[post-receive] 忽略非目标分支 $refname"
    continue
  fi

  echo "[post-receive] 收到 push → $newrev ($(git log -1 --format=%s $newrev 2>/dev/null || echo '?'))"

  # 确保 APP_ROOT 已初始化
  if [ ! -d "$APP_ROOT" ]; then
    echo "[post-receive] $APP_ROOT 不存在，先 init..."
    mkdir -p "$APP_ROOT"
  fi

  if [ ! -f "$DEPLOY_SCRIPT" ]; then
    echo "[post-receive] deploy-ecs.sh 不存在，首次拉取..."
    # 用裸仓库检出
    git --work-tree="$APP_ROOT" --git-dir="$(dirname "$0")/.." checkout -f "$BRANCH"
  fi

  # 执行部署
  bash "$DEPLOY_SCRIPT" deploy

  echo "[post-receive] ✅ 部署完成"
done
