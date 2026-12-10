// 小程序入口：HTTP 登录 + 上传走自建后端（utils/upload.ts） + 无感登录
const { showToast } = require('./utils/toast');
const themeTeam = require('./utils/theme');
// TS strict 渐进⑨：登录/身份回包的真相源＝契约索引访问（不复制字段清单）
import type { ActionContract } from '@app/common';

// ---- 存储键常量（模块级，避免散落硬编码） ----
const LOGIN_CACHE_KEY = 'syt_login_cache';
const TOKEN_KEY = 'syt_token';
const LOGIN_CACHE_TTL = 24 * 3600 * 1000;

// ---- 类型（tsc 基线） ----
// 无 `[key: string]: unknown`＝本地形状不谎称「任意键可取」；登录链路回包的真相源仍是契约
// （`AuthMeOut`／`AuthLoginOut`），此处只声明端上实际消费的字段，新增字段须与服务端出网面对齐。
interface User {
  id?: string | number;
  openid?: string | number; // 服务端 auth.login/auth.me 出网为 number，历史本地态见过 string
  name?: string;
  role?: string;
  theme?: string;
  profile_complete?: boolean; // 服务端 `AuthSessionUserDTO.profile_complete`
}
export interface Team {
  id: string | number;
  name: string;
  status?: string;
  my_role?: string;
}
type AuthMeOut = ActionContract['auth.me']['out'];
type AuthLoginOut = ActionContract['auth.login']['out'];
type MemberListOut = ActionContract['member.list']['out'];
type MemberRow = MemberListOut['members'][number];
// setLoginCache 的入参面＝两条登录链路（auth.me 静默刷新 / auth.login 首登）的交集，只取落缓存要用的四枚
interface LoginCacheInput {
  user?: User;
  primary_team_id?: string | number | null;
  teams?: Team[];
}
interface LoginCache {
  user: User | null;
  primary_team_id?: string;
  teams?: Team[];
  ts: number;
}
interface GlobalData {
  user: User | null;
  loggedIn: boolean;
  // 资料完整度（新用户必填）：服务端 auth.login profile_complete 权威判定，
  // = 昵称非默认占位「微信用户」且头像非空。login 页据此强制资料必填（不可跳过）。
  profile_complete: boolean;
  // 业务 token（auth.login 签发，7 天有效；请求层自动携带 + 401 重登刷新）。storage 键 syt_token
  token: string;
  teamId: string | number; // 店 id 出网为 number，''=未选店
  teamName: string;
  teams: Team[];
  primaryTeamId: string | number;
  theme: string;
  // 系统信息缓存（onLaunch 一次性写入，供各页 getWindowInfo 直读，免重复同步 I/O）
  windowInfo?: WechatMiniprogram.WindowInfo | WechatMiniprogram.SystemInfo;
  // 用户缓存：member.list all 拉全量用户 → { user_id: {display_name, nickname, avatar_url} }
  // 供 s-user 组件直接按 id 取值（每次进入小程序登录成功后刷新一次）
  userMap: Record<string, { display_name?: string; nickname?: string; avatar_url?: string }>;
  userMapReady: boolean;
  // 会话内选店记忆：''=未决定（老板冷启动默认全部）；'all'=全部店铺；其他=店 id
  // 仅内存态（不持久化）：冷启动重新决策。显式选店/选全部后不再被默认逻辑覆盖。
  teamChoice: string | number;
  // 缺省/未配置 = 全开（单店默认全开语义）。小程序各页消费：flag 显式为 false → 隐藏对应菜单/入口。
  // 出网形态为 Record<string, unknown>（后端 platform_settings 任意 JSON），消费方一律按 truthy/false 显式判。
}

