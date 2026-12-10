# ECS 蓝绿部署方案

> 对应脚本：`scripts/deploy.sh`（本地判定三端变更 → ssh ECS）、`scripts/deploy-ecs.sh`（ECS 内蓝绿切换）。
> ⚠️ **post-receive 自动部署已禁用（2026-09-07）**：本机 push 不再自动触发，统一由 `bash scripts/deploy.sh` 触发（本地判定 → ssh ECS 执行 `deploy-ecs.sh deploy`）。`scripts/ecs-post-receive-hook.sh` 仅留作历史参考，勿再安装。

## 〇、背景

| 项 | 现状 |
|---|------|
| 服务器 | 阿里云 ECS e-instance（2核2G，Linux 3.2104 LTS） |
| 域名 | `*.app.example.com` 通配解析到 ECS |
| nginx | 宝塔已配反代 `api.example.com → 127.0.0.1:3333` |
| 后端 | AdonisJS v7 + Lucid + MySQL 8.0，`server/` |
| admin-web | Vue3 + Vite，`admin-web/` |
| 数据库 | **MySQL 8.0**（ECS 同机，systemd mysqld，仅 `127.0.0.1:3306`，utf8mb4 + +08:00，`mysqld.service.d/override.conf` 硬编码安全参数）|
| 进程守护 | PM2 |
| 后端端口 | prod `3333`（ECS 内网）/ dev `3340`（本地 `127.0.0.1`，见 `server/.env.example`） |

## 一、目录结构（由 `deploy-ecs.sh init` 创建）

```
├── current → releases/20260828-221530/     ← 软链接，nginx/PM2 只认这个
├── releases/
│   └── 20260828-221530/
│       ├── server/        (npm ci + ace build 产物)
│       │   ├── build/
│       │   ├── node_modules/
│       │   ├── .env → ../../shared/.env  ← 软链接
│       │   └── shared → ../../shared/    ← 整体软链（data/uploads/backups 全在这）
│       └── admin-web/
│           ├── dist/
│           └── node_modules/
├── shared/
│   ├── uploads/                                 ← 附件存储（E-18）
│   ├── backups/                                 ← mysqldump 备份产物
│   └── .env                               ← 生产密钥（唯一真源）
├── archive/
│   ├── 20260827-100000.tar.gz
│   └── db-pre-20260828-221530.db.bak
└── .git-deploy/                           ← 本地 clone 的仓库（纯 fetch）
```

### 关键设计决策

| 决策 | 理由 |
|------|------|
| `current` 软链接而非目录复制 | 原子切换、秒级无 downtime、nginx/PM2 永远只需认一个固定路径 |
| MySQL 8.0 同机安装（systemd mysqld） | DB 是活的，不属于某个 release；migration 可独立演进；mysqldump 备份替代 cp DB 文件；切换/回滚速度从秒级变分钟级（数据量级可接受） |
| `.env` 放 `shared/` | 密钥真值集中管理，gitignored，不入库 |
| 构建在 releases/ 里完成 | 不污染 current，build 失败不影响线上 |

## 二、部署流程（deploy-ecs.sh 内部 10 步）

```
① doctor          环境检查（Node ≥ 24 / git / pm2）
② fetch           拉最新代码到 .git-deploy/
③ prepare         创建 releases/<timestamp>/ + rsync 源码
④ build_server    npm ci + ace build --production
⑤ build_web       注入本机 dist（缺省）＝只 cp -a，不装依赖不编译／回退 ECS 构建＝npm ci + vite build
⑥ db backup       mysqldump --single-transaction --routines app → archive/db-pre-*.sql.gz
⑦ migration       ace migration:run（失败即 restore DB + 删新 release）
⑧ switch          ln -sfn releases/<ts> current（原子切换）
⑨ pm2 reload      零停机重启 → 健康检查（15 次 × 2s）
⑩ archive+clean  归档旧版 + 清理超龄 releases/archive
```

### 异常处理矩阵

| 失败点 | 自动回滚动作 | 残留清理 |
|--------|-------------|----------|
| migration 失败 | restore DB backup | 删新 release 目录 |
| 健康检查失败 | 软链接指回旧版 + pm2 reload + DB restore | 删新 release 目录 |
| pm2 reload 失败 | 软链接指回旧版 | 删新 release 目录 |

### 保留策略

| 项 | 默认值 | 可配置 |
|----|--------|--------|
| releases 保留数 | 3（2026-10-05 由 5 下调，现查 5 枚占 2.0 G／现役单枚约 414 MB） | `KEEP_RELEASES` |
| archive 保留数 | 3（2026-10-05 由 10 下调，实测单枚约 79 MB） | `KEEP_ARCHIVE` |
| 迁移前库快照保留数 | 1（`archive/db-pre-*.sql(.gz)`，现查 160 MB 枚） | `KEEP_DB_BACKUPS` |
| 依赖缓存每工程份数 | 2（2026-10-05 由 3 下调，现查 admin 480 MB／server 352 MB 一枚） | `NM_CACHE_KEEP` |

