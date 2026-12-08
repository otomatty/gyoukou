/**
 * デモ用の値動き。口座がなくても全体の流れを確かめられるように、
 * 日付から決まる架空の1分足を作る。同じ日は何度作っても同じ足になる。
 */

import type { Bar } from "../core/bars";
import { isTradingDay } from "../core/calendar";
import { Rng } from "../core/rng";
import {
  MINUTE_MS,
  addDays,
  dayKeyToUtcMidnight,
  lastMinute,
  nyDayAndMinute,
  sessionOpenUtcMs,
} from "../core/time";
import type { DayKey } from "../core/time";

const cache = new Map<DayKey, Array<Bar>>();
const VOL_PER_MIN = 0.0005;

export function demoDayBars(day: DayKey): Array<Bar> {
  const cached = cache.get(day);
  if (cached) {
    return cached;
  }
  if (!isTradingDay(day)) {
    return [];
  }
  const rng = new Rng(day);
  const index = Math.round((dayKeyToUtcMidnight(day) - Date.UTC(2024, 0, 1)) / 86_400_000);
  // 月の最初の取引日は決まった曲線から水準を取り、それ以降は前の取引日の終値から続ける。
  let previous = addDays(day, -1);
  while (!isTradingDay(previous)) {
    previous = addDays(previous, -1);
  }
  const sameMonth = Math.floor(previous / 100) === Math.floor(day / 100);
  let price: number;
  if (sameMonth) {
    const before = demoDayBars(previous);
    price = before.at(-1)!.close * Math.exp(rng.normal() * VOL_PER_MIN * 3);
  } else {
    price = 500 * Math.exp(0.08 * Math.sin(index / 45) + 0.0002 * index);
  }
  const draw = rng.next();
  // 3日に1日ほど、一方向の流れのある日にする(戦略が動くところを見られるように)。
  const trend = draw < 0.17 ? 1 : draw < 0.34 ? -1 : 0;
  const drift = trend * VOL_PER_MIN * 0.1;
  const open = sessionOpenUtcMs(day);
  const minutes = lastMinute(day) + 1;
  const bars: Array<Bar> = [];
  for (let m = 0; m < minutes; m++) {
    const o = price;
    const c = o * Math.exp(rng.normal() * VOL_PER_MIN + drift);
    bars.push({
      ts: open + m * MINUTE_MS,
      open: o,
      high: Math.max(o, c) * Math.exp(rng.next() * VOL_PER_MIN),
      low: Math.min(o, c) * Math.exp(-rng.next() * VOL_PER_MIN),
      close: c,
      volume: 1000 + rng.int(50_000),
    });
    price = c;
  }
  if (cache.size > 200) {
    cache.clear();
  }
  cache.set(day, bars);
  return bars;
}

/** モックの Alpaca に渡す足の取り出し口。[startMs, endMs) の足を返す。 */
export function demoBarSource(_symbol: string, startMs: number, endMs: number): Array<Bar> {
  const out: Array<Bar> = [];
  const first = nyDayAndMinute(startMs).day;
  const last = nyDayAndMinute(Math.max(startMs, endMs - 1)).day;
  for (let day = first; day <= last; day = addDays(day, 1)) {
    for (const bar of demoDayBars(day)) {
      if (bar.ts >= startMs && bar.ts < endMs) {
        out.push(bar);
      }
    }
  }
  return out;
}
