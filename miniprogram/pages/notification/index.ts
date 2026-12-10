// pages/notification/index.ts — 系统内通知中心·分类会话列表（分类对话拆独立子页 chat）
// 职责：notification.conversations 聚合（分类/最后一条摘要/未读数），页面级滚动（s-navbar 固定），
//       点击分类 navTo 子页面 pages/notification/chat?type=…（对话视图在其内）。
// 数据维度：个人（恒跨店聚合，不传 team_id）；分类中文标签取 canon 枚举 DESC.notification_type。
const { showToast } = require('../../utils/toast');
const { call } = require('../../utils/request');
const { DESC } = require('../../utils/canon-enums.generated');
const navBehavior = require('../../utils/nav-behavior');
const themeBehavior = require('../../utils/theme-behavior');
const shareBehavior = require('../../utils/share-behavior');
const { takeQueued, queueAccepted, clearQueued } = require('../../utils/wx-notify-subscription');
import type { ActionContract } from '@app/common';

/** notification.conversations 出网会话行（形状单源 = 契约 out，禁手抄字段） */
type ConversationRow = ActionContract['notification.conversations']['out'][number];
/** 视图模型 = DTO 行交叉本页展示派生键（time / typeText / brief / initial 均在 loadConversations 预计算） */
type ConversationView = ConversationRow & { time: string; typeText: string; brief: string; initial: string };
/** wechat_auth 出网形状 = 契约 out；pending_tpl_ids 为服务端真值表返回的未订集合（本页显隐/发起判据），
 *  契约 out 未收录该键 ⇒ 交叉就地收窄读取，契约侧不造真相 */
type WechatAuthOut = ActionContract['notification.wechat_auth']['out'];
type WechatAuthRes = WechatAuthOut & { pending_tpl_ids?: string[] };
/** 微信用工关系三 API（checkEmployeeRelation / bindEmployeeRelation / requestSubscribeEmployeeMessage，基础库 ≥3.10）：
 *  在册 miniprogram-api-typings 无这三个 API，形状按本页回调真实读取的键落形（bindingStatus / errMsg / tmplIds），
 *  调用前逐点探测存在性（基础库不支持时 wx 上无该函数）。 */
type WxEmployeeApis = {
  checkEmployeeRelation(opts: {
    success?: (res: { bindingStatus?: string; errMsg?: string }) => void;
    fail?: (e: { errMsg?: string }) => void;
  }): void;
  bindEmployeeRelation(opts: {
    tmplIds: string[];
    success?: (res: { bindingStatus?: string; errMsg?: string }) => void;
    fail?: (e: { errMsg?: string }) => void;
  }): void;
  requestSubscribeEmployeeMessage(opts: {
    tmplIds: string[];
    success?: (res: { errMsg?: string }) => void;
    fail?: (e: { errMsg?: string }) => void;
  }): void;
};

/** notify_type → 中文展示标签（canon 派生的枚举 desc 即展示文案） */
const TYPE_TEXT = DESC.notification_type || {};

/** 用工关系授权条状态文案（state 同时决定按钮行为）。
 *  reject 无按钮：官方口径「拒绝后须删除小程序重进才能再次绑定」，给按钮也无用。 */
type BannerDef = { name: string; desc: string; btnText: string };
const AUTH_BANNER: Record<string, BannerDef> & { bind: BannerDef } = {
  bind: { name: '开启微信通知', desc: '开启后，审批等重要通知将直接推送到你的微信', btnText: '去开启' },
  subscribe: { name: '订阅微信通知', desc: '已授权用工关系，再订阅一次即可接收推送', btnText: '去订阅' },
  reject: { name: '微信通知未开启', desc: '你已拒绝接收微信通知，删除小程序重新进入后可再次授权', btnText: '' },
  unsupported: { name: '开启微信通知', desc: '当前微信版本不支持该能力，请升级微信后重试', btnText: '去开启' },
};

/** 未绑定时的自动拉起只做一次：反复弹窗属强监控行为，滥用会被微信回收功能 */
let autoBound = false;

/** 后端 created_at（'YYYY-MM-DD HH:mm:ss'，东八库）→ 展示 'MM-DD HH:mm' */
function fmtTime(s: string | null | undefined): string {
  if (!s) return '';
  const t = String(s).replace('T', ' ');
  return t.length >= 16 ? t.slice(5, 16) : t;
}

