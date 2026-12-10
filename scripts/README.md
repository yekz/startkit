# scripts · 工程脚本

本目录是样例启动项目的工程脚本入口。脚本只做自动化，不承载业务逻辑。
业务代码在 `server/`、`admin-web/`、`miniprogram/`。生成器在 `tools/`。

## 目录结构

| 路径 | 用途 |
|---|---|
| `scripts/*.sh` `*.py` `*.mjs` `*.js` | 根目录脚本，按下文分组 |
| `scripts/lib/` | 被其他脚本 `source` 或 `import` 的公共模块 |
| `scripts/git-hooks/` | git 门禁源码与安装器。2026-11-04 起门禁停用，源码保留但不默认调用 |
| `scripts/tmp/` | 临时产物落点。整目录 gitignored，不得出现被跟踪文件 |

## 一、部署与运维

| 脚本 | 用途 |
|---|---|
| `deploy.sh` | 一键发布。小程序体验版上传与 server 后端判定，两端独立比对基线 |
| `deploy-ecs.sh` | ECS 蓝绿发布。含 `backup_db` 子命令，`mysqldump` 备份生产 MySQL |
| `rollback.sh` | 回滚入口，薄指路壳 |
| `ecs-hardening.sh` | ECS 安全加固，按审计项逐条落地 |
| `ecs-finalize.sh` | 阿里云云助手执行的一次性环境收尾 |
| `ecs-post-receive-hook.sh` | 旧 post-receive 自动部署钩子。已停用，部署权收归 `deploy.sh` |
| `backup-sentinel.sh` | 夜备份哨兵 |
| `reset-db.sh` | 本地库一键重置：wipe → migrate → seed |
| `schema-gen-clean.sh` | `server/database/schema.ts` 净库再生 |
| `scratch-migrate.sh` | 净 scratch 库跑全链 `migration:run`，再断言 `schema.ts` 还原 |
| `tunnel-prod-db.sh` | 本地经 SSH 隧道连生产 MySQL，只读排障通路 |
| `tmp-sweep.sh` | multipart 临时件手工清扫 |
| `load-secrets.sh` / `load-secrets.py` | 从 `canon.secrets.yaml` 读密钥，注入当前 shell。不改任何文件 |
| `start-jaeger.ps1` | 启动 Jaeger all-in-one，看 OpenTelemetry trace |
| `install-docker.ps1` | 装 Docker Desktop，需要管理员权限与一次重启 |
| `ssl-app.conf` / `nginx-security-headers.conf` / `ip-proxy.conf` | nginx 侧配置模板与片段 |

## 二、环境与依赖

| 脚本 | 用途 |
|---|---|
| `bootstrap-dev.sh` | 新 worktree、换机、空环境的一键备环境。`--check` 只体检 |
| `ensure-deps.sh` | 跨端 node 依赖校验与自动安装。门禁内对陈旧副本只报不修 |
| `dev.sh` | 一键起 server 与 admin-web，带 watch 自动重启 |
| `patch_knex.sh` | 修 Knex MySQL `whereLike` 的 `utf8_bin` 排序规则冲突 |
| `install-git-hooks.sh` | 安装门禁到 `.git/hooks/`。门禁停用期间不执行 |
| `git-lock` / `git-lock.py` | 多会话共享工作区时，串行化 git 写操作的兜底锁 |

## 三、测试与回归

| 脚本 | 用途 |
|---|---|
| `run-domain-tests.sh` | 业务域定向回归统一入口。`--staged` 按改动判定域，`--all` 全量 |
| `run-miniprogram-tests.sh` | `tests/miniprogram` 统一运行入口。单轨 MySQL，负责建库与分片 |
| `mp_shard_plan.mjs` | 小程序测试分片规划，按实测耗时均衡 |
| `sync_test_config.py` / `test_config.py` | `test.config.json` 的维护与读取 |
| `summarize_japa_failures.py` | 从 Japa 日志聚合成失败归因表 |
| `check-japa-assert-shape.js` | 守卫：Japa 断言被控制流吞掉的形态 |
| `check_test_citation_liveness.py` | 守卫：不得拿不运行的用例充当覆盖证据 |
| `audit_no_verify_linkage_debt.py` | `--no-verify` 跳闸提交的跨面联动欠账审计 |
| `check_wx_stub_coverage.mjs` / `wx_stub_baseline.json` | wx 桩面覆盖对账与基线 |
| `framework_gate.py` | 框架能力复用门禁，启发式 WARN 模式 |
| `seed-test-accounts.js` | 生成测试账号身份 JSON 快照，便于人工核对 |

## 四、文档与规范守卫

| 脚本 | 用途 |
|---|---|
| `docs_lint.py` | AI 文档一致性校验，检查死链、术语、版本、孤儿页 |
| `serve_docs.py` | 本地起 Docsify 站点 |
| `gen_api_docs.py` | 从代码派生 API 总表与接口参考 |
| `gen_component_demo.py` | component-demo 生成器 |
| `gen_output_docs.py` | 输出文档源文件挂载生成器 |
| `check_docs_quick.py` | 方案文档产出即快检 |
| `check_conflict_markers.py` | 守卫：合并残留的冲突标记不得入库 |
| `check_change_linkage.py` | 解析 `docs/checklist/*.md`，核对「改 A 是否同步 B/C/D」 |
| `check_e2e_mapping_sync.py` | 守卫：改测试必须同步用户故事落点 |
| `check_stability_change.py` | 稳定性分层守卫 CLI |
| `check_scratch_pointer.py` | gitignored 脚手架指针闸 |
| `verify_ssot.sh` | SSOT 守卫一键验收 |
| `secret_scan.py` | 密钥与凭证扫描闸门 |
| `scan_unclosed_comments.py` | 扫描未闭合块注释，一次性排查工具 |
| `time_clock_triage.py` | 时间敏感 spec 的 JS／DB 时钟分拣表生成器 |
| `assert_copy_triage.py` | 中文文案断言分域分拣表生成器 |

## 五、小程序 WXML 守卫

| 脚本 | 用途 |
|---|---|
| `check-wxml-handlers.js` | 守卫：WXML 事件绑定的 handler 必须存在对应页面方法 |
| `check-wxml-render.js` | 渲染层边界守卫 |

## 六、公共模块（`lib/`）

| 模块 | 用途 |
|---|---|
| `deploy-lock.sh` | 发布期互斥锁，被 `deploy.sh` source |
| `deploy-mp.sh` | 小程序发布公共库，被 `deploy.sh` source |
| `read_secret.py` | `canon.secrets.yaml` 的 YAML 读取单一入口 |
| `route_actions.py` | action 注册真源扫描 |
| `stability_common.py` | 稳定性分层判定公共模块 |

## 纪律

1. 临时脚本一律放 `scripts/tmp/`，用完即删。该目录不得有被跟踪文件，判据 `tests/test_scratch_pointer_gate.py`。
2. 需要长期保留的脚本，提升到根目录并登记到本表。
3. 新脚本必须双端可跑，覆盖 macOS 与 Windows。禁写死平台路径与路径分隔符。
4. shell 里变量紧跟中文时写 `${VAR}`，避免多字节被并入变量名。
5. 发布与部署类脚本禁放后台任务，避免写入落影子层而回报假成功。
6. 一次性迁移与扫描脚本用完即删。不要留在仓库里当历史残留。
