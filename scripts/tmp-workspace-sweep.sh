#!/usr/bin/env bash
# scripts/tmp-workspace-sweep.sh — 仓库内 tmp 目录的手工清理（待办 P2④：scripts/tmp 366 MB / 81,789 文件无保留期）
#
# 干什么：删掉仓库内 tmp 目录里「超过保留期的普通文件」。目录本身一律保留。
#   默认目标 = scripts/tmp（366 MB 的主头）。
#   --siblings 追加 tools/tmp 与 server/scripts/tmp（两个已知的同类目录，实测各 0 B / 4 KB）。
#
# 五条安全边界（缺一即不删）：
#   1. 目标只认三个在册相对路径，且 realpath 必须落在本仓库内。其余一律 rc 2 拒绝，不猜、不跟随。
#   2. 只删普通文件（find -type f）。符号链接、目录、socket 一律不碰；不递归删目录。
#   3. 只删 mtime 早于保留期（默认 7 天）的那批；新文件（活跃 pytest basetemp、vite-cache）天然幸存。
#   4. 删除走 NUL 分隔清单＋逐条前缀复核，禁递归删除、禁通配、禁递归类选项。
#   5. 默认 dry-run，一行不删。删除必须显式 `--apply`。
#
# ⚠️ 本脚本禁进 crontab / systemd timer / 任何定时任务：
#   远端 CI 已启用（根 AGENTS.md §1.1 2026-12-11 裁定），且 scripts/tmp 里同时有他人会话正在用的
#   vite-cache 与 pytest basetemp。定时删会在别人跑测试的窗口里制造假红。只许人看完 dry-run 读数后手跑。
#
# 手工姿势（cwd=仓库根）：
#   bash scripts/tmp-workspace-sweep.sh                     # 只报告（安全，随时可跑）
#   bash scripts/tmp-workspace-sweep.sh --max-age-days 3    # 换保留期再报告
#   bash scripts/tmp-workspace-sweep.sh --apply             # 真删（确认无 pytest 在跑）
set -euo pipefail

usage() {
  cat <<'EOF'
usage: bash scripts/tmp-workspace-sweep.sh [--max-age-days N] [--apply] [--siblings] [--help]

  --max-age-days N  保留期（天，正整数，默认 7）。只删 mtime 早于 N 天的普通文件。
  --apply           实际删除。不带此开关时只报告（dry-run），一行不删。
  --siblings        目标追加 tools/tmp 与 server/scripts/tmp（默认只清 scripts/tmp）。
  -h, --help        打印本帮助。
EOF
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd -P)"

# Windows 盘符形态（C:/...）路径大小写不敏感，前缀复核时只在此类平台上加一次小写兜底。
case "$(uname -s 2>/dev/null || echo unknown)" in
  MSYS*|MINGW*|CYGWIN*) WIN_PATHS=1 ;;
  *) WIN_PATHS=0 ;;
esac

DEFAULT_MAX_AGE_DAYS=7
LIST_LIMIT=200
ALLOWED_REL="scripts/tmp tools/tmp server/scripts/tmp"

MAX_AGE_DAYS="$DEFAULT_MAX_AGE_DAYS"
APPLY=0
SIBLINGS=0

while [ $# -gt 0 ]; do
  case "$1" in
    --max-age-days)
      if [ $# -lt 2 ]; then echo "error: --max-age-days needs a value" >&2; usage; exit 2; fi
      MAX_AGE_DAYS="$2"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    --siblings) SIBLINGS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

# 保留期校验：正整数。0 会把「刚写的文件」也算超期，等于全删，必须挡住。
case "$MAX_AGE_DAYS" in
  ''|*[!0-9]*) echo "error: --max-age-days must be a positive integer, got: ${MAX_AGE_DAYS}" >&2; exit 2 ;;
esac
if [ "$MAX_AGE_DAYS" -lt 1 ]; then
  echo "error: --max-age-days must be >= 1, got: ${MAX_AGE_DAYS}" >&2
  exit 2
fi

# 仓库根自证：脚本被复制到别处跑时，边界话术会失真，直接拒绝。
case "$REPO_ROOT" in
  ''|'/') echo "error: cannot resolve repository root from ${SCRIPT_DIR}" >&2; exit 2 ;;
esac
if [ ! -d "${REPO_ROOT}/scripts" ]; then
  echo "error: ${REPO_ROOT} does not look like this repository root (no scripts/ dir)" >&2
  exit 2
fi
REPO_ROOT_REAL="$(cd "${REPO_ROOT}" && pwd -P)"

age_minutes=$((MAX_AGE_DAYS * 1440))

# 目标清单：只从在册相对路径里取，逐个过 realpath 边界。越界的直接丢。
TARGETS=''
if [ "$SIBLINGS" -eq 1 ]; then
  candidates="$ALLOWED_REL"
else
  candidates='scripts/tmp'
fi
for rel in $candidates; do
  abs="${REPO_ROOT_REAL}/${rel}"
  if [ ! -d "$abs" ]; then
    echo "skip: target does not exist: ${rel}" >&2
    continue
  fi
  real="$(cd "$abs" && pwd -P)"
  case "$real" in
    "${REPO_ROOT_REAL}/${rel}") ;;
    *) echo "error: target escapes the repository boundary: ${rel} -> ${real}" >&2; exit 2 ;;
  esac
  TARGETS="${TARGETS}${real}
"
done

