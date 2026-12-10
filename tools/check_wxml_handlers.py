#!/usr/bin/env python3
"""WXML 事件绑定 ↔ 页面方法存在性 + 渲染边界守卫（A=0 固化 + L4 补闸，2026-08-21）。

串两件事：
  1. A 类硬 bug（scripts/check-wxml-handlers.js）：WXML bind*/catch* handler 无对应页面方法
     = 用户点下去直接报错。用 harness 运行时判定（天然穿透 Behavior），A=0 固化防回潮。
  2. L4 渲染边界（scripts/check-wxml-render.js）：全量页面 simulate 渲染，失败页必须登记
     guards.yaml `rendering.simulate_fail_exempt`，否则 FAIL。

用法：
  python tools/check_wxml_handlers.py            # 跑两个守卫（自建自拆测试库）
  python tools/check_wxml_handlers.py --a-only   # 只跑 A 类＋范围外棘轮（跳过 L4 渲染）
  python tools/check_wxml_handlers.py --snapshot-extra  # 重建范围外棘轮基线（R6 乙，会写盘）
  python tools/check_wxml_handlers.py --prepare-db      # 只建库并打印 WXML_DB=<名>，不检查不拆库
  python tools/check_wxml_handlers.py --reuse-db <名>   # 复用已就绪库跑守卫（不建不拆不登记）
  python tools/check_wxml_handlers.py --drop-db <名>    # 拆库并按库名回填注册表

测试库生命周期（成本口径）：`migration:run` 单次约 5.6 s，占一次调用的大头。
自建自拆路径每次调用都付一遍；`--prepare-db` + 多次 `--reuse-db` + `--drop-db` 让一组
检查共用一次迁移（tests/test_wxml_handlers.py 走此路径）。
"""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path as _Path
from urllib.request import pathname2url as _pathname2url


def path_to_file_url(p: str) -> str:
    """绝对路径 → file:// URL（node 的 import 只吃 URL；Windows 反斜杠须转正斜杠）。

    不用 stdlib `pathlib.as_uri`：它要求绝对路径且在 Windows 上盘符处理与 node 有差异。
    """
    return "file:///" + _pathname2url(_Path(p).as_posix()).lstrip("/")

# Windows 管道下 stdout/stderr 默认 cp936：本文件 print 的 ✅❌⏭ 会 UnicodeEncodeError，且下游 node
# 输出（224/237 打点的 ⏭ 等）按 locale 解码会 UnicodeDecodeError 掩盖真实报错——统一 UTF-8。
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _node():
    """探测 node 可执行路径（优先托管版本中的最高版本，回退系统 node）。

    不硬编码盘符与版本号：用 $HOME 相对展开 + 目录扫描 + shutil.which 探测，
    满足工程纪律手册 §三「无硬编码绝对路径」铁律（tests/test_architecture.py 守卫）。

    2026-08-29 修复：原实现硬编码版本号白名单（"22.22.2"/"20.18.0"），而托管目录实际名
    为 `22.22.2-2`（带构建后缀）→ 探测 miss 静默回退系统 node 20.18.0 → 该版本不支持
    require(ESM)，jsdom 依赖链 html-encoding-sniffer → @exodus/bytes 抛 ERR_REQUIRE_ESM，
    L4 渲染守卫崩溃（pre-commit 恒定 1 红）。改为扫描 versions/ 取最高可用版本，
    根治「托管版升级或改名即失真」。
    """

    def _ver_key(name):
        # 目录名形如 22.22.2-2 / 20.18.0；取首个 "-" 之前的数字段做版本排序键
        parts = re.findall(r"\d+", name.split("-")[0])
        return tuple(int(p) for p in parts) if parts else (0,)

    versions_dir = os.path.join(
        os.path.expanduser("~"), ".workbuddy", "binaries", "node", "versions"
    )
    cands = []
    if os.path.isdir(versions_dir):
        for name in os.listdir(versions_dir):
            # 排除安装中的临时目录（*.installing.*.__extract_temp__）
            if "installing" in name or "__extract_temp__" in name:
                continue
            for exe in ("node.exe", "node"):
                p = os.path.join(versions_dir, name, exe)
                if os.path.exists(p):
                    cands.append((_ver_key(name), p))
    if cands:
        cands.sort(key=lambda x: x[0], reverse=True)
        return cands[0][1]
    return shutil.which("node") or "node"


