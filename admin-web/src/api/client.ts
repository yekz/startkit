// API 客户端：统一打后端 HTTP 网关（AdonisJS `POST /api`），body {action, data} + Bearer token
import axios from 'axios';
import { toast } from 'vue-sonner';
// 错误码/默认文案单一事实源：canon.d/data.error_codes.yaml → tools/gen_error_codes_js.py 生成
import { DEFAULT_MESSAGES } from './canon-error-codes.generated';
// 跨端错误码映射（T6）：normalize 归一 + isUnauthorized 401 判定下沉 @app/common，消除双门面镜像重复
import * as common from '@app/common';
import type { ActionContract, ActionName } from '@app/common';
const { normalize, isUnauthorized } = common;
import { logger } from '../utils/logger';
// 契约层（丙档）：开发期按键白名单断言，判据数据随契约同批生成（禁手改）
import { assertLegalKeys } from './assert-legal-keys';
// BE-06：device_id 统一由 teams/auth.ts getDeviceId() 产出（body.device_id 与 X-Device-Id 头共用同一 key）
import { getDeviceId } from '../teams/auth';

export interface ApiResult<T = unknown> {
  code: number;
  msg: string;
  data: T;
}

const BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) || '/api';

let token = '';

/** BE-06：所有经 axios 发往 API 的请求自动带 X-Device-Id。
 *  统一复用 teams/auth.ts 的 getDeviceId()（key='syt_device_id'），
 *  与 LoginView 传给 generateLoginQr / checkLoginQr 的 body.device_id 同源，
 *  确保 session 创建时写入的 device_id 与后续请求头一致。 */
axios.interceptors.request.use((config) => {
  const url = (config.url || '');
  if (url.startsWith(BASE) || !url.startsWith('http')) {
    config.headers['X-Device-Id'] = getDeviceId();
  }
  return config;
});

export function setToken(t: string): void {
  token = t;
  // 新会话（登录成功）重新武装 401 通知：防「登出后再失效」不再触发（notified401 置位后会话内只发一次）
  if (t) notified401 = false;
}
export function getToken(): string {
  return token;
}
export function clearToken(): void {
  token = '';
}

/**
 * 会话失效（401）全局回调（方案A）：注册式解耦 client↔auth/router，
 * 由应用入口（main.ts）注册「清登录态 + 跳登录页」。
 * 触发条件：仅有 token 时收到 401 才触发（登录页 checkLoginQr 轮询为无 token 的 401 正常场景，不触发）；
 * notified 防并发 401 重复弹登出（首次触发即置位）。
 * 触发时立即清内存 token，后续并发请求不再携带无效凭据。
 */
let onUnauthorized: (() => void) | null = null;
let notified401 = false;
export function registerUnauthorizedHandler(h: () => void): void {
  onUnauthorized = h;
  notified401 = false;
}
function notify401(): void {
  if (!token || notified401) return;
  notified401 = true;
  const stale = token;
  clearToken();
  onUnauthorized?.();
  // AW-07：尽力销毁服务端会话。401 可能是「设备不匹配」（index.js 对 device_id 不一致返回 401，
  // 但会话仍有效期内），若此处不清除，残留会话 7 天内可被重放。直发 axios（不走 post，避免递归 401）
  if (stale) {
    axios
      .post(BASE, { action: 'admin.logout', data: { token: stale } }, { headers: { Authorization: `Bearer ${stale}` } })
      .catch(() => {});
  }
}

/**
 * 调用后端 action（类型化入口）。
 * @overload
 *   action 为字面量类型时，入参/出参自动从 ActionContract 推断（防 typos + 自动补全）
 * @overload
 *   保留显式泛型签名兼容现有 24 处 post<T>(...) 调用
 *
 * 契约层说明：
 *   action-contract.d.ts 由 tools/gen_action_contract.py 生成（214 action）。
 *   入参目前统一 Record<string, unknown>（Phase 2 再从 Vine schema 展开精确类型）；
 *   出参暂为 unknown（Transformer → DTO 类型生成链未建）。
 */
// 类型化重载：action 名字面量 → 自动推断入参类型
export async function post<A extends ActionName>(
  action: A,
  data: ActionContract[A]['in']
): Promise<ActionContract[A]['out']>;
// 兼容重载：显式泛型
export async function post<T = unknown>(
  action: string,
  data?: Record<string, unknown>
): Promise<T>;
// 实现（单签名）
export async function post(
  action: string,
  data: Record<string, unknown> = {}
): Promise<unknown> {
  // 丙档：仅开发构建断言「实参键 ⊆ 契约 in ∪ defaults ∪ 实体 id 键」。生产构建整段剪掉；
  // 裸基底 action（白名单为 null）跳过，避免把契约未声明误报成调用错误。见 assert-legal-keys.ts。
  if (import.meta.env.DEV) assertLegalKeys(action, data);
  let res: { data: ApiResult };
  try {
    res = await axios.post<ApiResult>(
      BASE,
      { action, data },
      { headers: token ? { Authorization: `Bearer ${token}` } : {} }
    );
  } catch (e) {
    // L-07：网络层错误（断网/超时/网关不可达，无 HTTP response）——页面 catch 常吞掉，
    // 此处显式留痕 + 转译可读错误，杜绝「断网后列表静默空」无任何信号
    if (axios.isAxiosError(e) && !e.response) {
      // -2 为前端专有「网络层错误」信号（canon 错误码为业务码，不含网络层），文案前端固化
      const nerr = new Error('网络请求失败，请检查网络连接') as Error & { code?: number };
      nerr.code = -2;
      logger.error('[api] 网络请求失败', { action, message: e.message });
      throw nerr;
    }
    throw e;
  }
  const body = res.data;
  const n = normalize(body, DEFAULT_MESSAGES);
  if (!n.ok) {
    //  方案A：业务 401（token 失效）→ 全局登出回调（仅在携带 token 时；聚合层级与会话相关）
    if (isUnauthorized(n.code)) notify401();
    const e = new Error(n.msg) as Error & { code?: number };
    e.code = n.code;
    throw e;
  }
  return n.data;
}

/** HTTP 状态码映射（401 未登录跳转由页面/守卫处理）。
 * F8-2 修复：请求失败统一抛错 + Sonner 全局错误提示，杜绝「console.warn 静默吞错」。 */
export async function postOrThrow<T = unknown>(action: string, data: Record<string, unknown> = {}): Promise<T> {
  try {
    return await post<T>(action, data);
  } catch (e) {
    const err = e as (Error & { code?: number }) | null;
    if (isUnauthorized(err?.code)) {
      clearToken();
    }
    // 统一错误提示（避免失败静默）；页面已有 toast 提示的会重复，但绝不漏提示
    toast.error(err?.message || '请求失败');
    throw e;
  }
}
