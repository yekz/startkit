#!/usr/bin/env bash
# =============================================================================
# deploy.sh — 示例应用 一键发布（小程序体验版 + server 后端判定）
#
# 两端部署全景（admin-web 已迁 ECS nginx 托管，由 deploy-ecs.sh 负责）：
#   1) MP   小程序       : 微信开发者工具，默认上传体验版（自动升 patch）；--preview 仅生成预览二维码
#                         上传/预览的调用通道按平台取默认（2026-10-08 老板令「windows 改为默认走 http」）：
#                         Windows = HTTP API 优先、CLI 降兜底；macOS = CLI 优先、HTTP 降兜底。
#                         次序单源 = 下文 mp_channel_order()；两条通路均未成才判失败（fail-closed）。
#                         HTTP 异步轮询的 token 只能取自本次 303 体，细则见下文「异步轮询的真因订正」。
#   2) SRV  server       : AdonisJS 新后端，走 ECS；本地算变更后直接 ssh ECS 执行
#                         scripts/deploy-ecs.sh deploy（内部自 git fetch + reset 拉最新）
#                         —— ECS post-receive hook 已禁用（2026-09-07 用户裁定），
#                            部署权收归 deploy.sh，不再 push 自动发布
#
# MP 默认动作 = 上传体验版（2026-08-20 用户拍板，推翻 2026-08-19 默认预览版）：
#   升 patch → 回写 canon.d/deploy.yaml → 刷新 .deploy-state/miniprogram.sha。
#   仅当显式 --preview 才降级为「仅生成预览二维码」（不升版本、不回写版本号、不刷新基线）。
#   发布描述默认由 git log（自上次上传基线 commit 起）自动拼接（具体可扫读）；--desc 可显式覆盖。
#
# 发布纪律：任何发布一律走本脚本黑盒，除非本脚本失败需排障，
#   否则禁止「读脚本细节后拆端手动执行底层命令」。
#
# 变更判定：每端独立算「工作树源码 sha」（排除 node_modules/dist/miniprogram_npm/*.map），
#   与本地基线 .deploy-state/<unit>.sha（gitignored，不入库）比对；仅变更端才部署。
#   基线在每次成功部署后刷新；首次运行（无基线）视为 CHANGED → 该端会被部署。
#
# 用法：
#   bash scripts/deploy.sh                 # 全流程：MP/SRV 变更判定 → 按需上传体验版 → 汇总
#   bash scripts/deploy.sh --dry-run        # 只判定+打印计划+汇总，不上传
#   bash scripts/deploy.sh --skip-srv       # 跳过 server 判定（汇总 [SRV] SKIP，不参与退出码）
#   bash scripts/deploy.sh --ecs-build-web  # admin-web 回退到 ECS 侧 vite build（默认本机构建+上传，见下）
#
# admin-web 构建口径（2026-09-14 起本机构建为标准流程）：
#   ECS 物理内存 1.87G 是 vite build 的 OOM 边界（2026-09-11/12 多次 exit 137），
#   故 SRV 部署前先在本机 `VITE_API_BASE=/api npm run build` 打 dist → scp 上传 ECS
#   → 由 deploy-ecs.sh 的 ADMIN_WEB_DIST_DIR 注入，ECS 只解包不编译。
#   仅当本机确实打不出 dist 时才用 --ecs-build-web 回退（ECS 侧构建，有 OOM 风险）。
#   bash scripts/deploy.sh --skip-migration # SRV 部署跳过 DB migration（默认带全量 pending migration）
#   bash scripts/deploy.sh --with-migration # 显式带迁移（现默认，保留为兼容别名）
#   bash scripts/deploy.sh --only srv       # 只判定 server（命中 → [SRV] PENDING + 非零退出码；其余端不动）
#   bash scripts/deploy.sh --mp-only        # 只处理小程序端（默认上传体验版；配合 --preview 仅生成预览二维码）
#   bash scripts/deploy.sh --preview        # 仅生成预览二维码（降级：不升版本/不上传）
#   bash scripts/deploy.sh --upload-experience  # 显式上传体验版（现已默认，保留为兼容别名）
#   bash scripts/deploy.sh --force          # 强制重部署（无视变更判定）
#   bash scripts/deploy.sh --no-bump        # 小程序同版重传（不升版本号）
#   bash scripts/deploy.sh --desc "文案"     # 自定义体验版描述（默认自动取 git log 拼接）
# =============================================================================
set -uo pipefail   # 不启用 -e：单端失败也要走到底打印汇总

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && { pwd -W 2>/dev/null || pwd; })"
cd "$REPO_ROOT"

# ---- 跨平台定位 node（自动看环境，不写死 Windows 路径）----
IS_WIN=0
case "$(uname -s 2>/dev/null)" in
  MINGW*|MSYS*|CYGWIN*|*_NT*) IS_WIN=1 ;;
esac
# WorkBuddy managed 依赖根（禁写死用户名——换机/换用户名即失效，违铁律 3.1）。
# Windows 走 cygpath 转成 `C:/Users/<用户>` 混合路径（与历史字面量同形，故本机行为不变）；
# POSIX 直接用 $HOME。
if [ "$IS_WIN" -eq 1 ]; then
  WB_HOME="$(cygpath -m "${USERPROFILE:-$HOME}" 2>/dev/null || echo "${USERPROFILE:-$HOME}")"
else
  WB_HOME="$HOME"
fi
if [ "$IS_WIN" -eq 1 ]; then
  NODE_HOME="$WB_HOME/.workbuddy/binaries/node/versions/20.18.0"
  NODE="$NODE_HOME/node.exe"
  NPM_CLI="$NODE_HOME/node_modules/npm/bin/npm-cli.js"
else
  NODE="$(command -v node || true)"
  NPM_CLI="$(command -v npm || true)"
  if [ -z "$NODE" ]; then
    echo "错误：未找到 node" >&2
    exit 1
  fi
fi

# 小程序发布公共库：deploy_mp_cli_success（退出码 + info 产物存在性双校验，兜微信 CLI 假成功）。
# shellcheck source=scripts/lib/deploy-mp.sh
source "$REPO_ROOT/scripts/lib/deploy-mp.sh"
# 发布期互斥锁：deploy_lock_acquire / deploy_lock_release（并发覆盖 2026-09-27 实证，见库头注释）。
# shellcheck source=scripts/lib/deploy-lock.sh
source "$REPO_ROOT/scripts/lib/deploy-lock.sh"

# 微信开发者工具 CLI 跨平台定位
# Windows：新版微信开发者工具（D:\Program Files\微信web开发者工具）用 nw/Electron 内置运行时，
#   **没有同目录 node.exe**，且 cli.js 是 webpack bundle，必须经自带 Electron 运行时
#   （ELECTRON_RUN_AS_NODE=1 模式）执行——用外部 node 跑会 MODULE_NOT_FOUND。
#   正确调用 = 找到自带 Electron 运行时（>50MB 的 exe，如 微信开发者工具.exe），
#   以 ELECTRON_RUN_AS_NODE=1 跑 resources/app.asar.unpacked/js/common/cli/index.js --electron。
#   这套等价于官方 cli.bat 的逻辑，但不经 cmd.exe（避开 Git Bash→cmd 路径转换拆坏含空格路径的坑）。
#   注意：微信 CLI 按"调用路径"派生 profile 哈希，须用真实安装路径（含空格），不能用无空格 junction。
# macOS：直接用 /Applications 下的 cli 二进制。
# 显式覆盖：设 WX_DEVTOOLS_CLI 环境变量可跳过自动探测（macOS 指定 cli 二进制；Windows 指定
#   Electron exe 路径，脚本自动拼 cli 入口）。
WX_CLI=()          # macOS 模式：cli 二进制路径
WX_ELECTRON=""     # Windows 模式：自带 Electron 运行时 exe（Windows 绝对路径）
WX_CLIJS=""        # Windows 模式：cli 入口 index.js（相对安装目录，绝对路径）
resolve_wx_cli() {
  # 显式覆盖优先
  if [ -n "${WX_DEVTOOLS_CLI:-}" ]; then
    if [ "$IS_WIN" -eq 1 ]; then
      WX_ELECTRON="$(cygpath -w "$WX_DEVTOOLS_CLI" 2>/dev/null || echo "$WX_DEVTOOLS_CLI")"
      WX_CLIJS="$(cygpath -w "$(dirname "$WX_DEVTOOLS_CLI")/resources/app.asar.unpacked/js/common/cli/index.js" 2>/dev/null)"
      [ -f "$WX_CLIJS" ] || return 1
    else
      WX_CLI=("$WX_DEVTOOLS_CLI")
    fi
    return 0
  fi
  if [ "$IS_WIN" -eq 1 ]; then
    local dir exe cli
    for dir in \
      "/d/Program Files/微信web开发者工具" \
      "/d/Program Files (x86)/微信web开发者工具" \
      "/c/Program Files/微信web开发者工具" \
      "/c/Program Files (x86)/Tencent/微信web开发者工具" \
      "/c/Program Files/Tencent/微信web开发者工具"; do
      # Electron 运行时：安装目录下 >50MB 的 exe（微信开发者工具.exe / wechatdevtools.exe）
      for exe in "$dir/微信开发者工具.exe" "$dir/wechatdevtools.exe"; do
        [ -f "$exe" ] || continue
        cli="$dir/resources/app.asar.unpacked/js/common/cli/index.js"
        if [ -f "$cli" ]; then
          WX_ELECTRON="$(cygpath -w "$exe" 2>/dev/null || echo "$exe")"
          WX_CLIJS="$(cygpath -w "$cli" 2>/dev/null || echo "$cli")"
          return 0
        fi
      done
    done
  else
    for c in \
      "/Applications/wechatwebdevtools.app/Contents/MacOS/cli" \
      "/Applications/微信开发者工具.app/Contents/MacOS/cli"; do
      [ -x "$c" ] && { WX_CLI=("$c"); return 0; }
    done
  fi
  return 1
}
# 统一调用封装：Windows 走 自带 Electron(ELECTRON_RUN_AS_NODE=1) + cli 入口；macOS 走 cli 二进制
# （均 unset NODE_OPTIONS，避开微信自带运行时拒绝 --use-system-ca 之类外部注入项）
wx_cli() {
  if [ -n "$WX_ELECTRON" ]; then
    # Windows Electron 模式：cli 子命令前缀（open/upload/preview 是 cli 的子命令）
    ELECTRON_RUN_AS_NODE=1 env -u NODE_OPTIONS "$WX_ELECTRON" "$WX_CLIJS" --electron cli "$@"
  else
    # macOS cli 二进制：直接透传子命令（2026-08-23 实测：当前版本 `cli cli upload` 双层前缀
    # 打印全局 help 且 exit 0 假成功——8-19 后开发者工具升级致行为变化；无前缀 `cli upload` 才真正执行）
    env -u NODE_OPTIONS "${WX_CLI[@]}" "$@"
  fi
}
MINIPROG="$REPO_ROOT/miniprogram"
# 工程路径单源派生（禁在各通路各写一遍拼法）：Windows 侧 CLI 一律吃反斜杠绝对路径、HTTP 的
# project 参数一律吃混合分隔符（Node fs 直读）。裸 POSIX 串（`/c/Users/...`）在 Windows 侧不可
# 解析——2026-10-05 实测 `cmd.exe /c echo /c/Users/...` 原样吐回、未经 MSYS 换算成 `C:\`／`C:/`，
# 故裸串直传微信即「工程路径认不出」，与 `-w` 形并存时同一工程会以两种串进工具。
mp_proj_cli() {
  if [ "$IS_WIN" -eq 1 ]; then cygpath -w "$MINIPROG" 2>/dev/null || echo "$MINIPROG"; else echo "$MINIPROG"; fi
}
mp_proj_http() {
  if [ "$IS_WIN" -eq 1 ]; then cygpath -m "$MINIPROG" 2>/dev/null || echo "$MINIPROG"; else echo "$MINIPROG"; fi
}

