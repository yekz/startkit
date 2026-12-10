// 统一 POST {API_BASE}/api，header 带 Authorization: Bearer <token>
// 401 时自动 wx.login 重取 token 后重试一次；失败抛错交调用方 toast
const { showToast } = require('./toast');
const config = require('../config');
// 错误码/默认文案单一事实源：canon.d/data.error_codes.yaml → tools/gen_error_codes_js.py 生成
const { DEFAULT_MESSAGES } = require('./canon-error-codes.generated');
// 跨端错误码映射：normalize 归一 + isUnauthorized 401 判定下沉 @app/common，消除双门面镜像重复
const { normalize, isUnauthorized } = require('@app/common');
// 三端契约层：action-contract.d.ts 由 gen_action_contract.py 生成（214 action）
import type { ActionContract, ActionName } from '@app/common';
// 契约层丙档：按键白名单断言，判据数据随契约同批生成（禁手改）
import { checkActionKeys } from './assert-legal-keys';

// ---- 类型（tsc 基线） ----
interface ApiResponse {
  code: number;
  msg?: string;
  data?: unknown;
}
interface AppError extends Error {
  code: number;
}

// 401 跳转锁：工作台等页会并行发起多个请求，若同时 401 会反复 navigateTo 登录页；
// 加锁确保只跳一次（navigateTo 完成后再解锁，防止页面栈堆叠多个登录页）。
let redirecting = false;
// token 重取锁：多请求并发 401 时只触发一次 wx.login（避免风暴）
let reloginInflight: Promise<string | null> | null = null;
// token 模块级内存缓存：消除每次 getToken() 的 wx.getStorageSync 同步 I/O
// —— storage 读本身轻量但高频调用（一个页面同时发 4-5 个请求就触发 4-5 次）累积可观。
// 写入点（auth.login 成功 / 401 重登 / 登出置空）统一调 _setCachedToken 同步更新。
let _cachedToken: string | null = null;

function _setCachedToken(t: string) {
  _cachedToken = t || null;
}

/** 从内存缓存 → globalData → storage 三级回退取业务 token。
 * 冷启动首次调用 _cachedToken=null → 读 globalData → globalData 也空 → 读 storage → 回填 globalData + 缓存。
 * 此后每次请求命中内存缓存——零同步 I/O。 */
function getToken(): string {
  // 1. 模块级内存缓存（绝大多数调用命中）
  if (_cachedToken != null) return _cachedToken;
  try {
    const app = getApp();
    // 2. globalData（auth.login / relogin 成功后已写入）
    if (app && app.globalData && app.globalData.token) {
      _cachedToken = app.globalData.token;
      return app.globalData.token;
    }
    // 3. storage 兜底（冷启动首次，auth.autoLogin 还没跑完时）
    const t = (wx.getStorageSync('syt_token') as string) || '';
    if (t) {
      _cachedToken = t;
      if (app && app.globalData) app.globalData.token = t;
    }
    return t;
  } catch (e) {
    return '';
  }
}

/** 取 impersonate_token（模拟登录，与业务 token 独立） */
function getImpersonateToken(): string {
  try {
    const app = getApp();
    return (app && app.globalData && app.globalData.impersonateToken) || '';
  } catch (e) {
    return '';
  }
}

/**
 * 取登录 code（relogin 与 auth.login 共用入口）。
 * dev 快捷登录：仅开发者工具且 config.env === 'dev' 时，若本地存储注入了 DEV_OPENID，
 * 直接以它当 code —— 后端 dev 降级把 code 当 openid，故注入的 openid 决定登录落到哪个账号，
 * 便于本地开发稳定命中开发库里的已有账号（免每次新建空白号）。
 * 未注入、真机、trial/release 一律走 wx.login，对外行为零变化。
 * 注入方式：开发者工具控制台执行 wx.setStorageSync('DEV_OPENID', '<openid>')，清空传 '' 即恢复。
 */
const DEV_OPENID_KEY = 'DEV_OPENID';
function resolveLoginCode(): Promise<string> {
  try {
    if (config.env === 'dev') {
      const injected = wx.getStorageSync(DEV_OPENID_KEY);
      if (typeof injected === 'string' && injected.trim()) return Promise.resolve(injected.trim());
    }
  } catch (e) { /* 存储读取失败 → 退回 wx.login */ }
  return new Promise((resolve) => {
    wx.login({
      success: (lr) => resolve((lr && lr.code) || ''),
      fail: () => resolve(''),
    });
  });
}

/**
 * 401 时自动重登：取 code → POST /api/auth/login 换新 token → 存 globalData/storage。
 * 并发 401 共享同一 promise（reloginInflight 锁）。
 * @returns 新 token；失败 null（交调用方走未登录引导）
 */
