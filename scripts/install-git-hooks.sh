#!/usr/bin/env bash
# install-git-hooks.sh — 安装 git 门禁到 .git/hooks/（提交前/提交消息强制）。
#
# 背景：SSOT 守卫机制「靠机器强制而非靠 AI 记住」——但 .git/hooks/ 是每个 clone
# 独立的本地态，不随仓库同步。本脚本是新 clone 环境（或本机）唯一入口：
#   pre-commit → scripts/git-hooks/pre-commit（提交前全门禁）
#   commit-msg → scripts/git-hooks/commit-msg（commit message 标记强制，2026-08-26 增）
#   pre-merge-commit → scripts/git-hooks/pre-merge-commit（合并自动提交派发同一套门禁；
#     git 缺该钩子时不回退跑 pre-commit，实测派发面只剩 commit-msg → 合并树可零守卫入库）
#   post-commit → scripts/git-hooks/post-commit（非闸：--no-verify 跳过标记闸时登记可见欠账）
#
# 用法：
#   bash scripts/install-git-hooks.sh            # 安装（幂等：已装且内容一致则跳过）
#   bash scripts/install-git-hooks.sh --force    # 强制覆盖（源码变更后刷新）
#
# 验证安装：
#   bash scripts/install-git-hooks.sh --check    # 仅检查是否已安装且与源码一致
#
# 设计要点：
#   - 幂等：目标已存在且内容与源码逐字节一致 → 跳过（重复执行无副作用）。
#     一致性判据通道：`cmp -s` 优先，无 cmp 时回落 sha256（两条通道结论相同，见 _same_content）。
#   - 并发安全：写入一律「同目录临时文件 + mv -f 原子替换」，禁就地覆盖——并行会话的门禁
#     可能正按偏移量读着同一份共享钩子（详见安装段注释与 tests/test_install_git_hooks_atomic.py）。
#   - 漂移感知：目标存在但内容与源码不一致 → 提示 --force 刷新（源码是权威）。
#   - 仓库根自动定位：支持从任意子目录执行。
#   - git 写操作不做（只写 .git/hooks/，属本地安装态，非版本库内容）。
#
# 已移至 .git/hooks-disabled/。本脚本与 scripts/git-hooks/ 源码**保留但不默认调用**，
# 仅作为「临时恢复门禁」的可回退工具；常规提交一律走裸 git commit + 自觉回归。
# self-refresh.sh 只在钩子被触发时运行，钩子卸载后不会再自动重装。
set -euo pipefail

# ---- 仓库根 + gitdir 定位（worktree 兼容，2026-09-14）----
# 旧版按「$REPO_ROOT/.git 目录存在性」判仓库 → git worktree 下 .git 是**指针文件**
# （内容 "gitdir: <主仓>/.git/worktrees/<name>"）被误判「非 git 仓库」，钩子安装/自检
# 全线不可用（与 stability_common 2026-09-12、git-lock.py 同族第三处）。
# 统一走 `git rev-parse --git-common-dir`：钩子只装公共 gitdir（主仓 .git/hooks/），
# worktree 私有 gitdir 无 hooks 语义（git 在 worktree 提交时同样到 commondir 找钩子）。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
_GIT_COMMON_RAW="$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null \
                 || git -C "$REPO_ROOT" rev-parse --git-common-dir 2>/dev/null || true)"
if [ -z "$_GIT_COMMON_RAW" ]; then
  echo "[install-git-hooks] ❌ 非 git 仓库（git rev-parse --git-common-dir 失败）: $REPO_ROOT" >&2
  exit 1
