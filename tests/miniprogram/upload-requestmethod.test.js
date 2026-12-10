// MP-01 契约回归（「评论选图无反应」根因锁死）：
//   utils/upload.ts 的 uploadBatchAsRequestMethod 是 s-upload 的 requestMethod 适配器，
//   必须**原地改写**传入的 temps 对象并返回同一数组引用——
//   s-upload/index.ts upload() 用 done.find(d => d.url === f.url) 把结果匹配回 all 数组，
//   若返回新对象且 url 已改写，find 恒失配 → success 永不触发 → 受控列表零渲染（UI 静默）。
//   本用例曾在实现返回 {...f, url: rel} 时全红；expense/submit.ts uploadMethod 为正确范式。
const test = require('node:test');
const assert = require('node:assert');
const { compile } = require('./harness');
compile();

global.__storage = { syt_token: 'mock-token' };
const { uploadBatchAsRequestMethod } = require('@/utils/upload');

test('uploadBatchAsRequestMethod：返回同一数组引用（MP-01 对象同一性契约）', async () => {
  const temps = [
    { url: '/tmp/a.jpg', type: 'image', status: 'loading' },
    { url: '/tmp/b.jpg', type: 'image', status: 'loading' },
  ];
  const done = await uploadBatchAsRequestMethod(temps, 'photos');
  assert.strictEqual(done, temps, '必须返回入参同一数组（新数组引用会破坏 s-upload 的 url 匹配）');
  temps.forEach((f, i) => {
    assert.strictEqual(done[i], f, `第 ${i} 项必须是同一对象引用，禁止 {...f} 浅拷贝新对象`);
  });
});

test('uploadBatchAsRequestMethod：原地改写 url 为 /uploads 相对路径 + _displaySrc 原图/_thumbSrc 缩略图 + done 态', async () => {
  const temps = [{ url: '/tmp/c.jpg', type: 'image', status: 'loading' }];
  await uploadBatchAsRequestMethod(temps, 'photos');
  const f = temps[0];
  assert.match(f.url, /^\/uploads\/photos\/.+\.jpg$/, 'url 须改写为后端相对路径');
  assert.ok(f._displaySrc && /^https?:\/\//.test(f._displaySrc), '_displaySrc 须为拼好基址的可渲染原图地址（预览 src 依赖）');
  assert.match(f._thumbSrc, /\/uploads\/thumbs\/sm\/photos\/.+\.webp$/,
    '_thumbSrc 须为 sm 档缩略图地址（2026-09-30 缩略图批：网格显示位带宽友好，缺省才回退 _displaySrc）；' +
    '后缀＝缩略图 URL 单源 THUMB_EXT（packages/common/index.js，2026-10 起 .webp），非输入文件名后缀');
  assert.strictEqual(f.status, 'done');
  assert.strictEqual(f.percent, 100);
});

test('uploadBatchAsRequestMethod：走 harness 上传通道（POST /api/upload 带 Bearer）', async () => {
  global.__uploads = [];
  const temps = [{ url: '/tmp/d.jpg', type: 'image', status: 'loading' }];
  await uploadBatchAsRequestMethod(temps, 'photos');
  assert.strictEqual(global.__uploads.length, 1);
  assert.match(global.__uploads[0].url, /\/api\/upload$/);
  assert.strictEqual(global.__uploads[0].header.Authorization, 'Bearer mock-token');
});
