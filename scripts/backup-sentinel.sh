#!/usr/bin/env bash
# =============================================================================
# scripts/backup-sentinel.sh — 夜备份哨兵（老板 2026-10-06 裁「戊③」；方案档＝docs/方案/2026-10-06-夜备份腿OOM归因与处置方案.md §五）
#
# 载体独立性是本脚本存在的全部理由：2026-10-05／10-06 两晚的夜备份失败之所以无人知晓，
# 是因为 `backup_logs` 记账与飞书告警都排在 dump 之后、又由同一个正在被宿主 OOM 杀掉的进程发出
# ——观测面与被观测物同命运＝必盲。本脚本纯 shell＋curl：零 node、零应用进程、零 backup_logs。
#
# 检查面（当日日期目录，两条腿各一条）：
#   ① 主 dump 腿：心跳 backups/{env}/{date}/.done 在位且 status=success，且 data/ 内有非空 *.sql.gz
#   ② files 腿 ：快照 backups/{env}/{date}/uploads/.manifest.tsv 在位且非空，且现役 uploads 面（排除 thumbs/）
#                里「名单收口前 ≥ 宽限窗就已存在」的每一枚都在名单内 ⇒ 覆盖率缺口直接点名枚数与示例。
#                为什么要有这条：2026-10-15 现查——一枚 11.0 MiB 照片越过单文件体积闸，`backup_logs` 连两晚报
#                `L2-files status=partial(oversize=1)`，而同期 sentinel.log 逐晚报 OK＝绿灯只覆盖它登记的那些腿。
#                本腿**不查 DB、不查 backup_logs**（载体独立性纪律同上：观测面不能依赖被观测物所在的进程与库），
#                只按文件面自证。
#   任一不合 → 直发飞书 + 非零退出。「有 .running 无 .done」＝被杀或卡死，「两者都无」＝未起跑，报不同文案。
#
# 每次运行（含正常）都在 backups/sentinel.log 落一行结论——禁「静默即正常」，那正是本次事故的形态。
#
# 装法（ECS，www 用户，禁 sudo）：crontab 条目见 docs/ops/定时任务.md「备份哨兵」节。
# 可调项（测试与本地用；生产全部走缺省）：SENTINEL_APP_ROOT / SENTINEL_BACKUP_ROOT / SENTINEL_ENV_LABEL /
#   SENTINEL_DATE / SENTINEL_ENV_FILE / SENTINEL_WEBHOOK / SENTINEL_DRY_RUN / SENTINEL_OUT / SENTINEL_LOG /
#   SENTINEL_UPLOADS_DIR / SENTINEL_FILES_GRACE_S
# 敏感口径：webhook 真值只进 curl 的参数，绝不 echo；.env 只 source，不打印。
# =============================================================================
set -uo pipefail

APP_ROOT="${SENTINEL_APP_ROOT:-/www/wwwroot/app}"   # 与 deploy-ecs.sh::APP_ROOT 同缺省、同覆盖姿势
BACKUP_ROOT="${SENTINEL_BACKUP_ROOT:-$APP_ROOT/shared/backups}"
ENV_LABEL="${SENTINEL_ENV_LABEL:-prod}"
TODAY="${SENTINEL_DATE:-$(date +%F)}"
ENV_FILE="${SENTINEL_ENV_FILE:-$APP_ROOT/shared/.env}"
LOG_FILE="${SENTINEL_LOG:-$BACKUP_ROOT/sentinel.log}"
DRY_RUN="${SENTINEL_DRY_RUN:-0}"
OUT_FILE="${SENTINEL_OUT:-}"
# 现役 uploads 根（＝deploy-ecs.sh shared/uploads 落点；缺省随 APP_ROOT 走，与 BACKUP_ROOT 同根不同目录）。
# 单源在应用侧（server/app/tasks/_utils.ts::UPLOAD_DIR），shell 拿不到 ⇒ 按同缺省式重写一份，改一侧须同步另一侧。
UPLOADS_DIR="${SENTINEL_UPLOADS_DIR:-$APP_ROOT/shared/uploads}"
UPLOADS_DIR="${UPLOADS_DIR%/}"
FILES_SUB="uploads"                      # 单源＝server/app/tasks/backup-files.ts::FILES_SUBDIR
FILES_MANIFEST=".manifest.tsv"           # 单源＝同上::MANIFEST_NAME（它在＝该夜这条腿收过口，也才是接力源）
FILES_GRACE_S="${SENTINEL_FILES_GRACE_S:-900}"  # 宽限窗：比名单收口晚于「收口时刻 − 本值」的现役件不归本夜（跑动期间的新上传禁算缺口）

PROBLEMS=""
FILES_COVERAGE_CHECKED=0  # ③ 腿的覆盖比对是否真的执行过（现役 uploads 根不在位＝没比对，OK 文案禁说「无缺口」）
add_problem() { PROBLEMS="${PROBLEMS}${PROBLEMS:+；}$1"; }

