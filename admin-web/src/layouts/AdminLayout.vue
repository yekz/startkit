<template>
  <SidebarProvider
    :open="sidebarOpen"
    @update:open="onSidebarOpenChange"
  >
    <!-- 左侧导航（shadcn Sidebar · sidebar-07 布局：品牌头 + Collapsible 分组菜单 + 用户底栏；icon 折叠模式） -->
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <!-- 导航收起(icon 模式)：品牌文字隐藏，logo 居中并保持方形不被压扁 -->
        <div class="flex items-center gap-(--gap-base) px-3 py-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0">
          <img
            class="size-6 shrink-0 rounded-(--style-card-radius) object-contain"
            src="/logo.png"
            :alt="projectName()"
          >
          <!-- padding-top: 3px; 和图片对齐的视觉修正；导航收起(icon 模式)时隐藏品牌文字 -->
          <span class="pt-[3px] text-[15px] font-bold text-sidebar-foreground group-data-[collapsible=icon]:hidden">{{ projectName() }}</span>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <template
              v-for="(item, idx) in visibleNavs"
              :key="item.path || ('divider-' + idx)"
            >
              <SidebarSeparator
                v-if="item.type === 'divider'"
                class="my-2"
              />

              <!-- 分组（有子菜单）：Collapsible 折叠（受控于 localStorage 记忆，路由进入自动展开） -->
              <Collapsible
                v-else-if="item.children && item.children.length"
                as-child
                :open="groupOpen(item)"
                class="group/collapsible"
                @update:open="(v: boolean) => setGroupOpen(item, v)"
              >
                <SidebarMenuItem>
                  <CollapsibleTrigger as-child>
                    <SidebarMenuButton
                      :as="RouterLink"
                      :to="navTo(item)"
                      :is-active="groupActive(item)"
                      :tooltip="item.title"
                    >
                      <svg
                        class="size-4 shrink-0"
                        viewBox="0 0 24 24"
                        :fill="iconOf(item).fill ? 'currentColor' : 'none'"
                        :stroke="iconOf(item).fill ? 'none' : 'currentColor'"
                        stroke-width="1.8"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      ><path :d="iconOf(item).d" /></svg>
                      <span>{{ item.title }}</span>
                      <Badge
                        v-if="item.badgeKey && badgeCount(item.badgeKey) > 0"
                        variant="destructive"
                        class="ml-2 shrink-0 rounded-full bg-destructive! px-1.5 tabular-nums text-destructive-foreground! group-data-[collapsible=icon]:hidden"
                      >
                        {{ badgeCount(item.badgeKey) }}
                      </Badge>
                      <span
                        class="ml-auto flex w-5 shrink-0 items-center justify-center group-data-[collapsible=icon]:hidden"
                        aria-hidden="true"
                      >
                        <ChevronRight class="size-4 transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
                      </span>
                    </SidebarMenuButton>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <SidebarMenuSub>
                      <SidebarMenuSubItem
                        v-for="c in visibleChildren(item)"
                        :key="c.title || c.path || ''"
                      >
                        <SidebarMenuSubButton
                          :as="RouterLink"
                          :to="navTo(c)"
                          :is-active="navActive(c)"
                        >
                          {{ c.title }}
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    </SidebarMenuSub>
                  </CollapsibleContent>
                </SidebarMenuItem>
              </Collapsible>

              <!-- 单页菜单项 -->
              <SidebarMenuItem v-else>
                <SidebarMenuButton
                  :as="RouterLink"
                  :to="navTo(item)"
                  :is-active="navActive(item)"
                  :tooltip="item.title"
                >
                  <svg
                    class="size-4 shrink-0"
                    viewBox="0 0 24 24"
                    :fill="iconOf(item).fill ? 'currentColor' : 'none'"
                    :stroke="iconOf(item).fill ? 'none' : 'currentColor'"
                    stroke-width="1.8"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  ><path :d="iconOf(item).d" /></svg>
                  <span>{{ item.title }}</span>
                  <Badge
                    v-if="item.badgeKey && badgeCount(item.badgeKey) > 0"
                    variant="destructive"
                    class="ml-2 shrink-0 rounded-full bg-destructive px-1.5 tabular-nums text-destructive-foreground group-data-[collapsible=icon]:hidden"
                  >
                    {{ badgeCount(item.badgeKey) }}
                  </Badge>
                  <span
                    class="ml-auto flex w-5 shrink-0 items-center justify-center group-data-[collapsible=icon]:hidden"
                    aria-hidden="true"
                  />
                </SidebarMenuButton>
              </SidebarMenuItem>
            </template>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <!-- 底部固定导航：主题快捷入口（所有登录用户可见）+ 系统设置（权限过滤后显示；icon 折叠模式只露图标） -->
        <SidebarMenu v-if="!isPlatform">
          <!-- 主题快捷入口：直达 /app/settings?tab=theme（平台域不渲染 footer 菜单） -->
          <SidebarMenuItem>
            <SidebarMenuButton
              :tooltip="'主题'"
              class="w-full"
              @click="router.push('/app/settings?tab=theme')"
            >
              <svg
                class="size-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              ><path d="M12 3a9 9 0 0 0 0 18c1.2 0 2-.9 2-2 0-.6-.3-1-.7-1.4-.4-.4-.6-.8-.6-1.3 0-1 .8-1.8 1.8-1.8H16a5 5 0 0 0 5-5c0-3.9-4-6.5-9-6.5z" /><circle
                cx="7.5"
                cy="11"
                r=".5"
                fill="currentColor"
              /><circle
                cx="10"
                cy="7.5"
                r=".5"
                fill="currentColor"
              /><circle
                cx="15"
                cy="7.8"
                r=".5"
                fill="currentColor"
              /></svg>
              <span>主题</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem
            v-for="item in visibleFooterNavs"
            :key="item.path"
          >
            <SidebarMenuButton
              :as="RouterLink"
              :to="navTo(item)"
              :is-active="navActive(item)"
              :tooltip="item.title"
            >
              <svg
                class="size-4 shrink-0"
                viewBox="0 0 24 24"
                :fill="iconOf(item).fill ? 'currentColor' : 'none'"
                :stroke="iconOf(item).fill ? 'none' : 'currentColor'"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              ><path :d="iconOf(item).d" /></svg>
              <span>{{ item.title }}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>

        <!-- 用户菜单（sidebar-07 NavUser 风格） -->
        <DropdownMenu>
          <DropdownMenuTrigger
            as-child
            class="w-full"
          >
            <SidebarMenuButton
              size="lg"
              class="w-full"
            >
              <span class="flex size-8 shrink-0 items-center justify-center rounded-(--style-card-radius) bg-primary text-xs font-semibold text-primary-foreground">{{ userInitial }}</span>
              <span class="min-w-0 flex-1 truncate text-left text-sm font-medium">
                {{ userName || '未登录' }}
              </span>
              <Badge
                v-if="!isPlatform && badges.errorRecentCount > 0"
                variant="destructive"
                class="mr-1 shrink-0 cursor-pointer text-[10px]"
                :title="badges.errorLatest || ''"
                @click="router.push('/app/settings?tab=error-log')"
              >
                ⚠ {{ badges.errorRecentCount }}
              </Badge>
              <ChevronsUpDown class="ml-auto size-4 shrink-0 opacity-50" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            class="w-56"
            side="top"
            align="start"
          >
            <DropdownMenuLabel>
              <div class="flex flex-col gap-0.5">
                <span class="text-sm font-medium">{{ userName || '未登录' }}</span>
                <span class="text-xs text-muted-foreground">{{ auth.user?.openid || '' }}</span>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem @click="onLogout">
              <LogOut class="size-4" />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>

    <!-- 右侧主区（sidebar-07：header 面包屑 + 内容） -->
    <SidebarInset>
      <header class="flex h-14 shrink-0 items-center gap-(--gap-base) border-b bg-background px-4">
        <SidebarTrigger class="-ml-1" />
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem class="hidden md:block">
              <BreadcrumbLink as-child>
                <router-link to="/app/audit-monthly">
                  管理后台
                </router-link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator class="hidden md:block" />
            <BreadcrumbItem>
              <BreadcrumbPage>{{ currentTitle }}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <div class="ml-auto flex items-center gap-(--gap-md)">
          <Badge
            variant="secondary"
            class="font-mono text-[11px] font-normal"
            title="本包构建戳（短 sha + 构建时刻）；登录/刷新时与线上现役包比对，落后即提示刷新"
          >
            {{ buildBadge }}
          </Badge>
          <!-- 阶段3：「全部租户」下拉只在平台域；租户域移除，仅显示当前租户名（方案 §四） -->
          <Select
            v-if="isPlatform"
            :model-value="auth.currentTeamId"
            @update:model-value="onTeamChange"
          >
            <SelectTrigger class="w-[180px]">
              <SelectValue placeholder="选择店铺" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="opt in teamOptions"
                :key="String(opt.value)"
                :value="String(opt.value)"
              >
                {{ opt.label }}
              </SelectItem>
            </SelectContent>
          </Select>
          <span
            v-else
            class="text-[13px] text-muted-foreground"
          >{{ auth.teams[0]?.name || '单店' }}</span>
          <DropdownMenu v-if="!isPlatform && auth.teams.length > 1">
            <DropdownMenuTrigger as-child>
              <Button
                size="sm"
                variant="outline"
                :disabled="switching"
              >
                切换租户
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>切换会话租户</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                v-for="t in auth.teams"
                :key="String(t.id)"
                :disabled="switching"
                @click="onSwitchTenant(t.id)"
              >
                {{ t.name }}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <!--  方案A（对齐官方 create 页）：main 铺 bg-muted 二级灰底（官方演示区同款双层结构：
           大页面 bg-background 白底 + 内容区 bg-muted 灰底；卡片 bg-card 白卡浮于灰底）。
           官方数据 muted 色相随基础色变化（stone 暖灰/zinc 冷蓝灰/mauve 粉紫灰/olive 黄绿灰/mist 雾灰/taupe 暖褐灰），
           基础色切换从此在内容区底色上可感知。 -->
      <main class="flex-1 overflow-auto bg-muted dark:bg-muted/30">
        <router-view />
      </main>
    </SidebarInset>
  </SidebarProvider>
