<template>
  <div class="bg-muted flex min-h-svh flex-col items-center justify-center p-6 md:p-10">
    <div class="w-full max-w-sm md:max-w-4xl">
      <div class="rounded-(--style-card-radius) border bg-card p-8 text-center">
        <div class="brand">
          <svg
            viewBox="0 0 24 24"
            width="36"
            height="36"
            fill="none"
            stroke="var(--brand)"
            stroke-width="2"
          >
            <path
              d="M4 6h16M4 12h10M4 18h6"
              stroke-linecap="round"
            />
          </svg>
          <h1 class="mt-3 mb-1 text-xl">
            {{ projectName() }} · 管理后台
          </h1>
          <p class="text-muted-foreground">
            打开小程序「我的 → 扫码登录后台」，扫下方二维码确认
          </p>
        </div>

        <!-- 阶段2 扫码分流：members N>1 → status='select_tenant'，凭 select_key + team_id 选租户 -->
        <div
          v-if="qrStatus === 'select_tenant'"
          class="mx-auto my-5 flex w-full max-w-sm flex-col gap-(--gap-md)"
        >
          <p class="text-[13px] text-muted-foreground">
            该账号属于多个租户，请选择要进入的租户：
          </p>
          <div class="flex flex-col gap-2">
            <Button
              v-for="c in candidates"
              :key="c.team_id"
              variant="outline"
              :disabled="selecting"
              @click="onChooseTenant(c.team_id)"
            >
              {{ c.team_name || c.team_id }}
            </Button>
          </div>
          <p
            v-if="tenantError"
            class="text-[13px] text-destructive"
          >
            {{ tenantError }}
          </p>
          <Button
            v-if="candidates.length === 0"
            size="sm"
            variant="ghost"
            @click="onRestart"
          >
            刷新二维码
          </Button>
        </div>
        <div
          v-else
          class="mx-auto my-5 flex min-h-[240px] flex-col items-center justify-center gap-(--gap-md)"
        >
          <img
            v-show="qrDataUrl"
            :src="qrDataUrl"
            alt="登录二维码"
            class="h-[220px] w-[220px] rounded-lg border bg-white p-2"
          >
          <div
            v-if="qrStatus === 'loading'"
            class="qr-hint text-[13px] text-muted-foreground"
          >
            二维码生成中…
          </div>
          <div
            v-else-if="qrStatus === 'error'"
            class="qr-hint text-[13px] text-destructive"
          >
            {{ qrError }}
          </div>
          <div
            v-else-if="qrStatus === 'expired'"
            class="qr-hint text-[13px] text-muted-foreground"
          >
            二维码已过期，<span
              class="cursor-pointer text-primary"
              @click="startQr"
            >点此刷新</span>
          </div>
          <div
            v-else-if="qrStatus === 'rejected'"
            class="qr-hint text-[13px] text-muted-foreground"
          >
            已拒绝（该微信账号不是老板），<span
              class="cursor-pointer text-primary"
              @click="startQr"
            >换账号重试</span>
          </div>
          <div
            v-else-if="qrStatus === 'other'"
            class="qr-hint text-[13px] text-muted-foreground"
          >
            {{ qrError }}，<span
              class="cursor-pointer text-primary"
              @click="startQr"
            >刷新二维码</span>
          </div>
          <div
            v-else
            class="qr-hint text-[13px] text-muted-foreground"
          >
            有效期 5 分钟，请用微信扫码
          </div>
        </div>

        <!-- dev-only 快速登录：本地开发跳过扫码；生产 ENV=prod 不渲染。名单由后端按在职账号下发 -->
        <div
          v-if="isDevLocal && devUsers.length > 0"
          class="mt-4 border-t pt-4"
        >
          <div class="flex flex-wrap items-center justify-center gap-2 text-[12px] text-muted-foreground">
            <span>本地开发快速登录：</span>
            <button
              v-for="u in devUsers"
              :key="u.openid"
              class="rounded border px-2 py-1 hover:bg-accent hover:text-accent-foreground"
              :disabled="devLoading"
              @click="devLogin(u.openid)"
            >
              {{ devLabel(u) }}
            </button>
            <span
              v-if="devLoading"
              class="text-primary"
            >登录中…</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { projectName, setProjectName } from '@/utils/project-name'
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import QRCode from 'qrcode';
import { getDeviceId, applyQrLogin } from '../teams/auth';
import { post } from '../api/client';
import type { TeamInfo, UserInfo } from '../api/types';
import { Button } from '@/components/ui/button';

