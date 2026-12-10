# scripts 与部署域 · AI 指令

> 本文件不依赖宿主自动注入。按根 `AGENTS.md` 3.1 索引读取。

> 触发条件：写 shell 脚本、跑部署、连 ECS、跑 git 推送、诊断门禁残留。
> 改 `scripts/**`、`canon.d/deploy.yaml`、`miniprogram/version.ts` 或 nginx 配置前，先读本文件。

## 一、恒真约束

1. 新增脚本必须双端兼容。禁写死平台路径与路径分隔符。
2. 平台差异一律运行时探测。
3. 变量紧跟中文时，必须写 `${VAR}`。
4. push 的 refspec 先组好整个字符串存入变量，再传给 git。
5. push 的 rc 单独读。禁让 `| tail` 洗掉 rc。
6. push 后用 `git ls-remote origin refs/heads/main` 现查远端 tip。
7. 多层引号的命令不要当字符串再交给 `bash -c`。
8. BSD grep 的多模式交替一律用 `grep -E`。
9. 改 hooks、部署、nginx、待办、bootstrap 类文件后，必跑 `--domain process`。

### 编码前必读

写或改 `scripts/**` 脚本前，先执行两步。这一步是命令，不是建议。

1. 读本文件第二章（双端兼容）与第三章（shell 引用）。
2. 读一份同域现有脚本：`scripts/deploy.sh`。

- 写完 shell 脚本跑 `bash -n <脚本>` 做语法自检。
- 新增脚本必须双端兼容。平台差异一律运行时探测。
- 把本次改动会触发的 `--domain process` 判定写进根 `AGENTS.md` 1.4 闸 3 的完成定义。

## 二、双端兼容

- 仓库 `.gitattributes` 强制 LF。覆盖 `*.sh`、`*.py`、`*.js`、`*.md`。
- 新增脚本禁写死平台路径与路径分隔符。
- 平台差异一律运行时探测。
- 范式见 `scripts/deploy.sh`：用 `uname -s` 定位 node。微信 CLI 在 macOS 是 `/Applications/wechatwebdevtools.app/.../cli`，在 Windows 是 `微信web开发者工具/cli.bat`，走多候选。

## 三、shell 变量与引用

### 3.1 中文紧邻变量

- bash 3.2 是 macOS 默认版本。UTF-8 locale 下，它把紧跟变量名的多字节字节并入变量名。
- 症状：`$NODE_BIN）` 被解析成变量名 `NODE_BIN<字节>`，报 `unbound variable`。
- 写法：改写成 `${NODE_BIN}）`。2026-09-16 实测于 `scripts/bootstrap-dev.sh`。

### 3.2 push refspec

- zsh 把 `$SHA:refs/heads/main` 里的 `:r` 当历史修饰符吞掉冒号。它会拼出 `...efs/heads/main`，报 src refspec 错误。
- 第三种失效形态：把 `HEAD` 当 shell 变量写成 `${HEAD}`。shell 里没有这枚变量，展开成空串。
- refspec 退化成 `:refs/heads/main`。这是删除远端 main 的指令。
- 2026-10-16 实测被 gitee 侧 `refusing to delete the current branch` 拦住，远端未受损。
- 外层 `| tail` 会把整条管道的 rc 洗成 0。只看返回值必判「推送成功」。
- 第四种命中形态：参数里直接写 `git push origin "$SHA:refs/heads/main"`。zsh 仍吞掉 `:r`，拼出 `<sha>efs/heads/main`，报 `src refspec does not match any`。
- 远端 main 毫发无损。它是条无效的 src 引用，不是删除指令。
- 已验证姿势：

```bash
SHA=$(git rev-parse HEAD)
REF="${SHA}:refs/heads/main"
git push origin "${REF}" > push.log 2>&1
RC=$?
git ls-remote origin refs/heads/main
```

- sha 一律先 `git rev-parse HEAD` 落变量再引用，或直接贴字面 sha。
- 复发标记 2026-11-08（rc 被洗的同族变体）：后台任务报 `completed with exit code 0`，真实 pytest rc=1、`6 failed`。原因是整条命令链最后一条是 `echo`，后台任务取它的返回值。命令末尾须写 `exit $RC`，让后台任务状态与被测命令一致。

### 3.3 多层引号

