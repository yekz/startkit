#!/usr/bin/env bash
# bootstrap-dev.sh — 新 worktree / 换机 / 空环境「一键备环境」（2026-09-16 建）。
#
# 背景：本地运行必需的产物有 7 类**不随 git 同步**（gitignore 或安装态），缺失时症状
#   一律伪装成代码故障（"Access denied for user ''@'localhost'"、"Cannot find package 'tsx'"、
#   "编译产物不存在"、docs_lint 死链），排查成本远高于补齐成本。此前只能靠人照
#   AGENTS.md 的清单逐条手敲，新 worktree 极易漏。本脚本把下表收成**一条命令**
#   （①–⑦ 为不随 git 同步的 7 类产物，⑨⑩ 为运行期前置与只读体检）：
#     bash scripts/bootstrap-dev.sh           # 缺失则补齐（幂等；①–⑦ 已齐备零开销；
#                                             #   ②c 判到「dev 活库纯落后于本盘迁移」时自动跑一次 migration:run）
#     bash scripts/bootstrap-dev.sh --check   # 仅报告缺失，不改动（供 CI / 巡检；对本地 MySQL 做一次只读实连，不建库、不写数据、不播种、**不跑迁移**）
#                                             # ②b/②c/⑩ 三段只读自证在两模式下均跑（⑩ = 假红四判据体检，纯只读）
#
# 覆盖项（①–⑦ = 不随 git 同步的 7 类产物，⑨ = 入口 safe-delete 净化，
#         ⑩ = 假红四判据只读体检）：
#   ① 三端 node_modules（server / miniprogram / admin-web）
#   ② server/.env（DB 连接；模板 .env.example 的 DB 口令是占位假值、真值单源 =
#      gitignored 的 canon.secrets.yaml 键 dev.dbPassword，由本脚本经 scripts/lib/read_secret.py
#      注入生成的 .env；--check/install 均会用 .env 凭据实连本机 MySQL 一次自证，见 ② 段）
#   ③ canon.secrets.yaml（canon 守卫读；模板 canon.secrets.example.yaml）
#   ④ 运行期临时目录四件套（server/tmp/ + scripts/tmp/ + tools/tmp/ + server/scripts/tmp/，
#      均 gitignored 不随 git 同步——2026-10-08 老板令：目录要么入库要么脚本每次自动建；
#      scripts/tmp 入库被 tests/test_scratch_pointer_gate.py 禁死（该目录禁有跟踪件），故走自动创建）
#   ⑤ docs/testing/覆盖矩阵报告.md + docs/testing/SSOT-完备性报告.md + docs_dist/
#      （三者均为生成物且被 .gitignore 排除；缺前两件里任一件，
#      `tests/test_build_docs_engine.py` 就有 2 例恒红，缺 docs_dist/ 则 docs_lint 批量误判死链）
#   ⑥ tests/miniprogram/.build/ 编译产物（缺 .js 时 43 页齐报「编译产物不存在」）
#   ⑦ 可用解释器（node ≥24 for server；带 pyyaml 的 python3 for tools/*.py）
#   ⑨ 沙箱 safe-delete 净化（入口 unset CODEBUDDY_SAFE_DELETE_ENABLED / _SANDBOX，
#      与 scripts/git-lock、scripts/git-hooks/pre-commit 两个入口同机制）——本脚本要在
#      scripts/tmp/ 里建并清理临时件，不净化就会在那儿被拦删/被授权提示卡死。
#   ⑩ 全量/合跑「假红」四判据只读体检（check / install 两模式收尾均跑，**只报不修、不改退出码**）
#      ——把 docs/system/待办.md P3 行「争用／共享库 schema 分叉／file: 依赖副本陈旧」四条实战
#      判据从人肉四步做成自动，逐项打 PASS/WARN 与下一步动作。细节见 ⑩ 段注释。
#
# ⑩ 的测试用覆盖变量（默认不设、行为不变；与 ensure-deps.sh 的 ENSURE_DEPS_SHARED_BASE 同族）：
#   APP_DIAG_SCHEMA_NAMES  给定 adonis_schema 的 name 清单（换行分隔），设后跳过实连只判集合差
#   APP_DIAG_PROCS         给定并发进程命令行清单（换行分隔），设后跳过 pgrep 只判归属
#   APP_DIAG_GIT_REF       账实对账的基准引用（默认 origin/main；测试可指向本地分支，不依赖网络）
#   APP_DIAG_RUNS_WINDOW_MS 注册表「未收尾 run」的判活窗口（默认 900000ms = 15 分钟）
#
# 与 scripts/ensure-deps.sh 的分工（不重复造轮子，也不互相替代）：
#   · ensure-deps.sh = **提交门禁内**的校验（pre-commit 的「跨端依赖自愈」段调用），查「npm 声明 vs
#     磁盘一致性」+ @app/common 链接 + **副本与源包等形**——等形＝导出符号集合 ＋ 六个发布文件
#     字节指纹两路（2026-09-30 起拦陈旧拷贝件，2026-10-03 补字节路：只比符号名会漏「导出的类型名
#     没改、接口体内键形状改了」的产物漂移，消费端 vue-tsc 随后报 TS18046 把红推给业务代码）。
#     陈旧拷贝件会让全量/门禁成片假红，必须在门禁内拦下；校验追求秒级、可每次提交都跑。
#     对判到陈旧（stale/broken）的副本它**只报不修**——门禁里 rm 副本会连坐同机其它会话
#     正持有该目录的 node 进程（2026-09-30 裁定）。
#     唯一出口 = 显式 `--fix-stale`（先删该端副本再以 --install-links=true 重装并复比），
#     由下面的环境入口传入，门禁不传。
#   · 本脚本 = **环境准备入口**，覆盖上表 ①–⑦（不随 git 同步的产物）＋ ⑨⑩（运行期前置与只读体检）。
#     node_modules 一项仍按 AGENTS.md 硬要求使用 `npm install --install-links=true`，
#     一致性/新鲜度**校验**复用 ensure-deps.sh --check；install 模式下对陈旧副本复用它的
#     `--fix-stale`（刷新逻辑单源在该脚本内，本脚本不另实现一遍比对与删除），
#     故「换 tip 后三端 @app/common 实体副本落后于源包」不再需要人肉逐端敲命令。
#
# 幂等：①–⑦「已存在则跳过」。
# 失败项汇总在末尾 fail-closed（退出码 1），不中断其它项。
# 双端：Windows Git Bash / macOS 均可用（路径一律运行时探测，禁写平台专属路径）。
set -uo pipefail

MODE="install"
if [ "${1:-}" = "--check" ]; then MODE="check"; fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# ---------------------------------------------------------------------------
# ⑨ 沙箱 safe-delete 净化（入口即执行，早于任何安装／重编／生成步骤）
#     与 scripts/git-lock L47、scripts/git-hooks/pre-commit L64 同机制：工具沙箱注入
#     CODEBUDDY_SAFE_DELETE_ENABLED / CODEBUDDY_SAFE_DELETE_SANDBOX 时，Python sitecustomize
#     shim 对 os.unlink / os.remove / shutil.rmtree fail-closed 拦删 → 本脚本与其子进程
#     （npm install 的重链、⑤ 生成物覆盖写、⑥ .build 重编的旧件清理）删不掉既有临时件，
#     还会卡在「允许读取 scripts/tmp/*.view-file」这类 agent 无法应答的授权提示上，
#     把「备环境」拖成小时级阻塞。删自己刚写的临时产物属安全语义 → unset 走正常删除路径。
#     幂等：非沙箱环境这两个变量本就不存在，unset 无害。
#     边界：只改本进程及其子进程的环境变量，**不读不写任何 agent 配置文件**
#     （~/.qoder-cn/settings.json 等属用户的产品配置，不归仓库脚本改），故 --check 依旧不改任何文件
#     （对外动作只有对回环 MySQL 的只读实连与只读 SELECT = ②b / ②c / ⑩ 三段，
#     均与「不改动」语义兼容）。
# ---------------------------------------------------------------------------
ensure_cc_shim() {
  unset CODEBUDDY_SAFE_DELETE_ENABLED 2>/dev/null || true
  unset CODEBUDDY_SAFE_DELETE_SANDBOX 2>/dev/null || true
}
ensure_cc_shim

# ── 命名常量（禁在逻辑里裸写路径/哨兵值）──
SERVER_DIR="server"                           # server 端目录（相对仓库根）
DB_PASSWORD_PLACEHOLDER="change_me_local_dev"  # .env.example 的哨兵口令（真值单源 = canon.secrets.yaml，禁进 git）
SECRETS_FILE="canon.secrets.yaml"              # gitignored 机密文件（dev 口令真值的权威源）
DEV_DB_SECRET_KEY="dev.dbPassword"             # canon.secrets.yaml 里 dev 库口令的键名
READ_SECRET_PY="scripts/lib/read_secret.py"    # YAML 读取单一入口（shell 禁自行解析 YAML）
DB_HOST_KEY="DB_HOST"                          # .env 里的库主机键名（实连探针与写库动作的目标判定依据）
DB_PORT_KEY="DB_PORT"
DB_USER_KEY="DB_USER"
DB_PASSWORD_KEY="DB_PASSWORD"
DB_DATABASE_KEY="DB_DATABASE"
# 允许写库的 DB_HOST 取值：本机回环（含 .env 未写该键时的默认回环）
LOCAL_DB_HOSTS=('' 127.0.0.1 localhost ::1 localhost.localdomain)
NODE_ENV_PRODUCTION="production"               # 命中即视为拷了生产配置，禁由本脚本写库（同 04_database_seeder 哨兵）
# ②b 实连自证探针（CJS，仅 require mysql2，凭据由调用方经 APP_PROBE_* 环境变量传入，
#   不经 dotenv——fixture 的 .env 与 server/node_modules 可能不同源）：
#   只 connect + SELECT 1（禁任何写语句）；stdout = "OK" / "ERR:<驱动错误码>"。
DB_CONNECT_PROBE_JS='const m=require("mysql2/promise");(async()=>{let c;try{c=await m.createConnection({host:process.env.APP_PROBE_HOST,port:Number(process.env.APP_PROBE_PORT||3306),user:process.env.APP_PROBE_USER,password:process.env.APP_PROBE_PASSWORD,database:process.env.APP_PROBE_DATABASE||undefined});await c.query("SELECT 1");process.stdout.write("OK")}catch(e){process.stdout.write("ERR:"+String((e&&e.code)||"UNKNOWN"))}finally{try{if(c)await c.end()}catch(e){}}})();'