App({
  globalData: {
    user: null,
    loggedIn: false, // 登录态：autoLogin/auth.login 成功后置 true；auth.login 失败才置 false（新用户/未授权也放行，由页面分支收敛）
    profile_complete: false, // 资料完整度（新用户必填）：服务端权威，login 页强制必填
    token: '', // 业务 token（auth.login 签发；请求层自动携带/401刷新）
    teamId: '',
    teamName: '',
    teams: [],
    primaryTeamId: '',
    theme: themeTeam.getTheme(), // 当前主题 id（主题系统）
    userMap: {}, // 用户信息缓存（s-user 组件消费）
    userMapReady: false,
    teamChoice: '', // 会话内选队记忆：''=未决定 / 'all'=全部团队 / 团队 id
  } as GlobalData,

  // 登录就绪 promise：onLaunch 里 autoLogin 的 promise，页面 await 它再判断登录态
  loginReady: null as Promise<unknown> | null,

  // 前端 JS 错误监听：App.onError/onUnhandledRejection 捕获后上报
  // client.error.report → error_log（source='client'），与每日错误日志分析同一检索面。
  // onError（整页死类未捕获异常）走 immediate 即时单条通道，不等批量阈值（可观测性重塑）。
  onError(msg: string) {
    require('./utils/error-monitor').report('error', msg, undefined, { immediate: true });
  },
  onUnhandledRejection(res: { reason?: unknown }) {
    const r = res && res.reason;
    require('./utils/error-monitor').report(
      'unhandledrejection',
      r && (r as Error).message ? (r as Error).message : String(r),
      r && (r as Error).stack ? (r as Error).stack : ''
    );
  },
  // 小程序切后台/关闭前强制冲刷错误缓冲（整队直发），失败回填由模块内重试链路兜底——
  // 用户关程序不再丢现场，审核期/单次故障线上留痕（error-monitor flush 契约）。
  onHide() {
    require('./utils/error-monitor').flush(true);
  },

  onLaunch() {
    // 认证已切 HTTP（wx.login → POST {apiBase}/api/auth/login，见 utils/request.ts call）。
    // 云存储上传已全量迁移 wx.uploadFile → POST /api/upload（utils/upload.ts），
    // 首帧应用本地主题（导航栏 + 窗口底色；页面主题 class 由全局 Page 包装注入）
    // 禁写成 applyTheme(getTheme())：生效值含深浅跟随映射，回写存储会把手选值烤成深色主题
    themeTeam.syncNavBar();
    // 系统信息缓存（getWindowInfo/getSystemInfoSync 是同步 I/O，各页面/组件重复调用累积开销）
    // —— onLaunch 只调一次，全局共享；后续所有 getWindowInfoSync() 都从 globalData 读。
    try {
      const win = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync();
      this.globalData.windowInfo = win;
    } catch (e) { /* 系统信息获取失败：各组件自行兜底 getSystemInfoSync */ }
    this.autoLogin();
  },

  // 阶段 4（方案 §六/§七）：B 端登录目标按 members 分流为租户会话（syt_token），
  // 17 页沿用不搬迁（身份表切换在后端，前端调用面不变）；C 端 users 登录走
  // pages/c/* 独立分包与独立 syt_c_token（不发 admin_sessions），见 c-session.ts。
  // 无感登录：静默调用 auth.login；失败不阻塞页面加载（登录引导页兜底）。
  // 结果存到 this.loginReady，页面可 await 后按 globalData.loggedIn 决定是否跳登录。
  // 启动加速：登录态本地缓存（24h TTL）——命中缓存立即以缓存态进入
  // （splash 不等网络往返），auth.login 降级为后台静默刷新（维持建档/审计/授权变化感知，
  // 身份权威性仍以服务端为准，业务请求自带 openid 校验不受缓存影响）。
  autoLogin() {
    let cached: LoginCache | null = null;
    try {
      cached = wx.getStorageSync(LOGIN_CACHE_KEY) as LoginCache | null;
    } catch (e) { cached = null; }
    if (cached && cached.user && cached.ts && Date.now() - cached.ts < LOGIN_CACHE_TTL) {
      this.globalData.user = cached.user;
      this.globalData.loggedIn = true;
      this.globalData.profile_complete = !!(cached.user && (cached.user as User).profile_complete);
      this.globalData.primaryTeamId = cached.primary_team_id || '';
      // 店铺列表随登录缓存恢复（ensureTeam 不再调 auth.me，直接本地选店）
      this.globalData.teams = (cached.teams || []).filter((s: Team) => s.status === 'active');
      // 缓存命中用 auth.me 静默刷新身份（token 已由 request 层从 storage 恢复，
      // 不再每次冷启动都调 wx.login 重新换票；auth.me 消费同一 token，零额外换票）。
      // 后台刷新（不阻塞 UI）：成功则更新缓存，失败静默（业务请求自身 401 + 自动重登兜底）
      (this.call('auth.me', {}) as Promise<AuthMeOut>)
        .then((res: AuthMeOut) => {
          this.globalData.user = res.user;
          this.globalData.primaryTeamId = res.primary_team_id || '';
          this.globalData.teams = (res.teams || []).filter((s: Team) => s.status === 'active');
          // 主题对齐（本地优先 + 云端对齐，根治「切换后重开被云端旧值回滚」）
          try { this.syncThemeAfterLogin(res.user && res.user.theme); } catch (e) { /* 主题同步失败不影响登录态 */ }
          // 全局用户缓存：登录成功即刷新，供 s-user 组件
          try { this.loadUsers(); } catch (e) { /* 目录加载失败不影响登录态 */ }
          this.setLoginCache(res);
        })
        .catch(() => {});
      this.loginReady = Promise.resolve(null);
      return this.loginReady;
    }
    const p = (this.call('auth.login', {}) as Promise<AuthLoginOut>)
      .then((res: AuthLoginOut) => {
        this.globalData.user = res.user;
        // 防循环跳登录：登录成功即锁登录态；目录/主题等后续同步任务
        // 检测未登录 → reLaunch login → 再登录再失败 → 死循环）。
        this.globalData.loggedIn = true;
        // 资料完整度（新用户必填）：服务端权威判定，login 页强制必填。
        // 新用户/未授权也放行（页面按分支收敛），仅登录失败才置 loggedIn=false。
        this.globalData.profile_complete = !!(res.profile_complete || res.user && res.user.profile_complete);
        this.globalData.primaryTeamId = res.primary_team_id || '';
        this.globalData.teams = (res.teams || []).filter((s: Team) => s.status === 'active');
          try { this.loadUsers(); } catch (e) { /* 目录加载失败不影响登录态 */ }
        this.setLoginCache(res);
        // 主题对齐（本地优先 + 云端对齐，根治「切换后重开被云端旧值回滚」）
        try { this.syncThemeAfterLogin(res.user && res.user.theme); } catch (e) { /* 主题同步失败不影响登录态 */ }
        return res;
      })
      .catch(() => {
        this.globalData.loggedIn = false;
        return null;
      });
    this.loginReady = p;
    return p;
  },

  // 登录后主题对齐（本地优先 + 云端对齐）
  // 旧逻辑无条件用云端 theme 覆盖本地，导致云端 setTheme 未落库时本地选择被回滚（「切了重开又变回原样」）。
  // 新逻辑：本地有记录 → 以本地为准，并反向 setTheme 把云端对齐到本地；本地无记录（清缓存/换设备）→ 才用云端恢复本地。
  // 比较/回传一律用「手选值」getPickedTheme()——旧写法用 getTheme()（生效值），
  // 系统深色期冷启会把映射后的深色主题反向上云，覆盖账户里真正的手选值。
  syncThemeAfterLogin(cloudTheme?: string | null) {
    const local = themeTeam.getPickedTheme();
    if (!cloudTheme || cloudTheme === local) return; // 一致或云端无值，不动
    let hasLocal = false;
    try {
      const stored = wx.getStorageSync(themeTeam.THEME_STORAGE_KEY);
      hasLocal = typeof stored === 'string' && themeTeam.THEMES.some((t: { id?: string | number }) => String(t.id) === String(stored));
    } catch (e) { hasLocal = false; }
    if (!hasLocal) {
      // 清缓存/换设备：以云端账户主题恢复本地
      themeTeam.applyTheme(cloudTheme, { silent: true });
      this.globalData.theme = themeTeam.getTheme();
    } else {
      // 本地领先云端：保持本地手选，反向把云端对齐到手选值（不覆盖本地）
      this.call('auth.setTheme', { theme: local }).catch(() => {});
    }
  },

  // 等待登录就绪（onLaunch 的 autoLogin 完成）；未触发时兜底立即 resolve
  waitLogin() {
    return this.loginReady || Promise.resolve(null);
  },

  // 当前是否已登录（auth.login 成功过）
  isLoggedIn() {
    return !!this.globalData.loggedIn;
  },

  // 清除登录态（绑定成功后重新登录用）：storage 双清 + globalData 归零
  resetLogin() {
    try { wx.removeStorageSync(LOGIN_CACHE_KEY); } catch (e) { /* ignore */ }
    try { wx.removeStorageSync(TOKEN_KEY); } catch (e) { /* ignore */ }
    this.globalData.user = null;
    this.globalData.token = '';
    this.globalData.loggedIn = false;
    this.globalData.profile_complete = false;
    this.globalData.teams = [];
    this.globalData.primaryTeamId = '';
    this.globalData.userMap = {};
    this.globalData.userMapReady = false;
  },

  // 写登录缓存（统一入口：autoLogin 刷新 + login.ts 二次登录均调用）
  setLoginCache(res: LoginCacheInput) {
    try {
      wx.setStorageSync(LOGIN_CACHE_KEY, {
        user: res.user,
        primary_team_id: res.primary_team_id || '',
        teams: res.teams || [],
        ts: Date.now(),
      });
    } catch (e) { /* 存储失败忽略 */ }
  },

  // 用户信息库（所有显示姓名处改小头像+姓名，s-user 组件消费）：
  // 进入小程序登录成功后拉一次全量用户（member.list all），缓存到 globalData.userMap。
  // 失败静默（组件有首字符占位兜底），下次进入/手动刷新时再补。
  loadUsers() {
    (this.call('member.list', { all: true }) as Promise<MemberListOut>)
      .then((r: MemberListOut) => {
        const um: Record<string | number, { display_name: string; nickname: string; avatar_url: string }> = {};
        (r && r.members || []).forEach((m: MemberRow) => {
          if (m && m.user_id) {
            um[m.user_id] = {
              display_name: m.display_name || '',
              nickname: m.nickname || '',
              avatar_url: m.avatar_url || '',
            };
          }
        });
        this.globalData.userMap = um;
        this.globalData.userMapReady = true;
      })
      .catch(() => {});
  },

  // 统一 HTTP 调用（委托 utils/request 层——自动 code 注入、token 携带、401 重登重试）。
  // 注：data 收为 Record<string, unknown> ⇒ 吃不到 request 层的契约重载（回包恒 T＝unknown），消费回包的链路在调用点标 `as Promise<出参型>`。
  call<T = unknown>(action: string, data: Record<string, unknown> = {}): Promise<T> {
    const req = require('./utils/request') as { call: <U>(action: string, data: Record<string, unknown>) => Promise<U> };
    return req.call<T>(action, data);
  },

    getTeamId() {
    return this.globalData.teamId;
  },

  // 手写窗口（_taskFreshUntil / _attendanceFreshUntil）产出陈旧数据类 bug 且靠散落失效信号维护，全部移除：
  // 相关页面每次 onShow 无条件重拉；登录态变化由 auth.login/auth.me 的回包直接覆盖 globalData 后重拉。

  setTeam(team: Team) {
    this.globalData.teamId = team.id;
    this.globalData.teamName = team.name;
    // 会话内选店记忆：显式选店 → 记下店 id，后续不再被「老板默认全部」覆盖
    this.globalData.teamChoice = team.id;
  },

  clearTeam() {
    this.globalData.teamId = '';
    this.globalData.teamName = '';
  },

  // 主店默认加载：无当前店时按主店（primary_team_id）优先选店；
  // 主店不可用（被删/停用/移除）时回退第一个可见店。
  // 店铺列表随 auth.login 返回并本地缓存（含后台刷新/保活同步），
  // 不再调 auth.me——启动链路净减 1 个请求。选店结果缓存到 globalData.teamId。
  // owner 冷启动（teamChoice=''）时返回 'all' 标记
  //（teamId 保持 ''，语义=「全部店铺」聚合视图），由工作台/选店组件收敛；
  // 调用方只把它当 truthy 处理（不会误跳选店页）。非 owner / 已显式选店照旧按主店回退。
  ensureTeam() {
    if (this.globalData.teamId) return Promise.resolve(this.globalData.teamId);
    const teams = (this.globalData.teams || []).filter((s: Team) => s.status === 'active');
    if (!teams.length) return Promise.resolve('');
    const isOwner = teams.some((s: Team) => s.my_role === 'owner');
    const choice = this.globalData.teamChoice || '';
    if (isOwner && !choice) return Promise.resolve('all');
    const primary = teams.find((s: Team) => String(s.id) === String(this.globalData.primaryTeamId));
    const target = primary || teams[0];
    if (!target) return Promise.resolve('');
    this.setTeam(target);
    return Promise.resolve(target.id);
  },

  // 可见店铺列表（含仅查看的授权店）
  getVisibleTeams() {
    return this.globalData.teams || [];
  },
});

