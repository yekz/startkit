const __sDebugBehavior_SAssigneeLine = require('../_s-debug-behavior/index');

// s-assignee-line 负责人协作行（从 app.wxss 半组件化族收口）：
// mode tag（会签/或签）+ 负责人 chip（状态圆圈 + s-user 头像姓名）+ 会签进度文案。
// 消费方 workbench/task-index/task-detail 三页结构逐字同构，整体内化。
// 契约：chips = [{ userId, name, done }]；singleAssignee=true 隐藏状态圆圈（单人无需勾选态）；
// 间距经 --tl-assignee-mt 变量透传（s-timeline-item 卡内收紧为 0，默认 --sp-xs）。
Component({
  behaviors: [__sDebugBehavior_SAssigneeLine],
  properties: {
    chips: { type: Array, value: [] as Array<{ userId: string; name: string; done: boolean }> },
    modeText: { type: String, value: '' },
    singleAssignee: { type: Boolean, value: false },
    progressText: { type: String, value: '' }
  }
});