# ---- 预热限时（2026-08-27 用户裁定：禁无限等 Electron CLI 预热；端口不可达须明确报错退出）----
# 背景：Windows Electron CLI 封装 `open` 在服务端口未开启时曾无限卡等（挂 3 分钟+）。
# 修正：后台跑 open，最多等 WX_PREHEAT_TTL 秒；就绪即返回，超时强杀并明确报错——
#       绝不无限阻塞。超时返回 1，调用方须终止该通路。
WX_PREHEAT_TTL="${WX_PREHEAT_TTL:-60}"
wx_cli_preheat() {
  local proj="$1" pid i
  ( echo y | wx_cli open --project "$proj" >/dev/null 2>&1 ) &
  pid=$!
  for i in $(seq 1 "$WX_PREHEAT_TTL"); do
    if ! kill -0 "$pid" 2>/dev/null; then return 0; fi
    sleep 1
  done
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
  echo "!! [MP] 微信开发者工具预热超时（${WX_PREHEAT_TTL}s），服务端口未就绪。" >&2
  echo "   请手动打开微信开发者工具，并确认『设置 → 安全设置 → 服务端口』已开启后重跑。" >&2
  return 1
}

# ---- 微信开发者工具 HTTP API（通道次序按平台：Windows = HTTP 优先、macOS = CLI 优先）----
# 裁定沿革：2026-08-27 裁 HTTP 优先（Windows Electron CLI 封装 `open` 预热假死、曾无限卡等）；
#      2026-10-05 现证反向（同一次降级 CLI 后一次上传成功 v1.0.24）改裁 CLI 优先；
#      2026-10-08 老板令「windows 改为默认走 http」⇒ Windows 回到 HTTP 优先、macOS 沿用 CLI 优先。
#      CLI 的 rc=0 假成功由 `deploy_mp_cli_success` 双校验（退出码 + info 产物）兜住。
# 2026-10-08 上传超时的实测成因（1.0.43 两趟失败日志与工具侧 WeappLog 逐条对账）：
#      发布工程位于 scripts/tmp/<worktree> 时，开发者工具对每次上传都开**新的临时工程窗口**
#      （`openProjectWindow … alreadyImported:false isTemp:true`，当日 9/9 条；主树发布的
#      2026-10-03～10-07 为 0 条）⇒ 每次上传都是冷编译。实例同时挂 12 个工程窗口时工具相继报
#      `checkPluginInfo fail with error: timeout` / `routeTo appLaunch timeout`，并 SIGTERM 掉编译子进程
#      ⇒ CLI 侧 compile_start Timeout（rc=0 假成功、info 产物缺失），HTTP 侧异步任务被回收
#      （`task not found or result has expired`）。主树窗口常开且热 ⇒ /v2/upload 直接回同步 success、
#      不进轮询，即「以前很快」的形态。包体 1.34 MB 与双实例（仅端口 11218 存活）均已实测排除。
# 异步轮询的真因订正（2026-10-06）：`task not found or result has expired` 不是工具侧句柄失效，
#      而是轮询方把 token 写死成了 2026-08-27 那次抓包的时刻值 —— 开发者工具按 (task_id, t) 对账，
#      首帧必判 expired。故 `wx_http_task_ref` 必须从 303 体里成对解出 id 与 t，`wx_http_wait_task`
#      缺 token 即 fail-closed，禁任何形式的常量兜底。
#      旁证：工程热时 /v2/upload 直接回同步 success、不进轮询（是「以前顺畅」的成因）；
#      只有冷编译走异步才暴露本缺陷，暴露后异步通路恒红。
# 端口发现：读端口文件 .ide（纯文本端口号，可能多行逐一探测）；macOS/Windows 路径官方文档口径。
WX_HTTP_PORT_FILE_WIN="${LOCALAPPDATA:-}/微信开发者工具/User Data"
WX_HTTP_PORT_FILE_MAC="$HOME/Library/Application Support/微信开发者工具"
# 探针指纹：GET /open 必须 302 重定向到 /v2/open（微信开发者工具独有；其他 404/无响应均不算）
wx_http_probe() {
  local loc
  loc="$(curl -s -m 3 -o /dev/null -w '%{redirect_url}' "http://127.0.0.1:$1/open" 2>/dev/null || true)"
  case "$loc" in
    */v2/open) return 0 ;;
    *) return 1 ;;
  esac
}
wx_http_port() {
  local base f p
  if [ "$IS_WIN" -eq 1 ]; then base="$WX_HTTP_PORT_FILE_WIN"; else base="$WX_HTTP_PORT_FILE_MAC"; fi
  [ -d "$base" ] || return 1
  # .ide 内容可能无结尾换行：read 返回非零但仍有残段，须 `|| [ -n "$x" ]` 兜底（2026-08-27 实测）
  while IFS= read -r f || [ -n "$f" ]; do
    while IFS= read -r p || [ -n "$p" ]; do
      p="$(printf '%s' "$p" | tr -d ' \r\t')"
      case "$p" in ''|*[!0-9]*) continue ;; esac
      if wx_http_probe "$p"; then WX_HTTP_PORT="$p"; return 0; fi
    done < "$f"
  done < <(find "$base" -maxdepth 3 -name ".ide" -type f 2>/dev/null)
  return 1
}
# URL 编码（$PY 已在前文解析好）：project 路径 + desc。
# PYTHONUTF8=1：Windows Git Bash 下 env 中文按 GBK 码页落入 python 会解出 surrogate
# （\udce5 形态），quote 直接抛 UnicodeEncodeError；强制 UTF-8 模式即正常编码。
wx_http_query() {
  MP_Q_PROJ="$1" MP_Q_DESC="$2" PYTHONUTF8=1 "$PY" -c 'import os,urllib.parse;print("project="+urllib.parse.quote(os.environ["MP_Q_PROJ"].replace("\\\\","/"),safe="")+"&desc="+urllib.parse.quote(os.environ["MP_Q_DESC"],safe=""))'
}
wx_http_api() {
  # 用法: wx_http_api <endpoint(带/v2前缀)> <query(不含?)> [timeout]
  local ep="$1" query="$2" t="${3:-900}"
  [ -n "${WX_HTTP_PORT:-}" ] || return 1
  curl -s -m "$t" "http://127.0.0.1:${WX_HTTP_PORT}${ep}?${query}"
}
# 从异步任务跳转体里成对解出引用，输出 "<task_id> <t>"；任一缺失即返回 1。
# 体形态：See Other. Redirecting to /v2/taskresult/<id>?t=<token>
# 禁在此退化成「猜一个 token」：工具侧按 (task_id, t) 对账，错 token 恒回 expired。
wx_http_task_ref() {
  local resp="$1" id t
  id="$(printf '%s' "$resp" | sed -n 's|.*taskresult/\([0-9]*\).*|\1|p')"
  t="$(printf '%s' "$resp" | sed -n 's|.*taskresult/[0-9]*[?&]t=\([0-9]*\).*|\1|p')"
  [ -n "$id" ] && [ -n "$t" ] || return 1
  printf '%s %s' "$id" "$t"
}
# 轮询异步任务结果（/v2/upload 编译慢时服务端 303 → /v2/taskresult/<id>?t=...）。
# token 必填：只能取自本次 303 体（见 wx_http_task_ref），历史抓包时刻值一律无效。
# 终态：返回体含 "success" 字段（成败皆终态）；中间态：303 自刷新体 "Redirecting to ...t=..."。
wx_http_wait_task() {
  local task_id="$1" t="$2" i resp nt
  if [ -z "$t" ]; then
    WX_HTTP_TASK_RESULT="{\"error\":\"missing token for task $task_id\"}"
    echo "!! [MP] 异步任务 #$task_id 缺 token，拒发轮询（禁以常量猜 token）" >&2
    return 1
  fi
  for i in $(seq 1 60); do
    resp="$(curl -s -m 25 "http://127.0.0.1:${WX_HTTP_PORT}/v2/taskresult/${task_id}?t=${t}" 2>/dev/null)"
    case "$resp" in
      *'"success"'*) WX_HTTP_TASK_RESULT="$resp"; return 0 ;;
      *'"error"'*)   WX_HTTP_TASK_RESULT="$resp"; return 1 ;;
      *'Redirecting'*'t='*)
        nt="${resp##*t=}"; nt="${nt%%[!0-9]*}"
        [ -n "$nt" ] && t="$nt"
        sleep 4 ;;
      *) sleep 4 ;;
    esac
  done
  WX_HTTP_TASK_RESULT="{\"error\":\"task $task_id poll timeout\"}"
  return 1
}
# 上传终态判定+落盘：入参为最终响应体；success:true 才算成功
wx_http_upload_settle() {
  local resp="$1" info="$2" version="$3"
  case "$resp" in
    *'"success":true'*)
      printf '%s' "$resp" > "$info"
      echo "==> [MP] HTTP 上传成功 v${version}；产物: $info"
      return 0 ;;
    *)
      echo "!! [MP] HTTP 上传失败: ${resp:-<empty>}" >&2
      return 1 ;;
  esac
}
STATE_DIR=".deploy-state"

