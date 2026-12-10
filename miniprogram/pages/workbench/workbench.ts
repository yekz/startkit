import { getProjectName } from '../../utils/project-name'
// 工作台（首页）：头像标题行（就地换头像）+ 今日看板 + 待核验区块 + 通知铃铛 + 提问浮窗
// 审批统一进审批中心（待我审批卡片仅展示数量），待办进任务 tab
const { showToast } = require('../../utils/toast');
const { call } = require('../../utils/request');
const themeTeam = require('../../utils/theme');
const config = require('../../config'); // resolveStaticUrl：server 静态资源（主题水印图）拼 apiBase
const navBehavior = require('../../utils/nav-behavior');
const themeBehavior = require('../../utils/theme-behavior');
const shareBehavior = require('../../utils/share-behavior'); // 分享兜底（onShareAppMessage/onShareTimeline）；首页解锁转发/朋友圈
const { uploadAndSaveAvatar, ensureAvatarPrivacy } = require('../../utils/avatar-upload'); // 头像上传+落库/隐私兜底单一出口（标题行就地换头像）
const keyboardBehavior = require('../../utils/keyboard-behavior'); // 键盘抬升（浮窗底边跟随键盘；focus 事件为主源）
const { entityUrl } = require('../../utils/entity-route'); // 实体→页面路由唯一入口（与全屏问答页同一张表）
const { DESC } = require('../../utils/canon-enums.generated'); // 枚举中文（canon 单一事实源，禁止手改）
// 显式 any 渐进消除（工作台）① 出网行型的真相源：契约索引访问 + wire DTO（不复制字段清单）
import type {
  ActionContract,
  ApprovalCenterItemDTO,
  TaskInstanceWireDTO,
} from '@app/common';
// 今日看板：与任务页 tasks/index 同构的本地 decorate 工具（页内私有，不引跨页依赖）
const { priInfo } = require('../../utils/format');
const app = getApp();

/** 解析逗号/JSON 数组形式的 id 字段 → string[]（与 task/index 同构） */
function parseIds(val: unknown): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(String);
  if (typeof val === 'string') {
    try { return JSON.parse(val).map(String); } catch { /* ignore */ }
  }
  return [];
}

