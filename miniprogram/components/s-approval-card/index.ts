// s-approval-card：通用审批卡（为飞书式 label-value 网格行）
// 布局：类型名主标题(加粗)+状态徽标(右上) → label-value 字段网格行 → 底部头像/姓名/时间
// 卡片组件完全通用、零 wx:if 分支——新增审批类型只需后端加 fields 即可
const __sDebugBehavior_SApprovalCard = require('../_s-debug-behavior/index');

Component({
  behaviors: [__sDebugBehavior_SApprovalCard],
  options: {
    multipleSlots: true
  },
  properties: {
    typeName: { type: String, value: '' },
    // 单号（弱化次行，如「#202608130363」），空则不渲染
    serial: { type: String, value: '' },
    // 业务字段网格行（飞书风格 label-value 行，后端统一构建）
    // [{label: '假期类型', value: '月假'}, {label: '天数', value: '3 天'}, ...]
    fields: { type: Array, value: [] },
    // 头像文字（申请人首字），透传 s-avatar（s-user 未命中缓存时的占位首字）
    avatarName: { type: String, value: '' },
    // 头像四色轮转 0-3
    avatarColorIndex: { type: Number, value: 0 },
    // 申请人 user_id/openid（s-user 接入）：走全局 userMap 缓存取真实头像；空则退化为姓名/首字占位
    applicantId: { type: String, value: '' },
    // 申请人姓名（底部 footer，name 供 s-user 免查缓存直接用）
    owner: { type: String, value: '' },
    // 时间（底部 footer 右侧，原始值；s-time 内部做人性化展示与点按切精确）
    time: { type: String, value: '' },
    // 状态徽标：透传 s-tag 的 status 语义态（review|pending|approved|rejected|warn|muted|default）
    status: { type: String, value: 'default' },
    // 徽标文案覆盖（透传 s-tag text）
    statusText: { type: String, value: '' },
    // 胶囊右上红角标数字，0 隐藏
    unread: { type: Number, value: 0 },
    showActions: { type: Boolean, value: false },
  },
  methods: {
    // 整卡点击转发，页面侧 bind:tap 接 data-* 跳详情
    onTap() {
      this.triggerEvent('tap');
    }
  }
});
