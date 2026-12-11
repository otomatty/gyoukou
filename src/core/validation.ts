/**
 * 検証の本体。戦略を決める期間(IS)と検証期間(OOS)に分けて売買を再生し、合否を判定する。
 * 同じ入力なら同じ結果になるように、設定とデータの指紋を報告に残す。
 */

import { runBacktest } from "./backtest";
import type { BacktestOptions } from "./backtest";
import { datasetHash, toSessionSeries, validateBars } from "./bars";
import type { BarSeries, BarsReport, SessionSeries } from "./bars";
import { scaleCost } from "./cost";
import type { CostModel } from "./cost";
import { DEFAULT_GATE_THRESHOLDS, GATE_VERSION, evaluateGate } from "./gate";
import type { GateDecision, GateThresholds } from "./gate";
import { computeMetrics } from "./metrics";
import type { Metrics } from "./metrics";
import { computeTargets } from "./signals";
import type { TargetSeries } from "./signals";
import { createStrategy } from "./strategy/family";
import type { StrategyName, StrategyParams } from "./strategy/family";
import { dayKeyToIso } from "./time";
import type { DayKey } from "./time";

export interface ValidationReport {
  gateVersion: string;
  dataset: {
    hash: string;
    startDate: string | null;
    endDate: string | null;
    nBars: number;
    nDays: number;
    validation: BarsReport;
  };
  strategy: { name: string; params: StrategyParams };
  costModel: CostModel;
  oosStart: string;
  initialEquity: number;
  metrics: { inSample: Metrics; outOfSample: Metrics; outOfSampleCostScaled: Metrics };
  gate: GateDecision;
}

/** 日付の範囲(両端を含む)の足だけで売買を再生する。sigma などは全期間から計算済みのものを使う。 */
export function backtestRange(
  session: SessionSeries,
  targets: TargetSeries,
  cost: CostModel,
  fromDay: DayKey | null,
  toDay: DayKey | null,
  options: BacktestOptions = {},
) {
  const days = session.days.filter(
    (d) => (fromDay === null || d.day >= fromDay) && (toDay === null || d.day <= toDay),
  );
  return runBacktest({ ...session, days }, targets.target, targets.sigma, cost, options);
}

export interface ValidationOptions {
  strategy?: StrategyName;
  initialEquity?: number;
  thresholds?: GateThresholds;
  backtest?: BacktestOptions;
}

export async function runValidation(
  bars: BarSeries,
  params: StrategyParams,
  cost: CostModel,
  oosStart: DayKey,
  options: ValidationOptions = {},
): Promise<ValidationReport> {
  const initialEquity = options.initialEquity ?? 100_000;
  const thresholds = options.thresholds ?? DEFAULT_GATE_THRESHOLDS;
  const session = toSessionSeries(bars);
  const strategy = createStrategy(params, options.strategy);
  const targets = computeTargets(session, strategy);
  const backtestOptions = { ...options.backtest, initialEquity };
  const before = session.days.filter((d) => d.day < oosStart);
  const lastInSample = before.length ? before.at(-1)!.day : null;
  const inSample = before.length
    ? computeMetrics(backtestRange(session, targets, cost, null, lastInSample, backtestOptions))
    : computeMetrics({ daily: [], trades: [], initialEquity });
  const outOfSample = computeMetrics(
    backtestRange(session, targets, cost, oosStart, null, backtestOptions),
  );
  const outOfSampleCostScaled = computeMetrics(
    backtestRange(
      session,
      targets,
      scaleCost(cost, thresholds.costMultiplier),
      oosStart,
      null,
      backtestOptions,
    ),
  );
  const gate = evaluateGate(outOfSample, outOfSampleCostScaled, thresholds);
  const first = session.days[0];
  const last = session.days.at(-1);
  return {
    gateVersion: GATE_VERSION,
    dataset: {
      hash: await datasetHash(bars),
      startDate: first ? dayKeyToIso(first.day) : null,
      endDate: last ? dayKeyToIso(last.day) : null,
      nBars: bars.length,
      nDays: session.days.length,
      validation: validateBars(bars),
    },
    strategy: { name: strategy.name, params },
    costModel: cost,
    oosStart: dayKeyToIso(oosStart),
    initialEquity,
    metrics: { inSample, outOfSample, outOfSampleCostScaled },
    gate,
  };
}
