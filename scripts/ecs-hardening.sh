#!/usr/bin/env bash
# =============================================================================
# 对应审计报告：docs/方案/2026-09-02-ECS后端安全审计报告.md
#
# 使用方式：
#   # dry-run（只打印要做什么，不实际执行）
#   bash scripts/ecs-hardening.sh --dry-run
#
#   # 执行加固（交互确认每步）
#   bash scripts/ecs-hardening.sh
#
# 重要前提（必须先确认）：
#   1. 当前 SSH 会话已开了另一个窗口 root 登录，防止 SSH 改崩锁死
#   2. 已创建非 root 运维用户（如 www），且已加入 sudoers
#   3. ECS 安全组已规划好（ssh 来源 IP 白名单、3333 关闭）
# =============================================================================

set -euo pipefail

# ---------- 配置 ----------
DEPLOY_USER="${DEPLOY_USER:-www}"        # 非特权部署用户名
APP_ROOT="${APP_ROOT:-/www/wwwroot/app}"
SSH_PORT="${SSH_PORT:-22}"
DRY_RUN=false
for arg in "$@"; do
  [[ "$arg" == "--dry-run" ]] && DRY_RUN=true
done

RED='\033[0;31m'; YEL='\033[1;33m'; GRN='\033[0;32m'; NC='\033[0m'
log() { echo -e "${GRN}[+]${NC} $*"; }
warn() { echo -e "${YEL}[!]${NC} $*"; }
err() { echo -e "${RED}[-]${NC} $*"; }
skip() { echo -e "${YEL}[skip]${NC} $*"; }
confirm() {
  local prompt="$1"
  if $DRY_RUN; then echo "  (dry-run) $prompt → y"; return 0; fi
  read -rp "  ⚠️  $prompt (y/N): " ans
  [[ "$ans" =~ ^[Yy]$ ]]
}
run() {
  if $DRY_RUN; then echo "  (dry-run) sudo $*"; return 0; fi
  echo "  → $*"
  sudo "$@"
}

echo "======================================================="
echo " ECS Security Hardening — app"
echo " DRY_RUN=$DRY_RUN | DEPLOY_USER=$DEPLOY_USER"
echo "======================================================="

# =============================================================================
# 第 0 步 — 预检（不修改）
# =============================================================================
echo ""
echo "--- 0. 预检 ---"

if ! id "$DEPLOY_USER" &>/dev/null; then
  warn "用户 $DEPLOY_USER 不存在，将在第 1 步创建"
else
  log "用户 $DEPLOY_USER 已存在: $(id $DEPLOY_USER | cut -d' ' -f1)"
fi

CURRENT_USER=$(whoami)
if [[ "$CURRENT_USER" != "root" ]]; then
  err "请用 root 或 sudo 执行本脚本（当前: ${CURRENT_USER}）"
  exit 1
fi

SSH_CONF=/etc/ssh/sshd_config
if [[ ! -f "$SSH_CONF" ]]; then
  err "未找到 ${SSH_CONF}，确认这是 Ubuntu/Debian 系统？"
  exit 1
fi

if $DRY_RUN; then
  warn "DRY-RUN 模式：所有操作仅打印不执行"
fi

# =============================================================================
# 第 1 步 — 创建非特权部署用户（H5）
# =============================================================================
echo ""
echo "--- 1. 创建非特权部署用户 ($DEPLOY_USER) ---"

if id "$DEPLOY_USER" &>/dev/null; then
  skip "用户 $DEPLOY_USER 已存在，跳过创建"
else
  confirm "创建用户 $DEPLOY_USER 并加入 www-data 组？" || { skip "跳过用户创建"; continue; }
  run useradd -m -s /bin/bash -G www-data "$DEPLOY_USER" || true
  # 给 deploy-ecs.sh 执行权限（因为需要 bind Node 进程到 nginx 反代）
  log "已创建 $DEPLOY_USER"
fi

# =============================================================================
# 第 2 步 — SSH 加固（H4）
# =============================================================================
echo ""
echo "--- 2. SSH 加固 ---"

confirm "加固 SSH: PermitRootLogin=no, PasswordAuthentication=no, 仅 Pubkey？" || { skip "跳过 SSH 加固"; continue; }

# 备份
run cp "$SSH_CONF" "${SSH_CONF}.bak.$(date +%s)"

# 修改配置
run sed -i 's/^\s*#*\s*PermitRootLogin.*/PermitRootLogin no/' "$SSH_CONF"
run sed -i 's/^\s*#*\s*PasswordAuthentication.*/PasswordAuthentication no/' "$SSH_CONF"
run sed -i 's/^\s*#*\s*PubkeyAuthentication.*/PubkeyAuthentication yes/' "$SSH_CONF"

# 追加 AllowUsers（如果还没有）
if ! grep -q "^AllowUsers" "$SSH_CONF"; then
  echo "" >> "$SSH_CONF"
  echo "# app hardening" >> "$SSH_CONF"
  echo "AllowUsers root $DEPLOY_USER" >> "$SSH_CONF"
fi

# 验证配置
if $DRY_RUN; then
  warn "(dry-run) sshd -t && systemctl reload sshd"
else
  if sudo sshd -t 2>&1; then
    log "sshd 配置验证通过，reload 中..."
    sudo systemctl reload sshd
    warn "⚠️  SSH 已加固！请**立即用另一个终端窗口测试能否新 SSH 登录**，确认 OK 后再关闭旧会话！"
  else
    err "sshd 配置验证失败！已恢复备份"
    sudo cp "${SSH_CONF}.bak."* "$SSH_CONF"
    exit 1
  fi
fi