const router = useRouter();
const route = useRoute();

// ---- dev-only 快速登录 ----
// import.meta.env.DEV 在 vite dev server 时为 true，build 后始终 false
// 名单由 admin.loginQr 按在职账号下发（平台管理员 + 在职租户成员），前端不再硬编码。
const isDevLocal = import.meta.env.DEV;
interface DevUser {
  openid: string;
  name: string;
  kind: 'platform' | 'tenant';
  role: string;
  team_name?: string;
}
const devUsers = ref<DevUser[]>([]);
function devLabel(u: DevUser): string {
  if (u.kind === 'platform') return u.name;
  const team = u.team_name ? `${u.team_name} · ` : '';
  return `${u.name}（${team}${u.role}）`;
}
const devLoading = ref(false);
async function devLogin(openid: string): Promise<void> {
  devLoading.value = true;
  try {
    const res = await post<{
      token: string; user: UserInfo; teams: TeamInfo[];
      permissions?: string[]; source?: string;
    }>('admin.devQuickLogin', {
      openid,
      device_id: getDeviceId(),
    });
    applyQrLogin({
      token: res.token, user: res.user, teams: res.teams,
      permissions: res.permissions, source: res.source,
    });
    const fallback = res.source === 'platform' ? '/platform/tenants' : '/app/audit-monthly';
    const raw = String(route.query.redirect || fallback);
    const redirect = raw.startsWith('/') && !raw.startsWith('//') ? raw : fallback;
    void router.push(redirect);
  } finally {
    devLoading.value = false;
  }
}

// ---- 扫码登录（小程序确认 → 轮询领取 token） ----
const qrDataUrl = ref('');
const qrStatus = ref<'loading' | 'ready' | 'expired' | 'rejected' | 'other' | 'error' | 'select_tenant'>('loading');
const qrError = ref('');
/** 阶段2 扫码分流：members N>1 时 checkLoginQr 返回 status='select_tenant' + candidates + select_key。 */
interface TenantCandidate {
  team_id: number;
  team_name: string;
  member_id: number;
  role_id: number;
}
const candidates = ref<TenantCandidate[]>([]);
const selectKey = ref('');
const selecting = ref(false);
const tenantError = ref('');
let qrTimer: ReturnType<typeof setInterval> | null = null;
let qrCode = '';
let stopping = false;

const POLL_MS = 2000;

async function startQr(): Promise<void> {
  stopping = false;
  qrStatus.value = 'loading';
  qrError.value = '';
  try {
    const res = await post<{
      code: string; qr_text: string; expires_at: string;
      project_name?: string; dev_users?: DevUser[];
    }>('admin.loginQr', {
      device_id: getDeviceId(),
    });
    qrCode = res.code;
    setProjectName(res.project_name);
    devUsers.value = res.dev_users ?? [];
    const dataUrl = await QRCode.toDataURL(res.qr_text, { width: 220, margin: 1 });
    qrDataUrl.value = dataUrl;
    qrStatus.value = 'ready';
    startPolling();
  } catch (e) {
    qrStatus.value = 'error';
    qrError.value = (e instanceof Error ? e.message : String(e)) || '二维码生成失败';
  }
}