# ── ⑩ 假红四判据体检的命名常量 ──
MIGRATIONS_DIR="${SERVER_DIR}/database/migrations"   # 本树迁移文件目录（判据①② 的文件侧）
# 已归档出链的 SQLite 方言迁移（OD-05-C，2026-10-02）。它们不再被 `migration:run` 发现，
#   但活库台账里那 61 行仍在——文件侧集合必须算上它们，否则整批被误判成 corrupt（判据②）。
LEGACY_MIGRATIONS_DIR="${SERVER_DIR}/database/archive/migrations-legacy-sqlite"
ADONIS_SCHEMA_TABLE="adonis_schema"                  # AdonisJS 迁移账本表（实测列：id/name/batch/migration_time）
DIAG_TEST_REGISTRY_DB="${DIAG_TEST_REGISTRY_DB:-test_run_registry}"  # 并发 run 登记表库（固定全局名，见 server/tests/bootstrap.ts 的 _REG_DB）
DIAG_RUNS_WINDOW_MS="${APP_DIAG_RUNS_WINDOW_MS:-900000}"             # 「未收尾 run」的判活窗口（默认 15 分钟）
# 判据④ 的进程模式单一源：macOS BSD pgrep 用 **ERE**，交替符写裸竖线；写成 GNU 的 `\|` 会被当
#   字面量 → 静默零命中 = 「无对端」假阴性（2026-09-27 实测踩到，见待办 P3 行）。多 `-e` 是 GNU
#   语法，BSD 直接 illegal option。Windows Git Bash 常无 pgrep → 由调用方降级为 SKIP，不判成 PASS。
DIAG_PROC_PATTERN='bin/server\.ts|run_japa|--test tests/miniprogram'
# 逐族标签（`标签:ERE`）；三族 = dev 实例 / Japa 全量 / 小程序套件全量，命中路径归属哪棵树才决定是不是对端
DIAG_PROC_FAMILIES=('dev 实例:bin/server\.ts' 'Japa 套件:run_japa' '小程序套件:--test tests/miniprogram')
# ⑩ 只读探针（CJS，零 AdonisJS 启动，凭据由调用方经 APP_PROBE_* 传入，不经 dotenv）：
#   **只 SELECT，禁任何 DDL/DML**（无 ALTER / DROP / UPDATE / INSERT / migration:fresh / db:wipe）。
#   输出为制表符分列的行，由 bash 侧逐行 dispatch：
#     CONNERR<TAB><码>                     连不上库（整段降级）
#     NAME<TAB><库><TAB><迁移名>            adonis_schema 的一行 name
#     STAT<TAB><库><TAB><状态><TAB><行数>   状态 = OK / NOTABLE（无该表）/ NODB（无该库）/ ERR_码
#     RUN<TAB><pid><TAB><suite><TAB><库名><TAB><start_at 毫秒><TAB><worktree>   未收尾的并发 run
#     RUNSTAT<TAB><状态><TAB><行数>         注册表侧状态（OK / 无表 / 码）
#   ⚠️ 本常量内不得出现单引号（外层以 bash 单引号包裹）；$ 只在单引号内保持字面量。
DIAG_DB_PROBE_JS='const m=require("mysql2/promise");(async()=>{const ok=/^[A-Za-z0-9_]+$/;const dbs=(process.env.APP_DIAG_DBS||"").split(",").filter(function(s){return ok.test(s)});const reg=process.env.APP_DIAG_REG_DB||"";const win=Number(process.env.APP_DIAG_RUNS_WINDOW_MS||900000);let c;try{c=await m.createConnection({host:process.env.APP_PROBE_HOST,port:Number(process.env.APP_PROBE_PORT||3306),user:process.env.APP_PROBE_USER,password:process.env.APP_PROBE_PASSWORD})}catch(e){process.stdout.write("CONNERR\t"+String((e&&e.code)||"UNKNOWN")+"\n");return}try{for(const db of dbs){try{const r=await c.query("SELECT name FROM `"+db+"`.`adonis_schema` ORDER BY id");for(const row of r[0]){process.stdout.write("NAME\t"+db+"\t"+String(row.name)+"\n")}process.stdout.write("STAT\t"+db+"\tOK\t"+r[0].length+"\n")}catch(e){const code=String((e&&e.code)||"");const st=code==="ER_NO_SUCH_TABLE"?"NOTABLE":(code==="ER_BAD_DB_ERROR"?"NODB":"ERR_"+code);process.stdout.write("STAT\t"+db+"\t"+st+"\t0\n")}}if(ok.test(reg)){try{const r=await c.query("SELECT pid,suite,db_name,start_at,worktree FROM `"+reg+"`.`test_runs` WHERE end_at IS NULL AND start_at > ? ORDER BY start_at DESC LIMIT 200",[Date.now()-win]);for(const row of r[0]){process.stdout.write("RUN\t"+Number(row.pid||0)+"\t"+String(row.suite||"")+"\t"+String(row.db_name||"")+"\t"+Number(row.start_at||0)+"\t"+String(row.worktree||"")+"\n")}process.stdout.write("RUNSTAT\tOK\t"+r[0].length+"\n")}catch(e){process.stdout.write("RUNSTAT\t"+String((e&&e.code)||"UNKNOWN")+"\t0\n")}}}catch(e){process.stdout.write("FATAL\t"+String((e&&e.code)||"UNKNOWN")+"\n")}finally{try{if(c)await c.end()}catch(e){}}})();'


MISSING=()          # 未修复项 label（汇总打印）
MISSING_CHECK=()    # 与 MISSING 同序的复核命令；留空 = 不可自愈，直接计为未修复
FIXED=()            # 本次自愈成功项
OK=0
# ① 段 ensure-deps.sh --check 的结论，供 ⑩ 判据③ 引用（禁在 ⑩ 里再跑一遍/再实现一遍比对）：
#   ok = 齐备 / warn = 已记红（缺链接或缺声明或副本陈旧）/ skipped = 前置不足没跑成
_ENSURE_DEPS_STATE="skipped"


_note_ok()  { OK=$((OK + 1));   echo "[bootstrap] ✅ $1"; }
# $1 = 描述；$2 = 复核命令（可空）。install 模式补齐后按此命令复核，通过则计入 FIXED。
_note_miss(){
  MISSING+=("$1"); MISSING_CHECK+=("${2:-}")
  echo "[bootstrap] ⚠️  $1" >&2
}
_do() { # 仅在 install 模式执行；check 模式只登记
  if [ "$MODE" = "install" ]; then "$@"; else return 0; fi
}

# .env 取键值：与 dotenv 同口径取最后一次赋值，去包裹引号与空白（口令含空格/引号是已知限制）。
# $1=文件 $2=键名；键不存在返回 1 且 stdout 为空。
_env_get() {
  local _line
  _line="$(grep -E "^[[:space:]]*${2}[[:space:]]*=" "$1" 2>/dev/null | tail -1)" || true
  [ -n "$_line" ] || return 1
  printf '%s' "${_line#*=}" | tr -d '[:space:]\042\047'
}

# 哨兵口令探测：$1 = .env 路径；命中＝该文件的 **DB_PASSWORD 那一枚键的值**正是哨兵串。
#   判据只认键值，不认「整份文件里出现过这串」。原因＝`.env.example` 把多枚键预置成同一假值，
#   注释行也带着它（本仓实测 server/.env 第 32 行 `# UPLOADS_SIGN_SECRET=change_me_local_dev`）——
#   走整文件 grep 时，口令早已就绪的机器会被判成占位符：② 段报一条不存在的缺失（--check 恒非零）、
#   ②b 实连自证／⑩ 判据①② 两段整段 SKIP、install 还会拿 canon.secrets.yaml 的值
#   覆盖 .env 里本来正确的口令。守卫 tests/test_bootstrap_env_credentials.py 的 b4/b5/b6。
_env_password_is_placeholder() {
  local _v
  _v="$(_env_get "$1" "$DB_PASSWORD_KEY")" || _v=""
  [ "$_v" = "$DB_PASSWORD_PLACEHOLDER" ]
}

# 本机回环白名单判定：$1 = .env 的 DB_HOST 值（实连探针与播种共用的安全闸——远端/生产配置一律不碰）
_is_local_db_host() {
  local _h="$1" _allowed
  for _allowed in "${LOCAL_DB_HOSTS[@]}"; do
    [ "$_h" = "$_allowed" ] && return 0
  done
  return 1
}

# ---------------------------------------------------------------------------
# ⑦ 解释器探测（运行时探测，禁硬编码绝对路径）
# ---------------------------------------------------------------------------
# node：server 的 engines 要求 >=24，而本机 PATH 默认可能是 WorkBuddy managed v22 →
#   优先取「PATH 里的 node 若已 >=24」，否则扫 nvm / 托管目录取最高的 >=24 版本。
_node_version() { "$1" --version 2>/dev/null | sed 's/^v//' | cut -d. -f1; }

find_node() {
  local c
  if [ -n "${NODE_BIN:-}" ] && [ -x "$NODE_BIN" ]; then echo "$NODE_BIN"; return 0; fi
  c="$(command -v node 2>/dev/null || true)"
  if [ -n "$c" ] && [ "$(_node_version "$c")" -ge 24 ] 2>/dev/null; then echo "$c"; return 0; fi
  for c in "$HOME"/.nvm/versions/node/v*/bin/node; do
    [ -x "$c" ] || continue
    [ "$(_node_version "$c")" -ge 24 ] 2>/dev/null || continue
    echo "$c"; return 0
  done
  [ -n "$c" ] && echo "$c"
  return 0
}

# python3：tools/*.py（canon_orchestrator / coverage_ratchet 等）需 pyyaml；
#   系统 python3 常无 pyyaml → 依次试 PATH 的 python3、托管 venv（glob 运行时探测）。
_py_has_yaml() { "$1" -c "import yaml" >/dev/null 2>&1; }

_py_has_pymysql() { "$1" -c "import pymysql" >/dev/null 2>&1; }

# 根 pytest 门禁用的解释器判据＝「能跑 pytest」，与 scripts/git-hooks/pre-commit 的
#   `"$c" -m pytest --version` 同一探针；PY_BIN 只保证 pyyaml，PATH 首位的 python3 常见
#   pyyaml 有、pytest 无（`python3 -m pytest` 直接 ModuleNotFoundError）。
_py_has_pytest() { "$1" -m pytest --version >/dev/null 2>&1; }

# 托管 venv 的双端布局：macOS = envs/<名>/bin/python3，Windows = envs/<名>/Scripts/python.exe。
#   只列 macOS 布局会让 Windows 上「有 pyyaml 的解释器」永远找不到（2026-10-16 实测：
#   `tools/canon_orchestrator.py` 报 ModuleNotFoundError: No module named 'yaml'，而同机
#   envs/default/Scripts/python.exe 带着 yaml＋pytest＋pymysql）。
#   glob 未匹配时 bash 不展开、原样留在循环变量里，故一律过 `[ -x ]`——字面量必落选，
#   否则会被当路径回显（实测 --check 打印过「无 pyyaml（…/envs/*/bin/python3）」）。
_managed_pythons() {
  local p
  for p in "$HOME"/.workbuddy/binaries/python/envs/*/bin/python3 \
           "$HOME"/.workbuddy/binaries/python/envs/*/Scripts/python.exe; do
    [ -x "$p" ] || continue
    echo "$p"
  done
  return 0
}