def _load_server_env():
    """读取 server/.env 的键值（守卫进程 cwd=仓库根，dotenv 默认只在 cwd 找 .env，
    找不到时 Ignitor boot 的 DB_HOST/DB_USER 等为空 → mysql2 以空用户连 127.0.0.1 抛
    ER_ACCESS_DENIED_ERROR（2026-09-02 全量切 MySQL 后桥连 Lucid db，env 缺失必炸）。
    与 scripts/run-miniprogram-tests.sh 的 _env_db 同口径（剥引号，忽略注释）。"""
    env = {}
    p = os.path.join(ROOT, "server", ".env")
    if not os.path.isfile(p):
        return env
    for line in open(p, encoding="utf-8"):
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        env[k] = v
    return env


def _env_for_reuse(se, dbname):
    """按给定库名构造桥运行 env（白名单测试库指向 + tsx 配置）。

    单一口径：自建自拆路径（`_prepare_test_db`）与复用路径（`--reuse-db`）共用本函数，
    防两处 env 组装漂移。
    """
    env = dict(os.environ)
    env.update({
        "DB_HOST": se.get("DB_HOST", "127.0.0.1"),
        "DB_PORT": str(se.get("DB_PORT", "3306")),
        "DB_USER": se.get("DB_USER", "root"),
        "DB_PASSWORD": se.get("DB_PASSWORD", ""),
        "DB_DATABASE": dbname,
        "SERVER_DIR": os.path.join(ROOT, "server"),
        "TSX_TSCONFIG_PATH": os.path.abspath(os.path.join(ROOT, "server", "tsconfig.json")),
    })
    return env


def _arg_value(flag):
    """取 `--flag value` 形式参数的 value；未给出返回 None。"""
    if flag in sys.argv:
        i = sys.argv.index(flag)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return None


def _run_db_script(node, script, server_dir, env, timeout=180):
    """经 node -e 执行一段 MySQL 脚本（仓库根无 mysql 驱动，server/node_modules 有 mysql2）。

    幂等封装 stderr/stdout 合并返回 (returncode, output)。
    """
    r = subprocess.run(
        [node, "-e", script], capture_output=True, text=True,
        encoding="utf-8", errors="replace",
        cwd=server_dir, env=env, timeout=timeout,
    )
    return r.returncode, r.stdout + r.stderr


def _run_db_script_ts(node, script, server_dir, env, timeout=300):
    """经 node + tsx loader 执行一段**可 import .ts 源码**的脚本（2026-10-11 效率批）。

    与 `_run_db_script` 的唯一区别是带 `--import <tsx loader>`：模板克隆走
    `server/database/seeder_lib/template_schema.ts`，是 TS 源码（仓库不在 server 编译产物里，
    只有 `tsx` 能直接 import）。裸 `node -e` 会在 ESM 解析阶段报 ERR_MODULE_NOT_FOUND。
    """
    r = subprocess.run(
        [node, "--import", _tsx_loader(), "-e", script], capture_output=True, text=True,
        encoding="utf-8", errors="replace",
        cwd=server_dir, env=env, timeout=timeout,
    )
    return r.returncode, r.stdout + r.stderr


