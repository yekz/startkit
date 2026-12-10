const __sDebugBehavior_SPhotoGrid = require('../_s-debug-behavior/index');
const previewBehavior = require('../../utils/preview-behavior');
const { resolveUploadUrl, resolveThumbUrl, isUploadRef } = require('../../config');
// 显示位护栏：`<image>` 带 `lazy-load`（进入视口才解码），各调用页共用这一枚，大单多枚铺长列表时
//   不在屏内的图不起解码；生效前提＝图片随页面根滚动进入视口（现查各列表页均无 scroll-view 包裹）。
// 点按语义：格上挂 catch:tap（非 bind:tap）——预览照发，事件不再冒泡到宿主卡片，
//
// 契约（演进为 raw 输入）：`images` 传**原始落库值**（/uploads/... 相对路径等），
// 组件内部派生两个面——显示位 = sm 缩略图（error 回退原图，不裂图）；
// 点按预览 = 原图（全屏清晰度依赖）。
// 演进原因：原契约要求页面侧先过 resolveUploadUrl，但 13dc17f8 起 8/9 处调用点漏传 images 属性
// （wxml 只留 wx:if），网格自该批起静默不渲染——转 raw 输入后解析责任收归组件，调用点只传字段本身。
/** 本组件实例私有暂存（缩略图失败标记，键＝下标）：不进 `data`（不参与渲染）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = { _thumbFailed: Record<number, boolean> };
Component({
  behaviors: [__sDebugBehavior_SPhotoGrid, previewBehavior],
  properties: {
    images: { type: Array, value: [] as string[] },
    size: { type: String, value: 'default' },  // default 140rpx / compact 120rpx（lending 凭证位）/ xs 72rpx（列表行内挨个排更多枚）
  },
  data: {
    displayImages: [] as string[],  // 显示位：sm 缩略图（失败回退 originals 同下标）
    originals: [] as string[],      // 预览位：原图（resolveUploadUrl 后的绝对地址）
  },
  observers: {
    'images': function (images: string[]) {
      this.resolveAll(images);
    },
  },
  lifetimes: {
    attached() {
      this.resolveAll(this.data.images);
    },
  },
  methods: {
    resolveAll(images: string[]) {
      // 只渲染「指向服务器上真实文件」的引用：设备本地临时路径（wxfile:// / http://tmp/ …）
      // 判据单源 = @app/common::isUploadRef（经 config 出口），数量提示由页面侧给（见 approval/detail）。
      const list = (images || []).filter(Boolean).map((u) => String(u)).filter(isUploadRef);
      const self = this as typeof this & Scratch;
      self._thumbFailed = {};
      this.setData({
        originals: list.map((u) => resolveUploadUrl(u)),
        displayImages: list.map((u) => resolveThumbUrl(u, 'sm')),
      });
    },
    /** 缩略图加载失败（未回填 / 生成失败 / 坏图）→ 该位切回原图；原图也失败则不再重试（防回环）。 */
    onImgError(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { idx: number | string }>) {
      const idx = Number(e.currentTarget.dataset.idx);
      const self = this as typeof this & Scratch;
      if (self._thumbFailed && self._thumbFailed[idx]) return;
      self._thumbFailed = self._thumbFailed || {};
      self._thumbFailed[idx] = true;
      const orig = (this.data.originals || [])[idx];
      if (orig) this.setData({ ['displayImages[' + idx + ']']: orig });
    },
    onTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { idx: number | string }>) {
      const idx = Number(e.currentTarget.dataset.idx);
      const list = this.data.originals || [];
      this.previewUrls(list, list[idx]);
    },
  },
});