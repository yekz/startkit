// 团队列表：数据源 team.list（服务端按本人可见团队白名单下发，逐行附我在该团队的角色与状态）。
// 「设为当前团队」只写全局选队态（app.setTeam），与工作台、s-team-picker 同一套机制，本页禁另起存储。
const { callOrToast } = require('../../utils/request');
const { showToast } = require('../../utils/toast');
const navBehavior = require('../../utils/nav-behavior');
const themeBehavior = require('../../utils/theme-behavior');
const shareBehavior = require('../../utils/share-behavior');
const { STATUS_SLOT } = require('../../utils/canon-status-color.generated'); // status→s-tag 语义档（canon 单一事实源）
import type { ActionContract } from '@app/common';

const app = getApp();

/** team.list 出网行（真相源 = @app/common 契约，禁在此重抄字段清单） */
type TeamRow = ActionContract['team.list']['out']['teams'][number];
type TeamListOut = ActionContract['team.list']['out'];

/** 展示行 = 服务端行 + 本页派生（角色文案／状态文案／当前团队标记） */
type TeamCell = {
  key: string;
  id: number;
  name: string;
  status: string;
  myRole: string;
  roleText: string;
  statusText: string;
  statusTag: string;
  actionText: string;
  isCurrent: boolean;
};

/** 团队状态出网枚举 → 中文；未知值原样出，禁把没见过的状态洗成「正常」 */
const STATUS_TEXT: Record<string, string> = { active: '正常', inactive: '已停用', deleted: '已删除' };
/** 状态标签色档（s-tag status）＝canon 单源，未知状态由 s-tag 自身落 default 中性档 */
const STATUS_TAG: Record<string, string> = STATUS_SLOT.team_status || {};
/** 成员角色出网枚举 → 中文（术语口径：老板／店长／店员） */
const ROLE_TEXT: Record<string, string> = { owner: '老板', manager: '店长', staff: '店员' };

/** id 归一比较：服务端出网为 number、路由 query 为字符串，同一枚 id 两种形态 */
function sameId(a: string | number | null | undefined, b: string | number | null | undefined): boolean {
  if (a === null || a === undefined || a === '') return false;
  if (b === null || b === undefined || b === '') return false;
  return String(a) === String(b);
}

/** 角色文案：仅查看授权（is_view）在原角色后追加可见性说明，禁把「看得见但改不了」写成角色名 */
function roleTextOf(row: TeamRow): string {
  const base = ROLE_TEXT[row.my_role || ''] || row.my_role || '成员';
  return row.is_view === true ? base + ' · 仅查看' : base;
}

function decorate(row: TeamRow, currentId: string | number): TeamCell {
  const isCurrent = sameId(row.id, currentId);
  return {
    key: String(row.id),
    id: Number(row.id),
    name: row.name,
    status: row.status,
    myRole: row.my_role || '',
    roleText: roleTextOf(row),
    statusText: STATUS_TEXT[row.status] || row.status,
    statusTag: STATUS_TAG[row.status] || 'default',
    actionText: isCurrent ? '当前团队' : '设为当前',
    isCurrent,
  };
}

/** 当前团队名（未选队出占位文案，禁留空串让头部塌成一行空白） */
function currentLabelOf(currentId: string | number, rows: TeamRow[]): string {
  const hit = rows.find((r: TeamRow) => sameId(r.id, currentId));
  return hit ? hit.name : '未选择团队';
}

Component({
  behaviors: [shareBehavior, navBehavior, themeBehavior],
  data: {
    loading: true,
    rows: [] as TeamCell[],
    currentLabel: '未选择团队',
  },
  methods: {
    onLoad() {
      this.load();
    },

    onPullDownRefresh() {
      this.load();
      wx.stopPullDownRefresh();
    },

    /** 每次进页无条件重拉（与工作台同口径：无手写新鲜度窗口，状态变更即时可见） */
    load() {
      this.setData({ loading: true });
      callOrToast('team.list', {}, '团队列表读取失败')
        .then((res: TeamListOut) => {
          const teams: TeamRow[] = (res && res.teams) || [];
          // 全局可见团队同步刷新（选队组件与工作台都读 globalData.teams，口径同 app.ts：只留 active）
          app.globalData.teams = teams.filter((t: TeamRow) => t.status === 'active');
          const currentId = app.getTeamId() || '';
          this.setData({
            rows: teams.map((t: TeamRow) => decorate(t, currentId)),
            currentLabel: currentLabelOf(currentId, teams),
            loading: false,
          });
        })
        .catch(() => {
          // 失败提示已由 callOrToast 统一给出，这里只收 loading
          this.setData({ loading: false });
        });
    },

    /** 点一行 = 设为当前团队；已是当前则只给反馈，禁重复写全局态 */
    onTeamTap(e: WechatMiniprogram.BaseEvent) {
      const id = Number((e.currentTarget as { dataset?: { id?: string } }).dataset?.id || 0);
      if (!id) return;
      const cell = this.data.rows.find((r) => r.id === id);
      if (!cell) return;
      if (cell.isCurrent) {
        showToast({ title: '已是当前团队', icon: 'none' });
        return;
      }
      app.setTeam({ id: cell.id, name: cell.name, status: cell.status, my_role: cell.myRole });
      this.setData({
        rows: this.data.rows.map((r) => ({
          ...r,
          isCurrent: sameId(r.id, cell.id),
          actionText: sameId(r.id, cell.id) ? '当前团队' : '设为当前',
        })),
        currentLabel: cell.name,
      });
      showToast({ title: '已设为当前团队', icon: 'success' });
    },
  },
});