# 选用可解析 canon/密钥的 python（需 pyyaml；canon_schema 还需 pydantic）。优先级：
#   0) 显式覆盖 PYTHON_BIN（换机／自定义安装时不必改脚本）
#   1) managed venv（yaml+pydantic 齐备；Windows 与 POSIX 两种布局）
#   2) managed windows 裸版本 3.13.12（仅需 yaml，load-secrets 够用）
#   3) PATH 中的 python3 / python（须能 import yaml，自动排除微软商店别名）
# 均不可用 → 明确报错，不让微软商店别名静默接管（会弹商店或报 "Python was not found"）。
# 候选一律从 $WB_HOME 派生（禁写死用户名，违铁律 3.1）。
PY=""
if [ -n "${PYTHON_BIN:-}" ] && [ -x "$PYTHON_BIN" ] && "$PYTHON_BIN" -c "import yaml" 2>/dev/null; then
  PY="$PYTHON_BIN"
elif [ -x "$WB_HOME/.workbuddy/binaries/python/envs/default/Scripts/python.exe" ] \
   && "$WB_HOME/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -c "import yaml, pydantic" 2>/dev/null; then
  PY="$WB_HOME/.workbuddy/binaries/python/envs/default/Scripts/python.exe"
elif [ -x "$WB_HOME/.workbuddy/binaries/python/envs/default/bin/python3" ] \
   && "$WB_HOME/.workbuddy/binaries/python/envs/default/bin/python3" -c "import yaml, pydantic" 2>/dev/null; then
  PY="$WB_HOME/.workbuddy/binaries/python/envs/default/bin/python3"
elif [ -x "$WB_HOME/.workbuddy/binaries/python/versions/3.13.12/python.exe" ] \
   && "$WB_HOME/.workbuddy/binaries/python/versions/3.13.12/python.exe" -c "import yaml" 2>/dev/null; then
  PY="$WB_HOME/.workbuddy/binaries/python/versions/3.13.12/python.exe"
elif command -v python3 >/dev/null 2>&1 && python3 -c "import yaml" 2>/dev/null; then
  PY="python3"
elif command -v python >/dev/null 2>&1 && python -c "import yaml" 2>/dev/null; then
  PY="python"
fi
if [ -z "$PY" ]; then
  echo "!! 错误：未找到可解析 canon 密钥的 Python（需 pyyaml）。" >&2
  echo "   已探测：PYTHON_BIN / managed venv / managed windows 裸版本 / PATH python3 / python。" >&2
  echo "   本机若只有微软商店别名，请安装 Python 并 pip install pyyaml，或用 PYTHON_BIN=<解释器路径> 显式指定。" >&2
  exit 1
fi

SKIP_UPLOAD=0; FORCE=0; NO_BUMP=0; DRY_RUN=0; DESC=""; DO_PREVIEW=0
DO_MP=1; DO_SRV=1; ONLY_SRV=0; SKIP_SRV=0; WITH_MIGRATION=1

# ECS 连接口径（与 scripts/tunnel-prod-db.sh 同源；文档见 docs/ops/一键部署.md §三附）
# www 是唯一可登录用户（root 已禁 SSH）；私钥不入库，缺省探测多平台候选，可用 SSH_KEY 覆盖。
# 上提到配置区：dry-run 段的 PENDING 提示与实际 ssh 部署段共用，避免两处口径漂移。
if [ -z "${SSH_KEY:-}" ]; then
  # 私钥不入库。探测顺序：显式 DEPLOY_PEM → ~/deploy.pem → ~/.ssh/deploy.pem → 当前目录。
  # 换机不必改脚本：把私钥放到上面任一路径，或用 SSH_KEY=<路径> 指定（同 tunnel-prod-db.sh 口径）。
  for _key_candidate in "${DEPLOY_PEM:-}" "$HOME/deploy.pem" "$HOME/.ssh/deploy.pem" "./deploy.pem"; do
    if [ -n "$_key_candidate" ] && [ -f "$_key_candidate" ]; then SSH_KEY="$_key_candidate"; break; fi
  done
  SSH_KEY="${SSH_KEY:-$HOME/deploy.pem}"
fi
SSH_HOST="${SSH_HOST:-}"   # 无默认真值；实际部署前必须显式设置（见下方 fail-loud 闸）
SSH_USER="${SSH_USER:-www}"
ECS_WD="${ECS_WD:-/www/wwwroot/app/.git-deploy}"

# admin-web 本机构建 + 上传口径（2026-09-14 起为标准流程，见文件头说明）
BUILD_WEB_LOCALLY="${BUILD_WEB_LOCALLY:-1}"
# ECS 侧落点：dist 内容**直出**（index.html 在此目录根），不可多嵌一层 dist/
#   —— 2026-09-13 实证：多嵌一层会让 nginx root（shared/admin-web）找不到 index.html → 整站 403
ECS_DIST_DIR="${ECS_DIST_DIR:-/home/www/app-admin-dist}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-upload) SKIP_UPLOAD=1; shift ;;
    --skip-srv) SKIP_SRV=1; DO_SRV=0; shift ;;
    --with-migration) WITH_MIGRATION=1; shift ;;
    --skip-migration) WITH_MIGRATION=0; shift ;;   # 2026-09-10：默认已带迁移，纯前端/静态改动才显式跳过
    --ecs-build-web) BUILD_WEB_LOCALLY=0; shift ;;  # 回退：admin-web 改在 ECS 侧 vite build（有 OOM 风险）
    --only) [ "${2:-}" = "srv" ] || { echo "错误: --only 仅支持 srv" >&2; exit 1; }
      ONLY_SRV=1; DO_MP=0; shift 2 ;;
    # 只发小程序端：必须显式关掉 SRV（2026-09-14 修复——此前仅 shift，SKIP_SRV/DO_SRV 未设，
    # SRV 段照跑并触发 ECS admin-web build OOM exit 137，见 docs/system/待办.md P2）
    --mp-only) SKIP_SRV=1; DO_SRV=0; shift ;;
    --preview) DO_MP=0; DO_PREVIEW=1; shift ;;
    --upload-experience) shift ;;   # 现已默认上传体验版，保留为兼容别名（等价于默认动作）
    --force) FORCE=1; shift ;;
    --no-bump) NO_BUMP=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --desc) DESC="$2"; shift 2 ;;
    --desc=*) DESC="${1#*=}"; shift ;;
    -h|--help) grep -E '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 1 ;;
  esac
done