</template>

<script setup lang="ts">
import { stringValue } from '@/utils/string-value';
import { projectName } from '@/utils/project-name'
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { ChevronRight, ChevronsUpDown, LogOut } from '@lucide/vue';
import { auth, selectTeam, logout, refreshSession, applyReissuedToken, ALL_TEAMS } from '../teams/auth';
import { badges, refreshBadges } from '../teams/badges';
import { checkReleaseDrift, localBuildStamp } from '../utils/version-gate';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { post, getToken } from '@/api/client';
import { toast } from 'vue-sonner';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader, SidebarInset,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarRail,
  SidebarSeparator, SidebarTrigger,
} from '@/components/ui/sidebar';
// 侧边栏导航配置（单一事实源，收归 nav-config.ts）：菜单结构 + 权限点 + 路由守卫共用
import { platformNavs, tenantNavs, tenantFooterNavs, hasPermFor, type NavItem } from './nav-config';

const router = useRouter();
const route = useRoute();

// 阶段3 双域：菜单分区按当前 URL 域切换（与路由守卫 meta.scope 同口径）
const isPlatform = computed(() => route.path.startsWith('/platform'));
const activeNavs = computed<NavItem[]>(() => isPlatform.value ? platformNavs : tenantNavs);

const sidebarOpen = ref((() => {
  try { return !document.cookie.includes('sidebar_state=false'); } catch { return true; }
})());
const manualCollapsed = ref((() => {
  try { return document.cookie.includes('sidebar_manual=true'); } catch { return false; }
})());
function applySidebar(v: boolean, manual: boolean): void {
  sidebarOpen.value = v;
  if (manual) manualCollapsed.value = !v; // 手动折叠→true；手动展开→false
  try {
    document.cookie = `sidebar_state=${v}; path=/; max-age=${60 * 60 * 24 * 7}`;
    document.cookie = `sidebar_manual=${manualCollapsed.value}; path=/; max-age=${60 * 60 * 24 * 7}`;
  } catch { /* ignore */ }
}
function onSidebarOpenChange(v: boolean): void {
  applySidebar(v, true); // SidebarTrigger/Rail 触发 = 用户手动切换
}
watch(() => route.path, (p) => {
  if (p === '/schedule') applySidebar(false, false);
  else if (!manualCollapsed.value) applySidebar(true, false);
}, { immediate: true });

