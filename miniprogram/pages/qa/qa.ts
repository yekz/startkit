import { getProjectName } from '../../utils/project-name'
// 智能问答（会话历史版）：聊天式 + 会话列表/切换/新建 + 实体可点跳转 + 意图路由
// require 类型化：签名单源 = utils/request 的 RequestFns（含契约类型化重载；裸 require 返回 any 会让回包回调丢型）
const { call } = require('../../utils/request') as RequestFns;
const themeBehavior = require('../../utils/theme-behavior');
const navBehavior = require('../../utils/nav-behavior');
const shareBehavior = require('../../utils/share-behavior');
const keyboardBehavior = require('../../utils/keyboard-behavior'); // 键盘抬升（固定输入栏底边跟随键盘）
const { entityUrl } = require('../../utils/entity-route'); // 实体→页面路由唯一入口
const app = getApp();
import type { ActionContract } from '@app/common';
import type { RequestFns } from '../../utils/request';

/** ai.ask 出网形状单源（answer/blocks/conversation_id 一律取自契约，禁手抄字段）。 */
type AiAskOut = ActionContract['ai.ask']['out'];
type ConvRow = ActionContract['ai.conversationList']['out']['conversations'][number];

/** 实例私有暂存（首次定位到底部前拦截「加载更早」），不进 `data`（避免响应式污染）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（定死的交叠加宽）。 */
type Scratch = { _bottomPending: boolean };

const EXAMPLES = ['今天有什么任务？', '今天谁值班？', '待我审批的有哪些？', '哪些物品快用完了？'];

/** 会话消息行单源＝契约出网类型（禁手抄字段；`content` 服务端可空，落渲染层前收干）。 */
type ChatMessage = ActionContract['ai.conversationDetail']['out']['messages'][number];
interface DecoratedMessage {
  role: string;
  content: string;
  blocks?: unknown[] | null;
  [key: string]: unknown;
}

