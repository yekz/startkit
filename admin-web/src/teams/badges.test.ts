// @vitest-environment node
// src/teams/badges.test.ts — N-11 红线：verify badge 走服务端过滤计数，禁本地 filter 默认页
// N-37 红线（批三）：近 1 小时错误角标须按东八解析裸串——非东八浏览器/Safari 禁裸 new Date(串)
import { beforeEach, describe, expect, it, vi } from 'vitest';

// TZ 须在模块加载前落定（Date 的裸串解析按进程时区）；N-37 用例依赖「本机 ≠ 东八」
process.env.TZ = 'UTC';

const post = vi.fn();
vi.mock('../api/client', () => ({
  post: (...args: unknown[]) => Promise.resolve(post(...args)),
}));
vi.mock('./auth', () => ({
  auth: { token: 't', permissions: [] as string[], currentTeamId: null },
}));

const { badges, refreshBadges } = await import('./badges');
const { auth } = await import('./auth');

describe('refreshBadges 核验角标（N-11）', () => {
  beforeEach(() => post.mockReset());

  // 〔2026-11-10 测试性能批 §三-3〕原「逐次 task.list 请求必带 status」断言已删：
  // refreshBadges 内部直调 countVerifyPending，请求形状与求和口径已由
  // utils/utils.test.ts 的 fetchByStatus / countVerifyPending 用例钉死；本用例只钉接线结果。
  it('badges.verify = submitted.total + escalated.total（服务端过滤计数，禁本地 filter 默认页）', async () => {
    post.mockImplementation((action: string, data: Record<string, unknown> = {}) => {
      if (action === 'task.list') {
        if (data.status === 'submitted') return Promise.resolve({ instances: [], total: 37 });
        if (data.status === 'escalated') return Promise.resolve({ instances: [], total: 5 });
        return Promise.resolve({ instances: [], total: 0 });
      }
      if (action === 'approval.center') return Promise.resolve({ counts: { todo: 1 } });
      return Promise.resolve({ total: 0 });
    });
    await refreshBadges();
    expect(badges.verify).toBe(42);
  });
});

/** 东八墙钟裸串（后端 normalizeDateTime 下发形态）：'YYYY-MM-DD HH:mm:ss'。 */
function east8Bare(ms: number): string {
  const e = new Date(ms + 8 * 3600_000);
  return e.toISOString().slice(0, 10) + ' ' + e.toISOString().slice(11, 19);
}

/** 错误日志接口固定回一条 created_at=bare 的记录，其余计数接口清零。 */
function mockErrorLogList(bare: string) {
  post.mockImplementation((action: string) => {
    if (action === 'admin.errorLogList') return Promise.resolve({ logs: [{ created_at: bare, message: 'm', action: 'a' }] });
    if (action === 'approval.center') return Promise.resolve({ counts: { todo: 0 } });
    if (action === 'request.list') return Promise.resolve({ total: 0 });
    return Promise.resolve({ instances: [], total: 0 });
  });
}

describe('错误角标东八解析（N-37）', () => {
  beforeEach(() => {
    post.mockReset();
    badges.errorRecentCount = 0;
    badges.errorLatest = '';
    (auth as { permissions: string[] }).permissions = ['backup.manage'];
  });

  it('环境自证：进程内改 process.env.TZ 即时改变裸串 Date 解析（红线依赖此性质）', () => {
    process.env.TZ = 'UTC';
    const utcMs = new Date('2026-06-01 08:00:00').getTime();
    process.env.TZ = 'Asia/Tokyo';
    const tyoMs = new Date('2026-06-01 08:00:00').getTime();
    expect(utcMs).toBe(Date.UTC(2026, 5, 1, 8));
    expect(tyoMs).toBe(utcMs - 9 * 3600_000);
  });

  it('东京浏览器（UTC+9）：30 分钟前的东八裸串错误仍须计入近 1 小时角标（漏计方向）', async () => {
    process.env.TZ = 'Asia/Tokyo';
    mockErrorLogList(east8Bare(Date.now() - 30 * 60_000));
    await refreshBadges();
    expect(badges.errorRecentCount, '裸串必按东八解析（+9 浏览器下误判 1.5 小时前即漏计）').toBe(1);
  });

  it('UTC 浏览器：2 小时前的东八裸串错误不得计入（按本地时区解析会把裸串当「未来」误落入 ≤1h 窗口）', async () => {
    process.env.TZ = 'UTC';
    mockErrorLogList(east8Bare(Date.now() - 2 * 3600_000));
    await refreshBadges();
    expect(badges.errorRecentCount, 'now−未来时间 为负 ≤3600s 即误计为近期，须为 0').toBe(0);
  });

  it('对照：东八浏览器（原生 TZ 即正确时区）30 分钟前错误计入，守卫不误伤', async () => {
    process.env.TZ = 'Asia/Shanghai';
    mockErrorLogList(east8Bare(Date.now() - 30 * 60_000));
    await refreshBadges();
    expect(badges.errorRecentCount).toBe(1);
  });
});