# ---- 发布互斥锁（2026-09-27 并发覆盖实证：两会话各跑 deploy.sh 互相盖回写）----
# 竞争面 = .deploy-state/*.sha 与 canon.d/deploy.yaml 的回写，横跨全流程 → 在任何判定/
# 指纹计算/回写之前持锁；dry-run 同样占锁（并发判定本身也要互斥，判据即此）。
# 残留处置 = TTL 超时自动抢占（Ctrl-C/崩溃不死锁）；被占方 fail-closed 非零退出。
DEPLOY_LOCK_DIR="${DEPLOY_LOCK_DIR:-$REPO_ROOT/.deploy-state}"
deploy_lock_acquire "$DEPLOY_LOCK_DIR" || exit 1
trap 'deploy_lock_release' EXIT
trap 'deploy_lock_release; trap - EXIT; exit 130' INT TERM

# ---- 变更判定：工作树源码 sha（排除 node_modules / dist / miniprogram_npm / *.map）----
# 2026-09-02 性能优化：原实现 find | while-read 逐文件 fork sha256sum（每 fork ~0.2s，
#   server 310 文件 → 61s），改用 find -exec sha256sum {} + 批量执行（自动分批 ≤ARG_MAX，
#   单次 fork 处理 ~100 文件，server → ~10s）。
#   - find -print0 + sort -z 保证文件名含空格/中文安全、顺序稳定；
#   - find -exec ... {} + 是 POSIX 标准批量执行语义，不经过 xargs，Git Bash / macOS / Linux 均稳定；
#   - 2026-08-22 原注释提到的「xargs 环境变量过大崩溃」问题是**单 exec 塞全量**触发，
#     find -exec + 自带分批，不会撞 ARG_MAX。
# sha256 工具：运行时探测（禁硬依赖 sha256sum）。macOS 最小 PATH（漏 /sbin 等）下取不到
# sha256sum，而 compute_sha 的 `-exec … 2>/dev/null` 会把 `command not found` 吞掉 ⇒
# 指纹算成空串、基线被写空 ⇒ 下次恒判 CHANGED＝每次都全量部署且日志无红（2026-09-27 实证）。
SHA_CMD=()
if command -v sha256sum >/dev/null 2>&1; then
  SHA_CMD=(sha256sum)
elif command -v shasum >/dev/null 2>&1; then
  SHA_CMD=(shasum -a 256)
else
  echo "!! 错误：未找到 sha256 工具（sha256sum / shasum 均不可用），无法计算部署指纹。" >&2
  echo "   macOS 自带 shasum（/usr/bin/shasum）；若 PATH 被裁剪，请补 /usr/bin 后重试。" >&2
  exit 1
fi

compute_sha() {
  local paths=("$@")
  # 注意：不按「git 跟踪态」排除（admin-web/.env.production 等被 ignore 的部署参数必须参与 sha），
  # 只排除明确的本地工具噪音文件，避免跑测试后 dry-run 误判 UPLOAD/部署（2026-08-24 P2 修正）：
  #   - miniprogram/tsconfig.sim.json      : miniprogram 测试 harness 每次跑都重写（写入原子+内容比对）
  #   - miniprogram/project.private.config.json : 微信 IDE 私有配置（本地态，随 IDE 使用变动）
  #   - .DS_Team                          : macOS 目录元数据（Finder 触屏即变动）
  #   - */shared */tmp */.adonisjs         : server 运行态目录（SQLite/uploads 数据、测试产物、框架缓存）。
  #                                         全仓仅 server 含此三者（已核查 admin-web/miniprogram
  #                                         均无），排除避免本地数据库变动误报 PENDING（P0-08，2026-09-01）
  #   - .env tmp-server.err tmp-server.out : server 本地环境与运行日志（gitignored）。`.env.production`
  #                                         不受 `-name '.env'` 精确名匹配影响，仍参与 sha_web（P0-08）
  # 用 find -exec sha256sum {} + 批量执行（自动分批 ≤ARG_MAX），避免 while-read 逐文件 fork（每 fork ~0.2s）
  find "${paths[@]}" \( -path '*/node_modules' -o -path '*/dist' -o -path '*/miniprogram_npm' \
       -o -path '*/shared' -o -path '*/tmp' -o -path '*/.adonisjs' \) -prune \
    -o -type f ! -name '*.map' \
       ! -name 'tsconfig.sim.json' \
       ! -name 'project.private.config.json' \
       ! -name '.DS_Team' \
       ! -name '.env' \
       ! -name 'tmp-server.err' \
       ! -name 'tmp-server.out' \
       -exec "${SHA_CMD[@]}" {} + 2>/dev/null \
    | "${SHA_CMD[@]}" | awk '{print $1}'
}

sha_mp()     { compute_sha miniprogram; }
# server SHA 覆盖全部源码/配置/测试目录 + 根级配置文件；
# 排除运行态数据 shared/（gitignored data/uploads/backups，部署时软链）、缓存 .adonisjs/、临时 tmp/、依赖 node_modules/、编译产物 dist/
#（后三者由 compute_sha 内置 prune 自动排除）
sha_srv()    { compute_sha server/app server/bin server/commands server/config server/database server/scripts server/start server/tests server/package.json server/package-lock.json server/ace.ts server/adonisrc.ts server/tsconfig.json server/.env.example; }

read_base() { local f="$STATE_DIR/$1"; [ -f "$f" ] && cat "$f" || echo ""; }
# 基线写入 fail-loud：只接受 64 位小写 hex。空值/坏值一律拒写并红退出——
# 空基线会让下次恒判 CHANGED（每次都全量部署），且日志无红，是静默失效里最难查的一类。
write_base() {
  if ! printf '%s' "${2:-}" | grep -Eq '^[0-9a-f]{64}$'; then
    echo "!! 错误：$1 指纹非法（应为 64 位 hex，实得「${2:-<空>}」）——拒绝写入基线。" >&2
    echo "   成因多为 sha256 工具不可用或指纹计算链被 PATH 裁剪（见 SHA_CMD 探测段）。" >&2
    exit 1
  fi
  mkdir -p "$STATE_DIR"; printf '%s' "$2" > "$STATE_DIR/$1"
}

