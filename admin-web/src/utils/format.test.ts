// @vitest-environment node
// admin-web 保质期展示工具 · 「永不过期」哨兵读侧短路（裁-07）
//
// 背景：哨兵值 2999-12-31 落库后，小程序读侧（utils/format.ts::expireInfo）短路显「永不过期」，
// 本用例钉的是跨端一致性的后台半边：读侧必须认哨兵并短路，且哨兵值本身取自三端共享源。

import { describe, expect, it } from 'vitest';
import { NEVER_EXPIRE_DATE } from '@app/common';
import { expenseAmountText, expiryClass, expiryText } from './format';

describe('expiryText · 永不过期哨兵', () => {
  it('哨兵值显示「永不过期」而非距今天数', () => {
    expect(expiryText(NEVER_EXPIRE_DATE)).toBe('永不过期');
  });

  it('哨兵常量值即跨端约定的 2999-12-31', () => {
    expect(NEVER_EXPIRE_DATE).toBe('2999-12-31');
  });

  it('空值仍显「无保质期」', () => {
    expect(expiryText(null)).toBe('无保质期');
    expect(expiryText(undefined)).toBe('无保质期');
    expect(expiryText('')).toBe('无保质期');
  });

  it('普通日期口径不变（已过期 / N 天后）', () => {
    expect(expiryText('2000-01-01')).toMatch(/^已过期 \d+ 天$/);
    expect(expiryText('2099-01-01')).toContain('天后');
  });
});

describe('expiryClass · 永不过期哨兵', () => {
  it('哨兵落灰档（与小程序 expireInfo 的 cls=muted 同口径），不落成临期红', () => {
    expect(expiryClass(NEVER_EXPIRE_DATE)).toBe('text-muted-foreground');
  });
});

describe('expenseAmountText · 报销金额显示串（2026-10-02 列表页加「报销总额」列）', () => {
  it('整数补两位小数，与详情面同一形态', () => {
    expect(expenseAmountText(144)).toBe('144.00');
  });

  it('千分位分组（后台列表与小程序卡片字段行同源同形）', () => {
    expect(expenseAmountText(1234567.5)).toBe('1,234,567.50');
  });

  it('null／undefined／脏值退 0.00，禁 NaN 上屏', () => {
    expect(expenseAmountText(null)).toBe('0.00');
    expect(expenseAmountText(undefined)).toBe('0.00');
    expect(expenseAmountText('abc')).toBe('0.00');
  });

  it('字符串数值（decimal 列经 JSON 透传时的常见形态）照原值格式化', () => {
    expect(expenseAmountText('58.00')).toBe('58.00');
  });
});
