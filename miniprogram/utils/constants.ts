// 业务常量与映射（单位/用途预置词库P2 支持自定义）
// （mp 枚举中文收敛）：text 取自 canon-enums.generated DESC（单一事实源，与 admin-web 同文案）。
// 本模块只产文案、不产颜色——状态色由消费组件（如 s-tag）按主题 token 渲染。
const { DESC } = require('./canon-enums.generated');
const _TEAM_TEXT = DESC.team_status || {};

const TEAM_STATUS_MAP = {
  active: { text: _TEAM_TEXT.active || '营业中' },
  inactive: { text: _TEAM_TEXT.inactive || '停用' },
  deleted: { text: '已删除' }, // UI 短文案覆盖（canon desc 为数据语义）
};

module.exports = { TEAM_STATUS_MAP };