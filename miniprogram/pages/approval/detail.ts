// pages/approval/detail.ts — 统一审批详情页（聚合 leave/expense/swap 三域）
// 参数：kind（leave/expense/swap）+ id（业务单据 id）+ team_id
// 后端统一入口：approval.detail + approval.approve/reject/rollback/cancel/withdraw/resubmit/commentAdd/commentList + approval.remind/transfer

const { showToast } = require('../../utils/toast');
const { call } = require('../../utils/request');
const themeBehavior = require('../../utils/theme-behavior');
const navBehavior = require('../../utils/nav-behavior');
const previewBehavior = require('../../utils/preview-behavior');
const shareBehavior = require('../../utils/share-behavior');
const share = require('../../utils/share');
const { errMsg } = require('../../utils/error-msg');
const { taskStatusText } = require('../../utils/approval-labels'); // 审批节点状态文案单源
const { isUploadRef } = require('../../config'); // 附件引用形态判据（单源 @app/common，经 config 出口）
import type { ActionContract, ApprovalTimelineEntryDTO, LeaveBalanceRowDTO } from '@app/common';

// 审批任务行单源 = 契约派生（ActionContract['approval.detail']['out']），禁手抄 DTO 字段。
type ApprovalTaskRow = ActionContract['approval.detail']['out']['tasks'][number];
// s-steps 进度行投影：契约任务行 + 本页 title/description/statusText 装饰键
type ApprovalTaskView = ApprovalTaskRow & { title: string; description: string; statusText: string };
// timeline 行＝契约派生；`created_at` 契约未声明（旧回包兜底键）→ 局部交叉声明，取值表达式原样保留。
type TimelineRow = ApprovalTimelineEntryDTO & { created_at?: string | null };

const app = getApp();

// timeline 事件类型 → 中文（落型 Record<string,string>＝允许按行 type 动态取键，值面零改动）
const TL_TYPE_MAP: Record<string, string> = {
  submit: '提交', create: '创建',
  approve: '通过', reject: '驳回', rollback: '退回',
  cancel: '撤回', withdraw: '撤销',
  resubmit: '重新提交', remind: '催办',
  transfer: '转交',
  comment: '评论',
};

