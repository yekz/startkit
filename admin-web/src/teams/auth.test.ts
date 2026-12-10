// 登录态单测：扫码登录（applyQrLogin）会话 token 存储 / logout 清理
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { auth, applyQrLogin, logout, ALL_TEAMS } from './auth';
import { post } from '../api/client';

vi.mock('../api/client', () => ({
  post: vi.fn(),
  setToken: vi.fn(),
  clearToken: vi.fn(),
  getToken: vi.fn(() => ''),
}));

const mockedPost = post as ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  auth.token = '';
  auth.user = null;
  auth.teams = [];
  auth.currentTeamId = '';
  mockedPost.mockReset();
});

describe('auth team', () => {
  it('applyQrLogin 保存 token/user/teams 并写入 localStorage', () => {
    applyQrLogin({
      token: 't1',
      user: { openid: 'o1', nickname: '老板', avatar_url: '' },
      teams: [{ id: 'st_1', name: '店铺A', my_role: 'owner', status: 'active', version: 1 }],
    });
    expect(auth.token).toBe('t1');
    expect(auth.user?.nickname).toBe('老板');
    expect(auth.currentTeamId).toBe('st_1');
    expect(localStorage.getItem('syt_admin_token')).toBe('t1');
  });

  it('applyQrLogin 无店铺时 currentTeamId 为空', () => {
    applyQrLogin({ token: 't2', user: { openid: 'o2', nickname: '新', avatar_url: '' }, teams: [] });
    expect(auth.currentTeamId).toBe('');
  });

  it('applyQrLogin 多店时默认全部店铺聚合（__all__）', () => {
    applyQrLogin({
      token: 't3',
      user: { openid: 'o3', nickname: '老板', avatar_url: '' },
      teams: [
        { id: 'st_1', name: '店铺A', my_role: 'owner', status: 'active', version: 1 },
        { id: 'st_2', name: '店铺B', my_role: 'owner', status: 'active', version: 1 },
      ],
    });
    expect(auth.currentTeamId).toBe(ALL_TEAMS);
  });

  it('logout 清空状态并移除 localStorage', () => {
    auth.token = 't1';
    auth.user = { openid: 'o1', nickname: 'x', avatar_url: '' };
    auth.teams = [{ id: 'st_1', name: 'A', my_role: 'owner', status: 'active', version: 1 }];
    localStorage.setItem('syt_admin_token', 't1');
    logout();
    expect(auth.token).toBe('');
    expect(auth.user).toBeNull();
    expect(auth.teams).toHaveLength(0);
    expect(localStorage.getItem('syt_admin_token')).toBeNull();
  });
});