- 拼接后二次解析会失真。实测探针输出 `ERR` 而非 `FRESH`。
- 需复用复杂命令时，用哨兵值在本 shell 走内建分支。
- 或把命令存变量后 `bash -c "$VAR"`，只在最内层解析一次。

## 四、macOS 工具链

- BSD grep 不认 `\|` 交替符。它当作字面量，静默 0 命中假阴性。
- 多模式交替一律 `grep -E`。
- `git pull` 与 `git push` 走 ssh 时，沙箱内必卡主机指纹交互。须 `dangerouslyDisableSandbox` 前台执行。

## 五、ECS 部署

- 主机、登录用户、私钥路径与覆盖变量的唯一权威源是 `docs/ops/一键部署.md`「附：ECS 连接口径」。本文件不复制这些值。
- 私钥的双端候选探测见 `docs/ops/安全加固.md` 的 SSH 口径段。
- 蓝绿发布入口是 `bash scripts/deploy-ecs.sh`。nginx 加 PM2 托管 `releases/<ts>/{server,admin-web}/`，用 `current` 软链切换。
- 日常入口是 `bash scripts/deploy.sh`。目录结构与 10 步流程见 `docs/ops/ECS蓝绿部署方案.md`。参数表见 `docs/ops/一键部署.md` 第四章。
- 线上当前发布目录用 `readlink -f /www/wwwroot/app/current` 现查。DB 连接参数在该目录的 `server/.env`。库名以该文件为准。
- macOS 上 ssh 受沙箱主机指纹交互限制，须前台执行。这条是 ops 文档未收录的 AI 会话约束。

## 六、门禁内自愈连坐

- `scripts/ensure-deps.sh` 曾对 `@app/common` 陈旧副本做 `rm -rf` 加 `npm install --install-links=true` 自愈，并挂在 pre-commit 内。
- 同机另一些会话若正持有该目录，会在删除窗口里拿到成片 `Cannot find module '@app/common'`。
- 红在被踢方，红因在提交方。这是本条最难查的形态。
- 修根后口径：门禁内对陈旧只报不修。判到 stale 或 broken 只记红，并打印整行可照抄的修复命令。
- 删除动作交人执行。争用窗口不再由提交方制造。
- 缺链接或缺声明仍走 `npm install` 自愈。它幂等且秒级。
- `--check` 一律不装不删。守卫是 `tests/test_ensure_deps.py`。
- 被踢方判据：单跑该文件即绿，且错栈是 `Cannot find module '@app/common'`。

## 七、历史记录 · 不作执行依据

> commit 门禁已于 2026-11-04 停用。本节只保留旧门禁的排查判据。现行口径见根 `AGENTS.md` 与 `docs/system/工程纪律手册.md` §一。

- staged 含 `tools/`、`miniprogram/`、`canon.d/` 时，旧门禁选 `scope=FULL`。staged 含 `server/**` 再并行一台 Japa。
- 2026-09-30 三笔端到端复测：文档加 tools 加 canon.d 为 64 s，rc=0。再加 miniprogram 为 74 s，rc=0。全批含 server 为 123 s，rc=0。
- 常态是分钟级，不是大于 10 分钟。2026-09-14 那两次前台 safe-commit 被命令超时杀掉，属负载与多会话争用的异常形态。
- 「门禁全部通过」只打终端 fd 3，从不落日志文件。在日志里找它是恒假判据。
- 日志侧真正的收尾锚是 `===== [pytest 真实结果] exit= =====`。缺它且末行停在「并行启动 pytest」，说明被杀，不是门禁红。
- 旧绕行三步：文档与生成物分开提交。先独立跑完本文件集取证，再路径限定提交。确需 `--no-verify` 时在 message 写明理由与已跑过的证据。

## 八、架构事实指针

- 活跃文档已全部改指 server、MySQL、ECS 现状。
- 历史叙述类按规则保留旧架构描述。范围是 `docs/方案/*` 与 `docs/architecture/archive/`。
- 架构事实以 `scripts/deploy.sh` 与 `deploy-ecs.sh` 头部注释为准。
- 域环境事实以四份嵌套 `AGENTS.md` 为准。

## 九、指针

- 铁律全文：`docs/system/工程纪律手册.md`
- 提交前自觉回归清单：根 `AGENTS.md` 第一章
- server 域事实：`server/AGENTS.md`
- 小程序域事实：`miniprogram/AGENTS.md`
- admin-web 域事实：`admin-web/AGENTS.md`
