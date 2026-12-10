#!/usr/bin/env bash
# scripts/dev.sh — 一键启动开发环境（server + admin-web，带 watch 自动重启）
#
# 用法：
#   bash scripts/dev.sh                # 启两个（默认 all）
#   bash scripts/dev.sh server         # 只启 server
#   bash scripts/dev.sh admin          # 只启 admin-web
#   bash scripts/dev.sh --kill         # 只 kill 旧进程然后退出
#   bash scripts/dev.sh [..] -w        # 追加 -w：后台 watchdog（每 10s 健康检查，连续 3 次失败自动拉起）
#
# 单实例保证（2026-09-06 重写，修 5173/5181 错位 + 僵尸堆积）：
#   1. 端口 SSOT：SERVER_PORT 从 server/.env 的 PORT 读取；ADMIN_PORT 从
#      admin-web/vite.config.ts 的 server.port 读取——不复制常量，禁硬编码。
#   2. 启动前 kill_stale：按「进程命令行特征」清理残留（不依赖 pid 文件/端口回忆），
#      再按端口兜底；vite 已开 strictPort，端口被真占用时 fail-fast 而非换号堆积。
#   3. 启动补 </dev/null：避免无 tty 会话里 npm 被 SIGTTIN 挂起成 T 状态僵尸。
#   4. 总是起新的（2026-09-09 用户裁定）：启动前 kill_stale 杀掉所有旧进程
#      （特征 + 端口双保险），不复用健康实例。
#   5. 日志轮转：单文件超 5MB 滚动 .1/.2/.3（最多 3 份历史）。
#
# 环境：git bash on Windows / bash on Linux / bash on macOS

# 故意不用 set -e：子进程任何错误不应触发主脚本退出

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_DIR="$ROOT/server"
ADMIN_DIR="$ROOT/admin-web"
RUN_DIR="$ROOT/scripts/tmp"
UPLOAD_DIR="$SERVER_DIR/shared/uploads"

# ── 端口单一来源（SSOT，不复制常量） ──────────────────────────────────────
SERVER_PORT=$(grep -E "^PORT=" "$SERVER_DIR/.env" 2>/dev/null | head -1 | cut -d= -f2 | sed 's/#.*//' | tr -d '[:space:]')
[[ -n "$SERVER_PORT" ]] || SERVER_PORT=3340
# vite.config.ts 里唯一的 "port: <数字>"（proxy target 用 "3340" 形如 target，不含 port: 前缀）
ADMIN_PORT=$(grep -oE "port: *[0-9]+" "$ADMIN_DIR/vite.config.ts" 2>/dev/null | head -1 | grep -oE "[0-9]+$")
[[ -n "$ADMIN_PORT" ]] || ADMIN_PORT=5181

# 特征清理模式（进程命令行锚点；pgrep -f 用 BRE，\. 转义字面点）
SRV_PAT='bin/server\.ts'
ADM_PAT='admin-web/node_modules/\.bin/vite'

mkdir -p "$RUN_DIR" "$UPLOAD_DIR" "$SERVER_DIR/shared/data"

SRV_PID_FILE="$RUN_DIR/server.pid"
ADM_PID_FILE="$RUN_DIR/admin.pid"
SRV_LOG="$RUN_DIR/server.log"
ADM_LOG="$RUN_DIR/admin.log"

# ── 颜色 ────────────────────────────────────────────────────────────────
GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; CYAN='\033[0;36m'; NC='\033[0m'
info()  { echo -e "${GREEN}[dev]${NC} $*"; }
warn()  { echo -e "${YELLOW}[dev]${NC} $*"; }
err()   { echo -e "${RED}[dev]${NC} $*"; }

# ── 日志轮转（>5MB 滚动 .1/.2/.3，最多 3 份历史） ─────────────────────────
rotate_log() {
  local log=$1 max="${2:-5242880}" i
  [[ -f "$log" ]] || return 0
  local size
  size=$(stat -f%z "$log" 2>/dev/null || stat -c%s "$log" 2>/dev/null || echo 0)
  (( size > max )) || return 0
  for i in 3 2; do
    [[ -f "$log.$i" ]] && mv -f "$log.$i" "$log.$((i+1))" 2>/dev/null || true
  done
  mv -f "$log" "$log.1" 2>/dev/null || true
  : > "$log"
}

