/**
 * 検証の道具そのものの点検。
 *
 * - 優位性のない架空のデータで、合否の基準がどれだけ「偶然の合格」を出すか(偽陽性)
 * - 優位性を仕込んだ架空のデータで、基準がどれだけそれを見つけられるか(検出力)
 * を数える。基準が厳しすぎても緩すぎても分かる。
 */

import { toSessionSeries } from "../bars";
import { PAPER_COST, ZERO_COST } from "../cost";
import type { CostModel } from "../cost";
import type { StrategyName, StrategyParams } from "../strategy/family";
import { DEFAULT_PARAMS } from "../strategy/intraday-momentum";
import { makeBars } from "../synthetic";
import type { SyntheticOptions } from "../synthetic";
import { runValidation } from "../validation";
import { runResearch } from "./report";

export interface NullcheckResult {
  nSeeds: number;
  nPassed: number;
  sharpe: { mean: number; std: number; min: number; max: number };
  zeroCostSharpeMean: number;
}

/** 複数のランダムウォークで、検証期間のシャープと gate-v2 の合格数を集計する。 */
export async function runNullcheck(
  seeds: number,
  days: number,
  oosDays: number,
  params: StrategyParams = DEFAULT_PARAMS,
  cost: CostModel = PAPER_COST,
  strategy?: StrategyName,
): Promise<NullcheckResult> {
  if (!Number.isInteger(seeds) || seeds < 1) {
    throw new Error("seeds は1以上を指定してください");
  }
  if (!Number.isInteger(days) || days < 1) {
    throw new Error("days は1以上を指定してください");
  }
  if (!(oosDays >= 1 && oosDays <= days)) {
    throw new Error("oosDays は1以上、days 以下を指定してください");
  }
  const sharpes: Array<number> = [];
  const zeroCost: Array<number> = [];
  let nPassed = 0;
  for (let seed = 0; seed < seeds; seed++) {
    const bars = makeBars({ days, seed });
    const session = toSessionSeries(bars);
    const oosStart = session.days[session.days.length - oosDays]!.day;
    const report = await runValidation(bars, params, cost, oosStart, { strategy });
    const free = await runValidation(bars, params, ZERO_COST, oosStart, { strategy });
    sharpes.push(report.metrics.outOfSample.sharpe);
    zeroCost.push(free.metrics.outOfSample.sharpe);
    if (report.gate.passed) {
      nPassed++;
    }
  }
  const mean = sharpes.reduce((s, v) => s + v, 0) / seeds;
  const variance = sharpes.reduce((s, v) => s + (v - mean) ** 2, 0) / seeds;
  return {
    nSeeds: seeds,
    nPassed,
    sharpe: {
      mean,
      std: Math.sqrt(variance),
      min: Math.min(...sharpes),
      max: Math.max(...sharpes),
    },
    zeroCostSharpeMean: zeroCost.reduce((s, v) => s + v, 0) / seeds,
  };
}

export interface PowerScenario {
  label: string;
  synthetic: Omit<SyntheticOptions, "seed" | "days">;
}

export interface PowerRow {
  label: string;
  seeds: number;
  meanSharpe: number;
  /** 素朴な基準(シャープ 0.8 以上)だけで合格した割合。 */
  naivePassRate: number;
  /** gate-v2 に合格した割合。 */
  gatePassRate: number;
  /** gate-v2 に加えて追加の点検(robustness-v1)もすべて通った割合。 */
  robustPassRate: number;
  /** 点検の項目ごとの合格の割合。 */
  checkPassRates: Record<string, number>;
}

/**
 * 筋書きごとに、種を変えた架空のデータで研究を丸ごと走らせ、合格の割合を数える。
 * 優位性のない筋書きでは合格の割合が偽陽性の割合に、仕込んだ筋書きでは検出力になる。
 */
export async function runPowerAnalysis(
  scenarios: Array<PowerScenario>,
  options: {
    seeds: number;
    days: number;
    oosDays: number;
    cost?: CostModel;
    onProgress?: (label: string, seed: number) => void;
  },
): Promise<Array<PowerRow>> {
  const rows: Array<PowerRow> = [];
  for (const scenario of scenarios) {
    let naive = 0;
    let gate = 0;
    let robust = 0;
    let sharpeSum = 0;
    const checkCounts: Record<string, number> = {};
    for (let seed = 0; seed < options.seeds; seed++) {
      options.onProgress?.(scenario.label, seed);
      const bars = makeBars({ ...scenario.synthetic, days: options.days, seed: 1000 + seed });
      const session = toSessionSeries(bars);
      const oosStart = session.days[session.days.length - options.oosDays]!.day;
      const report = await runResearch(bars, {
        params: DEFAULT_PARAMS,
        cost: options.cost ?? PAPER_COST,
        oosStart,
        bootstrapSamples: 400,
        shuffleSamples: 200,
        seed,
      });
      sharpeSum += report.base.outOfSample.sharpe;
      if (report.base.outOfSample.sharpe >= 0.8) {
        naive++;
      }
      if (report.base.gate.passed) {
        gate++;
      }
      if (report.scorecard.verdict === "robust") {
        robust++;
      }
      for (const c of report.scorecard.checks) {
        checkCounts[c.id] = (checkCounts[c.id] ?? 0) + (c.passed ? 1 : 0);
      }
    }
    rows.push({
      label: scenario.label,
      seeds: options.seeds,
      meanSharpe: sharpeSum / options.seeds,
      naivePassRate: naive / options.seeds,
      gatePassRate: gate / options.seeds,
      robustPassRate: robust / options.seeds,
      checkPassRates: Object.fromEntries(
        Object.entries(checkCounts).map(([id, count]) => [id, count / options.seeds]),
      ),
    });
  }
  return rows;
}
