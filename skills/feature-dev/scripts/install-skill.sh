#!/bin/bash
# install-skill.sh —— 安装/重装「功能开发技能 feature-dev」链接（幂等，一命令完成）
#
# 背景：技能权威文件在仓库根 skills/feature-dev/（随 git 版本化，clone 即得）。
#       各 agent 的技能加载器只认固定位置，用链接指过去、不复制正文：
#         1) 项目级 .qoder/skills/feature-dev → ../../skills/feature-dev
#            （仅本仓库 Qoder 会话生效）
#         2) 用户级 ~/.qoder-cn/skills/feature-dev → <repo>/skills/feature-dev
#            （供本机其他项目 / 其他 Qoder 会话加载）
#
# Windows 注意：Git Bash 的 `ln -s` 无权限时会**退化成复制目录**（第二真相源，改源不生效）。
#              故 Windows 一律用 junction（无需管理员权限）。POSIX 用符号链接。
#
# 自迭代约定：技能源文件（SKILL.md / references/）更新后必须重跑本脚本重装；
#             正文经链接即时生效，但 description 变更须重载窗口 / 新会话才进加载列表。
#             本仓只有本技能一份，不含业务语义。
#
# 用法：
#   bash skills/feature-dev/scripts/install-skill.sh [仓库根]
#   仓库根缺省取脚本所在位置的上级三级目录（……/skills/feature-dev/scripts → 仓库根）
set -euo pipefail

# -P：解析符号链接，取物理真实路径（防止经链接目录进入时推导出错误仓库根）。
SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="${1:-$(cd -P "$SCRIPT_DIR/../../.." && pwd)}"
REPO="$(cd -P "$REPO" && pwd)"

SRC="$REPO/skills/feature-dev"
if [[ ! -f "$SRC/SKILL.md" ]]; then
  echo "错误：未找到 $SRC/SKILL.md（仓库根推导不准？请用 install-skill.sh <仓库根> 显式指定）" >&2
  exit 1
fi

# 自指防线：SRC 与安装目标不得是同一路径（否则会造出自指链接，技能直接失效）。
USER_LINK="$HOME/.qoder-cn/skills/feature-dev"
if [[ "$SRC" == "$USER_LINK" ]]; then
  echo "错误：推导出的技能源与安装目标相同（${SRC}）——仓库根推导错误，已中止以免造出自指链接。" >&2
  echo "      请显式指定仓库根：bash scripts/install-skill.sh <仓库根>" >&2
  exit 1
fi

_is_windows() {
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) return 0 ;;
    *) return 1 ;;
  esac
}

# 删除旧安装点：Windows 先删 reparse point（junction 不动目标内容），旧版复制产物按普通目录删。
# 用 PowerShell 而非 cmd：Git Bash 下 cmd 的引号转义会破坏 Windows 路径。
_remove_install_point() {
  local link="$1"
  if [[ ! -e "$link" && ! -L "$link" ]]; then
    return 0
  fi
  if _is_windows; then
    local wlink
    wlink="$(cygpath -w "$link")"
    powershell -NoProfile -Command "\$p='$wlink'; \$i=Get-Item -LiteralPath \$p -Force -ErrorAction SilentlyContinue; if (\$i) { if (\$i.Attributes -band [IO.FileAttributes]::ReparsePoint) { \$i.Delete() } else { Remove-Item -LiteralPath \$p -Recurse -Force } }" >/dev/null
  else
    rm -rf "$link"
  fi
}

# 创建链接：Windows 用 junction；POSIX 用符号链接。创建后验证 SKILL.md 可达。
_make_link() {
  local link="$1" target="$2"
  _remove_install_point "$link"
  mkdir -p "$(dirname "$link")"
  if _is_windows; then
    local abs_target wlink
    abs_target="$(cd "$(dirname "$link")" && cd "$target" && pwd -W)"
    wlink="$(cygpath -w "$link")"
    powershell -NoProfile -Command "\$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path '$wlink' -Target '$abs_target' | Out-Null"
  else
    ln -sfn "$target" "$link"
  fi
  if [[ ! -f "$link/SKILL.md" ]]; then
    echo "错误：链接创建失败或不可达：$link" >&2
    exit 1
  fi
}

# 1) 项目级链接 · Qoder（相对路径语义，仅本仓库生效）
_make_link "$REPO/.qoder/skills/feature-dev" "../../skills/feature-dev"
echo "✓ 项目级链接（qoder）：$REPO/.qoder/skills/feature-dev -> ../../skills/feature-dev"

# 2) 用户级链接（绝对路径，本机所有 Qoder 会话可用）
_make_link "$HOME/.qoder-cn/skills/feature-dev" "$SRC"
echo "✓ 用户级链接：$HOME/.qoder-cn/skills/feature-dev -> $SRC"

echo ""
echo "完成。当前会话如未自动感知，可稍后另开新会话生效。"
echo "卸载：删除上述链接即可（删除不影响仓库 skills/feature-dev 源文件）。"
