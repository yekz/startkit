// 统一审批中心：顶部两个 tab（待我审批 / 我发起的）+ 二级状态筛选（胶囊 chips）
// 审批类型筛选 tab 从 approval.registry 动态获取——新增审批类型 = 后端加注册表配置，前端零改动
const { call } = require('../../utils/request');
const navBehavior = require('../../utils/nav-behavior');
const themeBehavior = require('../../utils/theme-behavior');
const teamPickerBehavior = require('../../utils/team-picker-behavior');
const { DESC } = require('../../utils/canon-enums.generated'); // 枚举中文（canon 单一事实源，禁止手改）
const { STATUS_SLOT } = require('../../utils/canon-status-color.generated'); // status→s-tag 语义档（canon 单一事实源）
const shareBehavior = require('../../utils/share-behavior');
const tabbarHide = require('../../utils/tabbar-hide');
const app = getApp();

// 类型筛选默认值（registry 拉取完成前的 fallback；空数组时 onLoad 会自动拉）。
const KIND_FILTERS_FALLBACK: Array<{ key: string; label: string }> = [];

import type { ActionContract } from '@app/common';

// 回包型单源＝契约派生（禁手抄 DTO）。
// approval.center 契约 out 未声明 admin_kinds（新后端键，端上按 Array.isArray 探测）→ 局部交叉声明，探测逻辑原样保留。
type ApprovalCenterOut = ActionContract['approval.center']['out'] & { admin_kinds?: unknown };
// 列表行＝契约派生（strictNullChecks 关：行 status 声明的 string|null 在型面即 string，动态取键合法）
type ApprovalCenterRow = ApprovalCenterOut['items'][number];
// s-picker 类型筛选候选（kindOptions 袋的形态：[{ label, value }]）
type KindOption = { label: string; value: string };

// 状态 → 中文 + s-tag 语义态（四态）。
// 统一引擎的审批任务状态无 canon 枚举源（时即如此），文案在此手写；
// 色档改走 s-tag 通用语义档（approval 槽）。
const _AT = STATUS_SLOT.approval_task_status || STATUS_SLOT.task_instance_status || {};
// 落型 Record<string,…>＝允许按行状态动态取键（无 canon 源的 done 等键并存），值面零改动
const KIND_MAP: Record<string, string> = {};
const STATUS_MAP: Record<string, { text: string; tag: string }> = {
  pending: { text: '待审批', tag: _AT.pending },
  approved: { text: '已通过', tag: _AT.approved },
  done: { text: '已完成', tag: _AT.approved },
  rejected: { text: '已驳回', tag: _AT.rejected },
  cancelled: { text: '已撤回', tag: _AT.cancelled },
  withdrawn: { text: '已撤销', tag: _AT.cancelled },
};

