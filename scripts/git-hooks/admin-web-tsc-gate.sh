#!/usr/bin/env bash
# admin-web-tsc-gate.sh — admin-web/ 域 TypeScript 门禁（Ratchet 只进不退）
# 基线 = 存量 48 条 UI 组件预存错误；新增错误拒，修好提示收紧
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASELINE="$REPO_ROOT/scripts/git-hooks/admin-web-tsc-baseline.txt"

cd "$REPO_ROOT/admin-web"

CUR_FILE="$(mktemp)"
trap 'rm -f "$CUR_FILE"' EXIT

# vue-tsc 输出格式：src/xxx(line,col): error TSxxxx: msg
# 增量编译缓存落 scripts/tmp/（gitignored，机器本地）：全量约 6.9s → 热约 2.8s。
# 错误指纹与全量逐条一致——已用注入错误对拍（全量 / 增量冷 / 增量热三者指纹相同）。
_TSB="$REPO_ROOT/scripts/tmp/tsc-cache/admin-web.tsbuildinfo"
mkdir -p "$(dirname "$_TSB")"
npx vue-tsc --noEmit --incremental --tsBuildInfoFile "$_TSB" 2>&1 \
  | grep "error TS" \
  | sed -E 's/\(([0-9]+,[0-9]+)\): error (TS[0-9]+).*/(\1): \2/' \
  | grep -v "node_modules" \
  | sort -u > "$CUR_FILE" || true

if [ "${1:-}" = "--update-baseline" ]; then
  cp "$CUR_FILE" "$BASELINE"
  echo "[admin-web-tsc-gate] ✅ 基线已更新：$(wc -l < "$BASELINE" | tr -d ' ') 条"
  exit 0
fi

if [ ! -f "$BASELINE" ]; then
  echo "[admin-web-tsc-gate] ❌ 基线文件缺失：$BASELINE" >&2
  echo "  生成：bash scripts/git-hooks/admin-web-tsc-gate.sh --update-baseline" >&2
  exit 1
fi

NEW=$(comm -23 "$CUR_FILE" "$BASELINE" | head -50)
if [ -n "$NEW" ]; then
  echo "[admin-web-tsc-gate] ❌ 存在基线外新增类型错误，提交已阻止。" >&2
  echo "$NEW" >&2
  exit 1
fi

FIXED=$(comm -13 "$CUR_FILE" "$BASELINE")
FIXED_COUNT=0
if [ -n "$FIXED" ]; then
  FIXED_COUNT=$(echo "$FIXED" | wc -l | tr -d ' ')
fi

if [ "$FIXED_COUNT" -gt 0 ]; then
  echo "[admin-web-tsc-gate] ✅ 无新增错误；已有 $FIXED_COUNT 条修好——建议收紧：--update-baseline"
else
  echo "[admin-web-tsc-gate] ✅ 无新增类型错误"
fi
