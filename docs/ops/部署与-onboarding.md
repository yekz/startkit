# 部署与 Onboarding（ops）

> **当前状态：本仓没有已部署环境。** 本项目是样例启动项目，用来复制起新项目。本文与 `deploy.sh`、`deploy-ecs.sh`、nginx 配置描述的是**长期有效的部署能力**。起新项目时照此部署，端点与 AppID 等易变值整体替换样例占位。
>
> ⚠️ **部署首选路径（2026-08-18 更新）**：日常发布请用一键脚本 `bash scripts/deploy.sh`（三端独立变更判定 + 可机读汇总），完整说明见 [一键部署](/ops/一键部署)。本文保留**底层手动步骤**供排障 / 新人上手参考。

> 面向：首次接手本项目的开发者 / AI。目标：30 分钟内把项目跑起来。
> 关联：[发布与回滚](/ops/发布与回滚)（发布/回滚/应急）、[故障排查](/ops/故障排查)（事故定位）。
> 本文件是「部署与环境」操作指南；**易变事实按域单源 = `canon.d/<域>.yaml`**（生产端点 `env.yaml`、AppID `project.yaml`、端口与体验版号 `deploy.yaml`），`canon.yaml` 仅为 `!include` 装配壳、不内联事实。改事实后跑 `python tools/validate_canon.py && python tools/build_docs.py --compile`（或统一走 `python3 tools/canon_orchestrator.py --all`）；完整环境参数（后端环境变量 / AI 模型）的当前权威值见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)（由 canon 自动生成 · 禁手改）；部署命令示例里的字面量以 canon 为准，禁止在别处复制维护。

## 零、新人第一天（线性路径）

> 第一次接手，按这条链走完即可在本地跑通并产出体验版；每步细节点对应文档。

1. **取代码 + 补齐生成物**：`git clone <canon.repo>` → `git pull` → `python -m pip install -r requirements.txt`（pyyaml / pytest 前置）→ `bash scripts/bootstrap-dev.sh`（装三端 node_modules、生成 `server/.env`、探测 MySQL；⑤b′ 自愈段按序跑 `python tools/canon_orchestrator.py --all`、`python scripts/gen_api_docs.py`、`python tools/gen_guard_roster.py`、`python tools/gen_migration_ledger.py`）→ 备好本机 MySQL（见第 3 步）后 `bash scripts/schema-gen-clean.sh`（净 scratch 库重生 `server/database/schema.ts`；无串味库也可 `cd server && npm run migration:run`）→ `python -m pytest tests/ -q`（守卫须全绿）。
   - **顺序硬约束**：pyyaml 先于所有 python 生成器；bootstrap 先于手工重编；`schema.ts` 再生须在 MySQL 可用之后且在 `pytest` 之前（freshness 守卫读磁盘产物）；冷启首跑若拿到半成品产物，再跑一次 `python tools/canon_orchestrator.py --all`。
   - **门禁已停用**（2026-11-04 老板裁定）：不再 `cp scripts/git-hooks/pre-commit`，提交按改动域自觉回归。详见 [docs/README](/README) 与 [测试体系全貌 §6](/testing/测试体系全貌)。
2. **小程序端跑起来**：微信开发者工具「导入项目」选 `miniprogram/` →「工具 → 构建 npm」→ 预览/真机（后端经 HTTP `POST /api` 调用）。详见 [运行环境 · 一](/ops/ENV_REFERENCE)。
3. **MySQL 本地开发环境**（server 端已迁移 MySQL 单连接，必须）：
   ```powershell
   # 启容器（只需第一次；Docker Desktop 开机自启后容器也会随 docker 自启 --restart unless-stopped）
   docker run -d --name mysql80 -p 3306:3306 -e MYSQL_ALLOW_EMPTY_PASSWORD=yes `
     -e TZ=Asia/Shanghai --restart unless-stopped mysql:8.0 `
     --default-authentication-plugin=mysql_native_password `
     --character-set-server=utf8mb4 --collation-server=utf8mb4_0900_ai_ci `
     --default-time-zone='+08:00'
   # 建库
   docker exec mysql80 mysql -uroot -e "CREATE DATABASE app CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
   # 复制模板并建表（两条路：① 推荐 `bash scripts/bootstrap-dev.sh`，口令自动从 canon.secrets.yaml 注入；
   # ② 手工 cp 后必须把 DB_PASSWORD 的占位假值换成本机 dev 库真值，否则 migration 必以 Access denied 假红）
   copy server\.env.example server\.env
   cd server && npm install && npm run migration:run
   # `migration:run` 读活库整份重生 server/database/schema.ts；产物已移出 git，clone 后该文件不存在，
   # 必须靠它（或 `bash scripts/schema-gen-clean.sh` 净 scratch 库）补齐，禁手改，且须先于 pytest。
   # 日常：npm test 会自动 DROP+CREATE japa_test 测试库，无需手动操作
   ```
   详见本文 §1.5 MySQL 本地开发环境。
