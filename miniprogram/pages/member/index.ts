// 成员列表：数据源 member.list 单店腿（须带 team_id，服务端 requireTeamAccess 校验可见性）。
// 邀请面数据源＝invitations 表（invitation.list / create / revoke 三条 action，均要求 member.manage）。
// 端上只渲染服务端返回的码值，禁自造口令、禁写「暂无邀请码」之类占位假数据。
// 无邀请管理权（店员／店长）时整块不渲染：403 静默收口，不出错误提示、不留空壳。
// 待加入邀请列表默认收起：码值不在首屏落图，点「查看待加入邀请」再展开（复制入口只随行出现）。
const { call, callOrToast } = require('../../utils/request');
const { copyText } = require('../../utils/clipboard');
const { showToast } = require('../../utils/toast');
const navBehavior = require('../../utils/nav-behavior');
const themeBehavior = require('../../utils/theme-behavior');
const shareBehavior = require('../../utils/share-behavior');
const { STATUS_SLOT } = require('../../utils/canon-status-color.generated'); // status→s-tag 语义档（canon 单一事实源）
import type { ActionContract } from '@app/common';

const app = getApp();

/** member.list 出网行（真相源 = @app/common 契约，禁在此重抄字段清单） */
type MemberRow = ActionContract['member.list']['out']['members'][number];
type MemberListOut = ActionContract['member.list']['out'];
/** invitation.list 出网行 */
type InvitationRow = ActionContract['invitation.list']['out']['invitations'][number];
type InvitationListOut = ActionContract['invitation.list']['out'];

/** 展示行 = 服务端行 + 本页派生（姓名／角色文案／状态文案） */
type MemberCell = {
  key: string;
  name: string;
  initial: string;
  avatarUrl: string;
  roleText: string;
  statusText: string;
  statusTag: string;
};

/** 邀请行 = 服务端 invitation 行 + 本页派生（角色文案／过期提示） */
type InviteCell = {
  key: string;
  code: string;
  roleText: string;
  hint: string;
  expiryText: string;
};

/** 成员角色出网枚举 → 中文（术语口径：老板／店长／店员） */
const ROLE_TEXT: Record<string, string> = { owner: '老板', manager: '店长', staff: '店员' };
/** 成员状态出网枚举 → 中文；未知值原样出，禁把没见过的状态洗成「在职」 */
const STATUS_TEXT: Record<string, string> = { active: '在职', pending: '待加入', left: '已离职' };
/** 状态标签色档（s-tag status）＝canon 单源，未知状态由 s-tag 自身落 default 中性档 */
const STATUS_TAG: Record<string, string> = STATUS_SLOT.member_status || {};

/** 可发放的邀请角色（服务端 INVITABLE_ROLES 同域：老板身份不可经邀请分发） */
const INVITE_ROLE_OPTIONS = [
  { label: '店员', value: 'staff' },
  { label: '店长', value: 'manager' },
] as const;
const DEFAULT_INVITE_ROLE = INVITE_ROLE_OPTIONS[0];

/** 文本归一：路由 query 是字符串、服务端主键是数字，两者都要能吃；空值统一落空串 */
function toText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw).trim();
}

/** 姓名口径：本人设置优先，未设置回落微信昵称（服务端已给占位「微信用户」／「待加入」） */
function nameOf(row: MemberRow): string {
  return row.display_name || row.nickname || '未命名';
}

function decorate(row: MemberRow): MemberCell {
  const name = nameOf(row);
  return {
    key: String(row.id),
    name,
    initial: name.charAt(0),
    avatarUrl: row.avatar_url || '',
    roleText: ROLE_TEXT[row.role] || row.role || '成员',
    statusText: STATUS_TEXT[row.status] || row.status,
    statusTag: STATUS_TAG[row.status] || 'default',
  };
}