current_version() {
  # 事实源 canon.d/deploy.yaml（canon.yaml 仅为 !include 装配壳，不再内联事实）
  grep -E '^currentExperienceVersion:' canon.d/deploy.yaml | head -1 | sed -E 's/.*"([0-9.]+)".*/\1/'
}
next_version() {
  local cur maj min patch; cur="$(current_version)"
  IFS='.' read -r maj min patch <<< "$cur"
  patch=$((10#$patch + 1)); echo "$maj.$min.$patch"
}

# ---- npm 构建前置门禁（P0-08 2026-09-13 修复）：上传/预览前确保构建产物最新 ----
# 白屏根因复盘：微信工具对 symlink 依赖（node_modules/@app/common 为 file: 链接）不会自动打进包，
#   deploy.sh 上传时未前置 build-npm，产物缺失/过旧 → 真机 require('@app/common') 解析失败 → 白屏。
# 修复：上传/预览前强制走 build-npm 重建 miniprogram_npm/，并以产物关键入口文件的 mtime
#   晚于 node_modules 依赖树进行比对校验收割（防 HTTP 254/假成功/产物未刷新）。
#   注意：微信工具 build-npm 用 project.config.json 的 packNpmRelationList（packageJsonPath=./package.json,
#   miniprogramNpmDistDir=./）落盘到 miniprogram_npm/；该目录被 gitignore，不入库，纯本地安全产物。
#   依赖为 symlink（file: 引用）时 build-npm 可能静默跳过该包（微信工具对 symlink 依赖的已知行为），
#   故 npm install 链路需 --install-links（把链接实体化）——见 miniprogram/package.json 的 install 规约。
#
# 判定输入：被 build-npm 消费的依赖树（miniprogram/node_modules）任一文件 mtime 晚于
#   当前产物入口（miniprogram_npm/@app/common/index.js）的 mtime → 产物过期。
#   该比对不依赖微信工具 prebuild 指纹（工具指纹含产物自身，循环自证），以依赖树 mtime 为准。
build_npm_gate() {
  local root="$REPO_ROOT/miniprogram"
  local dist_dir="$root/miniprogram_npm"
  local entry="$dist_dir/@app/common/index.js"
  local npmdir="$root/node_modules"
  echo "==> [MP] npm 构建前置门禁（P0-08）：校验产物 freshness"

  # 依赖树缺失（node_modules 不存在）→ 无法 build-npm，直接判 FAIL 并提示（不应发生，npm ci 兜底）
  if [ ! -d "$npmdir" ]; then
    echo "!! [MP] 依赖树缺失: $npmdir 不存在。" >&2
    echo "   → 请先在 miniprogram/ 执行 npm install（含 --install-links 实体化 file: 依赖）后重试。" >&2
    return 1
  fi

  # ① 产物存在性：缺失视为过期（即使依赖树未漂移，亦须重建）
  local force_build=0
  if [ ! -f "$entry" ]; then
    echo "!! [MP] 缺少 npm 构建产物: $entry" >&2
    echo "   → 将强制 build-npm 重建。" >&2
    force_build=1
  fi

  # ② 依赖树 mtime 漂移检测：node_modules 内比产物入口新的文件 → 产物过期（排除 bin/lock/package.json 噪音）。
  #    find -newer 用纳秒精度严格小于（同秒内视为不新，天然免疫 mtime 秒级截断的冲秒误判）
  local drift=0 newer_file
  if [ "$force_build" -eq 0 ]; then
    # 排除 .d.ts：build-npm 只打包运行时（.js/.json 等），类型声明文件（file: 依赖
    # 经 --install-links 实体化时会同步进 node_modules）不参与产物生成，若纳入比对，
    # 任何 .d.ts 更新都会令 index.js mtime 永远追不上 → drift2 恒 1、门禁死锁（2026-09-14 实证）。
    newer_file="$(find "$npmdir" -type f \
      -not -path '*/node_modules/.bin/*' \
      -not -name '*.lock' -not -name 'package.json' -not -name '*.d.ts' \
      -newer "$entry" 2>/dev/null | head -1)"
    [ -n "$newer_file" ] && drift=1
  fi

  if [ "$force_build" -eq 0 ] && [ "$drift" -eq 0 ]; then
    echo "==> [MP] 产物新鲜（依赖树未漂移），跳过 build-npm"
    return 0
  fi

  # ③ 触发重建：HTTP build-npm 优先，CLI build-npm 兜底
  echo "==> [MP] 产物过期（force=$force_build drift=${drift}），触发 build-npm 重建"
  # ③0 需要重建时先确保开发者工具服务端口可用：否则 HTTP 无端口、CLI 也未预热 ⇒ 两条路都不可用，
  #     门禁恒红（产物「存在但陈旧」且工具未运行时即此形态）。预热与 upload_experience 同一 helper，
  #     幂等且带限时；预热成功后下面的 wx_http_port 复查会命中 HTTP 快通道。
  if ! wx_http_port && resolve_wx_cli; then
    echo "==> [MP] 构建前预热微信开发者工具（打开服务端口）"
    wx_cli_preheat "$(mp_proj_cli)" || echo "!! [MP] 预热未成功，继续按 CLI 兜底尝试" >&2
  fi
  # ③a HTTP /v2/buildnpm（2026-09-13 实测通：返回 {"cost":N,"warnings":[]}；约 7s）
  if wx_http_port; then
    local proj_http resp
    proj_http="$(mp_proj_http)"
    echo "==> [MP] HTTP /v2/buildnpm 重建 (127.0.0.1:${WX_HTTP_PORT})"
    resp="$(wx_http_api /v2/buildnpm "project=$(MP_Q_PROJ="${proj_http}" PYTHONUTF8=1 "$PY" -c 'import os,urllib.parse;print(urllib.parse.quote(os.environ["MP_Q_PROJ"].replace("\\\\","/"),safe=""))')" 300)"
    case "$resp" in
      *'"cost"'*) echo "==> [MP] build-npm 完成: ${resp}";;
      *) echo "!! [MP] HTTP build-npm 响应异常: ${resp:-<empty>}，降级 CLI 兜底" >&2 ;;
    esac
  else
    echo "==> [MP] 未发现开发者工具 HTTP 服务端口，降级 CLI build-npm"
  fi
  # ③b CLI build-npm 兜底（HTTP 不可用或产物仍缺失时）
  if [ ! -f "$entry" ]; then
    if resolve_wx_cli; then
      echo "==> [MP] CLI build-npm 兜底"
      wx_cli build-npm --project "$(mp_proj_cli)" 2>&1 | tail -5 || true
    else
      echo "!! [MP] 未找到微信开发者工具 CLI，无法 build-npm" >&2
      return 1
    fi
  fi

  # ④ 门禁判定：先校验产物已真实生成（防 find -newer 对缺失文件静默返回空 → 误判通过），
  #    再校验重建后依赖树「无比产物入口更新的文件」（drift2=0 即产物覆盖了全部依赖）。
  #    规避 before/after mtime 的秒级截断误判（同秒构建产物会被误判未刷新）；
  #    find -newer 纳秒精度，免疫冲秒边界；HTTP 254 / CLI 假成功 / symlink 被跳过都会致 drift2=1。
  if [ ! -f "$entry" ]; then
    echo "!! [MP] build-npm 门禁未通过：产物入口仍未生成（build-npm 失败或跳过）" >&2
    echo "   → 请检查微信开发者工具服务与 node_modules 依赖（symlink 需实体化），手动『工具→构建 npm』后重试。" >&2
    return 1
  fi
  local drift2
  # 同 drift 判定：排除 .d.ts（不参与 build-npm 产物生成），见 ② 处注释
  newer_file="$(find "$npmdir" -type f \
    -not -path '*/node_modules/.bin/*' \
    -not -name '*.lock' -not -name 'package.json' -not -name '*.d.ts' \
    -newer "$entry" 2>/dev/null | head -1)"
  [ -n "$newer_file" ] && drift2=1 || drift2=0
  if [ "$drift2" -eq 0 ]; then
    echo "==> [MP] 产物已刷新（依赖树 drift=0，覆盖全部依赖）"
    return 0
  fi
  echo "!! [MP] build-npm 门禁未通过：重建后依赖树仍有比产物新的文件（drift2=${drift2}）" >&2
  echo "   → 微信工具 build-npm 可能静默失败（依赖 symlink 未实体化 / 服务未就绪）。" >&2
  echo "   → 请检查 node_modules/@app/common 是否为真实目录（非 symlink），再在开发者工具『工具→构建 npm』并重试。" >&2
  return 1
}

# ---- 自动生成体验版描述：自上次上传基线 commit（canon.d/deploy.yaml 的 lastCommit）起的 git log 拼接 ----
# 具体可扫读、反映本次真实变更；--desc 可显式覆盖。失败/无提交则回退带日期占位。
auto_desc() {
  local base logs desc dirty
  base="$(grep -E '^lastCommit:' canon.d/deploy.yaml 2>/dev/null | head -1 | sed -E 's/.*"([0-9a-fA-F]+)".*/\1/')"
  logs=""
  if [ -n "$base" ] && git rev-parse --verify "${base}^{commit}" >/dev/null 2>&1; then
    logs="$(git log "${base}..HEAD" --pretty=format:'%s' 2>/dev/null)"
  fi
  # 基线不可得（首次/缺失）→ 退化为最近 5 条提交
  [ -z "$logs" ] && logs="$(git log -5 --pretty=format:'%s' 2>/dev/null)"
  # 全角分号拼接为单行
  desc="$(printf '%s\n' "$logs" | awk 'NF{ if(n++) printf "；"; printf "%s", $0 }')"
  # 工作树在 miniprogram/ 有未提交改动（会被一并上传）→ 如实标注
  dirty="$(git status --porcelain -- miniprogram 2>/dev/null)"
  [ -n "$dirty" ] && desc="${desc}（含未提交改动）"
  # 兜底：仍为空则带日期占位（不应发生，但避免空描述致上传失败）
  [ -z "$desc" ] && desc="一键发布 $(date '+%Y-%m-%d')"
  # 防御性截断（微信体验版描述字段建议简短）：必须按 Unicode 字符切，禁 cut -c——
  # BSD/macOS 的 cut 数的是字节且不吃 locale，会在三字节汉字中间落刀，落单引导字节让下游
  # wx_http_query 的 urllib.parse.quote() 抛 UnicodeEncodeError ⇒ HTTP 通路恒崩、静默降级 CLI。
  # 守卫见 tests/test_deploy_mp_lib.py::test_auto_desc_truncates_by_character_not_byte。
  printf '%s' "$desc" | "$PY" -c 'import sys; sys.stdout.buffer.write(sys.stdin.buffer.read().decode("utf-8", "replace")[:100].encode("utf-8"))'
}

# ---- 小程序体验版上传 ----

# 通道默认次序单源（2026-10-08 老板令「windows 改为默认走 http」）：
# Windows = HTTP API 优先、CLI 降兜底；其余平台 = CLI 优先、HTTP 降兜底（2026-10-05 裁定沿用）。
# 成因与实测对账见上文「2026-10-08 上传超时的实测成因」。守卫＝tests/test_deploy_mp_lib.py。
mp_channel_order() {
  if [ "$IS_WIN" -eq 1 ]; then
    printf 'http cli'
  else
    printf 'cli http'
  fi
}

# CLI 通路：一次上传尝试（成功 0／失败 1，禁静默）
upload_via_cli() {
  local version="$1" desc="$2" info="$3" proj rc
  if ! resolve_wx_cli; then
    echo "==> [MP] 未找到微信开发者工具 CLI（macOS: /Applications/wechatwebdevtools.app/Contents/MacOS/cli；Windows: 微信web开发者工具/node.exe + cli.js），本通路不可用"
    return 1
  fi
  proj="$(mp_proj_cli)"
  echo "==> [MP] 微信开发者工具预热工程（限时 ${WX_PREHEAT_TTL}s，自动确认开启 CLI 服务端口）"
  # 首次调用若服务端口关闭，CLI 会交互询问；喂 y 自动确认开启（一次开启永久生效）。
  # 预热限时（2026-08-27）：超时即明确报错退出，绝不无限卡等。
  if ! wx_cli_preheat "$proj"; then
    echo "!! [MP] CLI 预热未就绪（服务端口未开或工具有响应）" >&2
    return 1
  fi
  echo "==> [MP] CLI 上传体验版 $version"
  # 微信 CLI 上传 wxml 编译失败时退出码仍为 0（假成功）：除退出码外还须校验 info 产物存在。
  # 统一走 deploy_mp_cli_success 双校验（P1 缺陷 2026-08-24，见 docs/system/待办.md）。
  # 2026-09-10（macOS 实测）：CLI 不给 --qr-output 时用内部默认路径，沙盒下报
  #   「二维码输出路径无效或不存在 (code 17)」假编译错——必须显式指定可写输出路径。
  wx_cli upload \
    --project "$proj" --version "$version" --desc "$desc" --info-output "$info" \
    --qr-format image --qr-output "$REPO_ROOT/outputs/upload-qr.png"
  rc=$?
  if deploy_mp_cli_success "$rc" "$info"; then
    echo "==> [MP] 产物: $info"
    return 0
  fi
  echo "!! [MP] CLI 上传未成功 (rc=$rc / info 产物缺失)" >&2
  return 1
}

