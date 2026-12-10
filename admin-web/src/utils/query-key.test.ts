// @vitest-environment node
// query-key 单测：qk 形状 + qkPrefix 的失效匹配语义。
// 用**真 QueryClient** 实测失效结果（不自证字符串逻辑）：queryKey 过滤是逐元素匹配，
// { queryKey: ['task'] } 匹配不到 ['task.list', …]＝静默 no-op，qkPrefix 必须走 predicate。
import { describe, it, expect } from 'vitest';
import { QueryClient } from '@tanstack/vue-query';
import { qk, qkPrefix } from './query-key';

const isInvalidated = (qc: QueryClient, key: unknown[]): boolean => {
  const query = qc.getQueryCache().find({ queryKey: key, exact: true });
  if (!query) throw new Error(`测试夹具缺失查询：${JSON.stringify(key)}`);
  return query.state.isInvalidated;
};

describe('qk', () => {
  it('产出 [action, params] / [action]', () => {
    expect(qk('item.list', { team_id: 'st_1' })).toEqual(['item.list', { team_id: 'st_1' }]);
    expect(qk('item.list')).toEqual(['item.list']);
  });
});

describe('qkPrefix', () => {
  it('失效模块全部子 action，不误伤他域与同前缀异域', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['task.list', { page: 1 }], 1);
    qc.setQueryData(['task.detail', { team_id: 1 }], 2);
    qc.setQueryData(['taskX.list'], 3);
    qc.setQueryData(['role.list'], 4); // 反例：他域查询不得被误伤

    await qc.invalidateQueries(qkPrefix('task'));

    expect(isInvalidated(qc, ['task.list', { page: 1 }])).toBe(true);
    expect(isInvalidated(qc, ['task.detail', { team_id: 1 }])).toBe(true);
    expect(isInvalidated(qc, ['taskX.list'])).toBe(false);
    expect(isInvalidated(qc, ['role.list'])).toBe(false);
  });

  it('模块裸键 [modulePrefix] 自身也被命中', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['notify_point'], 1);
    await qc.invalidateQueries(qkPrefix('notify_point'));
    expect(isInvalidated(qc, ['notify_point'])).toBe(true);
  });

  it('回归钉死：queryKey 逐元素过滤对「模块.动作」键无效（qkPrefix 必须走 predicate）', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['task.list', { page: 1 }], 1);
    await qc.invalidateQueries({ queryKey: ['task'] });
    expect(isInvalidated(qc, ['task.list', { page: 1 }])).toBe(false);
  });
});
