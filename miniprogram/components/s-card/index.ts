const __sDebugBehavior_SCard = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SCard],
  options: {
    multipleSlots: true,
    styleIsolation: 'apply-shared'
  },
  /* s-card：卡片容器统一收口（吞并 s-section）
     定位：系统内所有「内容卡片 / 分区卡片」的唯一标准化容器 —— 标题/副标题/右链接/内容区四要素齐备。
     整合：原 s-section（带标题卡片容器的语义化别名 + dark 红卡变体）已删除，dark 变体并入本组件
     （dark 属性）。页面裸 .card、原 <s-section> 一律迁移至此。
     标题 token 收口：s-card-title 消费 --font-lg（40rpx）—— 消除页面手写标题类（big-title/title/card-title 等 25+ 处）。 */
  properties: {
    title: { type: String, value: '' },        // 卡片标题（L1 · 40rpx/650）
    titleLevel: { type: String, value: 'lg' },  // 标题档位：lg(40rpx) / md(32rpx) —— 页面级大卡用 lg，紧凑卡用 md
    subtitle: { type: String, value: '' },      // 副标题（24rpx/muted）——纯文本档；串内要出人名/时刻请改下方结构化档
    // —— 结构化副标题档——
    // 副标题内的「人名」是 s-user 组件节点、塞不进 String prop（结构受限档），
    // 故拆独立 props 由组件内渲染 s-user；下面三 prop 任一非空即启用本档，
    // 启用时 subtitle 纯文本档不渲染（二者互斥，避免同一位叠两份内容）。
    // 档内**不挂 s-time**：这两处副标题的时刻都是「复合串」（人名 + 桥接词 + 时刻拼一串），
    // 按方案  归 ts 侧 humanizeTime 预格式化后由 subtitleTail 承载；且 s-time 自带
    // catchtap（点按切精确），在「整卡即入口」的宿主里会吞掉本该冒泡到卡片的点击。
    subtitleUserId: { type: String, value: '' },    // 人名对应 user id（s-user 走全局 userMap 取头像）
    subtitleUserName: { type: String, value: '' },  // 人名（s-user 免查缓存直用；缺省按 id 查全局缓存）
    subtitleTail: { type: String, value: '' },      // 人名之后的尾随文案（桥接词／已人性化的时刻等，页面侧 ts 预格式化）
    linkText: { type: String, value: '' },      // 右对齐链接文案；非空时组件渲染，触发 linktap
    hasHeaderSlot: { type: Boolean, value: false }, // 自定义头部（title/subtitle 之外的场景，如标题带徽标）
    hasRightSlot: { type: Boolean, value: false }, // 头部右位槽开关（徽标等右位内容；slot 无法自动探测故显式传，不传＝零位移）
    dark: { type: Boolean, value: false },      // 深色红卡变体（原 s-section dark：霞光渐变底 + 白字）
    brand: { type: Boolean, value: false },     // 品牌主色卡变体（mine 用户卡：底=主题主色 --brand 随主题，替代深暗 --brand-strong 档）
    hoverable: { type: Boolean, value: false },  // 整卡按压反馈（内层容器挂全局 .hover-scale；tap 挂宿主、原生冒泡穿透，见 workbench 交接班卡先例注释）
    loading: { type: Boolean, value: false },     // 卡片内 loading 态：为真时内容区自动渲染 s-skeleton 骨架（落实「卡片内用骨架」）
    skeleton: { type: Array, value: [] }          // 透传给 s-skeleton 的 lines 结构；留空用默认 3 行骨架
  },
  observers: {
    // 结构化副标题档的启用判据收敛到单点（wxml 只读 _metaSubtitle，不重复三 prop 的或式）
    'subtitleUserId, subtitleUserName, subtitleTail'() {
      const on = !!(this.data.subtitleUserId || this.data.subtitleUserName || this.data.subtitleTail);
      if (on !== this.data._metaSubtitle) this.setData({ _metaSubtitle: on });
    },
  },
  data: {
    _metaSubtitle: false,   // 结构化副标题档是否启用（由 observers 计算）
  },
  methods: {
    onLinkTap() {
      this.triggerEvent('linktap');
    }
  }
});