# HTTP API 通路：一次上传尝试（成功 0／失败 1，禁静默）
upload_via_http() {
  local version="$1" desc="$2" info="$3"
  local query resp proj_http task_ref task_id task_t
  # 端口文件 `.ide` 只在开发者工具进程运行时存在 ⇒ 工具冷着时首轮必判「端口未命中」。
  # 故先用预热把服务拉起再复查（同一 helper 与 build_npm_gate 一致、同样带 WX_PREHEAT_TTL 限时）；
  # 预热只负责拉起服务，不改派发次序，HTTP 未成仍由分发器换 CLI 通路。
  if ! wx_http_port && resolve_wx_cli; then
    echo "==> [MP] HTTP 端口未命中，先预热开发者工具服务端口（限时 ${WX_PREHEAT_TTL}s）"
    wx_cli_preheat "$(mp_proj_cli)" || true
  fi
  if ! wx_http_port; then
    echo "==> [MP] 未发现开发者工具 HTTP 服务端口（.ide/指纹未命中），本通路不可用"
    return 1
  fi
  # HTTP API 的 project 参数走 Windows 混合路径（D:/x/y），Node fs 直读；cygpath -m 转换
  proj_http="$(mp_proj_http)"
  query="$(wx_http_query "$proj_http" "$desc")"
  wx_http_api /v2/open "$query" 60 >/dev/null || true
  echo "==> [MP] HTTP API 上传体验版 $version (127.0.0.1:${WX_HTTP_PORT}/v2/upload)"
  resp="$(wx_http_api /v2/upload "${query}&version=$version")"
  # 同步终态：直接 success；异步任务：303 体 "See Other. Redirecting to /v2/taskresult/<id>?t=..."
  case "$resp" in
    *'"success":true'*)
      wx_http_upload_settle "$resp" "$info" "$version" ;;
    *'Redirecting to /v2/taskresult/'*)
      task_ref="$(wx_http_task_ref "$resp")"
      if [ -z "$task_ref" ]; then
        echo "!! [MP] 303 体未成对回带 task id 与 token，无从轮询: ${resp:-<empty>}" >&2
        return 1
      fi
      task_id="${task_ref% *}"
      task_t="${task_ref#* }"
      echo "==> [MP] 异步任务 #$task_id 编译中，轮询结果（最长约 4 分钟）"
      if ! wx_http_wait_task "$task_id" "$task_t"; then
        echo "!! [MP] 任务失败/超时: ${WX_HTTP_TASK_RESULT:-<empty>}" >&2
        return 1
      fi
      wx_http_upload_settle "${WX_HTTP_TASK_RESULT:-}" "$info" "$version" ;;
    *)
      echo "!! [MP] HTTP 上传响应异常: ${resp:-<empty>}" >&2
      return 1 ;;
  esac
}

upload_experience() {
  local version="$1" desc="$2" ch
  local vtag; vtag="$(echo "$version" | tr -d '.')"
  mkdir -p "$REPO_ROOT/outputs"
  local info="$REPO_ROOT/outputs/upload-info-${vtag}.json"

  # npm 构建前置门禁（P0-08）：产物缺失/过期 → 先 build-npm 重建并校验，失败即中止上传防白屏
  build_npm_gate || return 1

  # 通道次序＝mp_channel_order 单源；前一条通路未成功才换下一条，禁成环
  local order; order="$(mp_channel_order)"
  echo "==> [MP] 调用通道次序：${order}（Windows 默认 HTTP、其余平台默认 CLI）"
  for ch in $order; do
    if [ "$ch" = cli ]; then
      upload_via_cli "$version" "$desc" "$info" && return 0
    else
      upload_via_http "$version" "$desc" "$info" && return 0
    fi
    echo "==> [MP] $ch 通路未成功，换下一通路" >&2
  done

  echo "!! [MP] upload experience FAILED (CLI 与 HTTP 均未成功; version NOT bumped, canon NOT updated)" >&2
  return 1
}

# CLI 通路：一次预览尝试（成功 0／失败 1，禁静默）
preview_via_cli() {
  local qr="$1" info="$2" proj rc
  if ! resolve_wx_cli; then
    echo "==> [MP] 未找到微信开发者工具 CLI（macOS: /Applications/wechatwebdevtools.app/Contents/MacOS/cli；Windows: 微信web开发者工具/node.exe + cli.js），本通路不可用"
    return 1
  fi
  proj="$(mp_proj_cli)"
  echo "==> [MP] 微信开发者工具预热工程（限时 ${WX_PREHEAT_TTL}s，自动确认开启 CLI 服务端口）"
  # 预热限时（2026-08-27）：超时即明确报错退出，绝不无限卡等。
  if ! wx_cli_preheat "$proj"; then
    echo "!! [MP] CLI 预热未就绪（服务端口未开或工具有响应）" >&2
    return 1
  fi
  echo "==> [MP] CLI 生成预览二维码 $qr"
  # 同 upload：CLI 假成功兜底，统一 deploy_mp_cli_success 双校验。
  wx_cli preview \
    --project "$proj" --qr-format image --qr-output "$qr" --info-output "$info"
  rc=$?
  if deploy_mp_cli_success "$rc" "$info"; then
    echo "==> [MP] 预览产物: $qr"
    return 0
  fi
  echo "!! [MP] CLI 预览未成功 (rc=$rc / info 产物缺失)" >&2
  return 1
}

# HTTP API 通路：一次预览尝试（成功 0／失败 1，禁静默）
preview_via_http() {
  local qr="$1" info="$2"
  local query resp qr_abs proj_http task_ref task_id task_t
  # 同 upload_via_http：`.ide` 只在工具进程运行时存在，冷着时先预热拉起服务再复查。
  if ! wx_http_port && resolve_wx_cli; then
    echo "==> [MP] HTTP 端口未命中，先预热开发者工具服务端口（限时 ${WX_PREHEAT_TTL}s）"
    wx_cli_preheat "$(mp_proj_cli)" || true
  fi
  if ! wx_http_port; then
    echo "==> [MP] 未发现开发者工具 HTTP 服务端口（.ide/指纹未命中），本通路不可用"
    return 1
  fi
  proj_http="$(mp_proj_http)"
  query="$(wx_http_query "$proj_http" "")"
  wx_http_api /v2/open "$query" 60 >/dev/null || true
  qr_abs="$(cygpath -m "$qr" 2>/dev/null || echo "$qr")"
  echo "==> [MP] HTTP API 生成预览二维码 (127.0.0.1:${WX_HTTP_PORT}/v2/preview)"
  resp="$(wx_http_api /v2/preview "${query}&format=image&qr-output=$(MP_Q_QR="$qr_abs" PYTHONUTF8=1 "$PY" -c 'import os,urllib.parse;print(urllib.parse.quote(os.environ["MP_Q_QR"],safe=""))')")"
  case "$resp" in
    *'"success":true'*)
      printf '%s' "$resp" > "$info"
      echo "==> [MP] 预览二维码: $qr"
      return 0 ;;
    *'Redirecting to /v2/taskresult/'*)
      task_ref="$(wx_http_task_ref "$resp")"
      if [ -z "$task_ref" ]; then
        echo "!! [MP] 303 体未成对回带 task id 与 token，无从轮询: ${resp:-<empty>}" >&2
        return 1
      fi
      task_id="${task_ref% *}"
      task_t="${task_ref#* }"
      echo "==> [MP] 异步任务 #$task_id 生成中，轮询结果"
      if ! wx_http_wait_task "$task_id" "$task_t"; then
        echo "!! [MP] 任务失败/超时: ${WX_HTTP_TASK_RESULT:-<empty>}" >&2
        return 1
      fi
      printf '%s' "${WX_HTTP_TASK_RESULT:-}" > "$info"
      echo "==> [MP] 预览二维码: $qr"
      return 0 ;;
    *)
      echo "!! [MP] HTTP preview 响应异常: ${resp:-<empty>}" >&2
      return 1 ;;
  esac
}

preview_experience() {
  local qr="$REPO_ROOT/outputs/preview-qr.png"
  local info="$REPO_ROOT/outputs/preview-info.json"
  local ch

  # npm 构建前置门禁（P0-08）：预览同样依赖真实产物，失败即中止
  build_npm_gate || return 1

  # 通道次序＝mp_channel_order 单源；前一条通路未成功才换下一条，禁成环
  local order; order="$(mp_channel_order)"
  echo "==> [MP] 调用通道次序：${order}（Windows 默认 HTTP、其余平台默认 CLI）"
  for ch in $order; do
    if [ "$ch" = cli ]; then
      preview_via_cli "$qr" "$info" && return 0
    else
      preview_via_http "$qr" "$info" && return 0
    fi
    echo "==> [MP] $ch 通路未成功，换下一通路" >&2
  done

  echo "!! [MP] preview FAILED (CLI 与 HTTP 均未成功)" >&2
  return 1
}

