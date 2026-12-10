/**
 * s-activity-feed：列表卡内「最近进展 + 评论」混合时间线（列表混合时间线方案）。
 *
 * 规范源：canon.d/design.yaml → components.specs.s-activity-feed。
 *
 * 纯展示件：**不发起任何网络请求**。`items` 即列表接口出参的 `activity_feed`
 * （`server/app/services/lib/ActivityFeed.ts` 的 `ActivityFeedItem`），条数上限 N 在
 * 服务端按 `system.list_activity_count` 裁完再下发——客户端不感知 N，避免「拿到 5 条只画 3 条」。
 *
 * 四类 kind 与「关注通知」的事件口径完全同源，故新增第五类必须同时改通知侧，禁这里私自扩容。
 *
 * 只挂列表页三张卡（任务含今日时间轴与常规列表两视图）；详情页走全量分轨，两层不互相替代。
 * 整块不打点击区：宿主卡片是 `bind:tap` 整卡跳详情，行内唯一可点是 `s-time`（其 `catchtap` 已收敛）。
 */
const __sDebugBehavior_SActivityFeed = require('../_s-debug-behavior/index');
import type { ActionContract } from '@app/common';

/** 行型单源＝列表接口出参 activity_feed（task.list 契约行派生；四类 kind 与服务端 ActivityFeedItemDTO 同源）。
 *  原引 aftersale.list → defect.list，两域删净后改引 task.list（instances[].activity_feed）同构面。 */
type FeedItem = NonNullable<
  ActionContract['task.list']['out']['instances'][number]['activity_feed']
>[number];

/** kind → 行首标签（枚举集 == ActivityFeedKind；四字内，长了会把正文挤没） */
const KIND_LABEL: Record<string, string> = {
  followup: '跟进',
  status: '状态',
  verify: '核验',
  comment: '评论',
};

Component({
  behaviors: [__sDebugBehavior_SActivityFeed],
  properties: {
    items: { type: Array, value: [] },   // [{kind,text,author_name,author_id,at}]
  },
  data: {
    rows: [] as Array<{ label: string; authorId: string; authorName: string; body: string; at: string }>,
  },
  observers: {
    items: function (items: FeedItem[]) {
      const list = Array.isArray(items) ? items : [];
      this.setData({
        // 元素级判空＝`activity_feed` 是 JSON 列，入参形态不由本件决定（脏元素／缺键都可能到达这里）：
        // 一个坏元素只让自己成为一行空文案，绝不把整张列表卡抛掉。
        // 作者名从正文拆出交给 s-user 渲染（带头像）：body 只剩「：文案」分隔后缀，
        // 无名时（旧数据）连分隔符也不出，禁悬空冒号。
        rows: list.map((it: FeedItem | null | undefined) => {
          const name = String(it?.author_name || '');
          const text = String(it?.text || '');
          return {
            label: KIND_LABEL[String(it?.kind)] || '进展',
            authorId: it?.author_id == null ? '' : String(it.author_id),
            authorName: name,
            body: name ? `：${text}` : text,
            at: String(it?.at || ''),
          };
        }),
      });
    },
  },
});
