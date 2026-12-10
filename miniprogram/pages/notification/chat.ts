// pages/notification/chat.ts — 通知中心·分类内对话子页（自 index 双视图拆出）
// 交互（方案飞书对话式）：新消息在下，上滑触顶加载更早（page+1，锚定原首条保持视觉位置），
// 导航/返回走 s-navbar 标准组件（全屏 custom 设计规范系统返回栏不合规范改回自绘；
// 组件内 onBack 处理返回，页面无 goBack）。
// 已读语义：看见即已读——进入分类列表拉完即自动清本分类未读
// （notification.read + notify_type），「全部已读」按钮保留作兜底
// （起挂在导航条左侧 slot、返回钮旁；原玻璃顶区已撤，见 chat.wxml 注释）。
// 入参：type（notify_type，必填）。
// 数据维度：个人（恒跨店聚合，不传 team_id）。
// 点击通知项 → navTo(item.page)（relay 转发层：先标已读再跳目标页）；返回通知中心由其 onShow 刷新。
const { call } = require('../../utils/request');
const { DESC } = require('../../utils/canon-enums.generated');
const { dayBucket, shortRelative, formatExact } = require('../../utils/time');
const navBehavior = require('../../utils/nav-behavior');
const themeBehavior = require('../../utils/theme-behavior');
const shareBehavior = require('../../utils/share-behavior');
const config = require('../../config');
import type { ActionContract } from '@app/common';

// 出网数据一律从契约派生（`ActionContract['<action>']['out']` = 出网形状单源）。
type NotificationListOut = ActionContract['notification.list']['out'];
type NotifyRawRow = NotificationListOut['items'][number];
/** actor 两键真值 = 服务端通知列表组包（server/app/services/notification.ts 返回体），
 *  契约 NotifyListItemDTO 暂未收录——本文件局部交叠只桥接页面消费的两键，待主会话回写契约单源。 */
type NotifyActorFields = { actor_name: string | null; actor_avatar_url: string | null };
/** 本页渲染派生键单独交叠，禁把 DTO 字段手抄一份（抄出来的副本会随契约漂移）。 */
type ChatRow = NotifyRawRow & NotifyActorFields & {
  time: string;
  typeText: string;
  avatarText: string;
  avatarViewUrl: string;
  avatarOrigUrl: string;
};
/** 日历日分组视图（buildGroups 派生，渲染唯一数据源）。 */
type ChatGroup = { key: string; label: string; items: ChatRow[] };

/** notify_type → 中文展示标签（canon 派生的枚举 desc 即展示文案） */
const TYPE_TEXT = DESC.notification_type || {};

const CHAT_PAGE_SIZE = 20;

/**
 * 条目时间（时间分组）：今天 → 日内相对（刚刚/N分钟前/N小时前）；
 * 往日 → HH:mm（日期由组头承担，不重复）。无法解析回落空串。
 */
function itemTime(s: string, now: number): string {
  const b = dayBucket(s, now);
  if (b && b.label === '今天') return shortRelative(s, now);
  return formatExact(s, 'HH:mm');
}

/**
 * 时间正序条目（旧在上）→ 日历日分组：
 * created_at 缺失的异常条目归入 '_' 桶兜底，不抛异常。
 */
function buildGroups(items: ChatRow[], now: number): ChatGroup[] {
  const groups: ChatGroup[] = [];
  const at: Record<string, number> = {};
  items.forEach((it) => {
    const b = dayBucket(it.created_at, now) || { key: '_', label: '' };
    let gi = at[b.key];
    if (gi == null) {
      gi = groups.length;
      at[b.key] = gi;
      groups.push({ key: b.key, label: b.label, items: [] });
    }
    const group = groups[gi];
    if (group) group.items.push(it);
  });
  return groups;
}

