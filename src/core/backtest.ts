/**
 * 売買の再生(バックテスト)。
 *
 * 同じ日の次の足の始値で目標建玉へ移り、残った建玉をその日の最後の終値で決済する。
 * 持ち越しはしない。Python 版(daytrade/backtest.py)と同じ計算順で、日次の損益が一致する。
 */

import type { SessionSeries } from "./bars";
import { commissionFor } from "./cost";
import type { CostModel } from "./cost";
import type { DayKey } from "./time";

export interface DailyRow {
  day: DayKey;
  /** 寄り付きから欠けなく足があり、sigma が1つでも有効な日。 */
  tradable: boolean;
  equityStart: number;
  grossPnl: number;
  cost: number;
  pnl: number;
  ret: number;
  equityEnd: number;
  nOrders: number;
  /** その日に建玉の基準にした株数。 */
  shares: number;
}

export interface Trade {
  day: DayKey;
  entryTs: number;
  exitTs: number;
  side: 1 | -1;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  cost: number;
  pnl: number;
}

export interface BacktestResult {
  daily: Array<DailyRow>;
  trades: Array<Trade>;
  initialEquity: number;
}

export interface BacktestOptions {
  initialEquity?: number;
  /** 資金に対する建玉の倍率。 */
  leverage?: number;
  /** 日ごとの建玉の割合(0〜)。ボラティリティで建玉を調整するときに使う。省略時は 1。 */
  exposure?: (day: DayKey) => number;
}

export function runBacktest(
  session: SessionSeries,
  target: Int8Array,
  sigma: Float64Array,
  cost: CostModel,
  options: BacktestOptions = {},
): BacktestResult {
  const initialEquity = options.initialEquity ?? 100_000;
  const leverage = options.leverage ?? 1;
  const daily: Array<DailyRow> = [];
  const trades: Array<Trade> = [];
  let equity = initialEquity;

  for (const { day, start, end } of session.days) {
    const n = end - start;
    let tradable = session.minute[start] === 0;
    let anySigma = false;
    for (let i = start; i < end && tradable; i++) {
      if (i > start && session.minute[i]! - session.minute[i - 1]! !== 1) {
        tradable = false;
      }
      if (i < end - 1 && Number.isFinite(sigma[i]!)) {
        anySigma = true;
      }
    }
    tradable = tradable && anySigma;

    let grossPnl = 0;
    let dayCost = 0;
    let nOrders = 0;
    let shares = 0;
    if (tradable && equity > 0) {
      const exposure = options.exposure ? options.exposure(day) : 1;
      shares = Math.floor((equity * leverage * exposure) / session.open[start]!);
      if (!(shares > 0)) {
        shares = 0;
      }
      if (shares > 0) {
        let entry: { ts: number; rawPrice: number; price: number; fee: number } | null = null;
        // i は「i 番目の足の終値で決めた目標へ、次の足の始値で移る」注文。最後の i は引けの決済。
        let before = 0;
        for (let i = 0; i < n; i++) {
          const after = i < n - 1 ? target[start + i]! : 0;
          const change = after - before;
          if (change !== 0) {
            nOrders++;
            const orderQty = Math.abs(change) * shares;
            const rawPrice = i < n - 1 ? session.open[start + i + 1]! : session.close[end - 1]!;
            const commission = commissionFor(cost, orderQty, rawPrice);
            const direction = change > 0 ? 1 : -1;
            const price = rawPrice + direction * cost.slippagePerShare;
            const ts = session.ts[start + Math.min(i + 1, n - 1)]!;
            // 反転の手数料を、同じ株数の決済と新規建てに等分する。
            const feePerLeg = commission / Math.abs(change);
            dayCost += commission + orderQty * cost.slippagePerShare;
            if (entry) {
              grossPnl += before * shares * (rawPrice - entry.rawPrice);
              const fees = entry.fee + feePerLeg;
              trades.push({
                day,
                entryTs: entry.ts,
                exitTs: ts,
                side: before > 0 ? 1 : -1,
                qty: shares,
                entryPrice: entry.price,
                exitPrice: price,
                cost: fees,
                pnl: before * shares * (price - entry.price) - fees,
              });
            }
            entry = after ? { ts, rawPrice, price, fee: feePerLeg } : null;
          }
          before = after;
        }
      }
    }

    const pnl = grossPnl - dayCost;
    const equityEnd = equity + pnl;
    daily.push({
      day,
      tradable,
      equityStart: equity,
      grossPnl,
      cost: dayCost,
      pnl,
      ret: equity ? pnl / equity : 0,
      equityEnd,
      nOrders,
      shares,
    });
    equity = equityEnd;
  }
  return { daily, trades, initialEquity };
}

/** 売買できた日の日次収益率。 */
export function tradableReturns(result: BacktestResult): Float64Array {
  return Float64Array.from(result.daily.filter((row) => row.tradable).map((row) => row.ret));
}
