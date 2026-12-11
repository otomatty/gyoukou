/** 設定の組み合わせ(格子)ごとに売買を再生し、日次の収益率を表にする。 */

import type { BacktestOptions, Trade } from "../backtest";
import type { SessionSeries } from "../bars";
import type { CostModel } from "../cost";
import { computeTargets } from "../signals";
import { createStrategy } from "../strategy/family";
import type { StrategyName, StrategyParams, Variant } from "../strategy/family";
import type { DayKey } from "../time";
import { backtestRange } from "../validation";

export { DEFAULT_AXES, paramGrid, variantId } from "../strategy/family";
export type { GridAxes, Variant } from "../strategy/family";

export interface VariantRun {
  variant: Variant<StrategyParams>;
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
  variant: Variant<StrategyParams>,
  cost: CostModel,
  fromDay: DayKey | null,
  toDay: DayKey | null,
  options: BacktestOptions = {},
  strategy?: StrategyName,
): VariantRun & { days: Array<DayKey> } {
  const targets = computeTargets(session, createStrategy(variant.params, strategy));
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
  variants: Array<Variant<StrategyParams>>,
  cost: CostModel,
  fromDay: DayKey | null,
  toDay: DayKey | null,
  options: BacktestOptions = {},
  strategy?: StrategyName,
): ReturnsMatrix {
  let days: Array<DayKey> = [];
  const runs: Array<VariantRun> = [];
  for (const variant of variants) {
    const run = runVariant(session, variant, cost, fromDay, toDay, options, strategy);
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