// 底部固定项：系统设置（权限过滤后渲染于 SidebarFooter，独立于主导航）
const visibleFooterNavs = computed<NavItem[]>(() =>
  isPlatform.value ? [] : tenantFooterNavs.filter((n) => hasPermFor(auth.permissions, n.perm)));

// 线性 SVG 图标（24×24，stroke 随 currentColor；fill 图标用 fill:true）
const ICONS: Record<string, { d: string; fill?: boolean }> = {
  dashboard: { d: 'M3.5 3.5h7v7h-7zM13.5 3.5h7v7h-7zM3.5 13.5h7v7h-7zM13.5 13.5h7v7h-7z', fill: true },
  task: { d: 'M9 6h11M9 12h11M9 18h11M4.5 6l1.5 1.5L8.5 5M4.5 12l1.5 1.5L8.5 11M4.5 18l1.5 1.5L8.5 17' },
  wallet: { d: 'M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7zM16.5 12h.01' },
  calendar: { d: 'M4 6h16v15H4zM4 10.5h16M8 3v5M16 3v5' },
  clock: { d: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5v5l3.5 2' },
  box: { d: 'M4 7.5l8-4 8 4v9.5l-8 4-8-4zM4 7.5l8 4 8-4M12 11.5v9' },
  pin: { d: 'M12 21s-6.5-5.4-6.5-10.5a6.5 6.5 0 1 1 13 0C18.5 15.6 12 21 12 21zM12 10.5a1.5 1.5 0 1 0 0 .01' },
  settings: { d: 'M12 5.5a1 1 0 1 0 0 .01M12 12a1 1 0 1 0 0 .01M12 18.5a1 1 0 1 0 0 .01', fill: true },
  flow: { d: 'M4 6h4l2 6 2-6h4M4 18h16M4 6v12M20 6v12' },
  handover: { d: 'M7 7h10l3 3v8H4V7zM8 7V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M9 13l1.5 1.5L15 10' },
  // 表单引擎（由底部上移主菜单）
  clipboard: { d: 'M9 4h6v3H9zM6 7h12v12.5H6zM9 12h6M9 16h4' },
  link: { d: 'M10.5 13.5a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 0 0-5.7-5.7l-1.3 1.3M13.5 10.5a4 4 0 0 0-5.7 0l-2.3 2.3a4 4 0 0 0 5.7 5.7l1.3-1.3' },
  activity: { d: 'M3 16.5l4.5-5 3.5 3L21 5M21 5h-5M21 5v5' },
  user: { d: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20a7 7 0 0 1 14 0' },
  // 通知中心（新增菜单）：铃铛轮廓
  bell: { d: 'M12 4.5a6 6 0 0 1 6 6v4l2 2.5H4l2-2.5v-4a6 6 0 0 1 6-6zM9.5 19a2.5 2.5 0 0 0 5 0' },
};
const iconOf = (item: NavItem) => ICONS[item.icon || ''] || { d: 'M4 5h16M4 12h16M4 19h16' };

function navTo(item: NavItem): { path: string; query?: Record<string, string> } {
  return item.query ? { path: item.path || '', query: item.query } : { path: item.path || '' };
}

/** 高亮判定：带 query 的（子菜单/独立 query 项）按 path+全 query 键匹配；否则要求当前无该 path 的 query。 */
function navActive(item: NavItem): boolean {
  if (!item.path) return false;
  const q = item.query || {};
  const keys = Object.keys(q);
  if (keys.length) {
    return route.path === item.path && keys.every((k) => route.query[k] === q[k]);
  }
  return route.path === item.path;
}

/** 分组头高亮：任子项激活即亮；或当前路由精确落在分组自身 path（且未被同 path 更具体的 query 项抢占，避免 /review 双亮）。 */
function groupActive(item: NavItem): boolean {
  if (visibleChildren(item).some((c) => navActive(c))) return true;
  if (!item.path || route.path !== item.path) return false;
  const leafActive = visibleNavs.value.some((n) => n.path === item.path && Object.keys(n.query || {}).length > 0 && navActive(n));
  const childActive = (item.children || []).some((c) => Object.keys(c.query || {}).length > 0 && navActive(c));
  return !leafActive && !childActive;
}

/** 子菜单权限过滤（区域/店铺/角色等子项带 perm）。 */
function visibleChildren(item: NavItem): NavItem[] {
  return (item.children || []).filter((c) => hasPerm(c.perm));
}

/** 菜单权限显隐（决策补充：郭郭受限——不含成员/角色/店铺/系统设置）。owner 全权限点，自然全显。 */
function hasPerm(perm?: string): boolean {
  return hasPermFor(auth.permissions, perm);
}
const visibleNavs = computed(() => activeNavs.value.filter((n) => {
  if (n.type === 'divider') return true;
  return hasPerm(n.perm);
}));

// ---- 分组折叠状态（localStorage 记忆；未记忆的分组默认只展开当前页所在组） ----
const GROUP_KEY = 'admin-nav-groups';
function groupKeyOf(item: NavItem): string {
  return item.path || item.title || '';
}
function loadGroupState(): Record<string, boolean> {
  let stored: Record<string, boolean> = {};
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(GROUP_KEY) || '{}');
    if (raw && typeof raw === 'object') stored = raw as Record<string, boolean>;
  } catch { /* 损坏则回到默认 */ }
  // 首次见到分组：当前页所在组展开，其余折叠。用户显式折叠/展开过的以记忆为准。
  for (const n of [...platformNavs, ...tenantNavs]) {
    if (!n.children || !n.children.length) continue;
    const key = groupKeyOf(n);
    if (key in stored) continue;
    stored[key] = !n.children.some((c) => c.path === route.path);
  }
  return stored;
}
const collapsed = reactive<Record<string, boolean>>(loadGroupState());
function groupOpen(item: NavItem): boolean {
  return collapsed[groupKeyOf(item)] !== true; // 仅显式折叠（true）才折叠
}
function setGroupOpen(item: NavItem, v: boolean): void {
  collapsed[groupKeyOf(item)] = !v; // Collapsible open=true → 不折叠；open=false → 折叠(true)
  try { localStorage.setItem(GROUP_KEY, JSON.stringify(collapsed)); } catch { /* ignore */ }
}
// 路由进入某分组（含刷新恢复）→ 自动展开（否则折叠后子项不可见无法进入）
function expandForRoute(): void {
  for (const n of activeNavs.value) {
    if (!n.children || !n.children.length) continue;
    if (collapsed[groupKeyOf(n)] === true && visibleChildren(n).some((c) => navActive(c))) {
      collapsed[groupKeyOf(n)] = false;
      try { localStorage.setItem(GROUP_KEY, JSON.stringify(collapsed)); } catch { /* ignore */ }
    }
  }
}