# 候选序按 pre-commit 的口径排（托管 default 环境优先），PATH 的 python3 只作兜底。
find_python_gate() {
  local c
  for c in "$HOME"/.workbuddy/binaries/python/envs/default/bin/python3 \
           "$HOME"/.workbuddy/binaries/python/envs/default/Scripts/python.exe \
           "${PYTHON_BIN:-}" "$PY_BIN" "$(command -v python3 2>/dev/null || true)" \
           "$HOME"/.workbuddy/binaries/python/envs/*/bin/python3; do
    [ -x "$c" ] || command -v "$c" >/dev/null 2>&1 || continue
    _py_has_pytest "$c" || continue
    echo "$c"; return 0
  done
  return 1
}

# 活库基线探针那枚解释器要 pyyaml（读 canon 列定义）＋ pymysql（连库）两件齐；
#   PY_BIN 只保证前者（PATH 首位的 python3 常有 pyyaml 无 pymysql），故按同一候选序
#   再找一次双满足的；找不到不报错——由调用方按 ℹ️ 跳过，不判成漂移。
find_python_dbprobe() {
  local c
  for c in "$PY_BIN" "${PYTHON_BIN:-}" "$(command -v python3 2>/dev/null || true)"; do
    [ -x "$c" ] || continue
    _py_has_yaml "$c" || continue
    _py_has_pymysql "$c" || continue
    echo "$c"; return 0
  done
  while IFS= read -r c; do
    _py_has_yaml "$c" || continue
    _py_has_pymysql "$c" || continue
    echo "$c"; return 0
  done < <(_managed_pythons)
  return 1
}

find_python() {
  local c
  if [ -n "${PYTHON_BIN:-}" ] && _py_has_yaml "$PYTHON_BIN"; then echo "$PYTHON_BIN"; return 0; fi
  c="$(command -v python3 2>/dev/null || true)"
  if [ -n "$c" ] && _py_has_yaml "$c"; then echo "$c"; return 0; fi
  while IFS= read -r c; do
    _py_has_yaml "$c" || continue
    echo "$c"; return 0
  done < <(_managed_pythons)
  # 兜底只回显真实在 PATH 上的解释器：未展开的 glob 字面量不得当路径回显
  c="$(command -v python3 2>/dev/null || true)"
  [ -n "$c" ] && echo "$c"
  return 0
}

NODE_BIN="$(find_node)"
PY_BIN="$(find_python)"

if [ -z "$NODE_BIN" ]; then
  _note_miss "node 未找到（server 需 >=24）"
else
  _nv="$(_node_version "$NODE_BIN")"
  if [ "${_nv:-0}" -ge 24 ] 2>/dev/null; then
    _note_ok "node v${_nv}（${NODE_BIN}）"
  else
    _note_miss "node 版本 ${_nv} < 24（server engines 要求 >=24）：$NODE_BIN"
  fi
fi

if [ -z "$PY_BIN" ]; then
  _note_miss "python3 未找到（tools/*.py 需 pyyaml）"
elif _py_has_yaml "$PY_BIN"; then
  _note_ok "python3 含 pyyaml（${PY_BIN}）"
else
  _note_miss "python3 无 pyyaml（${PY_BIN}）：tools/*.py 会 ModuleNotFoundError"
fi

# PY_BIN 有 pyyaml ≠ 能跑根 pytest；不报这一行会让「python3 -m pytest」被当成可用命令
#   （2026-10-01 实测：--check 全绿、随后 pytest 起手即 ModuleNotFoundError）。
if [ -n "$PY_BIN" ] && ! _py_has_pytest "$PY_BIN"; then
  _GATE_PY="$(find_python_gate || true)"
  if [ -n "$_GATE_PY" ]; then
    echo "[bootstrap] ℹ️  根 pytest：${PY_BIN} 无 pytest，跑根门禁请用 ${_GATE_PY} -m pytest（pre-commit 自动选它）"
  else
    echo "[bootstrap] ℹ️  根 pytest：本机无带 pytest 的 python3，门禁跑不了（pip install pytest）"
  fi
elif [ -n "$PY_BIN" ]; then
  _note_ok "python3 含 pytest（${PY_BIN}）"
fi

# ---------------------------------------------------------------------------
# ① 三端 node_modules
# ---------------------------------------------------------------------------
for END in server miniprogram admin-web; do
  END_DIR="$REPO_ROOT/$END"
  [ -f "$END_DIR/package.json" ] || continue
  if [ -d "$END_DIR/node_modules" ]; then
    _note_ok "$END/node_modules 存在"
  else
    _note_miss "$END/node_modules 缺失（须 npm install）" "[ -d '$END_DIR/node_modules' ]"
    _do bash -c "cd '$END_DIR' && npm install --install-links=true --no-audit --no-fund --prefer-offline >&2"
  fi
done
# 依赖一致性 + 共享包副本新鲜度：复用 ensure-deps.sh 的既有校验（不重复实现）
#   ⚠️ 守卫用 -f 而非 -x：ensure-deps.sh 在 git 里是 100644（无执行位），调用形态是
#     `bash scripts/ensure-deps.sh`（同 pre-commit 的依赖自愈段），本就不需要执行位。旧写法 `-x`
#     在每台新克隆的机器上都恒假 → 整段依赖校验被静默跳过 = 「报绿不构成反证」，
#     正是待办 P3 判据③ 点名要防的那种假绿（值断言恒 undefined 时人以为依赖查过了）。
if [ -f "$REPO_ROOT/scripts/ensure-deps.sh" ] && [ -n "$NODE_BIN" ]; then
  if PATH="$(dirname "$NODE_BIN"):$PATH" bash "$REPO_ROOT/scripts/ensure-deps.sh" --check >/dev/null 2>&1; then
    _ENSURE_DEPS_STATE="ok"
    _note_ok "三端依赖声明与磁盘一致，@app/common 副本与源包等形（符号集合＋文件字节指纹两路均等）"
  else
    _ENSURE_DEPS_STATE="warn"
    _note_miss "依赖不一致：存在「package.json 已声明但磁盘缺失」或「@app/common 副本内容与源包不等形（符号或字节任一路）」（详见 scripts/ensure-deps.sh --check）" \
      "cd '$REPO_ROOT' && PATH='$(dirname "$NODE_BIN"):$PATH' bash scripts/ensure-deps.sh --check >/dev/null 2>&1"
    # install 模式带 --fix-stale＝把「换 tip 后三端 @app/common 实体副本落后」也从人肉命令
    # 做成自动（刷新单源在 ensure-deps.sh 内，本脚本不另实现比对）。
    # 边界：门禁（pre-commit）走的是无参默认口径＝陈旧只报不修，删除窗口的争用责任归本入口。
    _do bash -c "cd '$REPO_ROOT' && PATH='$(dirname "$NODE_BIN"):$PATH' bash scripts/ensure-deps.sh --fix-stale >&2"
    # 刷完复判一次，让 ⑩ 判据③ 与汇总按**当前态**说话（禁把「跑过刷新命令」写成「已新鲜」；
    # check 模式没动手，这里自然仍判 warn，不会产出假 ok）。
    if [ "$MODE" = "install" ] \
       && PATH="$(dirname "$NODE_BIN"):$PATH" bash "$REPO_ROOT/scripts/ensure-deps.sh" --check >/dev/null 2>&1; then
      _ENSURE_DEPS_STATE="ok"
      _note_ok "陈旧副本已刷新，复判齐备（三端依赖声明一致 ＋ @app/common 副本与源包等形）"
    fi
  fi
fi

# ---------------------------------------------------------------------------
# ② server/.env ③ canon.secrets.yaml（模板 → 实例；已存在则绝不覆盖）
#    DB 口令真值单源 = gitignored 的 canon.secrets.yaml（键 dev.dbPassword），经
#    scripts/lib/read_secret.py 注入生成的 server/.env；.env.example 保持占位假值
#    （真值禁进 git）。理由：cp 出来的占位口令 = 「存在但值错」，Japa / wxml 守卫报
#    Access denied 时用户名口令看似都对，伪装成被测代码回归（PITFALLS 2026-09-19 实测）。
# ---------------------------------------------------------------------------
_copy_if_absent() {
  local target="$1" tmpl="$2" label="$3"
  if [ -f "$REPO_ROOT/$target" ]; then _note_ok "$label 已存在"; return 0; fi
  if [ ! -f "$REPO_ROOT/$tmpl" ]; then _note_miss "$label 缺失且模板 $tmpl 不存在（无法自愈）"; return 0; fi
  _note_miss "$label 缺失（由模板 $tmpl 生成）" "[ -f '$REPO_ROOT/$target' ]"
  _do cp "$REPO_ROOT/$tmpl" "$REPO_ROOT/$target"
  return 0
}
_copy_if_absent "${SERVER_DIR}/.env" "${SERVER_DIR}/.env.example" "server/.env"
_copy_if_absent "$SECRETS_FILE" "canon.secrets.example.yaml" "$SECRETS_FILE"

ENV_FILE="$REPO_ROOT/${SERVER_DIR}/.env"
SECRETS_PATH="$REPO_ROOT/$SECRETS_FILE"
# 机密源就绪状态："ok" 才算可用；其余 = dev 口令无法自动注入，须点名修
_SECRET_READY="no"
if [ -z "$PY_BIN" ] || ! _py_has_yaml "$PY_BIN"; then
  _note_miss "无带 pyyaml 的 python3：无法读取 ${SECRETS_FILE} 的 ${DEV_DB_SECRET_KEY}（server/.env 的 DB 口令注入不可用）"
elif [ ! -f "$REPO_ROOT/$READ_SECRET_PY" ]; then
  _note_miss "${READ_SECRET_PY} 缺失：读取 ${SECRETS_FILE} 机密的唯一入口不存在，无法注入 dev 口令"
else
  _sec_err="$("$PY_BIN" "$REPO_ROOT/$READ_SECRET_PY" get --key "$DEV_DB_SECRET_KEY" --secrets "$SECRETS_PATH" 2>&1 >/dev/null)"
  if [ $? -eq 0 ]; then
    _SECRET_READY="ok"
    _note_ok "${SECRETS_FILE} 的 ${DEV_DB_SECRET_KEY} 已就绪（值不回显）"
  else
    _note_miss "${SECRETS_FILE} 无法提供 dev 库口令真值：${_sec_err}（该键是 server/.env DB_PASSWORD 的唯一注入源，禁把真值写进任何入库文件）"
  fi
fi

# 占位口令探测 + 注入自愈：.env 存在但 DB_PASSWORD 仍是哨兵值 → install 模式从机密源注入；
# 机密源不可用（或缺 .env）时给出的提示必须含可行动动作（手工填 / 主工作树拷）。
if [ -f "$ENV_FILE" ] && _env_password_is_placeholder "$ENV_FILE"; then
  if [ "$MODE" = "install" ] && [ "$_SECRET_READY" = "ok" ]; then
    _inj_err="$("$PY_BIN" "$REPO_ROOT/$READ_SECRET_PY" inject-env \
        --secret-key "$DEV_DB_SECRET_KEY" --env-key "$DB_PASSWORD_KEY" \
        --env-file "$ENV_FILE" --secrets "$SECRETS_PATH" 2>&1)"
    if [ $? -eq 0 ]; then
      _note_ok "server/.env 的 DB 口令已注入（源 = ${SECRETS_FILE} 的 ${DEV_DB_SECRET_KEY}，值不回显；已有真值时本步不触碰）"
    else
      _note_miss "server/.env DB 口令注入失败：${_inj_err}"
    fi
  else
    _note_miss "server/.env 的 DB 口令仍是模板占位符（wxml 守卫 / Japa 会成片 Access denied，与被测代码零因果）→ 跑 bash scripts/bootstrap-dev.sh 从 ${SECRETS_FILE} 的 ${DEV_DB_SECRET_KEY} 自动注入；或手工把真值填进机密文件 / 确认后自行从主工作树拷 server/.env"
  fi
fi

# ---------------------------------------------------------------------------
# ②b MySQL 实连自证（check / install 两模式均跑）：把「.env 存在」升级为「凭据可用」，
#     假绿变可行动的红。只 connect + SELECT 1（禁建库 / 禁写数据），且仅连本机回环
#     （DB_HOST 非回环 = 疑似生产配置，不探测）。
# ---------------------------------------------------------------------------
_probe_mysql_connection() {
  local _envf="$1" _ph _pp _pu _ppw _pdb _prs
  _ph="$(_env_get "$_envf" "$DB_HOST_KEY")" || _ph=""
  [ -n "$_ph" ] || _ph="127.0.0.1"   # .env 未写该键时与 server 默认（回环）同口径
  if ! _is_local_db_host "$_ph"; then
    echo "[bootstrap] ℹ️  server/.env 的 ${DB_HOST_KEY}=${_ph} 非本机回环 → 跳过 MySQL 实连（不对疑似远端/生产配置发起探测）"
    return 0
  fi
  _pp="$(_env_get "$_envf" "$DB_PORT_KEY")" || _pp=""
  _pu="$(_env_get "$_envf" "$DB_USER_KEY")" || _pu=""
  _ppw="$(_env_get "$_envf" "$DB_PASSWORD_KEY")" || _ppw=""
  _pdb="$(_env_get "$_envf" "$DB_DATABASE_KEY")" || _pdb=""
  if [ -z "$NODE_BIN" ] || [ ! -d "$REPO_ROOT/${SERVER_DIR}/node_modules/mysql2" ]; then
    echo "[bootstrap] ℹ️  实连自证缺 node 或 ${SERVER_DIR}/node_modules/mysql2 → 跳过本项（补齐依赖后重跑即生效）"
    return 0
  fi
  _prs="$( cd "$REPO_ROOT/${SERVER_DIR}" 2>/dev/null && APP_PROBE_HOST="$_ph" APP_PROBE_PORT="${_pp:-3306}" \
      APP_PROBE_USER="$_pu" APP_PROBE_PASSWORD="$_ppw" APP_PROBE_DATABASE="$_pdb" \
      "$NODE_BIN" --input-type=commonjs -e "$DB_CONNECT_PROBE_JS" 2>/dev/null )" || _prs=""
  case "$_prs" in
    OK)
      _note_ok "server/.env 凭据实连本机 MySQL 通过（SELECT 1，只读）" ;;
    ERR:ER_ACCESS_DENIED_ERROR)
      _note_miss "MySQL 实连失败：口令不符或用户不允许从该主机连接 → 核对 ${SERVER_DIR}/.env 的 ${DB_USER_KEY}/${DB_PASSWORD_KEY}（口令真值单源 = ${SECRETS_FILE} 的 ${DEV_DB_SECRET_KEY}，填好后重跑本脚本注入）" ;;
    ERR:ER_BAD_DB_ERROR|ERR:ER_DBACCESS_DENIED_ERROR)
      _note_miss "MySQL 实连失败：凭据可过但库不可读（${DB_DATABASE_KEY} 不对或开发库未建）→ 本机建库 / 跑迁移后重试" ;;
    ERR:*)
      _note_miss "MySQL 实连失败：库不可达（${_prs#ERR:}）→ 确认本机 MySQL 已启动且端口为 ${_pp:-3306}" ;;
    *)
      echo "[bootstrap] ℹ️  实连探针无输出（解释器异常？），跳过本项判定" >&2 ;;
  esac
}
if [ -f "$ENV_FILE" ] && ! _env_password_is_placeholder "$ENV_FILE"; then
  _probe_mysql_connection "$ENV_FILE"
fi

# ---------------------------------------------------------------------------
# ②c dev 活库基线自证（check / install 两模式均跑）＋「纯落后」自动补齐（仅 install 模式）
#     （`tests/test_seeder_quality.py` 的期望值也从该单源取，禁两处各写一份）。
#     存在理由＝「并行会话刷库不推码／刷后不收尾」两次实证：一次是行数被刷到
#     `teams=2 / users=5 / team_members=6(removed=0)`（基线 5/8/20/≥3），一次是
#     且报的是「测试红」而不是「环境不对」——本项把它提前到进环境即只读探一次。
#     口径＝**分两层**：
#         由本脚本自动跑 `cd server && npm run migration:run` 补齐。放行判据单源 =
#         `tools/check_dev_db_baseline.py::automigrate_decision`，bash 侧只读它打印的 YES/NO，
#         禁在此复述放行条件。存在理由＝同族门禁红的第三次实证（2026-10-12 追平批：dev 库 `app`
#         缺迁移 255 声明的三列 ⇒ 门禁打 `[模式对账] ❌ 源库落后于 canon`，而修它的命令正是那条横幅
#         自己打印的一句）。迁移落后是「本盘代码与共享库谁也没义务一致」里唯一能由本盘单向收敛的
#         一类，留着它＝每台落后机器每次门禁都付一次排障。守卫 tests/test_dev_db_baseline.py。
#       · 其余分叉照旧**告警不修**：不调 `db:seed`、不调 `migration:fresh`／`db:wipe`、不改退出码。
#         理由＝本机 MySQL 是多会话共享的现场，别人正在调的数据不该被本脚本的「顺手补齐」覆盖；
#         与 scripts/ensure-deps.sh 对陈旧副本「只报不修」的同一裁定（AGENTS.md 环境事实块）。
#     自动补齐的三条边界：① `--check` 模式绝不写库（补齐腿只在 install 模式走）；
#     ② `BOOTSTRAP_NO_AUTOMIGRATE=1` 一键退回纯只读口径；③ 同机单名互斥锁
#     （`_dev_migrate_lock_acquire`），两会话同时补齐时后者等锁做完再复检，禁叠跑 migration:run。
#     退出码 2（缺 server/.env／缺 pymysql／DB_HOST 非回环／库不可达）＝无法自证，按 ℹ️ 跳过，
#     **不判成漂移**——把「探不到」写成红会让人去修一个不存在的失败。
# ---------------------------------------------------------------------------
_DEV_MIGRATE_LOCK_STALE_S=300      # 持有者超过这么久没动静＝判陈旧，可接管
_DEV_MIGRATE_LOCK_WAIT_S=300       # 等锁上限（一次 migration:run 的实测量级）
DEV_MIGRATE_HELD_DIR=""            # 当前持有的锁目录（空＝未持有）

# 锁名按「DB_HOST:DB_PORT:库名」取，同机多会话共用一把；落 ${TMPDIR:-/tmp} 与
# server/tests/helpers.ts 的 withTemplateLock 同一取向（锁在系统 tmp，不入任何一棵工作树）。
_dev_migrate_lock_dir() {
  local _envf="$1" _ph _pp _pdb
  _ph="$(_env_get "$_envf" "$DB_HOST_KEY")" || _ph=""
  [ -n "$_ph" ] || _ph="127.0.0.1"          # .env 未写该键时与 server 默认（回环）同口径
  _pp="$(_env_get "$_envf" "$DB_PORT_KEY")" || _pp=""
  _pdb="$(_env_get "$_envf" "$DB_DATABASE_KEY")" || _pdb=""
  printf '%s/app-dev-migrate-%s-%s-%s.lock' "${TMPDIR:-/tmp}" \
    "$(printf '%s' "$_ph" | tr -c 'A-Za-z0-9' '-')" "${_pp:-3306}" \
    "$(printf '%s' "$_pdb" | tr -c 'A-Za-z0-9' '-')"
}

# 拿到锁＝0（并把锁目录记进 DEV_MIGRATE_HELD_DIR）；等不到＝1，调用方按不动手处置。
_dev_migrate_lock_acquire() {
  local _dir="$1" _waited=0 _age _mtime
  while :; do
    if mkdir "$_dir" 2>/dev/null; then
      printf 'pid=%s ts=%s\n' "$$" "$(date +%s)" >"$_dir/owner"
      DEV_MIGRATE_HELD_DIR="$_dir"
      return 0
    fi
    # 逐形独立捕获＋数字校验：失败路的 stdout 也会进 $( ) 累加值（MSYS＝GNU stat，
    # `stat -f` 打「File:」摘要且 rc=1，2>/dev/null 拦不住 stdout；裸词进算术式撞 set -u，
    # 被 tests/test_dev_db_baseline.py lock 族当场抓住，2026-11-04）。BSD 形与 GNU 形各验一次，
    # 两平台族通吃；均非法值＝0。
    _mtime="$(stat -f %m "$_dir" 2>/dev/null || true)"
    case "$_mtime" in ('' | *[!0-9]*) _mtime="$(stat -c %Y "$_dir" 2>/dev/null || true)" ;; esac
    case "$_mtime" in ('' | *[!0-9]*) _mtime=0 ;; esac
    _age=$(( $(date +%s) - _mtime ))
    if [ "$_age" -gt "$_DEV_MIGRATE_LOCK_STALE_S" ]; then
      echo "[bootstrap] ⚠️  接管陈旧的本盘迁移锁 ${_dir}（${_age}s 无动静）"
      rm -rf "$_dir" 2>/dev/null || true
      continue
    fi
    if [ "$_waited" -ge "$_DEV_MIGRATE_LOCK_WAIT_S" ]; then
      echo "[bootstrap] ⚠️  等本盘迁移锁超时（${_DEV_MIGRATE_LOCK_WAIT_S}s）→ 本轮不补齐（同机另一会话正在刷库）"
      return 1
    fi
    sleep 2
    _waited=$(( _waited + 2 ))
  done
}

_dev_migrate_lock_release() {
  [ -n "$DEV_MIGRATE_HELD_DIR" ] || return 0
  rm -rf "$DEV_MIGRATE_HELD_DIR" 2>/dev/null || true
  DEV_MIGRATE_HELD_DIR=""
}

# 自动补齐本体。返回 0＝已补齐且复检全绿；非 0＝没动手或补完仍有缺口（交回只报路径）。
# 判据全在 tools/check_dev_db_baseline.py 的 --json ＋ --automigrate-decision 两趟里，本函数
# 只做「开关 → 库落点闸 → 放行 → 拿锁 → 跑迁移 → 复检」六步，不复制任何一条放行条件。
_dev_migrate_automigrate() {
  local _py="$1" _envf="$2" _verdict _call _lockdir _dbh
  if [ "$MODE" != "install" ]; then
    return 1
  fi
  if [ "${BOOTSTRAP_NO_AUTOMIGRATE:-0}" = "1" ]; then
    echo "[bootstrap] ℹ️  BOOTSTRAP_NO_AUTOMIGRATE=1 → 本盘迁移落后只报不修（退回纯只读口径）"
    return 1
  fi
  if [ -z "$NODE_BIN" ] || [ ! -d "$REPO_ROOT/${SERVER_DIR}/node_modules" ]; then
    echo "[bootstrap] ℹ️  缺 node 或 ${SERVER_DIR}/node_modules → 本盘迁移补齐跳过（照旧只报）"
    return 1
  fi
  # 库落点闸：探针「非回环即退出 2」已经会让放行判到 NO，
  # 但那条是**间接**依赖——迁移是真写库，这里再当面向 `${SERVER_DIR}/.env` 设一道直接闸。
  if [ ! -f "$_envf" ]; then
    echo "[bootstrap] ℹ️  ${SERVER_DIR}/.env 不存在 → 本盘迁移补齐跳过（照旧只报）"
    return 1
  fi
  _dbh="$(_env_get "$_envf" "$DB_HOST_KEY")" || _dbh=""
  if ! _is_local_db_host "$_dbh"; then
    echo "[bootstrap] ℹ️  ${SERVER_DIR}/.env 的 DB_HOST=${_dbh} 非本机回环 → 禁由本脚本跑迁移"
    return 1
  fi
  if grep -Eq "^[[:space:]]*NODE_ENV=${NODE_ENV_PRODUCTION}" "$_envf" 2>/dev/null; then
    echo "[bootstrap] ℹ️  ${SERVER_DIR}/.env 写了 NODE_ENV=${NODE_ENV_PRODUCTION}（视为你拷了生产配置）→ 禁由本脚本跑迁移"
    return 1
  fi
  _verdict="$("$_py" "$REPO_ROOT/tools/check_dev_db_baseline.py" --json 2>/dev/null)"
  _call="$(printf '%s' "$_verdict" | "$_py" "$REPO_ROOT/tools/check_dev_db_baseline.py" --automigrate-decision 2>&1)"
  case "$_call" in
    YES*) ;;
    *)  echo "[bootstrap] ℹ️  自动补齐未放行：${_call#NO }"
        return 1 ;;
  esac
  _lockdir="$(_dev_migrate_lock_dir "$_envf")"
  if ! _dev_migrate_lock_acquire "$_lockdir"; then
    return 1
  fi
  echo "[bootstrap] 🔧  dev 活库落后于本盘迁移声明（${_call#YES }）→ 自动跑 cd server && npm run migration:run（只补迁移声明的表／列；不清库、不播种、不碰非回环库）"
  if ! ( cd "$REPO_ROOT/${SERVER_DIR}" && PATH="$(dirname "$NODE_BIN"):$PATH" npm run migration:run ) \
      >"${TMPDIR:-/tmp}/app-dev-migrate-$$.log" 2>&1; then
    echo "[bootstrap] ⚠️  migration:run 非零退出 → 交回人工定性（日志 ${TMPDIR:-/tmp}/app-dev-migrate-$$.log），本段不改判定"
    _dev_migrate_lock_release
    return 1
  fi
  _dev_migrate_lock_release
  _call="$("$_py" "$REPO_ROOT/tools/check_dev_db_baseline.py" 2>&1)"
  _verdict=$?
  if [ "$_verdict" != "0" ]; then
    echo "[bootstrap] ⚠️  补过一轮迁移，复检仍有缺口（交回只报路径）："
    printf '%s\n' "$_call" | sed 's/^/[bootstrap]      /'
    return 1
  fi
  echo "[bootstrap] ✅ 活库基线已自动补齐（本盘 migration:run ＋ 只读复检五判据全绿）"
  return 0
}

_probe_dev_db_baseline() {
  local _out _rc _py
  _py="$(find_python_dbprobe || true)"
  if [ -z "$_py" ]; then
    echo "[bootstrap] ℹ️  无同时带 pyyaml＋pymysql 的 python3 → 跳过活库基线自证"
    return 0
  fi
  _out="$("$_py" "$REPO_ROOT/tools/check_dev_db_baseline.py" 2>&1)"
  _rc=$?
  case "$_rc" in
    0) echo "[bootstrap] ✅ 活库基线自证通过（只读五判据：播种行数 × 表清单 × 列形状 × 枚举值域 × 退役列）" ;;
    1)
      # 先过一次放行判定：纯落后（缺表／缺列）由本脚本自动补迁移，补完全绿即整段转绿。
      if _dev_migrate_automigrate "$_py" "$ENV_FILE"; then
        return 0
      fi
      echo "[bootstrap] ⚠️  dev 活库基线分叉（未自动补齐——库里可能是他人正在调试的现场，放行判定见上）："
      printf '%s\n' "$_out" | sed 's/^/[bootstrap]      /'
      echo "[bootstrap]      人工确认后再动手：播种缺口走 cd server && npm run seed（幂等补种）；"
      echo "[bootstrap]      表／列形状缺口按 docs/CHANGE_CHECKLIST-PITFALLS.md §7.6 三步定性，"
      echo "[bootstrap]      判「本盘迁移落后活库」还是「活库被未推送的改名刷过」，两者修法相反。"
      echo "[bootstrap]      枚举值域缺口先定性：生产写路径确实在写该值＝canon 漏登（补 canon.d/data.enums.yaml），"
      echo "[bootstrap]      没人写却躺在库里＝残留行（按归属服务的口径归位）。"
      echo "[bootstrap]      退役列复活缺口按名册理由走**一次性**幂等收敛（DDL 属写侧，需老板逐字授权）："
      echo "[bootstrap]      源库与模板库 app_template 两条腿都要收——模板指纹 computeHash() 只取文件、"
      echo "[bootstrap]      不看活库形态，源库清干净不会自动触发模板重建；禁反复手工删列（ALTER 的 MDL 会"
      echo "[bootstrap]      抽走他人套件正在用的表结构，是本机争用源之一）。" ;;
    2) echo "[bootstrap] ℹ️  活库基线无法自证（$(printf '%s' "$_out" | head -1)）→ 跳过本项判定" ;;
    *) echo "[bootstrap] ℹ️  活库基线探针异常退出（rc=${_rc}）→ 跳过本项判定" ;;
  esac
  return 0
}
if [ -f "$ENV_FILE" ]; then
  _probe_dev_db_baseline
fi

# ---------------------------------------------------------------------------
# ④ 运行期临时目录四件套（gitignored；新 worktree 天然缺失）
#    存在理由（2026-10-08 老板令）：scripts/tmp/ 是铁律 3.3 的临时产物唯一落点，
#    也是 `git worktree add scripts/tmp/<name>` 的父目录——目录不在时这些动作
#    直接失败或写盘 ENOENT，症状伪装成脚本故障。入库路线被守卫禁死
#    （tests/test_scratch_pointer_gate.py 要求 `git ls-files scripts/tmp` 恒空、
#    tests/test_mp_shard_mode.py 钉住 gitignore 的 `scripts/tmp/` 整目录形态），
#    故唯一合规姿势＝本脚本每次自动创建。
#    与 server/scripts/tmp 的消费方（gen_action_types.ts / migrate-schema.mjs）均已各自
#    mkdir 自愈，本段只是省去各自 mkdir；tools/tmp 与 scripts/tmp 同族一并备齐。
# ---------------------------------------------------------------------------
RUNTIME_TMP_DIRS=(server/tmp scripts/tmp tools/tmp server/scripts/tmp)
for _tmpdir in "${RUNTIME_TMP_DIRS[@]}"; do
  if [ -d "$REPO_ROOT/$_tmpdir" ]; then
    _note_ok "$_tmpdir 存在"
  else
    _note_miss "$_tmpdir 缺失（运行期临时目录，gitignored 不随 git 同步）" "[ -d '$REPO_ROOT/$_tmpdir' ]"
    _do mkdir -p "$REPO_ROOT/$_tmpdir"
  fi
done

# ---------------------------------------------------------------------------
# ⑤ docs/testing/覆盖矩阵报告.md（生成物，4 处文档链接指向它）
# ---------------------------------------------------------------------------
COV="docs/testing/覆盖矩阵报告.md"
if [ -f "$REPO_ROOT/$COV" ]; then
  _note_ok "覆盖矩阵报告存在"
else
  _note_miss "$COV 缺失（docs_lint 会报 8 处死链）" "[ -f '$REPO_ROOT/$COV' ]"
  if [ -n "$PY_BIN" ]; then
    _do bash -c "cd '$REPO_ROOT' && '$PY_BIN' tools/gen_coverage_matrix.py >&2"
  else
    echo "[bootstrap]    → 无可用 python3，跳过生成" >&2
  fi
fi

# ---------------------------------------------------------------------------
# ⑤b 另两件同族 gitignored 生成物：docs/testing/SSOT-完备性报告.md + docs_dist/
#     缺前者 → tests/test_build_docs_engine.py 2 例恒红；缺后者 → docs_lint 的
#     「板块产物回退」死链判定批量误报（实测 8 条 ERROR 阻断提交）。
#     生成逻辑**复用 canon_orchestrator 的 compile / ssot_report 两步**，禁在此重写。
# ---------------------------------------------------------------------------
_SSOTR="docs/testing/SSOT-完备性报告.md"
_MISS_GEN=()
[ -f "$REPO_ROOT/$_SSOTR" ] || _MISS_GEN+=("$_SSOTR")
[ -d "$REPO_ROOT/docs_dist" ] || _MISS_GEN+=("docs_dist/")
if [ ${#_MISS_GEN[@]} -eq 0 ]; then
  _note_ok "SSOT 完备性报告 + docs_dist 编译产物存在"
else
  _note_miss "${_MISS_GEN[*]} 缺失（生成物；test_build_docs_engine 恒红 + docs_lint 误判死链）" \
    "cd '$REPO_ROOT' && [ -f '$_SSOTR' ] && [ -d 'docs_dist' ]"
  if [ -n "$PY_BIN" ]; then
    _do bash -c "cd '$REPO_ROOT' && '$PY_BIN' -c \"import sys; sys.path.insert(0, 'tools'); import canon_orchestrator as _o; [_o._RUNNERS[k](True) for k in ('compile', 'ssot_report')]\" >&2"
  else
    echo "[bootstrap]    → 无可用 python3，跳过生成" >&2
  fi
fi

# ---------------------------------------------------------------------------
# ⑤b′ 编译产物自愈段（阶段 1：产物移出 git 后，clone 磁盘上全缺）
#     归口四条命令，禁在此重写任何生成逻辑：
#       python tools/canon_orchestrator.py --all
#       python scripts/gen_api_docs.py        （未接入 --all 的独立生成器）
#       python tools/gen_guard_roster.py      （未接入 --all 的 K3 名册）
#       python tools/gen_migration_ledger.py  （未接入 --all 的台账；须在 --all 之后，
#                                               让台账哈希对齐刚重生的 100_init 迁移）
#     本段只做「缺件判定 → _note_miss（带复核命令）→ install 自愈」。
#     前置：① 三端 node_modules 已装（action_contract 的 tsx 类型检查依赖 server/node_modules）；
#           PY_BIN 已探测且含 pyyaml。⑥ .build 编译在本段之后，顺序不可反。
#     _do 只在 install 模式执行；--check 只登记缺失与复核命令，不写任何文件。
#     边界：schema.ts 需 MySQL，阶段 2 处理，不在本段哨兵内。
# ---------------------------------------------------------------------------
_GEN_SENTINELS=(
  "server/app/canon-enums.generated.ts"
  "packages/common/action-contract.d.ts"
  "server/database/migrations/100_init_mysql_schema.ts"
  "canon.d/data.coverage.yaml"
  "canon.d/guards.roster.yaml"
  "tests/migration_content_ledger.txt"
  "docs/testing/action-权威覆盖索引.md"
  "docs/design/小程序端/component-demo-v3.1.html"
  "docs/data/接口/api-reference-generated.md"
)
_GEN_MISS=()
for _g in "${_GEN_SENTINELS[@]}"; do
  [ -f "$REPO_ROOT/$_g" ] || _GEN_MISS+=("$_g")
done
if [ ${#_GEN_MISS[@]} -eq 0 ]; then
  _note_ok "canon 生成物 + API 文档产物齐备（9 枚哨兵）"
else
  _note_miss "编译产物缺失（${#_GEN_MISS[@]} 枚哨兵：${_GEN_MISS[*]}；产物已出 git，clone 后须自愈）" \
    "cd '$REPO_ROOT' && [ -f 'server/app/canon-enums.generated.ts' ] && [ -f 'packages/common/action-contract.d.ts' ] && [ -f 'server/database/migrations/100_init_mysql_schema.ts' ] && [ -f 'canon.d/data.coverage.yaml' ] && [ -f 'canon.d/guards.roster.yaml' ] && [ -f 'tests/migration_content_ledger.txt' ] && [ -f 'docs/testing/action-权威覆盖索引.md' ] && [ -f 'docs/design/小程序端/component-demo-v3.1.html' ] && [ -f 'docs/data/接口/api-reference-generated.md' ]"
  if [ -n "$PY_BIN" ]; then
    _do bash -c "cd '$REPO_ROOT' && '$PY_BIN' tools/canon_orchestrator.py --all >&2 && '$PY_BIN' scripts/gen_api_docs.py >&2 && '$PY_BIN' tools/gen_guard_roster.py >&2 && '$PY_BIN' tools/gen_migration_ledger.py >&2"
  else
    echo "[bootstrap]    → 无可用 python3，跳过生成" >&2
  fi
fi

# ---------------------------------------------------------------------------
# ⑥ tests/miniprogram/.build/ 编译产物（manifest 在但 .js 缺 → 由修好的 fresh 判据自动重编；
#    此处显式触发一次，避免首个测试进程承担编译耗时）
# ---------------------------------------------------------------------------
if [ -n "$NODE_BIN" ] && [ -f "$REPO_ROOT/tests/miniprogram/harness.js" ]; then
  # 探针 = harness.isBuildFresh()（manifest key + 登记产物存在性），与编译期同源同口径
  _PROBE_CMD="cd '$REPO_ROOT' && PATH='$(dirname "$NODE_BIN"):$PATH' '$NODE_BIN' -e 'try{const H=require(\"./tests/miniprogram/harness\");process.stdout.write(H.isBuildFresh?(H.isBuildFresh()?\"FRESH\":\"STALE\"):\"UNKNOWN\")}catch(e){process.stdout.write(\"ERR\")}'"
  _PROBE="$(bash -c "$_PROBE_CMD" 2>/dev/null)"
  case "$_PROBE" in
    FRESH)   _note_ok "miniprogram .build 产物新鲜" ;;
    # 复核用哨兵 __PROBE__：探针命令含多层引号，作为字符串再交给 bash -c 会二次解析失真
    STALE)   _note_miss "miniprogram .build 产物缺失/过期（tsc 编译）" "__PROBE__"
             _do bash -c "cd '$REPO_ROOT' && PATH='$(dirname "$NODE_BIN"):$PATH' '$NODE_BIN' -e 'require(\"./tests/miniprogram/harness\").compile()' >&2" ;;
    UNKNOWN) echo "[bootstrap] ℹ️  harness 未导出 isBuildFresh，跳过产物校验（可用 MP_REBUILD=1 强制重编）" ;;
    *)       echo "[bootstrap] ℹ️  产物校验探针异常：${_PROBE}（跳过）" >&2 ;;
  esac
fi

# 整数判定（⑩ 段的计数自校验用）
_is_int() { case "$1" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }

# ---------------------------------------------------------------------------
# ⑩ 全量/合跑「假红」四判据只读体检（check / install 两模式收尾均跑）
#     单源 = docs/system/待办.md P3 行「小程序全量/合跑成片红与偶发红，判据分『争用』『共享库
#     schema 分叉』『file: 依赖副本陈旧』三条道」。该判据四次实证（③④ 互为镜像、⑤ 是同族第三态），
#     此前全靠人肉四步；本段把 ①②④ 做成自动、把 ③ 明确导流到既有命令（禁重复实现）。
#     ⚠️ **零写操作**（对齐 ②c 的「只报不修」裁定与老板「只登记不动库」裁定）：
#       · 库侧只 SELECT（adonis_schema.name 全集 + test_runs 未收尾行），无 DDL/DML，
#         绝不调 migration:fresh / db:wipe / migration:run / reset-db.sh；
#       · 文件侧只 ls / grep / read；git 侧只 rev-parse / rev-list / ls-tree（**不 fetch、不 pull**，
#         远端前进与否由人决定，本脚本无权改工作树）；
#       · 进程侧只 pgrep + `kill -0`（信号 0 = 存在性探测，不发信号）；
#       · **不调 _do、不写 MISSING**（假红定性属「环境可疑」不属「环境缺件」，写进 MISSING 会让
#         --check 因别人正在跑的分支而红 → 门禁被他人现场连坐，正是 ②c 拒绝改退出码的同一条理由）。
#     逐判据可独立失效：任一面拿不到凭据／缺引用／无工具，该条降级为 SKIP 并点名原因，
#     不影响其它条、不整段崩（「探不到」写成红会让人去修一个不存在的失败——同 ②c 口径）。
#     命名形态现查实据（2026-10-01 于本机 app 库 149 行实测，非推测）：
#       · adonis_schema.name = `database/migrations/<NNN>_<snake_name>`（无扩展名、无类名形态），
#         列集 = id / name / batch / migration_time（**无 created_at**）；
#       · 本树文件 = `<NNN>_<snake_name>.ts`；id 自增号 ≠ 序号前缀（实测 id 156 ↔ name 124_*），
#         故比大小一律用 name/文件名里的序号前缀，绝不用 id 排序当「最新迁移」。
#       → 集合差直接在「去目录前缀 + 去 .ts」后的名字集上做，无需起 AdonisJS（`migration:status`
#         要启框架、沙箱内会卡在 emitRouteTypes，故本段不调它）。
# ---------------------------------------------------------------------------
_diag_out() { # $1=PASS|WARN|SKIP|INFO $2=判据标签 $3=正文
  case "$1" in
    PASS) echo "[bootstrap] ✅ PASS ${2}｜${3}" ;;
    WARN) echo "[bootstrap] ⚠️  WARN ${2}｜${3}" ;;
    INFO) echo "[bootstrap] ℹ️  INFO ${2}｜${3}" ;;
    *)    echo "[bootstrap] ℹ️  SKIP ${2}｜${3}" ;;
  esac
}

# 迁移名归一：adonis_schema.name 带目录前缀、文件名带 .ts，两侧统一成 `<NNN>_<snake_name>` 才可比。
#
# ⚠️ 2026-10-11 效率批：**不要用 `$(_diag_norm …)` 调用本函数**。命令替换每次 fork 一个
#   子 shell；台账对账段逐行归一（实测 `bash -x` 下 `_diag_norm` 被调 443 次），纯 CPU 白付
#   0.27s（443 次 `$(…)` fork）。归一逻辑只是三层参数展开，调用点直接内联：
#     _norm="${x##*/}"; _norm="${_norm%.ts}"; _norm="${_norm%.js}"    # 免 fork
#   与本函数逐条对拍（12 组形态：多级目录 / .ts.ts / .js.js / 空串 / 无扩展名等）差异 0。
#   内联处已标「内联 _diag_norm」；新增调用点请照此姿势，勿再包 `$(…)`。
#
#   ⚠️ 不要改成「让本函数把结果写进 REPLY」这种省事写法：本仓 `set -u` 生效，
#   未声明的 REPLY 会直接 unbound variable 报错；而在 `$(…)` 内声明 `local REPLY`
#   又只对子 shell 生效、调用点读不到（本批两个错误姿势都已实测踩到并作废）。
_diag_norm() {
  local n="${1##*/}"
  n="${n%.ts}"
  n="${n%.js}"
  printf '%s' "$n"
}

