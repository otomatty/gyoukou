/**
 * 過剰適合の確率(PBO)。
 *
 * 期間を S 個のかたまりに分け、半分で一番良かった設定が、残りの半分で
 * 全設定の中央値より下になる割合を数える(CSCV)。
 * 出典: Bailey, Borwein, López de Prado, Zhu (2017) "The Probability of Backtest Overfitting"。
 */

import type { ReturnsMatrix } from "./grid";

export interface PboResult {
  /** 0〜1。0.5 なら、良い設定を選ぶことに意味がない。 */
  pbo: number;
  blocks: number;
  combinations: number;
  /** 選んだ設定の、残り半分での順位(0=最下位、1=最上位)の中央値。 */
  medianOosRank: number;
  /** 選んだ設定の、残り半分でのシャープ(年率)の中央値。 */
  medianOosSharpe: number;
}

function* combinations(n: number, k: number): Generator<Array<number>> {
  const indices = Array.from({ length: k }, (_, i) => i);
  for (;;) {
    yield indices.slice();
    let i = k - 1;
    while (i >= 0 && indices[i] === n - k + i) {
      i--;
    }
    if (i < 0) {
      return;
    }
    indices[i]!++;
    for (let j = i + 1; j < k; j++) {
      indices[j] = indices[j - 1]! + 1;
    }
  }
}

export function probabilityOfOverfitting(matrix: ReturnsMatrix, blocks = 16): PboResult {
  const total = matrix.days.length;
  const nVariants = matrix.runs.length;
  let s = blocks % 2 === 0 ? blocks : blocks - 1;
  while (s > 2 && Math.floor(total / s) < 20) {
    s -= 2;
  }
  if (nVariants < 2 || s < 2 || total < s * 2) {
    return {
      pbo: Number.NaN,
      blocks: s,
      combinations: 0,
      medianOosRank: Number.NaN,
      medianOosSharpe: Number.NaN,
    };
  }
  const size = Math.floor(total / s);
  // かたまりごとの合計・二乗和を先に作り、組み合わせごとの計算を足し算だけにする。
  const sum = matrix.runs.map(() => new Float64Array(s));
  const sumSq = matrix.runs.map(() => new Float64Array(s));
  matrix.runs.forEach((run, v) => {
    for (let b = 0; b < s; b++) {
      for (let i = b * size; i < (b + 1) * size; i++) {
        const r = run.returns[i]!;
        sum[v]![b]! += r;
        sumSq[v]![b]! += r * r;
      }
    }
  });
  const sharpe = (v: number, picked: Array<boolean>, want: boolean): number => {
    let total1 = 0;
    let total2 = 0;
    let n = 0;
    for (let b = 0; b < s; b++) {
      if (picked[b] !== want) {
        continue;
      }
      total1 += sum[v]![b]!;
      total2 += sumSq[v]![b]!;
      n += size;
    }
    const m = total1 / n;
    const variance = (total2 - n * m * m) / (n - 1);
    return variance > 0 ? (m / Math.sqrt(variance)) * Math.sqrt(252) : 0;
  };
  let below = 0;
  let count = 0;
  const ranks: Array<number> = [];
  const oosSharpes: Array<number> = [];
  for (const combo of combinations(s, s / 2)) {
    const picked = Array<boolean>(s).fill(false);
    for (const b of combo) {
      picked[b] = true;
    }
    let best = 0;
    let bestSharpe = -Infinity;
    for (let v = 0; v < nVariants; v++) {
      const value = sharpe(v, picked, true);
      if (value > bestSharpe) {
        bestSharpe = value;
        best = v;
      }
    }
    const oos = Array.from({ length: nVariants }, (_, v) => sharpe(v, picked, false));
    const chosen = oos[best]!;
    let lower = 0;
    for (const value of oos) {
      if (value < chosen) {
        lower++;
      }
    }
    const rank = (lower + 1) / (nVariants + 1);
    if (rank <= 0.5) {
      below++;
    }
    ranks.push(lower / (nVariants - 1));
    oosSharpes.push(chosen);
    count++;
  }
  ranks.sort((a, b) => a - b);
  oosSharpes.sort((a, b) => a - b);
  return {
    pbo: below / count,
    blocks: s,
    combinations: count,
    medianOosRank: ranks[Math.floor(ranks.length / 2)]!,
    medianOosSharpe: oosSharpes[Math.floor(oosSharpes.length / 2)]!,
  };
}
