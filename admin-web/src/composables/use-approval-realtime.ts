// use-approval-realtime.ts — 审批中心 SSE 实时推送消费端（方案）
// 方案单源：docs/方案/-admin-web审批中心SSE实时推送方案.md（D1/D2/D3）
//
// 职责：按「当前店铺视角」订阅 server 的 approval/team/<id> 频道；收到失效信号即
// ① 失效 ['approval'] 前缀查询 ② 重拉侧边栏 badge。信号本身不含业务数据（D2），
// 单据仍走 POST /api RPC 面（权限/审计口径零扩面）。
// 退避兜底（D3）：SSE 断线期间由 approvalQuery 的 5 分钟 refetchInterval 兜住（见 ApprovalView.vue）。
//
// 鉴权形态（装机现查 @adonisjs/transmit-client 1.1.0）：
// - 频道授权判定发生在 POST subscribe 上（fetch 可带 Authorization）；
//   EventSource 流本身匿名可开（server 事件路由不要求 token，数据面由订阅闸把关）。
// - 内建 HttpClient 的 Request 不可变、类未导出 ⇒ 自造结构化 httpClient 工厂，
//   每次请求即时读 getToken()（登录态换 token 不需重建客户端）。
import { watch } from 'vue'
import { Transmit } from '@adonisjs/transmit-client'
import type { QueryClient } from '@tanstack/vue-query'
import { auth, isAllTeamsScope } from '../teams/auth'
import { refreshBadges } from '../teams/badges'
import { getToken } from '../api/client'

/** 结构化最小 HttpClient（与 TransmitOptions.httpClientFactory 形参鸭子匹配，禁引未导出的内建类） */
interface MiniRequest { url: string; init: RequestInit }
interface MiniHttpClient {
  createRequest(path: string, body: Record<string, unknown>): MiniRequest
  send(request: MiniRequest): Promise<Response>
}

function makeHttpClient(baseUrl: string, uid: string): MiniHttpClient {
  return {
    createRequest(path, body) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      const t = getToken()
      if (t) headers.Authorization = `Bearer ${t}`
      return { url: `${baseUrl}${path}`, init: { method: 'POST', headers, body: JSON.stringify({ uid, ...body }) } }
    },
    async send(request) {
      return fetch(request.url, request.init)
    },
  }
}

/** SSE 端点在 server 根路径（/__transmit/*），与 RPC 面（…/api）同 host 不同 path */
function transmitBaseUrl(): string {
  const apiBase = (import.meta.env.VITE_API_BASE as string | undefined) || '/api'
  try {
    return new URL(apiBase, window.location.origin).origin
  } catch {
    return window.location.origin
  }
}

type LiveSub = ReturnType<Transmit['subscription']>;
/** TransmitOptions 从构造参数取（库未导出该接口） */
type TransmitOptions = ConstructorParameters<typeof Transmit>[0];
/** 库内建 HttpClient：类未导出且带 #private ⇒ 结构兼容对象无法直接赋值，只能经库自身类型双跳 */
type TransmitHttpClient = ReturnType<Required<TransmitOptions>['httpClientFactory']>;

let queryClient: QueryClient | null = null
let client: Transmit | null = null
const subs = new Map<string, LiveSub>()
let stoppers: Array<() => void> = []
let everConnected = false

function channelFor(teamId: number | string): string {
  return `approval/team/${teamId}`
}

/** 当前视角要订的店：全部店铺聚合 → 已授权店逐家订；单店视角 → 该店 */
function targetChannels(): string[] {
  if (!auth.token) return []
  if (isAllTeamsScope(auth.currentTeamId)) {
    return auth.teams.map((s) => channelFor(s.id))
  }
  return auth.currentTeamId ? [channelFor(auth.currentTeamId)] : []
}

function handleSignal(): void {
  void queryClient?.invalidateQueries({ queryKey: ['approval'] })
  void refreshBadges()
}

function ensureClient(): Transmit {
  if (client) return client
  client = new Transmit({
    baseUrl: transmitBaseUrl(),
    // 内建 HttpClient 类未导出且带 #private ⇒ 结构兼容对象无法直接赋值，须经库自身类型双跳
    httpClientFactory: (baseUrl: string, uid: string) => makeHttpClient(baseUrl, uid) as unknown as TransmitHttpClient,
  })
  client.on('connected', () => {
    // 首连无需补拉（页面数据已由 RPC 取过）；断线重连才补——断连窗口里的终态靠这一次追平
    if (everConnected) handleSignal()
    everConnected = true
  })
  return client
}

function resyncSubscriptions(): void {
  const wanted = new Set(targetChannels())
  for (const [channel, sub] of [...subs]) {
    if (!wanted.has(channel)) {
      subs.delete(channel)
      sub.delete().catch(() => {})
    }
  }
  for (const channel of wanted) {
    if (subs.has(channel)) continue
    const sub = ensureClient().subscription(channel)
    sub.onMessage(() => { handleSignal(); })
    subs.set(channel, sub)
    sub.create().catch(() => {
    })
  }
}

function teardown(): void {
  for (const sub of subs.values()) sub.delete().catch(() => {})
  subs.clear()
  client?.close()
  client = null
  everConnected = false
}

/**
 * 启动审批实时推送（App 根组件挂载一次；重复调用无效果）。
 * 传入全局 QueryClient（main.ts VueQueryPlugin provide 的那枚）。
 */
export function startApprovalRealtime(qc: QueryClient): void {
  if (stoppers.length) return
  queryClient = qc
  stoppers = [
    // token 变化：登出（''）→ 拆流拆订阅；登录/换会话 → 重新对齐（订阅鉴权头即时读新 token）
    watch(() => auth.token, (t) => {
      if (!t) teardown()
      else resyncSubscriptions()
    }),
    // 切店视角：删旧订新
    watch(() => String(auth.currentTeamId), () => { resyncSubscriptions(); }),
  ]
  resyncSubscriptions()
}

/** 仅供测试：重置模块级单例 */
export function __resetApprovalRealtime(): void {
  teardown()
  stoppers.forEach((s) => { s(); })
  stoppers = []
  queryClient = null
}
