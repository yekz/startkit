// 加入店铺（接受店铺邀请）：被邀请人输入 6 位数字口令 → invitation.accept → 进入该店工作台。
// 入口两条：① 扫码/分享直达本页（query.code 预填，可直接提交）；② 登录页未授权卡「凭口令加入」。
// 失败提示单一事实源＝callOrToast（服务端 message 原样上屏），本页禁再补一套错误文案。
const { call, callOrToast } = require('../../utils/request');
const { showToast } = require('../../utils/toast');
const navBehavior = require('../../utils/nav-behavior');
const themeBehavior = require('../../utils/theme-behavior');
import type { ActionContract } from '@app/common';

const app = getApp();

type AcceptOut = ActionContract['invitation.accept']['out'];
type MeOut = ActionContract['auth.me']['out'];

/** 口令只收数字：输入法/粘贴可能带空格或全角，统一剥掉后再截断到 6 位。 */
function digits(raw: unknown): string {
  return String(raw === null || raw === undefined ? '' : raw).replace(/\D/g, '').slice(0, 6);
}

Component({
  behaviors: [navBehavior, themeBehavior],
  data: {
    code: '',
    submitting: false,
  },
  methods: {
    onLoad(query: Record<string, string | undefined>) {
      const prefill = digits(query && query.code);
      if (prefill) this.setData({ code: prefill });
      // 登录态未就绪：与工作台／我的同款 app.waitLogin() 收口；仍未登录则回登录页（微信登录由登录页负责）。
      app.waitLogin().then(() => {
        if (!app.isLoggedIn()) {
          showToast({ title: '请先登录后再加入店铺', icon: 'none' });
          this.navTo('/pages/login/login');
        }
      });
    },

    /** 口令输入：只留数字、最多 6 位（粘贴整段也只取前 6 位）。 */
    onCodeInput(e: WechatMiniprogram.Input) {
      this.setData({ code: digits(e && e.detail && e.detail.value) });
    },

    onSubmit() {
      if (this.data.submitting) return;
      const code = digits(this.data.code);
      if (code.length !== 6) {
        showToast({ title: '请输入 6 位数字口令', icon: 'none' });
        return;
      }
      this.setData({ submitting: true });
      callOrToast('invitation.accept', { code }, '加入失败，请重试')
        .then((res: AcceptOut) => {
          this.setData({ submitting: false });
          showToast({ title: res && res.already_member ? '你已在该店' : '已加入店铺', icon: 'success' });
          return this.enterTeam(res && res.team_id).then(() => {
            this.navToTab('/pages/workbench/workbench');
          });
        })
        .catch(() => {
          // 失败文案已由 callOrToast 按服务端 message 上屏，这里只复位提交态。
          this.setData({ submitting: false });
        });
    },

    /** 加入后把全局选队态切到该店：auth.me 是同款全局刷新源（工作台 onShow 读 globalData.teams）。 */
    enterTeam(teamId: number) {
      return call('auth.me', {})
        .then((me: MeOut) => {
          const teams = ((me && me.teams) || []).filter((t) => t.status === 'active');
          app.globalData.teams = teams;
          app.globalData.primaryTeamId = (me && me.primary_team_id) || app.globalData.primaryTeamId;
          const hit = teams.find((t) => String(t.id) === String(teamId));
          if (hit) app.setTeam({ id: hit.id, name: hit.name, status: hit.status, my_role: hit.my_role });
          else app.globalData.teamId = String(teamId);
        })
        .catch(() => {
          // 刷新失败不阻断入队：先以新店 id 落选队态，工作台下次启动自然对齐。
          app.globalData.teamId = String(teamId);
        });
    },
  },
});
