/** 足の並びに戦略を当て、足ごとの目標建玉を作る。 */

import type { SessionSeries } from "./bars";
import type { Strategy } from "./strategy/types";

export interface TargetSeries {
  /** 足の終値で決まる目標の向き(+1 / 0 / −1)。約定は次の足の始値を想定する。 */
  target: Int8Array;
  sigma: Float64Array;
  upper: Float64Array;
  lower: Float64Array;
  vwap: Float64Array;
}

export function computeTargets(
  session: SessionSeries,
  strategy: Strategy,
  options: { diagnostics?: boolean } = {},
): TargetSeries {
  const n = session.length;
  const target = new Int8Array(n);
  const sigma = new Float64Array(n).fill(Number.NaN);
  const keep = options.diagnostics ?? false;
  const upper = new Float64Array(keep ? n : 0);
  const lower = new Float64Array(keep ? n : 0);
  const vwap = new Float64Array(keep ? n : 0);
  const bar = { ts: 0, open: 0, high: 0, low: 0, close: 0, volume: 0 };
  const position = { day: 0, minute: 0 };
  for (let i = 0; i < n; i++) {
    bar.ts = session.ts[i]!;
    bar.open = session.open[i]!;
    bar.high = session.high[i]!;
    bar.low = session.low[i]!;
    bar.close = session.close[i]!;
    bar.volume = session.volume[i]!;
    position.day = session.day[i]!;
    position.minute = session.minute[i]!;
    target[i] = strategy.onBar(bar, position);
    const d = strategy.diagnostics();
    sigma[i] = d.sigma ?? Number.NaN;
    if (keep) {
      upper[i] = d.upper ?? Number.NaN;
      lower[i] = d.lower ?? Number.NaN;
      vwap[i] = d.vwap ?? Number.NaN;
    }
  }
  // 短縮取引や欠けのある日も、その日に収録された最後の足で建玉をゼロにする。
  for (const { end } of session.days) {
    target[end - 1] = 0;
  }
  return { target, sigma, upper, lower, vwap };
}
