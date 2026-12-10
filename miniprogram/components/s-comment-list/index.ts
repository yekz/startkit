// s-comment-list：标准审批流评论组件
// 职责：评论展示 + 录入弹层一体。供所有标准审批流详情页（任务/报销/请假/换班/库存…）统一接入，
// 页面侧只需：comments（数组）+ bind:submit（提交回调，组件返回 {content, images}）+ submitting（防重）。
// 排版：每条评论两段式——头部（s-user 小头像+姓名 + 相对时间）、正文、图片九宫格。
// 录入：底部只留一个「写评论」点击入口（不可直接输入），点击弹 s-sheet 底部弹层，
// 弹层内 textarea 自动聚焦 + s-upload 多图（≤6），提交按钮在弹层内；上传由 data.uploader 直连后端，
// 页面零上传代码。四接入页仅在 addComment 里多透传一个 images。
//
// 兼容：comments 每项可带 user_id/created_by、authorName（外部已算好的姓名，免查缓存）、
// content、images（/uploads/... 相对路径数组）、created_at（ISO）。
const { showToast } = require('../../utils/toast');
const __sDebugBehavior_SCommentList = require('../_s-debug-behavior/index');
const previewBehavior = require('../../utils/preview-behavior');
const { uploadBatchAsRequestMethod } = require('../../utils/upload');
const { resolveUploadUrl, resolveThumbUrl } = require('../../config');

import type { ActionContract } from '@app/common';

const IMAGES_MAX = 6;
const CONTENT_MAX = 500;
// 等弹层入场动画结束再聚焦，避免与过渡抢帧（范式同 pages/workbench 的 askFocus）
const FOCUS_DELAY = 340;

/** 聚焦计时器句柄：实例私有暂存，不进 `data`（定时器对象不参与渲染，且 setData 会把它序列化坏）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = { _focusTimer: ReturnType<typeof setTimeout> | null };

/** 评论图对：`thumb`＝sm 档显示位，`orig`＝原图（预览位 + 缩略图 error 回退位）。 */
type ImgPair = { thumb: string; orig: string };

/** 契约出网的评论行（`CommentDTO`，经 `task.comment.list` out 派生，禁手抄 DTO 键）。
 *  原引 `aftersale.comment.list` → `defect.comment.list`，两域删净后改引 task 同形 action。 */
type CommentRow = ActionContract['task.comment.list']['out']['comments'][number];

/** 属性 `comments` 的入参面：契约评论行的各键在跨审批流接入时均可能缺省，
 *  并叠加两类非契约键——`created_by`（部分流的作者键）、`authorName`（页面已算好的姓名）。 */
type CommentInput = Partial<Omit<CommentRow, 'images'>> & {
  created_by?: number | string | null;
  authorName?: string;
  /** 后端 JSON 列 serialize 后为数组，原始属性可为 JSON 字符串（resolveImages 归一） */
  images?: string[] | string | null;
};

/** 渲染行 = 入参 + 组件派生的图对与同组原图。 */
type CommentView = CommentInput & { imgs: ImgPair[]; origins: string[] };

/** 评论图片归一化：后端可能给数组（JSON 列 serialize 后）或 JSON 字符串（原始属性）。
 *  每次产出两种地址：`thumb`＝sm 档显示位（≤168rpx 小图），
 *  `orig`＝原图（预览位 + 缩略图 error 回退位）。 */
function resolveImages(raw: unknown): ImgPair[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw || '[]'); } catch (e) { list = []; }
  }
  if (!Array.isArray(list)) return [];
  const out: ImgPair[] = [];
  list.forEach((u) => {
    const orig = resolveUploadUrl(u);
    if (orig) out.push({ thumb: resolveThumbUrl(u, 'sm'), orig });
  });
  return out;
}

