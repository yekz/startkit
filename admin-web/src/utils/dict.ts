// 集中「枚举 → 中文」字典（收敛各 .vue 内联 map，消除"有字典但用不上"的半成品）
// 约定：所有枚举值在此统一维护，页面渲染时用 dictText / auditActionText 查表，未命中回退原文。
//
// （P0-① 生成式共享）：业务枚举中文改由 canon 生成物 DESC 驱动——
// canon.d/data.enums.yaml 是单一事实源（tools/gen_enums_js.py 生成 admin-web/src/api/canon-enums.generated.ts），
// 此处不再手抄枚举中文（改枚举中文 → 改 canon → 跑 python tools/canon_orchestrator.py --all）。
// 审计对象/动作映射（AUDIT_* / TARGET_TYPE_MAP）为 admin-web 独有（后端 audit 无中文映射），保留手写。

import { DESC } from '../api/canon-enums.generated';

/** 店铺状态（canon team_status） */
export const TEAM_STATUS_MAP: Record<string, string> = DESC.team_status ?? {};

/** 备份类型（canon backup_type） */
export const BACKUP_TYPE_MAP: Record<string, string> = DESC.backup_type ?? {};

/** 备份状态（canon backup_status，含 cron 的 missing/expected_missing） */
export const BACKUP_STATUS_MAP: Record<string, string> = DESC.backup_status ?? {};

/** 审计对象前缀（action 形如 task.create）。 */
export const AUDIT_OBJECT_MAP: Record<string, string> = {
  team: '店铺',
  member: '成员',
  role: '角色',
  user: '用户',
  userRole: '角色授权',
  task: '任务',
  backup: '备份',
  audit: '审计',
  admin: '后台',
  auth: '登录',
  ai: 'AI 问答',
  cron: '定时任务',
  stock: '库存流水',
  shopping: '购物清单',
  verify: '核验',
};

/** 审计动作后缀 */
export const AUDIT_ACTION_MAP: Record<string, string> = {
  create: '创建',
  update: '更新',
  delete: '删除',
  move: '移动',
  batchMove: '批量移动',
  batchDelete: '批量删除',
  export: '导出',
  exportAll: '全量导出',
  exportItems: '导出审计',
  inventory: '盘点',
  pack: '装箱',
  seal: '封箱',
  return: '归还',
  complete: '完成',
  transfer: '转店',
  apply: '发起',
  review: '审核',
  grant: '授权',
  revoke: '撤销',
  login: '登录',
  logout: '退出',
  confirmLoginQr: '扫码登录',
  importData: '导入数据',
  migrateMasters: '分类迁移',
  correct: '纠错',
  backup_files: '备份文件',
  approved: '通过',
  rejected: '驳回',
  submitted: '提交',
  verified: '核验',
  list: '查询',
  sync: '同步',
};

/** 审计对象类型（target_type，即集合名） */
export const TARGET_TYPE_MAP: Record<string, string> = {
  teams: '店铺',
  members: '成员',
  platform_admins: '平台账号',
  users: '用户',
  roles: '角色',
  audit_logs: '审计日志',
  admin_sessions: '后台会话',
  backup_logs: '备份日志',
  tasks: '任务',
  admin_login_qrs: '登录二维码',
};

/** 通用查表：命中返回中文，未命中返回原文。 */
export function dictText(map: Record<string, string>, key: string): string {
  return map[key] || key;
}

/**
 * 审计 action 分段翻译：task.create → 「任务 · 创建」。
 * 仅当对象、动作均命中中文映射时才拼接，否则回退原文（审计需保留精确性）。
 */
export function auditActionText(action: string): string {
  const dot = action.indexOf('.');
  if (dot < 0) return action;
  const obj = action.slice(0, dot);
  const act = action.slice(dot + 1);
  if (AUDIT_OBJECT_MAP[obj] && AUDIT_ACTION_MAP[act]) {
    return `${AUDIT_OBJECT_MAP[obj]} · ${AUDIT_ACTION_MAP[act]}`;
  }
  return action;
}
