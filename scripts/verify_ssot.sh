#!/usr/bin/env bash
# verify_ssot.sh — SSOT 守卫一键验收（机器强制的总闸门）。
#
# 串联全部守卫，任一 FAIL 即非零退出（fail-closed），验收不靠人肉：
#   1. build_docs --compile        生成式文档统一编译（消除 clone 后 docs/generated 缺失）
#   2. build_docs --compile-check  编译产物与真源新鲜度（整篇 + 原地块）
#   3. check_canon_refs            占位符双向审计（正向幽灵 FAIL / 反向零引用 WARN）
#   4. check_ssot                  漂移扫描 + 幽灵 token + 设计契约反查
#   5. docs_lint                   文档一致性（死链 / 术语漂移 / 版本漂移 / 孤儿文档）
#   6. check_ssot_completeness     完备性报告（该收归未收归的反向发现，WARN 级）
#   7. stability guard             稳定性分层守卫自检（2026-08-26 增：冻结/受控层变更拦截 + 标记强制）
#   8. pytest tests/               全量回归（守卫的守卫 + 引擎单测）
#
# 用法：
#   bash scripts/verify_ssot.sh          # 全量验收（默认）
#   bash scripts/verify_ssot.sh --quick  # 跳过 pytest（快速门禁面，CI 分层用）
#   bash scripts/verify_ssot.sh --check  # 只跑编译新鲜度 + 占位符 + check_ssot（纯文档面）
#
# 与 pre-commit 的关系：pre-commit 按「变更范围裁剪」只跑本次相关守卫（快）；
# 本脚本是无裁剪的完整验收面（commit 前 / 发布前 / 明早验收用）。
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

# ---- python 解释器探测（与 pre-commit 同款：优先能跑 pytest 的托管环境） ----
CANDIDATES=(
  "$HOME/.workbuddy/binaries/python/envs/default/Scripts/python.exe"
  "$HOME/.workbuddy/binaries/python/envs/default/bin/python3"
  "$HOME/.workbuddy/binaries/python/versions/3.13.12/bin/python3"
  "python3"
  "python"
)
PY=""
for c in "${CANDIDATES[@]}"; do
  if { [ -x "$c" ] || command -v "$c" >/dev/null 2>&1; } && "$c" -m pytest --version >/dev/null 2>&1; then
    PY="$c"; break
  fi
done
if [ -z "$PY" ]; then
  echo "[verify_ssot] ❌ 未找到可运行 pytest 的 python 解释器（fail-closed）" >&2
  exit 1
fi

MODE="full"
[ $# -gt 0 ] && case "$1" in
  --quick) MODE=quick ;;
  --check) MODE=check ;;
  -h|--help) sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "未知参数: $1（--quick / --check / --help）" >&2; exit 2 ;;
esac

PASS=0; FAIL=0
run() {  # run <名称> <命令...>
  local name="$1"; shift
  echo ""
  echo "════════════════════════════════════════════"
  echo "▶ [$name]"
  echo "════════════════════════════════════════════"
  if "$@"; then
    echo "✅ [$name] 通过"
    PASS=$((PASS+1))
  else
    echo "❌ [$name] FAIL（退出码 $?）" >&2
    FAIL=$((FAIL+1))
  fi
}

echo "🧪 SSOT 守卫一键验收（MODE=$MODE · python=${PY}）"
echo "   开始：$(date '+%Y-%m-%d %H:%M:%S')"

run "1/生成式文档统一编译"    "$PY" tools/build_docs.py --compile
run "2/编译产物新鲜度"        "$PY" tools/build_docs.py --compile-check
run "3/占位符双向审计"        "$PY" tools/check_canon_refs.py
run "4/SSOT 守卫总检"         "$PY" tools/check_ssot.py
run "5/文档一致性"            "$PY" scripts/docs_lint.py
run "6/SSOT 完备性报告"       "$PY" tools/check_ssot_completeness.py --quiet

if [ "$MODE" = "check" ]; then
  echo ""
  echo "✅ --check 模式完成（文档面 6 项）"
  exit $FAIL
fi

if [ "$MODE" = "quick" ]; then
  echo ""
  echo "✅ --quick 模式完成（跳过 pytest，8 项中的 6 项）"
  exit $FAIL
fi

# 全量模式：稳定性守卫自检 + pytest 回归
run "7/稳定性分层守卫自检" "$PY" -m pytest tests/test_stability_guard.py -q
run "8/全量 pytest"           "$PY" -m pytest tests/ -q

echo ""
echo "════════════════════════════════════════════"
if [ "$FAIL" = "0" ]; then
  echo "🎉 SSOT 守卫一键验收全部通过（${PASS} 项）—— $(date '+%Y-%m-%d %H:%M:%S')"
  exit 0
else
  echo "❌ SSOT 守卫验收 FAIL：通过 ${PASS} 项 / 失败 ${FAIL} 项" >&2
  exit 1
fi