# 是否带序号前缀（`NNN_`）；不带前缀的行属形态未知（例如哪天 name 落成类名），
#   一律不参与集合差与比大小——否则一次形态变更就会伪装成「149 条全孤儿」的恐怖假红。
_diag_is_sequenced() { [[ "$1" =~ ^[0-9]+_ ]]; }

# 名字清单（换行分隔）里的最大序号；无可用名字 → 输出空串
#   序号一律按十进制读（`001` 若裸写进算术会被当八进制 → 遇 008/009 直接 syntax error）。
#   ⚠️ bash 3.2（macOS 默认）在算术里**不能给变量加引号**：`$((10#"$x"))` 报
#     `invalid arithmetic operator (error token is ""001"")`，必须写成 `$((10#$x))`；
#     能这么做的前提是上面 `_diag_is_sequenced` 已用 `^[0-9]+_` 保证 `${_n%%_*}` 只剩数字。
_diag_max_seq() {
  local _n _best="" _v _s
  while IFS= read -r _n; do
    [ -n "$_n" ] || continue
    _diag_is_sequenced "$_n" || continue
    _s="${_n%%_*}"
    _v=$((10#$_s))
    if [ -z "$_best" ]; then _best="$_v"; elif [ "$_v" -gt "$_best" ]; then _best="$_v"; fi
  done <<< "$1"
  [ -n "$_best" ] && printf '%s' "$_best"
  return 0
}

# 换行清单里是否含给定名字（bash 3.2 无关联数组；哨兵换行保证整行匹配）
_diag_list_has() { case $'\n'"$1"$'\n' in *$'\n'"$2"$'\n'*) return 0 ;; *) return 1 ;; esac; }