update_canon() {
  local version="$1"
  NV="$version" "$PY" - <<'PY'
import os, re, datetime, subprocess
version = os.environ.get('NV', '')
p = "canon.d/deploy.yaml"
s = open(p, encoding="utf-8").read()
s = re.sub(r'(?m)^(currentExperienceVersion:).*?((?:\s*#.*)?)$', r'\1 "%s"\2' % version, s, count=1)
today = datetime.date.today().isoformat()
s = re.sub(r'(?m)^(lastUploadDate:).*?((?:\s*#.*)?)$', r'\1 "%s"\2' % today, s, count=1)
try:
    head = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"]).decode().strip()
except Exception:
    head = ""
if head:
    s = re.sub(r'(?m)^(lastCommit:).*?((?:\s*#.*)?)$', r'\1 "%s"\2' % head, s, count=1)
open(p, "w", encoding="utf-8").write(s)
print("canon.d/deploy.yaml 已更新 -> version=%s date=%s commit=%s" % (version, today, head))
PY
  # 2026-08-25：版本号语义守卫（validate_canon version_fact）已内建「旧版本号默认豁免」，
  # 部署升号后无需再改任何状态文件——历史部署记录即 git log（commit message 为权威变更记录）。
}

# ---- 两端 commit 对账回写（守卫 tests/test_deploy_commit_pairing.py）----
# 每端登记「最近一次真实发布成功时」的 HEAD 短 sha + 最近批所涉端。判据：
# 同批双端（lastBatchUnits=MP+SRV）mpCommit==srvCommit；不一致只能来自显式单侧批
# （登记依据=lastBatchUnits 本身）——并发覆盖把某端回写盖掉时守卫必红。
# 与 update_canon 分工：lastCommit 继续充当 auto_desc 的 git log 基线（仅 MP 升版时更新），
# mpCommit/srvCommit 专职对账；--no-bump 同版重传不升号但仍换包，commit 对账照记。
record_batch_commits() {
  BATCH_HEAD="$1" BATCH_MP="$2" BATCH_SRV="$3" BATCH_UNITS="$4" "$PY" - <<'PY'
import os, re
p = "canon.d/deploy.yaml"
head = os.environ.get("BATCH_HEAD", "")
mp, srv, units = (os.environ.get("BATCH_MP"), os.environ.get("BATCH_SRV"),
                  os.environ.get("BATCH_UNITS", ""))
s = open(p, encoding="utf-8").read()

def setk(s, k, v):
    # 体例同 update_canon：只换值、保留行尾内联注释；键缺失则追加（禁静默 no-op）
    # group(1) 含键名与冒号，回填必须用组原文（只回键名会把 `key:` 写成 `key`）
    pat = r"(?m)^(" + k + r":).*?((?:\s*#.*)?)$"
    if re.search(pat, s):
        return re.sub(pat, lambda m: '%s "%s"%s' % (m.group(1), v, m.group(2)), s, count=1)
    return s.rstrip("\n") + '\n%s: "%s"\n' % (k, v)

for k, want in (("mpCommit", mp), ("srvCommit", srv)):
    if want == "1":
        s = setk(s, k, head)
s = setk(s, "lastBatchUnits", units)
open(p, "w", encoding="utf-8").write(s)
print("deploy.yaml commit 对账已更新 -> units=%s head=%s" % (units, head))
PY
}

# 同步线上版本号到 miniprogram/version.ts（「更多」页页脚显示 SSOT；上传前调用，随包携带一致）
update_miniprogram_version() {
  local version="$1"
  NV="$version" "$PY" - <<'PY'
import os
version = os.environ.get('NV', '')
p = "miniprogram/version.ts"
s = open(p, encoding="utf-8").read()
import re
s = re.sub(r"(?m)^(  version: )['\"][^'\"]*['\"]", r'\1"%s"' % version, s)
open(p, "w", encoding="utf-8").write(s)
print("miniprogram/version.ts 已同步 -> version=%s" % version)
PY
}

# ---- 判定各端是否要部署（字符串比对，避免算术比较把 hex sha 当成 0）----
mp_base="$(read_base miniprogram.sha)"; mp_cur="$(sha_mp)"
srv_base="$(read_base server.sha)";    srv_cur="$(sha_srv)"

mp_changed=0;  [[ "$mp_cur"  != "$mp_base"  ]] && mp_changed=1
srv_changed=0; [[ "$srv_cur" != "$srv_base" ]] && srv_changed=1

mp_do=$((  DO_MP && ! SKIP_UPLOAD && ( mp_changed || FORCE ) ))
srv_do=$((  DO_SRV && ( srv_changed || FORCE ) ))

MP_S="SKIP"; SRV_S="SKIP"
MP_D=""; SRV_D=""

# ---- 打包前新鲜度闸（2026-09-27 版本 skew 实证）----
# 根因＝两会话各跑一次 deploy.sh，间隔一分钟者把前者连发布回写行一起覆盖；后果＝端上包与服务端
# 落库来自不同 commit 且方向不可预测（本轮服务端比端上更新）。此闸把「HEAD 必须已含
# origin/main」立成出包前置：落后即红退出，禁产出 skew 包。
if [ "${SKIP_FRESHNESS:-}" = "1" ]; then
  echo "==> [FRESH] 已按 SKIP_FRESHNESS=1 跳过新鲜度闸（明知落后仍出包）"
else
  echo "==> [FRESH] 校验 HEAD 是否已含 origin/main（fetch 限时 60s、不交互）"
  # 限时用 perl alarm（跨平台自带：macOS 与 Git for Windows 均含 perl）；alarm 跨 exec 保留。
  # 不用「后台 fetch + 看门狗 kill」——那会在日志里留下 job 被杀的噪音行。
  if command -v perl >/dev/null 2>&1; then
    GIT_TERMINAL_PROMPT=0 perl -e 'alarm shift; exec @ARGV' 60 git fetch origin main >/dev/null 2>&1
    _fetch_rc=$?
  else
    GIT_TERMINAL_PROMPT=0 git fetch origin main >/dev/null 2>&1
    _fetch_rc=$?
  fi
  if [ "$_fetch_rc" -ne 0 ]; then
    echo "!! [FRESH] git fetch 未成功（离线／远端不可达／超时，rc=${_fetch_rc}）——按本地 origin/main 判定，结果可能滞后。" >&2
  fi
  if git merge-base --is-ancestor origin/main HEAD 2>/dev/null; then
    echo "==> [FRESH] OK：HEAD 已含 origin/main（$(git rev-parse --short HEAD)）"
  else
    echo "!! [FRESH] HEAD 落后 origin/main：本树尚未并入远端最新提交。" >&2
    echo "   落后 $(git rev-list --count HEAD..origin/main 2>/dev/null || echo '?') 笔 ⇒ 现在出包会产出「端上包落后于服务端落库」的版本 skew。" >&2
    echo "   处理：先 git merge origin/main（禁 rebase）后重试；确需强行出包用 SKIP_FRESHNESS=1。" >&2
    exit 1
  fi
fi

# ---- 预览模式：只生成预览二维码（不升版本、不上传、不判定 sha）----
if [ "$DO_PREVIEW" -eq 1 ]; then
  echo "================ [MP] preview ================"
  if preview_experience; then
    echo ""
    echo "================ PREVIEW SUMMARY ================"
    echo "[MP] preview : OK (二维码: outputs/preview-qr.png)"
    echo "================================================"
    exit 0
  else
    echo ""
    echo "================ PREVIEW SUMMARY ================"
    echo "[MP] preview : FAIL" >&2
    echo "================================================"
    exit 1
  fi
fi

if [ "$DRY_RUN" = "1" ]; then
  echo "================ DEPLOY DRY-RUN (不执行) ================"
  if [ $mp_do -eq 1 ]; then
    printf "[MP ] miniprogram      : UPLOAD (体验版；描述自动取 git log)\n"
  else
    printf "[MP ] miniprogram      : SKIP\n"
  fi
  printf "[SRV] server            : %s\n" "$([ $srv_do -eq 1 ] && echo 'WILL DEPLOY (ssh ECS)' || echo 'SKIP')"
  echo "------ sha 基线(供核对) ------"
  echo "MP   cur=${mp_cur} base=${mp_base:-<无>}"
  echo "SRV  cur=${srv_cur} base=${srv_base:-<无>}"
  echo "======================================================="
  # dry-run 也算一次判定：SRV 命中变更同样 fail-loud（否则 dry-run 假成功）
  if [ $srv_do -eq 1 ]; then
    echo "!! [SRV] PENDING（dry-run）：server 已变更 —— 实际执行时 deploy.sh 会 ssh $SSH_USER@$SSH_HOST 执行 deploy-ecs.sh deploy" >&2
    exit 1
  fi
  exit 0
fi

# 实际部署（非 dry-run）的 SSH_HOST 必填闸：无默认真值，未设置即 fail-loud。
# 放在互斥锁与 dry-run 之后：dry-run 只做判定，无须连接 ECS。
if [ -z "$SSH_HOST" ]; then
  echo "!! 必须设置 SSH_HOST 环境变量（ECS 主机地址，见 docs/ops/一键部署.md §附）" >&2
  exit 1