function badgeCount(key: string): number {
  const v = (badges as Record<string, number | string>)[key];
  return typeof v === 'number' ? v : 0;
}

const userName = computed(() => auth.user?.display_name || auth.user?.nickname || '');
const userInitial = computed(() => {
  const n = userName.value.trim();
  return n ? Array.from(n)[0] : '?';
});

/** 当前页面标题（面包屑）：按路由 path 从 navs 树查找。 */
const currentTitle = computed(() => {
  for (const n of activeNavs.value) {
    if (!n.type && n.path === route.path) return n.title || '管理后台';
    for (const c of n.children || []) {
      const cq = c.query;
      if (c.path === route.path && (!cq || Object.keys(cq).every((k) => route.query[k] === cq[k]))) {
        return c.title || n.title || '管理后台';
      }
    }
  }
  return '管理后台';
});

const teamOptions = computed(() => [
  ...(isPlatform.value || auth.teams.length > 1 ? [{ label: '全部租户', value: ALL_TEAMS }] : []),
  ...auth.teams.map((s) => ({ label: s.name, value: s.id })),
]);

function onTeamChange(value: unknown): void {
  // reka-ui Select 的 update:modelValue payload 为 AcceptableValue（含 null），统一转 string
  selectTeam(value == null ? '' : stringValue(value));
}

