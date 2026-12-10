#!/usr/bin/env bash
# self-refresh.sh — 钩子安装态自我刷新公共逻辑（被 pre-commit / commit-msg 源入，不独立运行）。
#
# 背景（2026-08-26 固化）：.git/hooks/ 是本地态，不随 clone 同步；源码 scripts/git-hooks/*
#   更新后，已安装的钩子会静默落后（曾发生 8/23→8/26 缺 4 项门禁 + commit-msg 未装，
#   导致冻结层守卫形同虚设）。本机制让钩子「靠机器自愈而非靠人记得重跑 install-git-hooks」。
#
# 机制：
#   比对 .git/hooks/{pre-commit,commit-msg,pre-merge-commit,post-commit} 与源码
#   scripts/git-hooks/ 的内容（cmp）；
#   任一不一致（或缺失）→ 调用 install-git-hooks.sh --force 重装全部钩子 →
#   重装后复校一致 → 令调用方 re-exec 自身（新门禁对本次提交即刻生效，不拖到下次 commit）。
#   刷新失败 → 不 re-exec（沿用当前安装态，避免陷入死循环）。
#
# 返回约定（供调用方 if 判定）：
#   0 且 _HOOK_JUST_REFRESHED=1 → 已刷新，调用方须 exec 自身重跑
#   0 且 _HOOK_JUST_REFRESHED=0 → 已是最新，无需刷新
#   1                          → 刷新失败（调用方继续用当前态，不 re-exec）
set -euo pipefail

_hook_self_refresh() {
  local SCRIPT_DIR REPO_ROOT HOOKS_DIR SRC_DIR _GITCD _h _need _ok
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  # 鲁棒求仓库根：优先 git rev-parse（钩子被 git 以任意 $0 形态调用时均可靠），
  # 回退到 BASH_SOURCE 推导（脚本独立调试场景）。
  # 2026-08-26 修复：cd+pwd 括入子 shell，避免 `(rev-parse || cd) && pwd` 拼接两行路径。
  REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || (cd "$SCRIPT_DIR/../.." && pwd))"
  # hooks 落点 = 公共 gitdir（worktree 兼容，2026-09-14）：worktree 的 .git 是指针文件
  # 非目录，旧 `$REPO_ROOT/.git/hooks` 在 worktree 下恒不存在 → 自检永远判「未装」→
  # 每次提交都触发 --force 重装（且 install-git-hooks 修好后仍会在此复校失败）。
  # git 在 worktree 提交时同样到 commondir 找钩子，故对齐到 `--git-common-dir/hooks`。
  _GITCD="$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null \
          || git -C "$REPO_ROOT" rev-parse --git-common-dir 2>/dev/null || true)"
  # 「绝对」必须同时认 POSIX `/…` 与 Windows 盘符 `X:/…`、`X:\…`（与 pre-merge-commit、
  # scripts/git-lock 同口径）：只认首字符 `/` 会把主仓 gitdir 当相对路径拼到工作树根后，
  # 自检遂恒判「未装」→ 每次提交都 --force 重装、复校又失败。
  case "$_GITCD" in
    '') HOOKS_DIR="$REPO_ROOT/.git/hooks" ;;           # 取不到（非 git 环境）回退旧路径
    /* | [A-Za-z]:[/\\]*) HOOKS_DIR="$_GITCD/hooks" ;;
    ?*) HOOKS_DIR="$REPO_ROOT/$_GITCD/hooks" ;;
  esac
  SRC_DIR="$REPO_ROOT/scripts/git-hooks"

  # 清单与 install-git-hooks.sh 的 HOOK_NAMES 同集（装机脚本头部注释是形态说明）：
  # 少一条 = 那条钩子的安装态落后/缺装时无人自愈（pre-merge-commit 缺位即「合并提交零门禁」，
  # post-commit 缺位即「--no-verify 跳过标记闸」不可见）。
  _need=0
  for _h in pre-commit commit-msg pre-merge-commit post-commit; do
    if [ ! -f "$HOOKS_DIR/$_h" ] || ! cmp -s "$SRC_DIR/$_h" "$HOOKS_DIR/$_h"; then
      _need=1
      break
    fi
  done

  if [ "$_need" = "0" ]; then
    _HOOK_JUST_REFRESHED=0
    return 0
  fi

  echo "[self-refresh] ⚠️ 钩子安装态落后于源码（scripts/git-hooks/），自动重装全部钩子…" >&2
  if bash "$REPO_ROOT/scripts/install-git-hooks.sh" --force >&2; then
    _ok=1
    for _h in pre-commit commit-msg pre-merge-commit post-commit; do
      if [ ! -f "$HOOKS_DIR/$_h" ] || ! cmp -s "$SRC_DIR/$_h" "$HOOKS_DIR/$_h"; then
        _ok=0
        break
      fi
    done
    if [ "$_ok" = "1" ]; then
      echo "[self-refresh] ✅ 钩子已刷新至源码版本" >&2
      _HOOK_JUST_REFRESHED=1
      return 0
    fi
  fi

  echo "[self-refresh] ❌ 钩子刷新失败（install-git-hooks.sh 返回非 0 或复校仍不一致），本次提交沿用当前安装态" >&2
  _HOOK_JUST_REFRESHED=0
  return 1
}