fi

# ---- MP（默认上传体验版：升 patch → 回写 canon.d/deploy.yaml → 刷新 .deploy-state/miniprogram.sha）----
#      --preview 已在前置分支处理（仅生成预览二维码后退出）；此处一律走上传链路。
if [ "$mp_do" -eq 1 ]; then
  echo "================ [MP] upload experience ================"
  version="$(next_version)"; [ "$NO_BUMP" = "1" ] && version="$(current_version)"
  desc="${DESC:-$(auto_desc)}"
  update_miniprogram_version "$version"
  if upload_experience "$version" "$desc"; then
    [ "$NO_BUMP" = "1" ] || update_canon "$version"
    # 基线必须用「升版后」的源码 sha：version.ts 已被 update_miniprogram_version 改写，
    # 顶部 mp_cur 是升版前快照；写旧快照会留陈旧基线 → 下次无 miniprogram 变更也误判 CHANGED（2026-08-27）。
    write_base miniprogram.sha "$(sha_mp)"
    MP_S="OK (v${version})"
  else
    MP_S="FAIL"; echo "!! [MP] 上传失败"
    # 升版发生在上传前；失败须还原 version.ts，避免残留假版本号（下次 next_version 漂移）
    update_miniprogram_version "$(current_version)"
  fi
fi

# ---- admin-web 本机构建 + 上传 ECS（2026-09-14 起标准流程）----
# 产物形态契约：tarball 里是 dist **内容直出**（tar -C admin-web/dist .），ECS 解包后
#   $ECS_DIST_DIR/index.html 必须存在。多嵌一层 dist/ → nginx root（shared/admin-web）
#   找不到入口 → 管理后台整站 403（2026-09-13 线上实证，见 docs/system/待办.md）。
build_and_upload_web() {
  local tar="$1"
  echo "==> [WEB] 本机构建 admin-web dist（VITE_API_BASE=/api）"
  if [ ! -d "admin-web/node_modules" ]; then
    echo "==> [WEB] admin-web 缺 node_modules → npm install --install-links=true"
    ( cd admin-web && npm install --install-links=true ) || { echo "!! [WEB] admin-web 依赖安装失败" >&2; return 1; }
  fi
  ( cd admin-web && VITE_API_BASE=/api MSYS2_ENV_CONV_EXCL=VITE_API_BASE npm run build ) || { echo "!! [WEB] admin-web 本地构建失败" >&2; return 1; }
  # MSYS2_ENV_CONV_EXCL＝Windows Git Bash 会把 `/api` 这类「形似绝对路径」的 env 值换算成
  # MSYS 根的 Windows 绝对路径（现查实测＝D:/Program Files/Git/api），烘焙进 dist 后线上
  # 每个请求死于「Unsupported protocol D:」（2026-10-04 Windows 首包炸后台登录）。macOS 无此换算。
  # 出包后硬断言：产物里出现 MSYS 特征串即拒绝上传（不靠人眼复盘）。
  if grep -rl "Program Files/Git" admin-web/dist/assets/ >/dev/null 2>&1; then
    echo "!! [WEB] dist 内含 MSYS 换算残留（Program Files/Git），VITE_API_BASE 已失真，拒绝上传" >&2
    return 1
  fi
  if [ ! -f "admin-web/dist/index.html" ]; then
    echo "!! [WEB] admin-web/dist/index.html 不存在，构建产物异常" >&2; return 1
  fi
  echo "==> [WEB] 打包上传 → ${SSH_USER}@${SSH_HOST}:${ECS_DIST_DIR}"
  tar czf "$tar" -C admin-web/dist . || { echo "!! [WEB] dist 打包失败" >&2; return 1; }
  scp -i "$SSH_KEY" -o StrictHostKeyChecking=no -o ConnectTimeout=15 \
      "$tar" "${SSH_USER}@${SSH_HOST}:${ECS_DIST_DIR}.tar.gz" || { echo "!! [WEB] dist 上传失败" >&2; return 1; }
  ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no -o ConnectTimeout=15 "${SSH_USER}@${SSH_HOST}" \
      "rm -rf '$ECS_DIST_DIR' && mkdir -p '$ECS_DIST_DIR' && tar xzf '${ECS_DIST_DIR}.tar.gz' -C '$ECS_DIST_DIR' && rm -f '${ECS_DIST_DIR}.tar.gz' && test -f '$ECS_DIST_DIR/index.html'" \
      || { echo "!! [WEB] ECS 侧解包失败 / 产物形态不对（缺 index.html）" >&2; return 1; }
  echo "✅ [WEB] admin-web dist 已就位 → $ECS_DIST_DIR"
}

# ---- SRV（本地判定 → 直接 ssh 到 ECS 执行 deploy-ecs.sh deploy）----
# 2026-09-07 用户裁定：去掉 ECS post-receive hook 自动部署，改走 deploy.sh 手动驱动。
# 命中变更 → 先确保最新代码已 push（safe-commit 已做），然后 ssh ECS 执行 deploy-ecs.sh deploy。
#   deploy-ecs.sh 内部会 git fetch + reset（line 289），所以 ECS 代码会自动同步到最新。
SRV_S="SKIP"
if [ "$srv_do" -eq 1 ]; then
  SRV_S="PENDING"
  echo ""
  echo "================ [SRV] remote deploy ================"
  # SSH_KEY / SSH_HOST / SSH_USER / ECS_WD 已在配置区定义（此处不再重复，防两处口径漂移）
  if [ ! -f "$SSH_KEY" ]; then
    echo "!! [SRV] SSH key 不存在: $SSH_KEY" >&2
    SRV_S="FAIL"
  else
    # 默认 WITH_MIGRATION=1：部署时全量跑 pending DB migration（deploy-ecs.sh 亦默认跑）。
    #   纯前端/静态改动才显式传 --skip-migration 跳过动库。
    #   2026-09-10 用户裁定：默认带迁移，防线上再次漏跑（此前积压 130/131）。
    MIG_FLAG=""
    [ "$WITH_MIGRATION" -eq 0 ] && MIG_FLAG="--skip-migration"
    # admin-web：默认先本机构建 dist 上传，再让 ECS 注入（跳过 ECS 侧 vite build）
    WEB_ENV=""
    if [ "$BUILD_WEB_LOCALLY" -eq 1 ]; then
      mkdir -p scripts/tmp
      if build_and_upload_web "scripts/tmp/app-admin-dist.tar.gz"; then
        WEB_ENV="ADMIN_WEB_DIST_DIR='$ECS_DIST_DIR' "
      else
        echo "!! [WEB] 本机构建/上传失败 → 回退 ECS 侧构建（1.87G 内存有 OOM 风险）" >&2
      fi
    fi
    echo "==> ssh $SSH_USER@$SSH_HOST → cd $ECS_WD → ${WEB_ENV}bash scripts/deploy-ecs.sh deploy ${MIG_FLAG}"
    if ssh -i "$SSH_KEY" \
        -o StrictHostKeyChecking=no \
        -o ConnectTimeout=15 \
        "${SSH_USER}@${SSH_HOST}" \
        "cd '$ECS_WD' && ${WEB_ENV}bash scripts/deploy-ecs.sh deploy ${MIG_FLAG}"; then
      SRV_S="OK"
      # 基线刷新：与 MP 段对齐（2026-09-14）。SRV 段此前成功后不写回 server.sha，
      #   导致下次 dry-run 永远误判 SRV PENDING（docs/system/待办.md 2026-09-13 P3）。
      write_base server.sha "$srv_cur"
    else
      echo "!! [SRV] ECS 部署失败（ssh exit=$?）" >&2
      SRV_S="FAIL"
    fi
  fi
fi

# ---- 两端 commit 对账回写（只登记本批真实成功的端；失败/跳过端保留旧值）----
pair_mp=0; pair_srv=0
case "$MP_S"  in OK*) pair_mp=1  ;; esac
case "$SRV_S" in OK)  pair_srv=1 ;; esac
if [ "$pair_mp" -eq 1 ] || [ "$pair_srv" -eq 1 ]; then
  batch_head="$(git rev-parse --short HEAD 2>/dev/null || true)"
  if [ -n "$batch_head" ]; then
    if [ "$pair_mp" -eq 1 ] && [ "$pair_srv" -eq 1 ]; then pair_units="MP+SRV"
    elif [ "$pair_mp" -eq 1 ]; then pair_units="MP"
    else pair_units="SRV"; fi
    record_batch_commits "$batch_head" "$pair_mp" "$pair_srv" "$pair_units" \
      || echo "!! [PAIR] deploy.yaml commit 对账回写失败——下次对账守卫将按缺账报红" >&2
  else
    echo "!! [PAIR] 取不到 HEAD，本批 commit 对账未登记——下次对账守卫将按缺账报红" >&2
  fi
fi

# ---- 汇总（供人工/agent 核对）----
echo ""
echo "================ DEPLOY SUMMARY ================"
printf "[MP ] miniprogram      : %s\n" "$MP_S"
printf "[SRV] server           : %s\n" "$SRV_S"
echo "================================================"

# 退出码：任一 FAIL → 非零；SRV=OK 或 SKIP → 零
case "$MP_S$SRV_S" in
  *FAIL*) exit 1 ;;
  *) exit 0 ;;
esac
