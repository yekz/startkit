const themeTeam = require('../utils/theme');
// require 类型化：签名单源 = utils/request 的 RequestFns（含契约类型化重载；裸 require 返回 any 会让回包回调丢型）
const { call } = require('../utils/request') as RequestFns;
const { resolveStaticUrl } = require('../config');
const tabbarHide = require('../utils/tabbar-hide');
const { TAB_ICONS } = require('./tab-icons');
import { svgToDataUri } from '../utils/svg-data-uri';
import type { RequestFns } from '../utils/request';

// 视图模型从契约 out 派生（单源，禁手抄字段）；TabItem = data.list 行形（含 iconFailed 兜底标记）。
type TabItem = {
  pagePath: string;
  text: string;
  key: string;
  count?: number;
  dot?: boolean;
  icon: string;
  /** 联名 IP 图加载失败已回退线性 SVG 的标记（onIconError 防重复触发）。 */
  iconFailed?: boolean;
};

/** 实例私有暂存（防连点游标 / 图标刷新回调），不进 `data`（避免响应式污染）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染定死）。 */
type Scratch = { _lastTap: number; _refreshIcons: () => void; _onTheme: () => void };

// 底部导航图标色：跟随各主题 --td-tab-bar-item-*-color（theme.ts tabActive/tabInactive）。
// 原写死 active=品牌红 #EF3340 → signal-ink 等黑导航主题激活图标错显品牌红，
// 现改为按主题取激活色（signal-ink/暖霞=黑、红夜/黑曜=提亮粉、红白/暖白=品牌红），inactive 亦按主题。
// 兼容缺省：未配 tabActive 的主题回退品牌红（深浅背景均可读），未配 tabInactive 回退次级灰。
const BRAND = '#EF3340';

function tabIconColor(active: boolean, def: { tabActive?: string; tabInactive?: string }): string {
  if (active) return def.tabActive || BRAND;
  return def.tabInactive || '#595A5C';
}

// 微信 <image> 不支持本地 .svg 路径，但支持 base64 SVG data URI；
// 故把线性图标源按主题色替换 currentColor 后内联编码，使图标跟随主题变色。
// 编码实现＝utils/svg-data-uri 单源（收归前本文件自写一份 `charCodeAt(i) & 0xff`
//   latin1 版；本图标源 custom-tab-bar/tab-icons.ts 现查纯 ASCII，两种编码对 ASCII 逐字节同解，
//   故换入口不改一字节输出。禁在本文件再复写）。

// SVG data URI 缓存：key = tabKey + ':' + isActive，value = 编码后的 data URI。
// 主题颜色稳定期间同一 key 结果不变，避免 markActive/show/onTap 等多处重复
// resolveList 时每次都跑 Uint8Array + arrayBufferToBase64 的 native 编码。
// 主题切换（themeTeam.onThemeChange）时 clearSvgCache 清掉。
const _svgCache = new Map<string, string>();
function clearSvgCache() { _svgCache.clear(); }

/** 非联名主题（及联名图加载失败时）的线性图标：内联 SVG 按主题色替换 currentColor。 */
function linearIcon(key: string, isActive: boolean, def: { tabActive?: string; tabInactive?: string }): string {
  const ck = key + ':' + (isActive ? '1' : '0');
  const cached = _svgCache.get(ck);
  if (cached !== undefined) return cached;
  const src = TAB_ICONS[key];
  const out = src ? svgToDataUri(src.replace('currentColor', tabIconColor(isActive, def))) : '';
  _svgCache.set(ck, out);
  return out;
}