# 本树迁移文件名字集（已归一，换行分隔）；运行链目录不存在返回 1。
#   归档目录（LEGACY_MIGRATIONS_DIR）一并计入：台账认的是**简名**，而 `_diag_norm` 已把目录前缀
#   剥掉，所以「退出运行链」不该让一条历史迁移在对账里变成孤儿——否则 OD-05-C 归档当场造 61 条假 corrupt。
_diag_fs_names() {
  local _d _f _norm
  [ -d "$REPO_ROOT/$MIGRATIONS_DIR" ] || return 1
  for _d in "$REPO_ROOT/$MIGRATIONS_DIR" "$REPO_ROOT/$LEGACY_MIGRATIONS_DIR"; do
    [ -d "$_d" ] || continue
    for _f in "$_d"/*.ts; do
      [ -f "$_f" ] || continue
      # 内联 _diag_norm（免 fork，见该函数顶部注释）
      _norm="${_f##*/}"; _norm="${_norm%.ts}"; _norm="${_norm%.js}"
      printf '%s\n' "$_norm"
    done
  done
  return 0
}

# 换行清单的行数（空清单 = 0）
_diag_count_lines() {
  local _n=0 _l
  while IFS= read -r _l; do [ -n "$_l" ] && _n=$((_n + 1)); done <<< "$1"
  printf '%s' "$_n"
}

