const { showToast } = require('../../utils/toast');
const { call, callOrToast } = require('../../utils/request');
const themeBehavior = require('../../utils/theme-behavior');
const themeTeam = require('../../utils/theme');
const debugMode = require('../../utils/s-debug-mode');
const confirmBehavior = require('../../utils/confirm-behavior');
const navBehavior = require('../../utils/nav-behavior');
const config = require('../../config');
const app = getApp();
const APP_VERSION = require('../../version');
const shareBehavior = require('../../utils/share-behavior');
const { uploadAndSaveAvatar, ensureAvatarPrivacy } = require('../../utils/avatar-upload');
import type { ActionContract } from '@app/common';

// 出网用户形状单源 = auth.me 契约的 user 键（禁手抄字段）。入口标志端上按「可缺省」消费：
// 旧服务端出网不带 can_admin_console 时须走下方角色回落兜底（onShow 内注释），
// 故 Omit 掉契约的必键语义、在端侧声明为可选——契约真值本身（存在时必为布尔）不变。
type MeUserFlags = Omit<ActionContract['auth.me']['out']['user'], 'can_admin_console'> & {
  can_admin_console?: boolean;
};

// 批⑨ P4 收型（纯类型零语义）：契约单源派生别名 + 主题分组视图行型
//（THEME_GROUPS 真源 utils/theme.generated.ts: { title, rec, ids }）。
type ConfirmLoginQrOut = ActionContract['auth.confirmLoginQr']['out'] & { msg?: string };
type ThemeGroupRow = { title: string; rec: string; ids: string[] };
type ThemeGroupView = { title: string; items: unknown[] };

/** 店铺行（globalData.teams 消费面：状态过滤 + 角色判定，只声明本文件实际读到的键）。 */
type TeamRowLite = { status?: string; my_role?: string; id?: number | string };

/** 老板 allMode 下首个可见店（owner 专属入口回落用去仓库店类型：不再区分 shop/warehouse）。 */
function firstShopId() {
  const teams = app.globalData.teams || [];
  const shop = teams.find((s: TeamRowLite) => s.status === 'active');
  return (shop && shop.id) || '';
}

/** 主题区标题：当前生效主题为选择器隐藏项（存量手选主题）时附加名字兜底提示。 */
function themeSectionTitle(): string {
  const def = themeTeam.getThemeDef(themeTeam.getTheme());
  return def.selectorHidden ? '主题外观 · 当前 ' + def.name : '主题外观';
}