4. **管理后台跑起来**：`cd admin-web && npm ci && npm run dev`（端口见 vite.config.ts，当前 http://localhost:5181）。详见 [运行环境 · 二](/ops/ENV_REFERENCE)。
5. **后端部署**：`bash scripts/deploy.sh`（三端独立变更判定 + 蓝绿切换；密钥不经该脚本——生产密钥在 ECS `shared/.env` 一次性配置，**无需手动重注 `QWEN_API_KEY`**）。详见 [一键部署](/ops/一键部署)。
6. **上传体验版**：PowerShell 调 `cli.bat upload`（命令见本文 五）；**上传即成为体验版**（2026-09-30 老板逐字纠正，无需任何手动选版动作），扫码账号须在体验成员名单内。
7. **自检**：过本文 六 清单。

## 一、环境概览（dev / prod 物理隔离）

- 部署环境：dev（本地 MySQL `app`）/ prod（ECS MySQL），物理隔离、表名无前缀（详见 [系统架构 §1.2](/architecture/系统架构)）。
- **dev / prod 物理隔离（零成本）**：同一套代码，dev 连本地 MySQL `app`、prod 连 ECS MySQL；隔离靠 `DB_DATABASE`（连接配置）区分，表名无前缀。

  | 环境 | 数据库 | 环境变量 | 用途 |
  |---|---|---|---|
  | dev | MySQL `app`（本地） | `ENV=test` | 开发自测 / 越权专项与集成测试（本仓无 CI，见 [测试体系全貌 §6](/testing/测试体系全貌)） |
  | prod | MySQL（ECS） | `ENV=prod` | 生产；手动触发 + 写操作全审计 |

- 小程序 AppID：{{project.appId}}（联调时再补 `miniprogram/project.config.json`）。
- 后台托管：admin-web 静态产物经 `deploy.sh` 上传 ECS（Nginx 托管），线上入口与 API 基址事实源见 `canon.d/env.yaml → admin`（`productionBaseUrl` + `apiBasePath: /api` 同源反代）。

### 1.2 生产部署形态（部署事实 · 老板 2026-09-24 确认）

- **单机 = 既定部署形态**：生产只有**一台 ECS**（PM2 托管 server 进程 + 本机 MySQL + nginx 蓝绿目录），**确认无** CDN、SLB/负载均衡、多实例、异地备份、集中日志。日志/备份注记同步标注「确认无（单机为既定形态）」。
- **备份 = 同机 mysqldump**：部署前 `mysqldump --single-transaction --routines --triggers` + 每日定时 dump，全部落**本机** `shared/backups/`——与数据库同盘，无异地副本。
- **日志 = PM2 本机滚动**：仅 pm2-logrotate 本机轮转，无集中采集。
- **风险口径（老板已接受）**：磁盘或实例级故障 = 全站中断且备份同归于尽；恢复路径见 [发布与回滚](/ops/发布与回滚)。此为**已接受的风险**，不是待核查项——禁再按「未知/待确认」叙述，也不据此自行新增采购/高可用类改动。

### 1.5 MySQL 本地开发环境

server 端 2026-09-02 已从 SQLite 迁移到 **MySQL 8.0 单连接**。本地开发必须有可用的 MySQL 实例，**推荐 Docker**（与 ECS 生产版本严格对齐 8.0，跨平台无二进制依赖）。

> 为什么不装 MSI / winget 直接装？winget 最新版是 8.4 不对齐 ECS 8.0，MSI 在 Windows 上需要系统权限注册服务、初始化 data 目录、my.ini 路径不统一，后续卸载也有残留。Docker 一行搞定，清容器数据也一起清。