function relogin(): Promise<string | null> {
  if (reloginInflight) return reloginInflight;
  reloginInflight = new Promise((resolve) => {
    resolveLoginCode().then((code) => {
      if (!code) { reloginInflight = null; resolve(null); return; }
      wx.request({
        url: `${config.apiBase}/api/auth/login`,
        method: 'POST',
        header: { 'Content-Type': 'application/json' },
        data: { code },
        success: (r) => {
          const body = (r.data || {}) as ApiResponse;
          if (r.statusCode === 200 && body.code === 0 && body.data && (body.data as { token?: string }).token) {
            const d = body.data as { token: string };
            try {
              const app = getApp();
              _setCachedToken(d.token);
              app.globalData.token = d.token;
              app.globalData.loggedIn = true;
              wx.setStorageSync('syt_token', d.token);
            } catch (e) { /* 存储失败不阻塞 */ }
            reloginInflight = null;
            resolve(d.token);
          } else {
            reloginInflight = null;
            resolve(null);
          }
        },
        fail: () => { reloginInflight = null; resolve(null); },
      });
    });
  });
  return reloginInflight;
}

/**
 * 调用新后端 HTTP API。
 * 契约层：action 名字面量 → 自动推断入参类型（防 typos + 自动补全）。
 * 兼容重载：显式泛型 call<T>(...) 仍可用（现有约零调用点使用）。
 * action === 'auth.login' 时自动 wx.login 取 code 注入；成功响应自动落 token。
 */
// 类型化重载：action 名字面量 → 自动推断
function call<A extends ActionName>(action: A, data: ActionContract[A]['in'], retried?: number): Promise<ActionContract[A]['out']>;
// 兼容重载：显式泛型
function call<T = unknown>(action: string, data?: Record<string, unknown>, retried?: number): Promise<T>;
// 实现
function call(action: string, data: Record<string, unknown> = {}, retried = 0): Promise<unknown> {
  // auth.login：自动取 code（strict {code} 契约）。显式传 code（relogin/测试）则不重复取
  if (action === 'auth.login' && data.code === undefined) {
    return resolveLoginCode().then((code) => {
      if (!code) {
        throw Object.assign(new Error('微信登录失败：未获取到登录 code'), { code: -1 });
      }
      return doCall(action, { ...data, code }, retried);
    });
  }
  return doCall(action, data, retried);
}

/** call 的实际执行体（auth.login 已注入 code 后 / 普通 action 直达） */
function doCall(action: string, data: Record<string, unknown> = {}, retried = 0): Promise<unknown> {
  // 丙档：实参键 ⊆ 契约 in ∪ defaults ∪ 实体 id 键。dev 硬拦（本地/开发者工具），
  // test 只留痕不拦（体验版要给真机复验留活路），prod 整段跳过。裸基底 action 由白名单 null 放行。
  if (config.env !== 'prod') {
    const badKeys = checkActionKeys(action, data);
    if (badKeys.length) {
      const msg = `[contract] ${action} 收到契约外键：${badKeys.join(', ')}`;
      if (config.env === 'dev') return Promise.reject(new Error(msg));
      console.error(msg);
    }
  }
  const token = getToken();
  // 守卫：公开接口（auth.login / auth.inviteLogin）本身用来拿 token，允许无 token 调用；
  // 其余无 token 直接 reject，防止未登录态裸请求打到后端（后端 401 → 触发 relogin → 双倍冗余，且污染网络面板）。
  // 正常流程：所有页面/模块应先 await app.waitLogin() 再发业务请求；
  // 本守卫是兜底——漏守卫的调用点会快速 fail-fast，不会产生无效网络流量。
  const PUBLIC_ACTIONS = new Set(['auth.login', 'auth.inviteLogin']);
  if (!PUBLIC_ACTIONS.has(action) && !token) {
    return Promise.reject(Object.assign(new Error('未登录：缺少 token'), { code: 401 }));
  }
  const event: Record<string, unknown> = { action, data };
  // 模拟登录：老板模拟成员时，自动携带 impersonate_token，后端注入成员 openid（模拟态可读写）
  const imp = getImpersonateToken();
  if (imp) event.impersonate_token = imp;

  return new Promise<unknown>((resolve, reject) => {
    // （移植）：HTTP 请求同样需要 20s 超时兜底，弱网/后端挂起时 Promise 不悬挂。
    let settled = false;
    const REQUEST_TIMEOUT_MS = 20000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('请求超时，请检查网络'), { code: -1 }) as AppError);
    }, REQUEST_TIMEOUT_MS);

    const header: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) header.Authorization = `Bearer ${token}`;

    wx.request({
      url: `${config.apiBase}/api`,
      method: 'POST',
      header,
      data: event,
      success: (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // 后端统一 HTTP 200 + {code,msg,data}（ApiController.handle）
        const res = (r.data || {}) as ApiResponse;
        const n = normalize(res, DEFAULT_MESSAGES);
        if (!n.ok && isUnauthorized(n.code)) {
          // 401：token 失效/过期 → 自动重登一次 → 重试原请求（前端自动续期）
          if (retried === 0) {
            relogin().then((newToken) => {
              if (newToken) {
                call(action, data, 1).then(resolve).catch(reject);
              } else {
                redirectToLogin();
                const e = new Error(n.msg) as AppError;
                e.code = n.code as number;
                reject(e);
              }
            });
          } else {
            redirectToLogin();
            const e = new Error(n.msg) as AppError;
            e.code = n.code as number;
            reject(e);
          }
          return;
        }
        if (!n.ok) {
          const e = new Error(n.msg) as AppError;
          e.code = n.code as number;
          reject(e);
          return;
        }
        // login 成功自动落 token：登录响应 data 含 token，持久化供后续请求携带
        // auth.inviteLogin 同构返回 token，一并落 storage
        if (n.ok && (action === 'auth.login' || action === 'auth.inviteLogin') && n.data && (n.data as { token?: string }).token) {
          try {
            const app = getApp();
            const newToken = (n.data as { token: string }).token;
            _setCachedToken(newToken);
            app.globalData.token = newToken;
            wx.setStorageSync('syt_token', newToken);
          } catch (e) { /* 存储失败不阻塞 */ }
        }
        resolve(n.data);
      },
      fail: (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const e = new Error((err && err.errMsg) || '网络请求失败') as AppError;
        e.code = -1;
        reject(e);
      },
    });
  });
}