Component({
  behaviors: [shareBehavior, themeBehavior, navBehavior, previewBehavior],

  data: {
    kind: '', id: '', teamId: '',
    loading: true, error: '',
    header: null,
    tasks: [] as ApprovalTaskView[],
    timeline: [],
    comments: [],
    formContent: null,
    // 审批附加表单字段 key → 展示标签：v1 预置表单仅 remark（03_ApprovalFormSeeder），
    // 老板后台自定义表单的字段暂以原始 key 展示（服务端 labels 富化属受控层，另议）
    formLabels: { remark: '备注' } as Record<string, string>,
    extra: null,
    actions: null,
    currentTask: null as ApprovalTaskRow | null,
    currentStep: 0, // s-steps 当前节点序号（1 基；0 = 无「待我审批」节点）
    // 键＝actionKey（approve/reject/…），读写两侧都按字符串键索引，故取开放映射而非固定七键
    _submitBusy: { approve: false, reject: false, rollback: false, cancel: false, remind: false, withdraw: false, resubmit: false } as Record<string, boolean>,
    // _cf = 通用确认弹窗（action 状态机：reject=驳回必填原因 / cancel=撤回原因选填）
    // action 决定 _cfOk 分派（approval.reject / approval.cancel），confirmText 等随打开场景传入
    _cf: { visible: false, action: 'reject', showCancel: true, showInput: true, inputPlaceholder: '', inputValue: '', title: '', content: '', confirmText: '确定', cancelText: '取消' },
  },

  methods: {
    // 分享：审批单直达当前详情（kind/id/team_id 必填，缺失回退默认卡片）
    onShareAppMessage() {
      const { kind, id, teamId } = this.data;
      if (!kind || !id || !teamId) return share.defaultShare();
      const label = '审批单'; // 单据种类文案由 approval.detail 的 header 下发，分享标题走通用兜底
      return {
        title: share.shareTitle(label),
        path: `/pages/approval/detail?kind=${kind}&id=${id}&team_id=${teamId}`,
      };
    },

    onLoad(options: Record<string, string | undefined>) {
      const kind = options.kind || '';
      const id = options.id || '';
      const teamId = options.team_id || '';
      if (!kind || !id || !teamId) {
        this.setData({ loading: false, error: '参数缺失：kind / id / team_id 必填' });
        return;
      }
      this.setData({ kind, id, teamId });
      this.load();
    },

    async load() {
      const { kind, id, teamId } = this.data;
      try {
// call() 自动解包 code=0 时的 data，r 直接是后端 data 字段值（远端+本地同源修复）
        const d = await call('approval.detail', { kind, id: Number(id), team_id: Number(teamId) });
        if (!d) throw new Error('空响应');

        const timeline = (d.timeline || []).map((e: TimelineRow) => ({
          ...e,
          _typeText: TL_TYPE_MAP[e.type] || e.type || '',
          at: (e.at || e.created_at || '').slice(0, 16).replace('T', ' '),
        }));

        // 全项目 userId 惯例为 app.globalData.user.id（原 globalData.userId 无处设置 → currentTask 恒 null → 操作按钮全禁用）
        const myId = (app.globalData.user && app.globalData.user.id) || '';
        const rawTasks: ApprovalTaskRow[] = d.tasks || [];
        // 当前待我审批节点下标（WXML 无 indexOf：s-steps 的 current 在数据侧算好，-1 → 0 表无进行中节点）
        const curIdx = rawTasks.findIndex(t => t.status === 'pending' && String(t.approver_id) === String(myId));
        const currentTask = curIdx >= 0 ? rawTasks[curIdx] : null;

        // 审批进度映射：s-steps 需要 title/description/statusText，后端任务只有 node_name/approver_name
        // 状态文案单源 = utils/approval-labels（本页曾用本地表）
        const tasks = rawTasks.map((t) => ({
          ...t,
          title: t.node_name || '审批节点',
          description: t.approver_name ? `${t.approver_name} · ${taskStatusText(t.status)}` : taskStatusText(t.status),
          statusText: taskStatusText(t.status),
        }));

        const extra = d.extra || null;
        if (extra && Array.isArray(extra.attachments)) {
          const raw = extra.attachments.filter(Boolean);
          // 不可渲染的引用＝提交时上传没成功、库里存的是设备本地临时路径（wxfile:// 一类）。
          // 组件侧已跳过渲染（不留空白格），此处补一句员工看得懂的说明，禁让它静默变成「附件凭空消失」。
          extra.attachmentUnusable = raw.filter((u: unknown) => !isUploadRef(String(u))).length;
          extra.attachments = raw;
        }
        if (extra && Array.isArray(extra.balance)) {
          extra.balance = extra.balance.map((b: LeaveBalanceRowDTO) => ({
            ...b,
            _grantText: b.grant_amount === null ? '-' : `${b.grant_amount ?? 0} 天`,
            _remainText: b.remain === null ? '-' : `${b.remain ?? 0} 天`,
          }));
        }

        this.setData({
          loading: false,
          header: { ...d.header },
          tasks: tasks,
          timeline,
          formContent: d.formContent || null,
          extra,
          actions: d.actions || null,
          currentTask: currentTask || null,
          currentStep: curIdx >= 0 ? curIdx + 1 : 0,
        });

        this.loadComments();
        // 关注订阅条：审批单的 entity_type 就是 kind（leave / expense / swap），与后端取值域同名
      } catch (err) {
        console.error('[approval/detail] load failed:', err);
        this.setData({ loading: false, error: errMsg(err, '加载失败') });
      }
    },

    // ── 评论（统一 approval.commentList / approval.commentAdd） ──

    async loadComments() {
      const { kind, id, teamId } = this.data;
      try {
// call() 自动解包，code=0 时直接 resolve data；失败自动 reject
        const d = await call('approval.commentList', { business_type: kind, business_id: Number(id), team_id: Number(teamId) });
        this.setData({ comments: (d && (d.comments || d)) || [] });
      } catch (e) { /* 评论加载失败不阻断 */ }
    },

    async addComment(e: WechatMiniprogram.CustomEvent<{ content?: string; images?: string[] }>) {
      const content = (e.detail.content || '').trim();
      const images = e.detail.images || [];
      // 图片可单独成条：无文字时仍允许提交，但两者不能同时为空
      if (!content && !images.length) return;
      const { kind, id, teamId } = this.data;
      try {
        await call('approval.commentAdd', { business_type: kind, business_id: Number(id), team_id: Number(teamId), content, images });
        this.loadComments();
        const list = this.selectComponent && this.selectComponent('#commentList');
        if (list && list.clear) list.clear();
      } catch (e) { /* toast in request util */ }
    },

    // ── 审批操作（统一 approval.* API） ──

    async _doOp(actionKey: string, apiName: string, params: Record<string, unknown> = {}) {
      const { kind, id, teamId, currentTask, _submitBusy } = this.data;
      const busyKey = actionKey;
      if (_submitBusy[busyKey]) return;
      this.setData({ [`_submitBusy.${busyKey}`]: true });
      try {
        // 统一参数：business_type + business_id + team_id
        // 审批类操作需额外 approval_id（当前节点 id）
        const base: { business_type: string; business_id: number; team_id: number; approval_id?: number } = { business_type: kind, business_id: Number(id), team_id: Number(teamId) };
        if (apiName !== 'approval.commentAdd' && apiName !== 'approval.commentList') {
          if (currentTask?.id) base.approval_id = currentTask.id;
        }
// call() 自动解包 + 错误码 reject；成功到达这里即 code=0（远端+本地同源修复）
        await call(apiName, { ...base, ...params });
        showToast({ title: '操作成功', icon: 'success' });
        // 通过（approve）成功后自动推进「待我审批」下一单；其余动作原地重载本详情。
        setTimeout(() => {
          if (actionKey === 'approve') this._advanceAfterApprove();
          else this.load();
        }, 800);
      } catch (err) {
        showToast({ title: errMsg(err, '操作失败'), icon: 'none' });
      } finally {
        this.setData({ [`_submitBusy.${busyKey}`]: false });
      }
    },

    approve() { this._doOp('approve', 'approval.approve'); },
    rollback() { this._doOp('rollback', 'approval.rollback'); },
    cancelApply() { this.setData({ '_cf.visible': true, '_cf.action': 'cancel', '_cf.title': '撤回', '_cf.content': '确认撤回该审批单？', '_cf.showInput': true, '_cf.inputPlaceholder': '撤回原因（选填）', '_cf.inputValue': '', '_cf.confirmText': '确认撤回' }); },
    remindApply() { this._doOp('remind', 'approval.remind'); },
    withdrawApply() { this._doOp('withdraw', 'approval.withdraw'); },
    resubmit() { this._doOp('resubmit', 'approval.resubmit'); },

    // 审批通过后的自动推进（老板）：重查「待我审批」全队列（scope=todo,status=pending，
    // 不带 team_id＝跨全部可见店，按后端列表顺序），取队首作下一单。
    //   有下一单 → wx.redirectTo 替换当前详情页（栈恒为「列表→详情」不膨胀，连审多单也不堆层，返回键仍回列表）；
    //   队列已空 → navToTab 回审批列表 tab（switchTab 唯一出口，保列表实例与筛选态）。
    // 不做同单排除：多节点会签且本人是后一节点审批人时，该单仍合法留在队列＝真·下一单，
    // 重查失败兜底原地 load()：把人停在当前单，而非困在一次失败的跳转里。
    _advanceAfterApprove() {
      const { teamId } = this.data;
      call('approval.center', { scope: 'todo', status: 'pending' })
        .then((r: { items?: Array<{ kind: string; id: number | string; team_id?: number | string }> }) => {
          const next = r && r.items && r.items[0];
          if (next) {
            const sid = next.team_id || teamId;
            wx.redirectTo({ url: `/pages/approval/detail?team_id=${sid}&kind=${next.kind}&id=${next.id}` });
            return;
          }
          this.navToTab('/pages/approval/index');
        })
        .catch(() => { this.load(); });
    },

    // ── 驳回弹窗（通用 s-dialog） ──

    reject() {
      this.setData({ '_cf.visible': true, '_cf.action': 'reject', '_cf.title': '驳回', '_cf.content': '请填写驳回原因', '_cf.showInput': true, '_cf.inputPlaceholder': '驳回原因（必填）', '_cf.inputValue': '', '_cf.confirmText': '确认驳回' });
    },
    _cfInput(e: WechatMiniprogram.CustomEvent<{ value: string }>) { this.setData({ '_cf.inputValue': e.detail.value }); },
    _cfCancel() { this.setData({ '_cf.visible': false }); },

    _cfOk() {
      const { _cf } = this.data;
      const reason = (_cf.inputValue || '').trim();
      // 必填校验按场景生效：驳回原因必填；撤回原因选填
      if (_cf.action === 'reject' && !reason) { showToast({ title: '请填写驳回原因', icon: 'none' }); return; }
      this.setData({ '_cf.visible': false });
      // 按 action 状态机分派：cancel=撤回走 approval.cancel，其余按驳回 approval.reject
      // approve/reject/cancel 统一传 comment 字段，各域 controller 自行识别
      if (_cf.action === 'cancel') this._doOp('cancel', 'approval.cancel', { reason });
      else this._doOp('reject', 'approval.reject', { comment: reason });
    },
  },
});
