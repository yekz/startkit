// 侧边栏导航配置（单一事实源）：
// navs/footerNavs 定义菜单结构及其权限点 perm。AdminLayout 渲染菜单、路由守卫校验页面权限，二者共用此表，
// 菜单与路由可达性共用同一权限表，保证「菜单可见性」与「路由可达性」口径一致（AW-01）。
// 权限语义：perm 缺省 = 任何已登录账号可见/可达（与后端 auth:['user'] 一致）；owner 全权限点自然全显。

export interface NavItem {
  path?: string;
  title?: string;
  perm?: string;
  badgeKey?: string;
  query?: Record<string, string>;
  icon?: string;
  children?: NavItem[];
  type?: 'divider';
}

// 菜单按 shadcn Sidebar · sidebar-07 布局渲染（Collapsible 分组折叠，localStorage 记忆 + 路由自动展开）。
// 表单库为顶级入口；权限口径：不注册 RBAC 权限点，handler 内 owner 护栏。
// 核验入口在任务分组首位，待核验 badge 挂在任务分组头。
export const navs: NavItem[] = [
  // 鉴权口径 auth:['user'] ＋ handler 内 owner 护栏，本菜单不挂权限键＝登录即可见；
  // **可见性不放宽**：真拦人的是 handler 的 assertAnyTeamOwner（非老板点进去会拿到 403 报错，
  // 比「菜单隐形」更明确，也与 audit.list/export/monthly 三枚的实际口径一致）。
  { path: '/audit-monthly', title: '月度审计', icon: 'dashboard' },
  {
    path: '/tasks', title: '任务', icon: 'task', badgeKey: 'verify',
    children: [
      // 菜单/路由同键收口：路由守卫 permissionForPath 与菜单同源（本文件），四层一并对齐。
      // 后端 task.manualVerify／task.escalate.handle 同绑 task.manage ⇒ 菜单/路由/动作四层同键。
      { path: '/verify', title: '核验', perm: 'task.manage' },
      { path: '/tasks', query: { tab: 'instance' }, title: '实例' },
      { path: '/tasks', query: { tab: 'list' }, title: '清单' },
      { path: '/tasks', query: { tab: 'template' }, title: '模板' },
    ],
  },
  { type: 'divider' },
  {
    path: '/review', title: '审批', icon: 'check', perm: 'approval.view', badgeKey: 'approval',
    children: [
      { path: '/review', title: '审批中心' },
      { path: '/approval-flows', query: {}, title: '审批流程', perm: 'role.manage' },
      { path: '/roles', query: {}, title: '角色', perm: 'role.manage' },
    ],
  },
  // 角色管理位于本组（RBAC 仍是保留能力）；区域／团队 CRUD／成员写面／WiFi 不在菜单内。
// 表单库为顶级入口；挂载配置在页内切换，/form-mounts 为 redirect，无独立 nav 入口。
  { path: '/form-schemas', title: '表单库', icon: 'clipboard' },
  // 通知中心：通知点级 启停／外发／抄送 配置；
  // 老板专属（handler 内 assertOwner，不注册 RBAC 权限点，与表单库同口径）
  { path: '/notification-center', title: '通知中心', icon: 'bell' },
  // 组件与模板演示页。无权限点＝登录即可见（与后端零 action 调用一致：纯前端演示页）。
  { path: '/demo', title: '演示', icon: 'clipboard' },
];

// 底部固定项仅系统设置；通知通道在设置页 tab（/settings?tab=notify）。
export const footerNavs: NavItem[] = [
  { path: '/settings', title: '设置', icon: 'settings', perm: 'backup.manage' },
];

const ALL_NAVS: NavItem[] = [...navs, ...footerNavs];