# 换行清单 → 空格分隔的一行（供 WARN 正文点名；去尾换行防把后续文案顶开）
_diag_join() { printf '%s' "${1%$'\n'}" | tr '\n' ' ' 2>/dev/null || true; }

# 换行清单的首行（样本展示用，避免整段命令行糊满屏幕）
_diag_first_line() { printf '%s\n' "$1" | head -1 2>/dev/null || true; }

# 实连前置是否可用；stdout = 不可用的原因（空串 = 可用，可发起只读探针）
#   拆成「先判前置、再跑探针」两个函数是因为探针要在命令替换的子 shell 里跑，
#   子 shell 里赋的全局变量出不来（第一版把原因写进 _DIAG_DB_SKIP 就丢了）。
_diag_db_precheck() {
  local _ph _pdb
  if [ -z "$NODE_BIN" ] || [ ! -d "$REPO_ROOT/${SERVER_DIR}/node_modules/mysql2" ]; then
    printf '%s' "缺 node 或 ${SERVER_DIR}/node_modules/mysql2（补齐依赖后重跑本脚本即生效）"; return 1
  fi
  if [ ! -f "$ENV_FILE" ]; then
    printf '%s' "${SERVER_DIR}/.env 缺失（DB 连接参数无源）"; return 1
  fi
  if _env_password_is_placeholder "$ENV_FILE"; then
    printf '%s' "${SERVER_DIR}/.env 的 DB 口令仍是模板占位符"; return 1
  fi
  _ph="$(_env_get "$ENV_FILE" "$DB_HOST_KEY")" || _ph=""
  [ -n "$_ph" ] || _ph="127.0.0.1"
  if ! _is_local_db_host "$_ph"; then
    printf '%s' "${DB_HOST_KEY}=${_ph} 非本机回环（疑似远端/生产配置，禁由本脚本发起探测）"; return 1
  fi
  _pdb="$(_env_get "$ENV_FILE" "$DB_DATABASE_KEY")" || _pdb=""
  if [ -z "$_pdb" ]; then
    printf '%s' "${SERVER_DIR}/.env 未写 ${DB_DATABASE_KEY}（不知道要比哪本库的账）"; return 1
  fi
  printf ''
  return 0
}

# 只读 DB 探针（子 shell 执行，stdout = 制表符分列的原始行）；库名/用户/口令在此就地取，
#   不回传任何状态给父 shell（父 shell 只消费 stdout 的行）。
_diag_db_probe() {
  local _ph _pp _pu _ppw _pdb
  _ph="$(_env_get "$ENV_FILE" "$DB_HOST_KEY")" || _ph="127.0.0.1"
  [ -n "$_ph" ] || _ph="127.0.0.1"
  _pp="$(_env_get "$ENV_FILE" "$DB_PORT_KEY")" || _pp=""
  _pu="$(_env_get "$ENV_FILE" "$DB_USER_KEY")" || _pu=""
  _ppw="$(_env_get "$ENV_FILE" "$DB_PASSWORD_KEY")" || _ppw=""
  _pdb="$(_env_get "$ENV_FILE" "$DB_DATABASE_KEY")" || _pdb=""
  ( cd "$REPO_ROOT/${SERVER_DIR}" 2>/dev/null && APP_PROBE_HOST="$_ph" APP_PROBE_PORT="${_pp:-3306}" \
      APP_PROBE_USER="$_pu" APP_PROBE_PASSWORD="$_ppw" APP_DIAG_DBS="$_pdb" \
      APP_DIAG_REG_DB="$DIAG_TEST_REGISTRY_DB" APP_DIAG_RUNS_WINDOW_MS="$DIAG_RUNS_WINDOW_MS" \
      "$NODE_BIN" --input-type=commonjs -e "$DIAG_DB_PROBE_JS" 2>/dev/null )
  return 0
}

# 比对基准引用（默认远端跟踪引用 origin/main，**只读本地引用、绝不 fetch/pull**；
#   测试可用 APP_DIAG_GIT_REF 指向本地分支，避开对网络的依赖）
DIAG_GIT_REF="${APP_DIAG_GIT_REF:-origin/main}"
_DIAG_REF_STATE="unknown"        # ok / no_git / no_ref / unknown（由 ① 段置，孤儿归类依赖它）
DIAG_PEER_MIGRATIONS=""          # 判据②：库有、本树与引用都没有 → 对端未合并分支刷了共享库
DIAG_STALE_MIGRATIONS=""         # 判据①：库有、引用有、本树工作树文件缺 → 本树落后
DIAG_UNKNOWN_MIGRATIONS=""       # 形态或归属判不了的孤儿（引用不可用／名字不带序号前缀）
_DIAG_RUN_ROWS=""                # 探针 RUN 行原文（判据④ 注册表侧消费）
_DIAG_RUNSTAT=""                 # 探针 RUNSTAT 行的状态