# 一条腿：$1=腿名 $2=心跳所在目录 $3=产物所在目录 $4=可接受的非出件状态（空串＝必须出件）
check_leg() {
  local leg="$1" beat_dir="$2" art_dir="$3" allow_no_artifact="$4"
  local done_f="$beat_dir/.done" run_f="$beat_dir/.running"
  local status="" art

  if [ ! -d "$beat_dir" ]; then
    add_problem "$leg 未起跑（目录不在位：$beat_dir）"
    return
  fi
  if [ ! -f "$done_f" ]; then
    if [ -f "$run_f" ]; then
      add_problem "$leg 未收口（有 .running 无 .done＝被杀或卡死：$beat_dir）"
    else
      add_problem "$leg 未起跑（无心跳：$beat_dir）"
    fi
    return
  fi

  status="$(sed -n 's/^status=//p' "$done_f" 2>/dev/null | head -1)"
  art="$(find "$art_dir" -maxdepth 1 -type f -name '*.sql.gz' -size +0c 2>/dev/null | head -1)"

  if [ -n "$allow_no_artifact" ] && [ "$status" = "$allow_no_artifact" ]; then
    return                       # 库里本无侧表＝这条腿按设计不出件
  fi
  if [ "$status" != "success" ]; then
    add_problem "$leg 收尾状态异常（status=${status:-<空>}）"
  fi
  if [ -z "$art" ]; then
    add_problem "$leg 缺件或零字节产物（$art_dir/*.sql.gz）"
  fi
}

# mtime 取 epoch 秒：GNU `stat -c` 先、BSD `stat -f` 后（本脚本随仓库双端跑，ECS 是 GNU、macOS 是 BSD）。
# 三态里「拿不到」返回空串，由调用侧降级处置，绝不把「读不到」当「没问题」。
mtime_epoch() {
  local e
  e="$(stat -c %Y "$1" 2>/dev/null || true)"
  if [ -z "$e" ]; then e="$(stat -f %m "$1" 2>/dev/null || true)"; fi
  printf '%s' "$e"
}

# 造一枚 mtime＝给定 epoch 秒的参照件。
#   ① GNU：`touch -d @epoch` 直接吃 epoch，免去「字符串往返」这一层。
#   ② BSD（macOS）：无 `-d @`，退回 `date -r epoch`（本地时间串）＋ `touch -t`（按本地解释），
#      两端同一套时区，往返自洽。
# ⚠️ 旧实现是恰好反过来的「`date -d @epoch` 出串 + `touch -t` 吃串」。MSYS 下这层往返会错位：
#   `date -d @1794188561` 打印本地（+0800），而 `touch -t` 把同一串按 UTC 解释，实测参照件被
#   推到 **+8 小时**（2026-11-09 定位）。后果是宽限窗整段偏移：名单收口后新落的件仍被算成本夜缺口
#   （假红），反向时区则会漏掉真缺口（假绿）。故 GNU 腿一律直接给 epoch。
touch_at() {
  local d
  if touch -d "@$1" "$2" 2>/dev/null; then return 0; fi
  d="$(date -r "$1" +%Y%m%d%H%M.%S 2>/dev/null || true)"
  if [ -z "$d" ]; then return 1; fi
  touch -t "$d" "$2"
}

# ③ files 腿：快照名单在位＋现役 uploads 面被名单覆盖。口径＝「名单里有的才算备过」。
check_files_leg() {
  local snap_dir="$DATE_DIR/$FILES_SUB" mf
  mf="$snap_dir/$FILES_MANIFEST"

  if [ ! -d "$snap_dir" ]; then
    add_problem "files 未起跑（快照目录不在位：$snap_dir）"
    return
  fi
  if [ ! -f "$mf" ]; then
    add_problem "files 未收口（缺名单：$mf；名单在位才是接力源，缺它＝下夜全量重复制）"
    return
  fi
  if [ ! -s "$mf" ]; then
    add_problem "files 名单零字节（$mf）"
    return
  fi
  if [ ! -d "$UPLOADS_DIR" ]; then
    return   # 现役 uploads 根不在位（dev／Drive 后端／本脚本被装到别的机器）＝无从比对，禁据此报异常、也禁报「已核对」
  fi

  local tmpd ref="" mte n ex
  tmpd="$(mktemp -d "${TMPDIR:-/tmp}/app-sentinel.XXXXXX")" || {
    add_problem "files 覆盖比对未执行（临时目录建不出来）"
    return
  }
  mte="$(mtime_epoch "$mf")"
  if [ -n "$mte" ]; then
    ref="$tmpd/ref"
    touch_at "$((mte - FILES_GRACE_S))" "$ref" || ref=""
  fi

  awk -F'\t' '!/^#/ && $1!="" {print $1}' "$mf" | LC_ALL=C sort -u > "$tmpd/listed"
  # 现役面扫描走 `cd + find .`＝输出恒为 `./<rel>`，与入参路径形态彻底解耦：
  #   Windows 形入参下 `! -path "$UPLOADS_DIR/thumbs/*"` 恒不匹配（MSYS find 输出是 /c/… 形），
  #   thumbs 豁免静默失效＝误报缺口；而 awk -v 剥前缀同样被反斜杠吞掉转义（\p \k \s \c \u）。
  #   两个平台坑一次消除（2026-11-04 Windows 原生首跑实测，tests/test_backup_sentinel.py 双例抓住）。
  if [ -n "$ref" ]; then
    ( cd "$UPLOADS_DIR" && find . -type f ! -path "./thumbs/*" ! -newer "$ref" ) \
      | sed 's|^\./||' | LC_ALL=C sort -u > "$tmpd/live_rel"
  else
    ( cd "$UPLOADS_DIR" && find . -type f ! -path "./thumbs/*" ) \
      | sed 's|^\./||' | LC_ALL=C sort -u > "$tmpd/live_rel"
  fi
  LC_ALL=C comm -23 "$tmpd/live_rel" "$tmpd/listed" > "$tmpd/gap"
  FILES_COVERAGE_CHECKED=1
  n="$(wc -l < "$tmpd/gap" | tr -d ' ')"
  if [ "${n:-0}" -gt 0 ]; then
    ex="$(head -3 "$tmpd/gap" | tr '\n' ' ')"
    add_problem "files 覆盖缺口 ${n} 枚（现役有而名单无，例：${ex}）"
  fi
  rm -rf "$tmpd"
}

