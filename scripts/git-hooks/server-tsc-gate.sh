#!/usr/bin/env bash
# server-tsc-gate.sh — server/ 域 TypeScript 门禁（Ratchet 只进不退 · P0-03 补丁）
#
# 【为什么不是裸 `tsc --noEmit`】
# P0-03 首版门禁直接跑 `cd server && npx tsc --noEmit`，结果 server/ 存量就有 345 条类型错误
# （start/routes.ts 79 / ScheduleShiftService.ts 48 / ItemService.ts 34 / tests/*.spec.ts 57 …），
# 门禁一生效即「任何含 server/ 的提交全部被拒」——守门员变成路障，团队只能 --no-verify 绕过，
# 反而比没有门禁更糟。
#
# 【Ratchet 语义】
# 基线 = scripts/git-hooks/server-tsc-baseline.txt（`file(line,col): TSxxxx` 指纹清单）。
#   · 出现基线外的**新错误** → 拒绝提交，并打印新增清单（fail-closed）。
#   · 基线内错误被修好 → 放行，但提示收紧基线（不自动改，避免静默吞掉进度）。
# 目标：基线逐次收紧至 0，届时本脚本等价于裸 `tsc --noEmit`（零错误即零基线）。
#
# 用法：
#   bash scripts/git-hooks/server-tsc-gate.sh                  # 校验（pre-commit 调用）
#   bash scripts/git-hooks/server-tsc-gate.sh --update-baseline # 修好错误后收紧基线
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASELINE="$REPO_ROOT/scripts/git-hooks/server-tsc-baseline.txt"

cd "$REPO_ROOT/server"

# 收集当前错误指纹：path(line,col): TSxxxx —— 丢弃错误描述正文（会随 TS 版本措辞变化而抖动）
CUR_FILE="$(mktemp)"
trap 'rm -f "$CUR_FILE"' EXIT
# 末尾 `|| true` 必需：set -o pipefail 下，tsc 非零退出（有错误）会让整条管道失败并终止脚本，
# 而「有错误」正是本脚本要处理的正常输入（结果靠指纹比对判定，不靠 tsc 退出码）。
# 增量编译缓存落 scripts/tmp/（gitignored，机器本地）：全量约 4.9s → 热约 1.3s。
# 错误指纹与全量逐条一致——已用注入错误对拍（全量 / 增量冷 / 增量热三者指纹相同）。
_TSB="$REPO_ROOT/scripts/tmp/tsc-cache/server.tsbuildinfo"
mkdir -p "$(dirname "$_TSB")"
npx tsc --noEmit --incremental --tsBuildInfoFile "$_TSB" 2>&1 \
  | grep -E "error TS" \
  | sed -E 's/^([^(]+\([0-9]+,[0-9]+\)): error (TS[0-9]+).*/\1: \2/' \
  | grep -v -F "scripts/tmp/" \
  | sort -u > "$CUR_FILE" || true
# scripts/tmp/ 过滤（2026-09-01）：该目录是 gitignored 临时产物区（探针/一次性脚本），
# 本就不该进任何门禁——与 docs_lint 既有口径一致（docs_lint 已排除 scripts/tmp/）。
# 使无关提交被本闸随机阻塞（竞态），属门禁误伤。

if [ "${1:-}" = "--update-baseline" ]; then
  cp "$CUR_FILE" "$BASELINE"
  echo "[server-tsc-gate] ✅ 基线已更新：$(wc -l < "$BASELINE" | tr -d ' ') 条（${BASELINE}）"
  exit 0
fi

if [ ! -f "$BASELINE" ]; then
  echo "[server-tsc-gate] ❌ 基线文件缺失：$BASELINE" >&2
  echo "[server-tsc-gate] 生成：bash scripts/git-hooks/server-tsc-gate.sh --update-baseline" >&2
  exit 1
fi

CUR_N="$(wc -l < "$CUR_FILE" | tr -d ' ')"
BASE_N="$(wc -l < "$BASELINE" | tr -d ' ')"

# 新增错误 = 当前有、基线无
NEW_FILE="$(mktemp)"
trap 'rm -f "$CUR_FILE" "$NEW_FILE"' EXIT
comm -23 "$CUR_FILE" <(sort -u "$BASELINE") > "$NEW_FILE"
NEW_N="$(wc -l < "$NEW_FILE" | tr -d ' ')"

if [ "$NEW_N" -gt 0 ]; then
  echo "[server-tsc-gate] ❌ 新增 TypeScript 错误 ${NEW_N} 条（基线外），提交已阻止。" >&2
  echo "[server-tsc-gate] 新增清单（file(line,col): 错误码）：" >&2
  sed 's/^/    /' "$NEW_FILE" >&2
  echo "[server-tsc-gate] 修复后重新 git add + commit；确需绕过请显式 git commit --no-verify。" >&2
  exit 1
fi

FIXED_N="$(comm -13 "$CUR_FILE" <(sort -u "$BASELINE") | wc -l | tr -d ' ')"
if [ "$FIXED_N" -gt 0 ]; then
  echo "[server-tsc-gate] ✅ 无新增错误（当前 ${CUR_N} / 基线 ${BASE_N}）。" >&2
  echo "[server-tsc-gate] ⚠️  已修好 ${FIXED_N} 条基线内错误，请收紧基线以保持只进不退：" >&2
  echo "[server-tsc-gate]      bash scripts/git-hooks/server-tsc-gate.sh --update-baseline" >&2
  exit 0
fi

echo "[server-tsc-gate] ✅ TypeScript 无新增错误（当前 ${CUR_N} = 基线 ${BASE_N}，ratchet 持平）"
exit 0
