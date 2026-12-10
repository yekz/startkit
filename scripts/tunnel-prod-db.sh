#!/usr/bin/env bash
# =============================================================================
# tunnel-prod-db.sh — 本地经 SSH 隧道连生产 MySQL（线上数据只读排障通路）
#
# 为什么只有隧道这一条路：生产 mysqld 由 systemd override 硬编码
#   --bind-address=127.0.0.1 --mysqlx=OFF，且安全组不放行 3306（S2/S18）。
#   本脚本经 22 端口把 ECS 的 127.0.0.1:3306 转发到本机 127.0.0.1:13306——
#   不开放新端口、不改 bind-address、不建公网 DB 授权。口径详见 §3.7。
#
# 用法：
#   bash scripts/tunnel-prod-db.sh              # 前台起隧道（Ctrl-C 断开）
#   bash scripts/tunnel-prod-db.sh --bg         # 后台常驻 + 打印客户端连接参数
#   bash scripts/tunnel-prod-db.sh status       # 查看隧道状态
#   bash scripts/tunnel-prod-db.sh stop         # 关闭后台隧道
#   bash scripts/tunnel-prod-db.sh --print-conn # 只取凭据/打印连接参数（不起隧道）
#
# 凭据：运行时 ssh 读 ECS shared/.env（600 www:www），透传落盘到 gitignored 的
#   scripts/tmp/prod-db-tunnel.env（600）供客户端 source；密码不打印到终端。
#
# 可覆盖环境变量：SSH_KEY / SSH_HOST / SSH_USER / PROD_DB_LOCAL_PORT / REMOTE_ENV
# 跨平台：macOS 与 Windows Git Bash 通用——私钥走候选探测，不写死平台路径。
#
# 纪律：本通路那头是可写的应用账号，默认只做 SELECT；任何写生产前先有库备份。
# =============================================================================
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && { pwd -W 2>/dev/null || pwd; })"
TMP_DIR="$REPO_ROOT/scripts/tmp"
ENV_FILE="$TMP_DIR/prod-db-tunnel.env"
PID_FILE="$TMP_DIR/prod-db-tunnel.pid"
LOG_FILE="$TMP_DIR/prod-db-tunnel.log"

# SSH 口径与 scripts/deploy.sh 的 SRV 部署段一致（www 为唯一可登录用户，root 已禁）。
SSH_HOST="${SSH_HOST:?必须设置 SSH_HOST 环境变量（ECS 主机地址，见 docs/ops/一键部署.md §附）}"
SSH_USER="${SSH_USER:-www}"
REMOTE_ENV="${REMOTE_ENV:-/www/wwwroot/app/shared/.env}"
# 本机监听端口：用 13306 避开本地开发库的 3306（server/.env DB_PORT）。
LOCAL_PORT="${PROD_DB_LOCAL_PORT:-13306}"
# 隧道目标在 ECS 内部，故固定为生产 mysqld 的本机监听地址。
REMOTE_DB_HOST="127.0.0.1"
REMOTE_DB_PORT="3306"

KEY=""
SSH_OPTS=()

resolve_key() {
  local c
  if [ -n "${SSH_KEY:-}" ]; then
    if [ -f "$SSH_KEY" ]; then KEY="$SSH_KEY"; return 0; fi
    echo "!! 指定的 SSH_KEY 不存在：$SSH_KEY" >&2
    return 1
  fi
  for c in "${DEPLOY_PEM:-}" "$HOME/deploy.pem" "$HOME/.ssh/deploy.pem" "./deploy.pem"; do
    if [ -f "$c" ]; then KEY="$c"; return 0; fi
  done
  echo "!! 未找到 SSH 私钥。已探测：\$SSH_KEY / \$DEPLOY_PEM、~/deploy.pem、~/.ssh/deploy.pem、./deploy.pem" >&2
  echo "   请设 SSH_KEY=<私钥路径> 后重试（私钥不入库）。" >&2
  return 1
}

build_ssh_opts() {
  SSH_OPTS=(-i "$KEY" -o StrictHostKeyChecking=no -o ConnectTimeout=15 -o ExitOnForwardFailure=yes)
}

# 本机端口是否已在监听（nc 优先，Git Bash 无 nc 或结果不可靠时退 netstat）。
port_open() {
  if command -v nc >/dev/null 2>&1 && nc -z 127.0.0.1 "$LOCAL_PORT" 2>/dev/null; then
    return 0
  fi
  netstat -an 2>/dev/null | grep -Eq "127\.0\.0\.1[.:]$LOCAL_PORT[[:space:]].*LISTEN" && return 0
  return 1
}