function redirectToLogin() {
  const pages = getCurrentPages();
  const cur = pages[pages.length - 1];
  if (cur && cur.route !== 'pages/login/login' && !redirecting) {
    redirecting = true;
    // ：navigateTo 受 10 层页面栈上限，深栈时 fail → reLaunch 清栈兜底，
    // 避免 401 后停留失效态；redirecting 在 complete/fail 均复位。
    wx.navigateTo({ // eslint-disable-line no-restricted-syntax -- 铁律 3.4 豁免：登录过期主动跳转（redirecting 布尔锁防重，非点击投递）
      url: '/pages/login/login',
      fail: () => {
        wx.reLaunch({ url: '/pages/login/login', complete: () => { redirecting = false; } });
      },
      complete: () => {
        redirecting = false;
      },
    });
  }
}

/**
 * call + 失败统一 toast（失败提示单一事实源，禁页面级散落 showToast）。
 * 失败时 toast（err.message 优先，fallbackMsg 兜底），随后仍抛错——调用方可继续 catch
 * 做特殊处理（如 403 业务文案、状态清理）；纯提示场景用 `.catch(() => {})` 吞掉。
 * 成功不弹 toast（成功提示由调用方按业务语义自行处理，如「已提交」）。
 * @param {string} action 如 'task.list'
 * @param {object} data 业务参数
 * @param {string} fallbackMsg 失败兜底文案（err.message 缺失时）
 * @returns {Promise<object>} 响应 data（code=0 时）；失败已 toast 后仍 reject
 */
// 类型化重载
function callOrToast<A extends ActionName>(action: A, data: ActionContract[A]['in'], fallbackMsg?: string): Promise<ActionContract[A]['out']>;
// 兼容重载：显式泛型
function callOrToast<T = unknown>(action: string, data?: Record<string, unknown>, fallbackMsg?: string): Promise<T>;
// 实现
function callOrToast(action: string, data: Record<string, unknown> = {}, fallbackMsg = '请求失败'): Promise<unknown> {
  return call(action, data).catch((err) => {
    const title = (err && err.message) || fallbackMsg;
    showToast({ title, icon: 'none' });
    throw err;
  });
}

/**
 * 页面侧 `require('../../utils/request') as RequestFns` 的单源类型（裸 require 返回 any，类型须显式给）。
 * 与上面两组重载逐字同形——页面禁再手抄一份签名，抄一份就多一处会与本体漂移的真相。
 */
export type RequestFns = {
  call: {
    <A extends ActionName>(action: A, data: ActionContract[A]['in'], retried?: number): Promise<ActionContract[A]['out']>;
    <T = unknown>(action: string, data?: Record<string, unknown>, retried?: number): Promise<T>;
  };
  callOrToast: {
    <A extends ActionName>(action: A, data: ActionContract[A]['in'], fallbackMsg?: string): Promise<ActionContract[A]['out']>;
    <T = unknown>(action: string, data?: Record<string, unknown>, fallbackMsg?: string): Promise<T>;
  };
};

module.exports = { call, callOrToast };
