/**
 * 架空の1分足。検証の道具そのものを確かめるために使う。
 *
 * trendDays = 0 なら優位性のないランダムウォークで、戦略が利益を出せないはずのデータになる。
 * trendDays > 0 なら一部の日に一方向の流れを足し、戦略が拾えるはずの優位性を仕込む。
 */

import { emptySeries } from "./bars";
import type { BarSeries } from "./bars";
import { isTradingDay } from "./calendar";
import { Rng } from "./rng";
import { MINUTE_MS, addDays, isoToDayKey, lastMinute, sessionOpenUtcMs } from "./time";
import type { DayKey } from "./time";

export interface SyntheticOptions {
  days: number;
  seed: number;
  startDate?: string;
  startPrice?: number;
  /** 1分あたりの対数収益率の標準偏差。 */
  volPerMin?: number;
  /** 1日あたりの対数収益率の偏り。 */
  driftPerDay?: number;
  /** 一方向の流れを足す日の割合(0〜1)。 */
  trendDays?: number;
  /**
   * 日ごとのボラティリティの揺れ(0 で一定)。
   * 対数ボラティリティが AR(1) で動き、荒れた日が続く現実の性質をまねる。
   */
  volOfVol?: number;
  /** 一方向の流れの強さ。volPerMin に対する倍率。 */
  trendStrength?: number;
}

export function makeBars(options: SyntheticOptions): BarSeries {
  const {
    days,
    seed,
    startDate = "2024-01-02",
    startPrice = 400,
    volPerMin = 0.0005,
    driftPerDay = 0,
    trendDays = 0,
    volOfVol = 0,
    trendStrength = 0.5,
  } = options;
  if (!(trendDays >= 0 && trendDays <= 1)) {
    throw new Error("trendDays は0〜1で指定してください");
  }
  if (!Number.isInteger(days) || days < 1) {
    throw new Error("days は1以上の整数を指定してください");
  }

  const rng = new Rng(seed);
  const tradingDays: Array<DayKey> = [];
  for (let day = isoToDayKey(startDate); tradingDays.length < days; day = addDays(day, 1)) {
    if (isTradingDay(day)) {
      tradingDays.push(day);
    }
  }
  const trendCount = Math.round(days * trendDays);
  const trendDirection = new Map<number, number>();
  for (const index of rng.choose(days, trendCount)) {
    trendDirection.set(index, rng.next() < 0.5 ? -1 : 1);
  }

  const total = tradingDays.reduce((sum, day) => sum + lastMinute(day) + 1, 0);
  const bars = emptySeries(total);
  let offset = 0;
  let prevClose = startPrice;
  let logVol = 0;
  for (let d = 0; d < days; d++) {
    const day = tradingDays[d]!;
    const minutes = lastMinute(day) + 1;
    if (volOfVol > 0) {
      logVol = 0.9 * logVol + volOfVol * rng.normal();
    }
    const vol = volPerMin * Math.exp(logVol);
    const gap = d === 0 ? 0 : rng.normal() * 3 * vol;
    const trend = (trendDirection.get(d) ?? 0) * Math.max(vol, 0.0001) * trendStrength;
    const openMs = sessionOpenUtcMs(day);
    let price = prevClose * Math.exp(gap);
    for (let m = 0; m < minutes; m++) {
      const open = price;
      const close = open * Math.exp(rng.normal() * vol + driftPerDay / minutes + trend);
      const i = offset + m;
      bars.ts[i] = openMs + m * MINUTE_MS;
      bars.open[i] = open;
      bars.close[i] = close;
      bars.high[i] = Math.max(open, close) * Math.exp(rng.next() * vol);
      bars.low[i] = Math.min(open, close) * Math.exp(-rng.next() * vol);
      bars.volume[i] = 100 + rng.int(19_900);
      price = close;
    }
    prevClose = price;
    offset += minutes;
  }
  return bars;
}