#### 容器创建（只需一次）

```powershell
# 确保 Docker Desktop 已启动
# 本地不开 binlog（--skip-log-bin）。应用迁移零 trigger，但 3 条故障注入测试要 CREATE TRIGGER。
# 无 binlog 时建 trigger 不需要 SUPER，也不再需要 log_bin_trust_function_creators。
# 生产保留 binlog 做 L1 备份，生产不建 trigger，故生产不受影响。
docker run -d --name mysql80 -p 3306:3306 -e MYSQL_ALLOW_EMPTY_PASSWORD=yes `
  -e TZ=Asia/Shanghai --restart unless-stopped mysql:8.0 `
  --default-authentication-plugin=mysql_native_password `
  --character-set-server=utf8mb4 --collation-server=utf8mb4_0900_ai_ci `
  --default-time-zone='+08:00' `
  --skip-log-bin
```

> 已存在的 `mysql80` 容器仍开着 binlog。重建容器会丢数据。旧容器用 root 执行一次
> `SET PERSIST log_bin_trust_function_creators = 1` 即可。新容器走上面的命令，不需要该变量。

关键参数说明：

| 参数 | 为什么 |
|---|---|
| `mysql:8.0` | 严格对齐 ECS 生产（8.0.46 验证通过）；`mysql:8.4` 可装但 mysql_native_password 在 8.4 已被弃用 |
| `MYSQL_ALLOW_EMPTY_PASSWORD=yes` | 本地开发 root 空密码够用；生产 ECS 用 `MYSQL_ROOT_PASSWORD` 环境变量 |
| `--restart unless-stopped` | Docker Desktop 开机自启后容器也起来，不用每次手动 `docker start` |
| `--default-time-zone='+08:00'` | MySQL `NOW()` 返回北京时间，避免 server 端时间计算偏差 |
| `--character-set-server=utf8mb4 --collation-server=utf8mb4_0900_ai_ci` | 与 migration DDL 默认值一致，禁止 utf8mb4_bin |
| `--default-authentication-plugin=mysql_native_password` | mysql2 客户端老版本兼容性；mysql 8.4 起已无此参数 |

#### 首次初始化

```powershell
# 1. 建业务库 + 专用用户（口令由你自定，本文示例值；该真值须同步写进 gitignored 的
#    canon.secrets.yaml（键 dev.dbPassword）——`server/.env.example` 的 DB_PASSWORD 位恒为占位假值，
#    真值不入库，由 bootstrap-dev.sh 注入生成的 server/.env）
#    另授 performance_schema 只读。attach_ai_outside_transaction.spec.ts 的事务探针查
#    performance_schema.data_locks。不授这条，该档与派生 11 条 Japa 恒红。
docker exec mysql80 mysql -uroot -e "
  CREATE DATABASE IF NOT EXISTS app CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
  CREATE USER IF NOT EXISTS 'app'@'%' IDENTIFIED BY 'dev123456';
  GRANT ALL PRIVILEGES ON app.* TO 'app'@'%';
  GRANT SELECT ON performance_schema.* TO 'app'@'%';
  FLUSH PRIVILEGES;
"

# 2. 生成 .env（gitignored，勿入库）——推荐 `bash scripts/bootstrap-dev.sh`：
#    它把 DB_USER/DB_HOST/... 从模板复制，并从 canon.secrets.yaml 的 dev.dbPassword 注入 DB_PASSWORD。
#    手工 `copy server\.env.example server\.env` 亦可，但模板里 DB_PASSWORD 是占位假值
#    （change_me_local_dev），必须手工换成本机 dev 库真值，否则建表即 Access denied。

# 3. 编译产物自愈（产物已移出 git；bootstrap ⑤b′ 会自动做，手工补齐按此序）
python tools/canon_orchestrator.py --all
python scripts/gen_api_docs.py
python tools/gen_guard_roster.py
python tools/gen_migration_ledger.py   # 须在 --all 之后，哈希对齐刚重生的 100_init
# 4. 建表 + 读活库重生 schema.ts
cd server
npm install
npm run migration:run          # 50 张业务表 + locks 表（@adonisjs/lock 框架表，不进 canon）；
                               # 同时整份重生 server/database/schema.ts（禁手改，须先于 pytest）