def _run_db_script_argv(node, script, server_dir, env, args, timeout=180):
    """执行需要 argv 的 MySQL 脚本（在 `_run_db_script` 之上正确传参）。

    ★ 2026-09-16 修复的历史坑：原实现写成

        _run_db_script(node, register_script + " " + " ".join(map(str, args)), ...)

    而 `_run_db_script` 走的是 `node -e <script>`——**实参被并进被求值的源码**，
    不再是 process.argv。结果 `node -e "<js> 55912 wxml linux test_wxml_xxx …"` 直接
    `SyntaxError: Unexpected identifier 'wxml'`，而两段脚本的 catch 都是 `process.exit(0)`
    （登记处还额外有「不阻塞守卫」注释、rc2 被完全忽略），于是**登记与 finalize 回填两步
    从未真正执行过** → `test_wxml_*` 库在 `test_run_registry` 里**永远没有登记行** →
    并发侧孤儿清理的 `!reg`（无登记行=孤儿）分支必然 DROP 它 → `migration:run` 报
    `Unknown database 'test_wxml_*'`（2026-09-14 首次实证、2026-09-16 复现的随机假红）。

    正解：在源码前注入 `process.argv = [...]`（值用 JSON 字面量，天然转义引号/换行/空格，
    杜绝拼接注入）。
    """
    prologue = (
        "process.argv = [process.argv[0], process.argv[1], "
        + ", ".join(json.dumps(str(a)) for a in args)
        + "];\n"
    )
    return _run_db_script(node, prologue + script, server_dir, env, timeout=timeout)


