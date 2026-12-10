// 任务详情：信息 + 完成/重启 + 负责人/关注人 + 会签进度 + 评论 + 删除 + 逾期状态
//   form-mount-panel（slot=task_complete）承载。
// 完成表单不再常驻卡，改「点底栏完成任务→开 s-sheet 弹层」二段流；
//   判据由 load() 内 _probeCompleteFormMount 现查 resolveForRef 拿。
//   有挂载 ⇒ 弹层填表 → task.submit；无挂载 ⇒ 底栏按钮走 $confirm + task.complete（原分支保留）。
const { showToast } = require('../../utils/toast');
const { call, callOrToast } = require('../../utils/request');
const config = require('../../config');
const { DESC } = require('../../utils/canon-enums.generated'); // 枚举中文（canon 单一事实源，禁止手改）
// 任务主卡重设计：优先级档位与列表页共用同一口径（utils/format.priInfo）
const { priInfo } = require('../../utils/format');
const { humanizeTime } = require('../../utils/time'); // 人性化时间（状态带/交接复合串）
const themeBehavior = require('../../utils/theme-behavior');
const app = getApp();
const confirmBehavior = require('../../utils/confirm-behavior');
const submitGuard = require('../../utils/submit-guard');
const previewBehavior = require('../../utils/preview-behavior');
const navBehavior = require('../../utils/nav-behavior');
const shareBehavior = require('../../utils/share-behavior');
const share = require('../../utils/share');
import type { ActionContract } from '@app/common';

/** task.detail 出网交接单行（形状单源 = 契约 out，禁手抄字段） */
type TaskDetailOut = ActionContract['task.detail']['out'];
type HandoverRow = TaskDetailOut['handovers'][number];
/** 评论行 = 契约 CommentDTO；created_by 为服务端多带的列、契约未收录 ⇒ 交叉就地收窄读取，契约侧不造真相 */
type CommentRow = TaskDetailOut['comments'][number] & { created_by?: number | string | null };
/** member.list 行（姓名映射缓存 _memberList 的行型） */
type MemberRow = ActionContract['member.list']['out']['members'][number];
/** task.submit / task.complete / task.comment.add 回包（读状态位用，形状单源＝契约 out） */
type TaskSubmitOut = ActionContract['task.submit']['out'];
type TaskCompleteOut = ActionContract['task.complete']['out'];
/** 全局 teams 行（app.ts globalData.teams，含 my_role）：核验人身份判定读它 */
type GlobalTeamRow = ActionContract['auth.me']['out']['teams'][number];
type TaskCommentAddOut = ActionContract['task.comment.add']['out'];
/** 任务实例行（契约 out.instance）× 本页装饰键：_creator_name 端上会以「姓名或 id 原值」回填，宽于契约声明 */
type InstanceView = Omit<TaskDetailOut['instance'], '_creator_name'> & {
  _creator_name?: string | number;
  _createdPrefix?: string;
};
/** 交接卡视图：契约行 + 本页渲染装饰键（_key/_title/userName/timeText 在数据侧算好，wxml 消费） */
type HandoverView = HandoverRow & { _key: string; _title: string; userName: string; timeText: string };
/** task.detail 出网待办卡面行（异常卡／日报结论卡，形状单源＝契约 out） */
type CardRow = TaskDetailOut['cards'][number];
/** 卡面视图：契约行 + 渲染装饰键。文案全由服务端预格式化下发（禁端上拼业务口径），
 *  端上只补键位与「空位不占行」判据：异常条目零跳转（连 link 键都不出），仅报告整卡可点。 */
type CardView = CardRow & {
  _key: string;
  tapable: boolean;
  items: Array<CardRow['items'][number] & { _key: string; subText: string; goods: Array<CardRow['items'][number]['goods'][number] & { _key: string; thumb: string; codeText: string }> }>;
};
/** 评论视图：契约行 + s-comment-list 消费的 authorName（memberName 查不到真人时回显 id 原值） */
type CommentView = CommentRow & { authorName: string | number };
/** 负责人 chip 视图（applyInstanceState 数据侧派生，wxml 消费） */
type AssigneeChipView = { userId: string | number; name: string | number; done: boolean };
/** panel.getPayload() 回传项（[{ slot, content }]，本文件只取 task_complete 项的 content） */
type PanelPayloadItem = { slot?: string; content?: unknown };

/** 实例私有暂存（不进 `data`，避免响应式污染）：分享/请求参数直存的实例 id、
 *  姓名映射缓存、提交进度定时器。收型姿势＝方法内 `this as typeof this & Scratch`
 *  （交叠加宽＝零 `any`、零全局基座污染） */
type Scratch = {
  instanceId: string;
  memberList: MemberRow[];
  _submitHintTimers: ReturnType<typeof setTimeout>[] | null;
};

// （枚举保留项处理）：取 canon task_instance_status DESC（页面视角文案）；
// completed 为历史死分支（后端状态机不写）；submitted 文案差异（页面'待人工核验' vs canon'待核验'）向 canon 看齐
const STATUS_TEXT = DESC.task_instance_status || {};

