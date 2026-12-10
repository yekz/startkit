// @vitest-environment node
// src/composables/use-approval-realtime.test.ts — 审批中心 SSE 消费端（方案）
// 钉死四件事：① 视角→频道映射（单店/全店聚合/未登录零订）② 失效信号→['approval'] 失效+badge 重拉
// ③ 登出拆流、换 token 重订 ④ 断线重连补拉一次（D3 之外的即时追平）。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import type { QueryClient } from '@tanstack/vue-query';

/** 假 Transmit 侧的类型面（禁 any：只声明用例断言/驱动到的键） */
interface FakeMiniRequest { url: string; init: RequestInit }
interface FakeMiniClient {
  createRequest(path: string, body: Record<string, unknown>): FakeMiniRequest;
  send(request: FakeMiniRequest): Promise<Response>;
}
interface FakeTransmitOpts {
  baseUrl: string;
  httpClientFactory: (baseUrl: string, uid: string) => FakeMiniClient;
}
interface FakeSubscription {
  onMessage(fn: (m: unknown) => void): () => void;
  create(): Promise<void>;
  delete(): Promise<void>;
}
interface FakeClient {
  opts: FakeTransmitOpts;
  subs: Map<string, { created: number; deleted: number; msgHandler: ((m: unknown) => void) | null }>;
  connected: Array<() => void>;
  closed: number;
  subscription(channel: string): FakeSubscription;
}

const { fake } = vi.hoisted(() => ({
  fake: {
    clients: [] as FakeClient[],
  },
}));

vi.mock('@adonisjs/transmit-client', () => {
  return {
    Transmit: class FakeTransmit implements FakeClient {
      opts: FakeTransmitOpts;
      subs = new Map<string, { created: number; deleted: number; msgHandler: ((m: unknown) => void) | null }>();
      connected: Array<() => void> = [];
      closed = 0;
      constructor(opts: FakeTransmitOpts) {
        this.opts = opts;
        fake.clients.push(this);
      }
      subscription(channel: string) {
        let s = this.subs.get(channel);
        if (!s) {
          s = { created: 0, deleted: 0, msgHandler: null };
          this.subs.set(channel, s);
        }
        // 局部常量收窄：闭包内保持非 undefined 类型（不用 `!`）
        const entry = s;
        const opts = this.opts;
        return {
          onMessage(fn: (m: unknown) => void) { entry.msgHandler = fn; return () => { entry.msgHandler = null }; },
          async create() {
            entry.created++;
            const f = opts.httpClientFactory(opts.baseUrl, 'uid-1');
            await f.send(f.createRequest('/__transmit/subscribe', { channel }));
          },
          delete() { entry.deleted++; return Promise.resolve(); },
        };
      }
      on(event: string, cb: () => void) { if (event === 'connected') this.connected.push(cb); }
      close() { this.closed++; }
    },
  };
});

vi.mock('../teams/auth', async () => {
  const { reactive } = await import('vue');
  const auth = reactive({
    token: '',
    currentTeamId: '',
    teams: [] as Array<{ id: number | string; name: string }>,
  });
  return { auth, isAllTeamsScope: (v: unknown) => v === '__all__' };
});

const refreshBadges = vi.fn();
vi.mock('../teams/badges', () => ({ refreshBadges: () => { refreshBadges(); } }));
vi.mock('../api/client', () => ({ getToken: () => 'tok' }));

import { auth } from '../teams/auth';
import { startApprovalRealtime, __resetApprovalRealtime } from './use-approval-realtime';

const invalidateQueries = vi.fn();
// 只桩 invalidateQueries 一枚（QueryClient 其余面本用例不触），故经 unknown 双跳而非构造完整实例
const queryClient = { invalidateQueries } as unknown as QueryClient;

function lastClient(): FakeClient {
  const c = fake.clients[fake.clients.length - 1];
  if (!c) throw new Error('当前无 Transmit 客户端实例');
  return c;
}

/** 取指定订阅，缺失即抛错（测试夹具不应缺项，不用 `!`）。 */
function subOf(client: FakeClient, channel: string) {
  const sub = client.subs.get(channel);
  if (!sub) throw new Error(`缺少订阅 ${channel}`);
  return sub;
}