// ── 联名主题 tab 图标的本地持久缓存（主题资源外置） ──
// 联名 IP 图已移出小程序包（存 server/public/mp/themes/**，URL 带内容 hash）。
// tabbar 是首屏常驻组件，纯网络图会带来「首次冷启动空白 + 离线不可用」两个问题，
// 故用 wx.downloadFile + saveFile 落 USER_DATA_PATH，以「URL（含 hash）」为 key 记 storage：
//   命中 → 直接给 <image> 本地路径（零延迟、离线可用）
//   未命中 → 先用网络 URL 渲染（尽快出图），同时异步下载落盘，下次启动即走本地
// 换图 → 内容 hash 变 → URL 变 → key 变，自动失效重下，无需手动清缓存。
const ICON_CACHE_KEY = 'mpTabIconCache:v1';
const ICON_CACHE_MAX = 80; // 10 主题 × 5 槽位 = 50，留余量；超出按插入顺序淘汰，防 storage 无限膨胀
let _iconCache: Record<string, string> | null = null;
const _iconPending = new Set<string>();

function loadIconCache(): Record<string, string> {
  if (_iconCache) return _iconCache;
  let raw: unknown = null;
  try { raw = wx.getStorageSync(ICON_CACHE_KEY); } catch (e) { raw = null; }
  _iconCache = (raw && typeof raw === 'object') ? (raw as Record<string, string>) : {};
  return _iconCache;
}
function putIconCache(url: string, localPath: string) {
  const c = Object.assign({}, loadIconCache());
  c[url] = localPath;
  const keys = Object.keys(c);
  if (keys.length > ICON_CACHE_MAX) keys.slice(0, keys.length - ICON_CACHE_MAX).forEach((k) => { delete c[k]; });
  _iconCache = c;
  try { wx.setStorageSync(ICON_CACHE_KEY, c); } catch (e) { /* storage 满/不可用时降级为纯网络加载 */ }
}
/** 取该网络图当前可渲染地址：命中本地缓存 → 本地路径；否则网络 URL（并异步落盘）。 */
function iconSrc(url: string): string {
  const cached = loadIconCache()[url];
  return cached || url;
}
/** 并发预取未缓存的图标；每落盘一张回调一次 onReady（调用方据此刷新 list，sync 内部去重）。 */
function ensureIconCached(urls: string[], onReady: () => void) {
  urls.forEach((u) => {
    if (!u || _iconPending.has(u) || loadIconCache()[u]) return;
    _iconPending.add(u);
    wx.downloadFile({
      url: u,
      success: (res) => {
        if (!res || res.statusCode !== 200 || !res.tempFilePath) { _iconPending.delete(u); return; }
        wx.getFileSystemManager().saveFile({
          tempFilePath: res.tempFilePath,
          success: (sv) => {
            _iconPending.delete(u);
            if (sv && sv.savedFilePath) { putIconCache(u, sv.savedFilePath); onReady(); }
          },
          fail: () => { _iconPending.delete(u); },
        });
      },
      fail: () => { _iconPending.delete(u); },
    });
  });
}
/** 预取当前主题的联名图标（非联名主题无网络图，直接返回）。 */
function prefetchThemeIcons(refresh: () => void) {
  const def = themeTeam.getThemeDef(themeTeam.getTheme());
  if (!def.tabIcons || !def.tabIcons.length) return;
  const urls: string[] = [];
  def.tabIcons.forEach((raw: string) => {
    const u = resolveStaticUrl(raw);
    if (u) urls.push(u);
  });
  ensureIconCached(urls, refresh);
}

// 4 个 tab 基础定义（key 用于页面 markActive 定位与角标写入，不参与图标映射；count/dot 为可选角标字段）
//   槽位映射（tabIcons[i]）自动跟随，历史 5 tab 形态见 git。
const TABS: { pagePath: string; text: string; key: string; count?: number; dot?: boolean }[] = [
  { pagePath: 'pages/workbench/workbench', text: '工作台', key: 'workbench' },
  { pagePath: 'pages/task/index/index', text: '待办', key: 'task', count: 0 }, // count 由 fetchTaskBadge 接真数（我负责的全部未完成 ＋ 待核验，跨可见店）
  { pagePath: 'pages/approval/index', text: '审批', key: 'approval', count: 0 },
  { pagePath: 'pages/mine/mine', text: '更多', key: 'more', count: 0 }, // count = wifi 待审核 + 库存提醒（双计数器合并）
];

