const __sDebugBehavior_STimelineItem = require('../_s-debug-behavior/index');

// s-timeline-item 今日时间轴条目（从 app.wxss 半组件化骨架收口）：
// 组件承载左列大时刻 + 中列状态节点/贯穿竖线（末项不画）+ 右列卡片壳；卡片内容由 slot 留页面
// （workbench 三种异构卡 / task 单任务卡差异大，不做 props 化）。state 由页面预计算传入，
// 业务判定（_slaState/审批恒 current/完成态）不进组件。tap 整行代理，dataset 由页面挂宿主节点。
Component({
  behaviors: [__sDebugBehavior_STimelineItem],
  properties: {
    /** 左列时刻文案 */
    timeText: { type: String, value: '' },
    /** 三态：current（品牌红）/ overdue（驳回红）/ done（完成绿） */
    state: { type: String, value: 'current' },
    /** 状态节点是否显示完成 ✓ */
    nodeDone: { type: Boolean, value: false },
    /** 条目类型：task | approval（aftersale 档随售后域删除下线——其驱动的 tl-aftersale 暗卡变体已注销） */
    type: { type: String, value: '' },
    /** 是否末项（末项不画贯穿竖线） */
    last: { type: Boolean, value: false },
  },
  methods: {
    onTap() {
      this.triggerEvent('tap');
    },
  },
});
