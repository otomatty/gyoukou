/**
 * シャープの確からしさを測る統計。
 *
 * 出典:
 * - Lo (2002) "The Statistics of Sharpe Ratios"
 * - Bailey & López de Prado (2012) "The Sharpe Ratio Efficient Frontier"(PSR、最小の検証期間)
 * - Bailey & López de Prado (2014) "The Deflated Sharpe Ratio"(試した数の補正)
 */

import { mean, sampleStd } from "../metrics";

const EULER_GAMMA = 0.5772156649015329;

/** 標準正規分布の累積分布関数。 */
export function normalCdf(x: number): number {
  // Abramowitz–Stegun 7.1.26 の erf 近似(誤差 1.5e-7 以下)。
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** 標準正規分布の分位点(Acklam の近似、相対誤差 1.15e-9)。 */
export function normalInv(p: number): number {
  if (!(p > 0 && p < 1)) {
    if (p === 0) {
      return -Infinity;
    }
    if (p === 1) {
      return Infinity;
    }
    return Number.NaN;
  }
  const a = [
    -39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716,
    2.506628277459239,
  ];
  const b = [
    -54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972,
    -13.28068155288572,
  ];
  const c = [
    -0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const low = 0.02425;
  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
    );
  }
  if (p > 1 - low) {
    return -normalInv(1 - p);
  }
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) /
    (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
  );
}

export function skewness(values: ArrayLike<number>): number {
  const n = values.length;
  const m = mean(values);
  let m2 = 0;
  let m3 = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i]! - m;
    m2 += d * d;
    m3 += d * d * d;
  }
  m2 /= n;
  m3 /= n;
  return m2 > 0 ? m3 / m2 ** 1.5 : 0;
}

/** 尖度(正規分布で 3)。 */
export function kurtosis(values: ArrayLike<number>): number {
  const n = values.length;
  const m = mean(values);
  let m2 = 0;
  let m4 = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i]! - m;
    m2 += d * d;
    m4 += d ** 4;
  }
  m2 /= n;
  m4 /= n;
  return m2 > 0 ? m4 / (m2 * m2) : 3;
}

/** 1期間(1日)あたりのシャープ。年率にはしない。 */
export function periodSharpe(returns: ArrayLike<number>): number {
  const std = sampleStd(returns);
  return std ? mean(returns) / std : 0;
}

/** 歪みと尖りを入れた、1期間あたりのシャープの標準誤差。 */
export function sharpeStdError(returns: ArrayLike<number>): number {
  const n = returns.length;
  if (n < 3) {
    return Number.POSITIVE_INFINITY;
  }
  const sr = periodSharpe(returns);
  const variance = (1 - skewness(returns) * sr + ((kurtosis(returns) - 1) / 4) * sr * sr) / (n - 1);
  return Math.sqrt(Math.max(variance, 0));
}

/**
 * 真のシャープが基準(1期間あたり)を上回っている確率(PSR)。
 * 収益率の歪みと尖りを考慮する。
 */
export function probabilisticSharpe(returns: ArrayLike<number>, benchmark = 0): number {
  const se = sharpeStdError(returns);
  if (!Number.isFinite(se) || se === 0) {
    return 0.5;
  }
  return normalCdf((periodSharpe(returns) - benchmark) / se);
}

/**
 * N 通りを試して一番良いものを選んだとき、優位性がなくても期待される最大のシャープ(1期間あたり)。
 * trialsVariance は試した設定のあいだのシャープの分散。
 */
export function expectedMaxSharpe(nTrials: number, trialsVariance: number): number {
  if (nTrials <= 1 || !(trialsVariance > 0)) {
    return 0;
  }
  const std = Math.sqrt(trialsVariance);
  return (
    std *
    ((1 - EULER_GAMMA) * normalInv(1 - 1 / nTrials) +
      EULER_GAMMA * normalInv(1 - 1 / (nTrials * Math.E)))
  );
}

/**
 * 試した数で割り引いたシャープの確からしさ(DSR)。
 * 「N 通りの中の最良が偶然で出るシャープ」を真のシャープが上回っている確率。
 */
export function deflatedSharpe(
  returns: ArrayLike<number>,
  nTrials: number,
  trialsVariance: number,
): { dsr: number; benchmark: number } {
  const benchmark = expectedMaxSharpe(nTrials, trialsVariance);
  return { dsr: probabilisticSharpe(returns, benchmark), benchmark };
}

/** シャープが基準を上回ると、指定の確からしさで言うのに必要な日数。 */
export function minTrackRecordDays(
  returns: ArrayLike<number>,
  benchmark = 0,
  confidence = 0.95,
): number {
  const sr = periodSharpe(returns);
  if (sr <= benchmark) {
    return Number.POSITIVE_INFINITY;
  }
  const z = normalInv(confidence);
  const factor = 1 - skewness(returns) * sr + ((kurtosis(returns) - 1) / 4) * sr * sr;
  return 1 + factor * (z / (sr - benchmark)) ** 2;
}

export function quantile(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (!n) {
    return Number.NaN;
  }
  const position = (n - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
}
