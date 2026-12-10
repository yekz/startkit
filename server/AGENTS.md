# server 域 · AI 指令

> 本文件不依赖宿主自动注入。按根 `AGENTS.md` 3.1 索引读取。

> 触发条件：改 `server/**`、跑 Japa、跑根守卫、改库结构、诊断测试假红。
> 改本域文件前，先读本文件。
> 铁律条文的唯一权威源仍是 `docs/system/工程纪律手册.md`。本文件只放环境事实。

## 一、恒真约束

1. 跑 server 域命令前，先切 Node v24。
2. 装包必须带 `--install-links=true`。否则 `@app/common` 落成软链，打包不认。
3. 跑 Japa 与小程序桥测试必须关沙箱。
4. 跑 `tools/*.py` 必须用托管 venv 的 python。默认 python3 没有 pyyaml。
5. 长时测试一律前台跑。后台任务拿不到沙箱豁免。
6. 发布脚本禁放后台任务。
7. 判回归前先排除环境噪声。先做基线对照或复跑。
8. 改库结构走迁移命令。禁手改 `server/database/schema.ts`。
9. 换机或新建 worktree 后，先跑 `bash scripts/bootstrap-dev.sh`。禁直接跑测试。

### 编码前必读

改 `server/**` 代码前，先执行两步。这一步是命令，不是建议。

1. 读 `server/tsconfig.json`。本域没有 eslint 配置。`npm run lint` 实为 `tsc --noEmit`。
2. 读一份同域现有文件：`server/app/api/action-body.ts`。

- 代码规范条文见 `docs/system/工程纪律手册.md` §三。
- Lucid preload 优先的写法见 `docs/system/工程纪律手册.md` §三 3.7。
- 把本次改动会命中的类型约束写进根 `AGENTS.md` 1.4 闸 3 的完成定义。
- 写完代码跑 `cd server && npm run lint`。

## 二、Node 与依赖

- `server/package.json` 的 engines 强制 `node >=24.0.0`。跑 server 域命令前，须切到满足 engines 的 node。
- PATH 里的 node 不一定满足 engines。本机选中的 node 由 `bash scripts/bootstrap-dev.sh --check` 打印（它按 `NODE_BIN`、PATH、`~/.nvm` 多候选探测 >=24 的 node）。环境可疑先跑它。
- `@app/common` 是 `file:` 本地依赖。装包必须 `npm install --install-links=true`。
- `server/node_modules` 缺失时，`node --import tsx tests/run_japa.ts` 报 `ERR_MODULE_NOT_FOUND: Cannot find package 'tsx'`。修复：`cd server && npm install --install-links=true`。

## 三、数据库

- server 走 MySQL。连接配置在 `server/.env`，模板是 `.env.example`。
- 改库结构用 `npm run make:migration` 加 `npm run migration:run`。
- `server/database/schema.ts` 是生成物，禁手改。
- `canon_orchestrator --all` 不重生成 `schema.ts`。
- 改 canon 列后，须再跑一次 `migration:run`。漏跑会静默陈旧。守卫是 `tests/test_schema_ts_freshness.py`。

## 四、AI 会话内跑测试

### 4.1 沙箱

- Japa 与小程序桥测试必须关沙箱跑。Bash 工具用 `dangerouslyDisableSandbox`。
- 根因：AdonisJS 启动时 `emitRouteTypes` 要写 `.adonisjs/` 路由类型文件。沙箱文件 shim 拒绝写入。错误是 `CODEBUDDY_BROKER_DENY: Brokered file token refused: modify backup failed`。
- OTel 初始化加载 `bin/otel.ts`，耗时约 7.4 s。
- 冷启动从 14.8 s 涨到 20.6 s。它超过 `tests/bootstrap.ts` 的 `waitForHealth` 20 s 窗口。
- 症状：`Server 启动超时（20000ms）`。一个用例都跑不出来。
- 这个症状极易误判成「测试代码写错」。