// 按当前主题解析 tab 图标：联名主题用各自 IP 元素图（PNG），非联名主题回退线性 SVG 图标。
// 联名图标按「槽位」映射：tabIcons[i] 即第 i 个 tab 的 IP 图（1.png~5.png），
// 非联名主题：SVG 源（tab-icons.ts）按主题色内联编码为 data URI，active=品牌红、inactive=次级灰，跟随主题；
// 联名主题只有一套 IP 图，选中/未选中靠 CSS opacity+grayscale 区分。
function resolveList(selected?: number): TabItem[] {
  const themeId = themeTeam.getTheme();
  const def = themeTeam.getThemeDef(themeId);
  const sel = selected !== undefined ? selected : 0;
  return TABS.map((t, i) => {
    const isActive = i === sel;
    let icon: string;
    // 联名主题：按槽位取 IP 图（数组下标 = tab 序），缺位（长度不足/未配置）回退线性 SVG
    // IP 图已移出小程序包 → 存 server/public（canon 值 = /mp/themes/...?v=<内容hash>），
    //   须拼 apiBase；命中本地持久缓存则直接用本地路径（离线可用）。加载失败由 onIconError 兜底。
    if (def.tabIcons && def.tabIcons[i]) {
      const url = resolveStaticUrl(def.tabIcons[i]);
      icon = url ? iconSrc(url) : linearIcon(t.key, isActive, def);
    } else if (t.key === 'workbench') {
      // 工作台默认图标换成项目 logo（品牌锚点，含选中态品牌色经 CSS 灰度/原色切换）
      // 留在包内：首屏关键路径 + 品牌锚点，不网络化
      icon = '/assets/logo.png';
    } else {
      // 非联名：线性 SVG 内联为 data URI，按主题色渲染（active=品牌红，inactive=次级灰）
      // —— 替代原先写死品牌红的 -active.png 双份图 + CSS 灰度 hack，图标真正跟随主题
      icon = linearIcon(t.key, isActive, def);
    }
    return {
      pagePath: t.pagePath,
      text: t.text,
      key: t.key,
      count: t.count,
      dot: t.dot,
      icon,
    };
  });
}

// 角标 fetch 30s 节流：切 tab / 返回 / 回前台都会触发 pageLifetimes.show()，
// 每次都调 fetchTaskBadge + fetchMoreBadge 会在网络面板产生请求风暴 + 累积阻塞。
// 30s 内窗口只发一次；首次 attached 立即发（冷启动拿准角标）。
// 窗口按身份分账（老板「我说模拟登录的唐薇」＋「底部没出来」）：
//   节流戳挂在模块上、跨 tab 页实例共享，只看时间不看身份 ⇒ 老板本人「我负责的」合法为 0
//   时那一发把 0 钉进戳，30s 内切到被模拟成员仍读旧身份的 0，红标不出（同一枚窗口对
//   审批／更多两枚角标同样错，故三枚一起按身份分账，禁只修待办一枚）。
const BADGE_FETCH_THROTTLE_MS = 30_000;
type BadgeStamp = { at: number; who: string };
const _taskStamp: BadgeStamp = { at: 0, who: '' };
const _moreStamp: BadgeStamp = { at: 0, who: '' };
const _approvalStamp: BadgeStamp = { at: 0, who: '' };

/**
 * 当前身份指纹＝登录用户 id（口径与工作台身份章同源 `pages/workbench/workbench.ts::perfIdentity`）。
 * 换人必变指纹，徽标缓存随之失效。
 */
function badgeIdentityKey(): string {
  const app = getApp();
  const g = app ? app.globalData : null;
  const uid = (g && g.user && (g.user as { id?: string | number }).id) || '';
  return `${uid}`;
}

