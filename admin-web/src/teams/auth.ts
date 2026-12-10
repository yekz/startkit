// 后台登录态：扫码登录（admin.loginQr/checkLoginQr）会话 token 存 localStorage；HTTP 网关按 token 注入 openid
import { reactive } from 'vue';
import { post, setToken, clearToken, getToken } from '../api/client';
import type { TeamInfo, UserInfo } from '../api/types';
import { checkReleaseDrift } from '../utils/version-gate';
import { setProjectName } from '../utils/project-name';
import { ALL_TEAMS, isAllTeams, normalizeTeamScope } from '@app/common';

const TOKEN_KEY = 'syt_admin_token';
// 阶段3 双域：会话域（platform=平台账号 / tenant=租户成员），是路由中间件硬隔离的判据。
// 判据来自方案 §七 admin_sessions.source（后端阶段2 已落地，由登录/刷新响应返回）；
// 旧会话无该字段时缺省租户域，保持现有后台行为不变。
const SCOPE_KEY = 'syt_admin_scope';

export type AdminScope = 'platform' | 'tenant';

export const auth = reactive<{
  token: string;
  user: UserInfo | null;
  teams: TeamInfo[];
  currentTeamId: string | number;
  permissions: string[];
  scope: AdminScope;
}>({
  token: '',
  user: null,
  teams: [],
  currentTeamId: '',
  permissions: [],
  scope: 'tenant',
});

/** 应用启动时从 localStorage 恢复 token 与会话域。 */
export function restoreToken(): void {
  const t = localStorage.getItem(TOKEN_KEY) || '';
  auth.token = t;
  setToken(t);
  auth.scope = localStorage.getItem(SCOPE_KEY) === 'platform' ? 'platform' : 'tenant';
}

/** 设置会话域（登录分流 / 只读 impersonation 收口）；后端阶段2 落地后由登录响应 source 驱动。 */
export function setAdminScope(scope: AdminScope): void {
  auth.scope = scope;
  try { localStorage.setItem(SCOPE_KEY, scope); } catch { /* ignore */ }
}

const DEVICE_KEY = 'syt_device_id';

/** 浏览器端持久化设备标识（P1-1 后台登录加固要求 device_id；首次生成后固定）。 */
export function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = `dev_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`;
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

/** 全部店铺聚合标记（B 方案：多店时后台默认全店视角）。单一出口 = @app/common。 */
export { ALL_TEAMS };
export const isAllTeamsScope = isAllTeams;
export const toApiTeamScope = normalizeTeamScope;

/** 写入登录态（openid 绑定与扫码登录共用收尾）。 */
function applySession(res: { token: string; user: UserInfo; teams: TeamInfo[]; permissions?: string[]; source?: string }): void {
  auth.token = res.token;
  auth.user = res.user;
  auth.teams = res.teams;
  auth.permissions = res.permissions || [];
  auth.currentTeamId = defaultTeamId(res.teams);
  // 方案 §七：admin_sessions.source = platform / tenant / impersonation。前端只分平台域与租户域；
  // 后端阶段2 未返回该字段时缺省租户域。
  setAdminScope(res.source === 'platform' ? 'platform' : 'tenant');
  // device_id 绑定、无 cookie 故无 CSRF 面。彻底修复 = httpOnly Cookie（需改冻结层网关 index.js 下发 Set-Cookie + CSRF token），
  // 单独排期走冻结层审批，见 docs/system/待办.md。
  localStorage.setItem(TOKEN_KEY, res.token);
  setToken(res.token);
  // 版本闸（P2-23 ①）：登录即比一次「所载包 vs 现役包」，落后则 toast 提示一键刷新。
  // fire-and-forget——判不出或请求失败都在闸内静默，绝不阻断登录。
  void checkReleaseDrift();
}

/** 默认店铺：多店 → 全部店铺聚合（__all__）；单店/无店 → 该店 id。 */
function defaultTeamId(teams: TeamInfo[]): string | number {
  if (teams.length > 1) return ALL_TEAMS;
  const s = teams[0];
  return s?.id ?? '';
}

/** 扫码登录结果落地（admin.checkLoginQr status=ok 时调用）。 */
export function applyQrLogin(res: { token: string; user: UserInfo; teams: TeamInfo[]; permissions?: string[]; source?: string }): void {
  applySession(res);
}

export function logout(): void {
  if (getToken()) {
    post('admin.logout', { token: getToken() }).catch(() => {});
  }
  clearToken();
  auth.token = '';
  auth.user = null;
  auth.teams = [];
  auth.permissions = [];
  auth.currentTeamId = '';
  auth.scope = 'tenant';
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(SCOPE_KEY);
}

export function selectTeam(teamId: string | number): void {
  auth.currentTeamId = teamId;
}

/** 刷新会话数据（admin.me）：页面刷新/重开后 localStorage 只恢复了 token，
 *  user/teams 为初始空——顶栏店铺切换器与当前店会丢失（显示「单店」）。挂载时调用补齐。 */
export async function refreshSession(): Promise<void> {
  if (!getToken()) return;
  try {
    const res = await post<{ user: UserInfo; teams: TeamInfo[]; permissions?: string[]; source?: string; project_name?: string }>('admin.me', {});
    auth.user = res.user;
    auth.teams = res.teams;
    auth.permissions = res.permissions || [];
    setProjectName(res.project_name);
    if (res.source === 'platform') setAdminScope('platform');
    else if (res.source === 'tenant' || res.source === 'impersonation') setAdminScope('tenant');
    const valid = auth.currentTeamId === ALL_TEAMS || res.teams.some((s) => s.id === auth.currentTeamId);
    if (!auth.currentTeamId || !valid) {
      auth.currentTeamId = defaultTeamId(res.teams);
    }
  } catch {
    // 401/网络失败静默：路由守卫负责跳转登录，业务页按空态兜底
  }
}

/** 用重签后的 token 替换当前会话（切租户 / 只读进入共用）。
 *  调用方须随后 refreshSession() 补齐 user/teams/permissions，再重载页面清掉旧租户缓存。 */
export function applyReissuedToken(res: {
  token: string;
  scope?: string;
  team_id?: number | string | null;
}): void {
  auth.token = res.token;
  setToken(res.token);
  localStorage.setItem(TOKEN_KEY, res.token);
  setAdminScope(res.scope === 'platform' ? 'platform' : 'tenant');
  auth.user = null;
  auth.permissions = [];
  if (res.team_id != null) auth.currentTeamId = res.team_id;
}
