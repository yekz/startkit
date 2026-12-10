// 后台路由（阶段3 双域）：单前端应用、双域路由，不做两套 App（方案 §四／§九）
//   /platform/*  SaaS 管理后台（平台账号会话；meta.scope=platform）
//   /app/*       租户后台（members 会话 + admin.login）；现有后台页面全部挂此域
//   /login       公开
// 注：createWebHashHistory——hash 模式下刷新/直链任意子路由均正常，无需服务端 history 回退。
import { createRouter, createWebHashHistory } from 'vue-router';
import { auth, refreshSession } from '../teams/auth';
import { permissionForPath, hasPermFor } from '../layouts/nav-config';

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/login', name: 'login', component: () => import('../pages/LoginView.vue'), meta: { public: true } },
    { path: '/', redirect: '/app/audit-monthly' },
    {
      path: '/app',
      component: () => import('../layouts/AdminLayout.vue'),
      meta: { scope: 'tenant' },
      children: [
        { path: '', redirect: '/app/audit-monthly' },
        { path: 'audit-monthly', name: 'audit-monthly', component: () => import('../pages/AuditMonthlyView.vue'), meta: { title: '月度审计' } },
        { path: 'schedule-flow', redirect: '/app/audit-monthly' },
        { path: 'dashboard', redirect: '/app/audit-monthly' },
        //  随团队组删除（Q1 甲＝保租户锚点、删产品面）：店铺管理／WiFi 白名单／
        { path: 'teams', redirect: '/app/audit-monthly' },
        { path: 'wifi', redirect: '/app/audit-monthly' },
        { path: 'members', redirect: '/app/audit-monthly' },
        { path: 'regions', redirect: '/app/audit-monthly' },
        { path: 'region-dashboard', redirect: '/app/audit-monthly' },
        { path: 'roles', name: 'roles', component: () => import('../pages/RoleView.vue'), meta: { title: '角色管理' } },
        { path: 'approval-flows', name: 'approval-flows', component: () => import('../pages/ApprovalFlowView.vue'), meta: { title: '审批流程' } },
        { path: 'review', name: 'review', component: () => import('../pages/ApprovalView.vue'), meta: { title: '审批中心' } },
        { path: 'expense', redirect: '/app/review' },
        { path: 'audit', name: 'audit', component: () => import('../pages/AuditView.vue'), meta: { title: '审计日志' } },
        { path: 'settings', name: 'settings', component: () => import('../pages/SettingsView.vue'), meta: { title: '备份与设置' } },
        { path: 'schedule', redirect: '/app/audit-monthly' },
        { path: 'tasks', name: 'tasks', component: () => import('../pages/TaskView.vue'), meta: { title: '任务中心' } },
        { path: 'verify', name: 'verify', component: () => import('../pages/VerifyView.vue'), meta: { title: '核验中心' } },
        { path: 'leaves', redirect: '/app/audit-monthly' },
        // 表单引擎 Phase 2：老板专属后台能力（auth:['user'] + handler 内 assertOwner，不注册 RBAC 权限点）
        { path: 'form-schemas', name: 'form-schemas', component: () => import('../pages/FormSchemaView.vue'), meta: { title: '表单库' } },
// 挂载配置合并进表单库（页内按钮切换），旧直链重定向防 404
        { path: 'form-mounts', redirect: '/app/form-schemas' },
        { path: 'handovers', redirect: '/app/audit-monthly' },
// 通知通道合入设置页 tab（/settings?tab=notify），旧直链重定向防 404
        { path: 'notify-channels', redirect: '/app/settings?tab=notify' },
        { path: 'aftersale', redirect: '/app/tasks' },
        { path: 'aftersale-config', redirect: '/app/settings?tab=config&cat=system' },
        { path: 'defects', redirect: '/app/tasks' },
        // 通知中心：通知点级 启停/外发/抄送 配置（老板专属，handler assertOwner）
        { path: 'notification-center', name: 'notification-center', component: () => import('../pages/NotificationCenterView.vue'), meta: { title: '通知中心' } },
        // 组件与模板演示（收尾 Q3 甲）：删除地图 §一 的「demo 范本」admin 面。
        // 以 miniprogram/pages/demo/ 为基准最小补齐，不引外部仓库代码；登录即可达（无权限点）。
        { path: 'demo', name: 'demo', component: () => import('../pages/DemoView.vue'), meta: { title: '演示' } },
      ],
    },
    {
      // 平台域路由：租户列表 / 租户详情 / 平台账号 / 全局配置 / 全局审计 / 进入租户（只组合既有组件与 design token）
      path: '/platform',
      component: () => import('../layouts/AdminLayout.vue'),
      meta: { scope: 'platform' },
      children: [
        { path: '', redirect: '/platform/tenants' },
        { path: 'tenants', name: 'platform-tenants', component: () => import('../pages/platform/PlatformTenantListView.vue'), meta: { title: '租户列表' } },
        { path: 'tenants/:id', name: 'platform-tenant-detail', component: () => import('../pages/platform/PlatformTenantDetailView.vue'), meta: { title: '租户详情' } },
        { path: 'accounts', name: 'platform-accounts', component: () => import('../pages/platform/PlatformAccountView.vue'), meta: { title: '平台账号' } },
        // 平台角色独立管理界面：复用 RoleView，role.list 按平台会话返回 platform 档（scope 隔离）
        { path: 'roles', name: 'platform-roles', component: () => import('../pages/RoleView.vue'), meta: { title: '平台角色' } },
        { path: 'config', name: 'platform-config', component: () => import('../pages/platform/PlatformConfigView.vue'), meta: { title: '全局配置' } },
        { path: 'audit', name: 'platform-audit', component: () => import('../pages/platform/PlatformAuditView.vue'), meta: { title: '全局审计' } },
        { path: 'impersonate', name: 'platform-impersonate', component: () => import('../pages/platform/PlatformImpersonateView.vue'), meta: { title: '进入租户' } },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/app/audit-monthly' },
  ],
});

