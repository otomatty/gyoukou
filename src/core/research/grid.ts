/** 設定の組み合わせ(格子)ごとに売買を再生し、日次の収益率を表にする。 */

import type { BacktestOptions, Trade } from "../backtest";
import type { SessionSeries } from "../bars";
import type { CostModel } from "../cost";
import { computeTargets } from "../signals";
import { IntradayMomentum } from "../strategy/intraday-momentum";
import type { IntradayMomentumParams } from "../strategy/intraday-momentum";
import type { DayKey } from "../time";
import { backtestRange } from "../validation";

export interface Variant {
  id: string;
  params: IntradayMomentumParams;
}

export interface GridAxes {
  lookbackDays: Array<number>;
  decisionEveryMin: Array<number>;
  useVwap: Array<boolean>;
  bandMult: Array<number>;
}

/**
 * 既定の格子。論文の値(14日・30分・VWAP あり・幅 1.0)の周りを、結果を見る前に決めた。
 * 「山の頂上が1点だけ高い」のではなく「周りも同じように良い」ことを確かめるために使う。
 */
export const DEFAULT_AXES: GridAxes = {
  lookbackDays: [10, 14, 20],
  decisionEveryMin: [15, 30, 60],
  useVwap: [true, false],
  bandMult: [0.8, 1, 1.2],
};

export function variantId(params: IntradayMomentumParams): string {
  return `lb${params.lookbackDays}-m${params.decisionEveryMin}-${params.useVwap ? "vwap" : "novwap"}-b${params.bandMult}${params.allowShort ? "" : "-long"}`;
}

export function paramGrid(
  base: IntradayMomentumParams,
  axes: GridAxes = DEFAULT_AXES,
): Array<Variant> {
  const variants: Array<Variant> = [];
  for (const lookbackDays of axes.lookbackDays) {
    for (const decisionEveryMin of axes.decisionEveryMin) {
      for (const useVwap of axes.useVwap) {
        for (const bandMult of axes.bandMult) {
          const params: IntradayMomentumParams = {
            ...base,
            lookbackDays,
            // 論文の 14日に対する 10日と同じ割合を、最低の日数にする。
            minLookbackDays: Math.max(1, Math.ceil((lookbackDays * 10) / 14)),
            decisionEveryMin,
            useVwap,
            bandMult,
          };
          variants.push({ id: variantId(params), params });
        }
      }
    }
  }
  return variants;
}

export interface VariantRun {
  variant: Variant;
  /** days と同じ並びの日次収益率。売買できなかった日は 0。 */
  returns: Float64Array;
  tradesPerDay: Uint16Array;
  trades: Array<Trade>;
}

export interface ReturnsMatrix {
  days: Array<DayKey>;
  runs: Array<VariantRun>;
}

export function runVariant(
  session: SessionSeries,
  variant: Variant,
  cost: CostModel,
  fromDay: DayKey | null,
  toDay: DayKey | null,
  options: BacktestOptions = {},
): VariantRun & { days: Array<DayKey> } {
  const targets = computeTargets(session, new IntradayMomentum(variant.params));
  const result = backtestRange(session, targets, cost, fromDay, toDay, options);
  const days = result.daily.map((row) => row.day);
  const index = new Map(days.map((day, i) => [day, i]));
  const tradesPerDay = new Uint16Array(days.length);
  for (const trade of result.trades) {
    tradesPerDay[index.get(trade.day)!]!++;
  }
  return {
    variant,
    days,
    returns: Float64Array.from(result.daily, (row) => (row.tradable ? row.ret : 0)),
    tradesPerDay,
    trades: result.trades,
  };
}

export function buildReturnsMatrix(
  session: SessionSeries,
  variants: Array<Variant>,
  cost: CostModel,
  fromDay: DayKey | null,
  toDay: DayKey | null,
  options: BacktestOptions = {},
): ReturnsMatrix {
  let days: Array<DayKey> = [];
  const runs: Array<VariantRun> = [];
  for (const variant of variants) {
    const run = runVariant(session, variant, cost, fromDay, toDay, options);
    days = run.days;
    runs.push({
      variant,
      returns: run.returns,
      tradesPerDay: run.tradesPerDay,
      trades: run.trades,
    });
  }
  return { days, runs };
}