function _shouldFetch(stamp: BadgeStamp): boolean {
  const who = badgeIdentityKey();
  if (stamp.who !== who) return true; // 换身份＝上一身份的窗口作废
  return Date.now() - stamp.at >= BADGE_FETCH_THROTTLE_MS;
}

/** 落戳：只在成功取数后写，失败不留锁（下一次页面 show 即重试）。 */
function _markFetched(stamp: BadgeStamp, who: string) {
  stamp.at = Date.now();
  stamp.who = who;
}

//   _syncMoreBadgeCount 是唯一写 TABS[more].count 的入口，任何一方更新都走它。
let _moreCount = 0;
function _syncMoreBadgeCount() {
  const t = TABS.find((x) => x.key === 'more');
  if (!t) return;
  t.count = _moreCount || 0;
}

// 待办角标＝「我负责的全部未完成」＋「待核验」，跨所有可见店聚合。
//   ① `task.list{relation:'mine', completed:false, page:1, page_size:1}` 的 `total`
//      ＝待办页「我负责的」tab 那枚「全部」计数同源（同 action、同过滤形参，只差端上不带 team_id）。
//   ② `task.today` 的 `verify_count` ＝「待核验」tab 角标同源（服务端按管理态判定，店员恒 0）。
// 禁改回 `task.today.pending.length`：pending 只收「截止日＝今天」那批，往日逾期整批漏计
//   （＝页面「全部」9 枚、红标 4 枚，差额即 5 枚逾期）。
// 显示侧四条约束（同一批，现象＝冷启动不显示、点进待办才出来）：
//   取数前先等 `waitLogin()`——没拿到 token 时 request 层 fail-fast，那一发必然白费；
//   节流戳只在两腿都成功回包后落，失败不留锁，下一次页面 show 即重试；
//   失败不清零，保留上一次真数（网络抖动不得画成「没有待办」），并经 error-monitor 留痕供现查死因；
//   回包时身份已变＝上一身份的在途包，丢弃不写视图（禁把老板的 0／9 画到被模拟成员脸上）。
function fetchTaskBadge() {
  const t = TABS.find((x) => x.key === 'task');
  if (!t) return Promise.resolve();
  if (!_shouldFetch(_taskStamp)) return Promise.resolve();
  const who = badgeIdentityKey(); // 发请求那一刻的身份＝回包时的对账章
  const app = getApp();
  const loginGate: Promise<unknown> = app && typeof app.waitLogin === 'function' ? app.waitLogin() : Promise.resolve(null);
  return loginGate
    .then(() => Promise.all([
      call('task.list', { relation: 'mine', completed: false, page: 1, page_size: 1 }),
      call('task.today', {}),
    ]))
    .then(([mineList, today]) => {
      if (badgeIdentityKey() !== who) return; // 在途换身份（模拟登录／退出模拟）＝作废这一发
      _markFetched(_taskStamp, who);
      t.count = Number((mineList && mineList.total) || 0) + Number((today && today.verify_count) || 0);
    })
    .catch((e: unknown) => {
      try {
        const msg = (e && (e as Error).message) ? (e as Error).message : String(e);
        require('../utils/error-monitor').report('error', '[tabbar] 待办角标取数失败: ' + msg);
      } catch (reportErr) { /* 上报自身失败不吃角标链路 */ }
    });
}

// 「更多」角标：由页面侧经 setMoreBadge 显式写入（当前唯一写入方＝mine 页）。
function fetchMoreBadge() {
  if (!_shouldFetch(_moreStamp)) return Promise.resolve();
  _markFetched(_moreStamp, badgeIdentityKey());
  _syncMoreBadgeCount();
  return Promise.resolve();
}