## 三、ECS 首次初始化

```bash
# 1. 环境检查（宝塔软件商店已装 Node 24 + nginx）
node -v        # ≥ 24（宝塔已装 Node 24）
npm -v
git --version

# 2. 拉代码 + 初始化目录
bash scripts/deploy-ecs.sh init

# 3. 配置生产密钥
# 必填项：
#   NODE_ENV=production
#   DB_HOST=127.0.0.1
#   DB_PORT=3306
#   DB_USER=app
#   DB_PASSWORD=<app 强密码>
#   DB_DATABASE=app
#   TZ=Asia/Shanghai
#   APP_KEY=<32位随机>
#   WECHAT_APPID / WECHAT_SECRET / COS_* / QWEN_* 等按需填

# 3.5 nginx 附件静态服务（P0-02，宝塔反代站点配置内追加；alias 目录名必须带尾斜杠）
#    在 api.example.com 的 server 块内：
#   location /uploads/ {
#       expires 7d;
#       add_header Cache-Control "public";
#   }

# 4. 首次部署
bash scripts/deploy-ecs.sh deploy

# 5. PM2 开机自启
pm2 save
pm2 startup   # 按提示执行输出的 sudo 命令

# 6. 验证
curl http://127.0.0.1:3333/health
curl https://api.example.com/health
curl http://127.0.0.1:3333/health/resources   # 观测面（内存/磁盘水位，恒 200，不参与就绪判定）
curl -I https://api.example.com/uploads/<哨兵文件>   # P0-02：期望 200 + Content-Type 正确
```

## 四、日常使用

```bash
# 正常发布（本地执行 `bash scripts/deploy.sh`，判定变更后 ssh ECS 执行 deploy-ecs.sh deploy；或 ECS 上手动 `bash scripts/deploy-ecs.sh deploy`）
bash scripts/deploy-ecs.sh deploy

# 只改了前端：web 专属路径，只构建 admin-web 并同步到 nginx root（shared/admin-web）
# —— 不新建/切换 current、不重启 PM2、不跑后端健康检查，故不影响线上后端服务、无回滚。
# 注意：纯前端发布本就不该走蓝绿 current（前端由 nginx 直接从 shared/admin-web 服务，与后端解耦）。
bash scripts/deploy-ecs.sh deploy --skip-migration --only web

# 回滚到上一版（软链接切回 + DB restore）
bash scripts/deploy-ecs.sh rollback

# 回滚到指定版本
bash scripts/deploy-ecs.sh rollback --to 20260828-100000

# 查看状态
bash scripts/deploy-ecs.sh list

# 环境检查
bash scripts/deploy-ecs.sh doctor
```

## 五、自动触发（deploy.sh → ssh ECS）

部署统一由本地 `bash scripts/deploy.sh` 触发：判定三端变更 → ssh ECS 执行 `bash scripts/deploy-ecs.sh deploy`（蓝绿软链切换）。post-receive 自动触发已于 2026-09-07 禁用。

```bash
# 裸仓库 + hook 安装（历史参考 · post-receive 已禁用 2026-09-07，勿再安装）
git init --bare
chmod +x hooks/post-receive

# 本地添加 remote 并 push 触发
git push ecs migrate/adonisjs
```

## 六、HTTPS 配置（2026-09-01 备案通过后落地）

> 服务器与 SSH 连接口径见 [一键部署](/ops/一键部署)「附：ECS 连接口径」。本机 nginx 原生 1.24.0（含 ssl/http2 模块），**无宝塔面板**。

### 6.1 证书方案

- **Let's Encrypt 通配证书**（样例口径；2026-09-01 曾按当时域族签发生效）：SAN = `example.com` + `*.example.com`，DNS-01 验证（阿里云云解析 API）。
  > ⚠️ 通配只覆盖**一级**子域：`*.example.com` 覆盖 `api.` / `admin.` / `app.` / `www.` 一层，但**不**覆盖二层（如 `api.app.example.com`）。旧域族就是漏签了端点所在的那一层，签发后才报 `SEC_E_WRONG_PRINCIPAL`，补签才修好（2026-09-01 实测）——换域后按实际层级逐枚核对 SAN。