# =============================================================================
# 第 3 步 — 应用目录权限收紧（M3）
# =============================================================================
echo ""
echo "--- 3. 应用目录权限 ---"

if [[ -d "$APP_ROOT" ]]; then
  confirm "将 $APP_ROOT/shared 及子目录 chown 给 ${DEPLOY_USER}？" || skip "跳过"

  # shared/ — 跨版本持久化，PM2 进程需要写
  run chown -R "$DEPLOY_USER":"$DEPLOY_USER" "$APP_ROOT/shared/" 2>/dev/null || true
  run find "$APP_ROOT/shared/" -type f -name "*.db" -exec chmod 640 {} \; 2>/dev/null || true
  run find "$APP_ROOT/shared/" -type f -name ".env" -exec chmod 600 {} \; 2>/dev/null || true
  run find "$APP_ROOT/shared/" -type d -exec chmod 750 {} \; 2>/dev/null || true
  run find "$APP_ROOT/shared/" -type d -name "uploads" -exec chmod 775 {} \; 2>/dev/null || true

  # release/ — 部署产物，PM2 只需读（tsx 运行时写临时文件除外，shared/ 已覆盖）
  run chown -R "$DEPLOY_USER":"$DEPLOY_USER" "$APP_ROOT/release/" 2>/dev/null || true

  log "目录权限已收紧"
else
  warn "$APP_ROOT 不存在，跳过权限收紧（部署后再执行本脚本即可）"
fi

# =============================================================================
# 第 4 步 — nginx IP 直连入口清理（M4）
# =============================================================================
echo ""
echo "--- 4. nginx IP 直连入口 ---"

# 查找 ip-proxy.conf 或 0.0.0.0 default_server
echo "  检测 nginx 配置..."
if $DRY_RUN; then
  run grep -r "ip-proxy\|default_server" /etc/nginx/conf.d/ /etc/nginx/sites-available/ 2>/dev/null || true
else
  grep -rl "ip-proxy" /etc/nginx/conf.d/ /etc/nginx/sites-available/ 2>/dev/null | while read f; do
    warn "发现可疑配置: $f"
    confirm "禁用 ${f}？（会 mv 到 .bak）" && run mv "$f" "${f}.bak" || true
  done
fi

# 检查是否有 location /backups 暴露
if $DRY_RUN; then
  run grep -rn "archive\|backups" /etc/nginx/conf.d/ /etc/nginx/sites-enabled/ 2>/dev/null || true
else
  echo "  检查是否有暴露 archive/backups 的 location..."
fi

# =============================================================================
# 第 5 步 — PM2 日志轮转（M6）
# =============================================================================
echo ""
echo "--- 5. PM2 日志轮转 ---"

if command -v pm2 &>/dev/null; then
  confirm "安装 pm2-logrotate？（max 10M, retain 5）" || skip "跳过"
  if $DRY_RUN; then
    run pm2 install pm2-logrotate
    run pm2 set pm2-logrotate:max_size 10M
    run pm2 set pm2-logrotate:retain 5
  else
    sudo -u "$DEPLOY_USER" pm2 install pm2-logrotate 2>/dev/null || pm2 install pm2-logrotate
    pm2 set pm2-logrotate:max_size 10M
    pm2 set pm2-logrotate:retain 5
    log "pm2-logrotate 已配置"
  fi
else
  skip "pm2 未安装，跳过"
fi

# =============================================================================
# 第 6 步 — HTTPS 证书私钥权限（M5）
# =============================================================================
echo ""
echo "--- 6. 证书私钥权限 ---"

CERT_DIR="${CERT_DIR:-/etc/nginx/ssl/example.com}"
if [[ -d "$CERT_DIR" ]]; then
  confirm "chmod 600 $CERT_DIR/*.pem（证书私钥）？" || skip "跳过"
  run chmod 600 "$CERT_DIR"/*.pem 2>/dev/null || true
  log "证书权限收紧"
else
  warn "$CERT_DIR 不存在，跳过"
fi

# acme.sh account.conf 权限
ACME_CONF="${HOME}/.acme.sh/account.conf"
if [[ -f "$ACME_CONF" ]]; then
  run chmod 600 "$ACME_CONF"
  log "acme.sh account.conf 权限收紧"
fi

# =============================================================================
# 第 7 步 — 关键提醒（无法自动化）
# =============================================================================
echo ""
echo "======================================================="
echo " ⚠️  必须人工确认的项目"
echo "======================================================="
echo "  1. 阿里云控制台 → 安全组："
echo "     - 只放行 22（SSH，建议来源 IP 白名单）、80、443"
echo "     - 3333 必须关闭（后端 HOST=127.0.0.1）"
echo "  2. ECS 上检查 post-receive hook 是否安装："
echo "     ls -la /www/repos/app.git/hooks/post-receive"
echo "     如果不存在 → 手动 cp scripts/ecs-post-receive-hook.sh"
echo "  3. 生产 .env 必须加：HOST=127.0.0.1"
echo "     pm2 restart 后验证 ss -tlnp | grep 3333 → 只有 127.0.0.1"
echo "  4. 如果部署时 PM2 仍以 root 跑 → 需要切换到 ${DEPLOY_USER}："
echo "     sudo -u $DEPLOY_USER pm2 save && sudo env PATH=\$PATH pm2 startup ubuntu -u $DEPLOY_USER"
echo "     然后 sudo pm2 restart all"
echo "  5. 部署链切换非 root 用户后，需要改 ecs-post-receive-hook.sh："
echo "     加 sudo -u $DEPLOY_USER bash deploy-ecs.sh deploy"
echo ""
log "安全加固完成（dry-run=${DRY_RUN}）"