# ── 按命令行特征清理残留（主清理，双保险里的第一道） ──────────────────────
kill_stale() {
  local desc=$1 pat=""
  case "$desc" in
    server) pat="$SRV_PAT" ;;
    admin)  pat="$ADM_PAT" ;;
    *) return 0 ;;
  esac
  local pids
  pids=$(pgrep -f "$pat" 2>/dev/null | sort -u | tr '\n' ' ')
  if [[ -n "${pids// /}" ]]; then
    warn "清理残留 ${desc}（特征匹配）PID: $pids"
    kill -9 $pids 2>/dev/null || true
    sleep 1
  fi
  # 端口兜底（第二道）
  local port=0
  case "$desc" in server) port=$SERVER_PORT ;; admin) port=$ADMIN_PORT ;; esac
  local port_pids
  port_pids=$(lsof -ti "tcp:${port}" -sTCP:LISTEN 2>/dev/null | sort -u | tr '\n' ' ')
  if [[ -n "${port_pids// /}" ]]; then
    warn "清理 ${desc}(:${port}) 残留 PID: $port_pids"
    kill -9 $port_pids 2>/dev/null || true
    sleep 1
  fi
}

# ── Kill 上次残留（pid 文件 + 特征 + 端口） ──────────────────────────────
kill_prev() {
  [[ -f "$SRV_PID_FILE" ]] && { kill "$(cat "$SRV_PID_FILE")" 2>/dev/null || true; rm -f "$SRV_PID_FILE"; }
  [[ -f "$ADM_PID_FILE" ]] && { kill "$(cat "$ADM_PID_FILE")" 2>/dev/null || true; rm -f "$ADM_PID_FILE"; }
  kill_stale server
  kill_stale admin
}

# ── 启动 server ──────────────────────────────────────────────────────────
start_server() {
  [[ -d "$SERVER_DIR" ]] || { err "server/ 不存在"; return 1; }
  kill_stale server
  rotate_log "$SRV_LOG"
  info "启动 AdonisJS dev (:${SERVER_PORT})"
  cd "$SERVER_DIR"
  nohup npm run dev </dev/null > "$SRV_LOG" 2>&1 &
  echo $! > "$SRV_PID_FILE"
  # 等端口起来
  for _ in $(seq 1 30); do
    sleep 1
    curl -sf "http://localhost:${SERVER_PORT}/health" >/dev/null 2>&1 && {
      info "server 就绪 (PID=$(cat "$SRV_PID_FILE"))"
      return 0
    }
  done
  warn "server 30s 内未就绪，看看 $SRV_LOG"
  tail -20 "$SRV_LOG" 2>/dev/null
}

# ── 启动 admin ───────────────────────────────────────────────────────────
start_admin() {
  [[ -d "$ADMIN_DIR" ]] || { err "admin-web/ 不存在"; return 1; }
  kill_stale admin
  rotate_log "$ADM_LOG"
  info "启动 Vite dev (:${ADMIN_PORT})"
  cd "$ADMIN_DIR"
  nohup npm run dev </dev/null > "$ADM_LOG" 2>&1 &
  echo $! > "$ADM_PID_FILE"
  for _ in $(seq 1 30); do
    sleep 1
    curl -sf "http://localhost:${ADMIN_PORT}" >/dev/null 2>&1 && {
      info "admin 就绪 (PID=$(cat "$ADM_PID_FILE"))"
      return 0
    }
  done
  warn "admin 30s 内未就绪，看看 $ADM_LOG"
  tail -20 "$ADM_LOG" 2>/dev/null
}

