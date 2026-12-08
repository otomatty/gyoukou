/**
 * ニューヨーク証券取引所の休場日と短縮取引の日。
 *
 * 規則から計算する。短縮取引の規則は 2016〜2026年の実績と一致することをテストで確かめた。
 * 実運用では証券会社のカレンダー(Alpaca の /v2/clock と /v2/calendar)を正とし、
 * ここの規則はデータの検査と、照会できないときの安全側の判断に使う。
 */

import { addDays, dayKey, weekdayOf } from "./time";
import type { DayKey } from "./time";

const earlyCloseCache = new Map<number, Set<DayKey>>();
const holidayCache = new Map<number, Set<DayKey>>();

/** 規則で表せない臨時の休場日(国葬など)。 */
const SPECIAL_CLOSURES: Array<DayKey> = [dayKey(2018, 12, 5), dayKey(2025, 1, 9)];

function nthWeekday(year: number, month: number, weekday: number, nth: number): DayKey {
  const first = dayKey(year, month, 1);
  const offset = (weekday - weekdayOf(first) + 7) % 7;
  return addDays(first, offset + (nth - 1) * 7);
}

function lastWeekday(year: number, month: number, weekday: number): DayKey {
  const firstOfNext = month === 12 ? dayKey(year + 1, 1, 1) : dayKey(year, month + 1, 1);
  const last = addDays(firstOfNext, -1);
  return addDays(last, -((weekdayOf(last) - weekday + 7) % 7));
}

/** グレゴリオ暦の復活祭(日曜)。Anonymous Gregorian algorithm。 */
function easterSunday(year: number): DayKey {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dayKey(year, month, day);
}

/** 土曜なら前日の金曜、日曜なら翌日の月曜に振り替える。 */
function observed(day: DayKey): DayKey {
  const weekday = weekdayOf(day);
  if (weekday === 6) {
    return addDays(day, -1);
  }
  if (weekday === 0) {
    return addDays(day, 1);
  }
  return day;
}

export function thanksgiving(year: number): DayKey {
  return nthWeekday(year, 11, 4, 4);
}

export function holidays(year: number): Set<DayKey> {
  let days = holidayCache.get(year);
  if (days) {
    return days;
  }
  days = new Set<DayKey>();
  // 元日が土曜のとき、前年の12月31日(金)は休場にならない。
  const newYear = dayKey(year, 1, 1);
  if (weekdayOf(newYear) !== 6) {
    days.add(observed(newYear));
  }
  days.add(nthWeekday(year, 1, 1, 3)); // キング牧師の日
  days.add(nthWeekday(year, 2, 1, 3)); // 大統領の日
  days.add(addDays(easterSunday(year), -2)); // 聖金曜日
  days.add(lastWeekday(year, 5, 1)); // 戦没者追悼記念日
  if (year >= 2022) {
    days.add(observed(dayKey(year, 6, 19)));
  } // ジューンティーンス
  days.add(observed(dayKey(year, 7, 4))); // 独立記念日
  days.add(nthWeekday(year, 9, 1, 1)); // 労働者の日
  days.add(thanksgiving(year)); // 感謝祭
  days.add(observed(dayKey(year, 12, 25))); // クリスマス
  for (const day of SPECIAL_CLOSURES) {
    if (Math.floor(day / 10_000) === year) {
      days.add(day);
    }
  }
  holidayCache.set(year, days);
  return days;
}

export function isHoliday(day: DayKey): boolean {
  return holidays(Math.floor(day / 10_000)).has(day);
}

/** 平日で、休場日でない日。 */
export function isTradingDay(day: DayKey): boolean {
  const weekday = weekdayOf(day);
  return weekday >= 1 && weekday <= 5 && !isHoliday(day);
}

/**
 * 13:00 に引ける短縮取引の日。
 * 感謝祭の翌日と、月〜木に当たる 7月3日・12月24日。
 */
export function earlyCloseDates(year: number): Set<DayKey> {
  let days = earlyCloseCache.get(year);
  if (days) {
    return days;
  }
  days = new Set<DayKey>([addDays(thanksgiving(year), 1)]);
  for (const day of [dayKey(year, 7, 3), dayKey(year, 12, 24)]) {
    const weekday = weekdayOf(day);
    if (weekday >= 1 && weekday <= 4) {
      days.add(day);
    }
  }
  earlyCloseCache.set(year, days);
  return days;
}

export function isEarlyClose(day: DayKey): boolean {
  return earlyCloseDates(Math.floor(day / 10_000)).has(day);
}

/** day より後の、最初の取引日。 */
export function nextTradingDay(day: DayKey): DayKey {
  let next = addDays(day, 1);
  while (!isTradingDay(next)) {
    next = addDays(next, 1);
  }
  return next;
}

/** start から end まで(両端を含む)の取引日。 */
export function tradingDaysBetween(start: DayKey, end: DayKey): Array<DayKey> {
  const days: Array<DayKey> = [];
  for (let day = start; day <= end; day = addDays(day, 1)) {
    if (isTradingDay(day)) {
      days.push(day);
    }
  }
  return days;
}