### 4.2 python 解释器

- 默认 `python3` 没有 pyyaml。
- 跑 `tools/*.py` 须用装了 pyyaml 加 pytest 的解释器。涉及 `coverage_ratchet.py`、`canon_orchestrator.py` 等。
- macOS 路径：`~/.workbuddy/binaries/python/envs/default/bin/python3`。
- Windows 路径：`~/.workbuddy/binaries/python/envs/default/Scripts/python.exe`。
- `bash scripts/bootstrap-dev.sh --check` 会打印本机选中的解释器。
- 用错解释器会报 `ModuleNotFoundError: No module named 'yaml'`。
- 2026-10-16 Windows 实测：`canon_orchestrator --all` 的 component_demo 与 ssot_report 两步死于此。换 venv 解释器后 13 步全绿，rc=0。

### 4.3 pytest 残留污染

- 沙箱内跑 pytest 会留下「篡改型用例」的残留产物。
- 根因：`os.remove` 被文件 shim 静默吞掉。写入成功，删除无效。
- 典型受害者是 `tests/test_rules_registry.py::test_rules_archived_guard_not_shell`（G-R8）。
- 首轮若曾在沙箱内跑全量 pytest，四件根目录残留会让后续每一轮连锁假红。四件是 `_drift-自证.md`、`_drift-版本自证-ghost.md`、`_drift-版本自证-history.md`、`_drift-code-自证.ts`。
- 关沙箱重跑也躲不掉。design_canon、components、wxml_vars、watermark 家族会连锁假红。实测 14 failed 加 90 errors，单跑全部 63+ passed。
- 取证或重跑前，先执行清理命令。

```bash
python3 -c "import glob,os; [os.remove(p) for p in glob.glob('_drift-*')]"
```

- 勿用 `rm -f _drift-*`。zsh 在无匹配时会 abort 整条命令链。

### 4.4 后台任务

- `run_in_background` 的 Bash 拿不到沙箱豁免。前台才生效。
- 长时测试一律前台 `dangerouslyDisableSandbox`。否则会收获成片 `PermissionError`。实测 73 errors 全属此因，不是真失败。
- 第二种失效形态是写入静默落影子层。
- 症状：`open(p,'w')` 不报错。脚本照打「已同步／已更新／产物」。`DEPLOY SUMMARY` 全绿 exit 0。真盘一件没落。
- 2026-09-30 实测于后台跑的 `deploy.sh`。「体验版 1.0.1 上传成功」是假象。微信侧没有收到包。
- 发布与部署类脚本禁放后台任务。
- MP 发完必现查四件套。`miniprogram/version.ts`、`canon.d/deploy.yaml`、`.deploy-state/*.sha`、`outputs/upload-info-*.json` 须全存在且版本一致。
- SRV 侧判据：在现役 release 目录内 grep 到本批受控行。

### 4.5 pytest tmp 属主冲突

- `/private/var/folders/.../T/` 下 `pytest-of-root` 与 `pytest-of-unknown` 并存时，新建 tmp 会报 `PermissionError: EEXIST: mkdir '.../pytest-of-root'`。
- 症状是几个用例平白 ERROR。实测 `tests/test_deploy_mp_lib.py` 3 passed / 4 errors。它与被测代码零因果。
- 解法：显式 `--basetemp=scripts/tmp/pytest-tmp`。跑完删掉。恢复 7 passed。
- 判回归前先排除此项。

### 4.6 安全删除钩子

