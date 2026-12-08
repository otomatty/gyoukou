/** 成績の内訳。年ごと、利益の偏り、買いと売り。 */

import type { Trade } from "../backtest";
import { sharpeOf } from "../metrics";
import type { DayKey } from "../time";

export interface YearRow {
  year: number;
  days: number;
  totalReturn: number;
  sharpe: number;
}

export function byYear(days: ReadonlyArray<DayKey>, returns: ArrayLike<number>): Array<YearRow> {
  const groups = new Map<number, Array<number>>();
  days.forEach((day, i) => {
    const year = Math.floor(day / 10_000);
    const list = groups.get(year) ?? [];
    list.push(returns[i]!);
    groups.set(year, list);
  });
  return [...groups.entries()].map(([year, values]) => ({
    year,
    days: values.length,
    totalReturn: values.reduce((growth, r) => growth * (1 + r), 1) - 1,
    sharpe: sharpeOf(values),
  }));
}

export interface Concentration {
  /** 対数収益率の合計。 */
  totalLogReturn: number;
  /** 最も良い 10日・20日を除いた合計。 */
  withoutTop10: number;
  withoutTop20: number;
  /** 利益の半分を稼いだ日数(良い順に数える)。 */
  daysForHalfOfGain: number;
}

export function concentration(returns: ArrayLike<number>): Concentration {
  const logs = Array.from({ length: returns.length }, (_, i) => Math.log1p(returns[i]!));
  const total = logs.reduce((sum, value) => sum + value, 0);
  const sorted = logs.slice().sort((a, b) => b - a);
  const top = (k: number) => sorted.slice(0, k).reduce((sum, value) => sum + value, 0);
  let daysForHalf = 0;
  if (total > 0) {
    let running = 0;
    while (daysForHalf < sorted.length && running < total / 2) {
      running += sorted[daysForHalf++]!;
    }
  }
  return {
    totalLogReturn: total,
    withoutTop10: total - top(10),
    withoutTop20: total - top(20),
    daysForHalfOfGain: daysForHalf,
  };
}

export interface SideRow {
  side: "long" | "short";
  trades: number;
  pnl: number;
  winRate: number;
}

export function bySide(trades: ReadonlyArray<Trade>): Array<SideRow> {
  return ([1, -1] as const).map((side) => {
    const list = trades.filter((trade) => trade.side === side);
    return {
      side: side === 1 ? "long" : "short",
      trades: list.length,
      pnl: list.reduce((sum, trade) => sum + trade.pnl, 0),
      winRate: list.length ? list.filter((trade) => trade.pnl > 0).length / list.length : 0,
    };
  });
}
