# =============================================================================
# deploy-lock.sh — 发布期互斥锁（被 deploy.sh source；实现自含，不依赖 scripts/git-lock）
#
# 为什么：两会话各跑一次 deploy.sh 会互相覆盖回写——后发者把前者的
#   .deploy-state/*.sha 与 canon.d/deploy.yaml 回写行整份重排盖掉，磁盘无痕
#   （2026-09-27 实证）。竞争面横跨整个发布时长（判定→上传→ssh 部署→回写），
#   故必须全流程持有，而非只锁回写瞬间。
# 姿势参照（只读，勿在此 import git-lock）scripts/git-lock.py 锁原语：
#   - mkdir 原子创建判占（POSIX / Git Bash 通用，不依赖 flock）；
#   - 残留判据 = TTL 超时抢占，不做 PID 判活定生死：Windows/Git Bash 下
#     kill -0 对已死 pid 会因 PID 复用误判存活（git-lock.py 同款实证），
#     判活结果仅进报错信息作人读辅助，不参与抢占决策。
# =============================================================================

DEPLOY_LOCK_HELD=0
DEPLOY_LOCK_PATH=""

_deploy_lock_field() { # <info文件> <key>
  grep -E "^$2=" "$1" 2>/dev/null | head -1 | sed -E "s/^$2=//"
}

# deploy_lock_acquire <锁父目录>
#   返回 0 = 已持锁；1 = 被新鲜锁占用 → fail-closed（调用方直接退出）
deploy_lock_acquire() {
  local dir="$1"
  local ttl="${DEPLOY_LOCK_TTL:-3600}"
  # bash 3.2（macOS 默认）同一 `local` 行内前一个变量对后一个 RHS 不可见，必须分行
  local lock="$dir/deploy.lock"
  local info="$lock/info"
  local attempt=1 start hold age pid desc started alive _settled _i
  mkdir -p "$dir" 2>/dev/null || {
    echo "!! [DEPLOY-LOCK] 无法创建锁目录: $dir" >&2
    return 1
  }
  while [ "$attempt" -le 2 ]; do
    if mkdir "$lock" 2>/dev/null; then
      # info 经 tmp+mv 原子落盘：竞争方只会读到「不存在」或「完整」两种状态，
      # 不会读到半截文件（mkdir 与 printf 重定向之间天然存在观察窗口）
      {
        printf 'pid=%s\n' "$$"
        printf 'start=%s\n' "$(date +%s)"
        printf 'started_at=%s\n' "$(date '+%Y-%m-%d %H:%M:%S')"
        printf 'ttl=%s\n' "$ttl"
        printf 'desc=%s\n' "${DEPLOY_LOCK_DESC:-deploy.sh}"
      } > "$lock/info.tmp" 2>/dev/null && mv -f "$lock/info.tmp" "$info" 2>/dev/null
      DEPLOY_LOCK_HELD=1
      DEPLOY_LOCK_PATH="$lock"
      echo "==> [DEPLOY-LOCK] 已加锁 $lock (pid=$$ ttl=${ttl}s)"
      return 0
    fi
    # mkdir 失败＝锁已存在。持有者占锁后紧接着写 info，mkdir 与落盘之间存在观察窗口
    #   （且部分平台/文件 shim 下 `mv` 实为复制，可被读到半截文件），故先等 info 落完整
    #   再判——报错必须带持有者取证（pid/起始/描述），否则排障者拿不到「谁在发」，
    #   只能对着活锁盲目 rm -rf。只有等满窗口仍不完整才按「锁信息损坏」fail-closed。
    _settled=0 _i=0
    while [ "$_i" -lt 30 ]; do
      if [ -r "$info" ] && grep -q '^pid=' "$info" && grep -q '^start=' "$info"; then
        _settled=1
        break
      fi
      sleep 0.05 2>/dev/null || sleep 1
      _i=$((_i + 1))
    done
    if [ "$_settled" -eq 0 ]; then
      echo "!! [DEPLOY-LOCK] 发布互斥：锁目录已存在但信息在 1.5s 内未落完整（${info}），fail-closed 拒起。" >&2
      echo "   可能是对方刚占锁，也可能锁信息损坏；确认无发布在跑时人工处理：rm -rf '$lock' 后重试。" >&2
      return 1
    fi
    start="$(_deploy_lock_field "$info" start)"
    hold="$(_deploy_lock_field "$info" ttl)"
    pid="$(_deploy_lock_field "$info" pid)"
    desc="$(_deploy_lock_field "$info" desc)"
    started="$(_deploy_lock_field "$info" started_at)"
    printf '%s' "$start" | grep -Eq '^[0-9]+$' || start=""
    printf '%s' "$hold" | grep -Eq '^[0-9]+$' || hold="$ttl"
    if [ -z "$start" ]; then
      echo "!! [DEPLOY-LOCK] 发布互斥：锁信息 start 字段缺失/非数字（${info}），fail-closed 拒起。" >&2
      return 1
    fi
    age=$(( $(date +%s) - start ))
    if [ "$age" -gt "$hold" ]; then
      echo "!! [DEPLOY-LOCK] 发现超时残留锁（pid=${pid} 起始=${started} 已持有=${age}s > TTL=${hold}s），判持有者已崩溃，抢占。"
      rm -f "$info" "$lock/info.tmp" 2>/dev/null
      rmdir "$lock" 2>/dev/null || {
        echo "!! [DEPLOY-LOCK] 清理残留锁失败（目录非空或已被他人抢先重建），fail-closed 拒起。" >&2
        return 1
      }
      attempt=$((attempt + 1))   # 回到循环顶重新 mkdir（抢占本身也互斥）
      continue
    fi
    alive=""
    kill -0 "$pid" 2>/dev/null && alive="（pid 尚存活）"
    echo "!! [DEPLOY-LOCK] 发布互斥：另一发布正在进行，本进程拒绝启动（fail-closed）。" >&2
    echo "   持有者: pid=${pid} 起始=${started} ${alive} 描述=${desc} 已持续=${age}s / TTL=${hold}s" >&2
    echo "   锁目录: $lock" >&2
    echo "   处置: 等其结束后重跑；持有超 TTL 会被自动抢占，无需手动清锁。" >&2
    return 1
  done
  echo "!! [DEPLOY-LOCK] 加锁失败（抢占循环用尽），fail-closed 拒起。" >&2
  return 1
}

# deploy_lock_release — 仅释放本进程持有的锁（HELD 哨兵防误删他人锁）；幂等
deploy_lock_release() {
  [ "${DEPLOY_LOCK_HELD:-0}" = "1" ] || return 0
  rm -f "${DEPLOY_LOCK_PATH}/info" "${DEPLOY_LOCK_PATH}/info.tmp" 2>/dev/null
  rmdir "$DEPLOY_LOCK_PATH" 2>/dev/null
  DEPLOY_LOCK_HELD=0
  echo "==> [DEPLOY-LOCK] 已释放锁"
  return 0
}