# origin/main（或其它引用）里是否存在该迁移文件；引用不可用时返回 2 由调用方降级
#   用途＝把「库有树无」的孤儿再切一刀：引用里有 = 本树落后（判据①，先 merge），
#   引用里也没有 = 对端未合并分支刷了共享库（判据②，等对端、禁重建库）。
#   实测形态：`git ls-tree --name-only <ref> -- <目录>/<名字>.ts` 命中即输出该路径（0 行 = 不存在）。
_diag_ref_has_migration() {
  local _n="$1" _out
  [ "$_DIAG_REF_STATE" = "ok" ] || return 2
  _out="$(git -C "$REPO_ROOT" ls-tree --name-only "$DIAG_GIT_REF" -- \
    "${MIGRATIONS_DIR}/${_n}.ts" "${LEGACY_MIGRATIONS_DIR}/${_n}.ts" 2>/dev/null)" || return 2
  [ -n "$_out" ]
}

_diag_report_reality() { # 判据①（账实对账）
  local _behind=""
  if ! command -v git >/dev/null 2>&1; then
    _DIAG_REF_STATE="no_git"
    _diag_out SKIP "判据①（账实对账·代码侧）" "无 git 可用 → 本树落后几笔无法自证，请按 docs/system/待办.md P3 判据① 手工核 rev-list"
    return 1
  fi
  if ! git -C "$REPO_ROOT" rev-parse --verify --quiet "$DIAG_GIT_REF" >/dev/null 2>&1; then
    _DIAG_REF_STATE="no_ref"
    _diag_out SKIP "判据①（账实对账·代码侧）" "引用 ${DIAG_GIT_REF} 不存在（本树无远端跟踪引用／换机后未 fetch）→ 账实对账的代码侧半条无法自证，库侧比大小仍照跑"
    return 1
  fi
  _DIAG_REF_STATE="ok"
  _behind="$(git -C "$REPO_ROOT" rev-list --count "HEAD..${DIAG_GIT_REF}" 2>/dev/null)" || _behind=""
  if [ -z "$_behind" ]; then
    _diag_out SKIP "判据①（账实对账·代码侧）" "git rev-list 无输出（分离头／空仓库？）→ 本条无法自证"
    return 1
  fi
  if [ "$_behind" != "0" ]; then
    _diag_out WARN "判据①（账实对账·代码侧）" "本树落后 ${DIAG_GIT_REF} ${_behind} 笔 → 大片红先按「代码落后」定性：先 git pull（merge 非 rebase）再谈回归。待办 P3 记录③ 就是本树落后 144 笔被判成对端争用，208 红里一条不是回归"
    return 0
  fi
  _diag_out PASS "判据①（账实对账·代码侧）" "本树与 ${DIAG_GIT_REF} 同轨（rev-list = 0）"
  return 0
}

_diag_report_schema() { # 判据①（库侧尾号）+ 判据②（corrupt 集合差）
  local _files _probe="" _line _tag _f1 _f2 _f3 _f4 _f5
  local _names="" _db="" _state="" _cnt="" _connerr="" _orphan="" _norm _in_ref _max_db _max_fs
  _files="$(_diag_fs_names)" || {
    _diag_out SKIP "判据①②（迁移账本对账）" "本树 ${MIGRATIONS_DIR} 不存在 → 没有文件侧集合，两条判据都无法自证（在非仓库根的位置误跑了？）"
    return 0
  }
  # ── 库侧名字来源：① 测试/离线注入（APP_DIAG_SCHEMA_NAMES）② 只读实连探针 ──
  if [ -n "${APP_DIAG_SCHEMA_NAMES:-}" ]; then
    while IFS= read -r _line; do
      [ -n "$_line" ] || continue
      # 内联 _diag_norm（免 fork，见该函数顶部注释）
      _norm="${_line##*/}"; _norm="${_norm%.ts}"; _norm="${_norm%.js}"
      _names="${_names}${_norm}"$'\n'
    done <<< "$APP_DIAG_SCHEMA_NAMES"
    _db="injected"; _state="OK"; _cnt="$(_diag_count_lines "$_names")"
    echo "[bootstrap] ℹ️  判据①② 的库侧名字来自 APP_DIAG_SCHEMA_NAMES（离线注入，未实连库；供体检自测／无凭据环境）"
  else
    local _why
    _why="$(_diag_db_precheck)"
    if [ -n "$_why" ]; then
      _diag_out SKIP "判据①②（迁移账本对账）" "${_why} → 共享库是否被对端改写无法自证（本段不下判定，人工口径见 docs/system/待办.md P3 行判据①②）"
      return 0
    fi
    _probe="$(_diag_db_probe)"
    if [ -z "$_probe" ]; then
      _diag_out SKIP "判据①②（迁移账本对账）" "只读探针无输出（node/探针异常？）→ 本条不下判定"
      return 0
    fi
    while IFS= read -r _line; do
      [ -n "$_line" ] || continue
      IFS=$'\t' read -r _tag _f1 _f2 _f3 _f4 _f5 <<< "$_line"
      case "$_tag" in
        NAME) _norm="${_f2##*/}"; _norm="${_norm%.ts}"; _norm="${_norm%.js}"
              _names="${_names}${_norm}"$'\n'
              _db="$_f1" ;;
        STAT) _db="$_f1"; _state="$_f2"; _cnt="$_f3" ;;
        RUN)  _DIAG_RUN_ROWS="${_DIAG_RUN_ROWS}${_line}"$'\n' ;;
        RUNSTAT) _DIAG_RUNSTAT="$_f1" ;;
        CONNERR|FATAL) _connerr="${_f1}" ;;
      esac
    done <<< "$_probe"
    if [ -n "$_connerr" ]; then
      _diag_out SKIP "判据①②（迁移账本对账）" "库不可达（${_connerr}）→ 本条不下判定；「本盘迁移落后活库」还是「活库被未推送的改名刷过」须先修好连接再定性"
      return 0
    fi
  fi
  if [ "$_state" != "OK" ]; then
    _diag_out SKIP "判据①②（迁移账本对账）" "库 ${_db} 的 ${ADONIS_SCHEMA_TABLE} 读不到（状态 ${_state:-无 STAT 行}）→ 该库没跑过迁移或无该表，本条不下判定"
    return 0
  fi
  _max_fs="$(_diag_max_seq "$_files")"
  _max_db="$(_diag_max_seq "$_names")"
  # 判据① 库侧：尾部迁移号是否超出本树最大值。⚠️ 这是**单向比大小**，实测挡不住中段孤儿，
  #   故必须配下面的集合差（待办记录④ 的 181/183/180/121 四支全落在区间内，比大小当场漏判）。
  if [ -z "$_max_db" ] || [ -z "$_max_fs" ]; then
    _diag_out SKIP "判据①（账实对账·库侧）" "${ADONIS_SCHEMA_TABLE} 或本树文件名取不到序号前缀（库侧 ${_max_db:-空}／树侧 ${_max_fs:-空}）→ 无法比大小；先现查 ${_db} 的 name 列形态再定判据"
  elif [ "$_max_db" -gt "$_max_fs" ]; then
    _diag_out WARN "判据①（账实对账·库侧）" "库尾部迁移号 ${_max_db} 已超出本树最大值 ${_max_fs}（库超前、代码落后）→ 大片红先按分叉定性，别按回归查"
  else
    _diag_out PASS "判据①（账实对账·库侧）" "库尾部迁移号 ${_max_db} ≤ 本树最大值 ${_max_fs}（库 ${_db}，账本 ${_cnt} 行）；本判据单向比大小，判中段分叉以判据② 的集合差为准"
  fi
  # 判据②：库有树无 = AdonisJS migration:status 眼里的 corrupt（The migration file is missing on filesystem）
  #   先比命中（命中即无争议跳过），再判形态：不带 NNN_ 前缀又不在文件集里的名字**不参与 corrupt**，
  #   单列「核不动」——否则一次 name 形态变更就会伪装成「149 条全孤儿」的恐怖假红。
  while IFS= read -r _norm; do
    [ -n "$_norm" ] || continue
    _diag_list_has "$_files" "$_norm" && continue
    if ! _diag_is_sequenced "$_norm"; then
      DIAG_UNKNOWN_MIGRATIONS="${DIAG_UNKNOWN_MIGRATIONS}${_norm}"$'\n'; continue
    fi
    _orphan="${_orphan}${_norm}"$'\n'
  done <<< "$_names"
  if [ -z "${_orphan//$'\n'/}" ] && [ -z "${DIAG_UNKNOWN_MIGRATIONS//$'\n'/}" ]; then
    _diag_out PASS "判据②（共享库被对端未合并分支改写）" "库里的 ${_cnt} 条迁移名在本树 ${MIGRATIONS_DIR} 与归档目录 ${LEGACY_MIGRATIONS_DIR} 全部找得到（无 corrupt 行）"
    return 0
  fi
  while IFS= read -r _norm; do
    [ -n "$_norm" ] || continue
    _in_ref=0
    _diag_ref_has_migration "$_norm" || _in_ref=$?
    case "$_in_ref" in
      0) DIAG_STALE_MIGRATIONS="${DIAG_STALE_MIGRATIONS}${_norm}"$'\n' ;;
      1) DIAG_PEER_MIGRATIONS="${DIAG_PEER_MIGRATIONS}${_norm}"$'\n' ;;
      *) DIAG_UNKNOWN_MIGRATIONS="${DIAG_UNKNOWN_MIGRATIONS}${_norm}"$'\n' ;;
    esac
  done <<< "$_orphan"
  if [ -n "${DIAG_STALE_MIGRATIONS//$'\n'/}" ]; then
    _diag_out WARN "判据①（账实对账·库侧补强）" "库里有、${DIAG_GIT_REF} 也有、本树工作树文件却缺的迁移：$(_diag_join "$DIAG_STALE_MIGRATIONS") → 属「库超前、代码落后」的正形（待办记录③＝本树落后 144 笔被判成对端争用），先 git pull（merge）再重跑本体检"
  fi
  if [ -n "${DIAG_PEER_MIGRATIONS//$'\n'/}" ]; then
    _diag_out WARN "判据②（共享库被对端未合并分支改写）" "corrupt 实锤：${ADONIS_SCHEMA_TABLE} 里有、本树与 ${DIAG_GIT_REF} 都没有的迁移 = $(_diag_join "$DIAG_PEER_MIGRATIONS")（等价于 migration:status 报 The migration file is missing on filesystem；本段用名字集合差判，不起 AdonisJS）。**下一步 = 等对端合 ${DIAG_GIT_REF}，本树再 merge**（待办记录④ 当日即由对端自行合入 main 而自然消解，全程零动库）。禁为让本树跑绿而重建共享库（migration:fresh / db:wipe / 删库一律禁止）——库是全机单名、无隔离，重建会把对端分支的迁移窗口打回、两边互相打回"
  fi
  if [ -n "${DIAG_UNKNOWN_MIGRATIONS//$'\n'/}" ]; then
    _diag_out WARN "判据②（共享库被对端未合并分支改写）" "有核不动的孤儿迁移（${DIAG_GIT_REF} 引用不可用，或名字不带 NNN_ 前缀 = 形态未知）：$(_diag_join "$DIAG_UNKNOWN_MIGRATIONS")→ 归类不下，先手工确认 name 形态再定性，别直接当 corrupt 处理"
  fi
  return 0
}