# ── watchdog：每 10s 健康检查，连续 3 次失败才重启（-w 时启用） ──────────
# 仅当「进程已死」时计数干预；进程存活但健康失败（如 tsx watch 重启窗口）
# 只计数不杀——防止误杀正在自愈的正常进程（2026-09-06 实测修复）。
WD_PIDS=()
watchdog() {
  local desc=$1 port=$2 url=$3 restart_fn=$4 pidfile=$5
  local fails=0 alive=""
  while true; do
    sleep 10
    if curl -sf -m 5 "$url" >/dev/null 2>&1; then
      fails=0
      continue
    fi
    alive=""
    if [[ -f "$pidfile" ]]; then
      p=$(cat "$pidfile" 2>/dev/null)
      kill -0 "$p" 2>/dev/null && alive=1
    fi
    fails=$((fails + 1))
    if [[ -n "$alive" ]]; then
      warn "[watchdog] ${desc}(:${port}) 健康检查失败 ${fails}/3（进程仍存活，仅计数不干预）"
      continue
    fi
    if (( fails >= 3 )); then
      warn "[watchdog] ${desc}(:${port}) 进程已死且连续 3 次健康失败，自动重启"
      kill_stale "$desc" || true   # 兜底：怕残留占端口挡重启
      "$restart_fn" || true
      fails=0
    fi
  done
}

# ── 清理函数（Ctrl+C 时调用，不挂 EXIT） ────────────────────────────────
do_cleanup() {
  echo ""
  warn "正在停止..."
  [[ ${#WD_PIDS[@]} -gt 0 ]] && kill "${WD_PIDS[@]}" 2>/dev/null || true
  [[ -f "$SRV_PID_FILE" ]] && { kill "$(cat "$SRV_PID_FILE")" 2>/dev/null || true; rm -f "$SRV_PID_FILE"; }
  [[ -f "$ADM_PID_FILE" ]] && { kill "$(cat "$ADM_PID_FILE")" 2>/dev/null || true; rm -f "$ADM_PID_FILE"; }
  kill_stale server
  kill_stale admin
  info "已停止"
  exit 0
}

# ── 主流程 ───────────────────────────────────────────────────────────────
WATCH=0
_MODE="all"
for _a in "$@"; do
  case "$_a" in
    -w) WATCH=1 ;;
    *)  _MODE="$_a" ;;
  esac
done
MODE="$_MODE"

trap do_cleanup SIGINT SIGTERM

case "$MODE" in
  --kill)
    kill_prev
    info "旧进程已清理，退出"
    trap - SIGINT SIGTERM
    exit 0 ;;
  server)  start_server ;;
  admin)   start_admin ;;
  all)     start_server; start_admin ;;
  *)       echo "用法: bash scripts/dev.sh [all|server|admin|--kill] [-w]"; exit 1 ;;
esac

if [[ "$WATCH" == "1" ]]; then
  info "watchdog 已开启（-w）：每 10s 健康检查，连续 3 次失败自动拉起"
  watchdog server "$SERVER_PORT" "http://localhost:${SERVER_PORT}/health" start_server "$SRV_PID_FILE" &
  WD_PIDS+=($!)
  watchdog admin "$ADMIN_PORT" "http://localhost:${ADMIN_PORT}" start_admin "$ADM_PID_FILE" &
  WD_PIDS+=($!)
fi

info "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
info "server : http://localhost:${SERVER_PORT}"
info "admin  : http://localhost:${ADMIN_PORT}"
info "日志   : ${RUN_DIR}/*.log"
info "停止   : Ctrl+C"
info "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# tail -f 两个日志（不 wait 子进程——nohup 脱离了父 shell）
if [[ "$MODE" == "server" || "$MODE" == "all" ]]; then
  (tail -f "$SRV_LOG" 2>/dev/null | sed "s/^/${CYAN}[server]${NC} /") &
fi
if [[ "$MODE" == "admin" || "$MODE" == "all" ]]; then
  (tail -f "$ADM_LOG" 2>/dev/null | sed "s/^/${CYAN}[admin]${NC} /") &
fi

# 主进程等（Ctrl+C 会被 SIGINT trap 捕获 → do_cleanup 杀所有东西）
wait