/** 归一化 due_at（兼容 ISO 8601 与 "YYYY-MM-DD HH:mm"）→ 时间戳；解析失败返回 null。 */
function parseTime(str: string | null | undefined): number | null {
  if (!str) return null;
  const s = String(str).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) {
    return new Date(`${s.slice(0, 10)}T${s.slice(11, 16)}:00+08:00`).getTime();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

const DAY_MS = 86400000;
const HOUR_MS = 3600000;

/** 逾期时长文案（状态带左文案）：天 → 小时 → 兜底「已逾期」。 */
function overdueText(due: number | null): string {
  if (due == null) return '已逾期';
  const diff = Date.now() - due;
  if (diff >= DAY_MS) return `已逾期 ${Math.floor(diff / DAY_MS)} 天`;
  if (diff >= HOUR_MS) return `已逾期 ${Math.floor(diff / HOUR_MS)} 小时`;
  return '已逾期';
}

/** 完成性质文案（状态带左文案）：canon completion_nature + 与截止时间的天数差。
 *  nature 为 canon 枚举（early/normal/overdue），未标注时按「正常完成」兜底。 */
function completionText(inst: TaskDetailOut['instance'], due: number | null): string {
  const done = parseTime(inst.completed_at);
  const gap = (due != null && done != null)
    ? Math.max(0, Math.round(Math.abs(done - due) / DAY_MS))
    : 0;
  if (inst.completion_nature === 'early') return gap > 0 ? `提前 ${gap} 天完成` : '提前完成';
  if (inst.completion_nature === 'overdue') return gap > 0 ? `超时 ${gap} 天完成` : '超时完成';
  return '正常完成';
}

Component({
  behaviors: [shareBehavior, confirmBehavior, submitGuard, themeBehavior, previewBehavior, navBehavior],
  data: {
    teamId: '',
    myId: '',
    // 我的**席位 id**（members.id 域）：业务人员列（assignee_ids／creator_id／completed_by）
    // 的取值域是 members.id，而 `myId` 是 users.id 域——两者不同源，跨域比较恒假。
    // 席位 id 由 member.list 的本人行按 openid 命中（openid 是跨身份域唯一稳定锚）。
    mySeatId: '' as string | number,
    instance: null as InstanceView | null,
    comments: [] as CommentView[],
    sendingComment: false,
    loading: false,
    // 展示态（预计算，WXML 不支持函数调用）
    busy: false,
    isOverdue: false,
    isCompleted: false,
    meDone: false,
    isAssignee: false,
    canComplete: false,
    canRestart: false,
    canDelete: false,
    // 核验按钮：核验人（owner/manager）且任务停在 submitted（待核验）时展示。
    canVerify: false,
    modeText: '',
    // 任务主卡展示态（四段式重设计：标题行 → 状态带 → 协作区 → 溯源脚注）
    titleMain: '',        // 标题主名（剥离尾部括号内容）
    titleSuffix: '',      // 标题尾部括号内容（降级为次级小字，决策）
    priCls: '',           // 优先级色点档：h/m/l（.pri-{priCls}）
    priLabel: '',         // 优先级中文档位（紧急/高/中/低）
    statusKind: 'pending',// 状态带形态：overdue | mine | me | pending | done
    statusText: '',       // 状态带左文案
    statusMeta: '',       // 状态带右文案（时间锚点：截止/完成）
    assigneeChips: [] as AssigneeChipView[],    // 负责人 chip（与列表页同构：{name, done}）
    doneCount: 0,
    totalCount: 0,
    progressPct: 0,
    // （表单域自存，本页只读展示、不复制副本）。当日当班每人各填一份、全部挂在同一条会签任务下，
    // 按提交先后升序；非交接任务恒为空数组（整块不渲染）。
    // 交接人由 s-card 结构化副标题档渲染：姓名走 s-user、时刻随尾段文本。
    handovers: [] as HandoverView[],
    cards: [] as CardView[],
    // 表单挂载
    formValid: true, // 默认 true，无表单时不阻塞完成
    hasMountedForm: false, // task_complete slot 是否真有挂载：由 load() 里 _probeCompleteFormMount
                           // 预探 form_submission.resolveForRef 定；弹层 panel mounted 时二次校准。
                           // 底栏按钮 completeTask 按本位分流（false⇒直通 task.complete，true⇒开 s-sheet）。
    slotTitleMap: { task_complete: '任务完成确认' }, // WXML 不支持对象字面量，data 预定义
    viewFormCount: 0, // 完成态只读回显的提交份数（会签任务多份）
    memberNameMap: {} as Record<string, string>, // user_id → 姓名（完成情况提交人标题）
    // 完成任务弹层（老板 有挂载才走弹层，范式＝建单弹层三态收敛）
    completeSheetOpen: false,
    completeFormLoading: false, // 骨架闸：open 时置真，panel mounted/error 转假
    completeSubmitting: false,  // 提交中禁关弹层（$guardRun 键 _submitBusy 不进 Component 类型面，
    // 提交等待期分档进度文案（补 :28 c)：纯端上反馈，无 AI 核验路径恒空＝按钮走「完成任务」默认文案）
    submitHint: '',
  },
  methods: {
    // 分享：任务实例直达当前详情（实例缺失回退默认卡片）
    onShareAppMessage() {
      const self = this as typeof this & Scratch;
      if (!self.instanceId) return share.defaultShare();
      return {
        title: share.shareTitle('任务详情'),
        path: `/pages/task-detail/index?instance_id=${self.instanceId}&team_id=${this.data.teamId}`,
      };
    },

    onLoad(q: WechatMiniprogram.IAnyObject) {
      const self = this as typeof this & Scratch;
      self.instanceId = q.instance_id;
      this.setData({
        teamId: q.team_id || app.getTeamId(),
        myId: (app.globalData.user && app.globalData.user.id) || '',
      });
      this.load();
    },

    // 页面卸载清分档进度定时器，防泄漏到销毁实例上继续 setData
    onUnload() {
      const self = this as typeof this & Scratch;
      self._clearSubmitTimers();
    },

    // ========== 数据加载 ==========

    load() {
      const self = this as typeof this & Scratch;
      const teamId = this.data.teamId;
      if (!teamId) {
        showToast({ title: '请先选择店铺', icon: 'none' });
        return Promise.resolve();
      }
      this.setData({ loading: true, hasMountedForm: false, viewFormCount: 0, handovers: [], cards: [] });
      return Promise.all([
        callOrToast('task.detail', { team_id: teamId, instance_id: self.instanceId }, '加载失败'),
        call('member.list', { team_id: teamId }),
      ])
        .then(([detail, mem]: [
          ActionContract['task.detail']['out'] | null,
          ActionContract['member.list']['out'] | null,
        ]) => {
          this.setData({ loading: false });
          const instance = (detail && detail.instance) || null;
          self.memberList = ((mem && mem.members) || []);
          // 「我」的席位 id：按 openid 命中本人行（成员行的 user_id 即席位主键）。
          // ⚠️ 不能用 `myId`（users.id 域）——与 assignee_ids／creator_id 不同源，恒不相等。
          const myOpenid = String((app.globalData.user && app.globalData.user.openid) || '');
          const selfSeat = self.memberList.find((m) => myOpenid && String(m.openid || '') === myOpenid);
          this.setData({ mySeatId: selfSeat ? Number(selfSeat.user_id) : '' });
          // 提交人 ID → 姓名映射（完成情况只读回显标题用）
          const nameMap: Record<string, string> = {};
          for (const m of self.memberList) {
            nameMap[String(m.user_id)] = m.display_name || m.nickname || String(m.user_id);
          }
          this.setData({ memberNameMap: nameMap });
          // 非交接任务为空数组，整块不渲染。交接人姓名复用已构建的 nameMap
          // （键为字符串，避免 number/string 严格相等失配）。
          const hos: HandoverRow[] = ((detail && detail.handovers) || []);
          this.setData({
            handovers: hos
              .map((ho, i) => ({
                ...ho,
                _key: `h${i}`,
                _title: hos.length > 1 ? `交接内容 ${i + 1}/${hos.length}` : '交接内容',
                userName: nameMap[String(ho.user_id)] || String(ho.user_id || ''),
                // 交接时刻＝复合串内时间（方案）→ ts 侧 humanizeTime 预格式化，随结构化档尾段渲染
                timeText: humanizeTime(ho.created_at),
                // image 字段由后端带出原始相对路径，地址解析与缩略图派生收归 s-photo-grid
                items: (ho.items || []).map((it) => ({
                  ...it,
                  images: (it.images || []).filter(Boolean),
                })),
              }))
              .filter((ho) => ho.items.length > 0),
          });
          // 待办卡面（方案 /）：服务端按 business_type 实时现查下发，
          // 文案（含「超过 N 天」「欠 N 件」「余额」等口径）全在服务端预格式化，端上禁拼。
          // 异常三卡连 link 键都不出（条目零跳转）；报告卡带 link ⇒ 整卡可点（走 navTo＝铁律 3.4）。
          this.setData({
            cards: (((detail && detail.cards) || []) as CardRow[])
              .map((c, i) => ({
                ...c,
                _key: `c${i}`,
                tapable: !!c.link,
                items: (c.items || [])
                  .map((it, j) => ({
                    ...it,
                    _key: `c${i}-i${j}`,
                    subText: it.sub || '',
                    goods: (it.goods || []).map((g, k) => ({
                      ...g,
                      _key: `c${i}-i${j}-g${k}`,
                      // 行卡只吃标量位：图＝服务端首图（一枚货品一图，pendingGoods 只填一段），
                      // 地址必须过 resolveUploadUrl：服务端本位是 /uploads/** 相对路径
                      // （s-item-card 按 photo 原值渲染，不像 s-photo-grid 自带解析）。
                      thumb: config.resolveUploadUrl((g.images || [])[0] || ''),
                      codeText: g.code ? `货号 ${g.code}` : '',
                    })),
                  }))
                  // 空条目不占行（主行为空的卡面行不出行）
                  .filter((it) => it.main),
              }))
              .filter((c) => c.items.length > 0),
          });
          const comments = ((detail && detail.comments) || []).map((c) => ({
            ...c,
            // s-comment-list：组件用 authorName 字段（s-user 免查缓存直接显示）
            authorName: this.memberName((c as CommentRow).created_by || c.user_id),
          }));
          this.setData({ comments });
          if (!instance) {
            this.setData({ instance: null });
            return;
          }
          this.applyInstanceState(instance);
          // 表单挂载：编辑卡已挪进 s-sheet 弹层（老板），此处只处理
          // 「完成情况」只读回显卡；编辑态判据（底栏按钮是否开弹层）由 _probeCompleteFormMount 现查。
          this._resolveForms();
          this._probeCompleteFormMount();
        })
        .catch((e) => {
          // 失败已由 callOrToast 统一 toast（P1-④），此处仅清 loading
          this.setData({ loading: false });
        });
    },

    memberName(userId: string | number | null): string | number {
      // creator_id/user_id 为空＝不是真人（系统建单走 origin 判，见 applyInstanceState）。
      // 真人 id 查不到成员时回显 id 原值，禁静默变空串。
      if (!userId) return '未知';
      const self = this as typeof this & Scratch;
      const m = (self.memberList || []).find((x: MemberRow) => x.user_id === userId);
      return m ? (m.display_name || m.nickname || userId) : userId;
    },

    /** 核验人身份判定（owner/manager，= 服务端 task.manage 语义；与任务页 _applyAdminTabs 同款谓词）。
     *  〔#15 残骸清理〕原「模拟态按被模拟角色判」分支已摘：`member.impersonate` action
     *  随 #7＋#8 批下线，`globalData.impersonating` 全仓**零写入**（仅此处读取）⇒ 该分支永假。
     *  平台腿 `applyImpersonation` 仍保留（重开后台模拟登录时是现成通道），届时按当时的
     *  角色模型重述本判据，而不是留着这条走不到的分支。 */
    _isVerifier(): boolean {
      const g = app.globalData || {};
      // 〔A〕同上：三模板恢复后 manager 持 task.manage，
      // 核验人判据恢复为 owner || manager（与后端 task.manage 语义一致）。
      return (g.teams || []).some((s: GlobalTeamRow) => s.my_role === 'owner' || s.my_role === 'manager');
    },

    /** 依据实例计算展示态：主卡四段（标题拆分 / 状态带 / 协作进度 / 负责人 chips）+ 按钮可见性 + 逾期。 */
    applyInstanceState(inst: TaskDetailOut['instance']) {
      // myId 运行时可能是 number（globalData.user.id 落进 data，页内 data 型面记为 string）：
      // 以 as 落宽为端上真实读取形状，禁把 const 的 CFA 回窄成初始器字面型后误判与 number 无交集。
      // 「我」在业务人员列里的身份＝**我的席位 id**（members.id 域）；`myId` 是 users.id 域，
      // 拿它与 assignee_ids／creator_id／completed_by 比较恒不相等（跨域＝恒假）。
      const myId = (this.data.mySeatId || this.data.myId) as string | number;
      const assigneeIds: Array<string | number> = Array.isArray(inst.assignee_ids) ? inst.assignee_ids : [];
      // completed_by 契约＝数组；三元 else 臂是「旧数据回落标量」的防御分支，落型以 unknown 中转（不改运行时判据）
      const completedBy: Array<string | number> = Array.isArray(inst.completed_by)
        ? inst.completed_by
        : ((inst.completed_by ? [inst.completed_by] : []) as unknown as Array<string | number>);
      const isCompleted = typeof inst.completed === 'boolean'
        ? inst.completed
        : (!!inst.completed_at || inst.status === 'verified' || inst.status === 'completed');
      const due = parseTime(inst.due_at);
      const isOverdue = typeof inst.overdue === 'boolean'
        ? inst.overdue
        : (!isCompleted && due !== null && due < Date.now());
      const meDone = completedBy.indexOf(myId) >= 0;
      const isAssignee = assigneeIds.indexOf(myId) >= 0;
      const isCreator = !!inst.creator_id && inst.creator_id === myId;
      const mode = inst.mode;
      // 会签/或签是多人指派语义：单人任务不显示模式标签（口径同 pages/task/index 与工作台，
      // ）。完成弹窗/提交文案复用同一 modeText：单人即「没有他人在签」，
      // 落进「确认完成任务？」与「核验通过，已完成」正是应有语义。
      const modeText = assigneeIds.length === 1 ? '' : (mode === 1 ? '会签' : (mode === 2 ? '或签' : ''));

      // （task_instances.creator_id 有 FK→users.id，系统身份不落 id），一律显示「系统」；
      // manual 单缺创建人仍报「未知」——禁把缺失也美化成系统建的。
      const creatorName = inst.origin && inst.origin !== 'manual' ? '系统' : this.memberName(inst.creator_id);

      // —— ① 标题拆分（决策）——
      // 尾部括号内容（多为任务日期）降级为次级小字，主名保持主字号。
      // 正则贪婪取「最后一个」括号组：「开会（临时）（2026）」主名应为「开会（临时）」而非「开会」。
      // 整串本就是一个括号组时（主名解析为空）不拆，避免出现没有主名的卡片。
      const rawTitle = String(inst.name || '');
      const titleMatch = rawTitle.match(/^(.*)[（(]\s*([^）)]*?)\s*[）)]\s*$/);
      const titleMain = (titleMatch?.[1] ?? '').trim();
      const titleSuffix = (titleMatch?.[2] ?? '').trim();
      const hasTitleMain = !!titleMain;

      // —— ② 状态带形态（五态：done / me / overdue / mine / pending）——
      // 优先级依据「这条任务此刻对我意味着什么」：我已交卷时对我有意义的是「等其他负责人」，
      // 而非重复提示整体逾期（整体逾期仍由协作区未完成 chip 与截止锚点呈现）。
      let statusKind = 'pending';
      let statusText = '';
      let statusMeta = '';
      const dueAnchor = due === null ? '' : `${humanizeTime(inst.due_at)} 截止`;
      if (inst.status === 'closed') {
        // 关闭是业务终态（方案）：必须先于「逾期/完成」判定——
        // 关闭任务 completed_at 为空且 due_at 可能已过，落进下方分支会被叙述成「已逾期」，误导店员。
        statusKind = 'pending'; // 沿用中性弱化样式，不为单一状态新增 kind
        statusText = STATUS_TEXT.closed || '已关闭';
        statusMeta = '';
      } else if (isCompleted) {
        statusKind = 'done';
        statusText = completionText(inst, due);
        statusMeta = humanizeTime(inst.completed_at);
      } else if (meDone) {
        statusKind = 'me';
        statusText = '你已完成，等待其他负责人';
        statusMeta = dueAnchor;
      } else if (isOverdue) {
        statusKind = 'overdue';
        statusText = overdueText(due);
        statusMeta = dueAnchor;
      } else if (isAssignee) {
        statusKind = 'mine';
        statusText = '待你完成';
        // 一天以上给剩余天数（更容易做优先级判断），一天内给绝对时刻（更要紧）
        const daysLeft = due === null ? null : Math.ceil((due - Date.now()) / DAY_MS);
        statusMeta = (daysLeft !== null && daysLeft >= 1) ? `还剩 ${daysLeft} 天` : dueAnchor;
      } else {
        statusText = STATUS_TEXT[inst.status] || '待完成';
        statusMeta = dueAnchor;
      }

      // —— ③ 协作区：负责人 chip 与完成进度（与任务列表页同一套类，两端表达一致）——
      const assigneeChips = assigneeIds.map((id) => ({
        userId: id,
        name: this.memberName(id),
        done: completedBy.indexOf(id) >= 0,
      }));
      const totalCount = assigneeChips.length;
      const doneCount = assigneeChips.filter((c) => c.done).length;
      const progressPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
      const pri = priInfo(inst.priority);

      //   挂载了 task_complete 表单的模板由 completeTask 转走 task.submit（后端 completeInstance
      //   对「有挂载」的模板直接 400，入口唯一性由服务端保证）；无挂载则 task.complete 直通。
      // 核验历史逐条补 _kind（色彩/文案单源）：新记录读服务端 kind；旧记录无 kind 字段，
      // 按 status 回落——submitted＝AI 降级走人工（甲改前无 AI 字段任务不落 submitted，
      // 且旧代码落的是 AI 局部态，故历史里 submitted 必为人工核验），其余同名直映。
      const rawHistory: unknown[] = Array.isArray(inst.verify_history) ? inst.verify_history : []
      const verifyHistory = rawHistory.map((rec) => {
        const r = (rec || {}) as { kind?: unknown; status?: unknown }
        const s = r.status
        const kind = typeof r.kind === 'string'
          ? r.kind
          : s === 'verified' ? 'verified'
            : s === 'submitted' ? 'manual_review'
              : s === 'escalated' ? 'escalated'
                : 'rejected'
        return { ...(rec as object), _kind: kind }
      })
      this.setData({
        instance: {
          ...inst,
          verify_history: verifyHistory,
          _creator_name: creatorName,
          // 脚注前缀（「创建于」带时刻 / 「创建」无时刻），wxml 文本位禁直判 created_at（G-NT 守卫）
          _createdPrefix: inst.created_at ? '创建于 ' : '创建',
        },
        isOverdue,
        isCompleted,
        meDone,
        isAssignee,
        canComplete: isAssignee && !isCompleted && !meDone,
        canRestart: isCompleted && (isAssignee || isCreator),
        canDelete: isCreator,
        // 核验入口：核验人（owner/manager）且任务停在 submitted（待核验）。
        // 服务端 task.manualVerify 仍按 task.manage 鉴权，端上判定只为显隐。
        canVerify: this._isVerifier() && inst.status === 'submitted',
        modeText,
        titleMain: hasTitleMain ? titleMain : rawTitle,
        titleSuffix: hasTitleMain ? titleSuffix : '',
        priCls: pri.cls,
        priLabel: pri.label,
        statusKind,
        statusText,
        statusMeta,
        assigneeChips,
        doneCount,
        totalCount,
        progressPct,
      });
    },

    // ========== 完成 / 重启 / 删除 ==========

    /** 只读回显卡 resolve 触发（编辑卡已挪进 s-sheet 弹层，弹层面板由 onCompleteFormMounted 校准）。
     *  挂在 canComplete=false 的三种「回显」场景 → 目标 `#formMountView`：
     *    ① 已完成；② 会签中我已完成；③ 待核验（status=submitted，负责人已交卷、核验人要看提交内容）。
     *  三态一律要挂：任一态漏挂都会让核验人打开详情只见空回显卡（老板「看不到待核验的内容」）。 */
    _resolveForms() {
      const inst = this.data.instance;
      if (!inst || !inst.template_id) {
        this.setData({ viewFormCount: 0 });
        return;
      }
      wx.nextTick(() => {
        if (this.data.canComplete) return;
        if (!(this.data.isCompleted || this.data.meDone || inst.status === 'submitted')) return;
        const panel = this.selectComponent && this.selectComponent('#formMountView');
        if (panel && typeof panel.resolve === 'function') {
          panel.resolve().catch(() => { /* resolve 失败不阻塞主流程 */ });
        }
      });
    },

    /** 底栏按钮分流判据预探（老板 无挂载不弹层）：
     *  现查 form_submission.resolveForRef 拿挂载条数，>0 ⇒ 底栏按钮开 s-sheet；
     *  =0 ⇒ 底栏按钮走原 $confirm + task.complete 直通分支。
     *  预探失败保守按「无挂载」——落回原直通分支；若模板真有挂载，task.complete 会被后端 400 拦住、
     *  错误 toast 可见可重试（比冒然开空弹层把用户推到「未挂载任何表单」死路更划算）。
     *  单源判据：本方法 + onCompleteFormMounted 二次校准；onFormError 禁翻转此位。 */
    _probeCompleteFormMount() {
      const inst = this.data.instance;
      if (!inst || !inst.template_id || !this.data.canComplete) {
        this.setData({ hasMountedForm: false });
        return;
      }
      call('form_submission.resolveForRef', {
        team_id: this.data.teamId,
        ref_type: 'task_template',
        ref_id: inst.template_id,
        slot: 'task_complete',
      }).then((r: { mounts?: unknown[] } | null) => {
        this.setData({ hasMountedForm: !!((r && r.mounts) || []).length });
      }).catch(() => {
        this.setData({ hasMountedForm: false });
      });
    },

    /** form-mount-panel valid 事件：表单校验结果。 */
    onFormValid(e: WechatMiniprogram.CustomEvent) {
      const valid = !!e.detail;
      // 同值不回写：页级 data 一变即重渲染整棵模板树，无谓的一写就把面板属性再灌一遍
      if (this.data.formValid === valid) return;
      this.setData({ formValid: valid });
    },

    /** form-mount-panel error 事件（弹层面板解析异常）：仅解除骨架闸，禁把 hasMountedForm 抹平
     *  ——判据来自预探，此处翻转会连带底栏按钮二次分流、把弹层状态推回原「无挂载直通」。 */
    onFormError() {
      this.setData({ formValid: true, completeFormLoading: false });
    },

    /** 弹层 form-mount-panel mounted 事件：解除骨架闸（contentReady 转真、底部提交按钮出现），
     *  并用真实挂载条数二次校准 hasMountedForm（与预探同一 ref 源，理论一致；以本事件为准）。 */
    onCompleteFormMounted(e: WechatMiniprogram.CustomEvent) {
      const count = (e && e.detail && e.detail.count) || 0;
      this.setData({ completeFormLoading: false, hasMountedForm: count > 0 });
    },

    /** 只读 panel mounted 事件：回显提交份数（副标题「N 份已提交」，会签多份）。 */
    onViewMounted(e: WechatMiniprogram.CustomEvent) {
      const count = (e && e.detail && e.detail.count) || 0;
      this.setData({ viewFormCount: count });
    },

    /** 待办卡面进报告（方案  ＋老板的卡尾「查看报告」钮）：
     *  整卡热区与卡尾钮共用本函数，link 都取自服务端下发的 `card.link`（数据集直读，端上禁拼路径）。
     *  异常三卡不下发 link（「条目零跳转」），点按无动作；跳转一律走 navTo（铁律 §3.4，禁裸 wx.navigateTo）。 */
    onCardTap(e: WechatMiniprogram.TouchEvent) {
      const link = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.link) || '';
      if (!link) return;
      this.navTo(link);
    },

    // ========== 提交等待期分档进度文案（28 c) 纯端上反馈） ==========
    // task.submit 走后端字段级 AI 核验（FormSubmissionService 串行 await，最坏 30s×带核验图片字段数），
    // 提交按钮等待期原本无反馈。这里按经过时长分档升级文案，缓解「点了没反应」的错觉；
    // 无挂载（task.complete 直通、无核验）保持单档，禁把「核验」字样报给不核验的路径。
    _clearSubmitTimers() {
      const self = this as typeof this & Scratch;
      const timers = self._submitHintTimers;
      if (timers) {
        timers.forEach((id: ReturnType<typeof setTimeout>) => clearTimeout(id));
        self._submitHintTimers = null;
      }
    },
    _beginSubmitProgress(hasForm: boolean) {
      const self = this as typeof this & Scratch;
      self._clearSubmitTimers();
      this.setData({ submitHint: '提交中…' });
      if (!hasForm) return;
      self._submitHintTimers = [
        setTimeout(() => this.setData({ submitHint: 'AI 正在核验照片…' }), 6000),
        setTimeout(() => this.setData({ submitHint: '核验较慢，请稍候…' }), 18000),
      ];
    },
    _endSubmitProgress() {
      this._clearSubmitTimers();
      if (this.data.submitHint) this.setData({ submitHint: '' });
    },

    /** 底栏「完成任务」按钮入口（老板二段流）：
     *  - hasMountedForm=true（预探到 task_complete 挂载）⇒ 只 setData 打开 s-sheet 弹层，
     *    填表与提交由弹层底部按钮走 submitComplete；本函数不再叠 $confirm（弹层本身即显式动作）。
     *  - hasMountedForm=false ⇒ 走原 simple 直通：$confirm 二次确认 → task.complete → toast → reload。
     *  分流判据单源 = _probeCompleteFormMount（load 内并行调 resolveForRef）+ onCompleteFormMounted 校准。 */
    completeTask() {
      const self = this as typeof this & Scratch;
      const teamId = this.data.teamId;
      if (!teamId) return;

      if (this.data.hasMountedForm) {
        // 骨架闸随 open 一起置真；panel 是 wx:if 挂的、setData 回调里 nextTick 才拿到实例，
        // 姿势同建单弹层 reloadCreateForm——panel 组件不自动 resolve，
        // 必须由父页面 setTimeout(50ms) 后手动调 resolve()，否则永远停在初始骨架、
        // mounted 事件不回、completeFormLoading 永不解除、提交按钮永不出现（即炸）。
        this.setData({ completeSheetOpen: true, completeFormLoading: true }, () => {
          setTimeout(() => {
            const panel = this.selectComponent && this.selectComponent('#completeFormPanel');
            if (panel && typeof panel.resolve === 'function') panel.resolve();
          }, 50);
        });
        return;
      }

      this.$confirm({
        title: '确认完成',
        content: this.data.modeText === '会签' ? '提交你的完成状态？会签需全部负责人完成后才算完成' : '确认完成任务？',
        onOk: () => {
          this._beginSubmitProgress(false);
          return this.$guardRun('complete', () =>
            callOrToast('task.complete', { team_id: teamId, instance_id: self.instanceId }, '操作失败')
              .then((r: TaskCompleteOut) => {
                // 会签未签满：completed=false（仅记录本次签署），文案须区别于已全部完成
                const done = !r || r.completed !== false;
                showToast({
                  title: done ? '已完成' : '已签署，等待其他负责人',
                  icon: done ? 'success' : 'none',
                });
                this.load();
              }))
            .then(
              (v: unknown) => { this._endSubmitProgress(); return v; },
              (e: unknown) => { this._endSubmitProgress(); throw e; });
        },
      });
    },

    /** 关闭完成任务弹层：提交中禁关（同 workbench punch modal 姿势），防半途关窗留下未回滚请求。 */
    closeCompleteSheet() {
      if (this.data.completeSubmitting) return;
      this.setData({ completeSheetOpen: false });
    },

    /** 弹层底部「提交完成」按钮（原 completeTask 有挂载半段搬来）：
     *  校验 → task.submit → toast → 关弹层 + load。AI 核验分档文案（submitHint）此刻挂弹层按钮 label。
     *  completeSubmitting 显式跟 _submitBusy 同步——wxml 用后者作 disabled/loading，
     *  closeCompleteSheet 读前者判「提交中禁关」（submitGuard behavior 未把 _submitBusy 落 Component 类型面）。 */
    submitComplete() {
      const self = this as typeof this & Scratch;
      const teamId = this.data.teamId;
      if (!teamId) return;

      const panel = this.selectComponent && this.selectComponent('#completeFormPanel');
      if (!panel) {
        showToast({ title: '完成表单未就绪，请稍后重试', icon: 'none' });
        return;
      }
      const valid = typeof panel.validate === 'function' ? panel.validate() : this.data.formValid;
      if (!valid) {
        showToast({ title: '请完善完成表单', icon: 'none' });
        return;
      }

      this._beginSubmitProgress(true);
      this.setData({ completeSubmitting: true });
      return this.$guardRun('complete', () => {
        const payload = typeof panel.getPayload === 'function' ? panel.getPayload() : [];
        const item = (payload || []).find((p: PanelPayloadItem) => p && p.slot === 'task_complete') || (payload || [])[0];
        if (!item) {
          showToast({ title: '完成表单未就绪，请稍后重试', icon: 'none' });
          return Promise.resolve();
        }
        return callOrToast('task.submit', {
          team_id: teamId,
          instance_id: self.instanceId,
          form_content: item.content,
        }, '提交失败').then((r: TaskSubmitOut) => {
          const status = (r && r.status) || '';
          // 会签：未签满时后端返回 submitted（本人签署已记录，等其余负责人），
          // 文案须区别于「转人工核验」，避免误以为还在等审核。
          const isCountersign = this.data.modeText === '会签';
          showToast({
            title: status === 'verified' ? (isCountersign ? '核验通过，会签已完成' : '核验通过，已完成')
              : status === 'rejected' ? '核验不通过，请整改后重拍'
                : status === 'escalated' ? '已升级处理'
                  : isCountersign ? '已签署，等待其他负责人' : '已提交，待人工核验',
            icon: status === 'verified' ? 'success' : 'none',
          });
          this.setData({ completeSheetOpen: false });
          this.load();
        });
      }).then(
        (v: unknown) => { this.setData({ completeSubmitting: false }); this._endSubmitProgress(); return v; },
        (e: unknown) => { this.setData({ completeSubmitting: false }); this._endSubmitProgress(); throw e; });
    },

    /** 人工核验：核验人在小程序内直接通过 / 驳回，走 task.manualVerify。
     *  驳回按——服务端清空会签签署，全部负责人须重新提交。
     *  备注沿用后台核验中心固定文案（暂不做备注输入，口径与 admin-web VerifyView 一致）。 */
    verifyTask(passed: boolean) {
      const self = this as typeof this & Scratch;
      const teamId = this.data.teamId;
      if (!teamId) return;
      this.$confirm({
        title: passed ? '核验通过' : '核验驳回',
        content: passed ? '确认核验通过？任务将标记为已完成' : '确认驳回？全部负责人需重新提交',
        onOk: () => this.$guardRun('verify', () =>
          callOrToast('task.manualVerify', {
            team_id: teamId,
            instance_id: self.instanceId,
            passed,
            note: passed ? '人工核验通过' : '人工核验驳回',
          }, '核验失败').then(() => {
            showToast({ title: passed ? '已通过' : '已驳回', icon: passed ? 'success' : 'none' });
            this.load();
          })),
      });
    },

    /** 核验按钮点击（wxml 绑定）：通过 / 驳回各一枚，共用 verifyTask 的双态实现。 */
    onVerifyPass() { this.verifyTask(true); },
    onVerifyReject() { this.verifyTask(false); },

    /** 重启任务（已完成 → 回到待完成）。 */
    restartTask() {
      const self = this as typeof this & Scratch;
      const teamId = this.data.teamId;
      if (!teamId) return;
      this.$confirm({
        title: '重启任务',
        content: '将任务恢复为待完成，确认？',
        onOk: () => this.$guardRun('restart', () =>
          callOrToast('task.restart', { team_id: teamId, instance_id: self.instanceId }, '操作失败')
            .then(() => {
              showToast({ title: '已重启', icon: 'success' });
              this.load();
            })
            .catch(() => { /* 失败已由 callOrToast 统一 toast */ })),
      });
    },

    /** 删除任务（仅创建人）。 */
    deleteTask() {
      const self = this as typeof this & Scratch;
      const teamId = this.data.teamId;
      if (!teamId) return;
      this.$confirm({
        title: '删除任务',
        content: '删除后不可恢复，确认删除该任务？',
        okText: '删除',
        onOk: () => this.$guardRun('delete', () =>
          callOrToast('task.delete', { team_id: teamId, instance_id: self.instanceId }, '删除失败')
            .then(() => {
              showToast({ title: '已删除', icon: 'success' });
              wx.navigateBack();
            })
            .catch(() => { /* 失败已由 callOrToast 统一 toast */ })),
      });
    },

    // ========== 评论 ==========

    /** s-comment-list 组件提交回调（detail={content, images}）；成功后无刷新本地 push，并清空组件输入框。 */
    addComment(e: WechatMiniprogram.CustomEvent<{ content?: string; images?: string[] }>) {
      const self = this as typeof this & Scratch;
      const teamId = this.data.teamId;
      const content = (e && e.detail && e.detail.content) || '';
      const images = (e && e.detail && e.detail.images) || [];
      // 图片可单独成条：无文字时仍允许提交，但两者不能同时为空
      if (!teamId || (!content && !images.length)) return;
      if (this.data.sendingComment) return;
      this.setData({ sendingComment: true });
      this.$guardRun('comment', () =>
        callOrToast('task.comment.add', { team_id: teamId, instance_id: self.instanceId, content, images }, '发送失败')
          .then((r: TaskCommentAddOut) => {
            // 无刷新：本地 push 新评论（提交后直接显示，不再整页 load）
            const myId = this.data.myId;
            const newComment = (r && r.comment)
              ? { ...r.comment, authorName: this.memberName(r.comment.user_id) }
              : null;
            if (newComment) {
              this.setData({ comments: [...this.data.comments, newComment] });
            } else {
              this.load();
            }
            // 清空 s-comment-list 内部输入框
            const list = this.selectComponent && this.selectComponent('#commentList');
            if (list && list.clear) list.clear();
          })
          .catch(() => { /* 失败已由 callOrToast 统一 toast */ })
          .finally(() => this.setData({ sendingComment: false })));
    },
  }
});