// ---- 主题注入：包装全局 Page，所有页面根节点自动获得 themeClass（主题系统）----
// 页面 wxml 根节点需绑定 class="... {{themeClass}}"；CSS 变量沿继承链覆盖 page 默认块。
const rawPage = Page;
const themedPage = function (this: unknown, opts: Parameters<typeof rawPage>[0]) {
  const data = opts.data;
  opts.data = typeof data === 'function'
    ? (() => Object.assign({ themeClass: themeTeam.getThemeClass() }, (data as () => WechatMiniprogram.IAnyObject).call(this)))
    : Object.assign({ themeClass: themeTeam.getThemeClass() }, (data as WechatMiniprogram.IAnyObject) || {});
  const onLoad = opts.onLoad;
  const onShow = opts.onShow;
  const onUnload = opts.onUnload;
  opts.onLoad = function (query) {
    const page = this;
    // 刷新函数：主题切换时由监听器调用（setData 更新 themeClass）
    const refresh = () => page.setData({ themeClass: themeTeam.getThemeClass() });
    page.__themeRefresh = refresh;
    themeTeam.onThemeChange(refresh);
    // 立即同步一次：静态 data 在 Page 注册时只算一次，运行时切换主题后新导航的页面会拿到旧 themeClass（回退 bug）
    refresh();
    return onLoad && onLoad.call(this, query);
  };
  opts.onShow = function () {
    themeTeam.syncNavBar(); // 导航栏颜色跟随主题（页面级状态，切页需重设）
    return onShow && onShow.call(this);
  };
  opts.onUnload = function () {
    const page = this;
    if (page.__themeRefresh) {
      themeTeam.offThemeChange(page.__themeRefresh);
      page.__themeRefresh = null;
    }
    return onUnload && onUnload.call(this);
  };
  rawPage(opts);
} as typeof Page;
Page = themedPage;