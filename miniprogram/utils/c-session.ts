// C 端独立会话：账号表 users、独立 token、不发 admin_sessions。
// 与 B 端完全隔离：只写 syt_c_token / syt_c_user，不写 syt_token / syt_login_cache，
// 也不置 app.globalData.loggedIn —— 故 B 端 17 页的登录态不受 C 端登录影响。
// 请求直接打现有 /api 网关（config.apiBase + {action, data:{code}}，与 utils/request.ts
// 的 relogin 同款协议），自带独立 token 落盘，避免复用 request 层把 C 端 token 混进 B 端 key。
const config = require('../config');

// C 端独立登录 action（后端已落地，与 auth.login 完全解耦）：
//   POST /api { action:'auth.cLogin', data:{ code } }
//   → { code:0, msg:'ok', data:{ token:'c_<payload>.<hmac>', user:{ id, nickname, ... } } }
// 该腿只认纯 C 端身份（routeLoginByOpenid === 'c_end'），命中 platform_admins / members
// 时 fail-closed 返回 code:403 拒发 token；token 由 resolveCEndToken 认，不落 admin_sessions。
// 既有 auth.login / auth.inviteLogin 会落 admin_sessions，B 端 17 页现役依赖，不可复用。
const C_LOGIN_ACTION = 'auth.cLogin';

const C_TOKEN_KEY = 'syt_c_token';
const C_USER_KEY = 'syt_c_user';

interface CUser {
  id?: string | number;
  nickname?: string;
  display_name?: string;
  avatar_url?: string;
}

// 响应字段待后端确认：只强依赖 token（独立 c_ token）；user / user_id / is_new 均可选，
// 不据此编造字段清单。
interface CLoginResult {
  token: string;
  user?: CUser;
  user_id?: number;
  is_new?: boolean;
}

function getCToken(): string {
  try { return (wx.getStorageSync(C_TOKEN_KEY) as string) || ''; } catch (e) { return ''; }
}

function getCUser(): CUser | null {
  try {
    const u = wx.getStorageSync(C_USER_KEY);
    return (u && typeof u === 'object') ? (u as CUser) : null;
  } catch (e) { return null; }
}

function setCSession(token: string, user?: CUser): void {
  try {
    wx.setStorageSync(C_TOKEN_KEY, token || '');
    if (user) wx.setStorageSync(C_USER_KEY, user);
  } catch (e) { /* 存储失败不阻塞登录 */ }
}

function clearCSession(): void {
  try {
    wx.removeStorageSync(C_TOKEN_KEY);
    wx.removeStorageSync(C_USER_KEY);
  } catch (e) { /* ignore */ }
}

function isCLoggedIn(): boolean {
  return !!getCToken();
}

/** C 端登录：wx.login 取 code → /api 独立 action → 返回独立 token（不落 B 端 syt_token）。 */
function cLogin(): Promise<CLoginResult> {
  return new Promise((resolve, reject) => {
    wx.login({
      success: (lr) => {
        const code = (lr && lr.code) || '';
        if (!code) { reject(new Error('微信登录失败：未获取到登录 code')); return; }
        wx.request({
          url: `${config.apiBase}/api`,
          method: 'POST',
          header: { 'Content-Type': 'application/json' },
          data: { action: C_LOGIN_ACTION, data: { code } },
          success: (r) => {
            const body = (r.data || {}) as { code?: number; msg?: string; data?: CLoginResult };
            if (r.statusCode === 200 && body.code === 0 && body.data && body.data.token) {
              resolve(body.data);
            } else {
              reject(new Error(body.msg || 'C 端登录失败'));
            }
          },
          fail: (err) => reject(new Error((err && err.errMsg) || '网络请求失败')),
        });
      },
      fail: () => reject(new Error('微信登录失败')),
    });
  });
}

module.exports = {
  C_LOGIN_ACTION,
  getCToken,
  getCUser,
  setCSession,
  clearCSession,
  isCLoggedIn,
  cLogin,
};