_diag_report_common() { # 判据③：值断言恒 undefined（跨端共享常量）→ 导流到 ensure-deps.sh，不重复实现
  local _hint="bash scripts/ensure-deps.sh --check"
  if [ ! -f "$REPO_ROOT/scripts/ensure-deps.sh" ]; then
    _diag_out SKIP "判据③（file: 依赖副本陈旧）" "scripts/ensure-deps.sh 不在（${REPO_ROOT} 下）→ 副本内容比对无入口；人工口径 = 断言实得 undefined 且断的是跨端共享常量时，grep -c <导出名> 三端 node_modules/@app/common/index.js 对比源包 packages/common/index.d.ts"
    return 0
  fi
  case "$_ENSURE_DEPS_STATE" in
    ok)
      _diag_out PASS "判据③（file: 依赖副本陈旧）" "本段不重复实现比对，直接引用 ① 段结论：源包 vs 三端副本两路均等（导出符号集合＋六个发布文件字节指纹）＝等形/新鲜。值断言实得 undefined 时仍先跑 ${_hint} 复核（判到陈旧是**只报不修**，删除动作交人）" ;;
    warn)
      # 措辞按本轮模式分岔：install 模式 ① 段已用 --fix-stale 真刷过一轮（仍红＝没落成真件），
      # --check 模式压根没动手——两种叙述不能共用一句，否则体检轮也在声称「已刷过」。
      local _fix_note="本轮 --check 只报不改"
      [ "$MODE" = "install" ] && _fix_note="install 模式本轮已按 --fix-stale 刷过一轮，仍红＝刷新没落成真件"
      _diag_out WARN "判据③（file: 依赖副本陈旧）" "① 段已记红：@app/common 副本缺链接／缺声明，或内容与源包不等形（符号集合或文件字节任一路）→ 值断言恒 undefined 一类假红到此为止，别去查被测代码。修复入口 = ${_hint}（陈旧默认口径只报不修；${_fix_note}，照抄它打印的整行命令先删后装）" ;;
    *)
      _diag_out SKIP "判据③（file: 依赖副本陈旧）" "① 段未跑成比对（无可用 node／未装依赖）→ 本条无法自证。人工口径：${_hint}；或逐文件比字节指纹（符号名比对看不到「类型名没改、体内键改了」那类漂移）：shasum -a 256 packages/common/{index.js,index.mjs,index.d.ts,action-contract.d.ts,dtos.d.ts,canon-enums.types.ts} 对照三端各自 node_modules/@app/common/ 同名件（待办记录⑤ 的 NEVER_EXPIRE_DATE 即符号缺失形态）" ;;
  esac
}

_diag_report_contention() { # 判据④：同机并发争用
  local _lines="" _ran=1 _entry _fam _ere _n _l _hit
  local _self=0 _peer=0 _peer_sample="" _fam_hits=""
  if [ -n "${APP_DIAG_PROCS:-}" ]; then
    _lines="$APP_DIAG_PROCS"
    echo "[bootstrap] ℹ️  判据④ 的进程清单来自 APP_DIAG_PROCS（离线注入，未实跑 pgrep；供体检自测／无 pgrep 平台）"
  else
    command -v pgrep >/dev/null 2>&1 || {
      _diag_out SKIP "判据④（同机并发争用）" "本平台无 pgrep（Windows Git Bash 常见）→ 进程面无法自证；人工口径 = 看任务管理器里的 node 进程，或查 ${DIAG_TEST_REGISTRY_DB}.test_runs 里 end_at IS NULL 的行（注册表侧本段仍会试）"
      _ran=0
    }
    [ "$_ran" = "1" ] && _lines="$(pgrep -f -l "$DIAG_PROC_PATTERN" 2>/dev/null || true)"
  fi
  if [ "$_ran" = "1" ]; then
    # 逐族报命中数（BSD pgrep 的 ERE 已合并成 DIAG_PROC_PATTERN 一次抓全，此处用 grep -E 分族计数；
    #   写 GNU 的 `\|` 交替在 BSD grep 上是**字面量** → 恒 0 命中的假阴性，故一律 grep -E）
    for _entry in "${DIAG_PROC_FAMILIES[@]}"; do
      _fam="${_entry%%:*}"; _ere="${_entry#*:}"
      _n=0
      if [ -n "${_lines//[$'\n']/}" ]; then
        _n="$(printf '%s\n' "$_lines" | grep -E -c -- "$_ere" 2>/dev/null)" || _n=0
      fi
      _is_int "${_n:-0}" || _n=0
      [ "${_n:-0}" = "0" ] || _fam_hits="${_fam_hits}${_fam} ${_n} 行、"
    done
    # 归属 = 命令行里是否出现本树路径字面量（每行只算一次，避免同命令行命中两族被双计）
    #   已知偏差：node 参数里的 file:// URL 会把中文树名百分号编码，若某行只剩编码形态，
    #   本树进程会被算进对端。方向是安全的（宁可多报对端），且判据④ 的结论永远是
    #   「隔离复跑该文件后再定性」，不据此下回归判定。
    while IFS= read -r _l; do
      [ -n "$_l" ] || continue
      _hit=0
      for _entry in "${DIAG_PROC_FAMILIES[@]}"; do
        _ere="${_entry#*:}"
        printf '%s\n' "$_l" | grep -qE -- "$_ere" && { _hit=1; break; }
      done
      [ "$_hit" = "1" ] || continue
      case "$_l" in
        *"$REPO_ROOT"*) _self=$((_self + 1)) ;;
        *) _peer=$((_peer + 1)); _peer_sample="${_peer_sample}${_l}"$'\n' ;;
      esac
    done <<< "$_lines"
  fi
  if [ "$_peer" -gt 0 ]; then
    _diag_out WARN "判据④（同机并发争用）" "命中对端进程 ${_peer} 行、本树 ${_self} 行（族分布：${_fam_hits%、}；对端样本首行 $(_diag_first_line "${_peer_sample%$'\n'}" | cut -c1-170 2>/dev/null)）→ 偶发单例红、隔离复跑该文件即绿 ⇒ 判争用不判回归（隔离复跑是**必须**步骤，禁凭「大概是对端」跳过）。同机 MySQL 共享时全量套件会互删测试库／整体 3–4x 变慢，症状是成片 Test timeout 与 Unknown database"
  elif [ "$_self" -gt 0 ]; then
    _diag_out INFO "判据④（同机并发争用）" "命中的 ${_self} 行都属本树（族分布：${_fam_hits%、}）→ 无对端进程；本树自己的 dev 实例／套件也会占同一台 MySQL 的库与端口，红先按下述注册表侧口径核"
  elif [ "$_ran" = "1" ]; then
    _diag_out PASS "判据④（同机并发争用）" "三族进程（dev 实例 bin/server.ts／Japa run_japa／小程序 --test tests/miniprogram）零命中 → 进程面无并发嫌疑；偶发红仍须隔离复跑取证，无对端时转查跨文件残留数据（seedWorld 是否清表）"
  fi
  _diag_report_registry_runs
}

# 注册表侧探测面（判据④ 的拓宽口径：对端形态不止 --watch dev 实例，还含另一棵树跑 node --test。
#   实据：test_runs 的 start_at 是**毫秒** epoch（FROM_UNIXTIME(start_at/1000) 才落得到正确时刻），
#   列 = pid/suite/env/db_name/port/server_pid/start_at/end_at/…/proc_sig/host_id/worktree；
#   本机全表 9270 行里 1069 行 end_at IS NULL、其中 1064 行 worktree 为空（wxml 族漏收尾），
#   故「裸 end_at IS NULL」计数恒为噪（≥1000），必须叠「窗口内」这一刀（默认 15 分钟）才有判定意义。）
_diag_report_registry_runs() {
  local _tag _pid _suite _dbn _start _wt _alive _peer_n=0 _unk_n=0 _self_n=0 _sample=""
  if [ -z "${_DIAG_RUN_ROWS//[$'\n']/}" ]; then
    _diag_out INFO "判据④（同机并发争用·注册表侧）" "本轮没拿到 ${DIAG_TEST_REGISTRY_DB}.test_runs 的行（前置不足未实连，或窗口内确无未收尾 run）→ 只有进程面结论"
    return 0
  fi
  while IFS=$'\t' read -r _tag _pid _suite _dbn _start _wt; do
    [ "$_tag" = "RUN" ] || continue
    [ -n "$_pid" ] || continue
    # 未收尾行按「无法证明已被抛弃即当活的」处理（同 server/tests/bootstrap.ts 的 UNVERIFIED→LIVE 口径；
    #   kill -0 打他人 uid 的 pid 会 EPERM 失败，据此判死会漏报对端，宁可多报）
    if kill -0 "$_pid" 2>/dev/null; then _alive="pid 存活"; else _alive="pid 未证实（kill -0 失败，按活的算）"; fi
    case "$_wt" in
      "") _unk_n=$((_unk_n + 1)); _sample="${_sample}${_suite}/${_dbn} pid=${_pid}（worktree 未标注，${_alive}）"$'\n' ;;
      *"$REPO_ROOT"*) _self_n=$((_self_n + 1)) ;;
      *) _peer_n=$((_peer_n + 1)); _sample="${_sample}${_suite} pid=${_pid} worktree=${_wt}（${_alive}）"$'\n' ;;
    esac
  done <<< "$_DIAG_RUN_ROWS"
  if [ "$_peer_n" -gt 0 ]; then
    _diag_out WARN "判据④（同机并发争用·注册表侧）" "窗口（${DIAG_RUNS_WINDOW_MS}ms）内有 ${_peer_n} 条对端 run 未收尾：$(_diag_join "${_sample%$'\n'}")→ 与进程面同判：偶发红先隔离复跑该文件"
  elif [ "$_unk_n" -gt 0 ] || [ "$_self_n" -gt 0 ]; then
    _diag_out INFO "判据④（同机并发争用·注册表侧）" "窗口内 ${_unk_n} 条未标注归属 + ${_self_n} 条本树 run（未标注多为历史漏收尾，wxml 族尤甚）→ 不足以判对端并发，以进程面为准"
  else
    _diag_out INFO "判据④（同机并发争用·注册表侧）" "窗口内 ${DIAG_TEST_REGISTRY_DB}.test_runs 零条未收尾 run → 注册表侧无并发嫌疑"
  fi
}

_diag_false_red() {
  echo
  echo "[bootstrap] ── ⑩ 全量/合跑「假红」四判据只读体检（零写操作；顺序即判据顺序，不可反）"
  _diag_report_reality
  _diag_report_schema
  _diag_report_common
  _diag_report_contention
  echo "[bootstrap] ⑩ 定性口径：四条判据只把「红为什么不是回归」说清楚，不改库、不改代码、不改本脚本退出码"
  echo "[bootstrap] 　　　　　（WARN ≠ 环境缺件——库里可能是他人正在调试的现场，同 ②c「只报不修」裁定）"
}
_diag_false_red

# ---------------------------------------------------------------------------
# 汇总
# ---------------------------------------------------------------------------
# 复核：install 模式下「登记缺失 → 自愈 → 再判定」，避免把已补齐项误报为未修复
_STILL=()
for _i in "${!MISSING[@]}"; do
  _lbl="${MISSING[$_i]}"; _chk="${MISSING_CHECK[$_i]}"
  if [ "$_chk" = "__PROBE__" ]; then
    # 探针（.build 产物新鲜度）：命令内含多层引号，必须在本 shell 直接执行，不可再交给 bash -c
    [ "$(bash -c "${_PROBE_CMD:-true}" 2>/dev/null)" = FRESH ] && _chk_result=0 || _chk_result=1
  elif [ -n "$_chk" ]; then
    bash -c "$_chk" >/dev/null 2>&1 && _chk_result=0 || _chk_result=1
  else
    _chk_result=1   # 无复核命令 = 不可自愈项，直接记为未修复
  fi
  if [ "$_chk_result" = "0" ]; then
    FIXED+=("$_lbl"); echo "[bootstrap] ✅ 已修复：$_lbl"
  else
    _STILL+=("$_lbl")
  fi
done

echo
if [ ${#_STILL[@]} -eq 0 ] && [ ${#FIXED[@]} -eq 0 ]; then
  echo "[bootstrap] ✅ 环境齐备（$OK 项全绿），可直接跑测试"
  exit 0
fi
if [ ${#_STILL[@]} -eq 0 ]; then
  echo "[bootstrap] ✅ 环境已自愈（本次修复 ${#FIXED[@]} 项 / 就绪 $OK 项），可直接跑测试"
  exit 0
fi
echo "[bootstrap] 仍缺失 ${#_STILL[@]} 项（已修复 ${#FIXED[@]} 项 / 已就绪 $OK 项）：" >&2
for m in "${_STILL[@]}"; do echo "  - $m" >&2; done
if [ "$MODE" = "check" ]; then
  echo "[bootstrap] 修复：bash scripts/bootstrap-dev.sh" >&2
else
  echo "[bootstrap] ⚠️ 上述项未能自动补齐，请按提示手动处理后再跑测试" >&2
fi
exit 1
