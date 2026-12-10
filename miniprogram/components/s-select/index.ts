// s-select：选择框触发器（输入/选择控件高度统一批）
//
// 定位：与 s-picker 配对——本组件是「触发器」（显示当前值/占位 + ▾），点按后由宿主页面唤出
//       s-picker 底部弹层。s-picker 只管弹层内的选项列表；触发器唯一实现即本组件，
//       页面 wxml 一律走它（全量收口 8 类 33 处：.input / .picker-val / .schema-single /
//       .schema-date-pill / .line-date / .rep-date-pill / .f-input / .item-pick）。
//
// 高度契约：盒模型（内边距 / 描边档 / 圆角 / 底 / 字号 / 行盒）与 s-input 逐项同源，
//           高度由 _base.wxss 的 --ctl-h 单源保证一致。禁在本组件内单独声明 height 或 font-size。
//
// 交互契约：点按不在此拦截——组件内层 <view> 的原生 tap 正常冒泡到宿主，
//           页面沿用既有写法 bindtap="openXxx"。readonly 仅负责视觉灰化；
//           「只读态不可改」由宿主 handler 自拦（与 schema-form 既有口径一致）。
const __sDebugBehavior_SSelect = require('../_s-debug-behavior/index');

Component({
  behaviors: [__sDebugBehavior_SSelect],
  options: {
    // 允许页面布局类（grow / full 等）穿透到组件根节点（与 s-input 同口径）
    styleIsolation: 'apply-shared'
  },
  properties: {
    value: { type: String, value: '' },
    placeholder: { type: String, value: '请选择' },
    readonly: { type: Boolean, value: false },
    error: { type: Boolean, value: false },
    full: { type: Boolean, value: false },
    arrow: { type: Boolean, value: true }
  }
});