/** 东八墙钟 'YYYY-MM-DD[ T]HH:mm[:ss]' → 毫秒（设备本地时区敏感的场景一律走 +08:00 显式偏移） */
function parseTime(str: string | null | undefined): number | null {
  if (!str) return null;
  const s = String(str).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) {
    return new Date(`${s.slice(0, 10)}T${s.slice(11, 16)}:00+08:00`).getTime();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/** 负责人 id → 姓名（app.ts loadUsers 全量缓存的 userMap，失败/未就绪回退 uid） */
function memberNameFromMap(userId: unknown): string {
  if (!userId && userId !== 0) return '';
  const uid = String(userId);
  const map = app.globalData?.userMap || {};
  const u = map[uid];
  return u ? (u.display_name || u.nickname || uid) : uid;
}

// ── 显式 any 渐进消除（工作台）② 页内派生视图模型 ──────────────────────────
// 命名口径与 server 出网型对齐：`XxxResponse` = 一次 action 的出网体切片（真相源 = @app/common 契约），
// `XxxBoardItem` / `XxxCard` / `XxxChip` = 本页 _decorate* / _sync* 组装的可渲染件（无跨端对应，页内私有）。
// 全局 teams 行（app.ts globalData.teams 由 auth.login/auth.me 出网体过滤而来，含 my_role）
type GlobalTeamRow = ActionContract['auth.me']['out']['teams'][number];
interface AssigneeChip { userId: string; name: string; done: boolean }
interface TaskBoardItem extends TaskInstanceWireDTO {
  _type: string;
  _completed: boolean;
  _overdue: boolean;
  _priClass: string;
  _assigneeChips: AssigneeChip[];
  _modeText: string;
  _signProgressText: string;
  _singleAssignee: boolean;
  _timeText: string;
  _anchor: number;
}
/** 待核验区块行：任务行装饰 + 店名前缀（老板跨店，同名任务不歧义） */
interface VerifyBoardItem extends TaskBoardItem {
  _teamName: string;
}
interface ApprovalBoardItem extends ApprovalCenterItemDTO {
  _type: string;
  _titleText: string;
  _subText: string;
}
interface ApprovalBoardNode {
  id: string;
  _type: string;
  _timeText: string;
  _anchor: number;
  _items: ApprovalBoardItem[];
  _more: number;
}
type TodayBoardItem = TaskBoardItem | ApprovalBoardNode;
// 出网体切片（本表消费的既有 action 顶层键；一律契约索引访问，不重抄字段）
type TaskListResult = ActionContract['task.list']['out'];
type ApprovalCenterResult = ActionContract['approval.center']['out'];
type UnreadCountResult = ActionContract['notification.unread_count']['out'];
type AuthLoginUser = ActionContract['auth.login']['out']['user'];

// ── 批⑨ strict（P3/P4）文件局部型：契约索引访问派生（单源，不重抄字段），仅供本文件标注用 ──
type AiAskOut = ActionContract['ai.ask']['out'];

/** 浮窗对话气泡（`askMsgs` 行；本地渲染件，不出网）。 */
interface AskMsg { id: number; role: string; content: string; blocks?: unknown[] }

Component({
  behaviors: [navBehavior, themeBehavior, shareBehavior, keyboardBehavior],
  data: {
    projectName: getProjectName(),
    teamId: '',
    teamName: '',
    allMode: false, // 全部店铺模式（s-team-picker show-all；teamId='' → 各接口按全部可见店聚合）
    teams: [] as { id: string | number; name: string; [k: string]: unknown }[], // 可见店（s-team-picker 用）
    teamIdx: -1, // 当前选中下标（s-team-picker 弹层高亮）
    role: 'staff', // 当前店 my_role：owner/manager/staff
    loading: true, // 登录确认 + 数据加载完成前挡住内容，避免闪空数据/报错态
    userAvatarUrl: '', // 标题行头像（本人 avatar_url；空串＝红圈「上传头像」空态）。onShow 从 globalData 刷
    // 提问浮窗
    askOpen: false,   // 收起态=圆形按钮；展开态=长条提问栏 + 浮窗对话
    askConvId: '' as string | number,    // 最近一次 ai.ask 返回的会话 id（全屏跳转携带）
    askFocus: false,  // 展开后自动聚焦输入框
    askAsking: false, // ai.ask 请求中
    askMsgs: [] as AskMsg[],      // 浮窗对话记录 [{ id, role, content }]
    askSeq: 0,        // 消息自增 id
    askHasMoreHistory: false, // 是否还有更早历史可加载
    askLoadingHistory: false, // 历史加载中标记
    question: '',
    scrollInto: '',   // scroll-view 自动滚动目标
    // 浮窗底边由 keyboardBehavior 下发（kbBottomPx/kbBottomRpx，收起态=140rpx 基线；
    // 见 onLoad 的 kbInit 与 kbShouldLift——仅展开态抬升，收起态不随键盘乱跑）
    askExamples: ['今天有什么任务？', '待我审批的有哪些？', '帮我看看这单的问题'], // 空对话提示示例（覆盖任务/审批/AI 核验）
    themeImg: '', // 联名主题 IP 图（首页水印；非联名主题为空则不显示）
    // 今日看板（每位用户的核心看板 = 今日任务 + 重点计数；
    todayBoardLoading: true, // 今日看板加载态（wxml：loading && items 空 → 骨架；加载完且空 → 空态）
    todayBoardItems: [] as TodayBoardItem[], // 合并时间轴 [{ _type:'task'|'approval'|'approvalMore', _timeText, _anchor, ... }]
    // 待核验区块：核验型任务提交后停在 submitted，老板/店长须一眼看到。
    //   仅核验人（owner/manager）拉取；不限今日（待核验不因截止日滑动而消失）。verifyTotal = 全量条数。
    verifyItems: [] as VerifyBoardItem[],
    verifyTotal: 0,
    // 通知未读徽标：入口＝页面右下角悬浮铃铛，未读数由 _syncNotifyUnread 走 notification.unread_count，
    // 恒跨店聚合（不传 team_id）
    notifyUnread: 0,
  },
  methods: {
    onLoad() {
      // 键盘弹出时把整组「浮窗 + 悬浮球」抬到键盘上方（keyboardBehavior 统一算法）。
      // 那 108rpx 不该再计入需要的净空 → 作为 deductRpx 从抬升量里扣掉；末尾 30rpx 为期望间距。
      // 触发源：s-search 的 focus 事件（主，带 detail.height）+ 全局键盘高度变化（回落）；
      // utils/keyboard-behavior 约束：off 必须传回调，否则会拔掉同页其他监听者。
      this.kbInit({ baseRpx: 140, deductRpx: 108, extraPx: 15 });
      this.kbBindGlobal();
    },

    /** 仅浮窗展开态抬升：收起态保持 s-fab 基线，避免键盘弹出时悬浮球乱跑 */
    kbShouldLift() {
      return !!this.data.askOpen;
    },

    onUnload() {
      this.kbUnbindGlobal();
    },

    onShow() {
      // tabBar 选中态：官方推荐——页面 onShow 用 tab key 主动对齐（避免索引错位/竞态）
      const tb = this.getTabBar && this.getTabBar();
      if (tb && tb.markActive) tb.markActive('workbench');
      this.setData({
        // 注意：不重置 loading（首帧整页遮罩）。微信 tab 页切回时保留实例，
        // 整页 spinner 只在首帧登录确认期出现；切回首页直接显示已有内容，
        // 仅区块骨架屏局部刷新数据，保证切页跟随手感。
        // 标题行头像：每次进页从 globalData 刷（在「更多」页换过头像，切回首页即见新脸）
        userAvatarUrl: (app.globalData.user && app.globalData.user.avatar_url) || '',
        // 首页水印：跟随当前主题的联名 IP 图（非联名主题 img 为空 → 不显示）
        // 图已移出小程序包 → canon 值 = /mp/themes/<id>.png?v=<内容hash>，须拼 apiBase
        themeImg: config.resolveStaticUrl(themeTeam.getThemeDef(themeTeam.getTheme()).img),
      });
      // 启动直达工作台：先等 onLaunch 的静默登录完成，未登录跳登录页（loading 保持挡住内容）
      app.waitLogin().then(() => {
        if (!app.isLoggedIn()) {
          wx.reLaunch({ url: '/pages/login/login' });
          return;
        }
        const sid = app.getTeamId();
        const teams = (app.globalData.teams || []).filter((s: GlobalTeamRow) => s.status === 'active');
        // 仅老板（任一可见店 owner）且未显式选单店
        //（teamChoice='' 初始化 或 ='all'）→ 全部店铺聚合视图；teamId 保持 '' 各接口跨店聚合。
        // 店长/店员（含冷启动 sid=''）仍走「主店回退」单店视图。
        const choice = app.globalData.teamChoice || '';
        const wantsAll = teams.some((s: GlobalTeamRow) => s.my_role === 'owner') && (!choice || choice === 'all');

        if (wantsAll) {
          this.setData({
            teamId: '', teamName: '', teams, teamIdx: -1, allMode: true, role: 'owner',
          });
          this.setData({ loading: false });
          this.load();
          return;
        }

        if (sid) {
          this.setData({
            teamId: sid,
            teamName: app.globalData.teamName || '',
            teams,
            teamIdx: this.teamIndexOf(teams, sid),
            allMode: false,
            role: this.resolveRole(sid),
          });
          this.setData({ loading: false });
          this.load();
          return;
        }

        // 非老板冷启动无店（或老板已显式选店但店内失效）：走主店回退
        app.ensureTeam().then((nsid: string) => {
          if (!nsid || nsid === 'all') {
            if (wantsAll) {
              this.setData({ teamId: '', teamName: '', teams, teamIdx: -1, allMode: true, role: 'owner' });
              this.setData({ loading: false });
              this.load();
              return;
            }
            // 已登录但无可用店铺 → 统一跳 unauthorized 页（封闭系统：须通过邀请/口令加入）
            wx.reLaunch({ url: '/pages/login/login?view=unauthorized' });
            return;
          }
          this.setData({ teamId: nsid, teamName: app.globalData.teamName || '', teams, teamIdx: this.teamIndexOf(teams, nsid), allMode: false, role: this.resolveRole(nsid) });
          this.setData({ loading: false });
          this.load();
        });
      });
    },

    // 当前店在可见店数组中的下标（s-team-picker value；未命中返回 -1 显示「选择店铺」）
    teamIndexOf(teams: GlobalTeamRow[], sid: string | number) {
      const idx = (teams || []).findIndex((s: GlobalTeamRow) => String(s.id) === String(sid));
      return idx;
    },

    // 当前店成员角色（owner/manager/staff）
    resolveRole(sid: string | number) {
      const st = (app.globalData.teams || []).find((s: GlobalTeamRow) => String(s.id) === String(sid));
      return (st && st.my_role) || 'staff';
    },

    // 每次 onShow 无条件重拉（数据量小、请求毫秒级），无新鲜度窗口。
    load() {
      this._syncNotifyUnread(); // 通知铃铛未读徽标（切回首页每次都刷新）
      // 今日看板：今日任务 + 待我审批时间轴节点
      this.loadTodayBoard();
      // 待核验区块：核验型任务提交后停在 submitted，老板端原先零显示
      this.loadVerifyBoard();
      // 同步老板身份（wxml 侧按 owner 收敛专属区块）
    },


    // ========== 今日看板 ==========
    // 每位用户的核心看板 = 今日任务（锚点 due_at）+ 聚合关注条（重点计数）。
    // 与任务列表页时间轴同视觉（app.wxss 全局 .timeline-*）。
    // 随 load() 每次 onShow 无条件重拉；teamId 切换（onTeamChange）→ this.load() → 自然重拉。

    /** 加载今日看板：今日任务 + 待我审批前 3 + 聚合关注条，一次并行拉取。
     *  任务：task.list time_scope=today & completed=false（任务页今日口径）；
     *  审批：approval.center scope='todo' & status='pending'（可见中心全 kind，与审批中心「待我审批」tab 同口径）——
     *        进时间轴（前 3 条 + 还有 X 条汇总），不再作关注条 chip。
     *  审批已移出关注条，进时间轴（前 3 条 + 还有 X 条汇总）。 */
    loadTodayBoard() {
      const base: WechatMiniprogram.IAnyObject = this.data.allMode ? {} : { team_id: this.data.teamId };
      // 今日任务：与任务列表页「今日」同口径（time_scope=today + completed=false + relation=mine）
      const taskPromise = call('task.list', {
        ...base,
        time_scope: 'today',
        completed: false,
        relation: 'mine', // 今日看板只展示「我负责的」（与任务列表页默认 tab 同口径）
      })
        .then((r: TaskListResult | null) => ((r && r.instances) || [])
          .filter((i: TaskInstanceWireDTO) => i.origin !== 'handover')
          .map((i: TaskInstanceWireDTO) => this._decorateTaskItem(i)))
        .catch(() => [] as TaskBoardItem[]);
      // counts.todo = 同谓词全量 → 据此算「还有 X 条」）
      // （终版拍板）：只要一个【现在】节点；节点卡片内列几张审批卡
      //   （前 3 条最新）+ 尾部「还有 X 条待审批」提示；不再拆独立节点/独立行。
      const todoPromise = call('approval.center', { ...base, scope: 'todo', status: 'pending', page: 1, page_size: 3 })
        .then((r: ApprovalCenterResult | null) => ({
          items: ((r && r.items) || []).map((i: ApprovalCenterItemDTO) => this._decorateApprovalItem(i)),
          count: Number((r && r.counts && r.counts.todo) || 0),
        }))
        .catch(() => ({ items: [] as ApprovalBoardItem[], count: 0 }));

      this.setData({ todayBoardLoading: true });
      Promise.all([taskPromise, todoPromise])
        .then(([tasks, todo]) => {
          // 待我审批 → 单个「现在」节点（_anchor=当前时刻，左列时刻「现在」）；
          //   节点卡片内 = 前 3 条审批卡 + 「还有 X 条待审批」提示行
          const approvalNode: ApprovalBoardNode[] = todo.count > 0
            ? [{
                id: 'approval-now',
                _type: 'approval',
                _timeText: '现在',
                _anchor: Date.now(),
                _items: (todo.items || []).slice(0, 3),
                _more: Math.max(0, todo.count - 3),
              }]
            : [];
          // 合并按锚点时间升序（任务 due_at / 审批「现在」@Date.now()）；同刻以 id 兜底
          const merged = (tasks as TodayBoardItem[]).concat(approvalNode).sort((a: TodayBoardItem, b: TodayBoardItem) => {
            const ta = a._anchor || 0;
            const tb = b._anchor || 0;
            if (ta !== tb) return ta - tb;
            return String(a.id || '').localeCompare(String(b.id || ''));
          });
          this.setData({
            todayBoardItems: merged,
            todayBoardLoading: false,
          });
        })
        .catch(() => this.setData({ todayBoardLoading: false }));
    },

    /** 任务条目装饰（本地复刻任务页 decorate，不引跨页依赖）：
     *  _timeText = due_at HH:mm；_anchor = 东八毫秒用于合并排序；_priClass 优先级色；_assigneeChips 负责人。 */
    _decorateTaskItem(inst: TaskInstanceWireDTO): TaskBoardItem {
      const completed = typeof inst.completed === 'boolean'
        ? inst.completed
        : (!!inst.completed_at || inst.status === 'verified' || inst.status === 'completed');
      const assigneeIds = parseIds(inst.assignee_ids);
      const allIds = assigneeIds.length > 0 ? assigneeIds : (inst.assignee_id != null ? [String(inst.assignee_id)] : []);
      const completedBy = new Set(parseIds(inst.completed_by));
      const mode = Number(inst.mode);
      const single = allIds.length === 1;
      const modeText = single ? '' : (mode === 1 ? '会签' : (mode === 2 ? '或签' : ''));
      const _assigneeChips = allIds.map((id: string) => ({
        userId: id,
        name: memberNameFromMap(id),
        done: completedBy.has(id),
      }));
      const doneCount = Array.from(completedBy).filter((id) => allIds.includes(id)).length;
      const _signProgressText = mode === 1 && allIds.length > 1 ? `${doneCount}/${allIds.length}` : '';
      const _timeText = typeof inst.due_at === 'string' && inst.due_at.length >= 16 ? inst.due_at.slice(11, 16) : '--:--';
      const _anchor = parseTime(inst.due_at) || 0;
      // overdue 优先用服务端 decorateInstance 已算好的布尔；未下发时本地兜底（due_at < 现在）
      const overdue = typeof inst.overdue === 'boolean'
        ? inst.overdue
        : (!completed && (() => {
          const due = parseTime(inst.due_at);
          return due !== null && due < Date.now();
        })());
      return Object.assign({}, inst, {
        _type: 'task',
        _completed: !!completed,
        _overdue: !!overdue,
        _priClass: priInfo(inst.priority).cls || 'l',
        _assigneeChips,
        _modeText: modeText,
        _signProgressText,
        _singleAssignee: single,
        _timeText,
        _anchor,
      });
    },

    // ========== 待核验区块 ==========

    /** 核验人身份判定（owner/manager，= 服务端 task.manage 语义；与任务页 _applyAdminTabs 同款谓词）。 */
    _isVerifier(): boolean {
      const g = app.globalData || {};
      // 〔A〕同上：三模板恢复后 manager 持 task.manage，判据恢复 owner || manager。
      return (g.teams || []).some((s: GlobalTeamRow) => s.my_role === 'owner' || s.my_role === 'manager');
    },

    /** 待核验区块数据：task.list status='submitted'（服务端管理态跨店返回可见店全量待核验）。
     *  非核验人不请求（区块不渲染）；失败保持上一轮，下次 onShow 自愈。 */
    loadVerifyBoard() {
      if (!this._isVerifier()) {
        if (this.data.verifyItems.length) this.setData({ verifyItems: [], verifyTotal: 0 });
        return Promise.resolve();
      }
      const base: WechatMiniprogram.IAnyObject = this.data.allMode ? {} : { team_id: this.data.teamId };
      return call('task.list', { ...base, status: 'submitted', page: 1, page_size: 50 })
        .then((r: TaskListResult | null) => {
          const rows = ((r && r.instances) || []).map((i: TaskInstanceWireDTO) => this._decorateVerifyItem(i));
          this.setData({ verifyItems: rows, verifyTotal: Number((r && r.total) || rows.length) });
        })
        .catch(() => { /* 失败保持上一轮数据，下次 onShow 自愈 */ });
    },

    /** 待核验行装饰：复用任务行 decorate，另补店名前缀（老板跨店，同名任务不歧义）。 */
    _decorateVerifyItem(inst: TaskInstanceWireDTO): VerifyBoardItem {
      const it = this._decorateTaskItem(inst);
      const sid = String(inst.team_id ?? '');
      const st = (app.globalData.teams || []).find((s: GlobalTeamRow) => String(s.id) === sid);
      return Object.assign({}, it, { _teamName: st ? `${st.name} · ` : '' });
    },

    /** 审批条目装饰（独立卡）：_type='approval'；title + 发起人；
     *  _timeText/_anchor 由 loadTodayBoard 统一补「现在 / Date.now()」——3 张卡共置「现在」位置。 */
    _decorateApprovalItem(it: ApprovalCenterItemDTO): ApprovalBoardItem {
      return Object.assign({}, it, {
        _type: 'approval',
        _titleText: String(it.title || '待审批'),
        _subText: [it.team_name, it.member_name].filter(Boolean).join(' · '),
      });
    },

    /** 今日看板条目点击：任务 → 任务详情（带 team_id）；
     *  审批节点整体 / 「还有 X 条」链接 → 审批中心 tab（与底部 tabbar 同入口）；
     *  审批节点内单条卡（approvalItem）→ 审批详情页（与审批中心列表点击同路由，见 approval/index.onTap）。 */
    goTodayDetail(e: WechatMiniprogram.CustomEvent) {
      const { type, id, team, kind } = e.currentTarget.dataset;
      if (type === 'approvalItem') {
        const teamId = team || this.data.teamId || '';
        this.navTo(`/pages/approval/detail?team_id=${teamId}&kind=${kind}&id=${id}`);
        return;
      }
      if (type === 'approval' || type === 'approvalMore') {
        this.navToTab('/pages/approval/index');
        return;
      }
      const teamId = team || this.data.teamId || (app.globalData.teams && app.globalData.teams[0] && app.globalData.teams[0].id) || '';
      this.navTo(`/pages/task-detail/index?instance_id=${id}&team_id=${teamId}`);
    },


    onQuestion(e: WechatMiniprogram.CustomEvent) { this.setData({ question: e.detail.value }); },
    // 点选空对话提示的示例问题，直接提问
    askExample(e: WechatMiniprogram.CustomEvent) {
      const q = e.currentTarget.dataset.q;
      this.setData({ question: q });
      this.ask();
    },

    /* ---- 提问浮窗 ---- */
    toggleAsk() {
      if (this.data.askOpen) {
        // 收起：释放焦点并复位浮窗到 s-fab 基线（避免键盘尚未收起时 FAB 悬在半空）
        this.setData({ askOpen: false, askFocus: false });
        this.kbReset();
        return;
      }
      const last = this.data.askMsgs[this.data.askMsgs.length - 1];
      this.setData({
        askOpen: true,
        scrollInto: last ? 'ask-msg-' + last.id : '',
      });
      // 等变形动画结束再聚焦，避免与过渡抢帧
      setTimeout(() => this.setData({ askFocus: true }), 340);
    },
    // 全屏：跳转到问答页（新页面），携带当前会话 id（带过去对话记录）
    goFull() {
      const convId = this.data.askConvId || '';
      this.navTo(`/pages/qa/qa${convId ? '?conversation_id=' + convId : ''}`);
    },
    onBarTap() {
      if (!this.data.askOpen) { this.toggleAsk(); return; }
      // 展开态点按输入栏空白处 = 聚焦输入框
      this.setData({ askFocus: true });
    },
    // 焦点事件带键盘高度（detail.height）→ 主触发源，先抬升再落焦点态
    onFocus(e: WechatMiniprogram.CustomEvent) { this.kbOnInputFocus(e); this.setData({ askFocus: true }); },
    onBlur() { this.kbOnInputBlur(); this.setData({ askFocus: false }); },

    // 页内浮窗对话：本地气泡 + ai.ask（同 qa 页的 AI 问答）
    ask() {
      const q = this.data.question.trim();
      if (!q) { showToast({ title: '先输入问题', icon: 'none' }); return; }
      const id = this.data.askSeq + 1;
      const next = this.data.askMsgs.concat([{ id, role: 'user', content: q }]);
      this.setData({
        askMsgs: next, askSeq: id,
        question: '', askAsking: true, scrollInto: 'ask-typing',
      });
      // AI 问答为全局语义，teamId 空串直传，由后端聚合；
      // 不做前端回退选店（回退会把「全局问答」降级成「单店问答」，掩盖问题而非解决问题）。
      const teamId = this.data.teamId;
      call('ai.ask', { team_id: teamId, question: q })
        .then((r: AiAskOut) => {
          const aid = this.data.askSeq + 1;
          const answer = r.answer || '（无回答）';
          this.setData({
            askAsking: false, askSeq: aid, askConvId: r.conversation_id || '',
            askMsgs: this.data.askMsgs.concat([{
              id: aid, role: 'assistant', content: answer,
              // 回答块树（服务端解析 markdown + 注入实体 ref run）：直接渲染，前端零解析
              blocks: Array.isArray(r.blocks) ? r.blocks : [],
            }]),
            scrollInto: 'ask-msg-' + aid,
          });
        })
        .catch((e: Error) => {
          const aid = this.data.askSeq + 1;
          this.setData({
            askAsking: false, askSeq: aid,
            askMsgs: this.data.askMsgs.concat([{ id: aid, role: 'assistant', content: e.message || '请求失败' }]),
            scrollInto: 'ask-msg-' + aid,
          });
        });
    },
    // 加载更早的对话历史（上拉触发）
    loadMoreAskHistory() {
      if (this.data.askLoadingHistory || !this.data.askConvId) return;
      this.setData({ askLoadingHistory: true });
      // TODO(lead,2026-12-31): 需要后端支持 chat.history action
      // call('chat.history', { conversation_id: this.data.askConvId, limit: 10, offset: this.data.askMsgs.length })
      //   .then(r => { ... })
      //   .finally(() => this.setData({ askLoadingHistory: false }));
      // 暂时模拟加载完成
      setTimeout(() => {
        this.setData({ askLoadingHistory: false, askHasMoreHistory: false });
      }, 500);
    },
    // s-md-view 行内实体 ref 点击（浮窗回答里可点实体）→ 路由到实体详情
    // 路由表 = utils/entity-route 唯一入口（八类）：本页与全屏问答页共用同一张表，
    // 避免各自维护导致的「同实体一处能点、一处点不动」。
    onRefTap(e: WechatMiniprogram.CustomEvent) {
      const { type, id } = e && e.detail ? e.detail : {};
      const url = entityUrl(type, id, this.data.teamId);
      if (url) this.navTo(url);
    },
    goQa() { this.navTo('/pages/qa/qa'); },
    // s-team-picker change：value=-1=全部店铺；否则 teams 下标 → app.setTeam 全局切换 + 刷新（恢复全部店铺）
    onTeamChange(e: WechatMiniprogram.CustomEvent) {
      const idx = Number(e.detail.value);
      if (idx < 0) {
        // 全部店铺（跨店聚合视图）：teamId 置空，各数据源按全部可见店聚合
        if (this.data.allMode) return;
        app.globalData.teamChoice = 'all'; // 会话内记忆
        this.setData({ allMode: true, teamId: '', teamName: '', teamIdx: -1, role: 'owner' });
        this.load();
        return;
      }
      const st = this.data.teams[idx];
      if (!st || (String(st.id) === String(this.data.teamId) && !this.data.allMode)) return;
      app.setTeam(st);
      this.setData({ allMode: false, teamId: st.id as string, teamName: st.name, teamIdx: idx, role: this.resolveRole(st.id) });
      this.load();
    },

    /**
     * 标题行点头像（就地换头像，不跳页）。
     * 上传+落库走 utils/avatar-upload 单一出口（与「更多」页同一份实现，禁两页各写一遍）。
     */
    onChooseAvatar(e: WechatMiniprogram.CustomEvent) {
      const tempPath = (e && e.detail && e.detail.avatarUrl) || '';
      // 空回调不在此处静默 return：可感知反馈（「未获取到头像，请重试」）由出口统一给
      //（线上 Bug②：隐私未同意时 chooseavatar 静默零回调，静默＝用户以为功能坏了）
      uploadAndSaveAvatar(tempPath).then((user: AuthLoginUser | null) => {
        if (!user) return;
        this.setData({ userAvatarUrl: user.avatar_url || '' });
      });
    },
    // 隐私兜底（线上 Bug②，与「更多」页同一份实现）：chooseAvatar 属微信隐私接口，
    // 未同意《用户隐私保护指引》时选择器静默不弹、零回调。tap 先于 chooseavatar 触发，故按钮同绑。
    ensurePrivacy() {
      ensureAvatarPrivacy();
    },
    // 通知未读徽标（恒跨店聚合，不传 team_id）；失败静默（徽标保持 0）。
    // 通知入口＝页面右下角悬浮铃铛，点击直达通知中心；已读/跳转/看见即已读全由通知中心页
    // + relay 转发层承接（见 E2E //）。
    _syncNotifyUnread() {
      call('notification.unread_count', {})
        .then((r: UnreadCountResult | null) => {
          const n = Number((r && r.count) || 0);
          if (this.data.notifyUnread === n) return;
          this.setData({ notifyUnread: n });
        })
        .catch(() => {});
    },

    goNotificationCenter() { this.navTo('/pages/notification/index'); },
  }
});