// 角标：待我审批数（approval.center 返回 counts.todo）
function fetchApprovalBadge() {
  const t = TABS.find((x) => x.key === 'approval');
  if (!t) return Promise.resolve();
  if (!_shouldFetch(_approvalStamp)) return Promise.resolve();
  _markFetched(_approvalStamp, badgeIdentityKey());
  return call('approval.center', { scope: 'todo', status: 'pending' })
    .then((r) => {
      t.count = (r && r.counts && r.counts.todo) || 0;
    })
    .catch(() => { t.count = 0; });
}

/** 将 TABS 中指定 key 的 count 同步到组件 data.list（防闪烁）。
 *  self 约束与 sync 同款泛型壳（批⑨：原固定壳把 setData 参数写成 unknown → 实例真实签名
 *  在 strictFunctionTypes 下逆变不过；与 sync 同形即与既有 4 处 sync(this,…) 调用同判）。 */
function syncBadgeCount<T extends { data: Record<string, unknown>; setData: (d: Record<string, unknown>) => void }>(self: T, key: string) {
  const idx = TABS.findIndex((x) => x.key === key);
  if (idx < 0) return;
  const tab = TABS[idx];
  if (!tab) return;
  const arr = (self.data.list as TabItem[]).slice();
  arr[idx] = Object.assign({}, arr[idx], { count: tab.count });
  sync(self, { list: arr });
}

// 防闪烁：仅当 selected/list 实际变化时才 setData。
// 切 tab 时一帧内会连续触发 onTap → 页面 markActive → 组件 show，
// 若每次都传新的 list 数组，图片 src 全量更新会重启加载/过渡动画 → 肉眼闪烁。
// 优化：原先用 JSON.stringify 对带大段 base64 icon 的 list 做深比较，
// 5 项 tab × 每项 300+ 字符 icon，每次 stringify 都是 O(n·len) 开销；
// 改为逐项比对关键字段（count/dot/icon 前缀 + 长度），命中差异再 setData。
function tabItemEqual(a: { icon?: string; selectedIcon?: string; count?: number; dot?: boolean }, b: { icon?: string; selectedIcon?: string; count?: number; dot?: boolean }): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.count !== b.count || a.dot !== b.dot) return false;
  const ai = a.icon, bi = b.icon;
  if (!ai && !bi) return true;
  if (!ai || !bi) return false;
  // icon 形态：非联名=data URI（base64 SVG）；联名=server 静态图 URL（含 ?v=hash）或本地缓存路径
  // —— 用前缀+长度比较，避免全串
  // 字符串 equals 对 300+ 字符 base64 的比对开销虽不致命但可省；前缀一致+长度一致
  // 在当前生产代码里 icon 要么就是完整相同串，要么差异明显（比如联名/非联名）。
  if (ai.length !== bi.length) return false;
  return ai.slice(0, 32) === bi.slice(0, 32);
}
function shallowEqual(patchVal: unknown, curVal: unknown): boolean {
  if (patchVal === curVal) return true;
  if (Array.isArray(patchVal) && Array.isArray(curVal)) {
    if (patchVal.length !== curVal.length) return false;
    for (let i = 0; i < patchVal.length; i++) {
      if (!tabItemEqual(patchVal[i], curVal[i])) return false;
    }
    return true;
  }
  return false;
}
function sync<T extends { data: Record<string, unknown>; setData: (d: Record<string, unknown>) => void }>(thisArg: T, patch: Record<string, unknown>) {
  const keys = Object.keys(patch);
  const changed = keys.some((k) => !shallowEqual(patch[k], thisArg.data[k]));
  if (!changed) return;
  thisArg.setData(patch);
}