Component({
  behaviors: [shareBehavior, navBehavior, themeBehavior, keyboardBehavior],
  data: {
    teamId: '',
    conversationId: '' as string | number,     // 当前会话 id
    convTitle: '',          // 当前会话标题
    conversations: [] as ConvRow[],      // 历史会话列表
    messages: [] as DecoratedMessage[],           // 当前对话消息（"试试问"下方）
    historyMessages: [] as DecoratedMessage[],    // 历史消息（"试试问"上方，分割线之上）
    historyCount: 0,        // 历史消息条数
    question: '',
    asking: false,
    examples: EXAMPLES,
    hasMoreHistory: false,  // 是否还有更多历史
    loadingHistory: false,  // 加载历史中标记
    historyOffset: 0,       // 历史加载偏移
    scrollToView: '',       // 动态滚动锚点（问完/进会话后滚到底，之后释放）
  },
  methods: {
    // 分享卡片：问答页固定「问小明」入口（覆盖 shareBehavior 默认卡片）
    onShareAppMessage() {
      return { title: `${getProjectName()} · 问小明`, path: '/pages/qa/qa' };
    },

    onLoad(query: Record<string, string | undefined>) {
      const inst = this as typeof this & Scratch;
      // 固定输入栏（adjust-position=false）底边由 keyboardBehavior 下发：基线 0 = 贴屏底，
      // 不扣减（qa 非 tab 页，无 tabBar 被键盘遮盖的问题），也不留额外间距。
      this.kbInit({ baseRpx: 0 });
      this.kbBindGlobal();
      // 首次定位到底部完成前不启用「上滑加载更早」：scroll-into-view 定位过程中会触发
      // bindscrolltoupper，若此时放行会立刻把更早的历史插到顶部，把定位目标推翻。
      inst._bottomPending = false;
      // AI 问答为全局语义，teamId 空串直传，由后端聚合；
      // 不做前端回退选店（回退会把「全局问答」降级成「单店问答」，掩盖问题而非解决问题）。
      const teamId = app.getTeamId();
      this.setData({ teamId });
      const convId = query && query.conversation_id ? query.conversation_id : '';
      if (convId) {
        this.openConversationById(convId);
        return;
      }
      const q = query && query.question ? decodeURIComponent(query.question) : '';
      if (q) {
        this.setData({ question: q });
        this.send();
        return;
      }
      // 默认加载最近一次会话的最新 5 条消息
      this.loadLatestConversation();
    },

    onUnload() {
      // 选择性解绑（传本实例回调）：无参 off 会移除全进程监听，把同页/其它组件的监听一并拔掉
      this.kbUnbindGlobal();
    },

    onInputFocus(e: WechatMiniprogram.CustomEvent<{ height?: number }>) { this.kbOnInputFocus(e); },
    onInputBlur() { this.kbOnInputBlur(); },

    /** 滚到底部（末条消息 + 输入栏上方）。
     *
     * scroll-into-view 只在**锚点节点已渲染**时生效、且同值 setData 不重新触发，
     * 故与 notification/chat.ts::scrollChatTo 同口径：数据先落 → 同值才清空 →
     * wx.nextTick 下一帧落锚点；120ms 再走一遍同一序列重试（落值前必经历
     * ''→anchor 的变化，重试真实生效），兜住慢机型布局。
     */
    scrollToBottom() {
      const inst = this as typeof this & Scratch;
      inst._bottomPending = true;
      const pointAtBottom = () => {
        if (this.data.scrollToView === 'bottom-anchor') this.setData({ scrollToView: '' });
        wx.nextTick(() => this.setData({ scrollToView: 'bottom-anchor' }));
      };
      pointAtBottom();
      setTimeout(pointAtBottom, 120);
      setTimeout(() => {
        this.setData({ scrollToView: '' });
        inst._bottomPending = false; // 定位收尾后才放行「加载更早」
      }, 400);
    },

    // 拉取最近一次会话作为默认内容
    loadLatestConversation() {
      call('ai.conversationList', { team_id: this.data.teamId })
        .then((r) => {
          const list = r.conversations || [];
          if (list.length) {
            // id 兼容旧出网键（列表项单源=契约行，id 为历史别名字段，交叠加宽零 any）
            const first = list[0] as ConvRow & { id?: string | number };
            const id = first.id || first.conversation_id;
            if (id) this.openConversationById(id);
          }
        })
        .catch(() => {});
    },

    onQuestion(e: WechatMiniprogram.CustomEvent) { this.setData({ question: e.detail.value }); },
    useExample(e: WechatMiniprogram.TouchEvent) { this.ask(e.currentTarget.dataset.q); },
    send() {
      const q = this.data.question.trim();
      if (!q) return;
      this.ask(q);
    },

    /* ---- 会话历史 ---- */
    loadConversations() {
      call('ai.conversationList', { team_id: this.data.teamId })
        .then((r) => this.setData({ conversations: r.conversations || [] }))
        .catch(() => {});
    },
    openConversationById(id: string | number) {
      call('ai.conversationDetail', { team_id: this.data.teamId, conversation_id: id, limit: 5 })
        .then((r) => {
          const historyMessages = (r.messages || []).map((m: ChatMessage) => this.decorateMsg(m));
          this.setData({
            conversationId: id,
            convTitle: r.title || '',
            historyMessages,
            historyCount: historyMessages.length,
            messages: [],          // 当前对话清空，新问答从下方开始
            hasMoreHistory: historyMessages.length >= 5,
            historyOffset: historyMessages.length,
          });
          // 数据落盘后再定位（进页应看到最新对话，而非最老一条）
          this.scrollToBottom();
        })
        .catch(() => {});
    },

    // 加载更多历史消息（每次 5 条，插入到 historyMessages 头部）
    loadMoreHistory() {
      const inst = this as typeof this & Scratch;
      if (this.data.loadingHistory || !this.data.hasMoreHistory || !this.data.conversationId) {
        return;
      }
      // 首次定位到底部完成前不放行：定位过程本身会触发 scrolltoupper，抢跑会把定位目标推翻
      if (inst._bottomPending) return;
      this.setData({ loadingHistory: true });
      call('ai.conversationDetail', {
        team_id: this.data.teamId,
        conversation_id: this.data.conversationId,
        limit: 5,
        offset: this.data.historyOffset,
      })
        .then((r) => {
          const olderMessages = (r.messages || []).map((m: ChatMessage) => this.decorateMsg(m));
          if (olderMessages.length === 0) {
            this.setData({ hasMoreHistory: false });
          } else {
            const historyMessages = olderMessages.concat(this.data.historyMessages);
            this.setData({
              historyMessages,
              historyCount: historyMessages.length,
              historyOffset: this.data.historyOffset + olderMessages.length,
              hasMoreHistory: olderMessages.length >= 5,
            });
          }
        })
        .catch(() => {})
        .finally(() => {
          this.setData({ loadingHistory: false });
        });
    },

    // 把消息装饰成可渲染结构（blocks 直接透传，前端不做任何 markdown 解析）
    decorateMsg(m: ChatMessage): DecoratedMessage {
      const msg: DecoratedMessage = { role: m.role, content: m.content ?? '' };
      if (m.role === 'assistant' && Array.isArray(m.blocks) && m.blocks.length) {
        msg.blocks = m.blocks;
      }
      return msg;
    },
    /** s-md-view 行内实体 ref 点击（回答里可点实体）→ 路由到实体详情 */
    onRefTap(e: WechatMiniprogram.CustomEvent<{ type: string; id: string }>) {
      const { type, id } = e.detail;
      const url = entityUrl(type, id, this.data.teamId);
      if (url) this.navTo(url);
    },

    ask(question: string) {
      // 防重入——asking 中直接丢弃新输入，避免叠加多个在途请求
      if (this.data.asking) return;
      const messages = this.data.messages.concat([{ role: 'user', content: question }]);
      this.setData({ messages, question: '', asking: true });
      this.scrollToBottom();
      const payload: WechatMiniprogram.IAnyObject = { team_id: this.data.teamId, question };
      if (this.data.conversationId) payload.conversation_id = this.data.conversationId;
      call('ai.ask', payload)
        .then((r: AiAskOut) => {
          const answer = r.answer || '（无回答）';
          const botMsg: DecoratedMessage = { role: 'assistant', content: answer };
          // 回答块树（服务端解析 markdown + 注入实体 ref run）：直接渲染，前端零解析
          if (Array.isArray(r.blocks) && r.blocks.length) botMsg.blocks = r.blocks;
          // 基于最新 this.data.messages 追加，防旧快照覆盖并发期间新增消息
          this.setData({
            messages: this.data.messages.concat([botMsg]),
            asking: false,
            conversationId: r.conversation_id || this.data.conversationId,
            convTitle: this.data.convTitle || question.slice(0, 24),
          });
          this.scrollToBottom();
          this.loadConversations();
        })
        .catch((e) => {
          this.setData({
            messages: this.data.messages.concat([{ role: 'assistant', content: e.message || '请求失败' }]),
            asking: false,
          });
          this.scrollToBottom();
        });
    }
  }
});
