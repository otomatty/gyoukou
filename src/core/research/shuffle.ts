/**
 * 日の入れ替えによる検定。
 *
 * 戦略が出した「1日の建玉の動き」を、別の日の値動きに当て直す。売買の回数・時間帯・
 * 買いと売りの割合は元のままで、「その日の値動きを当てていたか」だけが壊れる。
 * 当て直した成績が実際の成績を上回る割合が、偶然で出る確率(p 値)になる。
 * 分布の仮定を置かず、実際の値動きの癖(荒れ方、上昇の傾向)をそのまま使える。
 */

import type { SessionSeries } from "../bars";
import { commissionFor } from "../cost";
import type { CostModel } from "../cost";
import { sharpeOf } from "../metrics";
import { Rng } from "../rng";
import type { DayKey } from "../time";
import { quantile } from "./stats";

export interface ShuffleResult {
  samples: number;
  days: number;
  observedSharpe: number;
  nullSharpe: { lo: number; median: number; hi: number };
  pValue: number;
}

/** 1日分の建玉の動きを、その日の値動きに当てたときの収益率。 */
function dayReturn(
  session: SessionSeries,
  start: number,
  end: number,
  target: Int8Array,
  targetStart: number,
  cost: CostModel,
  equity: number,
): number {
  const n = end - start;
  const shares = Math.floor(equity / session.open[start]!);
  if (!(shares > 0)) {
    return 0;
  }
  let pnl = 0;
  let before = 0;
  let entryPrice = 0;
  for (let i = 0; i < n; i++) {
    const after = i < n - 1 ? target[targetStart + i]! : 0;
    const change = after - before;
    if (change !== 0) {
      const price = i < n - 1 ? session.open[start + i + 1]! : session.close[end - 1]!;
      const qty = Math.abs(change) * shares;
      pnl -= commissionFor(cost, qty, price) + qty * cost.slippagePerShare;
      if (before !== 0) {
        pnl += before * shares * (price - entryPrice);
      }
      entryPrice = price;
    }
    before = after;
  }
  return pnl / equity;
}

export function shuffleTest(
  session: SessionSeries,
  target: Int8Array,
  sigma: Float64Array,
  cost: CostModel,
  fromDay: DayKey | null,
  toDay: DayKey | null,
  options: { samples?: number; seed?: number } = {},
): ShuffleResult {
  const samples = options.samples ?? 1000;
  const rng = new Rng(options.seed ?? 3);
  // 長さが同じ日どうしでしか入れ替えられないので、欠けのない通常の日だけを使う。
  const days = session.days.filter((d) => {
    if (fromDay !== null && d.day < fromDay) {
      return false;
    }
    if (toDay !== null && d.day > toDay) {
      return false;
    }
    if (d.end - d.start !== 390 || session.minute[d.start] !== 0) {
      return false;
    }
    if (session.minute[d.end - 1] !== 389) {
      return false;
    }
    for (let i = d.start; i < d.end - 1; i++) {
      if (Number.isFinite(sigma[i]!)) {
        return true;
      }
    }
    return false;
  });
  const count = days.length;
  const equity = 100_000;
  const actual = Float64Array.from(days, (d) =>
    dayReturn(session, d.start, d.end, target, d.start, cost, equity),
  );
  const observed = sharpeOf(actual);
  const nullSharpes: Array<number> = [];
  let atLeast = 0;
  const order = Array.from({ length: count }, (_, i) => i);
  const sample = new Float64Array(count);
  for (let s = 0; s < samples; s++) {
    for (let i = count - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    for (let i = 0; i < count; i++) {
      const prices = days[i]!;
      sample[i] = dayReturn(
        session,
        prices.start,
        prices.end,
        target,
        days[order[i]!]!.start,
        cost,
        equity,
      );
    }
    const sharpe = sharpeOf(sample);
    nullSharpes.push(sharpe);
    if (sharpe >= observed) {
      atLeast++;
    }
  }
  nullSharpes.sort((a, b) => a - b);
  return {
    samples,
    days: count,
    observedSharpe: observed,
    nullSharpe: {
      lo: quantile(nullSharpes, 0.05),
      median: quantile(nullSharpes, 0.5),
      hi: quantile(nullSharpes, 0.95),
    },
    pValue: (atLeast + 1) / (samples + 1),
  };
}
