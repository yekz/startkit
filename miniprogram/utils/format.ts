// 时间/日期/金额格式化工具
// pad/formatDate/daysUntil 为三端共享实现，由 @app/common 提供（东八区）
const { pad, formatDate, daysUntil } = require('@app/common');

type NumLike = string | number | null | undefined;

/** 金额展示（不带符号，千分位 + 两位小数）：1234.5 → "1,234.50"。 */
function formatAmount(n: NumLike) {
  const num = Number(n || 0);
  return num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 金额展示：¥xx.xx。 */
function money(n: NumLike) {
  return `¥${Number(n || 0).toFixed(2)}`;
}

/** 优先级编码（canon priority_level 单一事实源：P0 紧急 / 高 / P2 中 / P3 低）。
 *  返回 { cls, label }：cls 为 `.pri-{cls}` 色点档（h 品牌红 / m 警告黄 / l 分割线灰），label 为中文档位。
 *
 *  （任务详情卡重设计  「统一设计语言」）：
 *  档位映射按 canon 枚举 DESC 对齐为 P0/=高、P2=中、P3=低；列表页与任务详情页共用本函数，
 *  保证同一优先级在两端显示同一颜色。
 *  约束：色点语义与文案语义必须一致——数值口径（'0'/'2'）与字符串口径（''/'P2'）不得互相打架。 */
function priInfo(p: NumLike) {
  const s = String(p === null || p === undefined ? '' : p).trim().toUpperCase();
  if (s === 'P0' || s === '0' || s === '紧急' || s === '高' || s === 'HIGH' || s === 'H' || s === 'P1' || s === '1') {
    return { cls: 'h', label: (s === 'P0' || s === '0' || s === '紧急') ? '紧急' : '高' };
  }
  if (s === 'P2' || s === '2' || s === '中' || s === 'MEDIUM' || s === 'MID' || s === 'M') {
    return { cls: 'm', label: '中' };
  }
  if (s === 'P3' || s === '3' || s === '低' || s === 'LOW' || s === 'L') {
    return { cls: 'l', label: '低' };
  }
  return { cls: '', label: '' };
}

module.exports = { pad, formatDate, daysUntil, money, formatAmount, priInfo };
