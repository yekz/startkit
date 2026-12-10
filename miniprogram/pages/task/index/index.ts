// 任务列表：一级 tabs（全店[管理角色]/我负责的/我创建的/我关注的）+ 二级 filter（今日/全部/已逾期）+ status 下拉（未完成/已完成/全部）
// 数据源：task.list API（支持 team_id + assignee_id/creator_id/status）+ 客户端 filter
// 店铺选择：teamPickerBehavior + s-team-picker（复用项目既有模式）
// 新增「全店」tab（老板/店长视角看全员任务）——仅管理角色展示，请求时省略 relation
//（服务端 isAdmin 语义 = 任一可见店持 task.manage，无 relation 时返回 teamIds 范围内全部任务，零后端改动）。
const { showToast } = require('../../../utils/toast');
const { call, callOrToast } = require('../../../utils/request');
const { DESC } = require('../../../utils/canon-enums.generated');
// 优先级档位映射统一走 utils/format.priInfo（与任务详情页共用同一口径，
// 避免同一优先级在两端显示不同颜色）
const { priInfo } = require('../../../utils/format');
const themeBehavior = require('../../../utils/theme-behavior');
const navBehavior = require('../../../utils/nav-behavior');
const tabbarHide = require('../../../utils/tabbar-hide'); // tabBar 隐藏权（理由集）
const teamPickerBehavior = require('../../../utils/team-picker-behavior');
import type { ActionContract } from '@app/common';
const app = getApp();

const STATUS_TEXT = DESC.task_instance_status || {};
const PAGE_SIZE = 10;

// 一级 tabs（角色维度删掉「已完成」挪到 status 下拉）
const TAB_LIST = [
  { key: 'mine', label: '我负责的' },
  { key: 'created', label: '我创建的' },
  { key: 'following', label: '我关注的' },
];

// 管理角色（owner/manager，= 服务端 task.manage 语义）额外展示「全店」tab——
// 看当前筛选范围（全部店铺 or 具体店）内全员任务；请求时省略 relation 即服务端全量可见。
const ALL_TAB = { key: 'all', label: '全店' };

// 核验型任务提交后停在 submitted（待核验），而「我负责的」只按
// assignee_ids 命中本人 ⇒ 老板在里面恒空（待核验任务的责任人是员工）。
// 管理角色额外展示「待核验」tab：下推 status='submitted'（管理态服务端跨店返回全量待核验）。
// count 由 _syncVerifyTabCount 从 task.today 的 verify_count 填。
const VERIFY_TAB = { key: 'verify', label: '待核验', count: 0 };

// 二级 filter（时间维度，带 count 角标）——顺序：今日 / 逾期 / 全部
const BASE_FILTER = [
  { label: '今日', value: 'today', count: 0 },
  { label: '逾期', value: 'overdue', count: 0 },
  { label: '全部', value: 'all', count: 0 },
];

// 完成状态下拉（filter 右侧）
const STATUS_DROPDOWN = [
  { label: '未完成', value: 'incomplete' },
  { label: '已完成', value: 'completed' },
  { label: '全部任务', value: 'all' },
];

const PRIORITY_OPTIONS = [
  { label: '紧急', value: 'P0' },
  { label: '高', value: 'P1' },
  { label: '中', value: 'P2' },
  { label: '低', value: 'P3' },
];

// 形态单源＝契约 out（禁手抄 DTO）。task 行 = task.list 出网实例。
type TaskListOut = ActionContract['task.list']['out'];
type TaskInstance = TaskListOut['instances'][number];
/** task.list.list 出参（清单目录；lists 为粗型 Record，读键就地收窄） */
type TaskListDirOut = ActionContract['task.list.list']['out'];
/** task.today 出参（本页只读 verify_count：待核验计数，供「待核验」tab 角标） */
type TaskTodayOut = ActionContract['task.today']['out'];
type MemberListOut = ActionContract['member.list']['out'];
type MemberRow = MemberListOut['members'][number];
/** 新建弹窗成员候选：本页真实读取的 member.list 行键子集（负责人/关注人 chips 与降级占位共用） */
type MemberOption = Pick<MemberRow, 'user_id' | 'display_name' | 'nickname' | 'avatar_url' | 'status' | 'role'>;
/** 弹窗已选成员行（buildSelectedLists 现算的展示投影） */
type SelectedMember = { user_id: number; name: string };
/** 可见店行：teamPickerBehavior 注入的 globalData.teams 元素（含 my_role；形态单源 auth.me 出网 teams） */
type TeamRow = ActionContract['auth.me']['out']['teams'][number];
/** task.create 回包（instance_id 权威；instance 为粗型记录，读 id 就地取） */
type TaskCreateOut = ActionContract['task.create']['out'];
/** teamPickerBehavior 注入到 data 的键（behavior 的 data 不进 Component 类型，逐文件交叠加宽读取） */
type PickerData = { teams: TeamRow[]; teamIdx: number };
/** 实例私有暂存（竞态序号 / 清单目录缓存 / 首进店 id）：不进 `data`（避免响应式污染）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = {
  _initialTeamId: string;
  _listNameMaps: Record<string, Record<string, string>>;
  _listSeq: number;
  _todaySeq: number;
};

function parseIds(val: unknown): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(String);
  if (typeof val === 'string') {
    try { return JSON.parse(val).map(String); } catch { /* ignore */ }
  }
  return [];
}

