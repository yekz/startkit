// 店铺选择 Behavior：s-team-picker 页级复用
//
// app.globalData.teams（auth.login 缓存注入，含 my_role）取 active 店做店间切换。
//   - 默认选中主店（primaryTeamId），不可达时回退首个可见店
//   - onTeamChange 转发 s-team-picker change（钩子 _onTeamChanged 由页面实现重载）
//   - currentTeamId()：'' = 全部（仅 showAll=true 且老板时可达，后端须支持聚合）
//
//   behaviors: [teamPickerBehavior, ...]
//   onLoad/onShow: this.initTeamPicker({ showAll: true, initialTeamId: q.team_id || '' })
//   wxml s-navbar slot=left 挂 <s-team-picker>；json 注册组件
//   load() 内 const sid = this.currentTeamId();（空串时按页面契约决定是否传 team_id）
const app = getApp();

interface TeamRow {
  id: string | number;
  name: string;
  [k: string]: unknown;
}

// onTeamChange 转发的页面侧重载钩子 _onTeamChanged 由宿主页面实现、不在本 behavior 声明内。
// noImplicitThis 下 this._onTeamChanged 解析为 never → 「not callable」，以文件局部交叠型 self
// 收口（纯类型层，运行期 typeof 守卫原样保留；别名一律叫 self）。
type TeamPickerScratch = { _onTeamChanged?: (idx: number) => void };

module.exports = Behavior({
  data: {
    teams: [] as TeamRow[],
    teamIdx: -1,   // -1 = 全部（仅 showAll 时可达）
    isOwner: false,
    spShowAll: false, // 弹层是否含"全部店铺"首行（仅后端支持聚合的页面开）
  },
  methods: {
    /**
     * 店铺 id 归一为可比较字符串。
     *
     * 后端主键已 INTEGER 化，同一 id 在不同入口形态不一：
     * 后端/缓存给 number（1）、页面 query 给 string（'1'）、缺省给 undefined。
     * 直接 `.trim()` 在 number 上会 TypeError（数字 1 是真值，不回落空串）。
     */
    _normTeamId(v: unknown): string {
      return v == null ? '' : String(v).trim();
    },

    /**
     * 初始化店铺选择器：注入可见店 + 定位默认选中店。
     * @param {object} opts { showAll?: boolean, initialTeamId?: string|number }
     * @returns {Promise<boolean>} 是否有可用店
     */
    initTeamPicker(opts: { showAll?: boolean; initialTeamId?: string | number } = {}) {
      const showAll = !!opts.showAll;
      const initial = this._normTeamId(opts.initialTeamId);
      const teams = (app.globalData.teams || []).filter((s: TeamRow) => s.status === 'active');
      if (!teams.length) {
        this.setData({ teams: [], teamIdx: -1, isOwner: false, spShowAll: showAll });
        return Promise.resolve(false);
      }
      const isOwner = teams.some((s: TeamRow) => s.my_role === 'owner');
      // spShowAll 取 showAll && isOwner：非 owner 即使页面传了 showAll=true 也不显示「全部店铺」
      // —— 非 owner 没有跨店聚合权限，选「全部」语义上是假选项。
      const effectiveShowAll = showAll && isOwner;
      // owner 默认选中「全部店铺」（teamIdx=-1），但仅限页面支持跨店聚合（effectiveShowAll）
      // owner 落 -1 会让 currentTeamId()='' → 后端 400「缺少店铺 ID」，故回落到主店/首店。
      // 非 owner 按 primaryTeamId → getTeamId → 第一个可见店 回退。
      let teamIdx: number;
      if (isOwner && effectiveShowAll && !initial) {
        teamIdx = -1;
      } else {
        const primary =
          initial || this._normTeamId(app.globalData.primaryTeamId) || this._normTeamId(app.getTeamId());
        const idx = teams.findIndex((s: TeamRow) => this._normTeamId(s.id) === primary);
        teamIdx = idx >= 0 ? idx : (teams.length ? 0 : -1);
      }
      // 非 owner 不应该 teamIdx=-1（无法选择「全部」），修正到首个可见店
      if (!isOwner && teamIdx < 0 && teams.length) teamIdx = 0;
      this.setData({ teams, teamIdx, isOwner, spShowAll: effectiveShowAll });
      return Promise.resolve(true);
    },

    /** s-team-picker change → 更新选中下标 + 钩子重载（子类实现 _onTeamChanged）。 */
    onTeamChange(e: { detail: { value: number } }) {
      const self = this as typeof this & TeamPickerScratch;
      const idx = Number(e.detail.value);
      if (idx === self.data.teamIdx) return;
      self.setData({ teamIdx: idx });
      if (typeof self._onTeamChanged === 'function') self._onTeamChanged(idx);
    },

    /** 当前筛选店 id；teamIdx<0（全部）返回 ''。 */
    currentTeamId() {
      if (this.data.teamIdx < 0) return '';
      const s = this.data.teams[this.data.teamIdx];
      return s ? s.id : '';
    },

    /**
     * 出参 team_ids：'all'＝本人全部可见店；单店＝[id]（非法 id 回 'all'，由服务端白名单兜底）。
     */
    teamIdsArg(): 'all' | number[] {
      const sid = this.currentTeamId();
      const n = Number(sid);
      return sid !== '' && Number.isInteger(n) && n > 0 ? [n] : 'all';
    },
  },
});