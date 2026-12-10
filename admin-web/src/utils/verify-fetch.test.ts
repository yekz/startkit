// @vitest-environment node
// src/utils/verify-fetch.test.ts — N-11 红线：核验数据拉取必须服务端过滤 + 分页拉全
//
// 背景（docs/方案/-系统缺陷审计-新增缺陷批次.md N-11）：
//   VerifyView/badges 用 task.list 缺省请求（无 status、无分页 → 后端默认 20 条 due_at desc
//   窗口）再客户端 filter submitted/escalated——待核验第 21 条起不可见也不可计数，
//   核验积压被静默吞掉。修法：fetchByStatus 按 status 过滤 + page/page_size=100 循环拉全；
//   badge 用两个 page_size=1 请求读 total 之和。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('../api/client', () => ({
  post: (...args: unknown[]) => Promise.resolve(post(...args)),
}));

const { fetchByStatus, countVerifyPending } = await import('./verify-fetch');

function page(instances: unknown[], total: number) {
  return { instances, total };
}

describe('fetchByStatus（核验列表服务端过滤 + 分页拉全）', () => {
  beforeEach(() => post.mockReset());
  it('请求必带 status / page / page_size（禁缺省 20 条窗口）', async () => {
    post.mockResolvedValueOnce(page([{ id: 1 }], 1));
    await fetchByStatus('submitted');
    expect(post).toHaveBeenCalledWith('task.list', {
      status: 'submitted', page: 1, page_size: 100,
    });
  });

  it('跨页聚合：total=150 → 两页拉满即停，共 150 条', async () => {
    post
      .mockResolvedValueOnce(page(Array.from({ length: 100 }, (_, i) => ({ id: i })), 150))
      .mockResolvedValueOnce(page(Array.from({ length: 50 }, (_, i) => ({ id: 100 + i })), 150));
    const rows = await fetchByStatus('escalated');
    expect(rows).toHaveLength(150);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith('task.list', {
      status: 'escalated', page: 2, page_size: 100,
    });
  });

  it('不足一页即停（total 缺省/异常时以短页兜底，不无限翻页）', async () => {
    post.mockResolvedValueOnce(page([{ id: 1 }, { id: 2 }], 2));
    const rows = await fetchByStatus('submitted');
    expect(rows).toHaveLength(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('脏响应（缺 instances 字段）按空处理不抛', async () => {
    post.mockResolvedValueOnce({ total: 0 });
    await expect(fetchByStatus('submitted')).resolves.toEqual([]);
  });
});

describe('countVerifyPending（badge 同口径：两 status 各一次 page_size=1 读 total 之和）', () => {
  beforeEach(() => post.mockReset());

  it('submitted.total + escalated.total，本地不再 filter 默认页', async () => {
    post
      .mockResolvedValueOnce({ instances: [], total: 37 })
      .mockResolvedValueOnce({ instances: [], total: 5 });
    await expect(countVerifyPending()).resolves.toBe(42);
    expect(post).toHaveBeenNthCalledWith(1, 'task.list', {
      status: 'submitted', page: 1, page_size: 1,
    });
    expect(post).toHaveBeenNthCalledWith(2, 'task.list', {
      status: 'escalated', page: 1, page_size: 1,
    });
  });

  it('单侧失败按 0 计（badge 静默容错，另一侧照常）', async () => {
    post
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ instances: [], total: 8 });
    await expect(countVerifyPending()).resolves.toBe(8);
  });
});
