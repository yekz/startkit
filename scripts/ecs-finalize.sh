#!/bin/bash
# ================================================================
# 执行方式：阿里云控制台 → ECS → 云助手 → 粘贴执行
# 或：临时恢复 root SSH 后执行
# ================================================================
set -e

DEPLOY_USER=www
APP_ROOT=/www/wwwroot/app
SHARED_DIR="$APP_ROOT/shared"
CURRENT_LINK="$APP_ROOT/current"
PM2_NAME=adonis-api

echo "=================================================="
echo " app ECS Hardening — Finalization"
echo " Time: $(date)"
echo "=================================================="

# ===== 0. 修复 sudoers（让 www 能 NOPASSWD sudo）=====
echo ""
echo "[0] Fix sudoers for www user"
echo "www ALL=(ALL) NOPASSWD: ALL" > /etc/sudoers.d/www
chmod 440 /etc/sudoers.d/www
visudo -cf /etc/sudoers.d/www && echo "  ✅ sudoers OK"

# ===== 1. 权限 =====
echo ""
echo "[1] Chown app dirs to www"
chown -R "$DEPLOY_USER":"$DEPLOY_USER" "$SHARED_DIR/"
chown -R "$DEPLOY_USER":"$DEPLOY_USER" "$APP_ROOT/releases/"
chown -R "$DEPLOY_USER":"$DEPLOY_USER" "$APP_ROOT/.git-deploy/"
chown -h "$DEPLOY_USER":"$DEPLOY_USER" "$CURRENT_LINK"
echo "  ✅ Dirs chowned"

echo "  Chmod sensitive files"
find "$SHARED_DIR" -type f -name ".env" -exec chmod 600 {} \;
find "$SHARED_DIR" -type f -name "*.db" -exec chmod 640 {} \;
find "$SHARED_DIR" -type d -exec chmod 750 {} \;
[ -d "$SHARED_DIR/uploads" ] && find "$SHARED_DIR/uploads" -type d -exec chmod 775 {} \;
echo "  ✅ Sensitive perms set"

# ===== 2. PM2 切换 =====
echo ""
echo "[2] Switch PM2 from root → www"
echo "  Stop root PM2"
pm2 delete "$PM2_NAME" 2>/dev/null || true
pm2 save 2>/dev/null || true
sleep 2

echo "  Start PM2 as www user"
(
  cd "$CURRENT_LINK/server"
  set -a
  source "$SHARED_DIR/.env"
  set +a
  export NODE_ENV=production
  sudo -u "$DEPLOY_USER" pm2 start "npx" --name "$PM2_NAME" -- tsx bin/server.ts
)
sleep 5

echo "  Save www PM2 + startup"
sudo -u "$DEPLOY_USER" pm2 save
STARTUP_CMD=$(sudo -u "$DEPLOY_USER" pm2 startup ubuntu -u www --hp "/home/www" 2>&1 | grep 'sudo env' | head -1)
[ -n "$STARTUP_CMD" ] && eval "$STARTUP_CMD" 2>/dev/null || true
echo "  ✅ PM2 switched to www"

# ===== 3. PM2 logrotate =====
echo ""
echo "[3] PM2 logrotate"
sudo -u "$DEPLOY_USER" pm2 install pm2-logrotate 2>/dev/null || true
sudo -u "$DEPLOY_USER" pm2 set pm2-logrotate:max_size 10M
sudo -u "$DEPLOY_USER" pm2 set pm2-logrotate:retain 5
echo "  ✅ pm2-logrotate (10M x 5)"

# ===== 4. 证书私钥权限 =====
echo ""
echo "[4] Certificate private keys"
CERT_DIR="/etc/nginx/ssl/example.com"
if [ -d "$CERT_DIR" ]; then
  chmod 600 "$CERT_DIR"/*.pem 2>/dev/null || true
  echo "  ✅ Cert keys chmod 600"
  ls -la "$CERT_DIR/"
fi
[ -f "/root/.acme.sh/account.conf" ] && chmod 600 /root/.acme.sh/account.conf

# ===== 5. post-receive hook =====
echo ""
echo "[5] post-receive hook"
HOOKS_DIR=/www/repos/app.git/hooks
mkdir -p "$HOOKS_DIR"
cat > "$HOOKS_DIR/post-receive" << 'HOOK'
#!/bin/bash
BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
if [ "$BRANCH" = "migrate/adonisjs" ]; then
  APP_ROOT=/www/wwwroot/app
  cd "$APP_ROOT/.git-deploy"
  git pull origin migrate/adonisjs --no-rebase
  bash scripts/deploy-ecs.sh deploy
fi
HOOK
chmod +x "$HOOKS_DIR/post-receive"
chown -R "$DEPLOY_USER":"$DEPLOY_USER" "$HOOKS_DIR" 2>/dev/null || true
echo "  ✅ post-receive hook installed"

# ===== 6. nginx =====
echo ""
echo "[6] nginx review"
echo "  8080 listeners:"
grep -rn "listen 8080" /etc/nginx/conf.d/ /etc/nginx/sites-enabled/ 2>/dev/null || echo "    none found ✅"
echo "  archive/backups exposure:"
grep -rn "archive\|backups" /etc/nginx/conf.d/ /etc/nginx/sites-enabled/ 2>/dev/null | grep -v '#' || echo "    none found ✅"

# ===== 7. 验证 =====
echo ""
echo "=================================================="
echo " FINAL VERIFICATION"
echo "=================================================="

echo ""
echo "  PM2 status:"
sudo -u "$DEPLOY_USER" pm2 list 2>&1 | head -15

echo ""
echo "  Port binding (should be 127.0.0.1:3333):"
ss -tlnp | grep 3333

echo ""
echo "  Health (with token):"
source "$SHARED_DIR/.env"
curl -sf -H "X-Health-Token: ${HEALTH_CHECK_TOKEN}" http://127.0.0.1:3333/health | head -c 200
echo ""

echo ""
echo "  Public domain health:"
curl -sf https://api.example.com/health -o /dev/null -w "    api.example.com/health: %{http_code}\n"

echo ""
echo "  SSH status (root should be denied):"
echo "    PermitRootLogin: $(grep -E '^PermitRootLogin' /etc/ssh/sshd_config | head -1)"
echo "    AllowUsers: $(grep -E '^AllowUsers' /etc/ssh/sshd_config | head -1)"

echo ""
echo "  Running process user:"
ps aux | grep -E 'tsx.*server' | grep -v grep | awk '{print "    pid="$2" user="$1}'

echo ""
echo "=================================================="
echo " ALL DONE ✅"
echo "=================================================="