beforeEach(() => {
  __resetApprovalRealtime();
  fake.clients.length = 0;
  invalidateQueries.mockClear();
  refreshBadges.mockClear();
  auth.token = '';
  auth.currentTeamId = '';
  auth.teams = [];
  // node 环境下源码 transmitBaseUrl() 读 window.location.origin，须补桩（测试自身不依赖 DOM）。
  vi.stubGlobal('window', { location: { origin: 'http://localhost' } });
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
});

describe('use-approval-realtime', () => {
  it('单店视角登录态 → 订 approval/team/<id> 一条', () => {
    auth.token = 't1';
    auth.currentTeamId = 5;
    startApprovalRealtime(queryClient);
    expect(lastClient().opts.baseUrl).toBeTruthy();
    expect([...lastClient().subs.keys()]).toEqual(['approval/team/5']);
    expect(subOf(lastClient(), 'approval/team/5').created).toBe(1);
  });

  it('全店聚合视角 → 按授权店逐家订', () => {
    auth.token = 't1';
    auth.currentTeamId = '__all__';
    auth.teams = [{ id: 5, name: 'A' }, { id: 7, name: 'B' }] as unknown as typeof auth.teams;
    startApprovalRealtime(queryClient);
    expect([...lastClient().subs.keys()].sort()).toEqual(['approval/team/5', 'approval/team/7']);
  });

  it('未登录 → 零订阅零客户端', () => {
    startApprovalRealtime(queryClient);
    expect(fake.clients.length).toBe(0);
  });

  it('收到失效信号 → 失效 [approval] 前缀 + 重拉 badge；信号载荷不读', async () => {
    auth.token = 't1';
    auth.currentTeamId = 5;
    startApprovalRealtime(queryClient);
    const sub = subOf(lastClient(), 'approval/team/5');
    const handler = sub.msgHandler;
    if (!handler) throw new Error('订阅未注册消息处理器');
    handler({ kind: 'approval:completed' });
    await nextTick();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['approval'] });
    expect(refreshBadges).toHaveBeenCalled();
  });

  it('切店视角 → 删旧订新', async () => {
    auth.token = 't1';
    auth.currentTeamId = 5;
    startApprovalRealtime(queryClient);
    auth.currentTeamId = 7;
    await nextTick();
    const c = lastClient();
    expect(subOf(c, 'approval/team/5').deleted).toBe(1);
    expect(subOf(c, 'approval/team/7').created).toBe(1);
  });

  it('登出 → 拆订阅关流；再登录 → 新客户端重订', async () => {
    auth.token = 't1';
    auth.currentTeamId = 5;
    startApprovalRealtime(queryClient);
    const c1 = lastClient();
    auth.token = '';
    await nextTick();
    expect(subOf(c1, 'approval/team/5').deleted).toBe(1);
    expect(c1.closed).toBe(1);
    auth.token = 't2';
    auth.currentTeamId = 7;
    await nextTick();
    expect(fake.clients.length).toBe(2);
    expect([...lastClient().subs.keys()]).toEqual(['approval/team/7']);
  });

  it('断线重连（connected 第二次）→ 补拉一次；首连不补', () => {
    auth.token = 't1';
    auth.currentTeamId = 5;
    startApprovalRealtime(queryClient);
    const c = lastClient();
    const onConnected = c.connected[0];
    if (!onConnected) throw new Error('未注册 connected 回调');
    onConnected();
    expect(invalidateQueries).not.toHaveBeenCalled();
    onConnected();
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(refreshBadges).toHaveBeenCalledTimes(1);
  });

  it('订阅请求经自造 httpClient 携带 Bearer（授权判定发生在 subscribe POST）', async () => {
    auth.token = 't1';
    auth.currentTeamId = 5;
    startApprovalRealtime(queryClient);
    const c = lastClient();
    await c.subscription('approval/team/5').create();
    const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const subCall = calls.find(([url]) => String(url).includes('/__transmit/subscribe'));
    if (!subCall) throw new Error('subscribe 必须经 fetch 发出');
    const init = subCall[1] as { headers?: Record<string, string> };
    expect(init.headers?.Authorization).toBe('Bearer tok');
  });
});
