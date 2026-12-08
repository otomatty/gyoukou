/**
 * ボラティリティに合わせた建玉の調整。
 * 直近の日次の値動きが大きいときに建玉を減らす。上限は 1 倍(レバレッジはかけない)。
 * その日より前の終値だけを使う。
 */

import type { SessionSeries } from "../bars";
import { sampleStd } from "../metrics";
import type { DayKey } from "../time";

export interface VolTargetOptions {
  /** 目標にする1日あたりの値動きの大きさ(0.01 = 1%)。 */
  targetDailyVol: number;
  lookbackDays?: number;
  maxExposure?: number;
}

export function volTargetExposure(
  session: SessionSeries,
  options: VolTargetOptions,
): (day: DayKey) => number {
  const lookback = options.lookbackDays ?? 14;
  const maxExposure = options.maxExposure ?? 1;
  const closes = session.days.map((d) => session.close[d.end - 1]!);
  const exposure = new Map<DayKey, number>();
  const returns: Array<number> = [];
  session.days.forEach((d, i) => {
    // returns には i-1 日目までの日次収益率が入っている。
    if (returns.length >= lookback) {
      const vol = sampleStd(returns.slice(-lookback));
      exposure.set(
        d.day,
        vol > 0 ? Math.min(maxExposure, options.targetDailyVol / vol) : maxExposure,
      );
    }
    if (i > 0) {
      returns.push(closes[i]! / closes[i - 1]! - 1);
    }
  });
  return (day) => exposure.get(day) ?? maxExposure;
}
