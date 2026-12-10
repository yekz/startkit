// admin-web E2E 运行配置（后台主链路冒烟）
// 说明：默认打 spec 内的 http://localhost:5173（实际端口以 `ADMIN_BASE_URL` 传入为准，见 tests/e2e/README.md），
// API 由 vite dev server 同源反代到本机 server（127.0.0.1:3340），全程走回环、不经公网、无需系统代理。
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '../tests/e2e',
  timeout: 40000,
  expect: { timeout: 12000 },
  fullyParallel: false,
  use: {
    headless: true,
    actionTimeout: 15000,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  reporter: [['list']],
});
