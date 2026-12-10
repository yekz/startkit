// 后台主链路 E2E 冒烟（Playwright）
// 前置：admin-web 已 `npm run build` 并部署到静态托管（或本地 `npm run dev`），
// 路由：admin-web 采用 hash 模式（createWebHashHistory），路径以 /#/ 开头。
// 运行（需安装 @playwright/test）：
//   cd admin-web && npm i -D @playwright/test && npx playwright install chromium
//   npx playwright test ../tests/e2e/admin.spec.ts
// 后续编号顺移（③ 审计日志 / ④ 备份与设置），沿革＝台账 §6.13。
import { test, expect } from '@playwright/test';

const BASE = process.env.ADMIN_BASE_URL || 'http://localhost:5173';
// 登录 openid：由测试者提供（owner 用户 openid）
const ADMIN_OPENID = process.env.ADMIN_OPENID || '';

test.describe('后台五页主链路', () => {
  test.beforeEach(async ({ page }) => {
    // T1-02 修复：未配置 ADMIN_OPENID 时显式失败（原 test.skip 静默跳过低导致「假绿」——
    // 默认 CI/本地全部用例不执行却计为通过）。须配置后 E2E 才算数。
    expect(ADMIN_OPENID, '需配置 ADMIN_OPENID（owner 用户 openid）才能跑后台 E2E，否则断言不成立').toBeTruthy();
    await page.goto(`${BASE}/#/login`);
    await page.fill('input', ADMIN_OPENID);
    await page.getByRole('button', { name: '登录' }).click();
    await page.waitForURL(/(#\/inventory|#\/login)/);
  });

  test('① 库存总览：进入后渲染物品卡片区', async ({ page }) => {
    await page.goto(`${BASE}/#/inventory`);
    await expect(page.locator('.item-card').first()).toBeVisible({ timeout: 10000 });
  });

  test('② 审核中心：三页签可切换', async ({ page }) => {
    await page.goto(`${BASE}/#/review`);
    await expect(page.getByText('审核中心')).toBeVisible();
    await page.getByText('已通过').click();
    await expect(page.getByText('已驳回')).toBeVisible();
  });

  test('③ 审计日志：筛选与列表可见', async ({ page }) => {
    await page.goto(`${BASE}/#/audit`);
    // 「操作类型」仅为搜索框 placeholder（非可见文本）；筛选工具栏按钮恒在，且列表表头（时间/操作人/操作…）随数据渲染
    await expect(page.getByRole('button', { name: '筛选' })).toBeVisible({ timeout: 10000 });
  });

  test('④ 备份与设置：备份状态卡可见', async ({ page }) => {
    await page.goto(`${BASE}/#/settings`);
    await expect(page.getByText('备份状态')).toBeVisible({ timeout: 10000 });
  });
});
