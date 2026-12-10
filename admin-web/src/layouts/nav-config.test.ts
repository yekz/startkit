// @vitest-environment node
// 后台菜单结构回归：顺序 / 分组 / 权限继承 / 底部收敛
// 防回退：菜单再被改动时这里会先红，提示同步 nav-config 与 docs/checklist/06-admin-web.md
import { describe, expect, it } from 'vitest';
import { footerNavs, navs, permissionForPath, type NavItem } from './nav-config';

const titles = (): string[] => navs.map((n) => n.title || (n.type === 'divider' ? '---' : ''));

describe('nav-config 菜单结构', () => {
  it('顶级顺序收口为：月度审计 / 任务 / 分隔线 / 审批 / 表单库 / 通知中心 / 演示（2026-11-04 随团队组＋排班组删除＋收尾 Q3 甲补 demo 面）', () => {
    expect(titles()).toEqual(['月度审计', '任务', '---', '审批', '表单库', '通知中心', '演示']);
  });

  it('月度审计 置导航第一位且无二级导航（首页直指月度审计；外部数据区块退役后顶级首位收口于此）', () => {
    const t = titles();
    expect(t[0]).toBe('月度审计');
    const audit = navs.find((n) => n.title === '月度审计');
    expect(audit?.children).toBeUndefined();
    // 本菜单不挂权限键＝登录即可见；report.view 不在权限映射内。
    // 真拦人的是后端 handler 的 owner 护栏（audit.list/export/monthly 三枚），不是菜单隐形。
    expect(permissionForPath('/audit-monthly')).toBeUndefined();
  });

  it('审批组含 审批中心 / 审批流程 / 角色 三项（角色管理随团队组下线移入本组）', () => {
    const review = navs.find((n) => n.path === '/review');
    expect((review?.children || []).map((c) => c.title)).toEqual(['审批中心', '审批流程', '角色']);
    expect(permissionForPath('/review')).toBe('approval.view');
    expect(permissionForPath('/roles')).toBe('role.manage');
    expect(permissionForPath('/approval-flows')).toBe('role.manage');
  });

  // 已退役域只在此校验「退役路径不再挂权限点」；顶级菜单全量顺序由上面第一条覆盖。
  it('已退役域不再有菜单入口，也不留权限点映射（团队组/排班组、售后/瑕疵、售后配置、鸡腿积分）', () => {
    const t = titles();
    for (const gone of ['团队', '区域', '店铺', '成员', '报销', '假勤', '排班', '交接班', 'WiFi', '瑕疵管理', '售后配置']) {
      expect(t).not.toContain(gone);
    }
    // aftersale 分类键已随域删除，直链统一 redirect 到 system 分类。
    for (const path of [
      '/teams', '/regions', '/region-dashboard', '/members', '/expense', '/leave',
      '/schedule', '/schedule-flow', '/handovers', '/wifi',
      '/aftersale', '/defects', '/aftersale-config', '/points',
    ]) {
      expect(permissionForPath(path)).toBeUndefined();
    }
  });

  it('底部固定项仅剩「设置」（通知通道已合入设置页 tab）', () => {
    expect(footerNavs.map((n) => n.title)).toEqual(['设置']);
  });
});

// ── 核验页门控 ─────────────────────────────────────────────────────────────
// 菜单可见性与路由守卫读的是同一份 navs（router 的 permissionForPath 即本文件导出）。
// 处置动作层（task.manualVerify／task.escalate.handle）判据同为 task.manage（canon.d/data.rbac.yaml）。
describe('nav-config 核验页门控', () => {
  it('/verify 菜单权限键为 task.manage', () => {
    // 后端 task.manualVerify／task.escalate.handle 同绑该点 ⇒ 菜单/路由/动作四层同键。
    expect(permissionForPath('/verify')).toBe('task.manage');
  });

  it('路由守卫与菜单同源：改菜单键即改路由门槛（禁另挂一份 meta.perm）', () => {
    const find = (items: NavItem[], path: string): NavItem | null => {
      for (const it of items) {
        if (it.path === path) return it;
        if (it.children?.length) {
          const hit = find(it.children, path);
          if (hit) return hit;
        }
      }
      return null;
    };
    const item = find(navs, '/verify');
    expect(item).toBeTruthy();
    expect(item?.perm).toBe(permissionForPath('/verify'));
  });

});
