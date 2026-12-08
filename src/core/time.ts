/**
 * ニューヨーク時間と取引時間の計算。
 *
 * 取引所の時刻で判断し、保存は UTC(エポックミリ秒)にする。
 * 100万本単位の足を扱うので、Intl を使わずに夏時間の規則(2007年以降)で計算する。
 */

import { isEarlyClose } from "./calendar";

export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;
/** 寄り付き 9:30 を、0時からの分で表したもの。 */
export const SESSION_OPEN_MINUTE = 9 * 60 + 30;
/** 通常の取引時間の分数(9:30〜16:00)。 */
export const SESSION_MINUTES = 390;
/** 短縮取引の日の分数(9:30〜13:00)。 */
export const EARLY_CLOSE_MINUTES = 210;

/** ニューヨークの日付を yyyymmdd の整数で表したもの。 */
export type DayKey = number;

const dstCache = new Map<number, [number, number]>();

function nthSundayUtc(year: number, month0: number, nth: number): number {
  const first = Date.UTC(year, month0, 1);
  const weekday = new Date(first).getUTCDay();
  const offsetDays = ((7 - weekday) % 7) + (nth - 1) * 7;
  return first + offsetDays * DAY_MS;
}

function dstBounds(year: number): [number, number] {
  let bounds = dstCache.get(year);
  if (!bounds) {
    // 3月の第2日曜 2:00(EST=UTC-5)に始まり、11月の第1日曜 2:00(EDT=UTC-4)に終わる。
    bounds = [nthSundayUtc(year, 2, 2) + 7 * 3_600_000, nthSundayUtc(year, 10, 1) + 6 * 3_600_000];
    dstCache.set(year, bounds);
  }
  return bounds;
}

/** UTC からニューヨーク時間への差(分)。夏時間は -240、それ以外は -300。 */
export function nyOffsetMinutes(utcMs: number): number {
  const [start, end] = dstBounds(new Date(utcMs).getUTCFullYear());
  return utcMs >= start && utcMs < end ? -240 : -300;
}

export function dayKey(year: number, month: number, day: number): DayKey {
  return year * 10_000 + month * 100 + day;
}

export function dayKeyToUtcMidnight(day: DayKey): number {
  return Date.UTC(Math.floor(day / 10_000), (Math.floor(day / 100) % 100) - 1, day % 100);
}

export function dayKeyFromUtcMidnight(ms: number): DayKey {
  const d = new Date(ms);
  return dayKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function dayKeyToIso(day: DayKey): string {
  const y = Math.floor(day / 10_000);
  const m = Math.floor(day / 100) % 100;
  const d = day % 100;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function isoToDayKey(iso: string): DayKey {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) {
    throw new Error(`日付は YYYY-MM-DD で指定してください: ${iso}`);
  }
  const key = dayKey(Number(match[1]), Number(match[2]), Number(match[3]));
  if (dayKeyToIso(dayKeyFromUtcMidnight(dayKeyToUtcMidnight(key))) !== iso) {
    throw new Error(`存在しない日付です: ${iso}`);
  }
  return key;
}

/** 0=日曜 … 6=土曜。 */
export function weekdayOf(day: DayKey): number {
  return new Date(dayKeyToUtcMidnight(day)).getUTCDay();
}

export function addDays(day: DayKey, days: number): DayKey {
  return dayKeyFromUtcMidnight(dayKeyToUtcMidnight(day) + days * DAY_MS);
}

/** UTC の時刻を、ニューヨークの日付と 0時からの分に直す。 */
export function nyDayAndMinute(utcMs: number): { day: DayKey; minuteOfDay: number } {
  const local = new Date(utcMs + nyOffsetMinutes(utcMs) * MINUTE_MS);
  return {
    day: dayKey(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate()),
    minuteOfDay: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

/** その日の最後の足の分(寄り付きからの分数)。通常は 389、短縮取引の日は 209。 */
export function lastMinute(day: DayKey): number {
  return (isEarlyClose(day) ? EARLY_CLOSE_MINUTES : SESSION_MINUTES) - 1;
}

export interface SessionPosition {
  day: DayKey;
  /** 寄り付きからの分数。9:30 の足が 0。 */
  minute: number;
}

/** 取引時間内の足なら日付と分を返す。時間外なら null。 */
export function sessionPosition(utcMs: number): SessionPosition | null {
  const { day, minuteOfDay } = nyDayAndMinute(utcMs);
  const minute = minuteOfDay - SESSION_OPEN_MINUTE;
  if (minute >= 0 && minute < SESSION_MINUTES && minute <= lastMinute(day)) {
    return { day, minute };
  }
  return null;
}

/** ニューヨークの日付と 0時からの分を、UTC の時刻に直す。 */
export function nyToUtcMs(day: DayKey, minuteOfDay: number): number {
  const naive = dayKeyToUtcMidnight(day) + minuteOfDay * MINUTE_MS;
  // 取引時間は夏時間の切り替え(深夜2時)をまたがないので、1回の補正で足りる。
  const guess = naive + 5 * 3_600_000;
  return naive - nyOffsetMinutes(guess) * MINUTE_MS;
}

/** その日の寄り付き(9:30)の UTC 時刻。 */
export function sessionOpenUtcMs(day: DayKey): number {
  return nyToUtcMs(day, SESSION_OPEN_MINUTE);
}

/** その日の引け(16:00、短縮取引の日は 13:00)の UTC 時刻。 */
export function sessionCloseUtcMs(day: DayKey): number {
  return sessionOpenUtcMs(day) + (lastMinute(day) + 1) * MINUTE_MS;
}
