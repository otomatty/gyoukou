/**
 * ブートストラップ。日次の収益率を、かたまり(ブロック)ごとに並べ直して何度も作り直し、
 * 成績の誤差の幅と、偶然で出る確率を見積もる。
 *
 * 荒れた日が続く性質を壊さないように、長さが幾何分布のブロックで取り出す
 * (stationary bootstrap、Politis & Romano 1994)。
 */

import { maxDrawdownOf, mean, sharpeOf } from "../metrics";
import { Rng } from "../rng";
import { quantile } from "./stats";

export interface BootstrapOptions {
  samples?: number;
  /** ブロックの平均の長さ(日)。 */
  meanBlock?: number;
  seed?: number;
}

/** 元の並びから、同じ長さの並びを1つ作り直す。 */
export function resample(returns: ArrayLike<number>, rng: Rng, meanBlock: number): Float64Array {
  const n = returns.length;
  const out = new Float64Array(n);
  const restart = 1 / Math.max(1, meanBlock);
  let index = rng.int(n);
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      index = rng.next() < restart ? rng.int(n) : (index + 1) % n;
    }
    out[i] = returns[index]!;
  }
  return out;
}

export interface Interval {
  point: number;
  lo: number;
  median: number;
  hi: number;
}

export interface BootstrapResult {
  samples: number;
  meanBlock: number;
  /** 90% の区間(5%〜95%)。 */
  sharpe: Interval;
  annReturn: Interval;
  maxDrawdown: Interval;
  /** 作り直した並びのうち、シャープが 0 以下だった割合。 */
  probSharpeNonPositive: number;
  /**
   * 「平均が 0」の仮定のもとで、実際以上のシャープが偶然で出る確率(片側の p 値)。
   * 収益率から平均を引いた並びを作り直して数える。
   */
  pValue: number;
}

function interval(point: number, values: Array<number>): Interval {
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    point,
    lo: quantile(sorted, 0.05),
    median: quantile(sorted, 0.5),
    hi: quantile(sorted, 0.95),
  };
}

export function bootstrap(
  returns: ArrayLike<number>,
  options: BootstrapOptions = {},
): BootstrapResult {
  const samples = options.samples ?? 2000;
  const meanBlock = options.meanBlock ?? 10;
  const rng = new Rng(options.seed ?? 1);
  const n = returns.length;
  const observed = sharpeOf(returns);
  const mu = mean(returns);
  const centered = Float64Array.from({ length: n }, (_, i) => returns[i]! - mu);
  const sharpes: Array<number> = [];
  const annReturns: Array<number> = [];
  const drawdowns: Array<number> = [];
  let nonPositive = 0;
  let nullAtLeast = 0;
  for (let s = 0; s < samples; s++) {
    const sample = resample(returns, rng, meanBlock);
    const sharpe = sharpeOf(sample);
    sharpes.push(sharpe);
    annReturns.push(mean(sample) * 252);
    drawdowns.push(maxDrawdownOf(sample));
    if (sharpe <= 0) {
      nonPositive++;
    }
    if (sharpeOf(resample(centered, rng, meanBlock)) >= observed) {
      nullAtLeast++;
    }
  }
  return {
    samples,
    meanBlock,
    sharpe: interval(observed, sharpes),
    annReturn: interval(mu * 252, annReturns),
    maxDrawdown: interval(maxDrawdownOf(returns), drawdowns),
    probSharpeNonPositive: nonPositive / samples,
    pValue: (nullAtLeast + 1) / (samples + 1),
  };
}

export interface DrawdownRisk {
  horizonDays: number;
  limit: number;
  /** 期間内に、最高値からの下落が limit に達する確率。 */
  probHit: number;
  /** 期間の終わりに損をしている確率。 */
  probLoss: number;
  /** 期間の最大下落の 95% 点。 */
  drawdownP95: number;
}

/** これからの horizonDays 日のあいだに、下落の上限に当たる確率を見積もる。 */
export function drawdownRisk(
  returns: ArrayLike<number>,
  horizonDays: number,
  limit: number,
  options: BootstrapOptions = {},
): DrawdownRisk {
  const samples = options.samples ?? 2000;
  const meanBlock = options.meanBlock ?? 10;
  const rng = new Rng(options.seed ?? 2);
  const n = returns.length;
  const restart = 1 / Math.max(1, meanBlock);
  let hits = 0;
  let losses = 0;
  const drawdowns: Array<number> = [];
  for (let s = 0; s < samples; s++) {
    let index = rng.int(n);
    let equity = 1;
    let peak = 1;
    let worst = 0;
    for (let i = 0; i < horizonDays; i++) {
      if (i > 0) {
        index = rng.next() < restart ? rng.int(n) : (index + 1) % n;
      }
      equity *= 1 + returns[index]!;
      if (equity > peak) {
        peak = equity;
      }
      worst = Math.max(worst, (peak - equity) / peak);
    }
    if (worst >= limit) {
      hits++;
    }
    if (equity < 1) {
      losses++;
    }
    drawdowns.push(worst);
  }
  drawdowns.sort((a, b) => a - b);
  return {
    horizonDays,
    limit,
    probHit: hits / samples,
    probLoss: losses / samples,
    drawdownP95: quantile(drawdowns, 0.95),
  };
}
