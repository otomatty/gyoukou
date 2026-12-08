import type { BacktestResult } from "./backtest";

export const TRADING_DAYS_PER_YEAR = 252;

export interface Metrics {
  nDays: number;
  totalReturn: number;
  cagr: number;
  annVol: number;
  sharpe: number;
  /** シャープ × √(売買可能日数 / 252)。 */
  tStat: number;
  maxDrawdown: number;
  nTrades: number;
  winRate: number;
  avgTradePnl: number;
  grossPnl: number;
  totalCost: number;
  netPnl: number;
}

export function mean(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
  }
  return values.length ? sum / values.length : 0;
}

/** 不偏標準偏差(n−1 で割る)。 */
export function sampleStd(values: ArrayLike<number>): number {
  const n = values.length;
  if (n < 2) {
    return 0;
  }
  const m = mean(values);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += (values[i]! - m) ** 2;
  }
  return Math.sqrt(sum / (n - 1));
}

/** 日次収益率の並びから、年率のシャープを計算する。 */
export function sharpeOf(returns: ArrayLike<number>): number {
  const n = returns.length;
  if (n < 2) {
    return 0;
  }
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    if (returns[i]! < min) {
      min = returns[i]!;
    }
    if (returns[i]! > max) {
      max = returns[i]!;
    }
  }
  if (max === min) {
    return 0;
  }
  const std = sampleStd(returns);
  return std ? (mean(returns) / std) * Math.sqrt(TRADING_DAYS_PER_YEAR) : 0;
}

/** 日次収益率を複利でつないだときの最大下落。 */
export function maxDrawdownOf(returns: ArrayLike<number>): number {
  let equity = 1;
  let peak = 1;
  let worst = 0;
  for (let i = 0; i < returns.length; i++) {
    equity *= 1 + returns[i]!;
    if (equity > peak) {
      peak = equity;
    }
    if (peak > 0) {
      worst = Math.max(worst, (peak - equity) / peak);
    }
  }
  return worst;
}

export function computeMetrics(result: BacktestResult): Metrics {
  const daily = result.daily.filter((row) => row.tradable);
  const days = new Set(daily.map((row) => row.day));
  const trades = result.trades.filter((trade) => days.has(trade.day));
  const returns = daily.map((row) => row.ret);
  const nDays = returns.length;
  const nTrades = trades.length;
  let growth = 1;
  for (const r of returns) {
    growth *= 1 + r;
  }
  let min = Infinity;
  let max = -Infinity;
  for (const r of returns) {
    if (r < min) {
      min = r;
    }
    if (r > max) {
      max = r;
    }
  }
  const std = nDays >= 2 && max !== min ? sampleStd(returns) : 0;
  const annualization = Math.sqrt(TRADING_DAYS_PER_YEAR);
  const sharpe = std ? (mean(returns) / std) * annualization : 0;

  let peak = result.initialEquity;
  let maxDrawdown = 0;
  for (const row of daily) {
    if (row.equityEnd > peak) {
      peak = row.equityEnd;
    }
    if (peak > 0) {
      maxDrawdown = Math.max(maxDrawdown, (peak - row.equityEnd) / peak);
    }
  }

  const sum = (pick: (row: (typeof daily)[number]) => number) =>
    daily.reduce((total, row) => total + pick(row), 0);
  return {
    nDays,
    totalReturn: growth - 1,
    cagr: nDays ? Math.max(growth, 0) ** (TRADING_DAYS_PER_YEAR / nDays) - 1 : 0,
    annVol: std * annualization,
    sharpe,
    tStat: sharpe * Math.sqrt(nDays / TRADING_DAYS_PER_YEAR),
    maxDrawdown,
    nTrades,
    winRate: nTrades ? trades.filter((t) => t.pnl > 0).length / nTrades : 0,
    avgTradePnl: nTrades ? trades.reduce((total, t) => total + t.pnl, 0) / nTrades : 0,
    grossPnl: sum((row) => row.grossPnl),
    totalCost: sum((row) => row.cost),
    netPnl: sum((row) => row.pnl),
  };
}