// 金额格式化（千分位 + 两位小数，无符号；s-approval-card 自带 ¥）。
function formatAmountApproval(n: number | string) {
  const num = Number(n) || 0;
  return num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// 统一状态筛选（所有 scope 通用：待处理/已完成/全部；默认待处理）
const FILTER_OPTIONS = [
  { key: 'pending', label: '待处理' },
  { key: 'done', label: '已完成' },
  { key: 'all', label: '全部' },
];

// 基础 tab（「全店待办」仅 owner/manager/审批权限可见，load 后按 is_admin 动态追加）
const BASE_TABS = [
  { key: 'todo', label: '待我审批' },
  { key: 'initiated', label: '我发起的' },
];

/** 请求序号（竞态丢弃锚）：实例私有暂存，不进 `data`（避免响应式污染）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = { _loadSeq: number };

Component({
  behaviors: [shareBehavior, navBehavior, themeBehavior, teamPickerBehavior],
  // 请求序号守卫（补；load() 内递增）：Component Options 类型无自定义实例属性索引签名，
  // 故不写在选项里，统一经 load() 内的 `inst._loadSeq` 读写（`inst`＝本文件 Scratch 交叠型）——不进 data，避免响应式污染。
  data: {
    teamId: '',
    tab: 'todo', // todo=待我审批 / initiated=我发起的 / all=全店待办（admin-only）
    tabIndex: 0, // s-tabs 选中下标（0=todo / 1=initiated / 2=all）
    status: 'pending', // 统一状态筛选：pending/done/all；默认待处理
    kind: 'all', // 类型筛选：all ∪ approval.registry 下发的 kind
    kindIndex: 0, // picker 选中下标（kindOptions 里的下标，默认 0=全部）
    tabList: BASE_TABS.map((t) => ({ label: t.label, count: 0 })), // s-tabs 格式
    kindOptions: [] as KindOption[], // picker 格式：[{ label: '全部', value: 'all' }, ...]
    showKindPicker: false, // s-picker 弹层可见性
    filterOptions: FILTER_OPTIONS.map((f) => ({ label: f.label, value: f.key })), // s-filter 格式
    items: [] as ApprovalCenterRow[],
    loading: false,
    // 发起弹层（s-action-sheet）：替换 wx.showActionSheet 原生弹窗（原弹窗无毛玻璃）
  },
  methods: {
    async onLoad(query: Record<string, string | undefined>) {
      // 1. 先拉注册表——审批类型筛选 tab 完全由后端驱动
      let kindList = KIND_FILTERS_FALLBACK;
      try {
        // 越键收敛：approval.registry 的 handler（ApprovalCenterController
        //   registry({ response })）完全不读 body——原 { team_id } 是死键（越键闸点名位点），摘除。
        const r = await call('approval.registry', {});
        // call() resolve 的已是解包后载荷（data 本体），不是 {code,data} 信封
        if (Array.isArray(r) && r.length > 0) {
          kindList = r.map((c) => ({ key: c.kind, label: c.label }));
        }
      } catch (e) {
        // registry 拉取失败（后端未部署）→ 用 fallback，不阻断页面
      }
      // s-filter 格式：[{ label: '全部', value: 'all' }, ...]
      const kindOptions = [{ label: '类型', value: 'all' }, ...kindList.map((f) => ({ label: f.label, value: f.key }))];

      // 2. 换班为必须功能，常显

      let kind = 'all';
      let kindIndex = 0;
      const qKind = query && query.kind;
      if (qKind && kindOptions.some((o) => o.value === qKind)) {
        kind = qKind;
        kindIndex = kindOptions.findIndex((o) => o.value === qKind);
      }
      const tabKey = query && query.tab;
      let tab = 'todo';
      let tabIndex = 0;
      if (tabKey && BASE_TABS.some((t) => t.key === tabKey)) {
        tab = tabKey;
        tabIndex = BASE_TABS.findIndex((t) => t.key === tabKey);
      }
      // status 筛选（支持 query.status 直达，默认 pending）
      const qStatus = query && query.status;
      const status = qStatus && ['pending', 'done', 'all'].includes(qStatus) ? qStatus : 'pending';
      this.setData({ kindOptions, kind, kindIndex, tab, tabIndex, status });

      // onLoad 异步加载 kindOptions；若工作台入口已挂起 pendingApprovalFilter，
      // onShow 会因 kindOptions 未就绪而 defer 到此消费（首次进入筛选不生效）
      const pending = app.globalData.pendingApprovalFilter;
      if (pending) {
        app.globalData.pendingApprovalFilter = null;
        this.applyPendingFilter(pending);
      }
      this.load();
    },

    /** 消费工作台挂起的筛选参数（kind + tab）。kindOptions 必须已就绪。 */
    applyPendingFilter(pending: { kind?: string; tab?: string }) {
      const newTab = pending.tab && (BASE_TABS.some((t) => t.key === pending.tab) || pending.tab === 'all') ? pending.tab : 'todo';
      const tabIndex = newTab === 'all' ? 2 : BASE_TABS.findIndex((t) => t.key === newTab);
      const patch: {
        tab: string;
        tabIndex: number;
        status: string;
        items: ApprovalCenterRow[];
        kind?: string;
        kindIndex?: number;
      } = {
        tab: newTab,
        tabIndex,
        status: 'pending',
        items: [],
      };
      if (pending.kind) {
        const kindOpt = this.data.kindOptions.find((o: KindOption) => o.value === pending.kind);
        if (kindOpt) {
          patch.kind = pending.kind;
          patch.kindIndex = this.data.kindOptions.indexOf(kindOpt);
        }
      }
      this.setData(patch);
    },

    onShow() {
      // tabBar 选中态：官方推荐——页面 onShow 用 tab key 主动对齐（避免索引错位/竞态）
      const tb = this.getTabBar && this.getTabBar();
      if (tb && tb.markActive) tb.markActive('approval');
      this.setData({ teamId: app.getTeamId() });
      // 店铺筛选器初始化（showAll=true：老板可选「全部店铺」跨店聚合）
      this.initTeamPicker({ showAll: true, initialTeamId: app.getTeamId() });
      // switchTab 不支持带参 → 全局挂起筛选通道
      const pending = app.globalData.pendingApprovalFilter;
      // 首次进入 onLoad 还在异步拉 kindOptions：defer pending 应用和 load() 给 onLoad 统一处理
      if (this.data.kindOptions.length === 0) return;
      if (pending) {
        app.globalData.pendingApprovalFilter = null;
        this.applyPendingFilter(pending);
      }
      this.load();
    },

    // kind picker（s-picker）：change 回传 [idx]
    onKindPickerConfirm(e: WechatMiniprogram.CustomEvent<{ value: (number | string)[] }>) {
      this.setData({ showKindPicker: false });
      const idx = Number(e.detail.value[0]);
      const opt = this.data.kindOptions[idx];
      if (!opt) return;
      if (opt.value === this.data.kind && idx === this.data.kindIndex) return;
      this.setData({ kind: opt.value, kindIndex: idx, items: [] });
      this.load();
    },
    openKindPicker() { this.setData({ showKindPicker: true }); },
    closeKindPicker() { this.setData({ showKindPicker: false }); },

    onScopeChange(e: WechatMiniprogram.CustomEvent<{ index: number }>) {
      const idx = Number(e.detail.index); // s-tabs 返回选中下标
      const allAllowed = this.data.tabList.length >= 3; // admin 才有「全店待办」
      const keys = ['todo', 'initiated', ...(allAllowed ? ['all'] : [])];
      const tab = keys[idx] || 'todo';
      if (tab === this.data.tab) return;
      // 切 scope 重置默认：状态统一待处理
      this.setData({ tab, tabIndex: idx, status: 'pending', items: [] });
      this.load();
    },
    onFilterChange(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const status = e.detail.value;
      if (status === this.data.status) return;
      this.setData({ status, items: [] });
      this.load();
    },

    // 店铺筛选变更（team-picker-behavior 钩子）：重载列表
    _onTeamChanged() {
      this.setData({ items: [] });
      this.load();
    },

    load() {
      const inst = this as typeof this & Scratch;
      const seq = (inst._loadSeq = (inst._loadSeq || 0) + 1);
      this.setData({ loading: true });
      // 请求序号守卫：快速切 tab/筛选时旧请求可能后返回覆盖新结果
      // （A3 竞态：status=all 的响应盖掉 status=approved → 列表混入错误状态）
      // 注意不可用 ++this._loadSeq 裸写：顶层属性未初始化时为 undefined → NaN，全被当过期丢弃
      const data: WechatMiniprogram.IAnyObject = {};
      // 店铺筛选：currentTeamId() 空串=全部店铺（不传 team_id，后端按所有可见店跨店聚合），否则单店
      const sid = this.currentTeamId();
      if (sid) data.team_id = Number(sid);
      // 类型筛选：仅具体类型透传（'all' 不传，后端空串=不过滤）
      if (this.data.kind !== 'all') data.kind = this.data.kind;
      // scope 分派：后端已支持 scope=all / scope=initiated 按前端 status 过滤；scope=todo 也按 status 过滤
      // status='all' 也透传（后端 feStatus 默认 'pending'，不传 = 只返回 pending，'all' 语义不生效）
      if (this.data.tab === 'initiated') {
        data.scope = 'initiated';
        if (this.data.status) data.status = this.data.status;
      } else if (this.data.tab === 'all') {
        data.scope = 'all';
        if (this.data.status) data.status = this.data.status;
      } else {
        data.scope = 'todo';
        if (this.data.status) data.status = this.data.status;
      }
      call('approval.center', data)
        .then((r: ApprovalCenterOut) => {
          if (seq !== inst._loadSeq) return; // 竞态：后续 load() 已覆盖，丢弃旧结果
          // 换班功能关闭：列表过滤掉 swap 记录（数据保留后端，不展示）
          const list = r.items || [];
          // scope → tabList 映射（s-tabs 格式：[{label, count}]）
          // 全店 tab 展示依据 = 后端 admin_kinds（该用户对哪些审批类型具备全店可见权限，
          // 与详情守卫同源；后端已按 kind 真过滤，前端只决定 tab 是否出现）。
          // 兼容：旧后端无 admin_kinds 字段时回退 is_admin。
          const adminKinds: string[] = Array.isArray(r.admin_kinds) ? r.admin_kinds : [];
          const showAllTab = adminKinds.length > 0 || (r.is_admin && !Array.isArray(r.admin_kinds));
          const base: { key: string; label: string }[] = BASE_TABS.slice();
          if (showAllTab) base.push({ key: 'all', label: '全部' });
          const counts = r.counts || { todo: 0, all: 0 };
          // 同步 tabBar 审批角标（待我审批数）
          const tb = this.getTabBar && this.getTabBar();
          if (tb && tb.setApprovalBadge) tb.setApprovalBadge(counts.todo || 0);
          const tabList = base.map((t) => ({
            label: t.label,
            count: t.key === 'all' ? counts.all : (t.key === 'todo' ? counts.todo : 0),
          }));
          // tabIndex 对齐 tab 状态（admin 降级时确保 index 不越界）
          const keys = base.map((t) => t.key);
          let newTabIndex = keys.indexOf(this.data.tab);
          if (newTabIndex < 0) newTabIndex = 0;
          newTabIndex = Math.min(newTabIndex, tabList.length - 1);
          this.setData({
            items: list.map((it, idx) => {
              const statusMap = STATUS_MAP;
              // 契约行 status 含 null（strictNullChecks 下不能当索引）→ 就地 as string（转译擦除＝零值面）
              const sm = statusMap[it.status as string] || { text: it.status, tag: 'default' };
              const title = it.title || it.kind;
              return { ...it,
                _fields: it.fields || [],
                _title: title,
                _kindText: KIND_MAP[it.kind] || it.kind,
                _subtitle: [it.team_name, it.member_name].filter(Boolean).join(' · '),
                _statusText: sm.text, _tagStatus: sm.tag, _colorIndex: idx % 4,
                _personChar: it.member_name ? String(it.member_name).charAt(0) : '',
                _applicantId: it.member_id || '',
                _chainProgressText: (function(){
                  const ct = it.chain_total, cns = it.current_node_seq;
                  if (ct == null || ct <= 1) return '';
                  return cns == null ? `${ct}节点·已走完` : `审批中 ${cns}/${ct}`;
                })(),
              };
            }),
            tabList,
            tabIndex: newTabIndex,
          });
        })
        .catch(() => {
          // 过期请求的失败不得清空已渲染的新列表（守卫与 then 侧同源）
          if (seq !== inst._loadSeq) return;
          this.setData({ items: [] });
        })
        .then(() => {
          // loading 收尾同守卫：过期请求不得替新请求关掉 loading
          if (seq === inst._loadSeq) this.setData({ loading: false });
        });
    },

    onTap(e: WechatMiniprogram.CustomEvent) {
      const { kind, id, team } = e.currentTarget.dataset;
      const teamId = team || this.data.teamId;
      // 统一跳审批详情页（approval/detail 按 kind＋id 取单；kind 由 approval.registry 下发）
      if (kind) this.navTo(`/pages/approval/detail?team_id=${teamId}&kind=${kind}&id=${id}`);
    },


    // 空操作：拦截 actions 区空白处点击冒泡到卡片（卡片整体 tap 跳详情）
    noop() {},
  }
});
