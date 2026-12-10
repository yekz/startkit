#!/usr/bin/env bash
# scripts/tmp-sweep.sh — multipart 临时件的手工清扫（2026-10-15 ECS 体检 §7 Q-新1 的发布前止血腿）
#
# 扫什么：`@adonisjs/bodyparser` 落在 os.tmpdir() 里的 multipart 临时件。命名单源 =
#   `server/config/bodyparser.ts` 的 `tmpFileName` ⇒ `file-<毫秒>-<base36>`，无扩展名。
#   根修在应用侧（`server/app/services/upload.ts` 的 `discardMultipartTmp`，`saveUpload` 出口 try/finally），
#   判据见 `server/tests/upload_tmp_cleanup.spec.ts`。根修只随发布进现役，故本脚本覆盖「入库后到部署前」
#   那段窗口（现网实测泄漏速率 ≈197 MB/日＝295 枚／590 MB／三日）。
#
# 三条安全边界（缺一即不删）：
#   1. 文件名逐字符命中 `^file-[0-9]{6,}-[a-z0-9]{1,12}$`（禁顺手清掉同机别人的临时件）；
#   2. 只删当前用户持有的普通文件，且不递归（maxdepth 1，目录一律不碰）；
#   3. 只删早于地板年龄的那批（默认 60 分钟——一枚上传的读流在请求内完成，超一小时即不在途）。
#
# 默认只报告不删（dry-run）。删除必须显式带 `--apply`。
#
# ⚠️ 本脚本禁进 crontab（两个理由，别拿它当定时任务）：
#   ① 现役 release 目录里它可能还不存在（脚本随 release 走 `current/scripts/`），定时器会按分钟刷
#      「No such file or directory」，把 cron.log 变成噪音源；
#   ② 部署完成后根修自己就在执法，cron 只剩重复劳动与一条无人复核的自动删。
#   手工按需跑的姿势（cwd=仓库根，脚本内容走 stdin，不在现网留落点）：
#     ssh -i ~/deploy.pem -o StrictHostKeyChecking=accept-new "www@${SSH_HOST:?必须设置 SSH_HOST 环境变量（ECS 主机地址）}" 'bash -s' < scripts/tmp-sweep.sh
#     同一行结尾加 ` 'bash -s' -- --apply` 即执行删除（先看完上面的读数再决定）。
set -euo pipefail

usage() {
  cat <<'EOF'
用法: bash scripts/tmp-sweep.sh [--dir <目录>] [--min-age-min <分钟>] [--apply]
  --dir            目标目录，默认 /tmp（须与服务进程 os.tmpdir() 同口径）
  --min-age-min    年龄地板（分钟），默认 60
  --apply          实际删除；不带则只报告
EOF
}

TARGET='/tmp'
APPLY=0
MIN_AGE_MIN=60

while [ $# -gt 0 ]; do
  case "$1" in
    --dir)
      if [ $# -lt 2 ]; then echo "--dir 缺参数" >&2; usage; exit 2; fi
      TARGET="$2"; shift 2 ;;
    --min-age-min)
      if [ $# -lt 2 ]; then echo "--min-age-min 缺参数" >&2; usage; exit 2; fi
      MIN_AGE_MIN="$2"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage; exit 2 ;;
  esac
done

case "$MIN_AGE_MIN" in
  ''|*[!0-9]*) echo "--min-age-min 须是非负整数，实际=${MIN_AGE_MIN}" >&2; exit 2 ;;
esac
if [ ! -d "$TARGET" ]; then echo "目标目录不存在: ${TARGET}" >&2; exit 2; fi

# 文件大小读数：GNU coreutils（现网 ECS）与 BSD stat（本机 macOS）双端运行时探测
file_size() {
  if stat -c %s "$1" >/dev/null 2>&1; then stat -c %s "$1"; else stat -f %z "$1"; fi
}

ME="$(id -un)"
echo "扫描目录=${TARGET}  持有者=${ME}  年龄地板=${MIN_AGE_MIN} 分钟  模式=$( [ "$APPLY" -eq 1 ] && echo '删除(--apply)' || echo '只报告(dry-run)' )"

matched=0
matched_bytes=0
acted=0
acted_bytes=0
skipped_name=0

# 只取「平文件 + 当前用户 + 超龄 + file-* 前缀」四件全中的候选；名字的严格形态在循环里再判一次
while IFS= read -r path; do
  [ -n "$path" ] || continue
  name="${path##*/}"
  if [[ ! "$name" =~ ^file-[0-9]{6,}-[a-z0-9]{1,12}$ ]]; then
    skipped_name=$((skipped_name + 1))
    continue
  fi
  bytes="$(file_size "$path")"
  matched=$((matched + 1))
  matched_bytes=$((matched_bytes + bytes))
  if [ "$APPLY" -eq 1 ]; then
    rm -f "$path"
    acted=$((acted + 1))
    acted_bytes=$((acted_bytes + bytes))
    echo "已删 ${path}（${bytes} B）"
  else
    echo "候选 ${path}（${bytes} B）"
  fi
done < <(find "$TARGET" -maxdepth 1 -type f -user "$ME" -mmin +"$MIN_AGE_MIN" -name 'file-*' 2>/dev/null)

matched_kb=$((matched_bytes / 1024))
acted_kb=$((acted_bytes / 1024))
echo "命中=${matched} 枚（${matched_kb} KB）  跳过=${skipped_name} 枚（名形不合 bodyparser 的 file-<毫秒>-<base36>）  已删除=${acted} 枚（${acted_kb} KB）"
if [ "$APPLY" -eq 1 ]; then
  echo "已删除=${acted} 枚（${acted_kb} KB）"
else
  echo "未删除：dry-run。确认读数后加 --apply 执行。"
fi