- `CODEBUDDY_SAFE_DELETE_ENABLED=1` 会让「同一会话内第二次」跑门禁时成片假红。
- 根因：对 `shutil.rmtree` 按 turn 限流，阈值 50。
- 受害者是 `finally` 里 rmtree 临时目录的「守卫的守卫」探针。涉及 `test_components.py::*_catches_violation`、`test_scroll_trap.py`、`test_wxml_vars.py::test_wxml_vars_guard_catches_violation`。
- 报错是 `SystemExit(1)` 加 `[safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]`。
- 特征是首次绿、二次红。易误判成回归。
- 处置：`export CODEBUDDY_SAFE_DELETE_ENABLED=0` 后再跑。门禁照跑，不是绕过。
- 复发标记 2026-11-08：同一会话第三次跑全量时命中。`6 failed` 落在 `test_wxml_vars.py` 与 `test_wxss_compile_guard.py`，耗时 `1137.01 s`。失败族单跑 `12 passed`，rc=0。关钩子后复跑全量 `2115 passed`，`394.83 s`，rc=0。判回归前先单跑失败族取证。

## 五、换机克隆后的环境准备

- 可执行的准备步骤、命令与 `.env` 口令注入的唯一权威源是 `docs/ops/部署与-onboarding.md`。本文件不复制命令。
- 首选 `bash scripts/bootstrap-dev.sh`。它幂等自愈。`--check` 只体检。
- 下表只列「缺了会伪装成代码故障的症状」。这些判据是 ops 文档未收录的。

| 缺失项 | 缺失症状（独有判据） |
|---|---|
| `canon.secrets.yaml` 不在 git | `tests/test_canon_recompile_safety.py::test_c2` 因 `os.stat` 抛 `FileNotFoundError` 恒红 |
| `docs/testing/覆盖矩阵报告.md` 缺失 | `tests/test_build_docs_engine.py` 两例恒红 |
| `server/.env` 不在 git | Japa 在 `tests/bootstrap.ts` 建 registry 连接时报 `Access denied` |
| `server/node_modules` 缺失 | 报 `Cannot find package 'tsx'` |
| 运行期临时目录四件套缺失 | 写相对路径 `tmp/` 的用例报 `ENOENT`。`git worktree add scripts/tmp/<name>` 失败 |

- 入库路线被守卫禁死。`tests/test_scratch_pointer_gate.py` 要求 `git ls-files scripts/tmp` 恒空。`tests/test_mp_shard_mode.py` 钉住 gitignore 整目录形态。这条是 ops 文档未收录的约束。
- 部分消费方已各自 `mkdir` 自愈：`p4_risk_guards.spec`、`run-miniprogram-tests.sh`、`gen_action_types.ts`、`migrate-schema.mjs`。
- 统一判据：新建 worktree、换机、环境可疑时，先补齐再跑测试。依赖与配置缺失会伪装成代码故障。

## 六、全量套件的假红判定纪律

- 多会话共享本机 MySQL 时，并行跑全量 Japa 或小程序套件会互删测试库。
- 典型症状：`RuntimeError: wxml 守卫迁移测试库失败 … Unknown database 'test_wxml_<hex>'`。
- 也可能整体 3–4 倍变慢，命中 Japa `runner.timeout`，报成片 `Test timeout`。
- 判回归前必须做基线对照或复跑。
- 基线用干净 HEAD 临时 worktree：`git worktree add scripts/tmp/<name> HEAD --detach`。
- 禁放 `/tmp/<name>`。macOS 的 `/tmp` 是 `/private/tmp` 符号链接。它会让 tsx 解析不到 `TSX_TSCONFIG_PATH`，MP 桥与 Japa 变成片 `Decorators are not valid here` 假红。
- 真实路径用 `scripts/tmp/<name>` 或 `/private/tmp/<name>`。
- 基线树须软链 `server/node_modules`，并拷 `server/.env`。`admin-web/node_modules` 同理软链。
- 实测同一改动首跑 3 例 `Test timeout`，复跑即 598 passed 全绿。基线同规模用例 280 ms，我方 209 ms，无性能回归。

## 七、指针

- 铁律全文：`docs/system/工程纪律手册.md`
- 提交前自觉回归清单：根 `AGENTS.md` 第一章
- 小程序域事实：`miniprogram/AGENTS.md`
- 脚本与部署域事实：`scripts/AGENTS.md`
