// 后台版本闸测试（P2-23 ①）。
// 钉死三件事：① 构建戳解析对属性顺序不敏感、缺 meta 即空串；② 判据只在「两侧都有戳且不相等」时成立；
// ③ 判不出（dev 无戳／请求失败／现役 HTML 无 meta）一律静默，禁误报「有新版本」打扰老板。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const warning = vi.fn();
vi.mock('vue-sonner', () => ({ toast: { warning: (t: string, o: unknown) => { warning(t, o); } } }));

import { checkReleaseDrift, localBuildStamp, parseBuildStamp } from './version-gate';

const HTML_WITH = (stamp: string) =>
  `<html><head><meta name="app-build" content="${stamp}" /></head><body></body></html>`;

function setLocalMeta(stamp: string | null): void {
  document.head.innerHTML = stamp ? `<meta name="app-build" content="${stamp}" />` : '';
}

describe('parseBuildStamp · 构建戳解析', () => {
  it('name 在前的 meta：取到 content', () => {
    expect(parseBuildStamp(HTML_WITH('eb93627+20261002-1915'))).toBe('eb93627+20261002-1915');
  });

  it('content 在前（属性顺序无关）：同样取到', () => {
    expect(parseBuildStamp('<meta content="abc+1" name="app-build">')).toBe('abc+1');
  });

  it('单引号写法同样识别', () => {
    expect(parseBuildStamp("<meta name='app-build' content='a1b2c3+4'>")).toBe('a1b2c3+4');
  });

  it('缺 meta（dev 页／上一代未注入的包）→ 空串', () => {
    expect(parseBuildStamp('<html><head><title>示例项目</title></head></html>')).toBe('');
  });

  it('有 meta 但无 content → 空串（不抛）', () => {
    expect(parseBuildStamp('<meta name="app-build">')).toBe('');
  });
});

describe('localBuildStamp · 所载包构建戳', () => {
  beforeEach(() => { setLocalMeta(null); });

  it('页面 HTML 注入了 app-build → 读出该戳', () => {
    setLocalMeta('1111111+20261001-0800');
    expect(localBuildStamp()).toBe('1111111+20261001-0800');
  });

  it('dev（vite serve 不注入）→ 空串', () => {
    expect(localBuildStamp()).toBe('');
  });
});

describe('checkReleaseDrift · 现役包比对', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    warning.mockClear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    setLocalMeta('1111111+20261001-0800');
  });

  it('现役与所载同戳 → ok，不提示', async () => {
    fetchMock.mockResolvedValue({ ok: true, text: () => Promise.resolve(HTML_WITH('1111111+20261001-0800')) });
    expect(await checkReleaseDrift()).toBe('ok');
    expect(warning).not.toHaveBeenCalled();
  });

  it('现役比所载新 → stale，且提示带一键刷新动作', async () => {
    fetchMock.mockResolvedValue({ ok: true, text: () => Promise.resolve(HTML_WITH('2222222+20261002-1915')) });
    expect(await checkReleaseDrift()).toBe('stale');
    expect(warning).toHaveBeenCalledTimes(1);
    const opts = (warning.mock.calls[0]?.[1] ?? {}) as { action?: { label?: string } };
    expect(opts.action?.label).toBe('立即刷新');
  });

  it('拉取必须绕缓存（no-store + 时间串），否则比的是自己的缓存 ⇒ 闸恒绿', async () => {
    fetchMock.mockResolvedValue({ ok: true, text: () => Promise.resolve(HTML_WITH('2222222+20261002-1915')) });
    await checkReleaseDrift();
    const [url, init] = fetchMock.mock.calls[0] as [string, { cache?: string }];
    expect(url).toMatch(/^\/index\.html\?_r=\d+$/);
    expect(init.cache).toBe('no-store');
  });

  it('所载包无戳（dev）→ unknown 且不发请求', async () => {
    setLocalMeta(null);
    expect(await checkReleaseDrift()).toBe('unknown');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  it('请求失败 → unknown 静默（离线/网关抖动不许弹「有新版本」）', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    expect(await checkReleaseDrift()).toBe('unknown');
    expect(warning).not.toHaveBeenCalled();
  });

  it('非 2xx（如被 301/403 拦）→ unknown 静默', async () => {
    fetchMock.mockResolvedValue({ ok: false, text: () => Promise.resolve('') });
    expect(await checkReleaseDrift()).toBe('unknown');
    expect(warning).not.toHaveBeenCalled();
  });

  it('现役 HTML 无 meta（现役包早于本闸）→ unknown 静默', async () => {
    fetchMock.mockResolvedValue({ ok: true, text: () => Promise.resolve('<html><head></head></html>') });
    expect(await checkReleaseDrift()).toBe('unknown');
    expect(warning).not.toHaveBeenCalled();
  });
});
