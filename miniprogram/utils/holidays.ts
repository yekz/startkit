// 节假日 / 调休补班日期表 = canon.d/data.holidays.yaml 的生成物（./canon-holidays.generated.ts）。
// 本文件只做查表封装，禁内联任何日期副本——年度补表改 canon 后跑 canon_orchestrator 即三端同步。
const { isWeekend: commonIsWeekend } = require('@app/common');
const { HOLIDAYS } = require('./canon-holidays.generated');

// 条目形状＝canon-holidays.generated 的 { date, name, type } 三键；
// 入参在函数体内一律先 String(x || '').slice(0,10)，故放开空值。消费方全走 require，注型不外溢。
type HolidayEntry = { date: string; name: string; type: string };
type DateLike = string | null | undefined;

// statutory → 放假集合 + 日期→节日名映射（周历表头以名称替代「周X」显示）；makeup → 补班集合。
const HOLIDAY_SET = new Set<string>();
const MAKEUP_SET = new Set<string>();
const HOLIDAY_NAMES: Record<string, string> = {};

Object.keys(HOLIDAYS).forEach((year) => {
  HOLIDAYS[year].forEach((entry: HolidayEntry) => {
    if (entry.type === 'statutory') {
      HOLIDAY_SET.add(entry.date);
      HOLIDAY_NAMES[entry.date] = entry.name;
    } else {
      MAKEUP_SET.add(entry.date);
    }
  });
});

function dateKeyOf(dateStr: DateLike) {
  return String(dateStr || '').slice(0, 10);
}

/** 是否法定节假日（canon 未登记的年份一律 false，不误判、不编造预测值）。 */
function isHoliday(dateStr: DateLike) {
  return HOLIDAY_SET.has(dateKeyOf(dateStr));
}

/** 法定节假日名称；非节假日返回 ''。 */
function holidayName(dateStr: DateLike) {
  return HOLIDAY_NAMES[dateKeyOf(dateStr)] || '';
}

/** 是否调休补班日（周末上班）。 */
function isMakeup(dateStr: DateLike) {
  return MAKEUP_SET.has(dateKeyOf(dateStr));
}

/** 是否周六日：口径单源 = @app/common 的 isWeekend（伪 UTC 取 getUTCDay，与设备时区无关）。 */
function isWeekend(dateStr: DateLike) {
  return commonIsWeekend(dateStr);
}

module.exports = { isHoliday, isMakeup, isWeekend, holidayName };