def _prepare_test_db(se):
    """建独立白名单测试库并跑迁移（wxml 守卫的 resetDb 会全表 DELETE，绝不可指向开发库 app）。

    MySQL 全量切轨（2026-09-02）后桥的 truncateAll 对 DB_DATABASE 指向的库全表清空；
    守卫必须落到 test_ 前缀白名单库（同 run-miniprogram-tests.sh 护栏），进程收尾 DROP。

    2026-09-05 接入 test_run_registry：建库后立即 INSERT 一条 run 记录（suite='wxml'），
    main() finally 里 finalize 回填 end_at/exit_code/db_cleaned。进程崩溃时 bootstrap.ts /
    run-miniprogram-tests.sh 的孤儿清理（SHOW DATABASES LIKE 'test\\_%'）也能兜底——
    2026-10-02 起该清理按间隔节流（默认 6h 一次，见 helpers.orphanGcDue），要立刻收一次残库
    用显式入口 `ORPHAN_GC=force node scripts/…` 或重跑任一测试轨；刚建的库一律先过建库年龄门，
    不会再被并发侧当作孤儿收掉。
    """
    import random

    dbname = "test_wxml_%08x" % random.getrandbits(32)
    node = _node()
    server_dir = os.path.join(ROOT, "server")
    pid = os.getpid()
    start_at = int(subprocess.run(
        [node, "-e", "process.stdout.write(String(Date.now()))"],
        capture_output=True, text=True,
        encoding="utf-8", errors="replace",
    ).stdout or 0)
    env_tag = "windows" if os.name == "nt" else "linux"

    base_env = _env_for_reuse(se, dbname)

    # 1) 先向 test_run_registry 登记（suite='wxml'，进程崩溃时仍可被孤儿清理兜底）
    #
    # ★  修复：顺序必须是「先登记、后建库」（与本函数原实现相反）。
    #   并发侧（server/tests/bootstrap.ts ③.2 / scripts/run-miniprogram-tests.sh _mp_reg）的孤儿清理
    #   按 SHOW DATABASES LIKE 'test\\_%' 扫描，**同样命中 test_wxml_ 前缀的库**，且对「查不到登记行」的库
    #   一律 DROP（其语义假设是「进程崩了没写注册表」）。原实现先 CREATE DATABASE、再起子进程登记，
    #   两步之间有 ~1s 窗口，刚建的库会被并发清理判成无主孤儿清掉 → 随后 migration:run 报
    #   Unknown database 'test_wxml_*'（首次实证、 同一根因复现，均表现为随机假红、
    #   清理的 !reg 分支再也打不到本套件的库。登记失败则抛错且不建库（否则又产生无保护的库）。
    #   （效率审计 P4③）后又叠了两层：扫库本身按间隔节流（不再每轮起跑都扫）、
    #   且任何 DROP 候选（含判死的）都要先过建库年龄门——本处「先登记后建库」仍是主防线，别撤。
    register_script = r"""
const mysql = require('mysql2/promise')
;(async () => {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD } = process.env
  const [pid, suite, env, dbName, startAt] = process.argv.slice(2)
  const c = await mysql.createConnection({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, multipleStatements: true })
  await c.query('CREATE DATABASE IF NOT EXISTS `test_run_registry` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
  await c.query(`CREATE TABLE IF NOT EXISTS test_run_registry.test_runs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY, pid INT NOT NULL, suite VARCHAR(32) NOT NULL,
    env VARCHAR(16) NOT NULL, db_name VARCHAR(64), db_cleaned BOOLEAN DEFAULT FALSE,
    port INT, server_pid INT, start_at BIGINT NOT NULL, end_at BIGINT, duration_ms BIGINT,
    passed INT, failed INT, skipped INT, errors TEXT, exit_code INT, log_path VARCHAR(256),
    UNIQUE KEY uniq_pid_suite (pid, suite), INDEX idx_start (start_at), INDEX idx_db (db_name)
  ) ENGINE=InnoDB`)
  await c.query(`INSERT INTO test_run_registry.test_runs (pid, suite, env, db_name, start_at)
    VALUES (?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE end_at=NULL, duration_ms=NULL, db_cleaned=FALSE,
      exit_code=NULL, errors=NULL, log_path=NULL`,
    [Number(pid), suite, env, dbName, Number(startAt)])
  await c.end()
  console.log('registered wxml ' + dbName)
})().catch((e) => { console.error('[wxml registry] register 失败（阻塞守卫：无登记行的库会被并发孤儿清理误删）: ' + e.message); process.exit(1) })
"""
    rc2, out2 = _run_db_script_argv(node, register_script, server_dir, base_env,
                                    [pid, "wxml", env_tag, dbname, start_at])
    if rc2 != 0:
        raise RuntimeError(
            "wxml 守卫登记测试库失败（不继续建库——无登记行的库会被并发孤儿清理判为无主孤儿 DROP）：\n"
            + out2[-2000:]
        )

    # 2) DROP + CREATE 测试库（白名单语义：库名恒为 test_wxml_*）
    create_script = r"""
const mysql = require('mysql2/promise')
;(async () => {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_DATABASE } = process.env
  const c = await mysql.createConnection({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, multipleStatements: false })
  if (!/^test_wxml_/.test(DB_DATABASE)) { throw new Error('拒绝重建非白名单库: ' + DB_DATABASE) }
  await c.query('DROP DATABASE IF EXISTS `' + DB_DATABASE + '`')
  await c.query('CREATE DATABASE `' + DB_DATABASE + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
  await c.end()
  console.log('created ' + DB_DATABASE)
})().catch((e) => { console.error(e); process.exit(1) })
"""
    rc, out = _run_db_script(node, create_script, server_dir, base_env)
    if rc != 0:
        raise RuntimeError("wxml 守卫建测试库失败：\n" + out[-2000:])

    # 3) 建表（**模板库克隆** `cloneFromTemplate`，效率批）
    #
    # ★ 为什么不再 `ace.ts migration:run`：本守卫只对 `harness.resetDb()` 的
    #   `TestDb.clear()`（全表 truncate）有意义，而 clear 只要求**表结构存在**、不读任何行。
    #   migration:run 除建 137 张表外还灌 seed 基线数据（users 8 / roles 4 / teams 5 /
    #   实测成本：migration:run ≈ 5.0–5.6 s，模板克隆 137 表 ≈ 0.59 s（8–9×）。
    #
    # ★ 为什么复用现成机制而非自研 CREATE TABLE LIKE：项目已有
    #   `server/database/seeder_lib/template_schema.ts`（Japa 测试引导与 adonis-bridge
    #   resetDb 的既有消费方，23.7 s → 1.6 s）。它已解决三个自研必踩的坑：
    #     ① CREATE TABLE LIKE **不复制外键**（app 有 147 个 FK）——它按 INFORMATION_SCHEMA
    #        聚合成 ~64 条 ALTER 显式重建，否则测试库永久失去引用完整性校验；
    #        漏了会让业务链路静默降级；
    #     ③ STRUCT/SEED/KEEP 三项 SHA256 对 canon.d/data.collections.yaml 与迁移源做漂移检测，
    #        不匹配自动 rebuild——故「克隆」不会悄悄落后于迁移。
    #   按项目《框架能力优先开发规范》，已有能力一律优先，不另起炉灶。
    #
    # ★ 与 migration 路径的判据等价性：两者都产出同一 schema 的全表结构；migration 多出的
    #   seed 行对本守卫不可见（check-wxml-handlers.js / check-wxml-render.js 均不查库，
    #   harness 的 `database: () => global.__db` 是内存桩）。守卫判据（A=0 存在性 +
    #   L4 渲染边界）完全不变。
    # 路径注入而非硬编码：`node -e` 的 import 基准不是 cwd（node 文档：`-e` 下的相对
    # import 抛 ERR_UNSUPPORTED_DIR_IMPORT），故用 pathToFileURL 生成绝对 file:// URL。
    _tpl_url = path_to_file_url(os.path.join(server_dir, "database", "seeder_lib", "template_schema.ts"))
    # `process.exit(0)` 不是可选的：cloneFromTemplate 内部 mysql2 连接池留有活动句柄，
    # clone 完成后 node 不会自然退出（实测：clone 本体 1.07 s，进程却挂到
    # 180 s timeout 才被 kill）。它是给 Japa 进程内调用设计的，本工具是子进程调用，
    # 必须显式收口——否则「建库」这段会把整个守卫的墙钟拖到超时。
    clone_script = (
        "const { cloneFromTemplate } = await import(%r)\n"
        "const r = await cloneFromTemplate(process.env.DB_DATABASE)\n"
        "console.log('cloned ' + process.env.DB_DATABASE + ' tables=' + r.tables"
        " + ' fk=' + r.fkAdded + ' in ' + r.elapsed + 'ms')\n"
        "process.exit(0)\n" % _tpl_url
    )
    r = _run_db_script_ts(node, clone_script, server_dir, base_env)
    if r[0] != 0:
        raise RuntimeError("wxml 守卫克隆模板建表失败：\n" + r[1][-2000:])
    # 兜底断言：克隆是「守卫能跑」的前提，库/表缺失会以难懂的 ENOENT 形式炸在后面，
    # 这里点名报，避免把建表失败误读成守卫判据红。
    verify_script = r"""
const mysql = require('mysql2/promise')
;(async () => {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_DATABASE } = process.env
  const c = await mysql.createConnection({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD })
  const [rows] = await c.query(
    'SELECT COUNT(*) n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = "BASE TABLE"', [DB_DATABASE])
  await c.end()
  if (!rows[0].n) { throw new Error('克隆后表数为 0：' + DB_DATABASE) }
  console.log('tables=' + rows[0].n)
})().catch((e) => { console.error(e); process.exit(1) })
"""
    rv, outv = _run_db_script(node, verify_script, server_dir, base_env)
    if rv != 0:
        raise RuntimeError("wxml 守卫建表校验失败：\n" + outv[-2000:])

    # 3) 清理脚本（DROP 白名单测试库；进程退出前兜底调一次）
    drop_script = r"""
const mysql = require('mysql2/promise')
;(async () => {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_DATABASE } = process.env
  if (!/^test_wxml_/.test(DB_DATABASE)) process.exit(0)
  const c = await mysql.createConnection({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, multipleStatements: false })
  await c.query('DROP DATABASE IF EXISTS `' + DB_DATABASE + '`')
  await c.end()
})().catch(() => process.exit(0))
"""

    # 4) finalize 脚本（注册表回填 end_at/exit_code/db_cleaned）
    finalize_script = r"""
const mysql = require('mysql2/promise')
;(async () => {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD } = process.env
  const [pid, suite, dbName, startAt, exitCode, errors] = process.argv.slice(2)
  const endAt = Date.now()
  const c = await mysql.createConnection({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, multipleStatements: true })
  await c.query('DROP DATABASE IF EXISTS `' + dbName + '`').catch(() => {})
  await c.query(
    `UPDATE test_run_registry.test_runs
     SET db_cleaned=TRUE, end_at=?, duration_ms=?, exit_code=?, errors=?
     WHERE pid=? AND suite=?`,
    [endAt, endAt - Number(startAt), Number(exitCode), errors || '', Number(pid), suite]
  )
  await c.end()
})().catch(() => process.exit(0))
"""

    reg_ctx = {
        "node": node, "server_dir": server_dir,
        "pid": pid, "dbname": dbname, "start_at": start_at, "env_tag": env_tag,
        "env": dict(base_env),
        "finalize_script": finalize_script,
    }
    return base_env, drop_script, reg_ctx