Component({
  behaviors: [shareBehavior, confirmBehavior, navBehavior, themeBehavior],
  data: {
    user: null as MeUserFlags | null,
    loading: false,
    teamName: '',
    avatarChar: '微',
    version: '',
    versionNote: '',
    isOwner: false,
    canAdmin: false, // 扫码登录后台入口（owner 或区域主管，后端 login 下发）
    sDebugOn: debugMode.isDebugOn(), // 老板调试模式：S 组件左上角显示英文名红标
    themes: themeTeam.THEMES,      // 主题注册表（主题系统）
    currentTheme: themeTeam.getTheme(), // 当前主题 id（生效值，含跟随系统覆盖）
    themeSectionTitle: themeSectionTitle(),
    themeImg: '', // 当前主题联名 IP 水印图（非联名主题为空，wxml 用 wx:if 控制显隐）
    // 主题分组延迟计算：data 初始化器内对全量主题卡做 O(n²) map+find，
    // 每次组件构建都阻塞主线程（返回 mine 页时也要重新跑）。
    // 改为 onLoad 里首次 setData 后再算，避免拖慢 onShow 的首帧。
    themeGroups: [],
  },
  methods: {
    onLoad() {
      // 版本号：一律显示线上正式版版本号（不管开发版/体验版/预览版，
      // 只显示线上那个版本号，不要 'v开发版' 字样）。
      // 来源 miniprogram/version.ts（SSOT = canon.d/deploy.yaml currentExperienceVersion，deploy 时自动同步）。
      // 同时算 themeGroups（全量主题卡，O(n²)，放 onLoad 首次渲染后再塞进 data，
      // 避免 data 初始化阶段阻塞主线程 → 首次渲染更快）。
      const themeGroups = themeTeam.THEME_GROUPS.map((g: ThemeGroupRow) => ({
        title: g.title,
        items: g.ids.map((id: string) => {
          const t = themeTeam.THEMES.find((x: { id: string | number }) => String(x.id) === String(id));
          // selectorHidden：选择器不展示，
          // 存量手选/登录恢复不受影响；当前生效主题为隐藏项时由区标题文案兜底提示。
          return t && !t.selectorHidden ? { ...t, rec: id === g.rec } : null;
        }).filter(Boolean),
        // 整组主题全部 selectorHidden（如「就是红」v2 组）时不留空标题 + 空网格。
      })).filter((g: ThemeGroupView) => g.items.length > 0);
      this.setData({
        version: (APP_VERSION && APP_VERSION.version) || '',
        versionNote: '',
        themeGroups,
      });
    },

    onShow() {
      // tabBar 选中态：官方推荐——页面 onShow 用 tab key 主动对齐（避免索引错位/竞态）
      const tb = this.getTabBar && this.getTabBar();
      if (tb && tb.markActive) tb.markActive('more');
      // 先等登录就绪，未登录跳登录页——避免未登录时 auth.me 裸发 401
      app.waitLogin().then(() => {
        if (!app.isLoggedIn()) {
          wx.reLaunch({ url: '/pages/login/login' });
          return;
        }
        const u: MeUserFlags | null = app.globalData.user || null;
        const teams = app.globalData.teams || [];
        // owner 专属入口可见性：模拟登录态下以被模拟成员的 role 收敛（店长/店员不显示 owner 专属入口）
        // 非模拟态下判「任一可见店 owner」——老板冷启动
        // teamId=''（allMode 聚合视图）时无「当前店」，逐个 cur 判定会把专属菜单全灭。
        // 「任一店 owner」判定：老板冷启动 teamId=''（allMode 聚合视图）时无「当前店」，
        // 逐个 cur 判定会把专属菜单全灭 ⇒ 按可见店集合扫 my_role。
        const owner = teams.some((s: TeamRowLite) => s.my_role === 'owner');
        const canAdmin = !!(u && u.can_admin_console);
        // 合并主 setData：用户态 + 主题态 + 调试开关 → 一次 setData 全推
        const patch = {
          user: u,
          teamName: app.globalData.teamName || '',
          avatarChar: u && (u.display_name || u.nickname) ? (u.display_name || u.nickname)[0] : '微',
          isOwner: owner,
          canAdmin,
          currentTheme: themeTeam.getTheme(),
          themeSectionTitle: themeSectionTitle(),
          themeImg: config.resolveStaticUrl(themeTeam.getThemeDef(themeTeam.getTheme()).img),
          // 主题水印图已移出小程序包 → canon 值 = /mp/themes/<id>.png?v=<内容hash>，须拼 apiBase
          sDebugOn: debugMode.isDebugOn(),
        };
        this.setData(patch);
        // 角标同步器保留（「更多」tab 徽标位）：起恒 0——原 的
        const syncMoreBadge = (count: number) => {
          const tb2 = this.getTabBar && this.getTabBar();
          if (tb2 && tb2.setMoreBadge) tb2.setMoreBadge(count);
        };
        syncMoreBadge(0);
      });
    },

    goLogin() { this.navTo('/pages/login/login'); },
    goTeams() { this.navTo('/pages/team/index'); },

    //   本人明细与管理两入口）已随页面下线。

    // 隐私兜底（线上 Bug②：除早前已同意过的用户外，所有人点头像均无反应）：
    // chooseAvatar 属微信隐私接口，未同意《用户隐私保护指引》时原生选择器静默不弹、零回调零报错。
    // tap 先于 chooseavatar 触发：未同意即弹官方隐私弹窗，同意后再点即正常拉起选择器。
    ensurePrivacy() {
      ensureAvatarPrivacy();
    },

    // 更新头像（微信官方 chooseAvatar 头像选择器）
    // 上传 + 落库 + 回写全局态 + 空回调 fail-closed 收进 utils/avatar-upload 单一出口
    onChooseAvatar(e: WechatMiniprogram.CustomEvent<{ avatarUrl?: string }>) {
      const tempPath = (e && e.detail && e.detail.avatarUrl) || '';
      uploadAndSaveAvatar(tempPath).then((user: MeUserFlags | null) => {
        if (!user) return;
        this.setData({
          user,
          avatarChar: (user.display_name || user.nickname) ? (user.display_name || user.nickname)[0] : '微',
        });
      });
    },

    // 扫码登录后台：扫电脑上的二维码 → 确认登录（admin_login_qrs 桥接）
    goQrLogin() {
      wx.scanCode({
        onlyFromCamera: false,
        success: (res) => {
          const raw = String(res.result || '').trim();
          // 二维码内容 = SYT-LOGIN:<8位码>；兼容纯码
          const code = raw.startsWith('SYT-LOGIN:') ? raw.slice('SYT-LOGIN:'.length).trim() : raw;
          if (!/^[A-Z2-9]{8}$/.test(code)) {
            showToast({ title: '不是登录二维码', icon: 'none' });
            return;
          }
          wx.showLoading({ title: '确认中…' });
          callOrToast('auth.confirmLoginQr', { code }, '确认失败')
            .then((r: ConfirmLoginQrOut) => {
              wx.hideLoading();
              if (r.ok) {
                showToast({ title: '已确认，可回到电脑登录', icon: 'success' });
              } else {
                this.$confirm({ title: '无法确认', content: r.msg || '请刷新电脑上的二维码后重试', showCancel: false });
              }
            })
            .catch((e: unknown) => {
              // 失败已由 callOrToast 统一 toast（P1-④），此处仅收 loading
              wx.hideLoading();
            });
        },
        fail: () => {
          // 用户取消扫码：静默
        },
      });
    },

    // 当前团队成员管理入口（老板 allMode 下回退首个可用团队）
    goMembers() {
      const teamId = app.getTeamId() || firstShopId();
      if (!teamId) {
        showToast({ title: '请先选择团队', icon: 'none' });
        return;
      }
      this.navTo(`/pages/member/index?team_id=${teamId}`);
    },

    // 表单数据（各业务域挂载表单的提交集中查看）：仅老板可见，
    // 页内 form_submission.list 服务端另有 assertAnyTeamOwner 护栏（非老板 403）
    goFormData() {
      this.navTo('/pages/form-data/index');
    },

    // 组件演示页（组件库落地验收）：仅 owner 可见入口，不依赖店铺数据
    goDemo() {
      this.navTo('/pages/demo/index');
    },

    // 老板调试模式开关：打开后全部 S 组件左上角显示红标（组件英文名），
    // 用于排查组件归属/样式问题；仅老板可见入口，开关存 storage（utils/s-debug-mode）。
    onDebugTap() {
      const next = !this.data.sDebugOn;
      debugMode.setDebugOn(next);
      this.setData({ sDebugOn: next });
      showToast({
        title: next ? '调试模式已开启' : '调试模式已关闭',
        icon: 'none',
        duration: 1500,
      });
    },

    // 主题切换（主题系统）：本地即时生效 + 云端保存到账户（users.theme）
    // 跟随系统上线：storage/云端存「手选」；页面显示按「生效」值（手选命中跟随映射时生效≠手选）。
    async onThemeTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { theme: string }>) {
      const id = e.currentTarget.dataset.theme;
      if (!id || id === themeTeam.getPickedTheme()) return; // 幂等比较须用手选值：生效值含跟随映射，深色期点当前手选会被误放行
      themeTeam.applyTheme(id); // 本地 + 导航栏 + 通知所有已打开页面（同步落盘 wx.setStorageSync）
      const activeId = themeTeam.getTheme();
      this.setData({
        currentTheme: activeId,
        themeImg: config.resolveStaticUrl(themeTeam.getThemeDef(activeId).img),
        themeSectionTitle: themeSectionTitle(),
      });
      app.globalData.theme = activeId;
      try {
        await call('auth.setTheme', { theme: id });
        showToast({ title: '主题已保存', icon: 'success' });
      } catch (e) {
        // 本地已写入 storage，云端同步失败仅提示，不回滚本地选择
        showToast({ title: '已切换（云端同步失败，本地已保存）', icon: 'none' });
      }
    }
  }
});
