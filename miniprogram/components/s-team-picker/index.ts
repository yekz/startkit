//
// 语义：左上角「当前店名 ▾」——点店名 → s-picker 底部弹层选店；
//       弹层首行 = 「全部店铺」（showAll=true 时出现，value=-1），其后为各可见店。
// 对外契约：
//   - teams:   可见店数组（[{ id, name, ... }]；页面行权后传入，组件不做网络请求）
//   - value:    当前选中值（-1 = 全部/未选；其余 = teams 下标）
//   - showAll:  弹层是否含「全部店铺」首行（true 时 value=-1 表示全店）
//   - allLabel: 「全部」文案（默认「全部店铺」——原「全部可见店铺」）
//   - subLabel: 弹层「全部」下方副文案（默认「仅显示你有权限的店铺」，提示可见性收敛）
//   - change:   用户选店/选全部 → { value: idx }，idx=-1 表示全部；页面据此 setData + 重新查询
//   - 不发起任何 call action（纯展示+回调），handler 均在组件内部，不产生页面级 ratchet 欠账。
const __sDebugBehavior_SPicker = require('../_s-debug-behavior/index');

type TeamRow = { id: string | number; name: string; [k: string]: unknown };

Component({
  behaviors: [__sDebugBehavior_SPicker],
  properties: {
    teams: { type: Array, value: [] as TeamRow[] },
    value: { type: Number, value: -1 },
    showAll: { type: Boolean, value: false },
    allLabel: { type: String, value: '全部店铺' },
    subLabel: { type: String, value: '仅显示你有权限的店铺' },
  },
  data: {
    sheetOpen: false,
    teamOptions: [] as { label: string; value: number }[], // 弹层选项：首行「全部」+ 各店
    displayName: '', // 当前展示店名（由 value/teams/showAll 派生，WXML 不能调方法）
  },
  observers: {
    'teams, value, showAll, allLabel'(teams: TeamRow[], value: number, showAll: boolean, allLabel: string) {
      const list = teams || [];
      const idx = typeof value === 'number' ? value : -1;
      // 单店时隐藏「全部」：唯一可见店下「全部=该店」无切换意义（参考 admin-web teams.length>1 先例）。
      // 注意保持 list.length>1 才渲染全部，但 value=-1（全部模式）在单店下回落到该店下标 0，
      // 避免「单店 + 全部选中」显示成空「选择店铺」。
      const effShowAll = !!(showAll && list.length > 1);
      const effIdx = (idx < 0 && list.length === 1) ? 0 : idx;
      const opts: { label: string; value: number }[] = [];
      if (effShowAll) opts.push({ label: allLabel || '全部店铺', value: -1 });
      list.forEach((s, i) => opts.push({ label: s.name, value: i }));
      // 展示名：-1 且有全部 → allLabel；-1 无全部 → 「选择店铺」；否则店名
      let displayName = '';
      if (effIdx < 0) displayName = effShowAll ? (allLabel || '全部店铺') : '';
      else displayName = (list[effIdx] && list[effIdx].name) || '';
      this.setData({ teamOptions: opts, displayName });
    },
  },
  methods: {
    // 点「胶囊」→ 打开底部弹层选店。
    // tabBar 显隐由弹层底座 s-modal 组件级自动控制（#58：getCurrentPages 取页面实例，
    // center=false 底部弹层 visible 自动占一份隐藏理由，见 utils/tabbar-hide）。
    // 组件实例无 getTabBar()（仅页面实例有），组件内直接调用无效，故不在此处理。
    openSheet() {
      this.setData({ sheetOpen: true });
    },
    closeSheet() {
      this.setData({ sheetOpen: false });
    },

    // s-picker change → 按选项 value 上抛（首行全部 → -1）；picker 自带 autoClose，这里兜底关闭
    onSheetChange(e: WechatMiniprogram.CustomEvent<{ value: number[] }>) {
      const itemIdx = Number(e.detail.value[0]);
      const opt = this.data.teamOptions[itemIdx];
      const val = opt ? opt.value : -1;
      this.closeSheet();
      this.triggerEvent('change', { value: val });
    },
  },
});