```

#### 日常命令速查

```powershell
# 查看容器状态
docker ps                        # 看到 mysql80 Up ... 就正常

# 容器没起来
docker start mysql80

# 进 MySQL 命令行
docker exec -it mysql80 mysql -uroot

# 清空业务库重建（和 migration:run 等价）
docker exec mysql80 mysql -uroot -e "DROP DATABASE app; CREATE DATABASE app CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
cd server && npm run migration:run

# 跑 Japa 测试（自动处理 japa_test 库：DROP+CREATE+fresh+locks 表）
cd server && npm test
# 测试库生命周期由 server/tests/bootstrap.ts 管理，无需手动干预

# 彻底删除重来
docker rm -f mysql80             # 容器
# 然后重跑上面的 docker run + CREATE DATABASE
```

#### 配置文件

| 文件 | 来源 | 入库？ |
|---|---|---|
| `server/.env` | `bash scripts/bootstrap-dev.sh` 生成（模板 + 从 `canon.secrets.yaml` 注入 `DB_PASSWORD`） | ❌ gitignored |
| `server/.env.example` | 并行会话 MySQL 迁移落地，含 DB_HOST/PORT/USER/DATABASE 模板；`DB_PASSWORD` 恒为占位假值（真值禁入库） | ✅ 入库（其他开发者的模板） |
| `server/config/database.ts` | **硬编码 `connection: 'mysql'`**（已无 sqlite/fake 开关） | ✅ 入库 |
| `server/tests/bootstrap.ts` | mysql2 直连 DROP/CREATE japa_test + 建 locks 表，跨平台无 mysql 二进制依赖 | ✅ 入库 |

#### 已知陷阱

| 问题 | 解法 |
|---|---|
| `npm test` 报 `Unknown database 'japa_test'` | bootstrap.ts 会自动建，Japa 启动前等几秒；如果 bootstrap 里 mysql2 连不上（`ECONNREFUSED`）说明 Docker Desktop 没启动 |
| `migration:run` 报 `Access denied` | `.env` 的 `DB_PASSWORD` 还是模板占位假值（没被 bootstrap 注入／没手工替换），或与本机 dev 库真值不符；走 root 空口令路线时则是容器不是 `MYSQL_ALLOW_EMPTY_PASSWORD=yes` 启动的 |
| `NOW()` 返回 UTC 时间 | 容器启动参数漏了 `--default-time-zone='+08:00'`；或者用了 `mysql:8.4` 镜像 |
| 换机器换 root 密码 | 改 `canon.secrets.yaml` 的 `dev.dbPassword`；**已存在的 `server/.env` 只有口令仍是占位值才会被 bootstrap 重新注入**，已被手工填过口令的 `.env` 不会被覆写，须一并手改（或删掉 `.env` 让 bootstrap 重新生成）；另可 `docker exec mysql80 mysql -uroot -e "ALTER USER 'root'@'localhost' IDENTIFIED BY 'newpass';"`。另：换机后生成物全缺（已移出 git），须先 `bash scripts/bootstrap-dev.sh` 补齐 canon 产物，再在 MySQL 可用后跑 `bash scripts/schema-gen-clean.sh`（或 `npm run migration:run`）重生 `schema.ts`，之后才能 `python -m pytest tests/ -q`；直接跑测试会因 freshness 守卫读不到磁盘产物而红。 |

## 二、后端部署（deploy.sh）

- 后端根：`server/`（AdonisJS）— 业务网关（`server/app/api/registry.ts`）/ 同进程定时任务（`server/app/tasks/`，由 Adonis scheduler 注册）/ 探活端点 `/health`（就绪面：只判 DB，发布就绪探针消费）、`/health/resources`（观测面：内存/磁盘，恒 200、不进就绪判定）、`/healthy`（安全基线）（`server/start/routes.ts:59-66`）。运行时见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE) §二。
- 部署总入口：`bash scripts/deploy.sh`（判定三端变更 → ssh ECS 执行 `scripts/deploy-ecs.sh deploy` 蓝绿软链切换；详见 [一键部署](/ops/一键部署)）。
- 并发发布防护两件（口径单源见 [一键部署 §三](/ops/一键部署)）：① `deploy.sh` 全流程持 **发布互斥锁**（`scripts/lib/deploy-lock.sh`，被占方 fail-closed；残留锁超 TTL 自动抢占，Ctrl-C 不死锁）；② 每批成功发布回写 `canon.d/deploy.yaml` 的 `mpCommit`/`srvCommit`/`lastBatchUnits` 做**两端 commit 对账**（同批双端必一致，不一致只能来自显式单侧批；守卫 `tests/test_deploy_commit_pairing.py`）。

> ⚠️ **密钥纪律（易踩坑）**：生产密钥只在 ECS 侧 `shared/.env` 配置一次（蓝绿各 release 复用），密钥不落库、真值源在 gitignored `canon.secrets.yaml`（见 [一键部署 §二](/ops/一键部署)）。`scripts/load-secrets.sh` **只做一件事**：把这些真值导出为当前 shell / 子进程的环境变量，**不写 `.env`、不涂改任何文件、也不在 `deploy.sh` 调用链里**，因此**无需手动重注**。

## 三、环境变量清单（必配）

| 变量 | 用途 | 现状 |
|---|---|---|
| `ENV` | dev/prod 环境隔离 | server `.env` 已配 |
| `QWEN_API_KEY` | AI 识别 / 问答（dashscope） | 生产：ECS `shared/.env` 一次性配置；本地：`server/.env` 或 `eval "$(python3 scripts/load-secrets.py)"` 导出（真值在 gitignored `canon.secrets.yaml`，不入库） |
| `FEISHU_WEBHOOK` | 备份失败 / CI 失败告警 | 同上通路注入；缺值时告警静默跳过 |
| `C_SESSION_SECRET` | C 端独立 token 的 HMAC 密钥（`server/app/auth/login-router.ts` 读 `process.env.C_SESSION_SECRET`） | **生产必配**：ECS `shared/.env` 显式写入随机串；本地 dev/test 可缺省。`NODE_ENV=production` 缺配置或仍为缺省值时，`server/bin/server.ts` 启动即失败（判据在 `server/app/services/lib/startup-guard.ts`） |

> 🔴 **上线检查项（C_SESSION_SECRET）**：C 端独立 token 的 HMAC 密钥缺省值是 `dev-only-c-session-key`，**仅 dev/test 可用**。上线前必须在部署环境（ECS `shared/.env`）显式配置 `C_SESSION_SECRET`，否则 C 端 token 可被离线伪造——缺省值随仓库公开，任何人都能凭它签出合法会话。取值用 `openssl rand -hex 32`，核对 `grep -c '^C_SESSION_SECRET=' shared/.env` 应为 1，且值不得等于缺省值。2026-11-10 起补了启动期硬拦：生产漏配不再静默带病上线，进程直接退出。


## 四、管理后台（admin-web）部署

```bash
cd admin-web
npm ci && VITE_API_BASE=/api npm run build   # 产物 admin-web/dist（正式发布由 scripts/deploy.sh 自动做这步）
# 上传发布：`bash scripts/deploy.sh`（SRV 命中变更时先本机构建 dist → scp ECS → ADMIN_WEB_DIST_DIR 注入，见一键部署）
# 本地预览：npm run dev（5181，vite 代理 /api → 127.0.0.1:3340）
```

- 生产 API 基址：`VITE_API_BASE=/api`（**相对路径同源反代**，admin.app 域 nginx 把 `/api` 转发到后端端口 → 零 CORS）。该值由部署脚本注入：本机直出 dist 见 `scripts/deploy.sh:728`，ECS 侧构建见 `scripts/deploy-ecs.sh` 生成的 `admin-web/.env.production`（gitignored，无需手工准备）。**禁填绝对 URL**（会引入跨域）。事实源 = `canon.d/env.yaml → admin.apiBasePath`。
- 路由：hash 模式（`createWebHashHistory`），刷新 / 直链任意子路由无需服务端回退配置。
- 后台请求：`POST {base}/api`，body `{ action, data }`；除 `admin.login` 外须带 `Authorization: Bearer <token>`。

## 五、小程序导入与上传

1. 微信开发者工具「导入项目」选择 `miniprogram/` 目录（AppID 见 canon；就绪前可用测试号）。
2. **类型检查**（`.ts` 是源码真源，`project.config.json` 用 `useCompilerPlugins:["typescript"]`，上传时 DevTools 编译 `.ts→.js`）：
   ```bash
   # 清空 WorkBuddy 注入的 NODE_OPTIONS（含 --use-system-ca，会让 tsc/node 异常）
   env -u NODE_OPTIONS node miniprogram/node_modules/typescript/bin/tsc -p miniprogram/tsconfig.json --noEmit
   ```
3. **上传（Windows 用 PowerShell 调 `cli.bat`，勿用 Bash）**：
   ```powershell
   $env:NODE_OPTIONS=''   # 必须清空，否则 cli 报证书/注入相关错
   & "D:\Program Files\微信web开发者工具\cli.bat" upload `
     --version "0.3.x" `
     --desc "本次改动说明；用全角分号分隔" `
   ```
   - ⚠️ **`--desc` 用全角 `；` 分隔**，绝不用半角空格——半角空格会让 `cli.bat` 把描述词当成第二条命令（`'D:\Program' 不是命令`）。
   - ⚠️ **Bash/Git-Bash 调 `cli.bat` 会因 MSYS 路径转换把 `--project /d/...` 改成 Windows 路径导致 `QR_PATH_NOT_VALID`**；统一用 PowerShell（见 七）。
