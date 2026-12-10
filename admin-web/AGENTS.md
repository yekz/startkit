# admin-web 域 · AI 指令

> 本文件不依赖宿主自动注入。按根 `AGENTS.md` 3.1 索引读取。

> 触发条件：改 `admin-web/**`、构建 dist、部署后台、写前端守卫。
> 改本域文件前，先读本文件。

## 一、恒真约束

1. dist 在本机构建。禁在 ECS 侧编译。
2. dist 内容直出到 `ADMIN_WEB_DIST_DIR`。`index.html` 必须在根。
3. 构建行须带 `MSYS2_ENV_CONV_EXCL=<VAR>`。
4. 上传前必做产物硬断言。命中 `Program Files/Git` 即拒传。
5. 前端守卫一律落 vitest。禁落 pytest。
6. 缺 `node_modules` 时先装包，再跑验证。

### 编码前必读

改 `admin-web/**` 代码前，先执行两步。这一步是命令，不是建议。

1. 读 `admin-web/eslint.config.js` 与 `admin-web/tsconfig.json`。
2. 读一份同域现有文件。Vue 页面读 `admin-web/src/App.vue`。TS 模块读 `admin-web/src/main.ts`。

- 需要确认某文件实际生效的规则时，跑 `cd admin-web && npx --no-install eslint --print-config src/main.ts`。该命令在 2026-11-08 实测 rc=0。
- 规则从配置派生。本文件不手抄规则。依据是铁律 11.4。
- 把本次改动会命中的规则写进根 `AGENTS.md` 1.4 闸 3 的完成定义。
- 写完代码跑 `cd admin-web && npm run lint`。自动修用 `npm run lint:fix`。
- 依据：GitHub 官方的「命令前置、代码示例胜过解释」。Vercel 实测按需 skill 有 56% 不触发，常驻命令没有这个决策点。

## 二、dist 构建与上传

- 触发链、参数、OOM 边界与产物形态契约的唯一权威源是 `docs/ops/一键部署.md` 第一章「两端全景」。本文件不复制这些值。
- 常驻红线只有一条：dist 在本机构建。`index.html` 必须在 `ADMIN_WEB_DIST_DIR` 根目录。多嵌一层 `dist/` 会让整站 403。
- 本机打不出 dist 时，才用 `deploy.sh --ecs-build-web` 回退 ECS 侧构建。回退分支详见一键部署文档。

## 三、Git Bash 路径换算

- Git Bash 会把「形似绝对路径」的 env 值换算成 MSYS 根的 Windows 路径。
- 本机实测：`VITE_API_BASE=/api node …` 拿到 `D:/Program Files/Git/api`。
- vite 把它烘焙进 dist 后，线上每个请求死于 `Unsupported protocol D:`。2026-10-04 首包炸后台登录。
- macOS 没有这一层，所以同一行在 macOS 上永不露馅。
- 姿势：构建行加 `MSYS2_ENV_CONV_EXCL=<VAR>` 定向豁免。全局豁免是 `MSYS_NO_PATHCONV=1`。
- 上传前对产物做硬断言：

```bash
grep -rl "Program Files/Git" <dist>/assets/
```

- 命中即拒传。该断言已落在 `scripts/deploy.sh::build_and_upload_web`。

## 四、依赖与守卫

- `admin-web` 无 `node_modules` 时，`npm run type-check`、`npm run test`、`npm run lint` 全部报 `command not found`。
- 修复：`cd admin-web && npm install --install-links=true`。
- 前端守卫一律落 `admin-web/src` 下的 `*.test.ts`，用 vitest。禁落 pytest。
- 根因：`scripts/git-hooks/pytest_scope.py` 的裁剪段跳过 `admin-web`。写成 pytest 用例永远不会执行。
- 小程序端守卫仍落根 `tests/` 的 pytest。两端落点不对称是既定架构，不是疏漏。
- 现有范例：`admin-web/src/styles/control-height.test.ts`。

## 五、验证

| 场景 | 命令 |
|---|---|
| 类型检查 | `cd admin-web && npm run type-check` |
| 单元回归 | `cd admin-web && npm run test` |
| lint | `cd admin-web && npm run lint` |
| 本地启动 | `cd admin-web && npm run dev` |

## 六、指针

- 铁律全文：`docs/system/工程纪律手册.md` §七
- 部署入口与两端判定：根 `AGENTS.md` 第一章
- 脚本与 ECS 域事实：`scripts/AGENTS.md`
