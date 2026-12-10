// @vitest-environment node
// useQueryTab：页面内 tab ↔ URL query 双向锚点（后台 tab 刷新回跳修复）
// 覆盖：缺省回落 / 非法值回落 + 规范化 / 切 tab 写回 URL / 保留其他 query / 自定义 key / 同值不重复导航
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, type EffectScope } from 'vue';
import * as vueRouter from 'vue-router';
import { useQueryTab } from './query-tab';

// 路由桩：reactive route + 记录 replace 调用（不引入真实 router，单测只验证锚点读写语义）
vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({ path: '/schedule', query: {} });
  const replace = vi.fn((to: { query?: Record<string, unknown> }) => {
    route.query = { ...(to.query || {}) };
    return Promise.resolve();
  });
  return {
    __route: route,
    __replace: replace,
    useRoute: () => route,
    useRouter: () => ({ replace }),
  };
});

interface RouterMockExports {
  __route: { path: string; query: Record<string, unknown> };
  __replace: { mockClear: () => void };
}

const mocked = vueRouter as unknown as RouterMockExports;
const route = mocked.__route;
const replace = mocked.__replace;

const SCHEDULE_TABS = ['matrix', 'shift', 'template', 'swap', 'rule', 'leave'] as const;

describe('useQueryTab', () => {
  let scope: EffectScope;

  // useQueryTab 内部的 watch 在组件里由组件作用域自动回收；单测没有组件作用域，
  // 不显式 scope.stop() 会把 watch 泄漏到后续用例（shuffle 下改 route.query 会触发旧 watch 写回），
  // 造成顺序依赖假红。scope.run 让每次调用挂到本用例的作用域，afterEach 统一回收。
  const make = (options: Parameters<typeof useQueryTab>[0]): ReturnType<typeof useQueryTab> => {
    const tab = scope.run(() => useQueryTab(options));
    if (!tab) throw new Error('effectScope.run 未返回 tab');
    return tab;
  };

  beforeEach(() => {
    scope = effectScope();
    route.path = '/schedule';
    route.query = {};
    replace.mockClear();
  });

  afterEach(() => {
    scope.stop();
  });

  it('URL 无锚点 → 回落默认 tab，并自动补齐规范锚点', () => {
    const tab = make({ valid: SCHEDULE_TABS, default: 'matrix' });
    expect(tab.value).toBe('matrix');
    // 规范化：缺失即补写，保证 URL 即唯一真相（菜单子项 ?tab=xxx 高亮因此稳定）
    expect(route.query).toEqual({ tab: 'matrix' });
  });

  it('URL 为合法值 → 采用该值（刷新停留原 tab）', () => {
    route.query = { tab: 'shift' };
    const tab = make({ valid: SCHEDULE_TABS, default: 'matrix' });
    expect(tab.value).toBe('shift');
  });

  it('URL 为非法值 → 回落默认并 replace 规范化（脏直链不炸页面）', () => {
    route.query = { tab: 'nope' };
    const tab = make({ valid: SCHEDULE_TABS, default: 'matrix' });
    expect(tab.value).toBe('matrix');
    expect(route.query).toEqual({ tab: 'matrix' });
  });

  it('切 tab 写回 URL，且保留其他 query 参数', () => {
    route.query = { tab: 'matrix', month: '2026-09' };
    const tab = make({ valid: SCHEDULE_TABS, default: 'matrix' });
    tab.value = 'template';
    expect(route.query).toEqual({ tab: 'template', month: '2026-09' });
  });

  it('支持自定义 key（审批中心 kind / scope 与 tab 并存）', () => {
    route.query = { kind: 'expense' };
    const kind = make({ key: 'kind', valid: ['all', 'leave', 'expense', 'swap'], default: 'all' });
    expect(kind.value).toBe('expense');
    kind.value = 'leave';
    expect(route.query).toEqual({ kind: 'leave' });
  });

  it('写入与当前相同的值 → 不产生多余导航', () => {
    route.query = { tab: 'shift' };
    const tab = make({ valid: SCHEDULE_TABS, default: 'matrix' });
    replace.mockClear();
    tab.value = 'shift';
    expect(replace).not.toHaveBeenCalled();
  });
});
