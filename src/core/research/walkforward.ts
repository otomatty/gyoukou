/**
 * ウォークフォワード。過去の窓で一番良かった設定を選び、その次の窓に当てることを繰り返す。
 * 「結果を見てから設定を選ぶ」ことの効果を取り除いた成績になる。
 */

import { maxDrawdownOf, mean, sharpeOf } from "../metrics";
import type { DayKey } from "../time";
import type { ReturnsMatrix } from "./grid";

export interface WalkForwardOptions {
  /** 設定を選ぶ窓の日数。 */
  trainDays?: number;
  /** 選んだ設定を当てる窓の日数。 */
  testDays?: number;
  /** true なら選ぶ窓を最初から伸ばし続ける。false なら同じ長さで動かす。 */
  anchored?: boolean;
}

export interface WalkForwardFold {
  trainStart: DayKey;
  trainEnd: DayKey;
  testStart: DayKey;
  testEnd: DayKey;
  chosen: string;
  trainSharpe: number;
  testSharpe: number;
}

export interface WalkForwardResult {
  folds: Array<WalkForwardFold>;
  days: Array<DayKey>;
  returns: Float64Array;
  nTrades: number;
  sharpe: number;
  tStat: number;
  annReturn: number;
  maxDrawdown: number;
  /** 選ばれた設定の種類の数。少ないほど選び方が安定している。 */
  distinctChoices: number;
  /** 選ぶ窓でのシャープと、次の窓でのシャープの相関。 */
  trainTestCorrelation: number;
}

function correlation(a: Array<number>, b: Array<number>): number {
  const n = a.length;
  if (n < 3) {
    return 0;
  }
  const ma = mean(a);
  const mb = mean(b);
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    sab += (a[i]! - ma) * (b[i]! - mb);
    saa += (a[i]! - ma) ** 2;
    sbb += (b[i]! - mb) ** 2;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

export function walkForward(
  matrix: ReturnsMatrix,
  options: WalkForwardOptions = {},
): WalkForwardResult {
  const trainDays = options.trainDays ?? 504;
  const testDays = options.testDays ?? 126;
  const anchored = options.anchored ?? false;
  const total = matrix.days.length;
  const folds: Array<WalkForwardFold> = [];
  const stitched: Array<number> = [];
  const stitchedDays: Array<DayKey> = [];
  let nTrades = 0;
  for (let testStart = trainDays; testStart < total; testStart += testDays) {
    const trainStart = anchored ? 0 : testStart - trainDays;
    const testEnd = Math.min(total, testStart + testDays);
    let best = 0;
    let bestSharpe = -Infinity;
    matrix.runs.forEach((run, v) => {
      const sharpe = sharpeOf(run.returns.subarray(trainStart, testStart));
      if (sharpe > bestSharpe) {
        bestSharpe = sharpe;
        best = v;
      }
    });
    const chosen = matrix.runs[best]!;
    const test = chosen.returns.subarray(testStart, testEnd);
    for (let i = testStart; i < testEnd; i++) {
      stitched.push(chosen.returns[i]!);
      stitchedDays.push(matrix.days[i]!);
      nTrades += chosen.tradesPerDay[i]!;
    }
    folds.push({
      trainStart: matrix.days[trainStart]!,
      trainEnd: matrix.days[testStart - 1]!,
      testStart: matrix.days[testStart]!,
      testEnd: matrix.days[testEnd - 1]!,
      chosen: chosen.variant.id,
      trainSharpe: bestSharpe,
      testSharpe: sharpeOf(test),
    });
  }
  const returns = Float64Array.from(stitched);
  const sharpe = sharpeOf(returns);
  return {
    folds,
    days: stitchedDays,
    returns,
    nTrades,
    sharpe,
    tStat: sharpe * Math.sqrt(returns.length / 252),
    annReturn: mean(returns) * 252,
    maxDrawdown: maxDrawdownOf(returns),
    distinctChoices: new Set(folds.map((fold) => fold.chosen)).size,
    trainTestCorrelation: correlation(
      folds.map((fold) => fold.trainSharpe),
      folds.map((fold) => fold.testSharpe),
    ),
  };
}
