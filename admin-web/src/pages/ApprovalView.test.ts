// src/pages/ApprovalView.test.ts — N-29 红线：详情迟到响应竞态须有 seq 守卫
// 方案：docs/方案/-系统缺陷审计批三修复方案.md §批I·N-29
// 缺陷：selectItem/loadDetail 直写详情，快速连点 A→B 时 A 的迟到回包覆盖 B 的详情（串单）。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';

const post = vi.fn();
vi.mock('../api/client', () => ({
  post: (...args: unknown[]) => Promise.resolve(post(...args)),
  getToken: vi.fn(() => 'test-token'),
}));
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('../teams/badges', () => ({
  badges: { verify: 0, approval: 0, errorRecentCount: 0, errorLatest: '' },
  refreshBadges: vi.fn(),
}));
vi.mock('../teams/auth', () => ({
  auth: {
    token: 't', user: { id: '7', nickname: '老板' },
    teams: [{ id: '5', name: '店A' }], currentTeamId: '5',
    permissions: ['approval.view'],
  },
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useRoute: () => ({ query: {}, path: '/review', params: {} }),
}));

import ApprovalView from './ApprovalView.vue';

/** 通用审批引擎列表行（approval.center items 形态；kind 取注册表外名，页面按 kind 字符串透传） */
const ITEM_A = {
  kind: 'probe', id: 1, title: 'A 单', status: 'pending',
  member_id: 7, member_name: '小明', team_id: 5, team_name: '店A', approver_id: null, remind_count: 0,
};
const ITEM_B = { ...ITEM_A, id: 2, title: 'B 单' };

/** approval.detail 通用出参骨架（header/tasks/timeline/formContent/actions） */
function detailStub(title: string, formContent: Record<string, unknown> | null = null) {
  return {
    kind: 'probe',
    header: {
      title, status: 'pending', applicantId: 7, applicantName: '小明',
      createdAt: '2026-11-04 10:00:00', fields: [],
    },
    tasks: [],
    timeline: [],
    formContent,
    actions: {
      canApprove: false, canReject: false, canRollback: false, canCancel: false,
      canRemind: false, canWithdraw: false, canResubmit: false,
    },
  };
}

function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

interface Vm {
  selectItem: (it: unknown) => Promise<void>;
  detail: { header?: { title?: string } } | null;
}

function mountView() {
  return mount(ApprovalView, {
    global: {
      plugins: [[VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }]],
    },
  });
}

describe('ApprovalView 详情竞态守卫（N-29）', () => {
  beforeEach(() => post.mockReset());

  it('A 的迟到回包不得覆盖 B 的详情（连点 A→B，A 后返回）', async () => {
    const late = deferred<Record<string, unknown>>();
    post.mockImplementation((action: unknown, data: Record<string, unknown> = {}) => {
      if (typeof action !== 'string') return Promise.resolve({});
      if (action === 'approval.registry') return Promise.resolve([{ kind: 'probe', label: '探针单', visible_in_center: true, capabilities: {} }]);
      if (action === 'approval.center') return Promise.resolve({ items: [], counts: { todo: 0, all: 0, initiated: 0 } });
      if (action === 'approval.detail') {
        if (data.business_id === 1) return Promise.resolve(late.promise);
        return Promise.resolve(detailStub('B'));
      }
      if (action === 'approval.commentList') return Promise.resolve({ comments: [] });
      return Promise.resolve({});
    });
    const w = mountView();
    await flushPromises();
    const vm = w.vm as unknown as Vm;
    void vm.selectItem(ITEM_A);
    await Promise.resolve();
    await vm.selectItem(ITEM_B);
    await flushPromises();
    expect(vm.detail?.header?.title).toBe('B');
    late.resolve(detailStub('A迟到'));
    await flushPromises();
    expect(vm.detail?.header?.title, 'A 迟到响应应被 seq 守卫丢弃（不得覆盖当前选中项）').toBe('B');
    w.unmount();
  });

  it('对照：单次选择详情正常加载并显示（守卫不误伤）', async () => {
    post.mockImplementation((action: unknown) => {
      if (typeof action !== 'string') return Promise.resolve({});
      if (action === 'approval.registry') return Promise.resolve([{ kind: 'probe', label: '探针单', visible_in_center: true, capabilities: {} }]);
      if (action === 'approval.center') return Promise.resolve({ items: [], counts: { todo: 0, all: 0, initiated: 0 } });
      if (action === 'approval.detail') return Promise.resolve(detailStub('A'));
      if (action === 'approval.commentList') return Promise.resolve({ comments: [] });
      return Promise.resolve({});
    });
    const w = mountView();
    await flushPromises();
    const vm = w.vm as unknown as Vm;
    await vm.selectItem(ITEM_A);
    await flushPromises();
    expect(vm.detail?.header?.title).toBe('A');
    w.unmount();
  });

  it('注册表空集＝暂无可审单据类型（空态陈述句，不留死 tab）', async () => {
    post.mockImplementation((action: unknown) => {
      if (typeof action !== 'string') return Promise.resolve({});
      if (action === 'approval.registry') return Promise.resolve([]);
      if (action === 'approval.center') return Promise.resolve({ items: [], counts: { todo: 0, all: 0, initiated: 0 } });
      return Promise.resolve({});
    });
    const w = mountView();
    await flushPromises();
    expect(w.text()).toContain('暂无可审单据类型');
    expect(w.findAll('[role="tablist"]').length).toBe(0);
    w.unmount();
  });
});

// ===== 附加表单渲染（formContent 为通用腿：拍照字段渲染成图，非图片数组按原文本渲染） =====
describe('ApprovalView 附加表单图片渲染', () => {
  beforeEach(() => post.mockReset());

  /** 按 approval.detail 回包渲染详情，返回 wrapper */
  async function mountDetail(formContent: Record<string, unknown> | null) {
    post.mockImplementation((action: unknown) => {
      if (typeof action !== 'string') return Promise.resolve({});
      if (action === 'approval.registry') return Promise.resolve([{ kind: 'probe', label: '探针单', visible_in_center: true, capabilities: {} }]);
      if (action === 'approval.center') return Promise.resolve({ items: [ITEM_A], counts: { todo: 1, all: 1, initiated: 0 } });
      if (action === 'approval.detail') return Promise.resolve(detailStub('A', formContent));
      if (action === 'approval.commentList') return Promise.resolve({ comments: [] });
      return Promise.resolve({});
    });
    const w = mountView();
    await flushPromises();
    await (w.vm as unknown as Vm).selectItem(ITEM_A);
    await flushPromises();
    return w;
  }

  it('有拍照字段：渲染缩略图网格，不把引用串 JSON 直出给老板', async () => {
    const w = await mountDetail({ 现场照片: ['/uploads/form/p1.jpg'] });
    expect(w.findAll('img')).toHaveLength(1);
    expect(w.text()).not.toContain('/uploads/form/p1.jpg');
    w.unmount();
  });

  it('对照：非图片数组仍按原文本渲染（判据须整组都是上传引用）', async () => {
    const w = await mountDetail({ 标签: ['收银', '夜班'] });
    expect(w.findAll('img')).toHaveLength(0);
    expect(w.text()).toContain('["收银","夜班"]');
    w.unmount();
  });

  it('无附加表单：整块表单区不出现（不留空壳）', async () => {
    const w = await mountDetail(null);
    expect(w.text()).not.toContain('审批附加表单');
    w.unmount();
  });
});
