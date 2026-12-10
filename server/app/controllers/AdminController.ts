// AdminController.ts — 聚合导出层（拆分）
// 原始 1154 行混合登录鉴权、Region 管理、备份导入导出、配置中心、错误日志、成员列表 7 域。
// 拆分为 4 个子文件：admin-auth / admin-backup / admin-region / admin-config。
// 本文件仅做 re-export，ApiController ACTION_TO_HANDLER 按名称解析 AdminCtrl.xxx，零感知。

// 阶段 2 第 2 片：多租户选择/切换两枚公开腿（admin.selectTenant / admin.switchTenant）
// 的实现在 admin-auth.ts，经本聚合层 re-export 后方能被 ACTION_TO_MODULE.admin 前缀解析命中。
export {
  loginQr,
  checkLoginQr,
  devQuickLogin,
  me,
  logout,
  selectTenant,
  switchTenant,
} from './admin-auth.js'

export {
  backupList,
  seedPresetTemplates,
  exportAll,
  importData,
} from './admin-backup.js'

export {
  errorLogList,
  userList,
  configList,
  configUpdate,
  configDelete,
} from './admin-config.js'
