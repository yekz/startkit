#!/usr/bin/env bash
# run-miniprogram-tests.sh —— tests/miniprogram 的统一运行入口（单轨 MySQL，2026-09-04 彻底清 SQLite 残留）
#
# 为什么需要它：
#   1) TSX_TSCONFIG_PATH 必须指向 server/tsconfig.json —— tsx 从 cwd 读 tsconfig，
#      仓库根没有 tsconfig.json；不指定则装饰器转译失败。
#   2) DB_HOST/PORT/USER/PASSWORD/DB_DATABASE 定向提取（读 server/.env），避免 Adonis
#      意外从开发库 app 拉配置 → 测试写回开发数据。
#   3) --test-concurrency=1 + --test-isolation=process —— node --test 默认按 CPU 数并发起进程，
#      进程隔离防 fixture 全局状态跨文件污染；MySQL 是进程内直连，不需要每文件独立 DB 副本。
#   4) wxss 语法前置闸（2026-10-05）：起跑前用官方 wcsc 全量编译一次 miniprogram/ 的 .wxss。
#      本链刻意用 simulate 纯 JS 编译器渲染，页级 .wxss 语法错在五面门禁全静默（详见下方前置闸注释）。
#
# 用法：
#   bash scripts/run-miniprogram-tests.sh                        # 默认全部（tests/miniprogram/*.test.js）
#   bash scripts/run-miniprogram-tests.sh tests/miniprogram/coverage-team.test.js
#   MP_SHARD=4 bash scripts/run-miniprogram-tests.sh             # 强制分片并行（覆盖自适应缺省）
#   缺省＝按「待跑文件数 × 平台」自适应：≥3 件时本机（macOS）8 片、其余 4 片，否则串行
#   （文件数阈值＝实测盈亏平衡点；平台分档＝老板 2026-10-12 裁，见下方 P0 段）。
#
# 历史（归档）：
#   - 2026-08-29 原始版：SQLite shard 每文件独立副本（cp m5-test-<pid>.sqlite × 90），xargs -P 4 并发。
#   - 2026-09-02 L0-② 止血：DB_DATABASE 唯一化 test_japa_<8位hex>，export DB_* 显式加载。
#   - 2026-09-04 彻底清 SQLite：删 DB_FILE / sharding / cp *.sqlite / migration:run 回退；
#     模板克隆（CREATE TABLE LIKE）替代 migration，全程 MySQL。
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# Windows 本机路径形态：tsx 按 Win32 语义解析路径，POSIX 形态的 /d/WorkBuddy/... 会被解析成
# D:\d\WorkBuddy\...（凭空多一层盘符目录）→ "Cannot resolve tsconfig"。
# `pwd -W` 不是跨 bash 的：Git Bash 支持；MSYS2 bash 5.3 已移除该选项（返回
# `pwd: -W: invalid option`，rc≠0），2>/dev/null 吞掉 stderr 后回退到 POSIX 路径，
# 于是 tsx 解析出 E:\e\... 而整套（含串行）直接崩。故按优先级取 Windows 原生形态：
#   ① cygpath -w（Git Bash / MSYS2 都自带，本机实测可用）② pwd -W（兼容只带后者的老环境）
#   ③ 都拿不到才退回 POSIX 形态。
REPO_ROOT_WIN="$(cygpath -w "$REPO_ROOT" 2>/dev/null || { pwd -W 2>/dev/null || echo "$REPO_ROOT"; })"

# ── NODE 搜索（server 依赖要求 ≥24）────────────────────────────────
if [ -z "${NODE:-}" ] || ! [ -x "$NODE" ] || ! "$NODE" --version >/dev/null 2>&1; then
  for _c in \
    "${PROGRAMFILES:-/c/Program Files}/nodejs/node.exe" \
    "${PROGRAMFILES:-/c/Program Files}/nodejs/node" \
    "$HOME/.nvm/versions/node/v24.14.1/bin/node" \
    "$HOME/.nvm/versions/node/v24.5.1/bin/node" \
    "$HOME/.nvm/versions/node/v24.4.1/bin/node" \
    "node"; do
    if command -v "$_c" >/dev/null 2>&1 || [ -x "$_c" ]; then
      if "$_c" --version >/dev/null 2>&1; then NODE="$_c"; break; fi
    fi
  done
fi
[ -z "${NODE:-}" ] && { echo "[m5-test] ❌ 未找到可运行 node 解释器" >&2; exit 1; }
TSX_LOADER="file:///${REPO_ROOT_WIN}/server/node_modules/tsx/dist/loader.mjs"
export TSX_TSCONFIG_PATH="$REPO_ROOT_WIN/server/tsconfig.json"

