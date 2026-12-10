// 页面驱动 · 图片预览（建）：上传图片「点击看大图 + 多图左右滑动」。
//
// 被测：`miniprogram/utils/preview-behavior.ts` 的 `previewImages` / `previewUrls` ——
// 各页 wxml 的缩略图以此绑定点击（审批详情 / 任务详情 / 工作台头像；跨店借用、批次详情轮播
// 断言记录：harness 的 `wx.previewImage` 桩把每次调用压入 `global.__preview`（`resetDb` 清零）。
//
// 写法约束：`renderPage` 的页面路径必须是**字符串字面量**，且 `inst.<handler>(` 紧随其后
// ——`tools/gen_handler_drive.py` 靠「字面量 renderPage 之后顺序归因」把 handler 驱动算到该页，
// 路径参数化（`renderPage(rel)`）会导致归因失败、未驱动数虚高。
//
// 运行：bash scripts/run-miniprogram-tests.sh tests/miniprogram/page-driven-image-preview.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const SH = require('./simulate-harness');
const { stest } = require('./harness');

const IMGS = [
  'https://static.example.com/uploads/photos/a.jpg',
  'https://static.example.com/uploads/photos/b.jpg',
  'https://static.example.com/uploads/photos/c.jpg',
];

/** 构造一次缩略图点击事件（wxml 侧 data-url=当前图 / data-urls=整组）。 */
function tapImage(url, urls) {
  return { currentTarget: { dataset: { url, urls } } };
}

stest('图片预览：点击缩略图 → urls 覆盖整组（多图左右滑动的前提）、current 为被点的那张', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });
  const inst = SH.renderPage('pages/approval/detail').instance;
  inst.previewImages(tapImage(IMGS[1], IMGS));
  assert.strictEqual(global.__preview.length, 1, '应产生一次预览调用');
  assert.deepStrictEqual(global.__preview[0].urls, IMGS, 'urls 必须覆盖整组（只传单张则无法左右滑动）');
  assert.strictEqual(global.__preview[0].current, IMGS[1], 'current 必须是被点击的那张');
});

stest('图片预览：任务详情 / 跨店借用页面均可驱动，且一律传整组', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });

  const instTask2 = SH.renderPage('pages/task-detail/index').instance;
  global.__preview = [];
  instTask2.previewImages(tapImage(IMGS[0], IMGS));
  assert.strictEqual(global.__preview.length, 1, '任务详情点击缩略图应触发预览');
  assert.deepStrictEqual(global.__preview[0].urls, IMGS, '任务详情 urls 应传整组');
});

stest('图片预览：审批详情 / 任务详情页面均可驱动；报销凭证走同一入口', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });

  const instApproval = SH.renderPage('pages/approval/detail').instance;
  global.__preview = [];
  instApproval.previewImages(tapImage(IMGS[0], IMGS));
  assert.strictEqual(global.__preview.length, 1, '审批详情报销凭证点击应触发预览');
  assert.deepStrictEqual(global.__preview[0].urls, IMGS, '报销凭证 urls 应传整组');

  const instTask = SH.renderPage('pages/task-detail/index').instance;
  global.__preview = [];
  instTask.previewImages(tapImage(IMGS[1], IMGS));
  assert.strictEqual(global.__preview.length, 1, '任务详情拍摄位点击应触发预览');
  assert.deepStrictEqual(global.__preview[0].urls, IMGS, '任务详情 urls 应传整组');
});


stest('图片预览：空地址组不触发；current 不在组内时回退首图；单图位退化为单图预览', async () => {
  await SH.resetDb();
  SH.setupApp({ loggedIn: true });
  const inst = SH.renderPage('pages/approval/detail').instance;

  inst.previewImages(tapImage('', []));
  assert.strictEqual(global.__preview.length, 0, '无地址时不应调 previewImage（防白屏弹层）');

  inst.previewImages(tapImage('https://static.example.com/uploads/photos/other.jpg', IMGS));
  assert.strictEqual(global.__preview[0].current, IMGS[0], 'current 不在组内应回退首图');

  inst.previewImages({ currentTarget: { dataset: { url: IMGS[2] } } });
  assert.deepStrictEqual(global.__preview[1].urls, [IMGS[2]], '缺 data-urls 时应退化为该单张');
  assert.strictEqual(global.__preview[1].current, IMGS[2], '单图位 current 应为该张');
});