function memberNameFromMap(userId: unknown): string {
  if (!userId && userId !== 0) return '';
  const uid = String(userId);
  const map = app.globalData?.userMap || {};
  const u = map[uid];
  return u ? (u.display_name || u.nickname || uid) : uid;
}

interface AssigneeChip {
  userId: string;
  name: string;
  done: boolean;
}

interface DecoratedTask extends TaskInstance {
  _overdue: boolean;
  _completed: boolean;
  _priClass: string;
  _assigneeChips: AssigneeChip[];
  _modeText: string;
  _signProgressText: string;
  _singleAssignee: boolean;
  /** 今日时间轴节点时刻 'HH:mm'（due_at 的墙钟显示，null 不进今日故恒有值） */
  _timeText: string;
  /** 全店视图卡片/组头店名前缀（decorate 按当前 tab 判定，单店视图为空串） */
  _teamName: string;
}

function parseTime(str: string | null | undefined): number | null {
  if (!str) return null;
  const s = String(str).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) {
    return new Date(`${s.slice(0, 10)}T${s.slice(11, 16)}:00+08:00`).getTime();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

function isToday(dueAt?: string | null): boolean {
  if (!dueAt) return false;
  const ts = parseTime(dueAt);
  if (!ts) return false;
  const d = new Date(ts);
  const now = new Date();
  return d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
}

/** task.list.list 出参 → { 清单 id: 名称 }（分组只取名，不依赖新增服务端字段）。 */
function indexListNames(lists: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  (Array.isArray(lists) ? lists : []).forEach((l: Record<string, unknown>) => {
    if (l && l.id !== null && l.id !== undefined) out[String(l.id)] = String(l.name || l.id);
  });
  return out;
}

Component({
  behaviors: [navBehavior, themeBehavior, teamPickerBehavior],
  data: {
    myId: '',
    // 一级 tabs（角色维度；管理角色额外含「全店」，onShow 按身份动态重建）
    tab: 'mine',
    tabIndex: 0,
    tabList: TAB_LIST,
    /** 当前是否管理角色（owner/manager）——「全店」tab 展示与默认 tab 的判定依据，onShow 维护 */
    _canAll: false,
    // 二级 filter（时间维度）
    filterList: [...BASE_FILTER],
    filterValue: 'all',
    // 完成状态下拉（filter 右侧）
    statusDropdown: STATUS_DROPDOWN.map((o) => o.label),
    statusDropdownValue: 0,  // 默认「未完成」
    showStatusPicker: false, // s-picker 弹层可见性
    statusFilter: 'incomplete',
    // 今日时间轴数据（独立于 listItems：time_scope=today 一次拉全后前端稳定排序）
    todayItems: [] as DecoratedTask[],
    todayLoading: false,
    // 列表数据
    listItems: [] as DecoratedTask[],
    viewItems: [] as DecoratedTask[],
    /** 逾期/全部档的按清单分组：[{ key, label, count, rows }]，未分类恒末位。
     *  今日档不分组（走 todayItems 时间轴），故该字段只服务非今日分支。 */
    viewGroups: [] as Array<{ key: string; label: string; count: number; rows: DecoratedTask[] }>,
    listLoading: false,
    listFinished: false,
    listPage: 1,
    listTotal: 0,
    // 角标计数（服务端当前作用域全量统计，非已加载页数）：逾期/今日走 task.list 的 overdue_count/today_count，
    // 全部走 total——三者都不随触底翻页变化（修「越滚越大」）
    overdueCount: 0,
    todayCount: 0,
    statusText: STATUS_TEXT,
    // 新建任务 sheet
    showCreate: false,
    createTeamIdx: -1,    // 弹窗内独立选店（teams 下标；show-all=false，恒指向具体店）
    createForm: { name: '', priority: 'P2', priLabel: '中', dueDate: '', dueTime: '17:00', description: '' },
    priorityOptions: PRIORITY_OPTIONS,
    priIndex: 2,
    showPriPicker: false, // s-picker 弹层可见性
    // 成员指派（负责人 / 关注人）
    memberOptions: [] as MemberOption[],       // member.list 过滤 active 后的本店成员候选
    assigneeIds: [] as number[],          // 负责人 user_id 数组
    selectedAssigneeList: [] as SelectedMember[],  // 已选负责人列表（[{user_id,name}]）
    //   成员弹层只剩负责人一种模式。
    showAssigneePicker: false,
    assigneeLoading: false,
    creating: false,
  },
  observers: {},
  methods: {
    onLoad(q: WechatMiniprogram.IAnyObject) {
      const inst = this as typeof this & Scratch;
      this.setData({
        myId: (app.globalData.user && app.globalData.user.id) || '',
      });
      // initTeamPicker 移到 onShow：tab 页面 onLoad 只调一次，模拟登录后 globalData.teams 变了
      // 但页面本地 data.teams 不会被更新，导致 team-picker 仍显示老板旧店铺列表。
      // onShow 每次切回 task tab 都触发，确保 teams 列表随登录态（模拟/真实）实时刷新。
      inst._initialTeamId = q.team_id || '';
    },

    onShow() {
      const inst = this as typeof this & Scratch;
      const d = this.data as typeof this.data & PickerData;
      const tb = this.getTabBar && this.getTabBar();
      if (tb && tb.markActive) tb.markActive('task');
      app.waitLogin().then(() => {
        if (!app.isLoggedIn()) {
          wx.reLaunch({ url: '/pages/login/login' });
          return;
        }
        // 每次 onShow 都刷新 teams 列表（模拟登录后 globalData.teams 已被后端更新为被模拟人可见店）
        // 用当前选中 teamId 作为 initialTeamId——非首次进入时保留用户当前选择，防止重置到首店
        const curTeam = d.teams[d.teamIdx];
        const curTeamId = d.teamIdx >= 0
          ? (curTeam && curTeam.id) || ''
          : inst._initialTeamId;
        // myId 可能因模拟登录切换而变化。⚠️ 身份判定必须在 setData 前取值——
        // setData 会同步改 this.data，先设后比恒等，把「模拟切换身份须强制重拉」条件吞掉，
        // 导致 30s 新鲜期内任务页「全部」tab 用旧缓存（今日照常拉取能见、列表缓存全空）。
        const newMyId = (app.globalData.user && app.globalData.user.id) || '';
        const identityChanged = String(newMyId) !== String(this.data.myId);
        if (identityChanged) {
          this.setData({ myId: newMyId });
          // 身份切换（模拟登录）后清单目录缓存作废：缓存是按店的可见性拉的，换人不换套
          inst._listNameMaps = {};
        }

        // initTeamPicker 基座签名回 void（typings/mp-behavior-this.d.ts），behavior 实际回 Promise<boolean>
        // （见 utils/team-picker-behavior.ts initTeamPicker 返回链）——链 .then 前按真相源落型。
        (this.initTeamPicker({ showAll: true, initialTeamId: curTeamId }) as unknown as Promise<boolean>).then(() => {
          // 按当前身份重建「全店」tab（管理角色 owner/manager 展示 + 默认选中；
          // 模拟登录切到店员后自动收缩并复位默认 tab）。
          this._applyAdminTabs(identityChanged);
          // 刷新「待核验」tab 角标（管理角色才发请求；口径 = task.today.verify_count）
          this._syncVerifyTabCount();

          // 原 `_taskFreshUntil` 窗口让身份切换/他人改动后 30s 内看到旧数据、且靠散落置 0 信号维护。
          // 数据量小、请求毫秒级，每次 onShow 无条件重拉（身份/店铺切换天然覆盖）。
          this.loadAll(true);
          if (this.data.filterValue === 'today') this.loadToday();
        });
      });
    },

    onPullDownRefresh() {
      Promise.all([this.loadAll(true), this.data.filterValue === 'today' ? this.loadToday() : Promise.resolve()])
        .finally(() => wx.stopPullDownRefresh());
    },

    // ========== 店铺切换钩子 ==========
    _onTeamChanged() {
      this.loadAll(true);
      if (this.data.filterValue === 'today') this.loadToday();
    },

    /**
     * 按当前身份（teams.my_role）重建一级 tab 集。
     * 管理角色（owner/manager，= 服务端 task.manage 语义）展示并默认选中「全店」，
     * 店员维持三个角色 tab。身份切换（模拟登录）或权限涨落时收缩/扩展并复位默认 tab，
     * 当前 tab 依然存在时保留用户选择（如 全店 → 老板另一位 亦是 owner 时不重置到全店）。
     * @returns {boolean} 是否发生结构变化（调用方按需重拉）
     */
    _applyAdminTabs(identityChanged: boolean) {
      const d = this.data as typeof this.data & PickerData;
      const teams = d.teams || [];
      // 〔A〕三枚成员角色模板恢复（owner 才是老板；manager 持 task.manage），
      // 故「管理视角」（全店 tab / 待核验 tab）判据恢复为 owner || manager。
      const canAll = teams.some((s: TeamRow) => s && (s.my_role === 'owner' || s.my_role === 'manager'));
      const prevCanAll = !!this.data._canAll;
      const structureChanged = canAll !== prevCanAll;
      if (!structureChanged && !identityChanged) return false;
      const next = canAll ? [ALL_TAB, VERIFY_TAB, ...TAB_LIST] : TAB_LIST;
      // 仅「结构未变 + 未切换身份」才保留当前 tab 选择；
      // 首次初始化 / 身份切换 / 权限涨落（模拟登录、可管理店铺增减）一律落新身份默认 tab
      //（管理 = 'all' 全店，店员 = 'mine'）。
      const keepTab = !identityChanged && !structureChanged && next.some((t) => t.key === this.data.tab);
      const tab = keepTab ? this.data.tab : (canAll ? 'all' : 'mine');
      const tabIndex = next.findIndex((t) => t.key === tab);
      this.setData({ tabList: next, tab, tabIndex: tabIndex >= 0 ? tabIndex : 0, _canAll: canAll });
      return structureChanged;
    },

    /**
     * 「待核验」tab 角标：读 task.today 的 verify_count。
     * 口径 = 可见店内 status='submitted' 全量（服务端按管理态判定，非管理角色恒 0）。
     * 非管理角色（_canAll=false）不发请求——tab 本就不展示。失败静默保持 0（角标非关键路径）。
     */
    _syncVerifyTabCount() {
      if (!this.data._canAll) return Promise.resolve();
      return call('task.today', {})
        .then((r: TaskTodayOut) => {
          const n = Number((r && r.verify_count) || 0);
          const list = this.data.tabList.map((t) => (t.key === 'verify' ? Object.assign({}, t, { count: n }) : t));
          this.setData({ tabList: list });
        })
        .catch(() => { /* 静默：角标失败不影响列表可用性 */ });
    },

    // ========== 一级 tabs / 二级 filter / status 下拉 ==========

    onReachBottom() {
      this.loadAll(false);
    },

    onTabChange(e: WechatMiniprogram.CustomEvent) {
      const idx = e.detail.index;
      const tab = this.data.tabList[idx] && this.data.tabList[idx].key;
      if (!tab || tab === this.data.tab) return;
      this.setData({
        tab, tabIndex: idx, listItems: [], listPage: 1, listFinished: false, todayItems: [],
        // 「待核验」tab 隐藏时间 filter 与完成态下拉（该 tab 由 status 定态）→ filterValue 归 'all'，
        // 免得带着 'today' 落进时间轴分支（wxml 同步隐藏 filter 行）。
        ...(tab === 'verify' ? { filterValue: 'all' } : {}),
      });
      // 角色维度下推服务端（修「任务消失」）：切 tab 重新拉取，禁在旧页客户端筛
      this.loadAll(true);
      if (this.data.filterValue === 'today') this.loadToday();
    },

    onFilterChange(e: WechatMiniprogram.CustomEvent) {
      // 今日 = 独立数据源（time_scope=today 一次拉全时间轴）；逾期/全部 = 已加载集客户端视图。
      // 今日不再从分页已加载集客户端筛（跨页不全）——切到今日触发服务端拉全。
      const f = e.detail.value;
      this.setData({ filterValue: f });
      if (f === 'today') {
        this.loadToday();
      } else {
        this.applyFilter();
      }
    },

    /** 完成状态下拉切换（未完成 / 已完成 / 全部）——下推服务端重新拉取。
     *  s-picker：change 回传 [idx]，先收弹层。 */
    onStatusDropdownChange(e: WechatMiniprogram.CustomEvent) {
      this.setData({ showStatusPicker: false });
      const idx = Number(e.detail.value[0]);
      const opt = STATUS_DROPDOWN[idx];
      if (!opt || opt.value === this.data.statusFilter) return;
      this.setData({ statusDropdownValue: idx, statusFilter: opt.value, listItems: [], listPage: 1, listFinished: false, todayItems: [] });
      this.loadAll(true);
      if (this.data.filterValue === 'today') this.loadToday();
    },
    openStatusPicker() { this.setData({ showStatusPicker: true }); },
    closeStatusPicker() { this.setData({ showStatusPicker: false }); },

    /** 时间维度过滤（今日 / 逾期 / 全部）。
     *  今日视图 = 独立数据源 todayItems（time_scope=today 一次拉全）；
     *  逾期/全部 = 当前 tab + 完成态下已加载集客户端裁剪（角色与完成态已下推服务端）。 */
    applyFilter() {
      const f = this.data.filterValue;
      if (f === 'today') {
        this.setData({ viewItems: this.data.todayItems });
        this.updateFilterCounts();
        return Promise.resolve();
      }
      const afterStatus = this.data.listItems;

      let view: DecoratedTask[];
      if (f === 'all') view = afterStatus;
      else if (f === 'today') view = afterStatus.filter((it: DecoratedTask) => isToday(it.due_at));
      else if (f === 'overdue') view = afterStatus.filter((it: DecoratedTask) => it._overdue);
      else view = afterStatus;

      // 清单名不在实例契约里，先按需补拉目录（命中缓存即 0 请求），再一次写 viewItems + viewGroups，
      // 免得组头比卡片慢一拍、翻页时组名闪一次空。
      return this._ensureListNames(view).then(() => {
        this.setData({ viewItems: view, viewGroups: this.buildGroups(view) });
        this.updateFilterCounts();
      });
    },

    /**
     * 清单目录缓存（`team_id` → `{ 清单 id: 名称 }`）。
     * 只补「已加载任务里真的挂了清单、且该店还没缓存目录」的店，且限定在当前可见店集合内
     * ——他店目录服务端店围栏本就拒，白跑一次请求不如不跑。
     * 单店失败（越权/网络）不阻断出图：删掉占位，该店任务本次落「未分类」，下次重渲染再试。
     */
    _ensureListNames(items: DecoratedTask[]): Promise<void> {
      const inst = this as typeof this & Scratch;
      const d = this.data as typeof this.data & PickerData;
      const maps: Record<string, Record<string, string>> = inst._listNameMaps || (inst._listNameMaps = {});
      const visible = (d.teams || []).map((s: TeamRow) => String(s && s.id));
      const need: string[] = [];
      items.forEach((it) => {
        // 契约行 team_id/task_list_id 为 number 非空；端上保留 null/undefined/'' 防御比较，就地以宽型读取（运行时判据不变）
        const lid = it.task_list_id as number | string | null;
        if (lid === null || lid === undefined || lid === '') return;
        const sidRaw = it.team_id as number | string | null;
        const sid = String(sidRaw === null || sidRaw === undefined ? '' : sidRaw);
        if (!sid || maps[sid] || need.indexOf(sid) >= 0) return;
        if (visible.length > 0 && visible.indexOf(sid) < 0) return;
        need.push(sid);
      });
      if (need.length === 0) return Promise.resolve();
      return Promise.all(need.map((sid) => call('task.list.list', { team_id: sid })
        .then((r: TaskListDirOut) => { maps[sid] = indexListNames(r && r.lists); })
        .catch(() => { delete maps[sid]; }))).then(() => undefined);
    },

    /**
     * 按清单分组：组头＝清单名（全部店铺视角再加店名前缀，与卡片上的 `_teamName` 同口径），
     * 未挂清单、以及目录里查不到的（清单已软删——实例是快照，不回写）统一落「未分类」并恒末位。
     * 其余组保持任务在当前筛选下的出现顺序，触底翻页只追加、不重排。
     */
    buildGroups(items: DecoratedTask[]): { key: string; label: string; count: number; rows: DecoratedTask[] }[] {
      const inst = this as typeof this & Scratch;
      const maps: Record<string, Record<string, string>> = inst._listNameMaps || {};
      const byKey: Record<string, { key: string; label: string; rows: DecoratedTask[] }> = {};
      const order: string[] = [];
      items.forEach((it) => {
        const lid = it.task_list_id as number | string | null;
        const sidRaw = it.team_id as number | string | null;
        const sid = String(sidRaw === null || sidRaw === undefined ? '' : sidRaw);
        const name = (lid === null || lid === undefined || lid === '')
          ? ''
          : ((maps[sid] || {})[String(lid)] || '');
        const key = name ? `list-${sid}-${lid}` : 'none';
        if (!byKey[key]) {
          // 组头店名前缀直接取卡片上的同一个 `_teamName`（decorate 按 tab 判定）：两处前缀同源，
          // 并排展示时不会出现「卡上有店名、组头没有」。同组 rows 店内一致，取首行即可。
          const prefix = it._teamName ? `${it._teamName} · ` : '';
          byKey[key] = { key, label: name ? prefix + name : '未分类', rows: [] };
          order.push(key);
        }
        byKey[key].rows.push(it);
      });
      const groups: { key: string; label: string; count: number; rows: DecoratedTask[] }[] = [];
      for (const k of order) {
        if (k === 'none') continue;
        const g = byKey[k];
        if (!g) continue;
        groups.push({ key: g.key, label: g.label, count: g.rows.length, rows: g.rows });
      }
      if (byKey.none) {
        const g = byKey.none;
        groups.push({ key: g.key, label: g.label, count: g.rows.length, rows: g.rows });
      }
      return groups;
    },

    /** filter 胶囊角标：全部 = 当前作用域总数；今日 / 逾期 = 服务端同作用域全量统计。
     *  禁按 listItems（已加载页）累加——那会让角标随触底翻页一路变大。 */
    updateFilterCounts() {
      const updated = [...BASE_FILTER].map((opt) => {
        if (opt.value === 'today') return { ...opt, count: Number(this.data.todayCount) || 0 };
        if (opt.value === 'overdue') return { ...opt, count: Number(this.data.overdueCount) || 0 };
        if (opt.value === 'all') return { ...opt, count: Number(this.data.listTotal) || 0 };
        return opt;
      });
      this.setData({ filterList: updated });
    },

    // ========== 数据加载 ==========

    loadAll(reset = false) {
      const inst = this as typeof this & Scratch;
      // reset（切 tab/切店/下拉/新建后）= 新查询，不被在途分页阻塞；并发分页(reset=false)仍被拦截
      if (!reset && (this.data.listLoading || this.data.listFinished)) return Promise.resolve();
      // 自增请求序号：重置操作令在途旧请求回包被丢弃，避免跨 tab/跨店数据串味
      inst._listSeq = (inst._listSeq || 0) + 1;
      const seq = inst._listSeq;
      const page = reset ? 1 : (this.data.listPage || 0) + 1;
      this.setData({ listLoading: true });

      // 角色维度（tab）与完成态（status 下拉）下推服务端过滤+分页：
      // 客户端只拉第 1 页再筛会让排在后面的任务「消失」。
      // 「全店」tab 省略 relation（服务端 isAdmin 时返回当前店铺范围全员任务）。
      const params: WechatMiniprogram.IAnyObject = { page, page_size: PAGE_SIZE };
      if (this.data.tab === 'verify') {
        // 「待核验」tab：服务端按 status 收窄（管理态下跨店返回全量待核验）。
        // 不带 relation（待核验任务的责任人是员工，不是本人）与 completed（status 已定态）。
        params.status = 'submitted';
      } else {
        if (this.data.tab !== 'all') params.relation = this.data.tab;
        const sf = this.data.statusFilter;
        if (sf === 'completed') params.completed = true;
        else if (sf === 'incomplete') params.completed = false;
      }
      const teamId = this.currentTeamId();
      if (teamId) params.team_id = teamId;

      return call('task.list', params)
        .then((r: TaskListOut) => {
          // 过期回包直接丢弃（loading 由当前最新请求复位），避免跨 tab/跨店数据串味
          if (seq !== inst._listSeq) return;
          const rows = ((r && r.instances) || []).map((i: TaskInstance) => this.decorate(i));
          const total = (r && typeof r.total === 'number') ? r.total : 0;
          const prev: DecoratedTask[] = reset ? [] : this.data.listItems;
          const next = prev.concat(rows);
          this.setData({
            listItems: next,
            listLoading: false,
            listPage: page,
            listFinished: rows.length < PAGE_SIZE || next.length >= total,
            listTotal: total,
            overdueCount: Number((r && r.overdue_count) || 0),
            todayCount: Number((r && r.today_count) || 0),
          });
          // 分组出图是异步的（可能要补清单目录），把 promise 交回链路：
          // 调用方 await loadAll(true) 即拿到已分好组的数据（page-driven 用例依赖此）
          return this.applyFilter();
        })
        .catch((e: Error) => {
          if (seq !== inst._listSeq) return;
          this.setData({ listLoading: false });
          showToast({ title: (e && e.message) || '加载失败', icon: 'none' });
        });
    },

    loadTab(_tab: string, reset: boolean) {
      return this.loadAll(reset);
    },
    syncListData(_tab: string) {
      this.applyFilter();
    },

    /** 今日时间轴：time_scope=today 一次拉全（无分页，服务端 due_at 从早到晚），
     *  decorate 后入 todayItems，viewItems 由 applyFilter 渲染。加载态/失败 toast 与列表一致。 */
    loadToday() {
      const inst = this as typeof this & Scratch;
      if (this.data.todayLoading) return Promise.resolve();
      // 自增请求序号（独立于列表 _listSeq，今日视图是独立数据源）：重置操作令在途旧回包被丢弃
      inst._todaySeq = (inst._todaySeq || 0) + 1;
      const seq = inst._todaySeq;
      this.setData({ todayLoading: true });
      const params: WechatMiniprogram.IAnyObject = { time_scope: 'today' };
      if (this.data.tab !== 'all') params.relation = this.data.tab;
      const sf = this.data.statusFilter;
      if (sf === 'completed') params.completed = true;
      else if (sf === 'incomplete') params.completed = false;
      const teamId = this.currentTeamId();
      if (teamId) params.team_id = teamId;

      return call('task.list', params)
        .then((r: TaskListOut) => {
          // 过期回包直接丢弃（loading 由当前最新请求复位）
          if (seq !== inst._todaySeq) return;
          const rows = ((r && r.instances) || []).map((i: TaskInstance) => this.decorate(i));
          // 服务端已按 due_at asc 排序，前端再稳排一次（同日同刻以 id 兜底）
          rows.sort((a: DecoratedTask, b: DecoratedTask) => {
            const t = (parseTime(a.due_at) || 0) - (parseTime(b.due_at) || 0);
            if (t !== 0) return t;
            return String(a.id).localeCompare(String(b.id));
          });
          this.setData({
            todayItems: rows,
            todayLoading: false,
            todayCount: Number((r && r.today_count) || rows.length),
          });
          this.applyFilter();
        })
        .catch((e: Error) => {
          if (seq !== inst._todaySeq) return;
          this.setData({ todayLoading: false });
          showToast({ title: (e && e.message) || '加载失败', icon: 'none' });
        });
    },

    decorate(inst: TaskInstance): DecoratedTask {
      const completed = typeof inst.completed === 'boolean'
        ? inst.completed
        : (!!inst.completed_at || inst.status === 'verified' || inst.status === 'completed');
      const overdue = typeof inst.overdue === 'boolean'
        ? inst.overdue
        : (!completed && (() => {
          const due = parseTime(inst.due_at);
          return due !== null && due < Date.now();
        })());

      const assigneeIds = parseIds(inst.assignee_ids);
      const allIds = assigneeIds.length > 0 ? assigneeIds : (inst.assignee_id != null ? [String(inst.assignee_id)] : []);
      const completedBy = new Set(parseIds(inst.completed_by));
      const mode = Number(inst.mode);
      // 会签/或签是多人指派语义：单人任务不显示模式标签，逐个完成圈由 WXML 隐藏
      // （与行首整体完成圈重复）
      const single = allIds.length === 1;
      const modeText = single ? '' : (mode === 1 ? '会签' : (mode === 2 ? '或签' : ''));

      // 姓名以服务端 _assignee_names 优先（全店视角负责人可能不在本地 userMap，
      // 数字 ID 兜底仅防旧契约缺字段）；服务端按 assignee_ids 顺序返回，逐项取号对齐。
      const namesFromServer = Array.isArray(inst._assignee_names)
        ? inst._assignee_names.map((n) => (typeof n === 'string' || typeof n === 'number' ? String(n) : ''))
        : [];
      const _assigneeChips: AssigneeChip[] = allIds.map((id, i) => ({
        userId: id,
        name: (namesFromServer[i] || '').trim() || memberNameFromMap(id),
        done: completedBy.has(id),
      }));

      const doneCount = Array.from(completedBy).filter((id) => allIds.includes(id)).length;
      const _signProgressText = mode === 1 && allIds.length > 1
        ? `${doneCount}/${allIds.length}`
        : '';

      // 今日时间轴节点时刻：due_at 墙钟 'HH:mm'（服务端已排除 null，安全兜底 '--:--'）
      const _timeText = typeof inst.due_at === 'string' && inst.due_at.length >= 16
        ? inst.due_at.slice(11, 16)
        : '--:--';

      return Object.assign({}, inst, {
        _overdue: !!overdue,
        _completed: !!completed,
        _priClass: priInfo(inst.priority).cls || 'l',
        _assigneeChips,
        _modeText: modeText,
        _signProgressText,
        _singleAssignee: single,
        _timeText,
        // 全店视图多店混排，任务卡前缀店名（decorate 时按当前 tab 判定，单店视图留空不显示）
        _teamName: this.data.tab === 'all' ? this.teamNameOf(inst.team_id) : '',
      });
    },

    /** 由可见店列表反查店名（全店视图列表项展示用；查不到返回空串） */
    teamNameOf(teamId: unknown): string {
      const d = this.data as typeof this.data & PickerData;
      if (teamId == null || teamId === '') return '';
      const sid = String(teamId);
      const s = (d.teams || []).find((x: TeamRow) => String(x.id) === sid);
      return s ? s.name : '';
    },

    // ========== 跳转详情 / 新建 ==========

    goDetail(e: WechatMiniprogram.TouchEvent) {
      const id = e.currentTarget.dataset.id;
      const teamId = e.currentTarget.dataset.team || this.currentTeamId() || app.getTeamId();
      this.navTo(`/pages/task-detail/index?instance_id=${id}&team_id=${teamId}`);
    },

    /** 新建弹窗当前选中店 id；createTeamIdx 是 teams 下标（弹窗选择器 show-all=false，恒为具体店）。 */
    _createTeamId(): string | number {
      const d = this.data as typeof this.data & PickerData;
      const idx = this.data.createTeamIdx;
      const s = idx >= 0 ? d.teams[idx] : null;
      return s ? s.id : '';
    },

    openCreate() {
      const d = this.data as typeof this.data & PickerData;
      const teams = d.teams || [];
      if (!teams.length) {
        showToast({ title: '暂无可选团队', icon: 'none' });
        return;
      }
      // 弹窗内独立选店：列表在「全部店铺」（teamIdx=-1）时回落第一家具体店，
      // 不再要求先改列表筛选；建单后端要求具体店（负责人须为该店 active 成员）。
      const idx = d.teamIdx >= 0 ? d.teamIdx : 0;
      this.resetCreateForm();
      this.setData({ showCreate: true, createTeamIdx: idx });
      this.loadCreateMembers();
      // 隐藏 tabBar：本页为 Component 构造，s-modal 组件级兜底经 getCurrentPages() 取
      // 理由集语义下不再需要「延迟二次调用」（见 utils/tabbar-hide）。
      tabbarHide.hold(this, 'create-sheet', true);
    },

    /** 弹窗内切店 = 数据归属变化：人员候选/已选全部重置后按新店重拉（后端拒绝非本店成员指派）。 */
    onCreateTeamChange(e: WechatMiniprogram.CustomEvent<{ value: number }>) {
      const idx = Number(e.detail && e.detail.value);
      if (!Number.isInteger(idx) || idx < 0 || idx === this.data.createTeamIdx) return;
      this.setData({
        createTeamIdx: idx,
        memberOptions: [],
        assigneeIds: [],
        selectedAssigneeList: [],
        assigneeLoading: true,
      });
      this.loadCreateMembers();
    },

    closeCreate() {
      this.setData({ showCreate: false });
      tabbarHide.hold(this, 'create-sheet', false);
    },
    onCreateName(e: WechatMiniprogram.Input) { this.setData({ 'createForm.name': e.detail.value }); },

    resetCreateForm() {
      // 默认负责人由 loadCreateMembers 按 openid 命中本人席位后回填（members.id 域）；
      // 此处不预置 myId（users.id 域）——那是跨域值，落到人员列必被后端拒。
      const defaultAssignee: number[] = [];
      this.setData({
        createForm: { name: '', priority: 'P2', priLabel: '中', dueDate: '', dueTime: '17:00', description: '' },
        priIndex: 2,
        assigneeIds: defaultAssignee,
      });
      this.buildSelectedLists();
    },

    /** 打开新建 sheet / 弹窗切店时拉目标店在职成员作为候选（member.list 单店；过滤 active，排除 pending）。
     *  负责人候选随弹窗所选店走（非列表筛选店）；已选 id 须属于该店，否则默认「我」（须为该店成员），
     *  再否则留空强制手选——后端 task.create 拒绝非本店 active 成员指派。 */
    loadCreateMembers() {
      const teamId = this._createTeamId();
      if (!teamId) { this.setData({ memberOptions: [], assigneeLoading: false }); return; }
      this.setData({ assigneeLoading: true });
      // 直连 member.list（修正：全仓无 app.loadMemberList 实现，
      // 原分支在真机恒 falsy、在测试 harness 被 Proxy no-op 兜底恒真返回 undefined
      // → 成员永远拉空），两端口径一致
      call('member.list', { team_id: teamId })
        .then((r: MemberListOut) => {
          const members = ((r && r.members) || []).filter((m: MemberRow) => m && m.status === 'active' && m.user_id);
          const memberIds = new Set(members.map((m: MemberRow) => Number(m.user_id)));
          const validAssignees = (this.data.assigneeIds || []).filter((id: number) => memberIds.has(Number(id)));
          // 「我」的默认负责人＝**我的席位 id**（members.id 域）：按 openid 命中本人成员行。
          // ⚠️ 不能用 `this.data.myId`（users.id 域）——与人员列不同源，落到后端即
          // 「存在非本店成员，无法指派」（实测新建任务恒失败）。
          const myOpenid = String((app.globalData.user && app.globalData.user.openid) || '');
          const selfSeat = members.find((m) => myOpenid && String(m.openid || '') === myOpenid);
          const selfId = selfSeat ? Number(selfSeat.user_id) : 0;
          const nextAssignees = validAssignees.length > 0
            ? validAssignees
            : (selfId && memberIds.has(selfId) ? [selfId] : []);
          this.setData({
            memberOptions: members,
            assigneeIds: nextAssignees,
            assigneeLoading: false,
          });
          this.buildSelectedLists();
        })
        .catch(() => {
          // 拉人失败不阻断建单：负责人降级为「仅自己」（方案）
          // 拉人失败 ⇒ 没有成员行可依据 ⇒ 负责人留空（禁伪造一个 members.id 域的号：
          // users.id 域的值落到人员列会被后端判成「非本店成员」）。
          this.setData({ memberOptions: [], assigneeLoading: false });
          this.buildSelectedLists();
        });
    },

    /** 由 memberOptions 反查已选 user_id 对应的成员详情（WXML 展示 chips 用）。 */
    buildSelectedLists() {
      const opts = this.data.memberOptions || [];
      const pick = (ids: number[]) => {
        const set = new Set(ids.map(Number).filter(Boolean));
        return opts.filter((m: MemberOption) => set.has(Number(m.user_id))).map((m: MemberOption) => ({
          user_id: Number(m.user_id),
          name: m.display_name || m.nickname || '同事',
        }));
      };
      this.setData({
        selectedAssigneeList: pick(this.data.assigneeIds),
      });
    },

    // ===== 成员多选弹层 =====
    onOpenAssigneePicker() {
      this.setData({ showAssigneePicker: true });
    },
    onMemberConfirm(e: WechatMiniprogram.CustomEvent<{ value: number[] }>) {
      const ids = (e.detail && e.detail.value) || [];
      this.setData({ assigneeIds: ids });
      this.buildSelectedLists();
      this.setData({ showAssigneePicker: false });
    },
    onMemberCancel() {
      this.setData({ showAssigneePicker: false });
    },

    // ===== 优先级 / 截止时间 =====
    // s-picker：change 回传 [idx]
    onPriChange(e: WechatMiniprogram.CustomEvent) {
      const idx = Number(e.detail.value[0]);
      const option = PRIORITY_OPTIONS[idx];
      if (!option) return;
      this.setData({
        showPriPicker: false,
        priIndex: idx,
        'createForm.priority': option.value,
        'createForm.priLabel': option.label,
      });
    },
    openPriPicker() { this.setData({ showPriPicker: true }); },
    closePriPicker() { this.setData({ showPriPicker: false }); },
    onDueDateChange(e: WechatMiniprogram.CustomEvent) {
      this.setData({ 'createForm.dueDate': e.detail.value });
    },
    onDueChange(e: WechatMiniprogram.CustomEvent) {
      this.setData({ 'createForm.dueTime': e.detail.value });
    },
    onDescInput(e: WechatMiniprogram.Input) {
      this.setData({ 'createForm.description': e.detail.value });
    },

    /** 截止时间：日期 + 时间 → 'YYYY-MM-DD HH:mm:ss'（东八区；由用户已选+默认 17:00，时间须晚于当前）。 */
    buildDueAt() {
      const d = this.data.createForm.dueDate;
      if (!d) return null;
      const t = this.data.createForm.dueTime || '17:00';
      return `${d} ${t}:00`;
    },

    submitCreate() {
      const name = (this.data.createForm.name || '').trim();
      if (!name) { showToast({ title: '请填写任务名称', icon: 'none' }); return; }
      const assignees = this.data.assigneeIds;
      if (!Array.isArray(assignees) || assignees.length === 0) {
        showToast({ title: '请至少选择一位负责人', icon: 'none' });
        return;
      }
      if (this.data.creating) return;

      const dueAt = this.buildDueAt();
      if (dueAt) {
        const dueTs = new Date(`${dueAt.slice(0, 10)}T${dueAt.slice(11, 16)}:00+08:00`).getTime();
        if (!Number.isFinite(dueTs)) { showToast({ title: '截止时间格式错误', icon: 'none' }); return; }
        if (dueTs <= Date.now()) { showToast({ title: '截止时间不能早于现在', icon: 'none' }); return; }
      }

      this.setData({ creating: true });
      const payload: WechatMiniprogram.IAnyObject = {
        team_id: this._createTeamId() || this.currentTeamId() || app.getTeamId(),
        name,
        assignee_ids: assignees,
        priority: this.data.createForm.priority,
        client_token: `mp-task-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      };
      if (dueAt) payload.due_at = dueAt;
      if (this.data.createForm.description) payload.description = this.data.createForm.description;

      callOrToast('task.create', payload)
        .then((r: TaskCreateOut) => {
          this.setData({ creating: false, showCreate: false });
          this.resetCreateForm();
          showToast({ title: '已创建', icon: 'success' });
          this.loadAll(true);
          if (this.data.filterValue === 'today') this.loadToday();
          const instId = r && (r.instance_id || (r.instance && r.instance.id));
          if (instId) {
            const sid = this._createTeamId() || this.currentTeamId() || app.getTeamId();
            this.navTo(`/pages/task-detail/index?instance_id=${instId}&team_id=${sid}`);
          }
        })
        .catch(() => { this.setData({ creating: false }); });
    }
  }
});