fi
# 绝对性判据含 Windows 盘符两形（与 scripts/git-hooks/{pre-merge-commit,self-refresh.sh}、
#   scripts/git-lock 同口径，由 tests/test_hook_worktree_paths.py ③ 块绊线钉住）：linked worktree
#   下 `--git-common-dir` 给的是**主仓** gitdir，只认首字符 `/` 会把主仓绝对路径当相对路径拼到
#   工作树根后→装机写到一个不存在的位置，钩子面全线静默失效。
case "$_GIT_COMMON_RAW" in
  /* | [A-Za-z]:[/\\]*) GIT_DIR="$_GIT_COMMON_RAW" ;;
  *)                  GIT_DIR="$REPO_ROOT/$_GIT_COMMON_RAW" ;;
esac
HOOKS_DIR="$GIT_DIR/hooks"

# 需部署的钩子（源码目录 scripts/git-hooks/<name> → .git/hooks/<name>）
# pre-merge-commit：`git merge`／`git pull` 建合并提交前派发（委托 pre-commit 同一套闸门）——
#   缺它时 git 不回退跑 pre-commit，合并落地的新树可在零守卫态被 push。
# post-commit：非闸登记位，把 `--no-verify` 跳过的标记闸欠账写进 gitignored 账本（一律 exit 0）。
HOOK_NAMES=("pre-commit" "commit-msg" "pre-merge-commit" "post-commit")

# ---- 前置校验：源码必须存在 ----
for hook in "${HOOK_NAMES[@]}"; do
  if [ ! -f "$REPO_ROOT/scripts/git-hooks/$hook" ]; then
    echo "[install-git-hooks] ❌ 源码缺失: $REPO_ROOT/scripts/git-hooks/$hook" >&2
    exit 1
  fi
done
# 旧 `[ -d .git ]` 判定误伤 → 删；主仓/worktree 均经 rev-parse 成功判定）。

# ---- 用法 ----
usage() {
  sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

[ $# -gt 0 ] && case "$1" in
  --check) MODE=check ;;
  --force) MODE=force ;;
  -h|--help) usage 0 ;;
  *) echo "未知参数: $1" >&2; usage 1 ;;
esac || MODE=install
MODE="${MODE:-install}"

# ---- 哈希通路运行时探测（勿简化回单工具硬依赖）----
# 本脚本不只由人手动跑：scripts/git-hooks/self-refresh.sh 在**每次提交的钩子里**调它，
# 而钩子的 PATH 由提交方环境决定（cron / GUI 客户端 / CI runner 常常只有 /usr/bin:/bin）。
# macOS 的 sha256sum 在 /sbin，这类 PATH 下取不到，脚本会在 set -e 下以
# `sha256sum: command not found` 退出 127 —— 装机与钩子自刷新双双静默失效。
# 2026-10-11 效率批（第六批）：自本批起「同内容判据」首选 `cmp -s`（逐字节比较，一次 exec、
# 无 `| awk` 管道链），哈希通道退为**回落档**（无 cmp 才走）。因此本探测的致命条件同步改为
# 「cmp 与哈希工具两路都缺」才 exit 1——只缺哈希工具时判据仍由 cmp 兑现，硬失败反而把一次
# 可用装机误判成不可用。回落档的存在由 tests/test_install_git_hooks_atomic.py 的
# 「有哈希工具、无 cmp」用例钉住（快路上线不许把判据通道路径空心化）。
_HASH_TOOL=""
for _t in sha256sum shasum openssl; do
  if command -v "$_t" >/dev/null 2>&1; then
    _HASH_TOOL="$_t"
    break
  fi
done

# 同内容判据的快路（cmp）是否可用：与哈希回落档二者取一，两路都缺才算环境不可用。
_HAVE_CMP=0
command -v cmp >/dev/null 2>&1 && _HAVE_CMP=1

if [ "$_HAVE_CMP" != "1" ] && [ -z "$_HASH_TOOL" ]; then
  echo "[install-git-hooks] ❌ 无可用内容比较通道（已试 cmp；已试 sha256sum / shasum / openssl），无法校验安装态" >&2
  exit 1
fi

# 文件不存在 → 输出空串（调用方以「空 = 未安装」判定；pipefail 下管道会失败，故显式吞掉）
_file_sha() {
  local _out=""
  case "$_HASH_TOOL" in
    sha256sum) _out="$(sha256sum "$1" 2>/dev/null | awk '{print $1}')" || _out="" ;;
    shasum)    _out="$(shasum -a 256 "$1" 2>/dev/null | awk '{print $1}')" || _out="" ;;
    openssl)   _out="$(openssl dgst -sha256 "$1" 2>/dev/null | awk '{print $NF}')" || _out="" ;;
  esac
  printf '%s' "$_out"
}

# 同内容判据（唯一入口，禁在调用点各写一份）：DEST 不存在一律判「非同一内容」。
# cmp 可用 → 逐字节比；否则回落哈希比对。两条通道结论必然相同：cmp 比字节、sha256 比摘要，
# 两者都是「完全一致」语义（摘要不同 ⇐ 字节不同；摘要相同 ⇔ 字节相同，SHA-256 无实际碰撞）。
_same_content() {
  local src="$1" dst="$2" a b
  [ -f "$dst" ] || return 1
  if [ "$_HAVE_CMP" = "1" ]; then
    cmp -s "$src" "$dst"
    return $?
  fi
  a="$(_file_sha "$src")"
  b="$(_file_sha "$dst")"
  [ -n "$b" ] && [ "$b" = "$a" ]
}

# 安装态三值（absent / same / drift）：语义与原实现「DST_HASH 空＝未安装、等＝一致、
# 不等＝漂移」逐字对齐；结果写进全局 ST（用 $() 包函数会多一次 fork，此处刻意不用）。
_state_of() {
  local src="$1" dst="$2"
  if [ ! -f "$dst" ]; then
    ST="absent"
  elif _same_content "$src" "$dst"; then
    ST="same"
  else
    ST="drift"
  fi
}

# ---- --check：只报告不安装 ----
if [ "$MODE" = "check" ]; then
  ALL_OK=1
  for hook in "${HOOK_NAMES[@]}"; do
    SRC="$REPO_ROOT/scripts/git-hooks/$hook"
    DEST="$HOOKS_DIR/$hook"
    _state_of "$SRC" "$DEST"
    if [ "$ST" = "same" ]; then
      echo "[install-git-hooks] ✅ $hook 已安装且与源码一致"
    elif [ "$ST" = "drift" ]; then
      echo "[install-git-hooks] ⚠️  $hook 已安装但与源码不一致（源码是权威）" >&2
      echo "[install-git-hooks]    刷新：bash scripts/install-git-hooks.sh --force" >&2
      ALL_OK=0
    else
      echo "[install-git-hooks] ❌ $hook 未安装（.git/hooks/$hook 不存在）" >&2
      echo "[install-git-hooks]    安装：bash scripts/install-git-hooks.sh" >&2
      ALL_OK=0
    fi
  done
  [ "$ALL_OK" = "1" ] || exit 1
  exit 0
fi

# ---- install / force ----
for hook in "${HOOK_NAMES[@]}"; do
  SRC="$REPO_ROOT/scripts/git-hooks/$hook"
  DEST="$HOOKS_DIR/$hook"
  _state_of "$SRC" "$DEST"

  if [ "$ST" = "same" ]; then
    if [ "$MODE" = "force" ]; then
      echo "[install-git-hooks] --force：重新覆盖安装 $hook"
    else
      echo "[install-git-hooks] ✅ $hook 已安装且与源码一致（幂等跳过）"
      continue
    fi
  elif [ "$ST" = "drift" ]; then
    echo "[install-git-hooks] ⚠️ $hook 已安装版本与源码不一致，覆盖刷新…" >&2
  else
    echo "[install-git-hooks] 安装 $hook 门禁…"
  fi

  mkdir -p "$(dirname "$DEST")"
  # 原子替换（勿改回就地 cp 覆盖）：git worktree 下全仓库共享同一份钩子 inode，而 Bash
  # 执行脚本是「边跑边按偏移量读」。安装态由 self-refresh 在每次提交前按需重装，一条分钟级
  # 门禁正读到一半时被就地截断重写 = 读者从错位处继续（实测造出 exit 127 假红）。
  # 同目录临时文件 + rename 只换路径指向，旧 inode 对其读者保持完整；可执行位在 rename 前设好，
  # 不留「路径已存在但不可执行」的窗口。
  TMP="$DEST.tmp.$$"
  if ! cp "$SRC" "$TMP" || ! chmod +x "$TMP" || ! mv -f "$TMP" "$DEST"; then
    rm -f "$TMP"
    echo "[install-git-hooks] ❌ $hook 原子替换未完成，请检查文件系统权限" >&2
    exit 1
  fi

  # ---- 安装后自检 ----
  # 原实现比 `$(_dst_sha)=SRC_HASH`；本批改走同一判据入口 `_same_content`（cmp 快路／哈希回落）。
  # 顺带堵住一个反向假绿：哈希工具坏掉时 `_src_sha` 与 `_dst_sha` 同返空串，`"" = ""` 会判成「已安装」，
  # 而 cmp 与「-n 才许等」的回落写法都要求真实内容存在才认一致。
  if _same_content "$SRC" "$DEST"; then
    echo "[install-git-hooks] ✅ $hook 门禁已安装: $DEST"
  else
    echo "[install-git-hooks] ❌ $hook 安装后校验失败（内容与源码不一致），请检查文件系统权限" >&2
    exit 1
  fi
done

echo "[install-git-hooks] 全部钩子已安装（${HOOK_NAMES[*]}）"
echo "[install-git-hooks]    提交时自动执行：docs_lint / 文档漂移 / SSOT 守卫 / 稳定性分层 / 块级注入 / 密钥扫描 / mp eslint+tsc / 后端 checkJs / pytest / node:test / vitest"
echo "[install-git-hooks]    合并自动提交（git merge / git pull）派发：同一套门禁（pre-merge-commit 委托 pre-commit）"
echo "[install-git-hooks]    提交消息时强制：冻结层 [FROZEN-APPROVED:<理由>] / 受控层 [STABLE-CORE]"
echo "[install-git-hooks]    跳闸留痕：--no-verify 跳过标记闸时由 post-commit 记入 scripts/tmp/no-verify-ledger.log（非闸）"
echo "[install-git-hooks]    验证：bash scripts/install-git-hooks.sh --check"
