// @vitest-environment node
// 任务展示工具单测：逾期/完成判定
import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseTime, isTaskCompleted, isTaskOverdue, isGlobalTaskList } from './task';

describe('task.parseTime', () => {
  it('ISO 8601 +08:00 可解析', () => {
    const t = parseTime('2026-08-13T18:00:00.000+08:00');
    expect(t).not.toBeNull();
    expect(new Date(t as number).getUTCHours()).toBe(10); // 18:00 +08:00 = 10:00 UTC
  });

  it('"YYYY-MM-DD HH:mm" 可解析（按 +08:00）', () => {
    const t = parseTime('2026-08-13 18:00');
    expect(t).not.toBeNull();
    expect(new Date(t as number).getUTCHours()).toBe(10);
  });

  it('空值/非法返回 null', () => {
    expect(parseTime(null)).toBeNull();
    expect(parseTime('')).toBeNull();
    expect(parseTime('abc')).toBeNull();
  });
});

describe('task.isTaskCompleted', () => {
  it('completed_at 置位即完成', () => {
    expect(isTaskCompleted({ completed_at: '2026-08-13T10:00:00.000+08:00' })).toBe(true);
  });
  it('verified/completed 状态完成，其余未完成', () => {
    expect(isTaskCompleted({ status: 'verified' })).toBe(true);
    expect(isTaskCompleted({ status: 'completed' })).toBe(true);
    expect(isTaskCompleted({ status: 'pending' })).toBe(false);
    expect(isTaskCompleted({})).toBe(false);
  });
});

describe('task.isTaskOverdue', () => {
  afterEach(() => vi.restoreAllMocks());

  it('未完成且 due_at < now 为逾期', () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-08-13T12:00:00+08:00').getTime());
    expect(isTaskOverdue({ status: 'pending', due_at: '2026-08-13 10:00' })).toBe(true);
  });

  it('未完成但未到期不算逾期', () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-08-13T09:00:00+08:00').getTime());
    expect(isTaskOverdue({ status: 'pending', due_at: '2026-08-13 10:00' })).toBe(false);
  });

  it('已完成不逾期', () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-08-14T12:00:00+08:00').getTime());
    expect(isTaskOverdue({ status: 'verified', completed_at: '2026-08-13 20:00', due_at: '2026-08-13 10:00' })).toBe(false);
  });

  it('无 due_at 不逾期', () => {
    expect(isTaskOverdue({ status: 'pending' })).toBe(false);
  });
});

//  全局清单批（批0-b）：全局档判定 —— 后台清单 tab 的「谁能改删/是不是全局」全靠它
describe('task.isGlobalTaskList', () => {
  it('team_id 空 + scope=global 为全局清单', () => {
    expect(isGlobalTaskList({ team_id: null, scope: 'global' })).toBe(true);
  });

  it('本店清单（team_id 有值 + scope=team）不是全局', () => {
    expect(isGlobalTaskList({ team_id: 7, scope: 'store' })).toBe(false);
  });

  it('坏行（team_id 空但 scope≠global）按店级处理，与服务端 getList 的 404 同判据', () => {
    expect(isGlobalTaskList({ team_id: null, scope: 'store' })).toBe(false);
    expect(isGlobalTaskList({ team_id: null })).toBe(false);
  });
});
