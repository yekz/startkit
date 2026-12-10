// TaskDetailPanel 测试（后台任务中心右侧详情栏）
// 覆盖：① task.detail 拉取渲染（派生姓名 _creator_name/_assignee_names 可见，非数字 ID）
//       ② 完成情况只读回显（resolveForRef 提交分组 + 表单值格式化）
//       ③ 评论提交走 task.comment.add 契约
// FormMountPanel（escalated 表单区）stub 掉，聚焦详情栏自身逻辑。
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

vi.mock('../api/client', () => ({
  post: vi.fn(() => Promise.resolve({})),
  getToken: vi.fn(() => 'test-token'),
}));
import { post } from '../api/client';

import TaskDetailPanel from './TaskDetailPanel.vue';

const DETAIL = {
  instance: {
    id: 7, team_id: 1, name: '收银台整洁巡查（09-13）', status: 'verified',
    priority: 'P1', mode: 1, overdue: false, completed: true, completed_at: '2026-09-13 16:00:00',
    completion_nature: 'normal', due_at: '2026-09-13 18:00:00', created_at: '2026-09-13 00:10:00',
    assignee_ids: [21, 22], _assignee_names: ['员工甲', '员工乙'],
    completed_by: [21], _completed_by_names: ['员工甲'],
    creator_id: 1, _creator_name: '老板甲',
    rule_text: '台面无杂物', note: null, reject_count: 0, verify_history: [],
  },
  comments: [
    { id: 1, team_id: 1, module_type: 'task', module_id: 7, user_id: 1, user_name: '老板甲', content: '辛苦', reply_to: null, created_at: '2026-09-13 17:00:00' },
  ],
  handover: null,
};

const RESOLVE = {
  mounts: [{
    mount: { id: 3, slot: 'task_complete', schema_id: 8, version: 1, schema_name: '完成确认' },
    formRules: [
      { field: 'result', title: '结果', type: 'text' },
      { field: 'items', title: '点位', type: 'checklist', items: [{ key: 'a', title: '台面' }, { key: 'b', title: '地面' }] },
      { field: 'shots', title: '照片', type: 'image' },
    ],
  }],
  submissions: [{
    id: 9, slot: 'task_complete', schema_id: 8, schema_version: 1,
    content: JSON.stringify({ result: '已整理', items: { a: true, b: false }, shots: ['/uploads/x.png'] }),
    ai_status: 'passed', submitted_by: 21, submitted_at: '2026-09-13 15:58:00',
  }],
};

function mountPanel() {
  return mount(TaskDetailPanel, {
    props: { instanceId: 7, teamId: 1 },
    global: { stubs: { FormMountPanel: true } },
  });
}

describe('TaskDetailPanel', () => {
  beforeEach(() => {
    vi.mocked(post).mockClear();
    vi.mocked(post).mockImplementation((action: string) => {
      if (action === 'task.detail') return Promise.resolve(DETAIL);
      if (action === 'form_submission.resolveForRef') return Promise.resolve(RESOLVE);
      return Promise.resolve({});
    });
  });

  it('渲染派生姓名：负责人 chips 与创建人显示姓名而非数字 ID', async () => {
    const w = mountPanel();
    await flushPromises();
    const text = w.text();
    expect(text).toContain('收银台整洁巡查');
    expect(text).toContain('员工甲');
    expect(text).toContain('员工乙');
    expect(text).toContain('老板甲 创建于');
    expect(text).not.toContain('负责人 21');
    // 会签进度 1/2
    expect(text).toContain('1/2');
    w.unmount();
  });

  it('D4：实例快照列 rule_text 只读回显，模板侧退役的 ai_check 不再产生渲染', async () => {
    const w = mountPanel();
    await flushPromises();
    const text = w.text();
    expect(text).toContain('检查标准');
    expect(text).toContain('台面无杂物');
    expect(text).not.toContain('拍照核验');
    w.unmount();
  });

  it('完成情况回显：提交人姓名 + 表单值格式化（checklist/文本/图片组）', async () => {
    const w = mountPanel();
    await flushPromises();
    const text = w.text();
    expect(text).toContain('完成情况');
    expect(text).toContain('员工甲');
    expect(text).toContain('已整理');
    expect(text).toContain('台面'); // checklist 勾选项标题
    expect(text).not.toContain('地面'); // 未勾选项不显示
    const img = w.find('img');
    expect(img.exists()).toBe(true);
    //  缩略图批：完成情况图片位（56px 小图）展示地址改为 sm 档缩略图（thumbs/sm/，发射格式 .webp）；
    // 原图仅在预览/点击放大时使用，本展示位无预览入口，故断言即缩略图 URL 语义。
    expect(img.attributes('src')).toContain('/uploads/thumbs/sm/x.webp');
    w.unmount();
  });

  it('评论：回显 user_name，回车提交走 task.comment.add', async () => {
    const w = mountPanel();
    await flushPromises();
    expect(w.text()).toContain('辛苦');
    const input = w.find('input[placeholder*="评论"]');
    await input.setValue('收到');
    await input.trigger('keydown.enter');
    await flushPromises();
    expect(post).toHaveBeenCalledWith('task.comment.add', expect.objectContaining({
      team_id: 1, instance_id: 7, content: '收到',
    }));
    w.unmount();
  });
});