4. 上传后**即成为体验版**（2026-09-30 老板逐字纠正，原「必须手动点『选为体验版』」口径作废）——直接扫码即可；扫码账号须在体验成员名单内。
5. **版本号防重号**：部署前先 grep 当日 `.workbuddy/memory/YYYY-MM-DD.md` 与 `canon.d/deploy.yaml` 的 `deploy.currentExperienceVersion`，取未占用号（本会话曾 `0.3.40` 与另一会话撞号，被迫重传 `0.3.41`）。升版后同步改 `canon.d/deploy.yaml` 的 `deploy.currentExperienceVersion` + 跑生成。当前体验版版本：{{deploy.currentExperienceVersion}}（canon 单一事实源）。

## 六、首次运行自检

- [ ] `bash scripts/deploy.sh` 成功（ECS 后端 + admin-web 蓝绿切换无报错）
- [ ] 确认 `ENV`（dev/prod）与 `DB_DATABASE` 一致（`app` / 生产库）
- [ ] `QWEN_API_KEY` 已注入（AI 问答能返回，非报错）
- [ ] 小程序体验版可扫；后台 hosting 可访问
- [ ] `FEISHU_WEBHOOK` 已填（备份失败能告警）
- [ ] 微信外发就绪：`canon.d/config.yaml` 的 `wechat.tpl_*` 已登记真实模板 ID（未登记的通知点微信通道跳过，站内通知仍落库）