/** 扁平 path → 所需 perm（缺省 undefined = 仅登录即可）。query 项也纳入键，避免不同 query 冲突。 */
const PERMISSION_BY_PATH: Record<string, string | undefined> = (() => {
  const map: Record<string, string | undefined> = {};
  const walk = (items: NavItem[], inheritedPerm?: string) => {
    for (const it of items) {
      if (it.type === 'divider') continue;
      const effPerm = it.perm ?? inheritedPerm;
      if (it.children && it.children.length) {
        if (it.path) map[it.path] = effPerm;
        walk(it.children, effPerm);
      } else if (it.path) {
        map[it.path] = effPerm;
      }
    }
  };
  walk(ALL_NAVS);
  return map;
})();

/** 路由路径需要的权限点（不含 query 维度——与菜单分组 path 键一致）。undefined = 仅登录即可。 */
export function permissionForPath(path: string): string | undefined {
  return PERMISSION_BY_PATH[path];
}

/** 是否持有指定权限（perm 缺省视为 true，与菜单 hasPerm 同口径）。 */
export function hasPermFor(perms: string[], perm?: string): boolean {
  if (!perm) return true;
  return perms.includes(perm);
}

// ── 双域菜单分区 ──
// 口径：下方 platformNavs / tenantNavs 是「按域渲染」的菜单视图（路径带域前缀）；
// 上方 navs / footerNavs 是 permissionForPath 的权限映射 SSOT（键为 /xxx 路径，
// 由路由守卫去掉 /app 前缀后查询），本分区不改动 navs，防回退测试 nav-config.test.ts 覆盖该表。
// 平台菜单：租户管理／平台账号／全局配置／全局审计／进入租户。
// 「全局配置」「全局审计」接 platform.config.list / platform.audit.list 真实页面。
// 「进入租户」接 platform.member.list + platform.impersonate.start，成员按所选租户取 active 行。
export const platformNavs: NavItem[] = [
  {
    path: '/platform/tenants', title: '租户管理', icon: 'box',
    children: [
      { path: '/platform/tenants', title: '租户列表' },
      { path: '/platform/tenants/detail', title: '租户详情' },
    ],
  },
  { path: '/platform/accounts', title: '平台账号', icon: 'activity' },
  { path: '/platform/roles', title: '平台角色', icon: 'user' },
  { path: '/platform/config', title: '全局配置', icon: 'settings' },
  { path: '/platform/audit', title: '全局审计', icon: 'clipboard' },
  { path: '/platform/impersonate', title: '进入租户', icon: 'link' },
];

// 租户菜单：审批／任务／审计＋表单库／通知中心／演示。
// 「角色」归入审批组；审计组只留月度审计／审计日志，其余为一层入口。
export const tenantNavs: NavItem[] = [
  {
    path: '/app/review', title: '审批', icon: 'check', perm: 'approval.view', badgeKey: 'approval',
    children: [
      { path: '/app/review', title: '审批中心' },
      { path: '/app/approval-flows', title: '审批流程', perm: 'role.manage' },
      { path: '/app/roles', title: '角色', perm: 'role.manage' },
    ],
  },
  {
    path: '/app/tasks', title: '任务', icon: 'task', badgeKey: 'verify',
    children: [
      { path: '/app/verify', title: '核验', perm: 'task.manage' },
      { path: '/app/tasks', query: { tab: 'instance' }, title: '实例' },
      { path: '/app/tasks', query: { tab: 'list' }, title: '清单' },
      { path: '/app/tasks', query: { tab: 'template' }, title: '模板' },
    ],
  },
  {
    path: '/app/audit-monthly', title: '审计', icon: 'dashboard',
    children: [
      { path: '/app/audit-monthly', title: '月度审计' },
      { path: '/app/audit', title: '审计日志' },
    ],
  },
  { path: '/app/form-schemas', title: '表单库', icon: 'clipboard' },
  { path: '/app/notification-center', title: '通知中心', icon: 'bell' },
  { path: '/app/demo', title: '演示', icon: 'clipboard' },
];

// 租户域底部固定项（平台域不渲染 footer 菜单，见 AdminLayout）。
// 与 footerNavs 分开：footerNavs 的 /settings 键供权限表与防回退测试，本数组用 /app 域路径供渲染。
export const tenantFooterNavs: NavItem[] = [
  { path: '/app/settings', title: '设置', icon: 'settings', perm: 'backup.manage' },
];