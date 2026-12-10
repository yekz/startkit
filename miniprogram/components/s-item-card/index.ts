// 行卡契约：贴左/上/下边的整高缩略图条带（图与卡边框零边距，首页 tile 款）+ 名称 + 元信息行
// （规格/数量/店铺 observer 拼接）+ 可选第三行 desc + 在箱时一排 📦 箱名胶囊（与位置文本并列，
// 禁互相顶替）+ 右侧动作 slot。
// 数量可尾随名称行（次级色、flex:none 恒可见——
// 长名截断先吃名称、个数不被吃掉；间距与样式对齐首页 .tile-t1/.tile-qty），此时数量段不进元信息行。
// boxInline 档：箱行提到名称行之后（第 2 行）、元信息/第三行顺延——item/detail 三段式用。
// photoPreview 档：缩略图可点看大图——条带 catch:tap 拦冒泡、
// 各 opt-in 档缺省 false 时既有消费页零影响。
// 整卡 catch:tap → triggerEvent('tap')，业务数据由宿主节点 data-* 自取（同 s-box-card 事件形状，不自创协议）。
// 本件是列表行卡（可点 + 动作槽 + 箱胶囊），形态与事件面不同，各自独立。
const __sDebugBehavior_SItemCard = require('../_s-debug-behavior/index');

Component({
  behaviors: [__sDebugBehavior_SItemCard],
  options: {
    // 具名 slot 必须开 multipleSlots（先例 s-navbar真机）：不声明时微信把
    // slot="action" 内容静默投进默认匿名槽位，而本件模板无匿名槽 ⇒ 动作内容整棵不渲染
    multipleSlots: true,
    // 默认 isolated 下页面类够不到组件内节点，同 s-input/s-card 姿势
    styleIsolation: 'apply-shared',
  },
  properties: {
    // 主图 URL（空 → 贴边条带出「无图」占位）
    photo: { type: String, value: '' },
    // 主图回退地址：photo 传缩略图（sm 档）时传原图 ——
    // 缩略图未回填 / 生成失败的图 error 回退到本地址，不裂图；缺省 '' ＝不回退（既有消费页零影响）
    photoFallback: { type: String, value: '' },
    name: { type: String, value: '' },
    // 规格/单位（如「500ml · 支」），页面预格式化传入
    spec: { type: String, value: '' },
    // 数量文案（如「12 支」「3 / 共 12」），口径归页面，组件不二次计算
    qtyText: { type: String, value: '' },
    // 数量落位：尾随名称行时个数间距取 --sp-xs 档、恒可见，
    // 样式对齐首页 .tile-t1/.tile-qty；默认并入元信息行（spec · 数量 · 店铺）
    qtyInline: { type: Boolean, value: false },
    teamName: { type: String, value: '' },
    // 第三行（可选；空则不渲染）——承载各页「备注 / 入库时间 / 装出箱时间 / 各店分布」等第二行之外的补充
    desc: { type: String, value: '' },
    // 在箱胶囊一排（元素 { id, name }，页面经 utils/format derivePlaceDisplay 的 pills 传入）
    boxPills: { type: Array, value: [] },
    // 在箱（单值形态，boxPills 缺席时生效）：箱名（非空即渲染一颗胶囊）
    boxName: { type: String, value: '' },
    // 在箱（单值形态）：箱 id（随 boxName 透传给 s-box-tag，空则胶囊退化为纯展示）
    boxId: { type: String, value: '' },
    // 箱子行落位：true = 提到名称行之后（第 2 行，元信息/第三行顺延）；
    // false（默认）= 落信息列末行（既有消费页零影响）
    boxInline: { type: Boolean, value: false },
    size: { type: String, value: 'standard' },
    // 缩略图可点看大图档（箱史「曾装过」行卡首用）：
    // true 且有图时缩略图条带 catch:tap 拦原生冒泡、只抛 phototap——宿主 bind:phototap 接
    // utils/preview-behavior 的 previewImages（图地址经宿主节点 data-url/data-urls 传入，组件不解析），
    // 点图不触发整卡 tap（点图不跳页）；缺省 false 时图区点击仍归整卡，既有消费页零影响。
    photoPreview: { type: Boolean, value: false },
  },
  data: {
    metaLine: '',
    // 显示位图地址（photo 的渲染副本；error 回退时切 photoFallback，不回写属性）
    displaySrc: '',
  },
  observers: {
    'spec, qtyText, teamName, qtyInline'() {
      this.refreshMeta();
    },
    'photo'(photo: string) {
      this.setData({ displaySrc: photo || '' });
    },
  },
  lifetimes: {
    attached() {
      this.refreshMeta();
      this.setData({ displaySrc: this.data.photo || '' });
    },
  },
  methods: {
    /** 图加载失败（缩略图未回填 / 生成失败）→ 切回退地址；无回退地址或已回退则不再重试（防回环）。 */
    onPhotoError() {
      const fb = this.data.photoFallback;
      if (fb && this.data.displaySrc !== fb) this.setData({ displaySrc: fb });
    },
    // 元信息行 = 非空段以「 · 」拼接（组件不二次计算业务量，页面给什么串显什么）；
    // qtyInline 档下数量落名称行，本行不拼该段
    refreshMeta() {
      const { spec, qtyText, teamName, qtyInline } = this.data;
      const parts: string[] = [];
      if (spec) parts.push(spec);
      if (qtyText && !qtyInline) parts.push(qtyText);
      if (teamName) parts.push(teamName);
      this.setData({ metaLine: parts.join(' · ') });
    },
    // 整卡点击转发，页面侧 bind:tap 接 data-* 跳详情（同 s-box-card 形状）
    onTap() {
      this.triggerEvent('tap');
    },
    // 缩略图点击（photoPreview 档）：只抛 phototap，图地址由宿主节点 data-url/data-urls 自取喂
    // previewImages——组件不持预览逻辑、不解析地址（同「业务数据归宿主」事件形状）。
    // 双保险短路：wxml 已只在 photoPreview && photo 时绑本处理器，此处再挡属性竞态下的空图点击。
    onPhotoTap() {
      if (!this.data.photoPreview || !this.data.photo) return;
      this.triggerEvent('phototap');
    },
    // 胶囊点击转发：箱 id 由胶囊自身 data-box 带出（一排多颗时必须逐颗分辨，不能挂宿主节点的 data-*）
    // ——宿主 bind:boxtap 接 e.detail.box_id 跳箱详情，店上下文由宿主自己那行的 data-team 提供
    onBoxTap(e: WechatMiniprogram.TouchEvent) {
      const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
      this.triggerEvent('boxtap', { box_id: ds.box == null ? '' : String(ds.box) });
    },
  },
});