Component({
  behaviors: [shareBehavior, navBehavior, themeBehavior],
  data: {
    // 分类会话
    conversations: [] as ConversationView[],
    loading: true,
    // 用工关系授权条：null = 整块隐藏（微信凭证未就绪 / 已授权且已全订）
    authBanner: null as null | { state: string; name: string; desc: string; btnText: string },
    // 本次要发起订阅的模板 ID：已绑定态 = 服务端真值判定的未订集合；其余态 = 已登记全量
    // （未绑定即订阅态整体作废，全量才是「未订阅集合」的正确解，也是微信「发起入参须为未订条」要求下的安全形态）
    authPendingIds: [] as string[],
  },
  methods: {
    onShow() {
      // 从分类子页/relay 返回时都会走这里，刷新未读数与最后一条摘要
      this.loadConversations();
      this.loadWechatAuth();
    },

    onPullDownRefresh() {
      this.loadConversations().finally(() => wx.stopPullDownRefresh());
    },

    loadConversations(silent: boolean = false) {
      if (!silent) this.setData({ loading: true });
      return call('notification.conversations', {})
        .then((r: ActionContract['notification.conversations']['out'] | null) => {
          const convs: ConversationView[] = (r || []).map((c) => ({
            ...c,
            time: fmtTime(c.last_time),
            typeText: TYPE_TEXT[c.notify_type] || c.notify_type || '',
            brief: c.last_content || c.last_title || '',
            initial: (TYPE_TEXT[c.notify_type] || c.notify_type || '?').slice(0, 2),
          }));
          this.setData({ conversations: convs, loading: false });
        })
        .catch(() => this.setData({ loading: false }));
    },

    /** 授权条状态 → 展示对象（state 供点击分发） */
    bannerOf(state: string) {
      const t = AUTH_BANNER[state] || AUTH_BANNER.bind;
      return { state, name: t.name, desc: t.desc, btnText: t.btnText };
    },

    /** 探测用工关系授权态：enabled=false / 无已登记模板 → 整块隐藏；
     *  未绑定 → 冷启动内自动拉起一次绑定；其余（含探测失败）降级为用户点击触发。
     *  微信三 API 仅回调式（无 Promise），基础库 < 3.10.0 时不存在于 wx 上。
     *  订阅判据单源 = 服务端返回的 pending_tpl_ids（真值表 wx_employee_subscriptions）；
     *  本机存储只做「待补报队列」，绝不参与决定发起集合（线上 的双载错误）。 */
    loadWechatAuth() {
      this.flushSubscriptionReport();
      return call('notification.wechat_auth', {})
        .then((r: WechatAuthRes | null) => {
          const tplIds: string[] = (r && r.tpl_ids) || [];
          if (!r || !r.enabled || !tplIds.length) {
            this.setData({ authBanner: null, authPendingIds: [] });
            return;
          }
          const pendingTplIds: string[] = r.pending_tpl_ids || [];
          const wxEmp = wx as unknown as WxEmployeeApis;
          if (typeof wxEmp.checkEmployeeRelation !== 'function') {
            this.setData({ authBanner: this.bannerOf('unsupported'), authPendingIds: tplIds });
            return;
          }
          wxEmp.checkEmployeeRelation({
            success: (res) => {
              const st = (res && res.bindingStatus) || '';
              if (st === 'accept') {
                this.setData({ authPendingIds: pendingTplIds.slice() });
                this.refreshAuthBanner();
              } else if (st === 'reject') {
                this.setData({ authBanner: this.bannerOf('reject'), authPendingIds: tplIds });
              } else if (!autoBound) {
                autoBound = true;
                this.bindEmployeeRelation(tplIds);
              } else {
                this.setData({ authBanner: this.bannerOf('bind'), authPendingIds: tplIds });
              }
            },
            fail: (e) => {
              console.warn('[wx-notify] checkEmployeeRelation fail:', e && e.errMsg);
              this.setData({ authBanner: this.bannerOf('bind'), authPendingIds: tplIds });
            },
          });
        })
        .catch(() => this.setData({ authBanner: null }));
    },

    /** 授权条按「服务端判定的未订集合」重算：全订即隐藏，有漏订则持续提示（宁多提示不静默漏订） */
    refreshAuthBanner() {
      this.setData({ authBanner: this.data.authPendingIds.length ? this.bannerOf('subscribe') : null });
    },

    /** 补报本机队列（订阅成功但上报请求没送达的场景）；不阻塞授权条渲染——真值最终一致即可 */
    flushSubscriptionReport() {
      const queued: string[] = takeQueued();
      if (!queued.length) return;
      call('notification.wechat_subscription.report', { template_ids: queued })
        .then(() => clearQueued())
        .catch(() => { /* 上报未送达：队列留着，下次进通知中心再补 */ });
    },

    /** 订阅成功后把本次发起的集合报给服务端记真值，再重读授权态（显隐由服务端裁决，不做本机乐观判定）。
     *  上报集合 = 本次发起 + 上次未送达的旧队列，整队列送达才清空，否则旧条目会被 clearQueued 无声丢掉。 */
    reportSubscribed(tplIds: string[]) {
      const queued: string[] = queueAccepted(tplIds);
      if (!queued.length) return this.loadWechatAuth();
      return call('notification.wechat_subscription.report', { template_ids: queued })
        .then(() => clearQueued())
        .catch(() => { /* 失败由 flushSubscriptionReport 下次补报 */ })
        .then(() => this.loadWechatAuth());
    },

    /** 绑定用工关系（tmplIds 必填，一次 ≤6）；绑定成功会一并拉起订阅列表 */
    bindEmployeeRelation(tplIds: string[]) {
      const wxEmp = wx as unknown as WxEmployeeApis;
      if (typeof wxEmp.bindEmployeeRelation !== 'function') {
        this.setData({ authBanner: this.bannerOf('unsupported'), authPendingIds: tplIds });
        return;
      }
      wxEmp.bindEmployeeRelation({
        tmplIds: tplIds,
        success: (res) => {
          if (!res || res.bindingStatus !== 'accept') {
            this.setData({ authBanner: this.bannerOf('reject'), authPendingIds: tplIds });
            return;
          }
          this.reportSubscribed(tplIds);
        },
        fail: (e) => {
          console.warn('[wx-notify] bindEmployeeRelation fail:', e && e.errMsg);
          this.setData({ authBanner: this.bannerOf('bind'), authPendingIds: tplIds });
        },
      });
    },

    /** 已绑定但未订阅：单独拉起订阅列表（要求已绑定用工关系） */
    requestSubscribeEmployeeMessage(tplIds: string[]) {
      const wxEmp = wx as unknown as WxEmployeeApis;
      if (typeof wxEmp.requestSubscribeEmployeeMessage !== 'function') {
        this.setData({ authBanner: this.bannerOf('unsupported'), authPendingIds: tplIds });
        return;
      }
      wxEmp.requestSubscribeEmployeeMessage({
        tmplIds: tplIds,
        success: (res) => {
          // 微信要求发起集合须为「未订阅状态」的模板 ⇒ success 即整集合转已订；
          // 不逐条判 accept、不解析 errMsg（文案非契约，且真发 50001 会证伪任何误记）
          console.log('[wx-notify] requestSubscribeEmployeeMessage success:', res && res.errMsg);
          this.reportSubscribed(tplIds);
        },
        fail: (e) => {
          const msg = (e && e.errMsg) || '';
          console.warn('[wx-notify] requestSubscribeEmployeeMessage fail:', msg);
          // fail 证据上报（方案）：已订条被重复发起时微信直接 fail，success 永不到达；
          // 把原始 errMsg 随本次发起集合报服务端，命中「已订阅」签名即转真值并刷新授权条。
          // 禁写本机待补报队列——fail 时用户没见过弹窗，不构成「本地确证已订」。
          call('notification.wechat_subscription.report', { template_ids: tplIds, fail_errmsg: msg })
            .then((r: ActionContract['notification.wechat_subscription.report']['out'] | null) => {
              if (r && r.recorded && r.recorded.length) return this.loadWechatAuth();
              showToast({ title: '订阅失败，请稍后重试', icon: 'none' });
            })
            .catch(() => showToast({ title: '订阅失败，请稍后重试', icon: 'none' }));
        },
      });
    },

    onAuthTap() {
      const b = this.data.authBanner;
      if (!b) return;
      if (b.state === 'unsupported') {
        showToast({ title: '请升级微信后重试', icon: 'none' });
        return;
      }
      // 发起集合来自服务端真值：已订条不再弹、漏订条不因「本机记错」而被整批跳过
      const pending = this.data.authPendingIds;
      if (!pending.length) {
        this.setData({ authBanner: null });
        return;
      }
      if (b.state === 'subscribe') return this.requestSubscribeEmployeeMessage(pending);
      if (b.state === 'bind') return this.bindEmployeeRelation(pending);
    },

    // 点击分类 → 子页面（对话式通知列表：新的在下、上滑看更早、看见即已读）；
    // 分类中文名不随 query 传（中文 percent-encoding 经解码链路易显乱码），子页自取 canon DESC 标签
    onConvTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { type?: string }>) {
      const d: { type?: string } = (e.currentTarget && e.currentTarget.dataset) || {};
      if (!d.type) return;
      this.navTo(`/pages/notification/chat?type=${encodeURIComponent(String(d.type))}`);
    },
  },
});
