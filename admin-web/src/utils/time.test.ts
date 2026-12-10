// @vitest-environment node
// admin-web 时间工具 · 东八口径单测（U-W-29 / U-P1-16 同族）
//
// 背景：后端 normalizeDateTime（@app/common）产出的 datetime 一律是**东八墙钟裸串**
// 'YYYY-MM-DD HH:mm:ss'（无时区偏移）。原 parse 直接 new Date(裸串) → 按浏览器/进程
// 本地时区解释，非东八机器上整体偏 (8 − 本地偏移) 小时，「刚刚」显示成「8 小时前」，
// 跨日边界还会多/少算一天。
//
// 本用例切进程 TZ 后直接调用（单次导入，不 resetModules——全量套件下重复动态 import
// 会触发重复 transform 而超时；Node 运行时改 process.env.TZ 即生效，且实现本身
// 不缓存任何解析结果，故单次导入同样能证明「结果与进程 TZ 无关」）。

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fmtFull, fmtRelative } from './time';

const ORIGINAL_TZ = process.env.TZ;

// 东八裸串（后端真实形态）
const BARE = '2026-09-17 12:00:00';
// 同一时刻的 UTC ISO（12:00+08:00 == 04:00Z）
const ISO_Z = '2026-09-17T04:00:00Z';

const TZS = ['UTC', 'Asia/Shanghai', 'America/New_York', 'Europe/London'];

afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ORIGINAL_TZ;
});

describe('time · 东八口径与进程 TZ 无关', () => {
  for (const tz of TZS) {
    it(`fmtFull 裸串恒按东八显示（TZ=${tz}）`, () => {
      process.env.TZ = tz;
      expect(fmtFull(BARE)).toBe('2026-09-17 12:00:00');
    });

    it(`fmtFull 带 Z 的 ISO 换算到东八（TZ=${tz}）`, () => {
      process.env.TZ = tz;
      expect(fmtFull(ISO_Z)).toBe('2026-09-17 12:00:00');
    });
  }

  it('fmtFull 纯日期按东八零点，不落到 08:00', () => {
    process.env.TZ = 'UTC';
    // 纯日期按东八零点解析；按 UTC 解析会显示成 08:00:00。
    expect(fmtFull('2026-09-17')).toBe('2026-09-17 00:00:00');
  });

  it('fmtRelative 跨日按东八日界（TZ=America/New_York 下旧实现会算成「昨天」）', () => {
    process.env.TZ = 'America/New_York';
    // 系统时间钉在东八  10:00（= UTC 02:00）
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-17T02:00:00Z'));

    // 东八  20:00 → 距东八「今天」两个自然日 ⇒ 走「前天」档（人性化收口 ）
    expect(fmtRelative('2026-09-15 20:00:00')).toBe('前天 20:00');
    // 东八  20:00 → 三天前 ⇒ 走「N 天前」档
    expect(fmtRelative('2026-09-14 20:00:00')).toBe('3 天前');
    // 东八  02:00 → 昨天
    expect(fmtRelative('2026-09-16 02:00:00')).toBe('昨天 02:00');
    // 同日 2 小时前 → 走小时分支
    expect(fmtRelative('2026-09-17 08:00:00')).toBe('2 小时前');
  });

  it('fmtRelative 非法输入不抛异常且不含 null/undefined', () => {
    process.env.TZ = 'UTC';
    for (const bad of ['', 'not-a-date', '2026-13-99 99:99:99']) {
      const out = fmtRelative(bad);
      expect(out).not.toContain('null');
      expect(out).not.toContain('undefined');
    }
  });
});

describe('time · 守卫未失效（反例仍能拦截）', () => {
  it('本地时区解释裸串确实与东八不同（证明本用例锁的是真差异）', () => {
    // TZ=UTC 时按本地解释裸串会偏 8 小时——若哪天有人把 parse 改回本地口径，
    // 上面那组「恒按东八显示」的断言就会红。
    process.env.TZ = 'UTC';
    const local = new Date('2026-09-17 12:00:00').getTime();
    const east8 = new Date('2026-09-17T12:00:00+08:00').getTime();
    expect((local - east8) / 3600000).toBe(8);
  });

  it('进程 TZ 切换在 Node 运行时确实生效（否则本组用例全是假绿）', () => {
    process.env.TZ = 'UTC';
    const utcHours = new Date('2026-09-17T12:00:00Z').getHours();
    process.env.TZ = 'Asia/Shanghai';
    const shHours = new Date('2026-09-17T12:00:00Z').getHours();
    expect(utcHours).toBe(12);
    expect(shHours).toBe(20);
  });
});

// N-37（批三）：badges 错误角标改用同一东八解析单源——parse 必须是导出面的一部分
describe('time · parse 导出（N-37 共用单源）', () => {
  it('parse：裸串按东八解析、空串返回 null', async () => {
    const { parse } = await import('./time');
    expect(parse('2026-09-17 12:00:00')?.getTime()).toBe(new Date('2026-09-17T12:00:00+08:00').getTime());
    expect(parse('')).toBeNull();
  });
});
