// s-steps 步骤条组件
const __sDebugBehavior_SSteps = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SSteps],
  properties: {
    // 步骤列表 [{ title: string, description?: string, status?: 'pending'|'done'|'error' }]
    steps: { type: Array, value: [] },
    // 当前步骤索引（0-based）
    current: { type: Number, value: 0 },
    // 方向：vertical | horizontal
    direction: { type: String, value: 'vertical' }
  }
});