def _drop_db(se, dbname):
    """`--drop-db <name>`：拆白名单测试库并按库名回填注册表（复用路径的 teardown 入口）。

    与自建自拆路径的 finalize 分工不同：那条按 `(pid, suite)` 回填，因为建库与拆库在同一进程；
    复用路径的建库（`--prepare-db`）与拆库（本函数）是两个进程、pid 不同，故按 `db_name` 回填。
    `exit_code` 留空——复用路径一个库服务多次检查，无单一退出码。
    """
    if not dbname.startswith("test_wxml_"):
        sys.stderr.write("拒绝拆非白名单库：%s\n" % dbname)
        return 2
    script = r"""
const mysql = require('mysql2/promise')
;(async () => {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_DATABASE } = process.env
  if (!/^test_wxml_/.test(DB_DATABASE)) { console.error('拒绝拆非白名单库: ' + DB_DATABASE); process.exit(2) }
  const c = await mysql.createConnection({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, multipleStatements: true })
  await c.query('DROP DATABASE IF EXISTS `' + DB_DATABASE + '`').catch(() => {})
  await c.query(
    'UPDATE test_run_registry.test_runs SET db_cleaned=TRUE, end_at=? WHERE db_name=? AND suite=?',
    [Date.now(), DB_DATABASE, 'wxml']
  ).catch(() => {})
  await c.end()
  console.log('dropped ' + DB_DATABASE)
})().catch((e) => { console.error(e.message); process.exit(1) })
"""
    _run_db_script(_node(), script, os.path.join(ROOT, "server"), _env_for_reuse(se, dbname))
    return 0