/** 聊天分页游标：实例私有暂存，不进 `data`（不参与渲染，翻页游标进 setData 无意义）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = { _chatPage: number };

Component({
  behaviors: [shareBehavior, navBehavior, themeBehavior],
  data: {
    curType: '',
    // 分类内通知（时间正序，新的在下面）；chatGroups = 日历日分组视图（buildGroups 派生，渲染唯一数据源）
    chatItems: [] as ChatRow[],
    chatGroups: [] as ChatGroup[],
    chatUnread: 0,
    chatHasOlder: false,
    chatLoading: false,
    chatLoadingOlder: false,
    // scroll-into-view 锚点（进对话落底部 / 加载更早锚回原首条）
    chatAnchor: '',
  },
  methods: {
    onLoad(options: Record<string, string | undefined>) {
      const type = String((options && options.type) || '');
      if (!type) {
        // 无类型参数（异常入口）：回通知中心
        this.navTo('/pages/notification/index');
        return;
      }
      this.setData({ curType: type });
      this.loadChat(true);
    },

    onShow() {
      // 从 relay 跳目标页返回：刷新当前分类（该条已读）
      if (this.data.curType) this.loadChat(true);
    },

    onPullDownRefresh() {
      this.loadChat(true).finally(() => wx.stopPullDownRefresh());
    },

    /**
     * 拉分类内通知。后端 id 倒序分页（order=time 禁未读优先重排），前端 reverse 成时间正序。
     * reset=true 取最新一页并锚到底部；reset=false 取更早一页（page+1）prepend 并锚回原首条。
     */
    loadChat(reset: boolean = true) {
      const inst = this as typeof this & Scratch;
      const d = this.data;
      if (reset) {
        if (d.chatLoading) return Promise.resolve();
        this.setData({ chatLoading: true });
      } else {
        if (d.chatLoadingOlder || !d.chatHasOlder) return Promise.resolve();
        this.setData({ chatLoadingOlder: true });
      }
      const page = reset ? 1 : inst._chatPage + 1;
      return call('notification.list', {
        page,
        page_size: CHAT_PAGE_SIZE,
        notify_type: d.curType,
        order: 'time',
      })
        .then((r: NotificationListOut) => {
          const nowMs = Date.now();
          const mapped = (((r && r.items) || []) as Array<NotifyRawRow & NotifyActorFields>)
            .map((it) => ({
              ...it,
              time: itemTime(it.created_at, nowMs),
              typeText: TYPE_TEXT[it.notify_type] || it.notify_type || '',
              // 头像（来源人方案）：有头像图用图；真人无图用姓名首字；系统通知（无 actor）固定「系统」
              avatarText: it.actor_name ? String(it.actor_name).slice(0, 1) : '系统',
              // 缩略图契约：列表小头像（72rpx）显示位走 sm；
              // 经 resolveThumbUrl 同时补齐基址（服务端 actor_avatar_url 是落库相对路径 /uploads/...，
              // 直挂 <image> 加载不到）；原图留给 error 回退。
              avatarViewUrl: it.actor_avatar_url ? config.resolveThumbUrl(String(it.actor_avatar_url), 'sm') : '',
              avatarOrigUrl: it.actor_avatar_url ? config.resolveUploadUrl(String(it.actor_avatar_url)) : '',
            })).reverse(); // id 倒序 → 时间正序（新的在下面）
          const prevFirstId = reset ? '' : (d.chatItems[0] && d.chatItems[0].id);
          const merged = reset ? mapped : mapped.concat(d.chatItems);
          inst._chatPage = page;
          this._commitItems(merged, {
            chatUnread: Number((r && r.unread) || 0),
            chatHasOlder: merged.length < Number((r && r.total) || 0),
            chatLoading: false,
            chatLoadingOlder: false,
          });
          // 锚点：进对话落最后一屏（最新消息可见）；加载更早锚回原首条（位置不跳动）
          const last = merged[merged.length - 1];
          const anchorId = reset
            ? (last ? last.id : '')
            : prevFirstId;
          if (anchorId !== '' && anchorId != null) this.scrollChatTo(`ntf-msg-${anchorId}`);
          // 看见即已读：整页刷新（进入/返回/下拉）落定后本分类有未读即自动清，无需手点
          if (reset && this.data.chatUnread > 0) this.markTypeRead();
        })
        .catch(() => this.setData({ chatLoading: false, chatLoadingOlder: false }));
    },

    /** 头像 error 回退原图：渲染源是 chatGroups（gi/ii 定位；两组共享同一
     *  条目对象引用，回退只影响显示位）。 */
    onAvatarError(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { gi: number; ii: number }>) {
      const { gi, ii } = e.currentTarget.dataset;
      const grp = (this.data.chatGroups || [])[gi];
      const msg = grp && grp.items && grp.items[ii];
      if (!msg || !msg.avatarOrigUrl || msg.avatarViewUrl === msg.avatarOrigUrl) return;
      this.setData({ [`chatGroups[${gi}].items[${ii}].avatarViewUrl`]: msg.avatarOrigUrl });
    },

    /**
     * 列表数据唯一提交点：chatItems（逻辑/锚点/已读更新）+ chatGroups（视图分组）同帧落，
     * 避免已读态只改扁平数组、分组视图不刷新（分组改造）。
     */
    _commitItems(items: ChatRow[], extra?: Record<string, unknown>) {
      this.setData(Object.assign({
        chatItems: items,
        chatGroups: buildGroups(items, Date.now()),
      }, extra || {}));
    },

    onChatScrollUpper() {
      this.loadChat(false);
    },

    scrollChatTo(id: string) {
      // scroll-into-view 同值不重触发：先清空再下一帧落值
      if (this.data.chatAnchor === id) this.setData({ chatAnchor: '' });
      wx.nextTick(() => this.setData({ chatAnchor: id }));
    },

    // 分类内全部已读（看见即已读的自动触发点 + 首行 s-button 兜底；通知中心外层不提供全部已读——老板）
    markTypeRead() {
      const d = this.data;
      if (!d.chatUnread) return;
      call('notification.read', { notify_type: d.curType })
        .then(() => {
          // then 内现读 this.data 再整体回写，与 onItemTap 姿势统一；往返期间 this.data 可已被 loadChat 换列表
          this._commitItems(
            this.data.chatItems.map((it: ChatRow) => (it.read_at ? it : { ...it, read_at: 'cleared' })),
            { chatUnread: 0 },
          );
        })
        .catch(() => {});
    },

    // 点击通知项（·方案A：站内点击不过 relay 中转页）：
    // 原路径「navTo relay + 等 notification.read 往返 + redirectTo 目标页」= 两次切页夹网络等待，体感卡顿；
    // 改为就地异步标已读+ navTo 直达目标页（navTo 自带补斜杠归一）。
    // relay 页保留仅服务外部入口（飞书卡片/外链 schema 落地）；无目标页时仅标记已读并刷新。
    onItemTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { page: string; id: number }>) {
      const d = e.currentTarget.dataset;
      const target = d.page;
      const id = d.id != null ? Number(d.id) : NaN;
      if (target) {
        if (Number.isFinite(id) && id > 0) {
          call('notification.read', { id })
            .then(() => {
              this._commitItems(this.data.chatItems.map((it: ChatRow) => (Number(it.id) === id ? { ...it, read_at: 'cleared' } : it)));
            })
            .catch(() => {});
        }
        this.navTo(target);
        return;
      }
      // 无目标页（page 为空/失效）：尽力标记已读，避免「点击无反应」
      if (Number.isFinite(id) && id > 0) {
        call('notification.read', { id })
          .then(() => {
            this._commitItems(this.data.chatItems.map((it: ChatRow) => (Number(it.id) === id ? { ...it, read_at: 'cleared' } : it)));
            this.loadChat(true);
          })
          .catch(() => {});
      }
    },
  },
});
