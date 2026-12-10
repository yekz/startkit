// 审批链节点状态的展示文案与视觉档位（approval_tasks.status → 中文）。
//
// 为什么单独成模块：approval_tasks.status **不在 canon 枚举面**（canon.d/data.enums.yaml 无此枚举，
// canon-enums.generated 的 DESC 取不到），只能页侧自带映射表。表一旦有两份就会漂移，
// 故收在此处单一出口（先例 utils/error-msg.ts 收 catch 取文案）。
const TASK_STATUS_TEXT: Record<string, string> = {
  pending: '待审批', approved: '已通过', rejected: '已驳回', cancelled: '已撤回', skipped: '已跳过',
};

/** 节点状态 → 中文；未知值透传原值（不吞信息，也不编一个假档位） */
export function taskStatusText(status: string): string {
  return TASK_STATUS_TEXT[status] || status || '';
}

/**
 * 节点状态 → s-steps 的三种视觉档位。
 * s-steps 只认 pending / done / error 三个类名（组件 wxss 契约），传业务原值等于静默丢样式，
 * 故必须在此归一；skipped 是「无需此人处理」的中性终态，不标红。
 */
export function taskStepStatus(status: string): 'done' | 'error' | 'pending' {
  if (status === 'approved' || status === 'skipped') return 'done';
  if (status === 'rejected' || status === 'cancelled') return 'error';
  return 'pending';
}