def _bridge_run_env():
    """守卫脚本需要的 env：tsx 转译配置 + 白名单测试库指向（桥走同步 all/seed/clear）。

    2026-09-02 全量切 MySQL：桥（process.env 读 config/database.ts）需要 DB_HOST/DB_PORT/
    DB_USER/DB_PASSWORD/DB_DATABASE 指向**独立白名单测试库**（resetDb 全表 DELETE 危险，
    绝不可指向开发库 app）。守卫是 pytest 子进程，无 run-miniprogram-tests.sh 的 env 注入，
    故在此读 server/.env 兜底 + 动态建 test_wxml_* 库 + 跑迁移，进程收尾 DROP。
    """
    env = dict(os.environ)
    env["TSX_TSCONFIG_PATH"] = os.path.abspath(
        os.path.join(ROOT, "server", "tsconfig.json")
    )
    se = _load_server_env()
    for k in ("DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD"):
        if not env.get(k) and se.get(k) is not None:
            env[k] = se[k]
    env["NODE_ENV"] = "test"
    return env


def _tsx_loader():
    """tsx loader 的 file:// URL（node --import 只吃 URL；Windows 反斜杠须转正斜杠）。"""
    p = os.path.join(ROOT, "server", "node_modules", "tsx", "dist", "loader.mjs")
    return "file:///" + os.path.abspath(p).replace("\\", "/")


def _run(script, env=None, args=()):
    # M5 单轨后桥为 .mts + Adonis legacy 装饰器（@inject 等），裸 node 原生
    # 类型剥离不支持 legacy 装饰器 → fold 容器读不到构造元数据 → 必抛
    # `Cannot construct "[class Database]"`。须带 --import tsx loader 转译启动；
    # env 必须指向已迁移的独立白名单测试库（main 里由 _prepare_test_db 就绪），
    # 否则 resetDb/truncateAll 落到开发库（全量切 MySQL 后必炸）。
    r = subprocess.run(
        [
            _node(),
            "--import", _tsx_loader(),
            os.path.join(ROOT, "scripts", script),
            *args,
        ],
        capture_output=True, text=True, cwd=ROOT, timeout=180,
        encoding="utf-8", errors="replace",
        env=env if env is not None else _bridge_run_env(),
    )
    return r.returncode, r.stdout + r.stderr