Component({
  data: {
    selected: 0,
    // 全屏弹层期间隐藏 tabBar：自定义 tabBar 由框架原生容器承载，页面内 fixed+z-index 无法覆盖，
    // 只能显式隐藏。判定依据 = utils/tabbar-hide 的隐藏理由集（组件不接收布尔开关，
    // 避免第二处各写布尔后互相复位，把仍在打开的弹层暴露在 tabBar 之下）。
    hidden: false,
    // 主题系统：根节点挂 .theme-<id>（组件内 @import 主题变量）。
    // 初始值即读 storage（getThemeClass 内部同步 getStorageSync），消除冷启动首帧
    // 先渲染默认主题、attached 再切换目标主题的一帧闪烁。
    themeClass: themeTeam.getThemeClass(),
    list: resolveList(),
  },
  methods: {
    /**
     * 页面 onShow 同步选中态（官方推荐写法）。以 tab 的 key 而非数字索引定位，
     * 避免索引写死错位。各 tab 页统一调用：this.getTabBar().markActive('workbench') 等。
     * 内部用 sync 去重——markActive 若与当前 selected/list 一致则不重渲染（防闪烁）。
     */
    markActive(key: string) {
      const i = TABS.findIndex((t) => t.key === key);
      if (i < 0) return;
      if (this.data.selected !== i) {
        this.setData({ selected: i, list: resolveList(i) });
      } else {
        // selected 未变但可能有外部主题/角标变化 → 只补 list（sync 内部再去重）
        sync(this, { list: resolveList(i) });
      }
    },
    /** 「更多」角标（wifi 部分）：mine 页 onShow 同步真实 WiFi 待处理数。内部走双计数器合并。count<=0 自动隐藏。 */
    setMoreBadge(count: number) {
      _moreCount = count || 0;
      _syncMoreBadgeCount();
      syncBadgeCount(this, 'more');
    },
    /** 假勤角标：假勤页 loadPendingBadges 同步「我的请假 + 我的换班」待审批合计。count<=0 自动隐藏。 */
    setAttendanceBadge(count: number) {
      const t = TABS.find((x) => x.key === 'attendance');
      if (!t) return;
      t.count = count || 0;
      const idx = TABS.findIndex((x) => x.key === 'attendance');
      if (idx < 0) return;
      const arr = this.data.list.slice();
      arr[idx] = Object.assign({}, arr[idx], { count: t.count });
      sync(this, { list: arr });
    },
    /** 审批角标：审批页 load() 同步待我审批数（counts.todo）。count<=0 自动隐藏。 */
    setApprovalBadge(count: number) {
      const t = TABS.find((x) => x.key === 'approval');
      if (!t) return;
      t.count = count || 0;
      const idx = TABS.findIndex((x) => x.key === 'approval');
      if (idx < 0) return;
      const arr = this.data.list.slice();
      arr[idx] = Object.assign({}, arr[idx], { count: t.count });
      sync(this, { list: arr });
    },
    /**
     * 按隐藏理由集重算 tabBar 显隐（唯一入口，不接收布尔）。
     * 理由集由 utils/tabbar-hide 维护：打开中的弹层各自持有 reason，全部释放才恢复显示。
     */
    applyHidden() {
      sync(this, { hidden: tabbarHide.isHidden() });
    },
    /**
     * 图标加载失败兜底：联名 IP 图走网络（server 静态），弱网/无网/404 时
     * 回退内联线性 SVG —— 形状与 IP 图不同，但有色有形、随主题变色，好过空白。
     * iconFailed 标记避免同一项反复触发（兜底值若仍失败，sync 去重后不再 setData，循环自然终止）。
     */
    onIconError(e: WechatMiniprogram.CustomEvent) {
      const idx = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index);
      if (!(idx >= 0) || idx >= this.data.list.length) return;
      const item = this.data.list[idx];
      if (!item || item.iconFailed) return;
      const def = themeTeam.getThemeDef(themeTeam.getTheme());
      const fb = linearIcon(item.key, this.data.selected === idx, def) || '/assets/logo.png';
      const arr = this.data.list.slice();
      arr[idx] = Object.assign({}, item, { icon: fb, iconFailed: true });
      sync(this, { list: arr });
    },
    onTap(e: WechatMiniprogram.CustomEvent) {
      const inst = this as typeof this & Scratch;
      const { path, index } = e.currentTarget.dataset;
      const now = Date.now();
      if (inst._lastTap && now - inst._lastTap < 500) return; // 防路由两次（重复投递）
      inst._lastTap = now;
      if (this.data.selected === index) return;
      // 先导航：switchTab 是页面切换的关键路径，先让路由发生。
      // 选中态 + 图标更新交给目标页 onShow 的 markActive 统一负责——
      // 去掉 onTap 内立即 setData({ selected, list })，避免一帧内两次
      // 全量 list setData（当前 markActive 自身也会传 selected + list），
      // 更关键的是：setData 阻塞 JS 线程会延后 switchTab 路由的跟手度。
      wx.switchTab({ url: '/' + path });
    },
  },
  lifetimes: {
    attached() {
      const inst = this as typeof this & Scratch;
      // 注册到 tabbar-hide 实例注册表：理由集变化（acquire/release）广播全部实例。
      // 归还时机常在持有页已被压栈后台后（发起审批单流），按栈顶推导拿不到本实例，
      // 且 pageLifetimes.show 在 navigateBack 场景不可靠 → 广播是显隐同步的根治通道。
      tabbarHide.registerTabBar(this);
      this.setData({ themeClass: themeTeam.getThemeClass(), list: resolveList(this.data.selected) });
      // 联名 IP 图落本地持久缓存后刷新 list（本地路径替换网络 URL → 二次启动零延迟、离线可用）
      inst._refreshIcons = () => sync(this, { list: resolveList(this.data.selected) });
      prefetchThemeIcons(inst._refreshIcons);
      // 主题切换时同步（图标随联名主题变）+ 清 SVG 缓存（颜色随主题变了）
      inst._onTheme = () => {
        clearSvgCache();
        sync(this, { themeClass: themeTeam.getThemeClass(), list: resolveList(this.data.selected) });
        prefetchThemeIcons(inst._refreshIcons);
      };
      themeTeam.onThemeChange(inst._onTheme);
      // 待办 + 更多 + 审批 角标并发拉取（不阻塞首屏，优先级低于工作台数据）
      fetchTaskBadge().then(() => syncBadgeCount(this, 'task'));
      fetchMoreBadge().then(() => syncBadgeCount(this, 'more'));
      fetchApprovalBadge().then(() => syncBadgeCount(this, 'approval'));
    },
    detached() {
      const inst = this as typeof this & Scratch;
      if (inst._onTheme) themeTeam.offThemeChange(inst._onTheme);
      tabbarHide.unregisterTabBar(this);
    },
  },
  pageLifetimes: {
    show() {
      // 切 tab/回前台时跟随当前主题（主题切换后 tabbar 同步变色）
      // selected 已由页面 onShow 的 markActive 维护，show() 只同步主题类，
      // 不再重建 list —— 消除「一帧内多次全量 list setData」的闪烁源。
      // 兜底：若路由推断与当前 selected 不一致（理论上 markActive 已兜住），纠正之。
      const pages = getCurrentPages();
      const cur = pages[pages.length - 1];
      const route = cur && cur.route ? '/' + cur.route : '';
      const sel = TABS.findIndex((t) => '/' + t.pagePath === route);
      sync(this, { themeClass: themeTeam.getThemeClass() });
      if (sel >= 0 && this.data.selected !== sel) {
        this.setData({ selected: sel, list: resolveList(sel) });
      }
      // 隐藏权按理由集重算：先丢弃**其它页面**残留的理由——弹层打开期间页面被切走
      // （switchTab/navigateBack）时组件卸载不触发关闭事件，理由跟着走会让新页底部导航永久消失；
      tabbarHide.syncForRoute(route, this);
      // 待办 + 更多 + 审批 角标并发刷新（切 tab/回前台同步最新数）
      fetchTaskBadge().then(() => syncBadgeCount(this, 'task'));
      fetchMoreBadge().then(() => syncBadgeCount(this, 'more'));
      fetchApprovalBadge().then(() => syncBadgeCount(this, 'approval'));
    },
  },
});