- 工具：acme.sh v3.1.5（服务器 `~/.acme.sh/`，2026-09-01 GitHub 手动安装：`curl -sL https://github.com/acmesh-official/acme.sh/archive/refs/heads/master.tar.gz` 解压后 `./acme.sh --install --nocron`；大陆网络勿用 get.acme.sh/gitee 安装脚本）。
- 阿里云 AccessKey（RAM 子账号，`AliyunDNSFullAccess`）只写入服务器 `~/.acme.sh/account.conf`，**绝不落仓库/文档**。

### 6.2 签发与安装（幂等命令，已执行 2026-09-01）

```bash
# ① 签发（DNS-01，约 1 分钟等传播）
export Ali_Key='<AK ID>' Ali_Secret='<AK SECRET>'
~/.acme.sh/acme.sh --issue --dns dns_ali --server letsencrypt -d 'example.com' -d '*.example.com'

# ② 安装到 nginx 并 reload
~/.acme.sh/acme.sh --install-cert -d 'example.com' -d '*.example.com' \
  --key-file /etc/nginx/ssl/example.com/key.pem \
  --fullchain-file /etc/nginx/ssl/example.com/fullchain.pem \
  --reloadcmd 'nginx -s reload'

# ③ 续期 cron（acme.sh 自动注册 6am 每日检查；--nocron 安装过则手动补：
#    ~/.acme.sh/acme.sh --install-cronjob）
```

### 6.3 nginx 443 配置

- 模板：服务器 `/root/nginx-ssl-template.conf`（60 行，含 4 段 80→443 跳转 + 3 段 443 server：default 承载静态+`/api` 反代、api 纯反代、admin 静态+`/api`）。
- 启用步骤：
  1. 证书装入 `/etc/nginx/ssl/example.com/{fullchain.pem,key.pem}`
  4. `nginx -t && nginx -s reload`

### 6.4 小程序域名配置（mp.weixin.qq.com → 开发管理 → 开发设置 → 服务器域名）

| 类型 | 值 |
|---|---|
| request 合法域名 | 生产 API 端点（值见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)，canon `env.backend.productionBaseUrl`） |
| uploadFile 合法域名 | 同 request 合法域名（值见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)） |
| downloadFile 合法域名 | 同 request 合法域名（值见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)） |

> 微信要求域名已生效 HTTPS 才能保存。代码侧 `miniprogram/config.ts` 生产 apiBase 已是生产 API 端点（值见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)），**无需改代码**。

## 七、风险与限制

| 风险 | 等级 | 处理 |
|------|------|------|
| migration 改了 schema，回滚到旧版代码查询新字段报错 | 🔴 | 每次部署前必备份 DB（mysqldump）；回滚必须 restore DB backup；长期方案：migration 保持向后兼容 |
| MySQL 同机占用内存（2核2G 紧张） | 🟡 | `innodb_buffer_pool_size=512M`（硬编码）、`max_connections=100`，监控 `pm2 monit` + `htop`；考虑 swap 或减进程 |
| 2核2G 内存紧张（Node 24 + PM2 + nginx + mysqld） | 🟡 | 同上；监控 `pm2 monit` + `htop`；swap 已配 2G |
| Gitee 仓库未配置 SSH key，首次 clone 用 https | 🟢 | init 时用 https clone；部署走 `deploy.sh` → ssh ECS，无需 Gitee SSH key |
| 未备案域名的 HTTPS 证书问题 | 🔴 | **已解决（2026-09-01）**：备案通过后 acme.sh 签发 Let's Encrypt 通配（见 §六） |


- [x] 后端 AdonisJS v7 + Lucid 迁移完成（`server/`）
- [x] MySQL 8.0 同机安装（systemd mysqld + `--bind-address=127.0.0.1 --mysqlx=OFF` 硬编码）
- [x] `migration:fresh` + Japa 10/10 通过
- [x] 部署脚本 `deploy-ecs.sh` 完成
- [x] 阿里云 ECS e-instance 购买完成
- [x] 域名 `*.app.example.com` DNS 解析完成
- [x] ICP 备案通过（2026-09-01）+ 小程序备案通过（2026-09-01）
- [x] ECS 首次 init + deploy 跑通
- [x] HTTPS 部署（acme.sh 通配证书 + nginx 443，见 §六；2026-09-01 完成，curl 验证 HTTP/2 200 + HSTS）
- [ ] 微信小程序服务器域名配置（request/uploadFile/downloadFile = 生产 API 端点，值见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)；**需在 mp.weixin.qq.com 开发管理后台手动配置，代码侧已就绪**）
- [ ] 微信登录 code2session 接口对接（需要 AppID/Secret）
- [ ] admin-web API base URL 改为生产 API 端点（值见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)）
- [ ] `deploy.sh` 触发链路验证（本地判定 → ssh ECS → `deploy-ecs.sh deploy` 蓝绿切换）