SNAP_EXTRA = "--snapshot-extra" in sys.argv

# --ghost="<relkey>|<handler>"（可重复）：原样透传给 check-wxml-handlers.js，
# 让「守卫的守卫」反证不必再真写盘（详见该脚本顶部的注释）。不传 ⇒ 无副作用。
GHOST_ARGS = tuple(a for a in sys.argv if a.startswith("--ghost="))


def _run_checks(test_env, a_only, db_cleanup=None):
    """跑 A 类（+ 可选 L4）。db_cleanup 给定时负责收尾拆库与注册表回填。

    自建自拆路径传 `(drop_script, reg_ctx)`；复用路径传 None——库的建与拆由调用方管，本函数不碰。
    """
    _exit_code = 0
    _errors_summary = ""

    def _cleanup():
        if not db_cleanup:
            return
        drop_script, reg_ctx = db_cleanup
        try:
            _run_db_script(reg_ctx["node"], drop_script,
                           reg_ctx["server_dir"], reg_ctx["env"])
        except Exception:
            pass

    def _finalize_registry():
        """回填 test_run_registry：DROP 库 + UPDATE db_cleaned/end_at/exit_code/errors。"""
        if not db_cleanup:
            return
        _drop_script, reg_ctx = db_cleanup
        try:
            args = [
                reg_ctx["pid"], "wxml", reg_ctx["dbname"], reg_ctx["start_at"],
                _exit_code, _errors_summary.replace("\n", " | "),
            ]
            _run_db_script_argv(reg_ctx["node"], reg_ctx["finalize_script"],
                                reg_ctx["server_dir"], reg_ctx["env"], args)
        except Exception:
            pass

    try:
        code_a = _run("check-wxml-handlers.js", test_env,
                      (("--snapshot-extra",) if SNAP_EXTRA else ()) + GHOST_ARGS)
        print("[A 类存在性守卫]")
        print(code_a[1].strip())
        if code_a[0] != 0:
            _exit_code = code_a[0]
            _errors_summary = code_a[1]
            return code_a[0]

        if a_only:
            print("✅ WXML handler 存在性守卫通过（A=0）")
            return 0

        code_r = _run("check-wxml-render.js", test_env)
        print("\n[L4 渲染边界守卫]")
        print(code_r[1].strip())
        if code_r[0] != 0:
            _exit_code = code_r[0]
            _errors_summary = code_r[1]
            return code_r[0]

        print("\n✅ WXML handler 守卫全通过（A=0 存在性 + L4 边界登记）")
        return 0
    finally:
        _cleanup()
        _finalize_registry()


def main():
    a_only = "--a-only" in sys.argv
    # MySQL 全量切轨后桥连库里 resetDb 会全表 DELETE → 必须指向独立白名单测试库
    se = _load_server_env()

    # ── 复用路径（tests/test_wxml_handlers.py 用）：一次建库、多次复用 ──
    # 动机：migration:run 单次约 5.6 s，而测试里 5 次调用各建一次库＝白付 4 次迁移。
    # 三模式分工：--prepare-db 建库并打印库名（不检查、不拆库）／--reuse-db <名> 复用已就绪库
    # （不建、不拆、不登记）／--drop-db <名> 拆库并按库名回填注册表。
    reuse_db = _arg_value("--reuse-db")
    if reuse_db is not None:
        return _run_checks(_env_for_reuse(se, reuse_db), a_only)

    if "--prepare-db" in sys.argv:
        _env, _drop_script, reg_ctx = _prepare_test_db(se)
        print("WXML_DB=%s" % reg_ctx["dbname"])
        return 0

    drop_db = _arg_value("--drop-db")
    if drop_db is not None:
        return _drop_db(se, drop_db)

    # ── 默认路径：自建自拆（单次调用口径不变）──
    test_env, drop_script, reg_ctx = _prepare_test_db(se)
    return _run_checks(test_env, a_only, (drop_script, reg_ctx))


if __name__ == "__main__":
    sys.exit(main())