## 七、本地开发机实战坑（Windows / CLI / git）

> 下列坑均来自真实排障，未写进别处文档，集中在此，避免重复踩。

1. **PowerShell 调 `cli.bat`**：Windows 下微信开发者工具 CLI 实为 `cli.bat`（非 `cli.js`）。Bash/Git-Bash 因 MSYS 路径转换会把 `--project /d/...` 还原成 Windows 长路径，`cli` 解析失败报 `QR_PATH_NOT_VALID`；务必用 PowerShell 且 `--project` 用正斜杠。
2. **`--desc` 全角分号**：见 五·3，半角空格会拆命令。
3. **canon 漂移**：AppID / 版本号 / 生产端点只改对应 `canon.d/<域>.yaml` → `python tools/canon_orchestrator.py --all`（单独重编文档产物用 `python tools/validate_canon.py && python tools/build_docs.py --compile`；`gen_docs.py` 已退化为渲染库，裸跑 exit 2）；散文（含本文件）不重述明文副本。编译产物已移出 git，clone 后的补齐链是 `bash scripts/bootstrap-dev.sh` → MySQL 可用后 `bash scripts/schema-gen-clean.sh`（或 `npm run migration:run`）→ `python -m pytest tests/ -q`；`gen_api_docs.py` / `gen_guard_roster.py` / `gen_migration_ledger.py` 未接入 `--all`，由 bootstrap ⑤b′ 显式补跑。

> 改动部署相关事实，只改本文件 + `canon`（单源）；禁止在别处复制 AppID / 端点 / 命令。