# 目标清空的极端情形：在册目录都不存在，直接 rc 0 退出（无害空跑）。
if [ -z "$TARGETS" ]; then
  echo "result: no target directory exists; nothing to do."
  exit 0
fi

# 注意：这里必须写成 if，不能写 `[ ... ] && x=...`——后者在条件为假时整条 AND 列表 rc=1，
# 配上 `set -e` 会让脚本在 dry-run（默认路径）上静默退出 1。2026-11-10 实测踩过。
apply_label='dry-run'
if [ "$APPLY" -eq 1 ]; then
  apply_label='apply'
fi
echo "repo=${REPO_ROOT_REAL}"
echo "mode=${apply_label} max-age-days=${MAX_AGE_DAYS} age-minutes=${age_minutes} list-limit=${LIST_LIMIT}"

# KB 读数：du 双端共通（-s -k）。取不到时记 0，不让读数缺失挡住流程。
du_kb() {
  du -sk "$1" 2>/dev/null | awk 'NR==1{print $1}' || echo 0
}

total_before_kb=0
total_after_kb=0
total_stale=0
total_deleted=0
total_stale_kb=0

while IFS= read -r target; do
  [ -n "$target" ] || continue
  before_kb="$(du_kb "$target")"
  [ -n "$before_kb" ] || before_kb=0

  list="$(mktemp "${TMPDIR:-/tmp}/tmp-workspace-sweep.XXXXXX")"
  # -mindepth 1：目录本身永不进清单。-type f：符号链接与目录天然排除。-mmin：按分钟精确比对保留期。
  find "$target" -mindepth 1 -type f -mmin "+${age_minutes}" -print0 >"$list" 2>/dev/null || true

  stale="$(tr -cd '\0' <"$list" | wc -c | tr -d '[:space:]')"
  [ -n "$stale" ] || stale=0

  stale_kb=0
  if [ "$stale" -gt 0 ]; then
    # 空清单不能进 du（du 无操作数会去量 cwd）。多批 xargs 会吐多条 total，逐条累加。
    stale_kb="$(xargs -0 -n 500 du -ck <"$list" 2>/dev/null | awk '$NF == "total" { s += $1 } END { print s + 0 }')"
    [ -n "$stale_kb" ] || stale_kb=0
  fi

  echo "---"
  echo "target=${target}"
  echo "size-before-kb=${before_kb}"
  echo "stale-files=${stale} stale-kb=${stale_kb}"

  if [ "$stale" -gt 0 ]; then
    shown=0
    while IFS= read -r path; do
      if [ "$shown" -ge "$LIST_LIMIT" ]; then
        echo "  ... listing truncated at ${LIST_LIMIT} entries"
        break
      fi
      echo "  ${path}"
      shown=$((shown + 1))
    done < <(tr '\0' '\n' <"$list")
  fi

  deleted=0
  if [ "$APPLY" -eq 1 ] && [ "$stale" -gt 0 ]; then
    # 逐条复核前缀后才 rm。清单来自 find，路径形态可能与 $target 不同（MSYS 会把 /c/... 写成 C:/...），
    # 故前缀用同一条 find 按同一入参现取，保证与清单逐字同形；仅在 Windows 形态下加小写兜底。
    deleted="$(xargs -0 -n 200 sh -c '
      d="$1"; win="$2"; shift 2
      d_find="$(find "$d" -maxdepth 0 -print 2>/dev/null)"
      [ -n "$d_find" ] || d_find="$d"
      d_find="${d_find%/}"
      d_lc="$(printf "%s" "$d_find" | tr "A-Z" "a-z")"
      n=0
      for f in "$@"; do
        ok=0
        case "$f" in
          "$d_find"/*) ok=1 ;;
        esac
        if [ "$ok" -eq 0 ] && [ "$win" -eq 1 ]; then
          f_lc="$(printf "%s" "$f" | tr "A-Z" "a-z")"
          case "$f_lc" in
            "$d_lc"/*) ok=1 ;;
          esac
        fi
        if [ "$ok" -eq 1 ] && [ -f "$f" ]; then
          rm -f -- "$f" && n=$((n + 1))
        else
          echo "error: refused path outside target: $f" >&2
        fi
      done
      echo "$n"
    ' _ "$target" "$WIN_PATHS" <"$list" | awk '{ s += $1 } END { print s + 0 }')"
    [ -n "$deleted" ] || deleted=0
  fi

  after_kb="$(du_kb "$target")"
  [ -n "$after_kb" ] || after_kb=0
  echo "size-after-kb=${after_kb}"
  echo "deleted-files=${deleted}"

  rm -f -- "$list"

  total_before_kb=$((total_before_kb + before_kb))
  total_after_kb=$((total_after_kb + after_kb))
  total_stale=$((total_stale + stale))
  total_stale_kb=$((total_stale_kb + stale_kb))
  total_deleted=$((total_deleted + deleted))
done < <(printf '%s' "$TARGETS")

echo "==="
echo "summary: stale-files=${total_stale} stale-kb=${total_stale_kb} deleted-files=${total_deleted}"
echo "summary: size-before-kb=${total_before_kb} size-after-kb=${total_after_kb}"
if [ "$APPLY" -eq 1 ]; then
  echo "result: applied. stale files older than ${MAX_AGE_DAYS} days were removed; directories kept."
else
  echo "result: dry-run. nothing deleted. re-run with --apply to remove the listed files."
fi
