// @vitest-environment node
// API 客户端单测：请求封装（{action,data} 包装 / Bearer token / 错误码 / 401 全局登出）
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { post, setToken, clearToken, registerUnauthorizedHandler } from './client';

// BE-06: client 模块顶部注册 axios 请求拦截器（X-Device-Id），mock 需补齐 interceptors 形状，否则模块加载即崩。
// post 的 mock 由 vi.hoisted 暴露为独立变量，测试直接引用该变量，避免把 axios.post 方法脱离对象引用（unbound-method）。
const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));
vi.mock('axios', () => ({ default: { post: postMock, interceptors: { request: { use: vi.fn() } } } }));

const mockedPost = postMock;

beforeEach(() => {
  mockedPost.mockReset();
  clearToken();
  // 401 通知有会话内一次性保护（notified401 置位后不再触发），每个用例前复位
  registerUnauthorizedHandler(() => {});
});

describe('client.post', () => {
  it('发送 {action, data} 且 code=0 时返回 data', async () => {
    mockedPost.mockResolvedValue({ data: { code: 0, msg: 'ok', data: { id: 1 } } });
    const data = await post('task.list', { team_id: 'st_1' });
    expect(data).toEqual({ id: 1 });
    expect(mockedPost).toHaveBeenCalledWith(
      '/api',
      { action: 'task.list', data: { team_id: 'st_1' } },
      expect.anything()
    );
  });

  it('携带 Bearer token', async () => {
    setToken('tok');
    mockedPost.mockResolvedValue({ data: { code: 0, msg: 'ok', data: null } });
    await post('team.list', {});
    const headers = (mockedPost.mock.calls[0]?.[2] ?? {}) as { headers?: Record<string, string> };
    expect(headers.headers?.Authorization).toBe('Bearer tok');
  });

  it('code!==0 抛出带 code 的错误', async () => {
    mockedPost.mockResolvedValue({ data: { code: 403, msg: '无权限', data: null } });
    await expect(post('task.list', {})).rejects.toMatchObject({ message: '无权限', code: 403 });
  });

  it('401 时 postOrThrow 清空 token', async () => {
    setToken('expired');
    mockedPost.mockResolvedValue({ data: { code: 401, msg: '未登录', data: null } });
    const { postOrThrow } = await import('./client');
    await expect(postOrThrow('team.list', {})).rejects.toMatchObject({ code: 401 });
    expect((await import('./client')).getToken()).toBe('');
  });

  it('携带 token 收到 401 触发注册的登出回调（方案A 全局登出）', async () => {
    setToken('valid');
    const h = vi.fn();
    registerUnauthorizedHandler(h);
    mockedPost.mockResolvedValue({ data: { code: 401, msg: '会话过期', data: null } });
    await expect(post('task.list', {})).rejects.toMatchObject({ code: 401 });
    expect(h).toHaveBeenCalledTimes(1);      // 触发全局登出回调
    expect((await import('./client')).getToken()).toBe(''); // 且立即清内存 token
  });

  it('并发 401 仅触发一次登出（notified 防抖）', async () => {
    setToken('valid');
    const h = vi.fn();
    registerUnauthorizedHandler(h);
    mockedPost.mockResolvedValue({ data: { code: 401, msg: '会话过期', data: null } });
    await Promise.allSettled([
      post('a.list', {}),
      post('b.list', {}),
      post('c.list', {}),
    ]);
    expect(h).toHaveBeenCalledTimes(1);
  });

  it('登录页无 token 的 401 不触发登出回调', async () => {
    // 未携带 token（登录轮询 checkLoginQr 场景）——401 是「未登录」正常态，不应全局登出
    const h = vi.fn();
    registerUnauthorizedHandler(h);
    mockedPost.mockResolvedValue({ data: { code: 401, msg: '未登录', data: null } });
    await expect(post('admin.checkLoginQr', {})).rejects.toMatchObject({ code: 401 });
    expect(h).not.toHaveBeenCalled();
  });

  it('登出后再登录（setToken 新会话）401 可再次触发', async () => {
    let h = vi.fn();
    registerUnauthorizedHandler(h);
    setToken('session1');
    mockedPost.mockResolvedValue({ data: { code: 401, msg: '会话过期', data: null } });
    await expect(post('a.list', {})).rejects.toMatchObject({ code: 401 });
    expect(h).toHaveBeenCalledTimes(1);

    // 模拟重新登录（applySession → setToken 新 token）→ notified401 重新武装
    h = vi.fn();
    registerUnauthorizedHandler(h);
    setToken('session2');
    mockedPost.mockResolvedValue({ data: { code: 401, msg: '会话过期', data: null } });
    await expect(post('b.list', {})).rejects.toMatchObject({ code: 401 });
    expect(h).toHaveBeenCalledTimes(1);
  });
});