# 从 ECS shared/.env 取 DB 凭据，落盘 gitignored 的本地 env 文件（600）。
fetch_creds() {
  local raw
  raw="$(ssh "${SSH_OPTS[@]}" "${SSH_USER}@${SSH_HOST}" \
    "grep -E '^(DB_USER|DB_PASSWORD|DB_DATABASE)=' '$REMOTE_ENV'" 2>/dev/null)"
  if [ -z "$raw" ]; then
    echo "!! 读取远端 $REMOTE_ENV 失败（ssh 不可达 / 私钥不对 / 文件权限非 www 可读）。" >&2
    return 1
  fi
  mkdir -p "$TMP_DIR"
  {
    echo "# 由 scripts/tunnel-prod-db.sh 从 ECS shared/.env 拉取的生产库连接参数。"
    echo "# gitignored 本地态：含真实密码，禁止入库、禁止粘贴到聊天/工单。"
    echo "DB_HOST=127.0.0.1"
    echo "DB_PORT=$LOCAL_PORT"
    printf '%s\n' "$raw"
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE" 2>/dev/null || true
}

print_conn() {
  local user db
  user="$(grep -E '^DB_USER=' "$ENV_FILE" | cut -d= -f2-)"
  db="$(grep -E '^DB_DATABASE=' "$ENV_FILE" | cut -d= -f2-)"
  echo "---------------- 生产库连接参数（经隧道） ----------------"
  echo "  Host      127.0.0.1"
  echo "  Port      $LOCAL_PORT"
  echo "  User      ${user:-<未知>}"
  echo "  Database  ${db:-<未知>}"
  echo "  Password  见 ${ENV_FILE}（600，gitignored）"
  echo ""
  echo "  命令行：  set -a; source '$ENV_FILE'; set +a; mysql -h \"\$DB_HOST\" -P \"\$DB_PORT\" -u \"\$DB_USER\" -p\"\$DB_PASSWORD\" \"\$DB_DATABASE\""
  echo "  GUI：     TablePlus / DBeaver / Navicat 新建连接，填上表四项 + 该文件的密码"
  echo "  前提：    本机有 mysql 客户端（macOS 在 /opt/homebrew/opt/mysql@8.0/bin）"
  echo "--------------------------------------------------------"
}

running_pid() {
  local pid
  [ -f "$PID_FILE" ] || return 1
  pid="$(cat "$PID_FILE" 2>/dev/null)"
  case "$pid" in ''|*[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null || return 1
  printf '%s' "$pid"
}

do_start() {
  local mode="$1" pid
  if pid="$(running_pid)"; then
    echo "==> 隧道已在运行（pid ${pid}，127.0.0.1:$LOCAL_PORT → ${SSH_USER}@${SSH_HOST} → ${REMOTE_DB_HOST}:${REMOTE_DB_PORT}）"
    print_conn
    return 0
  fi
  resolve_key || exit 1
  build_ssh_opts
  fetch_creds || exit 1

  if [ "$mode" = "fg" ]; then
    echo "==> 前台隧道 127.0.0.1:$LOCAL_PORT → ${SSH_HOST}:${REMOTE_DB_HOST}:${REMOTE_DB_PORT}（Ctrl-C 断开）"
    exec ssh "${SSH_OPTS[@]}" -N -L "127.0.0.1:${LOCAL_PORT}:${REMOTE_DB_HOST}:${REMOTE_DB_PORT}" "${SSH_USER}@${SSH_HOST}"
  fi

  mkdir -p "$TMP_DIR"
  nohup ssh "${SSH_OPTS[@]}" -N -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
    -L "127.0.0.1:${LOCAL_PORT}:${REMOTE_DB_HOST}:${REMOTE_DB_PORT}" \
    "${SSH_USER}@${SSH_HOST}" > "$LOG_FILE" 2>&1 &
  pid=$!
  printf '%s' "$pid" > "$PID_FILE"

  # 就绪判定用端口实际监听，不用「进程活着」：ssh 会话存活但转发失败也属常见假成功。
  local i
  for i in $(seq 1 15); do
    port_open && {
      echo "==> 隧道就绪 pid ${pid}；127.0.0.1:$LOCAL_PORT → 生产 MySQL"
      print_conn
      return 0
    }
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  echo "!! 隧道启动失败（pid ${pid}，端口 $LOCAL_PORT 未监听）。日志尾：" >&2
  tail -5 "$LOG_FILE" >&2 2>/dev/null || true
  rm -f "$PID_FILE"
  kill "$pid" 2>/dev/null || true
  return 1
}

do_stop() {
  local pid
  if pid="$(running_pid)"; then
    kill "$pid" 2>/dev/null || true
    sleep 1
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null
    echo "==> 隧道已关闭（pid ${pid}）"
  else
    echo "==> 无运行中的隧道"
  fi
  rm -f "$PID_FILE"
}

do_status() {
  local pid
  if pid="$(running_pid)"; then
    if port_open; then
      echo "RUNNING  pid=$pid  127.0.0.1:$LOCAL_PORT → ${SSH_USER}@${SSH_HOST}:${REMOTE_DB_HOST}:${REMOTE_DB_PORT}"
    else
      echo "DEGRADED pid=$pid 但本机端口 $LOCAL_PORT 未监听（隧道转发已断，建议 stop 后重启）"
      return 1
    fi
  else
    echo "STOPPED  无运行中的隧道"
  fi
  [ -f "$ENV_FILE" ] && echo "凭据文件 ${ENV_FILE}（600，gitignored）"
}

case "${1:-}" in
  --bg) do_start bg ;;
  start) do_start bg ;;
  --fg) do_start fg ;;
  "") do_start fg ;;
  stop) do_stop ;;
  status) do_status ;;
  --print-conn)
    resolve_key || exit 1
    build_ssh_opts
    fetch_creds || exit 1
    print_conn ;;
  -h|--help) grep -E '^#' "$0" | sed 's/^# \{0,1\}//' ;;
  *) echo "未知参数: $1（可用：--bg / stop / status / --print-conn / --help）" >&2; exit 1 ;;
esac
