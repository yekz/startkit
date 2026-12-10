# tests/e2e · 后台主链路 E2E

> 前置条件（当前环境不自动执行，需按步骤人工/CI 触发）：
> 1. admin-web 可访问（本地 `npm run dev` 起 5181，或线上 ECS nginx 已发布）；
> 2. server（AdonisJS）在本机 `127.0.0.1:3340` 运行且会话登录可用（`admin.login`）；
> 3. 提供 owner 用户 openid（环境变量 `ADMIN_OPENID`）。

## 运行步骤

```bash
cd admin-web
npm i -D @playwright/test
npx playwright install chromium

# 本地后端预览（vite 同源代理 /api → server 127.0.0.1:3340，绕过浏览器跨域/代理限制）：
# 关键：dev server 必须让前端走相对 /api（VITE_API_BASE 未设时代码默认即是，见 src/api/client.ts），
#       不要填真实网关绝对地址（浏览器直连会被 CORS 拦截，报「网络请求失败」）。
npm run dev &   # vite.config.ts 固定端口 5181（strictPort）

# 触发冒烟（playwright.config.mjs 已指向 ../tests/e2e）：
ADMIN_BASE_URL=http://localhost:5181 ADMIN_OPENID=<owner-openid> \
  npx playwright test --config playwright.config.mjs
```

## 覆盖链路

- 登录（admin.login）→ /inventory /review /reports /audit /settings 五页主链路冒烟；
- 未配置 ADMIN_OPENID 时 beforeEach 显式失败（不再静默 skip，避免「假绿」）。

## 说明

- Playwright E2E 依赖真实后端与线上 nginx 托管，作为**发布前人工冒烟项**，不纳入任何自动门禁（CI 已整体删除，见 `docs/testing/测试体系全貌.md` §6）。
- 后端就绪检查：`curl -X POST http://127.0.0.1:3340/api -d '{"action":"admin.login","data":{"openid":"..."}}'`（路由注册见 `server/start/routes.ts:57`）。