/** 有效期提示：'YYYY-MM-DD HH:mm[:ss]' → ' · 有效期至 MM-DD HH:mm'；缺值或不可解析回空串（不留占位） */
function expiryTextOf(at: string | null | undefined): string {
  const m = String(at || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? ` · 有效期至 ${m[2]}-${m[3]} ${m[4]}:${m[5]}` : '';
}

function decorateInvite(row: InvitationRow): InviteCell {
  return {
    key: String(row.id),
    code: row.code,
    roleText: ROLE_TEXT[row.role] || row.role || '成员',
    hint: '点击复制',
    expiryText: expiryTextOf(row.expires_at),
  };
}

Component({
  behaviors: [shareBehavior, navBehavior, themeBehavior],
  data: {
    teamId: '',
    loading: true,
    rows: [] as MemberCell[],
    groupTitle: '团队成员',
    // 邀请面：canManage 由 invitation.list 的 403 判定（member.manage 仅老板持有）
    canManage: false,
    invites: [] as InviteCell[],
    invitesVisible: false,
    inviteRole: 'staff',
    inviteRoleLabel: '店员',
    roleOptions: INVITE_ROLE_OPTIONS,
    roleIndex: 0,
    showRolePicker: false,
    inviteLoading: false,
  },
  methods: {
    onLoad(query: Record<string, string | undefined>) {
      const fromQuery = toText(query && query.team_id);
      const teamId = fromQuery || toText(app.getTeamId());
      if (!teamId) {
        // 无队可查：提示后退回来源页，禁在页内发一次必被服务端 400 的请求
        showToast({ title: '请先选择团队', icon: 'none' });
        this.setData({ loading: false });
        wx.navigateBack({ fail: () => {} });
        return;
      }
      this.setData({ teamId });
      this.load();
    },

    onPullDownRefresh() {
      // 无队可查（进页即退回）时不发请求，只收尾下拉态
      if (this.data.teamId) this.load();
      wx.stopPullDownRefresh();
    },

    load() {
      this.setData({ loading: true });
      callOrToast('member.list', { team_id: this.data.teamId }, '成员读取失败')
        .then((res: MemberListOut) => {
          const rows = ((res && res.members) || []).map((m: MemberRow) => decorate(m));
          this.setData({
            rows,
            groupTitle: `团队成员（${rows.length}）`,
            loading: false,
          });
          this.loadInvites();
        })
        .catch(() => {
          // 失败提示已由 callOrToast 统一给出，这里只收 loading
          this.setData({ loading: false });
        });
    },

    /** 邀请列表：无权限（403）即整块下线，静默收口，禁报错打扰普通成员 */
    loadInvites() {
      return call('invitation.list', { team_id: this.data.teamId })
        .then((res: InvitationListOut) => {
          const invites = ((res && res.invitations) || []).map((r: InvitationRow) => decorateInvite(r));
          this.setData({ canManage: true, invites });
        })
        .catch(() => {
          this.setData({ canManage: false, invites: [] });
        });
    },

    /** 待加入邀请列表展开／收起（默认收起，码值不在首屏落图） */
    onToggleInvites() {
      this.setData({ invitesVisible: !this.data.invitesVisible });
    },

    openRolePicker() {
      this.setData({ showRolePicker: true });
    },

    closeRolePicker() {
      this.setData({ showRolePicker: false });
    },

    onRolePickerConfirm(e: { detail?: { value?: number[] } }) {
      const idx = ((e && e.detail && e.detail.value) || [0])[0] || 0;
      const opt = INVITE_ROLE_OPTIONS[idx] || DEFAULT_INVITE_ROLE;
      this.setData({
        roleIndex: idx,
        inviteRole: opt.value,
        inviteRoleLabel: opt.label,
        showRolePicker: false,
      });
    },

    onCreateInvite() {
      if (this.data.inviteLoading) return;
      this.setData({ inviteLoading: true });
      callOrToast(
        'invitation.create',
        { team_id: this.data.teamId, role: this.data.inviteRole as 'manager' | 'staff' },
        '邀请码生成失败'
      )
        .then(() => {
          this.setData({ inviteLoading: false, invitesVisible: true });
          showToast({ title: '邀请码已生成', icon: 'success' });
          return this.loadInvites();
        })
        .catch(() => {
          this.setData({ inviteLoading: false });
        });
    },

    onCopyInvite(e: { currentTarget?: { dataset?: { code?: string } } }) {
      const code = toText(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.code);
      if (!code) return;
      copyText(code, '邀请码已复制');
    },

    onRevokeInvite(e: { currentTarget?: { dataset?: { id?: string } } }) {
      const raw = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
      const invitationId = Number(toText(raw));
      if (!invitationId) return;
      callOrToast(
        'invitation.revoke',
        { team_id: this.data.teamId, invitation_id: invitationId },
        '撤销失败'
      )
        .then(() => {
          showToast({ title: '已撤销', icon: 'success' });
          return this.loadInvites();
        })
        .catch(() => {});
    },
  },
});