Component({
  behaviors: [__sDebugBehavior_SCommentList, previewBehavior],
  properties: {
    // 评论列表：[{ user_id|created_by, authorName?, content, images, created_at }]
    comments: { type: Array, value: [] },
    // 空态文案
    emptyText: { type: String, value: '暂无评论，来抢沙发' },
    // 写评论入口文案
    placeholder: { type: String, value: '写评论…' },
    // 是否可提交（无权限/已结束等场景传 false 隐藏入口）
    canSubmit: { type: Boolean, value: true },
    // 提交防重（页面接管：提交中传 true 禁提交按钮）
    submitting: { type: Boolean, value: false },
  },
  data: {
    // 渲染用列表（comments 派生：images 归一化为 imgs[{thumb,orig}]，预览组 origins[]）
    items: [] as CommentView[],
    // 录入弹层
    sheetVisible: false,
    draftFocus: false,
    draft: '',
    files: [] as UploadItem[],
    imagesMax: IMAGES_MAX,
    contentMax: CONTENT_MAX,
    // 上传函数：函数须放 data 才能经 wxml 透传给子组件（{{}} 作用域不含 methods，声明守卫同判）
    uploader: (files: UploadItem[]) => uploadBatchAsRequestMethod(files, 'photos'),
  },
  observers: {
    comments(list: CommentInput[]) {
      this.setData({ items: (list || []).map((c) => this.decorate(c)) });
    },
  },
  lifetimes: {
    // observers 在首次传入属性时未必触发，attached 兜一次（范式同 s-skeleton / s-progress）
    attached() {
      const list = this.data.comments || [];
      this.setData({ items: list.map((c: CommentInput) => this.decorate(c)) });
    },
    detached() {
      const inst = this as typeof this & Scratch;
      if (inst._focusTimer) clearTimeout(inst._focusTimer);
    },
  },
  methods: {
    /** 单条评论视图装饰：imgs＝{thumb,orig} 图对（显示走小图）；origins＝同组原图（预览位）。 */
    decorate(c: CommentInput): CommentView {
      const imgs = resolveImages(c && c.images);
      return { ...c, imgs, origins: imgs.map((x) => x.orig) };
    },
    /** 缩略图加载失败（未回填 / 生成失败）→ 该位切原图；已回退则不再重试（防回环）。 */
    onImgError(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { ci?: number; ii?: number }>) {
      const ds: { ci?: number; ii?: number } = (e && e.currentTarget && e.currentTarget.dataset) || {};
      const item = (this.data.items || [])[Number(ds.ci)];
      const img = item && item.imgs && item.imgs[Number(ds.ii)];
      if (!img || !img.orig || img.thumb === img.orig) return;
      this.setData({ [`items[${Number(ds.ci)}].imgs[${Number(ds.ii)}].thumb`]: img.orig });
    },
    openSheet() {
      const inst = this as typeof this & Scratch;
      if (!this.data.canSubmit) return;
      // 先关聚焦态再翻转，保证二次打开能重新触发聚焦
      this.setData({ sheetVisible: true, draftFocus: false });
      inst._focusTimer = setTimeout(() => this.setData({ draftFocus: true }), FOCUS_DELAY);
    },
    closeSheet() {
      const inst = this as typeof this & Scratch;
      if (inst._focusTimer) clearTimeout(inst._focusTimer);
      this.setData({ sheetVisible: false, draftFocus: false });
    },
    onDraftInput(e: WechatMiniprogram.Input) {
      this.setData({ draft: e.detail.value });
      this.triggerEvent('input', { value: e.detail.value });
    },
    onUploadSuccess(e: WechatMiniprogram.CustomEvent<{ files: UploadItem[] }>) {
      this.setData({ files: e.detail.files || [] });
    },
    // 上传未成功（网络失败／服务端拒收／未配上传通道）→ 当场告知原因，禁静默让作者以为图片已附上
    onUploadFail(e: WechatMiniprogram.CustomEvent<{ files?: UploadItem[]; msg?: string }>) {
      showToast({ title: (e.detail && e.detail.msg) || '图片上传失败，请重试', icon: 'none' });
    },
    onUploadRemove(e: WechatMiniprogram.CustomEvent<{ index: number; file?: UploadItem }>) {
      const files = (this.data.files || []).slice();
      files.splice(Number(e.detail.index), 1);
      this.setData({ files });
    },
    submit() {
      if (this.data.submitting) return;
      const content = (this.data.draft || '').trim();
      const done = (this.data.files || []).filter((f: UploadItem) => f.status === 'done');
      if (!content && !done.length) {
        showToast({ title: '评论内容与图片至少一项', icon: 'none' });
        return;
      }
      this.triggerEvent('submit', { content, images: done.map((f: UploadItem) => f.url) });
    },
    // 页面提交成功后调用：关闭弹层并清空草稿/图片（组件内维护，脱离页面 setData 依赖）
    clear() {
      const inst = this as typeof this & Scratch;
      if (inst._focusTimer) clearTimeout(inst._focusTimer);
      this.setData({ sheetVisible: false, draftFocus: false, draft: '', files: [] });
    },
  },
});