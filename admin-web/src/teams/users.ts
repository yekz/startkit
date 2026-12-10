// 用户目录（后台 UI 收口 ）：跨店平铺成员（含头像/姓名/主店），
// 供全局「头像+姓名」展示替换 openid。数据源 member.list { all: true }（assembleMembers 已 join users 补 avatar_url）。
import { reactive } from 'vue';
import { post } from '../api/client';

export interface UserEntry {
  user_id: string;
  nickname: string;
  display_name?: string;
  avatar_url?: string;
// web 端可渲染头像（微信默认头像原样）
  avatar_temp_url?: string;
  primary_team_id?: string | null;
  role?: string;
  team_id?: string;
  /** 成员状态（active/pending/left）；多店同人取「最在职」的一行 */
  status?: string;
/* 团队总览排查绑定问题用；未绑定占位用户为空 */
  openid?: string;
}

const map = reactive(new Map<string, UserEntry>());
let loaded = false;

/** 拉取用户目录（幂等；force 强制刷新）。 */
export async function loadUsers(force = false): Promise<void> {
  if (loaded && !force) return;
  try {
// include_left=true 把已离职成员也纳入目录——审计日志/发送记录等
    // 历史数据的 user_id 指向离职成员，目录缺人时页面会显示裸 uid 数字（生产实测 8 人 86 行）。
    // 选择器场景（allUsers）仍只吐在职成员，见下方过滤。
    const r = await post<{ members: UserEntry[] }>('member.list', { all: true, include_left: true });
    const next = new Map<string, UserEntry>();
    for (const m of r.members) {
      if (!m.user_id) continue;
      const k = m.user_id;
      const prev = next.get(k);
      // 多店同人取「最在职」行：active/pending 优先于 left
      if (!prev || (prev.status === 'left' && m.status !== 'left')) next.set(k, m);
    }
    map.clear();
    next.forEach((v, k) => map.set(k, v));
    loaded = true;
  } catch {
    /* 静默：目录不可用时回退显示 openid */
  }
}

// 后端对 int 主键列返回数字（RegionDashboardView 实测 user_id=4 为 Number），
// 统一在这里 String() 归一化，禁止调用方各自补 String()。
export function userOf(userId?: string | number | null): UserEntry | undefined {
  const id = userId == null ? '' : String(userId);
  return id ? map.get(id) : undefined;
}

/** 全量用户目录（添加成员/选择器用）：仅在职（active/pending），已离职不进选择器 */
export function allUsers(): UserEntry[] {
  return [...map.values()].filter((u) => u.status !== 'left');
}

/** 显示姓名（display_name 优先，其次微信昵称，兜底截断 openid）。 */
export function userName(userId?: string | number | null): string {
  const id = userId == null ? '' : String(userId);
  // user_id=0 是系统侧行为（定时任务/系统触发），目录里无人，显示「系统」而非裸 0
  if (id === '0') return '系统';
  const u = userOf(id);
  if (!u) return id || '—';
  return u.display_name || u.nickname || id || '—';
}