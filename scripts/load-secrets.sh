#!/usr/bin/env bash
# load-secrets.sh — 从 canon.secrets.yaml 读取第三方密钥，注入为 server 运行所需环境变量。
# 与 openid 同套 gitignored 机密治理。
#
# 用法：
#   bash scripts/load-secrets.sh <命令...>        # 注入机密环境变量后执行该命令
#   # 或仅把机密导出到当前 shell：
#   eval "$(python3 scripts/load-secrets.py)"
#
# 说明：导出的变量名与 server 读取的 env 键同名（QWEN_API_KEY、FEISHU_WEBHOOK、
#       WECHAT_* / FEISHU_APP_* 等，详见 load-secrets.py 头部清单）。
#       用工关系模板真值改由 canon.d/data.wx_employee_templates.yaml 单源提供。
set -euo pipefail

# 解析仓库根：优先 Windows 原生路径（pwd -W），避免 MSYS /d/... 被 native python 误读为 D:\d\...
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && { pwd -W 2>/dev/null || pwd; })"
SCRIPT="$REPO_ROOT/scripts/load-secrets.py"

# 选用可解析 canon/密钥的 python（需 pyyaml；canon_schema 还需 pydantic）。优先级：
#   1) managed venv（yaml+pydantic 齐备）
#   2) macOS managed venv（yaml+pydantic）
#   3) managed windows 裸版本 3.13.12（仅需 yaml，load-secrets 够用）
#   4) PATH 中的 python3 / python（须能 import yaml，自动排除微软商店别名）
# 均不可用 → 明确报错，不让微软商店别名静默接管（会弹商店或报 "Python was not found"）。
PY=""
if [ -x "$HOME/.workbuddy/binaries/python/envs/default/Scripts/python.exe" ] \
   && "$HOME/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -c "import yaml, pydantic" 2>/dev/null; then
  PY="$HOME/.workbuddy/binaries/python/envs/default/Scripts/python.exe"
elif [ -x "$HOME/.workbuddy/binaries/python/envs/default/bin/python3" ] \
   && "$HOME/.workbuddy/binaries/python/envs/default/bin/python3" -c "import yaml, pydantic" 2>/dev/null; then
  PY="$HOME/.workbuddy/binaries/python/envs/default/bin/python3"
elif [ -x "$HOME/.workbuddy/binaries/python/versions/3.13.12/python.exe" ] \
   && "$HOME/.workbuddy/binaries/python/versions/3.13.12/python.exe" -c "import yaml" 2>/dev/null; then
  PY="$HOME/.workbuddy/binaries/python/versions/3.13.12/python.exe"
elif command -v python3 >/dev/null 2>&1 && python3 -c "import yaml" 2>/dev/null; then
  PY="python3"
elif command -v python >/dev/null 2>&1 && python -c "import yaml" 2>/dev/null; then
  PY="python"
fi
if [ -z "$PY" ]; then
  echo "!! 错误：未找到可解析 canon 密钥的 Python（需 pyyaml）。" >&2
  echo "   已探测：managed venv / managed windows 裸版本 / PATH python3 / python。" >&2
  echo "   本机若只有微软商店别名，请安装 Python 并 pip install pyyaml，或确认 WorkBuddy managed python 路径。" >&2
  exit 1
fi

if [ ! -f "$SCRIPT" ]; then
  echo "错误：找不到 $SCRIPT" >&2
  exit 1
fi

exec "$PY" "$SCRIPT" "$@"