router.beforeEach(async (to) => {
  if (to.meta.public) return true;
  if (!auth.token) {
    return { path: '/login', query: { redirect: to.fullPath } };
  }
  // AW-01：permissions 由 admin.me 异步加载，token 已恢复但权限未就绪时先补一次加载。
  // refreshSession 同时按后端返回的 admin_sessions.source 对齐会话域（见 teams/auth.ts）。
  if (auth.permissions.length === 0) {
    await refreshSession();
  }
  // 阶段3 双域硬隔离：路由域（父路由 meta.scope）必须与会话域一致，跨域一律弹回本域首页。
  // 不依赖前端隐藏菜单——即使手动敲 URL 也进不去另一域。
  const targetScope = to.meta.scope === 'platform' ? 'platform' : 'tenant';
  if (auth.scope !== targetScope) {
    return { path: targetScope === 'platform' ? '/platform/tenants' : '/app/audit-monthly' };
  }
  // 平台域权限点不在租户 RBAC 表内，跳过租户 permissionForPath 校验（平台侧权限由后端阶段2 裁定）。
  if (targetScope === 'platform') return true;
  // 归一化：/app/* 的 URL 前缀去掉后与 nav-config 权限表（历史 /xxx 键）对齐。
  const menuPath = to.path.startsWith('/app/') ? to.path.slice(4) : to.path;
  const need = permissionForPath(menuPath);
  // 页面所需权限不存在于权限表（undefined）→ 任何已登录账号可达，放行；存在则校验。
  if (!need || hasPermFor(auth.permissions, need)) {
    return true;
  }
  // 无权限 → 弹回登录即可达的页（/app/audit-monthly 与 root redirect 同口径，避免再被拦形成循环）
  return { path: '/app/audit-monthly' };
});

export default router;