TESTS=("$@")
if [ ${#TESTS[@]} -eq 0 ]; then
  TESTS=(tests/miniprogram/*.test.js)
fi

# ════ wxss 语法前置闸（tools/check_wxss_compile.py，2026-10-05 立案）════
# 为什么挂在这里：页级 .wxss 的**语法错**在本链五面全静默——桥渲染刻意用
# `compiler:'simulate'` 纯 JS 编译器（原因逐字见 tests/miniprogram/simulate-harness.js:109），
# 全链没有一处跑微信官方编译器，坏文件要等老板在开发者工具里打开才露头（典型＝档头注释里的
# `*/` 把 CSS 块注释提前闭合，其后中文落进 CSS 记流）。判据见 docs/CHANGE_CHECKLIST-PITFALLS.md §7.5。
# 口径＝一次把 miniprogram/ 全部 .wxss 交给官方 wcsc；**禁逐件单跑**（@import 需整表文件列表
# 才可解析，逐件会把 app.wxss 误判成语法错）。实测量级 0.4s，故放在建库/注册之前：
# 语法错即刻退出，不建测试库、不起 node 子进程。
# 只付一次：分片子进程继承 ${MP_WXSS_PREFLIGHT} 即跳过（主进程的闸红过就轮不到各片）。
if [ -z "${MP_WXSS_PREFLIGHT:-}" ]; then
  export MP_WXSS_PREFLIGHT=1
  _PY=""
  # 该闸只用标准库 ⇒ PATH 里的 python3/python 皆可；PYTHON_BIN 给门禁/精简 PATH 留显式指路。
  for _c in "${PYTHON_BIN:-}" "python3" "python"; do
    [ -n "$_c" ] && command -v "$_c" >/dev/null 2>&1 && { _PY="$_c"; break; }
  done
  if [ -z "$_PY" ]; then
    echo "[m5-test] ❌ wxss 前置闸无法执行：找不到 python3/python（tools/check_wxss_compile.py 只需标准库）。" \
         "修法：装一个 python3，或 export PYTHON_BIN=<解释器路径> 后复跑。" >&2
    exit 1
  fi
  echo "[m5-test] wxss 语法前置闸（官方 wcsc 全量编译 miniprogram/ 的 .wxss）…"
  if ! PYTHONUTF8=1 "$_PY" "$REPO_ROOT/tools/check_wxss_compile.py" --root "$REPO_ROOT/miniprogram"; then
    echo "[m5-test] ❌ .wxss 官方编译未通过（上面的 文件:行:列 就是原因）——本轮不建库、不起测试，先修语法再跑" >&2
    exit 1
  fi
fi

# ── MySQL 连接参数（L0-②，2026-09-02）────────────────────────────────
# 脚本自己建库/跑模板克隆，不经 Adonis 的 env 加载器，读不到 server/.env；
# 故定向提取 DB_* 四行（不整份 source，避免 .env 里 PORT/NODE_ENV 等副作用外溢）。
_env_db() {
  local key="$1"
  [ -f "$REPO_ROOT/server/.env" ] || return 0
  grep -E "^${key}=" "$REPO_ROOT/server/.env" 2>/dev/null | tail -1 | cut -d= -f2- \
    | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//"
}
_USER_DB_DATABASE="${DB_DATABASE:-}"
export DB_HOST="${DB_HOST:-$(_env_db DB_HOST)}"
export DB_PORT="${DB_PORT:-$(_env_db DB_PORT)}"
export DB_USER="${DB_USER:-$(_env_db DB_USER)}"
export DB_PASSWORD="${DB_PASSWORD:-$(_env_db DB_PASSWORD)}"
# L1 唯一化（2026-09-03）：test_japa_<8位hex> 避免多会话互踩
if [ -z "$_USER_DB_DATABASE" ]; then
  _MP_SUF="$("$NODE" -e 'process.stdout.write(require("crypto").randomBytes(4).toString("hex"))')"
  export DB_DATABASE="test_japa_${_MP_SUF}"
else
  export DB_DATABASE="$_USER_DB_DATABASE"
fi
case "$DB_DATABASE" in
  ''|*[!A-Za-z0-9_]* )
    echo "[m5-test] ❌ DB_DATABASE 非法（仅允许字母/数字/下划线，且非空）：'$DB_DATABASE'" >&2
    exit 1 ;;
esac
# 测试库白名单护栏
case "$DB_DATABASE" in
  app_m5_test|japa_test|test_* ) ;;
  * )
    echo "[m5-test] ❌ 拒绝重建非测试库 '$DB_DATABASE'" >&2
    exit 1 ;;
esac

# ════ P0 分片模式（2026-10-02 门禁与测试体系效率审计）════
# 缺省＝**按待跑文件数自适应**（老板 2026-10-10 授权改缺省；前置＝全量逐例对拍已过，见审计档 §9.3）：
#   待跑 ≥ _MP_SHARD_MIN_FILES 件 → 分片；否则串行。阈值取 3 是实测盈亏平衡点——
#   分片主进程多付一次「模板库确保 + .build 预编译」≈1.6s，故单件反而更慢
#   （实测串行 3.34s vs 分片 4.92s）；3 件起转正（8.00s → 6.62s），全量 157 件 863s → 443s。
#   MP_SHARD=N（>1）：主进程把两个全局串行点各付一次（模板库构建 + .build 编译），
#   再起 N 个子进程并行跑各自分到的文件；每片递归回本脚本走串行路径
#   （自己取 test_japa_<hex>、自己登记注册表、自己收尾 DROP），隔离语义逐字相同。
# 片数的**平台分档**（老板 2026-10-12 裁：「缺省保留 4，本系统 macos 改为 8」）：
#   macOS（本开发机）8 片，其余（含 CI/Linux）仍 4 片。实测依据＝第十一批 §20.1 表：
#   同树同机 4 片腿墙 130.159s → 8 片 102.732s（−27.4s／−21.1%），判定逐趟一致 2170/0/2；
#   代价是**实测值随并行度膨胀**（同批 §20.7 发现①：表合计 486.5s ↔ 660.5s＝＋36%，
#   flush 78→101ms、resetDb 30→68ms）⇒ 同批把成本表改成逐条带口径旗标（entry.n），
#   plan 只认「旗标 == 本次片数」的值，跨口径／缺旗标一律当未知走轮转（mp_shard_plan.mjs）。
# 均衡只认「文件 → 实测墙钟 ms」成本表（scripts/mp_shard_plan.mjs）：静态用例数/文件大小
# 与耗时相关系数实测仅 0.449，禁用。成本表落机器本地 gitignored 缓存——耗时随机器与负载变，
# 跨机共享反而误导；缓存丢了就退化成轮转，本轮跑完自动回填（与 us/rbac 新鲜度缓存同口径）。
_MP_SHARD_MIN_FILES=3
MP_SHARD="${MP_SHARD:-}"
if [ -z "$MP_SHARD" ]; then
  if [ "${#TESTS[@]}" -lt "$_MP_SHARD_MIN_FILES" ]; then
    MP_SHARD=1
  elif [ "$(uname -s)" = "Darwin" ]; then
    MP_SHARD=8
  else
    MP_SHARD=4
  fi
fi
case "$MP_SHARD" in
  ''|*[!0-9]* )
    echo "[m5-test] ❌ MP_SHARD 必须是 ≥1 的整数（1＝串行）：'$MP_SHARD'" >&2
    exit 1 ;;
esac
_MP_COST_CACHE="${MP_SHARD_COST_CACHE:-$REPO_ROOT/scripts/tmp/mp_shard_cost.json}"

# ════ 关键环境变量（影响 config/database.ts pool.afterCreate 等测试适配） ════
export NODE_ENV=test

# ════ test_run_registry 接入（run 级，与 Japa bootstrap.ts 同体系） ════
_MP_REG_PID=$$
_MP_REG_START_AT="$("$NODE" -e 'process.stdout.write(String(Date.now()))')"
_MP_LOG="${_REG_LOG_PATH:-$REPO_ROOT/server/tmp/miniprogram-test.log}"
# server/tmp/ 是 gitignored 目录，干净 worktree / 新 clone 下不存在 → 默认日志路径的
# 重定向会直接失败（node 一次都没跑起来，报错却像「测试挂了」）。本脚本是**唯一**
# 「写该目录却不自建」的消费方（用例侧 p4_risk_guards.spec.ts 已各自
# mkdir 自建；bootstrap-dev.sh 的 ④ 段只是便利项），故在此自愈，不依赖环境预先准备。
mkdir -p "$(dirname "$_MP_LOG")"
MP_REGISTERED=0
MP_EXIT=null
MP_PASSED=null
MP_FAILED=null
MP_SKIPPED=null

# 注册 + 并发探测 + 孤儿库回收，三者共用 server/tests/helpers.ts 的判据（与 Japa bootstrap.ts 同体系）。
# 用 tsx 跑这段（而不是裸 node）正是为了 import 那个 .ts —— 判据只有一份，不会两边各长一个版本。
# 孤儿库回收按间隔节流（默认 6h，戳在 os.tmpdir 与模板锁同区）；需要立刻收一次＝ORPHAN_GC=force。
# 进程身份三件套（proc_sig/host_id/worktree）在登记时就写入：孤儿判定从此不只看 pid 存活。
# 退出码：91 = SUITE_ISOLATION_STRICT=1 且检出并发（调用方据此不起跑）；其余失败仍按「不阻塞测试」返回 0。
MP_REG_STRICT_RC=91
_mp_reg() {
  ( cd "$REPO_ROOT/server" && "$NODE" ./node_modules/tsx/dist/cli.mjs - "$DB_DATABASE" "$_MP_REG_PID" "$_MP_REG_START_AT" <<'MPREG'
// 注册 + 并发探测 + 孤儿库回收（身份可证才删，fail-closed）
import mysql from 'mysql2/promise'
import {
  classifyRegistration, snapshotProcesses, runIdentity,
  detectConcurrentSuites, formatConcurrencyBanner, orphanGcDue, orphanGcMark,
  readTestDbPrefixes, isOwnTestDbName, orphanCrossDbAllowed,
} from './tests/helpers.js'

const STRICT_RC = 91
const dbName = process.argv[2]
const pid = Number(process.argv[3])
const startAt = Number(process.argv[4])
const env = process.platform === 'win32' ? 'windows'
  : process.platform === 'darwin' ? 'macos'
  : (process.env.WSL_DISTRO_NAME ? 'wsl' : 'linux')
// 登记行的命令行签名＝脚本名：bash 的 argv 里稳定出现它，后续身份复核据此区分
// 「pid 还在＝本会话仍活」与「pid 还在但号已被复用」。
const ident = runIdentity('run-miniprogram-tests.sh')
const dbHost = process.env.DB_HOST || '127.0.0.1'
const dbPort = Number(process.env.DB_PORT || 3306)

let c
try {
  c = await mysql.createConnection({
    host: dbHost, port: dbPort, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    multipleStatements: true,
  })
} catch (e) {
  console.error('[m5-test] 注册表 connect 失败（不阻塞测试）: ' + e.message)
  process.exit(0)
}

try {
  await c.query('CREATE DATABASE IF NOT EXISTS `test_run_registry` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
  await c.query(`CREATE TABLE IF NOT EXISTS test_run_registry.test_runs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY, pid INT NOT NULL, suite VARCHAR(32) NOT NULL,
    env VARCHAR(16) NOT NULL, db_name VARCHAR(64), db_cleaned BOOLEAN DEFAULT FALSE,
    port INT, server_pid INT, start_at BIGINT NOT NULL, end_at BIGINT, duration_ms BIGINT,
    passed INT, failed INT, skipped INT, errors TEXT, exit_code INT, log_path VARCHAR(256),
    proc_sig VARCHAR(128), host_id VARCHAR(128), worktree VARCHAR(256),
    UNIQUE KEY uniq_pid_suite (pid, suite), INDEX idx_start (start_at), INDEX idx_db (db_name)
  ) ENGINE=InnoDB`)
  for (const col of ['proc_sig VARCHAR(128)', 'host_id VARCHAR(128)', 'worktree VARCHAR(256)']) {
    try { await c.query('ALTER TABLE test_run_registry.test_runs ADD COLUMN ' + col) } catch { /* 列已存在 */ }
  }

  // 先写自己的 run 条目（必须先写，否则并发启动时会被误判孤儿）
  await c.query(
    `INSERT INTO test_run_registry.test_runs (pid, suite, env, db_name, start_at, proc_sig, host_id, worktree)
       VALUES (?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE db_name=VALUES(db_name), start_at=VALUES(start_at),
                               proc_sig=VALUES(proc_sig), host_id=VALUES(host_id), worktree=VALUES(worktree),
                               end_at=NULL, duration_ms=NULL, db_cleaned=FALSE,
                               passed=NULL, failed=NULL, skipped=NULL, errors=NULL, exit_code=NULL`,
    [pid, 'miniprogram', env, dbName, startAt, ident.token, ident.host, ident.worktree],
  )

  // 并发套件 / server 实例探测：起跑前点名抢跑者（默认警告并继续；严格模式才不起跑）
  try {
    const probe = await detectConcurrentSuites(c, { selfPid: pid })
    if (probe.competitors.length > 0 || probe.devServers.length > 0) {
      console.warn(formatConcurrencyBanner(probe))
      if (process.env.SUITE_ISOLATION_STRICT === '1') {
        console.error('[m5-test] ❌ SUITE_ISOLATION_STRICT=1：检出并发套件 / server 实例，本轮不起跑')
        await c.end().catch(() => {})
        process.exit(STRICT_RC)
      }
    }
  } catch (e) {
    console.warn('[m5-test] ⚠️ 并发探测未完成（不影响本轮测试）: ' + e.message)
  }

  // 孤儿 test_* 库回收：只删**正面证明**归属进程已不在的库。
  //   DEAD（pid 不在进程表 / pid 在但命令行与 proc_sig 不符＝号被复用 / 远端主机的行不参与）→ 删
  //   LIVE、UNVERIFIED（探针不可用、旧行无签名、Windows 过滤快照查不到）→ 一律保留
  // 是否扫库按间隔节流（P4③）：全库扫描 + N+1 回查 + 进程快照不该每轮起跑都付；
  // 立刻回收＝显式 ORPHAN_GC=force，一律不做＝ORPHAN_GC=never。
  const gc = orphanGcDue()
  if (!gc.due) {
    console.log('[m5-test] 🧹 本轮跳过孤儿库回收: ' + gc.reason)
  } else try {
    const [rows] = await c.query("SHOW DATABASES LIKE 'test\\_%'")
    // OD-07-B（2026-10-03）：SQL 的 `test\_%` 只是粗筛，候选面由 canon.d/test-infra.yaml
    // 的库名前缀白名单决定 —— 同一台 MySQL 上别的项目的 test_foo 不再进候选。
    const prefixes = readTestDbPrefixes()
    const all = (rows || []).map((r) => String(Object.values(r)[0])).filter((n) => n !== dbName)
    const foreign = all.filter((n) => !isOwnTestDbName(n, prefixes))
    if (foreign.length) console.log('[m5-test] 🟡 候选面按前缀白名单排除 ' + foreign.length + ' 个非本仓库: ' + foreign.join(', '))
    const list = all.filter((n) => isOwnTestDbName(n, prefixes))
    // OD-07-C：默认只清本 worktree 登记的库，跨库须显式 ORPHAN_GC_CROSS_DB=1
    const cross = orphanCrossDbAllowed()
    const graceMs = Number(process.env.ORPHAN_GRACE_MS ?? 120_000)
    const snap = snapshotProcesses()
    const createdMs = new Map()
    try {
      const [ct] = await c.query(
        `SELECT TABLE_SCHEMA, MAX(CREATE_TIME) AS c FROM information_schema.TABLES
          WHERE TABLE_SCHEMA LIKE 'test\\_%' GROUP BY TABLE_SCHEMA`,
      )
      for (const r of ct) {
        const raw = r.c instanceof Date ? r.c : new Date(String(r.c ?? '').replace(' ', 'T'))
        const ms = Number(raw && raw.getTime ? raw.getTime() : NaN)
        if (Number.isFinite(ms)) createdMs.set(String(r.TABLE_SCHEMA), ms)
      }
    } catch { /* 拿不到建库时间 → 宽限期判据失效，按无宽限处理 */ }
    // 建库年龄：拿不到建库时间＝Infinity（不设年龄门，等同旧行为）
    const bornAgo = (db) => {
      const born = createdMs.get(db)
      return born === undefined ? Number.POSITIVE_INFINITY : Date.now() - born
    }
    const toDrop = []
    const keptUnverifiable = []
    for (const db of list) {
      const [regs] = await c.query(
        `SELECT pid, IFNULL(proc_sig,'') AS proc_sig, IFNULL(host_id,'') AS host_id, IFNULL(worktree,'') AS worktree
           FROM test_run_registry.test_runs WHERE db_name = ? ORDER BY start_at DESC LIMIT 1`, [db],
      )
      const reg = regs && regs[0]
      if (!reg) {
        // OD-07-C：无登记行＝无从判断是谁建的库 ⇒ 默认不收
        if (!cross.allowed) keptUnverifiable.push(db + '（无登记行，' + cross.reason + '）')
        else if (bornAgo(db) < graceMs) {
          keptUnverifiable.push(db + '（建库在登记窗口内）')
        } else toDrop.push(db)
      } else if (reg.host_id && reg.host_id !== ident.host) {
        keptUnverifiable.push(db + `（pid=${reg.pid} 属远端主机 ${reg.host_id}）`)
      } else if (!cross.allowed && (reg.worktree || '') !== ident.worktree) {
        // OD-07-C：登记在另一 worktree（含旧行 worktree 为空）⇒ 不属本仓这一侧
        keptUnverifiable.push(db + `（登记 worktree=${reg.worktree || '空'} ≠ 本 worktree，${cross.reason}）`)
      } else {
        const verdict = classifyRegistration(Number(reg.pid), reg.proc_sig || null, snap, pid)
        if (verdict === 'DEAD') {
          // 判死也要过年龄门（P4③）：收错别人刚建的库＝整轮 Unknown database 假红，
          // 代价远大于晚一轮再收。
          if (bornAgo(db) < graceMs) keptUnverifiable.push(db + `（判死但建库不足 ${Math.round(graceMs / 1000)}s，本轮不收）`)
          else toDrop.push(db)
        }
        else if (verdict !== 'LIVE') keptUnverifiable.push(db + `（pid=${reg.pid} 身份无法验证）`)
      }
    }
    if (keptUnverifiable.length > 0) {
      console.log('[m5-test] 🟡 按 fail-closed 保留 ' + keptUnverifiable.length + ' 个无法证明已废弃的 test_* 库: ' + keptUnverifiable.join(', '))
    }
    for (const db of toDrop) {
      // OD-07-B：DROP 前再断言一次白名单（候选面已过滤过，这一道防将来把过滤改坏）
      if (!isOwnTestDbName(db, prefixes)) {
        console.warn('[m5-test] 🛑 拒绝 DROP ' + db + '：不在 canon.d/test-infra.yaml 的前缀白名单内')
        continue
      }
      await c.query('DROP DATABASE IF EXISTS `' + db + '`').catch(() => {})
      await c.query('UPDATE test_run_registry.test_runs SET db_cleaned=TRUE WHERE db_name=?', [db]).catch(() => {})
    }
    if (toDrop.length) console.log('[m5-test] 清理孤儿 test_japa_*: ' + toDrop.join(', '))
    orphanGcMark() // 扫过就落戳（一个都没删也算），间隔内的后续会话不再重复付这次扫库代价
  } catch (e) {
    console.warn('[m5-test] ⚠️ 孤儿库清理未完成（不阻塞测试）: ' + e.message)
  }
  await c.end().catch(() => {})
} catch (e) {
  console.error('[m5-test] 注册表 register 失败（不阻塞测试）: ' + e.message)
  process.exit(0)
}
MPREG
  )
}

_mp_finalize() {
  ( cd "$REPO_ROOT/server" && "$NODE" - "$DB_DATABASE" "$_MP_REG_PID" "$_MP_REG_START_AT" "$MP_EXIT" "$MP_PASSED" "$MP_FAILED" "$MP_SKIPPED" "$_MP_LOG" <<'MPFIN'
const mysql = require('mysql2/promise')
;(async () => {
  const dbName = process.argv[2], pid = Number(process.argv[3]), startAt = Number(process.argv[4])
  const num = (s) => (s === 'null' || s === '' ? null : Number(s))
  const exitCode = num(process.argv[5]), passed = num(process.argv[6]), failed = num(process.argv[7]), skipped = num(process.argv[8])
  const logPath = process.argv[9] || ''
  const host = process.env.DB_HOST || '127.0.0.1', port = Number(process.env.DB_PORT || 3306)
  // 收口自证：退出码非零却没有任何「看得见」的失败数（failed=0 或 TAP 汇总行缺失）＝闸门会
  // 报「❌ 未通过」而屏上找不出红点。此处把它正面写进 errors 并打印，不让不一致静默。
  const mismatch = exitCode !== null && exitCode !== 0 && !(failed !== null && failed > 0)
  let errors = null
  if (mismatch) {
    errors = '[MP-EXIT-CODE-MISMATCH] exit_code=' + exitCode + ' 而用例聚合 failed=' + (failed === null ? 'null（TAP 汇总缺失）' : failed)
    let tail = ''
    try { tail = require('fs').readFileSync(logPath, 'utf-8').split('\n').slice(-12).join('\n') } catch { /* 日志不可读 */ }
    console.error('\n┌─ [收口自证] ❌ 退出码与用例聚合不一致 ────────────────────────────\n' +
      '│  ' + errors + '\n' +
      '│  判据：非零退出必有可见红点；两者对不上时先按「跑器/夹具层面失败」查（未捕获异常、\n' +
      '│  子进程崩溃、teardown 抛错），别按用例数判定为绿。日志 ' + (logPath || '(无)') + ' 末尾：\n' +
      tail.split('\n').map((l) => '│    ' + l).join('\n') + '\n' +
      '└──────────────────────────────────────────────────────────────\n')
  }
  const c = await mysql.createConnection({ host, port, user: process.env.DB_USER, password: process.env.DB_PASSWORD, multipleStatements: true })
  await c.query('DROP DATABASE IF EXISTS `' + dbName + '`').catch(() => {})
  await c.query('UPDATE test_run_registry.test_runs SET db_cleaned=TRUE, end_at=?, duration_ms=?, exit_code=?, passed=?, failed=?, skipped=?, errors=?, log_path=? WHERE pid=? AND suite=?', [Date.now(), Date.now() - startAt, exitCode, passed, failed, skipped, errors, (logPath || null), pid, 'miniprogram']).catch(() => {})
  await c.end()
})().catch(() => { process.exit(0) })
MPFIN
  )
}
_mp_finalize_trap() {
  [ "$MP_REGISTERED" = "1" ] || return 0
  _mp_finalize
}
trap _mp_finalize_trap EXIT

_mp_reg
MP_REG_RC=$?
MP_REGISTERED=1
# 严格并发模式检出抢跑者 → 不起跑（注册行已由 _mp_reg 写入，EXIT trap 会把 end_at 补上）
if [ "$MP_REG_RC" = "$MP_REG_STRICT_RC" ]; then
  echo "[m5-test] ❌ 并发隔离严格模式拦下本轮（详见上方 [并发探测] 横幅）" >&2
  MP_EXIT="$MP_REG_RC"; MP_FAILED=null
  exit "$MP_REG_RC"
fi

# ── 模板克隆建库（单入口）──────────────────────────────────────────
# server/database/seeder_lib/template_schema.cloneFromTemplate：
#   ② DROP SCHEMA + CREATE SCHEMA test_japa_<hex>
#   ③ 逐表 CREATE TABLE LIKE + INSERT（KEEP_TABLES 基准数据：users/teams/team_members/roles 等）
# 两道防护（与 Japa bootstrap.ts 同一套 helpers）：
#   · 模板锁：app_template 是全机单库、重建＝DROP+CREATE 且原本无锁 → 并发会话等锁后再复检，
#     不会同时重建、也不会克隆到半成品模板（锁位在 os.tmpdir()，跨 worktree 共用一把）。
#     「模板落后于源库」的判定同样在锁内重算一次：进锁前的快照会被前序会话的重建作废，
#     拿过期判定再建一次＝N 个会话串行重建 N 次。
#   · canon 对账：hash 指纹只看文件内容，不看活库形态；源库落后于 canon 时缺口会被 clone
#     固化进每个测试库。源库落后**不再判失败**（P4②）：与 Japa 侧共用 helpers.freshBuildTestDb
#     回退口，在本实例自己的测试库上 migration:fresh 现场建库，照样不碰源库 app。
# 建库段函数化（P0 分片需要「只确保模板库、不给自己建测试库」这条路径：MP_SKIP_CLONE=1）。
# 单进程串行路径与分片主进程共用这一段，判据不留两份。
_mp_prepare_db() {
echo "[m5-test] 模板库克隆初始化（CREATE TABLE LIKE + KEEP_TABLES 基准数据 · 模板锁 + canon 对账）…"
( cd "$REPO_ROOT/server" && TSX_TSCONFIG_PATH="$REPO_ROOT_WIN/server/tsconfig.json" "$NODE" ./node_modules/tsx/dist/cli.mjs -e '
(async () => {
  const mysql = (await import("mysql2/promise")).default
  const { buildTemplateSchema, cloneFromTemplate } = await import("./database/seeder_lib/template_schema.js")
  const { withTemplateLock, verifySchemaAgainstCanon, CANON_TEMPLATE_SCHEMA, freshBuildTestDb } = await import("./tests/helpers.js")
  const ops = { host: process.env.DB_HOST || "127.0.0.1", port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD }
  // 分片模式（P0）：主进程只负责「把模板库确保好」，不给自己建测试库——各片各有
  // test_japa_<hex>，由子进程自己克隆。不这么做的话 N 片会同撞 withTemplateLock 排队。
  const skipClone = process.env.MP_SKIP_CLONE === "1"
  const t0 = Date.now()

  // canon ↔ 源库 ↔ 模板库 对账（一次 information_schema 查询，全程只读，不动任何业务库）
  let forceRebuild = false
  let auditFail = null
  let sourceBehind = false
  try {
    const ac = await mysql.createConnection(ops)
    let audit
    try { audit = await verifySchemaAgainstCanon(ac) } finally { await ac.end().catch(() => {}) }
    forceRebuild = audit.templateMissingTables.length > 0 || audit.templateMissingColumns.length > 0 || audit.templateExtraTables.length > 0
    const gaps = audit.sourceMissingTables.map((t) => "缺表 " + audit.sourceSchema + "." + t)
      .concat(audit.sourceMissingColumns.map((c) => "缺列 " + audit.sourceSchema + "." + c))
    if (gaps.length > 0) {
      sourceBehind = true
      console.error("\n┌─ [模式对账] ❌ 源库落后于 canon ─────────────────────────────────────\n" +
        gaps.map((g) => "│  " + g).join("\n") + "\n" +
        "│  canon 定义共 " + audit.canonTables + " 表（来源 canon.d/data*.collections.yaml 全部按份）\n" +
        "│  模板库从 " + audit.sourceSchema + " 克隆，缺口会固化进每一个测试库，红点长得像代码回归；\n" +
        "│  本轮不走模板克隆（重建只会复制缺口），改在本实例测试库上 migration:fresh 现场建库。\n" +
        "│  仍建议修源头：cd server && npm run migration:run（补齐 " + audit.sourceSchema + "），" +
        "否则每轮多花约 24s 在现场建库。\n" +
        "└──────────────────────────────────────────────────────────────\n")
      if (process.env.SCHEMA_GATE_STRICT === "1") process.exit(1)
    }
    if (!sourceBehind && forceRebuild) {
      console.warn("[m5-test] [模式对账] 模板库落后于源库：缺表 " + audit.templateMissingTables.length +
        "、缺列 " + audit.templateMissingColumns.length + "、残留表 " + audit.templateExtraTables.length + " → 进锁后复检决定是否重建")
    }
  } catch (e) {
    auditFail = e && e.message
    console.warn("[m5-test] ⚠️ canon/源库/模板库对账未完成（不阻断，按 hash 判据走原路径）: " + auditFail)
  }

  if (sourceBehind) {
    // P4②：源库落后不再整轮判失败——走 Japa 侧同一条回退口（helpers.freshBuildTestDb），
    // 只重建本实例自己的测试库，绝不碰源库 app / 模板库 app_template。
    // 原写法是 process.exit(1)：别人的状态问题（谁跑了迁移）变成整轮阻塞。
    if (skipClone) {
      // 分片主进程没有自己的测试库可建；缺口由每片各自自愈（并行付，约 24s/片）。
      console.log("[m5-test] 分片主进程：源库落后 ⇒ 不在主进程建库，各片按 P4② 各自 migration:fresh 自愈")
      process.exit(0)
    }
    try {
      await freshBuildTestDb(process.env.DB_DATABASE, ops)
      console.log("[m5-test] ✅ 源库落后 → 已现场建库（migration:fresh + 基线 seeder），跳过模板克隆")
      console.log("[m5-test] 总初始化: " + (Date.now() - t0) + "ms")
    } catch (e3) {
      console.error("[m5-test] ❌ 现场建库也失败: " + (e3 && e3.message))
      process.exit(1)
    }
    process.exit(0)
  }

  // 锁内复检（P4①）：上面的 forceRebuild 是进锁**前**算的过期快照——A、B 同时判「模板落后」→
  // A 建完释放锁，B 仍拿着 stale true 再全量 DROP/CREATE 一次，同一轮 N 个会话串行重建 N 次。
  // 证不出来时按「仍落后」处理：宁可多建一次，也不把源库缺口克隆进每一个测试库。
  async function templateStillBehindSource() {
    let c = null
    try {
      c = await mysql.createConnection(ops)
      const a = await verifySchemaAgainstCanon(c)
      const behind = a.templateMissingTables.length > 0 || a.templateMissingColumns.length > 0 || a.templateExtraTables.length > 0
      if (!behind) console.log("[m5-test] 🔁 锁内复检：模板库已与源库一致（前序会话重建过），跳过 force rebuild")
      return behind
    } catch (e2) {
      console.warn("[m5-test] ⚠️ 锁内复检未完成，按原判据强制重建: " + (e2 && e2.message))
      return true
    } finally {
      if (c) await c.end().catch(() => {})
    }
  }

  try {
    // template-lock:begin —— withTemplateLock 临界区起点（静态标记见 tests/test_test_db_naming_convention.py §模板锁）
    const result = await withTemplateLock(async () => {
      // false 时短路，常见路径不多花一次查询
      const force = forceRebuild && await templateStillBehindSource()
      await buildTemplateSchema(force)
      if (skipClone) return { tables: 0, elapsed: 0, skipped: true }
      return await cloneFromTemplate(process.env.DB_DATABASE, { dropIfExists: true })
    })
    // template-lock:end —— 临界区终点
    if (result.skipped) {
      // 分片主进程到此为止：模板库已在锁内确保新鲜，各片自己克隆（不排队撞锁、不重复重建）。
      console.log("[m5-test] 🧩 分片主进程：模板库已确保（" + (Date.now() - t0) + "ms），测试库交给各片")
      process.exit(0)
    }
    console.log("[m5-test] 🚀 模板克隆 " + result.tables + " 表: " + result.elapsed + "ms")
    console.log("[m5-test] 总初始化: " + (Date.now() - t0) + "ms")

    // 外键数量自校验：LIKE 不复制外键，靠 syncForeignKeys 补；该函数逐表告警不阻断，
    // 缺外键的测试库会放行脏夹具 → 克隆后正面比一次数量。
    try {
      const fc = await mysql.createConnection(ops)
      let rows
      try {
        const db = process.env.DB_DATABASE
        ;[rows] = await fc.query(
          "SELECT ? AS tgt, COUNT(*) AS n FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ?" +
          " UNION ALL SELECT ?, COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ?",
          [db, db, CANON_TEMPLATE_SCHEMA, CANON_TEMPLATE_SCHEMA])
      } finally { await fc.end().catch(() => {}) }
      const num = (t) => Number((rows.find((r) => r.tgt === t) || {}).n ?? -1)
      const testFk = num(process.env.DB_DATABASE), tplFk = num(CANON_TEMPLATE_SCHEMA)
      if (testFk >= 0 && tplFk >= 0 && testFk < tplFk) {
        console.error("\n┌─ [外键自校验] ❌ 测试库外键数 " + testFk + " < 模板库 " + tplFk + "：本轮测试库缺引用完整性，\n" +
          "│  脏夹具（不存在的 team_id / schema_id）不会被数据库拦下。原因见上方 syncForeignKeys 的\n" +
          "│  「⚠️ FK 表名」行（多为模板库重建被并发打断 / 表集合不一致）。修法：单跑一次让模板库重建，\n" +
          "│  或先 DROP DATABASE " + CANON_TEMPLATE_SCHEMA + " 再重跑。\n" +
          "└──────────────────────────────────────────────────────────────\n")
        if (process.env.FK_GATE_STRICT === "1") process.exit(1)
      } else {
        console.log("[m5-test] 🔗 外键自校验通过（测试库 " + testFk + " / 模板库 " + tplFk + "）")
      }
    } catch (e) {
      console.warn("[m5-test] ⚠️ 外键自校验未完成（不阻断）: " + (e && e.message))
    }
  } catch (e) {
    console.error("[m5-test] 模板克隆异常:", e && e.message)
    process.exit(1)
  }
  // ⚠️ MySQL2 默认 keep-alive 连接 + tsx loader 在 ESM import 后留子进程，
  //    IIFE 执行完后 event loop 仍有活跃句柄 → bash subshell 无限等 → hang。
  //    必须在 IIFE 内部显式 exit，不能放外面（会在 await 未完成时就同步执行）。
  process.exit(0)
})()
' )
MP_OK=$?
if [ $MP_OK -eq 0 ]; then
  echo "[m5-test] ✅ 测试库就绪（模板克隆，或源库落后时的 migration:fresh 现场建库）"
else
  echo "[m5-test] ❌ 模板克隆失败（exit=${MP_OK}）" >&2; return 1
fi
}

# ══════════════════════════════════════════════════════════════════════
# P0 分片主进程（MP_SHARD>1）：预编译 → 规划 → 并行起片 → 汇总 → 回填成本
# 与归档版 SQLite 分片（scripts/archive/test_mp_shard.sh）的差别：
#   · 那片有「分片失败自动回退单进程重跑」，本段**不做**——12 分钟量级的重跑会把门禁
#     拖成 2 倍，且分片本身尚未对拍；失败时逐片点名日志，人工按片复跑即可。
# ══════════════════════════════════════════════════════════════════════
_mp_shard_main() {
  local _WORK="$REPO_ROOT/scripts/tmp/mp-shard-$$"
  local _i _rc=0
  rm -rf "$_WORK"
  mkdir -p "$_WORK" "$REPO_ROOT/server/tmp" "$(dirname "$_MP_COST_CACHE")"

  echo "[m5-test] ══ 分片模式 · N=$MP_SHARD · 文件=${#TESTS[@]} · 成本表=$_MP_COST_CACHE ══"

  # ① 主进程串行预编译 .build：harness.compile() 内部是 withBuildLock（mkdir O_EXCL，
  #    等满 180s 即 fail-loud）。不预编译＝冷缓存下 N 片同撞一把锁、N−1 片排队，
  #    最坏撞出超时假红（审计 §P0「编译锁」条的正解）。
  echo "[m5-test] ① 主进程预编译 .build（manifest 新鲜则直接复用）…"
  if ! ( cd "$REPO_ROOT" && "$NODE" -e "require('./tests/miniprogram/harness.js').compile()" ); then
    echo "[m5-test] ❌ 预编译失败" >&2
    return 1
  fi

  # ② 规划（成本表缺失/哈希过期 ⇒ 该片文件按未知成本轮转，本轮跑完回填）
  echo "[m5-test] ② 分片规划（只认实测 ms，禁静态计数）…"
  if ! "$NODE" "$REPO_ROOT/scripts/mp_shard_plan.mjs" plan "$MP_SHARD" "$_MP_COST_CACHE" "${TESTS[@]}" \
      > "$_WORK/plan.tsv"; then
    echo "[m5-test] ❌ 分片规划失败" >&2
    return 1
  fi

  # ③ 起片。DB_DATABASE 置空 ⇒ 每片自己取新的 test_japa_<hex>（互不共用库）；
  #    SUITE_ISOLATION_STRICT 在子片清空——并发探测已由主进程的 _mp_reg 付过，
  #    严格拦停语义不变；否则同批兄弟片会互相判成抢跑者，严格模式下整轮 91 自杀。
  local _PIDS=() _LOGS=()
  for ((_i=0; _i<MP_SHARD; _i++)); do
    local _FILES=() _s _f
    while IFS=$'\t' read -r _s _f; do
      [ "$_s" = "$_i" ] && _FILES+=("$_f")
    done < "$_WORK/plan.tsv"
    [ ${#_FILES[@]} -eq 0 ] && continue
    local _LOG="$REPO_ROOT/server/tmp/mp-shard-${_i}-$$.log"
    echo "[m5-test]   片 ${_i}：${#_FILES[@]} 文件 · 日志 $_LOG"
    ( env -u DB_DATABASE -u MP_SKIP_CLONE -u SUITE_ISOLATION_STRICT \
        MP_SHARD=1 _REG_LOG_PATH="$_LOG" \
        bash "$REPO_ROOT/scripts/run-miniprogram-tests.sh" "${_FILES[@]}" \
    ) >"$_WORK/shard-${_i}.out" 2>&1 &
    _PIDS+=("$!")
    _LOGS+=("$_LOG")
  done
  echo "[m5-test] ③ 已起 ${#_PIDS[@]} 片，等待完成…"
  # bash 3.2 下 set -u 遇空数组展开会直接报错，且「0 片」本身就是失败（规划器给出 N≥1 片、
  # 文件数>0 时不可能一片都没起）。
  if [ ${#_PIDS[@]} -eq 0 ]; then
    echo "[m5-test] ❌ 没有任何分片被起起来（规划结果为空？）" >&2
    return 1
  fi

  # ④ 收集：任一片非 0 ⇒ 整体非 0；逐片点名日志（分片后排障要按片收集，审计风险③）
  local _pid
  for ((_i=0; _i<${#_PIDS[@]}; _i++)); do
    _pid="${_PIDS[$_i]}"
    if wait "$_pid"; then
      echo "[m5-test]   片 $_i ✅"
    else
      _rc=1
      echo "[m5-test]   片 $_i ❌ 失败 · 片输出 $_WORK/shard-${_i}.out · TAP 日志 ${_LOGS[$_i]}" >&2
      tail -n 30 "${_LOGS[$_i]}" 2>/dev/null | sed "s/^/[片 $_i] /" >&2 || true
    fi
  done

  # ⑤ 汇总 + 回填实测耗时（回填失败只告警，绝不改变判定结果）
  local _tp=0 _tf=0 _ts=0 _p _f2 _s2
  for _LOG in "${_LOGS[@]}"; do
    _p="$(grep -m1 -E '^# pass ' "$_LOG" 2>/dev/null | awk '{print $3}')"
    _f2="$(grep -m1 -E '^# fail ' "$_LOG" 2>/dev/null | awk '{print $3}')"
    _s2="$(grep -m1 -E '^# skipped ' "$_LOG" 2>/dev/null | awk '{print $3}')"
    _tp=$((_tp + ${_p:-0})); _tf=$((_tf + ${_f2:-0})); _ts=$((_ts + ${_s2:-0}))
  done
  echo "[m5-test] ④ 分片汇总：pass=${_tp} fail=${_tf} skipped=${_ts}（片数=${#_LOGS[@]}）"
  MP_PASSED="$_tp"; MP_FAILED="$_tf"; MP_SKIPPED="$_ts"
  "$NODE" "$REPO_ROOT/scripts/mp_shard_plan.mjs" backfill "$_MP_COST_CACHE" --n-shards="$MP_SHARD" "${_LOGS[@]}" \
    || echo "[m5-test] ⚠️ 成本表回填未完成（不阻塞判定，下一轮继续轮转）" >&2
  MP_EXIT="$_rc"   # 让 EXIT trap 写进注册表的 exit_code 与分片真实判定一致
  rm -rf "$_WORK"
  return $_rc
}

# ── 建库：分片主进程只确保模板库（MP_SKIP_CLONE=1），各片自己克隆 ──────
if [ "$MP_SHARD" -gt 1 ]; then export MP_SKIP_CLONE=1; fi
_mp_prepare_db || exit 1
unset MP_SKIP_CLONE

if [ "$MP_SHARD" -gt 1 ]; then
  _mp_shard_main
  exit $?
fi

# ── 跑测试（单进程全量 + 每文件独立子进程隔离）──────────────────────────
# 默认 isolation=process：每个 .test.js fork 独立 node 子进程 → 组件注册表 / exparser / global 互不污染。
# 实测 isolation=none 下 199+ 测试崩（全局注册跨文件污染），故保持 process。
echo "[m5-test] 单轨 MySQL · TESTS=${#TESTS[@]} 文件"
# 成本采集（2026-10-11 建档；标记源同批迁到 cost-mark.mjs，见下）：MP_COST_MARK 指到
# 「片日志 + .cost.tsv」，由 tests/miniprogram/cost-mark.mjs 在每个测试文件子进程里
# 写 S/E 两行标记（该文件头有完整论证）。
# 为什么标记不能打在 harness.js（第十一批更正第十批 §19.2 戊 的机制判断）：
#   harness 顶层那段的成本面＝「require harness.js 的文件」全集，盘上 159 支只有 156 支
#   require 它 ⇒ 剩下 3 支永不入表、每轮按未知成本走轮转。改为 --import 预加载后
#   对**全部**被测文件生效（探针实证：--import 只在 node fork 的文件子进程里执行，
#   父进程不加载；NODE_TEST_CONTEXT=child-v8；--test-force-exit 下 process.on('exit') 仍跑）。
# 两个替代通路早已被真跑证伪，勿再尝试：
#   ① 扁平 TAP 的 `# Subtest:` 后是用例名、无文件级嵌套（审计 §9.10）；
#   ② node reporter 事件的 `data.file` 因用例由 harness 的 stest 包装创建而恒等于
#      harness.js（4 文件 / 11 例实测全部记成 harness.js）。
# 未设 MP_COST_MARK 时 cost-mark.mjs 整段静默（串行手跑零副作用）。
MP_COST_MARK="$_MP_LOG.cost.tsv" "$NODE" --import "$TSX_LOADER" \
  --import "file:///${REPO_ROOT_WIN}/tests/miniprogram/cost-mark.mjs" \
  --test-concurrency=1 --test-isolation=process --test-force-exit --test-reporter=tap \
  --test "${TESTS[@]}" >"$_MP_LOG" 2>&1
MP_EXIT=$?
MP_PASSED="$(grep -m1 -E '^# pass ' "$_MP_LOG" 2>/dev/null | awk '{print $3}')"; [ -z "$MP_PASSED" ] && MP_PASSED=null
MP_FAILED="$(grep -m1 -E '^# fail ' "$_MP_LOG" 2>/dev/null | awk '{print $3}')"; [ -z "$MP_FAILED" ] && MP_FAILED=null
MP_SKIPPED="$(grep -m1 -E '^# skipped ' "$_MP_LOG" 2>/dev/null | awk '{print $3}')"; [ -z "$MP_SKIPPED" ] && MP_SKIPPED=null
cat "$_MP_LOG"

exit $MP_EXIT