DATE_DIR="$BACKUP_ROOT/$ENV_LABEL/$TODAY"
if [ ! -d "$BACKUP_ROOT/$ENV_LABEL" ]; then
  echo "!! 备份根缺 env 目录：$BACKUP_ROOT/$ENV_LABEL" >&2
  exit 2
fi
check_leg "主 dump" "$DATE_DIR" "$DATE_DIR/data" ""
check_files_leg

# 告警通路：显式 SENTINEL_WEBHOOK → env FEISHU_WEBHOOK → global_config 的 feishu.alert_webhook（DB 现查，
# FEISHU_WEBHOOK 在生产 shared/.env 里并不存在，真值配在库内，故第三层必留）。
resolve_webhook() {
  if [ -n "${SENTINEL_WEBHOOK:-}" ]; then printf '%s' "$SENTINEL_WEBHOOK"; return; fi
  if [ -z "${DB_HOST:-}" ] && [ -f "$ENV_FILE" ]; then
    set -a; . "$ENV_FILE" >/dev/null 2>&1; set +a
  fi
  if [ -n "${FEISHU_WEBHOOK:-}" ]; then printf '%s' "$FEISHU_WEBHOOK"; return; fi
  if [ -n "${DB_HOST:-}" ] && command -v mysql >/dev/null 2>&1; then
    # 口令只进子进程 env（MYSQL_PWD），禁走 argv＝同 backup-dump.ts::dumpBase 口径：
    # argv 里的 -p<真值> 在共享机上 `ps` 直接可读，等于把库口令泄给同机所有进程。
    MYSQL_PWD="${DB_PASSWORD:-}" mysql -h"${DB_HOST}" -P"${DB_PORT:-3306}" -u"${DB_USER}" -D "${DB_DATABASE:-app}" -N -s -e \
      "SELECT value FROM global_config WHERE \`key\`='feishu.alert_webhook';" 2>/dev/null | head -1
  fi
}

send_alert() {
  local text="$1" wh=""
  if [ "$DRY_RUN" = "1" ]; then
    [ -n "$OUT_FILE" ] && printf '%s\n' "$text" >> "$OUT_FILE"
    printf '%s\n' "$text"
    return 0
  fi
  wh="$(resolve_webhook)"
  if [ -z "$wh" ]; then
    echo "!! 告警通路不可用（webhook 未解析），本条只落 $LOG_FILE" >&2
    return 1
  fi
  curl -s -o /dev/null --max-time 8 -X POST -H 'Content-Type: application/json' \
    -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"$text\"}}" "$wh"
}

if [ -n "$PROBLEMS" ]; then
  MSG="[备份哨兵] $ENV_LABEL $TODAY 夜备份异常：$PROBLEMS"
  send_alert "$MSG" || true
  printf '%s\tALERT\t%s\n' "$(date '+%F %T')" "$MSG" >> "$LOG_FILE" 2>/dev/null || true
  echo "$MSG"
  exit 1
fi

if [ "$FILES_COVERAGE_CHECKED" = "1" ]; then
  FILES_TXT="files 腿名单在位且覆盖比对无缺口"
else
  FILES_TXT="files 腿名单在位（现役 uploads 根不在位＝覆盖比对未执行）"
fi
MSG_OK="[备份哨兵] $ENV_LABEL $TODAY 夜备份正常（主 dump 腿收口出件，${FILES_TXT}）"
printf '%s\tOK\t%s\n' "$(date '+%F %T')" "$MSG_OK" >> "$LOG_FILE" 2>/dev/null || true
echo "$MSG_OK"
exit 0
