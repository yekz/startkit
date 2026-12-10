// utils/url 缩略图封装测试（服务端缩略图批，方案 docs/方案/-服务端图片缩略图方案.md §5.2/§5.3）
// 钉展示位封装 thumbSrc 的派生规则与 fail-safe：/uploads/ 原图 → thumbs/<档>/…（发射格式统一 .webp）；
// 非 /uploads/ 形态（外链 / 空值 / 已派生）原样返回，不误伤存量数据。
// onThumbError 钉 error 回退链：切原图 + dataset 标记防回环（原图 404 时不再反复重试）。
import { describe, expect, it } from 'vitest';
import { onThumbError, thumbSrc } from './url';

describe('thumbSrc · 展示位缩略图封装', () => {
  it('sm 档（≤200rpx 小图/头像）：/uploads/ 原图 → thumbs/sm，发射格式统一 .webp', () => {
    expect(thumbSrc('/uploads/photos/a.png', 'sm')).toBe('/uploads/thumbs/sm/photos/a.webp');
  });

  it('md 档（>200rpx / 全宽 / 长正文渲染）：/uploads/ 原图 → thumbs/md', () => {
    expect(thumbSrc('/uploads/misc/2026/x.jpeg', 'md')).toBe('/uploads/thumbs/md/misc/2026/x.webp');
  });

  // 存量两代并存：旧 .jpg 缩略串同样判「已派生」原样返回，不被改写成盘上不存在的 .webp
  it('已派生路径幂等：thumbs/ 段不二次派生', () => {
    expect(thumbSrc('/uploads/thumbs/sm/photos/a.jpg', 'sm')).toBe('/uploads/thumbs/sm/photos/a.jpg');
    expect(thumbSrc('/uploads/thumbs/md/misc/2026/x.webp', 'md')).toBe('/uploads/thumbs/md/misc/2026/x.webp');
  });

  it('非 /uploads/ 形态原样：外链与空值保持不动', () => {
    expect(thumbSrc('https://cdn.example.com/a.png', 'sm')).toBe('https://cdn.example.com/a.png');
    expect(thumbSrc('', 'sm')).toBe('');
  });

});

describe('onThumbError · 缩略图失败回退原图', () => {
  function fire(raw: string) {
    const img = document.createElement('img');
    img.src = '/uploads/thumbs/sm/photos/a.jpg';
    const evt = { target: img } as unknown as Event;
    onThumbError(evt, raw);
    onThumbError(evt, raw); // 二次触发模拟原图也 404 的回环压力
    return img;
  }

  it('回退到原图并打标记，二次触发不再改写（防回环）', () => {
    const img = fire('/uploads/photos/a.jpg');
    expect(img.dataset.thumbFallback).toBe('1');
    expect(img.getAttribute('src')).toBe('/uploads/photos/a.jpg');
  });

  it('raw 为空或非元素 target：静默不动，不留标记', () => {
    const img = document.createElement('img');
    img.src = '/uploads/thumbs/sm/x.jpg';
    onThumbError({ target: img } as unknown as Event, '');
    expect(img.dataset.thumbFallback).toBeUndefined();
    onThumbError({ target: null } as unknown as Event, '/uploads/x.jpg');
    expect(img.dataset.thumbFallback).toBeUndefined();
  });
});