function onLogout(): void {
  logout();
  void router.push('/login');
}

const switching = ref(false);

/** 顶栏切租户：admin.switchTenant 重签 token 并作废旧会话，随后重载页面清掉旧租户缓存。 */
async function onSwitchTenant(teamId: string | number): Promise<void> {
  if (switching.value) return;
  switching.value = true;
  try {
    const res = await post<{
      token: string; source: string; team_id: number | null;
      readonly: boolean; scope: string; expires_at: string;
    }>('admin.switchTenant', { token: getToken(), team_id: Number(teamId) });
    applyReissuedToken({ token: res.token, scope: res.scope, team_id: res.team_id });
    await refreshSession();
    window.location.reload();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  } finally {
    switching.value = false;
  }
}

// 刷新/重开后恢复 user/teams（localStorage 仅存 token，否则顶栏显示「单店」）
onMounted(() => {
  void refreshSession().then(() => { void refreshBadges(); });
  // 版本闸第二处触发（P2-23 ①）：刷新/重开带着旧 token 进来时不再走登录口，此处补判一次
  void checkReleaseDrift();
  expandForRoute();
});
// 顶栏版本角标（P2-23 ①）：显示本包构建戳的短 sha 段；dev（vite serve）无注入 ⇒ 显示 dev
const buildBadge = computed(() => {
  const stamp = localBuildStamp();
  return stamp ? stamp.split('+')[0] : 'dev';
});
// 切页后刷新 badge（审批/核验操作后计数变化）+ 路由进入分组自动展开
watch(() => route.path, () => { void refreshBadges(); expandForRoute(); });
</script>