function startPolling(): void {
  stopPolling();
  // setInterval 只接受返回 void 的回调；poll 为 async，用块体包裹并显式接住其 Promise（poll 内已逐分支兜底）
  qrTimer = setInterval(() => {
    poll().catch(() => { /* 轮询异常不打断，pending 分支自然降级 */ });
  }, POLL_MS);
}

function stopPolling(): void {
  if (qrTimer) {
    clearInterval(qrTimer);
    qrTimer = null;
  }
}

async function poll(): Promise<void> {
  if (stopping || !qrCode) return;
  try {
    const res = await post<{
      status: string;
      token?: string;
      user?: UserInfo;
      teams?: TeamInfo[];
      permissions?: string[];
      source?: string;
      msg?: string;
      candidates?: TenantCandidate[];
      select_key?: string;
    }>('admin.checkLoginQr', { code: qrCode, device_id: getDeviceId() });
    if (res.status === 'ok' && res.token && res.user && res.teams) {
      stopPolling();
      stopping = true;
      applyQrLogin({
        token: res.token, user: res.user, teams: res.teams,
        permissions: res.permissions, source: res.source,
      });
      // AW-06：redirect 白名单校验——仅允许站内绝对路径（以 / 开头），拒绝外链与协议相对 // 跳转
      // 阶段3：平台会话默认落地 /platform 域，租户会话默认 /app 域（路由中间件仍做硬隔离兜底）。
      const fallback = res.source === 'platform' ? '/platform/tenants' : '/app/audit-monthly';
      const raw = String(route.query.redirect || fallback);
      const redirect = raw.startsWith('/') && !raw.startsWith('//') ? raw : fallback;
      void router.push(redirect);
      return;
    }
    if (res.status === 'select_tenant') {
      // 多租户：不消费 QR（select_key 留作选择凭证），展示候选；会话由 admin.selectTenant 签发。
      stopPolling();
      stopping = true;
      candidates.value = res.candidates ?? [];
      selectKey.value = res.select_key ?? '';
      qrStatus.value = 'select_tenant';
      return;
    }
    if (res.status === 'expired') {
      stopPolling();
      qrStatus.value = 'expired';
    } else if (res.status === 'rejected') {
      stopPolling();
      qrStatus.value = 'rejected';
    } else if (res.status === 'other_device') {
      stopPolling();
      qrStatus.value = 'other';
      qrError.value = '该二维码需在生成它的浏览器上确认';
    } else if (res.status === 'invalid') {
      stopPolling();
      qrStatus.value = 'expired';
      qrError.value = '登录码已失效';
    } else if (res.status === 'forbidden') {
      stopPolling();
      qrStatus.value = 'rejected';
    }
    // pending → 继续轮询
  } catch {
    // 轮询瞬时失败不打断（网络抖动容忍），连续失败由 pending 分支自然降级
  }
}

/** 多租户选择：凭 select_key + team_id 调 admin.selectTenant 签发绑定该租户的会话。 */
async function chooseTenant(teamId: number): Promise<void> {
  selecting.value = true;
  tenantError.value = '';
  try {
    const res = await post<{
      token: string;
      user: UserInfo;
      teams: TeamInfo[];
      permissions?: string[];
      source?: string;
    }>('admin.selectTenant', { select_key: selectKey.value, team_id: teamId });
    applyQrLogin({
      token: res.token, user: res.user, teams: res.teams,
      permissions: res.permissions, source: res.source,
    });
    const raw = String(route.query.redirect || '/app/audit-monthly');
    const redirect = raw.startsWith('/') && !raw.startsWith('//') ? raw : '/app/audit-monthly';
    void router.push(redirect);
  } catch (e) {
    tenantError.value = e instanceof Error ? e.message : String(e);
  } finally {
    selecting.value = false;
  }
}

function onChooseTenant(teamId: number): void {
  void chooseTenant(teamId);
}

function onRestart(): void {
  void startQr();
}

onMounted(() => {
  void startQr();
});

onBeforeUnmount(() => {
  stopPolling();
  stopping = true;
});
</script>
